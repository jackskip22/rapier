// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {PARTS} from './parts.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const DEFERRED_IDS = [
  'commercial-overlay',
  'pro-sheet-overlay',
  'export-overlay',
  'share-overlay',
  'editor-file-overlay',
  'math-plugin-overlay',
  'mermaid-plugin-overlay',
  'ocr-plugin-overlay',
  'letters-plugin-overlay',
  'plugin-delete-overlay',
  'docx-plugin-overlay',
  'icon-colour-overlay',
  'info-overlay',
];

const KEPT_CORE_IDS = [
  'settings-overlay',
  'privacy-overlay',
  'licenses-overlay',
  'confirm-overlay',
  'embed-failure-overlay',
  'restore-modal-overlay',
  'navigator-overlay',
];

test('Rank 10: deferred dialog markup leaves packed editor UI and part styles join share and sheets', () => {
  const ui = read('editor/ui.html');
  const deferredMarkup = /<!-- RAPIER_DEFERRED_UI_BEGIN -->[\s\S]*?<!-- RAPIER_DEFERRED_UI_END -->\n?/g;
  const matches = [...ui.matchAll(deferredMarkup)];
  assert.equal(matches.length, 3, 'editor/ui.html marks three deferred dialog regions');
  const stripped = ui.replace(deferredMarkup, '');
  for (const id of DEFERRED_IDS) {
    assert.equal(stripped.includes('id="' + id + '"'), false, '#' + id + ' leaves core rapier-ui.html');
  }
  for (const id of KEPT_CORE_IDS) {
    assert.equal(stripped.includes('id="' + id + '"'), true, '#' + id + ' stays in core rapier-ui.html');
  }
  assert.equal(stripped.includes('<!-- PRO_CHECKOUT -->'), true, 'PRO_CHECKOUT slot stays in core UI for boot Pro detection');

  const styles = JSON.parse(read('editor/styles.json'));
  for (const id of ['rapier-info-style', 'rapier-pro-style', 'rapier-share-style']) {
    assert.ok(styles.some(row => row.id === id), id + ' is registered in editor/styles.json');
  }
  const sheets = PARTS.find(part => part.id === 'sheets');
  const share = PARTS.find(part => part.id === 'share');
  const ocr = PARTS.find(part => part.id === 'ocr');
  const word = PARTS.find(part => part.id === 'word');
  for (const part of [sheets, share, ocr, word]) {
    assert.ok(part && !part.fetched, part?.id + ' stays carried');
  }
  assert.ok(sheets.styles.includes('rapier-info-style'), 'sheets owns rapier-info-style');
  assert.ok(sheets.styles.includes('rapier-pro-style'), 'sheets owns rapier-pro-style');
  assert.ok(share.styles.includes('rapier-share-style'), 'share owns rapier-share-style');

  const sourceCss = read('editor/styles/rapier-source.css');
  assert.equal(sourceCss.includes('.pro-sheet-overlay'), false, '.pro-sheet-overlay left rapier-source.css');
  assert.equal(sourceCss.includes('#share-overlay'), false, '#share-overlay rules left rapier-source.css');

  const appCss = read('editor/styles/rapier-app.css');
  assert.equal(appCss.includes('.settings-info-btn--hang'), true, '.settings-info-btn rules live in rapier-app.css for Settings');

  const shareSrc = read('editor/share.js');
  const shareLoop = shareSrc.match(/for \(const id of \[([^\]]*'structure'[^\]]*)\]\)/);
  for (const id of ['share', 'sheets', 'ocr', 'word']) {
    assert.ok(shareLoop && new RegExp("'" + id + "'").test(shareLoop[1]), 'editor/share.js carries ' + id);
    assert.ok(read('skills/rapier-html/wrap.mjs').includes("'rapier-part-" + id + "'"), 'wrap.mjs carries ' + id);
    assert.ok(read('android/app/build.gradle.kts').includes('"rapier-' + id + '-*.txt"'), 'Android stages ' + id);
  }
});

test('Rank 10: share, sheets, ocr, and word mount deferred dialogs lazily with zero innerHTML and full ARIA fidelity', () => {
  class MiniEl {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.attributes = {};
      this.dataset = {};
      this.listeners = {};
      this.className = '';
      this.id = '';
      this.type = '';
      this.hidden = false;
      this.inert = false;
      this.disabled = false;
      this.tabIndex = 0;
      this.style = {};
      this._text = '';
      const classSet = new Set();
      const syncClass = () => { this.className = [...classSet].join(' '); };
      this.classList = {
        add: (...names) => { for (const n of names) if (n) classSet.add(n); syncClass(); },
        remove: (...names) => { for (const n of names) classSet.delete(n); syncClass(); },
        contains: n => classSet.has(n),
      };
    }
    set innerHTML(_v) { throw new Error('innerHTML forbidden in deferred dialog mount'); }
    set textContent(v) { this._text = String(v ?? ''); this.children = []; }
    get textContent() { return this._text + this.children.map(c => typeof c === 'string' ? c : c.textContent).join(''); }
    append(...nodes) {
      for (const n of nodes) this.children.push(typeof n === 'string' ? {tagName: '#TEXT', textContent: n, children: [], matches: () => false} : n);
    }
    appendChild(n) { this.append(n); return n; }
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
    setAttribute(k, v) {
      const s = String(v);
      this.attributes[k] = s;
      if (k === 'id') this.id = s;
      if (k === 'class') {
        this.className = s;
        for (const p of s.split(/\s+/)) if (p) this.classList.add(p);
      }
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[camel] = s;
      }
    }
    getAttribute(k) {
      if (k === 'id' && this.id) return this.id;
      if (k === 'class' && this.className) return this.className;
      return this.attributes[k] ?? null;
    }
    hasAttribute(k) { return this.getAttribute(k) !== null; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    focus() {}
    matches(sel) {
      return sel.split(',').some(raw => {
        const s = raw.trim();
        if (s.startsWith('#')) return this.id === s.slice(1);
        if (s.startsWith('.')) return this.className.split(/\s+/).includes(s.slice(1));
        const attr = /^\[([a-z0-9-]+)(?:="([^"]*)")?\]$/i.exec(s);
        if (attr) return attr[2] === undefined ? this.hasAttribute(attr[1]) : this.getAttribute(attr[1]) === attr[2];
        return this.tagName === s.toUpperCase();
      });
    }
    querySelectorAll(sel) {
      const out = [];
      const visit = node => {
        for (const c of node.children || []) {
          if (c.matches?.(sel)) out.push(c);
          visit(c);
        }
      };
      visit(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }

  const body = new MiniEl('body');
  const doc = {
    hidden: false,
    documentElement: new MiniEl('html'),
    body,
    createElement: tag => new MiniEl(tag),
    createElementNS: (_ns, tag) => new MiniEl(tag),
    createTextNode: text => String(text),
    getElementById: id => body.querySelector('#' + id),
    querySelector: sel => body.querySelector(sel),
    querySelectorAll: sel => body.querySelectorAll(sel),
    addEventListener() {},
  };

  const refs = {};
  const ctx = vm.createContext({
    HTMLElement: MiniEl, Element: MiniEl, MutationObserver: class { observe() {} },
    console, Object, Array, Map, Set, Promise, String, Number, Math, JSON, URL, Uint8Array, TextEncoder, AbortSignal,
    crypto: {randomUUID: () => '00000000-0000-4000-8000-000000000000'},
    document: doc,
    window: {addEventListener() {}, dispatchEvent() {}, RapierPlatform: {environment: {id: 'web', native: false}, pro: {supported: true}, resources: {}}},
    setTimeout: () => 1, clearTimeout() {},
    openDialog: el => { el.classList.add('open'); el.inert = false; el.setAttribute('aria-hidden', 'false'); },
    closeDialog: el => { if (el) { el.classList.remove('open'); el.inert = true; el.setAttribute('aria-hidden', 'true'); } },
    showToast() {},
    _rapierUi: {refs},
    _rapierUiDialogIsOpen: el => !!el?.classList.contains('open'),
    _rapierUiAndroid: () => false,
    _rapierRenderPandocDialectToggle() {},
    _rapierRenderPageReturn() {},
    _rapierUiCloseProSheet() {},
    _rapierUiClosePrivacy() {},
    _rapierUiPro: {unlocked: false, busy: false, launcherIcon: 'black', featureCopy: () => '', statusText: () => '', restore: async () => {}},
    _rapierUiPlatformFacts: () => ({pro: true, icon: true}),
    _rapierProFeaturesHere: () => [{name: 'Sentence focus'}],
    _rapierUiNavigator: {kind: 'outline', sense: 'headings', structural: false, collapsed: false, totalLines: 1},
    _rapierNavigatorRuntime: {open: false},
    _rapierCommandPaletteSetStatus() {},
    _sheetsRenderNavigator() {},
    _rapierUiDocx: {dismiss() {}, warning: {message: 'Warning detail'}},
    _rapierUiProRestoreFields: () => [doc.getElementById("pro-sheet-input"), doc.getElementById("pro-sheet-receipt")],
    renderProSheet() { ctx._rapierSheetsPart?.renderPro(); },
    renderDocxPrompt() {},
    renderMathPrompt() {},
    renderDiagramPrompt() {},
    renderSwitch() {},
    RAPIER_ACCENT_PRESETS: [{name: 'Cobalt', accent: '#2563eb'}],
    rapier: {compare: {active: false}, view: {mode: 'wysiwyg'}, access: {readOnly: false}, undo: {ledger: []}},
    _rapierNotesPart: null,
    _rapierSheetsPart: null,
    _rapierPluginSize: () => '1 MB',
    _rapierPluginProgress: () => () => {},
    _rapierProviders: {ocr: null},
    RapierBundleIO: {store: () => ({keys: async () => [], get: async () => null, put: async () => {}, remove: async () => {}}), bytes: v => v, fromBase64: () => new Uint8Array(0)},
    RapierPluginLoader: {files: opts => { const p = {status: 'absent', check: async () => {}, install: async () => {}, reinstall: async () => {}, forget: async () => true}; ctx._rapierProviders[opts.key] = p; return p; }},
    RapierOcr: {OCR_VERSION: '1', OCR_FILES: [{name: 'r', bytes: 1}], OCR_TRANSFER_BYTES: 1000000, createOcrReader: () => ({read: async () => null, close() {}}), createPictureReadings: () => ({readings: new Map(), reading: async () => null, cached: async () => null, forget: async () => {}, pause() {}}), ocrWorkerSource: () => ''},
    RapierRenderPrint: {sentinel: 'WILL'},
    RapierDocxStyles: {_rapierDocxRenderStyles: () => ''},
  });
  ctx.globalThis = ctx;
  ctx.window.RapierPlatform = ctx.window.RapierPlatform;

  const popSrc = read('editor/pop.js');
  const sharePartSrc = read('editor/share-part.js');
  const sheetsSrc = read('editor/sheets.js').replace(/(['"])RAPIER_COMMERCIAL_CHECKOUT_CONFIG\1/g,
    () => JSON.stringify(JSON.stringify({commercial: 'https://buy.stripe.com/test_c', whiteLabel: 'https://buy.stripe.com/test_w', agreement: 'https://rapier.website/commercial-agreement.txt'})));
  const ocrSrc = read('images/ocr.js');
  const wordPartSrc = read('editor/word-part.js');

  vm.runInContext('const _rapierOcr = {provider: null, reader: null, cache: null, bound: false, dismissed: false, input: 0, pointers: new Set(), composing: false, turn: 0, readings: new Map(), readingsStore: null, clearing: Promise.resolve()};\n' + popSrc + '\n' + sharePartSrc + '\n' + sheetsSrc + '\n' + read('editor/sheets-plugins.js') + '\n' + read('editor/sheets-document.js') + '\n' + ocrSrc + '\n' + wordPartSrc, ctx);

  for (const id of DEFERRED_IDS) {
    assert.equal(doc.getElementById(id), null, '#' + id + ' stays unmounted until its feature opens');
  }

  for (const kind of ['share', 'export', 'editor-file']) {
    const el = ctx._rapierShareEnsureDialog(kind);
    assert.ok(el && doc.getElementById(el.id) === el, kind + ' dialog mounted');
    assert.equal(el.getAttribute('role'), 'dialog');
  }
  assert.ok(doc.getElementById('copy-markdown-pandoc-toggle'));
  assert.ok(doc.getElementById('share-live-document'));

  ctx._rapierSheetsPart.openPro({});
  assert.equal(doc.getElementById('pro-sheet-overlay')?.getAttribute('aria-hidden'), 'false');
  ctx._rapierSheetsPart.ensureCommercial();
  assert.ok(doc.getElementById('commercial-overlay')?.textContent.includes('Buy commercial license'));
  const list = ctx._rapierSheetsPart.showInfo('about', ['line 1']);
  assert.equal(doc.getElementById('info-sheet-title')?.textContent, 'about');
  assert.equal(list.children.length, 1);
  ctx._rapierSheetsPart.ensureIconColour();
  assert.ok(doc.getElementById('icon-swatches')?.children.length > 0);
  ctx._rapierSheetsPart.ensurePluginOverlay('math');
  ctx._rapierSheetsPart.ensurePluginOverlay('mermaid');
  assert.equal(doc.getElementById('math-plugin-overlay')?.getAttribute('role'), 'alertdialog');
  assert.equal(doc.getElementById('mermaid-plugin-overlay')?.getAttribute('role'), 'alertdialog');
  ctx._rapierSheetsPart.ensurePluginDelete();
  assert.equal(doc.getElementById('plugin-delete-overlay')?.getAttribute('role'), 'alertdialog');
  ctx._rapierSheetsPart.ensureLettersOverlay();
  assert.equal(doc.getElementById('letters-plugin-overlay')?.getAttribute('role'), 'alertdialog');

  vm.runInContext('_rapierOcr.impl.request(true)', ctx);
  assert.equal(doc.getElementById('ocr-plugin-overlay')?.getAttribute('aria-hidden'), 'false');

  const docxOv = ctx._rapierEnsureDocxOverlay();
  assert.equal(docxOv.id, 'docx-plugin-overlay');
  assert.equal(docxOv.getAttribute('aria-describedby'), 'docx-plugin-description');
});
