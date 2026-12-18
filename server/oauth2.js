import crypto from 'node:crypto';
import express from 'express';
import { randomId, randomToken, sha256 } from './store.js';

function getOrigin(req) {
  const proto = (req.headers['x-forwarded-proto'] || req.protocol || 'http').toString().split(',')[0].trim();
  const host = (req.headers['x-forwarded-host'] || req.headers.host || 'localhost:8080').toString().split(',')[0].trim();
  return `${proto}://${host}`;
}

function verifyPkceS256(codeVerifier, codeChallenge) {
  if (!codeVerifier || !codeChallenge) return false;
  const computed = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  const a = Buffer.from(computed);
  const b = Buffer.from(codeChallenge);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * MCP-compliant OAuth 2.1 Authorization Server:
 * - RFC 9728 Protected Resource Metadata (/.well-known/oauth-protected-resource)
 * - RFC 8414 Authorization Server Metadata (/.well-known/oauth-authorization-server)
 * - RFC 7591 Dynamic Client Registration (POST /oauth/register)
 * - PKCE S256 Authorization Code Flow + Refresh Token Rotation
 */
export function createOAuthRouter({ store, requireFirebaseUser }) {
  const router = express.Router();

  // RFC 9728: Protected Resource Metadata (root + per-resource wildcard)
  const protectedResourceHandler = (req, res) => {
    const origin = getOrigin(req);
    const suffix = req.params[0] ? `/${req.params[0]}` : '';
    res.json({
      resource: `${origin}${suffix || '/mcp'}`,
      authorization_servers: [origin],
      bearer_methods_supported: ['header'],
      scopes_supported: ['mcp:read', 'mcp:tools', 'computer:control'],
      resource_documentation: `${origin}/`,
    });
  };
  router.get('/.well-known/oauth-protected-resource', protectedResourceHandler);
  router.get('/.well-known/oauth-protected-resource/*', protectedResourceHandler);

  // RFC 8414: Authorization Server Metadata
  router.get('/.well-known/oauth-authorization-server', (req, res) => {
    const origin = getOrigin(req);
    res.json({
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      revocation_endpoint: `${origin}/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
      code_challenge_methods_supported: ['S256'],
      scopes_supported: ['mcp:read', 'mcp:tools', 'computer:control'],
    });
  });

  // RFC 7591: Dynamic Client Registration (DCR)
  router.post('/oauth/register', async (req, res) => {
    try {
      const body = req.body || {};
      const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris.filter((u) => typeof u === 'string') : [];
      if (redirectUris.length === 0) {
        return res.status(400).json({ error: 'invalid_client_metadata', error_description: 'redirect_uris is required' });
      }
      for (const uri of redirectUris) {
        let parsed;
        try {
          parsed = new URL(uri);
        } catch {
          return res.status(400).json({ error: 'invalid_redirect_uri', error_description: `Invalid URI: ${uri}` });
        }
        const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
        if (parsed.protocol !== 'https:' && !isLocal) {
          return res.status(400).json({ error: 'invalid_redirect_uri', error_description: 'redirect_uris must use HTTPS or localhost' });
        }
      }

      const clientId = randomId('rmcp_client');
      const clientName = String(body.client_name || 'External MCP Client').slice(0, 128);
      const record = {
        clientId,
        clientName,
        redirectUris,
        grantTypes: ['authorization_code', 'refresh_token'],
        tokenEndpointAuthMethod: 'none',
        createdAt: new Date().toISOString(),
      };
      await store.setDoc('oauthClients', clientId, record);

      return res.status(201).json({
        client_id: clientId,
        client_name: clientName,
        redirect_uris: redirectUris,
        grant_types: record.grantTypes,
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      });
    } catch (err) {
      return res.status(500).json({ error: 'server_error', error_description: err.message });
    }
  });

  // Authorization endpoint: validates params and redirects to React OAuth Consent UI
  router.get('/oauth/authorize', async (req, res) => {
    const {
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: responseType,
      code_challenge: codeChallenge,
      code_challenge_method: codeChallengeMethod,
      state = '',
      scope = 'mcp:read mcp:tools',
    } = req.query;

    if (responseType !== 'code') {
      return res.status(400).json({ error: 'unsupported_response_type' });
    }
    if (!clientId || !redirectUri || !codeChallenge) {
      return res.status(400).json({ error: 'invalid_request', error_description: 'Missing client_id, redirect_uri, or PKCE code_challenge' });
    }
    if (codeChallengeMethod && codeChallengeMethod !== 'S256') {
      return res.status(400).json({ error: 'invalid_request', error_description: 'Only S256 PKCE is supported' });
    }

    const client = await store.getDoc('oauthClients', String(clientId));
    if (!client || !Array.isArray(client.redirectUris) || !client.redirectUris.includes(String(redirectUri))) {
      return res.status(400).json({ error: 'invalid_client', error_description: 'Unknown client_id or unregistered redirect_uri' });
    }

    const params = new URLSearchParams({
      client_id: String(clientId),
      client_name: client.clientName || 'MCP Client',
      redirect_uri: String(redirectUri),
      code_challenge: String(codeChallenge),
      state: String(state),
      scope: String(scope),
    });
    return res.redirect(302, `/oauth/consent?${params.toString()}`);
  });

  // Consent decision (called by signed-in user from React OAuthConsent page)
  router.post('/oauth/authorize/decision', requireFirebaseUser, async (req, res) => {
    try {
      const {
        approve,
        client_id: clientId,
        redirect_uri: redirectUri,
        code_challenge: codeChallenge,
        state = '',
        scope = 'mcp:read mcp:tools',
        deviceId = '*',
      } = req.body || {};

      const client = await store.getDoc('oauthClients', String(clientId));
      if (!client || !client.redirectUris.includes(String(redirectUri))) {
        return res.status(400).json({ error: 'invalid_client' });
      }

      const targetUrl = new URL(String(redirectUri));
      if (!approve) {
        targetUrl.searchParams.set('error', 'access_denied');
        if (state) targetUrl.searchParams.set('state', String(state));
        return res.json({ redirectUrl: targetUrl.toString() });
      }

      const rawCode = randomToken(32);
      const codeHash = sha256(rawCode);
      const scopes = String(scope)
        .split(/\s+/)
        .filter(Boolean);
      const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();

      await store.setDoc('oauthCodes', codeHash, {
        clientId: client.clientId,
        ownerId: req.user.uid,
        redirectUri: String(redirectUri),
        codeChallenge: String(codeChallenge),
        scopes,
        deviceId: String(deviceId || '*'),
        used: false,
        expiresAt,
      });

      targetUrl.searchParams.set('code', rawCode);
      if (state) targetUrl.searchParams.set('state', String(state));
      return res.json({ redirectUrl: targetUrl.toString() });
    } catch (err) {
      return res.status(500).json({ error: 'server_error', error_description: err.message });
    }
  });

  // Token endpoint (supports JSON and application/x-www-form-urlencoded)
  router.post('/oauth/token', async (req, res) => {
    try {
      const body = req.body || {};
      const grantType = body.grant_type;

      if (grantType === 'authorization_code') {
        const { code, redirect_uri: redirectUri, client_id: clientId, code_verifier: codeVerifier } = body;
        if (!code || !redirectUri || !clientId || !codeVerifier) {
          return res.status(400).json({ error: 'invalid_request', error_description: 'Missing required token parameters' });
        }

        const codeHash = sha256(code);
        const record = await store.getDoc('oauthCodes', codeHash);
        if (!record || record.used) {
          return res.status(400).json({ error: 'invalid_grant', error_description: 'Authorization code is invalid or already used' });
        }
        if (new Date(record.expiresAt).getTime() < Date.now()) {
          return res.status(400).json({ error: 'invalid_grant', error_description: 'Authorization code expired' });
        }
        if (record.clientId !== clientId || record.redirectUri !== redirectUri) {
          return res.status(400).json({ error: 'invalid_grant', error_description: 'Client or redirect_uri mismatch' });
        }
        if (!verifyPkceS256(codeVerifier, record.codeChallenge)) {
          return res.status(400).json({ error: 'invalid_grant', error_description: 'PKCE verification failed' });
        }

        await store.updateDoc('oauthCodes', codeHash, { used: true });

        const accessToken = `rmcp_oa_${randomToken(32)}`;
        const refreshToken = `rmcp_or_${randomToken(32)}`;
        const accessExpiresIn = 3600;
        const accessExpIso = new Date(Date.now() + accessExpiresIn * 1000).toISOString();
        const refreshExpIso = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();

        await store.setDoc('oauthTokens', sha256(accessToken), {
          clientId: record.clientId,
          ownerId: record.ownerId,
          deviceId: record.deviceId || '*',
          scopes: record.scopes || ['mcp:read', 'mcp:tools'],
          tokenType: 'access',
          revoked: false,
          createdAt: new Date().toISOString(),
          expiresAt: accessExpIso,
        });

        await store.setDoc('oauthTokens', sha256(refreshToken), {
          clientId: record.clientId,
          ownerId: record.ownerId,
          deviceId: record.deviceId || '*',
          scopes: record.scopes || ['mcp:read', 'mcp:tools'],
          tokenType: 'refresh',
          revoked: false,
          createdAt: new Date().toISOString(),
          expiresAt: refreshExpIso,
        });

        return res.json({
          access_token: accessToken,
          token_type: 'Bearer',
          expires_in: accessExpiresIn,
          refresh_token: refreshToken,
          scope: (record.scopes || []).join(' '),
        });
      }

      if (grantType === 'refresh_token') {
        const { refresh_token: refreshToken, client_id: clientId } = body;
        if (!refreshToken) {
          return res.status(400).json({ error: 'invalid_request' });
        }
        const refreshHash = sha256(refreshToken);
        const record = await store.getDoc('oauthTokens', refreshHash);
        if (!record || record.revoked || record.tokenType !== 'refresh') {
          return res.status(400).json({ error: 'invalid_grant' });
        }
        if (clientId && record.clientId !== clientId) {
          return res.status(400).json({ error: 'invalid_grant' });
        }
        if (new Date(record.expiresAt).getTime() < Date.now()) {
          return res.status(400).json({ error: 'invalid_grant', error_description: 'Refresh token expired' });
        }

        // Rotate refresh token
        await store.updateDoc('oauthTokens', refreshHash, { revoked: true });
        const newAccess = `rmcp_oa_${randomToken(32)}`;
        const newRefresh = `rmcp_or_${randomToken(32)}`;
        const accessExpiresIn = 3600;

        await store.setDoc('oauthTokens', sha256(newAccess), {
          clientId: record.clientId,
          ownerId: record.ownerId,
          deviceId: record.deviceId || '*',
          scopes: record.scopes || ['mcp:read', 'mcp:tools'],
          tokenType: 'access',
          revoked: false,
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + accessExpiresIn * 1000).toISOString(),
        });
        await store.setDoc('oauthTokens', sha256(newRefresh), {
          clientId: record.clientId,
          ownerId: record.ownerId,
          deviceId: record.deviceId || '*',
          scopes: record.scopes || ['mcp:read', 'mcp:tools'],
          tokenType: 'refresh',
          revoked: false,
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(),
        });

        return res.json({
          access_token: newAccess,
          token_type: 'Bearer',
          expires_in: accessExpiresIn,
          refresh_token: newRefresh,
          scope: (record.scopes || []).join(' '),
        });
      }

      return res.status(400).json({ error: 'unsupported_grant_type' });
    } catch (err) {
      return res.status(500).json({ error: 'server_error', error_description: err.message });
    }
  });

  // Token revocation (RFC 7009)
  router.post('/oauth/revoke', async (req, res) => {
    const token = req.body?.token;
    if (token) {
      const hash = sha256(token);
      const existing = await store.getDoc('oauthTokens', hash);
      if (existing) {
        await store.updateDoc('oauthTokens', hash, { revoked: true });
      }
    }
    return res.status(200).json({ revoked: true });
  });

  // Dashboard endpoint: list & revoke active OAuth apps for the signed-in user
  router.get('/api/oauth/grants', requireFirebaseUser, async (req, res) => {
    const tokens = await store.queryDocs(
      'oauthTokens',
      [
        ['ownerId', '==', req.user.uid],
        ['revoked', '==', false],
      ],
      { limit: 50 }
    );
    const enriched = await Promise.all(
      tokens.map(async (t) => {
        const client = await store.getDoc('oauthClients', t.clientId);
        return {
          id: t.id,
          clientId: t.clientId,
          clientName: client?.clientName || t.clientId,
          tokenType: t.tokenType,
          scopes: t.scopes || [],
          deviceId: t.deviceId || '*',
          createdAt: t.createdAt,
          expiresAt: t.expiresAt,
        };
      })
    );
    return res.json({ grants: enriched });
  });

  router.delete('/api/oauth/grants/:tokenHash', requireFirebaseUser, async (req, res) => {
    const record = await store.getDoc('oauthTokens', req.params.tokenHash);
    if (!record || record.ownerId !== req.user.uid) {
      return res.status(404).json({ error: 'Grant not found' });
    }
    await store.updateDoc('oauthTokens', req.params.tokenHash, { revoked: true });
    return res.json({ revoked: true });
  });

  return router;
}
