// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {RapierLiveRelay, PRIVATE_LIVE_SOCKET_LIMITS} from '../mcp/live-relay.mjs';
import {sha256} from '../kit/ledger/hash.mjs';

const key = 'A'.repeat(43);
const head = () => ({
  version: 1, id: 'a'.repeat(32), accessHash: sha256(key),
  ownerHash: sha256('B'.repeat(43)), transcript: '0'.repeat(64),
  gen: 0, bytes: 200, stopped: false, initial: {},
});
const sockets = amount => Array.from({length: amount}, () => ({readyState: 1}));
function relay(open = []) {
  return new RapierLiveRelay({
    getWebSockets: () => open,
    storage: {kv: {get: name => name === 'private:head' ? head() : null}},
  }, {});
}
const request = secret => new Request('https://rapier.internal/socket', {
  headers: {Upgrade: 'websocket', 'X-Rapier-Live-Key': secret},
});

test('an admitted private client cannot fill a document with unlimited live sockets', async () => {
  const object = relay(sockets(PRIVATE_LIVE_SOCKET_LIMITS.peers));
  const response = await object.fetch(request(key));
  assert.equal(response.status, 429);
  assert.deepEqual(await response.json(), {reason: 'session_full'});
  assert.equal(object.joinWindow.count, 0, 'a capacity refusal must not spend join tokens');
});

test('saturation never reveals a session to a caller with the wrong key', async () => {
  const object = relay(sockets(PRIVATE_LIVE_SOCKET_LIMITS.peers));
  const response = await object.fetch(request('C'.repeat(43)));
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), {reason: 'session_denied'});
});

test('one document limits reconnect storms without a persistent write per attempt', async () => {
  const object = relay();
  const at = 120000;
  for (let i = 0; i < PRIVATE_LIVE_SOCKET_LIMITS.joinsPerMinute; i++)
    assert.equal(object.joinAdmission(at + i), null);
  assert.equal(object.joinAdmission(at + 100), 'session_busy');
  assert.equal(object.joinWindow.count, PRIVATE_LIVE_SOCKET_LIMITS.joinsPerMinute);
  assert.equal(object.joinAdmission(at + 60000), null);
  assert.equal(object.joinWindow.count, 1);
  assert.equal(object.joinAdmission(at - 1), null, 'a reversed clock renews the allowance conservatively');
});

test('existing sockets are counted before any new session allocation', () => {
  const active = sockets(PRIVATE_LIVE_SOCKET_LIMITS.peers - 1);
  const object = relay(active);
  assert.equal(object.joinAdmission(100000), null);
  active.push({readyState: 1});
  assert.equal(object.joinAdmission(100001), 'session_full');
  assert.equal(object.joinWindow.count, 1);
});
