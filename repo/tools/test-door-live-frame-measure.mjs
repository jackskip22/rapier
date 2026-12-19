// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {jsonBytes, LiveSessions} from '../mcp/live-session.mjs';

const encoded = value => new TextEncoder().encode(JSON.stringify(value)).byteLength;

test('plaintext JSON frame measurement matches native serialization at byte boundaries', () => {
  const sparse = Array(4);
  sparse[1] = null;
  sparse[3] = '😀';
  const cases = [
    null, true, false, 0, -0, 3.14, NaN, Infinity,
    '', '"\\\r\n\t\b\f\u0000', 'éअ😀', '\ud800', '\udc00', '\ud800x',
    [], [undefined, 'é', null], sparse, {},
    {ignored: undefined, nested: {alsoIgnored: undefined}, source: '\ufeffa\r\nb\n'},
    {type: 'replay', records: Array.from({length: 4096}, (_, i) => ({
      gen: i + 1, splices: [{at: i, remove: 0, insert: i % 2 ? '😀' : '\r\n'}],
      undoes: i % 2 ? [i] : [], act: {id: 'act_' + i},
    }))},
  ];
  for (const value of cases) {
    const actual = encoded(value);
    assert.equal(jsonBytes(value), actual, 'full count: ' + typeof value);
    for (const limit of [0, 1, Math.max(0, actual - 1), actual, actual + 1]) {
      assert.equal(jsonBytes(value, limit) > limit, actual > limit,
        'gate at ' + limit + ' for ' + typeof value);
    }
  }
});

test('an oversize replay array stops before accessing later entries', () => {
  const records = Array(8192).fill(null);
  records[0] = 'x'.repeat(128);
  Object.defineProperty(records, 4096, {
    get() { throw Error('eager_replay_materialization'); },
    enumerable: true,
  });
  assert.ok(jsonBytes({type: 'replay', records}, 64) > 64);
});

test('an oversize object stops before reading later values', () => {
  const payload = {first: 'x'.repeat(128)};
  Object.defineProperty(payload, 'last', {
    get() { throw Error('eager_object_materialization'); },
    enumerable: true,
  });
  assert.ok(jsonBytes(payload, 64) > 64);
});

test('the actual socket sender retains exact JSON and record ordering', () => {
  const owner = {env: {}, ctx: {}};
  const live = new LiveSessions(owner);
  const socket = {
    sent: [], closed: [],
    send(raw) {this.sent.push(raw);},
    close(code, reason) {this.closed.push([code, reason]);},
  };
  const payload = {type: 'replay', records: Array.from({length: 257}, (_, i) =>
    ({type: 'edit', gen: i + 1, splices: [{at: i, remove: 0, insert: i % 2 ? 'é' : '\r\n'}],
      act: {id: 'a' + i, sourceTransactionId: null}}))};
  assert.equal(live.send(socket, payload), true);
  assert.deepEqual(socket.sent, [JSON.stringify(payload)]);
  assert.deepEqual(socket.closed, []);
});
