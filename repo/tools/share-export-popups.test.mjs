// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

class El {
  constructor(tag) { this.tagName = String(tag).toUpperCase(); this.children = []; this.attributes = {}; this.dataset = {}; this.id = '';
    this.hidden = false; this._text = ''; this.className = ''; this.classList = {add: (...n) => { this.className = [...new Set([...this.className.split(' ').filter(Boolean), ...n])].join(' '); }, remove() {}, contains: n => this.className.split(' ').includes(n)}; }
  set innerHTML(_v) { throw new Error('innerHTML'); }
  set textContent(v) { this._text = String(v ?? ''); this.children = []; }
  get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
  append(...nodes) { for (const n of nodes) this.children.push(typeof n === 'string' ? Object.assign(new El('#text'), {_text: n}) : n); }
  appendChild(n) { this.append(n); return n; }
  setAttribute(k, v) { const s = String(v); this.attributes[k] = s; if (k === 'id') this.id = s;
    if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = s; }
  getAttribute(k) { return k === 'id' && this.id ? this.id : this.attributes[k] ?? null; }
  removeAttribute(k) { delete this.attributes[k]; }
  addEventListener() {}
  all() { return this.children.flatMap(c => [c, ...c.all()]); }
}

function build(kind) {
  const body = new El('body');
  const ctx = vm.createContext({
    document: {body, createElement: t => new El(t), createElementNS: (_n, t) => new El(t), getElementById: id => body.all().find(n => n.id === id) || null},
    window: {addEventListener() {}, RapierPlatform: {environment: {id: 'web', native: false}}},
    _rapierUi: {refs: {}}, closeDialog() {}, _rapierUiAndroid: () => false, _rapierUiPlatformFacts: () => ({share: true}),
    _rapierRenderPandocDialectToggle() {}, _rapierRenderPageReturn() {}, console, Object, Array, Map, Set, String,
  });
  ctx.globalThis = ctx;
  vm.runInContext(read('editor/share-part.js'), ctx);
  return ctx._rapierShareEnsureDialog(kind);
}
const rows = (dlg, action) => dlg.all().filter(n => n.dataset?.action === action).map(n => n.dataset.value);

test('settings: SHARE and EXPORT side by side, no export title and no export row', () => {
  const ui = read('editor/ui.html').replace(/<!-- RAPIER_DEFERRED_UI_BEGIN -->[\s\S]*?<!-- RAPIER_DEFERRED_UI_END -->\n?/g, '');
  const pair = /<div class="settings-action-pair">\s*<button[^>]*id="settings-share-btn"[^>]*>share<\/button>\s*<button[^>]*data-action="open-export-menu"[^>]*>export<\/button>\s*<\/div>/.exec(ui);
  assert.ok(pair, 'share and export sit in one pair');
  assert.equal(/id="settings-share-btn"[^>]*\bhidden\b/.test(pair[0]), false, 'share always shows: copy is inside it');
  assert.equal(ui.includes('id="settings-export-title"'), false);
  for (const action of ['export-txt', 'export-html', 'export-pdf', 'export-docx', 'open-copy-menu'])
    assert.equal(ui.includes(`data-action="${action}"`), false, action + ' leaves settings');
});

test('share popup: the system share of this document and its copy, nothing else', () => {
  const dlg = build('share');
  assert.deepEqual(rows(dlg, 'share-choice'), ['source']);
  assert.deepEqual(rows(dlg, 'copy-choice'), ['formatted']);
  assert.equal(dlg.all().some(n => n.dataset?.action === 'toggle-pandoc-dialect'), false, 'the Pandoc switch is EXPORT\'s');
  assert.equal(dlg.all().some(n => n.className.includes('export-choice__description') && n.textContent), false, 'no text under a control');
});

test('export popup: every export, HTML page and its switches in ONE box, each row in his words (his 11 Dec 10:11 and 10:12)', () => {
  const dlg = build('export');
  const text = dlg.textContent;
  const groups = dlg.all().filter(n => n.className.includes('export-group__title')).map(n => n.textContent);
  assert.deepEqual(groups, ['documents', 'web', 'copy', 'more']);
  assert.deepEqual(rows(dlg, 'export-choice'), ['md', 'docx', 'pdf', 'txt', 'html-page', 'html-editor', 'html-publishing']);
  assert.deepEqual(rows(dlg, 'copy-choice'), ['markdown', 'plain'], 'the copies besides Copy document');
  assert.ok(dlg.all().some(n => n.dataset?.action === 'toggle-pandoc-dialect'), 'the Pandoc switch sits with Copy Markdown');
  const card = dlg.all().find(n => n.id === 'export-web-card');
  assert.ok(card && !card.hidden, 'the HTML page box is always shown');
  assert.equal(dlg.all().some(n => n.getAttribute?.('aria-controls') || n.getAttribute?.('aria-expanded')), false, 'no row opens another box');
  assert.deepEqual(rows(card, 'export-choice'), ['html-page'], 'the box exports from its own row, once');
  assert.match(card.textContent, /^HTML page \(\.html\)Opens in any browser offline\./);
  assert.deepEqual(card.all().filter(n => n.dataset?.ledgerChoice).map(n => n.dataset.ledgerChoice), ['authorship', 'history']);
  const compat = card.all().find(n => n.id === 'share-image-compat-toggle');
  assert.ok(compat, 'Image compatibility mode stays in the box');
  assert.equal(compat.all().find(n => n.className.includes('export-choice-toggle__hint'))?.textContent, '(much larger files)', 'his words, exactly');
  const publishing = dlg.all().find(n => n.dataset?.value === 'html-publishing');
  assert.equal(publishing.all().find(n => n.className.includes('export-choice__description'))?.textContent,
    "To use as a page inside your own website or blog, using your site's styles.");
  for (const words of ['Opens in any browser offline.', 'Opens in any Markdown app.', 'Rapier with your document inside, in one file. Opens in any browser offline.',
    'Write or draw together with a private link.', 'Turns selected text into a picture.', 'Share document with your AI assistant.'])
    assert.ok(dlg.all().some(n => n.className.includes('export-choice__description') && n.textContent === words), words);
  assert.deepEqual(rows(dlg, 'share-choice'), ['card', 'agent', 'return']);
  assert.ok(dlg.all().some(n => n.id === 'share-live-document'), 'Collaborate live stays');
  for (const ext of ['.docx', '.pdf', '.txt', '.md', '.html', '.rapier.html', '.png']) assert.ok(text.includes(ext), ext);
});

test('engine: EXPORT opens the export popup, and .md is an export', () => {
  const engine = read('editor/engine.js');
  assert.match(engine, /'open-export-menu': \(\) => _rapierUiOpenInterchange\('export'\)/);
  assert.match(engine, /if \(fmt === 'md'\)/);
  assert.match(engine, /if \(fmt === 'html-page'\)/);
  assert.match(engine, /if \(fmt === 'html-standalone'\) fmt = 'html-page';/);
  for (const action of ['export-txt', 'export-html', 'export-pdf', 'export-docx', 'open-copy-menu', 'close-copy'])
    assert.equal(engine.includes(`'${action}':`), false, action + ' handler goes with its button');
});
