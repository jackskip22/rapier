// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';
import {PARTS, PART_IDS, inlineParts, partElement} from './parts.mjs';
import {EXTRACTED_PARTS} from './check-satellite-support.mjs';
import {carry} from '../skills/rapier-html/wrap.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function topDeclaredNames(filePath, sourceType = 'script') {
  const src = fs.readFileSync(filePath, 'utf8');
  const tree = acorn.parse(src, {ecmaVersion: 'latest', sourceType});
  const body = tree.body[0]?.declarations?.[0]?.init?.callee?.body?.body || tree.body;
  const out = [];
  for (const node of body) {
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

test('PARTS registers imagetools without fetched and carries it in Share, wrap, and Android', () => {
  assert.ok(PART_IDS.includes('imagetools'), 'PART_IDS includes imagetools');
  const part = PARTS.find(row => row.id === 'imagetools');
  assert.ok(part, 'PARTS has imagetools entry');
  assert.equal(part.fetched, undefined, 'imagetools is carried in saved copies');
  assert.deepEqual(part.scripts, ['interchange/raster.js', 'editor/imagetools.js']);

  const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, 'editor/scripts.json'), 'utf8'));
  assert.ok(scripts.includes('interchange/raster.js'));
  assert.ok(scripts.includes('editor/imagetools.js'));
  assert.ok(scripts.indexOf('interchange/raster.js') < scripts.indexOf('editor/imagetools.js'));

  assert.ok(EXTRACTED_PARTS.includes('editor/imagetools.js'), 'EXTRACTED_PARTS includes editor/imagetools.js');

  const shareSrc = fs.readFileSync(path.join(ROOT, 'editor/share.js'), 'utf8');
  const shareLoop = shareSrc.match(/for \(const id of \[([^\]]*'structure'[^\]]*)\]\)/);
  assert.ok(shareLoop && /'imagetools'/.test(shareLoop[1]), 'editor/share.js parts loop carries imagetools');

  const wrapSrc = fs.readFileSync(path.join(ROOT, 'skills/rapier-html/wrap.mjs'), 'utf8');
  assert.ok(wrapSrc.includes("'rapier-part-imagetools'"), 'wrap.mjs carry() retains rapier-part-imagetools');

  const gradleSrc = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle.kts'), 'utf8');
  assert.ok(gradleSrc.includes('"rapier-imagetools-*.txt"'), 'build.gradle.kts stages rapier-imagetools-*.txt');

  const shell = '<!doctype html><html><body><script type="application/rapier-runtime" id="rapier-editor-runtime">core</script>\n</body></html>';
  const carried = carry(inlineParts(shell, PART_IDS.map(id => ({id, body: 'body_' + id, element: partElement(id, 'body_' + id)}))), []);
  assert.ok(carried.includes('id="rapier-part-imagetools"'), 'minimal carried copy keeps rapier-part-imagetools');
});

test('picture actions and raster normalization move out of engine.js with zero duplicate declarations while inspection stays in core', () => {
  const imagetoolsPath = path.join(ROOT, 'editor/imagetools.js');
  assert.ok(fs.existsSync(imagetoolsPath), 'editor/imagetools.js exists');

  const engineNames = new Set(topDeclaredNames(path.join(ROOT, 'editor/engine.js')));
  const imageToolsNames = new Set(topDeclaredNames(imagetoolsPath));
  const rasterNames = new Set(topDeclaredNames(path.join(ROOT, 'interchange/raster.js')));

  const moved = [
    '_rapierCommitImageSource',
    '_rapierSetImageWidth',
    '_rapierSelectedImageWidth',
    '_rapierSetImageAlt',
    '_rapierEnsureImageUi',
    '_rapierRefreshImageTools',
    '_rapierHandOffFocusToImageTools',
    '_rapierOpenImagePreview',
    '_rapierChooseRasterFile',
    '_rapierSelectedImageCodec',
    '_rapierEditSelectedImage',
    '_rapierRunImageAction',
    '_rapierNormaliseRaster',
    '_rapierImageDescription',
    '_rapierPasteRasterImage',
    '_rapierReadVectorFile',
    '_rapierNormaliseVector',
    '_rapierPasteVectorImage',
  ];
  for (const name of moved) {
    assert.ok(imageToolsNames.has(name), `${name} lives in editor/imagetools.js`);
    assert.equal(engineNames.has(name), false, `${name} left editor/engine.js`);
  }
  for (const name of ['_rapierCanonicalImportedTransform', '_rapierTransformImportedRaster']) {
    assert.ok(rasterNames.has(name), `${name} lives in interchange/raster.js`);
    assert.equal(engineNames.has(name), false);
  }
  for (const kept of ['_rapierSelectImage', '_rapierCloseImageTools', '_rapierCloseImagePreview', '_rapierCanvasBlob', '_rapierBlobDataUrl']) {
    assert.ok(engineNames.has(kept), `${kept} stays in core`);
    assert.equal(imageToolsNames.has(kept), false);
  }
  for (const name of imageToolsNames) {
    assert.equal(engineNames.has(name), false, `no duplicate declaration for ${name}`);
  }
  const buildSrc = fs.readFileSync(path.join(ROOT, 'tools/build.mjs'), 'utf8');
  assert.ok(buildSrc.includes("globals.RapierImageInspection = 'images/inspection.mjs'"), 'RapierImageInspection stays in core');
});

test('cold _rapierSelectImage stays silent before selection, loads imagetools on first tap, and opens the floating toolbar without losing selection', async () => {
  const engineSrc = fs.readFileSync(path.join(ROOT, 'editor/engine.js'), 'utf8');
  const start = engineSrc.indexOf('function _rapierSelectImage(');
  const end = engineSrc.indexOf('\nfunction ', start + 1);
  assert.ok(start > 0 && end > start);
  const selectFnSrc = engineSrc.slice(start, end);

  let needCalls = 0;
  let resolvePart;
  const partPromise = new Promise(resolve => { resolvePart = resolve; });
  let refreshed = 0, handedOff = 0, flowSelected = null;

  const image = {
    closest: () => ({querySelectorAll: () => [image]}),
  };
  const runtime = {blockId: null, imageIndex: -1, image: null, toolbar: null};
  const ctx = vm.createContext({
    Array,
    rapier: {view: {mode: 'read'}},
    _rapierPictureLeadBlock: () => false,
    _rapierSelectLeadPicture: () => false,
    _rapierImageRuntime: runtime,
    RapierImageFlow: {select(img) { flowSelected = img; }},
    RapierParts: {
      has: id => id === 'imagetools',
      ready: () => false,
      need(id) {
        assert.equal(id, 'imagetools');
        needCalls++;
        return partPromise;
      },
    },
  });
  vm.runInContext(selectFnSrc, ctx);

  assert.equal(needCalls, 0, 'silent before first picture tap');
  const ok = ctx._rapierSelectImage({id: 7}, image);
  assert.equal(ok, true);
  assert.equal(runtime.blockId, 7);
  assert.equal(runtime.imageIndex, 0);
  assert.equal(runtime.image, image);
  assert.equal(flowSelected, image, 'layout selection records immediately');
  assert.equal(needCalls, 1, 'requests imagetools on first tap');

  ctx._rapierRefreshImageTools = () => { refreshed++; runtime.toolbar = {hidden: false, querySelector: () => null}; };
  ctx._rapierHandOffFocusToImageTools = () => { handedOff++; };
  resolvePart();
  await partPromise;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(refreshed, 1, 'opens floating picture bar once imagetools resolves');
  assert.equal(handedOff, 1, 'hands off focus once imagetools resolves');
});
