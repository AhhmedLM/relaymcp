import { randomId } from './store.js';

/**
 * RelayBus abstraction for routing Remote MCP JSON-RPC calls to connected
 * local desktop agents over outbound WebSockets.
 *
 * v1 uses InMemoryRelayBus (ideal for single-instance Cloud Run Starter Tier).
 * Swapping to Redis/PubSub later only requires replacing this class.
 */
export class InMemoryRelayBus {
  constructor({ store, defaultTimeoutMs = 120_000, hitlTimeoutMs = 150_000 } = {}) {
    this.store = store;
    this.defaultTimeoutMs = defaultTimeoutMs;
    this.hitlTimeoutMs = hitlTimeoutMs;
    /** @type {Map<string, { ws: any, deviceId: string, ownerId: string, connectedAt: string, lastHeartbeatAt: number }>} */
    this.connections = new Map();
    /** @type {Map<string, { deviceId: string, resolve: Function, reject: Function, timer: any, startedAt: number, serverSlug: string }>} */
    this.pendingRequests = new Map();
    /** @type {Map<string, { deviceId: string, ownerId: string, serverSlug: string, reqId?: string }>} */
    this.activeApprovals = new Map();
  }

  isDeviceOnline(deviceId) {
    const conn = this.connections.get(deviceId);
    return Boolean(conn && conn.ws && conn.ws.readyState === 1);
  }

  getOnlineDeviceIds() {
    return Array.from(this.connections.keys()).filter((id) => this.isDeviceOnline(id));
  }

  async registerConnection({ deviceId, ownerId, ws }) {
    const prev = this.connections.get(deviceId);
    if (prev && prev.ws && prev.ws !== ws) {
      try {
        prev.ws.close(4001, 'Replaced by newer connection');
      } catch {
        // ignore close error
      }
    }

    const nowIso = new Date().toISOString();
    this.connections.set(deviceId, {
      ws,
      deviceId,
      ownerId,
      connectedAt: nowIso,
      lastHeartbeatAt: Date.now(),
    });

    await this.store.updateDoc('devices', deviceId, {
      status: 'online',
      lastSeenAt: nowIso,
    });
  }

  async unregisterConnection(deviceId, ws) {
    const cur = this.connections.get(deviceId);
    if (cur && cur.ws === ws) {
      this.connections.delete(deviceId);
      // Reject all pending requests for this device
      for (const [reqId, pending] of this.pendingRequests.entries()) {
        if (pending.deviceId === deviceId) {
          clearTimeout(pending.timer);
          this.pendingRequests.delete(reqId);
          pending.reject(new Error('Desktop device disconnected while processing MCP request'));
        }
      }
      try {
        await this.store.updateDoc('devices', deviceId, {
          status: 'offline',
          lastSeenAt: new Date().toISOString(),
        });
      } catch {
        // Device might have been deleted
      }
    }
  }

  disconnectDevice(deviceId, reason = 'Disconnected by server') {
    const cur = this.connections.get(deviceId);
    if (cur && cur.ws) {
      try {
        cur.ws.close(4002, reason);
      } catch {
        // ignore
      }
      this.connections.delete(deviceId);
    }
  }

  touchHeartbeat(deviceId) {
    const cur = this.connections.get(deviceId);
    if (cur) {
      cur.lastHeartbeatAt = Date.now();
    }
  }

  async handleAgentFrame(deviceId, ownerId, frame) {
    if (!frame || typeof frame !== 'object') return;

    switch (frame.type) {
      case 'heartbeat': {
        this.touchHeartbeat(deviceId);
        this.sendToDevice(deviceId, { type: 'heartbeat_ack', ts: Date.now() });
        break;
      }

      case 'sync_inventory': {
        const servers = Array.isArray(frame.servers) ? frame.servers : [];
        const nowIso = new Date().toISOString();
        for (const srv of servers) {
          if (!srv.slug) continue;
          const docId = `${deviceId}__${srv.slug}`;
          await this.store.setDoc(
            'mcpServers',
            docId,
            {
              ownerId,
              deviceId,
              slug: srv.slug,
              name: String(srv.name || srv.slug).slice(0, 100),
              source: String(srv.source || 'manual').slice(0, 40),
              transport: srv.transport || 'stdio',
              command: srv.command ? String(srv.command).slice(0, 500) : '',
              args: Array.isArray(srv.args) ? srv.args.map(String).slice(0, 50) : [],
              localUrl: srv.localUrl ? String(srv.localUrl).slice(0, 500) : '',
              encryptedEnv: srv.encryptedEnv ? String(srv.encryptedEnv).slice(0, 16000) : '',
              encryptedEnvIv: srv.encryptedEnvIv ? String(srv.encryptedEnvIv).slice(0, 64) : '',
              enabled: srv.enabled !== false,
              status: srv.status || 'ready',
              tools: Array.isArray(srv.tools) ? srv.tools.slice(0, 200) : [],
              updatedAt: nowIso,
            },
            { merge: true }
          );
        }
        if (frame.computerControlConfig && typeof frame.computerControlConfig === 'object') {
          await this.store.updateDoc('devices', deviceId, {
            computerControlConfig: frame.computerControlConfig,
            killSwitchActive: Boolean(frame.killSwitchActive),
            lastSeenAt: nowIso,
          });
        }
        this.sendToDevice(deviceId, { type: 'sync_inventory_ack', count: servers.length });
        break;
      }

      case 'mcp_response': {
        const pending = this.pendingRequests.get(frame.reqId);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.pendingRequests.delete(frame.reqId);
        pending.resolve({
          rpc: frame.rpc,
          decision: frame.decision || 'allowed',
          durationMs: Date.now() - pending.startedAt,
        });
        break;
      }

      case 'approval_request': {
        const requestId = frame.requestId || randomId('apr');
        const nowIso = new Date().toISOString();
        this.activeApprovals.set(requestId, {
          deviceId,
          ownerId,
          serverSlug: frame.serverSlug || 'computer-control',
          reqId: frame.reqId,
        });
        // Extend pending request timeout while waiting for Human-in-the-Loop approval
        if (frame.reqId && this.pendingRequests.has(frame.reqId)) {
          const pending = this.pendingRequests.get(frame.reqId);
          clearTimeout(pending.timer);
          pending.timer = setTimeout(() => {
            this.pendingRequests.delete(frame.reqId);
            pending.reject(new Error('Timed out waiting for Human-in-the-Loop approval'));
          }, this.hitlTimeoutMs);
        }

        await this.store.setDoc('approvalRequests', requestId, {
          ownerId,
          deviceId,
          serverSlug: String(frame.serverSlug || 'computer-control').slice(0, 64),
          toolName: String(frame.toolName || 'unknown').slice(0, 128),
          argumentsPreview: String(frame.argumentsPreview || '{}').slice(0, 4000),
          status: 'pending',
          decidedVia: '',
          createdAt: nowIso,
          decidedAt: '',
        });
        break;
      }

      case 'approval_resolved': {
        if (!frame.requestId) return;
        const status = frame.approved ? 'approved' : frame.expired ? 'expired' : 'denied';
        await this.store.updateDoc('approvalRequests', frame.requestId, {
          status,
          decidedVia: frame.decidedVia || 'desktop',
          decidedAt: new Date().toISOString(),
        });
        this.activeApprovals.delete(frame.requestId);
        break;
      }

      case 'kill_switch_ack': {
        await this.store.updateDoc('devices', deviceId, {
          killSwitchActive: Boolean(frame.active),
          lastSeenAt: new Date().toISOString(),
        });
        break;
      }

      default:
        break;
    }
  }

  sendToDevice(deviceId, payload) {
    const conn = this.connections.get(deviceId);
    if (!conn || !conn.ws || conn.ws.readyState !== 1) {
      return false;
    }
    conn.ws.send(JSON.stringify(payload));
    return true;
  }

  sendRpcRequest(deviceId, { serverSlug, rpc, meta = {}, timeoutMs }) {
    if (!this.isDeviceOnline(deviceId)) {
      return Promise.reject(new Error('Target desktop device is offline'));
    }
    const reqId = randomId('req');
    const startedAt = Date.now();
    const effectiveTimeout = timeoutMs || this.defaultTimeoutMs;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(reqId);
        reject(new Error(`MCP request timed out after ${effectiveTimeout}ms`));
      }, effectiveTimeout);

      this.pendingRequests.set(reqId, {
        deviceId,
        serverSlug,
        resolve,
        reject,
        timer,
        startedAt,
      });

      const ok = this.sendToDevice(deviceId, {
        type: 'mcp_request',
        reqId,
        serverSlug,
        rpc,
        meta,
      });
      if (!ok) {
        clearTimeout(timer);
        this.pendingRequests.delete(reqId);
        reject(new Error('Failed to send MCP frame over device WebSocket'));
      }
    });
  }

  forwardApprovalDecision(deviceId, { requestId, approved, decidedVia = 'web' }) {
    this.activeApprovals.delete(requestId);
    return this.sendToDevice(deviceId, {
      type: 'approval_decision',
      requestId,
      approved: Boolean(approved),
      decidedVia,
    });
  }

  sendKillSwitch(deviceId, active) {
    return this.sendToDevice(deviceId, {
      type: 'kill_switch',
      active: Boolean(active),
    });
  }

  sendConfigUpdate(deviceId, config) {
    return this.sendToDevice(deviceId, {
      type: 'config_update',
      config,
    });
  }
}
