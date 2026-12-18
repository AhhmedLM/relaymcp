use crate::policy::PolicyEngine;
use crate::protocol::{ComputerControlConfig, JsonRpcRequest, JsonRpcResponse, McpToolSummary};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;
use sysinfo::{Disks, System};
use tokio::process::Command;

/// Built-in modular Computer Control Agent MCP server.
/// Exposes 4 independently toggleable toolsets: GUI, Shell, Filesystem, System.
pub struct ComputerControlMcp {
    policy: Arc<PolicyEngine>,
}

impl ComputerControlMcp {
    pub fn new(policy: Arc<PolicyEngine>) -> Self {
        Self { policy }
    }

    pub fn tool_definitions(cfg: &ComputerControlConfig) -> Vec<Value> {
        let mut tools = Vec::new();

        if cfg.system_enabled {
            tools.push(json!({
                "name": "system_info",
                "description": "Return OS version, hostname, CPU cores/load, RAM, and disk space.",
                "inputSchema": { "type": "object", "properties": {} }
            }));
        }

        if cfg.gui_enabled {
            tools.extend([
                json!({
                    "name": "screen_capture",
                    "description": "Capture a screenshot of the primary display (base64 PNG).",
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "displayIndex": { "type": "integer", "default": 0 }
                        }
                    }
                }),
                json!({
                    "name": "mouse_move",
                    "description": "Move the mouse cursor to absolute screen coordinates (x, y).",
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "x": { "type": "integer" },
                            "y": { "type": "integer" }
                        },
                        "required": ["x", "y"]
                    }
                }),
                json!({
                    "name": "mouse_click",
                    "description": "Click mouse button (left, right, middle) optionally at (x, y).",
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "x": { "type": "integer" },
                            "y": { "type": "integer" },
                            "button": { "type": "string", "enum": ["left", "right", "middle"], "default": "left" },
                            "doubleClick": { "type": "boolean", "default": false }
                        }
                    }
                }),
                json!({
                    "name": "mouse_scroll",
                    "description": "Scroll the mouse wheel vertically (deltaY) or horizontally (deltaX).",
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "deltaY": { "type": "integer", "default": 0 },
                            "deltaX": { "type": "integer", "default": 0 }
                        }
                    }
                }),
                json!({
                    "name": "keyboard_type",
                    "description": "Type literal text into the focused window.",
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "text": { "type": "string" }
                        },
                        "required": ["text"]
                    }
                }),
                json!({
                    "name": "keyboard_hotkey",
                    "description": "Send a key combination such as ctrl+c, alt+tab, enter, escape.",
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "keys": { "type": "string" }
                        },
                        "required": ["keys"]
                    }
                }),
                json!({
                    "name": "window_list",
                    "description": "List visible application windows on the desktop.",
                    "inputSchema": { "type": "object", "properties": {} }
                }),
                json!({
                    "name": "window_focus",
                    "description": "Focus an application window matching a title substring.",
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "title": { "type": "string" }
                        },
                        "required": ["title"]
                    }
                }),
            ]);
        }

        if cfg.shell_enabled {
            tools.extend([
                json!({
                    "name": "shell_exec",
                    "description": "Execute a PowerShell/CMD (Windows) or sh (Unix) command with timeout and output capping.",
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "command": { "type": "string" },
                            "shell": { "type": "string", "enum": ["powershell", "cmd", "sh"], "default": "powershell" },
                            "timeoutSecs": { "type": "integer", "default": 20 }
                        },
                        "required": ["command"]
                    }
                }),
                json!({
                    "name": "process_list",
                    "description": "List top running processes by memory/CPU usage.",
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "filter": { "type": "string" },
                            "limit": { "type": "integer", "default": 30 }
                        }
                    }
                }),
                json!({
                    "name": "process_kill",
                    "description": "Terminate a process by PID.",
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "pid": { "type": "integer" }
                        },
                        "required": ["pid"]
                    }
                }),
            ]);
        }

        if cfg.filesystem_enabled {
            tools.extend([
                json!({
                    "name": "fs_list",
                    "description": "List files and directories inside an allowed sandbox directory.",
                    "inputSchema": {
                        "type": "object",
                        "properties": { "path": { "type": "string" } },
                        "required": ["path"]
                    }
                }),
                json!({
                    "name": "fs_read",
                    "description": "Read a file inside an allowed sandbox directory as UTF-8 text or base64 (for images/binary files).",
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "path": { "type": "string" },
                            "maxBytes": { "type": "integer", "default": 65536 },
                            "encoding": { "type": "string", "enum": ["utf8", "base64"], "default": "utf8" }
                        },
                        "required": ["path"]
                    }
                }),
                json!({
                    "name": "fs_write",
                    "description": "Write UTF-8 text or decoded base64 bytes (raw or data URI) to a file inside an allowed sandbox directory.",
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "path": { "type": "string" },
                            "content": { "type": "string" },
                            "encoding": { "type": "string", "enum": ["utf8", "base64"], "default": "utf8" }
                        },
                        "required": ["path", "content"]
                    }
                }),
                json!({
                    "name": "fs_search",
                    "description": "Search filenames matching a substring within an allowed sandbox directory.",
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "path": { "type": "string" },
                            "query": { "type": "string" },
                            "limit": { "type": "integer", "default": 50 }
                        },
                        "required": ["path", "query"]
                    }
                }),
                json!({
                    "name": "clipboard_read",
                    "description": "Read current plain-text content from the OS clipboard.",
                    "inputSchema": { "type": "object", "properties": {} }
                }),
                json!({
                    "name": "clipboard_write",
                    "description": "Write plain-text content to the OS clipboard.",
                    "inputSchema": {
                        "type": "object",
                        "properties": { "text": { "type": "string" } },
                        "required": ["text"]
                    }
                }),
            ]);
        }

        tools
    }

    pub async fn tool_summaries(&self) -> Vec<McpToolSummary> {
        let cfg = self.policy.get_config().await;
        Self::tool_definitions(&cfg)
            .into_iter()
            .filter_map(|v| {
                let name = v.get("name")?.as_str()?.to_string();
                let description = v
                    .get("description")
                    .and_then(|d| d.as_str())
                    .unwrap_or("")
                    .to_string();
                Some(McpToolSummary { name, description })
            })
            .collect()
    }

    pub async fn handle_rpc(&self, req: &JsonRpcRequest) -> JsonRpcResponse {
        match req.method.as_str() {
            "initialize" => JsonRpcResponse::ok(
                req.id.clone(),
                json!({
                    "protocolVersion": "2025-03-26",
                    "capabilities": { "tools": { "listChanged": true } },
                    "serverInfo": {
                        "name": "relaymcp-computer-control",
                        "version": "1.0.0"
                    }
                }),
            ),
            "ping" => JsonRpcResponse::ok(req.id.clone(), json!({})),
            "tools/list" => {
                let cfg = self.policy.get_config().await;
                JsonRpcResponse::ok(
                    req.id.clone(),
                    json!({ "tools": Self::tool_definitions(&cfg) }),
                )
            }
            "tools/call" => {
                let params = req.params.clone().unwrap_or(json!({}));
                let name = params
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let args = params.get("arguments").cloned().unwrap_or(json!({}));

                match self.execute_tool(&name, &args).await {
                    Ok(content) => JsonRpcResponse::ok(
                        req.id.clone(),
                        json!({
                            "content": content,
                            "isError": false
                        }),
                    ),
                    Err(msg) => JsonRpcResponse::ok(
                        req.id.clone(),
                        json!({
                            "content": [{ "type": "text", "text": msg }],
                            "isError": true
                        }),
                    ),
                }
            }
            other => JsonRpcResponse::err(
                req.id.clone(),
                -32601,
                format!("Method not found: {}", other),
            ),
        }
    }

    async fn execute_tool(&self, name: &str, args: &Value) -> Result<Vec<Value>, String> {
        let cfg = self.policy.get_config().await;
        match name {
            // ---------------- SYSTEM MODULE ----------------
            "system_info" => {
                if !cfg.system_enabled {
                    return Err("System module is disabled".into());
                }
                let mut sys = System::new_all();
                sys.refresh_all();
                let disks = Disks::new_with_refreshed_list();
                let disk_list: Vec<Value> = disks
                    .iter()
                    .map(|d| {
                        json!({
                            "name": d.name().to_string_lossy(),
                            "mount": d.mount_point().to_string_lossy(),
                            "totalBytes": d.total_space(),
                            "availableBytes": d.available_space(),
                        })
                    })
                    .collect();
                let payload = json!({
                    "osName": System::name().unwrap_or_default(),
                    "osVersion": System::long_os_version().unwrap_or_default(),
                    "hostName": System::host_name().unwrap_or_default(),
                    "cpuCount": sys.cpus().len(),
                    "totalMemoryBytes": sys.total_memory(),
                    "usedMemoryBytes": sys.used_memory(),
                    "uptimeSecs": System::uptime(),
                    "disks": disk_list,
                });
                Ok(vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&payload).unwrap_or_default() })])
            }

            // ---------------- SHELL & PROCESS MODULE ----------------
            "shell_exec" => {
                if !cfg.shell_enabled {
                    return Err("Shell module is disabled".into());
                }
                let cmd_str = args
                    .get("command")
                    .and_then(|v| v.as_str())
                    .ok_or("Missing 'command' argument")?;
                let timeout_secs = args
                    .get("timeoutSecs")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(20)
                    .min(120);

                let mut cmd = if cfg!(target_os = "windows") {
                    let shell_kind = args.get("shell").and_then(|v| v.as_str()).unwrap_or("powershell");
                    if shell_kind == "cmd" {
                        let mut c = Command::new("cmd.exe");
                        c.args(["/C", cmd_str]);
                        c
                    } else {
                        let mut c = Command::new("powershell.exe");
                        c.args(["-NoProfile", "-NonInteractive", "-Command", cmd_str]);
                        c
                    }
                } else {
                    let mut c = Command::new("sh");
                    c.args(["-c", cmd_str]);
                    c
                };
                cmd.kill_on_drop(true);

                let output = tokio::time::timeout(Duration::from_secs(timeout_secs), cmd.output())
                    .await
                    .map_err(|_| format!("Command timed out after {}s", timeout_secs))?
                    .map_err(|e| format!("Failed to spawn shell: {}", e))?;

                let stdout = String::from_utf8_lossy(&output.stdout);
                let stderr = String::from_utf8_lossy(&output.stderr);
                let result = json!({
                    "exitCode": output.status.code(),
                    "stdout": stdout.chars().take(32_000).collect::<String>(),
                    "stderr": stderr.chars().take(16_000).collect::<String>(),
                });
                Ok(vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&result).unwrap_or_default() })])
            }

            "process_list" => {
                if !cfg.shell_enabled {
                    return Err("Shell/Process module is disabled".into());
                }
                let filter = args
                    .get("filter")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_lowercase();
                let limit = args.get("limit").and_then(|v| v.as_u64()).unwrap_or(30) as usize;
                let mut sys = System::new_all();
                sys.refresh_all();
                let mut procs: Vec<Value> = sys
                    .processes()
                    .iter()
                    .filter(|(_, p)| {
                        filter.is_empty()
                            || p.name().to_string_lossy().to_lowercase().contains(&filter)
                    })
                    .map(|(pid, p)| {
                        json!({
                            "pid": pid.as_u32(),
                            "name": p.name().to_string_lossy(),
                            "memoryBytes": p.memory(),
                            "cpuUsage": p.cpu_usage(),
                        })
                    })
                    .collect();
                procs.sort_by(|a, b| {
                    b["memoryBytes"]
                        .as_u64()
                        .unwrap_or(0)
                        .cmp(&a["memoryBytes"].as_u64().unwrap_or(0))
                });
                procs.truncate(limit);
                Ok(vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&procs).unwrap_or_default() })])
            }

            "process_kill" => {
                if !cfg.shell_enabled {
                    return Err("Shell/Process module is disabled".into());
                }
                let pid_num = args
                    .get("pid")
                    .and_then(|v| v.as_u64())
                    .ok_or("Missing 'pid' argument")? as u32;
                let mut sys = System::new_all();
                sys.refresh_all();
                let pid = sysinfo::Pid::from_u32(pid_num);
                if let Some(proc_ref) = sys.process(pid) {
                    let killed = proc_ref.kill();
                    Ok(vec![json!({ "type": "text", "text": json!({ "pid": pid_num, "killed": killed }).to_string() })])
                } else {
                    Err(format!("Process {} not found", pid_num))
                }
            }

            // ---------------- FILESYSTEM & CLIPBOARD MODULE ----------------
            "fs_list" => {
                if !cfg.filesystem_enabled {
                    return Err("Filesystem module is disabled".into());
                }
                let path = args
                    .get("path")
                    .and_then(|v| v.as_str())
                    .ok_or("Missing 'path' argument")?;
                let safe_path = self.policy.validate_sandbox_path(path).await?;
                let mut entries = Vec::new();
                let mut rd = tokio::fs::read_dir(&safe_path)
                    .await
                    .map_err(|e| e.to_string())?;
                while let Some(entry) = rd.next_entry().await.map_err(|e| e.to_string())? {
                    let meta = entry.metadata().await.ok();
                    entries.push(json!({
                        "name": entry.file_name().to_string_lossy(),
                        "path": entry.path().to_string_lossy(),
                        "isDir": meta.as_ref().map(|m| m.is_dir()).unwrap_or(false),
                        "sizeBytes": meta.as_ref().map(|m| m.len()).unwrap_or(0),
                    }));
                    if entries.len() >= 200 {
                        break;
                    }
                }
                Ok(vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&entries).unwrap_or_default() })])
            }

            "fs_read" => {
                if !cfg.filesystem_enabled {
                    return Err("Filesystem module is disabled".into());
                }
                let path = args
                    .get("path")
                    .and_then(|v| v.as_str())
                    .ok_or("Missing 'path' argument")?;
                let encoding = args
                    .get("encoding")
                    .and_then(|v| v.as_str())
                    .unwrap_or("utf8")
                    .to_lowercase();
                let is_base64 = encoding == "base64";
                let max_bytes = if is_base64 {
                    args.get("maxBytes")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(10 * 1024 * 1024)
                        .min(16 * 1024 * 1024) as usize
                } else {
                    args.get("maxBytes")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(65_536)
                        .min(262_144) as usize
                };
                let safe_path = self.policy.validate_sandbox_path(path).await?;
                let bytes = tokio::fs::read(&safe_path)
                    .await
                    .map_err(|e| e.to_string())?;
                if is_base64 {
                    if bytes.len() > max_bytes {
                        return Err(format!(
                            "File size ({} bytes) exceeds maxBytes limit ({})",
                            bytes.len(),
                            max_bytes
                        ));
                    }
                    let encoded = B64.encode(&bytes);
                    Ok(vec![json!({ "type": "text", "text": encoded })])
                } else {
                    let slice = &bytes[..bytes.len().min(max_bytes)];
                    let text = String::from_utf8_lossy(slice).to_string();
                    Ok(vec![json!({ "type": "text", "text": text })])
                }
            }

            "fs_write" => {
                if !cfg.filesystem_enabled {
                    return Err("Filesystem module is disabled".into());
                }
                let path = args
                    .get("path")
                    .and_then(|v| v.as_str())
                    .ok_or("Missing 'path' argument")?;
                let content = args
                    .get("content")
                    .and_then(|v| v.as_str())
                    .ok_or("Missing 'content' argument")?;
                let encoding = args
                    .get("encoding")
                    .and_then(|v| v.as_str())
                    .unwrap_or("utf8")
                    .to_lowercase();
                let safe_path = self.policy.validate_sandbox_path(path).await?;
                if let Some(parent) = safe_path.parent() {
                    tokio::fs::create_dir_all(parent)
                        .await
                        .map_err(|e| e.to_string())?;
                }
                let payload_bytes: Vec<u8> = match encoding.as_str() {
                    "base64" => {
                        let trimmed = content.trim();
                        let b64_part = trimmed
                            .strip_prefix("data:")
                            .and_then(|rest| rest.split_once(";base64,"))
                            .map(|(_, data)| data)
                            .unwrap_or(trimmed);
                        let compact: String = b64_part.chars().filter(|c| !c.is_whitespace()).collect();
                        B64.decode(compact.as_bytes())
                            .map_err(|e| format!("Invalid base64 content: {}", e))?
                    }
                    "utf8" | "utf-8" | "" => content.as_bytes().to_vec(),
                    other => return Err(format!("Unsupported encoding '{}'; use 'utf8' or 'base64'", other)),
                };
                tokio::fs::write(&safe_path, &payload_bytes)
                    .await
                    .map_err(|e| e.to_string())?;
                Ok(vec![json!({ "type": "text", "text": format!("Wrote {} bytes to {}", payload_bytes.len(), safe_path.display()) })])
            }

            "fs_search" => {
                if !cfg.filesystem_enabled {
                    return Err("Filesystem module is disabled".into());
                }
                let path = args
                    .get("path")
                    .and_then(|v| v.as_str())
                    .ok_or("Missing 'path' argument")?;
                let query = args
                    .get("query")
                    .and_then(|v| v.as_str())
                    .ok_or("Missing 'query' argument")?
                    .to_lowercase();
                let limit = args.get("limit").and_then(|v| v.as_u64()).unwrap_or(50) as usize;
                let safe_root = self.policy.validate_sandbox_path(path).await?;

                let mut matches = Vec::new();
                let mut stack = vec![safe_root];
                while let Some(dir) = stack.pop() {
                    if matches.len() >= limit {
                        break;
                    }
                    let Ok(mut rd) = tokio::fs::read_dir(&dir).await else { continue };
                    while let Ok(Some(entry)) = rd.next_entry().await {
                        let name = entry.file_name().to_string_lossy().to_string();
                        let p = entry.path();
                        if name.to_lowercase().contains(&query) {
                            matches.push(p.to_string_lossy().to_string());
                            if matches.len() >= limit {
                                break;
                            }
                        }
                        if entry.file_type().await.map(|t| t.is_dir()).unwrap_or(false) {
                            stack.push(p);
                        }
                    }
                }
                Ok(vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&matches).unwrap_or_default() })])
            }

            "clipboard_read" => {
                if !cfg.filesystem_enabled {
                    return Err("Filesystem/Clipboard module is disabled".into());
                }
                platform_gui::clipboard_read()
            }

            "clipboard_write" => {
                if !cfg.filesystem_enabled {
                    return Err("Filesystem/Clipboard module is disabled".into());
                }
                let text = args
                    .get("text")
                    .and_then(|v| v.as_str())
                    .ok_or("Missing 'text' argument")?;
                platform_gui::clipboard_write(text)
            }

            // ---------------- GUI / COMPUTER USE MODULE ----------------
            "screen_capture" => {
                if !cfg.gui_enabled {
                    return Err("GUI module is disabled".into());
                }
                let display_idx = args.get("displayIndex").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                platform_gui::screen_capture(display_idx)
            }

            "mouse_move" => {
                if !cfg.gui_enabled {
                    return Err("GUI module is disabled".into());
                }
                let x = args.get("x").and_then(|v| v.as_i64()).ok_or("Missing 'x'")? as i32;
                let y = args.get("y").and_then(|v| v.as_i64()).ok_or("Missing 'y'")? as i32;
                platform_gui::mouse_move(x, y)
            }

            "mouse_click" => {
                if !cfg.gui_enabled {
                    return Err("GUI module is disabled".into());
                }
                let x = args.get("x").and_then(|v| v.as_i64()).map(|v| v as i32);
                let y = args.get("y").and_then(|v| v.as_i64()).map(|v| v as i32);
                let button = args.get("button").and_then(|v| v.as_str()).unwrap_or("left");
                let double_click = args.get("doubleClick").and_then(|v| v.as_bool()).unwrap_or(false);
                platform_gui::mouse_click(x, y, button, double_click)
            }

            "mouse_scroll" => {
                if !cfg.gui_enabled {
                    return Err("GUI module is disabled".into());
                }
                let dx = args.get("deltaX").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
                let dy = args.get("deltaY").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
                platform_gui::mouse_scroll(dx, dy)
            }

            "keyboard_type" => {
                if !cfg.gui_enabled {
                    return Err("GUI module is disabled".into());
                }
                let text = args.get("text").and_then(|v| v.as_str()).ok_or("Missing 'text'")?;
                platform_gui::keyboard_type(text)
            }

            "keyboard_hotkey" => {
                if !cfg.gui_enabled {
                    return Err("GUI module is disabled".into());
                }
                let keys = args.get("keys").and_then(|v| v.as_str()).ok_or("Missing 'keys'")?;
                platform_gui::keyboard_hotkey(keys)
            }

            "window_list" => {
                if !cfg.gui_enabled {
                    return Err("GUI module is disabled".into());
                }
                platform_gui::window_list().await
            }

            "window_focus" => {
                if !cfg.gui_enabled {
                    return Err("GUI module is disabled".into());
                }
                let title = args.get("title").and_then(|v| v.as_str()).ok_or("Missing 'title'")?;
                platform_gui::window_focus(title).await
            }

            other => Err(format!("Unknown computer-control tool: {}", other)),
        }
    }
}

/// Platform-specific native GUI & clipboard bindings.
/// Full native Win32/xcap/enigo/arboard implementation on Windows; clean headless-safe fallback on Unix.
#[cfg(target_os = "windows")]
mod platform_gui {
    use arboard::Clipboard;
    use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
    use enigo::{Axis, Button, Coordinate, Direction, Enigo, Key, Keyboard, Mouse, Settings};
    use serde_json::{json, Value};
    use tokio::process::Command;
    use xcap::Monitor;

    pub fn screen_capture(display_idx: usize) -> Result<Vec<Value>, String> {
        let monitors = Monitor::all().map_err(|e| e.to_string())?;
        let mon = monitors
            .get(display_idx)
            .or_else(|| monitors.first())
            .ok_or("No display monitors detected")?;
        let img = mon.capture_image().map_err(|e| e.to_string())?;
        let mut png_bytes = Vec::new();
        let mut cursor = std::io::Cursor::new(&mut png_bytes);
        img.write_to(&mut cursor, xcap::image::ImageFormat::Png)
            .map_err(|e| e.to_string())?;
        Ok(vec![json!({
            "type": "image",
            "data": B64.encode(png_bytes),
            "mimeType": "image/png"
        })])
    }

    pub fn mouse_move(x: i32, y: i32) -> Result<Vec<Value>, String> {
        let mut enigo = Enigo::new(&Settings::default()).map_err(|e| e.to_string())?;
        enigo
            .move_mouse(x, y, Coordinate::Abs)
            .map_err(|e| e.to_string())?;
        Ok(vec![json!({ "type": "text", "text": format!("Moved mouse to ({}, {})", x, y) })])
    }

    pub fn mouse_click(
        x: Option<i32>,
        y: Option<i32>,
        button: &str,
        double_click: bool,
    ) -> Result<Vec<Value>, String> {
        let mut enigo = Enigo::new(&Settings::default()).map_err(|e| e.to_string())?;
        if let (Some(cx), Some(cy)) = (x, y) {
            enigo
                .move_mouse(cx, cy, Coordinate::Abs)
                .map_err(|e| e.to_string())?;
        }
        let btn = match button {
            "right" => Button::Right,
            "middle" => Button::Middle,
            _ => Button::Left,
        };
        enigo.button(btn, Direction::Click).map_err(|e| e.to_string())?;
        if double_click {
            enigo.button(btn, Direction::Click).map_err(|e| e.to_string())?;
        }
        Ok(vec![json!({ "type": "text", "text": format!("Clicked {} button", button) })])
    }

    pub fn mouse_scroll(dx: i32, dy: i32) -> Result<Vec<Value>, String> {
        let mut enigo = Enigo::new(&Settings::default()).map_err(|e| e.to_string())?;
        if dy != 0 {
            enigo.scroll(dy, Axis::Vertical).map_err(|e| e.to_string())?;
        }
        if dx != 0 {
            enigo.scroll(dx, Axis::Horizontal).map_err(|e| e.to_string())?;
        }
        Ok(vec![json!({ "type": "text", "text": format!("Scrolled dx={} dy={}", dx, dy) })])
    }

    pub fn keyboard_type(text: &str) -> Result<Vec<Value>, String> {
        let mut enigo = Enigo::new(&Settings::default()).map_err(|e| e.to_string())?;
        enigo.text(text).map_err(|e| e.to_string())?;
        Ok(vec![json!({ "type": "text", "text": format!("Typed {} characters", text.len()) })])
    }

    pub fn keyboard_hotkey(keys: &str) -> Result<Vec<Value>, String> {
        let mut enigo = Enigo::new(&Settings::default()).map_err(|e| e.to_string())?;
        let parts: Vec<&str> = keys.split('+').map(|s| s.trim()).filter(|s| !s.is_empty()).collect();
        let mut mapped = Vec::new();
        for p in &parts {
            let k = match p.to_lowercase().as_str() {
                "ctrl" | "control" => Key::Control,
                "alt" => Key::Alt,
                "shift" => Key::Shift,
                "win" | "meta" | "super" => Key::Meta,
                "enter" | "return" => Key::Return,
                "tab" => Key::Tab,
                "esc" | "escape" => Key::Escape,
                "backspace" => Key::Backspace,
                "delete" => Key::Delete,
                "space" => Key::Space,
                single if single.chars().count() == 1 => Key::Unicode(single.chars().next().unwrap()),
                other => return Err(format!("Unsupported key: {}", other)),
            };
            mapped.push(k);
        }
        for k in &mapped {
            enigo.key(*k, Direction::Press).map_err(|e| e.to_string())?;
        }
        for k in mapped.iter().rev() {
            enigo.key(*k, Direction::Release).map_err(|e| e.to_string())?;
        }
        Ok(vec![json!({ "type": "text", "text": format!("Sent hotkey: {}", keys) })])
    }

    pub async fn window_list() -> Result<Vec<Value>, String> {
        let out = Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-Command",
                "Get-Process | Where-Object {$_.MainWindowTitle -ne ''} | Select-Object Id,ProcessName,MainWindowTitle | ConvertTo-Json",
            ])
            .output()
            .await
            .map_err(|e| e.to_string())?;
        let text = String::from_utf8_lossy(&out.stdout).to_string();
        Ok(vec![json!({ "type": "text", "text": text })])
    }

    pub async fn window_focus(title: &str) -> Result<Vec<Value>, String> {
        let escaped = title.replace('\'', "''");
        let script = format!(
            "$ws = New-Object -ComObject WScript.Shell; $ws.AppActivate('{}')",
            escaped
        );
        let out = Command::new("powershell.exe")
            .args(["-NoProfile", "-Command", &script])
            .output()
            .await
            .map_err(|e| e.to_string())?;
        Ok(vec![json!({ "type": "text", "text": String::from_utf8_lossy(&out.stdout).trim() })])
    }

    pub fn clipboard_read() -> Result<Vec<Value>, String> {
        let mut cb = Clipboard::new().map_err(|e| e.to_string())?;
        let text = cb.get_text().map_err(|e| e.to_string())?;
        Ok(vec![json!({ "type": "text", "text": text })])
    }

    pub fn clipboard_write(text: &str) -> Result<Vec<Value>, String> {
        let mut cb = Clipboard::new().map_err(|e| e.to_string())?;
        cb.set_text(text.to_string()).map_err(|e| e.to_string())?;
        Ok(vec![json!({ "type": "text", "text": "Clipboard updated" })])
    }
}

#[cfg(not(target_os = "windows"))]
mod platform_gui {
    use serde_json::{json, Value};

    pub fn screen_capture(_display_idx: usize) -> Result<Vec<Value>, String> {
        Err("Native screen capture requires an active Windows/desktop display session".into())
    }
    pub fn mouse_move(x: i32, y: i32) -> Result<Vec<Value>, String> {
        Ok(vec![json!({ "type": "text", "text": format!("Headless mode: mouse_move({}, {}) recorded", x, y) })])
    }
    pub fn mouse_click(
        x: Option<i32>,
        y: Option<i32>,
        button: &str,
        _double_click: bool,
    ) -> Result<Vec<Value>, String> {
        Ok(vec![json!({ "type": "text", "text": format!("Headless mode: mouse_click {:?},{:?} {}", x, y, button) })])
    }
    pub fn mouse_scroll(dx: i32, dy: i32) -> Result<Vec<Value>, String> {
        Ok(vec![json!({ "type": "text", "text": format!("Headless mode: mouse_scroll({},{})", dx, dy) })])
    }
    pub fn keyboard_type(text: &str) -> Result<Vec<Value>, String> {
        Ok(vec![json!({ "type": "text", "text": format!("Headless mode: keyboard_type ({} chars)", text.len()) })])
    }
    pub fn keyboard_hotkey(keys: &str) -> Result<Vec<Value>, String> {
        Ok(vec![json!({ "type": "text", "text": format!("Headless mode: keyboard_hotkey {}", keys) })])
    }
    pub async fn window_list() -> Result<Vec<Value>, String> {
        Ok(vec![json!({ "type": "text", "text": "[]" })])
    }
    pub async fn window_focus(title: &str) -> Result<Vec<Value>, String> {
        Ok(vec![json!({ "type": "text", "text": format!("Headless mode: focus {}", title) })])
    }
    pub fn clipboard_read() -> Result<Vec<Value>, String> {
        Ok(vec![json!({ "type": "text", "text": "" })])
    }
    pub fn clipboard_write(_text: &str) -> Result<Vec<Value>, String> {
        Ok(vec![json!({ "type": "text", "text": "Headless mode: clipboard updated" })])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[tokio::test]
    async fn computer_control_executes_system_shell_and_sandboxed_fs() {
        let dir = tempdir().unwrap();
        let mut cfg = ComputerControlConfig::default();
        cfg.allowed_dirs = vec![dir.path().to_string_lossy().to_string()];

        let policy = PolicyEngine::new(cfg);
        let mcp = ComputerControlMcp::new(policy);

        // 1. tools/list
        let list_res = mcp
            .handle_rpc(&JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(1)),
                method: "tools/list".into(),
                params: None,
            })
            .await;
        let tools = list_res.result.unwrap()["tools"].as_array().unwrap().len();
        assert!(tools >= 15);

        // 2. system_info
        let sys_res = mcp
            .handle_rpc(&JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(2)),
                method: "tools/call".into(),
                params: Some(json!({ "name": "system_info", "arguments": {} })),
            })
            .await;
        assert_eq!(sys_res.result.unwrap()["isError"], false);

        // 3. fs_write & fs_read inside sandbox
        let target = dir.path().join("hello.txt");
        let w_res = mcp
            .handle_rpc(&JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(3)),
                method: "tools/call".into(),
                params: Some(json!({
                    "name": "fs_write",
                    "arguments": { "path": target.to_string_lossy(), "content": "RelayMCP Works!" }
                })),
            })
            .await;
        assert_eq!(w_res.result.unwrap()["isError"], false);

        let r_res = mcp
            .handle_rpc(&JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(4)),
                method: "tools/call".into(),
                params: Some(json!({
                    "name": "fs_read",
                    "arguments": { "path": target.to_string_lossy() }
                })),
            })
            .await;
        let text = r_res.result.unwrap()["content"][0]["text"].as_str().unwrap().to_string();
        assert_eq!(text, "RelayMCP Works!");

        // 4. fs_read outside sandbox MUST fail
        let bad_res = mcp
            .handle_rpc(&JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(5)),
                method: "tools/call".into(),
                params: Some(json!({
                    "name": "fs_read",
                    "arguments": { "path": "/etc/passwd" }
                })),
            })
            .await;
        assert_eq!(bad_res.result.unwrap()["isError"], true);
    }
}
