// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash, webcrypto} from 'node:crypto';
import vm from 'node:vm';
import {fileURLToPath, pathToFileURL} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';
import {PARTS, PART_IDS} from './parts.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function topDeclaredNames(filePath, sourceType = 'script') {
  const src = fs.readFileSync(filePath, 'utf8');
  const tree = acorn.parse(src, {ecmaVersion: 'latest', sourceType});
  const out = [];
  for (const node of tree.body) {
    const decl = node.type === 'ExportNamedDeclaration' ? node.declaration : node;
    if (!decl) continue;
    if (decl.type === 'FunctionDeclaration' || decl.type === 'ClassDeclaration') {
      if (decl.id) out.push(decl.id.name);
    } else if (decl.type === 'VariableDeclaration') {
      for (const row of decl.declarations) {
        if (row.id.type === 'Identifier') out.push(row.id.name);
      }
    }
  }
  return out;
}

test('PARTS registers share without fetched so saved copies carry it', () => {
  assert.ok(PART_IDS.includes('share'));
  const share = PARTS.find(part => part.id === 'share');
  assert.ok(share);
  assert.equal(share.fetched, undefined);
  assert.deepEqual(share.scripts, ['editor/share-part.js']);
  assert.deepEqual(share.styles, ['rapier-share-style']);
  assert.deepEqual(share.globals, {
    RapierVisualCapture: 'agent/visual-browser.mjs',
    RapierExportWorker: 'editor/export-worker.mjs',
    RapierExportDialect: 'editor/export-dialect.mjs',
    RapierExportFonts: 'editor/export-fonts.mjs',
  });
  const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, 'editor/scripts.json'), 'utf8'));
  assert.ok(scripts.includes('editor/share-part.js'));
  const gradle = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle.kts'), 'utf8');
  assert.ok(gradle.includes('"rapier-share-*.txt"'));
});

test('share-part.js has zero duplicate declarations with core and cuts unused engine Pandoc wrapper', () => {
  const partNames = new Set(topDeclaredNames(path.join(ROOT, 'editor/share-part.js')));
  const shareCoreNames = topDeclaredNames(path.join(ROOT, 'editor/share.js'));
  const engineNames = topDeclaredNames(path.join(ROOT, 'editor/engine.js'));
  const readerNames = topDeclaredNames(path.join(ROOT, 'reader/app.js'));

  assert.deepEqual(shareCoreNames.filter(name => partNames.has(name)), []);
  assert.deepEqual(engineNames.filter(name => partNames.has(name)), []);
  assert.ok(!engineNames.includes('_rapierPandocDialectExportText'));
  assert.ok(!partNames.has('_rapierPandocDialectExportText'));
  assert.ok(readerNames.includes('_rapierPandocDialectExportText'));

  for (const moved of ['rapierShare', 'rapierCopy', '_rapierShareQuoteCard', '_rapierEditablePageChosen', '_rapierExportSave', '_rapierSendBack']) {
    assert.ok(partNames.has(moved), moved + ' lives in editor/share-part.js');
  }
});

test('built rapier.html stays free of inline part tags and saved copies carry rapier-part-share when built', () => {
  const page = fs.readFileSync(path.join(ROOT, 'rapier.html'), 'utf8');
  assert.deepEqual(page.match(/id="rapier-part-[a-z0-9-]*"/g) || [], []);
  const portablePath = path.join(ROOT, 'dist/chatgpt/rapier.html');
  if (fs.existsSync(portablePath)) {
    const portable = fs.readFileSync(portablePath, 'utf8');
    assert.ok(portable.includes('id="rapier-part-share"'));
  }
});

test('FAULT-6: offline web sender never fails Share, carries every available part, and reports absent needed parts in one plain line', async () => {
  const shareSrc = fs.readFileSync(path.join(ROOT, 'editor/share.js'), 'utf8');
  const partsSrc = fs.readFileSync(path.join(ROOT, 'shell/parts.js'), 'utf8');
  const bundleSrc = fs.readFileSync(path.join(ROOT, 'shell/bundle-io.js'), 'utf8');
  const portable = await import(pathToFileURL(path.join(ROOT, 'skills/rapier-html/wrap.mjs')).href);
  const ledger = await import(pathToFileURL(path.join(ROOT, 'kit/ledger/format.mjs')).href);

  const hash = bytes => createHash('sha384').update(bytes).digest('base64');
  const partIds = ['fonts', 'sheets', 'share', 'find', 'diff', 'compare', 'review', 'partshared', 'sourceview', 'tables', 'agent', 'drawing'];
  const labels = {
    fonts: 'Font library', sheets: 'Sheets', share: 'Share', find: 'Find', diff: 'Compare', compare: 'Compare',
    review: 'Review', partshared: 'Shared', sourceview: 'Source view', tables: 'Tables', agent: 'Agent', drawing: 'Drawing',
  };
  const bodies = Object.fromEntries(partIds.map(id => [id, Buffer.from('packed-' + id)]));
  const pins = partIds.map(id => ({
    id, label: labels[id], file: 'rapier-' + id + '-0000000000000000.txt',
    bytes: bodies[id].length, sri: hash(bodies[id]), release: '1.3.0',
  }));
  const tag = (id, text, type = 'application/rapier-runtime') => ({
    id, tagName: 'SCRIPT', type, textContent: text,
    outerHTML: '<script type="' + type + '" id="' + id + '">' + text + '</script>',
    cloneNode() { return {...this}; }, removeAttribute() {},
  });

  function buildSender({online = false, sealed = false, cached = [], warmed = [], carried = []} = {}) {
    const kept = new Map(), requests = [];
    for (const id of cached) kept.set('rapier-' + id + '-0000000000000000.txt', {bytes: bodies[id]});
    const rows = ['platform', 'codec', 'styles', 'editor'].map(id => tag('rapier-' + id + '-runtime', 'core-' + id));
    rows.push(tag('rapier-jxl-worker', 'jxl-worker', 'application/rapier-jxl-worker'));
    for (const id of carried) rows.push(tag('rapier-part-' + id, bodies[id].toString()));
    const document = {
      head: {},
      body: {children: rows, classList: {contains: () => false}},
      readyState: 'complete',
      getElementById: id => rows.find(r => r.id === id) || null,
      querySelector: () => ({content: sealed ? "connect-src 'none'" : "connect-src 'self'"}),
      querySelectorAll: sel => sel === 'script' ? rows : [],
    };
    const platform = {environment: {id: 'web', native: false}};
    const window = {RapierPlatform: platform, dispatchEvent() {}};
    const location = {href: 'https://rapier.website/', origin: 'https://rapier.website'};
    let allowWarmFetch = false;
    const bundle = vm.runInNewContext(bundleSrc + '\nRapierBundleIO;', {
      window: {crypto: webcrypto, location}, crypto: webcrypto, location, document: {querySelector: () => null},
      URL, TextDecoder, TextEncoder, Uint8Array, ArrayBuffer, Blob, AbortController, AbortSignal, setTimeout, clearTimeout, btoa, atob,
      fetch: async url => {
        requests.push(String(url));
        if (!online && !allowWarmFetch) throw new TypeError('offline');
        const id = partIds.find(k => String(url).includes('rapier-' + k + '-'));
        return new Response(bodies[id]);
      },
    });
    const ctx = vm.createContext({
      window, document, navigator: {onLine: online}, RapierPlatform: platform,
      URL, TextDecoder, TextEncoder, Blob, console, CustomEvent: class {}, dispatchEvent() {},
      RapierPortableShell: {head: '<meta charset="UTF-8"><title>Rapier</title>', first: '<main></main>'},
      RapierPortablePage: portable, RapierLedger: ledger, RapierTextCodec: {maxDocumentBytes: 64 * 1024 * 1024},
      RapierImageAssets: {markdownParser: () => ({parse: () => []}), markdownBodyOffset: () => 0},
      RapierMarkdownSpec: {isTemplatePage: () => false},
      _rapierWhenRuntime: async () => {},
      _rapierInterchangeFonts: async cap => cap,
      _rapierRenderModule: () => ({
        _rapierRenderSemanticRoot: () => ({innerHTML: '<p>Hello</p>'}),
        _rapierHeldPicturesAsWords: x => x,
        _rapierProjectPortableRoot: x => x,
      }),
      _rapierExportStem: () => 'note',
      EXT_TO_LANG: {},
      RapierBundleIO: {
        ...bundle,
        hostedUrl: () => null, pluginUrl: () => null, shortUrl: x => x,
        sameOriginUrl: p => 'https://rapier.website/' + p,
        store: () => ({
          get: async k => kept.get(k),
          keys: async () => [...kept.keys()],
          put: async (k, v) => { kept.set(k, v); return true; },
          remove: async k => kept.delete(k),
        }),
      },
    });
    vm.runInContext(partsSrc.replace('/* RAPIER_PARTS */ null', JSON.stringify(pins)) + '\nglobalThis.RapierParts = RapierParts;\n' + shareSrc, ctx);
    return {ctx, requests, warmNow: async () => {
      allowWarmFetch = true;
      for (const id of warmed) ctx.RapierParts.warm(id);
      await new Promise(r => setTimeout(r, 20));
      allowWarmFetch = false;
      requests.length = 0;
    }};
  }

  const canonical = '# Note\n\nHello offline world.\n';
  const metadata = {filename: 'note.md', docKind: 'markdown'};
  const initial = ledger.exportLedger({text: '# Note\n\nHello.\n', metadata, records: [], documentAuthority: 'f6-doc', complete: true});
  const agentLedger = ledger.replaceLedgerText(initial, canonical, {actor: {kind: 'agent', id: 'pair'}, operation: 'document.edit'});

  const offline = buildSender({online: false, cached: ['sheets', 'share'], warmed: ['find']});
  await offline.warmNow();
  const prep = await offline.ctx._rapierPrepareEditablePage(
    {canonical, metadata, ledger: agentLedger, carried: 'history'},
    {also: ['drawing']},
  );
  const out = prep.write(prep.needs, 'history');
  const html = await out.blob.text();
  assert.deepEqual(offline.requests, [], 'offline sender makes zero network requests');
  assert.ok(html.includes('id="rapier-part-sheets"'), 'carries cached sheets');
  assert.ok(html.includes('id="rapier-part-share"'), 'carries cached share');
  assert.ok(html.includes('id="rapier-part-find"'), 'carries warmed in-memory find');
  assert.ok(!html.includes('id="rapier-part-fonts"'), 'omits uncached fonts without failing');
  assert.ok(!html.includes('id="rapier-part-agent"'), 'omits uncached agent without failing');
  assert.equal(typeof out.missingWords, 'string', 'exposes missingWords');
  assert.ok(out.missingWords.length > 0, 'tells the sender when needed parts are absent');
  assert.ok(!out.missingWords.includes(';'), 'missingWords uses plain prose without semicolons');
  assert.ok(out.linkedWords.includes(out.missingWords), 'Save/Share toast surfaces missingWords');

  const online = buildSender({online: true});
  const onlinePrep = await online.ctx._rapierPrepareEditablePage({canonical, metadata, ledger: null, carried: 'none'});
  const onlineOut = onlinePrep.write(onlinePrep.needs, 'none');
  assert.equal(onlineOut.missingWords, '', 'online complete share shows no missing-part warning');
  assert.equal(onlineOut.linkedWords, '', 'online complete share has empty linkedWords');

  const sealed = buildSender({
    online: false, sealed: true,
    carried: ['fonts', 'sheets', 'share', 'find', 'diff', 'compare', 'review', 'partshared', 'sourceview', 'tables'],
  });
  const sealedPrep = await sealed.ctx._rapierPrepareEditablePage({canonical, metadata, ledger: null, carried: 'none'});
  const sealedOut = sealedPrep.write(sealedPrep.needs, 'none');
  assert.deepEqual(sealed.requests, [], 'sealed offline sender makes zero requests');
  assert.equal(sealedOut.missingWords, '', 'complete sealed .rapier.html shows no missing-part warning');

  const sharePartSrc = fs.readFileSync(path.join(ROOT, 'editor/share-part.js'), 'utf8');
  for (const [label, prepared] of [['missing', prep], ['complete', onlinePrep]]) {
    const mkEl = tag => {
      const attrs = {}, children = [];
      return {
        tagName: tag.toUpperCase(), className: '', dataset: {}, textContent: '', hidden: false, type: '', children,
        setAttribute(k, v) { attrs[k] = v; },
        getAttribute(k) { return attrs[k]; },
        append(...nodes) { children.push(...nodes); },
        replaceChildren(...nodes) { children.length = 0; children.push(...nodes); },
        querySelector(sel) {
          const walk = list => {
            for (const n of list) {
              if (sel === '.export-choice__label' && n.className === 'export-choice__label') return n;
              if (sel === '.export-choice__description' && n.className === 'export-choice__description') return n;
              if (sel === '.export-choice-toggle__state' && n.className === 'export-choice-toggle__state') return n;
              if (sel === '[data-editor-file-missing]' && n.dataset && 'editorFileMissing' in n.dataset) return n;
              const hit = walk(n.children || []);
              if (hit) return hit;
            }
            return null;
          };
          return walk(children);
        },
        querySelectorAll(sel) {
          const out = [];
          const walk = list => {
            for (const n of list) {
              if (sel === '[data-editor-file]' && n.dataset?.editorFile) out.push(n);
              walk(n.children || []);
            }
          };
          walk(children);
          return out;
        },
      };
    };
    const list = mkEl('div'), go = mkEl('button');
    const goLabel = mkEl('span'); goLabel.className = 'export-choice__label';
    const goDesc = mkEl('span'); goDesc.className = 'export-choice__description';
    go.append(goLabel, goDesc);
    let clickHandler = null;
    const overlay = {
      querySelector: sel => sel === '.editor-file-choices' ? list : sel === '[data-editor-file="go"]' ? go : null,
      addEventListener: (_e, fn) => { clickHandler = fn; },
      removeEventListener: () => {},
    };
    const sheetCtx = vm.createContext({
      document: {getElementById: id => id === 'editor-file-overlay' ? overlay : null, createElement: mkEl},
      Set, Promise,
      _rapierPrepareEditablePage: async () => prepared,
      _rapierEditablePageKeeps: () => [],
      _rapierShareSize: n => n + ' B',
      openDialog: () => {
        clickHandler({target: {closest: () => ({dataset: {editorFile: 'go'}})}});
      },
      closeDialog: () => {},
    });
    vm.runInContext(sharePartSrc, sheetCtx);
    const chosen = await sheetCtx._rapierEditablePageChosen(
      {canonical, metadata, ledger: label === 'missing' ? agentLedger : null, carried: label === 'missing' ? 'history' : 'none'},
      'share',
      {check() {}, end() {}},
    );
    const missingEl = list.querySelector('[data-editor-file-missing]');
    assert.ok(missingEl, label + ': missing-parts notice element mounted');
    if (label === 'missing') {
      assert.equal(missingEl.hidden, false, 'offline missing-parts line is visible in Share sheet');
      assert.equal(missingEl.textContent, chosen.missingWords);
    } else {
      assert.equal(missingEl.hidden, true, 'complete share hides missing-parts line');
      assert.equal(missingEl.textContent, '');
    }
  }
});

test('FAULT-7: Save from rapier.website preserves drawing part for documents with drawings or paintings', async () => {
  const shareSrc = fs.readFileSync(path.join(ROOT, 'editor/share.js'), 'utf8');
  const partsSrc = fs.readFileSync(path.join(ROOT, 'shell/parts.js'), 'utf8');
  const bundleSrc = fs.readFileSync(path.join(ROOT, 'shell/bundle-io.js'), 'utf8');
  const portable = await import(pathToFileURL(path.join(ROOT, 'skills/rapier-html/wrap.mjs')).href);
  const drawCore = await import(pathToFileURL(path.join(ROOT, 'draw/core.mjs')).href);
  const imageAssets = await import(pathToFileURL(path.join(ROOT, 'images/assets.mjs')).href);
  const mdMod = await import(pathToFileURL(path.join(ROOT, 'shell/vendor/markdown-it-15.0.3.es2022.umd.js')).href);
  if (!globalThis.markdownit) globalThis.markdownit = mdMod.default || mdMod;

  const hash = bytes => createHash('sha384').update(bytes).digest('base64');
  const drawingBody = Buffer.from('packed-drawing-part');
  const fontsBody = Buffer.from('packed-fonts-part');
  const pins = [
    {id: 'fonts', label: 'Font library', file: 'rapier-fonts-0000000000000000.txt', bytes: fontsBody.length, sri: hash(fontsBody), release: '1.3.0'},
    {id: 'drawing', label: 'Drawing', file: 'rapier-drawing-0000000000000000.txt', bytes: drawingBody.length, sri: hash(drawingBody), release: '1.3.0'},
  ];
  const tag = (id, text, type = 'application/rapier-runtime') => ({
    id, tagName: 'SCRIPT', type, textContent: text,
    outerHTML: '<script type="' + type + '" id="' + id + '">' + text + '</script>',
    cloneNode() { return {...this}; }, removeAttribute() {},
  });

  const {createPaintPNGCodec} = await import(pathToFileURL(path.join(ROOT, 'draw/paint-png.mjs')).href);
  const drawSvg = drawCore._rapierDrawBuildSVG({
    version: drawCore.RAPIER_DRAW_VERSION, canvas: {w: 200, h: 120}, strokes: [],
    shapes: [{id: 's1', recognized: 'text', geom: {cx: 60, cy: 50}, label: 'Box'}],
  });
  const paintRaster = createPaintPNGCodec().encode({width: 2, height: 2, data: new Uint8ClampedArray(16).fill(120)});
  const paintSvg = drawCore._rapierDrawBuildSVG(drawCore._rapierDrawAdmitRecipe({
    version: drawCore.RAPIER_DRAW_VERSION, canvas: {w: 100, h: 100}, tool: 'water', strokes: [],
    shapes: [{
      id: 'p1', stroke: null, recognized: 'paint', asDrawn: false, brush: 'ink', style: null,
      geom: {cx: 50, cy: 50, w: 2, h: 2}, raster: paintRaster,
      paint: {mode: 'water', paper: 'cold-press', brush: 'water/round', px: [2, 2], scale: 1},
    }],
  }));
  assert.ok(drawCore._rapierDrawReadRecipeFromSVGText(drawSvg), 'drawing fixture carries valid recipe');
  assert.ok(drawCore._rapierDrawReadRecipeFromSVGText(paintSvg), 'painting fixture carries valid recipe');

  const drawDoc = '# Sketch\n\n![Sketch][d1]\n\n[d1]: data:image/svg+xml;base64,' + Buffer.from(drawSvg, 'utf8').toString('base64') + '\n';
  const paintDoc = '# Painting\n\n![Painting][p1]\n\n[p1]: data:image/svg+xml;base64,' + Buffer.from(paintSvg, 'utf8').toString('base64') + '\n';
  const plainDoc = '# Plain\n\nNo drawings here.\n';

  const rows = ['platform', 'codec', 'styles', 'editor'].map(id => tag('rapier-' + id + '-runtime', 'core-' + id));
  rows.push(tag('rapier-jxl-worker', 'jxl-worker', 'application/rapier-jxl-worker'));
  const document = {
    head: {},
    body: {children: rows, classList: {contains: () => false}},
    readyState: 'complete',
    getElementById: id => rows.find(r => r.id === id) || null,
    querySelector: () => ({content: "connect-src 'self'"}),
    querySelectorAll: sel => sel === 'script' ? rows : [],
  };
  const platform = {environment: {id: 'web', native: false}};
  const window = {RapierPlatform: platform, dispatchEvent() {}};
  const location = {href: 'https://rapier.website/', origin: 'https://rapier.website'};
  const kept = new Map();
  const bundle = vm.runInNewContext(bundleSrc + '\nRapierBundleIO;', {
    window: {crypto: webcrypto, location}, crypto: webcrypto, location, document: {querySelector: () => null},
    URL, TextDecoder, TextEncoder, Uint8Array, ArrayBuffer, Blob, AbortController, AbortSignal, setTimeout, clearTimeout, btoa, atob,
    fetch: async url => new Response(String(url).includes('drawing') ? drawingBody : fontsBody),
  });
  const ctx = vm.createContext({
    window, document, navigator: {onLine: true}, RapierPlatform: platform,
    URL, TextDecoder, TextEncoder, Blob, console, CustomEvent: class {}, dispatchEvent() {},
    RapierPortableShell: {head: '<meta charset="UTF-8"><title>Rapier</title>', first: '<main></main>'},
    RapierPortablePage: portable, RapierTextCodec: {maxDocumentBytes: 64 * 1024 * 1024},
    RapierImageAssets: imageAssets,
    RapierDrawCore: drawCore,
    RapierMarkdownSpec: {isTemplatePage: () => false},
    _rapierWhenRuntime: async () => {},
    _rapierInterchangeFonts: async cap => cap,
    _rapierPrepareInterchangeContext: async (_opts, cap) => ({...cap, semanticRoot: {innerHTML: '<p>Visual</p>'}}),
    _rapierRenderModule: () => ({
      _rapierRequireOfflinePageImages() {},
      _rapierRenderSemanticRoot: () => ({innerHTML: '<p>Plain</p>'}),
      _rapierHeldPicturesAsWords: x => x,
      _rapierProjectPortableRoot: x => x,
    }),
    _rapierExportStem: () => 'doc',
    EXT_TO_LANG: {},
    RapierBundleIO: {
      ...bundle,
      hostedUrl: () => null, pluginUrl: () => null, shortUrl: x => x,
      sameOriginUrl: p => 'https://rapier.website/' + p,
      store: () => ({
        get: async k => kept.get(k),
        keys: async () => [...kept.keys()],
        put: async (k, v) => { kept.set(k, v); return true; },
        remove: async k => kept.delete(k),
      }),
    },
  });
  vm.runInContext(partsSrc.replace('/* RAPIER_PARTS */ null', JSON.stringify(pins)) + '\nglobalThis.RapierParts = RapierParts;\n' + shareSrc, ctx);

  for (const [label, canonical] of [['drawing', drawDoc], ['painting', paintDoc]]) {
    const saved = await ctx._rapierBuildEditablePage(
      {canonical, metadata: {filename: label + '.rapier.html', docKind: 'markdown'}, ledger: null, carried: 'none'},
      {also: []},
    );
    const html = await saved.blob.text();
    assert.ok(saved.included.includes('drawing'), label + ': Save includes drawing in included choices');
    assert.ok(html.includes('id="rapier-part-drawing"'), label + ': Save carries rapier-part-drawing');
  }

  const plainSaved = await ctx._rapierBuildEditablePage(
    {canonical: plainDoc, metadata: {filename: 'plain.rapier.html', docKind: 'markdown'}, ledger: null, carried: 'none'},
    {also: []},
  );
  const plainHtml = await plainSaved.blob.text();
  assert.ok(!plainSaved.included.includes('drawing'), 'plain doc Save omits drawing');
  assert.ok(!plainHtml.includes('id="rapier-part-drawing"'), 'plain doc Save omits rapier-part-drawing');
});

test('FAULT-10: _rapierSwitchSlide lays the selection ink over the visible buttons only, so a switch with a hidden button stays aligned', async () => {
  const engineSrc = fs.readFileSync(path.join(ROOT, 'editor/engine.js'), 'utf8');
  const slideStart = engineSrc.indexOf('function _rapierSwitchTap(');
  const slideEnd = engineSrc.indexOf('function renderSwitch(', slideStart);
  assert.ok(slideStart > 0 && slideEnd > slideStart, 'the switch slide code is found');
  const slideCtx = vm.createContext({
    document: {
      documentElement: {},
      createElement: tag => ({tagName: tag.toUpperCase(), className: '', style: {}, dataset: {}, children: [], childNodes: [],
        setAttribute() {}, appendChild(c) { this.children.push(c); return c; }, getBoundingClientRect() { return {}; }}),
    },
    ResizeObserver: class { observe() {} unobserve() {} },
    Math,
  });
  vm.runInContext(engineSrc.slice(slideStart, slideEnd), slideCtx);
  const button = (hidden, active) => ({tagName: 'BUTTON', hidden, className: '', style: {cssText: ''}, dataset: {}, childNodes: [],
    offsetLeft: 0, offsetTop: 0, offsetWidth: 100, offsetHeight: 40, matches: sel => sel === 'button', hasAttribute: name => name === 'data-active' && active,
    setAttribute() {}, getAttribute: () => null, closest: () => null});
  const group = {classList: {contains: name => name === 'theme-switcher', add() {}, remove() {}, toggle() {}}, dataset: {}, clientWidth: 200, clientHeight: 40,
    children: [button(false, true), button(false, false), button(true, false)], closest: () => null, querySelector: () => null, matches: () => false,
    getAttribute: () => null, setAttribute() {}, hasAttribute: () => false, addEventListener() {}, removeEventListener() {}, appendChild(node) { this.children.push(node); return node; }, isConnected: true};
  slideCtx._rapierSwitchSlide(group);
  assert.equal(group._rapierSwitch.ink.children.length, 2, '_rapierSwitchSlide clones only the 2 visible buttons when one is hidden');
});
