#!/usr/bin/env node
/**
 * Minimal local stdio MCP server for real E2E testing with the Rust relaymcp-core stdio bridge.
 */
import readline from 'node:readline';

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (req.id === undefined) return; // notification

  if (req.method === 'initialize') {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          protocolVersion: '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: 'mock-local-stdio-mcp', version: '1.0.0' },
        },
      }) + '\n'
    );
    return;
  }

  if (req.method === 'tools/list') {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          tools: [
            {
              name: 'echo_upper',
              description: 'Uppercase a text string',
              inputSchema: {
                type: 'object',
                properties: { text: { type: 'string' } },
                required: ['text'],
              },
            },
          ],
        },
      }) + '\n'
    );
    return;
  }

  if (req.method === 'tools/call') {
    const text = String(req.params?.arguments?.text || '');
    process.stdout.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          content: [{ type: 'text', text: text.toUpperCase() }],
          isError: false,
        },
      }) + '\n'
    );
    return;
  }

  process.stdout.write(
    JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      error: { code: -32601, message: `Unknown method: ${req.method}` },
    }) + '\n'
  );
});
