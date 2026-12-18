import crypto from 'node:crypto';
import path from 'node:path';
import WebSocket from 'ws';
import { randomId } from './store.js';

const COLAB_HOST = 'https://colab.research.google.com';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo';
const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const COLAB_SCOPES = [
  'openid',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/colaboratory',
].join(' ');

export const COLAB_TOOL_SUMMARIES = [
  {
    name: 'colab_new_session',
    description:
      'Provision a new Google Colab cloud runtime (CPU, GPU like T4/L4/A100/H100, or TPU like V5E1/V6E1) without needing a local computer.',
  },
  {
    name: 'colab_sessions',
    description: 'List all currently active Google Colab runtimes for this account.',
  },
  {
    name: 'colab_exec',
    description:
      'Execute Python code (or !bash shell commands) on a Google Colab cloud runtime. Automatically uses the active session or provisions a CPU runtime if none exists.',
  },
  {
    name: 'colab_shell',
    description:
      'Run a Linux bash shell command directly on the Google Colab cloud VM and return stdout, stderr, and exit code.',
  },
  {
    name: 'colab_install',
    description: 'Install one or more Python packages on the Google Colab cloud VM using pip.',
  },
  {
    name: 'colab_ls',
    description: 'List files and directories on the Google Colab cloud VM.',
  },
  {
    name: 'colab_read_file',
    description: 'Read the contents of a file (text or base64) on the Google Colab cloud VM.',
  },
  {
    name: 'colab_write_file',
    description: 'Write or upload a file (text or base64 / data URI) directly to the Google Colab cloud VM.',
  },
  {
    name: 'colab_rm',
    description: 'Delete a file or directory on the Google Colab cloud VM.',
  },
  {
    name: 'colab_stop_session',
    description:
      'Stop/unassign a Google Colab runtime (or all runtimes) to free resources and save compute units.',
  },
  {
    name: 'colab_usage',
    description:
      'Check Google Colab compute unit (CCU) balance, consumption rate, and eligible accelerators.',
  },
];

export const COLAB_TOOL_DEFINITIONS = [
  {
    name: 'colab_new_session',
    description: COLAB_TOOL_SUMMARIES[0].description,
    inputSchema: {
      type: 'object',
      properties: {
        variant: { type: 'string', enum: ['DEFAULT', 'CPU', 'GPU', 'TPU'], default: 'DEFAULT' },
        accelerator: {
          type: 'string',
          description: 'Optional accelerator such as T4, L4, A100, H100, V5E1, V6E1, or NONE.',
          default: 'NONE',
        },
        highMem: { type: 'boolean', default: false },
      },
    },
  },
  {
    name: 'colab_sessions',
    description: COLAB_TOOL_SUMMARIES[1].description,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'colab_exec',
    description: COLAB_TOOL_SUMMARIES[2].description,
    inputSchema: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'Python code (or !bash command) to execute.' },
        endpoint: { type: 'string', description: 'Optional specific Colab runtime endpoint ID.' },
        timeoutSecs: { type: 'integer', default: 90 },
      },
      required: ['code'],
    },
  },
  {
    name: 'colab_shell',
    description: COLAB_TOOL_SUMMARIES[3].description,
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Bash shell command to run on the Colab VM.' },
        endpoint: { type: 'string', description: 'Optional specific Colab runtime endpoint ID.' },
        cwd: { type: 'string', description: 'Optional working directory (default: /content).' },
        timeoutSecs: { type: 'integer', default: 90 },
      },
      required: ['command'],
    },
  },
  {
    name: 'colab_install',
    description: COLAB_TOOL_SUMMARIES[4].description,
    inputSchema: {
      type: 'object',
      properties: {
        packages: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of pip packages to install.',
        },
        package: {
          type: 'string',
          description: 'Single pip package or space-separated package string.',
        },
        endpoint: { type: 'string' },
      },
    },
  },
  {
    name: 'colab_ls',
    description: COLAB_TOOL_SUMMARIES[5].description,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', default: '/content' },
        endpoint: { type: 'string' },
      },
    },
  },
  {
    name: 'colab_read_file',
    description: COLAB_TOOL_SUMMARIES[6].description,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path on the Colab VM.' },
        encoding: { type: 'string', enum: ['utf8', 'base64'], default: 'utf8' },
        maxBytes: { type: 'integer', default: 10485760 },
        endpoint: { type: 'string' },
      },
      required: ['path'],
    },
  },
  {
    name: 'colab_write_file',
    description: COLAB_TOOL_SUMMARIES[7].description,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Destination path on the Colab VM (e.g. /content/image.png).' },
        content: {
          type: 'string',
          description: 'UTF-8 text, raw base64 string, or data:<mime>;base64,... URI.',
        },
        image_base64: {
          type: 'string',
          description: 'Alias for base64 image payload (raw base64 or data URI).',
        },
        data_base64: {
          type: 'string',
          description: 'Alias for base64 payload (raw base64 or data URI).',
        },
        encoding: {
          type: 'string',
          enum: ['utf8', 'base64', 'auto'],
          default: 'auto',
          description: 'Set to base64 for binary/image uploads. auto detects data:...;base64, URIs.',
        },
        endpoint: { type: 'string' },
      },
      required: ['path'],
    },
  },
  {
    name: 'colab_rm',
    description: COLAB_TOOL_SUMMARIES[8].description,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File or directory path to delete.' },
        recursive: { type: 'boolean', default: true },
        endpoint: { type: 'string' },
      },
      required: ['path'],
    },
  },
  {
    name: 'colab_stop_session',
    description: COLAB_TOOL_SUMMARIES[9].description,
    inputSchema: {
      type: 'object',
      properties: {
        endpoint: { type: 'string', description: 'Specific Colab endpoint ID to stop.' },
        all: { type: 'boolean', default: false },
      },
    },
  },
  {
    name: 'colab_usage',
    description: COLAB_TOOL_SUMMARIES[10].description,
    inputSchema: { type: 'object', properties: {} },
  },
];

function stripXssi(text) {
  return String(text || '').replace(/^\)\]\}'\s*\n?/, '');
}

function parseJsonSafe(text) {
  const cleaned = stripXssi(text).trim();
  if (!cleaned) return {};
  return JSON.parse(cleaned);
}

function makeNotebookHash() {
  return crypto.randomBytes(32).toString('base64url').slice(0, 44).padEnd(44, '_');
}

function normalizeBase64(raw) {
  const trimmed = String(raw || '').trim();
  const match = trimmed.match(/^data:([^;,]+)(?:;[^,]*)?;base64,([\s\S]*)$/i);
  if (match) {
    return {
      isDataUri: true,
      mimeType: match[1].trim().toLowerCase(),
      b64: match[2].replace(/\s+/g, ''),
    };
  }
  return {
    isDataUri: false,
    mimeType: null,
    b64: trimmed.replace(/\s+/g, ''),
  };
}

function toContentsApiPath(vmPath) {
  const raw = String(vmPath || '/content').trim() || '/content';
  const normalized = path.posix.normalize(raw);
  if (normalized === '/content' || normalized === '/content/') return '';
  if (normalized.startsWith('/content/')) {
    return normalized.slice('/content/'.length).replace(/^\/+/, '');
  }
  return null;
}

function encodeContentsPath(relPath) {
  if (!relPath) return '';
  return relPath
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function deriveColabDeviceId(ownerId) {
  const hash = crypto.createHash('sha256').update(String(ownerId)).digest('hex').slice(0, 24);
  return `colab_${hash}`;
}

export class ColabBridge {
  constructor({ store, colabHost = COLAB_HOST, fetchImpl = globalThis.fetch, WebSocketImpl = WebSocket } = {}) {
    this.store = store;
    this.colabHost = colabHost.replace(/\/+$/, '');
    this.fetch = fetchImpl;
    this.WebSocket = WebSocketImpl;
    /** @type {Map<string, string>} endpoint -> kernelId */
    this.kernelCache = new Map();
    /** @type {Map<string, { codeVerifier: string, clientId: string, clientSecret: string, redirectUri: string, ownerId: string, createdAt: number }>} */
    this.pendingAuths = new Map();
  }

  getOAuthConfig(overrides = {}) {
    return {
      clientId: String(overrides.clientId || process.env.COLAB_OAUTH_CLIENT_ID || '').trim(),
      clientSecret: String(overrides.clientSecret || process.env.COLAB_OAUTH_CLIENT_SECRET || '').trim(),
      redirectUri: String(
        overrides.redirectUri || process.env.COLAB_OAUTH_REDIRECT_URI || 'http://127.0.0.1:8085'
      ).trim(),
    };
  }

  async getConnection(ownerId) {
    return this.store.getDoc('colabConnections', ownerId);
  }

  async ensureDeviceDocs(ownerId, { deviceId, email }) {
    const nowIso = new Date().toISOString();
    const resolvedDeviceId = deviceId || deriveColabDeviceId(ownerId);
    const existing = await this.store.getDoc('devices', resolvedDeviceId);
    await this.store.setDoc(
      'devices',
      resolvedDeviceId,
      {
        ownerId,
        name: existing?.name || 'Google Colab Cloud',
        os: 'linux',
        status: 'online',
        gatewayEnabled: existing?.gatewayEnabled !== false,
        killSwitchActive: Boolean(existing?.killSwitchActive),
        lastSeenAt: nowIso,
        createdAt: existing?.createdAt || nowIso,
      },
      { merge: true }
    );

    await this.store.setDoc(
      'mcpServers',
      `${resolvedDeviceId}__colab`,
      {
        ownerId,
        deviceId: resolvedDeviceId,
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
        tools: COLAB_TOOL_SUMMARIES,
        updatedAt: nowIso,
      },
      { merge: true }
    );

    if (email !== undefined) {
      await this.store.updateDoc('colabConnections', ownerId, {
        deviceId: resolvedDeviceId,
        email,
        updatedAt: nowIso,
      });
    }
    return resolvedDeviceId;
  }

  async startAuth(ownerId, body = {}) {
    const { clientId, clientSecret, redirectUri } = this.getOAuthConfig(body);
    if (!clientId) {
      return {
        mode: 'manual_token',
        message:
          'COLAB_OAUTH_CLIENT_ID is not configured on the server. Provide clientId/clientSecret or paste an accessToken/refreshToken in /api/colab/auth/complete.',
      };
    }
    const state = randomId('colabauth');
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

    this.pendingAuths.set(state, {
      codeVerifier,
      clientId,
      clientSecret,
      redirectUri,
      ownerId,
      createdAt: Date.now(),
    });

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: COLAB_SCOPES,
      access_type: 'offline',
      prompt: 'consent',
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      state,
    });
    return {
      mode: 'oauth',
      state,
      authUrl: `${GOOGLE_AUTH_URL}?${params.toString()}`,
      redirectUri,
    };
  }

  async completeAuth(ownerId, body = {}) {
    let accessToken = String(body.accessToken || '').trim();
    let refreshToken = String(body.refreshToken || '').trim();
    let expiresIn = Number(body.expiresIn || 3600);

    if (!accessToken && body.code) {
      const stateKey = String(body.state || '').trim();
      const pending = this.pendingAuths.get(stateKey);
      const { clientId, clientSecret, redirectUri } = this.getOAuthConfig({
        clientId: body.clientId || pending?.clientId,
        clientSecret: body.clientSecret || pending?.clientSecret,
        redirectUri: body.redirectUri || pending?.redirectUri,
      });
      if (!clientId) {
        throw new Error('Missing OAuth clientId to exchange authorization code');
      }
      const form = new URLSearchParams({
        grant_type: 'authorization_code',
        code: String(body.code).trim(),
        client_id: clientId,
        redirect_uri: redirectUri,
      });
      if (clientSecret) form.set('client_secret', clientSecret);
      if (pending?.codeVerifier) form.set('code_verifier', pending.codeVerifier);

      const tokRes = await this.fetch(GOOGLE_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      });
      const tokData = await tokRes.json();
      if (!tokRes.ok || !tokData.access_token) {
        throw new Error(`Google OAuth exchange failed: ${tokData.error_description || tokData.error || tokRes.status}`);
      }
      accessToken = tokData.access_token;
      refreshToken = tokData.refresh_token || refreshToken;
      expiresIn = Number(tokData.expires_in || 3600);
      if (stateKey) this.pendingAuths.delete(stateKey);
    }

    if (!accessToken) {
      throw new Error('Provide either authorization code or accessToken');
    }

    let email = String(body.email || '').trim();
    try {
      const uRes = await this.fetch(GOOGLE_USERINFO_URL, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (uRes.ok) {
        const uData = await uRes.json();
        email = uData.email || email;
      }
    } catch {
      // non-fatal
    }

    const existing = await this.getConnection(ownerId);
    const deviceId = existing?.deviceId || deriveColabDeviceId(ownerId);
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();

    await this.store.setDoc(
      'colabConnections',
      ownerId,
      {
        ownerId,
        deviceId,
        email,
        accessToken,
        refreshToken: refreshToken || existing?.refreshToken || '',
        expiresAt,
        connectedAt: existing?.connectedAt || nowIso,
        updatedAt: nowIso,
      },
      { merge: true }
    );

    await this.ensureDeviceDocs(ownerId, { deviceId, email });
    return {
      connected: true,
      deviceId,
      email,
      expiresAt,
    };
  }

  async disconnect(ownerId) {
    const existing = await this.getConnection(ownerId);
    await this.store.deleteDoc('colabConnections', ownerId);
    if (existing?.deviceId) {
      await this.store.updateDoc('devices', existing.deviceId, {
        status: 'offline',
        lastSeenAt: new Date().toISOString(),
      }).catch(() => {});
    }
    return { connected: false };
  }

  async getValidAccessToken(ownerId) {
    const conn = await this.getConnection(ownerId);
    if (!conn || !conn.accessToken) {
      throw new Error('Google Colab is not connected for this account. Reconnect via /api/colab/auth/start.');
    }

    const expiresMs = conn.expiresAt ? new Date(conn.expiresAt).getTime() : 0;
    const isExpiring = !expiresMs || expiresMs - Date.now() < 120_000;

    if (isExpiring && conn.refreshToken) {
      const { clientId, clientSecret } = this.getOAuthConfig();
      if (clientId) {
        const form = new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: conn.refreshToken,
          client_id: clientId,
        });
        if (clientSecret) form.set('client_secret', clientSecret);
        try {
          const res = await this.fetch(GOOGLE_TOKEN_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: form.toString(),
          });
          if (res.ok) {
            const data = await res.json();
            if (data.access_token) {
              const newExpires = new Date(Date.now() + Number(data.expires_in || 3600) * 1000).toISOString();
              await this.store.updateDoc('colabConnections', ownerId, {
                accessToken: data.access_token,
                expiresAt: newExpires,
                updatedAt: new Date().toISOString(),
              });
              return data.access_token;
            }
          }
        } catch {
          // fall through to existing token so Colab reports exact 401 if expired
        }
      }
    }

    return conn.accessToken;
  }

  async colabTunFetch(ownerId, urlPath, { method = 'GET', headers = {}, body } = {}) {
    const accessToken = await this.getValidAccessToken(ownerId);
    const url = urlPath.startsWith('http') ? urlPath : `${this.colabHost}${urlPath}`;
    const res = await this.fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
        'X-Colab-Tunnel': 'Google',
        ...headers,
      },
      body,
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`Colab API ${method} ${urlPath} failed (${res.status}): ${text.slice(0, 400)}`);
    }
    return { status: res.status, text, json: parseJsonSafe(text), headers: res.headers };
  }

  async listAssignments(ownerId) {
    const { json } = await this.colabTunFetch(ownerId, '/tun/m/assignments');
    const raw = Array.isArray(json?.assignments) ? json.assignments : [];
    return raw.map((a) => ({
      endpoint: a.endpoint,
      variant: a.variant || 'DEFAULT',
      accelerator: a.accelerator || 'NONE',
      machineShape: a.machineShape || '',
      proxyUrl: a.runtimeProxyInfo?.url || '',
      proxyToken: a.runtimeProxyInfo?.token || '',
      tokenExpiresInSeconds: a.runtimeProxyInfo?.tokenExpiresInSeconds || 0,
    }));
  }

  async assignRuntime(ownerId, { variant = 'DEFAULT', accelerator = 'NONE', highMem = false } = {}) {
    const normVar = String(variant || 'DEFAULT').toUpperCase();
    const normAcc = String(accelerator || 'NONE').toUpperCase();
    const apiVariant = normVar === 'CPU' ? 'DEFAULT' : normVar;
    const params = new URLSearchParams({
      nbh: makeNotebookHash(),
      nsa: '1',
    });
    if (apiVariant !== 'DEFAULT') params.set('variant', apiVariant);
    if (normAcc !== 'NONE') params.set('accelerator', normAcc);
    if (highMem) params.set('shape', 'hm');

    const getPath = `/tun/m/assign?${params.toString()}`;
    const initial = await this.colabTunFetch(ownerId, getPath, { method: 'GET' });
    let result = initial.json;

    // Some assignments require POST with the returned XSRF token
    if (!result?.endpoint && result?.token) {
      const posted = await this.colabTunFetch(ownerId, getPath, {
        method: 'POST',
        headers: { 'X-Goog-Colab-Token': result.token },
      });
      result = posted.json;
    }

    if (!result?.endpoint) {
      throw new Error(`Colab did not return an assigned endpoint: ${JSON.stringify(result).slice(0, 400)}`);
    }

    // Best-effort keep-alive ping
    this.fetch(`${this.colabHost}/tun/m/${encodeURIComponent(result.endpoint)}/keep-alive/`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${await this.getValidAccessToken(ownerId)}`,
        'X-Colab-Tunnel': 'Google',
      },
      signal: AbortSignal.timeout(4000),
    }).catch(() => {});

    return {
      endpoint: result.endpoint,
      variant: apiVariant,
      accelerator: result.accelerator || normAcc,
      proxyUrl: result.runtimeProxyInfo?.url || '',
      proxyToken: result.runtimeProxyInfo?.token || '',
    };
  }

  async resolveRuntime(ownerId, endpoint, { autoCreate = true } = {}) {
    const sessions = await this.listAssignments(ownerId);
    let chosen = endpoint
      ? sessions.find((s) => s.endpoint === endpoint)
      : sessions[0];

    if (!chosen) {
      if (endpoint) {
        throw new Error(`Colab runtime endpoint '${endpoint}' not found among active assignments`);
      }
      if (!autoCreate) {
        throw new Error('No active Google Colab runtime found. Call colab_new_session first.');
      }
      chosen = await this.assignRuntime(ownerId, { variant: 'DEFAULT', accelerator: 'NONE' });
      if (!chosen.proxyUrl || !chosen.proxyToken) {
        const refreshed = await this.listAssignments(ownerId);
        chosen = refreshed.find((s) => s.endpoint === chosen.endpoint) || chosen;
      }
    }

    if (!chosen.proxyUrl || !chosen.proxyToken) {
      throw new Error(`Colab runtime '${chosen.endpoint}' is missing runtimeProxyInfo credentials`);
    }
    return chosen;
  }

  async unassignRuntime(ownerId, endpoint) {
    const p = `/tun/m/unassign/${encodeURIComponent(endpoint)}`;
    const pre = await this.colabTunFetch(ownerId, p, { method: 'GET' });
    const xsrf = pre.json?.token || '';
    const headers = xsrf ? { 'X-Goog-Colab-Token': xsrf } : {};
    await this.colabTunFetch(ownerId, p, { method: 'POST', headers });
    this.kernelCache.delete(endpoint);
    return { unassigned: true, endpoint };
  }

  async ensureKernel(runtime) {
    const proxyBase = runtime.proxyUrl.replace(/\/+$/, '');
    const authHeaders = {
      'X-Colab-Runtime-Proxy-Token': runtime.proxyToken,
      'Content-Type': 'application/json',
    };

    const cached = this.kernelCache.get(runtime.endpoint);
    if (cached) {
      try {
        const chk = await this.fetch(`${proxyBase}/api/kernels/${encodeURIComponent(cached)}`, {
          headers: authHeaders,
          signal: AbortSignal.timeout(8000),
        });
        if (chk.ok) return cached;
      } catch {
        // recreate below
      }
      this.kernelCache.delete(runtime.endpoint);
    }

    // Reuse existing kernel on the VM if present
    try {
      const listRes = await this.fetch(`${proxyBase}/api/kernels`, {
        headers: authHeaders,
        signal: AbortSignal.timeout(10000),
      });
      if (listRes.ok) {
        const kernels = await listRes.json();
        if (Array.isArray(kernels) && kernels[0]?.id) {
          this.kernelCache.set(runtime.endpoint, kernels[0].id);
          return kernels[0].id;
        }
      }
    } catch {
      // fall through to create
    }

    const createRes = await this.fetch(`${proxyBase}/api/kernels`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ name: 'python3' }),
      signal: AbortSignal.timeout(20000),
    });
    if (!createRes.ok) {
      const errTxt = await createRes.text();
      throw new Error(`Failed creating Jupyter kernel (${createRes.status}): ${errTxt.slice(0, 300)}`);
    }
    const created = await createRes.json();
    this.kernelCache.set(runtime.endpoint, created.id);
    return created.id;
  }

  async executeOnKernel(runtime, code, { timeoutSecs = 90 } = {}) {
    const kernelId = await this.ensureKernel(runtime);
    const proxyBase = runtime.proxyUrl.replace(/\/+$/, '');
    const wsBase = proxyBase.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
    const sessionId = randomId('rmcp');
    const msgId = randomId('exec');
    const wsUrl = `${wsBase}/api/kernels/${encodeURIComponent(kernelId)}/channels?session_id=${encodeURIComponent(sessionId)}&colab-runtime-proxy-token=${encodeURIComponent(runtime.proxyToken)}`;

    return new Promise((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      let resultText = '';
      let errorInfo = null;
      let done = false;

      const ws = new this.WebSocket(wsUrl, {
        headers: { 'X-Colab-Runtime-Proxy-Token': runtime.proxyToken },
      });

      const finish = (err, val) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try {
          ws.close();
        } catch {
          // ignore
        }
        if (err) reject(err);
        else resolve(val);
      };

      const timer = setTimeout(() => {
        finish(new Error(`Colab kernel execution timed out after ${timeoutSecs}s`));
      }, Math.max(5, Math.min(300, Number(timeoutSecs) || 90)) * 1000);

      ws.once('open', () => {
        const msg = {
          header: {
            msg_id: msgId,
            username: 'relaymcp',
            session: sessionId,
            msg_type: 'execute_request',
            version: '5.3',
            date: new Date().toISOString(),
          },
          parent_header: {},
          metadata: {},
          channel: 'shell',
          content: {
            code: String(code || ''),
            silent: false,
            store_history: false,
            user_expressions: {},
            allow_stdin: false,
            stop_on_error: true,
          },
        };
        ws.send(JSON.stringify(msg));
      });

      ws.on('message', (raw) => {
        let m;
        try {
          m = JSON.parse(raw.toString('utf8'));
        } catch {
          return;
        }
        if (m.parent_header?.msg_id !== msgId) return;
        const t = m.msg_type || m.header?.msg_type;
        const c = m.content || {};

        if (t === 'stream') {
          if (c.name === 'stderr') stderr += String(c.text || '');
          else stdout += String(c.text || '');
        } else if (t === 'execute_result' || t === 'display_data') {
          const plain = c.data?.['text/plain'];
          if (plain) resultText += (resultText ? '\n' : '') + String(plain);
        } else if (t === 'error') {
          errorInfo = {
            ename: c.ename || 'Error',
            evalue: c.evalue || '',
            traceback: Array.isArray(c.traceback) ? c.traceback.join('\n') : '',
          };
        } else if (t === 'execute_reply') {
          finish(null, {
            endpoint: runtime.endpoint,
            status: c.status || (errorInfo ? 'error' : 'ok'),
            stdout,
            stderr,
            result: resultText,
            error: errorInfo,
          });
        }
      });

      ws.once('error', (err) => {
        finish(new Error(`Colab kernel WebSocket error: ${err.message}`));
      });

      ws.once('close', () => {
        if (!done) {
          finish(new Error('Colab kernel WebSocket closed before execute_reply'));
        }
      });
    });
  }

  async contentsFetch(runtime, relPath, { method = 'GET', query = '', body } = {}) {
    const proxyBase = runtime.proxyUrl.replace(/\/+$/, '');
    const encoded = encodeContentsPath(relPath);
    const url = `${proxyBase}/api/contents${encoded ? '/' + encoded : ''}${query ? '?' + query : ''}`;
    const res = await this.fetch(url, {
      method,
      headers: {
        'X-Colab-Runtime-Proxy-Token': runtime.proxyToken,
        'Content-Type': 'application/json',
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`Colab Contents API ${method} /${relPath} failed (${res.status}): ${text.slice(0, 300)}`);
    }
    return text ? JSON.parse(text) : {};
  }

  async writeFile(runtime, { filePath, content, encoding = 'auto' }) {
    const targetPath = String(filePath || '').trim();
    if (!targetPath) throw new Error("Missing 'path' argument");

    const norm = normalizeBase64(content);
    const isBase64 =
      encoding === 'base64' || (encoding === 'auto' && norm.isDataUri);
    const payload = isBase64 ? norm.b64 : String(content ?? '');
    const relPath = toContentsApiPath(targetPath);

    // Ensure parent directory exists via fast Contents API / Python helper
    const parentDir = path.posix.dirname(targetPath);
    if (relPath !== null) {
      try {
        // Ensure parent dirs exist inside /content/
        const parts = path.posix.dirname(relPath).split('/').filter((p) => p && p !== '.');
        let cur = '';
        for (const part of parts) {
          cur = cur ? `${cur}/${part}` : part;
          await this.contentsFetch(runtime, cur, { method: 'PUT', body: { type: 'directory' } }).catch(() => {});
        }
        const saved = await this.contentsFetch(runtime, relPath, {
          method: 'PUT',
          body: {
            type: 'file',
            format: isBase64 ? 'base64' : 'text',
            content: payload,
          },
        });
        const byteCount = isBase64 ? Buffer.from(payload, 'base64').length : Buffer.byteLength(payload, 'utf8');
        return {
          ok: true,
          endpoint: runtime.endpoint,
          path: targetPath,
          encoding: isBase64 ? 'base64' : 'utf8',
          bytesWritten: byteCount,
          size: saved?.size ?? byteCount,
          method: 'jupyter_contents_api',
        };
      } catch {
        // Fall through to kernel write fallback (e.g. for large files or non-standard paths)
      }
    }

    // Fallback: write directly via Python kernel (handles ANY path on the Colab VM + base64 safely)
    const py = [
      'import base64, os, json',
      `target = ${JSON.stringify(targetPath)}`,
      'os.makedirs(os.path.dirname(target) or "/content", exist_ok=True)',
      isBase64
        ? `data = base64.b64decode(${JSON.stringify(payload)})`
        : `data = ${JSON.stringify(payload)}.encode("utf-8")`,
      'with open(target, "wb") as f: f.write(data)',
      'print(json.dumps({"ok": True, "path": target, "bytesWritten": len(data)}))',
    ].join('\n');
    const exec = await this.executeOnKernel(runtime, py, { timeoutSecs: 90 });
    if (exec.error) {
      throw new Error(`colab_write_file failed: ${exec.error.ename}: ${exec.error.evalue}`);
    }
    const parsed = (() => {
      try {
        return JSON.parse(exec.stdout.trim().split('\n').pop() || '{}');
      } catch {
        return { ok: true, path: targetPath };
      }
    })();
    return {
      ...parsed,
      endpoint: runtime.endpoint,
      encoding: isBase64 ? 'base64' : 'utf8',
      method: 'kernel_python',
    };
  }

  async readFile(runtime, { filePath, encoding = 'utf8', maxBytes = 10 * 1024 * 1024 }) {
    const targetPath = String(filePath || '').trim();
    if (!targetPath) throw new Error("Missing 'path' argument");
    const isBase64 = encoding === 'base64';
    const relPath = toContentsApiPath(targetPath);

    if (relPath !== null) {
      try {
        const res = await this.contentsFetch(runtime, relPath, {
          method: 'GET',
          query: `content=1&format=${isBase64 ? 'base64' : 'text'}`,
        });
        const content = String(res.content ?? '');
        const sizeBytes = isBase64
          ? Buffer.from(content.replace(/\s+/g, ''), 'base64').length
          : Buffer.byteLength(content, 'utf8');
        if (sizeBytes > maxBytes) {
          throw new Error(`File size (${sizeBytes} bytes) exceeds maxBytes (${maxBytes})`);
        }
        return {
          endpoint: runtime.endpoint,
          path: targetPath,
          encoding: isBase64 ? 'base64' : 'utf8',
          content: isBase64 ? content.replace(/\s+/g, '') : content,
          sizeBytes,
        };
      } catch (err) {
        if (err.message.includes('exceeds maxBytes')) throw err;
        // fall through to kernel read
      }
    }

    const py = [
      'import base64, os, json',
      `target = ${JSON.stringify(targetPath)}`,
      `max_b = ${Number(maxBytes) || 10485760}`,
      'if not os.path.isfile(target): raise FileNotFoundError(target)',
      'size = os.path.getsize(target)',
      'if size > max_b: raise ValueError(f"File size ({size} bytes) exceeds maxBytes ({max_b})")',
      'with open(target, "rb") as f: raw = f.read()',
      isBase64
        ? 'out = base64.b64encode(raw).decode("ascii")'
        : 'out = raw.decode("utf-8", errors="replace")',
      'print(json.dumps({"sizeBytes": len(raw), "content": out}))',
    ].join('\n');
    const exec = await this.executeOnKernel(runtime, py, { timeoutSecs: 60 });
    if (exec.error) {
      throw new Error(`colab_read_file failed: ${exec.error.ename}: ${exec.error.evalue}`);
    }
    const parsed = JSON.parse(exec.stdout.trim().split('\n').pop() || '{}');
    return {
      endpoint: runtime.endpoint,
      path: targetPath,
      encoding: isBase64 ? 'base64' : 'utf8',
      ...parsed,
    };
  }

  async callTool(ownerId, name, args = {}) {
    switch (name) {
      case 'colab_usage': {
        const { json } = await this.colabTunFetch(ownerId, '/tun/m/ccu-info');
        return json;
      }

      case 'colab_sessions': {
        const sessions = await this.listAssignments(ownerId);
        return {
          count: sessions.length,
          sessions: sessions.map(({ proxyToken: _pt, ...pub }) => pub),
        };
      }

      case 'colab_new_session': {
        const rt = await this.assignRuntime(ownerId, {
          variant: args.variant || 'DEFAULT',
          accelerator: args.accelerator || 'NONE',
          highMem: Boolean(args.highMem),
        });
        const { proxyToken: _pt, ...pub } = rt;
        return { ok: true, session: pub };
      }

      case 'colab_stop_session': {
        if (args.all) {
          const sessions = await this.listAssignments(ownerId);
          const stopped = [];
          for (const s of sessions) {
            await this.unassignRuntime(ownerId, s.endpoint);
            stopped.push(s.endpoint);
          }
          return { ok: true, stopped };
        }
        if (!args.endpoint) {
          throw new Error("Provide 'endpoint' or set 'all': true");
        }
        return this.unassignRuntime(ownerId, String(args.endpoint));
      }

      case 'colab_exec': {
        const code = String(args.code || '');
        if (!code.trim()) throw new Error("Missing 'code' argument");
        const rt = await this.resolveRuntime(ownerId, args.endpoint, { autoCreate: true });
        return this.executeOnKernel(rt, code, { timeoutSecs: args.timeoutSecs || 90 });
      }

      case 'colab_shell': {
        const command = String(args.command || '');
        if (!command.trim()) throw new Error("Missing 'command' argument");
        const rt = await this.resolveRuntime(ownerId, args.endpoint, { autoCreate: true });
        const cwd = String(args.cwd || '/content');
        const py = [
          'import subprocess, json',
          `p = subprocess.run(${JSON.stringify(command)}, shell=True, cwd=${JSON.stringify(cwd)}, capture_output=True, text=True, timeout=${Math.max(5, Math.min(300, Number(args.timeoutSecs) || 90))})`,
          'print(json.dumps({"exitCode": p.returncode, "stdout": p.stdout[:65536], "stderr": p.stderr[:32768]}))',
        ].join('\n');
        const exec = await this.executeOnKernel(rt, py, { timeoutSecs: (Number(args.timeoutSecs) || 90) + 10 });
        if (exec.error) {
          throw new Error(`colab_shell failed: ${exec.error.ename}: ${exec.error.evalue}`);
        }
        try {
          return { endpoint: rt.endpoint, ...JSON.parse(exec.stdout.trim().split('\n').pop() || '{}') };
        } catch {
          return { endpoint: rt.endpoint, exitCode: 0, stdout: exec.stdout, stderr: exec.stderr };
        }
      }

      case 'colab_install': {
        const list = Array.isArray(args.packages)
          ? args.packages.map(String).filter(Boolean)
          : String(args.package || '')
              .split(/\s+/)
              .filter(Boolean);
        if (list.length === 0) throw new Error("Provide 'packages' array or 'package' string");
        return this.callTool(ownerId, 'colab_shell', {
          command: `pip install -q ${list.map((p) => `'${p.replace(/'/g, "'\\''")}'`).join(' ')}`,
          endpoint: args.endpoint,
          timeoutSecs: 180,
        });
      }

      case 'colab_ls': {
        const targetPath = String(args.path || '/content');
        const rt = await this.resolveRuntime(ownerId, args.endpoint, { autoCreate: true });
        const relPath = toContentsApiPath(targetPath);
        if (relPath !== null) {
          try {
            const res = await this.contentsFetch(rt, relPath, { method: 'GET', query: 'content=1' });
            const items = Array.isArray(res.content)
              ? res.content.map((e) => ({
                  name: e.name,
                  path: `/content/${e.path}`.replace(/\/+/g, '/'),
                  type: e.type,
                  size: e.size ?? 0,
                  lastModified: e.last_modified || '',
                }))
              : [];
            return { endpoint: rt.endpoint, path: targetPath, entries: items };
          } catch {
            // fallback to kernel
          }
        }
        const py = [
          'import os, json',
          `p = ${JSON.stringify(targetPath)}`,
          'out = []',
          'for name in sorted(os.listdir(p)):',
          '  full = os.path.join(p, name)',
          '  st = os.stat(full) if os.path.exists(full) else None',
          '  out.append({"name": name, "path": full, "type": "directory" if os.path.isdir(full) else "file", "size": st.st_size if st else 0})',
          'print(json.dumps(out))',
        ].join('\n');
        const exec = await this.executeOnKernel(rt, py, { timeoutSecs: 30 });
        if (exec.error) throw new Error(`colab_ls failed: ${exec.error.ename}: ${exec.error.evalue}`);
        return { endpoint: rt.endpoint, path: targetPath, entries: JSON.parse(exec.stdout.trim().split('\n').pop() || '[]') };
      }

      case 'colab_write_file': {
        const content =
          args.content ?? args.image_base64 ?? args.imageBase64 ?? args.data_base64 ?? args.dataBase64;
        if (content === undefined || content === null) {
          throw new Error("Missing 'content' (or 'image_base64' / 'data_base64') argument");
        }
        const rt = await this.resolveRuntime(ownerId, args.endpoint, { autoCreate: true });
        return this.writeFile(rt, {
          filePath: args.path,
          content,
          encoding: args.encoding || 'auto',
        });
      }

      case 'colab_read_file': {
        const rt = await this.resolveRuntime(ownerId, args.endpoint, { autoCreate: true });
        return this.readFile(rt, {
          filePath: args.path,
          encoding: args.encoding || 'utf8',
          maxBytes: args.maxBytes || 10 * 1024 * 1024,
        });
      }

      case 'colab_rm': {
        const targetPath = String(args.path || '').trim();
        if (!targetPath) throw new Error("Missing 'path' argument");
        const rt = await this.resolveRuntime(ownerId, args.endpoint, { autoCreate: true });
        const py = [
          'import os, shutil, json',
          `p = ${JSON.stringify(targetPath)}`,
          `rec = ${args.recursive !== false ? 'True' : 'False'}`,
          'if os.path.isdir(p) and not os.path.islink(p):',
          '  shutil.rmtree(p) if rec else os.rmdir(p)',
          'elif os.path.lexists(p):',
          '  os.remove(p)',
          'print(json.dumps({"ok": True, "removed": p}))',
        ].join('\n');
        const exec = await this.executeOnKernel(rt, py, { timeoutSecs: 30 });
        if (exec.error) throw new Error(`colab_rm failed: ${exec.error.ename}: ${exec.error.evalue}`);
        return { endpoint: rt.endpoint, ...JSON.parse(exec.stdout.trim().split('\n').pop() || '{}') };
      }

      default:
        throw new Error(`Unknown Colab MCP tool: ${name}`);
    }
  }

  async handleJsonRpc({ ownerId, rpc }) {
    const id = rpc?.id ?? null;
    const method = String(rpc?.method || '');
    const params = rpc?.params || {};

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }
    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2025-03-26',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'relaymcp-google-colab', version: '1.1.0' },
        },
      };
    }
    if (method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: { tools: COLAB_TOOL_DEFINITIONS },
      };
    }
    if (method === 'tools/call') {
      const toolName = String(params?.name || '');
      const toolArgs = params?.arguments || {};
      try {
        const result = await this.callTool(ownerId, toolName, toolArgs);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
            isError: false,
          },
        };
      } catch (err) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: String(err?.message || err) }],
            isError: true,
          },
        };
      }
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  }
}
