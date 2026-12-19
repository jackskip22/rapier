// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');

function extractFunction(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, `Could not find ${signature}`);
  const braceStart = source.indexOf('{', start);
  let depth = 0;
  for (let i = braceStart; i < source.length; i++) {
    const ch = source[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`Unclosed brace in ${signature}`);
}

test('WYSIWYG and source picture paste load imagetools without throwing ReferenceError when imagetools globals are undeclared', async () => {
  const pasteSrc = readFileSync(resolve(repoRoot, 'editor/paste.js'), 'utf8');
  const fnPastePicture = extractFunction(pasteSrc, 'function _rapierPastePicture(');
  const fnPasteIntoSource = extractFunction(pasteSrc, 'function _pasteRasterIntoSource(');

  const calls = [];
  const sourceTa = {};
  const ctx = vm.createContext({
    _rapierIsVectorFile: file => file?.type === 'image/svg+xml',
    _rapierHeavyRuntime: {selection: () => ({start: 0, end: 0})},
    document: {activeElement: sourceTa},
    rapier: {access: {readOnly: false}, document: {docKind: 'markdown'}},
    srAnnounce: () => {},
    showToast: () => {},
    _rapierPartReady(part) {
      calls.push(['partReady', part]);
      return Promise.resolve().then(() => {
        ctx._rapierPasteRasterImage = (file, target) => {
          calls.push(['raster', file.name, target]);
          return true;
        };
        ctx._rapierPasteVectorImage = (file, target) => {
          calls.push(['vector', file.name, target]);
          return true;
        };
        return true;
      });
    },
  });

  vm.runInContext(`${fnPastePicture}\n${fnPasteIntoSource}\nthis.pastePic = _rapierPastePicture; this.pasteSrc = _pasteRasterIntoSource;`, ctx);

  const png = {name: 'pasted.png', type: 'image/png'};
  const okRaster = await ctx.pastePic(png, {afterId: 1});
  assert.equal(okRaster, true);

  delete ctx._rapierPasteRasterImage;
  delete ctx._rapierPasteVectorImage;

  const svg = {name: 'diagram.svg', type: 'image/svg+xml'};
  let prevented = false;
  const handled = ctx.pasteSrc(
    {target: sourceTa, preventDefault() { prevented = true; }},
    svg,
    sourceTa
  );
  assert.equal(handled, true);
  assert.equal(prevented, true);
  await new Promise(r => setImmediate(r));

  assert.deepEqual(
    calls.map(c => c.slice(0, 2)),
    [
      ['partReady', 'imagetools'],
      ['raster', 'pasted.png'],
      ['partReady', 'imagetools'],
      ['vector', 'diagram.svg'],
    ]
  );
});

test('picture drop and native clipboard picture intake guard undeclared imagetools globals safely', async () => {
  const engineSrc = readFileSync(resolve(repoRoot, 'editor/engine.js'), 'utf8');
  const pasteSrc = readFileSync(resolve(repoRoot, 'editor/paste.js'), 'utf8');

  const fnTakeDropped = extractFunction(engineSrc, 'function _rapierTakeDroppedPicture(');
  const calls = [];
  const ctx = vm.createContext({
    Promise,
    _rapierIsVectorFile: file => file?.type === 'image/svg+xml',
    _rapierPartReady(part) {
      calls.push(['partReady', part]);
      return Promise.resolve().then(() => {
        ctx._rapierPasteRasterImage = (file, held) => {
          calls.push(['droppedRaster', file.name]);
          held.deliver({ok: true, name: file.name});
          return true;
        };
        ctx._rapierPasteVectorImage = (file, held) => {
          calls.push(['droppedVector', file.name]);
          held.deliver({ok: true, name: file.name});
          return true;
        };
        return true;
      });
    },
  });

  vm.runInContext(`${fnTakeDropped}\nthis.takeDropped = _rapierTakeDroppedPicture;`, ctx);
  const dropped = await ctx.takeDropped({name: 'dropped.png', type: 'image/png'}, {afterId: 2});
  assert.deepEqual(dropped, {ok: true, name: 'dropped.png'});
  assert.deepEqual(calls, [['partReady', 'imagetools'], ['droppedRaster', 'dropped.png']]);

  const badPattern = /typeof\s*\(\s*vector\s*\?\s*_rapierPasteVectorImage\s*:\s*_rapierPasteRasterImage\s*\)/;
  assert.equal(
    badPattern.test(engineSrc),
    false,
    'engine.js must not apply typeof to a conditional expression over undeclared imagetools globals'
  );
  assert.equal(
    badPattern.test(pasteSrc),
    false,
    'paste.js must not apply typeof to a conditional expression over undeclared imagetools globals'
  );
});
