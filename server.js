import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { WebSocketServer } from 'ws';
import { createApiRouter } from './server/api.js';
import { ColabMcpService, createColabRouter } from './server/colabMcp.js';
import { createMcpGatewayRouter } from './server/mcpGateway.js';
import { createOAuthRouter } from './server/oauth2.js';
import { InMemoryRelayBus } from './server/relayBus.js';
import { FirestoreStore, sha256 } from './server/store.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createServerApp({ store, relayBus, colabMcp } = {}) {
  const activeStore = store || new FirestoreStore();
  const activeRelayBus = relayBus || new InMemoryRelayBus({ store: activeStore });
  const activeColabMcp = colabMcp || new ColabMcpService({ store: activeStore });

  const app = express();
  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    })
  );
  app.use(
    cors({
      origin: true,
      credentials: true,
      exposedHeaders: ['Mcp-Session-Id', 'WWW-Authenticate'],
    })
  );
  app.use(express.json({ limit: '24mb' }));
  app.use(express.urlencoded({ extended: false }));

  async function requireFirebaseUser(req, res, next) {
    const authHeader = req.headers.authorization || '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) {
      return res.status(401).json({ error: 'Missing Firebase ID token' });
    }
    try {
      const decoded = await activeStore.verifyIdToken(match[1].trim());
      req.user = decoded;
      return next();
    } catch (err) {
      return res.status(401).json({ error: 'Unauthorized', detail: err.message });
    }
  }

  // Mount OAuth 2.1, Remote MCP Gateway, Cloud Colab, and REST API routers
  app.use(createOAuthRouter({ store: activeStore, requireFirebaseUser }));
  app.use(createMcpGatewayRouter({ store: activeStore, relayBus: activeRelayBus, colabMcp: activeColabMcp }));
  app.use(createColabRouter({ colabMcp: activeColabMcp, requireFirebaseUser }));
  app.use(createApiRouter({ store: activeStore, relayBus: activeRelayBus, requireFirebaseUser }));

  // Serve built React SPA if dist/ exists
  const distDir = path.join(__dirname, 'dist');
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (
        req.path.startsWith('/api/') ||
        req.path.startsWith('/mcp/') ||
        req.path.startsWith('/sse/') ||
        req.path.startsWith('/messages/') ||
        req.path.startsWith('/ws/') ||
        req.path.startsWith('/.well-known/')
      ) {
        return next();
      }
      return res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });

  server.on('upgrade', async (req, socket, head) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      if (url.pathname !== '/ws/agent') {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }

      const token =
        url.searchParams.get('token') ||
        String(req.headers['x-device-token'] || '') ||
        String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');

      if (!token) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      const matches = await activeStore.queryDocs('devices', [['deviceTokenHash', '==', sha256(token)]], { limit: 1 });
      const device = matches[0];
      if (!device) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, async (ws) => {
        await activeRelayBus.registerConnection({
          deviceId: device.id,
          ownerId: device.ownerId,
          ws,
        });

        ws.send(
          JSON.stringify({
            type: 'welcome',
            deviceId: device.id,
            ownerId: device.ownerId,
            killSwitchActive: Boolean(device.killSwitchActive),
            computerControlConfig: device.computerControlConfig || {},
          })
        );

        ws.on('message', async (raw) => {
          try {
            const frame = JSON.parse(raw.toString('utf8'));
            await activeRelayBus.handleAgentFrame(device.id, device.ownerId, frame);
          } catch (err) {
            ws.send(JSON.stringify({ type: 'error', message: err.message }));
          }
        });

        ws.on('close', () => {
          activeRelayBus.unregisterConnection(device.id, ws).catch(() => {});
        });

        ws.on('error', () => {
          activeRelayBus.unregisterConnection(device.id, ws).catch(() => {});
        });
      });
    } catch {
      socket.write('HTTP/1.1 500 Internal Server Error\r\n\r\n');
      socket.destroy();
    }
  });

  return { app, server, wss, store: activeStore, relayBus: activeRelayBus, colabMcp: activeColabMcp };
}

// Start server when executed directly (`node server.js`)
const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirectRun) {
  const port = Number(process.env.PORT || 8080);
  const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
  const { server } = createServerApp();
  server.listen(port, host, () => {
    console.log(`RelayMCP server listening on http://localhost:${port}`);
  });
}
