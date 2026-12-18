use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JsonRpcRequest {
    pub jsonrpc: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<Value>,
    pub method: String,
    #[serde(default)]
    pub params: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JsonRpcError {
    pub code: i64,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JsonRpcResponse {
    pub jsonrpc: String,
    pub id: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<JsonRpcError>,
}

impl JsonRpcResponse {
    pub fn ok(id: Option<Value>, result: Value) -> Self {
        Self {
            jsonrpc: "2.0".to_string(),
            id,
            result: Some(result),
            error: None,
        }
    }

    pub fn err(id: Option<Value>, code: i64, message: impl Into<String>) -> Self {
        Self {
            jsonrpc: "2.0".to_string(),
            id,
            result: None,
            error: Some(JsonRpcError {
                code,
                message: message.into(),
                data: None,
            }),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PolicyMode {
    Allow,
    Ask,
    Deny,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComputerControlConfig {
    pub gui_enabled: bool,
    pub shell_enabled: bool,
    pub filesystem_enabled: bool,
    pub system_enabled: bool,
    #[serde(default)]
    pub allowed_dirs: Vec<String>,
    #[serde(default)]
    pub tool_policies: HashMap<String, PolicyMode>,
}

impl Default for ComputerControlConfig {
    fn default() -> Self {
        let mut policies = HashMap::new();
        for tool in [
            "system_info",
            "window_list",
            "fs_list",
            "fs_read",
            "fs_search",
            "clipboard_read",
            "process_list",
        ] {
            policies.insert(tool.to_string(), PolicyMode::Allow);
        }
        for tool in [
            "screen_capture",
            "mouse_move",
            "mouse_click",
            "mouse_scroll",
            "keyboard_type",
            "keyboard_hotkey",
            "window_focus",
            "shell_exec",
            "process_kill",
            "fs_write",
            "clipboard_write",
        ] {
            policies.insert(tool.to_string(), PolicyMode::Ask);
        }

        let default_dirs = if cfg!(target_os = "windows") {
            vec![
                "%USERPROFILE%\\Documents".to_string(),
                "%USERPROFILE%\\Desktop".to_string(),
            ]
        } else {
            vec!["/tmp".to_string()]
        };

        Self {
            gui_enabled: true,
            shell_enabled: true,
            filesystem_enabled: true,
            system_enabled: true,
            allowed_dirs: default_dirs,
            tool_policies: policies,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolSummary {
    pub name: String,
    #[serde(default)]
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalMcpServerConfig {
    pub slug: String,
    pub name: String,
    pub source: String,
    pub transport: String, // "stdio" | "http" | "sse" | "builtin"
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub local_url: String,
    /// Plaintext env kept locally in memory / decrypted from vault (never sent raw to cloud)
    #[serde(skip_serializing_if = "HashMap::is_empty", default)]
    pub env: HashMap<String, String>,
    /// E2EE ciphertext synced to Firestore
    #[serde(default)]
    pub encrypted_env: String,
    #[serde(default)]
    pub encrypted_env_iv: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_ready")]
    pub status: String,
    #[serde(default)]
    pub tools: Vec<McpToolSummary>,
}

fn default_true() -> bool {
    true
}

fn default_ready() -> String {
    "ready".to_string()
}

/// Wire frames exchanged over `/ws/agent` between Rust Desktop Client and Cloud Run Relay
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum TunnelFrame {
    Welcome {
        #[serde(rename = "deviceId")]
        device_id: String,
        #[serde(rename = "ownerId")]
        owner_id: String,
        #[serde(rename = "killSwitchActive", default)]
        kill_switch_active: bool,
        #[serde(rename = "computerControlConfig", default)]
        computer_control_config: Option<Value>,
    },
    Heartbeat {
        ts: i64,
    },
    HeartbeatAck {
        ts: i64,
    },
    SyncInventory {
        servers: Vec<Value>,
        #[serde(rename = "computerControlConfig")]
        computer_control_config: ComputerControlConfig,
        #[serde(rename = "killSwitchActive")]
        kill_switch_active: bool,
    },
    SyncInventoryAck {
        count: usize,
    },
    McpRequest {
        #[serde(rename = "reqId")]
        req_id: String,
        #[serde(rename = "serverSlug")]
        server_slug: String,
        rpc: JsonRpcRequest,
        #[serde(default)]
        meta: Value,
    },
    McpResponse {
        #[serde(rename = "reqId")]
        req_id: String,
        rpc: JsonRpcResponse,
        decision: String,
    },
    ApprovalRequest {
        #[serde(rename = "requestId")]
        request_id: String,
        #[serde(rename = "reqId")]
        req_id: String,
        #[serde(rename = "serverSlug")]
        server_slug: String,
        #[serde(rename = "toolName")]
        tool_name: String,
        #[serde(rename = "argumentsPreview")]
        arguments_preview: String,
    },
    ApprovalDecision {
        #[serde(rename = "requestId")]
        request_id: String,
        approved: bool,
        #[serde(rename = "decidedVia", default)]
        decided_via: String,
    },
    ApprovalResolved {
        #[serde(rename = "requestId")]
        request_id: String,
        approved: bool,
        expired: bool,
        #[serde(rename = "decidedVia")]
        decided_via: String,
    },
    KillSwitch {
        active: bool,
    },
    KillSwitchAck {
        active: bool,
    },
    ConfigUpdate {
        config: ComputerControlConfig,
    },
    Error {
        message: String,
    },
}
