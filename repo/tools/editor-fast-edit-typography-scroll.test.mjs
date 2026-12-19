import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {JSDOM} from 'jsdom';
import * as Typography from '../layout/typography.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const browserCode = readFileSync(resolve(REPO, 'layout/typography-browser.js'), 'utf8');

function buildScrollDom(sleepingCount = 1500, awakeCount = 12) {
  const dom = new JSDOM('<!doctype html><html data-layout="book"><body><div id="editor-blocks"></div><textarea id="source-textarea"></textarea></body></html>');
  const {window} = dom;
  const {document} = window;
  const host = document.getElementById('editor-blocks');

  let sleepingMeasured = 0, plainAwakeMeasured = 0, queryAllCalls = 0, sleepGroupQueries = 0;
  const winListeners = [], hostListeners = [], rafQueue = [], observers = [];

  const sleepBands = [];
  for (let b = 0; b < Math.ceil(sleepingCount / 64); b++) {
    const band = document.createElement('div');
    band.className = 'block-sleep-group';
    for (let i = 0; i < 64 && b * 64 + i < sleepingCount; i++) {
      const w = document.createElement('div');
      w.className = 'block-wrapper block-wrapper--dormant';
      w._rapierUnrendered = true;
      const p = document.createElement('p');
      p.setAttribute('data-md-hyphens', 'auto');
      p.textContent = 'Sleeping paragraph ' + (b * 64 + i);
      p._sleeping = true;
      w.appendChild(p);
      band.appendChild(w);
    }
    const origBandQsa = band.querySelectorAll.bind(band);
    band.querySelectorAll = sel => { sleepGroupQueries++; queryAllCalls++; return origBandQsa(sel); };
    const origBandGebtn = band.getElementsByTagName.bind(band);
    band.getElementsByTagName = tag => { sleepGroupQueries++; queryAllCalls++; return origBandGebtn(tag); };
    const origBandGebcn = band.getElementsByClassName.bind(band);
    band.getElementsByClassName = cls => { sleepGroupQueries++; queryAllCalls++; return origBandGebcn(cls); };
    sleepBands.push(band);
  }

  const awakeWrappers = [];
  for (let i = 0; i < awakeCount; i++) {
    const w = document.createElement('div');
    w.className = 'block-wrapper';
    const read = document.createElement('div');
    read.className = 'block-read';
    const p = document.createElement('p');
    if (i % 2 === 0) p.setAttribute('data-md-hyphens', 'auto');
    else p._plainAwake = true;
    p.textContent = 'Awake paragraph ' + i + ' with steady prose.';
    p._sleeping = false;
    read.appendChild(p);
    w.appendChild(read);
    if (i === 0) {
      const edit = document.createElement('div');
      edit.className = 'block-edit';
      const ep = document.createElement('p');
      ep.textContent = 'Editing paragraph';
      edit.appendChild(ep);
      w.appendChild(edit);
    }
    const origWQsa = w.querySelectorAll.bind(w);
    w.querySelectorAll = sel => { queryAllCalls++; return origWQsa(sel); };
    const origWGebtn = w.getElementsByTagName.bind(w);
    w.getElementsByTagName = tag => { queryAllCalls++; return origWGebtn(tag); };
    const origWGebcn = w.getElementsByClassName.bind(w);
    w.getElementsByClassName = cls => { queryAllCalls++; return origWGebcn(cls); };
    awakeWrappers.push(w);
  }

  for (const band of sleepBands.slice(0, 10)) host.appendChild(band);
  for (const w of awakeWrappers) host.appendChild(w);
  for (const band of sleepBands.slice(10)) host.appendChild(band);

  const origHostQsa = host.querySelectorAll.bind(host);
  host.querySelectorAll = sel => {
    queryAllCalls++;
    sleepGroupQueries += sleepBands.length;
    return origHostQsa(sel);
  };
  const origHostGebtn = host.getElementsByTagName.bind(host);
  host.getElementsByTagName = tag => {
    queryAllCalls++;
    sleepGroupQueries += sleepBands.length;
    return origHostGebtn(tag);
  };

  for (const p of origHostQsa('p')) {
    p.getClientRects = function () {
      if (this._sleeping) sleepingMeasured++;
      if (this._plainAwake) plainAwakeMeasured++;
      return [{width: 600, height: 24, top: 40, bottom: 64, left: 0, right: 600}];
    };
    p.getBoundingClientRect = function () {
      if (this._sleeping) sleepingMeasured++;
      if (this._plainAwake) plainAwakeMeasured++;
      return {top: 40, bottom: 64, left: 0, right: 600, width: 600, height: 24};
    };
  }

  const origGetComputedStyle = window.getComputedStyle.bind(window);
  window.getComputedStyle = el => {
    if (el?._sleeping) sleepingMeasured++;
    if (el?._plainAwake) plainAwakeMeasured++;
    return origGetComputedStyle(el);
  };

  const origWinAdd = window.addEventListener.bind(window);
  window.addEventListener = (type, fn, opts) => { winListeners.push({type, fn, opts}); return origWinAdd(type, fn, opts); };
  const origHostAdd = host.addEventListener.bind(host);
  host.addEventListener = (type, fn, opts) => { hostListeners.push({type, fn, opts}); return origHostAdd(type, fn, opts); };

  class MockMutationObserver {
    constructor(cb) { this.cb = cb; observers.push(this); }
    observe(target) { this.target = target; }
    disconnect() {}
  }

  queryAllCalls = 0; sleepGroupQueries = 0; sleepingMeasured = 0; plainAwakeMeasured = 0;
  const context = vm.createContext({
    document,
    window,
    Node: window.Node,
    Element: window.Element,
    HTMLElement: window.HTMLElement,
    NodeFilter: window.NodeFilter,
    performance: {now: () => 100},
    matchMedia: () => ({matches: false, addEventListener() {}}),
    MutationObserver: MockMutationObserver,
    ResizeObserver: class { observe() {} },
    requestAnimationFrame(fn) { rafQueue.push(fn); return rafQueue.length; },
    cancelAnimationFrame() {},
    RapierTypography: Typography,
  });
  context.globalThis = context;
  vm.runInContext(browserCode, context);

  const flushRaf = () => {
    const batch = rafQueue.splice(0);
    for (const fn of batch) fn();
  };
  flushRaf();

  return {
    winListeners, hostListeners, observers, host, flushRaf,
    close: () => window.close(),
    resetMetrics() { queryAllCalls = 0; sleepGroupQueries = 0; sleepingMeasured = 0; plainAwakeMeasured = 0; },
    metrics: () => ({queryAllCalls, sleepGroupQueries, sleepingMeasured, plainAwakeMeasured}),
  };
}

test('Place 4: scroll caches awake nodes across scroll frames, and never queries or measures sleeping blocks', () => {
  const h = buildScrollDom(1500, 12);
  try {
    const hostScroll = h.winListeners.find(l => l.type === 'scroll');
    assert.ok(hostScroll, 'expected a scroll listener');

    assert.equal(h.metrics().sleepGroupQueries, 0, 'initial typography pass must not query inside .block-sleep-group');
    assert.equal(h.metrics().sleepingMeasured, 0, 'initial typography pass must not measure sleeping paragraphs');
    assert.equal(h.metrics().plainAwakeMeasured, 0, 'initial typography pass must not measure plain non-candidate paragraphs');

    h.resetMetrics();
    for (let frame = 0; frame < 20; frame++) {
      hostScroll.fn();
      h.flushRaf();
    }
    const afterScroll = h.metrics();
    assert.equal(afterScroll.queryAllCalls, 0, 'expected 0 DOM query calls on unchanged scroll frames, got ' + afterScroll.queryAllCalls);
    assert.equal(afterScroll.sleepGroupQueries, 0);
    assert.equal(afterScroll.sleepingMeasured, 0);
    assert.equal(afterScroll.plainAwakeMeasured, 0);

    const hostObserver = h.observers.find(o => o.target === h.host);
    assert.ok(hostObserver);
    h.resetMetrics();
    hostObserver.cb([{type: 'childList', target: h.host}]);
    h.flushRaf();
    const afterWakeMutation = h.metrics();
    assert.equal(afterWakeMutation.sleepGroupQueries, 0);
    assert.equal(afterWakeMutation.sleepingMeasured, 0);
    assert.equal(afterWakeMutation.plainAwakeMeasured, 0);
  } finally {
    h.close();
  }
});
