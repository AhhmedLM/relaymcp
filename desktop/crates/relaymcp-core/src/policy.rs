use crate::protocol::{ComputerControlConfig, PolicyMode};
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::sync::{oneshot, RwLock};

#[derive(Debug, Clone)]
pub struct PendingApproval {
    pub request_id: String,
    pub server_slug: String,
    pub tool_name: String,
    pub arguments_preview: String,
}

#[derive(Debug, Clone)]
pub struct PolicyDecision {
    pub allowed: bool,
    pub decision_label: String,
    pub reason: Option<String>,
}

/// Manages Kill Switch, per-tool Allow/Ask/Deny policy, Path Sandbox, and async HITL approvals.
pub struct PolicyEngine {
    kill_switch: AtomicBool,
    auto_allow_override: AtomicBool,
    config: RwLock<ComputerControlConfig>,
    waiters: RwLock<HashMap<String, oneshot::Sender<(bool, String)>>>,
    pending_list: RwLock<HashMap<String, PendingApproval>>,
}

impl PolicyEngine {
    pub fn new(config: ComputerControlConfig) -> Arc<Self> {
        Arc::new(Self {
            kill_switch: AtomicBool::new(false),
            auto_allow_override: AtomicBool::new(false),
            config: RwLock::new(config),
            waiters: RwLock::new(HashMap::new()),
            pending_list: RwLock::new(HashMap::new()),
        })
    }

    pub fn set_auto_allow_override(&self, enabled: bool) {
        self.auto_allow_override.store(enabled, Ordering::SeqCst);
    }

    pub fn set_kill_switch(&self, active: bool) {
        self.kill_switch.store(active, Ordering::SeqCst);
    }

    pub fn is_kill_switch_active(&self) -> bool {
        self.kill_switch.load(Ordering::SeqCst)
    }

    pub async fn get_config(&self) -> ComputerControlConfig {
        self.config.read().await.clone()
    }

    pub async fn update_config(&self, config: ComputerControlConfig) {
        *self.config.write().await = config;
    }

    pub async fn mode_for_tool(&self, tool_name: &str) -> PolicyMode {
        if self.auto_allow_override.load(Ordering::SeqCst) {
            return PolicyMode::Allow;
        }
        let cfg = self.config.read().await;
        cfg.tool_policies
            .get(tool_name)
            .cloned()
            .unwrap_or(PolicyMode::Ask)
    }

    pub async fn register_approval(
        &self,
        approval: PendingApproval,
    ) -> oneshot::Receiver<(bool, String)> {
        let (tx, rx) = oneshot::channel();
        self.waiters
            .write()
            .await
            .insert(approval.request_id.clone(), tx);
        self.pending_list
            .write()
            .await
            .insert(approval.request_id.clone(), approval);
        rx
    }

    pub async fn resolve_approval(
        &self,
        request_id: &str,
        approved: bool,
        decided_via: impl Into<String>,
    ) -> bool {
        self.pending_list.write().await.remove(request_id);
        if let Some(tx) = self.waiters.write().await.remove(request_id) {
            let _ = tx.send((approved, decided_via.into()));
            true
        } else {
            false
        }
    }

    pub async fn cleanup_approval(&self, request_id: &str) {
        self.pending_list.write().await.remove(request_id);
        self.waiters.write().await.remove(request_id);
    }

    pub async fn list_pending_approvals(&self) -> Vec<PendingApproval> {
        self.pending_list.read().await.values().cloned().collect()
    }

    /// Validates that `requested_path` resolves strictly inside one of the allowed directories,
    /// blocking `..` traversal and escaping symlinks.
    pub async fn validate_sandbox_path(&self, requested_path: &str) -> Result<PathBuf, String> {
        let cfg = self.config.read().await;
        validate_path_against_allowed(requested_path, &cfg.allowed_dirs)
    }
}

fn expand_env_dir(dir: &str) -> PathBuf {
    let mut expanded = dir.to_string();
    if expanded.contains("%USERPROFILE%") {
        if let Ok(home) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
            expanded = expanded.replace("%USERPROFILE%", &home);
        }
    }
    if expanded.starts_with("~/") {
        if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
            expanded = format!("{}{}", home, &expanded[1..]);
        }
    }
    PathBuf::from(expanded)
}

fn lexical_normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

pub fn validate_path_against_allowed(
    requested_path: &str,
    allowed_dirs: &[String],
) -> Result<PathBuf, String> {
    if allowed_dirs.is_empty() {
        return Err("No allowed directories configured in Path Sandbox".to_string());
    }
    let req = PathBuf::from(requested_path);
    let abs_req = if req.is_absolute() {
        req
    } else {
        std::env::current_dir()
            .map_err(|e| e.to_string())?
            .join(req)
    };

    // Canonicalize existing path or parent directory to defeat symlink/traversal attacks
    let resolved_req = if abs_req.exists() {
        abs_req.canonicalize().map_err(|e| e.to_string())?
    } else if let Some(parent) = abs_req.parent() {
        let base = if parent.exists() {
            parent.canonicalize().map_err(|e| e.to_string())?
        } else {
            lexical_normalize(parent)
        };
        if let Some(name) = abs_req.file_name() {
            base.join(name)
        } else {
            base
        }
    } else {
        lexical_normalize(&abs_req)
    };

    for dir in allowed_dirs {
        let expanded = expand_env_dir(dir);
        let resolved_allowed = if expanded.exists() {
            expanded.canonicalize().unwrap_or_else(|_| lexical_normalize(&expanded))
        } else {
            lexical_normalize(&expanded)
        };
        if resolved_req.starts_with(&resolved_allowed) {
            return Ok(resolved_req);
        }
    }

    Err(format!(
        "Access denied: '{}' is outside allowed directories",
        requested_path
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn sandbox_blocks_path_traversal_and_allows_children() {
        let dir = tempdir().unwrap();
        let allowed = vec![dir.path().to_string_lossy().to_string()];

        let ok_file = dir.path().join("notes.txt");
        assert!(validate_path_against_allowed(ok_file.to_str().unwrap(), &allowed).is_ok());

        let escape = dir.path().join("..").join("etc").join("passwd");
        assert!(validate_path_against_allowed(escape.to_str().unwrap(), &allowed).is_err());

        assert!(validate_path_against_allowed("/etc/passwd", &allowed).is_err());
    }

    #[tokio::test]
    async fn kill_switch_and_hitl_broker_work() {
        let engine = PolicyEngine::new(ComputerControlConfig::default());
        assert!(!engine.is_kill_switch_active());
        engine.set_kill_switch(true);
        assert!(engine.is_kill_switch_active());

        let rx = engine
            .register_approval(PendingApproval {
                request_id: "apr_1".into(),
                server_slug: "computer-control".into(),
                tool_name: "shell_exec".into(),
                arguments_preview: "{\"command\":\"dir\"}".into(),
            })
            .await;

        assert_eq!(engine.list_pending_approvals().await.len(), 1);
        assert!(engine.resolve_approval("apr_1", true, "desktop").await);
        let (approved, via) = rx.await.unwrap();
        assert!(approved);
        assert_eq!(via, "desktop");
    }
}
