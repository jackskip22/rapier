// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {LiveSessions} from '../mcp/live-session.mjs';
import {mintEditorKey, EDITOR_KEY_LIFETIME_MS} from '../mcp/editor-keys.mjs';
import {sha256} from '../kit/ledger/hash.mjs';

const SECRET = Buffer.alloc(32, 0x41).toString('base64');
const headFor = (documentId, capabilityHash, extra = {}) => ({documentId, capabilityHash, expiresAt: Date.now() + 3600000,
  liveStopped: false, agentAccess: true, ...extra});
function sessions(current = true) {
  const owner = {env: {EDITOR_KEY_SECRET: SECRET, ACCESS_PROFILE: false}, ctx: {storage: {kv: {get: () => null, put() {}}, transactionSync: f => f()}},
    grantCurrent: async () => current};
  return new LiveSessions(owner);
}
const join = (live, head, key) => live.admit(head, key, live.binding.bind(live), undefined);
const stop = (live, head, key) => live.admit(head, key, live.stopBinding.bind(live), undefined);

test('a join key opens only its own document, at its own capability', async () => {
  const live = sessions(), a = headFor('doc_a', 'a'.repeat(64)), b = headFor('doc_b', 'b'.repeat(64));
  const {key} = await live.grant(a, {});
  assert.equal((await join(live, a, key)).ok, true);
  assert.equal((await join(live, b, key)).ok, false, 'another document');
  assert.equal((await join(live, {...a, capabilityHash: 'c'.repeat(64)}, key)).ok, false, 'after rotation');
  assert.equal((await join(live, {...b, capabilityHash: a.capabilityHash}, key)).ok, false, 'same capability, other document');
});

test('a join key cannot stop sharing, and a stop key cannot join', async () => {
  const live = sessions(), a = headFor('doc_a', 'a'.repeat(64));
  const {key, stopKey} = await live.grant(a, {});
  assert.equal((await stop(live, a, key)).ok, false);
  assert.equal((await join(live, a, stopKey)).ok, false);
  assert.equal((await stop(live, a, stopKey)).ok, true);
});

test('a key past its life, from the future, or with a changed time or tag is refused', async () => {
  const live = sessions(), a = headFor('doc_a', 'a'.repeat(64));
  const binding = live.binding(a);
  const old = await mintEditorKey(SECRET, Date.now() - EDITOR_KEY_LIFETIME_MS - 1000, binding);
  const future = await mintEditorKey(SECRET, Date.now() + 120000, binding);
  const good = await mintEditorKey(SECRET, Date.now(), binding);
  const parts = good.split('.');
  const retimed = [parts[0], parts[1], String(Number(parts[2]) + 1), parts[3]].join('.');
  const other = await mintEditorKey(Buffer.alloc(32, 0x42).toString('base64'), Date.now(), binding);
  for (const key of [old, future, retimed, other, good + 'x', '', null]) assert.equal((await join(live, a, key)).ok, false, String(key).slice(0, 30));
  assert.equal((await join(live, a, good)).ok, true);
});

test('a connection\'s key stops working when its grant is revoked, and needs write scope to be minted', async () => {
  const grant = {ownerId: 'owner_x', connectionId: 'connection_x', grantId: 'g', clientId: 'c', audience: 'https://rapier.example/mcp', scopes: ['rapier:read', 'rapier:write']};
  const a = headFor('doc_a', 'a'.repeat(64));
  const live = sessions(true);
  const {key} = await live.grant(a, {oauthGrant: grant, connectionKey: sha256('connection_x')});
  assert.equal((await join(live, a, key)).ok, true);
  live.owner.grantCurrent = async () => false;
  assert.equal((await join(live, a, key)).ok, false, 'revoked grant');
  live.owner.grantCurrent = async () => true;
  assert.equal((await join(live, {...a, liveGrants: {}}, key)).ok, false, 'row removed');
  assert.equal(await live.grant(headFor('doc_c', 'c'.repeat(64)), {oauthGrant: {...grant, scopes: ['rapier:read']}, connectionKey: 'k'}), null, 'read-only grant mints no key');
});

test('an open socket from before a rotation or a stop is no longer valid', async () => {
  const live = sessions(), a = headFor('doc_a', 'a'.repeat(64));
  const socket = {deserializeAttachment: () => ({capabilityHash: a.capabilityHash, root: sha256(SECRET), expiresAt: Date.now() + 1000, client: 'peer_x', helloBy: 0})};
  live.attachment = s => s.deserializeAttachment();
  assert.ok(live.valid(socket, a));
  assert.equal(live.valid(socket, {...a, capabilityHash: 'c'.repeat(64)}), null);
  assert.equal(live.valid(socket, {...a, liveStopped: true}), null);
  assert.equal(live.valid(socket, {...a, agentAccess: false}), null);
});
