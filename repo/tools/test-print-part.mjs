// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {PARTS, PART_IDS, partition} from './parts.mjs';
import {EXTRACTED_PARTS} from './check-satellite-support.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('print part owns kit/render-print.mjs and editor/print-part.js and is carried offline in saved copies and Share', () => {
  assert.ok(PART_IDS.includes('print'));
  const printPart = PARTS.find(p => p.id === 'print');
  assert.ok(printPart);
  assert.equal(printPart.fetched, undefined, 'print part stays carried');
  assert.equal(printPart.globals.RapierRenderPrint, 'kit/render-print.mjs');
  assert.ok(printPart.scripts.includes('editor/print-part.js'));
  assert.ok(EXTRACTED_PARTS.includes('editor/print-part.js'));
  assert.ok(JSON.parse(read('editor/scripts.json')).includes('editor/print-part.js'));

  const shareSrc = read('editor/share.js');
  const shareLoop = shareSrc.match(/for \(const id of \[([^\]]*'structure'[^\]]*)\]\)/);
  assert.ok(shareLoop && /'print'/.test(shareLoop[1]), 'editor/share.js carries print');
  assert.ok(read('skills/rapier-html/wrap.mjs').includes("'rapier-part-print'"), 'wrap.mjs carries print');
  assert.ok(read('android/app/build.gradle.kts').includes('"rapier-print-*.txt"'), 'Android stages print');

  const deps = new Map([
    ['kit/render-core.mjs', []],
    ['kit/render-print.mjs', ['kit/pdf-vectors.mjs']],
    ['kit/pdf-vectors.mjs', []],
  ]);
  const res = partition({
    roots: ['kit/render-core.mjs'],
    partRoots: [['print', ['kit/render-print.mjs']]],
    deps,
    order: ['kit/render-core.mjs', 'kit/render-print.mjs', 'kit/pdf-vectors.mjs'],
    partNeeds: new Map(),
  });
  assert.equal(res.core.has('kit/render-print.mjs'), false);
  assert.equal(res.owner.get('kit/render-print.mjs'), 'print');
  assert.equal(res.owner.get('kit/pdf-vectors.mjs'), 'print');

  const engineSrc = read('editor/engine.js');
  const printPartSrc = read('editor/print-part.js');
  for (const sig of [
    'async function _rapierBuildPrintArtifact(',
    'async function _rapierPrintWillProve(',
    'const RAPIER_PRINT_HOST_ID =',
    'function _rapierCreatePrintHost(',
  ]) {
    assert.equal(engineSrc.includes(sig), false, sig + ' left editor/engine.js');
    assert.equal(printPartSrc.includes(sig), true, sig + ' joined editor/print-part.js');
  }
});

test('rapierExport(pdf) loads share and print parts on demand before building PDF bytes', async () => {
  const engineSrc = read('editor/engine.js');
  const reStart = engineSrc.indexOf('async function rapierExport(fmt) {');
  const reEnd = engineSrc.indexOf('\nfunction _rapierCopyName(', reStart + 1);
  const rapierExportSrc = engineSrc.slice(reStart, reEnd);
  const partCalls = [];
  let builtPdf = 0;
  const ctx = vm.createContext({
    Blob,
    window: {RapierPlatform: {}},
    document: {querySelector: () => null},
    rapier: {document: {source: '# Hello\n'}, identity: {loadToken: 1}},
    RapierTextCodec: {maxDocumentBytes: 67108864},
    RapierParts: {
      has: id => id === 'share' || id === 'print',
      ready: id => partCalls.includes(id),
      need: async id => { partCalls.push(id); return true; },
    },
    _rapierPartReady: async id => {
      partCalls.push(id);
      if (id === 'print') ctx._rapierBuildPrintArtifact = async () => ({});
      return true;
    },
    _rapierMoveOn() {},
    _rapierProgressTask: () => ({yield: async () => {}, check() {}, end() {}, signal: null, onProgress: null}),
    _rapierMutationStampSharesDocument: () => true,
    _rapierMutationStampIsCurrent: () => true,
    _rapierCaptureSettledExternalDocument: async () => ({canonical: '# Hello\n', metadata: {filename: 'doc.md', docKind: 'markdown'}}),
    _rapierBuildEditorExport: async action => {
      assert.equal(action, 'export_pdf');
      builtPdf++;
      return {bytes: new Uint8Array([37, 80, 68, 70, 45]), filename: 'doc.pdf', mimeType: 'application/pdf', issues: []};
    },
    _rapierExportSave: async () => true,
    showToast() {},
  });
  ctx.globalThis = ctx;
  vm.runInContext(rapierExportSrc, ctx);
  const ok = await ctx.rapierExport('pdf');
  assert.equal(ok, true);
  assert.ok(partCalls.includes('share') && partCalls.includes('print'));
  assert.equal(builtPdf, 1);
});
