import express from 'express';
import { isCloudColabDevice } from './colabMcp.js';
import { randomId, sha256 } from './store.js';

function getOrigin(req) {
  const proto = (req.headers['x-forwarded-proto'] || req.protocol || 'http').toString().split(',')[0].trim();
  const host = (req.headers['x-forwarded-host'] || req.headers.host || 'localhost:8080').toString().split(',')[0].trim();
  return `${proto}://${host}`;
}

/**
 * Authenticates a Remote MCP call via either:
 * 1. OAuth 2.1 Bearer access token (rmcp_oa_...)
 * 2. Scoped Bearer API Key (rmcp_live_...)
 */
async function authenticateMcpCaller(req, store, deviceId, serverSlug) {
  const authHeader = req.headers.authorization || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return { ok: false, status: 401, error: 'Missing Bearer token' };
  }
  const rawToken = match[1].trim();
  const tokenHash = sha256(rawToken);

  // 1. Check OAuth 2.1 access token
  if (rawToken.startsWith('rmcp_oa_')) {
    const tokenDoc = await store.getDoc('oauthTokens', tokenHash);
    if (!tokenDoc || tokenDoc.revoked || tokenDoc.tokenType !== 'access') {
      return { ok: false, status: 401, error: 'Invalid or revoked OAuth access token' };
    }
    if (new Date(tokenDoc.expiresAt).getTime() < Date.now()) {
      return { ok: false, status: 401, error: 'Expired OAuth access token' };
    }
    if (tokenDoc.deviceId && tokenDoc.deviceId !== '*' && tokenDoc.deviceId !== deviceId) {
      return { ok: false, status: 403, error: 'OAuth token is not scoped to this device' };
    }
    return {
      ok: true,
      principalType: 'oauth',
      ownerId: tokenDoc.ownerId,
      scopes: tokenDoc.scopes || [],
      clientId: tokenDoc.clientId,
    };
  }

  // 2. Check Scoped API Key
  const matchingKeys = await store.queryDocs('apiKeys', [['keyHash', '==', tokenHash]], { limit: 1 });
  const keyDoc = matchingKeys[0];
  if (!keyDoc || keyDoc.revoked) {
    return { ok: false, status: 401, error: 'Invalid or revoked API key' };
  }
  if (keyDoc.deviceId && keyDoc.deviceId !== '*' && keyDoc.deviceId !== deviceId) {
    return { ok: false, status: 403, error: 'API key is not authorized for this device' };
  }
  if (keyDoc.serverSlug && keyDoc.serverSlug !== '*' && keyDoc.serverSlug !== serverSlug) {
    return { ok: false, status: 403, error: 'API key is not authorized for this MCP server' };
  }

  // Best-effort update lastUsedAt
  store.updateDoc('apiKeys', keyDoc.id, { lastUsedAt: new Date().toISOString() }).catch(() => {});

  return {
    ok: true,
    principalType: 'apikey',
    ownerId: keyDoc.ownerId,
    scopes: keyDoc.scopes || ['mcp:read', 'mcp:tools'],
    keyId: keyDoc.id,
  };
}

export function createMcpGatewayRouter({ store, relayBus, colabMcp = null }) {
  const router = express.Router();
  /** @type {Map<string, { res: any, deviceId: string, serverSlug: string, ownerId: string, principalType: string }>} */
  const sseSessions = new Map();
  /** @type {Map<string, { deviceId: string, serverSlug: string, ownerId: string, createdAt: number }>} */
  const streamableSessions = new Map();

  async function forwardJsonRpc({ deviceId, serverSlug, auth, rpc }) {
    const device = await store.getDoc('devices', deviceId);
    if (!device || device.ownerId !== auth.ownerId) {
      return {
        httpStatus: 404,
        body: {
          jsonrpc: '2.0',
          id: rpc?.id ?? null,
          error: { code: -32001, message: 'Device not found or not owned by caller' },
        },
      };
    }

    if (device.killSwitchActive && rpc?.method === 'tools/call') {
      await store.setDoc('auditLogs', randomId('log'), {
        ownerId: auth.ownerId,
        deviceId,
        serverSlug,
        toolName: String(rpc?.params?.name || 'unknown'),
        principalType: auth.principalType,
        decision: 'blocked_killswitch',
        status: 'error',
        durationMs: 0,
        timestamp: new Date().toISOString(),
      });
      return {
        httpStatus: 200,
        body: {
          jsonrpc: '2.0',
          id: rpc?.id ?? null,
          error: { code: -32010, message: 'Emergency Kill Switch is active on this device' },
        },
      };
    }

    if (serverSlug === 'gateway' && device.gatewayEnabled === false) {
      return {
        httpStatus: 403,
        body: {
          jsonrpc: '2.0',
          id: rpc?.id ?? null,
          error: { code: -32002, message: 'Unified gateway endpoint is disabled on this device' },
        },
      };
    }

    // Cloud-hosted Google Colab MCP device (zero desktop computer required!)
    if (isCloudColabDevice(device)) {
      if (!colabMcp) {
        return {
          httpStatus: 503,
          body: {
            jsonrpc: '2.0',
            id: rpc?.id ?? null,
            error: { code: -32003, message: 'Cloud Colab MCP service is unavailable' },
          },
        };
      }
      if (serverSlug !== 'colab' && serverSlug !== 'gateway') {
        return {
          httpStatus: 404,
          body: {
            jsonrpc: '2.0',
            id: rpc?.id ?? null,
            error: { code: -32001, message: `Unknown server '${serverSlug}' on Cloud Colab device` },
          },
        };
      }
      const startedAt = Date.now();
      try {
        const { rpc: rpcReply, decision } = await colabMcp.handleJsonRpc({
          ownerId: auth.ownerId,
          deviceId,
          serverSlug,
          rpc,
        });
        if (rpc?.method === 'tools/call') {
          const isErr = Boolean(rpcReply?.error || rpcReply?.result?.isError);
          await store.setDoc('auditLogs', randomId('log'), {
            ownerId: auth.ownerId,
            deviceId,
            serverSlug,
            toolName: String(rpc?.params?.name || 'unknown').slice(0, 128),
            principalType: auth.principalType,
            decision: decision || 'allowed',
            status: isErr ? 'error' : 'ok',
            durationMs: Date.now() - startedAt,
            timestamp: new Date().toISOString(),
          });
        }
        return { httpStatus: 200, body: rpcReply };
      } catch (err) {
        return {
          httpStatus: 502,
          body: {
            jsonrpc: '2.0',
            id: rpc?.id ?? null,
            error: { code: -32004, message: err.message },
          },
        };
      }
    }

    if (!relayBus.isDeviceOnline(deviceId)) {
      return {
        httpStatus: 503,
        body: {
          jsonrpc: '2.0',
          id: rpc?.id ?? null,
          error: { code: -32003, message: 'Desktop client is currently offline' },
        },
      };
    }

    const startedAt = Date.now();
    try {
      const { rpc: rpcReply, decision, durationMs } = await relayBus.sendRpcRequest(deviceId, {
        serverSlug,
        rpc,
        meta: {
          principalType: auth.principalType,
          scopes: auth.scopes,
        },
      });

      if (rpc?.method === 'tools/call') {
        const isErr = Boolean(rpcReply?.error || rpcReply?.result?.isError);
        await store.setDoc('auditLogs', randomId('log'), {
          ownerId: auth.ownerId,
          deviceId,
          serverSlug,
          toolName: String(rpc?.params?.name || 'unknown').slice(0, 128),
          principalType: auth.principalType,
          decision: decision || 'allowed',
          status: isErr ? 'error' : 'ok',
          durationMs: durationMs ?? Date.now() - startedAt,
          timestamp: new Date().toISOString(),
        });
      }

      return { httpStatus: 200, body: rpcReply };
    } catch (err) {
      if (rpc?.method === 'tools/call') {
        await store.setDoc('auditLogs', randomId('log'), {
          ownerId: auth.ownerId,
          deviceId,
          serverSlug,
          toolName: String(rpc?.params?.name || 'unknown').slice(0, 128),
          principalType: auth.principalType,
          decision: err.message.includes('approval') ? 'timeout' : 'error',
          status: 'error',
          durationMs: Date.now() - startedAt,
          timestamp: new Date().toISOString(),
        });
      }
      return {
        httpStatus: 502,
        body: {
          jsonrpc: '2.0',
          id: rpc?.id ?? null,
          error: { code: -32004, message: err.message },
        },
      };
    }
  }

  // Streamable HTTP MCP Endpoint: POST /mcp/:deviceId/:serverSlug
  router.post('/mcp/:deviceId/:serverSlug', async (req, res) => {
    const { deviceId, serverSlug } = req.params;
    const auth = await authenticateMcpCaller(req, store, deviceId, serverSlug);
    if (!auth.ok) {
      const origin = getOrigin(req);
      res.setHeader(
        'WWW-Authenticate',
        `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp/${deviceId}/${serverSlug}"`
      );
      return res.status(auth.status).json({ error: auth.error });
    }

    const rpc = req.body;
    if (!rpc || typeof rpc !== 'object' || rpc.jsonrpc !== '2.0') {
      return res.status(400).json({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request payload' },
      });
    }

    // Notifications (no id) -> acknowledge with 202 Accepted
    if (rpc.id === undefined && typeof rpc.method === 'string' && rpc.method.startsWith('notifications/')) {
      return res.status(202).end();
    }

    let sessionId = req.headers['mcp-session-id'];
    if (!sessionId && rpc.method === 'initialize') {
      sessionId = randomId('mcpsess');
      streamableSessions.set(sessionId, {
        deviceId,
        serverSlug,
        ownerId: auth.ownerId,
        createdAt: Date.now(),
      });
    }
    if (sessionId) {
      res.setHeader('Mcp-Session-Id', String(sessionId));
    }

    const result = await forwardJsonRpc({ deviceId, serverSlug, auth, rpc });

    // Support clients that ask for text/event-stream responses on Streamable HTTP
    const accept = String(req.headers.accept || '');
    if (accept.includes('text/event-stream') && !accept.includes('application/json')) {
      res.status(result.httpStatus);
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.write(`event: message\ndata: ${JSON.stringify(result.body)}\n\n`);
      return res.end();
    }

    return res.status(result.httpStatus).json(result.body);
  });

  // Streamable HTTP SSE listen stream: GET /mcp/:deviceId/:serverSlug
  router.get('/mcp/:deviceId/:serverSlug', async (req, res) => {
    const { deviceId, serverSlug } = req.params;
    const auth = await authenticateMcpCaller(req, store, deviceId, serverSlug);
    if (!auth.ok) {
      const origin = getOrigin(req);
      res.setHeader(
        'WWW-Authenticate',
        `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp/${deviceId}/${serverSlug}"`
      );
      return res.status(auth.status).json({ error: auth.error });
    }
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    const keepalive = setInterval(() => {
      res.write(': keepalive\n\n');
    }, 20_000);
    req.on('close', () => clearInterval(keepalive));
  });

  // Streamable HTTP Session Teardown: DELETE /mcp/:deviceId/:serverSlug
  router.delete('/mcp/:deviceId/:serverSlug', (req, res) => {
    const sessionId = req.headers['mcp-session-id'];
    if (sessionId) streamableSessions.delete(String(sessionId));
    return res.status(204).end();
  });

  // Legacy SSE Fallback: GET /sse/:deviceId/:serverSlug
  router.get('/sse/:deviceId/:serverSlug', async (req, res) => {
    const { deviceId, serverSlug } = req.params;
    const auth = await authenticateMcpCaller(req, store, deviceId, serverSlug);
    if (!auth.ok) {
      const origin = getOrigin(req);
      res.setHeader(
        'WWW-Authenticate',
        `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp/${deviceId}/${serverSlug}"`
      );
      return res.status(auth.status).json({ error: auth.error });
    }

    const sessionId = randomId('sse');
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    sseSessions.set(sessionId, {
      res,
      deviceId,
      serverSlug,
      ownerId: auth.ownerId,
      principalType: auth.principalType,
      scopes: auth.scopes,
    });

    res.write(`event: endpoint\ndata: /messages/${sessionId}\n\n`);

    const keepalive = setInterval(() => {
      res.write(': keepalive\n\n');
    }, 20_000);

    req.on('close', () => {
      clearInterval(keepalive);
      sseSessions.delete(sessionId);
    });
  });

  // Legacy SSE Message Endpoint: POST /messages/:sessionId
  router.post('/messages/:sessionId', async (req, res) => {
    const session = sseSessions.get(req.params.sessionId);
    if (!session) {
      return res.status(404).json({ error: 'SSE session not found or expired' });
    }
    const rpc = req.body;
    if (!rpc || rpc.jsonrpc !== '2.0') {
      return res.status(400).json({ error: 'Invalid JSON-RPC payload' });
    }

    res.status(202).json({ accepted: true });

    if (rpc.id === undefined && typeof rpc.method === 'string' && rpc.method.startsWith('notifications/')) {
      return;
    }

    const result = await forwardJsonRpc({
      deviceId: session.deviceId,
      serverSlug: session.serverSlug,
      auth: {
        ownerId: session.ownerId,
        principalType: session.principalType,
        scopes: session.scopes,
      },
      rpc,
    });

    if (sseSessions.has(req.params.sessionId)) {
      session.res.write(`event: message\ndata: ${JSON.stringify(result.body)}\n\n`);
    }
  });

  return router;
}
