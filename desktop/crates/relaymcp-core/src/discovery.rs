use crate::protocol::LocalMcpServerConfig;
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct DiscoverySource {
    pub id: &'static str,
    pub path: PathBuf,
}

/// Returns candidate MCP configuration file paths prioritized for Windows first,
/// while supporting macOS and Linux cleanly.
pub fn default_discovery_sources() -> Vec<DiscoverySource> {
    let mut sources = Vec::new();

    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            let base = PathBuf::from(&appdata);
            sources.push(DiscoverySource {
                id: "claude-desktop",
                path: base.join("Claude").join("claude_desktop_config.json"),
            });
            sources.push(DiscoverySource {
                id: "vscode",
                path: base.join("Code").join("User").join("mcp.json"),
            });
        }
        if let Ok(profile) = std::env::var("USERPROFILE") {
            let home = PathBuf::from(&profile);
            sources.push(DiscoverySource {
                id: "cursor",
                path: home.join(".cursor").join("mcp.json"),
            });
            sources.push(DiscoverySource {
                id: "windsurf",
                path: home.join(".codeium").join("windsurf").join("mcp_config.json"),
            });
            sources.push(DiscoverySource {
                id: "antigravity",
                path: home.join(".gemini").join("antigravity").join("mcp_config.json"),
            });
            sources.push(DiscoverySource {
                id: "claude-code",
                path: home.join(".claude.json"),
            });
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(home_str) = std::env::var("HOME") {
            let home = PathBuf::from(&home_str);
            sources.push(DiscoverySource {
                id: "claude-desktop",
                path: home
                    .join("Library")
                    .join("Application Support")
                    .join("Claude")
                    .join("claude_desktop_config.json"),
            });
            sources.push(DiscoverySource {
                id: "cursor",
                path: home.join(".cursor").join("mcp.json"),
            });
            sources.push(DiscoverySource {
                id: "windsurf",
                path: home.join(".codeium").join("windsurf").join("mcp_config.json"),
            });
            sources.push(DiscoverySource {
                id: "vscode",
                path: home
                    .join("Library")
                    .join("Application Support")
                    .join("Code")
                    .join("User")
                    .join("mcp.json"),
            });
            sources.push(DiscoverySource {
                id: "antigravity",
                path: home.join(".gemini").join("antigravity").join("mcp_config.json"),
            });
            sources.push(DiscoverySource {
                id: "claude-code",
                path: home.join(".claude.json"),
            });
        }
    }

    #[cfg(target_os = "linux")]
    {
        if let Ok(home_str) = std::env::var("HOME") {
            let home = PathBuf::from(&home_str);
            sources.push(DiscoverySource {
                id: "claude-desktop",
                path: home.join(".config").join("Claude").join("claude_desktop_config.json"),
            });
            sources.push(DiscoverySource {
                id: "cursor",
                path: home.join(".cursor").join("mcp.json"),
            });
            sources.push(DiscoverySource {
                id: "windsurf",
                path: home.join(".codeium").join("windsurf").join("mcp_config.json"),
            });
            sources.push(DiscoverySource {
                id: "vscode",
                path: home.join(".config").join("Code").join("User").join("mcp.json"),
            });
            sources.push(DiscoverySource {
                id: "antigravity",
                path: home.join(".gemini").join("antigravity").join("mcp_config.json"),
            });
            sources.push(DiscoverySource {
                id: "claude-code",
                path: home.join(".claude.json"),
            });
        }
    }

    sources
}

pub fn slugify(name: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in name.to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            out.push(ch);
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "mcp-server".to_string()
    } else {
        trimmed.chars().take(60).collect()
    }
}

/// Parses standard `mcpServers` or VS Code `servers` JSON configuration blocks.
pub fn parse_mcp_config_json(source_id: &str, json_str: &str) -> Vec<LocalMcpServerConfig> {
    let parsed: Value = match serde_json::from_str(json_str) {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };

    let servers_map = parsed
        .get("mcpServers")
        .and_then(|v| v.as_object())
        .or_else(|| parsed.get("servers").and_then(|v| v.as_object()));

    let Some(map) = servers_map else {
        return Vec::new();
    };

    let mut result = Vec::new();
    for (name, def) in map {
        let Some(obj) = def.as_object() else { continue };
        let url = obj
            .get("url")
            .or_else(|| obj.get("serverUrl"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let command = obj
            .get("command")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        if url.is_empty() && command.is_empty() {
            continue;
        }

        let transport = if !url.is_empty() {
            let explicit = obj.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if explicit == "sse" || url.ends_with("/sse") {
                "sse".to_string()
            } else {
                "http".to_string()
            }
        } else {
            "stdio".to_string()
        };

        let args = obj
            .get("args")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|item| item.as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_default();

        let mut env = HashMap::new();
        if let Some(env_obj) = obj.get("env").and_then(|v| v.as_object()) {
            for (k, v) in env_obj {
                if let Some(s) = v.as_str() {
                    env.insert(k.clone(), s.to_string());
                }
            }
        }

        result.push(LocalMcpServerConfig {
            slug: slugify(name),
            name: name.clone(),
            source: source_id.to_string(),
            transport,
            command,
            args,
            local_url: url,
            env,
            encrypted_env: String::new(),
            encrypted_env_iv: String::new(),
            enabled: true,
            status: "ready".to_string(),
            tools: Vec::new(),
        });
    }
    result
}

pub fn discover_from_paths(sources: &[DiscoverySource]) -> Vec<LocalMcpServerConfig> {
    let mut found = Vec::new();
    let mut seen_slugs = std::collections::HashSet::new();

    for src in sources {
        if !Path::new(&src.path).exists() {
            continue;
        }
        if let Ok(content) = std::fs::read_to_string(&src.path) {
            for mut srv in parse_mcp_config_json(src.id, &content) {
                if seen_slugs.contains(&srv.slug) {
                    srv.slug = slugify(&format!("{}-{}", srv.slug, src.id));
                }
                seen_slugs.insert(srv.slug.clone());
                found.push(srv);
            }
        }
    }
    found
}

pub fn discover_local_mcps() -> Vec<LocalMcpServerConfig> {
    discover_from_paths(&default_discovery_sources())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_claude_and_vscode_mcp_configs() {
        let claude_json = r#"{
          "mcpServers": {
            "GitHub Local": {
              "command": "npx",
              "args": ["-y", "@modelcontextprotocol/server-github"],
              "env": { "GITHUB_PERSONAL_ACCESS_TOKEN": "ghp_secret" }
            },
            "Local RAG": {
              "url": "http://127.0.0.1:4100/mcp"
            }
          }
        }"#;

        let parsed = parse_mcp_config_json("claude-desktop", claude_json);
        assert_eq!(parsed.len(), 2);
        let gh = parsed.iter().find(|s| s.slug == "github-local").unwrap();
        assert_eq!(gh.transport, "stdio");
        assert_eq!(gh.command, "npx");
        assert_eq!(gh.env.get("GITHUB_PERSONAL_ACCESS_TOKEN").unwrap(), "ghp_secret");

        let rag = parsed.iter().find(|s| s.slug == "local-rag").unwrap();
        assert_eq!(rag.transport, "http");
        assert_eq!(rag.local_url, "http://127.0.0.1:4100/mcp");

        let vscode_json = r#"{
          "servers": {
            "sqlite": { "command": "uvx", "args": ["mcp-server-sqlite"] }
          }
        }"#;
        let vs = parse_mcp_config_json("vscode", vscode_json);
        assert_eq!(vs.len(), 1);
        assert_eq!(vs[0].slug, "sqlite");
    }
}
