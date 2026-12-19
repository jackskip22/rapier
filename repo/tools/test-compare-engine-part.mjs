// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {PARTS, PART_IDS} from './parts.mjs';
import {scanSinksAST} from './check-sinks-ast.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Rank 5: compare part owns compare engine, worker source, #compare-mode markup, and .compare-* styles', () => {
  assert.ok(PART_IDS.includes('compare'));
  const compare = PARTS.find(row => row.id === 'compare');
  assert.ok(compare);
  assert.equal(compare.fetched, undefined, 'compare stays carried');
  assert.deepEqual(compare.scripts, ['editor/compare-block.js']);
  assert.deepEqual(compare.styles, ['rapier-compare-style']);

  const stylesManifest = JSON.parse(read('editor/styles.json'));
  assert.ok(stylesManifest.some(row => row.id === 'rapier-compare-style' && row.path === 'editor/styles/rapier-compare.css'));

  const sourceCss = read('editor/styles/rapier-source.css');
  assert.equal(sourceCss.includes('.compare-mode {'), false, '.compare-mode moved out of rapier-source.css');
  assert.equal(sourceCss.includes('.compare-row {'), false, '.compare-row moved out of rapier-source.css');
  assert.equal(sourceCss.includes('html[data-compare="on"] #editor-blocks'), true, 'core keeps data-compare hide rule');
  const compareCss = read('editor/styles/rapier-compare.css');
  assert.equal(compareCss.includes('.compare-mode {'), true);
  assert.equal(compareCss.includes('.compare-row {'), true);

  const uiHtml = read('editor/ui.html');
  const marker = /<!-- RAPIER_COMPARE_BEGIN -->([\s\S]*?)<!-- RAPIER_COMPARE_END -->/.exec(uiHtml);
  assert.ok(marker, 'editor/ui.html wraps #compare-mode in RAPIER_COMPARE markers');
  assert.equal(marker[1].includes('id="compare-mode"'), true);
  assert.equal(read('tools/build.mjs').includes('RAPIER_COMPARE_BEGIN'), true, 'tools/build.mjs strips RAPIER_COMPARE marker region');

  const engineSrc = read('editor/engine.js');
  const compareSrc = read('editor/compare-block.js');
  for (const sig of [
    'const _RAPIER_COMPARE_TIMEOUT_MS =',
    'function _rapierCompareLineCount(',
    'function _rapierCompareAdmission(',
    'function _rapierCompareWorkerMain(',
    'function _rapierCompareCaptureView(',
    'function _rapierCompareRestoreEditSelection(',
    'function _rapierCompareRestoreView(',
    'function _rapierCompareLines(',
    'async function _rapierCompareMakeWorker(',
    'function _rapierCompareGiveWorker(',
    'function _rapierCompareOnPage(',
    'function _rapierCompareCancelWorker(',
    'function _rapierCompareFastScrollLabelState(',
    'function renderCompare(',
  ]) {
    assert.equal(engineSrc.includes(sig), false, sig + ' left editor/engine.js');
    assert.equal(compareSrc.includes(sig), true, sig + ' joined editor/compare-block.js');
  }

  const shareSrc = read('editor/share.js');
  const shareLoop = shareSrc.match(/for \(const id of \[([^\]]*'structure'[^\]]*)\]\)/);
  assert.ok(shareLoop && /'compare'/.test(shareLoop[1]), 'Share carries compare');
  assert.ok(read('skills/rapier-html/wrap.mjs').includes("'rapier-part-compare'"), 'wrap.mjs carries compare');
  assert.ok(read('android/app/build.gradle.kts').includes('"rapier-compare-*.txt"'), 'Android stages compare');
});

test('Rank 5: compare-block.js mounts #compare-mode DOM on load with zero new HTML sinks and stays silent on normal open', async () => {
  const scan = scanSinksAST(read('editor/compare-block.js'), 'script');
  assert.deepEqual(scan.sinks.map(r => r.owner + ':' + r.sink), []);

  class El {
    constructor(tag, ns = null) {
      this.tagName = tag.toUpperCase();
      this.namespaceURI = ns;
      this.attributes = new Map();
      this.children = [];
      this.parentElement = null;
      this.listeners = [];
      this.dataset = new Proxy({}, {
        set: (_, k, v) => { this.setAttribute('data-' + k.replace(/[A-Z]/g, c => '-' + c.toLowerCase()), String(v)); return true; },
        get: (_, k) => this.getAttribute('data-' + k.replace(/[A-Z]/g, c => '-' + c.toLowerCase())),
      });
    }
    set id(v) { this.setAttribute('id', v); }
    get id() { return this.getAttribute('id') || ''; }
    set className(v) { this.setAttribute('class', v); }
    get className() { return this.getAttribute('class') || ''; }
    set type(v) { this.setAttribute('type', v); }
    set hidden(v) { if (v) this.setAttribute('hidden', ''); else this.attributes.delete('hidden'); }
    get hidden() { return this.attributes.has('hidden'); }
    set textContent(v) { this.children = [String(v)]; }
    get textContent() { return this.children.map(c => typeof c === 'string' ? c : c.textContent).join(''); }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    removeAttribute(k) { this.attributes.delete(k); }
    append(...nodes) { for (const n of nodes) { if (n instanceof El) n.parentElement = this; this.children.push(n); } }
    appendChild(n) { this.append(n); return n; }
    before(...nodes) {
      const idx = this.parentElement.children.indexOf(this);
      for (let i = 0; i < nodes.length; i++) {
        nodes[i].parentElement = this.parentElement;
        this.parentElement.children.splice(idx + i, 0, nodes[i]);
      }
    }
    addEventListener(type) { this.listeners.push(type); }
  }

  const body = new El('body');
  const fab = new El('button');
  fab.id = 'scroll-fab';
  body.append(fab);

  const byId = root => {
    const map = new Map();
    const walk = n => {
      if (!(n instanceof El)) return;
      if (n.id) map.set(n.id, n);
      for (const c of n.children) walk(c);
    };
    walk(root);
    return map;
  };

  const doc = {
    body,
    createElement: tag => new El(tag),
    createElementNS: (ns, tag) => new El(tag, ns),
    getElementById: id => byId(body).get(id) || null,
  };
  const ctx = vm.createContext({
    document: doc,
    window: {addEventListener() {}},
    _rapierCompareRuntime: {idle: null},
    _rapierComparePart: null,
    _rapierScrollRuntime: {compareScroll() {}},
    _rapierUi: {refs: {compareCount: new El('span'), comparePrev: new El('button'), compareNext: new El('button')}},
    rapier: {compare: {active: false, running: false, result: null, currentHunk: 0}},
    renderVisibleSurfaces() {},
    _rapierWebMcpSync() {},
    dismissTransientSurfaces() {},
    Object, Map, Set, Array, String, Number, Math, Promise,
  });
  ctx.globalThis = ctx;
  vm.runInContext(read('editor/compare-block.js'), ctx);

  const ids = byId(body);
  for (const id of ['compare-mode', 'compare-summary', 'compare-summary-names', 'compare-summary-counts', 'compare-controls', 'compare-history', 'compare-history-input', 'compare-history-who', 'compare-history-restore', 'compare-state', 'compare-content']) {
    assert.ok(ids.has(id), 'mounted #' + id);
  }
  assert.equal(ids.get('compare-mode').getAttribute('aria-label'), 'file comparison');
  assert.equal(ids.get('compare-state').getAttribute('data-visible'), 'false');
  assert.equal(ids.get('compare-history').hidden, true);
  assert.equal(ids.get('compare-history-input').getAttribute('type'), 'range');
  assert.equal(body.children[0].id, 'compare-mode', '#compare-mode mounts before #scroll-fab');
});
