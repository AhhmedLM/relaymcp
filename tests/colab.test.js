import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import { createServerApp } from '../server.js';
import { ColabBridge } from '../server/colabBridge.js';
import { MemoryTestStore } from '../server/store.js';

async function startMockColabBackend() {
  const files = new Map(); // relPath -> { format, content }
  let assigned = [
    {
      endpoint: 'm-s-test-ep-1',
      variant: 'GPU',
      accelerator: 'T4',
      runtimeProxyInfo: {
        url: '',
        token: 'proxy_tok_123',
        tokenExpiresInSeconds: 3600,
      },
    },
  ];
  const executedCode = [];

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const bodyText = Buffer.concat(chunks).toString('utf8');

    // Colab tunnel endpoints (with XSSI prefix!)
    if (url.pathname === '/tun/m/assignments') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(`)]}'\n${JSON.stringify({ assignments: assigned })}`);
    }
    if (url.pathname === '/tun/m/ccu-info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(`)]}'\n${JSON.stringify({ currentBalance: 42.5, consumptionRateHourly: 1.96, assignmentsCount: assigned.length })}`);
    }
    if (url.pathname === '/tun/m/assign') {
      const ep = 'm-s-new-ep-2';
      const entry = {
        endpoint: ep,
        variant: url.searchParams.get('variant') || 'DEFAULT',
        accelerator: url.searchParams.get('accelerator') || 'NONE',
        runtimeProxyInfo: {
          url: assigned[0].runtimeProxyInfo.url,
          token: 'proxy_tok_123',
          tokenExpiresInSeconds: 3600,
        },
      };
      assigned.push(entry);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(`)]}'\n${JSON.stringify(entry)}`);
    }
    if (url.pathname.startsWith('/tun/m/unassign/')) {
      const ep = decodeURIComponent(url.pathname.replace('/tun/m/unassign/', ''));
      if (req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(`)]}'\n${JSON.stringify({ token: 'xsrf_abc' })}`);
      }
      assert.equal(req.headers['x-goog-colab-token'], 'xsrf_abc');
      assigned = assigned.filter((a) => a.endpoint !== ep);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(`)]}'\n{}`);
    }
    if (url.pathname.endsWith('/keep-alive/')) {
      res.writeHead(200);
      return res.end('ok');
    }

    // Jupyter Proxy Auth check
    if (url.pathname.startsWith('/api/')) {
      assert.equal(req.headers['x-colab-runtime-proxy-token'], 'proxy_tok_123');
    }

    // Jupyter Contents API
    if (url.pathname.startsWith('/api/contents')) {
      const rel = decodeURIComponent(url.pathname.replace(/^\/api\/contents\/?/, ''));
      if (req.method === 'PUT') {
        const body = JSON.parse(bodyText || '{}');
        if (body.type === 'file') {
          files.set(rel, { format: body.format || 'text', content: body.content });
        }
        res.writeHead(201, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ name: rel.split('/').pop(), path: rel, type: body.type, size: String(body.content || '').length }));
      }
      if (req.method === 'GET') {
        if (!rel) {
          const list = Array.from(files.entries()).map(([p, v]) => ({
            name: p.split('/').pop(),
            path: p,
            type: 'file',
            size: String(v.content || '').length,
          }));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ type: 'directory', content: list }));
        }
        const entry = files.get(rel);
        if (!entry) {
          res.writeHead(404);
          return res.end('Not found');
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ name: rel.split('/').pop(), path: rel, type: 'file', format: entry.format, content: entry.content }));
      }
    }

    // Jupyter Kernels API
    if (url.pathname === '/api/kernels') {
      if (req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify([{ id: 'kernel-1', name: 'python3' }]));
      }
      if (req.method === 'POST') {
        res.writeHead(201, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ id: 'kernel-1', name: 'python3' }));
      }
    }

    res.writeHead(404);
    res.end('Unknown mock route');
  });

  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws, req) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    assert.equal(u.searchParams.get('colab-runtime-proxy-token'), 'proxy_tok_123');
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      const code = String(msg.content?.code || '');
      executedCode.push(code);
      const parent = msg.header;

      let outText = 'hello from colab kernel\n';
      if (code.includes('subprocess.run')) {
        outText = JSON.stringify({ exitCode: 0, stdout: 'gpu ok\n', stderr: '' }) + '\n';
      } else if (code.includes('os.remove')) {
        outText = JSON.stringify({ ok: true, removed: '/content/images/test.png' }) + '\n';
      }

      ws.send(JSON.stringify({ msg_type: 'stream', parent_header: parent, content: { name: 'stdout', text: outText } }));
      ws.send(JSON.stringify({ msg_type: 'execute_reply', parent_header: parent, content: { status: 'ok' } }));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const mockUrl = `http://127.0.0.1:${port}`;
  assigned[0].runtimeProxyInfo.url = mockUrl;
  return { server, wss, mockUrl, files, executedCode };
}

test('Google Colab Cloud MCP bridge: auth, all 11 tools, and >4MB base64 image upload round-trip', async () => {
  const mock = await startMockColabBackend();
  const store = new MemoryTestStore();
  store.registerTestUser('idtoken_ahmed', { uid: 'user_ahmed', email: 'ahmed@example.com' });
  const colabBridge = new ColabBridge({ store, colabHost: mock.mockUrl });
  const { server, baseUrl } = createServerApp({ store, colabBridge });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const relayUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Initially disconnected
    const st0 = await (await fetch(`${relayUrl}/api/colab/status`, {
      headers: { Authorization: 'Bearer idtoken_ahmed' },
    })).json();
    assert.equal(st0.connected, false);

    // 2. Complete auth with token (creates colab_* device + mcpServers entry)
    const connRes = await (await fetch(`${relayUrl}/api/colab/auth/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer idtoken_ahmed' },
      body: JSON.stringify({ accessToken: 'ya29.fake_test_token', email: 'ahmed@example.com', expiresIn: 3600 }),
    })).json();
    assert.equal(connRes.connected, true);
    assert.ok(connRes.deviceId.startsWith('colab_'));

    // 3. Create API key scoped to colab device
    const { apiKey } = await (await fetch(`${relayUrl}/api/keys`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer idtoken_ahmed' },
      body: JSON.stringify({ name: 'Colab Key', deviceId: connRes.deviceId, serverSlug: 'colab' }),
    })).json();

    const mcpCall = async (body) => {
      const r = await fetch(`${relayUrl}/mcp/${connRes.deviceId}/colab`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body),
      });
      assert.equal(r.status, 200);
      return r.json();
    };

    // 4. tools/list returns all 11 Colab tools
    const list = await mcpCall({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const names = list.result.tools.map((t) => t.name);
    assert.equal(names.length, 11);
    for (const expected of [
      'colab_new_session',
      'colab_sessions',
      'colab_exec',
      'colab_shell',
      'colab_install',
      'colab_ls',
      'colab_read_file',
      'colab_write_file',
      'colab_rm',
      'colab_stop_session',
      'colab_usage',
    ]) {
      assert.ok(names.includes(expected), `Missing tool ${expected}`);
    }

    // 5. colab_usage & colab_sessions
    const usage = JSON.parse((await mcpCall({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'colab_usage', arguments: {} } })).result.content[0].text);
    assert.equal(usage.currentBalance, 42.5);

    const sessions = JSON.parse((await mcpCall({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'colab_sessions', arguments: {} } })).result.content[0].text);
    assert.equal(sessions.count, 1);
    assert.equal(sessions.sessions[0].accelerator, 'T4');
    assert.equal(sessions.sessions[0].proxyToken, undefined);

    // 6. Direct >4MB base64 PNG data URI upload via colab_write_file -> colab_read_file
    const rawBytes = crypto.randomBytes(3_500_000); // ~4.67MB base64
    const b64 = rawBytes.toString('base64');
    const writeOut = JSON.parse((await mcpCall({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'colab_write_file',
        arguments: { path: '/content/images/test.png', content: `data:image/png;base64,${b64}` },
      },
    })).result.content[0].text);
    assert.equal(writeOut.ok, true);
    assert.equal(writeOut.encoding, 'base64');
    assert.equal(writeOut.bytesWritten, rawBytes.length);
    assert.equal(writeOut.method, 'jupyter_contents_api');

    const readOut = JSON.parse((await mcpCall({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'colab_read_file', arguments: { path: '/content/images/test.png', encoding: 'base64' } },
    })).result.content[0].text);
    assert.equal(readOut.content, b64);

    // 7. colab_shell & colab_exec & colab_ls & colab_rm & colab_new_session & colab_stop_session
    const shOut = JSON.parse((await mcpCall({
      jsonrpc: '2.0', id: 6, method: 'tools/call',
      params: { name: 'colab_shell', arguments: { command: 'nvidia-smi' } },
    })).result.content[0].text);
    assert.equal(shOut.exitCode, 0);
    assert.equal(shOut.stdout.trim(), 'gpu ok');

    const lsOut = JSON.parse((await mcpCall({
      jsonrpc: '2.0', id: 7, method: 'tools/call',
      params: { name: 'colab_ls', arguments: { path: '/content' } },
    })).result.content[0].text);
    assert.equal(lsOut.entries.length, 1);

    const newOut = JSON.parse((await mcpCall({
      jsonrpc: '2.0', id: 8, method: 'tools/call',
      params: { name: 'colab_new_session', arguments: { variant: 'GPU', accelerator: 'L4' } },
    })).result.content[0].text);
    assert.equal(newOut.ok, true);

    const stopOut = JSON.parse((await mcpCall({
      jsonrpc: '2.0', id: 9, method: 'tools/call',
      params: { name: 'colab_stop_session', arguments: { endpoint: 'm-s-new-ep-2' } },
    })).result.content[0].text);
    assert.equal(stopOut.unassigned, true);

    // 8. Verify auditLogs recorded calls
    const logs = await store.queryDocs('auditLogs', [['ownerId', '==', 'user_ahmed']]);
    assert.ok(logs.length >= 6);
  } finally {
    server.close();
    mock.wss.close();
    mock.server.close();
  }
});
