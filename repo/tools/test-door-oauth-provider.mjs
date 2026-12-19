// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash, randomBytes} from 'node:crypto';
import {stubRuntime, rpc, realBudgetBinding} from './witnesses/_hosted-lib.mjs';
import {oauthGrant, providerStorage} from './witnesses/_oauth-fixture.mjs';
import {cimdRedirectBoundary} from './witnesses/_oauth-cimd.mjs';

const PROVIDER = new URL('../mcp/node_modules/@cloudflare/workers-oauth-provider/dist/oauth-provider.js', import.meta.url);
const hex = token => createHash('sha256').update(token).digest('hex');

async function tokenKey(token) {
  const source = await readFile(PROVIDER, 'utf8');
  const bytes = /const WRAPPING_KEY_HMAC_KEY = new Uint8Array\(\[([\d,\s]+)\]\)/.exec(source)[1].split(',').map(Number);
  const hmac = await crypto.subtle.importKey('raw', new Uint8Array(bytes), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  return crypto.subtle.importKey('raw', await crypto.subtle.sign('HMAC', hmac, new TextEncoder().encode(token)), {name: 'AES-KW'}, false, ['wrapKey', 'unwrapKey']);
}
const unwrap = async (token, wrapped) => crypto.subtle.unwrapKey('raw', Buffer.from(wrapped, 'base64'), await tokenKey(token),
  {name: 'AES-KW'}, {name: 'AES-GCM'}, true, ['encrypt', 'decrypt']);
const wrap = async (token, key) => Buffer.from(await crypto.subtle.wrapKey('raw', key, await tokenKey(token), {name: 'AES-KW'})).toString('base64');

function gatedObjects(gate) {
  const real = realBudgetBinding();
  return {idFromName: real.idFromName, get(id) {
    const object = real.get(id);
    return new Proxy(object, {get: (target, name) => name !== 'fetch' ? (typeof target[name] === 'function' ? target[name].bind(target) : target[name])
      : async request => {
        const body = await request.clone().json().catch(() => null);
        await gate.before?.(body);
        const response = await target.fetch(request);
        await gate.after?.(body);
        return response;
      }});
  }};
}

async function connected(overrides = {}) {
  const env = stubRuntime(overrides);
  const grant = await oauthGrant(env);
  const kv = {get: (...a) => providerStorage(env).OAUTH_KV.get(...a), put: (...a) => providerStorage(env).OAUTH_KV.put(...a),
    list: (...a) => providerStorage(env).OAUTH_KV.list(...a)};
  const grantKey = (await kv.list({prefix: 'grant:' + grant.ownerId + ':'})).keys[0].name;
  const works = async () => (await rpc(env, 'tools/list', {}, {Authorization: grant.authorization})).__status === 200;
  assert.equal(await works(), true);
  return {env, grant, kv, grantKey, grantId: grantKey.split(':')[2], works};
}

async function asIssuedBeforeKeys({grant, kv, grantKey, grantId}) {
  const record = await kv.get(grantKey, {type: 'json'});
  const key = await unwrap(grant.tokens.refresh_token, record.refreshTokenWrappedKey);
  const legacy = () => `${grant.ownerId}:${grantId}:${randomBytes(24).toString('base64url')}`;
  const current = legacy(), previous = legacy();
  delete record.refreshTokenIntegrityKey;
  Object.assign(record, {refreshTokenId: hex(current), refreshTokenWrappedKey: await wrap(current, key),
    previousRefreshTokenId: hex(previous), previousRefreshTokenWrappedKey: await wrap(previous, key)});
  await kv.put(grantKey, JSON.stringify(record), {expiration: record.expiresAt});
  return {current, previous, forged: legacy()};
}

test('a refresh token issued before integrity keys is refused and revokes nothing', async () => {
  const c = await connected();
  const old = await asIssuedBeforeKeys(c);
  for (const token of [old.current, old.previous, old.forged]) {
    const refreshed = await c.grant.refresh(token);
    assert.equal(refreshed.status, 400, JSON.stringify(refreshed.result));
    assert.equal(refreshed.result.error, 'invalid_grant');
    assert.equal((await c.grant.revoke(token)).status, 200);
  }
  assert.notEqual(await c.kv.get(c.grantKey), null, 'an old-shape token leaves the grant standing');
  assert.equal(await c.works(), true, 'and the connection keeps working until its access token ends');
});

test('a forged keyed token cannot revoke a family; a genuine reuse does', async () => {
  const c = await connected();
  const used = c.grant.tokens.refresh_token;
  assert.equal((await c.grant.refresh()).status, 200);
  const [body] = used.split('~');
  for (const forged of [body + '~' + 'A'.repeat(43), used.replace(/~.*/, '~') + randomBytes(32).toString('base64url'),
    `${c.grant.ownerId}.${c.grantId}.${randomBytes(24).toString('base64url')}~${'B'.repeat(43)}`]) {
    const refused = await c.grant.refresh(forged);
    assert.equal(refused.status, 400);
    assert.equal(refused.result.error, 'invalid_grant');
    assert.equal((await c.grant.revoke(forged)).status, 200);
    assert.notEqual(await c.kv.get(c.grantKey), null, 'a forged token revokes nothing');
  }
  assert.equal((await c.grant.refresh()).status, 200, 'the current token still refreshes');
  assert.equal((await c.grant.refresh(used)).status, 400);
  assert.equal(await c.kv.get(c.grantKey), null, 'a genuine used token revokes the family');
});

function swapBarrier(count) {
  const gate = {swaps: 0, waiting: []};
  gate.before = async body => {
    if (body?.op !== 'swap') return;
    gate.swaps++;
    if (gate.swaps >= count) return gate.waiting.splice(0).forEach(release => release());
    await new Promise(release => { gate.waiting.push(release); setTimeout(release, 1000); });
  };
  return gate;
}

async function race(tokenOf) {
  const gate = swapBarrier(2);
  const c = await connected({BUDGET: gatedObjects(gate)});
  const token = await tokenOf(c);
  const results = await Promise.all([c.grant.refresh(token), c.grant.refresh(token)]);
  assert.equal(gate.swaps, 2, 'both requests read the grant before either committed');
  const won = results.filter(result => result.status === 200), lost = results.filter(result => result.status !== 200);
  assert.equal(won.length, 1, 'exactly one refresh wins');
  assert.equal(lost[0].status, 400);
  assert.equal(lost[0].result.error, 'invalid_grant');
  assert.equal(await c.kv.get(c.grantKey), null, 'the race is a reuse: the family is revoked');
  assert.equal((await c.grant.refresh(won[0].result.refresh_token)).status, 400, 'the winner\'s token dies with the family');
}

test('two concurrent refreshes of one keyed token: one wins, the family is revoked', () => race(c => c.grant.tokens.refresh_token));


test('a refresh racing a revocation never writes the grant back', async () => {
  let deleted, released;
  const deletedGrant = new Promise(resolve => { deleted = resolve; });
  const gate = {
    before: async body => { if (body?.op === 'swap') { released = true; await deletedGrant; } },
    after: async body => { if (body?.op === 'delete' && body.key.startsWith('grant:')) deleted(); },
  };
  const c = await connected({BUDGET: gatedObjects(gate)});
  const token = c.grant.tokens.refresh_token;
  const refreshing = c.grant.refresh(token);
  for (const start = Date.now(); !released; await new Promise(resolve => setTimeout(resolve, 1)))
    assert.ok(Date.now() - start < 2000, 'the refresh commits its grant through the store\'s swap');
  assert.equal((await c.grant.revoke(token)).status, 200);
  const refreshed = await refreshing;
  assert.equal(refreshed.status, 400);
  assert.equal(refreshed.result.error, 'invalid_grant');
  assert.equal(await c.kv.get(c.grantKey), null, 'the revoked grant stays revoked');
  assert.equal(await c.works(), false, 'the connection stays disconnected');
});

async function expiringGrant(c) {
  const record = await c.kv.get(c.grantKey, {type: 'json'}), now = Math.floor(Date.now() / 1000);
  record.expiresAt = now + 3600;
  await c.kv.put(c.grantKey, JSON.stringify(record), {expiration: now + 90 * 86400});
}
function lateSwap() {
  const real = Date.now;
  return {before: async body => { if (body?.op === 'swap') Date.now = () => real() + 2 * 3600 * 1000; },
    after: async body => { if (body?.op === 'swap') Date.now = real; }};
}

test('a grant held by the objects past its own expiry at commit is not rotated', async () => {
  const c = await connected({BUDGET: gatedObjects(lateSwap())});
  await expiringGrant(c);
  const refreshed = await c.grant.refresh();
  assert.equal(refreshed.status, 400, JSON.stringify(refreshed.result));
  assert.equal(await c.kv.get(c.grantKey), null);
});

test('CIMD refuses a redirect before a private target', async () => {
  const observed = await cimdRedirectBoundary();
  assert.equal(observed.redirectMode, 'manual');
  assert.equal(observed.privateHits, 0);
});
