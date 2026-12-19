// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {PARTS, PART_IDS, partition} from './parts.mjs';
import {EXTRACTED_PARTS} from './check-satellite-support.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Rank 7: word part owns kit/render-docx.mjs and editor/word-part.js and is carried in saved copies and Share', () => {
  assert.ok(PART_IDS.includes('word'));
  const word = PARTS.find(p => p.id === 'word');
  assert.ok(word);
  assert.equal(word.fetched, undefined, 'word part stays carried');
  assert.ok(Array.isArray(word.roots) && word.roots.includes('kit/render-docx.mjs'), 'word.roots includes kit/render-docx.mjs');
  assert.ok(word.scripts.includes('editor/word-part.js'), 'word.scripts includes editor/word-part.js');
  assert.ok(EXTRACTED_PARTS.includes('editor/word-part.js'), 'EXTRACTED_PARTS includes editor/word-part.js');

  const scripts = JSON.parse(read('editor/scripts.json'));
  assert.ok(scripts.includes('editor/word-part.js'));

  const shareSrc = read('editor/share.js');
  const shareLoop = shareSrc.match(/for \(const id of \[([^\]]*'structure'[^\]]*)\]\)/);
  assert.ok(shareLoop && /'word'/.test(shareLoop[1]), 'editor/share.js carries word');
  assert.ok(read('skills/rapier-html/wrap.mjs').includes("'rapier-part-word'"), 'wrap.mjs carries word');
  assert.ok(read('android/app/build.gradle.kts').includes('"rapier-word-*.txt"'), 'Android stages word');

  const coreRender = read('kit/render-core.mjs');
  assert.equal(coreRender.includes('function _rapierDocxRenderStyles('), false, '_rapierDocxRenderStyles left kit/render-core.mjs');
  assert.equal(/import[^;]*render-docx\.mjs/.test(coreRender), false, 'kit/render-core.mjs does not statically import render-docx.mjs');
  assert.equal(fs.existsSync(path.join(ROOT, 'kit/render-docx.mjs')), true, 'kit/render-docx.mjs exists');

  const deps = new Map([
    ['kit/render-core.mjs', []],
    ['kit/render-docx.mjs', []],
  ]);
  const partRes = partition({
    roots: ['kit/render-core.mjs'],
    partRoots: [['word', ['kit/render-docx.mjs']]],
    deps,
    order: ['kit/render-core.mjs', 'kit/render-docx.mjs'],
    partNeeds: new Map(),
  });
  assert.equal(partRes.core.has('kit/render-docx.mjs'), false);
  assert.equal(partRes.owner.get('kit/render-docx.mjs'), 'word');

  const engineSrc = read('editor/engine.js');
  const wordPartSrc = read('editor/word-part.js');
  for (const sig of [
    'const RAPIER_DOCX_EMBEDDED_IMAGE_WARN_BYTES =',
    'const _rapierDocxRuntime =',
    'const _rapierDocxWarningResolvers =',
    'function _rapierAnalyzePortability(',
    'function _rapierDocxReplaceImage(',
    'async function _rapierBuildDocxHtml(',
    'function _rapierConfirmDocxWarnings(',
    'function rapierResolveDocxWarning(',
    'function _rapierDocxIssueSummary(',
    'function _rapierCarryWillMarkersXml(',
    'async function _rapierDocxRasterImage(',
    'async function _rapierConvertPortableHtmlToDocx(',
    'async function _rapierBuildDocxArtifact(',
    'async function _rapierCreateDocxArtifact(',
    'async function _rapierPerformDocxAction(',
    'function _rapierExportDocx(',
  ]) {
    assert.equal(engineSrc.includes(sig), false, sig + ' left editor/engine.js');
    assert.equal(wordPartSrc.includes(sig), true, sig + ' joined editor/word-part.js');
  }
});

test('Rank 7: core renderer stays silent on Print/HTML while _rapierDocxRenderStyles and rapierExport(docx) load word on demand', async () => {
  const {createRenderer: createCoreRenderer} = await import(pathToFileURL(path.join(ROOT, 'kit/render-core.mjs')).href);
  const {__rapierCreateDocxStyleRenderer} = await import(pathToFileURL(path.join(ROOT, 'kit/render-docx.mjs')).href);

  let loadedDocxMod = null;
  const painted = [];
  const fakeGlobal = {
    RapierModuleRegistry: {
      modules: new Proxy({}, {
        get(_t, k) { return k === 'kit/render-docx.mjs' ? loadedDocxMod : undefined; },
      }),
    },
  };
  const renderer = createCoreRenderer({
    globalThis: fakeGlobal,
    document: {createElement: () => ({})},
    _rapierLanguageClass: () => 'js',
    _rapierPaintCode: (_el, html) => painted.push(html),
    _rapierArtifactHighlight: (txt, lang) => `<span class="${lang}">${txt}</span>`,
    _rapierArtifactPreference: (_n, vals) => vals[0],
    _rapierArtifactStyles: () => '',
  });

  const codeNode = {textContent: 'const x = 1;', innerHTML: '', classList: {add() {}}, querySelector: () => null};
  const fakeRoot = {
    querySelectorAll: sel => sel === 'pre > code' ? [codeNode] : [],
  };

  assert.throws(() => renderer._rapierDocxRenderStyles(fakeRoot), /Word export module is not loaded/);
  loadedDocxMod = {__rapierCreateDocxStyleRenderer};
  renderer._rapierDocxRenderStyles(fakeRoot);
  assert.equal(codeNode.innerHTML, '<span class="js">const x = 1;</span>');

  const engineSrc = read('editor/engine.js');
  const reStart = engineSrc.indexOf('async function rapierExport(fmt) {');
  const reEnd = engineSrc.indexOf('\nasync function ', reStart + 1);
  const rapierExportSrc = engineSrc.slice(reStart, reEnd);
  const partCalls = [];
  let exported = 0;
  const ctx = vm.createContext({
    RapierParts: {
      has: id => id === 'share' || id === 'word',
      ready: () => false,
    },
    _rapierPartReady: async id => {
      partCalls.push(id);
      if (id === 'word') ctx._rapierExportDocx = async () => { exported++; return true; };
      return true;
    },
    _rapierMoveOn() {},
  });
  ctx.globalThis = ctx;
  vm.runInContext(rapierExportSrc, ctx);
  const ok = await ctx.rapierExport('docx');
  assert.equal(ok, true);
  assert.deepEqual(partCalls, ['share', 'word']);
  assert.equal(exported, 1);
});
