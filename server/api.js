import crypto from 'node:crypto';
import express from 'express';
import { randomId, randomToken, sha256 } from './store.js';

function generatePairingCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(8);
  let raw = '';
  for (let i = 0; i < 8; i++) {
    raw += alphabet[bytes[i] % alphabet.length];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

function defaultComputerControlConfig(os = 'windows') {
  const allowedDirs =
    os === 'windows'
      ? ['%USERPROFILE%\\Documents', '%USERPROFILE%\\Desktop']
      : ['/tmp'];
  return {
    guiEnabled: true,
    shellEnabled: true,
    filesystemEnabled: true,
    systemEnabled: true,
    allowedDirs,
    toolPolicies: {
      system_info: 'allow',
      window_list: 'allow',
      fs_list: 'allow',
      fs_read: 'allow',
      fs_search: 'allow',
      clipboard_read: 'allow',
      screen_capture: 'ask',
      mouse_move: 'ask',
      mouse_click: 'ask',
      mouse_scroll: 'ask',
      keyboard_type: 'ask',
      keyboard_hotkey: 'ask',
      window_focus: 'ask',
      shell_exec: 'ask',
      process_list: 'allow',
      process_kill: 'ask',
      fs_write: 'ask',
      clipboard_write: 'ask',
    },
  };
}

export function createApiRouter({ store, relayBus, colabBridge, requireFirebaseUser }) {
  const router = express.Router();

  // Healthcheck
  router.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'relaymcp-cloud',
      onlineDevices: relayBus.getOnlineDeviceIds().length,
      colabEnabled: Boolean(colabBridge),
      timestamp: new Date().toISOString(),
    });
  });

  // ---------------------------------------------------------------------------
  // 0. Google Colab Cloud MCP Integration
  // ---------------------------------------------------------------------------
  if (colabBridge) {
    router.get('/api/colab/status', requireFirebaseUser, async (req, res) => {
      try {
        const conn = await colabBridge.getConnection(req.user.uid);
        if (!conn || !conn.accessToken) {
          return res.json({
            connected: false,
            email: '',
            deviceId: '',
            expiresAt: '',
            mcpUrl: '',
            tools: [],
          });
        }
        const proto = (req.headers['x-forwarded-proto'] || req.protocol || 'https')
          .toString()
          .split(',')[0]
          .trim();
        const host = (req.headers['x-forwarded-host'] || req.headers.host || 'localhost:8080')
          .toString()
          .split(',')[0]
          .trim();
        const origin = `${proto}://${host}`;
        const deviceId = conn.deviceId;
        const srv = deviceId ? await store.getDoc('mcpServers', `${deviceId}__colab`) : null;
        return res.json({
          connected: true,
          email: conn.email || '',
          deviceId: deviceId || '',
          expiresAt: conn.expiresAt || '',
          mcpUrl: deviceId ? `${origin}/mcp/${deviceId}/colab` : '',
          tools: srv?.tools || [],
        });
      } catch (err) {
        return res.status(500).json({ error: err.message });
      }
    });

    router.post('/api/colab/auth/start', requireFirebaseUser, async (req, res) => {
      try {
        const result = await colabBridge.startAuth(req.user.uid, req.body || {});
        return res.json(result);
      } catch (err) {
        return res.status(500).json({ error: err.message });
      }
    });

    router.post('/api/colab/auth/complete', requireFirebaseUser, async (req, res) => {
      try {
        const result = await colabBridge.completeAuth(req.user.uid, req.body || {});
        return res.json(result);
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
    });

    router.post('/api/colab/disconnect', requireFirebaseUser, async (req, res) => {
      try {
        const result = await colabBridge.disconnect(req.user.uid);
        return res.json(result);
      } catch (err) {
        return res.status(500).json({ error: err.message });
      }
    });
  }

  // ---------------------------------------------------------------------------
  // 1. Device Code Flow Pairing (Rust Desktop Client <-> Cloud Dashboard)
  // ---------------------------------------------------------------------------
  router.post('/api/pairing/init', async (req, res) => {
    try {
      const deviceName = String(req.body?.deviceName || 'Windows PC').slice(0, 100);
      const rawOs = String(req.body?.os || 'windows').toLowerCase();
      const os = ['windows', 'macos', 'linux'].includes(rawOs) ? rawOs : 'windows';
      const e2eeSalt = String(req.body?.e2eeSalt || randomToken(16)).slice(0, 128);
      const code = generatePairingCode();
      const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();

      await store.setDoc('pairingSessions', code, {
        code,
        deviceName,
        os,
        e2eeSalt,
        status: 'pending',
        ownerId: '',
        deviceId: '',
        issuedToken: '',
        expiresAt,
      });

      return res.status(201).json({
        code,
        expiresAt,
        verificationPath: `/?pair=${code}`,
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  router.post('/api/pairing/claim', requireFirebaseUser, async (req, res) => {
    try {
      const code = String(req.body?.code || '').trim().toUpperCase();
      if (!code) return res.status(400).json({ error: 'Pairing code is required' });

      const session = await store.getDoc('pairingSessions', code);
      if (!session || session.status !== 'pending') {
        return res.status(404).json({ error: 'Pairing code not found or already claimed' });
      }
      if (new Date(session.expiresAt).getTime() < Date.now()) {
        await store.updateDoc('pairingSessions', code, { status: 'expired' });
        return res.status(410).json({ error: 'Pairing code expired' });
      }

      const deviceId = randomId('dev');
      const deviceToken = `rmcp_dev_${randomToken(32)}`;
      const nowIso = new Date().toISOString();
      const finalName = String(req.body?.deviceName || session.deviceName || 'Windows PC').slice(0, 100);

      await store.setDoc('devices', deviceId, {
        ownerId: req.user.uid,
        name: finalName,
        os: session.os || 'windows',
        status: 'offline',
        gatewayEnabled: true,
        killSwitchActive: false,
        e2eeSalt: session.e2eeSalt || '',
        deviceTokenHash: sha256(deviceToken),
        computerControlConfig: defaultComputerControlConfig(session.os),
        lastSeenAt: nowIso,
        createdAt: nowIso,
      });

      // Seed the built-in Computer Control Agent MCP entry
      await store.setDoc('mcpServers', `${deviceId}__computer-control`, {
        ownerId: req.user.uid,
        deviceId,
        slug: 'computer-control',
        name: 'Computer Control Agent',
        source: 'builtin',
        transport: 'builtin',
        command: '',
        args: [],
        localUrl: '',
        encryptedEnv: '',
        encryptedEnvIv: '',
        enabled: true,
        status: 'ready',
        tools: [
          { name: 'screen_capture', description: 'Capture desktop screen image' },
          { name: 'mouse_click', description: 'Move and click mouse cursor' },
          { name: 'keyboard_type', description: 'Type text or send hotkey shortcut' },
          { name: 'window_list', description: 'List open application windows' },
          { name: 'shell_exec', description: 'Execute PowerShell/CMD/Shell command' },
          { name: 'fs_read', description: 'Read file inside allowed directories' },
          { name: 'fs_write', description: 'Write file inside allowed directories' },
          { name: 'system_info', description: 'Inspect CPU, RAM, OS, and disks' },
        ],
        updatedAt: nowIso,
      });

      await store.updateDoc('pairingSessions', code, {
        status: 'claimed',
        ownerId: req.user.uid,
        deviceId,
        issuedToken: deviceToken,
      });

      return res.json({ deviceId, name: finalName, status: 'claimed' });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  router.get('/api/pairing/poll/:code', async (req, res) => {
    try {
      const code = String(req.params.code || '').trim().toUpperCase();
      const session = await store.getDoc('pairingSessions', code);
      if (!session) return res.status(404).json({ error: 'Pairing session not found' });
      if (new Date(session.expiresAt).getTime() < Date.now() && session.status === 'pending') {
        await store.updateDoc('pairingSessions', code, { status: 'expired' });
        return res.json({ status: 'expired' });
      }
      if (session.status === 'pending') {
        return res.json({ status: 'pending' });
      }
      if (session.status === 'claimed' && session.issuedToken) {
        const token = session.issuedToken;
        // Consume once so token is never readable again
        await store.updateDoc('pairingSessions', code, {
          status: 'consumed',
          issuedToken: '',
        });
        return res.json({
          status: 'claimed',
          deviceId: session.deviceId,
          ownerId: session.ownerId,
          deviceToken: token,
        });
      }
      return res.json({ status: session.status });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  // Quick device creation directly from dashboard (generates one-time token for manual paste)
  router.post('/api/devices/direct', requireFirebaseUser, async (req, res) => {
    try {
      const name = String(req.body?.name || 'Windows Workstation').slice(0, 100);
      const rawOs = String(req.body?.os || 'windows').toLowerCase();
      const os = ['windows', 'macos', 'linux'].includes(rawOs) ? rawOs : 'windows';
      const deviceId = randomId('dev');
      const deviceToken = `rmcp_dev_${randomToken(32)}`;
      const nowIso = new Date().toISOString();

      await store.setDoc('devices', deviceId, {
        ownerId: req.user.uid,
        name,
        os,
        status: 'offline',
        gatewayEnabled: true,
        killSwitchActive: false,
        e2eeSalt: randomToken(16),
        deviceTokenHash: sha256(deviceToken),
        computerControlConfig: defaultComputerControlConfig(os),
        lastSeenAt: nowIso,
        createdAt: nowIso,
      });

      await store.setDoc('mcpServers', `${deviceId}__computer-control`, {
        ownerId: req.user.uid,
        deviceId,
        slug: 'computer-control',
        name: 'Computer Control Agent',
        source: 'builtin',
        transport: 'builtin',
        command: '',
        args: [],
        localUrl: '',
        encryptedEnv: '',
        encryptedEnvIv: '',
        enabled: true,
        status: 'ready',
        tools: [
          { name: 'screen_capture', description: 'Capture desktop screen image' },
          { name: 'mouse_click', description: 'Move and click mouse cursor' },
          { name: 'keyboard_type', description: 'Type text or send hotkey shortcut' },
          { name: 'window_list', description: 'List open application windows' },
          { name: 'shell_exec', description: 'Execute PowerShell/CMD/Shell command' },
          { name: 'fs_read', description: 'Read file inside allowed directories' },
          { name: 'fs_write', description: 'Write file inside allowed directories' },
          { name: 'system_info', description: 'Inspect CPU, RAM, OS, and disks' },
        ],
        updatedAt: nowIso,
      });

      return res.status(201).json({ deviceId, name, deviceToken });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  // ---------------------------------------------------------------------------
  // 2. Scoped API Keys for Remote MCP Clients
  // ---------------------------------------------------------------------------
  router.post('/api/keys', requireFirebaseUser, async (req, res) => {
    try {
      const name = String(req.body?.name || 'Remote MCP Key').slice(0, 80);
      const deviceId = String(req.body?.deviceId || '*').slice(0, 128);
      const serverSlug = String(req.body?.serverSlug || '*').slice(0, 64);
      const scopes = Array.isArray(req.body?.scopes)
        ? req.body.scopes.map(String).slice(0, 10)
        : ['mcp:read', 'mcp:tools', 'computer:control'];

      if (deviceId !== '*') {
        const dev = await store.getDoc('devices', deviceId);
        if (!dev || dev.ownerId !== req.user.uid) {
          return res.status(404).json({ error: 'Device not found' });
        }
      }

      const rawKey = `rmcp_live_${randomToken(28)}`;
      const keyId = randomId('key');
      const nowIso = new Date().toISOString();

      await store.setDoc('apiKeys', keyId, {
        ownerId: req.user.uid,
        name,
        keyPrefix: rawKey.slice(0, 18),
        keyHash: sha256(rawKey),
        deviceId,
        serverSlug,
        scopes,
        revoked: false,
        createdAt: nowIso,
        lastUsedAt: '',
      });

      return res.status(201).json({
        id: keyId,
        name,
        apiKey: rawKey,
        keyPrefix: rawKey.slice(0, 18),
        deviceId,
        serverSlug,
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  router.post('/api/keys/:keyId/revoke', requireFirebaseUser, async (req, res) => {
    const keyDoc = await store.getDoc('apiKeys', req.params.keyId);
    if (!keyDoc || keyDoc.ownerId !== req.user.uid) {
      return res.status(404).json({ error: 'API key not found' });
    }
    await store.updateDoc('apiKeys', req.params.keyId, { revoked: true });
    return res.json({ revoked: true });
  });

  // ---------------------------------------------------------------------------
  // 3. Human-in-the-Loop Approvals & Emergency Kill Switch
  // ---------------------------------------------------------------------------
  router.post('/api/approvals/:requestId/decide', requireFirebaseUser, async (req, res) => {
    const approval = await store.getDoc('approvalRequests', req.params.requestId);
    if (!approval || approval.ownerId !== req.user.uid) {
      return res.status(404).json({ error: 'Approval request not found' });
    }
    if (approval.status !== 'pending') {
      return res.status(409).json({ error: `Request already ${approval.status}` });
    }

    const approved = Boolean(req.body?.approved);
    const status = approved ? 'approved' : 'denied';
    await store.updateDoc('approvalRequests', req.params.requestId, {
      status,
      decidedVia: 'web',
      decidedAt: new Date().toISOString(),
    });

    const delivered = relayBus.forwardApprovalDecision(approval.deviceId, {
      requestId: req.params.requestId,
      approved,
      decidedVia: 'web',
    });

    return res.json({ status, delivered });
  });

  router.post('/api/devices/:deviceId/kill-switch', requireFirebaseUser, async (req, res) => {
    const device = await store.getDoc('devices', req.params.deviceId);
    if (!device || device.ownerId !== req.user.uid) {
      return res.status(404).json({ error: 'Device not found' });
    }
    const active = Boolean(req.body?.active);
    await store.updateDoc('devices', req.params.deviceId, {
      killSwitchActive: active,
      lastSeenAt: new Date().toISOString(),
    });
    const delivered = relayBus.sendKillSwitch(req.params.deviceId, active);
    return res.json({ killSwitchActive: active, delivered });
  });

  router.post('/api/devices/:deviceId/computer-control', requireFirebaseUser, async (req, res) => {
    const device = await store.getDoc('devices', req.params.deviceId);
    if (!device || device.ownerId !== req.user.uid) {
      return res.status(404).json({ error: 'Device not found' });
    }
    const config = req.body?.config;
    if (!config || typeof config !== 'object') {
      return res.status(400).json({ error: 'Invalid computerControlConfig payload' });
    }
    await store.updateDoc('devices', req.params.deviceId, {
      computerControlConfig: config,
    });
    const delivered = relayBus.sendConfigUpdate(req.params.deviceId, config);
    return res.json({ ok: true, delivered });
  });

  router.delete('/api/devices/:deviceId', requireFirebaseUser, async (req, res) => {
    const device = await store.getDoc('devices', req.params.deviceId);
    if (!device || device.ownerId !== req.user.uid) {
      return res.status(404).json({ error: 'Device not found' });
    }
    relayBus.disconnectDevice(req.params.deviceId, 'Device deleted by owner');
    const servers = await store.queryDocs('mcpServers', [
      ['ownerId', '==', req.user.uid],
      ['deviceId', '==', req.params.deviceId],
    ]);
    await Promise.all(servers.map((s) => store.deleteDoc('mcpServers', s.id)));
    await store.deleteDoc('devices', req.params.deviceId);
    return res.json({ deleted: true });
  });

  // ---------------------------------------------------------------------------
  // 4. Desktop Agent Sync Endpoints (Authenticated via X-Device-Token)
  // ---------------------------------------------------------------------------
  async function requireDeviceAgent(req, res, next) {
    const token = String(req.headers['x-device-token'] || '');
    if (!token) return res.status(401).json({ error: 'Missing X-Device-Token' });
    const matches = await store.queryDocs('devices', [['deviceTokenHash', '==', sha256(token)]], { limit: 1 });
    const device = matches[0];
    if (!device) return res.status(401).json({ error: 'Invalid device token' });
    req.device = device;
    return next();
  }

  // Pull encrypted MCP configs across all devices belonging to the same owner (for E2EE restore)
  router.get('/api/agent/sync', requireDeviceAgent, async (req, res) => {
    const servers = await store.queryDocs('mcpServers', [['ownerId', '==', req.device.ownerId]], { limit: 200 });
    return res.json({
      deviceId: req.device.id,
      e2eeSalt: req.device.e2eeSalt || '',
      computerControlConfig: req.device.computerControlConfig || defaultComputerControlConfig(req.device.os),
      killSwitchActive: Boolean(req.device.killSwitchActive),
      servers,
    });
  });

  router.post('/api/agent/sync', requireDeviceAgent, async (req, res) => {
    const servers = Array.isArray(req.body?.servers) ? req.body.servers : [];
    const nowIso = new Date().toISOString();
    let count = 0;
    for (const srv of servers) {
      if (!srv.slug) continue;
      const docId = `${req.device.id}__${srv.slug}`;
      await store.setDoc(
        'mcpServers',
        docId,
        {
          ownerId: req.device.ownerId,
          deviceId: req.device.id,
          slug: String(srv.slug).slice(0, 64),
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
      count++;
    }
    return res.json({ synced: count });
  });

  return router;
}
