// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {oauthLibrary} from './witnesses/_oauth-fixture.mjs';
import {stubRuntime, realBudgetBinding, rateLimitBinding, rpc, toolValue} from './witnesses/_hosted-lib.mjs';
import {handleMcp} from '../mcp/worker.mjs';
import {verifyAccessToken} from '../mcp/oauth-access.mjs';
import {objectStore} from '../mcp/oauth-store.mjs';

const ORIGIN = 'https://rapier.example';
const ISSUER = 'https://identity.anthropic.com/issuers/test-issuer-1';
const OTHER_ISSUER = 'https://identity.anthropic.com/issuers/test-issuer-2';
const CLIENT = 'https://claude.ai/oauth/mcp-client-metadata.json', OTHER_CLIENT = 'https://claude.ai/another-client.json';
const JWT_BEARER = 'urn:ietf:params:oauth:grant-type:jwt-bearer';
const encode = value => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');

const now = () => Math.floor(Date.now() / 1000);

async function signer(alg = 'ES256', kid = 'k-' + crypto.randomUUID()) {
  const pair = alg === 'ES256'
    ? await crypto.subtle.generateKey({name: 'ECDSA', namedCurve: 'P-256'}, true, ['sign', 'verify'])
    : await crypto.subtle.generateKey({name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256'}, true, ['sign', 'verify']);
  const jwk = {...await crypto.subtle.exportKey('jwk', pair.publicKey), kid, alg, use: 'sig'};
  delete jwk.key_ops; delete jwk.ext;
  const sign = async input => Buffer.from(await crypto.subtle.sign(alg === 'ES256' ? {name: 'ECDSA', hash: 'SHA-256'} : 'RSASSA-PKCS1-v1_5',
    pair.privateKey, new TextEncoder().encode(input))).toString('base64url');
  return {alg, kid, jwk, sign};
}

const issuers = new Map(), fetched = [];
function serveIssuer(iss, keys, {discovery = {}, cache = 'max-age=300'} = {}) {
  issuers.set(iss, {keys, discovery: {issuer: iss, jwks_uri: iss + '/jwks', ...discovery}, cache});
}
const clientDocument = {client_id: CLIENT, client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
  token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code']};
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init), url = request.url;
  fetched.push(url);
  if (url === CLIENT || url === OTHER_CLIENT) return Response.json({...clientDocument, client_id: url}, {headers: {'Cache-Control': 'max-age=300'}});
  for (const [iss, served] of issuers) {
    if (url === iss + '/.well-known/openid-configuration') return Response.json(served.discovery, {headers: {'Cache-Control': served.cache}});
    if (url === served.discovery.jwks_uri) return Response.json({keys: served.keys.map(key => key.jwk)}, {headers: {'Cache-Control': served.cache}});
  }
  return new Response('not found', {status: 404});
};

async function assertion(key, claims = {}, header = {}) {
  const issued = now();
  const body = {iss: ISSUER, sub: 'opaque-subject-1', email: 'alex@example.com', aud: [ORIGIN], client_id: CLIENT,
    iat: issued, nbf: issued - 15, exp: issued + 45, jti: 'jti-' + crypto.randomUUID(), ...claims};
  for (const [name, value] of Object.entries(body)) if (value === undefined) delete body[name];
  const head = {alg: key.alg, typ: 'oauth-id-jag+jwt', kid: key.kid, ...header};
  for (const [name, value] of Object.entries(head)) if (value === undefined) delete head[name];
  const input = encode(head) + '.' + encode(body);
  return input + '.' + await key.sign(input);
}

let library;
async function door(overrides = {}) {
  library ??= await oauthLibrary();
  const {OAuthAuthorizationServer, OAuthError, authorizationErrorRedirect} = library;
  return stubRuntime({BUDGET: realBudgetBinding(), OAUTH_AUTHORIZATION_SERVER: OAuthAuthorizationServer, OAUTH_ERROR: OAuthError,
    OAUTH_AUTHORIZATION_ERROR_REDIRECT: authorizationErrorRedirect, ...overrides});
}
async function exchange(env, jwt, extra = {}, address = '160.79.104.10') {
  const body = new URLSearchParams({grant_type: JWT_BEARER, assertion: jwt, client_id: CLIENT, resource: ORIGIN + '/mcp', ...extra});
  for (const [name, value] of [...body]) if (value === 'undefined') body.delete(name);
  const response = await handleMcp(new Request(ORIGIN + '/oauth/token', {method: 'POST',
    headers: {'Content-Type': 'application/x-www-form-urlencoded', 'CF-Connecting-IP': address}, body}), env);
  return {status: response.status, body: await response.json().catch(() => null), headers: response.headers};
}
const claimsOf = async (env, token) => verifyAccessToken(env.EDITOR_KEY_SECRET, token);
async function refused(env, jwt, extra, address) {
  const answer = await exchange(env, jwt, extra, address);
  assert.equal(answer.status, 400, JSON.stringify(answer.body));
  assert.equal(answer.body?.error, 'invalid_grant');
  assert.equal(answer.body?.access_token, undefined);
  return answer;
}

const key = await signer();
serveIssuer(ISSUER, [key]);

test('the metadata advertises the grant, its profile and Claude\'s public CIMD client', async () => {
  const env = await door();
  const metadata = await (await handleMcp(new Request(ORIGIN + '/.well-known/oauth-authorization-server'), env)).json();
  assert.equal(metadata.issuer, ORIGIN, 'the issuer stays exactly as published');
  assert.ok(metadata.grant_types_supported.includes(JWT_BEARER));
  assert.ok(metadata.grant_types_supported.includes('authorization_code') && metadata.grant_types_supported.includes('refresh_token'));
  assert.deepEqual(metadata.authorization_grant_profiles_supported, ['urn:ietf:params:oauth:grant-profile:id-jag']);
  assert.equal(metadata.client_id_metadata_document_supported, true);
  assert.deepEqual(metadata.token_endpoint_auth_methods_supported, ['none']);
  assert.equal(new URL(metadata.token_endpoint).origin, ORIGIN);
});

test('an assertion from the registered issuer signs the right user in, and the same person keeps their documents', async () => {
  const env = await door();
  const first = await exchange(env, await assertion(key));
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.token_type.toLowerCase(), 'bearer');
  assert.equal(first.body.expires_in, 3600, 'an hour');
  assert.equal(first.body.refresh_token, undefined, 'no refresh token for this grant');
  assert.equal(first.headers.get('Cache-Control'), 'no-store');
  const claims = await claimsOf(env, first.body.access_token);
  assert.ok(claims, 'the Door\'s own signed access token');
  assert.equal(claims.audience, ORIGIN + '/mcp', 'audience-bound to the resource');
  assert.equal(claims.clientId, CLIENT);
  assert.deepEqual(claims.scopes.sort(), ['rapier:read', 'rapier:write']);
  assert.ok(claims.expiresAt - now() <= 3600 && claims.expiresAt - now() > 3500);

  const bearer = token => ({Authorization: 'Bearer ' + token});
  const made = await rpc(env, 'tools/call', {name: 'open', arguments: {text: '# Mine\n', filename: 'mine.md', operation_id: 'ema-create-1'}}, bearer(first.body.access_token));
  const document = toolValue(made.result)?.document;
  assert.ok(document, JSON.stringify(made));
  const again = await exchange(env, await assertion(key, {sub: 'a-different-opaque-subject', email: 'Alex@Example.com'}));
  assert.equal(again.status, 200);
  const renewed = await claimsOf(env, again.body.access_token);
  assert.equal(renewed.ownerId, claims.ownerId, 'found by email, case ignored, never by sub');
  assert.equal(renewed.connectionId, claims.connectionId);
  const reopened = await rpc(env, 'tools/call', {name: 'read', arguments: {document, operation_id: 'ema-read-1'}}, bearer(again.body.access_token));
  assert.notEqual(reopened.result?.isError, true, JSON.stringify(reopened));
  assert.match(toolValue(reopened.result)?.text || JSON.stringify(reopened.result), /Mine/);

  const other = await exchange(env, await assertion(key, {sub: 'opaque-subject-1', email: 'sam@example.com'}));
  assert.notEqual((await claimsOf(env, other.body.access_token)).ownerId, claims.ownerId, 'the same sub with another email is another person');
  const otherKey = await signer();
  serveIssuer(OTHER_ISSUER, [otherKey]);
  const elsewhere = await exchange(env, await assertion(otherKey, {iss: OTHER_ISSUER}));
  assert.equal(elsewhere.status, 200);
  const outsider = await claimsOf(env, elsewhere.body.access_token);
  assert.notEqual(outsider.ownerId, claims.ownerId, 'one workspace per issuer');
  const denied = await rpc(env, 'tools/call', {name: 'read', arguments: {document, operation_id: 'ema-read-2'}}, bearer(elsewhere.body.access_token));
  assert.ok(denied.result?.isError || denied.error, 'another organization cannot read the document');
});

test('the whole address is the identity: dots and plus tags count', async () => {
  const env = await door();
  const a = await claimsOf(env, (await exchange(env, await assertion(key, {email: 'pat+tag@example.com'}))).body.access_token);
  const b = await claimsOf(env, (await exchange(env, await assertion(key, {email: 'p.at+tag@example.com'}))).body.access_token);
  assert.notEqual(a.ownerId, b.ownerId, 'dots and plus tags are kept as they are');
  assert.match(a.ownerId, /^owner_[A-Za-z0-9_-]{43}$/);
  assert.match(a.connectionId, /^connection_[A-Za-z0-9_-]{43}$/);
});

test('an assertion whose issuer is not a Claude issuer is refused before any key is fetched', async () => {
  const env = await door();
  for (const iss of ['https://evil.example/issuers/test-issuer-1', 'https://identity.anthropic.com.evil.example/issuers/x',
    'http://identity.anthropic.com/issuers/test-issuer-1', 'https://identity.anthropic.com/other/test-issuer-1',
    ISSUER + '/', ISSUER + '/extra', 'https://identity.anthropic.com/issuers/', 'https://IDENTITY.anthropic.com/issuers/test-issuer-1',
    'https://identity.anthropic.com:443/issuers/test-issuer-1', 'https://identity.anthropic.com/issuers/a%2Fb', 'https://identity.anthropic.com/issuers/..']) {
    serveIssuer(iss, [key]);
    const before = fetched.length;
    await refused(env, await assertion(key, {iss}));
    assert.deepEqual(fetched.slice(before).filter(url => url !== CLIENT), [], 'no discovery or key fetch for ' + iss);
    issuers.delete(iss);
  }
  await refused(env, await assertion(key, {iss: 'https://identity.anthropic.com/issuers/unknown-issuer'}));
  assert.ok((await exchange(env, await assertion(key))).status === 200, 'control: the Claude issuer is accepted');
});

test('the issuer\'s discovery document must name the same issuer and keys on Anthropic\'s host', async () => {
  const env = await door();
  const mismatched = 'https://identity.anthropic.com/issuers/mismatched', offHost = 'https://identity.anthropic.com/issuers/off-host';
  serveIssuer(mismatched, [key], {discovery: {issuer: ISSUER}});
  await refused(env, await assertion(key, {iss: mismatched}));
  serveIssuer(offHost, [key], {discovery: {jwks_uri: 'https://keys.evil.example/jwks'}});
  await refused(env, await assertion(key, {iss: offHost}));
  assert.ok(!fetched.includes('https://keys.evil.example/jwks'));
});

test('the same assertion presented a second time is refused, at once and concurrently', async () => {
  const env = await door();
  const jwt = await assertion(key);
  assert.equal((await exchange(env, jwt)).status, 200);
  await refused(env, jwt);
  const objects = env.BUDGET, waiting = [];
  env.BUDGET = {...objects, get: id => {
    const object = objects.get(id);
    return {fetch: async request => {
      const body = await request.clone().json().catch(() => null);
      if (body?.op === 'get' && body.key?.startsWith('ema-jti:')) {
        await new Promise(resolve => { waiting.push(resolve); if (waiting.length === 2) waiting.forEach(release => release()); setTimeout(resolve, 500); });
      }
      return object.fetch(request);
    }};
  }};
  const twin = await assertion(key);
  const both = await Promise.all([exchange(env, twin), exchange(env, twin)]);
  env.BUDGET = objects;
  assert.deepEqual(both.map(answer => answer.status).sort(), [200, 400], 'one of two simultaneous presentations wins');
  const otherKey = await signer();
  serveIssuer(OTHER_ISSUER, [otherKey]);
  const jti = 'shared-jti-' + crypto.randomUUID();
  assert.equal((await exchange(env, await assertion(key, {jti}))).status, 200);
  assert.equal((await exchange(env, await assertion(otherKey, {iss: OTHER_ISSUER, jti}))).status, 200);
});

test('a jti that cannot be checked is refused', async () => {
  const env = await door();
  delete env.BUDGET;
  await refused(env, await assertion(key));
});

test('each of the nine checks refuses with invalid_grant', async () => {
  const env = await door();
  assert.equal((await exchange(env, await assertion(key))).status, 200, 'control');
  await refused(env, await assertion(key, {aud: 'https://other.example'}));
  await refused(env, await assertion(key, {aud: ORIGIN + '/'}));
  await refused(env, await assertion(key, {aud: [ORIGIN, 'https://other.example']}));
  await refused(env, await assertion(key, {client_id: OTHER_CLIENT}));
  await refused(env, await assertion(key, {typ: undefined}, {typ: 'JWT'}));
  await refused(env, await assertion(key, {}, {typ: undefined}));
  await refused(env, await assertion(key, {sub: undefined}));
  await refused(env, await assertion(key, {jti: undefined}));
  await refused(env, await assertion(key, {email: undefined}));
  await refused(env, await assertion(key, {exp: now() - 61, iat: now() - 100, nbf: now() - 100}));
  await refused(env, await assertion(key, {iat: now() + 120, nbf: now() + 120, exp: now() + 160}));
  await refused(env, await assertion(key, {nbf: now() + 120}));
  await refused(env, await assertion(key, {iat: now(), exp: now() + 3600}), undefined);
  const elsewhere = await exchange(env, await assertion(key, {resource: 'https://other.example/mcp'}));
  assert.equal(elsewhere.status, 400);
  assert.equal(elsewhere.body?.error, 'invalid_target');
  const forged = await assertion(key);
  await refused(env, forged.slice(0, forged.lastIndexOf('.') + 1) + Buffer.alloc(64, 7).toString('base64url'));
  const stranger = await signer('ES256', key.kid);
  await refused(env, await assertion(stranger));
  const unpublished = await signer('ES256', 'k-unpublished');
  await refused(env, await assertion(unpublished, {}, {jwk: unpublished.jwk, jku: 'https://keys.evil.example/jwks'}));
  assert.ok(!fetched.includes('https://keys.evil.example/jwks'), 'a key URL in the header is never fetched');
  const hmacInput = encode({alg: 'HS256', typ: 'oauth-id-jag+jwt', kid: key.kid}) + '.' + encode({iss: ISSUER, sub: 's', email: 'alex@example.com',
    aud: ORIGIN, client_id: CLIENT, iat: now(), exp: now() + 45, jti: crypto.randomUUID()});
  await refused(env, hmacInput + '.' + createHmac('sha256', JSON.stringify(key.jwk)).update(hmacInput).digest('base64url'));
  const noneInput = encode({alg: 'none', typ: 'oauth-id-jag+jwt'}) + '.' + encode({iss: ISSUER, sub: 's', email: 'alex@example.com',
    aud: ORIGIN, client_id: CLIENT, iat: now(), exp: now() + 45, jti: crypto.randomUUID()});
  await refused(env, noneInput + '.');
  await refused(env, await assertion(key), {client_id: OTHER_CLIENT});
});

test('RS256 is accepted as well as ES256', async () => {
  const env = await door();
  const iss = 'https://identity.anthropic.com/issuers/rsa-issuer', rsa = await signer('RS256', 'r1');
  serveIssuer(iss, [rsa]);
  assert.equal((await exchange(env, await assertion(rsa, {iss}))).status, 200);
});

test('keys follow their cache headers and a new kid is fetched again', async () => {
  const env = await door();
  const iss = 'https://identity.anthropic.com/issuers/rotating', first = await signer('ES256', 'r-1');
  serveIssuer(iss, [first], {cache: 'max-age=600'});
  const count = () => fetched.filter(url => url === iss + '/jwks').length;
  assert.equal((await exchange(env, await assertion(first, {iss}))).status, 200);
  const once = count();
  assert.equal((await exchange(env, await assertion(first, {iss}))).status, 200);
  assert.equal(count(), once, 'cached for the max-age');
  const second = await signer('ES256', 'r-2');
  serveIssuer(iss, [first, second], {cache: 'max-age=600'});
  assert.equal((await exchange(env, await assertion(second, {iss}))).status, 200, 'an unknown kid fetches the keys again');
  assert.equal(count(), once + 1);
  const fresh = 'https://identity.anthropic.com/issuers/no-store', third = await signer('ES256', 'n-1');
  serveIssuer(fresh, [third], {cache: 'no-store'});
  const fresher = () => fetched.filter(url => url === fresh + '/jwks').length;
  assert.equal((await exchange(env, await assertion(third, {iss: fresh}))).status, 200);
  assert.equal((await exchange(env, await assertion(third, {iss: fresh}))).status, 200);
  assert.equal(fresher(), 2, 'no-store is fetched every time');
});

test('every discovery fetch spends the hourly meter; a fresh memo spends nothing', async () => {
  const env = await door();
  const objects = env.BUDGET, DISCOVERY = Symbol('issuer-discovery');
  let takes = 0;
  env.BUDGET = {...objects, idFromName: name => name === 'oauth:issuer-discovery' ? DISCOVERY : objects.idFromName(name),
    get: id => id === DISCOVERY ? {fetch: async () => Response.json({allowed: takes++ < 1})} : objects.get(id)};
  const iss = 'https://identity.anthropic.com/issuers/no-store-discovery', key = await signer('ES256', 'nd-1');
  serveIssuer(iss, [key], {cache: 'no-store'});
  const discoveries = () => fetched.filter(url => url === iss + '/.well-known/openid-configuration').length;
  assert.equal((await exchange(env, await assertion(key, {iss}))).status, 200);
  assert.equal(discoveries(), 1);
  await refused(env, await assertion(key, {iss}));
  assert.equal(discoveries(), 1, 'a refused meter fetches no discovery document');
  assert.equal(takes, 2, 'the second fetch asked the meter');
  takes = 0;
  const known = 'https://identity.anthropic.com/issuers/fresh-memo', other = await signer('ES256', 'fm-1');
  serveIssuer(known, [other], {cache: 'max-age=600'});
  assert.equal((await exchange(env, await assertion(other, {iss: known}))).status, 200);
  assert.equal((await exchange(env, await assertion(other, {iss: known}))).status, 200, 'the memo serves the second');
  assert.equal(takes, 1, 'one fetch, one take');
  env.BUDGET = objects;
});

test('the issuer registers itself once, on its first valid assertion', async () => {
  const env = await door();
  const iss = 'https://identity.anthropic.com/issuers/registering', signing = await signer();
  serveIssuer(iss, [signing]);
  const record = async () => objectStore(env).get('ema-issuer:' + iss, 'json');
  await refused(env, await assertion(signing, {iss, aud: 'https://other.example'}));
  assert.equal(await record(), null, 'a refused assertion registers nothing');
  assert.equal((await exchange(env, await assertion(signing, {iss, email: 'first@example.com'}))).status, 200);
  assert.equal((await exchange(env, await assertion(signing, {iss, email: 'second@example.com'}))).status, 200);
  const kept = await record();
  assert.deepEqual(Object.keys(kept).sort(), ['firstSeen', 'issuer', 'lastSeen'], 'the issuer id, first seen and last seen');
  assert.equal(kept.issuer, iss);
  assert.doesNotMatch(JSON.stringify(kept), /@/, 'no email on the workspace record');
  assert.equal(kept.lastSeen, kept.firstSeen, 'a renewal within the day writes nothing');
  const realNow = Date.now;
  Date.now = () => realNow() + 86_460_000;
  try {
    assert.equal((await exchange(env, await assertion(signing, {iss, email: 'third@example.com'}))).status, 200);
    const later = await record();
    assert.equal(later.firstSeen, kept.firstSeen);
    assert.ok(later.lastSeen >= kept.firstSeen + 86_400, 'last seen moves once a day');
    assert.doesNotMatch(JSON.stringify(later), /@/);
  } finally { Date.now = realNow; }
});

test('the interactive flow is unchanged: no refresh-token grant comes from an assertion, and a 401 still starts sign-in', async () => {
  const env = await door();
  const answer = await exchange(env, await assertion(key), {scope: 'rapier:read offline_access'});
  assert.equal(answer.status, 200);
  assert.equal(answer.body.refresh_token, undefined);
  assert.deepEqual((await claimsOf(env, answer.body.access_token)).scopes, ['rapier:read'], 'offline_access is never granted here');
  const challenge = await handleMcp(new Request(ORIGIN + '/mcp', {method: 'POST', headers: {'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream', Authorization: 'Bearer nonsense'}, body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/list'})}), env);
  assert.equal(challenge.status, 401);
  assert.match(challenge.headers.get('WWW-Authenticate'), /resource_metadata="https:\/\/rapier\.example\/\.well-known\/oauth-protected-resource\/mcp"/);
});

test('the issuer allowance is the primary limit, from any address, before any fetch', async () => {
  const env = await door({MODEL_CALLS: rateLimitBinding(3)});
  const iss = 'https://identity.anthropic.com/issuers/flooding', flooding = await signer();
  serveIssuer(iss, [flooding]);
  for (let index = 1; index <= 3; index++) assert.equal((await exchange(env, await assertion(flooding, {iss}), {}, '203.0.113.' + index)).status, 200);
  const before = fetched.length;
  const busy = await exchange(env, await assertion(flooding, {iss}), {}, '203.0.113.4');
  assert.equal(busy.status, 429, 'the issuer\'s minute is spent, from any address');
  assert.equal(busy.headers.get('Retry-After'), '60');
  assert.equal(fetched.length, before, 'refused before the client, discovery or key fetch');
  assert.equal((await exchange(env, await assertion(key), {}, '203.0.113.4')).status, 200, 'another organization is admitted');
  const unbound = await door({ALLOW_UNMETERED_CREATE: 'false'});
  assert.equal((await exchange(unbound, await assertion(key))).status, 503, 'no allowance binding, no grant');
});

test('one address admits ten times the issuer allowance, then stops', async () => {
  const env = await door({MODEL_CALLS: rateLimitBinding(3)});
  let admitted = 0;
  for (let index = 0; index < 30; index++) {
    const answer = await exchange(env, await assertion(key, {iss: 'https://identity.anthropic.com/issuers/many-' + index}), {}, '198.51.100.1');
    if (answer.status !== 429) admitted++;
  }
  assert.equal(admitted, 30, 'one isolate, one address: ten keys in turn admit ten times the issuer allowance');
  assert.equal((await exchange(env, await assertion(key), {}, '198.51.100.1')).status, 429, 'the address\'s coarse guard');
  assert.equal((await exchange(env, await assertion(key), {}, '198.51.100.2')).status, 200, 'another address is admitted');
});

test('the person\'s record keeps the latest sub beside the issuer, and never finds anyone by it', async () => {
  const env = await door();
  const first = await claimsOf(env, (await exchange(env, await assertion(key, {sub: 'sub-a', email: 'kim@example.com'}))).body.access_token);
  const record = async () => objectStore(env).get('ema-person:' + first.ownerId, 'json');
  assert.deepEqual({issuer: (await record()).issuer, sub: (await record()).sub}, {issuer: ISSUER, sub: 'sub-a'});
  assert.equal((await record()).email, undefined, 'no email beside it');
  const again = await claimsOf(env, (await exchange(env, await assertion(key, {sub: 'sub-b', email: 'kim@example.com'}))).body.access_token);
  assert.equal(again.ownerId, first.ownerId);
  assert.equal((await record()).sub, 'sub-b', 'the latest sub');
});

test('the clock boundary: within skew before issue is accepted, past exp is refused at mint', async () => {
  const env = await door();
  assert.equal((await exchange(env, await assertion(key, {iat: now() + 50, nbf: now() + 50, exp: now() + 95}))).status, 200,
    'an issuer clock 50 s ahead');
  assert.equal((await exchange(env, await assertion(key, {iat: now() - 40, nbf: now() - 40, exp: now() + 5}))).status, 200,
    'five seconds of life left');
  await refused(env, await assertion(key, {iat: now() - 50, nbf: now() - 50, exp: now() - 5}));
});
