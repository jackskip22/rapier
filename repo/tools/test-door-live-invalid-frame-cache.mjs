// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {LiveSessions} from '../mcp/live-session.mjs';

function fixture() {
  const head = {}, state = {text: '', revision: 3, journal: []};
  const journal = [{key: 'retained-receipt'}];
  let reads = 0, notices = 0;
  const owner = {
    env: {},
    ctx: {storage: {kv: {get: key => key === 'head' ? head : null}}},
    cachedState: state, cachedJournal: journal,
    readState() { reads++; return this.cachedState; },
    waiting() { return 0; },
  };
  const live = new LiveSessions(owner);
  const projection = {text: '', gen: 3, base: 3, log: []};
  live.cached = projection;
  live.valid = () => ({client: 'peer_abc'});
  live.notify = () => { notices++; };
  const sent = [];
  const socket = {
    readyState: 1,
    stored: {client: 'peer_abc', sentGen: 3},
    deserializeAttachment() { return {...this.stored}; },
    serializeAttachment(next) { this.stored = {...next}; },
    send(raw) { sent.push(JSON.parse(raw)); },
    close(code, reason) { this.readyState = 3; this.closed = {code, reason}; },
  };
  return {owner, live, socket, state, journal, projection, sent,
    counts: () => ({reads, notices})};
}

test('invalid pre-state WebSocket frames cannot evict source, receipts or live projection', async () => {
  const {owner, live, socket, state, journal, projection, sent, counts} = fixture();
  for (const raw of ['{', '[]', 'null', '"a string"']) {
    const start = sent.length;
    await live.message(socket, raw);
    assert.deepEqual(sent.slice(start), [{type: 'error', reason: 'invalid_message'}]);
    assert.strictEqual(owner.cachedState, state);
    assert.strictEqual(owner.cachedJournal, journal);
    assert.strictEqual(live.cached, projection);
    assert.equal(counts().reads, 0, 'a malformed frame must not read workspace state');
    assert.equal(socket.readyState, 1, 'small malformed frames retain the existing refusal contract');
  }
  await live.message(socket, JSON.stringify({type: 'check'}));
  assert.equal(counts().reads, 1);
  assert.equal(counts().notices, 1);
  assert.strictEqual(live.cached, projection);
  assert.equal(sent.length, 4);
});


test('semantically invalid presence envelopes retain hot caches without changing wire refusals', async () => {
  const {owner, live, socket, state, journal, projection, sent, counts} = fixture();
  const invalid = [
    {},
    {type: 'not-a-message'},
    {type: 'presence', gen: 'wrong', anchor: 0, head: 0},
    {type: 'presence', gen: 3, anchor: 0, head: 0, composing: {anchor: 0, head: 'wrong'}},
  ];
  for (const frame of invalid) {
    const before = sent.length;
    await live.message(socket, JSON.stringify(frame));
    assert.deepEqual(sent.slice(before), [{type: 'error', reason: 'invalid_presence'}]);
    assert.strictEqual(owner.cachedState, state, 'pure envelope rejection does not invalidate canonical source');
    assert.strictEqual(owner.cachedJournal, journal, 'durable invocation receipts remain cached');
    assert.strictEqual(live.cached, projection, 'known replay projection remains reusable');
    assert.equal(socket.readyState, 1);
    assert.equal(socket.stored.sentGen, 3, 'no replay cursor or acknowledgement changes');
  }
  assert.equal(counts().reads, invalid.length, 'all refusals still undergo existing workspace admission');
  await live.message(socket, JSON.stringify({type: 'check'}));
  assert.equal(counts().notices, 1, 'a valid peer can proceed after repeated bad envelopes');
  assert.strictEqual(live.cached, projection);
});


test('malformed edit and Undo envelopes preserve source, receipts and replay for legitimate peers', async () => {
  const {owner, live, socket, state, journal, projection, sent, counts} = fixture();
  const invalid = [
    {type: 'edit', seq: 1, gen: 'wrong', splices: []},
    {type: 'edit', seq: 1, gen: 3, splices: null},
    {type: 'edit', seq: 1, gen: 3, splices: [{at: 0, remove: 0, insert: 42}]},
    {type: 'undo', seq: 'wrong', target: 3},
  ];
  for (const message of invalid) {
    const before = sent.length;
    await live.message(socket, JSON.stringify(message));
    assert.deepEqual(sent.slice(before), [{type: 'error',
      ...(Number.isSafeInteger(message.seq) && message.seq >= 0 ? {seq: message.seq} : {}),
      reason: 'invalid_edit'}]);
    assert.strictEqual(owner.cachedState, state, 'invalid edit envelope must not evict canonical source');
    assert.strictEqual(owner.cachedJournal, journal, 'invalid edit envelope must not evict durable receipts');
    assert.strictEqual(live.cached, projection, 'invalid edit envelope must not replay history');
    assert.equal(socket.stored.sentGen, 3, 'invalid edit envelope must not advance replay cursor');
    assert.equal(socket.readyState, 1);
  }
  assert.equal(counts().reads, invalid.length, 'keep the existing workspace admission sequence');
  await live.message(socket, JSON.stringify({type: 'check'}));
  assert.equal(counts().notices, 1, 'legitimate read continues after rejected edits');
  assert.strictEqual(live.cached, projection);
});


test('already-joined hello and invalid context are read-only refusals, not cache eviction', async () => {
  const {owner, live, socket, state, journal, projection, sent, counts} = fixture();
  const invalid = [
    [{type: 'hello'}, 'already_joined'],
    [{type: 'hello', unexpected: true}, 'invalid_hello'],
    [{type: 'context', args: 42}, 'invalid_context'],
  ];
  for (const [frame, reason] of invalid) {
    const before = sent.length;
    await live.message(socket, JSON.stringify(frame));
    assert.deepEqual(sent.slice(before), [{type: 'error', reason}]);
    assert.strictEqual(owner.cachedState, state);
    assert.strictEqual(owner.cachedJournal, journal);
    assert.strictEqual(live.cached, projection);
    assert.equal(socket.stored.sentGen, 3);
    assert.equal(socket.readyState, 1);
  }
  assert.equal(counts().reads, invalid.length);
  await live.message(socket, JSON.stringify({type: 'check'}));
  assert.equal(counts().notices, 1);
  assert.strictEqual(live.cached, projection);
});

test('pre-join hello and resume validation cannot make subsequent peers rebuild history', async () => {
  const {owner, live, socket, state, journal, projection, sent, counts} = fixture();
  state.live = {sessions: []};
  socket.stored.client = null;
  live.valid = () => ({client: null});
  const invalid = [
    [{type: 'hello', name: ''}, 'invalid_hello'],
    [{type: 'hello', gen: 4}, 'generation_unavailable'],
    [{type: 'hello', client: 'peer_' + 'a'.repeat(32), token: 'a'.repeat(43)}, 'invalid_resume'],
    [{type: 'check'}, 'hello_required'],
  ];
  for (const [frame, reason] of invalid) {
    const before = sent.length;
    await live.message(socket, JSON.stringify(frame));
    assert.deepEqual(sent.slice(before), [{type: 'error', reason}]);
    assert.strictEqual(owner.cachedState, state);
    assert.strictEqual(owner.cachedJournal, journal);
    assert.strictEqual(live.cached, projection);
    assert.equal(socket.stored.client, null, 'no failed join creates a persisted participant');
    assert.equal(socket.readyState, 1);
  }
  assert.equal(counts().reads, invalid.length);
});

test('uncertain errors after state admission still invalidate caches and close the socket', async () => {
  const {owner, live, socket, sent} = fixture();
  owner.readState = () => {throw new Error('storage_unavailable');};
  await live.message(socket, JSON.stringify({type: 'check'}));
  assert.equal(owner.cachedState, null);
  assert.equal(owner.cachedJournal, null);
  assert.equal(live.cached, null);
  assert.deepEqual(sent, [{type: 'error', reason: 'workspace_unacknowledged'}]);
  assert.deepEqual(socket.closed, {code: 1011, reason: 'workspace_unacknowledged'});
});
