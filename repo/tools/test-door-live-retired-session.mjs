// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createLiveClient} from '../editor/live-session.mjs';
import {handleMcp} from '../mcp/worker.mjs';
import {LIVE_PROTOCOL} from '../mcp/live-session.mjs';
import {canonicalLiveAct} from '../kernel/live-act.mjs';
import {authoredBasis} from '../kit/ledger/transport.mjs';
import {exportLedger, readLedger} from '../kit/ledger/format.mjs';
import {textRoot, rootAfter} from '../kit/ledger/hash.mjs';
import {_rapierTransformSplices as transformSplices} from '../kit/ledger/journal-records.mjs';
import {stubRuntime, appsRpc} from './witnesses/_hosted-lib.mjs';

const copy = value => structuredClone(value);
class ServerSocket {
  constructor() { this.readyState = 0; this.messages = []; this.saved = null; }
  serializeAttachment(value) { this.saved = copy(value); }
  deserializeAttachment() { return copy(this.saved); }
  send(raw) { if (this.readyState === 1) this.peer.messages.push(JSON.parse(raw)); }
  close() { this.readyState = this.peer.readyState = 3; }
}
const native = {Response: globalThis.Response, WebSocketPair: globalThis.WebSocketPair};
test.before(() => {
  globalThis.Response = class extends native.Response {
    constructor(body, init = {}) {
      super(body, init.status === 101 ? {...init, status: 200} : init);
      if (init.status === 101) { this.webSocket = init.webSocket; Object.defineProperty(this, 'status', {value: 101}); }
    }
  };
  globalThis.WebSocketPair = class {
    constructor() { const client = new ServerSocket(), server = new ServerSocket(); client.peer = server; server.peer = client; return {0: client, 1: server}; }
  };
});
test.after(() => { globalThis.Response = native.Response; globalThis.WebSocketPair = native.WebSocketPair; });

for (const mode of ['plain', 'typing', 'undo', 'redo', 'undo-restart', 'restart']) test('a peer whose session was retired while offline rejoins with each word exactly once and Undo intact (' + mode + ')', async () => {
  const source = 'one two.\n';
  const env = stubRuntime({FIXTURE_KIND: 'anonymous'});
  const opened = (await appsRpc(env, 'tools/call', {name: 'open', arguments: {filename: 'retired.md', text: source}})).result;
  const live = opened._meta.rapier.live, owner = [...env.__instances.values()][0], ctx = owner.ctx, sockets = [];
  ctx.getWebSockets = () => sockets.filter(socket => socket.readyState === 1);
  ctx.acceptWebSocket = socket => { socket.readyState = socket.peer.readyState = 1; sockets.push(socket); };
  const serverState = () => owner.readState(ctx.storage.kv.get('head'));
  const upgrade = async () => {
    const response = await handleMcp(new Request(live.url.replace(/^ws/, 'http'),
      {headers: {Upgrade: 'websocket', 'Sec-WebSocket-Protocol': LIVE_PROTOCOL + ', ' + live.key}}), env);
    assert.equal(response.status, 101);
    return response.webSocket.peer;
  };
  const deliver = async (server, value) => {
    const from = server.peer.messages.length;
    await owner.webSocketMessage(server, JSON.stringify(value));
    return server.peer.messages.slice(from);
  };

  const ui = {source, revision: 0, root: textRoot(source), records: []}, metadata = {filename: 'retired.md', docKind: 'markdown'};
  const snapshot = () => ({source: ui.source, ledger: exportLedger({text: ui.source, metadata, records: ui.records,
    documentAuthority: serverState().documentId, revision: ui.revision, root: ui.root, complete: true})});
  const install = value => {
    const checked = readLedger(value.ledger, value.source ?? value.text);
    ui.source = checked.text; ui.revision = checked.revision; ui.root = checked.root; ui.records = copy(checked.ledger.records);
  };
  const ada = {status: {}, ready: [], projects: [], wire: null, cache: {value: null}, serial: 0};
  class BufferedSocket {
    constructor() { this.readyState = 1; this.frames = []; ada.wire = this; }
    send(raw) { this.frames.push(JSON.parse(raw)); }
    close(code = 1000, reason = '') { if (this.readyState === 3) return; this.readyState = 3; this.server?.close(); return this.onclose?.({code, reason}); }
  }
  const makeClient = () => createLiveClient({socket: BufferedSocket, clock: () => 1700000000100, timer: () => 0, cancelTimer: () => {},
    store: {read: async () => copy(ada.cache.value), write: async value => { ada.cache.value = copy(value); }, close: async () => {}},
    post(value) {
      if (value.type === 'status') ada.status = copy(value);
      if (value.type === 'ready') ada.ready.push(value);
      if (value.type === 'project') ada.projects.push(value);
    }});
  ada.client = makeClient();
  const mount = async () => {
    for (const value of ada.ready.splice(0)) { install(value); await ada.client.loaded({revision: ui.revision, root: ui.root, ledger: snapshot().ledger}); }
  };
  const drain = async () => {
    for (let count = 0; ada.projects.length && count < 16; count++) {
      const value = ada.projects.shift();
      if (value.atLocal !== ada.serial || value.before !== ui.source) { await ada.client.projected({id: value.id, ok: false}); continue; }
      install(value);
      await ada.client.projected({id: value.id, ok: true, revision: ui.revision, root: ui.root, ledger: value.ledger});
    }
  };
  let sent = 0;
  const step = async () => {
    const frame = ada.wire.frames[sent++];
    for (const reply of await deliver(ada.wire.server, frame)) await ada.wire.onmessage({data: JSON.stringify(reply)});
    await mount(); await drain();
  };
  const pump = async () => {
    for (let rounds = 0; rounds < 32 && ada.wire.readyState === 1 && sent < ada.wire.frames.length; rounds++) await step();
  };
  const connectOnly = async () => {
    const server = await upgrade();
    ada.wire.server = server; sent = 0;
    await ada.wire.onopen();
  };
  const open = async () => { await connectOnly(); await pump(); };
  const type = async (inserted, at) => {
    const rows = [{pos: at, removed: '', inserted}], beforeHash = ui.root, baseRevision = ui.revision;
    ui.source = transformSplices(ui.source, rows); ui.root = rows.reduce(rootAfter, ui.root); ui.revision++;
    const record = {splices: rows, beforeHash, afterHash: ui.root, transaction: {
      id: 'ada-' + inserted, actor: copy(ada.status.author), documentAuthority: serverState().documentId, baseRevision,
      revision: ui.revision, operation: 'document.edit-block', createdAt: 1700000000200 + ui.revision, transport: 'platform',
      requestId: null, sourceTransactionId: null, parent: ui.records.at(-1)?.transaction.id || null, reverts: null,
      reapplies: null, affectedBlockIds: []}};
    ui.records.push(record);
    await ada.client.local({serial: ++ada.serial, id: record.transaction.id, splices: rows, journal: record,
      revision: ui.revision, root: ui.root, baseRevision, beforeRoot: beforeHash});
  };

  await ada.client.start({...live, name: 'Ada'});
  await mount(); await open();
  assert.equal(ada.status.error, '');
  const adaClient = ada.cache.value.client;
  assert.match(adaClient, /^peer_/);
  await ada.wire.close(1006, 'offline');

  await type('A', 3); await type('B', 4);
  assert.equal(ada.cache.value.pending.length, 2);
  const bea = await upgrade();
  const beaHello = (await deliver(bea, {type: 'hello', name: 'Bea'})).find(row => row.type === 'hello');
  const before = serverState();
  const beaAct = canonicalLiveAct({splices: [{pos: 0, removed: '', inserted: 'R'}], transaction: {id: 'bea-R', actor: beaHello.author,
    createdAt: 1700000000300, operation: 'document.edit-block', sourceTransactionId: null, affectedBlockIds: [], reverts: null, reapplies: null}},
  {source: before.text, basis: authoredBasis(before.journal.map(row => ({transaction: row, splices: row.splices, ...(row.authored ? {authored: row.authored} : {})})))});
  const beaAck = (await deliver(bea, {type: 'edit', seq: 1, gen: before.revision, splices: [{at: 0, remove: 0, insert: 'R'}], act: beaAct}))
    .find(row => row.type === 'ack');
  assert.equal(beaAck?.status, 'applied');

  const head = ctx.storage.kv.get('head'), state = copy(serverState());
  assert.equal(state.journal.some(row => row.live?.client === adaClient), false);
  state.live.sessions = state.live.sessions.filter(row => row.client !== adaClient);
  await owner.persist(head, state, owner.readJournal());
  owner.cachedState = null;

  let words = 'AB', acts = 'AB';
  await ada.client.reconnect();
  if (mode === 'plain') await open();
  else {
    await connectOnly(); await step();
    assert.equal(ada.wire.frames.at(-1).type, 'hello');
    assert.equal(ada.wire.frames.at(-1).client, undefined, 'the page asks for a new identity');
    assert.deepEqual([ada.cache.value.rejoin, ada.cache.value.token], [adaClient, null], 'the page waits for a new identity');
    if (mode === 'typing') { await type('C', 5); words = acts = 'ABC'; await pump(); }
    const known = new Set([...ada.cache.value.log, ...ada.cache.value.pending].map(row => row.actId));
    assert.deepEqual(ui.records.map(row => row.transaction.id).filter(id => !known.has(id)), [], 'every act on the page is known');
    if (['undo', 'redo', 'undo-restart'].includes(mode)) {
      assert.equal(ada.status.canUndo, true, 'the editor offers Undo while the page waits');
      await ada.client.undo({id: 'undo-wait'});
      words = 'A';
      assert.equal(ada.cache.value.pending.every(row => !row.references), true, 'no Undo is left naming acts by id only');
      if (mode === 'redo') {
        assert.equal(ada.status.canRedo, true, 'the editor offers Redo while the page waits');
        await ada.client.undo({id: 'redo-wait', redo: true});
        words = 'AB';
      }
      if (mode !== 'undo-restart') await pump();
    }
    if (mode === 'restart' || mode === 'undo-restart') {
      await ada.wire.close(1006, 'page closed');
      await ada.client.close();
      const local = snapshot();
      ada.client = makeClient(); ada.serial = 0;
      await ada.client.start({...live, name: 'Ada', local});
      assert.equal(ada.ready.at(-1)?.source, ui.source, 'the restarted page shows the person\'s own words');
      await mount(); await open();
    }
  }
  assert.notEqual(ada.status.state, 'stopped', 'a retired session must not stop the peer: ' + ada.status.error);
  assert.equal(ada.status.error, '');
  const after = serverState();
  assert.equal(after.text, 'Rone' + words + ' two.\n', 'each offline word lands once, after Bea\'s edit');
  const adaActs = after.journal.filter(row => row.id.startsWith('ada-')).map(row => row.id);
  assert.deepEqual(adaActs, [...acts].map(word => 'ada-' + word), 'each of Ada\'s acts is in the journal exactly once');
  const rows = after.journal.filter(row => row.id.startsWith('ada-'));
  assert.deepEqual(rows.map(row => [row.author.name, row.author.id === adaClient, row.createdAt]),
    [...acts].map((_, index) => ['Ada', false, 1700000000201 + index]), 'Ada\'s acts keep her name and times under her new session');
  assert.equal(ui.source, after.text, 'the page shows the Door\'s text');
  assert.equal(ada.cache.value.pending.length, 0, 'nothing is left owed');
  assert.equal(ada.cache.value.text, after.text);

  const last = ['undo', 'undo-restart'].includes(mode) ? 'A' : 'B';
  await ada.client.undo({id: 'undo-1', target: {actId: 'ada-' + last}});
  await pump();
  assert.equal(serverState().text, 'Rone' + words.replace(last, '') + ' two.\n', 'Undo takes back exactly that word');
  assert.equal(ada.status.error, '');
  await ada.client.close();
});
