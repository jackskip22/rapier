import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import vm from 'node:vm';
import {PARTS} from './parts.mjs';
import {declarations} from './check-satellite-support.mjs';
import * as Ledger from '../kit/rapier-ledger.mjs';
import * as LedgerCarried from '../kit/ledger/carried.mjs';
import * as PreferenceDefinitions from '../shell/preferences.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');

async function loadAgentGlobals() {
  const part = PARTS.find(entry => entry.id === 'agent');
  const loaded = {};
  for (const [name, rel] of Object.entries(part.globals)) {
    loaded[name] = await import(pathToFileURL(resolve(REPO, rel)).href);
  }
  return loaded;
}

async function createBridgeHarness({appsHost = false} = {}) {
  const globals = await loadAgentGlobals();
  const platformCode = readFileSync(resolve(REPO, 'shell/platform.js'), 'utf8');
  const sourceStoreCode = readFileSync(resolve(REPO, 'editor/source-store.js'), 'utf8');
  const engineCode = readFileSync(resolve(REPO, 'editor/engine.js'), 'utf8');
  const partsCode = readFileSync(resolve(REPO, 'editor/parts.js'), 'utf8');
  const agentBarCode = readFileSync(resolve(REPO, 'editor/agent-bar.js'), 'utf8');
  const browserCode = readFileSync(resolve(REPO, 'agent/browser.js'), 'utf8');
  const appsCode = readFileSync(resolve(REPO, 'agent/apps.js'), 'utf8');

  const codecContext = vm.createContext({TextDecoder, TextEncoder, Uint8Array, ArrayBuffer, Blob});
  const textCodec = vm.runInContext(
    declarations(platformCode, [
      '_rapierTextHasDocumentScalars',
      '_rapierNormalizeAdmittedText',
      'RapierTextCodec',
      'RAPIER_DOCUMENT_NAME_MAX_CHARS',
      '_rapierDocumentNameIsAdmissible',
    ]) + '\nRapierTextCodec',
    codecContext
  );

  const paragraphs = Array.from({length: 2000}, (_, index) =>
    `Paragraph ${index + 1} carries steady words for checkpoint verification.`);
  const blocks = paragraphs.map((raw, index) => ({id: index + 1, raw, dirty: false}));
  const initialText = paragraphs.join('\n\n');

  const docListeners = new Map();
  const winListeners = new Map();
  const frames = new Map();
  const timers = new Map();
  let serial = 0;
  let now = 1_700_000_000_000;
  let microtasks = [];
  let blockSpanQueries = 0;
  let settleReads = 0;

  const activeBlockIndex = 999;
  const activeWrapper = {
    dataset: {blockId: String(blocks[activeBlockIndex].id)},
    classList: {contains: name => name === 'block-wrapper' || name === 'block-wrapper--editing'},
    closest: sel => sel === '.block-wrapper' ? activeWrapper : null,
    contains: node => node === activeWrapper || node === editNode || node === textNode,
  };
  const textNode = {nodeType: 3, data: blocks[activeBlockIndex].raw, parentNode: null};
  const editNode = {
    nodeType: 1,
    firstChild: textNode,
    contains: node => node === editNode || node === textNode,
    closest: sel => sel === '.block-wrapper' ? activeWrapper : null,
  };
  textNode.parentNode = editNode;
  const editorHost = {
    id: 'editor-blocks',
    contains: node => node === editorHost || node === activeWrapper || node === editNode || node === textNode,
  };
  const activeRange = {
    startContainer: textNode,
    endContainer: textNode,
    startOffset: textNode.data.length,
    endOffset: textNode.data.length,
    collapsed: true,
  };

  const addListener = (map, type, fn) => {
    if (!map.has(type)) map.set(type, new Set());
    map.get(type).add(fn);
  };
  const removeListener = (map, type, fn) => map.get(type)?.delete(fn);
  const emit = (map, event) => {
    for (const fn of [...(map.get(event.type) || [])]) fn(event);
  };

  const document = {
    visibilityState: 'visible',
    readyState: 'complete',
    activeElement: editNode,
    modelContext: null,
    body: {
      append() {},
      prepend() {},
      contains: () => true,
    },
    documentElement: {},
    createElement: tag => ({
      tagName: String(tag).toUpperCase(),
      style: {},
      dataset: {},
      classList: {add() {}, remove() {}, toggle() {}, contains: () => false},
      setAttribute() {},
      removeAttribute() {},
      append() {},
      appendChild() {},
      remove() {},
      addEventListener() {},
      removeEventListener() {},
      focus() {},
      querySelector: () => null,
      querySelectorAll: () => [],
      content: {},
    }),
    createElementNS: (_, tag) => ({
      tagName: String(tag),
      style: {},
      setAttribute() {},
      append() {},
    }),
    getElementById: id => id === 'editor-blocks' ? editorHost : null,
    querySelector: sel => {
      if (sel === 'meta[name="rapier-version"]') return {content: '1.3.0'};
      if (sel === '#editor-blocks') return editorHost;
      return null;
    },
    querySelectorAll: () => [],
    addEventListener: (type, fn) => addListener(docListeners, type, fn),
    removeEventListener: (type, fn) => removeListener(docListeners, type, fn),
  };

  const windowObj = {
    location: {protocol: 'https:', origin: 'https://rapier.local', reload() {}},
    navigator: {webdriver: false},
    matchMedia: () => ({matches: false, addEventListener() {}, removeEventListener() {}}),
    getSelection: () => ({rangeCount: 1, getRangeAt: () => activeRange, selectAllChildren() {}}),
    addEventListener: (type, fn) => addListener(winListeners, type, fn),
    removeEventListener: (type, fn) => removeListener(winListeners, type, fn),
    dispatchEvent: event => emit(winListeners, event),
    postMessage() {},
  };
  windowObj.parent = windowObj;
  windowObj.window = windowObj;

  const context = vm.createContext({
    ...globals,
    RapierLedger: Ledger,
    RapierLedgerCarried: LedgerCarried,
    RapierPreferenceDefinitions: PreferenceDefinitions,
    RapierPreferences: {subscribe: () => () => {}, read: () => null, write() {}},
    RapierTextCodec: textCodec,
    RAPIER_APPS_HOST: appsHost,
    crypto: webcrypto,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    Int32Array,
    Float64Array,
    ArrayBuffer,
    Blob,
    File,
    AbortController,
    AbortSignal,
    Event,
    URL,
    Date: Object.assign(function() { return new Date(now); }, {now: () => now}),
    performance: {now: () => now},
    structuredClone,
    document,
    window: windowObj,
    location: windowObj.location,
    navigator: windowObj.navigator,
    matchMedia: windowObj.matchMedia,
    getSelection: windowObj.getSelection,
    addEventListener: windowObj.addEventListener,
    removeEventListener: windowObj.removeEventListener,
    ResizeObserver: class { observe() {} disconnect() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    queueMicrotask: fn => { microtasks.push(fn); },
    requestAnimationFrame: fn => { const id = ++serial; frames.set(id, fn); return id; },
    cancelAnimationFrame: id => { frames.delete(id); },
    setTimeout: (fn, ms = 0) => { const id = ++serial; timers.set(id, {fn, at: now + ms}); return id; },
    clearTimeout: id => { timers.delete(id); },
  });
  context.globalThis = context;
  windowObj.Rapier = {live: {}};

  vm.runInContext(sourceStoreCode, context);
  const store = context.RapierSourceStore.create(initialText);

  const rapier = {
    identity: {authority: 'doc-2000', epoch: 1, loadToken: 1},
    revision: {settled: 1, generation: 1},
    composition: {source: false, block: false},
    view: {mode: 'wysiwyg', restoreToken: 0},
    document: {filename: 'long.md', docKind: 'markdown', blocks, source: store},
    undo: {
      ledger: [],
      cursor: 0,
      trimReason: '',
      branch: [],
    },
    compare: {active: false, running: false},
    access: {readOnly: false},
    review: {},
  };

  Object.assign(context, {
    rapier,
    _rapierAgentBar: {
      invocations: new Set(), renderFrame: 0,
      work: null, workAuthority: '', workEpoch: 0, workTimer: 0,
      connectedUntil: 0, connectedAuthority: '', connectedEpoch: 0, connectedTimer: 0,
      acornUntil: 0, acornLast: '', acornTimer: 0, acornAuthority: '', acornEpoch: 0, painting: false,
    },
    _rapierTransactionRuntime: {context: null},
    _rapierLive: {author: () => null},
    _rapierCreateDocumentAuthority: () => 'tx_' + (++serial),
    _RAPIER_TRANSACTION_OPERATION_LIMIT: 120,
    _RAPIER_TRANSACTION_REQUEST_LIMIT: 120,
    _RAPIER_TRANSACTION_ACTOR_LIMIT: 120,
    _rapierBootstrapRuntime: {failed: false, complete: true},
    _rapierEmbed: {active: false, framed: false, local: true, connected: false, loaded: false, capabilities: []},
    _rapierCompareRuntime: {agentOpened: false, jobId: 0},
    _rapierDrawState: {open: false},
    _rapierDrawOffered: () => false,
    _rapierNow: () => now,
    _rapierClamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)),
    _rapierWaitPendingHere: () => null,
    _rapierHostedAskHere: () => null,
    _rapierAgentBarRender() {},
    _rapierAgentConnectionsRender() {},
    _rapierPendingSource: () => null,
    _rapierMutationBarrierActive: () => false,
    _rapierUntouchedEdgeMark: () => null,
    _rapierHistoryIsComplete: () => true,
    _rapierSourceText: () => rapier.document.source.read(),
    _rapierRecordSplices: entry => entry.splices || [],
    _rapierDoorStamp: value => value,
    _rapierDocumentFonts: {prepare: async () => true, isPrepared: () => true},
    _rapierRetireWebMcpStub: async () => {},
    _rapierWebMcpStubsClaimed: false,
    _rapierWebMcpStubBlocked: () => true,
    _rapierWebMcpStubTask: Promise.resolve(),
    _rapierWebMcpStubs: new Map(),
    _rapierWebMcpStubOwner: null,
    _rapierWebMcpStubExposure: '',
    _RAPIER_WEBMCP_TOOLS: [],
    RapierParts: {
      sealed: () => false,
      status: () => ({status: 'ready'}),
      need: async () => {},
    },
    renderHistory() {},
    _rapierSinceOpenRefresh() {},
    _rapierNotesPart: null,
    _rapierSeenRecordTransaction() {},
    _rapierScheduleSemanticFactRefresh() {},
    _rapierBoundTransactionText: id => String(id || ''),
    _rapierBoundBlock: wrapper => wrapper === activeWrapper ? blocks[activeBlockIndex] : null,
    _rangeIntersectsEditor: range => range === activeRange,
    _rangeSelectedWrappers: () => [activeWrapper],
    _rangeBoundaryWrapper: () => activeWrapper,
    _rapierRenderedBoundaryToCanonical: (_wrapper, _block, _node, offset, span) => span.start + offset,
    _rapierPopArrange() {},
    openDialog() {},
    closeDialog() {},
    _rapierWithSettledExternalDocument: async fn => {
      settleReads++;
      return {settled: true, value: fn()};
    },
    _rapierCanonicalOffsetOfBody: offset => offset,
    _rapierCurrentBodyBlockSpans(wantedIds = null) {
      const wanted = wantedIds == null ? null : new Set(Array.from(wantedIds, Number));
      const out = [];
      let offset = 0;
      for (let i = 0; i < blocks.length; i++) {
        const block = blocks[i];
        const start = offset;
        const end = start + block.raw.length;
        if (!wanted || wanted.has(block.id)) {
          out.push({id: block.id, start, end});
          if (wanted && out.length === wanted.size) break;
        }
        offset = end + 2;
      }
      return out;
    },
  });

  vm.runInContext(
    declarations(engineCode, [
      '_notifyHistoryState',
      '_rapierWebMcpSync',
      '_rapierExcerptCanonicalBlockSpans',
      '_rapierCanonicalBlocksTouching',
      '_rapierBoundTransactionText',
      '_rapierNormalizeTransactionContext',
      '_rapierAdvanceDocumentRevision',
    ]) + '\n' +
    declarations(partsCode, ['_rapierSyncAgentWebMcp']) + '\n' +
    declarations(agentBarCode, [
      '_RAPIER_ACORN_LINGER_MS',
      '_RAPIER_AGENT_CONNECTED_MS',
      '_rapierAgentBarMarkAcorn',
      '_rapierAgentBarDisconnected',
      '_rapierAgentBarMarkConnected',
      '_rapierAgentConnected',
    ]),
    context
  );

  const rawSpans = context._rapierExcerptCanonicalBlockSpans;
  context._rapierExcerptCanonicalBlockSpans = function(blockIds = null) {
    blockSpanQueries++;
    return rawSpans(blockIds);
  };

  vm.runInContext(browserCode, context);
  if (appsHost) {
    vm.runInContext(appsCode, context);
  }

  async function drainMicrotasks() {
    for (let guard = 0; guard < 200; guard++) {
      while (microtasks.length) {
        const batch = microtasks;
        microtasks = [];
        for (const fn of batch) fn();
      }
      await Promise.resolve();
      if (!microtasks.length) break;
    }
  }

  async function runAnimationFrame() {
    now += 16;
    const queued = [...frames.entries()];
    frames.clear();
    for (const [, fn] of queued) fn(now);
    await drainMicrotasks();
    for (const [id, entry] of [...timers.entries()]) {
      if (entry.at <= now) {
        timers.delete(id);
        entry.fn();
      }
    }
    await drainMicrotasks();
  }

  function typeKeystroke(ch) {
    now += 1;
    const block = blocks[activeBlockIndex];
    const pos = blocks.slice(0, activeBlockIndex).reduce((sum, item) => sum + item.raw.length + 2, 0) + block.raw.length;
    for (const type of ['keydown', 'beforeinput']) {
      emit(docListeners, {type, isTrusted: true, target: editNode, key: ch, preventDefault() {}, stopImmediatePropagation() {}});
    }
    block.dirty = true;
    context._notifyHistoryState();
    block.raw += ch;
    textNode.data = block.raw;
    activeRange.startOffset = textNode.data.length;
    activeRange.endOffset = textNode.data.length;
    rapier.document.source = context.RapierSourceStore.create(blocks.map(item => item.raw).join('\n\n'));
    rapier.revision.generation++;
    emit(docListeners, {type: 'input', isTrusted: true, target: editNode});
    const baseRevision = rapier.revision.settled;
    const tx = context._rapierAdvanceDocumentRevision({
      actor: {kind: 'human', id: 'local'},
      transport: 'editor',
      operation: 'edit',
      affectedBlockIds: [block.id],
    });
    rapier.undo.ledger.push({
      transaction: {...tx, baseRevision},
      splices: [{pos, removed: '', inserted: ch}],
    });
    rapier.undo.cursor = rapier.undo.ledger.length;
    block.dirty = false;
    context._notifyHistoryState();
  }

  await drainMicrotasks();
  await runAnimationFrame();
  await context.RapierAgentBrowser.ready;
  await drainMicrotasks();

  return {
    context,
    rapier,
    drainMicrotasks,
    runAnimationFrame,
    typeKeystroke,
    resetCounters() {
      blockSpanQueries = 0;
      settleReads = 0;
    },
    counts: () => ({blockSpanQueries, settleReads, pendingFrames: frames.size}),
  };
}

test('50 keystrokes in a 2,000-paragraph document with no agent connected and no context subscriber call no block-span query and do no checkpoint refresh', async () => {
  const bareDoor = await createBridgeHarness({appsHost: true});
  bareDoor.context._rapierAgentBarDisconnected();
  bareDoor.resetCounters();

  for (let i = 0; i < 50; i++) {
    bareDoor.typeKeystroke(String.fromCharCode(97 + (i % 26)));
    await bareDoor.drainMicrotasks();
    await bareDoor.runAnimationFrame();
  }
  assert.equal(bareDoor.counts().blockSpanQueries, 0);
  assert.equal(bareDoor.counts().settleReads, 0);

  const editor = await createBridgeHarness({appsHost: false});
  editor.context._rapierAgentBarDisconnected();
  editor.resetCounters();

  for (let i = 0; i < 50; i++) {
    editor.typeKeystroke(String.fromCharCode(97 + (i % 26)));
    await editor.drainMicrotasks();
    await editor.runAnimationFrame();
  }
  assert.deepEqual(editor.counts(), {blockSpanQueries: 0, settleReads: 0, pendingFrames: 0});
});

test('with an agent connected, checkpoint refreshes coalesce to at most once per animation frame and still report the last keystroke', async () => {
  const webmcpEditor = await createBridgeHarness({appsHost: false});
  webmcpEditor.context._rapierAgentBarMarkConnected({
    documentAuthority: webmcpEditor.rapier.identity.authority,
    documentEpoch: webmcpEditor.rapier.identity.epoch,
  });
  webmcpEditor.resetCounters();

  let burst = '';
  for (let i = 0; i < 50; i++) {
    const ch = i === 49 ? 'Z' : String.fromCharCode(97 + (i % 25));
    burst += ch;
    webmcpEditor.typeKeystroke(ch);
    await webmcpEditor.drainMicrotasks();
  }
  assert.equal(webmcpEditor.counts().settleReads, 0);
  await webmcpEditor.runAnimationFrame();
  assert.equal(webmcpEditor.counts().settleReads, 1);
  assert.ok(webmcpEditor.counts().blockSpanQueries <= 1);
  const snap = await webmcpEditor.context.RapierAgentBrowser.snapshot();
  assert.ok(snap.text.includes(`Paragraph 1000 carries steady words for checkpoint verification.${burst}`));
  assert.equal(snap.revision, 51);

  const subscribedEditor = await createBridgeHarness({appsHost: false});
  subscribedEditor.context._rapierAgentBarMarkConnected({
    documentAuthority: subscribedEditor.rapier.identity.authority,
    documentEpoch: subscribedEditor.rapier.identity.epoch,
  });
  const events = [];
  const unsubscribe = subscribedEditor.context.RapierAgentBrowser.subscribe(event => events.push(event));
  subscribedEditor.resetCounters();

  let typed = '';
  for (let i = 0; i < 50; i++) {
    const ch = i === 49 ? 'Q' : String.fromCharCode(97 + (i % 25));
    typed += ch;
    subscribedEditor.typeKeystroke(ch);
    await subscribedEditor.drainMicrotasks();
  }
  assert.equal(subscribedEditor.counts().settleReads, 0);
  await subscribedEditor.runAnimationFrame();
  await subscribedEditor.runAnimationFrame();
  assert.equal(subscribedEditor.counts().settleReads, 1);
  assert.ok(subscribedEditor.counts().blockSpanQueries <= 1);
  assert.equal(events.length, 1);
  assert.ok(events[0].snapshot.text.includes(`Paragraph 1000 carries steady words for checkpoint verification.${typed}`));
  assert.equal(events[0].snapshot.revision, 51);
  unsubscribe();
});
