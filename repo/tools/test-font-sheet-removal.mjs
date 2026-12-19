// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('the default document font sheet removes shelf and document-carried fonts offline, and still asks for Pro when Pro is locked', async () => {
  const markdownitMod = await import('../shell/vendor/markdown-it-15.0.3.es2022.umd.js');
  const markdownit = markdownitMod.default || globalThis.markdownit;
  const drawFonts = await import('../draw/font.mjs');
  const docFontsSpec = await import('../spec/document-fonts.mjs');
  const docSettingsSpec = await import('../spec/document-settings.mjs');
  const mdMarksSpec = await import('../spec/md-marks.mjs');
  const {materializeDocumentFonts} = await import('../editor/document-fonts.mjs');
  const {PREFERENCE_DEFINITIONS} = await import('../shell/preferences.mjs');
  const md = mdMarksSpec.typography.install(markdownit({html: true}));

  const geistBytes = fs.readFileSync(path.join(ROOT, 'shell/fonts/Geist.wght400-700.woff2'));
  const monoBytes = fs.readFileSync(path.join(ROOT, 'shell/fonts/GeistMono.wght400-700.woff2'));
  const importedGeist = (await drawFonts.importFonts([{name: 'Geist.woff2', bytes: geistBytes}])).fonts[0];
  const geistFamily = importedGeist.family || importedGeist.name;

  const rawDoc = `---\nmainfont: ${geistFamily}\n---\n\nHello <span style="font-family:${geistFamily}">styled</span> and <span style="color:#175dc4;font-family:${geistFamily}">colored</span> world.\n`;
  let liveSource = await materializeDocumentFonts(rawDoc, {parser: md, catalog: [importedGeist]});
  assert.ok(docFontsSpec.readFontAssets(liveSource, md).assets.length === 1, 'fixture carries embedded font');

  const coreFontsSrc = fs.readFileSync(path.join(ROOT, 'editor/fonts.js'), 'utf8');

  const shelfAssets = new Map();
  const shelfPrefs = new Map();
  const localPrefs = new Map();
  const listeners = new Set();
  const createdOverlays = [];
  let revision = 1;
  let proPrompts = 0, pro = false;

  function makeEl(tag) {
    const attrs = new Map();
    const handlers = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      id: '',
      type: '',
      value: '',
      dataset: {},
      style: {},
      hidden: false,
      disabled: false,
      isConnected: true,
      children: [],
      append(...nodes) { this.children.push(...nodes); },
      replaceChildren(...nodes) { this.children = [...nodes]; },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      removeAttribute(k) { attrs.delete(k); },
      addEventListener(type, fn) { if (!handlers.has(type)) handlers.set(type, []); handlers.get(type).push(fn); },
      async click() { for (const fn of handlers.get('click') || []) await fn({target: this}); },
      focus() {},
      queryAll(pred) {
        const out = [];
        const walk = node => {
          if (!node || typeof node !== 'object') return;
          if (pred(node)) out.push(node);
          for (const child of node.children || []) walk(child);
        };
        walk(this);
        return out;
      },
    };
    if (tag === 'dialog') createdOverlays.push(el);
    return el;
  }

  const personalStore = {
    ready: Promise.resolve(),
    values(prefix) {
      const out = {};
      if (prefix === 'font/') for (const [k, v] of shelfAssets) out[k.slice(5)] = v;
      if (prefix === 'preference/') for (const [k, v] of shelfPrefs) out[k.slice(11)] = v;
      return out;
    },
    async putAsset(key, value) { shelfAssets.set(key, value); },
    async removeAsset(key) { shelfAssets.delete(key); },
    async set(key, value) { if (value === null) shelfPrefs.delete(key); else shelfPrefs.set(key, value); },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };

  const ctx = vm.createContext({
    URL, TextDecoder, TextEncoder, Object, Set, Map, Promise, queueMicrotask, console,
    md,
    rapier: {
      identity: {authority: 'doc-fault4', epoch: 1, loadToken: 1},
      document: {docKind: 'markdown'},
      revision: {settled: 1, generation: 1},
      view: {mode: 'edit', restoreToken: 1},
      composition: {block: false, source: false},
      access: {readOnly: false},
    },
    localStorage: {
      getItem: k => localPrefs.get(k) ?? null,
      setItem: (k, v) => localPrefs.set(k, String(v)),
      removeItem: k => localPrefs.delete(k),
    },
    RapierStorage: {preferences: PREFERENCE_DEFINITIONS},
    RapierPlatform: {preferences: {ownsStore: false}, pro: {supported: true, state: () => ({unlocked: false})}},
    RapierPreferences: {
      read: k => localPrefs.get(PREFERENCE_DEFINITIONS[k].key) ?? '',
      write: (k, v) => localPrefs.set(PREFERENCE_DEFINITIONS[k].key, String(v)),
      chosen: k => localPrefs.has(PREFERENCE_DEFINITIONS[k].key),
    },
    RapierMarkdownSpec: {...docFontsSpec, ...docSettingsSpec, ...mdMarksSpec},
    RapierDrawFonts: drawFonts,
    FontFace: class { constructor(family, bytes, desc) { this.family = family; this.bytes = bytes; this.desc = desc; } async load() { return this; } },
    _rapierPersonalStore: personalStore,
    _rapierFontsPart: null,
    _rapierUi: {picker: ''},
    _rapierUiClosePicker: () => {},
    _rapierUiOpenPicker: () => {},
    _rapierUserMutationBlocked: () => false,
    _rapierRestoreToolbarSelection: () => {},
    _rapierApplyDocumentSettings: () => {},
    renderSettings: () => {},
    _rapierSourceText: () => liveSource,
    _rapierMutationStamp: () => ({authority: 'doc-fault4', epoch: 1, loadToken: 1, documentRevision: revision}),
    _rapierMutationStampIsCurrent: s => s.documentRevision === revision,
    _rapierMutationStampSharesDocument: () => true,
    _rapierCaptureEditorViewport: () => ({}),
    _rapierPrefixSuffixDiff: (a, b) => ({pos: 0, removed: a, inserted: b}),
    _rapierCommitSourceProjection: async splices => {
      for (const s of splices) liveSource = liveSource.slice(0, s.pos) + s.inserted + liveSource.slice(s.pos + s.removed.length);
      revision++;
      ctx.rapier.revision.settled = revision;
      return true;
    },
    _rapierFeatureAllowed: () => pro,
    _rapierRequireFeature: () => { if (!pro) proPrompts++; return pro; },
    _rapierBeginEngineDialog: () => ({close: () => {}}),
    _rapierPopArrange: () => {},
    _rapierProgressOver: () => ({open: () => ({end: () => {}}), release: () => {}}),
    _rapierProgressOpen: () => ({end: () => {}}),
    _rapierErrorWords: (e, fallback) => e?.message || fallback,
    showToast: () => {},
    refreshFormatToolbar: () => {},
    window: {getSelection: () => ({rangeCount: 0})},
    document: {
      activeElement: null,
      fonts: {add() {}, delete() {}},
      getElementById: () => null,
      createElement: makeEl,
      createRange: () => ({collapsed: true}),
    },
    _rapierPartReady: async () => true,
  });
  ctx.globalThis = ctx;
  vm.runInContext(coreFontsSrc + '\nglobalThis._rapierDocumentFonts = _rapierDocumentFonts;', ctx);

  await ctx._rapierDocumentFonts.refresh(liveSource);
  assert.equal(ctx._rapierDocumentFonts.fonts().length, 1, 'document-carried font appears in available fonts');
  const carriedGeistId = ctx._rapierDocumentFonts.fonts()[0].id;

  assert.equal(await ctx._rapierFontSheetOpen({default: true}), false, 'Default document font sheet asks for Pro while locked');
  assert.equal(proPrompts, 1, 'the locked page was asked for Pro once');
  pro = true;
  const opened = await ctx._rapierFontSheetOpen({default: true});
  assert.equal(opened, true, 'Default document font sheet opens with Pro');
  const sheet = createdOverlays.at(-1);
  assert.ok(sheet, 'font sheet dialog was created');

  assert.equal(await ctx._rapierDocumentFonts.chooseDefault('serif'), true, 'choosing default font with Pro');
  assert.equal(ctx._rapierDocumentFonts.defaultFamily(), 'serif', 'defaultFamily honors choice');

  const added = await ctx._rapierDocumentFonts.add([{name: 'GeistMono.woff2', bytes: monoBytes}]);
  assert.equal(added.fonts.length, 1, 'offline custom font add succeeds');
  const monoId = added.fonts[0].id;
  assert.equal(await ctx._rapierDocumentFonts.chooseDefault(monoId), true, 'can pick added custom font as default');
  assert.equal(ctx._rapierDocumentFonts.defaultFamily(), 'rapier-' + monoId);

  await ctx._rapierFontSheetOpen({default: true});
  const sheet2 = createdOverlays.at(-1);
  const removeButtons = sheet2.queryAll(node => node.tagName === 'BUTTON' && typeof node.dataset?.fontRemove === 'string');
  assert.ok(removeButtons.length >= 2, 'font sheet must offer a remove button for every custom/document-carried font');

  const waitIdle = async dialog => {
    const panel = dialog.children[0];
    for (let i = 0; i < 40; i++) {
      await new Promise(r => setTimeout(r, 5));
      if (panel.getAttribute('aria-busy') !== 'true') break;
    }
  };

  const removeMono = removeButtons.find(b => b.dataset.fontRemove === monoId);
  assert.ok(removeMono, 'remove button present for shelf font');
  await removeMono.click();
  await waitIdle(sheet2);
  assert.equal(shelfAssets.has('font/' + monoId), false, 'shelf font removed from store');
  assert.equal(ctx._rapierDocumentFonts.defaultFamily(), undefined, 'default font reset when its font is removed');

  const removeGeist = sheet2.queryAll(node => node.tagName === 'BUTTON' && node.dataset?.fontRemove === carriedGeistId)[0];
  assert.ok(removeGeist, 'remove button present for document-carried font');
  await removeGeist.click();
  await waitIdle(sheet2);
  assert.equal(docFontsSpec.readFontAssets(liveSource, md).assets.length, 0, 'document-carried [font:...] asset removed from Markdown');
  assert.equal(docSettingsSpec.readDocumentSettings(liveSource).mainfont, null, 'frontmatter mainfont cleared when carried font removed');
  assert.ok(liveSource.includes('Hello styled and <span style="color:#175dc4">colored</span> world.'),
    'inline font-family removed while preserving other styles (color) and exact text; got: ' + liveSource);
  assert.equal(ctx._rapierDocumentFonts.fonts().length, 0, 'removed carried font disappears from available fonts');

  const rematerialized = await materializeDocumentFonts(liveSource, {parser: md, catalog: []});
  assert.equal(rematerialized, liveSource, 'document materializes cleanly after font removal');
});
