# RelayMCP

**RelayMCP** is a multi-user SaaS platform and Windows-first Rust desktop client that turns any local **MCP (Model Context Protocol)** server (`stdio` or local `HTTP/SSE`) into a secure **Remote MCP** endpoint hosted on Google Cloud Run — complete with a built-in modular **Computer Control Agent MCP**.

> **Live Platform:** https://relaymcp-1011572866179.europe-west2.run.app

---

## Key Features

- **Remote MCP Gateway (Streamable HTTP + Legacy SSE)**
  - Dedicated URL per local MCP server: `/mcp/:deviceId/:serverSlug`
  - Unified Device Gateway aggregating all enabled MCP servers with `<serverSlug>__<toolName>` namespacing: `/mcp/:deviceId/gateway`
- **Dual Remote Authentication**
  - Full **OAuth 2.1 Authorization Server** (RFC 9728, RFC 8414, RFC 7591 Dynamic Client Registration, PKCE `S256`, refresh token rotation) for Claude.ai, ChatGPT Connectors, and standard MCP clients.
  - Scoped **Bearer API Keys** (`rmcp_live_...`) per device/server for Cursor, Claude Code, Antigravity, and custom agents.
- **Rust + Tauri v2 Desktop Client (`desktop/`)**
  - Encrypted outbound WebSocket tunnel (`WSS`) — zero port forwarding or firewall rules required.
  - **Auto-Discovery** of local MCP configs on Windows (Claude Desktop, Cursor, Windsurf, VS Code, Antigravity, Claude Code) + manual registration & JSON import.
  - **Client-Side E2EE Sync (`AES-256-GCM` + `Argon2id`)** for local MCP environment variables and secrets.
- **Built-in Modular Computer Control Agent MCP**
  - 4 independently toggleable modules: **GUI** (screenshots, mouse, keyboard, windows), **Shell & Processes** (PowerShell/CMD/sh), **Filesystem & Clipboard** (strict Path Sandbox), and **System Telemetry**.
  - **Human-in-the-Loop (HITL)** per-tool policy matrix (`allow` / `ask` / `deny`) with live desktop & web approval popups, an instant **Emergency Kill Switch**, and immutable **Audit Logs**.
- **Bilingual Dark UI**: Arabic (RTL) & English (LTR) with instant language switcher.

---

## Repository Structure

```text
.
├── server.js                    # Cloud Run HTTP + WebSocket server
├── server/
│   ├── store.js                 # Firestore Admin SDK store
│   ├── relayBus.js              # Outbound WSS relay abstraction (InMemoryRelayBus)
│   ├── mcpGateway.js            # Streamable HTTP + Legacy SSE Remote MCP gateway
│   ├── oauth2.js                # OAuth 2.1 (DCR + PKCE S256 + Rotation)
│   └── api.js                   # Device pairing, API keys, HITL, Kill Switch, E2EE sync
├── src/                         # Bilingual React + TypeScript cloud dashboard
├── firestore.rules              # Audited Firestore security rules
├── firebase-blueprint.json      # Firestore data model schema
├── tests/                       # Server, OAuth 2.1, and live Rust-to-Cloud E2E tests
└── desktop/                     # Rust Cargo Workspace + Tauri v2 Windows Desktop App
    ├── crates/relaymcp-core/    # Core Rust engine + relaymcp-cli binary
    ├── src-tauri/               # Tauri v2 shell (System Tray, notifications, IPC)
    └── src/                     # Bilingual React desktop UI
```

---

## Quick Start

### 1. Run Tests
```bash
# Rust core tests & CLI build
cd desktop && cargo test -p relaymcp-core && cargo build -p relaymcp-core --bin relaymcp-cli

# Cloud server + Live Rust-to-Cloud E2E tests
cd .. && npm install && npm test
```

### 2. Run the Rust Desktop Agent (CLI)
```bash
# Pair your computer using Device Code Flow
relaymcp-cli pair --server https://relaymcp-1011572866179.europe-west2.run.app --name "My-Windows-PC"

# Auto-discover local MCPs and open the encrypted outbound tunnel
relaymcp-cli start --server https://relaymcp-1011572866179.europe-west2.run.app --token <DEVICE_TOKEN> --discover
```

### 3. Build Windows Desktop Installer (`.msi` / `.exe`)
```bash
cd desktop
npm install
npm run tauri build
```
Or download pre-built Windows installers directly from **GitHub Releases**!
