// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {handleMcp, RapierDocument, recordKeys, readWorkspaceState} from '../mcp/worker.mjs';
import {LIVE_PROTOCOL} from '../mcp/live-session.mjs';
import {canonicalLiveAct} from '../kernel/live-act.mjs';
import {meteredRuntime} from './witnesses/door-write-budget.mjs';
import {call, appsRpc} from './witnesses/_hosted-lib.mjs';

const MOST_WRITTEN = 14;
const MOST_WRITTEN_READ = 24;
const SIZES = [['100 KB', 100_000], ['1 MB', 1_000_000], ['5 MB', 5_000_000]];
const table = [];
const report = row => { table.push(row); if (process.env.ROWS_TABLE) console.log(JSON.stringify(row)); };

const paragraph = index => 'Paragraph ' + index + ' says something plain about the work, with a few more words to fill the line out.';
function documentOf(bytes) {
  const lines = ['# Rows ' + bytes, ''];
  let size = 0, count = 0;
  while (size < bytes) { const line = paragraph(count++); lines.push(line, ''); size += line.length + 2; }
  return {text: lines.join('\n'), count};
}

let now = Date.UTC(2026, 11, 16, 1, 0, 0);
const realNow = Date.now;
test.before(() => { Date.now = () => now; });
test.after(() => { Date.now = realNow; });

function runtime(overrides = {}) {
  const env = meteredRuntime(overrides), reads = {rows: 0}, seen = new WeakSet(), get = env.DOCUMENTS.get;
  env.DOCUMENTS.get = id => {
    const instance = get(id), kv = instance.ctx.storage.kv;
    if (!seen.has(kv)) {
      seen.add(kv);
      const original = kv.get.bind(kv);
      kv.get = key => { const value = original(key); if (value !== undefined) reads.rows++; return value; };
    }
    return instance;
  };
  const owner = () => [...env.__instances.values()].find(instance => instance.ctx.storage.kv.get('head')?.parts);
  const counted = async fn => {
    const written = env.__meter.document?.rows || 0, read = reads.rows;
    const value = await fn();
    return {value, written: (env.__meter.document?.rows || 0) - written, read: reads.rows - read};
  };
  return {env, reads, owner, counted};
}

const MOST_CREATE = {100_000: 20, 1_000_000: 60, 5_000_000: 260}, reportedCreates = new Set();
async function opened(bytes, overrides) {
  const r = runtime(overrides), {text, count} = documentOf(bytes);
  const before = r.env.__meter.document?.rows || 0;
  const created = await call(r.env, 'open', {text, filename: 'rows.md'});
  const createRows = (r.env.__meter.document?.rows || 0) - before;
  if (created.document && MOST_CREATE[bytes]) {
    if (!reportedCreates.has(bytes)) {
      reportedCreates.add(bytes);
      report({size: SIZES.find(([, size]) => size === bytes)[0], change: 'create', written: createRows});
    }
    assert.ok(createRows <= MOST_CREATE[bytes], 'creating ' + bytes + ' wrote ' + createRows);
  }
  assert.ok(created.document, JSON.stringify(created).slice(0, 300));
  const read = await call(r.env, 'read', {document: created.document, lines: [1, 2]});
  return {...r, document: created.document, editorUrl: created.editor_url, count, revision: read.revision};
}

async function edit(doc, at, tag) {
  const old = paragraph(at), next = old.replace('plain', 'plain ' + tag);
  const result = await doc.counted(() => call(doc.env, 'edit', {document: doc.document, revision: doc.revision, changes: [{old, new: next}]}));
  assert.equal(result.value.outcome, 'applied', JSON.stringify(result.value).slice(0, 300));
  doc.revision = result.value.revision; now += 61_000;
  const back = await call(doc.env, 'edit', {document: doc.document, revision: doc.revision, changes: [{old: next, new: old}]});
  assert.equal(back.outcome, 'applied'); doc.revision = back.revision; now += 61_000;
  return result;
}

test('an agent edit writes a small constant number of rows at any size and position', async () => {
  for (const [label, bytes] of SIZES) {
    const doc = await opened(bytes);
    for (const [where, at] of [['start', 1], ['middle', doc.count >> 1], ['end', doc.count - 2]]) {
      const rows = [];
      for (let round = 0; round < 3; round++) rows.push(await edit(doc, at, where + round));
      const written = Math.max(...rows.map(row => row.written)), read = Math.max(...rows.map(row => row.read));
      report({size: label, change: 'agent edit at ' + where, written, read});
      assert.ok(written <= MOST_WRITTEN, label + ' ' + where + ': ' + rows.map(row => row.written));
    }
  }
});

test('inserting, deleting and random edits write a constant number of rows at any size', async () => {
  let seed = 7;
  const random = () => (seed = seed * 1103515245 + 12345 & 0x7fffffff) / 0x7fffffff;
  for (const [label, bytes] of SIZES) {
    const doc = await opened(bytes);
    const change = async (changes) => {
      const result = await doc.counted(() => call(doc.env, 'edit', {document: doc.document, revision: doc.revision, changes}));
      assert.equal(result.value.outcome, 'applied', JSON.stringify(result.value).slice(0, 300));
      doc.revision = result.value.revision; now += 61_000;
      return result.written;
    };
    const added = 'A new paragraph the agent wrote. '.repeat(40).trim();
    const insert = await change([{old: paragraph(1), new: paragraph(1) + '\n\n' + added}]);
    const remove = await change([{old: paragraph(1) + '\n\n' + added, new: paragraph(1)}]);
    const sampled = [];
    for (let round = 0; round < 40; round++) {
      const at = 1 + Math.floor(random() * (doc.count - 2)), long = round % 5 === 0;
      const old = paragraph(at), next = old.replace('plain', long ? 'plain ' + 'and longer '.repeat(30) : 'plainer');
      sampled.push(await change([{old, new: next}]));
      await change([{old: next, new: old}]);
    }
    report({size: label, change: 'insert a 1 KB paragraph near the start', written: insert});
    report({size: label, change: 'delete it again', written: remove});
    report({size: label, change: 'most of 40 edits at random places', written: Math.max(...sampled)});
    assert.ok(Math.max(insert, remove, ...sampled) <= MOST_WRITTEN, label + ': insert ' + insert + ' delete ' + remove + ' random ' + sampled);
  }
});

test('reads, a growing receipt journal and its expiry cost a constant number of rows', async () => {
  const doc = await opened(1_000_000), during = [];
  for (let index = 0; index < 120; index++) {
    now += 600_000;
    during.push((await doc.counted(() => call(doc.env, 'read', {document: doc.document, lines: [index * 100 + 1, index * 100 + 300]}))).written);
  }
  const head = doc.owner().ctx.storage.kv.get('head');
  assert.ok(head.journalBytes < 100_000, 'the journal keeps no read text: ' + head.journalBytes);
  now += 86_400_000;
  const after = [];
  for (let index = 0; index < 20; index++) {
    now += 600_000;
    after.push((await doc.counted(() => call(doc.env, 'read', {document: doc.document, lines: [1, 5]}))).written);
  }
  report({size: '1 MB', change: 'read (120 a day, journal ' + Math.round(head.journalBytes / 1000) + ' KB)', written: Math.max(...during)});
  report({size: '1 MB', change: 'read while old receipts expire', written: Math.max(...after)});
  assert.ok(Math.max(...during, ...after) <= MOST_WRITTEN_READ, 'growth ' + during + ' expiry ' + after);
});

class Socket {
  constructor() { this.readyState = 0; this.messages = []; this.saved = null; }
  serializeAttachment(value) { this.saved = structuredClone(value); }
  deserializeAttachment() { return structuredClone(this.saved); }
  send(raw) { if (this.readyState !== 1) throw new Error('socket_closed'); this.peer.messages.push(JSON.parse(raw)); }
  close(code, reason) { this.readyState = this.peer.readyState = 3; this.closed = {code, reason}; }
}

test('a person typing over the live socket writes a constant number of rows per frame', async () => {
  const NativePair = globalThis.WebSocketPair, NativeResponse = globalThis.Response;
  globalThis.Response = class extends NativeResponse {
    constructor(body, init = {}) {
      super(body, init.status === 101 ? {...init, status: 200} : init);
      if (init.status === 101) { this.webSocket = init.webSocket; Object.defineProperty(this, 'status', {value: 101}); }
    }
  };
  globalThis.WebSocketPair = class {
    constructor() { const client = new Socket(), server = new Socket(); client.peer = server; server.peer = client; return {0: client, 1: server}; }
  };
  try {
    for (const [label, bytes] of SIZES) {
      const r = runtime(), {text, count} = documentOf(bytes);
      const live = (await appsRpc(r.env, 'tools/call', {name: 'open', arguments: {filename: 'live.md', text}})).result?._meta?.rapier?.live;
      assert.ok(live?.key, 'open answers a live session');
      const owner = r.owner(), sockets = [];
      owner.ctx.getWebSockets = () => sockets.filter(socket => socket.readyState === 1);
      owner.ctx.acceptWebSocket = socket => { socket.readyState = socket.peer.readyState = 1; sockets.push(socket); };
      const response = await handleMcp(new Request(live.url.replace(/^ws/, 'http'),
        {headers: {Upgrade: 'websocket', 'Sec-WebSocket-Protocol': LIVE_PROTOCOL + ', ' + live.key}}), r.env);
      const client = response.webSocket, server = client.peer;
      await owner.webSocketMessage(server, JSON.stringify({type: 'hello', name: 'Editor'}));
      const author = client.messages.find(row => row.type === 'hello')?.author;
      assert.ok(author);
      for (const [where, line] of [['start', 1], ['middle', count >> 1], ['end', count - 2]]) {
        const rows = [];
        for (let round = 0; round < 3; round++) {
          const state = owner.readState(owner.ctx.storage.kv.get('head')), at = state.text.indexOf(paragraph(line)) + 10;
          const id = 'rows-' + where + '-' + round, n = client.messages.filter(row => row.type === 'ack').length + 1;
          const act = canonicalLiveAct({splices: [{pos: at, removed: '', inserted: 'x'}],
            transaction: {id, actor: author, createdAt: now, operation: 'document.human_edit', sourceTransactionId: null, affectedBlockIds: [], reverts: null, reapplies: null}});
          const frame = {type: 'edit', seq: n, gen: state.revision, splices: [{at, remove: 0, insert: 'x'}], act};
          const counted = await r.counted(() => owner.webSocketMessage(server, JSON.stringify(frame)));
          assert.equal(client.messages.find(row => row.type === 'ack' && row.seq === n)?.status, 'applied', JSON.stringify(client.messages.at(-1)).slice(0, 300));
          rows.push(counted.written); now += 61_000;
        }
        report({size: label, change: 'live frame at ' + where, written: Math.max(...rows)});
        assert.ok(Math.max(...rows) <= MOST_WRITTEN, label + ' live ' + where + ': ' + rows);
      }
    }
  } finally {
    globalThis.Response = NativeResponse;
    if (NativePair === undefined) delete globalThis.WebSocketPair; else globalThis.WebSocketPair = NativePair;
  }
});

test('pairing a browser writes a constant number of rows', async () => {
  for (const [label, bytes] of SIZES) {
    const doc = await opened(bytes), id = new URL(doc.editorUrl).pathname.split('/').pop();
    const asked = await doc.counted(() => handleMcp(new Request('https://rapier.example/editor/' + id, {method: 'POST',
      headers: {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Origin: 'https://rapier.example', 'Sec-Fetch-Site': 'same-origin'},
      body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'document.pair_status', arguments: {document: id}}})}), doc.env));
    const code = JSON.stringify(await asked.value.json()).match(/pairingCode\\?":\\?"([^"\\]+)/)?.[1];
    assert.ok(code, 'a page asks for a pairing code');
    const confirmed = await doc.counted(() => call(doc.env, 'show', {target: 'pair', document: doc.document, code}));
    report({size: label, change: 'pairing: the page asks for a code', written: asked.written});
    report({size: label, change: 'pairing: the agent confirms it', written: confirmed.written});
    assert.ok(asked.written <= MOST_WRITTEN && confirmed.written <= MOST_WRITTEN, label + ' pairing ' + asked.written + '+' + confirmed.written);
  }
});

test('a document stored by position opens unchanged and moves to slots on its next write', async () => {
  const doc = await opened(1_000_000), owner = doc.owner(), storage = owner.ctx.storage, kv = storage.kv;
  const before = await call(doc.env, 'read', {document: doc.document});
  const head = kv.get('head');
  for (const prefix of ['state:', 'human:', 'journal:']) {
    const keys = recordKeys(head, prefix), text = keys.map(key => kv.get(key)).join('');
    for (const key of new Set(recordKeys(head, prefix, {spare: true}))) kv.delete(key);
    const parts = Math.ceil(text.length / 4096);
    for (let index = 0; index < parts; index++) kv.put(prefix + index, text.slice(index * 4096, (index + 1) * 4096));
    head[{'state:': 'parts', 'human:': 'contextParts', 'journal:': 'journalParts'}[prefix]] = parts;
    delete head[{'state:': 'partIds', 'human:': 'contextIds', 'journal:': 'journalIds'}[prefix]];
    delete head[{'state:': 'partSpare', 'human:': 'contextSpare', 'journal:': 'journalSpare'}[prefix]];
  }
  kv.put('head', head);
  owner.cachedState = null; owner.cachedJournal = null; owner.writtenChunks.clear(); owner.live.reset?.();
  const cold = new RapierDocument({storage}, doc.env);
  assert.equal(cold.readState(kv.get('head')).text, owner.readState(kv.get('head')).text);
  const reread = await call(doc.env, 'read', {document: doc.document});
  assert.equal(reread.text, before.text, 'an agent reads the same words from the old layout');
  assert.equal(reread.revision, before.revision);
  const migrated = await edit(doc, doc.count >> 1, 'migrated');
  const after = kv.get('head');
  for (const ids of ['partIds', 'contextIds', 'journalIds']) assert.ok(Array.isArray(after[ids]), ids + ' written');
  assert.deepEqual(storage.dump().keys.filter(key => /^(state|human|journal|material):\d+$/.test(key)), [], 'no positional part is left');
  const fresh = new RapierDocument({storage}, doc.env), state = fresh.readState(after);
  assert.equal(state.text, readWorkspaceState(after, JSON.parse(recordKeys(after, 'state:').map(key => kv.get(key)).join(''))).text);
  assert.equal((await call(doc.env, 'read', {document: doc.document})).text, before.text, 'and the same words after it moved');
  report({size: '1 MB', change: 'first write after the old layout (one-time move)', written: migrated.written});
  const settled = await edit(doc, 1, 'settled');
  report({size: '1 MB', change: 'next edit after the move', written: settled.written});
  assert.ok(settled.written <= MOST_WRITTEN);
});

test.after(() => { if (process.env.ROWS_TABLE) console.log(table.map(row => [row.size, row.change, row.written, row.read ?? ''].join(' | ')).join('\n')); });

test('a document past its daily row budget refuses server writes and stores nothing until the next UTC day', async () => {
  const {DOOR_LIMITS} = await import('../mcp/limits.mjs');
  const doc = await opened(100_000, {DOCUMENT_ROWS_PER_DAY: undefined}), kv = doc.owner().ctx.storage.kv;
  const spent = kv.get('head').writes;
  assert.equal(spent.day, new Date(now).toISOString().slice(0, 10));
  assert.ok(spent.rows > 0, 'the head counts today\'s rows');
  kv.put('head', {...kv.get('head'), writes: {day: spent.day, rows: DOOR_LIMITS.documentRowsPerDay}});
  const before = JSON.stringify(doc.owner().ctx.storage.dump());
  const refused = await call(doc.env, 'edit', {document: doc.document, revision: doc.revision, changes: [{old: paragraph(1), new: paragraph(1) + ' More.'}]});
  assert.equal(refused.code, 'DOCUMENT_WRITE_BUDGET', JSON.stringify(refused).slice(0, 300));
  assert.match(refused.message || refused.hint || JSON.stringify(refused), /daily save limit/);
  assert.equal(JSON.stringify(doc.owner().ctx.storage.dump()), before, 'a refused write stores nothing');
  report({size: '100 KB', change: 'a write past the daily budget (' + DOOR_LIMITS.documentRowsPerDay + ' rows)', written: 0});
  now = Date.parse(spent.day) + 86_400_000 + 60_000;
  doc.owner().cachedState = null; doc.owner().cachedJournal = null;
  const next = await call(doc.env, 'edit', {document: doc.document, revision: doc.revision, changes: [{old: paragraph(1), new: paragraph(1) + ' More.'}]});
  assert.equal(next.outcome, 'applied', JSON.stringify(next).slice(0, 300));
  assert.ok(kv.get('head').writes.rows < 100, 'a new day starts a new count');
});

test('past the account\'s daily Door rows every document refuses server writes', async () => {
  const {DOOR_LIMITS} = await import('../mcp/limits.mjs');
  const doc = await opened(100_000, {DOOR_ROWS_PER_DAY: undefined});
  const budget = doc.env.BUDGET.get(doc.env.BUDGET.idFromName('door-rows')), day = new Date(now).toISOString().slice(0, 10);
  const counted = budget.ctx.storage.kv.get('door-rows');
  assert.equal(counted?.day, day, 'the first write of the day reported its rows');
  assert.ok(counted.rows > 0);
  budget.ctx.storage.kv.put('door-rows', {day, rows: DOOR_LIMITS.doorRowsPerDay});
  const other = await call(doc.env, 'open', {text: 'Another document.\n', filename: 'other.md'});
  assert.ok(other.document);
  const refused = await call(doc.env, 'edit', {document: other.document, revision: 0, changes: [{old: 'Another', new: 'A second'}]});
  assert.equal(refused.code, 'DOOR_WRITE_BUDGET', JSON.stringify(refused).slice(0, 300));
  report({size: 'any', change: 'a write past the account budget (' + DOOR_LIMITS.doorRowsPerDay + ' rows)', written: 0});
});
