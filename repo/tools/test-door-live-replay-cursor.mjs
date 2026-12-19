// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {LiveSessions} from '../mcp/live-session.mjs';

function history(base, count) {
  const entries = Array.from({length: count}, (_, index) => {
    const gen = base + index + 1;
    return {gen, record: {type: 'edit', gen, client: 'peer_human', seq: gen,
      splices: [{at: index, remove: 0, insert: index % 2 ? '😀' : '\r\n'}],
      undoes: index % 2 ? [gen - 1] : [], act: {id: 'act_' + gen}}};
  });
  let reads = 0;
  const log = new Proxy(entries, {get(target, key, receiver) {
    if (typeof key === 'string' && /^(0|[1-9][0-9]*)$/.test(key)) reads++;
    return Reflect.get(target, key, receiver);
  }});
  return {doc: {base, gen: base + count, log}, reads: () => reads, entries};
}
function peer(sentGen) {
  return {readyState: 1, stored: {client: 'peer_human', sentGen}, saves: 0,
    deserializeAttachment() { return {...this.stored}; },
    serializeAttachment(value) { this.stored = {...value}; this.saves++; }};
}
function liveWithSend(send) {
  const live = new LiveSessions({ctx: {}, env: {}});
  live.send = send;
  return live;
}

test('caught-up plaintext sockets do not traverse the retained journal on every frame', () => {
  const {doc, reads} = history(400, 8192);
  const socket = peer(doc.gen), delivered = [];
  const live = liveWithSend((_socket, record) => { delivered.push(record.gen); return true; });
  live.catchUp(socket, doc);
  assert.equal(reads(), 0, 'a caret/check/edit at current gen must not scan historical acts');
  assert.deepEqual(delivered, []);
  assert.equal(socket.saves, 0, 'a no-op catch-up must not rewrite the socket attachment');

  socket.stored.sentGen = doc.gen - 2;
  live.catchUp(socket, doc);
  assert.deepEqual(delivered, [doc.gen - 1, doc.gen]);
  assert.equal(reads(), 2, 'two missing acts should require only two journal entries');
  assert.equal(socket.stored.sentGen, doc.gen);
  assert.equal(socket.saves, 1);
  live.catchUp(socket, doc);
  assert.equal(reads(), 2, 'repeated caught-up checks stay constant-work');
});

test('an offline peer behind a trimmed journal receives every retained record unchanged', () => {
  const {doc, entries} = history(90, 4);
  const socket = peer(3), delivered = [];
  const live = liveWithSend((_socket, record) => { delivered.push(record); return true; });
  live.catchUp(socket, doc);
  assert.deepEqual(delivered.map(row => row.gen), [91, 92, 93, 94]);
  for (let index = 0; index < entries.length; index++)
    assert.strictEqual(delivered[index], entries[index].record, 'do not rebuild source, Undo or act records');
  assert.equal(socket.stored.sentGen, 94);
  assert.equal(socket.saves, 1);
});

test('a failed outbound replay keeps the old cursor so retry resends the exact batch', () => {
  const {doc} = history(5, 3);
  const socket = peer(5), attempted = [];
  const live = liveWithSend((_socket, record) => {
    attempted.push(record.gen);
    return attempted.length !== 2;
  });
  live.catchUp(socket, doc);
  assert.deepEqual(attempted, [6, 7]);
  assert.equal(socket.stored.sentGen, 5, 'a failed replay is never acknowledged as delivered');
  assert.equal(socket.saves, 0);

  const retry = [];
  live.send = (_socket, record) => { retry.push(record.gen); return true; };
  live.catchUp(socket, doc);
  assert.deepEqual(retry, [6, 7, 8]);
  assert.equal(socket.stored.sentGen, 8);
  assert.equal(socket.saves, 1);
});

test('fanout visits only missing acts even with many retained historical records', () => {
  const {doc, reads} = history(8, 2048);
  const caughtUp = peer(doc.gen), lagged = peer(doc.gen - 1), delivered = [];
  const live = liveWithSend((socket, record) => { delivered.push([socket, record.gen]); return true; });
  live.owner.ctx.getWebSockets = () => [caughtUp, lagged];
  live.valid = () => ({client: 'peer_human'});
  let presenceNotices = 0;
  live.broadcastPresence = () => {presenceNotices++;};
  live.publish(doc, {});
  assert.deepEqual(delivered, [[lagged, doc.gen]]);
  assert.equal(reads(), 1, 'publish to a caught-up and one-act-behind peer must not scan the whole log');
  assert.equal(caughtUp.saves, 0);
  assert.equal(lagged.stored.sentGen, doc.gen);
  assert.equal(presenceNotices, 1, 'retain existing edit/presence ordering');
});

test('failed catch-up closes the socket without applying its incoming edit', async () => {
  const {doc} = history(0, 1), head = {};
  const owner = {ctx: {storage: {kv: {get: () => head}}}, env: {}, readState: () => ({})};
  const live = new LiveSessions(owner);
  live.valid = () => ({client: 'peer_human'});
  live.document = () => doc;
  let accepted = 0;
  live.edit = async () => {accepted++;};

  const blocked = peer(0), closes = [];
  blocked.send = () => {throw new Error('socket_backpressure');};
  blocked.close = (code, reason) => {blocked.readyState = 3; closes.push({code, reason});};
  await live.message(blocked, JSON.stringify({type: 'edit'}));
  assert.deepEqual(closes, [{code: 1011, reason: 'connection_lost'}]);
  assert.equal(accepted, 0, 'never persist an edit after required replay delivery fails');
  assert.equal(blocked.stored.sentGen, 0, 'failed replay must remain eligible for retry');

  const healthy = peer(doc.gen);
  healthy.send = () => {};
  await live.message(healthy, JSON.stringify({type: 'edit'}));
  assert.equal(accepted, 1, 'a fully synchronized connection may still edit normally');
});
