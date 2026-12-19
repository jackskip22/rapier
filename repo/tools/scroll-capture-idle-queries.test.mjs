import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {declarations} from './check-satellite-support.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');

test('typography-browser skips capture scroll frames for hidden host or unrelated scrollers and avoids querySelectorAll(.block-edit)', () => {
  const src = readFileSync(resolve(REPO, 'layout/typography-browser.js'), 'utf8');
  assert(!src.includes("querySelectorAll('.block-edit')"), 'typography-browser must not walk full DOM via querySelectorAll(.block-edit)');

  let rafQueue = [];
  let hostQsaCalls = 0;
  let editsCollectionCalls = 0;
  const winListeners = new Map();
  const host = {
    hidden: false,
    contains(node) { return node === host; },
    addEventListener() {},
    querySelectorAll() { hostQsaCalls++; return []; },
    getElementsByClassName(cls) { if (cls === 'block-edit') editsCollectionCalls++; return []; },
  };
  const docEl = {dataset: {layout: 'book'}, contains: () => true};
  const ctx = vm.createContext({
    document: {
      documentElement: docEl,
      getElementById: id => id === 'editor-blocks' ? host : null,
      addEventListener() {},
      fonts: {addEventListener() {}, ready: {then() {}}},
    },
    window: {
      addEventListener(type, fn) { winListeners.set(type, fn); },
    },
    matchMedia: () => ({matches: false, addEventListener() {}}),
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame(fn) { rafQueue.push(fn); return rafQueue.length; },
    cancelAnimationFrame() {},
    RapierTypography: {apply: () => ({pending: false}), clear() {}, clearSelection: () => false, invalidateFonts() {}, retire() {}},
  });
  ctx.globalThis = ctx;
  vm.runInContext(src, ctx);
  while (rafQueue.length) rafQueue.shift()();

  const onScroll = winListeners.get('scroll');
  assert.equal(typeof onScroll, 'function');

  const sourceTextarea = {contains: () => false};
  onScroll({target: sourceTextarea});
  assert.equal(rafQueue.length, 0, 'scrolling #source-textarea must not schedule typography rAF');

  host.hidden = true;
  onScroll({target: ctx.document});
  assert.equal(rafQueue.length, 0, 'scrolling while #editor-blocks is hidden must not schedule typography rAF');

  host.hidden = false;
  docEl.dataset.layout = 'plain';
  onScroll({target: host});
  assert.equal(rafQueue.length, 0, 'scrolling in plain layout must not schedule typography rAF');

  docEl.dataset.layout = 'book';
  onScroll({target: host});
  assert.equal(rafQueue.length, 1, 'scrolling visible #editor-blocks in book layout schedules typography rAF');
  rafQueue.shift()();
  assert.equal(hostQsaCalls, 0);
  assert(editsCollectionCalls >= 1);
});

test('find-controller and live.js do not schedule rAFs or run querySelectorAll on scroll frames when inactive', () => {
  const findSrc = readFileSync(resolve(REPO, 'editor/find-controller.js'), 'utf8');
  const extractedFind = declarations(findSrc, [
    '_findOverlayRoot', '_findClearFallbackMarkers', '_findClearVisualOverlay',
    '_findPaintCurrentOverlay', '_findScheduleOverlay', '_findRefreshOverlayGeometry',
    '_findBindOverlayGeometry', '_rapierFindRuntime',
  ]) + (findSrc.includes('function _findOnScroll(') ? '\n' + declarations(findSrc, ['_findOnScroll']) : '');

  let findRafs = [];
  let totalFindRafs = 0;
  let docQsaCalls = 0;
  const editorListeners = new Map();
  const editor = {
    hidden: false,
    addEventListener(type, fn) { editorListeners.set(type, fn); },
  };
  const findCtx = vm.createContext({
    document: {
      body: {appendChild() {}},
      getElementById: id => id === 'editor-blocks' ? editor : null,
      querySelectorAll() { docQsaCalls++; return []; },
      getElementsByClassName: () => [],
      createDocumentFragment: () => ({childNodes: [], appendChild() {}}),
      createElement: () => ({classList: {remove() {}, toggle() {}}, setAttribute() {}, style: {}, addEventListener() {}}),
    },
    window: {addEventListener() {}, visualViewport: {addEventListener() {}}},
    requestAnimationFrame(fn) { totalFindRafs++; findRafs.push(fn); return totalFindRafs; },
    cancelAnimationFrame() {},
    getComputedStyle: () => ({display: 'block'}),
    _rapierFindOwnsCurrentDocument: () => false,
    _findCurrentRange: () => null,
    _findNudgeStableReveal() {},
    _findCancelStableReveal() {},
    _rapierCreateSourceWorker: () => null,
    _rapierViewportFrame: () => ({originX: 0}),
    _rapierPictureFind: {paint() {}},
    rapier: {find: {open: false, ranges: [], current: -1}},
    Object, Array,
  });
  findCtx.globalThis = findCtx;
  vm.runInContext(extractedFind + '\n_findBindOverlayGeometry();', findCtx);
  const scrollFn = editorListeners.get('scroll');
  assert.equal(typeof scrollFn, 'function');
  for (let i = 0; i < 30; i++) {
    scrollFn();
    while (findRafs.length) findRafs.shift()();
  }
  assert.equal(totalFindRafs, 0, 'closed Find must schedule 0 rAFs across 30 scroll frames');
  assert.equal(docQsaCalls, 0, 'closed Find must run 0 querySelectorAll calls across 30 scroll frames');

  const liveSrc = readFileSync(resolve(REPO, 'editor/live.js'), 'utf8');
  let liveRafs = [];
  let totalLiveRafs = 0;
  const docListeners = new Map();
  const winObj = {addEventListener() {}};
  winObj.top = winObj;
  const liveCtx = vm.createContext({
    location: {href: 'https://rapier.website/rapier.html', hash: ''},
    history: {state: null, replaceState() {}},
    URL, URLSearchParams, Map, Set, WeakMap, Object, Array, String, Number, Math, Promise, RegExp, Date, Error,
    requestAnimationFrame(fn) { totalLiveRafs++; liveRafs.push(fn); return totalLiveRafs; },
    cancelAnimationFrame() {},
    setTimeout: () => 0,
    clearTimeout() {},
    queueMicrotask() {},
    document: {
      hidden: false,
      body: {append() {}, classList: {contains: () => false}},
      addEventListener(type, fn) { docListeners.set(type, fn); },
      getElementById: () => null,
      createElement: () => ({setAttribute() {}, append() {}, replaceChildren() {}, addEventListener() {}, style: {setProperty() {}}, dataset: {}, classList: {toggle() {}}}),
    },
    window: winObj,
    rapier: {view: {mode: 'read'}, document: {docKind: 'markdown'}, identity: {authority: 'a'}},
  });
  liveCtx.globalThis = liveCtx;
  vm.runInContext(liveSrc, liveCtx);
  const liveScroll = docListeners.get('scroll');
  assert.equal(typeof liveScroll, 'function');
  for (let i = 0; i < 30; i++) {
    liveScroll();
    while (liveRafs.length) liveRafs.shift()();
  }
  assert.equal(totalLiveRafs, 0, 'inactive Live sharing must schedule 0 rAFs across 30 scroll frames');
});
