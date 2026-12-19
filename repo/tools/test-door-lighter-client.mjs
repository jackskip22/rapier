// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {handleMcp, PROTOCOL_VERSION} from '../mcp/worker.mjs';
import {LIVE_PROTOCOL} from '../mcp/live-session.mjs';
import {mcpDescriptors, publishedSchema, UI_RESOURCE} from '../agent/catalog.mjs';
import {declarations} from './check-satellite-support.mjs';
import {
  editorKeyFromPage,
  operationId,
  realBudgetBinding,
  rpc,
  stubRuntime,
  toolValue,
} from './witnesses/_hosted-lib.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'https://rapier.example';
const APPS = readFileSync(join(REPO, 'agent/apps.js'), 'utf8');

class Socket {
  constructor() { this.readyState = 0; this.messages = []; this.saved = null; }
  serializeAttachment(v) { this.saved = structuredClone(v); }
  deserializeAttachment() { return structuredClone(this.saved); }
  send(v) { if (this.readyState !== 1) throw new Error('closed'); this.peer.messages.push(JSON.parse(v)); }
  close(code, reason) { this.readyState = this.peer.readyState = 3; this.closed = {code, reason}; }
}

test('tools/list bytes stay within the 14,485 hosted / 14,109 plain ceilings', async () => {
  const hosted = mcpDescriptors({uiResource: UI_RESOURCE});
  const plain = mcpDescriptors();
  const hostedBytes = Buffer.byteLength(JSON.stringify({tools: hosted.map(t => ({...t, inputSchema: publishedSchema(t.inputSchema)}))}), 'utf8');
  const plainBytes = Buffer.byteLength(JSON.stringify({tools: plain.map(t => ({...t, inputSchema: publishedSchema(t.inputSchema)}))}), 'utf8');
  assert.ok(hostedBytes <= 14485, `hosted tools/list bytes ${hostedBytes} > 14485`);
  assert.ok(plainBytes <= 14109, `plain tools/list bytes ${plainBytes} > 14109`);
  const res = await handleMcp(new Request(ORIGIN + '/mcp', {
    method: 'POST',
    headers: {'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': PROTOCOL_VERSION},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/list', params: {}}),
  }), stubRuntime());
  assert.equal(res.status, 200);
  const wireBytes = Buffer.byteLength(await res.text(), 'utf8');
  assert.ok(wireBytes <= 14485, `hosted wire tools/list bytes ${wireBytes} > 14485`);
});

test('routine ChatGPT tab switches make zero document.pair_pending calls; opening a second browser pushes live pairing notice and offers code on visibility', async () => {
  const NativeResponse = globalThis.Response, NativePair = globalThis.WebSocketPair;
  globalThis.Response = class extends NativeResponse {
    constructor(body, init = {}) {
      super(body, init.status === 101 ? {...init, status: 200} : init);
      if (init.status === 101) { this.webSocket = init.webSocket; Object.defineProperty(this, 'status', {value: 101}); }
    }
  };
  globalThis.WebSocketPair = class {
    constructor() { const c = new Socket(), s = new Socket(); c.peer = s; s.peer = c; return {0: c, 1: s}; }
  };

  try {
    const env = stubRuntime({BUDGET: realBudgetBinding()});
    const openedRes = await rpc(env, 'tools/call', {name: 'open', arguments: {text: '# Doc\n', filename: 'doc.md'}});
    const opened = toolValue(openedRes.result);
    const id = new URL(opened.editor_url).pathname.slice(3);
    const editorKey = await editorKeyFromPage(env, opened.document);
    const firstSync = await rpc(env, 'tools/call', {name: 'document.sync', arguments: {document: opened.document, editorKey}});
    const live = firstSync.result._meta.rapier.live;
    const owner = [...env.__instances.values()].find(row => row.ctx.storage.kv.get('head'));
    const sockets = [];
    owner.ctx.getWebSockets = () => sockets.filter(s => s.readyState === 1);
    owner.ctx.acceptWebSocket = s => { s.readyState = s.peer.readyState = 1; sockets.push(s); };

    const upgraded = await handleMcp(
      new Request(live.url.replace(/^ws/, 'http'), {
        headers: {Upgrade: 'websocket', 'Sec-WebSocket-Protocol': LIVE_PROTOCOL + ', ' + live.key},
      }),
      env,
    );
    assert.equal(upgraded.status, 101);
    const peer = {client: upgraded.webSocket, server: upgraded.webSocket.peer};
    await owner.webSocketMessage(peer.server, JSON.stringify({type: 'hello', name: 'ChatGPT'}));
    await new Promise(r => setImmediate(r));

    const initialChanged = peer.client.messages.findLast(m => m.type === 'changed');
    assert.ok(initialChanged);
    assert.equal(initialChanged.pairing, undefined, 'no pairing flag when no browser is waiting');

    let pairPendingCalls = 0;
    let offered = null;
    let vis = 'visible';
    const state = {
      Date, Set, Math, Infinity,
      pairedId: null, closed: false, initialized: true, token: opened.document,
      base: {documentId: firstSync.result._meta.rapier.snapshot.documentId, revision: 0},
      version: firstSync.result.structuredContent.version,
      exportWork: null, liveNotice: initialChanged, syncedNotice: null, restoredNotice: null, checkSentAt: 0,
      syncWanted: Infinity, catchUpAt: Infinity,
      document: {get visibilityState() { return vis; }},
      visible: () => vis === 'visible',
      joinedLive: () => ({pending: 0, gen: 0}),
      noticeSyncAt: () => [Infinity, false],
      scheduleBy() {},
      cancelExport() {},
      offerPairing: row => { offered = row; },
      call: async (name, args) => {
        if (name === 'document.pair_pending') pairPendingCalls++;
        return (await rpc(env, 'tools/call', {name, arguments: {...args, editorKey}})).result;
      },
    };
    vm.createContext(state);
    vm.runInContext(
      declarations(APPS, ['pairOffer', 'pairLooking', 'pairLookedAt', 'pairDeclined', 'notePairing', 'lookForPairing', 'heardNotice']),
      state,
    );

    for (let i = 0; i < 10; i++) {
      vis = 'hidden';
      vis = 'visible';
      if (state.visible() && state.liveNotice?.pairing === true) state.lookForPairing();
    }
    assert.equal(pairPendingCalls, 0, 'routine tab switches make 0 document.pair_pending requests');

    vis = 'hidden';
    const askRes = await handleMcp(
      new Request(ORIGIN + '/editor/' + id, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'MCP-Protocol-Version': PROTOCOL_VERSION,
          Origin: ORIGIN,
          'Sec-Fetch-Site': 'same-origin',
          'CF-Connecting-IP': '192.0.2.44',
        },
        body: JSON.stringify({jsonrpc: '2.0', id: operationId('pair'), method: 'tools/call', params: {name: 'document.pair_status', arguments: {document: id}}}),
      }),
      env,
    );
    const askVal = toolValue((await askRes.json()).result);
    assert.equal(askVal.outcome, 'waiting');

    const pairNotice = peer.client.messages.findLast(m => m.type === 'changed');
    assert.equal(pairNotice?.pairing, true, 'live WebSocket receives pairing: true notice immediately');
    state.heardNotice({...pairNotice, documentId: state.base.documentId});
    assert.equal(pairPendingCalls, 0, 'does not poll while ChatGPT tab is hidden');

    vis = 'visible';
    if (state.visible() && state.liveNotice?.pairing === true) state.lookForPairing();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(pairPendingCalls, 1, 'fetches pending pairing code once when returning with active pairing notice');
    assert.equal(offered?.code, askVal.pairingCode, 'offers exact 4-letter browser code');
  } finally {
    globalThis.Response = NativeResponse;
    if (NativePair === undefined) delete globalThis.WebSocketPair;
    else globalThis.WebSocketPair = NativePair;
  }
});

test('closeComparison and human comments.write carry updated workspace snapshot in one request without a follow-up document.sync', async () => {
  const env = stubRuntime({BUDGET: realBudgetBinding()});
  const openedRes = (await rpc(env, 'tools/call', {name: 'open', arguments: {text: '# Plan\n\nFirst line.\n', filename: 'plan.md'}})).result;
  const opened = toolValue(openedRes);
  const editorKey = await editorKeyFromPage(env, opened.document);

  const shown = toolValue(
    (await rpc(env, 'tools/call', {
      name: 'show',
      arguments: {document: opened.document, target: 'comparison', text: '# Plan\n\nSecond line.\n'},
    })).result,
  );
  assert.equal(['ok', 'shown'].includes(shown.outcome), true, JSON.stringify(shown));
  const synced = (await rpc(env, 'tools/call', {name: 'document.sync', arguments: {document: opened.document, editorKey}})).result;
  assert.ok(synced._meta.rapier.snapshot.compare?.id, 'comparison is active on snapshot');

  const editorCalls = [];
  const callEditor = async (name, args) => {
    editorCalls.push(name);
    return (await rpc(env, 'tools/call', {name, arguments: {...args, editorKey}})).result;
  };

  let loadedSnapshot = null;
  const state = {
    crypto,
    token: opened.document,
    base: synced._meta.rapier.snapshot,
    version: synced.structuredContent.version,
    incoming: null,
    incomingVersion: 0,
    switching: false,
    dirty: false,
    flight: null,
    materialFlight: null,
    exportWork: null,
    object: v => v !== null && typeof v === 'object',
    toolData: r => r?.structuredContent,
    metadata: r => r?._meta?.rapier || {},
    viewVersion: v => (Number.isInteger(v) ? v : null),
    snapshot: v => v !== null && typeof v === 'object' && typeof v.documentId === 'string',
    cancelExport() {},
    flush: async () => true,
    call: callEditor,
    ensureResult: r => !r.isError,
    learnAccess() {},
    contextChanged() {},
    loadIncoming: async () => {
      loadedSnapshot = state.incoming;
      state.base = state.incoming;
      state.version = state.incomingVersion;
      state.incoming = null;
    },
    sync: async () => {
      throw new Error('closeComparison must not issue a second document.sync request');
    },
  };
  vm.createContext(state);
  vm.runInContext(
    declarations(APPS, ['captureIncoming', 'closeComparison']),
    state,
  );

  const closed = await state.closeComparison({isTrusted: true});
  assert.equal(closed, true);
  assert.deepEqual(editorCalls, ['comparison.present'], 'closed comparison in 1 Door request instead of 2');
  assert.equal(loadedSnapshot?.compare, null, 'returned snapshot reflects closed comparison immediately');

  const commentRes = await callEditor('comments.write', {
    document: opened.document,
    action: 'create',
    text: 'Looks good.',
    operation_id: operationId('comment'),
  });
  assert.equal(commentRes.isError, undefined, JSON.stringify(commentRes));
  assert.ok(commentRes._meta?.rapier?.snapshot?.text.includes('Looks good.'), 'comments.write reply carries updated snapshot directly');
});
