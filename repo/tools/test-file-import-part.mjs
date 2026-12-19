// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {PARTS, PART_IDS} from './parts.mjs';
import {EXTRACTED_PARTS} from './check-satellite-support.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Rank 9: convert part owns interchange/convert-import.js while core keeps _rapierImportKind and _rapierPdfSettingsRefresh', () => {
  assert.ok(PART_IDS.includes('convert'));
  const convert = PARTS.find(p => p.id === 'convert');
  assert.ok(convert);
  assert.equal(convert.fetched, undefined, 'convert stays carried');
  assert.deepEqual(convert.scripts, ['interchange/convert-import.js', 'interchange/convert-view.js']);
  assert.ok(EXTRACTED_PARTS.includes('interchange/convert-import.js'));

  const scripts = JSON.parse(read('editor/scripts.json'));
  assert.ok(scripts.indexOf('interchange/convert-import.js') >= 0);
  assert.ok(scripts.indexOf('interchange/convert-import.js') < scripts.indexOf('interchange/convert-view.js'));

  const shareSrc = read('editor/share.js');
  const shareLoop = shareSrc.match(/for \(const id of \[([^\]]*'structure'[^\]]*)\]\)/);
  assert.ok(shareLoop && /'convert'/.test(shareLoop[1]), 'editor/share.js carries convert');
  assert.ok(read('skills/rapier-html/wrap.mjs').includes("'rapier-part-convert'"), 'wrap.mjs carries convert');
  assert.ok(read('android/app/build.gradle.kts').includes('"rapier-convert-*.txt"'), 'Android stages convert');

  const coreBrowser = read('interchange/browser.js');
  const convertImport = read('interchange/convert-import.js');
  assert.equal(coreBrowser.includes('function _rapierImportKind('), true);
  assert.equal(coreBrowser.includes('function _rapierPdfSettingsRefresh('), true);
  for (const moved of [
    'const _rapierDocumentImport =',
    'function _rapierImportFields(',
    'function _rapierImportProgress(',
    'async function _rapierReadImportedDocument(',
    'function _rapierAcceptDocumentImport(',
    'async function _rapierOpenImportedFile(',
    'function _rapierImportedImageSources(',
    'function _rapierImportedMarkdownImageSources(',
  ]) {
    assert.equal(coreBrowser.includes(moved), false, moved + ' left interchange/browser.js');
    assert.equal(convertImport.includes(moved), true, moved + ' joined interchange/convert-import.js');
  }
});

test('Rank 9: Markdown file open stays silent while .docx/.pdf/.ora/.textpack open loads convert on first use', async () => {
  const browserSrc = read('interchange/browser.js');
  const engineSrc = read('editor/engine.js');
  const fnStart = engineSrc.indexOf('async function _rapierOpenFileInputChanged(event) {');
  const fnEnd = engineSrc.indexOf("document.getElementById('file-input')", fnStart);
  assert.ok(fnStart > 0 && fnEnd > fnStart);
  const openChangedSrc = engineSrc.slice(fnStart, fnEnd);

  const partCalls = [];
  const payloads = [];
  const importedCalls = [];
  const ctx = vm.createContext({
    RAPIER_DOCX_MIME: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    _rapierEmbed: {active: false},
    _rapierBootstrapRuntime: {complete: true, failed: false},
    _rapierUntouchedEdge: () => false,
    _rapierSettlePendingDocumentChange() {},
    _rapierMutationStamp: () => ({rev: 1}),
    _rapierIsVectorFile: () => false,
    _rapierProgressTask: () => ({signal: null, yield: async () => {}, set() {}, end() {}}),
    RapierTextCodec: {readDocumentRecord: async f => ({text: f.body, bytes: f.size, bom: false, encoding: 'utf-8'})},
    rapierOpenPlatformPayload: async p => { payloads.push(p); return true; },
    _rapierPartReady: async id => {
      partCalls.push(id);
      if (id === 'convert') {
        ctx._rapierOpenImportedFile = async (file, name, opts) => { importedCalls.push({name, opts}); return true; };
      }
      return true;
    },
    rapier: {identity: {userLoadEpoch: 0}},
    showToast() {},
    _rapierDocumentReadError: e => String(e),
    setTimeout, console, Object, Promise, String,
  });
  ctx.globalThis = ctx;
  ctx.window = ctx;
  vm.runInContext(browserSrc + '\n' + openChangedSrc, ctx);

  await ctx._rapierOpenFileInputChanged({target: {files: [{name: 'notes.md', type: 'text/markdown', size: 12, body: '# Hi\n'}], value: 'x'}});
  assert.deepEqual(partCalls, [], 'Markdown open must never load convert');
  assert.equal(payloads.length, 1);

  await ctx._rapierOpenFileInputChanged({target: {files: [{name: 'report.docx', type: '', size: 120}], value: 'x'}});
  assert.deepEqual(partCalls, ['convert'], 'DOCX open loads convert on first use');
  assert.equal(importedCalls.length, 1);
  assert.equal(importedCalls[0].name, 'report.docx');
});
