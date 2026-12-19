// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {LiveSessions, LIVE_SOCKET_LIMITS} from '../mcp/live-session.mjs';

const head = () => ({expiresAt: Date.now() + 120000, liveStopped: false, agentAccess: true});
const req = key => new Request('https://rapier.internal/live', {headers: {'X-Rapier-Live-Key': key}});
function fixture(connected, valid = true) {
  const owner = {
    ctx: {storage: {kv: {get: () => head()}}},
    env: {ACCESS_PROFILE: false},
  };
  const live = new LiveSessions(owner);
  live.sockets = () => Array.from({length: connected}, () => ({readyState: 1}));
  live.expire = () => {};
  live.admit = async () => valid ? {ok: true, issuedAt: Date.now()} : {ok: false};
  return live;
}

test('an authorized 33rd plaintext socket is refused before allocation', async () => {
  const live = fixture(LIVE_SOCKET_LIMITS.peers);
  const response = await live.upgrade(req('valid-key'));
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('Retry-After'), '60');
  assert.equal(live.joinWindow.count, 0);
});

test('authentication refusal is not replaced with a capacity disclosure', async () => {
  const live = fixture(LIVE_SOCKET_LIMITS.peers, false);
  assert.equal((await live.upgrade(req('wrong-key'))).status, 403);
  assert.equal(live.joinWindow.count, 0);
});

test('per-document reconnect allowance rolls over in memory only', () => {
  const live = fixture(0);
  const at = 100000;
  for (let i = 0; i < LIVE_SOCKET_LIMITS.joinsPerMinute; i++)
    assert.equal(live.joinAdmission(at + i), null);
  assert.equal(live.joinAdmission(at + 100), 'session_busy');
  assert.equal(live.joinWindow.count, LIVE_SOCKET_LIMITS.joinsPerMinute);
  assert.equal(live.joinAdmission(at + 60000), null);
  assert.equal(live.joinWindow.count, 1);
});

test('a full socket set refuses without spending a join token', () => {
  const live = fixture(0), at = 120000;
  assert.equal(live.joinAdmission(at), null);
  live.sockets = () => Array.from({length: LIVE_SOCKET_LIMITS.peers}, () => ({readyState: 1}));
  assert.equal(live.joinAdmission(at + 1), 'session_full');
  assert.equal(live.joinWindow.count, 1);
});
