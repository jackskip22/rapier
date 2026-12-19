// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {stubRuntime, rpc, toolValue, browserOwnerHeaders, SECRET} from './witnesses/_hosted-lib.mjs';
import {oauthGrant} from './witnesses/_oauth-fixture.mjs';
import {consistentGrants} from '../mcp/oauth.mjs';
import {handleMcp} from '../mcp/worker.mjs';
import {editorSecretKeyMaterial} from '../mcp/editor-keys.mjs';
import {base64url} from '../agent/door-identity.mjs';

async function ownerCookie(ownerId, secret = SECRET) {
  const body = `ro1.${ownerId}.${Date.now()}`;
  const key = await crypto.subtle.importKey('raw', editorSecretKeyMaterial(secret, 'rapier-anonymous-owner-v1\0'), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  return '__Host-rapier-owner=' + body + '.' + base64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))));
}
const post = (env, path, body, headers) => handleMcp(new Request(env.OAUTH_ORIGIN + path, {method: 'POST',
  headers: {'Content-Type': 'application/x-www-form-urlencoded', ...headers}, body}), env);

async function aliceWithGrant() {
  const env = stubRuntime();
  const browser = await browserOwnerHeaders(env);
  const ownerId = /__Host-rapier-owner=ro1\.(owner_[A-Za-z0-9_-]{43})\./.exec(browser.Cookie)[1];
  const ids = async () => (await consistentGrants(env).OAUTH_KV.list({prefix: 'grant:' + ownerId + ':'})).keys.map(row => row.name.split(':')[2]);
  const before = await ids();
  const grant = await oauthGrant(env, {ownerId});
  const grantId = (await ids()).find(id => !before.includes(id));
  const works = async () => (await rpc(env, 'tools/list', {}, {Authorization: grant.authorization})).__status === 200;
  assert.equal(await works(), true);
  return {env, browser, ownerId, grant, grantId, works};
}

test('another site cannot post Disconnect or consent with the person\'s cookie', async () => {
  const {env, browser, grantId, works} = await aliceWithGrant();
  for (const origin of ['https://evil.example', 'null', undefined]) {
    const headers = {Cookie: browser.Cookie, ...(origin ? {Origin: origin} : {})};
    assert.equal((await post(env, '/oauth/disconnect', 'grant=' + grantId, headers)).status, 403, String(origin));
    assert.equal((await post(env, '/authorize', 'handle=x&decision=allow', headers)).status, 403, String(origin));
  }
  assert.equal(await works(), true);
});

test('another person\'s browser cannot revoke a grant it does not own; the owner can', async () => {
  const {env, browser, grantId, works} = await aliceWithGrant();
  const bob = await ownerCookie('owner_' + 'B'.repeat(43));
  const same = {Origin: env.OAUTH_ORIGIN};
  const response = await post(env, '/oauth/disconnect', 'grant=' + grantId, {...same, Cookie: bob});
  assert.ok(response.status < 500);
  assert.equal(await works(), true, 'Bob revoked Alice\'s grant');
  const listed = await (await handleMcp(new Request(env.OAUTH_ORIGIN + '/oauth/disconnect', {headers: {Cookie: bob}}), env)).text();
  assert.equal(listed.includes(grantId), false, 'Bob sees Alice\'s connection');
  assert.equal((await post(env, '/oauth/disconnect', 'grant=' + grantId, {...same, Cookie: browser.Cookie})).status, 200);
  assert.equal(await works(), false);
});

test('a forged or foreign-secret owner cookie opens no connections page', async () => {
  const {env, ownerId} = await aliceWithGrant();
  const forged = (await ownerCookie(ownerId)).slice(0, -3) + 'AAA';
  const foreign = await ownerCookie(ownerId, Buffer.alloc(32, 0x42).toString('base64'));
  const doubled = (await ownerCookie(ownerId)) + '; ' + (await ownerCookie('owner_' + 'C'.repeat(43)));
  for (const cookie of [forged, foreign, doubled]) {
    const page = await handleMcp(new Request(env.OAUTH_ORIGIN + '/oauth/disconnect', {headers: {Cookie: cookie}}), env);
    assert.equal(page.status, 401, cookie.slice(0, 50));
  }
});

test('the browser forms cannot be framed by another page', async () => {
  const {env, browser} = await aliceWithGrant();
  const page = await handleMcp(new Request(env.OAUTH_ORIGIN + '/oauth/disconnect', {headers: {Cookie: browser.Cookie}}), env);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/);
  assert.equal(page.headers.get('X-Frame-Options'), 'DENY');
});

test('a browser owner cookie is never an agent credential at /mcp', async () => {
  const {env, browser} = await aliceWithGrant();
  const list = await rpc(env, 'tools/call', {name: 'open', arguments: {filename: 'x.md', text: 'x\n'}}, {Cookie: browser.Cookie});
  const value = toolValue(list.result);
  if (value?.document) {
    const owner = (await oauthGrant(env, {ownerId: /ro1\.(owner_[^.]+)\./.exec(browser.Cookie)[1]})).authorization;
    const byName = await rpc(env, 'tools/call', {name: 'open', arguments: {name: 'x.md'}}, {Authorization: owner});
    assert.notEqual(toolValue(byName.result)?.document, value.document, 'the cookie made the anonymous create the owner\'s');
  }
});
