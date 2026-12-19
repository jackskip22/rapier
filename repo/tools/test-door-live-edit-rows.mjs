// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {handleMcp, RapierDocument} from '../mcp/worker.mjs';
import {LIVE_PROTOCOL} from '../mcp/live-session.mjs';
import {canonicalLiveAct} from '../kernel/live-act.mjs';
import {stubRuntime, appsRpc} from './witnesses/_hosted-lib.mjs';
import {countStorage, storageDelta} from './probes/door-live-write-accounting.mjs';

class Socket {
  constructor() { this.readyState = 0; this.messages = []; this.saved = null; }
  serializeAttachment(value) { this.saved = structuredClone(value); }
  deserializeAttachment() { return structuredClone(this.saved); }
  send(raw) { if (this.readyState !== 1) throw new Error('socket_closed'); this.peer.messages.push(JSON.parse(raw)); }
  close(code, reason) { this.readyState = this.peer.readyState = 3; this.closed = {code, reason}; }
}
const NativePair = globalThis.WebSocketPair, NativeResponse = globalThis.Response;
test.before(() => {
  globalThis.Response = class extends NativeResponse {
    constructor(body, init = {}) {
      super(body, init.status === 101 ? {...init, status: 200} : init);
      if (init.status === 101) { this.webSocket = init.webSocket; Object.defineProperty(this, 'status', {value: 101}); }
    }
  };
  globalThis.WebSocketPair = class {
    constructor() { const client = new Socket(), server = new Socket(); client.peer = server; server.peer = client; return {0: client, 1: server}; }
  };
});
test.after(() => {
  globalThis.Response = NativeResponse;
  if (NativePair === undefined) delete globalThis.WebSocketPair; else globalThis.WebSocketPair = NativePair;
});

function frame(author, state, seq) {
  const insert = ['x', 'α', '\r\n', '🐈'][(seq - 1) % 4], at = state.text.length;
  const act = canonicalLiveAct({splices: [{pos: at, removed: '', inserted: insert}],
    transaction: {id: 'live-rows-' + author.id + '-' + seq, actor: author, createdAt: Date.now() + seq,
      operation: 'document.human_edit', sourceTransactionId: null, affectedBlockIds: [], reverts: null, reapplies: null}});
  return {type: 'edit', seq, gen: state.revision, splices: [{at, remove: 0, insert}], act};
}

test('live edits write no human row and the clock survives a restart', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'anonymous'});
  const source = 'Rows\r\n';
  const opened = (await appsRpc(env, 'tools/call', {name: 'open', arguments: {filename: 'rows.md', text: source}})).result;
  const live = opened?._meta?.rapier?.live;
  assert.ok(live?.key && live?.url);
  const owner = env.__instances.values().next().value, storage = owner.ctx.storage, sockets = [];
  owner.ctx.getWebSockets = () => sockets.filter(socket => socket.readyState === 1);
  owner.ctx.acceptWebSocket = socket => { socket.readyState = socket.peer.readyState = 1; sockets.push(socket); };
  const response = await handleMcp(new Request(live.url.replace(/^ws/, 'http'),
    {headers: {Upgrade: 'websocket', 'Sec-WebSocket-Protocol': LIVE_PROTOCOL + ', ' + live.key}}), env);
  assert.equal(response.status, 101);
  const client = response.webSocket, server = client.peer;
  await owner.webSocketMessage(server, JSON.stringify({type: 'hello', name: 'Editor'}));
  const author = client.messages.find(row => row.type === 'hello')?.author;
  assert.ok(author);
  const totals = countStorage(storage), state = () => owner.readState(storage.kv.get('head'));
  let expected = source;
  for (let seq = 1; seq <= 4; seq++) {
    const packet = frame(author, state(), seq), before = totals();
    await owner.webSocketMessage(server, JSON.stringify(packet));
    assert.equal(client.messages.find(row => row.type === 'ack' && row.seq === seq)?.status, 'applied');
    expected += packet.splices[0].insert;
    const delta = storageDelta(before, totals());
    assert.equal(delta.byPrefix['human:']?.writes ?? 0, 0, 'an edit that changes no human context rewrites no human row');
    assert.ok(delta.byPrefix.head?.writes >= 1, 'the head, with the clock, is written with every edit');
  }
  assert.equal(state().text, expected);
  const clock = state().clock;
  assert.ok(Number.isSafeInteger(clock) && clock > 0);
  assert.equal(storage.kv.get('head').clock, clock, 'the stored head carries the clock');
  const restarted = new RapierDocument({storage}, env);
  const reread = restarted.readState(storage.kv.get('head'));
  assert.equal(reread.text, expected, 'a restarted object reads the exact source');
  assert.equal(reread.clock, clock, 'a restarted object keeps the clock');
});

test('a live edit writes about its own size, not the history behind it', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'anonymous'});
  const source = '﻿' + 'a'.repeat(1019) + '\r\n';
  const opened = (await appsRpc(env, 'tools/call', {name: 'open', arguments: {filename: 'history.md', text: source}})).result;
  const live = opened?._meta?.rapier?.live;
  const owner = env.__instances.values().next().value, storage = owner.ctx.storage, sockets = [];
  owner.ctx.getWebSockets = () => sockets.filter(socket => socket.readyState === 1);
  owner.ctx.acceptWebSocket = socket => { socket.readyState = socket.peer.readyState = 1; sockets.push(socket); };
  const response = await handleMcp(new Request(live.url.replace(/^ws/, 'http'),
    {headers: {Upgrade: 'websocket', 'Sec-WebSocket-Protocol': LIVE_PROTOCOL + ', ' + live.key}}), env);
  const client = response.webSocket, server = client.peer;
  await owner.webSocketMessage(server, JSON.stringify({type: 'hello', name: 'Editor'}));
  const author = client.messages.find(row => row.type === 'hello')?.author;
  const totals = countStorage(storage), state = () => owner.readState(storage.kv.get('head'));
  let expected = source;
  const late = [];
  for (let seq = 1; seq <= 60; seq++) {
    const packet = frame(author, state(), seq), before = totals();
    await owner.webSocketMessage(server, JSON.stringify(packet));
    assert.equal(client.messages.find(row => row.type === 'ack' && row.seq === seq)?.status, 'applied');
    expected += packet.splices[0].insert;
    if (seq > 40) late.push(storageDelta(before, totals()).byPrefix['state:']?.valueBytes ?? 0);
  }
  assert.ok(state().journal.length >= 60);
  assert.ok(Math.max(...late) <= 3 * 32768, 'state bytes per late edit: ' + late.join(','));
  assert.equal(state().text, expected);
  const reread = new RapierDocument({storage}, env).readState(storage.kv.get('head'));
  assert.equal(reread.text, expected, 'a restarted object reads the exact source');
  assert.deepEqual(reread.journal, state().journal, 'and the exact history');
});
