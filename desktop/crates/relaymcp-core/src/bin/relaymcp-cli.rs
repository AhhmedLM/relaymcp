use clap::{Parser, Subcommand};
use relaymcp_core::{
    crypto::E2eeVault,
    discovery::{discover_local_mcps, parse_mcp_config_json},
    mcp_manager::LocalMcpManager,
    policy::PolicyEngine,
    protocol::ComputerControlConfig,
    tunnel::{poll_device_pairing, start_device_pairing, TunnelClient},
};
use std::sync::Arc;
use tokio::sync::RwLock;

#[derive(Parser)]
#[command(name = "relaymcp-cli", version = "1.0.0", about = "RelayMCP Rust Desktop Agent CLI")]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Scan local Claude Desktop, Cursor, Windsurf, VS Code, Antigravity configs
    Discover,
    /// Start Device Code Flow pairing with the RelayMCP cloud platform
    Pair {
        #[arg(long)]
        server: String,
        #[arg(long, default_value = "Windows Workstation")]
        name: String,
    },
    /// Run the outbound WSS tunnel, local MCP bridge, and Computer Control MCP
    Start {
        #[arg(long)]
        server: String,
        #[arg(long)]
        token: String,
        #[arg(long, default_value_t = false)]
        discover: bool,
        #[arg(long)]
        config_file: Option<String>,
        #[arg(long)]
        passphrase: Option<String>,
        #[arg(long, default_value_t = false)]
        auto_allow_all: bool,
    },
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info".into()),
        )
        .init();

    let cli = Cli::parse();
    match cli.command {
        Commands::Discover => {
            let found = discover_local_mcps();
            println!("{}", serde_json::to_string_pretty(&found)?);
        }
        Commands::Pair { server, name } => {
            let salt = E2eeVault::generate_salt();
            let (code, url) = start_device_pairing(&server, &name, &salt).await?;
            println!("Pairing Code: {}", code);
            println!("Approve in browser: {}", url);
            loop {
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                if let Some((device_id, token)) = poll_device_pairing(&server, &code).await? {
                    println!("Paired successfully!");
                    println!("Device ID:    {}", device_id);
                    println!("Device Token: {}", token);
                    break;
                }
            }
        }
        Commands::Start {
            server,
            token,
            discover,
            config_file,
            passphrase,
            auto_allow_all,
        } => {
            let cc_cfg = ComputerControlConfig::default();
            let policy = PolicyEngine::new(cc_cfg);
            if auto_allow_all {
                policy.set_auto_allow_override(true);
            }
            let manager = LocalMcpManager::new(policy.clone());

            if discover {
                for srv in discover_local_mcps() {
                    manager.upsert_server(srv).await;
                }
            }
            if let Some(path) = config_file {
                let raw = std::fs::read_to_string(&path)?;
                for srv in parse_mcp_config_json("manual", &raw) {
                    manager.upsert_server(srv).await;
                }
            }

            let vault = if let Some(pass) = passphrase {
                let salt = E2eeVault::generate_salt();
                Some(E2eeVault::from_passphrase(&pass, &salt)?)
            } else {
                None
            };

            let client = Arc::new(TunnelClient::new(
                server,
                token,
                policy,
                manager,
                Arc::new(RwLock::new(vault)),
                None,
            ));

            let (_tx, rx) = tokio::sync::watch::channel(false);
            client.run_forever(rx).await;
        }
    }

    Ok(())
}
