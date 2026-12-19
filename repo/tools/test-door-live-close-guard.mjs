import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

function makeStorage() {
  const map = new Map();
  return {
    map,
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(String(key), String(value)); },
    removeItem: key => { map.delete(key); },
  };
}

function runLiveJoinHarness(localStore) {
  const liveSource = readFileSync(new URL('../editor/live.js', import.meta.url), 'utf8');
  const sessionStore = makeStorage();
  const claims = [];
  let slotSeq = 0;
  const elements = () => ({
    className: '', textContent: '', type: '', hidden: false, style: {},
    setAttribute() {}, addEventListener() {}, append() {}, remove() {},
  });
  const context = vm.createContext({
    URL, URLSearchParams, Map, Set, Promise, Object, Number, String, Array, JSON, Math, Error,
    CustomEvent: class { constructor(t, i) { this.type = t; this.detail = i?.detail; } },
    setTimeout: () => 1, clearTimeout() {}, requestAnimationFrame: () => 1, cancelAnimationFrame() {}, queueMicrotask,
    localStorage: localStore,
    sessionStorage: sessionStore,
    indexedDB: {},
    navigator: {locks: {request: async () => {}}},
    location: {pathname: '/d/page', hash: '', href: 'https://mcp.rapier.website/d/page'},
    history: {state: null, replaceState() {}},
    window: {top: {}, addEventListener() {}, removeEventListener() {}},
    document: {createElement: elements, body: {append() {}}, dispatchEvent() {}, addEventListener() {}},
    WebSocket: class {},
    rapier: {
      identity: {authority: 'doc_1', epoch: 1},
      composition: {block: false, source: false},
      document: {docKind: 'markdown', filename: 'Notes.md', source: {rootId: 'r0'}, blocks: []},
      revision: {settled: 0},
      undo: {ledger: []},
      view: {mode: 'wysiwyg'},
    },
    RAPIER_APPS_HOST: true,
    RapierStorage: {scope: '/d'},
    RapierParts: {need: async () => {}},
    RapierAgentBrowser: {ready: Promise.resolve(), livePlace: {capture: () => ({}), restore: () => true, viewport() {}, pointer: () => ({selection: null})}},
    RapierWorkerExecution: {
      workerStartupRefused: () => false,
      createWorkerExecution: () => ({postMessage() {}, terminate() {}, addEventListener() {}}),
    },
    RapierLiveSession: {
      workerSource: '',
      claimLiveSlot: async opts => {
        claims.push(opts);
        const slot = opts.preferred || `slot_${++slotSeq}`;
        return {slot, release() {}};
      },
    },
    _rapierMutationBarrierActive: () => false,
    _rapierSettlePendingDocumentChange: () => true,
    _rapierSourceText: () => '',
    _rapierLedgerCapture: () => ({head: {revision: 0, root: 'r0'}, records: []}),
    renderHistory() {},
    showToast() {},
    _rapierErrorWords: (_e, fallback) => fallback,
  });
  context.globalThis = context;
  context.window.Rapier = {};
  const exported = vm.runInContext(liveSource, context);
  const live = exported || context._rapierLive || context.window.Rapier?.live;
  return {live, context, claims, sessionStore};
}

test('live.js persists workspace-keyed preferred slots in localStorage across tab close', async () => {
  const sharedLocal = makeStorage();
  const tab1 = runLiveJoinHarness(sharedLocal);
  tab1.context.rapier.identity.authority = 'doc_alpha';
  void tab1.live.join({url: 'wss://mcp.rapier.website/live', key: 'k'.repeat(43), documentId: 'doc_alpha'});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(tab1.claims.length, 1);
  assert.equal(tab1.claims[0].documentId, 'doc_alpha');
  assert.equal(tab1.claims[0].preferred, null);
  assert.equal(tab1.sessionStore.map.size, 0);
  assert.equal(sharedLocal.map.size, 1);

  tab1.context.rapier.identity.authority = 'doc_beta';
  void tab1.live.join({url: 'wss://mcp.rapier.website/live', key: 'm'.repeat(43), documentId: 'doc_beta'});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(tab1.claims.length, 2);
  assert.equal(tab1.claims[1].documentId, 'doc_beta');
  assert.equal(tab1.claims[1].preferred, null);
  assert.equal(sharedLocal.map.size, 2);

  const tab2 = runLiveJoinHarness(sharedLocal);
  tab2.context.rapier.identity.authority = 'doc_alpha';
  void tab2.live.join({url: 'wss://mcp.rapier.website/live', key: 'k'.repeat(43), documentId: 'doc_alpha'});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(tab2.claims.length, 1);
  assert.equal(tab2.claims[0].preferred, 'slot_1');
});

test('apps.js treats dirty open editor blocks as dirty in cycle, status, and beforeunload', () => {
  const appsSource = readFileSync(new URL('../agent/apps.js', import.meta.url), 'utf8');
  const beforeUnloadMatch = appsSource.match(/window\.addEventListener\('beforeunload',\s*event\s*=>\s*\{[\s\S]*?\},\s*\{signal:\s*listeners\.signal\}\);/);
  assert.ok(beforeUnloadMatch, 'beforeunload listener exists');
  const statusMatch = appsSource.match(/get status\(\)\s*\{[\s\S]*?\n\s*\}\);/);
  assert.ok(statusMatch, 'status getter exists');
  const liveDirtyMatch = appsSource.match(/if \(live\) \{\s*(dirty = [^\n]+;)/);
  assert.ok(liveDirtyMatch, 'live cycle dirty assignment exists');

  const helperMatch = appsSource.match(/const blockDirty = [^\n]+;/);
  const helperCode = helperMatch ? helperMatch[0] : '';

  const rapierState = {document: {blocks: [{dirty: true}]}};
  let liveState = {pending: 0};
  const listeners = {signal: {}};
  const handlers = new Map();
  const win = {addEventListener: (name, fn) => handlers.set(name, fn)};

  const probe = new Function(
    'window', 'listeners', 'rapier', 'getLive',
    `let dirty = false, flight = null, switching = false, status = 'ready', base = {documentId: 'doc_1', revision: 1}, version = 1;
     let strandedDrafts = [], uploadRunning = false, withheld = false, documentForgotten = null, lastFailure = null;
     const fileHydrations = new Set(), capabilities = {};
     const activeFile = () => null, fileDirty = () => false, joinedLive = () => getLive(), object = v => !!v && typeof v === 'object';
     const canImport = () => false, canUpload = () => false;
     const flush = () => {}, retry = () => {}, invoke = () => {}, invokeComment = () => {}, sendMessage = () => {},
       openDocument = () => {}, saveCurrent = () => {}, closeComparison = () => {}, requestDisplayMode = () => {},
       exportFile = () => {}, saveFile = () => {}, importFile = () => {}, uploadCurrent = () => {}, showHome = () => {},
       askAboutSelection = () => {}, openExternalLink = () => {}, disconnectAgents = () => {}, shareDocument = () => {},
       closed = false, origin = 'https://chatgpt.com';
     ${helperCode}
     function updateLiveDirty(live) { ${liveDirtyMatch[1]} return dirty; }
     ${beforeUnloadMatch[0]}
     const app = Object.freeze({ ${statusMatch[0]}
     return {updateLiveDirty, app};`
  )(win, listeners, rapierState, () => liveState);

  const unloadDirtyBlock = {prevented: false, returnValue: undefined, preventDefault() { this.prevented = true; }};
  handlers.get('beforeunload')(unloadDirtyBlock);
  assert.equal(unloadDirtyBlock.prevented, true);
  assert.equal(unloadDirtyBlock.returnValue, '');
  assert.equal(probe.app.status.dirty, true);
  assert.equal(probe.updateLiveDirty(liveState), true);

  rapierState.document.blocks = [{dirty: false}];
  assert.equal(probe.updateLiveDirty(liveState), false);
  assert.equal(probe.app.status.dirty, false);
  const unloadClean = {prevented: false, returnValue: undefined, preventDefault() { this.prevented = true; }};
  handlers.get('beforeunload')(unloadClean);
  assert.equal(unloadClean.prevented, false);
});
