// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {browserWhere} from '../mcp/browser-where.mjs';
import {OAUTH_OWNER_SECONDS, browserOwner, consistentGrants, oauthGrantCurrent} from '../mcp/oauth.mjs';
import {mintAccessToken} from '../mcp/oauth-access.mjs';
import {ASSERTION_ACCESS_SECONDS, CLAUDE_ISSUER, claudeIssued} from '../mcp/oauth-trusted-issuer.mjs';
import {handleMcp, PROTOCOL_VERSION} from '../mcp/worker.mjs';
import {stubRuntime, realBudgetBinding, operationId, toolValue} from './witnesses/_hosted-lib.mjs';

const ORIGIN = 'https://rapier.example';

function makeMockOAuthClasses() {
  class MockOAuthError extends Error {
    constructor(code, description) {
      super(description || code);
      this.name = 'OAuthError';
      this.code = code;
    }
  }

  class MockOAuthAuthorizationServer {
    constructor(options) {
      this.options = options;
      this.transactions = new Map();
      this.clients = new Map([
        ['client_chat', {clientId: 'client_chat', clientName: 'ChatGPT', redirectUris: ['https://chatgpt.com/connector/callback']}],
      ]);
    }
    getOAuthApi(env) {
      const store = consistentGrants(env).OAUTH_KV;
      const self = this;
      return {
        async parseAuthRequest(request) {
          const q = new URL(request.url).searchParams;
          return {
            clientId: q.get('client_id') || 'client_chat',
            redirectUri: q.get('redirect_uri') || 'https://chatgpt.com/connector/callback',
            codeChallenge: q.get('code_challenge') || '',
            codeChallengeMethod: q.get('code_challenge_method') || 'S256',
            scope: (q.get('scope') || 'rapier:read rapier:write offline_access').split(/\s+/).filter(Boolean),
            state: q.get('state') || 'st_1',
            resource: q.get('resource') || ORIGIN + '/mcp',
          };
        },
        async describeConsent(parsed) {
          const client = self.clients.get(parsed.clientId) || {clientName: parsed.clientId};
          const redirectHost = new URL(parsed.redirectUri).host;
          return {clientName: client.clientName, redirectHost, clientDomain: redirectHost, redirectIsLoopback: false};
        },
        async beginConsent(parsed) {
          const handle = 'tx_' + randomBytes(12).toString('base64url');
          self.transactions.set(handle, parsed);
          return {handle, headers: {}};
        },
        async approveConsent(_request, handle) {
          const req = self.transactions.get(handle);
          if (!req) throw new MockOAuthError('invalid_request', 'unknown handle');
          self.transactions.delete(handle);
          return {request: req, headers: {}};
        },
        async denyConsent(_request, handle) {
          self.transactions.delete(handle);
          return {headers: {Location: 'https://chatgpt.com/connector/callback?error=access_denied'}};
        },
        async completeAuthorization({request, userId, scope, metadata, props}) {
          const grantId = 'grant_' + randomBytes(12).toString('base64url');
          const grant = {
            id: grantId,
            userId,
            clientId: request.clientId,
            scope,
            resource: request.resource,
            metadata,
            props,
            expiresAt: Math.floor(Date.now() / 1000) + OAUTH_OWNER_SECONDS,
          };
          await store.put('grant:' + userId + ':' + grantId, JSON.stringify(grant));
          const listKey = 'grants:' + userId;
          const ids = (await store.get(listKey, 'json')) || [];
          ids.push(grantId);
          await store.put(listKey, JSON.stringify(ids));
          return {redirectTo: `${request.redirectUri}?code=code_${grantId}&state=${request.state}`};
        },
        async listUserGrants(ownerId) {
          const ids = (await store.get('grants:' + ownerId, 'json')) || [];
          const items = [];
          for (const id of ids) {
            const g = await store.get('grant:' + ownerId + ':' + id, 'json');
            if (g) items.push(g);
          }
          return {items, cursor: undefined};
        },
        async lookupClient(clientId) {
          return self.clients.get(clientId) || {clientId, clientName: clientId};
        },
        async revokeGrant(grantId, ownerId) {
          await store.delete('grant:' + ownerId + ':' + grantId);
        },
      };
    }
    async fetch() {
      return new Response(JSON.stringify({error: 'not_used'}), {status: 400});
    }
    async validateToken() {
      return null;
    }
  }

  return {
    OAUTH_AUTHORIZATION_SERVER: MockOAuthAuthorizationServer,
    OAUTH_ERROR: MockOAuthError,
    OAUTH_AUTHORIZATION_ERROR_REDIRECT: (parsed, err) => `${parsed.redirectUri}?error=${err}`,
  };
}

async function authorizeBrowserAndGrant(env) {
  const challenge = randomBytes(32).toString('base64url');
  const getAuth = await handleMcp(new Request(
    `${ORIGIN}/authorize?client_id=client_chat&redirect_uri=${encodeURIComponent('https://chatgpt.com/connector/callback')}` +
    `&response_type=code&code_challenge=${challenge}&code_challenge_method=S256&scope=${encodeURIComponent('rapier:read rapier:write offline_access')}&state=s1`,
  ), env);
  assert.equal(getAuth.status, 200);
  const authHtml = await getAuth.text();
  const handleMatch = /name="handle" value="([^"]+)"/.exec(authHtml);
  assert.ok(handleMatch, 'consent handle present');

  const postAuth = await handleMcp(new Request(`${ORIGIN}/authorize`, {
    method: 'POST',
    headers: {Origin: ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({handle: handleMatch[1], decision: 'allow'}),
  }), env);
  assert.equal(postAuth.status, 303);
  const setCookie = postAuth.headers.getSetCookie().find(c => c.startsWith('__Host-rapier-owner='));
  assert.ok(setCookie, '90-day owner cookie issued');
  assert.match(setCookie, new RegExp(`Max-Age=${OAUTH_OWNER_SECONDS}`));
  const cookiePair = setCookie.split(';')[0];

  const location = new URL(postAuth.headers.get('Location'));
  const grantId = location.searchParams.get('code').replace(/^code_/, '');
  const ownerId = await browserOwner(new Request(ORIGIN, {headers: {Cookie: cookiePair}}), env);
  assert.match(ownerId, /^owner_/);
  const grant = await consistentGrants(env).OAUTH_KV.get(`grant:${ownerId}:${grantId}`, 'json');
  assert.ok(grant);

  const token = await mintAccessToken(env.EDITOR_KEY_SECRET, {
    ownerId,
    connectionId: grant.metadata.connectionId,
    grantId,
    clientId: grant.clientId,
    audience: ORIGIN + '/mcp',
    scopes: grant.scope,
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
  });

  return {cookiePair, ownerId, grantId, grant, token};
}

test('browserWhere names browser, system and country within 120 chars and connected pairing approval page renders muted line', async () => {
  assert.equal(
    browserWhere(new Request(ORIGIN, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
        'CF-IPCountry': 'AU',
      },
    })),
    'Chrome on Android, in Australia',
  );
  assert.equal(
    browserWhere(new Request(ORIGIN, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
        'CF-IPCountry': 'US',
      },
    })),
    'Safari on iPhone, in the United States',
  );
  assert.equal(
    browserWhere(new Request(ORIGIN, {
      headers: {'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0', 'CF-IPCountry': 'NL'},
    })),
    'Firefox on Linux, in the Netherlands',
  );
  assert.equal(
    browserWhere(new Request(ORIGIN, {
      headers: {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/131.0.0.0', 'CF-IPCountry': 'XX'},
    })),
    'Edge on Windows',
  );
  const unknown = browserWhere(new Request(ORIGIN, {headers: {'User-Agent': 'CustomBot/' + 'x'.repeat(600), 'CF-Connecting-IP': '198.51.100.7'}}));
  assert.equal(unknown, 'Unknown browser');
  assert.ok(unknown.length <= 120);
  assert.equal(unknown.includes('198.51.100.7'), false);

  const env = stubRuntime({BUDGET: realBudgetBinding(), ...makeMockOAuthClasses()});
  const {cookiePair, token} = await authorizeBrowserAndGrant(env);

  const mcpCall = async (name, args) => {
    const res = await handleMcp(new Request(`${ORIGIN}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': PROTOCOL_VERSION,
      },
      body: JSON.stringify({jsonrpc: '2.0', id: operationId('auth'), method: 'tools/call', params: {name, arguments: args}}),
    }), env);
    return toolValue((await res.json()).result);
  };

  const opened = await mcpCall('open', {text: '# Connected\n', filename: 'notes.md'});
  const docPageId = new URL(opened.editor_url).pathname.slice(3);

  const pairAskRes = await handleMcp(new Request(`${ORIGIN}/editor/${docPageId}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': PROTOCOL_VERSION,
      Origin: ORIGIN,
      'Sec-Fetch-Site': 'same-origin',
      'CF-Connecting-IP': '203.0.113.9',
      'User-Agent': 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36',
      'CF-IPCountry': 'AU',
    },
    body: JSON.stringify({jsonrpc: '2.0', id: operationId('pair-start'), method: 'tools/call', params: {name: 'document.pair_status', arguments: {document: docPageId}}}),
  }), env);
  const pairStarted = toolValue((await pairAskRes.json()).result);
  assert.match(pairStarted.pairingCode, /^[A-Z0-9]{4}$/);

  const pairShown = await mcpCall('show', {document: opened.document, target: 'pair', code: pairStarted.pairingCode});
  assert.ok(pairShown.owner_approval_url, JSON.stringify(pairShown));

  const approvalRes = await handleMcp(new Request(pairShown.owner_approval_url, {
    headers: {Cookie: cookiePair},
  }), env);
  assert.equal(approvalRes.status, 200);
  const approvalHtml = await approvalRes.text();
  assert.match(approvalHtml, /<p class="where">That browser: Chrome on Android, in Australia\.<\/p>/);
  assert.match(approvalHtml, /\.where\{color:var\(--muted\)/);
});

test('connections page renders Forget this browser, clears 90-day owner cookie on POST, and keeps approved grants working until revoked', async () => {
  assert.equal(OAUTH_OWNER_SECONDS, 90 * 24 * 60 * 60);
  const env = stubRuntime({BUDGET: realBudgetBinding(), ...makeMockOAuthClasses()});
  const {cookiePair, ownerId, grantId, grant, token} = await authorizeBrowserAndGrant(env);

  const getConn = await handleMcp(new Request(`${ORIGIN}/oauth/disconnect`, {headers: {Cookie: cookiePair}}), env);
  assert.equal(getConn.status, 200);
  const connHtml = await getConn.text();
  assert.match(connHtml, /ChatGPT/);
  assert.match(connHtml, /<button type="submit" name="forget" value="browser" class="negative">Forget this browser<\/button>/);
  assert.match(connHtml, /text-transform:uppercase/);

  const crossOriginForget = await handleMcp(new Request(`${ORIGIN}/oauth/disconnect`, {
    method: 'POST',
    headers: {Cookie: cookiePair, Origin: 'https://evil.example', 'Content-Type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({forget: 'browser'}),
  }), env);
  assert.equal(crossOriginForget.status, 403);

  const malformedForget = await handleMcp(new Request(`${ORIGIN}/oauth/disconnect`, {
    method: 'POST',
    headers: {Cookie: cookiePair, Origin: ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({forget: 'other'}),
  }), env);
  assert.equal(malformedForget.status, 400);

  const forgetRes = await handleMcp(new Request(`${ORIGIN}/oauth/disconnect`, {
    method: 'POST',
    headers: {Cookie: cookiePair, Origin: ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({forget: 'browser'}),
  }), env);
  assert.equal(forgetRes.status, 200);
  const clearedCookie = forgetRes.headers.getSetCookie().find(c => c.startsWith('__Host-rapier-owner='));
  assert.ok(clearedCookie);
  assert.match(clearedCookie, /Max-Age=0/);
  assert.match(await forgetRes.text(), /This browser is forgotten/);

  const grantRef = {
    ownerId,
    connectionId: grant.metadata.connectionId,
    grantId,
    clientId: grant.clientId,
    audience: ORIGIN + '/mcp',
    scopes: grant.scope,
  };
  assert.equal(await oauthGrantCurrent(grantRef, env), true, 'forgetting browser leaves approved connections working');

  const mcpAfterForget = await handleMcp(new Request(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': PROTOCOL_VERSION,
    },
    body: JSON.stringify({jsonrpc: '2.0', id: operationId('still-works'), method: 'tools/call', params: {name: 'open', arguments: {text: '# Still active\n'}}}),
  }), env);
  assert.equal(mcpAfterForget.status, 200);
  assert.equal(toolValue((await mcpAfterForget.json()).result).outcome, 'created');

  const revokeRes = await handleMcp(new Request(`${ORIGIN}/oauth/disconnect`, {
    method: 'POST',
    headers: {Cookie: cookiePair, Origin: ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({grant: grantId}),
  }), env);
  assert.equal(revokeRes.status, 200);
  assert.equal(await oauthGrantCurrent(grantRef, env), false, 'revoked connection stops working');
});

test('claudeIssued trusts valid Claude organization assertions, derives isolated per-org email identities, and blocks jti replay', async t => {
  const org1 = 'https://identity.anthropic.com/issuers/org_alpha_01';
  const org2 = 'https://identity.anthropic.com/issuers/org_beta_02';
  assert.equal(CLAUDE_ISSUER.test(org1), true);
  assert.equal(CLAUDE_ISSUER.test('https://evil.example/issuers/org_alpha_01'), false);
  assert.equal(ASSERTION_ACCESS_SECONDS, 3600);

  const keyPair = await crypto.subtle.generateKey({name: 'ECDSA', namedCurve: 'P-256'}, true, ['sign', 'verify']);
  const publicJwk = {...await crypto.subtle.exportKey('jwk', keyPair.publicKey), kid: 'claude-key-1', alg: 'ES256', use: 'sig'};

  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = async input => {
    const url = typeof input === 'string' ? input : input.url;
    for (const iss of [org1, org2]) {
      if (url === `${iss}/.well-known/openid-configuration`) {
        return Response.json({issuer: iss, jwks_uri: `${iss}/jwks`}, {headers: {'Cache-Control': 'max-age=300'}});
      }
      if (url === `${iss}/jwks`) {
        return Response.json({keys: [publicJwk]}, {headers: {'Cache-Control': 'max-age=300'}});
      }
    }
    return new Response('not found', {status: 404});
  };

  const env = consistentGrants(stubRuntime({BUDGET: realBudgetBinding()}));
  const claude = claudeIssued({meter: async () => true, discoveriesPerHour: 100});

  const trusted1 = await claude.trustedIssuers({iss: org1, env});
  assert.deepEqual(trusted1, {issuer: org1, jwksUri: `${org1}/jwks`, algorithms: ['ES256', 'RS256']});
  assert.equal(await claude.trustedIssuers({iss: 'https://other.example/issuers/123', env}), null);

  const jwksRes = await claude.jwksProvider.fetch(trusted1, {forceRefresh: false});
  assert.equal(jwksRes.ok, true);
  assert.equal(jwksRes.value.keys[0].kid, 'claude-key-1');

  const exp = Math.floor(Date.now() / 1000) + 45;
  const firstUse = await claude.jtiStore.markUsed({issuer: org1, jti: 'jti-unique-1', exp, env});
  assert.equal(firstUse.ok, true);
  const replayUse = await claude.jtiStore.markUsed({issuer: org1, jti: 'jti-unique-1', exp, env});
  assert.equal(replayUse.ok, false);
  assert.equal(replayUse.error.reason, 'replayed');

  const clientInfo = {clientId: 'https://claude.ai/oauth/mcp-client-metadata.json'};
  const mapped1a = await claude.mapClaims({
    claims: {iss: org1, sub: 'sub-1', email: 'Alex@Example.com'},
    clientInfo,
    requestedScope: [],
    env,
  });
  const mapped1b = await claude.mapClaims({
    claims: {iss: org1, sub: 'sub-rotated', email: 'alex@example.com'},
    clientInfo,
    requestedScope: ['rapier:read', 'rapier:write'],
    env,
  });
  const mapped2 = await claude.mapClaims({
    claims: {iss: org2, sub: 'sub-1', email: 'alex@example.com'},
    clientInfo,
    requestedScope: [],
    env,
  });

  assert.ok(mapped1a && mapped1b && mapped2);
  assert.equal(mapped1a.userId, mapped1b.userId, 'same org + email keeps same owner across subject rotation');
  assert.notEqual(mapped1a.userId, mapped2.userId, 'same email in different Claude org is isolated');
  assert.equal(mapped1a.accessTokenTTL, 3600);
  assert.deepEqual(mapped1a.scope, ['rapier:read', 'rapier:write']);

  const missingEmail = await claude.mapClaims({
    claims: {iss: org1, sub: 'sub-1', email: ''},
    clientInfo,
    requestedScope: [],
    env,
  });
  assert.equal(missingEmail, null);
});
