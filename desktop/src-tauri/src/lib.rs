use relaymcp_core::{
    crypto::E2eeVault,
    discovery::{discover_local_mcps, parse_mcp_config_json, slugify},
    mcp_manager::LocalMcpManager,
    policy::PolicyEngine,
    protocol::{ComputerControlConfig, LocalMcpServerConfig},
    tunnel::{poll_device_pairing, start_device_pairing, AgentEvent, TunnelClient},
};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Arc;
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, State,
};
use tauri_plugin_notification::NotificationExt;
use tokio::sync::{mpsc, watch, Mutex, RwLock};

pub struct DesktopState {
    pub policy: Arc<PolicyEngine>,
    pub manager: Arc<LocalMcpManager>,
    pub vault: Arc<RwLock<Option<E2eeVault>>>,
    pub e2ee_salt: RwLock<String>,
    pub tunnel_shutdown: Mutex<Option<watch::Sender<bool>>>,
    pub connected_device_id: RwLock<Option<String>>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct UiPendingApproval {
    request_id: String,
    server_slug: String,
    tool_name: String,
    arguments_preview: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PairingStartResult {
    code: String,
    verify_url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PairingPollResult {
    claimed: bool,
    device_id: Option<String>,
    device_token: Option<String>,
}

#[tauri::command]
async fn scan_local_mcps(state: State<'_, DesktopState>) -> Result<Vec<LocalMcpServerConfig>, String> {
    let found = discover_local_mcps();
    for srv in &found {
        state.manager.upsert_server(srv.clone()).await;
    }
    Ok(state.manager.list_servers().await)
}

#[tauri::command]
async fn list_local_mcps(state: State<'_, DesktopState>) -> Result<Vec<LocalMcpServerConfig>, String> {
    Ok(state.manager.list_servers().await)
}

#[tauri::command]
async fn import_mcp_json(
    state: State<'_, DesktopState>,
    raw_json: String,
) -> Result<Vec<LocalMcpServerConfig>, String> {
    let parsed = parse_mcp_config_json("manual-json", &raw_json);
    if parsed.is_empty() {
        return Err("No valid mcpServers entries found in JSON".into());
    }
    for srv in parsed {
        state.manager.upsert_server(srv).await;
    }
    Ok(state.manager.list_servers().await)
}

#[tauri::command]
async fn add_manual_mcp(
    state: State<'_, DesktopState>,
    name: String,
    transport: String,
    command: String,
    args: Vec<String>,
    local_url: String,
    env: HashMap<String, String>,
) -> Result<Vec<LocalMcpServerConfig>, String> {
    let cfg = LocalMcpServerConfig {
        slug: slugify(&name),
        name,
        source: "manual".into(),
        transport,
        command,
        args,
        local_url,
        env,
        encrypted_env: String::new(),
        encrypted_env_iv: String::new(),
        enabled: true,
        status: "ready".into(),
        tools: Vec::new(),
    };
    state.manager.upsert_server(cfg).await;
    Ok(state.manager.list_servers().await)
}

#[tauri::command]
async fn toggle_local_mcp(
    state: State<'_, DesktopState>,
    slug: String,
    enabled: bool,
) -> Result<Vec<LocalMcpServerConfig>, String> {
    let list = state.manager.list_servers().await;
    if let Some(mut target) = list.into_iter().find(|s| s.slug == slug) {
        target.enabled = enabled;
        state.manager.upsert_server(target).await;
    }
    Ok(state.manager.list_servers().await)
}

#[tauri::command]
async fn unlock_vault(state: State<'_, DesktopState>, passphrase: String) -> Result<bool, String> {
    let salt = state.e2ee_salt.read().await.clone();
    let v = E2eeVault::from_passphrase(&passphrase, &salt).map_err(|e| e.to_string())?;
    *state.vault.write().await = Some(v);
    Ok(true)
}

#[tauri::command]
async fn start_pairing(
    state: State<'_, DesktopState>,
    server_url: String,
    device_name: String,
) -> Result<PairingStartResult, String> {
    let salt = state.e2ee_salt.read().await.clone();
    let (code, verify_url) = start_device_pairing(&server_url, &device_name, &salt).await?;
    Ok(PairingStartResult { code, verify_url })
}

#[tauri::command]
async fn poll_pairing(server_url: String, code: String) -> Result<PairingPollResult, String> {
    match poll_device_pairing(&server_url, &code).await? {
        Some((device_id, device_token)) => Ok(PairingPollResult {
            claimed: true,
            device_id: Some(device_id),
            device_token: Some(device_token),
        }),
        None => Ok(PairingPollResult {
            claimed: false,
            device_id: None,
            device_token: None,
        }),
    }
}

#[tauri::command]
async fn connect_tunnel(
    app: AppHandle,
    state: State<'_, DesktopState>,
    server_url: String,
    device_token: String,
) -> Result<bool, String> {
    // Stop any previous tunnel
    if let Some(prev_tx) = state.tunnel_shutdown.lock().await.take() {
        let _ = prev_tx.send(true);
    }

    let (ev_tx, mut ev_rx) = mpsc::unbounded_channel::<AgentEvent>();
    let (shut_tx, shut_rx) = watch::channel(false);
    *state.tunnel_shutdown.lock().await = Some(shut_tx);

    let client = Arc::new(TunnelClient::new(
        server_url,
        device_token,
        state.policy.clone(),
        state.manager.clone(),
        state.vault.clone(),
        Some(ev_tx),
    ));

    tokio::spawn(async move {
        client.run_forever(shut_rx).await;
    });

    let app_clone = app.clone();
    tokio::spawn(async move {
        while let Some(ev) = ev_rx.recv().await {
            match ev {
                AgentEvent::Connected { device_id } => {
                    let _ = app_clone.emit("tunnel-status", serde_json::json!({ "connected": true, "deviceId": device_id }));
                }
                AgentEvent::Disconnected { reason } => {
                    let _ = app_clone.emit("tunnel-status", serde_json::json!({ "connected": false, "reason": reason }));
                }
                AgentEvent::ApprovalRequested(pending) => {
                    let _ = app_clone
                        .notification()
                        .builder()
                        .title("RelayMCP — Approval Required")
                        .body(format!("Tool '{}' on {} wants to run", pending.tool_name, pending.server_slug))
                        .show();
                    let _ = app_clone.emit(
                        "approval-requested",
                        UiPendingApproval {
                            request_id: pending.request_id,
                            server_slug: pending.server_slug,
                            tool_name: pending.tool_name,
                            arguments_preview: pending.arguments_preview,
                        },
                    );
                }
                AgentEvent::ApprovalFinished { request_id, approved } => {
                    let _ = app_clone.emit("approval-finished", serde_json::json!({ "requestId": request_id, "approved": approved }));
                }
                AgentEvent::KillSwitchChanged(active) => {
                    let _ = app_clone.emit("kill-switch", serde_json::json!({ "active": active }));
                }
                AgentEvent::ToolExecuted { server_slug, tool_name, decision } => {
                    let _ = app_clone.emit("tool-executed", serde_json::json!({ "serverSlug": server_slug, "toolName": tool_name, "decision": decision }));
                }
            }
        }
    });

    Ok(true)
}

#[tauri::command]
async fn disconnect_tunnel(state: State<'_, DesktopState>) -> Result<bool, String> {
    if let Some(tx) = state.tunnel_shutdown.lock().await.take() {
        let _ = tx.send(true);
    }
    Ok(true)
}

#[tauri::command]
async fn get_control_config(state: State<'_, DesktopState>) -> Result<ComputerControlConfig, String> {
    Ok(state.policy.get_config().await)
}

#[tauri::command]
async fn update_control_config(
    state: State<'_, DesktopState>,
    config: ComputerControlConfig,
) -> Result<bool, String> {
    state.policy.update_config(config).await;
    Ok(true)
}

#[tauri::command]
async fn set_kill_switch(state: State<'_, DesktopState>, active: bool) -> Result<bool, String> {
    state.policy.set_kill_switch(active);
    Ok(active)
}

#[tauri::command]
async fn list_pending_approvals(
    state: State<'_, DesktopState>,
) -> Result<Vec<UiPendingApproval>, String> {
    Ok(state
        .policy
        .list_pending_approvals()
        .await
        .into_iter()
        .map(|p| UiPendingApproval {
            request_id: p.request_id,
            server_slug: p.server_slug,
            tool_name: p.tool_name,
            arguments_preview: p.arguments_preview,
        })
        .collect())
}

#[tauri::command]
async fn respond_approval(
    state: State<'_, DesktopState>,
    request_id: String,
    approved: bool,
) -> Result<bool, String> {
    Ok(state
        .policy
        .resolve_approval(&request_id, approved, "desktop")
        .await)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let policy = PolicyEngine::new(ComputerControlConfig::default());
    let manager = LocalMcpManager::new(policy.clone());
    let state = DesktopState {
        policy: policy.clone(),
        manager,
        vault: Arc::new(RwLock::new(None)),
        e2ee_salt: RwLock::new(E2eeVault::generate_salt()),
        tunnel_shutdown: Mutex::new(None),
        connected_device_id: RwLock::new(None),
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .manage(state)
        .setup(move |app| {
            let open_item = MenuItem::with_id(app, "open", "Open RelayMCP", true, None::<&str>)?;
            let kill_item =
                MenuItem::with_id(app, "kill", "Toggle Emergency Kill Switch", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open_item, &kill_item, &quit_item])?;

            let policy_tray = policy.clone();
            TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("RelayMCP Desktop Agent")
                .on_menu_event(move |app_handle, event| match event.id.as_ref() {
                    "open" => {
                        if let Some(w) = app_handle.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    "kill" => {
                        let next = !policy_tray.is_kill_switch_active();
                        policy_tray.set_kill_switch(next);
                        let _ = app_handle.emit("kill-switch", serde_json::json!({ "active": next }));
                    }
                    "quit" => {
                        app_handle.exit(0);
                    }
                    _ => {}
                })
                .build(app)?;

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            scan_local_mcps,
            list_local_mcps,
            import_mcp_json,
            add_manual_mcp,
            toggle_local_mcp,
            unlock_vault,
            start_pairing,
            poll_pairing,
            connect_tunnel,
            disconnect_tunnel,
            get_control_config,
            update_control_config,
            set_kill_switch,
            list_pending_approvals,
            respond_approval,
        ])
        .run(tauri::generate_context!())
        .expect("error while running RelayMCP Desktop");
}
