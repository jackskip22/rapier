import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import * as RapierLedger from '../kit/rapier-ledger.mjs';
import {declarations} from './check-satellite-support.mjs';
import {createLiveClient} from '../editor/live-session.mjs';
import {handleMcp} from '../mcp/worker.mjs';
import {LIVE_PROTOCOL} from '../mcp/live-session.mjs';
import {canonicalLiveAct} from '../kernel/live-act.mjs';
import {authoredBasis} from '../kit/ledger/transport.mjs';
import {exportLedger, readLedger} from '../kit/ledger/format.mjs';
import {textRoot, rootAfter} from '../kit/ledger/hash.mjs';
import {_rapierTransformSplices as transformSplices} from '../kit/ledger/journal-records.mjs';
import {stubRuntime, appsRpc, modernRpc, editorKeyFromPage, toolValue} from './witnesses/_hosted-lib.mjs';

const copy = value => structuredClone(value);
const browserSource = readFileSync(new URL('../agent/browser.js', import.meta.url), 'utf8');
const carrier = vm.createContext({RapierLedger, structuredClone});
vm.runInContext(declarations(browserSource, ['remoteJournal', 'remoteLedger']), carrier);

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
    constructor() {
      const client = new ServerSocket(), server = new ServerSocket();
      client.peer = server; server.peer = client;
      return {0: client, 1: server};
    }
  };
});
test.after(() => { globalThis.Response = native.Response; globalThis.WebSocketPair = native.WebSocketPair; });

async function setupDoor(source = '# Plan\n\nAlpha.\n\nBeta.\n\nGamma.\n') {
  const env = stubRuntime({FIXTURE_KIND: 'anonymous'});
  const opened = (await appsRpc(env, 'tools/call', {name: 'open', arguments: {filename: 'plan.md', text: source}})).result;
  const document = toolValue(opened).document;
  const live = opened._meta.rapier.live;
  const editorKey = await editorKeyFromPage(env, document);
  const owner = [...env.__instances.values()][0], ctx = owner.ctx, sockets = [];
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
  const agentEdit = async (oldText, newText, name = 'planner-agent') => {
    const rev = serverState().revision;
    const reply = await modernRpc(env, 'tools/call', {name: 'edit',
      arguments: {document, revision: rev, changes: [{old: oldText, new: newText}]}},
      {clientInfo: {name, version: '1'}});
    assert.notEqual(reply.result?.isError, true, JSON.stringify(reply));
    return toolValue(reply.result);
  };
  const httpSync = async () => {
    const synced = (await appsRpc(env, 'tools/call', {name: 'document.sync', arguments: {document, editorKey}})).result;
    assert.notEqual(synced?.isError, true, JSON.stringify(synced));
    return synced._meta.rapier.snapshot;
  };
  const httpCommit = async (expectedRevision, beforeText, record) => {
    const nextText = transformSplices(beforeText, record.splices);
    const committed = (await appsRpc(env, 'tools/call', {name: 'document.commit', arguments: {
      document, editorKey, expectedRevision, text: nextText, filename: 'plan.md', docKind: 'markdown',
      commitId: record.transaction.id,
      acts: [{id: record.transaction.id, author: {...record.transaction.actor},
        createdAt: record.transaction.createdAt, operation: record.transaction.operation,
        baseRevision: record.transaction.baseRevision, revision: record.transaction.revision,
        splices: record.splices, affectedBlockIds: record.transaction.affectedBlockIds || []}],
    }})).result;
    assert.notEqual(committed?.isError, true, JSON.stringify(committed));
    return committed._meta.rapier.snapshot;
  };
  return {env, document, live, editorKey, owner, serverState, upgrade, deliver, agentEdit, httpSync, httpCommit};
}

function makeEditorHarness(door, source) {
  const metadata = {filename: 'plan.md', docKind: 'markdown'};
  const ui = {source, revision: 0, root: textRoot(source), records: []};
  const page = {ui, status: {}, ready: [], projects: [], wire: null, cache: {value: null}, serial: 0, mounted: false, clock: 1700000000100};
  const snapshot = () => ({source: ui.source, ledger: exportLedger({text: ui.source, metadata, records: ui.records,
    documentAuthority: door.serverState().documentId, revision: ui.revision, root: ui.root, complete: true})});
  const install = value => {
    const checked = readLedger(value.ledger, value.source ?? value.text);
    ui.source = checked.text; ui.revision = checked.revision; ui.root = checked.root; ui.records = copy(checked.ledger.records);
  };
  class BufferedSocket {
    constructor() { this.readyState = 1; this.frames = []; page.wire = this; }
    send(raw) { this.frames.push(JSON.parse(raw)); }
    close(code = 1000, reason = '') {
      if (this.readyState === 3) return;
      this.readyState = 3; this.server?.close();
      return this.onclose?.({code, reason});
    }
  }
  const makeClient = () => {
    page.mounted = false; page.serial = 0; page.ready = []; page.projects = [];
    page.client = createLiveClient({
      socket: BufferedSocket,
      clock: () => ++page.clock,
      timer: () => 0,
      cancelTimer: () => {},
      store: {read: async () => copy(page.cache.value), write: async value => { page.cache.value = copy(value); }, close: async () => {}},
      post(value) {
        if (value.type === 'status') page.status = copy(value);
        if (value.type === 'ready') page.ready.push(value);
        if (value.type === 'project') page.projects.push(value);
      },
    });
    return page.client;
  };
  const mount = async () => {
    for (const value of page.ready.splice(0)) {
      install(value);
      page.mounted = true;
      await page.client.loaded({revision: ui.revision, root: ui.root, ledger: snapshot().ledger});
    }
  };
  const drain = async () => {
    for (let count = 0; page.projects.length && count < 16; count++) {
      const value = page.projects.shift();
      if (value.atLocal !== page.serial || value.before !== ui.source) {
        await page.client.projected({id: value.id, ok: false});
        continue;
      }
      install(value);
      await page.client.projected({id: value.id, ok: true, revision: ui.revision, root: ui.root, ledger: value.ledger});
    }
  };
  let sent = 0;
  const step = async () => {
    const frame = page.wire.frames[sent++];
    for (const reply of await door.deliver(page.wire.server, frame)) await page.wire.onmessage({data: JSON.stringify(reply)});
    await mount();
    await drain();
  };
  const pump = async () => {
    await mount();
    await drain();
    for (let rounds = 0; rounds < 32 && page.wire?.readyState === 1 && sent < page.wire.frames.length; rounds++) await step();
  };
  const open = async () => {
    await mount();
    if (!page.wire || page.status.state === 'stopped') return;
    page.wire.server = await door.upgrade();
    sent = 0;
    await page.wire.onopen();
    await pump();
  };
  const appendLocal = (inserted, at, actor) => {
    const rows = [{pos: at, removed: '', inserted}], beforeHash = ui.root, baseRevision = ui.revision;
    const next = transformSplices(ui.source, rows);
    assert.notEqual(next, null);
    ui.source = next; ui.root = rows.reduce(rootAfter, ui.root); ui.revision++;
    const record = {splices: rows, beforeHash, afterHash: ui.root, transaction: {
      id: 'human-' + ui.revision + '-' + Math.abs(page.clock),
      actor: copy(actor),
      documentAuthority: door.serverState().documentId,
      baseRevision,
      revision: ui.revision,
      operation: 'document.edit-block',
      createdAt: ++page.clock,
      transport: 'platform',
      requestId: null,
      sourceTransactionId: null,
      parent: ui.records.at(-1)?.transaction.id || null,
      reverts: null,
      reapplies: null,
      affectedBlockIds: [],
    }};
    ui.records.push(record);
    return record;
  };
  const typeLive = async (inserted, at) => {
    const record = appendLocal(inserted, at, page.status.author);
    await page.client.local({serial: ++page.serial, id: record.transaction.id, splices: record.splices, journal: record,
      revision: ui.revision, root: ui.root, baseRevision: record.transaction.baseRevision, beforeRoot: record.beforeHash});
  };
  const applyHttpSnapshot = snap => {
    const ledger = copy(carrier.remoteLedger(snap, null));
    install({ledger, source: snap.text});
    return ledger;
  };
  return {page, ui, snapshot, install, makeClient, mount, drain, open, pump, appendLocal, typeLive, applyHttpSnapshot};
}

for (const mode of ['reload-with-baseline', 'reload-resume', 'http-fallback-peer-and-agent']) {
  test('a page that rejoins after reload or HTTP fallback takes Door-vouched records in order, stays live, and keeps unsent typing (' + mode + ')', async () => {
    const initial = '# Plan\n\nAlpha.\n\nBeta.\n\nGamma.\n';
    const door = await setupDoor(initial);
    const h = makeEditorHarness(door, initial);

    h.makeClient();
    await h.page.client.start({...door.live, requestedId: door.serverState().documentId, filename: 'plan.md', name: 'Ada'});
    await h.open();
    assert.equal(h.page.status.state, 'live');
    assert.equal(h.page.status.error, '');

    await h.typeLive(' first', initial.indexOf('Alpha.') + 5);
    await h.pump();
    assert.equal(h.page.status.pending, 0);
    const baselineGen = h.page.cache.value.gen;
    assert.equal(baselineGen, 1);

    await h.page.wire.close(1006, 'offline');
    await h.page.client.close();

    const firstAgent = await door.agentEdit('Beta.', 'Beta updated by agent one.');
    assert.equal(firstAgent.outcome, 'applied');
    let peerActId = null;
    if (mode === 'http-fallback-peer-and-agent') {
      const bea = await door.upgrade();
      const beaHello = (await door.deliver(bea, {type: 'hello', name: 'Bea'})).find(row => row.type === 'hello');
      const cur = door.serverState();
      const pos = cur.text.indexOf('Alpha first.') + 'Alpha first'.length;
      const beaAct = canonicalLiveAct({
        splices: [{pos, removed: '', inserted: ' and Bea'}],
        transaction: {id: 'bea-1', actor: beaHello.author, createdAt: 1700000000900,
          operation: 'document.edit-block', sourceTransactionId: null, affectedBlockIds: [], reverts: null, reapplies: null},
      }, {source: cur.text, basis: authoredBasis(cur.journal.map(row => ({transaction: row, splices: row.splices, ...(row.authored ? {authored: row.authored} : {})})))});
      const ack = (await door.deliver(bea, {type: 'edit', seq: 1, gen: cur.revision,
        splices: [{at: pos, remove: 0, insert: ' and Bea'}], act: beaAct})).find(row => row.type === 'ack');
      assert.equal(ack?.status, 'applied');
      peerActId = 'bea-1';
    }
    const secondAgent = await door.agentEdit('Beta updated by agent one.', 'Beta refined by agent two.');
    assert.equal(secondAgent.outcome, 'applied');

    const httpSnap = await door.httpSync();
    const held = h.applyHttpSnapshot(httpSnap);

    const unsentActor = mode === 'reload-resume' ? h.page.cache.value.author : {kind: 'human', id: 'local'};
    const firstUnsent = h.appendLocal(' unsent-one', h.ui.source.indexOf('Gamma.') + 5, unsentActor);
    const secondUnsent = h.appendLocal(' unsent-two', h.ui.source.indexOf('Gamma unsent-one.') + 'Gamma unsent-one'.length, unsentActor);

    let concurrentAgent = null;
    if (mode === 'http-fallback-peer-and-agent') {
      concurrentAgent = await door.agentEdit('# Plan', '# Plan Live');
      assert.equal(concurrentAgent.outcome, 'applied');
    }

    const local = h.snapshot();
    const baseline = mode === 'reload-resume' ? undefined : {
      documentId: httpSnap.documentId,
      gen: httpSnap.revision,
      source: httpSnap.text,
      ledger: held,
    };

    h.makeClient();
    await h.page.client.start({...door.live, requestedId: httpSnap.documentId, filename: 'plan.md', name: 'Ada',
      local, ...(baseline ? {baseline} : {})});
    await h.open();

    assert.equal(h.page.status.error, '');
    assert.equal(h.page.status.state, 'live');
    assert.equal(h.page.status.ready, true);
    assert.equal(h.page.status.pending, 0);

    const finalState = door.serverState();
    assert.equal(h.ui.source, finalState.text);
    assert.match(finalState.text, /Beta refined by agent two\./);
    assert.match(finalState.text, /Gamma unsent-one unsent-two\./);
    if (peerActId) assert.match(finalState.text, /Alpha first and Bea\./);
    if (concurrentAgent) assert.match(finalState.text, /^# Plan Live/);

    const expectedOrder = [
      h.page.cache.value.log[0].actId,
      firstAgent.act,
      ...(peerActId ? [peerActId] : []),
      secondAgent.act,
      ...(concurrentAgent ? [concurrentAgent.act] : []),
      firstUnsent.transaction.id,
      secondUnsent.transaction.id,
    ];
    assert.deepEqual(finalState.journal.map(row => row.id), expectedOrder);
    assert.deepEqual(h.ui.records.map(row => row.transaction.id), expectedOrder);

    await h.typeLive(' live-again', h.ui.source.length - 1);
    await h.pump();
    assert.equal(h.page.status.state, 'live');
    assert.equal(h.page.status.pending, 0);
    assert.match(door.serverState().text, /live-again/);

    await h.page.client.undo({id: 'undo-unsent', target: {actId: secondUnsent.transaction.id}});
    await h.pump();
    assert.equal(h.page.status.error, '');
    assert.doesNotMatch(door.serverState().text, /unsent-two/);
    assert.match(door.serverState().text, /unsent-one/);

    await h.page.client.close();
  });
}

test('HTTP fallback after an agent edit lands ahead of an offline queued act rejoins cleanly and keeps newer unsent typing', async () => {
  const initial = '# Notes\n\nFirst line.\n\nSecond line.\n';
  const door = await setupDoor(initial);
  const h = makeEditorHarness(door, initial);

  h.makeClient();
  await h.page.client.start({...door.live, requestedId: door.serverState().documentId, filename: 'plan.md', name: 'Ada'});
  await h.open();
  assert.equal(h.page.status.state, 'live');

  await h.page.wire.close(1006, 'dropped');
  await h.typeLive(' offline', initial.indexOf('First line.') + 'First line'.length);
  assert.equal(h.page.cache.value.pending.length, 1);
  const queuedRecord = copy(h.ui.records.at(-1));
  await h.page.client.close();

  const agentAct = await door.agentEdit('Second line.', 'Second line from agent.');
  assert.equal(agentAct.outcome, 'applied');

  const committedSnap = await door.httpCommit(0, initial, queuedRecord);
  const held = h.applyHttpSnapshot(committedSnap);

  const unsent = h.appendLocal(' after-fallback', h.ui.source.indexOf('Second line from agent.') + 'Second line from agent'.length,
    {kind: 'human', id: 'local'});
  const local = h.snapshot();

  h.makeClient();
  await h.page.client.start({
    ...door.live,
    requestedId: committedSnap.documentId,
    filename: 'plan.md',
    name: 'Ada',
    local,
    baseline: {documentId: committedSnap.documentId, gen: committedSnap.revision, source: committedSnap.text, ledger: held},
  });
  await h.open();

  assert.equal(h.page.status.error, '');
  assert.equal(h.page.status.state, 'live');
  assert.equal(h.page.status.pending, 0);
  const finalState = door.serverState();
  assert.equal(h.ui.source, finalState.text);
  assert.deepEqual(finalState.journal.map(row => row.id), [agentAct.act, queuedRecord.transaction.id, unsent.transaction.id]);
  assert.deepEqual(h.ui.records.map(row => row.transaction.id), [agentAct.act, queuedRecord.transaction.id, unsent.transaction.id]);

  await h.page.client.close();
});

for (const fault of ['swapped-order', 'tampered-digest', 'tampered-author', 'uncommitted-record']) {
  test('recovery refuses post-baseline records when the Door journal does not vouch for them (' + fault + ')', async () => {
    const initial = '# Check\n\nOne.\n\nTwo.\n\nThree.\n';
    const door = await setupDoor(initial);
    const h = makeEditorHarness(door, initial);

    h.makeClient();
    await h.page.client.start({...door.live, requestedId: door.serverState().documentId, filename: 'plan.md', name: 'Ada'});
    await h.open();
    await h.typeLive(' base', initial.indexOf('One.') + 3);
    await h.pump();
    await h.page.wire.close(1006, 'offline');
    await h.page.client.close();

    const beforeStore = copy(h.page.cache.value);

    if (fault !== 'uncommitted-record') {
      await door.agentEdit('Two.', 'Two A.');
      await door.agentEdit('Three.', 'Three B.');
    }

    const snap = await door.httpSync();
    const baseLedger = copy(carrier.remoteLedger(snap, null));
    let tamperedRecords = copy(baseLedger.records);
    let tamperedText = snap.text;

    if (fault === 'swapped-order') {
      const prefixRow = tamperedRecords[0];
      const second = copy(tamperedRecords[2]);
      const first = copy(tamperedRecords[1]);
      let root = prefixRow.afterHash;
      let text = transformSplices(initial, prefixRow.splices);
      const posThree = text.indexOf('Three.');
      second.splices = [{pos: posThree, removed: 'Three.', inserted: 'Three B.'}];
      second.beforeHash = root;
      second.afterHash = root = second.splices.reduce(rootAfter, root);
      second.transaction.baseRevision = 1;
      second.transaction.revision = 2;
      second.transaction.parent = prefixRow.transaction.id;
      delete second.authored;
      text = transformSplices(text, second.splices);

      const posTwo = text.indexOf('Two.');
      first.splices = [{pos: posTwo, removed: 'Two.', inserted: 'Two A.'}];
      first.beforeHash = root;
      first.afterHash = root = first.splices.reduce(rootAfter, root);
      first.transaction.baseRevision = 2;
      first.transaction.revision = 3;
      first.transaction.parent = second.transaction.id;
      delete first.authored;
      tamperedText = transformSplices(text, first.splices);
      tamperedRecords = [prefixRow, second, first];
    } else if (fault === 'tampered-digest') {
      const last = tamperedRecords.at(-1);
      const beforeLast = transformSplices(snap.text, last.splices, true);
      last.splices = [{pos: beforeLast.indexOf('Three.'), removed: 'Three.', inserted: 'Three TAMPERED.'}];
      last.afterHash = last.splices.reduce(rootAfter, last.beforeHash);
      delete last.authored;
      tamperedText = transformSplices(beforeLast, last.splices);
    } else if (fault === 'tampered-author') {
      tamperedRecords.at(-1).transaction.actor = {kind: 'agent', id: 'forged-agent', name: 'forged'};
    } else if (fault === 'uncommitted-record') {
      const pos = tamperedText.indexOf('Two.');
      const splices = [{pos, removed: 'Two.', inserted: 'Two forged.'}];
      const beforeHash = baseLedger.head.root;
      const afterHash = splices.reduce(rootAfter, beforeHash);
      tamperedText = transformSplices(tamperedText, splices);
      tamperedRecords.push({
        beforeHash,
        afterHash,
        splices,
        transaction: {
          id: 'forged-agent-act',
          remoteTransactionId: 'forged-agent-act',
          documentAuthority: snap.documentId,
          baseRevision: 1,
          revision: 2,
          actor: {kind: 'agent', id: 'agent', name: 'planner-agent'},
          transport: 'platform',
          operation: 'document.agent_edit',
          requestId: null,
          sourceTransactionId: null,
          parent: tamperedRecords.at(-1).transaction.id,
          reverts: null,
          reapplies: null,
          createdAt: 1700000000999,
          affectedBlockIds: [],
        },
      });
    }

    const tamperedLedger = exportLedger({
      text: tamperedText,
      metadata: {filename: 'plan.md', docKind: 'markdown'},
      records: tamperedRecords,
      documentAuthority: snap.documentId,
      revision: tamperedRecords.at(-1).transaction.revision,
      root: tamperedRecords.at(-1).afterHash,
      complete: true,
    });
    h.install({ledger: tamperedLedger, source: tamperedText});
    h.appendLocal(' unsent', h.ui.source.length - 1, {kind: 'human', id: 'local'});
    const local = h.snapshot();

    h.makeClient();
    await h.page.client.start({
      ...door.live,
      requestedId: snap.documentId,
      filename: 'plan.md',
      name: 'Ada',
      local,
      baseline: {documentId: snap.documentId, gen: tamperedLedger.head.revision, source: tamperedText, ledger: tamperedLedger},
    });
    await h.open();

    assert.equal(h.page.status.state, 'stopped');
    assert.notEqual(h.page.status.error, '');
    assert.equal(h.page.mounted, false);
    assert.deepEqual(h.page.cache.value, beforeStore);
    await h.page.client.close();
  });
}
