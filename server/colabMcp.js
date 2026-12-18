import crypto from 'node:crypto';
import express from 'express';
import WebSocket from 'ws';
import { randomId, randomToken } from './store.js';

const COLAB_DOMAIN = 'https://colab.research.google.com';
const TUN_ENDPOINT = '/tun/m';
const XSSI_PREFIX = ")]}'\n";

// Public installed-app OAuth client shipped in Google's Apache-2.0 google-colab-cli
// (registered with https://sdk.cloud.google.com/applicationdefaultauthcode.html).
const DEFAULT_COLAB_CLIENT_ID =
  process.env.COLAB_OAUTH_CLIENT_ID ||
  '764086051850-6qr4p6gpi6hn506pt8ejuq83di341hur.apps.googleusercontent.com';
const DEFAULT_COLAB_CLIENT_SECRET =
  process.env.COLAB_OAUTH_CLIENT_SECRET || 'd-FL95Q19q7MQmFpd7hHD0Ty';
const REMOTE_REDIRECT_URI = 'https://sdk.cloud.google.com/applicationdefaultauthcode.html';

const COLAB_SCOPES = [
  'openid',
  'https://www.googleapis.com/auth/userinfo.profile',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/cloud-platform',
  'https://www.googleapis.com/auth/colaboratory',
  'https://www.googleapis.com/auth/drive.file',
];

const HIGH_MEM_ONLY_ACCELERATORS = new Set(['L4', 'V5E1', 'V6E1']);

export const COLAB_MCP_TOOLS = [
  {
    name: 'colab_new_session',
    description:
      'Provision a new Google Colab cloud runtime (CPU, GPU like T4/L4/A100/H100, or TPU like V5E1/V6E1) without needing a local computer.',
    inputSchema: {
      type: 'object',
      properties: {
        accelerator: {
          type: 'string',
          enum: ['CPU', 'NONE', 'T4', 'L4', 'G4', 'A100', 'H100', 'V5E1', 'V6E1'],
          description: 'Hardware accelerator to request. Default: CPU.',
        },
        high_mem: {
          type: 'boolean',
          description: 'Request a High-RAM machine shape (requires Colab Pro/Pro+ where supported).',
        },
      },
    },
  },
  {
    name: 'colab_sessions',
    description: 'List all currently active Google Colab runtimes for this account.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'colab_exec',
    description:
      'Execute Python code (or !bash shell commands) on a Google Colab cloud runtime. Automatically uses the active session or provisions a CPU runtime if none exists.',
    inputSchema: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
          description: 'Python code (or IPython magic / !shell command) to execute on Colab.',
        },
        endpoint: {
          type: 'string',
          description: 'Optional Colab runtime endpoint ID. If omitted, uses the first active session (or starts a CPU session).',
        },
        timeout_sec: {
          type: 'number',
          description: 'Execution timeout in seconds (default 120, max 300).',
        },
      },
      required: ['code'],
    },
  },
  {
    name: 'colab_shell',
    description:
      'Run a Linux bash shell command directly on the Google Colab cloud VM and return stdout, stderr, and exit code.',
    inputSchema: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description: 'Bash command to execute on the Colab VM.',
        },
        endpoint: {
          type: 'string',
          description: 'Optional Colab runtime endpoint ID.',
        },
        timeout_sec: {
          type: 'number',
          description: 'Execution timeout in seconds (default 120, max 300).',
        },
      },
      required: ['command'],
    },
  },
  {
    name: 'colab_install',
    description: 'Install one or more Python packages on the Google Colab cloud VM using pip.',
    inputSchema: {
      type: 'object',
      properties: {
        packages: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of pip package specifiers to install (e.g. ["torch", "transformers"]).',
        },
        endpoint: {
          type: 'string',
          description: 'Optional Colab runtime endpoint ID.',
        },
      },
      required: ['packages'],
    },
  },
  {
    name: 'colab_ls',
    description: 'List files and directories on the Google Colab cloud VM.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Directory path on the Colab VM (default: "/content").',
        },
        endpoint: {
          type: 'string',
          description: 'Optional Colab runtime endpoint ID.',
        },
      },
    },
  },
  {
    name: 'colab_read_file',
    description: 'Read the contents of a file on the Google Colab cloud VM.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'File path on the Colab VM (e.g. "/content/output.txt").',
        },
        endpoint: {
          type: 'string',
          description: 'Optional Colab runtime endpoint ID.',
        },
      },
      required: ['path'],
    },
  },
  {
    name: 'colab_write_file',
    description: 'Write or upload a file (text or base64) to the Google Colab cloud VM.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Target path on the Colab VM (e.g. "/content/train.py").',
        },
        content: {
          type: 'string',
          description: 'Text content (or base64 string if encoding="base64").',
        },
        encoding: {
          type: 'string',
          enum: ['utf8', 'base64'],
          description: 'Encoding of content (default: "utf8").',
        },
        endpoint: {
          type: 'string',
          description: 'Optional Colab runtime endpoint ID.',
        },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'colab_rm',
    description: 'Delete a file or directory on the Google Colab cloud VM.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Path to remove on the Colab VM.',
        },
        endpoint: {
          type: 'string',
          description: 'Optional Colab runtime endpoint ID.',
        },
      },
      required: ['path'],
    },
  },
  {
    name: 'colab_stop_session',
    description: 'Stop/unassign a Google Colab runtime (or all runtimes) to free resources and save compute units.',
    inputSchema: {
      type: 'object',
      properties: {
        endpoint: {
          type: 'string',
          description: 'Endpoint ID of the session to stop. Ignored if stop_all=true.',
        },
        stop_all: {
          type: 'boolean',
          description: 'If true, stops all active Colab runtimes on this account.',
        },
      },
    },
  },
  {
    name: 'colab_usage',
    description: 'Check Google Colab compute unit (CCU) balance, consumption rate, and eligible accelerators.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
];

function stripXssiPrefix(text) {
  if (typeof text !== 'string') return '';
  return text.startsWith(XSSI_PREFIX) ? text.slice(XSSI_PREFIX.length) : text;
}

function uuidToWebSafeBase64(uuidStr) {
  const transformed = uuidStr.replace(/-/g, '_');
  const padLen = Math.max(0, 44 - uuidStr.length);
  return transformed + '.'.repeat(padLen);
}

function buildPkcePair() {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

function stripAnsi(str) {
  return String(str || '').replace(/\x1b\[[0-9;]*m/g, '');
}

export function isCloudColabDevice(device) {
  return Boolean(device && typeof device.id === 'string' && device.id.startsWith('colab_'));
}

export class ColabMcpService {
  constructor({ store, fetchImpl = fetch, wsFactory = null, colabDomain = COLAB_DOMAIN } = {}) {
    this.store = store;
    this.fetch = fetchImpl;
    this.wsFactory = wsFactory;
    this.colabDomain = colabDomain.replace(/\/+$/, '');
    // In-memory kernel cache keyed by `${ownerId}:${endpoint}` -> { kernelId, sessionId }
    this.kernelCache = new Map();
  }

  // -------------------------------------------------------------------------
  // OAuth2 PKCE Remote Flow
  // -------------------------------------------------------------------------
  async startOAuthFlow(ownerId) {
    const state = randomToken(24);
    const { codeVerifier, codeChallenge } = buildPkcePair();
    const now = Date.now();
    await this.store.setDoc('colabOauthStates', state, {
      ownerId,
      codeVerifier,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 15 * 60_000).toISOString(),
    });

    const params = new URLSearchParams({
      response_type: 'code',
      client_id: DEFAULT_COLAB_CLIENT_ID,
      redirect_uri: REMOTE_REDIRECT_URI,
      scope: COLAB_SCOPES.join(' '),
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      prompt: 'consent',
      token_usage: 'remote',
      access_type: 'offline',
    });

    return {
      state,
      authUrl: `https://accounts.google.com/o/oauth2/auth?${params.toString()}`,
    };
  }

  async completeOAuthFlow({ ownerId, state, code, deviceName }) {
    const stateDoc = await this.store.getDoc('colabOauthStates', state);
    if (!stateDoc || stateDoc.ownerId !== ownerId) {
      throw new Error('Invalid or expired Colab authorization session. Please generate a new link.');
    }
    await this.store.deleteDoc('colabOauthStates', state);

    if (new Date(stateDoc.expiresAt).getTime() < Date.now()) {
      throw new Error('Authorization session expired. Please start again.');
    }

    const tokenRes = await this.fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: String(code || '').trim(),
        client_id: DEFAULT_COLAB_CLIENT_ID,
        client_secret: DEFAULT_COLAB_CLIENT_SECRET,
        redirect_uri: REMOTE_REDIRECT_URI,
        grant_type: 'authorization_code',
        code_verifier: stateDoc.codeVerifier,
      }).toString(),
    });

    const tokenJson = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tokenJson.access_token) {
      const detail = tokenJson.error_description || tokenJson.error || `HTTP ${tokenRes.status}`;
      throw new Error(`Google OAuth token exchange failed: ${detail}`);
    }

    let email = '';
    try {
      const uiRes = await this.fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { Authorization: `Bearer ${tokenJson.access_token}` },
      });
      if (uiRes.ok) {
        const ui = await uiRes.json();
        email = String(ui.email || '');
      }
    } catch {
      // Best effort
    }

    const existingConn = await this.store.getDoc('colabConnections', ownerId);
    const deviceId = existingConn?.deviceId || randomId('colab');
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + Number(tokenJson.expires_in || 3600) * 1000).toISOString();
    const finalName = String(deviceName || 'Google Colab Cloud').trim().slice(0, 100) || 'Google Colab Cloud';

    // Ensure Cloud Colab Device exists in Firestore (matches existing firestore.rules schema!)
    await this.store.setDoc(
      'devices',
      deviceId,
      {
        ownerId,
        name: finalName,
        os: 'linux',
        status: 'online',
        gatewayEnabled: true,
        killSwitchActive: false,
        lastSeenAt: nowIso,
        createdAt: existingConn?.connectedAt || nowIso,
      },
      { merge: true }
    );

    // Ensure built-in Colab MCP Server record exists
    await this.store.setDoc('mcpServers', `${deviceId}__colab`, {
      ownerId,
      deviceId,
      slug: 'colab',
      name: 'Google Colab Cloud (GPU/CPU)',
      source: 'builtin',
      transport: 'builtin',
      command: '',
      args: [],
      localUrl: '',
      encryptedEnv: '',
      encryptedEnvIv: '',
      enabled: true,
      status: 'ready',
      tools: COLAB_MCP_TOOLS.map((t) => ({ name: t.name, description: t.description })),
      updatedAt: nowIso,
    });

    // Persist OAuth tokens strictly server-side
    await this.store.setDoc('colabConnections', ownerId, {
      ownerId,
      deviceId,
      email,
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token || existingConn?.refreshToken || '',
      expiresAt,
      connectedAt: existingConn?.connectedAt || nowIso,
      updatedAt: nowIso,
    });

    return {
      connected: true,
      deviceId,
      name: finalName,
      email,
    };
  }

  async getConnectionStatus(ownerId) {
    const conn = await this.store.getDoc('colabConnections', ownerId);
    if (!conn) return { connected: false };
    return {
      connected: true,
      deviceId: conn.deviceId,
      email: conn.email || '',
      connectedAt: conn.connectedAt || conn.updatedAt || '',
    };
  }

  async disconnect(ownerId) {
    const conn = await this.store.getDoc('colabConnections', ownerId);
    if (conn?.deviceId) {
      await this.store.deleteDoc('mcpServers', `${conn.deviceId}__colab`).catch(() => {});
      await this.store.deleteDoc('devices', conn.deviceId).catch(() => {});
    }
    await this.store.deleteDoc('colabConnections', ownerId).catch(() => {});
    for (const key of this.kernelCache.keys()) {
      if (key.startsWith(`${ownerId}:`)) this.kernelCache.delete(key);
    }
    return { disconnected: true };
  }

  async getValidAccessToken(ownerId) {
    const conn = await this.store.getDoc('colabConnections', ownerId);
    if (!conn || !conn.accessToken) {
      throw new Error('Google Colab is not connected for this account. Connect it in the RelayMCP dashboard.');
    }

    const expMs = new Date(conn.expiresAt || 0).getTime();
    if (expMs > Date.now() + 60_000) {
      return conn.accessToken;
    }

    if (!conn.refreshToken) {
      throw new Error('Google Colab OAuth token expired and no refresh token is stored. Please reconnect in the dashboard.');
    }

    const refreshRes = await this.fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: DEFAULT_COLAB_CLIENT_ID,
        client_secret: DEFAULT_COLAB_CLIENT_SECRET,
        refresh_token: conn.refreshToken,
        grant_type: 'refresh_token',
      }).toString(),
    });

    const data = await refreshRes.json().catch(() => ({}));
    if (!refreshRes.ok || !data.access_token) {
      throw new Error(`Failed to refresh Google Colab token: ${data.error_description || data.error || refreshRes.status}`);
    }

    const nextExpiresAt = new Date(Date.now() + Number(data.expires_in || 3600) * 1000).toISOString();
    await this.store.updateDoc('colabConnections', ownerId, {
      accessToken: data.access_token,
      expiresAt: nextExpiresAt,
      updatedAt: new Date().toISOString(),
    });
    return data.access_token;
  }

  // -------------------------------------------------------------------------
  // Colab Tunnel REST Client
  // -------------------------------------------------------------------------
  async colabRequest(ownerId, endpointPath, { method = 'GET', params = {}, headers = {}, body = null } = {}) {
    const accessToken = await this.getValidAccessToken(ownerId);
    const url = new URL(`${this.colabDomain}${endpointPath}`);
    url.searchParams.set('authuser', '0');
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') {
        url.searchParams.set(k, String(v));
      }
    }

    const reqHeaders = {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
      'X-Colab-Client-Agent': 'colab-cli',
      ...headers,
    };

    const fetchOpts = { method, headers: reqHeaders };
    if (method.toUpperCase() === 'POST') {
      fetchOpts.body = body !== null ? body : '{}';
      if (!reqHeaders['Content-Type']) {
        reqHeaders['Content-Type'] = 'application/json';
      }
    }

    const res = await this.fetch(url.toString(), fetchOpts);
    const rawText = await res.text();
    if (!res.ok) {
      throw new Error(`Colab API ${method} ${endpointPath} failed (${res.status}): ${rawText.slice(0, 400)}`);
    }

    const cleaned = stripXssiPrefix(rawText).trim();
    if (!cleaned) return null;
    return JSON.parse(cleaned);
  }

  async listAssignments(ownerId) {
    const data = await this.colabRequest(ownerId, `${TUN_ENDPOINT}/assignments`);
    return Array.isArray(data?.assignments) ? data.assignments : [];
  }

  async getUsage(ownerId) {
    return this.colabRequest(ownerId, `${TUN_ENDPOINT}/ccu-info`);
  }

  async assignRuntime(ownerId, { accelerator = 'CPU', highMem = false } = {}) {
    const acc = String(accelerator || 'CPU').toUpperCase();
    let variant;
    let accParam;
    if (acc === 'CPU' || acc === 'NONE') {
      variant = undefined;
      accParam = undefined;
    } else if (acc === 'V5E1' || acc === 'V6E1') {
      variant = 'TPU';
      accParam = acc;
    } else {
      variant = 'GPU';
      accParam = acc;
    }

    const nbh = uuidToWebSafeBase64(crypto.randomUUID());
    const params = { nbh };
    if (variant) params.variant = variant;
    if (accParam) params.accelerator = accParam;
    if (highMem && !HIGH_MEM_ONLY_ACCELERATORS.has(acc)) {
      params.shape = 'hm';
    }

    const getResp = await this.colabRequest(ownerId, `${TUN_ENDPOINT}/assign`, {
      method: 'GET',
      params,
    });

    // If Colab already returned an assignment directly
    if (getResp?.endpoint && getResp?.runtimeProxyInfo) {
      return getResp;
    }

    if (!getResp?.token) {
      throw new Error('Colab assign GET did not return an XSRF token');
    }

    return this.colabRequest(ownerId, `${TUN_ENDPOINT}/assign`, {
      method: 'POST',
      params,
      headers: { 'X-Goog-Colab-Token': getResp.token },
    });
  }

  async unassignRuntime(ownerId, endpoint) {
    const path = `${TUN_ENDPOINT}/unassign/${encodeURIComponent(endpoint)}`;
    const getResp = await this.colabRequest(ownerId, path, { method: 'GET' });
    if (!getResp?.token) {
      throw new Error('Colab unassign GET did not return an XSRF token');
    }
    await this.colabRequest(ownerId, path, {
      method: 'POST',
      headers: { 'X-Goog-Colab-Token': getResp.token },
    });
    this.kernelCache.delete(`${ownerId}:${endpoint}`);
    return { stopped: true, endpoint };
  }

  async resolveSession(ownerId, endpoint = '', { autoCreate = true } = {}) {
    const assignments = await this.listAssignments(ownerId);
    if (endpoint) {
      const found = assignments.find((a) => a.endpoint === endpoint);
      if (!found) {
        throw new Error(`Colab session '${endpoint}' not found. Active sessions: ${assignments.map((a) => a.endpoint).join(', ') || 'none'}`);
      }
      return found;
    }
    if (assignments.length > 0) {
      return assignments[0];
    }
    if (!autoCreate) {
      throw new Error('No active Google Colab sessions found. Call colab_new_session first.');
    }
    return this.assignRuntime(ownerId, { accelerator: 'CPU' });
  }

  // -------------------------------------------------------------------------
  // Jupyter Kernel & Contents API over Colab Runtime Proxy
  // -------------------------------------------------------------------------
  async ensureKernel(ownerId, assignment) {
    const cacheKey = `${ownerId}:${assignment.endpoint}`;
    const proxyUrl = assignment.runtimeProxyInfo.url.replace(/\/+$/, '');
    const proxyToken = assignment.runtimeProxyInfo.token;
    const headers = {
      'Content-Type': 'application/json',
      'X-Colab-Client-Agent': 'colab-cli',
      'X-Colab-Runtime-Proxy-Token': proxyToken,
    };

    const cached = this.kernelCache.get(cacheKey);
    if (cached?.kernelId) {
      // Quick check if kernel is still alive
      const checkRes = await this.fetch(
        `${proxyUrl}/api/kernels/${encodeURIComponent(cached.kernelId)}?authuser=0&colab-runtime-proxy-token=${encodeURIComponent(proxyToken)}`,
        { headers }
      ).catch(() => null);
      if (checkRes?.ok) {
        return cached;
      }
      this.kernelCache.delete(cacheKey);
    }

    const res = await this.fetch(
      `${proxyUrl}/api/kernels?authuser=0&colab-runtime-proxy-token=${encodeURIComponent(proxyToken)}`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'python3' }),
      }
    );
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Failed to start Colab Jupyter kernel (${res.status}): ${txt.slice(0, 300)}`);
    }
    const kernel = await res.json();
    const entry = { kernelId: kernel.id, sessionId: crypto.randomUUID() };
    this.kernelCache.set(cacheKey, entry);
    return entry;
  }

  async executeCode(ownerId, assignment, code, { timeoutSec = 120 } = {}) {
    const { kernelId, sessionId } = await this.ensureKernel(ownerId, assignment);
    const proxyUrl = assignment.runtimeProxyInfo.url.replace(/\/+$/, '');
    const proxyToken = assignment.runtimeProxyInfo.token;
    const wsBase = proxyUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
    const wsUrl = `${wsBase}/api/kernels/${encodeURIComponent(kernelId)}/channels?session_id=${encodeURIComponent(sessionId)}&colab-runtime-proxy-token=${encodeURIComponent(proxyToken)}`;

    const msgId = crypto.randomUUID();
    const boundedTimeoutMs = Math.min(Math.max(Number(timeoutSec) || 120, 5), 300) * 1000;

    return new Promise((resolve, reject) => {
      const ws = this.wsFactory
        ? this.wsFactory(wsUrl, {
            headers: {
              'X-Colab-Client-Agent': 'colab-cli',
              'X-Colab-Runtime-Proxy-Token': proxyToken,
            },
          })
        : new WebSocket(wsUrl, {
            headers: {
              'X-Colab-Client-Agent': 'colab-cli',
              'X-Colab-Runtime-Proxy-Token': proxyToken,
            },
          });

      const stdout = [];
      const stderr = [];
      const results = [];
      let errorInfo = null;
      let settled = false;

      const finish = (fn, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          ws.close();
        } catch {
          // ignore
        }
        fn(val);
      };

      const timer = setTimeout(() => {
        finish(reject, new Error(`Colab execution timed out after ${boundedTimeoutMs / 1000}s`));
      }, boundedTimeoutMs);

      ws.on('open', () => {
        const executeMsg = {
          header: {
            msg_id: msgId,
            username: 'relaymcp',
            session: sessionId,
            date: new Date().toISOString(),
            msg_type: 'execute_request',
            version: '5.3',
          },
          parent_header: {},
          metadata: {},
          content: {
            code: String(code),
            silent: false,
            store_history: true,
            user_expressions: {},
            allow_stdin: false,
            stop_on_error: true,
          },
          channel: 'shell',
        };
        ws.send(JSON.stringify(executeMsg));
      });

      ws.on('message', (raw) => {
        let msg;
        try {
          msg = JSON.parse(raw.toString('utf8'));
        } catch {
          return;
        }
        if (msg?.parent_header?.msg_id !== msgId) return;

        const msgType = msg.msg_type || msg.header?.msg_type;
        const content = msg.content || {};

        if (msgType === 'stream') {
          if (content.name === 'stderr') stderr.push(String(content.text || ''));
          else stdout.push(String(content.text || ''));
        } else if (msgType === 'execute_result' || msgType === 'display_data') {
          const plain = content.data?.['text/plain'];
          if (plain !== undefined) results.push(String(plain));
        } else if (msgType === 'error') {
          errorInfo = {
            ename: content.ename || 'Error',
            evalue: content.evalue || '',
            traceback: Array.isArray(content.traceback)
              ? content.traceback.map(stripAnsi).join('\n')
              : '',
          };
        } else if (msgType === 'status' && content.execution_state === 'idle') {
          finish(resolve, {
            endpoint: assignment.endpoint,
            stdout: stdout.join(''),
            stderr: stderr.join(''),
            result: results.join('\n'),
            error: errorInfo,
          });
        }
      });

      ws.on('error', (err) => {
        finish(reject, new Error(`Colab kernel WebSocket error: ${err.message}`));
      });

      ws.on('close', () => {
        if (!settled) {
          finish(resolve, {
            endpoint: assignment.endpoint,
            stdout: stdout.join(''),
            stderr: stderr.join(''),
            result: results.join('\n'),
            error: errorInfo,
          });
        }
      });
    });
  }

  async contentsRequest(assignment, method, remotePath, { params = {}, jsonBody = null } = {}) {
    const proxyUrl = assignment.runtimeProxyInfo.url.replace(/\/+$/, '');
    const proxyToken = assignment.runtimeProxyInfo.token;
    const cleanPath = String(remotePath || '/content').replace(/^\/+/, '');
    const encodedPath = cleanPath
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');

    const url = new URL(`${proxyUrl}/api/contents/${encodedPath}`);
    url.searchParams.set('authuser', '0');
    url.searchParams.set('colab-runtime-proxy-token', proxyToken);
    for (const [k, v] of Object.entries(params)) {
      url.searchParams.set(k, String(v));
    }

    const headers = {
      'X-Colab-Client-Agent': 'colab-cli',
      'X-Colab-Runtime-Proxy-Token': proxyToken,
    };
    const opts = { method, headers };
    if (jsonBody !== null) {
      headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(jsonBody);
    }

    const res = await this.fetch(url.toString(), opts);
    if (res.status === 404) {
      throw new Error(`File or directory not found on Colab VM: ${remotePath}`);
    }
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Colab Contents API ${method} failed (${res.status}): ${txt.slice(0, 300)}`);
    }
    if (method === 'DELETE') return { deleted: true, path: remotePath };
    return res.json();
  }

  // -------------------------------------------------------------------------
  // MCP JSON-RPC 2.0 Handler (called directly by mcpGateway.js!)
  // -------------------------------------------------------------------------
  async handleJsonRpc({ ownerId, serverSlug, rpc }) {
    const id = rpc?.id ?? null;
    const method = rpc?.method;
    const isGateway = serverSlug === 'gateway';

    if (method === 'initialize') {
      return {
        rpc: {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2025-03-26',
            capabilities: { tools: { listChanged: false } },
            serverInfo: {
              name: isGateway ? 'relaymcp-colab-gateway' : 'relaymcp-colab-cloud',
              version: '1.0.0',
            },
          },
        },
        decision: 'allowed',
      };
    }

    if (method === 'ping') {
      return { rpc: { jsonrpc: '2.0', id, result: {} }, decision: 'allowed' };
    }

    if (method === 'tools/list') {
      const tools = COLAB_MCP_TOOLS.map((t) => ({
        ...t,
        name: isGateway ? `colab__${t.name}` : t.name,
      }));
      return {
        rpc: { jsonrpc: '2.0', id, result: { tools } },
        decision: 'allowed',
      };
    }

    if (method === 'tools/call') {
      const rawName = String(rpc?.params?.name || '');
      const toolName = rawName.startsWith('colab__') ? rawName.slice('colab__'.length) : rawName;
      const args = rpc?.params?.arguments || {};

      try {
        const output = await this.executeTool(ownerId, toolName, args);
        const text = typeof output === 'string' ? output : JSON.stringify(output, null, 2);
        return {
          rpc: {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text }],
              isError: Boolean(output && typeof output === 'object' && output.error),
            },
          },
          decision: 'allowed',
        };
      } catch (err) {
        return {
          rpc: {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: `Error: ${err.message}` }],
              isError: true,
            },
          },
          decision: 'error',
        };
      }
    }

    return {
      rpc: {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      },
      decision: 'error',
    };
  }

  async executeTool(ownerId, toolName, args = {}) {
    switch (toolName) {
      case 'colab_new_session': {
        const assigned = await this.assignRuntime(ownerId, {
          accelerator: args.accelerator || 'CPU',
          highMem: Boolean(args.high_mem),
        });
        return {
          endpoint: assigned.endpoint,
          accelerator: assigned.accelerator || args.accelerator || 'CPU',
          variant: assigned.variant,
          status: 'ready',
        };
      }

      case 'colab_sessions': {
        const list = await this.listAssignments(ownerId);
        return {
          count: list.length,
          sessions: list.map((s) => ({
            endpoint: s.endpoint,
            accelerator: s.accelerator,
            variant: s.variant,
            machineShape: s.machineShape === 1 ? 'High-RAM' : 'Standard',
          })),
        };
      }

      case 'colab_exec': {
        if (!args.code || typeof args.code !== 'string') {
          throw new Error('code (string) is required');
        }
        const session = await this.resolveSession(ownerId, args.endpoint || '', { autoCreate: true });
        return this.executeCode(ownerId, session, args.code, { timeoutSec: args.timeout_sec });
      }

      case 'colab_shell': {
        if (!args.command || typeof args.command !== 'string') {
          throw new Error('command (string) is required');
        }
        const session = await this.resolveSession(ownerId, args.endpoint || '', { autoCreate: true });
        const wrapped = [
          'import subprocess, sys',
          `_p = subprocess.run(${JSON.stringify(args.command)}, shell=True, text=True, capture_output=True)`,
          'if _p.stdout: print(_p.stdout, end="")',
          'if _p.stderr: print(_p.stderr, end="", file=sys.stderr)',
          'print(f"\\n[exit_code={_p.returncode}]")',
        ].join('\n');
        return this.executeCode(ownerId, session, wrapped, { timeoutSec: args.timeout_sec });
      }

      case 'colab_install': {
        const pkgs = Array.isArray(args.packages) ? args.packages.map(String).filter(Boolean) : [];
        if (pkgs.length === 0) throw new Error('packages (non-empty array) is required');
        const session = await this.resolveSession(ownerId, args.endpoint || '', { autoCreate: true });
        const wrapped = [
          'import subprocess, sys',
          `_p = subprocess.run([sys.executable, "-m", "pip", "install", "-q", *${JSON.stringify(pkgs)}], text=True, capture_output=True)`,
          'if _p.stdout: print(_p.stdout, end="")',
          'if _p.stderr: print(_p.stderr, end="", file=sys.stderr)',
          'print(f"[installed exit_code={_p.returncode}]")',
        ].join('\n');
        return this.executeCode(ownerId, session, wrapped, { timeoutSec: 240 });
      }

      case 'colab_ls': {
        const session = await this.resolveSession(ownerId, args.endpoint || '', { autoCreate: false });
        const data = await this.contentsRequest(session, 'GET', args.path || '/content');
        if (data.type === 'directory' && Array.isArray(data.content)) {
          return {
            path: data.path,
            entries: data.content.map((e) => ({
              name: e.name,
              path: e.path,
              type: e.type,
              size: e.size,
              last_modified: e.last_modified,
            })),
          };
        }
        return { path: data.path, type: data.type, size: data.size };
      }

      case 'colab_read_file': {
        if (!args.path) throw new Error('path is required');
        const session = await this.resolveSession(ownerId, args.endpoint || '', { autoCreate: false });
        const data = await this.contentsRequest(session, 'GET', args.path, { params: { content: '1' } });
        if (data.type === 'directory') {
          throw new Error(`'${args.path}' is a directory; use colab_ls instead.`);
        }
        let content = data.content ?? '';
        if (data.format === 'base64') {
          const buf = Buffer.from(content, 'base64');
          // Return utf8 if printable, otherwise base64
          const text = buf.toString('utf8');
          content = text.includes('\uFFFD') ? content : text;
        } else if (data.format === 'json') {
          content = JSON.stringify(content, null, 2);
        }
        return { path: data.path, format: data.format, content };
      }

      case 'colab_write_file': {
        if (!args.path || typeof args.content !== 'string') {
          throw new Error('path and content are required');
        }
        const session = await this.resolveSession(ownerId, args.endpoint || '', { autoCreate: true });
        const b64 =
          args.encoding === 'base64'
            ? args.content
            : Buffer.from(args.content, 'utf8').toString('base64');
        const filename = String(args.path).split('/').pop() || 'file';
        await this.contentsRequest(session, 'PUT', args.path, {
          jsonBody: {
            name: filename,
            path: args.path,
            type: 'file',
            format: 'base64',
            content: b64,
            chunk: 1,
          },
        });
        return { written: true, path: args.path };
      }

      case 'colab_rm': {
        if (!args.path) throw new Error('path is required');
        const session = await this.resolveSession(ownerId, args.endpoint || '', { autoCreate: false });
        return this.contentsRequest(session, 'DELETE', args.path);
      }

      case 'colab_stop_session': {
        if (args.stop_all) {
          const list = await this.listAssignments(ownerId);
          const stopped = [];
          for (const s of list) {
            await this.unassignRuntime(ownerId, s.endpoint);
            stopped.push(s.endpoint);
          }
          return { stopped, count: stopped.length };
        }
        if (!args.endpoint) {
          throw new Error('Provide endpoint or set stop_all=true');
        }
        return this.unassignRuntime(ownerId, args.endpoint);
      }

      case 'colab_usage': {
        return this.getUsage(ownerId);
      }

      default:
        throw new Error(`Unknown Colab tool: ${toolName}`);
    }
  }
}

export function createColabRouter({ colabMcp, requireFirebaseUser }) {
  const router = express.Router();

  router.get('/api/colab/status', requireFirebaseUser, async (req, res) => {
    try {
      const status = await colabMcp.getConnectionStatus(req.user.uid);
      return res.json(status);
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  router.post('/api/colab/auth/start', requireFirebaseUser, async (req, res) => {
    try {
      const result = await colabMcp.startOAuthFlow(req.user.uid);
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  router.post('/api/colab/auth/complete', requireFirebaseUser, async (req, res) => {
    try {
      const state = String(req.body?.state || '').trim();
      const code = String(req.body?.code || '').trim();
      const deviceName = req.body?.deviceName ? String(req.body.deviceName) : undefined;
      if (!state || !code) {
        return res.status(400).json({ error: 'state and authorization code are required' });
      }
      const result = await colabMcp.completeOAuthFlow({
        ownerId: req.user.uid,
        state,
        code,
        deviceName,
      });
      return res.json(result);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  });

  router.post('/api/colab/usage', requireFirebaseUser, async (req, res) => {
    try {
      const [usage, sessions] = await Promise.all([
        colabMcp.getUsage(req.user.uid).catch((e) => ({ error: e.message })),
        colabMcp.listAssignments(req.user.uid).catch(() => []),
      ]);
      return res.json({
        usage,
        sessions: sessions.map((s) => ({
          endpoint: s.endpoint,
          accelerator: s.accelerator,
          variant: s.variant,
          machineShape: s.machineShape === 1 ? 'High-RAM' : 'Standard',
        })),
      });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  });

  router.delete('/api/colab/disconnect', requireFirebaseUser, async (req, res) => {
    try {
      const result = await colabMcp.disconnect(req.user.uid);
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  return router;
}
