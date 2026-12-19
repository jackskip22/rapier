// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import v8 from 'node:v8';
import vm from 'node:vm';
import {jsonText, admitOwnedJson} from '../agent/json-value.mjs';
import {contentChunks, jsonRecord} from '../mcp/json-record.mjs';

test('owned journal outputs stay immutable across invoke, replay, export and reseed', async () => {
  const {createKernel, createState} = await import('../agent/kernel.mjs');
  let id = 0;
  const make = journal => createKernel({state: createState({documentId: 'w', filename: 'w.md', text: '# T\n\nHello.\n'}),
    host: {}, clock: () => 1700000000000, mintId: p => p + ++id, ...(journal ? {invocationJournal: journal} : {})});
  const who = {actor: 'agent', principal: 'platform', transport: 'platform', invocationKey: 'k-edit'};
  const a = make();
  const {revision} = await a.invoke('read', {}, {...who, invocationKey: 'k-read'});
  const first = await a.invoke('edit', {revision, changes: [{old: 'Hello.', new: 'Hello there.'}]}, who);
  const consistent = rows => { for (const row of rows) assert.equal(jsonText(row), JSON.stringify(row)); };
  const rowsA = a.invocationJournal();
  assert.ok(rowsA.some(row => row.key === 'k-edit'));
  consistent(rowsA);
  const before = JSON.stringify(a.invocationJournal());
  const replay = await a.invoke('edit', {revision, changes: [{old: 'Hello.', new: 'Hello there.'}]}, who);
  assert.equal(replay.replayed, true);
  for (const result of [first, replay]) for (const key of Object.keys(result)) {
    if (result[key] && typeof result[key] === 'object') result[key].mutatedByCaller = true;
    else result[key] = 'mutated';
  }
  assert.equal(JSON.stringify(a.invocationJournal()), before);
  consistent(a.invocationJournal());
  const b = make(a.invocationJournal());
  const again = await b.invoke('edit', {revision, changes: [{old: 'Hello.', new: 'Hello there.'}]}, who);
  if (again.act) again.act.mutatedByCaller = true;
  consistent(b.invocationJournal());
  assert.equal(JSON.stringify(a.invocationJournal()), before);
  const owned = admitOwnedJson({n: 1});
  jsonText({owned});
  owned.n = 2;
  assert.notEqual(jsonText({owned}), JSON.stringify({owned}));
});

test('no Door source mutates a journal output in place (outputs are replaced, never edited)', () => {
  for (const file of ['../agent/kernel.mjs', '../mcp/worker.mjs']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    const edits = source.match(/\.output(\?\.|\.)[\w$]+(\.[\w$]+|\[[^\]]+\])*\s*(=(?!=)|\+=|-=|\+\+|--)|\.output\[[^\]]+\]\s*=(?!=)|delete\s+[\w$.?]*\.output\b/g) || [];
    assert.deepEqual(edits, [], file);
  }
});

v8.setFlagsFromString('--expose-gc');
const gc = vm.runInNewContext('gc');
const retained = run => {
  gc(); gc();
  const before = process.memoryUsage().heapUsed;
  run();
  gc(); gc();
  return process.memoryUsage().heapUsed - before;
};
const big = seed => seed + 'a'.repeat(4.5 * 1024 * 1024);
test('a string larger than the whole 4 Mi-char budget is not retained by ESCAPED', () => {
  const grown = retained(() => { jsonText({s: big('e')}); });
  assert.ok(grown < 2 * 1024 * 1024, `retained ${grown} bytes`);
});
test('a piece larger than the whole 4 Mi-char budget is not retained by PIECE_CUTS', () => {
  const grown = retained(() => { for (const chunk of contentChunks([big('p')])) void chunk; });
  assert.ok(grown < 2 * 1024 * 1024, `retained ${grown} bytes`);
});
test('a string larger than the whole 4 Mi-char budget is not retained by STRING_COUNTS', () => {
  const grown = retained(() => { jsonRecord({s: big('c')}); });
  assert.ok(grown < 2 * 1024 * 1024, `retained ${grown} bytes`);
});
test('strings within the budget still produce exactly the same bytes when cached', () => {
  const text = 'x"\\\n'.repeat(3000);
  assert.equal(jsonText({text}), JSON.stringify({text}));
  assert.equal(jsonText({text}), JSON.stringify({text}));
  const chunks = [...contentChunks([text])];
  assert.deepEqual([...contentChunks([text])], chunks);
  assert.equal(chunks.join(''), text);
});

test('cached editor HMAC keys follow EDITOR_KEY_SECRET rotation', async () => {
  const {mintEditorKey, verifyEditorKey, mintEditorTicket, verifyEditorTicket} = await import('../mcp/editor-keys.mjs');
  const A = Buffer.alloc(32, 0x41).toString('base64'), B = Buffer.alloc(32, 0x42).toString('base64url');
  const now = 1760000000000, binding = {document: 'd1', connection: 'c1'};
  const key = await mintEditorKey(A, now, binding);
  assert.deepEqual(await verifyEditorKey(A, key, now, binding), {ok: true, issuedAt: now});
  assert.deepEqual(await verifyEditorKey(B, key, now, binding), {ok: false, reason: 'forged'});
  assert.equal((await verifyEditorKey(Buffer.alloc(32, 0x41).toString('base64url'), key, now, binding)).ok, true);
  const ticket = await mintEditorTicket(B, 'rpr_' + 'a'.repeat(43), {source: 'oauth', ownerId: 'o', connectionId: 'c1', scopes: [], grant: 'g'}, now);
  assert.equal(await verifyEditorTicket(A, ticket, now), null);
  assert.ok(await verifyEditorTicket(B, ticket, now));
  for (let i = 0; i < 80; i++) await mintEditorKey(Buffer.alloc(32, i).toString('base64'), now);
  assert.equal((await verifyEditorKey(A, key, now, binding)).ok, true);
  assert.equal((await verifyEditorKey(B, key, now, binding)).ok, false);
});

test('external invocationJournal() is caller-owned; readonly persist shares an owned output', async () => {
  const {createKernel, createState} = await import('../agent/kernel.mjs');
  const {isOwnedJson, ownedJsonEntry} = await import('../agent/json-value.mjs');
  let id = 0;
  const kernel = createKernel({state: createState({documentId: 'w', filename: 'w.md', text: '# T\n\nHello.\n'}),
    host: {}, clock: () => 1700000000000, mintId: p => p + ++id});
  const who = {actor: 'agent', principal: 'platform', transport: 'platform', invocationKey: 'k-read'};
  await kernel.invoke('read', {}, who);
  const external = kernel.invocationJournal();
  const before = JSON.stringify(kernel.invocationJournal());
  external[0].output.revision = 1001;
  external[0].presence = {client: 'mutated'};
  assert.equal(JSON.stringify(kernel.invocationJournal()), before);
  assert.equal(isOwnedJson(external[0].output), false);
  const shared = kernel.invocationJournal({readonly: true});
  assert.equal(isOwnedJson(shared[0].output), true);
  assert.ok(ownedJsonEntry(shared[0].output));
  shared[0].presence = {client: 'persist'};
  assert.equal(JSON.stringify(kernel.invocationJournal()), before);
  assert.equal(jsonText(shared), JSON.stringify(shared));
});

test('editPassage matches a full split for LF, CRLF, and lone CR', async () => {
  const {editPassage} = await import('../agent/edit-passage.mjs');
  const encoder = new TextEncoder();
  const reference = (text, written) => {
    const lines = text.split(/\r\n|\r|\n/), rows = [];
    let bytes = 0;
    for (const [first, last] of written) for (let line = first; line <= Math.min(last, lines.length); line++) {
      const row = line + ': ' + lines[line - 1];
      bytes += encoder.encode(row).byteLength + 1;
      if (bytes > 4096) return null;
      rows.push(row);
    }
    return rows.length ? rows.join('\n') : null;
  };
  const samples = ['line1\nline2\nline3\nline4\n', 'line1\r\nline2\r\nline3\r\n', 'line1\rline2\rline3', 'single', '',
    'a\r\nb\nc\r', Array.from({length: 500}, (_, i) => 'Line ' + (i + 1)).join('\n')];
  const spans = [[[1, 1]], [[1, 3]], [[2, 4]], [[1, 2], [4, 5]], [[498, 502]]];
  for (const sample of samples) for (const written of spans) assert.equal(editPassage(sample, written, 4096, 0), reference(sample, written));
  const widen = written => written.map(([first, last]) => [Math.max(1, first - 2), last + 2]).reduce((rows, span) => {
    const previous = rows.at(-1); if (previous && span[0] <= previous[1] + 1) previous[1] = Math.max(previous[1], span[1]); else rows.push([...span]); return rows; }, []);
  for (const sample of samples) for (const written of spans) assert.equal(editPassage(sample, written), reference(sample, widen(written)) ?? reference(sample, written));
});

test('HistorySource.fromParts splits oversized parts without changing the text', async () => {
  const {HistorySource} = await import('../kit/ledger/source.mjs');
  const text = 'a'.repeat(20000) + '😀' + 'b'.repeat(1000);
  const whole = new HistorySource(text);
  const split = HistorySource.fromParts([text.slice(0, 18000), text.slice(18000)]);
  assert.equal(split.slice(), text);
  assert.equal(split.slice(), whole.slice());
  assert.ok([...split.parts()].every(part => part.length <= 16385));
  assert.equal(HistorySource.fromParts(['', text, '']).slice(), text);
});

test('jsonRecord bytes match custodyBytes for a hand-back object', async () => {
  const {custodyBytes} = await import('../mcp/custody-wire.mjs');
  const held = {state: {text: 'Hello\n', journal: [{id: 'a', splices: [{pos: 0, removed: 0, inserted: 'Hello\n'}]}]},
    journal: [{key: 'k', output: {outcome: 'ok'}}],
    head: {documentId: 'd', capabilityHash: 'h', version: 2}, rev: 1, hash: 'abc'};
  assert.equal(jsonRecord(held).bytes, custodyBytes(held));
  const big = {text: 'x'.repeat(80000), nested: {note: 'y'.repeat(1000)}};
  assert.equal(jsonRecord(big).bytes, custodyBytes(big));
});

test('a socket connected after headless persists replays the same text and undo targets', async () => {
  const {createKernel, createState} = await import('../agent/kernel.mjs');
  const {LiveSessions} = await import('../mcp/live-session.mjs');
  let id = 0;
  const clock = () => 1700000000000;
  const mintId = p => p + ++id;
  const kernel = createKernel({state: createState({documentId: 'w', filename: 'w.md', text: 'Hello.\n'}),
    host: {retainHistory: true}, clock, mintId});
  const who = {actor: 'agent', principal: 'platform', transport: 'platform', invocationKey: 'k-edit'};
  const opened = await kernel.invoke('read', {}, {...who, invocationKey: 'k-read'});
  const first = await kernel.invoke('edit', {revision: opened.revision, changes: [{old: 'Hello.', new: 'Hello there.'}]}, who);
  assert.equal(first.outcome, 'applied');
  const second = await kernel.invoke('edit', {revision: first.revision, changes: [{old: 'there', new: 'world'}]}, {...who, invocationKey: 'k-edit-2'});
  assert.equal(second.outcome, 'applied');
  const undone = await kernel.invoke('undo', {act: second.act.id}, {...who, invocationKey: 'k-undo'});
  assert.equal(undone.outcome, 'applied');
  const after = kernel.snapshot();
  const owner = sockets => ({
    ctx: {getWebSockets: () => sockets, storage: {kv: {get() { return null; }}}},
    env: {LOCAL_PAGE: true},
    readJournal: () => [],
  });
  new LiveSessions(owner([])).prepare(after, null);
  assert.ok(after.journal.length > 1 && after.journal.every(row => row.live?.client && row.live.request));
  const doc = new LiveSessions(owner([{readyState: 1}])).document(after);
  assert.equal(doc.text, after.text);
  assert.equal(doc.gen, after.revision);
  assert.ok(doc.log.some(entry => entry.undoes?.length), 'undo row keeps its targets when the socket connects');
});

test('material written again after a real rotation reads back exactly', async () => {
  const {stubRuntime, rpc, call, editorKeyFromPage, doorReceipt} = await import('./witnesses/_hosted-lib.mjs');
  const {PROTOCOL_VERSION} = await import('../mcp/worker.mjs');
  const env = stubRuntime();
  await rpc(env, 'initialize', {protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: {name: 'cpu-caches', version: '1'}});
  const {document} = await call(env, 'open', {text: '# Material\n', filename: 'material.md'});
  const [doc] = env.__instances.values(), storage = doc.ctx.storage;
  const materialKeys = () => storage.dump().keys.filter(key => key.startsWith('material:'));
  const material = {key: 'k', results: [['job', 'x'.repeat(150000) + 'y'.repeat(150000)]]};
  await doc.persist(storage.kv.get('head'), null, undefined, false, null, material);
  const parts = storage.kv.get('head').materialParts;
  assert.ok(parts > 1);
  assert.deepEqual(doc.readMaterial(), material);
  const rotated = doorReceipt((await rpc(env, 'tools/call', {name: 'document.rotate_capability', arguments: {document, editorKey: await editorKeyFromPage(env)}})).result);
  assert.equal(rotated.outcome, 'rotated');
  assert.equal(storage.kv.get('head').materialParts, 0);
  assert.deepEqual(materialKeys(), []);
  await doc.persist(storage.kv.get('head'), null, undefined, false, null, material);
  assert.equal(storage.kv.get('head').materialParts, parts);
  assert.equal(materialKeys().length, new Set(storage.kv.get('head').materialIds).size + (storage.kv.get('head').materialSpare?.length || 0));
  assert.deepEqual(doc.readMaterial(), material);
});

test('an edit receipt shows the written lines and two either side, so the next edit needs no read', async () => {
  const {stubRuntime, appsRpc, toolValue} = await import('./witnesses/_hosted-lib.mjs');
  const env = stubRuntime();
  const text = ['# Plan', '', ...Array.from({length: 40}, (_, i) => 'Line ' + (i + 1) + ' of the plan.')].join('\n') + '\n';
  const document = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {text, filename: 'plan.md'}})).result).document;
  const result = (await appsRpc(env, 'tools/call', {name: 'edit', arguments: {document, revision: 0, changes: [{old: 'Line 20 of the plan.', new: 'Line 20, rewritten.'}]}})).result;
  const shown = result.content.map(part => part.text).join('\n');
  assert.deepEqual(toolValue(result).lines, [22]);
  assert.match(shown, /^20: Line 18 of the plan\.\n21: Line 19 of the plan\.\n22: Line 20, rewritten\.\n23: Line 21 of the plan\.\n24: Line 22 of the plan\.$/m);
  const next = toolValue((await appsRpc(env, 'tools/call', {name: 'edit', arguments: {document, revision: 1, changes: [{old: 'Line 21 of the plan.', new: 'Line 21, from the receipt.'}]}})).result);
  assert.equal(next.outcome, 'applied', 'the next edit quotes a neighbor from the receipt');
});
