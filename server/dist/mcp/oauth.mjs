// SPDX-License-Identifier: AGPL-3.0-only
import {SANS_STACK} from '../spec/md-marks.mjs';
import {base64url, fromBase64url} from '../agent/door-identity.mjs';
import {editorSecretUsable, editorSecretKeyMaterial} from './editor-keys.mjs';
import {DOOR_LIMITS} from './limits.mjs';
import {objectStore} from './oauth-store.mjs';
import {isSignedAccessToken, mintAccessToken, verifyAccessToken, SIGNED_ACCESS_SECONDS} from './oauth-access.mjs';
import {JsonDepthGuard} from '../kit/json-depth.mjs';
import {claudeIssued, ASSERTION_SKEW_SECONDS} from './oauth-trusted-issuer.mjs';

export const OAUTH_SCOPES = Object.freeze(['rapier:read', 'rapier:write', 'offline_access']);
export const OAUTH_ACCESS_SECONDS = 15 * 60;
export const OAUTH_OWNER_SECONDS = 90 * 24 * 60 * 60;
const JWT_BEARER = 'urn:ietf:params:oauth:grant-type:jwt-bearer';
const OWNER_COOKIE = '__Host-rapier-owner';
const OWNER_PATTERN = /^owner_[A-Za-z0-9_-]{43}$/;
const CONNECTION_PATTERN = /^connection_[A-Za-z0-9_-]{43}$/;
const servers = new Map();
const encoder = new TextEncoder();
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

const mcpResource = path => path === '/mcp';
export const oauthResource = (env, path) => oauthOrigin(env) + (mcpResource(path) ? '/mcp' : '/muse');
const metadataPath = path => '/.well-known/oauth-protected-resource' + (mcpResource(path) ? '/mcp' : '/muse');

export function oauthOrigin(env = {}) {
  const origin = env.OAUTH_ORIGIN || 'https://mcp.rapier.website';
  const url = new URL(origin);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.origin !== origin || url.username || url.password || url.hostname.includes('*') ||
      (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) {
    throw new Error('OAUTH_ORIGIN must be one canonical HTTPS origin, or a local HTTP origin.');
  }
  return origin;
}

async function authorizationServer(env) {
  const OAuthAuthorizationServer = env.OAUTH_AUTHORIZATION_SERVER, OAuthError = env.OAUTH_ERROR;
  if (typeof OAuthAuthorizationServer !== 'function' || typeof OAuthError !== 'function') throw new Error('OAuth provider is unavailable.');
  const issuer = oauthOrigin(env);
  if (!servers.has(issuer)) servers.set(issuer, provider(OAuthAuthorizationServer, issuer));
  return servers.get(issuer);
}
function provider(OAuthAuthorizationServer, issuer) {
  const claude = claudeIssued({discoveriesPerHour: DOOR_LIMITS.issuerDiscoveriesPerHour, meter: metered});
  const server = new OAuthAuthorizationServer({issuer, resources: [issuer + '/mcp', issuer + '/muse'], defaultResource: issuer + '/muse',
      authorizeEndpoint: '/authorize', tokenEndpoint: '/oauth/token',
      clientRegistrationEndpoint: '/oauth/register', scopesSupported: [...OAUTH_SCOPES],
      accessTokenTTL: OAUTH_ACCESS_SECONDS, refreshTokenTTL: OAUTH_OWNER_SECONDS,
      refreshTokenIdleTTL: OAUTH_OWNER_SECONDS, clientRegistrationTTL: OAUTH_OWNER_SECONDS,
      clientIdMetadataDocumentEnabled: true,
      enterpriseManagedAuthorization: {trustedIssuers: claude.trustedIssuers, mapClaims: claude.mapClaims, allowPublicClients: true,
        jwksProvider: claude.jwksProvider, replayStore: claude.replayStore, clockSkewSeconds: ASSERTION_SKEW_SECONDS, maxAssertionLifetimeSeconds: 60},
      tokenExchangeCallback({scope}) {
        return scope.includes('offline_access') ? undefined : {refreshTokenTTL: 0};
      },
      onError() {},
    });
  return server;
}

export function consistentGrants(env) {
  if (!env || !('BUDGET' in env)) return env;
  let store;
  const out = {...env};
  Object.defineProperty(out, 'OAUTH_KV', {enumerable: true, configurable: true, get() {
    store ??= env.BUDGET?.get && env.BUDGET?.idFromName ? objectStore(env) : env.OAUTH_KV;
    return store;
  }});
  return out;
}

export function validGrantReference(value) {
  return value !== null && typeof value === 'object' && OWNER_PATTERN.test(value.ownerId || '') &&
    CONNECTION_PATTERN.test(value.connectionId || '') && /^[A-Za-z0-9_-]{1,128}$/.test(value.grantId || '') &&
    typeof value.clientId === 'string' && value.clientId.length > 0 && typeof value.audience === 'string' &&
    Array.isArray(value.scopes) && value.scopes.every(scope => OAUTH_SCOPES.includes(scope));
}

export async function oauthGrantCurrent(reference, env) {
  if (!validGrantReference(reference)) return false;
  const origin = oauthOrigin(env);
  if (![origin + '/mcp', origin + '/muse'].includes(reference.audience)) return false;
  const grants = consistentGrants(env)?.OAUTH_KV;
  if (!grants) return false;
  const grant = await grants.get('grant:' + reference.ownerId + ':' + reference.grantId, 'json');
  return grantRecordCurrent(reference, grant, env);
}

export function grantRecordCurrent(reference, grant, env) {
  if (!validGrantReference(reference)) return false;
  const origin = oauthOrigin(env);
  if (![origin + '/mcp', origin + '/muse'].includes(reference.audience)) return false;
  return !!grant && grant.id === reference.grantId && grant.userId === reference.ownerId && grant.clientId === reference.clientId &&
    grant.metadata?.connectionId === reference.connectionId &&
    (grant.expiresAt === undefined || Number.isSafeInteger(grant.expiresAt) && grant.expiresAt > Math.floor(Date.now() / 1000)) &&
    [grant.resource].flat().includes(reference.audience) &&
    Array.isArray(grant.scope) && reference.scopes.every(scope => grant.scope.includes(scope));
}

function headers(extra) {
  const result = new Headers(extra);
  if (!result.has('Cache-Control')) result.set('Cache-Control', 'no-store');
  result.set('Referrer-Policy', 'no-referrer');
  result.set('X-Content-Type-Options', 'nosniff');
  return result;
}
function json(status, value, extra) {
  const out = headers(extra);
  out.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(value), {status, headers: out});
}
export const HOUSE_STYLE = ':root{color-scheme:light dark;--bg:#fff;--surface:#f7f6f3;--surface-2:#f1f0ee;--hover:#e6e4e0;--text:#121212;--muted:#606060;--negative:color-mix(in srgb,#c00 80%,#000)}'
  + '@media (prefers-color-scheme:dark){:root{--bg:#000;--surface:#0d0d0d;--surface-2:#121212;--hover:#1a1a1a;--text:#fafafa;--muted:#878787;--negative:color-mix(in srgb,#ec5156 80%,#000)}*{font-variation-settings:"GRAD" -60!important}}'
  + '*{box-sizing:border-box}html,body{margin:0;min-height:100%;background:var(--bg);color:var(--text)}'
  + 'body{display:flex;align-items:center;justify-content:center;min-height:100dvh;padding:20px;font:400 1rem/1.5 ' + SANS_STACK + '}'
  + 'main{display:flex;flex-direction:column;width:100%;max-width:420px;min-height:min(72dvh,32rem);padding:20px;background:var(--surface)}'
  + 'h1{margin:0 0 12px;font:400 3.5rem/1 ' + SANS_STACK + ';letter-spacing:-.015em;overflow-wrap:anywhere}'
  + 'p{margin:0 0 16px;overflow-wrap:anywhere}.where{color:var(--muted);font:400 .75rem/1.5 "Gothic Web Mono",monospace}a{color:inherit}'
  + 'ul{margin:0 0 16px;padding:0;list-style:none}li{margin:0 0 12px}li p{margin:0 0 8px;font:400 .75rem/1.5 "Gothic Web Mono",monospace}'
  + 'pre{margin:0 0 16px;padding:12px;max-height:18rem;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;background:var(--surface-2);font:400 .75rem/1.5 "Gothic Web Mono",monospace}'
  + 'form{display:flex;flex-direction:column;gap:8px;margin:0}main>form{flex:1 1 auto;padding-top:24px}'
  + 'button{display:flex;align-items:center;justify-content:flex-start;width:100%;height:48px;padding:0 16px;border:0;border-radius:0;background:var(--surface-2);color:var(--text);font:500 .875rem "Gothic Web Mono",monospace;letter-spacing:.055em;text-transform:uppercase;cursor:pointer;touch-action:manipulation}'
  + 'button:enabled:hover,button:focus-visible{outline:none;background:var(--hover)}button:disabled{cursor:default;opacity:.5}'
  + 'button.negative{background:var(--negative);color:#fff}button.negative:enabled:hover,button.negative:focus-visible{background:color-mix(in srgb,var(--negative) 88%,#000)}'
  + 'button.affirmative{background:var(--text);color:var(--bg)}button.affirmative:enabled:hover,button.affirmative:focus-visible{background:color-mix(in srgb,var(--text) 82%,var(--bg))}'
  + 'main>form>button.negative{margin-top:16px}';
function html(status, title, body, extra, formAction = "'self'") {
  const out = headers(extra);
  const nonce = crypto.randomUUID();
  out.set('Content-Type', 'text/html; charset=utf-8');
  out.set('Referrer-Policy', 'strict-origin');
  out.set('Content-Security-Policy', `default-src 'none'; style-src 'self' 'nonce-${nonce}'; font-src data:; form-action ${formAction}; frame-ancestors 'none'; base-uri 'none'`);
  out.set('X-Frame-Options', 'DENY');
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHTML(title)}</title><link rel="stylesheet" href="/fonts.css"><style nonce="${nonce}">${HOUSE_STYLE}</style><main><h1>${escapeHTML(title)}</h1>${body}</main></html>`, {status, headers: out});
}
const requiredScopes = scopes => [...new Set(scopes || [])].filter(scope => OAUTH_SCOPES.includes(scope));
const askedScopes = scope => scope.length ? scope : ['rapier:read', 'rapier:write'];
export function oauthChallenge(request, env, scopes = OAUTH_SCOPES) {
  const metadata = oauthOrigin(env) + metadataPath(new URL(request.url).pathname);
  const scope = requiredScopes(scopes).join(' ');
  const invalidToken = /^Bearer(?:[ \t]|$)/i.test(request.headers.get('Authorization') || '');
  const message = 'Connect Rapier to use this private workspace.';
  return json(401, {error: invalidToken ? 'invalid_token' : 'authentication_required', message}, {
    'WWW-Authenticate': `Bearer resource_metadata="${metadata}"${scope ? `, scope="${scope}"` : ''}${invalidToken ? `, error="invalid_token", error_description="${message}"` : ''}`,
  });
}
export function oauthForbidden(request, env, scopes = ['rapier:write']) {
  const scope = requiredScopes(scopes).join(' ');
  const message = 'This connection has not been granted the required permission.';
  return json(403, {error: 'insufficient_scope', message}, {
    'WWW-Authenticate': `Bearer error="insufficient_scope", error_description="${message}", resource_metadata="${oauthOrigin(env)}${metadataPath(new URL(request.url).pathname)}"${scope ? `, scope="${scope}"` : ''}`,
  });
}

async function ownerKey(env, usages) {
  return crypto.subtle.importKey('raw', editorSecretKeyMaterial(env.EDITOR_KEY_SECRET, 'rapier-anonymous-owner-v1\0'),
    {name: 'HMAC', hash: 'SHA-256'}, false, usages);
}
export async function verifiedOwnerCookie(value, env) {
  if (!editorSecretUsable(env?.EDITOR_KEY_SECRET) || typeof value !== 'string') return null;
  const [version, ownerId, issued, signature, surplus] = value.split('.');
  if (surplus !== undefined || version !== 'ro1' || !OWNER_PATTERN.test(ownerId || '') ||
      !/^\d{10,16}$/.test(issued || '') || !/^[A-Za-z0-9_-]{43}$/.test(signature || '')) return null;
  const age = Date.now() - Number(issued);
  if (age < -60_000 || age > OAUTH_OWNER_SECONDS * 1000) return null;
  const bytes = fromBase64url(signature);
  if (base64url(bytes) !== signature) return null;
  const verified = await crypto.subtle.verify('HMAC', await ownerKey(env, ['verify']), bytes,
    encoder.encode(`${version}.${ownerId}.${issued}`));
  return verified ? ownerId : null;
}
export async function browserOwner(request, env) {
  if (!editorSecretUsable(env.EDITOR_KEY_SECRET)) return null;
  const matches = (request.headers.get('Cookie') || '').split(';').map(value => value.trim())
    .filter(value => value.startsWith(OWNER_COOKIE + '='));
  if (matches.length !== 1) return null;
  const value = matches[0].slice(OWNER_COOKIE.length + 1);
  const ownerId = await verifiedOwnerCookie(value, env);
  if (ownerId || typeof env.DOOR_LEGACY_OWNER !== 'function' || !value.startsWith('ro1.')) return ownerId;
  try {
    const legacy = await env.DOOR_LEGACY_OWNER(value);
    return typeof legacy === 'string' && OWNER_PATTERN.test(legacy) && value.split('.')[1] === legacy ? legacy : null;
  } catch { return null; }
}
async function ownerCookie(ownerId, env) {
  const body = `ro1.${ownerId}.${Date.now()}`;
  const tag = base64url(new Uint8Array(await crypto.subtle.sign('HMAC', await ownerKey(env, ['sign']), encoder.encode(body))));
  return `${OWNER_COOKIE}=${body}.${tag}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${OAUTH_OWNER_SECONDS}`;
}
const forgetOwnerCookie = () => `${OWNER_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
function browserAuthority(ownerId) {
  return Object.freeze({ownerId, connectionId: 'browser', scopes: Object.freeze(['rapier:read', 'rapier:write']), source: 'browser'});
}

const PUBLIC_AUTHORIZATION_PER_HOUR = 50000;
async function metered(env, key, limit = PUBLIC_AUTHORIZATION_PER_HOUR) {
  if (!env.BUDGET?.get || !env.BUDGET?.idFromName) return env.ALLOW_UNMETERED_CREATE === 'true';
  try {
    const response = await env.BUDGET.get(env.BUDGET.idFromName('oauth:' + key)).fetch(new Request('https://rapier.internal/take', {method: 'POST',
      headers: {'Content-Type': 'application/json'}, body: JSON.stringify({limit, windowMs: DOOR_LIMITS.hourMs})}));
    return response.ok && (await response.json()).allowed === true;
  } catch { return false; }
}
async function addressKey(request, domain) {
  const address = request.headers.get('CF-Connecting-IP') || 'unknown';
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(domain + '\0' + address))));
}
async function registrationAllowed(request, env) {
  return await metered(env, 'registration-address:' + await addressKey(request, 'rapier-registration-address-v1'), DOOR_LIMITS.registrationsPerHour) &&
    await metered(env, 'registrations');
}

const ADDRESS_SHARES = 10;
let addressShare = 0;
async function assertionAdmission(request, assertion, env) {
  const limited = typeof env.MODEL_CALLS?.limit === 'function';
  if (!limited) return env.ALLOW_UNMETERED_CREATE === 'true' ? null : json(503, {error: 'authentication_unavailable'});
  let issuer = '';
  try {
    const claims = typeof assertion === 'string' && assertion.length <= 16 * 1024 ? JSON.parse(new TextDecoder().decode(fromBase64url(assertion.split('.')[1] || ''))) : null;
    if (typeof claims?.iss === 'string' && claims.iss.length <= 512) issuer = claims.iss;
  } catch {}
  const issuerKey = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode('rapier-assertion-issuer-v1\0' + issuer))));
  addressShare = (addressShare + 1) % ADDRESS_SHARES;
  try {
    for (const key of ['assertion-issuer:' + issuerKey, 'assertion-address:' + await addressKey(request, 'rapier-assertion-address-v1') + ':' + addressShare])
      if ((await env.MODEL_CALLS.limit({key})).success !== true)
        return json(429, {error: 'temporarily_unavailable', error_description: 'Too many sign-ins this minute. Try again later.'}, {'Retry-After': '60'});
  } catch { return json(503, {error: 'authentication_unavailable'}); }
  return null;
}

async function boundedRequest(request, limit = 64 * 1024) {
  const signal = request.signal;
  if (!request.body) { signal.throwIfAborted(); return request; }
  const reader = request.body.getReader(), parts = [];
  let length = 0, cancelled = false, timer;
  const cancel = reason => {
    if (cancelled) return;
    cancelled = true;
    reader.cancel(reason).catch(() => {});
  };
  const abort = () => cancel(signal.reason);
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = Object.assign(new Error('Request input timed out'), {code: 'REQUEST_TIMEOUT'});
      reject(error); cancel(error);
    }, 60000);
  });
  try {
    signal.throwIfAborted();
    if (Number(request.headers.get('Content-Length')) > limit) { cancel(); return null; }
    signal.addEventListener('abort', abort, {once: true});
    for (;;) {
      const {done, value} = await Promise.race([reader.read(), deadline]);
      signal.throwIfAborted();
      if (done) break;
      length += value.byteLength;
      if (length > limit) { cancel(); return null; }
      parts.push(value);
    }
    const body = new Uint8Array(length);
    let offset = 0;
    for (const part of parts) { body.set(part, offset); offset += part.byteLength; }
    return new Request(request, {body});
  } catch (error) {
    cancel(error);
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    reader.releaseLock();
  }
}
function sameOriginForm(request, env) {
  return request.headers.get('Origin') === oauthOrigin(env) &&
    request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() === 'application/x-www-form-urlencoded';
}
function formHandle(form) {
  const handles = form.getAll('handle');
  return handles.length === 1 && typeof handles[0] === 'string' && handles[0].length < 256 ? handles[0] : '';
}
function repeatedParameter(parameters) {
  const seen = new Set();
  for (const name of parameters.keys()) {
    if (name === 'resource') continue;
    if (seen.has(name)) return true;
    seen.add(name);
  }
  return false;
}
function validChallenge(challenge) {
  return typeof challenge === 'string' && /^[A-Za-z0-9_-]{43}$/.test(challenge) &&
    base64url(fromBase64url(challenge)) === challenge;
}
async function publicRegistration(request) {
  let metadata, text;
  try { text = new TextDecoder('utf-8', {fatal: true}).decode(await request.clone().arrayBuffer()); }
  catch { return json(400, {error: 'invalid_client_metadata', code: 'INVALID_UTF8'}); }
  try { new JsonDepthGuard(128).write(text); }
  catch { return json(400, {error: 'invalid_client_metadata', code: 'JSON_TOO_DEEP'}); }
  try { metadata = JSON.parse(text); } catch { return request; }
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return request;
  const method = Object.hasOwn(metadata, 'token_endpoint_auth_method') ? metadata.token_endpoint_auth_method : 'none';
  if (method !== 'none' || Object.hasOwn(metadata, 'client_secret') ||
      Array.isArray(metadata.token_endpoint_auth_methods_supported) && metadata.token_endpoint_auth_methods_supported.some(method => typeof method === 'string' && method.startsWith('client_secret')))
    return json(400, {error: 'invalid_client_metadata', error_description: 'Rapier uses public clients with no client secret.'});
  const out = new Headers(request.headers); out.delete('Content-Length');
  return new Request(request, {headers: out, body: JSON.stringify({...metadata, token_endpoint_auth_method: 'none'})});
}

async function consent(request, env, api) {
  if (!editorSecretUsable(env.EDITOR_KEY_SECRET)) return json(503, {error: 'authentication_unavailable'});
  if (request.method === 'GET') {
    const busy = () => json(429, {error: 'temporarily_unavailable'}, {'Retry-After': '600'});
    if (!await metered(env, 'consent-address:' + await addressKey(request, 'rapier-consent-address-v1'), DOOR_LIMITS.consentsPerAddressPerHour)) return busy();
    if (repeatedParameter(new URL(request.url).searchParams)) return json(400, {error: 'invalid_request', message: 'Authorization parameters must not be repeated.'});
    const parsed = await api.parseAuthRequest(request);
    if (!await metered(env, 'consents')) return busy();
    const redirect = new URL(parsed.redirectUri);
    if (redirect.hostname.includes('*')) return json(400, {error: 'invalid_request'});
    const refuse = (error, description) => new Response(null, {status: 303,
      headers: headers({Location: env.OAUTH_AUTHORIZATION_ERROR_REDIRECT(parsed, error, description)})});
    if (!validChallenge(parsed.codeChallenge) || parsed.codeChallengeMethod !== 'S256') return refuse('invalid_request', 'A valid S256 PKCE challenge is required.');
    if (parsed.scope.some(scope => !OAUTH_SCOPES.includes(scope))) return refuse('invalid_scope');
    const description = await api.describeConsent(parsed);
    const transaction = await api.beginConsent(parsed);
    const write = askedScopes(parsed.scope).includes('rapier:write'), offline = parsed.scope.includes('offline_access');
    const callbackSource = ['https:', 'http:'].includes(redirect.protocol) ? redirect.origin : redirect.protocol;
    return html(200, 'Connect Rapier',
      `<p><strong><bdi>${escapeHTML(description.clientName)}</bdi></strong> asks to ${write ? 'read and edit' : 'read'} your Rapier documents${write ? '' : '. It cannot change them'}.</p>` +
      '<p>No account is needed. To open a document in a browser, open the link your assistant gives you. The page shows a four-letter code to tell your assistant.</p>' +
      (offline ? '<p>The connection stays between chats until you revoke it on the <a href="/oauth/disconnect" target="_blank" rel="noopener noreferrer">connections page</a>.</p>' : '') +
      `<p class="where">Returns to <bdi>${escapeHTML(description.redirectHost)}</bdi>${description.clientDomain ? '<br>Client domain <bdi>' + escapeHTML(description.clientDomain) + '</bdi>' : ''}` +
      (description.redirectIsLoopback ? '<br>An app on this computer: any local process could be listening at that address.' : '') + '</p>' +
      `<form method="post" action="/authorize"><input type="hidden" name="handle" value="${escapeHTML(transaction.handle)}">` +
      `<button type="submit" name="decision" value="allow" class="affirmative">${write ? 'Allow' : 'Allow reading'}</button>` +
      (write ? '<button type="submit" name="decision" value="read">Allow reading only</button>' : '') +
      '<button type="submit" name="decision" value="deny" class="negative">Cancel</button></form>',
      transaction.headers, `'self' ${callbackSource}`);
  }
  if (request.method !== 'POST') return json(405, {error: 'method_not_allowed'}, {Allow: 'GET, POST'});
  if (!sameOriginForm(request, env)) return json(403, {error: 'invalid_consent_origin'});
  const limited = await boundedRequest(request);
  if (!limited) return json(413, {error: 'request_too_large'});
  const form = new URLSearchParams(await limited.text());
  if (form.getAll('decision').length !== 1) return json(400, {error: 'invalid_request'});
  if (form.get('decision') === 'deny') {
    const denied = await api.denyConsent(request, formHandle(form));
    return new Response(null, {status: 303, headers: headers(denied.headers)});
  }
  if (!['allow', 'read'].includes(form.get('decision'))) return json(400, {error: 'invalid_request'});
  const approved = await api.approveConsent(request, formHandle(form));
  const scope = ['rapier:read'];
  if (form.get('decision') === 'allow' && askedScopes(approved.request.scope).includes('rapier:write')) scope.push('rapier:write');
  if (approved.request.scope.includes('offline_access')) scope.push('offline_access');
  const ownerId = await browserOwner(request, env) || 'owner_' + random();
  const connectionId = 'connection_' + random();
  const completed = await api.completeAuthorization({request: approved.request, userId: ownerId,
    scope, metadata: {connectionId}, props: {ownerId, connectionId}});
  const out = headers(approved.headers);
  out.append('Set-Cookie', await ownerCookie(ownerId, env));
  out.set('Location', completed.redirectTo);
  return new Response(null, {status: 303, headers: out});
}

async function disconnect(request, env, api) {
  const ownerId = await browserOwner(request, env);
  if (!ownerId) return html(401, 'Rapier connections', '<p>Open this page in the browser where you approved your connection.</p>');
  if (request.method === 'POST') {
    if (!sameOriginForm(request, env)) return json(403, {error: 'invalid_consent_origin'});
    const limited = await boundedRequest(request);
    if (!limited) return json(413, {error: 'request_too_large'});
    const form = new URLSearchParams(await limited.text());
    if (form.has('forget')) {
      if ([...form].length !== 1 || form.get('forget') !== 'browser') return json(400, {error: 'invalid_request'});
      return html(200, 'Browser forgotten', '<p>This browser is forgotten. It no longer opens your connections.</p>', {'Set-Cookie': forgetOwnerCookie()});
    }
    const grantId = form.get('grant');
    if (form.getAll('grant').length !== 1 || !/^[A-Za-z0-9_-]{1,128}$/.test(grantId || '')) return json(400, {error: 'invalid_request'});
    await api.revokeGrant(grantId, ownerId);
    return html(200, 'Connection revoked', '<p>The connection is revoked. Its tokens no longer work.</p><p><a href="/oauth/disconnect">View connections</a></p>');
  }
  if (request.method !== 'GET') return json(405, {error: 'method_not_allowed'}, {Allow: 'GET, POST'});
  const query = new URL(request.url).searchParams;
  const cursor = query.get('cursor') || undefined;
  if (cursor && cursor.length > 4096) return json(400, {error: 'invalid_request'});
  const grants = await api.listUserGrants(ownerId, {limit: 30, cursor});
  const names = await Promise.all(grants.items.map(grant => api.lookupClient(grant.clientId).then(client => client?.clientName || grant.clientId, () => grant.clientId)));
  const rows = grants.items.map((grant, index) => `<li><p><bdi>${escapeHTML(names[index])}</bdi> — ${escapeHTML(grant.scope.join(', '))}</p><form method="post" action="/oauth/disconnect"><input type="hidden" name="grant" value="${escapeHTML(grant.id)}"><button type="submit" class="negative">Revoke connection</button></form></li>`).join('');
  return html(200, 'Rapier connections', `<p>Connections approved by this browser:</p>${rows ? `<ul>${rows}</ul>` : '<p>No active connections.</p>'}` +
    (grants.cursor ? `<p><a href="/oauth/disconnect?cursor=${encodeURIComponent(grants.cursor)}">More connections</a></p>` : '') +
    '<p>Shared computer? Revoke your connections, then forget this browser.</p><form method="post" action="/oauth/disconnect"><button type="submit" name="forget" value="browser" class="negative">Forget this browser</button></form>');
}

async function signedTokenResponse(response, server, env, assertion) {
  let body;
  try { body = await response.clone().json(); } catch { return new Response(response.body, {status: response.status, headers: headers(response.headers)}); }
  const origin = oauthOrigin(env);
  let verified = null;
  if (assertion) {
    if (typeof body?.access_token !== 'string' || body.refresh_token !== undefined) return json(503, {error: 'authentication_unavailable'});
  } else if (typeof body?.refresh_token !== 'string') return json(response.status, body, response.headers);
  if (typeof body?.access_token === 'string')
    for (const resource of [origin + '/mcp', origin + '/muse']) if (!verified) verified = await server.validateToken(resource, body.access_token, env);
  const token = verified && await server.getOAuthApi(env).unwrapToken(body.access_token);
  const grant = verified && {ownerId: verified.userId, connectionId: verified.props?.connectionId, grantId: token?.grantId,
    clientId: verified.clientId, audience: verified.audience, scopes: [...(verified.scope || [])]};
  if (!grant || !validGrantReference(grant) || token?.userId !== verified.userId)
    return assertion ? json(503, {error: 'authentication_unavailable'}) : json(response.status, body, response.headers);
  const record = await consistentGrants(env).OAUTH_KV.get('grant:' + grant.ownerId + ':' + grant.grantId, 'json');
  const now = Math.floor(Date.now() / 1000), until = Number.isSafeInteger(record?.expiresAt) ? record.expiresAt - now : SIGNED_ACCESS_SECONDS;
  const seconds = Math.min(SIGNED_ACCESS_SECONDS, until);
  if (assertion) {
    if (!Number.isSafeInteger(record?.expiresAt) || seconds <= 0) return json(503, {error: 'authentication_unavailable'});
    return json(response.status, {access_token: await mintAccessToken(env.EDITOR_KEY_SECRET, grant, {seconds}), token_type: 'Bearer',
      expires_in: seconds, scope: grant.scopes.join(' ')}, response.headers);
  }
  if (seconds <= Number(body.expires_in || 0)) return json(response.status, body, response.headers);
  return json(response.status, {...body, access_token: await mintAccessToken(env.EDITOR_KEY_SECRET, grant, {seconds}), expires_in: seconds}, response.headers);
}

export async function handleOAuth(request, env, ctx, next) {
  env = consistentGrants(env);
  const url = new URL(request.url);
  let origin;
  try { origin = oauthOrigin(env); } catch {
    return url.pathname === '/health' ? next(request, null) : json(503, {error: 'authentication_configuration_invalid'});
  }
  const protocolRoute = url.pathname === '/authorize' || url.pathname.startsWith('/oauth/') ||
    url.pathname.startsWith('/.well-known/oauth-') || url.pathname === '/.well-known/openid-configuration';
  const bearer = request.headers.get('Authorization');
  const humanRoute = /^\/(?:export|return|d|editor)(?:\/|$)/.test(url.pathname);
  if ((protocolRoute || bearer || humanRoute) && url.origin !== origin) return json(421, {error: 'wrong_origin'});
  let authority = null;
  try {
    const discoveryCors = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': 'Accept, Content-Type, MCP-Protocol-Version'};
    const discoveryMetadata = url.pathname === '/.well-known/oauth-authorization-server' || url.pathname === '/.well-known/openid-configuration';
    const described = {'/.well-known/oauth-protected-resource/mcp': '/mcp', '/.well-known/oauth-protected-resource/muse': '/muse', '/.well-known/oauth-protected-resource': '/muse'}[url.pathname];
    if ((described || discoveryMetadata || url.pathname === '/.well-known/oauth-protected-resource/door/mcp') && request.method === 'OPTIONS')
      return new Response(null, {status: 204, headers: headers(discoveryCors)});
    if (url.pathname === '/.well-known/oauth-protected-resource/door/mcp') {
      if (request.method !== 'GET' && request.method !== 'HEAD') return json(405, {error: 'method_not_allowed'}, {...discoveryCors, Allow: 'GET, HEAD, OPTIONS'});
      const response = json(200, {resource: origin + '/door/mcp', bearer_methods_supported: [], resource_name: 'Rapier'}, {...discoveryCors, 'Cache-Control': 'public, max-age=300'});
      return request.method === 'HEAD' ? new Response(null, {status: response.status, headers: response.headers}) : response;
    }
    if (described) {
      if (request.method !== 'GET' && request.method !== 'HEAD') return json(405, {error: 'method_not_allowed'}, {...discoveryCors, Allow: 'GET, HEAD, OPTIONS'});
      const response = json(200, {resource: origin + described, authorization_servers: [origin],
        scopes_supported: [...OAUTH_SCOPES], bearer_methods_supported: ['header'], resource_name: 'Rapier'}, {...discoveryCors, 'Cache-Control': 'public, max-age=300'});
      return request.method === 'HEAD' ? new Response(null, {status: response.status, headers: response.headers}) : response;
    }
    if (discoveryMetadata && request.method !== 'GET' && request.method !== 'HEAD')
      return json(405, {error: 'method_not_allowed'}, {...discoveryCors, Allow: 'GET, HEAD, OPTIONS'});
    if (protocolRoute) {
      if (!env.OAUTH_KV) return json(503, {error: 'authentication_unavailable'});
      const server = await authorizationServer(env), api = server.getOAuthApi(env);
      if (discoveryMetadata) {
        const metaResponse = await server.fetch(new Request(new URL('/.well-known/oauth-authorization-server' + url.search, origin),
          {method: 'GET', headers: request.headers, signal: request.signal}), env, ctx);
        const metaHeaders = new Headers(metaResponse.headers);
        metaHeaders.delete('Content-Length');
        for (const [key, value] of Object.entries(discoveryCors)) metaHeaders.set(key, value);
        if (!metaResponse.ok)
          return new Response(request.method === 'HEAD' ? null : metaResponse.body, {status: metaResponse.status, statusText: metaResponse.statusText, headers: headers(metaHeaders)});
        const metadata = await metaResponse.json();
        metadata.token_endpoint_auth_methods_supported = ['none'];
        delete metadata.token_endpoint_auth_signing_alg_values_supported;
        const normalized = json(metaResponse.status, metadata, metaHeaders);
        return request.method === 'HEAD' ? new Response(null, {status: normalized.status, statusText: metaResponse.statusText, headers: normalized.headers}) : normalized;
      }
      if (url.pathname === '/authorize') return await consent(request, env, api);
      if (url.pathname === '/oauth/disconnect') return await disconnect(request, env, api);
      if (url.pathname === '/oauth/register' && request.method === 'POST' && !await registrationAllowed(request, env))
        return json(429, {error: 'temporarily_unavailable', error_description: 'Too many registrations this hour. Try again later.'}, {'Retry-After': '600'});
      let limited = await boundedRequest(request);
      if (!limited) return json(413, {error: 'request_too_large'});
      if (url.pathname === '/oauth/register' && request.method === 'POST') {
        limited = await publicRegistration(limited);
        if (limited instanceof Response) return limited;
      }
      if (url.pathname === '/oauth/token' && request.method === 'POST' &&
          limited.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() === 'application/x-www-form-urlencoded') {
        const form = new URLSearchParams(await limited.clone().text());
        if (repeatedParameter(new URLSearchParams([...url.searchParams, ...form]))) return json(400, {error: 'invalid_request', error_description: 'Token parameters must not be repeated.'});
        if (bearer !== null) {
          const scheme = /^([!#$%&'*+.^_`|~\da-z-]+)(?:[ \t]|$)/i.exec(bearer)?.[1];
          return json(scheme ? 401 : 400, {error: scheme ? 'invalid_client' : 'invalid_request', error_description: 'Rapier uses public clients with no client secret.'},
            scheme ? {'WWW-Authenticate': `${scheme} realm="OAuth"`} : undefined);
        }
        if (form.get('client_secret') || form.get('client_assertion') || form.get('client_assertion_type'))
          return json(400, {error: 'invalid_client', error_description: 'Rapier uses public clients with no client secret.'});
        if (!form.get('grant_type') && !form.get('token'))
          return json(400, {error: 'invalid_request', error_description: 'A grant type or revocation token is required.'});
        if (form.get('grant_type') === 'authorization_code' && !/^[A-Za-z0-9._~-]{43,128}$/.test(form.get('code_verifier') || ''))
          return json(400, {error: 'invalid_request', error_description: 'A valid PKCE verifier is required.'});
      }
      if (url.pathname === '/oauth/token' && request.method === 'POST') {
        const form = new URLSearchParams(await limited.clone().text()), token = form.get('token');
        if (!form.get('grant_type') && isSignedAccessToken(token)) {
          const claims = await verifyAccessToken(env.EDITOR_KEY_SECRET, token);
          if (claims && (!form.has('client_id') || claims.clientId === form.get('client_id')))
            await server.getOAuthApi(env).revokeGrant(claims.grantId, claims.ownerId);
          return new Response(null, {status: 200, headers: headers()});
        }
      }
      const assertion = url.pathname === '/oauth/token' && request.method === 'POST' &&
        new URLSearchParams(await limited.clone().text()).get('grant_type') === JWT_BEARER;
      if (assertion) {
        const refusal = await assertionAdmission(request, new URLSearchParams(await limited.clone().text()).get('assertion'), env);
        if (refusal) return refusal;
      }
      const response = await server.fetch(limited, env, ctx);
      if (url.pathname === '/oauth/token' && request.method === 'POST' && response.ok && editorSecretUsable(env.EDITOR_KEY_SECRET))
        return signedTokenResponse(response, server, env, assertion);
      if (assertion && response.ok) return json(503, {error: 'authentication_unavailable'});
      return new Response(response.body, {status: response.status, statusText: response.statusText, headers: headers(response.headers)});
    }
    if (bearer !== null) {
      const match = /^Bearer +([^\s,]{1,4096})$/i.exec(bearer);
      if (!match) return oauthChallenge(request, env);
      const server = await authorizationServer(env), resources = humanRoute ? [origin + '/mcp', origin + '/muse'] : [oauthResource(env, url.pathname)];
      if (isSignedAccessToken(match[1])) {
        const claims = await verifyAccessToken(env.EDITOR_KEY_SECRET, match[1]);
        const grant = claims && {ownerId: claims.ownerId, connectionId: claims.connectionId, grantId: claims.grantId,
          clientId: claims.clientId, audience: claims.audience, scopes: claims.scopes};
        if (!claims || !resources.includes(claims.audience) || !validGrantReference(grant)) return oauthChallenge(request, env);
        const deferred = !humanRoute && request.method === 'POST';
        if (!deferred && !await oauthGrantCurrent(grant, env)) return oauthChallenge(request, env);
        authority = Object.freeze({ownerId: grant.ownerId, connectionId: grant.connectionId, scopes: Object.freeze([...grant.scopes]),
          source: 'oauth', grant: Object.freeze(grant), ...(deferred ? {grantUnchecked: true} : {})});
        return next(request, authority);
      }
      let verified = null;
      for (const resource of resources) if (!verified) verified = await server.validateToken(resource, match[1], env);
      if (!verified || !resources.includes(verified.audience) || !Number.isSafeInteger(verified.expiresAt) ||
          verified.expiresAt <= Math.floor(Date.now() / 1000) || !OWNER_PATTERN.test(verified.userId) || verified.props?.ownerId !== verified.userId ||
          !CONNECTION_PATTERN.test(verified.props?.connectionId) || !Array.isArray(verified.scope) ||
          verified.scope.some(scope => !OAUTH_SCOPES.includes(scope))) return oauthChallenge(request, env);
      const token = await server.getOAuthApi(env).unwrapToken(match[1]);
      const grant = {ownerId: verified.userId, connectionId: verified.props.connectionId, grantId: token?.grantId,
        clientId: verified.clientId, audience: verified.audience, scopes: [...verified.scope]};
      if (!validGrantReference(grant) || token?.userId !== verified.userId || token.grant?.clientId !== verified.clientId ||
          token.grant?.props?.connectionId !== verified.props.connectionId) return oauthChallenge(request, env);
      authority = Object.freeze({ownerId: verified.userId, connectionId: verified.props.connectionId,
        scopes: Object.freeze([...verified.scope]), source: 'oauth', grant: Object.freeze(grant)});
    } else if (humanRoute) {
      const ownerId = await browserOwner(request, env);
      if (ownerId) authority = browserAuthority(ownerId);
    }
  } catch (error) {
    if (error?.code === 'REQUEST_TIMEOUT') return json(408, {error: 'request_timeout'});
    if (error?.name === 'AuthorizationError' && typeof error.redirectTo === 'string') {
      return new Response(null, {status: 303, headers: headers({Location: error.redirectTo})});
    }
    if (error?.name === 'AuthorizationError' || error?.name === 'OAuthError') return json(400, {error: 'invalid_request', message: 'The authorization request is invalid or has expired.'});
    if (error?.name === 'CimdFetchError') return json(400, {error: 'invalid_client', message: 'The client metadata document could not be fetched or read.'});
    return json(503, {error: 'authentication_unavailable'});
  }
  return next(request, authority);
}
