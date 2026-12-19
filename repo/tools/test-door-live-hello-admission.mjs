// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {LiveSessions, LIVE_LIMITS} from '../mcp/live-session.mjs';
import {sha256} from '../kit/ledger/hash.mjs';

const CLIENT = 'peer_' + 'a'.repeat(32);
const TOKEN = 'b'.repeat(43);

function peer(client = null) {
  return {
    readyState: 1, stored: {client, sentGen: -1}, wire: [], closes: [],
    deserializeAttachment() {return {...this.stored};},
    serializeAttachment(value) {this.stored = {...value};},
    send(raw) {this.wire.push(raw);},
    close(code, reason) {this.readyState = 3; this.closes.push({code, reason});},
  };
}

function fixture(source, resume = false) {
  const session = {client: CLIENT, tokenHash: sha256(TOKEN),
    author: {id: CLIENT, name: 'Original', kind: 'human'}};
  const state = {documentId: 'test_doc', filename: 'source.md', docKind: 'markdown',
    text: source, journal: [], live: {sessions: resume ? [session] : []}};
  const doc = {base: 0, gen: 0, log: [], seen: {}};
  const joining = peer(), existing = resume ? peer(CLIENT) : null;
  const sockets = existing ? [existing, joining] : [joining];
  if (existing) existing.stored.presence = {gen: 0, anchor: 1, head: 1, composing: false, at: Date.now()};
  let writes = 0, syncs = 0, persisted, duringPersist;
  const owner = {
    ctx: {getWebSockets: () => sockets},
    env: {},
    readJournal: () => [],
    persist: async (_head, nextState) => {
      writes++;
      persisted = structuredClone(nextState);
      duringPersist = {joining: joining.stored.client, existing: existing?.readyState};
      syncs++;
    },
  };
  const live = new LiveSessions(owner);
  live.valid = socket => socket.stored;
  live.document = () => doc;
  live.broadcastPresence = () => {};
  return {live, state, doc, joining, existing, writes: () => writes,
    syncs: () => syncs, persisted: () => persisted, duringPersist: () => duringPersist};
}

test('fresh hello is exact, including source and own peer; credentials follow durable persistence', async () => {
  const f = fixture('\ufeffopening\r\nnew');
  f.joining.send = raw => {
    if (JSON.parse(raw).type === 'hello') assert.equal(f.syncs(), 1, 'token must not be sent before durable persist');
    f.joining.wire.push(raw);
  };
  await f.live.hello(f.joining, {type: 'hello'}, f.state, {}, f.joining.stored);
  assert.equal(f.writes(), 1);
  assert.equal(f.syncs(), 1);
  const hello = JSON.parse(f.joining.wire[0]);
  assert.equal(hello.type, 'hello');
  assert.equal(hello.source, f.state.text, 'exact source must be preserved');
  assert.equal(hello.nextSeq, 1);
  assert.equal(hello.gen, 0);
  assert.deepEqual(hello.records, []);
  assert.deepEqual(hello.history, []);
  assert.deepEqual(hello.log, []);
  assert.equal(f.persisted().live.sessions.length, 1);
  assert.equal(f.state.live.sessions.length, 0, 'successful join cannot mutate cached source state');
  assert.equal(f.persisted().live.sessions[0].tokenHash, sha256(hello.token));
  assert.equal(hello.client, f.persisted().live.sessions[0].client);
  assert.deepEqual(hello.peers, [{client: hello.client, author: hello.author,
    gen: 0, anchor: 0, head: 0, composing: false}]);
  assert.equal(f.joining.stored.client, hello.client);
  assert.equal(f.duringPersist().joining, null, 'attachment remains unjoined until persistence');
  assert.deepEqual(f.joining.closes, []);
});

test('accepted complex Unicode/CRLF source keeps exact hello bytes and field order', async () => {
  const source = '\ufeffCafé😀\\"backslash\\\\\r\nline\t';
  const f = fixture(source);
  await f.live.hello(f.joining, {type: 'hello'}, f.state, {}, f.joining.stored);
  const [raw] = f.joining.wire, hello = JSON.parse(raw);
  assert.equal(hello.source, source);
  assert.equal(new TextEncoder().encode(raw).length <= LIVE_LIMITS.frameBytes, true);
  assert.deepEqual(Object.keys(hello), ['type', 'client', 'token', 'author', 'documentId',
    'filename', 'docKind', 'source', 'gen', 'base', 'nextSeq', 'records', 'history',
    'log', 'replaying', 'peers']);
  assert.equal(f.writes(), 1);
});

test('accepted resume renames durably before replacing the old socket, with one current presence', async () => {
  const f = fixture('before\r\nafter', true);
  f.joining.send = raw => {
    if (JSON.parse(raw).type === 'hello') {
      assert.equal(f.syncs(), 1);
      assert.equal(f.existing.readyState, 3, 'resumed socket is retired before first hello');
    }
    f.joining.wire.push(raw);
  };
  await f.live.hello(f.joining, {type: 'hello', client: CLIENT, token: TOKEN, gen: 0, name: 'Renamed'},
    f.state, {}, f.joining.stored);
  assert.equal(f.writes(), 1);
  assert.equal(f.duringPersist().existing, 1, 'old socket remains usable until the new name is durable');
  assert.deepEqual(f.existing.closes, [{code: 4000, reason: 'session_resumed'}]);
  assert.equal(f.state.live.sessions[0].author.name, 'Original', 'source state is not mutated in place');
  assert.equal(f.persisted().live.sessions[0].author.name, 'Renamed');
  const hello = JSON.parse(f.joining.wire[0]);
  assert.equal(hello.source, 'before\r\nafter');
  assert.equal(hello.token, undefined, 'never resend the resume credential');
  assert.deepEqual(hello.peers, [{client: CLIENT, author: f.persisted().live.sessions[0].author,
    gen: 0, anchor: 0, head: 0, composing: false}], 'no stale old-socket presence');
});

const TOO_LARGE_SOURCE = '\\'.repeat(16_780_000);
test('an oversized full hello refuses a fresh identity with zero writes and zero credential leakage', async () => {
  const f = fixture(TOO_LARGE_SOURCE);
  assert.ok(TOO_LARGE_SOURCE.length < LIVE_LIMITS.frameBytes);
  const historical = {id: 'old', splices: [{inserted: 'must-not-project'}]};
  const unread = rows => new Proxy(rows, {get(target, key, receiver) {
    if (typeof key === 'string' && /^(0|[1-9][0-9]*)$/.test(key))
      throw new Error('read-history-after-oversize-source');
    return Reflect.get(target, key, receiver);
  }});
  f.state.journal = unread([historical]);
  f.doc.log = unread([{gen: 1, record: historical}]);
  f.live.document = () => {throw new Error('oversized source must not build CRDT or retained Undo');};
  await f.live.hello(f.joining, {type: 'hello'}, f.state, {}, f.joining.stored);
  assert.equal(f.writes(), 0);
  assert.equal(f.syncs(), 0);
  assert.equal(f.joining.stored.client, null);
  assert.deepEqual(f.joining.closes, [{code: 1009, reason: 'message_too_large'}]);
  assert.deepEqual(f.joining.wire.map(JSON.parse), [
    {type: 'error', reason: 'message_too_large', limitBytes: LIVE_LIMITS.frameBytes}]);
  assert.equal(f.state.live.sessions.length, 0);
});

test('an oversized rename leaves the existing identity and live socket intact', async () => {
  const f = fixture(TOO_LARGE_SOURCE, true);
  f.live.document = () => {throw new Error('oversized rename must not reconstruct CRDT history');};
  await f.live.hello(f.joining,
    {type: 'hello', client: CLIENT, token: TOKEN, gen: 0, name: 'Renamed'},
    f.state, {}, f.joining.stored);
  assert.equal(f.writes(), 0);
  assert.equal(f.syncs(), 0);
  assert.equal(f.state.live.sessions[0].author.name, 'Original');
  assert.equal(f.existing.readyState, 1);
  assert.deepEqual(f.existing.closes, []);
  assert.equal(f.joining.stored.client, null);
  assert.deepEqual(f.joining.closes, [{code: 1009, reason: 'message_too_large'}]);
  assert.deepEqual(f.joining.wire.map(JSON.parse), [
    {type: 'error', reason: 'message_too_large', limitBytes: LIVE_LIMITS.frameBytes}]);
});

test('oversized resumed hello refuses before deep-cloning retained history', async () => {
  const f = fixture(TOO_LARGE_SOURCE, true);
  f.live.document = () => {throw new Error('oversized resume must not reconstruct CRDT history');};
  const retained = f.state.journal = new Proxy([], {});
  const sessions = f.state.live.sessions;
  await f.live.hello(f.joining,
    {type: 'hello', client: CLIENT, token: TOKEN, name: 'Renamed'},
    f.state, {}, f.joining.stored);
  assert.equal(f.writes(), 0);
  assert.strictEqual(f.state.journal, retained);
  assert.strictEqual(f.state.live.sessions, sessions);
  assert.equal(f.state.live.sessions[0].author.name, 'Original');
  assert.equal(f.existing.readyState, 1);
  assert.deepEqual(f.joining.closes, [{code: 1009, reason: 'message_too_large'}]);
  assert.deepEqual(f.joining.wire.map(JSON.parse), [
    {type: 'error', reason: 'message_too_large', limitBytes: LIVE_LIMITS.frameBytes}]);
});

test('accepted full hello preserves historical projection and exact log JSON order', async () => {
  const f = fixture('before\\r\\nafter');
  f.state.journal = [{
    id: 'act_1', actor: 'human', author: {id: 'author_1', kind: 'human', name: 'Original'},
    baseRevision: 0, revision: 1, operation: 'edit',
    splices: [{pos: 0, removed: '', inserted: 'before'}], createdAt: 123,
  }];
  const historical = {type: 'edit', gen: 1, client: 'peer_past', seq: 1, splices: []};
  f.doc.gen = 1;
  f.doc.log = [{gen: 1, record: historical}];
  await f.live.hello(f.joining, {type: 'hello'}, f.state, {}, f.joining.stored);
  assert.equal(f.writes(), 1);
  const raw = f.joining.wire[0], hello = JSON.parse(raw);
  assert.deepEqual(Object.keys(hello), ['type', 'client', 'token', 'author', 'documentId',
    'filename', 'docKind', 'source', 'gen', 'base', 'nextSeq', 'records', 'history',
    'log', 'replaying', 'peers'], 'wire keys and insertion order are unchanged');
  assert.deepEqual(hello.history, [{
    id: 'act_1', actor: 'human', author: f.state.journal[0].author,
    baseRevision: 0, revision: 1, operation: 'edit',
    splices: f.state.journal[0].splices, createdAt: 123,
  }]);
  assert.deepEqual(hello.log, [historical]);
  assert.equal(hello.replaying, false);
  assert.equal(new TextEncoder().encode(raw).length < LIVE_LIMITS.frameBytes, true);
});

test('older-revision new join includes Undo prefix and streams only newer replay', async () => {
  const f = fixture('CRLF\\r\\nsource');
  const earlier = {type: 'edit', gen: 1, marker: 'prefix'};
  const later = {type: 'edit', gen: 2, marker: 'catchup'};
  f.doc.gen = 2;
  f.doc.log = [{gen: 1, record: earlier}, {gen: 2, record: later}];
  await f.live.hello(f.joining, {type: 'hello', gen: 1}, f.state, {}, f.joining.stored);
  assert.equal(f.writes(), 1);
  const [hello, replay, ready] = f.joining.wire.map(JSON.parse);
  assert.equal(hello.history, undefined);
  assert.deepEqual(hello.log, [earlier]);
  assert.equal(hello.replaying, true);
  assert.deepEqual(replay, {type: 'replay', records: [later]});
  assert.deepEqual(ready, {type: 'ready', gen: 2});
});

test('oversized historical projection stops early without scanning every identity record', async () => {
  const f = fixture('small source');
  const large = {
    id: 'act_oversize', actor: 'human', author: {id: 'author', kind: 'human', name: 'Person'},
    splices: [{inserted: '\\\\'.repeat(400_000)}],
  };
  const history = Array(64).fill(large);
  let reads = 0;
  f.state.journal = new Proxy(history, {get(target, key, receiver) {
    if (typeof key === 'string' && /^(0|[1-9][0-9]*)$/.test(key)) reads++;
    return Reflect.get(target, key, receiver);
  }});
  await f.live.hello(f.joining, {type: 'hello'}, f.state, {}, f.joining.stored);
  assert.equal(f.writes(), 0, 'no identity persisted when history does not fit');
  assert.equal(f.joining.stored.client, null);
  assert.ok(reads > 0 && reads < history.length,
    'historical records must stop being projected at the frame limit');
  assert.deepEqual(f.joining.closes, [{code: 1009, reason: 'message_too_large'}]);
  assert.deepEqual(f.joining.wire.map(JSON.parse), [
    {type: 'error', reason: 'message_too_large', limitBytes: LIVE_LIMITS.frameBytes}]);
});

test('replay frames meter their whole UTF-8 JSON envelope, preserving all canonical acts', async () => {
  const f = fixture('\ufeffexact\r\nsource');
  const records = Array.from({length: 3200}, (_, index) => ({
    type: 'edit', client: 'peer_past', seq: index + 1, gen: index + 1,
    splices: [{at: index, remove: 0, insert: 'é\r\n😀'.repeat(45)}],
    undoes: index ? [index] : [], act: {id: 'act_' + (index + 1)},
  }));
  f.doc.gen = records.length;
  f.doc.log = records.map(record => ({gen: record.gen, record}));
  await f.live.hello(f.joining, {type: 'hello', gen: 0}, f.state, {}, f.joining.stored);
  const messages = f.joining.wire.map(JSON.parse);
  assert.equal(messages[0].type, 'hello');
  assert.equal(messages[0].source, f.state.text);
  assert.equal(messages.at(-1).type, 'ready');
  assert.equal(messages.at(-1).gen, records.length);
  const batches = messages.filter(row => row.type === 'replay');
  assert.ok(batches.length >= 2, 'the retained replay must be streamed, not one large frame');
  for (const batch of batches) {
    assert.ok(batch.records.length > 0);
    assert.ok(new TextEncoder().encode(JSON.stringify(batch)).length <= LIVE_LIMITS.replayBytes,
      'a multi-record replay frame must fit the full replay byte budget including commas and envelope');
  }
  assert.deepEqual(batches.flatMap(batch => batch.records), records,
    'chunking must not drop, duplicate, reorder or mutate any source/Undo act');
});

test('a single valid >1 MiB canonical edit is not truncated or refused by the replay target', async () => {
  const f = fixture('source');
  const records = [
    {type: 'edit', gen: 1, splices: [{at: 0, remove: 0, insert: 'small'}], undoes: []},
    {type: 'edit', gen: 2, splices: [{at: 0, remove: 0, insert: '\\'.repeat(600_000)}], undoes: [1]},
    {type: 'edit', gen: 3, splices: [{at: 0, remove: 0, insert: 'after'}], undoes: [2]},
  ];
  f.doc.gen = records.length;
  f.doc.log = records.map(record => ({gen: record.gen, record}));
  await f.live.hello(f.joining, {type: 'hello', gen: 0}, f.state, {}, f.joining.stored);
  const batches = f.joining.wire.map(JSON.parse).filter(row => row.type === 'replay');
  assert.deepEqual(batches.flatMap(batch => batch.records), records);
  assert.ok(batches.some(batch => batch.records.length === 1 &&
    batch.records[0].gen === 2 && new TextEncoder().encode(JSON.stringify(batch)).length > LIVE_LIMITS.replayBytes),
  'an indivisible valid act can exceed the target alone, but must never be split or discarded');
  for (const batch of batches)
    if (batch.records.length > 1)
      assert.ok(new TextEncoder().encode(JSON.stringify(batch)).length <= LIVE_LIMITS.replayBytes);
  assert.deepEqual(f.joining.wire.map(JSON.parse).at(-1), {type: 'ready', gen: 3});
});
