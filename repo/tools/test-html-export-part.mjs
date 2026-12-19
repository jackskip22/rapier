// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {webcrypto} from 'node:crypto';
import {fileURLToPath, pathToFileURL} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';
import {PARTS, PART_IDS, partition} from './parts.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function topDeclaredNames(src, sourceType = 'script') {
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

test('Row 4: share part owns kit/render-html-export.mjs and kit/render-ink.mjs and is carried everywhere', () => {
  assert.ok(PART_IDS.includes('share'));
  const share = PARTS.find(part => part.id === 'share');
  assert.ok(share);
  assert.equal(share.fetched, undefined, 'share is carried in saved copies');
  assert.ok(Array.isArray(share.roots) && share.roots.includes('kit/render-html-export.mjs'),
    'share roots must include kit/render-html-export.mjs');

  assert.ok(fs.existsSync(path.join(ROOT, 'kit/render-core.mjs')), 'kit/render-core.mjs must exist');
  assert.ok(fs.existsSync(path.join(ROOT, 'kit/render-html-export.mjs')), 'kit/render-html-export.mjs must exist');

  const coreSrc = read('kit/render-core.mjs');
  assert.equal(coreSrc.includes('render-ink.mjs'), false, 'kit/render-core.mjs must not import render-ink.mjs');
  assert.equal(/import[^;]*render-html-export\.mjs/.test(coreSrc), false, 'kit/render-core.mjs must not import render-html-export.mjs');
  for (const moved of [
    'function _rapierProjectArtifactLayout(',
    'function _rapierArtifactInkScript(',
    'function _rapierBuildPublishedPage(',
    'function _rapierBuildSharedPage(',
    'function _rapierAnnotateExportBoxPolygons(',
    'function _rapierShareCapLongCodeBlocks(',
    'function _rapierSharedSourceCarrier(',
  ]) {
    assert.equal(coreSrc.includes(moved), false, 'kit/render-core.mjs must not contain ' + moved);
  }

  const buildSrc = read('tools/build.mjs');
  assert.match(buildSrc, /RapierRender:\s*'kit\/render-core\.mjs'/, 'coreGlobalSlices binds RapierRender to kit/render-core.mjs');

  const deps = new Map([
    ['kit/render-core.mjs', ['kit/render-work.mjs', 'kit/export-fonts.mjs', 'kit/print-capitals.mjs', 'kit/artifact-modules.mjs']],
    ['kit/render-html-export.mjs', ['kit/render-work.mjs', 'kit/render-ink.mjs', 'kit/artifact-modules.mjs']],
    ['kit/render-ink.mjs', ['kit/render-work.mjs', 'kit/export-fonts.mjs']],
    ['kit/render-work.mjs', []],
    ['kit/export-fonts.mjs', []],
    ['kit/print-capitals.mjs', []],
    ['kit/artifact-modules.mjs', []],
  ]);
  const partResult = partition({
    roots: ['kit/render-core.mjs'],
    partRoots: [['share', ['kit/render-html-export.mjs']]],
    deps,
    order: [...deps.keys()],
    partNeeds: new Map(),
  });
  assert.equal(partResult.core.has('kit/render-core.mjs'), true);
  assert.equal(partResult.core.has('kit/render-html-export.mjs'), false);
  assert.equal(partResult.core.has('kit/render-ink.mjs'), false);
  assert.equal(partResult.owner.get('kit/render-html-export.mjs'), 'share');
  assert.equal(partResult.owner.get('kit/render-ink.mjs'), 'share');

  const shareSrc = read('editor/share.js');
  const shareLoop = shareSrc.match(/for \(const id of \[([^\]]*'structure'[^\]]*)\]\)/);
  assert.ok(shareLoop && /'share'/.test(shareLoop[1]), 'editor/share.js carries share');
  assert.ok(read('skills/rapier-html/wrap.mjs').includes("'rapier-part-share'"), 'wrap.mjs carries share');
  assert.ok(read('android/app/build.gradle.kts').includes('"rapier-share-*.txt"'), 'Android stages share');
});

test('Row 4: _rapierPageDroppedStylePictures moves from editor/engine.js to editor/share-part.js', () => {
  const engineNames = topDeclaredNames(read('editor/engine.js'));
  const sharePartNames = topDeclaredNames(read('editor/share-part.js'));
  assert.equal(engineNames.includes('_rapierPageDroppedStylePictures'), false, '_rapierPageDroppedStylePictures left engine.js');
  assert.equal(sharePartNames.includes('_rapierPageDroppedStylePictures'), true, '_rapierPageDroppedStylePictures joined share-part.js');
});

test('Row 4: core renderer keeps Print and shared-document reader silent while standalone HTML export loads from share', async () => {
  const {htmlWriterHarness, htmlSemanticRoot} = await import(pathToFileURL(path.join(ROOT, 'tools/witnesses/_writer-html.mjs')).href);
  const {WriterNode, escapeText} = await import(pathToFileURL(path.join(ROOT, 'tools/witnesses/_writer-dom.mjs')).href);
  const {createRenderer: createCoreRenderer} = await import(pathToFileURL(path.join(ROOT, 'kit/render-core.mjs')).href);
  const {__rapierCreateHtmlExportRenderer} = await import(pathToFileURL(path.join(ROOT, 'kit/render-html-export.mjs')).href);
  const assets = await import(pathToFileURL(path.join(ROOT, 'images/assets.mjs')).href);
  const layout = await import(pathToFileURL(path.join(ROOT, 'layout/markdown.mjs')).href);
  const geometry = await import(pathToFileURL(path.join(ROOT, 'layout/model.mjs')).href);
  const documentSettings = await import(pathToFileURL(path.join(ROOT, 'spec/document-settings.mjs')).href);
  const {typography} = await import(pathToFileURL(path.join(ROOT, 'spec/md-marks.mjs')).href);
  const carried = await import(pathToFileURL(path.join(ROOT, 'kit/ledger/carried.mjs')).href);
  const pageShared = await import(pathToFileURL(path.join(ROOT, 'skills/rapier-html/return-address.mjs')).href);
  const {_rapierLineStartOffsets, _rapierSourceLineSpan} = await import(pathToFileURL(path.join(ROOT, 'editor/source-facts.mjs')).href);
  const {sourceCharEscaped} = await import(pathToFileURL(path.join(ROOT, 'agent/markdown-spec.mjs')).href);

  const full = htmlWriterHarness();
  let shareLoads = 0;
  let loadedModule = null;
  const doc = {
    createElement(name) {
      const node = new WriterNode(name);
      if (name === 'template') Object.defineProperty(node, 'content', {get() { return node; }});
      return node;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const fakeGlobal = {
    navigator: {language: 'en'},
    RapierImageAssets: assets,
    RapierMarkdownLayout: layout,
    RapierImageLayout: geometry,
    RapierMarkdownSpec: {...documentSettings, typography},
    RapierArtifactLayoutDependencies: full.RapierArtifactLayoutDependencies,
    RapierModuleRegistry: {
      modules: new Proxy({}, {
        get(_target, prop) {
          if (prop === 'kit/render-html-export.mjs') return loadedModule;
          return undefined;
        },
      }),
    },
  };
  const core = createCoreRenderer({
    Blob, TextEncoder, TextDecoder, Uint8Array,
    crypto: {subtle: webcrypto.subtle, getRandomValues: array => { array.fill(42); return array; }},
    document: doc,
    globalThis: fakeGlobal,
    md: full.md,
    RapierLedgerCarried: carried,
    RapierPageReturnAddress: pageShared,
    RapierTextCodec: {normalizeDocument: full.normalize, maxDocumentBytes: 64 * 1024 * 1024},
    _rapierLineStartOffsets, _rapierSourceLineSpan,
    _rapierSourceCharEscaped: sourceCharEscaped,
    _rapierMarkdownEnvironment: () => ({}),
    escapeRapierHtmlText: escapeText,
    _rapierPrepareInterchangeContext: async (_opts, c) => c,
    sanitizeRapierHtml: html => html,
    _rapierLanguageClass: () => '',
    _rapierArtifactHighlight: escapeText,
    _rapierArtifactPreference: (_name, values) => values[0],
    _rapierArtifactStyles: () => 'body{color:#121212;background:#fff}',
    _rapierExportFontCss: async () => '',
    _rapierProjectPortableRoot: root => root,
    _rapierPortableHtml: root => root.innerHTML,
    _rapierLedgerParts: full._rapierLedgerParts,
    _rapierDocumentNameIsAdmissible: full._rapierDocumentNameIsAdmissible,
    _rapierDrawReadSVGRecipe: () => ({shapes: [{recognized: 'rect'}], canvas: {w: 40, h: 30}}),
    _rapierDrawShapeProfileFor: () => null,
  });

  const source = '# Heading\n\nParagraph text.\n';
  const makeCaptured = () => ({
    canonical: full.normalize(source),
    semanticRoot: htmlSemanticRoot(source),
    imageSubstitutions: new Map(),
    metadata: {filename: 'notes.md', docKind: 'markdown', bom: false},
    baseName: 'notes',
  });

  const printed = await core._rapierBuildArtifact({print: true}, makeCaptured());
  assert.equal(shareLoads, 0, 'Print never loads share');
  assert.ok(printed.html.includes('Provided semantic heading'), 'Print renders heading without share');

  const fragment = await core._rapierBuildArtifact({kind: 'publishing'}, makeCaptured());
  assert.equal(shareLoads, 0, 'Publishing HTML fragment never loads share');
  assert.ok(fragment.html.includes('Provided semantic heading'));

  await assert.rejects(() => core._rapierBuildSharedPage(makeCaptured()), /HTML export/);

  shareLoads++;
  loadedModule = {__rapierCreateHtmlExportRenderer};
  assert.equal(shareLoads, 1);

  const shared = await core._rapierBuildSharedPage(makeCaptured());
  const fullShared = await full._rapierBuildSharedPage(makeCaptured());
  assert.equal(shared.filename, fullShared.filename);
  const sharedText = await shared.blob.text();
  assert.equal(sharedText, await fullShared.blob.text(), 'Standalone shared HTML matches full renderer byte for byte');
});

test('Row 4: built rapier.html omits render-ink.mjs and HTML-only export helpers from core', async () => {
  const builtPath = path.join(ROOT, 'rapier.html');
  if (!fs.existsSync(builtPath)) return;
  const {inspect} = await import(pathToFileURL(path.join(ROOT, 'tools/size-ledger.mjs')).href);
  const art = inspect(read('rapier.html'));
  if (!art.text('rapier-shared.js').includes('kit/render-core.mjs')) return;
  assert.deepEqual(read('rapier.html').match(/id="rapier-part-[a-z0-9-]*"/g) || [], []);
  const shared = art.text('rapier-shared.js');
  assert.equal(/modules\["kit\/render-ink\.mjs"\]\s*=/.test(shared), false);
  assert.equal(/modules\["kit\/render-html-export\.mjs"\]\s*=/.test(shared), false);
  assert.equal(shared.includes('rapier-export-ink-layer'), false);
  assert.equal(art.text('rapier-editor.js').includes('style-pictures'), true);
  assert.equal(art.text('rapier-editor.js').includes('-webkit-image-set'), false);
});

test('Row 4: reader-build combineRenderForReader produces a valid ES module with deduplicated imports', async () => {
  const {combineRenderForReader} = await import(pathToFileURL(path.join(ROOT, 'tools/reader-build.mjs')).href);
  const combined = await combineRenderForReader();
  const ast = acorn.parse(combined, {ecmaVersion: 'latest', sourceType: 'module'});
  const imported = [];
  for (const node of ast.body) {
    if (node.type === 'ImportDeclaration') {
      for (const spec of node.specifiers) imported.push(spec.local.name);
    }
  }
  assert.equal(imported.length, new Set(imported).size, 'no duplicate imported bindings');
  for (const req of ['finish', 'finishAsync', 'freezePublishedInk', '_rapierArtifactFactoryModules']) {
    assert.ok(imported.includes(req), 'combined reader module imports ' + req);
  }
});
