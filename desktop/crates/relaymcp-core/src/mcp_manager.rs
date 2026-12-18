use crate::computer_control::ComputerControlMcp;
use crate::policy::PolicyEngine;
use crate::protocol::{JsonRpcRequest, JsonRpcResponse, LocalMcpServerConfig, McpToolSummary};
use serde_json::json;
use std::collections::HashMap;
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::{Mutex, RwLock};

struct StdioProcessHandle {
    _child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    initialized: bool,
}

/// Manages local `stdio` MCP child processes, local `http/sse` proxies,
/// the built-in `computer-control` MCP, and the unified `gateway` aggregator.
pub struct LocalMcpManager {
    servers: RwLock<HashMap<String, LocalMcpServerConfig>>,
    stdio_procs: RwLock<HashMap<String, Arc<Mutex<StdioProcessHandle>>>>,
    http_client: reqwest::Client,
    computer_control: ComputerControlMcp,
}

impl LocalMcpManager {
    pub fn new(policy: Arc<PolicyEngine>) -> Arc<Self> {
        Arc::new(Self {
            servers: RwLock::new(HashMap::new()),
            stdio_procs: RwLock::new(HashMap::new()),
            http_client: reqwest::Client::new(),
            computer_control: ComputerControlMcp::new(policy),
        })
    }

    pub async fn upsert_server(&self, cfg: LocalMcpServerConfig) {
        let slug = cfg.slug.clone();
        self.servers.write().await.insert(slug.clone(), cfg);
        // Reset running stdio handle if config changed
        self.stdio_procs.write().await.remove(&slug);
    }

    pub async fn remove_server(&self, slug: &str) {
        self.servers.write().await.remove(slug);
        self.stdio_procs.write().await.remove(slug);
    }

    pub async fn list_servers(&self) -> Vec<LocalMcpServerConfig> {
        self.servers.read().await.values().cloned().collect()
    }

    pub async fn computer_control_inventory(&self) -> LocalMcpServerConfig {
        LocalMcpServerConfig {
            slug: "computer-control".to_string(),
            name: "Computer Control Agent".to_string(),
            source: "builtin".to_string(),
            transport: "builtin".to_string(),
            command: String::new(),
            args: Vec::new(),
            local_url: String::new(),
            env: HashMap::new(),
            encrypted_env: String::new(),
            encrypted_env_iv: String::new(),
            enabled: true,
            status: "ready".to_string(),
            tools: self.computer_control.tool_summaries().await,
        }
    }

    async fn get_or_spawn_stdio(
        &self,
        cfg: &LocalMcpServerConfig,
    ) -> Result<Arc<Mutex<StdioProcessHandle>>, String> {
        if let Some(existing) = self.stdio_procs.read().await.get(&cfg.slug) {
            return Ok(existing.clone());
        }

        let mut cmd = Command::new(&cfg.command);
        cmd.args(&cfg.args)
            .envs(&cfg.env)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to spawn local MCP '{}' ({}): {}", cfg.slug, cfg.command, e))?;
        let stdin = child.stdin.take().ok_or("Child stdin unavailable")?;
        let stdout = BufReader::new(child.stdout.take().ok_or("Child stdout unavailable")?);

        let handle = Arc::new(Mutex::new(StdioProcessHandle {
            _child: child,
            stdin,
            stdout,
            initialized: false,
        }));
        self.stdio_procs
            .write()
            .await
            .insert(cfg.slug.clone(), handle.clone());
        Ok(handle)
    }

    async fn send_stdio_rpc(
        &self,
        cfg: &LocalMcpServerConfig,
        req: &JsonRpcRequest,
    ) -> JsonRpcResponse {
        let handle = match self.get_or_spawn_stdio(cfg).await {
            Ok(h) => h,
            Err(e) => return JsonRpcResponse::err(req.id.clone(), -32005, e),
        };
        let mut guard = handle.lock().await;

        // Ensure child MCP server is initialized before non-initialize methods
        if !guard.initialized && req.method != "initialize" {
            let init_req = json!({
                "jsonrpc": "2.0",
                "id": "__relaymcp_auto_init__",
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-03-26",
                    "capabilities": {},
                    "clientInfo": { "name": "relaymcp-bridge", "version": "1.0.0" }
                }
            });
            let _ = Self::write_and_read_line(&mut guard, &init_req.to_string()).await;
            let notif = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
            let _ = guard.stdin.write_all(format!("{}\n", notif).as_bytes()).await;
            let _ = guard.stdin.flush().await;
            guard.initialized = true;
        }

        let payload = serde_json::to_string(req).unwrap_or_default();
        match Self::write_and_read_line(&mut guard, &payload).await {
            Ok(line) => {
                if req.method == "initialize" {
                    guard.initialized = true;
                }
                match serde_json::from_str::<JsonRpcResponse>(&line) {
                    Ok(mut resp) => {
                        resp.id = req.id.clone();
                        resp
                    }
                    Err(e) => JsonRpcResponse::err(
                        req.id.clone(),
                        -32700,
                        format!("Invalid JSON-RPC from local MCP '{}': {}", cfg.slug, e),
                    ),
                }
            }
            Err(e) => {
                drop(guard);
                self.stdio_procs.write().await.remove(&cfg.slug);
                JsonRpcResponse::err(req.id.clone(), -32006, e)
            }
        }
    }

    async fn write_and_read_line(
        guard: &mut StdioProcessHandle,
        line: &str,
    ) -> Result<String, String> {
        guard
            .stdin
            .write_all(format!("{}\n", line).as_bytes())
            .await
            .map_err(|e| format!("Failed writing to local MCP stdin: {}", e))?;
        guard
            .stdin
            .flush()
            .await
            .map_err(|e| format!("Failed flushing local MCP stdin: {}", e))?;

        let mut buf = String::new();
        let read_res = tokio::time::timeout(
            std::time::Duration::from_secs(110),
            guard.stdout.read_line(&mut buf),
        )
        .await
        .map_err(|_| "Local stdio MCP timed out responding".to_string())?
        .map_err(|e| format!("Failed reading from local MCP stdout: {}", e))?;

        if read_res == 0 {
            return Err("Local stdio MCP exited unexpectedly (EOF)".to_string());
        }
        Ok(buf.trim().to_string())
    }

    async fn send_http_rpc(
        &self,
        cfg: &LocalMcpServerConfig,
        req: &JsonRpcRequest,
    ) -> JsonRpcResponse {
        let resp = self
            .http_client
            .post(&cfg.local_url)
            .timeout(std::time::Duration::from_secs(110))
            .header("Accept", "application/json, text/event-stream")
            .json(req)
            .send()
            .await;

        match resp {
            Ok(r) => match r.json::<JsonRpcResponse>().await {
                Ok(parsed) => parsed,
                Err(e) => JsonRpcResponse::err(
                    req.id.clone(),
                    -32700,
                    format!("Invalid response from local HTTP MCP '{}': {}", cfg.slug, e),
                ),
            },
            Err(e) => JsonRpcResponse::err(
                req.id.clone(),
                -32007,
                format!("Failed calling local HTTP MCP '{}': {}", cfg.local_url, e),
            ),
        }
    }

    /// Dispatches a JSON-RPC request to a single MCP server (non-gateway).
    async fn dispatch_single_rpc(&self, server_slug: &str, req: &JsonRpcRequest) -> JsonRpcResponse {
        if server_slug == "computer-control" {
            return self.computer_control.handle_rpc(req).await;
        }

        let maybe_cfg = self.servers.read().await.get(server_slug).cloned();
        let Some(cfg) = maybe_cfg else {
            return JsonRpcResponse::err(
                req.id.clone(),
                -32001,
                format!("Local MCP server '{}' not registered on this device", server_slug),
            );
        };

        if !cfg.enabled {
            return JsonRpcResponse::err(
                req.id.clone(),
                -32002,
                format!("Local MCP server '{}' is disabled", server_slug),
            );
        }

        match cfg.transport.as_str() {
            "stdio" => self.send_stdio_rpc(&cfg, req).await,
            "http" | "sse" => self.send_http_rpc(&cfg, req).await,
            other => JsonRpcResponse::err(
                req.id.clone(),
                -32008,
                format!("Unsupported local transport: {}", other),
            ),
        }
    }

    /// Dispatches a JSON-RPC request to a single MCP server or the unified `gateway`.
    pub async fn dispatch_rpc(&self, server_slug: &str, req: &JsonRpcRequest) -> JsonRpcResponse {
        if server_slug == "gateway" {
            return self.handle_gateway_rpc(req).await;
        }
        self.dispatch_single_rpc(server_slug, req).await
    }

    /// Unified Device Gateway: aggregates all enabled local MCP servers + Computer Control MCP
    /// with deterministic `<serverSlug>__<toolName>` namespacing.
    async fn handle_gateway_rpc(&self, req: &JsonRpcRequest) -> JsonRpcResponse {
        match req.method.as_str() {
            "initialize" => JsonRpcResponse::ok(
                req.id.clone(),
                json!({
                    "protocolVersion": "2025-03-26",
                    "capabilities": { "tools": { "listChanged": true } },
                    "serverInfo": {
                        "name": "relaymcp-device-gateway",
                        "version": "1.0.0"
                    }
                }),
            ),
            "ping" => JsonRpcResponse::ok(req.id.clone(), json!({})),
            "tools/list" => {
                let mut combined = Vec::new();
                // 1. Built-in Computer Control tools
                let cc_list = self
                    .computer_control
                    .handle_rpc(&JsonRpcRequest {
                        jsonrpc: "2.0".into(),
                        id: Some(json!("gw_cc")),
                        method: "tools/list".into(),
                        params: None,
                    })
                    .await;
                if let Some(arr) = cc_list
                    .result
                    .as_ref()
                    .and_then(|r| r.get("tools"))
                    .and_then(|t| t.as_array())
                {
                    for t in arr {
                        let mut cloned = t.clone();
                        if let Some(name) = cloned.get("name").and_then(|n| n.as_str()) {
                            cloned["name"] = json!(format!("computer-control__{}", name));
                        }
                        combined.push(cloned);
                    }
                }

                // 2. All enabled local MCP servers
                let locals = self.list_servers().await;
                for srv in locals.into_iter().filter(|s| s.enabled) {
                    let resp = self
                        .dispatch_single_rpc(
                            &srv.slug,
                            &JsonRpcRequest {
                                jsonrpc: "2.0".into(),
                                id: Some(json!(format!("gw_{}", srv.slug))),
                                method: "tools/list".into(),
                                params: None,
                            },
                        )
                        .await;
                    if let Some(arr) = resp
                        .result
                        .as_ref()
                        .and_then(|r| r.get("tools"))
                        .and_then(|t| t.as_array())
                    {
                        for t in arr {
                            let mut cloned = t.clone();
                            if let Some(name) = cloned.get("name").and_then(|n| n.as_str()) {
                                cloned["name"] = json!(format!("{}__{}", srv.slug, name));
                            }
                            combined.push(cloned);
                        }
                    }
                }

                JsonRpcResponse::ok(req.id.clone(), json!({ "tools": combined }))
            }
            "tools/call" => {
                let mut params = req.params.clone().unwrap_or(json!({}));
                let namespaced = params
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let Some((target_slug, real_tool)) = namespaced.split_once("__") else {
                    return JsonRpcResponse::err(
                        req.id.clone(),
                        -32602,
                        "Gateway tool name must be formatted as '<serverSlug>__<toolName>'",
                    );
                };
                if target_slug == "gateway" {
                    return JsonRpcResponse::err(
                        req.id.clone(),
                        -32602,
                        "Recursive gateway invocation is not allowed",
                    );
                }
                params["name"] = json!(real_tool);
                let inner_req = JsonRpcRequest {
                    jsonrpc: "2.0".into(),
                    id: req.id.clone(),
                    method: "tools/call".into(),
                    params: Some(params),
                };
                self.dispatch_single_rpc(target_slug, &inner_req).await
            }
            other => JsonRpcResponse::err(
                req.id.clone(),
                -32601,
                format!("Gateway method not supported: {}", other),
            ),
        }
    }

    pub async fn probe_server_tools(&self, slug: &str) -> Vec<McpToolSummary> {
        let resp = self
            .dispatch_rpc(
                slug,
                &JsonRpcRequest {
                    jsonrpc: "2.0".into(),
                    id: Some(json!("probe")),
                    method: "tools/list".into(),
                    params: None,
                },
            )
            .await;
        resp.result
            .and_then(|r| r.get("tools").cloned())
            .and_then(|t| t.as_array().cloned())
            .unwrap_or_default()
            .into_iter()
            .filter_map(|t| {
                Some(McpToolSummary {
                    name: t.get("name")?.as_str()?.to_string(),
                    description: t
                        .get("description")
                        .and_then(|d| d.as_str())
                        .unwrap_or("")
                        .to_string(),
                })
            })
            .collect()
    }
}
