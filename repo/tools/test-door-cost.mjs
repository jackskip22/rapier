// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
import {handleMcp, PROTOCOL_VERSION} from '../mcp/worker.mjs';
import {RapierLiveRelay} from '../mcp/live-relay.mjs';
import {LIVE_PROTOCOL} from '../mcp/live-session.mjs';
import {DOOR_LIMITS} from '../mcp/limits.mjs';
import {SVG_EXPORT_LIMITS, exportSvgFromMarkdown} from '../mcp/svg-export.mjs';
import {createPaintPNGCodec} from '../draw/paint-png.mjs';
import {sha256} from '../kit/ledger/hash.mjs';
import {canonicalLiveAct} from '../kernel/live-act.mjs';
import {consistentGrants} from '../mcp/oauth.mjs';
import {createDoorNotesHost} from '../mcp/notes-door.mjs';
import {meteredRuntime} from './witnesses/door-write-budget.mjs';
import {call, appsRpc, createStorage, toolValue, rateLimitBinding} from './witnesses/_hosted-lib.mjs';

function countedRuntime(overrides = {}) {
  const env = meteredRuntime({DOCUMENT_ROWS_PER_DAY: undefined, DOOR_ROWS_PER_DAY: undefined, ...overrides});
  const reads = {document: 0, documentSlots: 0, budget: 0, relay: 0};
  const seen = new WeakSet();
  const wrapReads = (ns, bucket) => {
    const get = ns.get.bind(ns);
    ns.get = id => {
      const inst = get(id), kv = inst.ctx.storage.kv;
      if (!seen.has(kv)) {
        seen.add(kv);
        const orig = kv.get.bind(kv);
        kv.get = key => {
          const v = orig(key);
          if (v !== undefined) {
            reads[bucket]++;
            if (bucket === 'document' && key !== 'head') reads.documentSlots++;
          }
          return v;
        };
      }
      return inst;
    };
  };
  wrapReads(env.DOCUMENTS, 'document');
  wrapReads(env.BUDGET, 'budget');
  const relays = new Map();
  env.LIVE_RELAY = {
    idFromName: name => name,
    get(id) {
      if (!relays.has(id)) {
        const storage = createStorage(), kv = storage.kv;
        const put = kv.put.bind(kv), del = kv.delete.bind(kv), origGet = kv.get.bind(kv);
        const setAlarm = storage.setAlarm.bind(storage), wipe = storage.deleteAll.bind(storage);
        const row = () => (env.__meter.relay ||= {rows: 0, requests: 0, puts: 0, deletes: 0, alarms: 0});
        kv.get = k => { const v = origGet(k); if (v !== undefined) reads.relay++; return v; };
        kv.put = (k, v) => { row().puts++; row().rows++; return put(k, v); };
        kv.delete = k => { if (origGet(k) !== undefined) { row().deletes++; row().rows++; } return del(k); };
        storage.setAlarm = at => { row().alarms++; row().rows++; return setAlarm(at); };
        storage.deleteAll = () => { const n = storage.dump().keys.length; row().deletes += n; row().rows += n; return wipe(); };
        const inst = new RapierLiveRelay({storage, getWebSockets: () => inst.__sockets || [], acceptWebSocket: s => (inst.__sockets ||= []).push(s)}, env);
        relays.set(id, inst);
      }
      return relays.get(id);
    },
    __relays: relays,
  };
  return {env, reads, relays};
}

class MockSocket {
  constructor() { this.readyState = 1; this.sent = []; this.saved = null; }
  serializeAttachment(v) { this.saved = structuredClone(v); }
  deserializeAttachment() { return structuredClone(this.saved); }
  send(raw) { if (this.readyState !== 1) throw new Error('closed'); this.peer.sent.push(JSON.parse(raw)); }
  close(code, reason) { this.readyState = 3; if (this.peer) this.peer.readyState = 3; this.closed = {code, reason}; }
}

function withMockWebSockets(fn) {
  const NativePair = globalThis.WebSocketPair, NativeResponse = globalThis.Response;
  globalThis.Response = class extends NativeResponse {
    constructor(body, init = {}) {
      super(body, init.status === 101 ? {...init, status: 200} : init);
      if (init.status === 101) { this.webSocket = init.webSocket; Object.defineProperty(this, 'status', {value: 101}); }
    }
  };
  globalThis.WebSocketPair = class {
    constructor() { const c = new MockSocket(), s = new MockSocket(); c.peer = s; s.peer = c; return {0: c, 1: s}; }
  };
  return Promise.resolve().then(fn).finally(() => {
    globalThis.Response = NativeResponse;
    if (NativePair === undefined) delete globalThis.WebSocketPair; else globalThis.WebSocketPair = NativePair;
  });
}

test('wrangler.jsonc retires stale live sessions, and DOOR_GOVERNOR waits for a day of the meter numbers', () => {
  const cfg = JSON.parse(readFileSync(new URL('../mcp/wrangler.jsonc', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, ''));
  assert.ok(['on', 'off'].includes(cfg.vars.DOOR_GOVERNOR));
  assert.equal(cfg.vars.LIVE_RETIRE_SESSIONS, 'on');
});

test('RapierLiveRelay enforces per-relay and account daily row budgets, cleans ciphertext on stop, expires on alarm, and bounds replay reads', async () => {
  const {env, relays} = countedRuntime({DOCUMENT_ROWS_PER_DAY: '25'});
  const id = 'a'.repeat(32), accessKey = 'A'.repeat(43), ownerKey = 'B'.repeat(43);
  const relay = env.LIVE_RELAY.get(id);
  const created = await relay.initialize({
    version: 1, id, accessHash: sha256(accessKey), ownerHash: sha256(ownerKey), ciphertext: 'C'.repeat(80),
  });
  assert.equal(created.created, true);
  assert.ok(Number.isFinite(relay.ctx.storage.kv.get('private:head').expiresAt), 'sets retention expiry');

  const client = new MockSocket(), server = new MockSocket();
  client.peer = server; server.peer = client;
  relay.__sockets = [server];
  server.serializeAttachment({id, accessHash: sha256(accessKey), client: null, sentGen: 0, helloBy: Date.now() + 15000});
  await relay.webSocketMessage(server, JSON.stringify({type: 'hello', gen: 0}));
  assert.equal(client.sent[0]?.type, 'private-hello');

  let refusedReason = null;
  for (let seq = 1; seq <= 10; seq++) {
    client.sent.length = 0;
    await relay.webSocketMessage(server, JSON.stringify({type: 'private-edit', seq, ciphertext: 'D'.repeat(80)}));
    const err = client.sent.find(m => m.type === 'error');
    if (err) { refusedReason = err.reason; break; }
  }
  assert.equal(refusedReason, 'document_write_budget');
  const rowsAfterRefusal = env.__meter.relay.rows;
  client.sent.length = 0;
  await relay.webSocketMessage(server, JSON.stringify({type: 'private-edit', seq: 99, ciphertext: 'E'.repeat(80)}));
  assert.equal(env.__meter.relay.rows, rowsAfterRefusal, 'refused relay edit writes zero rows');

  assert.ok(relay.ctx.storage.dump().keys.length > 5);
  await relay.stop(ownerKey);
  assert.deepEqual(relay.ctx.storage.dump().keys, ['private:head'], 'stop deletes stored ciphertexts and records');
  const stoppedHead = relay.ctx.storage.kv.get('private:head');
  relay.ctx.storage.kv.put('private:head', {...stoppedHead, expiresAt: Date.now() - 1});
  await relay.alarm();
  assert.deepEqual(relay.ctx.storage.dump().keys, [], 'alarm deletes expired relay completely');

  const today = new Date(Date.now()).toISOString().slice(0, 10);
  env.BUDGET.get('door-rows').ctx.storage.kv.put('door-rows', {day: today, rows: DOOR_LIMITS.doorRowsPerDay});
  const bigRelay = env.LIVE_RELAY.get('b'.repeat(32));
  const res = await bigRelay.fetch(new Request('https://rapier.internal/create', {
    method: 'POST',
    body: JSON.stringify({version: 1, id: 'b'.repeat(32), accessHash: sha256(accessKey), ownerHash: sha256(ownerKey), ciphertext: 'F'.repeat(17 * 1024 * 1024)}),
  }));
  assert.equal(res.status, 429);
  assert.equal((await res.json()).reason, 'door_write_budget');
  assert.equal(relays.get('b'.repeat(32)).ctx.storage.dump().keys.length, 0);
});

test('large cold RapierDocument open preflights door-rows and writes 0 rows when account budget is full', async () => {
  const {env} = countedRuntime();
  const today = new Date(Date.now()).toISOString().slice(0, 10);
  env.BUDGET.get('door-rows').ctx.storage.kv.put('door-rows', {day: today, rows: DOOR_LIMITS.doorRowsPerDay});
  const beforeDocRows = env.__meter.document?.rows || 0;
  const bigText = '# Cold Big\n\n' + 'A sixty-four byte line of prose to cross sixteen storage slots!\n'.repeat(12000);
  const reply = await call(env, 'open', {filename: 'huge.md', text: bigText});
  assert.equal(reply.code, 'DOOR_WRITE_BUDGET');
  assert.equal((env.__meter.document?.rows || 0) - beforeDocRows, 0);
});

test('live socket edit/presence refusals and HTTP budget refusals cause zero SQLite cache-eviction row reads', async () => {
  await withMockWebSockets(async () => {
    const {env, reads} = countedRuntime();
    const bigText = '# Hot Cache\n\n' + 'Line of content kept hot in memory across socket refusals now.\n'.repeat(6000);
    const opened = (await appsRpc(env, 'tools/call', {name: 'open', arguments: {filename: 'hot.md', text: bigText}})).result;
    const docCap = toolValue(opened).document;
    const live = opened._meta.rapier.live;
    const owner = [...env.__instances.values()].find(i => i.ctx.storage.kv.get('head')?.parts);
    const sockets = [];
    owner.ctx.getWebSockets = () => sockets.filter(s => s.readyState === 1);
    owner.ctx.acceptWebSocket = s => { s.readyState = s.peer.readyState = 1; sockets.push(s); };
    const up = await handleMcp(new Request(live.url.replace(/^ws/, 'http'), {
      headers: {Upgrade: 'websocket', 'Sec-WebSocket-Protocol': LIVE_PROTOCOL + ', ' + live.key},
    }), env);
    const client = up.webSocket, server = client.peer;
    await owner.webSocketMessage(server, JSON.stringify({type: 'hello', name: 'Tester'}));
    const author = client.sent.find(m => m.type === 'hello').author;

    const stateRef = owner.cachedState;
    assert.ok(stateRef);
    const slotsBefore = reads.documentSlots;
    for (let i = 0; i < 10; i++) {
      const badAct = canonicalLiveAct({splices: [{pos: 0, removed: '', inserted: 'x'}],
        transaction: {id: 'gap-' + i, actor: author, createdAt: Date.now(), operation: 'document.human_edit', sourceTransactionId: null, affectedBlockIds: [], reverts: null, reapplies: null}});
      await owner.webSocketMessage(server, JSON.stringify({type: 'edit', seq: 99, gen: 0, splices: [{at: 0, remove: 0, insert: 'x'}], act: badAct}));
      await owner.webSocketMessage(server, JSON.stringify({type: 'edit', seq: 1, gen: 0, splices: [{at: 0, remove: 0, insert: 'x'}], act: {id: 'bad'}}));
      await owner.webSocketMessage(server, JSON.stringify({type: 'presence', gen: 0, anchor: 99999999, head: 0}));
    }
    const slotReadDelta = reads.documentSlots - slotsBefore;
    assert.strictEqual(owner.cachedState, stateRef);
    assert.equal(slotReadDelta, 0, 'expected 0 slot re-reads across 30 refused frames, got ' + slotReadDelta);

    const head = owner.ctx.storage.kv.get('head');
    const today = new Date(Date.now()).toISOString().slice(0, 10);
    owner.ctx.storage.kv.put('head', {...head, writes: {day: today, rows: DOOR_LIMITS.documentRowsPerDay}});
    const chunksBefore = owner.writtenChunks.size;
    assert.ok(chunksBefore > 0);
    const slotsBeforeRefusedEdit = reads.documentSlots;
    const httpRefused = await call(env, 'edit', {document: docCap, revision: 0, changes: [{old: '# Hot Cache', new: '# Blocked'}]});
    assert.equal(httpRefused.code, 'DOCUMENT_WRITE_BUDGET');
    assert.equal(owner.writtenChunks.size, chunksBefore);
    assert.equal(reads.documentSlots - slotsBeforeRefusedEdit, 0, 'expected 0 slot re-reads on budget-refused edit');

    const stillReadable = await call(env, 'read', {document: docCap, lines: [1, 3]});
    assert.equal(stillReadable.outcome, 'ok');
  });
});

test('warm multi-MiB read reuses kernel snapshot facts in < 10 ms CPU and read polling cannot starve edits', async () => {
  const {env} = countedRuntime({DOCUMENT_ROWS_PER_DAY: '200'});
  const twoMb = '# Fast Read\n\n' + 'Sixty-four bytes of steady prose on each line of a large draft.\n'.repeat(32768);
  const created = await call(env, 'open', {filename: 'fast.md', text: twoMb});
  assert.ok(created.document);

  const r1 = await call(env, 'read', {document: created.document});
  const r2 = await call(env, 'read', {document: created.document, cursor: r1.next_cursor});
  assert.equal(r1.outcome, 'ok');
  assert.equal(r2.outcome, 'ok');

  for (let i = 0; i < 80; i++) {
    const res = await call(env, 'read', {document: created.document, lines: [1, 2]});
    assert.equal(res.outcome, 'ok');
  }
  const cpuSamples = [];
  for (let s = 0; s < 3; s++) {
    const c0 = process.cpuUsage();
    const fastPage = await call(env, 'read', {document: created.document, lines: [1, 40]});
    const cpuMs = (process.cpuUsage(c0).user + process.cpuUsage(c0).system) / 1000;
    assert.equal(fastPage.outcome, 'ok');
    cpuSamples.push(cpuMs);
  }
  cpuSamples.sort((a, b) => a - b);
  assert.ok(cpuSamples[1] < 10, 'warm 2 MiB read median CPU took ' + cpuSamples[1].toFixed(2) + ' ms');

  const edited = await call(env, 'edit', {document: created.document, revision: r1.revision, changes: [{old: '# Fast Read', new: '# Still Writable'}]});
  assert.equal(edited.outcome, 'applied');
});

test('non-persist paths (acceptReturn, human_message) count rows and enforce daily budget', async () => {
  const {env} = countedRuntime({DOCUMENT_ROWS_PER_DAY: '20'});
  const opened = await appsRpc(env, 'tools/call', {name: 'open', arguments: {filename: 'ret.md', text: '# Return\n'}});
  const docCap = toolValue(opened.result).document;
  const editorDoc = opened.result._meta.rapier.editorDocument;
  const editorKey = opened.result._meta.rapier.editorKey;
  const transport = opened.result._meta.rapier.editorTransport;

  const shown = await call(env, 'show', {document: docCap, target: 'return'});
  assert.ok(shown.return_url);
  const owner = [...env.__instances.values()].find(i => i.ctx.storage.kv.get('head')?.parts);
  const today = new Date(Date.now()).toISOString().slice(0, 10);
  owner.ctx.storage.kv.put('head', {...owner.ctx.storage.kv.get('head'), writes: {day: today, rows: 20}});

  const beforeRows = env.__meter.document.rows;
  const retRes = await handleMcp(new Request(shown.return_url, {
    method: 'POST',
    headers: {'Content-Type': 'text/markdown; charset=utf-8', 'X-Rapier-Name': 'back.md'},
    body: 'Returned body that exceeds daily row budget.',
  }), env);
  assert.equal(retRes.status, 429);
  assert.equal(env.__meter.document.rows, beforeRows);

  const msgRes = await handleMcp(new Request(transport.url, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': PROTOCOL_VERSION, Authorization: 'Bearer ' + transport.ticket},
    body: JSON.stringify({jsonrpc: '2.0', id: 'hm1', method: 'tools/call', params: {name: 'document.human_message', arguments: {document: editorDoc, editorKey, text: 'hi'}, _meta: {'rapier/editorKey': editorKey}}}),
  }), env);
  const msgBody = await msgRes.json();
  assert.equal(msgBody.result?.isError, true);
  assert.equal(toolValue(msgBody.result).code, 'DOCUMENT_WRITE_BUDGET');
  assert.equal(env.__meter.document.rows, beforeRows);
});

test('SVG server export refuses oversized raster dimensions before 96 MiB buffer allocation', async () => {
  const pngHeader = new Uint8Array(57);
  const view = new DataView(pngHeader.buffer);
  pngHeader.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  view.setUint32(8, 13);
  view.setUint32(12, 0x49484452);
  view.setUint32(16, 4000);
  view.setUint32(20, 4000);
  pngHeader[24] = 8; pngHeader[25] = 6;
  const b64 = Buffer.from(pngHeader).toString('base64');
  const res = await exportSvgFromMarkdown({text: `![big](data:image/png;base64,${b64})\n`, filename: 'big.md', docKind: 'markdown'});
  assert.equal(res.reason, 'export_render_unavailable');

  const smallPng = await createPaintPNGCodec().compressed({width: 16, height: 16, data: new Uint8Array(16 * 16 * 4).fill(200)});
  const ok = await exportSvgFromMarkdown({text: `![ok](${smallPng})\n`, filename: 'ok.md', docKind: 'markdown'});
  assert.equal(ok.mimeType, 'image/svg+xml');
  assert.ok(SVG_EXPORT_LIMITS.pixels <= 2048 * 1024);
});

test('RapierBudget /take bounds idempotency receipts to 256 and notifications/cancelled is rate-limited', async () => {
  const {env} = countedRuntime({MODEL_CALLS: rateLimitBinding(4)});
  const budgetObj = env.BUDGET.get(env.BUDGET.idFromName('test-bucket'));
  for (let i = 0; i < 310; i++) {
    const res = await budgetObj.fetch(new Request('https://rapier.internal/take', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({takeId: 'take_' + i, limit: 1000, windowMs: 60000}),
    }));
    assert.equal(res.status, 200);
  }
  const storedReceipts = budgetObj.ctx.storage.kv.get('receipts');
  assert.equal(storedReceipts.length, 256);

  const initRes = await handleMcp(new Request('https://rapier.example/mcp', {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': PROTOCOL_VERSION},
    body: JSON.stringify({jsonrpc: '2.0', id: 'init-1', method: 'initialize', params: {protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: {name: 'probe', version: '1'}}}),
  }), env);
  const sessionId = initRes.headers.get('Mcp-Session-Id');
  assert.ok(sessionId);
  const replies = await Promise.all(Array.from({length: 8}, (_, i) => handleMcp(new Request('https://rapier.example/mcp', {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': PROTOCOL_VERSION, 'Mcp-Session-Id': sessionId},
    body: JSON.stringify({jsonrpc: '2.0', method: 'notifications/cancelled', params: {requestId: 'req-' + i}}),
  }), env)));
  const limited = replies.filter(r => r.status === 429).length;
  assert.equal(limited, 4, 'notifications/cancelled hits 429 rate limit');
});

test('/notes/grant enforces per-IP hourly limit so unauthenticated floods cannot exhaust OAUTH_KV', async () => {
  const {env} = countedRuntime();
  let got429 = false;
  for (let i = 0; i < DOOR_LIMITS.consentsPerAddressPerHour + 4; i++) {
    const res = await handleMcp(new Request('https://rapier.example/notes/grant', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Origin: 'https://rapier.example', 'CF-Connecting-IP': '198.51.100.42'},
      body: JSON.stringify({}),
    }), env);
    if (res.status === 429) { got429 = true; break; }
  }
  assert.equal(got429, true);
});
