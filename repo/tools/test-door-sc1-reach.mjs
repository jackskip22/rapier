// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {stubRuntime, rpc, toolValue, SECRET} from './witnesses/_hosted-lib.mjs';
import {consistentGrants} from '../mcp/oauth.mjs';
import {oauthGrant} from './witnesses/_oauth-fixture.mjs';
import {mintAccessToken} from '../mcp/oauth-access.mjs';
import {base64url} from '../agent/door-identity.mjs';
import {handleMcp} from '../mcp/worker.mjs';

const SECRET_TEXT = 'Alice private paragraph 7f3e.';
const leaks = value => JSON.stringify(value).includes(SECRET_TEXT);
const as = grant => ({Authorization: grant.authorization});
const tool = (env, grant, name, args, headers = {}) => rpc(env, 'tools/call', {name, arguments: args}, {...(grant ? as(grant) : {}), ...headers});

async function alicesDocument() {
  const env = stubRuntime();
  const alice = await oauthGrant(env), bob = await oauthGrant(env);
  const open = await tool(env, alice, 'open', {filename: 'alice.md', text: SECRET_TEXT + '\n', operation_id: 'sc1-alice-open'});
  const value = toolValue(open.result);
  assert.equal(value.outcome, 'created', JSON.stringify(open));
  return {env, alice, bob, document: value.document, revision: value.revision};
}
const aliceText = async (env, alice, document) => toolValue((await tool(env, alice, 'read', {document})).result).text;

test('a second agent holding the document value reads nothing of it and cannot change it', async () => {
  const {env, alice, bob, document, revision} = await alicesDocument();
  const read = await tool(env, bob, 'read', {document});
  assert.equal(leaks(read), false, 'read leaked');
  const edit = await tool(env, bob, 'edit', {document, revision, changes: [{old: SECRET_TEXT, new: 'Bob was here.'}]});
  assert.equal(leaks(edit), false, 'edit leaked');
  const undo = await tool(env, bob, 'undo', {document});
  assert.equal(leaks(undo), false, 'undo leaked');
  const exported = await tool(env, bob, 'export', {document, format: 'markdown'});
  assert.equal(leaks(exported), false, 'export leaked');
  assert.equal(await aliceText(env, alice, document), SECRET_TEXT + '\n');
});

test('an anonymous caller holding a connected document value reaches a different, empty workspace', async () => {
  const {env, alice, document, revision} = await alicesDocument();
  const read = await tool(env, null, 'read', {document});
  assert.equal(leaks(read), false);
  const edit = await tool(env, null, 'edit', {document, revision, changes: [{old: SECRET_TEXT, new: 'Anonymous.'}]});
  assert.equal(leaks(edit), false);
  assert.equal(await aliceText(env, alice, document), SECRET_TEXT + '\n');
});

test('a page cursor replayed by another agent opens nothing of the first agent\'s document', async () => {
  const env = stubRuntime();
  const alice = await oauthGrant(env), bob = await oauthGrant(env);
  const long = Array.from({length: 400}, (_, i) => 'Line ' + i + ' ' + SECRET_TEXT).join('\n') + '\n';
  const open = toolValue((await tool(env, alice, 'open', {filename: 'long.md', text: long, operation_id: 'sc1-long'})).result);
  const first = toolValue((await tool(env, alice, 'read', {document: open.document, limit: 2000})).result);
  assert.ok(first.next_cursor, JSON.stringify(first).slice(0, 400));
  const replay = await tool(env, bob, 'read', {cursor: first.next_cursor});
  assert.equal(leaks(replay), false);
  assert.equal(leaks(await tool(env, alice, 'read', {cursor: first.next_cursor})), true);
});

test('a crafted document value finds nothing', async () => {
  const {env, bob} = await alicesDocument();
  for (const document of ['rpr_' + 'A'.repeat(43), 'rpr_' + base64url(crypto.getRandomValues(new Uint8Array(32))).slice(0, 43), '../rpr_x', 'rpr_' + 'A'.repeat(42) + '/']) {
    const read = await tool(env, bob, 'read', {document});
    const value = toolValue(read.result);
    assert.notEqual(value?.outcome, 'ok', document + ' ' + JSON.stringify(read).slice(0, 300));
    assert.equal(leaks(read), false);
  }
});

test('a revoked connection\'s token reads and writes nothing, and creates nothing', async () => {
  const {env, alice, document, revision} = await alicesDocument();
  const stale = alice.authorization;
  assert.equal((await alice.revoke()).status, 200);
  const headers = {Authorization: stale};
  const read = await rpc(env, 'tools/call', {name: 'read', arguments: {document}}, headers);
  assert.equal(leaks(read), false);
  assert.notEqual(read.__status, 200, JSON.stringify(read).slice(0, 300));
  const edit = await rpc(env, 'tools/call', {name: 'edit', arguments: {document, revision, changes: [{old: SECRET_TEXT, new: 'Revoked.'}]}}, headers);
  assert.notEqual(toolValue(edit.result)?.outcome, 'applied');
  const before = env.__instances.size;
  const create = await rpc(env, 'tools/call', {name: 'open', arguments: {filename: 'after.md', text: 'After revoke.\n', operation_id: 'sc1-after'}}, headers);
  assert.notEqual(toolValue(create.result)?.outcome, 'created', JSON.stringify(create).slice(0, 300));
  const stored = [...env.__instances.values()].slice(before).some(doc => doc.ctx.storage.kv.get('head'));
  assert.equal(stored, false, 'a revoked token created a workspace');
});

test('a forged signed token is refused: a changed body, a changed tag, another secret, another owner', async () => {
  const {env, alice, bob, document} = await alicesDocument();
  const reference = async grant => {
    const rows = await consistentGrants(env).OAUTH_KV.list({prefix: 'grant:' + grant.ownerId + ':'});
    return {ownerId: grant.ownerId, connectionId: grant.connectionId, grantId: rows.keys[0].name.split(':')[2], clientId: grant.clientId,
      audience: 'https://rapier.example/mcp', scopes: ['rapier:read', 'rapier:write']};
  };
  const aliceRef = await reference(alice), bobRef = await reference(bob);
  const token = await mintAccessToken(SECRET, aliceRef);
  const genuine = await rpc(env, 'tools/call', {name: 'read', arguments: {document}}, {Authorization: 'Bearer ' + token});
  assert.equal(leaks(genuine), true, 'the genuine signed token reads');
  const [prefix, body, mac] = token.split('.');
  const bobToken = await mintAccessToken(SECRET, bobRef);
  const bobBody = JSON.parse(Buffer.from(bobToken.split('.')[1], 'base64url'));
  const swapped = base64url(new TextEncoder().encode(JSON.stringify({...bobBody, o: aliceRef.ownerId})));
  const flip = mac.slice(0, -2) + (mac.at(-2) === 'A' ? 'B' : 'A') + mac.at(-1);
  const other = await mintAccessToken(Buffer.alloc(32, 0x42).toString('base64'), aliceRef);
  const mixed = await mintAccessToken(SECRET, {...bobRef, ownerId: aliceRef.ownerId});
  for (const forged of [prefix + '.' + swapped + '.' + mac, prefix + '.' + body + '.' + flip, other, prefix + '.' + body + '.' + mac + 'x', mixed]) {
    const read = await rpc(env, 'tools/call', {name: 'read', arguments: {document}}, {Authorization: 'Bearer ' + forged});
    assert.equal(leaks(read), false, forged.slice(0, 60));
    assert.notEqual(toolValue(read.result)?.outcome, 'ok');
  }
});

test('a token for one door is refused at the other', async () => {
  const env = stubRuntime();
  const alice = await oauthGrant(env, {resource: 'https://rapier.example/muse'});
  const list = await rpc(env, 'tools/list', {}, as(alice));
  assert.equal(list.__status, 401, 'a /muse token opened /mcp');
});

test('a document link handed to another connection opens nothing', async () => {
  const {env, alice, bob, document} = await alicesDocument();
  const url = toolValue((await tool(env, alice, 'read', {document})).result).editor_url
    || toolValue((await tool(env, alice, 'open', {document})).result).editor_url;
  assert.match(url, /\/d\/w[su]_/);
  const opened = await tool(env, bob, 'open', {url});
  assert.equal(leaks(opened), false);
  assert.notEqual(toolValue(opened.result)?.outcome, 'ok');
  assert.equal(toolValue((await tool(env, alice, 'open', {url})).result)?.document !== undefined, true, 'the owner reopens by link');
});

test('a forged browser origin is refused before any tool runs', async () => {
  const {env, alice, document} = await alicesDocument();
  const read = await tool(env, alice, 'read', {document}, {Origin: 'https://evil.example'});
  assert.equal(read.__status, 403);
  assert.equal(leaks(read), false);
  const lookalike = await tool(env, alice, 'read', {document}, {Origin: 'https://rapier.example.evil.example'});
  assert.equal(lookalike.__status, 403);
});

test('an export link is its own grant, exactly: a changed tag or address finds nothing, and revocation closes it', async () => {
  const {env, alice, bob, document} = await alicesDocument();
  const exported = toolValue((await tool(env, alice, 'export', {document, format: 'markdown'})).result);
  const link = exported.downloadUrl;
  assert.match(link, /\/export\/rpexp_u?[a-f0-9]{64}\./);
  const get = (url, headers = {}) => handleMcp(new Request(url, {headers}), env);
  const genuine = await get(link);
  assert.equal(genuine.status, 200);
  assert.equal(await genuine.text(), SECRET_TEXT + '\n');
  const [base, mac] = link.split('.').slice(-2);
  const flip = mac.slice(0, 10) + (mac[10] === 'A' ? 'B' : 'A') + mac.slice(11);
  const otherAddress = link.replace(/rpexp_u?[a-f0-9]{64}/, 'rpexp_' + 'a'.repeat(64));
  for (const url of [link.slice(0, -mac.length) + flip, otherAddress, link + '?x=1', link.replace(/\.[^.]+$/, '.export_' + 'a'.repeat(32))]) {
    const response = await get(url, as(bob));
    assert.notEqual(response.status, 200, url);
    assert.equal((await response.text()).includes(SECRET_TEXT), false);
  }
  assert.equal(base.length > 0, true);
  assert.equal((await alice.revoke()).status, 200);
  const after = await get(link);
  assert.notEqual(after.status, 200, 'a revoked connection\'s link still downloads');
  assert.equal((await after.text()).includes(SECRET_TEXT), false);
});

test('a signed token whose grant was revoked (the deferred check) reads, writes and creates nothing', async () => {
  const {env, alice, document, revision} = await alicesDocument();
  const rows = await consistentGrants(env).OAUTH_KV.list({prefix: 'grant:' + alice.ownerId + ':'});
  const signed = 'Bearer ' + await mintAccessToken(SECRET, {ownerId: alice.ownerId, connectionId: alice.connectionId, grantId: rows.keys[0].name.split(':')[2],
    clientId: alice.clientId, audience: 'https://rapier.example/mcp', scopes: ['rapier:read', 'rapier:write']});
  assert.equal(leaks(await rpc(env, 'tools/call', {name: 'read', arguments: {document}}, {Authorization: signed})), true);
  assert.equal((await alice.revoke()).status, 200);
  const headers = {Authorization: signed};
  const read = await rpc(env, 'tools/call', {name: 'read', arguments: {document}}, headers);
  assert.equal(leaks(read), false);
  const edit = await rpc(env, 'tools/call', {name: 'edit', arguments: {document, revision, changes: [{old: SECRET_TEXT, new: 'Revoked.'}]}}, headers);
  assert.notEqual(toolValue(edit.result)?.outcome, 'applied');
  const before = env.__instances.size;
  const create = await rpc(env, 'tools/call', {name: 'open', arguments: {filename: 'after.md', text: 'After.\n', operation_id: 'sc1-signed-after'}}, headers);
  assert.notEqual(toolValue(create.result)?.outcome, 'created', JSON.stringify(create).slice(0, 300));
  assert.equal([...env.__instances.values()].slice(before).some(doc => doc.ctx.storage.kv.get('head')), false);
  assert.equal((await rpc(env, 'tools/list', {}, headers)).__status, 401);
  const exported = await rpc(env, 'tools/call', {name: 'export', arguments: {document, format: 'markdown'}}, headers);
  assert.equal(leaks(exported), false);
  assert.equal(await aliceText(env, alice, document).catch(() => null) !== 'Revoked.\n', true);
});
