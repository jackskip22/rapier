// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {PARTS, PART_IDS, inlineParts, partElement} from './parts.mjs';
import {scanSinksAST} from './check-sinks-ast.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('PARTS registers find without fetched so saved copies and Android carry it', () => {
  assert.ok(PART_IDS.includes('find'));
  const findPart = PARTS.find(part => part.id === 'find');
  assert.ok(findPart);
  assert.equal(findPart.label, 'Find');
  assert.equal(findPart.fetched, undefined);
  assert.deepEqual(findPart.scripts, ['editor/find-controller.js', 'images/picture-find.js']);
  assert.deepEqual(findPart.styles, []);
  assert.deepEqual(findPart.globals, {RapierPictureMarks: 'images/picture-marks.mjs'});

  const owners = PARTS.filter(part => part.globals?.RapierPictureMarks);
  assert.deepEqual(owners.map(part => part.id), ['find']);

  const gradle = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle.kts'), 'utf8');
  assert.ok(gradle.includes('"rapier-find-*.txt"'));

  const baseHtml = '<!doctype html><script type="application/rapier-runtime" id="rapier-editor-runtime">core</script>\n';
  const dummyParts = PART_IDS.map(id => ({id, body: id + '_body', element: partElement(id, id + '_body')}));
  const carried = inlineParts(baseHtml, dummyParts);
  assert.ok(carried.includes('id="rapier-part-find"'));
});

test('Find bar DOM builder creates zero HTML sinks and matches editor/ui.html attributes', () => {
  const expectedSinks = {
    'editor/find-controller.js': ['_setFindCount:innerHTML'],
    'editor/parts.js': [],
    'images/picture-find.js': [],
  };
  for (const [rel, expected] of Object.entries(expectedSinks)) {
    const scan = scanSinksAST(fs.readFileSync(path.join(ROOT, rel), 'utf8'), 'script');
    assert.deepEqual(scan.sinks.map(row => row.owner + ':' + row.sink), expected, `${rel} sink census`);
  }

  class MiniElement {
    constructor(tag, ns = null) {
      this.tagName = tag.toUpperCase();
      this.namespaceURI = ns;
      this.attributes = new Map();
      this.children = [];
      this.parentElement = null;
      this.dataset = new Proxy({}, {
        set: (_, k, v) => {
          const attr = 'data-' + k.replace(/[A-Z]/g, ch => '-' + ch.toLowerCase());
          this.setAttribute(attr, String(v));
          return true;
        },
        get: (_, k) => {
          const attr = 'data-' + k.replace(/[A-Z]/g, ch => '-' + ch.toLowerCase());
          return this.attributes.get(attr);
        },
      });
      this.listeners = [];
      this._value = '';
    }
    set id(v) { this.setAttribute('id', v); }
    get id() { return this.attributes.get('id') || ''; }
    set className(v) { this.setAttribute('class', v); }
    get className() { return this.attributes.get('class') || ''; }
    set type(v) { this.setAttribute('type', v); }
    get type() { return this.attributes.get('type') || ''; }
    set placeholder(v) { this.setAttribute('placeholder', v); }
    set autocomplete(v) { this.setAttribute('autocomplete', v); }
    set spellcheck(v) { this.setAttribute('spellcheck', String(v)); }
    set inputMode(v) { this.setAttribute('inputmode', v); }
    set title(v) { this.setAttribute('title', v); }
    set hidden(v) { if (v) this.setAttribute('hidden', ''); else this.attributes.delete('hidden'); }
    get hidden() { return this.attributes.has('hidden'); }
    set textContent(v) { this.children = [String(v)]; }
    get textContent() { return this.children.map(c => typeof c === 'string' ? c : c.textContent).join(''); }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    removeAttribute(k) { this.attributes.delete(k); }
    append(...nodes) {
      for (const n of nodes) {
        if (n instanceof MiniElement) n.parentElement = this;
        this.children.push(n);
      }
    }
    appendChild(n) { this.append(n); return n; }
    after(...nodes) {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      for (let i = 0; i < nodes.length; i++) {
        nodes[i].parentElement = this.parentElement;
        this.parentElement.children.splice(idx + 1 + i, 0, nodes[i]);
      }
    }
    addEventListener(type, fn) { this.listeners.push(type); }
  }

  const body = new MiniElement('body');
  const header = new MiniElement('header');
  header.className = 'top-bar';
  const btnFind = new MiniElement('button');
  btnFind.id = 'btn-find';
  body.append(header, btnFind);

  const byId = root => {
    const walk = node => {
      if (!(node instanceof MiniElement)) return null;
      const found = new Map();
      if (node.id) found.set(node.id, node);
      for (const child of node.children) {
        const sub = walk(child);
        if (sub) for (const [k, v] of sub) found.set(k, v);
      }
      return found;
    };
    return walk(root);
  };

  const doc = {
    body,
    createElement: tag => new MiniElement(tag),
    createElementNS: (ns, tag) => new MiniElement(tag, ns),
    getElementById: id => byId(body).get(id) || null,
    querySelector: sel => sel === 'header.top-bar' ? header : null,
  };
  const ui = {refs: {find: btnFind}};
  const fcSrc = fs.readFileSync(path.join(ROOT, 'editor/find-controller.js'), 'utf8');
  const ctx = vm.createContext({
    document: doc,
    window: {addEventListener() {}, visualViewport: null},
    _rapierUi: ui,
    rapier: {find: {open: false, query: '', ranges: [], index: -1}, access: {readOnly: false}, compare: {active: false}},
    Object, Map, Set, Array, String, Number, Math, Promise,
  });
  ctx.globalThis = ctx;
  vm.runInContext(fcSrc, ctx);

  const ids = byId(body);
  assert.ok(ids.has('find-bar'));
  assert.ok(ids.has('find-input'));
  assert.ok(ids.has('find-count'));
  assert.ok(ids.has('btn-replace-toggle'));
  assert.ok(ids.has('replace-bar'));
  assert.ok(ids.has('replace-input'));
  assert.equal(btnFind.getAttribute('aria-controls'), 'find-bar');
  assert.equal(ids.get('find-bar').getAttribute('role'), 'search');
  assert.equal(ids.get('find-bar').getAttribute('aria-label'), 'find in page');
  assert.equal(ids.get('find-bar').hidden, true);
  assert.equal(ids.get('find-count').textContent, '0/0');
  assert.equal(ids.get('replace-bar').getAttribute('aria-label'), 'replace all');
  assert.equal(ids.get('replace-bar').hidden, true);
  assert.deepEqual(ids.get('find-input').listeners, ['input', 'keydown']);
  assert.deepEqual(ids.get('replace-input').listeners, ['keydown']);

  const uiHtml = fs.readFileSync(path.join(ROOT, 'editor/ui.html'), 'utf8');
  const markerMatch = /<!-- RAPIER_FIND_BEGIN -->([\s\S]*?)<!-- RAPIER_FIND_END -->/.exec(uiHtml);
  assert.ok(markerMatch, 'editor/ui.html wraps find-bar and replace-bar in RAPIER_FIND markers');
  for (const token of ['id="find-bar"', 'id="find-input"', 'id="find-count"', 'id="btn-replace-toggle"', 'id="replace-bar"', 'id="replace-input"', 'replace all', 'previous match', 'next match']) {
    assert.ok(markerMatch[1].includes(token), `marker region includes ${token}`);
  }
});

test('Pending keystrokes typed while find loads are buffered without mutating the document', async () => {
  const partsSrc = fs.readFileSync(path.join(ROOT, 'editor/parts.js'), 'utf8');
  const start = partsSrc.indexOf('let _rapierFindPending = null;');
  const end = partsSrc.indexOf('async function _rapierOpenFontLibrary()');
  assert.ok(start > 0 && end > start);
  const snippet = partsSrc.slice(start, end);

  const listeners = new Map();
  let resolvePart = null;
  let settled = 0;
  let findRuns = 0;
  const steps = [];
  const findInput = {value: '', sel: null, setSelectionRange(a, b) { this.sel = [a, b]; }, focus() {}};
  const replaceInput = {value: '', sel: null, setSelectionRange(a, b) { this.sel = [a, b]; }, focus() { this.focused = true; }};

  const win = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
  };
  const emit = (type, init) => {
    let prevented = false;
    let stopped = false;
    const ev = {
      ...init,
      preventDefault() { prevented = true; },
      stopImmediatePropagation() { stopped = true; },
    };
    for (const fn of [...(listeners.get(type) || [])]) {
      if (!stopped) fn(ev);
    }
    return {prevented, stopped};
  };

  const ctx = vm.createContext({
    window: win,
    addEventListener: () => {},
    Element: class {},
    document: {
      getElementById: id => id === 'find-input' ? findInput : id === 'replace-input' ? replaceInput : null,
    },
    rapier: {find: {open: false, ranges: [{start: 0, end: 3}, {start: 10, end: 13}]}},
    _rapierUi: {refs: {replaceInput}},
    _rapierEmbedFeatureAllowed: () => true,
    _rapierPartAvailable: () => true,
    _rapierSettleInput: () => { settled++; },
    _rapierChordOf: e => e.key === 'Enter' ? (e.shiftKey ? 'Shift+Enter' : 'Enter') : e.key,
    _rapierMutationStamp: () => ({}),
    _rapierMutationStampIsCurrent: () => true,
    RapierParts: {ready: () => false, need: () => new Promise(r => { resolvePart = r; })},
    _rapierPartReady: () => new Promise(r => { resolvePart = r; }),
    queueMicrotask,
    Object, Array, String, Promise,
  });
  ctx.globalThis = ctx;
  vm.runInContext(snippet + '\nglobalThis.openFind = _rapierOpenFindPart; globalThis.toggleFind = _rapierToggleFindPart;', ctx);

  ctx.openFind('find');
  assert.equal(settled, 1);
  for (const k of ['c', 'a', 't', 'x']) {
    const r = emit('keydown', {key: k, ctrlKey: false, metaKey: false, altKey: false});
    assert.equal(r.prevented, true, `key ${k} must not edit the document`);
  }
  assert.equal(emit('keydown', {key: 'Backspace', ctrlKey: false, metaKey: false, altKey: false}).prevented, true);
  assert.equal(emit('keydown', {key: 'Enter', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false}).prevented, true);

  ctx.RapierFindPart = {
    setOpen(open) { ctx.rapier.find.open = open; },
    openReplace() { ctx.rapier.find.open = true; },
    async run() { findRuns++; return true; },
    step(dir) { steps.push(dir); },
  };
  resolvePart(true);
  await new Promise(r => setTimeout(r, 10));

  assert.equal(ctx.rapier.find.open, true);
  assert.equal(findInput.value, 'cat');
  assert.deepEqual(findInput.sel, [3, 3]);
  assert.equal(findRuns, 1);
  assert.deepEqual(steps, [1]);
  assert.equal(listeners.get('keydown').size, 0, 'capture listeners detach once Find opens');

  delete ctx.RapierFindPart;
  ctx.rapier.find.open = false;
  findInput.value = '';
  ctx.openFind('find');
  emit('keydown', {key: 'z', ctrlKey: false, metaKey: false, altKey: false});
  assert.equal(emit('keydown', {key: 'Escape', ctrlKey: false, metaKey: false, altKey: false}).prevented, true);
  assert.equal(listeners.get('keydown').size, 0);
  ctx.RapierFindPart = {setOpen() { throw new Error('canceled load must not open Find'); }};
  resolvePart(true);
  await new Promise(r => setTimeout(r, 10));
  assert.equal(findInput.value, '');
});

test('built artifacts shrink rapier.html, omit inline parts, and carry find in saved copies', () => {
  const pagePath = path.join(ROOT, 'rapier.html');
  const swPath = path.join(ROOT, 'sw.js');
  const partsDir = path.join(ROOT, 'parts');
  if (!fs.existsSync(partsDir)) return;
  const partFiles = fs.readdirSync(partsDir).filter(f => f.startsWith('rapier-find-') && f.endsWith('.txt'));
  if (!partFiles.length) return;

  const page = fs.readFileSync(pagePath, 'utf8');
  const bytes = Buffer.byteLength(page);
  assert.ok(bytes < 2287756, `expected rapier.html (${bytes}) to shrink below 2287756`);
  assert.deepEqual(page.match(/id="rapier-part-[a-z0-9-]*"/g) || [], []);
  assert.equal(page.includes('id="find-bar"'), false);
  assert.equal(page.includes('id="replace-bar"'), false);

  const sw = fs.readFileSync(swPath, 'utf8');
  assert.ok(sw.includes(partFiles[0]), 'sw.js SHELL_PARTS lists the built find part');

  const portablePath = path.join(ROOT, 'dist/chatgpt/rapier.html');
  if (fs.existsSync(portablePath)) {
    const portable = fs.readFileSync(portablePath, 'utf8');
    assert.ok(portable.includes('id="rapier-part-find"'));
  }

  const readerPath = path.join(ROOT, 'rapier-reader.html');
  if (fs.existsSync(readerPath)) {
    const reader = fs.readFileSync(readerPath, 'utf8');
    assert.ok(reader.includes('id="rapier-pack"'), 'rapier-reader.html packs its reader interface');
    assert.equal(reader.includes('id="rapier-part-find"'), false);
  }
});
