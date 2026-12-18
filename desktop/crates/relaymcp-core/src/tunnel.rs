use crate::crypto::E2eeVault;
use crate::mcp_manager::LocalMcpManager;
use crate::policy::{PendingApproval, PolicyEngine};
use crate::protocol::{
    ComputerControlConfig, JsonRpcRequest, JsonRpcResponse, PolicyMode, TunnelFrame,
};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{mpsc, RwLock};
use tokio_tungstenite::{connect_async, tungstenite::Message};
use tracing::{error, info, warn};
use uuid::Uuid;

#[derive(Debug, Clone)]
pub enum AgentEvent {
    Connected { device_id: String },
    Disconnected { reason: String },
    ApprovalRequested(PendingApproval),
    ApprovalFinished { request_id: String, approved: bool },
    KillSwitchChanged(bool),
    ToolExecuted { server_slug: String, tool_name: String, decision: String },
}

pub struct TunnelClient {
    server_base_url: String,
    device_token: String,
    policy: Arc<PolicyEngine>,
    mcp_manager: Arc<LocalMcpManager>,
    vault: Arc<RwLock<Option<E2eeVault>>>,
    event_tx: Option<mpsc::UnboundedSender<AgentEvent>>,
}

impl TunnelClient {
    pub fn new(
        server_base_url: impl Into<String>,
        device_token: impl Into<String>,
        policy: Arc<PolicyEngine>,
        mcp_manager: Arc<LocalMcpManager>,
        vault: Arc<RwLock<Option<E2eeVault>>>,
        event_tx: Option<mpsc::UnboundedSender<AgentEvent>>,
    ) -> Self {
        Self {
            server_base_url: server_base_url.into().trim_end_matches('/').to_string(),
            device_token: device_token.into(),
            policy,
            mcp_manager,
            vault,
            event_tx,
        }
    }

    fn ws_url(&self) -> String {
        let base = if self.server_base_url.starts_with("https://") {
            self.server_base_url.replacen("https://", "wss://", 1)
        } else if self.server_base_url.starts_with("http://") {
            self.server_base_url.replacen("http://", "ws://", 1)
        } else {
            self.server_base_url.clone()
        };
        format!("{}/ws/agent?token={}", base, self.device_token)
    }

    fn emit(&self, ev: AgentEvent) {
        if let Some(tx) = &self.event_tx {
            let _ = tx.send(ev);
        }
    }

    async fn build_inventory_frame(&self) -> TunnelFrame {
        let mut servers_json: Vec<Value> = Vec::new();
        let cc = self.mcp_manager.computer_control_inventory().await;
        servers_json.push(serde_json::to_value(cc).unwrap_or(json!({})));

        let vault_guard = self.vault.read().await;
        for mut srv in self.mcp_manager.list_servers().await {
            if !srv.env.is_empty() {
                if let Some(v) = vault_guard.as_ref() {
                    if let Ok((ct, iv)) = v.encrypt_env(&srv.env) {
                        srv.encrypted_env = ct;
                        srv.encrypted_env_iv = iv;
                    }
                }
                // Never transmit plaintext local secrets over the wire
                srv.env.clear();
            }
            servers_json.push(serde_json::to_value(srv).unwrap_or(json!({})));
        }

        TunnelFrame::SyncInventory {
            servers: servers_json,
            computer_control_config: self.policy.get_config().await,
            kill_switch_active: self.policy.is_kill_switch_active(),
        }
    }

    /// Runs the persistent outbound WebSocket tunnel with automatic exponential backoff reconnect.
    pub async fn run_forever(self: Arc<Self>, mut shutdown_rx: tokio::sync::watch::Receiver<bool>) {
        let mut backoff_secs = 1u64;
        loop {
            if *shutdown_rx.borrow() {
                break;
            }
            let url = self.ws_url();
            info!("Connecting outbound tunnel to {}", self.server_base_url);
            match connect_async(&url).await {
                Ok((ws_stream, _)) => {
                    backoff_secs = 1;
                    if let Err(e) = self.clone().handle_session(ws_stream, &mut shutdown_rx).await {
                        warn!("Tunnel session ended: {}", e);
                        self.emit(AgentEvent::Disconnected { reason: e });
                    }
                }
                Err(e) => {
                    error!("Tunnel connection failed: {}", e);
                    self.emit(AgentEvent::Disconnected {
                        reason: e.to_string(),
                    });
                }
            }

            if *shutdown_rx.borrow() {
                break;
            }
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {}
                _ = shutdown_rx.changed() => { break; }
            }
            backoff_secs = (backoff_secs * 2).min(30);
        }
    }

    async fn handle_session<S>(
        self: Arc<Self>,
        ws_stream: tokio_tungstenite::WebSocketStream<S>,
        shutdown_rx: &mut tokio::sync::watch::Receiver<bool>,
    ) -> Result<(), String>
    where
        S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
    {
        let (mut ws_sink, mut ws_read) = ws_stream.split();
        let (out_tx, mut out_rx) = mpsc::unbounded_channel::<TunnelFrame>();

        // Writer task
        let writer = tokio::spawn(async move {
            while let Some(frame) = out_rx.recv().await {
                if let Ok(txt) = serde_json::to_string(&frame) {
                    if ws_sink.send(Message::Text(txt.into())).await.is_err() {
                        break;
                    }
                }
            }
        });

        // Heartbeat task (every 25s to keep Cloud Run WebSocket healthy)
        let hb_tx = out_tx.clone();
        let hb_task = tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(25));
            loop {
                interval.tick().await;
                let _ = hb_tx.send(TunnelFrame::Heartbeat {
                    ts: chrono::Utc::now().timestamp_millis(),
                });
            }
        });

        // Send initial inventory immediately
        let inv = self.build_inventory_frame().await;
        let _ = out_tx.send(inv);

        let result = loop {
            tokio::select! {
                _ = shutdown_rx.changed() => {
                    if *shutdown_rx.borrow() {
                        break Ok(());
                    }
                }
                msg = ws_read.next() => {
                    match msg {
                        Some(Ok(Message::Text(txt))) => {
                            if let Ok(frame) = serde_json::from_str::<TunnelFrame>(&txt) {
                                self.clone().handle_incoming_frame(frame, out_tx.clone()).await;
                            }
                        }
                        Some(Ok(Message::Close(_))) | None => {
                            break Err("WebSocket closed by relay".to_string());
                        }
                        Some(Err(e)) => {
                            break Err(format!("WebSocket error: {}", e));
                        }
                        _ => {}
                    }
                }
            }
        };

        hb_task.abort();
        writer.abort();
        result
    }

    async fn handle_incoming_frame(
        self: Arc<Self>,
        frame: TunnelFrame,
        out_tx: mpsc::UnboundedSender<TunnelFrame>,
    ) {
        match frame {
            TunnelFrame::Welcome {
                device_id,
                kill_switch_active,
                computer_control_config,
                ..
            } => {
                info!("Tunnel authenticated as device {}", device_id);
                self.policy.set_kill_switch(kill_switch_active);
                if let Some(val) = computer_control_config {
                    if let Ok(cfg) = serde_json::from_value::<ComputerControlConfig>(val) {
                        self.policy.update_config(cfg).await;
                    }
                }
                self.emit(AgentEvent::Connected { device_id });
            }
            TunnelFrame::KillSwitch { active } => {
                info!("Kill Switch updated -> {}", active);
                self.policy.set_kill_switch(active);
                self.emit(AgentEvent::KillSwitchChanged(active));
                let _ = out_tx.send(TunnelFrame::KillSwitchAck { active });
            }
            TunnelFrame::ConfigUpdate { config } => {
                self.policy.update_config(config).await;
                let inv = self.build_inventory_frame().await;
                let _ = out_tx.send(inv);
            }
            TunnelFrame::ApprovalDecision {
                request_id,
                approved,
                decided_via,
            } => {
                let via = if decided_via.is_empty() {
                    "web".to_string()
                } else {
                    decided_via
                };
                self.policy.resolve_approval(&request_id, approved, via).await;
                self.emit(AgentEvent::ApprovalFinished {
                    request_id,
                    approved,
                });
            }
            TunnelFrame::McpRequest {
                req_id,
                server_slug,
                rpc,
                ..
            } => {
                let me = self.clone();
                tokio::spawn(async move {
                    me.process_mcp_request(req_id, server_slug, rpc, out_tx)
                        .await;
                });
            }
            _ => {}
        }
    }

    async fn process_mcp_request(
        self: Arc<Self>,
        req_id: String,
        server_slug: String,
        rpc: JsonRpcRequest,
        out_tx: mpsc::UnboundedSender<TunnelFrame>,
    ) {
        // Check Kill Switch & Policy on tools/call
        let mut decision_label = "allowed".to_string();

        if rpc.method == "tools/call" {
            if self.policy.is_kill_switch_active() {
                let resp = JsonRpcResponse::err(
                    rpc.id.clone(),
                    -32010,
                    "Emergency Kill Switch is active on this computer",
                );
                let _ = out_tx.send(TunnelFrame::McpResponse {
                    req_id,
                    rpc: resp,
                    decision: "blocked_killswitch".into(),
                });
                return;
            }

            let raw_tool = rpc
                .params
                .as_ref()
                .and_then(|p| p.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or("unknown")
                .to_string();

            // Unwrap gateway namespace `<slug>__<tool>` when evaluating policy
            let policy_tool_name = raw_tool
                .split_once("__")
                .map(|(_, t)| t)
                .unwrap_or(&raw_tool);

            let mode = self.policy.mode_for_tool(policy_tool_name).await;
            match mode {
                PolicyMode::Deny => {
                    let resp = JsonRpcResponse::err(
                        rpc.id.clone(),
                        -32011,
                        format!("Tool '{}' is denied by desktop security policy", policy_tool_name),
                    );
                    let _ = out_tx.send(TunnelFrame::McpResponse {
                        req_id,
                        rpc: resp,
                        decision: "denied".into(),
                    });
                    return;
                }
                PolicyMode::Ask => {
                    let request_id = format!("apr_{}", Uuid::new_v4().simple());
                    let args_preview = rpc
                        .params
                        .as_ref()
                        .and_then(|p| p.get("arguments"))
                        .map(|a| serde_json::to_string_pretty(a).unwrap_or_default())
                        .unwrap_or_else(|| "{}".to_string());

                    let approval = PendingApproval {
                        request_id: request_id.clone(),
                        server_slug: server_slug.clone(),
                        tool_name: raw_tool.clone(),
                        arguments_preview: args_preview.clone(),
                    };

                    let rx = self.policy.register_approval(approval.clone()).await;
                    self.emit(AgentEvent::ApprovalRequested(approval));

                    // Notify cloud relay so the user can approve from EITHER Desktop GUI OR Web Dashboard!
                    let _ = out_tx.send(TunnelFrame::ApprovalRequest {
                        request_id: request_id.clone(),
                        req_id: req_id.clone(),
                        server_slug: server_slug.clone(),
                        tool_name: raw_tool.clone(),
                        arguments_preview: args_preview,
                    });

                    match tokio::time::timeout(Duration::from_secs(60), rx).await {
                        Ok(Ok((true, via))) => {
                            decision_label = "approved".to_string();
                            let _ = out_tx.send(TunnelFrame::ApprovalResolved {
                                request_id,
                                approved: true,
                                expired: false,
                                decided_via: via,
                            });
                        }
                        Ok(Ok((false, via))) => {
                            let _ = out_tx.send(TunnelFrame::ApprovalResolved {
                                request_id,
                                approved: false,
                                expired: false,
                                decided_via: via,
                            });
                            let resp = JsonRpcResponse::err(
                                rpc.id.clone(),
                                -32012,
                                format!("User denied execution of '{}'", raw_tool),
                            );
                            let _ = out_tx.send(TunnelFrame::McpResponse {
                                req_id,
                                rpc: resp,
                                decision: "denied".into(),
                            });
                            return;
                        }
                        _ => {
                            self.policy.cleanup_approval(&request_id).await;
                            let _ = out_tx.send(TunnelFrame::ApprovalResolved {
                                request_id,
                                approved: false,
                                expired: true,
                                decided_via: "timeout".into(),
                            });
                            let resp = JsonRpcResponse::err(
                                rpc.id.clone(),
                                -32013,
                                format!("Approval request for '{}' timed out", raw_tool),
                            );
                            let _ = out_tx.send(TunnelFrame::McpResponse {
                                req_id,
                                rpc: resp,
                                decision: "timeout".into(),
                            });
                            return;
                        }
                    }
                }
                PolicyMode::Allow => {
                    decision_label = "allowed".to_string();
                }
            }
        }

        let response = self.mcp_manager.dispatch_rpc(&server_slug, &rpc).await;
        if rpc.method == "tools/call" {
            let tool_name = rpc
                .params
                .as_ref()
                .and_then(|p| p.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or("unknown")
                .to_string();
            self.emit(AgentEvent::ToolExecuted {
                server_slug,
                tool_name,
                decision: decision_label.clone(),
            });
        }

        let _ = out_tx.send(TunnelFrame::McpResponse {
            req_id,
            rpc: response,
            decision: decision_label,
        });
    }
}

/// Device Code Flow helper used by both the CLI and Tauri v2 GUI.
pub async fn start_device_pairing(
    server_base_url: &str,
    device_name: &str,
    e2ee_salt: &str,
) -> Result<(String, String), String> {
    let client = reqwest::Client::new();
    let os = if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    };
    let url = format!("{}/api/pairing/init", server_base_url.trim_end_matches('/'));
    let resp = client
        .post(&url)
        .json(&json!({
            "deviceName": device_name,
            "os": os,
            "e2eeSalt": e2ee_salt
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let data: Value = resp.json().await.map_err(|e| e.to_string())?;
    let code = data["code"]
        .as_str()
        .ok_or("Missing pairing code in server response")?
        .to_string();
    let verify_url = format!(
        "{}{}",
        server_base_url.trim_end_matches('/'),
        data["verificationPath"].as_str().unwrap_or("/")
    );
    Ok((code, verify_url))
}

pub async fn poll_device_pairing(
    server_base_url: &str,
    code: &str,
) -> Result<Option<(String, String)>, String> {
    let client = reqwest::Client::new();
    let url = format!(
        "{}/api/pairing/poll/{}",
        server_base_url.trim_end_matches('/'),
        code
    );
    let resp = client.get(&url).send().await.map_err(|e| e.to_string())?;
    let data: Value = resp.json().await.map_err(|e| e.to_string())?;
    if data["status"].as_str() == Some("claimed") {
        let device_id = data["deviceId"].as_str().unwrap_or_default().to_string();
        let token = data["deviceToken"].as_str().unwrap_or_default().to_string();
        return Ok(Some((device_id, token)));
    }
    if data["status"].as_str() == Some("expired") {
        return Err("Pairing code expired".into());
    }
    Ok(None)
}
