import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import { createServerApp } from '../server.js';
import { ColabMcpService } from '../server/colabMcp.js';
import { MemoryTestStore } from '../server/store.js';

async function startMockColabServer() {
  const state = {
    assignments: [],
    files: new Map([
      ['/content/hello.txt', { name: 'hello.txt', path: 'content/hello.txt', type: 'file', format: 'text', content: 'hi from colab' }],
    ]),
    tokenCalls: 0,
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const bodyStr = Buffer.concat(chunks).toString('utf8');

      // Colab Tunnel API
      if (url.pathname === '/tun/m/assignments') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(`)]}'\n${JSON.stringify({ assignments: state.assignments })}`);
      }

      if (url.pathname === '/tun/m/ccu-info') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(`)]}'\n${JSON.stringify({ currentBalance: 98.5, consumptionRateHourly: 1.2 })}`);
      }

      if (url.pathname === '/tun/m/assign' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(`)]}'\n${JSON.stringify({ token: 'xsrf_assign_1', acc: 'T4', nbh: 'x', variant: 'GPU' })}`);
      }

      if (url.pathname === '/tun/m/assign' && req.method === 'POST') {
        const proxyUrl = `http://127.0.0.1:${server.address().port}`;
        const acc = url.searchParams.get('accelerator') || 'NONE';
        const assignment = {
          endpoint: `m-s-mock-${state.assignments.length + 1}`,
          accelerator: acc,
          variant: acc === 'NONE' ? 0 : 1,
          machineShape: 0,
          runtimeProxyInfo: {
            token: 'proxy_tok_123',
            tokenExpiresInSeconds: 3600,
            url: proxyUrl,
          },
        };
        state.assignments.push(assignment);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(`)]}'\n${JSON.stringify(assignment)}`);
      }

      if (url.pathname.startsWith('/tun/m/unassign/') && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(`)]}'\n${JSON.stringify({ token: 'xsrf_unassign_1' })}`);
      }

      if (url.pathname.startsWith('/tun/m/unassign/') && req.method === 'POST') {
        const ep = decodeURIComponent(url.pathname.split('/').pop());
        state.assignments = state.assignments.filter((a) => a.endpoint !== ep);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(`)]}'\n{}`);
      }

      // Jupyter Kernel REST API
      if (url.pathname === '/api/kernels' && req.method === 'POST') {
        res.writeHead(201, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ id: 'kern_mock_1', name: 'python3' }));
      }
      if (url.pathname === '/api/kernels/kern_mock_1' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ id: 'kern_mock_1', name: 'python3' }));
      }

      // Jupyter Contents API
      if (url.pathname.startsWith('/api/contents/')) {
        const relPath = '/' + decodeURIComponent(url.pathname.slice('/api/contents/'.length));
        if (req.method === 'PUT') {
          const parsed = JSON.parse(bodyStr || '{}');
          state.files.set(relPath, parsed);
          res.writeHead(201, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ path: relPath, type: 'file' }));
        }
        if (req.method === 'GET') {
          if (relPath === '/content') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(
              JSON.stringify({
                type: 'directory',
                path: 'content',
                content: Array.from(state.files.entries()).map(([p, f]) => ({
                  name: p.split('/').pop(),
                  path: p.replace(/^\//, ''),
                  type: 'file',
                  size: String(f.content || '').length,
                })),
              })
            );
          }
          const found = state.files.get(relPath);
          if (!found) {
            res.writeHead(404);
            return res.end('not found');
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify(found));
        }
        if (req.method === 'DELETE') {
          state.files.delete(relPath);
          res.writeHead(204);
          return res.end();
        }
      }

      res.writeHead(404);
      res.end('Not found');
    });
  });

  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws) => {
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.header?.msg_type === 'execute_request') {
        const parent = { msg_id: msg.header.msg_id };
        ws.send(
          JSON.stringify({
            msg_type: 'stream',
            parent_header: parent,
            content: { name: 'stdout', text: `ran:${msg.content.code}\n` },
          })
        );
        ws.send(
          JSON.stringify({
            msg_type: 'status',
            parent_header: parent,
            content: { execution_state: 'idle' },
          })
        );
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return { server, wss, baseUrl, state };
}

test('Cloud Colab MCP: OAuth connect -> Zero-PC Remote MCP exec/files/usage -> Kill Switch -> Disconnect', async () => {
  const mockColab = await startMockColabServer();
  const store = new MemoryTestStore();
  store.registerTestUser('idtoken_alice', { uid: 'user_alice', email: 'alice@example.com' });

  // Custom fetch that intercepts Google OAuth/userinfo and forwards Colab URLs to mockColab
  const customFetch = async (urlStr, opts) => {
    const u = String(urlStr);
    if (u === 'https://oauth2.googleapis.com/token') {
      mockColab.state.tokenCalls += 1;
      return new Response(
        JSON.stringify({
          access_token: 'ya29.mock_colab_access',
          refresh_token: '1//mock_colab_refresh',
          expires_in: 3600,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (u === 'https://www.googleapis.com/oauth2/v2/userinfo') {
      return new Response(JSON.stringify({ email: 'alice.colab@gmail.com' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return fetch(urlStr, opts);
  };

  const colabMcp = new ColabMcpService({
    store,
    fetchImpl: customFetch,
    colabDomain: mockColab.baseUrl,
  });

  const { server } = createServerApp({ store, colabMcp });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Start & Complete Colab OAuth flow
    const startRes = await fetch(`${baseUrl}/api/colab/auth/start`, {
      method: 'POST',
      headers: { Authorization: 'Bearer idtoken_alice' },
    });
    assert.equal(startRes.status, 200);
    const { state, authUrl } = await startRes.json();
    assert.ok(authUrl.includes('accounts.google.com/o/oauth2/auth'));
    assert.ok(authUrl.includes('colaboratory'));

    const completeRes = await fetch(`${baseUrl}/api/colab/auth/complete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer idtoken_alice',
      },
      body: JSON.stringify({ state, code: '4/0MockAuthCode' }),
    });
    assert.equal(completeRes.status, 200);
    const completed = await completeRes.json();
    assert.equal(completed.connected, true);
    assert.equal(completed.email, 'alice.colab@gmail.com');
    assert.ok(completed.deviceId.startsWith('colab_'));

    const { deviceId } = completed;

    // 2. Create API key scoped to this Cloud Colab device
    const keyRes = await fetch(`${baseUrl}/api/keys`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer idtoken_alice',
      },
      body: JSON.stringify({ name: 'Any Agent Key', deviceId, serverSlug: 'colab' }),
    });
    assert.equal(keyRes.status, 201);
    const { apiKey } = await keyRes.json();

    // 3. Call MCP tools/list directly with ZERO desktop PC online!
    const listRes = await fetch(`${baseUrl}/mcp/${deviceId}/colab`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    const toolNames = listBody.result.tools.map((t) => t.name);
    assert.ok(toolNames.includes('colab_new_session'));
    assert.ok(toolNames.includes('colab_exec'));
    assert.ok(toolNames.includes('colab_shell'));

    // 4. Provision a T4 GPU session via MCP
    const newSessRes = await fetch(`${baseUrl}/mcp/${deviceId}/colab`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'colab_new_session', arguments: { accelerator: 'T4' } },
      }),
    });
    assert.equal(newSessRes.status, 200);
    const newSessBody = await newSessRes.json();
    const sessData = JSON.parse(newSessBody.result.content[0].text);
    assert.equal(sessData.accelerator, 'T4');
    assert.ok(sessData.endpoint.startsWith('m-s-mock-'));

    // 5. Execute Python code on the Colab runtime over Jupyter WebSocket
    const execRes = await fetch(`${baseUrl}/mcp/${deviceId}/colab`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'colab_exec', arguments: { code: 'print(2+2)' } },
      }),
    });
    assert.equal(execRes.status, 200);
    const execBody = await execRes.json();
    const execData = JSON.parse(execBody.result.content[0].text);
    assert.equal(execData.stdout, 'ran:print(2+2)\n');

    // 6. Write and read file via Contents API
    const writeRes = await fetch(`${baseUrl}/mcp/${deviceId}/colab`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'colab_write_file',
          arguments: { path: '/content/app.py', content: 'print("hello")' },
        },
      }),
    });
    assert.equal(writeRes.status, 200);
    const readRes = await fetch(`${baseUrl}/mcp/${deviceId}/colab`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'colab_read_file', arguments: { path: '/content/app.py' } },
      }),
    });
    const readBody = await readRes.json();
    assert.equal(JSON.parse(readBody.result.content[0].text).content, 'print("hello")');

    // 7. Kill Switch blocks Cloud Colab tool calls too!
    await fetch(`${baseUrl}/api/devices/${deviceId}/kill-switch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer idtoken_alice',
      },
      body: JSON.stringify({ active: true }),
    });
    const blockedRes = await fetch(`${baseUrl}/mcp/${deviceId}/colab`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'colab_usage', arguments: {} },
      }),
    });
    const blockedBody = await blockedRes.json();
    assert.equal(blockedBody.error.code, -32010);

    // 8. Audit logs were recorded
    const logs = await store.queryDocs('auditLogs', [['ownerId', '==', 'user_alice']]);
    assert.ok(logs.length >= 4);

    // 9. Disconnect cleans up device & tokens
    const discRes = await fetch(`${baseUrl}/api/colab/disconnect`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer idtoken_alice' },
    });
    assert.equal(discRes.status, 200);
    const statusAfter = await (
      await fetch(`${baseUrl}/api/colab/status`, {
        headers: { Authorization: 'Bearer idtoken_alice' },
      })
    ).json();
    assert.equal(statusAfter.connected, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => mockColab.wss.close(resolve));
    await new Promise((resolve) => mockColab.server.close(resolve));
  }
});
