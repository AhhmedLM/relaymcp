import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { createServerApp } from '../server.js';
import { MemoryTestStore } from '../server/store.js';

async function startTestServer() {
  const store = new MemoryTestStore();
  store.registerTestUser('idtoken_alice', { uid: 'user_alice', email: 'alice@example.com' });
  store.registerTestUser('idtoken_bob', { uid: 'user_bob', email: 'bob@example.com' });

  const { server, relayBus } = createServerApp({ store });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const wsUrl = `ws://127.0.0.1:${addr.port}`;
  return { server, store, relayBus, baseUrl, wsUrl };
}

test('Device Code Flow pairing, API key scoping, Streamable HTTP, HITL approval, and Kill Switch', async () => {
  const { server, store, baseUrl, wsUrl } = await startTestServer();
  try {
    // 1. Pairing Init -> Claim -> Poll (single-use)
    const initRes = await fetch(`${baseUrl}/api/pairing/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceName: 'Alice-Win11', os: 'windows' }),
    });
    assert.equal(initRes.status, 201);
    const { code } = await initRes.json();
    assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);

    const claimRes = await fetch(`${baseUrl}/api/pairing/claim`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer idtoken_alice',
      },
      body: JSON.stringify({ code }),
    });
    assert.equal(claimRes.status, 200);
    const { deviceId } = await claimRes.json();

    const poll1 = await (await fetch(`${baseUrl}/api/pairing/poll/${code}`)).json();
    assert.equal(poll1.status, 'claimed');
    assert.ok(poll1.deviceToken.startsWith('rmcp_dev_'));

    // Second poll must NOT return token again
    const poll2 = await (await fetch(`${baseUrl}/api/pairing/poll/${code}`)).json();
    assert.equal(poll2.status, 'consumed');
    assert.equal(poll2.deviceToken, undefined);

    // 2. Create Scoped API Key
    const keyRes = await fetch(`${baseUrl}/api/keys`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer idtoken_alice',
      },
      body: JSON.stringify({ name: 'Cursor Key', deviceId, serverSlug: '*' }),
    });
    assert.equal(keyRes.status, 201);
    const { apiKey, id: keyId } = await keyRes.json();
    assert.ok(apiKey.startsWith('rmcp_live_'));

    // 3. Unauthenticated MCP call returns 401 with WWW-Authenticate OAuth discovery header
    const unauth = await fetch(`${baseUrl}/mcp/${deviceId}/gateway`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(unauth.status, 401);
    assert.ok(unauth.headers.get('www-authenticate')?.includes('.well-known/oauth-protected-resource'));

    // 4. Connect simulated desktop agent over WSS
    const ws = new WebSocket(`${wsUrl}/ws/agent?token=${poll1.deviceToken}`);
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });

    ws.on('message', (raw) => {
      const frame = JSON.parse(raw.toString('utf8'));
      if (frame.type === 'mcp_request') {
        if (frame.rpc.method === 'tools/list') {
          ws.send(
            JSON.stringify({
              type: 'mcp_response',
              reqId: frame.reqId,
              decision: 'allowed',
              rpc: {
                jsonrpc: '2.0',
                id: frame.rpc.id,
                result: { tools: [{ name: 'computer-control__shell_exec' }] },
              },
            })
          );
        } else if (frame.rpc.method === 'tools/call') {
          // Trigger HITL approval request
          ws.send(
            JSON.stringify({
              type: 'approval_request',
              requestId: 'apr_test_1',
              reqId: frame.reqId,
              serverSlug: frame.serverSlug,
              toolName: frame.rpc.params.name,
              argumentsPreview: JSON.stringify(frame.rpc.params.arguments || {}),
            })
          );
          ws.once('message', (decisionRaw) => {
            const dFrame = JSON.parse(decisionRaw.toString('utf8'));
            if (dFrame.type === 'approval_decision' && dFrame.requestId === 'apr_test_1') {
              ws.send(
                JSON.stringify({
                  type: 'mcp_response',
                  reqId: frame.reqId,
                  decision: dFrame.approved ? 'approved' : 'denied',
                  rpc: {
                    jsonrpc: '2.0',
                    id: frame.rpc.id,
                    result: { content: [{ type: 'text', text: 'shell ok' }], isError: false },
                  },
                })
              );
            }
          });
        }
      }
    });

    // Wait briefly for welcome handshake
    await new Promise((r) => setTimeout(r, 80));

    // 5. Streamable HTTP tools/list
    const listRes = await fetch(`${baseUrl}/mcp/${deviceId}/gateway`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'tools/list' }),
    });
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.result.tools[0].name, 'computer-control__shell_exec');

    // 6. Streamable HTTP tools/call with live HITL approval from web API
    const callPromise = fetch(`${baseUrl}/mcp/${deviceId}/computer-control`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: { name: 'shell_exec', arguments: { command: 'whoami' } },
      }),
    });

    await new Promise((r) => setTimeout(r, 120));
    const approveRes = await fetch(`${baseUrl}/api/approvals/apr_test_1/decide`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer idtoken_alice',
      },
      body: JSON.stringify({ approved: true }),
    });
    assert.equal(approveRes.status, 200);

    const callRes = await callPromise;
    assert.equal(callRes.status, 200);
    const callBody = await callRes.json();
    assert.equal(callBody.result.content[0].text, 'shell ok');

    // Verify audit log written
    const logs = await store.queryDocs('auditLogs', [['ownerId', '==', 'user_alice']]);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].decision, 'approved');

    // 7. Activate Kill Switch -> blocks tools/call immediately
    await fetch(`${baseUrl}/api/devices/${deviceId}/kill-switch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer idtoken_alice',
      },
      body: JSON.stringify({ active: true }),
    });
    const blockedRes = await fetch(`${baseUrl}/mcp/${deviceId}/computer-control`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 12,
        method: 'tools/call',
        params: { name: 'shell_exec', arguments: { command: 'whoami' } },
      }),
    });
    const blockedBody = await blockedRes.json();
    assert.equal(blockedBody.error.code, -32010);

    // 8. Revoke API Key -> returns 401
    await fetch(`${baseUrl}/api/keys/${keyId}/revoke`, {
      method: 'POST',
      headers: { Authorization: 'Bearer idtoken_alice' },
    });
    const afterRevoke = await fetch(`${baseUrl}/mcp/${deviceId}/gateway`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 13, method: 'tools/list' }),
    });
    assert.equal(afterRevoke.status, 401);

    ws.close();
  } finally {
    server.close();
  }
});

test('OAuth 2.1 Discovery, DCR, PKCE S256 Authorization Code, and Refresh Token Rotation', async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    // 1. Metadata endpoints
    const meta = await (await fetch(`${baseUrl}/.well-known/oauth-authorization-server`)).json();
    assert.ok(meta.registration_endpoint.endsWith('/oauth/register'));
    assert.ok(meta.code_challenge_methods_supported.includes('S256'));

    const prm = await (await fetch(`${baseUrl}/.well-known/oauth-protected-resource`)).json();
    assert.equal(prm.authorization_servers[0], baseUrl);

    // 2. Dynamic Client Registration
    const reg = await (
      await fetch(`${baseUrl}/oauth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Claude Remote Connector',
          redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
        }),
      })
    ).json();
    assert.ok(reg.client_id.startsWith('rmcp_client_'));

    // 3. PKCE S256 challenge & User Consent Decision
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');

    const decision = await (
      await fetch(`${baseUrl}/oauth/authorize/decision`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer idtoken_alice',
        },
        body: JSON.stringify({
          approve: true,
          client_id: reg.client_id,
          redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
          code_challenge: challenge,
          state: 'xyz123',
          scope: 'mcp:read mcp:tools',
        }),
      })
    ).json();

    const redirectParsed = new URL(decision.redirectUrl);
    assert.equal(redirectParsed.searchParams.get('state'), 'xyz123');
    const authCode = redirectParsed.searchParams.get('code');
    assert.ok(authCode);

    // 4. Token Exchange with PKCE verifier
    const tokRes = await fetch(`${baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        code: authCode,
        redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
        client_id: reg.client_id,
        code_verifier: verifier,
      }),
    });
    assert.equal(tokRes.status, 200);
    const tokens = await tokRes.json();
    assert.ok(tokens.access_token.startsWith('rmcp_oa_'));
    assert.ok(tokens.refresh_token.startsWith('rmcp_or_'));

    // 5. Refresh Token Rotation
    const refRes = await fetch(`${baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: reg.client_id,
      }),
    });
    assert.equal(refRes.status, 200);
    const rotated = await refRes.json();
    assert.notEqual(rotated.access_token, tokens.access_token);
    assert.notEqual(rotated.refresh_token, tokens.refresh_token);

    // Reusing old refresh token must fail
    const reuseRes = await fetch(`${baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: reg.client_id,
      }),
    });
    assert.equal(reuseRes.status, 400);
  } finally {
    server.close();
  }
});

test('End-to-End: Live Rust relaymcp-cli connecting to Cloud Relay, bridging local stdio MCP + Built-in Computer Control MCP', async () => {
  const rustBin = path.resolve(process.cwd(), 'desktop/target/debug/relaymcp-cli');
  assert.ok(fs.existsSync(rustBin), `Rust binary missing at ${rustBin}`);

  const { server, relayBus, baseUrl } = await startTestServer();
  const tmpCfgPath = path.join(os.tmpdir(), `relaymcp-e2e-${Date.now()}.json`);
  const mockMcpScript = path.resolve(process.cwd(), 'tests/mock-stdio-mcp.js');
  fs.writeFileSync(
    tmpCfgPath,
    JSON.stringify({
      mcpServers: {
        'mock-echo': {
          command: process.execPath,
          args: [mockMcpScript],
        },
      },
    })
  );

  let rustProc = null;
  try {
    // Create direct device & API key
    const devRes = await (
      await fetch(`${baseUrl}/api/devices/direct`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer idtoken_alice',
        },
        body: JSON.stringify({ name: 'Rust-E2E-PC', os: 'linux' }),
      })
    ).json();

    const { apiKey } = await (
      await fetch(`${baseUrl}/api/keys`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer idtoken_alice',
        },
        body: JSON.stringify({ name: 'E2E Key', deviceId: devRes.deviceId, serverSlug: '*' }),
      })
    ).json();

    // Spawn REAL compiled Rust relaymcp-cli binary!
    rustProc = spawn(
      rustBin,
      [
        'start',
        '--server',
        baseUrl,
        '--token',
        devRes.deviceToken,
        '--config-file',
        tmpCfgPath,
        '--auto-allow-all',
      ],
      { stdio: 'pipe' }
    );

    // Wait until Rust agent connects over WebSocket
    const deadline = Date.now() + 10_000;
    while (!relayBus.isDeviceOnline(devRes.deviceId) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(relayBus.isDeviceOnline(devRes.deviceId), 'Rust relaymcp-cli failed to connect to Cloud Relay');

    // 1. Call Built-in Rust Computer Control MCP (system_info) via Remote MCP Streamable HTTP
    const sysCall = await (
      await fetch(`${baseUrl}/mcp/${devRes.deviceId}/computer-control`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 100,
          method: 'tools/call',
          params: { name: 'system_info', arguments: {} },
        }),
      })
    ).json();
    assert.equal(sysCall.result.isError, false);
    const sysInfo = JSON.parse(sysCall.result.content[0].text);
    assert.ok(sysInfo.cpuCount >= 1);

    // 2. Call Local stdio MCP server ('mock-echo') bridged by Rust through Cloud Relay!
    const stdioCall = await (
      await fetch(`${baseUrl}/mcp/${devRes.deviceId}/mock-echo`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 101,
          method: 'tools/call',
          params: { name: 'echo_upper', arguments: { text: 'hello from cloud' } },
        }),
      })
    ).json();
    assert.equal(stdioCall.result.content[0].text, 'HELLO FROM CLOUD');

    // 3. Call Unified Device Gateway (/mcp/:deviceId/gateway) -> aggregates BOTH computer-control & mock-echo!
    const gwList = await (
      await fetch(`${baseUrl}/mcp/${devRes.deviceId}/gateway`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 102, method: 'tools/list' }),
      })
    ).json();
    const names = gwList.result.tools.map((t) => t.name);
    assert.ok(names.includes('computer-control__system_info'));
    assert.ok(names.includes('mock-echo__echo_upper'));

    const gwCall = await (
      await fetch(`${baseUrl}/mcp/${devRes.deviceId}/gateway`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 103,
          method: 'tools/call',
          params: { name: 'mock-echo__echo_upper', arguments: { text: 'gateway works' } },
        }),
      })
    ).json();
    assert.equal(gwCall.result.content[0].text, 'GATEWAY WORKS');

    // 4. Large (>4MB) base64 binary image round-trip via Computer Control fs_write -> fs_read
    const rawImageBytes = crypto.randomBytes(3_500_000); // ~4.67MB base64 (exceeds old 4mb limit)
    const imageB64 = rawImageBytes.toString('base64');
    const tmpImgPath = path.join('/tmp', `relaymcp-b64-test-${Date.now()}.png`);
    const writeRes = await fetch(`${baseUrl}/mcp/${devRes.deviceId}/computer-control`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 104,
        method: 'tools/call',
        params: {
          name: 'fs_write',
          arguments: {
            path: tmpImgPath,
            content: `data:image/png;base64,${imageB64}`,
            encoding: 'base64',
          },
        },
      }),
    });
    assert.equal(writeRes.status, 200);
    const writeBody = await writeRes.json();
    assert.equal(writeBody.result.isError, false);
    assert.ok(fs.existsSync(tmpImgPath));
    assert.deepEqual(fs.readFileSync(tmpImgPath), rawImageBytes);

    const readRes = await (
      await fetch(`${baseUrl}/mcp/${devRes.deviceId}/computer-control`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 105,
          method: 'tools/call',
          params: {
            name: 'fs_read',
            arguments: { path: tmpImgPath, encoding: 'base64' },
          },
        }),
      })
    ).json();
    assert.equal(readRes.result.isError, false);
    assert.equal(readRes.result.content[0].text, imageB64);
    fs.rmSync(tmpImgPath, { force: true });
  } finally {
    if (rustProc) rustProc.kill('SIGKILL');
    fs.rmSync(tmpCfgPath, { force: true });
    server.close();
  }
});
