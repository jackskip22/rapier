// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {LiveSessions, LIVE_LIMITS, jsonBytes} from '../mcp/live-session.mjs';
import {sha256} from '../kit/ledger/hash.mjs';

function fixture(entries) {
  const client = 'peer_' + 'a'.repeat(32), token = 'b'.repeat(43);
  let indexedReads = 0, presenceNotices = 0;
  const log = new Proxy(entries, {get(target, key, receiver) {
    if (typeof key === 'string' && /^(0|[1-9][0-9]*)$/.test(key)) indexedReads++;
    return Reflect.get(target, key, receiver);
  }});
  const base = 90;
  const doc = {base, gen: base + entries.length, log, seen: {}};
  const state = {documentId: 'local_doc', filename: 'test.md', docKind: 'markdown',
    text: '\ufefffirst\r\nline', live: {sessions: [{
      client, tokenHash: sha256(token), author: {id: client, name: 'Person', kind: 'human'},
    }]}};
  const owner = {ctx: {getWebSockets: () => []}, env: {}};
  const live = new LiveSessions(owner);
  live.document = () => doc;
  live.presences = () => [];
  live.broadcastPresence = () => {presenceNotices++;};
  const socket = {
    wire: [], closes: [], stored: null,
    serializeAttachment(value) {this.stored = structuredClone(value);},
    send(raw) {this.wire.push(raw);},
    close(code, reason) {this.closes.push({code, reason});},
  };
  const attached = {client: null, sentGen: -1};
  const message = {type: 'hello', client, token, gen: base};
  return {live, doc, state, socket, attached, message, reads: () => indexedReads,
    presence: () => presenceNotices};
}
function entries(count, insert) {
  return Array.from({length: count}, (_, i) => {
    const gen = 91 + i;
    return {gen, record: {type: 'edit', gen, client: 'peer_source', seq: gen,
      splices: [{at: i, remove: 0, insert: insert(i)}], undoes: i % 2 ? [gen - 1] : [],
      act: {id: 'act_' + gen, sourceTransactionId: null}}};
  });
}
function legacyBatches(rows) {
  const batches = [[]]; let size = 0;
  for (const {record} of rows) {
    const bytes = jsonBytes(record);
    if (size && size + bytes > LIVE_LIMITS.replayBytes) {batches.push([]); size = 0;}
    batches.at(-1).push(record); size += bytes;
  }
  return batches;
}

test('a reconnect streams the same exact ordered replay frames and ready marker', async () => {
  const history = entries(160, i => i % 2 ? '😀'.repeat(4096) : '\r\n'.repeat(8192));
  const f = fixture(history);
  f.socket.send = raw => {
    if (JSON.parse(raw).type === 'hello')
      assert.equal(f.reads(), 0, 'no missed record should be visited before the hello frame is accepted');
    f.socket.wire.push(raw);
  };
  await f.live.hello(f.socket, f.message, f.state, {}, f.attached);
  const batches = legacyBatches(history);
  assert.ok(batches.length > 1, 'exercise multiple bounded replay frames');
  const wire = f.socket.wire.map(JSON.parse);
  assert.equal(wire[0].type, 'hello');
  assert.equal(wire[0].replaying, true);
  assert.deepEqual(wire[0].records, []);
  assert.equal(wire.at(-1).type, 'ready');
  assert.equal(wire.at(-1).gen, f.doc.gen);
  assert.deepEqual(f.socket.wire.slice(1, -1), batches.map(records =>
    JSON.stringify({type: 'replay', records})), 'wire frames and JSON key order must be unchanged');
  assert.equal(f.reads(), history.length, 'read each missed journal entry once, with no eager copy');
  assert.equal(f.socket.stored.sentGen, f.doc.gen);
  assert.equal(f.presence(), 1);
  assert.deepEqual(f.socket.closes, []);
});

test('a refused initial hello never traverses its replay history', async () => {
  const f = fixture(entries(128, () => 'x'));
  f.doc.log = new Proxy(f.doc.log, {get(target, key, receiver) {
    if (typeof key === 'string' && /^(0|[1-9][0-9]*)$/.test(key))
      throw new Error('replay_enumerated_before_hello');
    return Reflect.get(target, key, receiver);
  }});
  f.live.send = (_socket, value) => {
    assert.equal(value.type, 'hello');
    return false;
  };
  await f.live.hello(f.socket, f.message, f.state, {}, f.attached);
  assert.equal(f.reads(), 0);
  assert.equal(f.presence(), 0);
});

test('a failed replay stops before reading later historical records', async () => {
  const f = fixture(entries(8, () => 'x'.repeat(700_000)));
  f.doc.log = new Proxy(f.doc.log, {get(target, key, receiver) {
    if (typeof key === 'string' && /^(0|[1-9][0-9]*)$/.test(key) && Number(key) > 1)
      throw new Error('eager_replay_read_after_send_failure');
    return Reflect.get(target, key, receiver);
  }});
  const sent = [];
  f.live.send = (_socket, value) => {
    sent.push(value.type);
    return value.type !== 'replay';
  };
  await f.live.hello(f.socket, f.message, f.state, {}, f.attached);
  assert.deepEqual(sent, ['hello', 'replay']);
  assert.equal(f.reads(), 2, 'only the first two records were needed to reach the failing frame');
  assert.equal(f.presence(), 0);
});
