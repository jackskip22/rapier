// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';
import {PARTS, PART_IDS} from './parts.mjs';
import * as imageAssets from '../images/assets.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function topDeclaredNames(filePath) {
  const src = fs.readFileSync(filePath, 'utf8');
  const tree = acorn.parse(src, {ecmaVersion: 'latest', sourceType: 'script'});
  const body = tree.body[0]?.declarations?.[0]?.init?.callee?.body?.body || tree.body;
  const out = [];
  for (const node of body) {
    if (node.type === 'FunctionDeclaration' && node.id) out.push(node.id.name);
    else if (node.type === 'VariableDeclaration') {
      for (const row of node.declarations) if (row.id.type === 'Identifier') out.push(row.id.name);
    }
  }
  return out;
}

test('Rank 14 manifest and source cut: _rapierNormaliseVector joins _rapierNormaliseRaster in imagetools while _rapierReadRasterFile stays in core for watercolor', () => {
  assert.ok(PART_IDS.includes('imagetools'));
  const part = PARTS.find(row => row.id === 'imagetools');
  assert.ok(part);
  assert.equal(part.fetched, undefined, 'imagetools stays carried in saved copies');

  const engineNames = new Set(topDeclaredNames(path.join(ROOT, 'editor/engine.js')));
  const imageToolsNames = new Set(topDeclaredNames(path.join(ROOT, 'editor/imagetools.js')));

  assert.equal(engineNames.has('_rapierNormaliseVector'), false, '_rapierNormaliseVector left editor/engine.js');
  assert.equal(imageToolsNames.has('_rapierNormaliseVector'), true, '_rapierNormaliseVector moved into editor/imagetools.js');
  assert.equal(engineNames.has('_rapierReadRasterFile'), true, '_rapierReadRasterFile stays in core for watercolor Draw');

  const interchangeSrc = fs.readFileSync(path.join(ROOT, 'images/interchange.js'), 'utf8');
  assert.ok(interchangeSrc.includes('typeof _rapierNormaliseVector'), 'images/interchange.js loads imagetools before _rapierNormaliseVector');
});

test('Rank 14 runtime behavior: SVG vector normalization loads imagetools on demand and produces exact embedded SVG asset', async () => {
  const imagetoolsSrc = fs.readFileSync(path.join(ROOT, 'editor/imagetools.js'), 'utf8');
  const readStart = imagetoolsSrc.indexOf('async function _rapierReadVectorFile(');
  const pasteStart = imagetoolsSrc.indexOf('async function _rapierPasteVectorImage(');
  assert.ok(readStart >= 0 && pasteStart > readStart);
  const sliceSrc = imagetoolsSrc.slice(readStart, pasteStart);

  const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="40" height="20" fill="#111"/></svg>');
  const ctx = vm.createContext({
    Uint8Array,
    RapierImageAssets: imageAssets,
    _rapierReadImageFileBytes: async () => svgBytes,
  });
  ctx.globalThis = ctx;
  vm.runInContext(sliceSrc, ctx);
  assert.equal(typeof ctx._rapierNormaliseVector, 'function');

  const out = await ctx._rapierNormaliseVector({size: svgBytes.length}, {title: 'Box'});
  assert.equal(out.width, 40);
  assert.equal(out.height, 20);
  assert.ok(out.dataUrl.startsWith('data:image/svg+xml'), `expected SVG data URL, got ${out.dataUrl.slice(0, 32)}`);
  assert.equal(out.reference, out.asset.label);
  assert.ok(out.reference.length > 0);
});
