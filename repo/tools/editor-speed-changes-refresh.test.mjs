import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import acorn from '../agent/vendor/acorn.mjs';
import {mixedDocument} from './probes/editor-speed.mjs';
import {declarations, withRenderOwners} from './check-satellite-support.mjs';
import {WriterNode} from './witnesses/_writer-dom.mjs';
import {engine as createUndoEngine} from './witnesses/_undo-engine.mjs';
import * as Ledger from '../kit/rapier-ledger.mjs';
import * as Assets from '../images/assets.mjs';
import * as Diff from '../agent/diff.mjs';
import * as Journal from '../kit/ledger/journal-records.mjs';
import * as RenderedEdits from '../editor/rendered-edits.mjs';
import * as Docx from '../interchange/docx.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const engineSource = readFileSync(resolve(REPO, 'editor/engine.js'), 'utf8');
const changesSource = readFileSync(resolve(REPO, 'editor/changes.js'), 'utf8');

const rapierSource = declarations(engineSource, ['rapier']);
const rapierDecl = acorn.parse(rapierSource, {ecmaVersion: 'latest'}).body
  .flatMap(n => n.type === 'VariableDeclaration' ? n.declarations : []).find(n => n.id.name === 'rapier');
const undoDecl = rapierDecl.init.properties.find(p => p.key.name === 'undo').value;
const helperProgram = declarations(engineSource, [
  '_rapierNormalizeTransactionContext', '_rapierAdvanceDocumentRevision', '_rapierGetCanonicalText',
  '_rapierSettlePendingDocumentChange', '_rapierApplyCanonicalSplices', '_rapierProjectSplicesInPlace', '_rapierReloadSplicedProjection', '_rapierProjectSourceSurface',
  '_rapierCarriedAssetFold', '_rapierSourceNeedsWindow', '_rapierHeavyRuntime', '_RAPIER_HW_WHOLE_CHARS',
  '_rapierLineCount', '_RAPIER_HEAVY_TYPING_LINES', '_rapierReviewText', '_rapierSeenDigest',
  '_rapierBlockWrapperById', '_rapierWysiwygLedger',
]);

function makeDom() {
  const events = new Map(), timers = new Map();
  let serial = 0, now = 1000;
  const node = (name, type = 1, value = '') => {
    const out = new WriterNode(name, {}, {type, value});
    Object.defineProperty(out, 'type', {get: () => out.getAttribute('type'), set: v => out.setAttribute('type', v)});
    Object.defineProperty(out, 'isConnected', {get: () => !!out.parentNode});
    out.classList.remove = (...names) => { out.className = out.className.split(/\s+/).filter(n => !names.includes(n)).join(' '); };
    out.append = (...children) => children.forEach(c => out.appendChild(typeof c === 'string' ? node('', 3, c) : c));
    out.replaceChildren = (...children) => { for (const c of [...out.childNodes]) c.remove(); out.append(...children); };
    out.addEventListener = () => {};
    out.contains = target => target === out || out.childNodes.some(c => c === target || c.contains?.(target));
    out.focus = () => { document.activeElement = out; };
    out.scrollIntoView = () => {};
    out.getBoundingClientRect = () => ({left: 0, right: 800, top: 0, bottom: 600, width: 800, height: 600});
    return out;
  };
  const body = node('body'), host = node('div'), source = node('div');
  host.id = 'editor-blocks'; source.id = 'source-mode'; body.append(host, source);
  const listen = (name, cb) => { if (!events.has(name)) events.set(name, []); events.get(name).push(cb); };
  const document = {
    body, hidden: false, createElement: node, createElementNS: (_, name) => node(name),
    createTextNode: v => node('', 3, v), getElementById: id => body.querySelector('#' + id),
    querySelector: sel => body.querySelector(sel), querySelectorAll: sel => body.querySelectorAll(sel),
    addEventListener: listen,
  };
  return {
    document,
    window: {addEventListener: listen},
    performance: {now: () => now},
    setTimeout(cb) { const id = ++serial; timers.set(id, cb); return id; },
    clearTimeout: id => timers.delete(id),
    requestAnimationFrame(cb) { const id = ++serial; queueMicrotask(() => cb(now)); return id; },
  };
}

function createFixture(docText, initialBlocks, options = {}) {
  const app = createUndoEngine(docText, '', {metadata: {filename: 'large.md', docKind: 'markdown'}});
  const {context, rapier} = app;
  const dom = makeDom();
  const storage = new Map();
  let historyPlacesCalls = 0;
  let sourceTextCalls = 0;

  rapier.identity.authority = options.authority || 'changes-speed-doc';
  rapier.view = {mode: 'read'};
  rapier.compare = {active: false};
  rapier.access = {readOnly: false};
  rapier.document.docKind = 'markdown';
  if (options.seenText != null) rapier.review = {seen: {text: options.seenText}};

  const blocks = initialBlocks.map((raw, idx) => ({id: idx + 1, raw}));
  const offsets = new Float64Array(blocks.length);
  let dirtyFrom = 0;
  const ensureOffsets = () => {
    if (dirtyFrom >= blocks.length) return;
    let at = dirtyFrom === 0 ? 0 : offsets[dirtyFrom - 1] + blocks[dirtyFrom - 1].raw.length + 2;
    for (let i = dirtyFrom; i < blocks.length; i++) {
      offsets[i] = at;
      at += blocks[i].raw.length + 2;
    }
    dirtyFrom = blocks.length;
  };
  const idxById = new Map(blocks.map((b, i) => [b.id, i]));
  rapier.document.blocks = blocks;

  const origSource = context._rapierSourceText;
  context._rapierSourceText = function () {
    sourceTextCalls++;
    return origSource.apply(this, arguments);
  };

  Object.assign(context, {
    RapierLedger: {
      ...Ledger,
      historyPlaces(input, rows) {
        historyPlacesCalls++;
        return Ledger.historyPlaces(input, rows);
      },
    },
    RapierImageAssets: Assets,
    RapierDocxImport: {wordReview: Docx.wordReview, decideWordChange: Docx.decideWordChange},
    crypto: webcrypto,
    structuredClone,
    RapierDiff: Diff,
    RapierJournalRecords: Journal,
    RapierRenderedEdits: RenderedEdits,
    queueMicrotask() {},
    _rapierSeenRecordTransaction() {},
    _rapierScheduleSemanticFactRefresh() {},
    _rapierCaptureCommitObservation: () => null,
    _rapierExcerptCanonicalBlockSpans(ids = null) {
      ensureOffsets();
      const map = new Map();
      if (Array.isArray(ids) || ids instanceof Set) {
        for (const rawId of ids) {
          const i = idxById.get(Number(rawId));
          if (i !== undefined) map.set(blocks[i].id, {start: offsets[i], end: offsets[i] + blocks[i].raw.length});
        }
        return map;
      }
      for (let i = 0; i < blocks.length; i++) {
        map.set(blocks[i].id, {start: offsets[i], end: offsets[i] + blocks[i].raw.length});
      }
      return map;
    },
    _rapierAwaitExternalDocumentBytes: async () => true,
    _rapierMutationBarrierOwner: () => null,
    _rapierCompareTakeWorker: async () => { throw new Error('no Worker'); },
    _rapierCompareGiveWorker() {},
    _rapierDrawShown: () => false,
    document: dom.document,
    window: dom.window,
    performance: dom.performance,
    localStorage: {getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v))},
    setTimeout: dom.setTimeout,
    clearTimeout: dom.clearTimeout,
    requestAnimationFrame: dom.requestAnimationFrame,
    ResizeObserver: class { observe() {} },
    MutationObserver: class { observe() {} },
    CSS: {escape: String},
    showToast() {},
    _rapierAgentBarJump() {},
    _leaveAllEditingBlocks() {},
    _refreshCodeHighlight() {},
    _rapierSyncSourceLayers() {},
    updateStats() {},
  });

  vm.runInContext('rapier.undo = (' + rapierSource.slice(undoDecl.start, undoDecl.end) + ')', context);
  vm.runInContext(helperProgram, context);
  vm.runInContext(withRenderOwners(changesSource), context);

  const editBlock = (blockIdx, suffix, who) => {
    ensureOffsets();
    const blk = blocks[blockIdx];
    const beforeRaw = blk.raw;
    const pos = offsets[blockIdx] + beforeRaw.length;
    blk.raw = beforeRaw + suffix;
    if (blockIdx + 1 < dirtyFrom) dirtyFrom = blockIdx + 1;
    app.commit([{pos, removed: '', inserted: suffix}], {
      context: {
        actor: who,
        operation: who.kind === 'agent' ? 'document.apply_edits' : 'document.change',
        ...(who.turnId ? {turnId: who.turnId} : {}),
      },
    });
    context.RapierChanges.schedule();
  };

  const syncBlocks = () => {
    const raws = rapier.document.source.read().split('\n\n');
    for (let i = 0; i < blocks.length && i < raws.length; i++) blocks[i].raw = raws[i];
    dirtyFrom = 0;
  };

  const oracleCurrent = async () => {
    const oracle = createFixture(docText, initialBlocks, options);
    oracle.rapier.document.source = rapier.document.source;
    oracle.rapier.undo.ledger = rapier.undo.ledger.slice();
    oracle.rapier.undo.earliestRevision = rapier.undo.earliestRevision;
    oracle.rapier.undo.earliestHash = rapier.undo.earliestHash;
    oracle.rapier.revision.settled = rapier.revision.settled;
    oracle.rapier.revision.generation = rapier.revision.generation;
    for (let i = 0; i < blocks.length; i++) oracle.blocks[i].raw = blocks[i].raw;
    oracle.markDirtyFrom0();
    return JSON.parse(JSON.stringify(await oracle.api.current()));
  };

  return {
    app, rapier, blocks, editBlock, syncBlocks, oracleCurrent,
    markDirtyFrom0: () => { dirtyFrom = 0; },
    api: context.RapierChanges,
    counts: () => ({historyPlacesCalls, sourceTextCalls}),
    resetCounts: () => { historyPlacesCalls = 0; sourceTextCalls = 0; },
  };
}

const docText = mixedDocument(3950).text.trimEnd();
assert(Buffer.byteLength(docText, 'utf8') >= 1048576);
const initialBlocks = docText.split('\n\n');
const human = {kind: 'human', id: 'local'};
const agent = {kind: 'agent', id: 'garden-author', name: 'Mira', turnId: 'turn-a'};

test('1 MB RapierChanges.refresh skips historyPlaces and full-text join across own typing, Undo, Redo, and seen baseline', async () => {
  const f1 = createFixture(docText, initialBlocks, {authority: 'own-1mb'});
  await f1.api.current();
  f1.resetCounts();

  for (let i = 0; i < 12; i++) {
    f1.editBlock((i * 83 + 7) % (f1.blocks.length - 5), ' own' + i, human);
    const actual = await f1.api.current();
    assert.equal(actual.ok, true);
    assert.equal(actual.places.length, 0);
  }
  await f1.app.undo();
  f1.syncBlocks();
  f1.api.schedule();
  const afterUndo = await f1.api.current();
  assert.deepEqual(JSON.parse(JSON.stringify(afterUndo)), await f1.oracleCurrent());
  await f1.app.redo();
  f1.syncBlocks();
  f1.api.schedule();
  const afterRedo = await f1.api.current();

  assert.deepEqual(f1.counts(), {historyPlacesCalls: 0, sourceTextCalls: 0});
  assert.deepEqual(JSON.parse(JSON.stringify(afterRedo)), await f1.oracleCurrent());

  const f2 = createFixture(docText, initialBlocks, {authority: 'seen-1mb', seenText: docText});
  await f2.api.current();
  f2.resetCounts();

  for (let i = 0; i < 8; i++) {
    f2.editBlock((i * 97 + 11) % (f2.blocks.length - 5), ' seen' + i, human);
    const actual = await f2.api.current();
    assert.equal(actual.ok, true);
    assert.equal(actual.places.length, 0);
  }
  await f2.app.undo();
  f2.syncBlocks();
  f2.api.schedule();
  await f2.api.current();
  await f2.app.redo();
  f2.syncBlocks();
  f2.api.schedule();
  const seenFinal = await f2.api.current();

  assert.deepEqual(f2.counts(), {historyPlacesCalls: 0, sourceTextCalls: 0});
  assert.deepEqual(JSON.parse(JSON.stringify(seenFinal)), await f2.oracleCurrent());
});

test('1 MB RapierChanges.refresh shifts existing agent places on own typing with zero historyPlaces replays and matches full oracle', async () => {
  const f = createFixture(docText, initialBlocks, {authority: 'agent-1mb'});
  f.editBlock(120, ' [agent first]', agent);
  f.editBlock(700, ' [agent second]', agent);
  const seeded = await f.api.current();
  assert.equal(seeded.places.length, 2);

  f.resetCounts();
  for (let i = 0; i < 12; i++) {
    let idx = (i * 67 + 3) % (f.blocks.length - 5);
    if (idx === 120 || idx === 700) idx += 2;
    f.editBlock(idx, ' typed-' + i, human);
    const actual = await f.api.current();
    assert.equal(actual.places.length, 2);
  }
  assert.deepEqual(f.counts(), {historyPlacesCalls: 0, sourceTextCalls: 0});
  assert.deepEqual(JSON.parse(JSON.stringify(await f.api.current())), await f.oracleCurrent());

  f.editBlock(120, ' [human edits agent block]', human);
  const touchedResult = await f.api.current();
  assert.equal(f.counts().historyPlacesCalls, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(touchedResult)), await f.oracleCurrent());
});
