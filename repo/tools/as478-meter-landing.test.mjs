// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import acorn from '../agent/vendor/acorn.mjs';

globalThis.__RAPIER_JXL_S2_LOOK__ = false;
globalThis.__RAPIER_JXL_UNIFIED_METER__ = true;
const {complete} = await import('../images/jxl/bits.mjs');
const {photoXYBSteps} = await import('../images/jxl/photo-xyb.mjs');
const {prepareKernels} = await import('../images/jxl/kernels.mjs');
const {prepareRebuildKernels} = await import('../images/jxl/rebuild-kernels.mjs');
const {prepareMeter, unifiedMeterBands, planPyramid25} = await import('../images/jxl/unified-meter.mjs');
const {configuredUnifiedLookScale} = await import('../images/jxl/unified-look-scale.mjs');
const {unifiedRebuildMeasure} = await import('../images/jxl/photo-unified-measure.mjs');
const {METER} = await import('../images/jxl/look-table.mjs');
const {lookOf} = await import('../images/jxl/photo-look-meter.mjs');
const {fault} = await import('../images/jxl/fault.mjs');
const {journalNext} = await import('../images/jxl/step-journal.mjs');
await Promise.all([prepareKernels(), prepareRebuildKernels(), prepareMeter()]);

const width = 1040, height = 64, data = new Uint8Array(width * height * 4);
for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
  const at = (y * width + x) * 4;
  data[at] = x < 1024 ? 90 : (x * 7 + y * 3) & 255;
  data[at + 1] = x < 1024 ? 100 : (x * 3 + y * 11) & 255;
  data[at + 2] = x < 1024 ? 110 : (x * 13 + y * 5) & 255;
  data[at + 3] = 255;
}
const image = complete(photoXYBSteps(data, width, height, 70, {}));
const makeMeter = () => unifiedRebuildMeasure(data, width, height, {}, null,
  {known: true, cacheBytes: 0}, configuredUnifiedLookScale());

const immediate = {*step(_name, run, _save, kind) { return kind === 2 ? yield* run() : run(); }};
const driven = answer => { if (typeof answer?.next !== 'function') return answer; let next; do { next = journalNext(answer, undefined, immediate); } while (!next.done); return next.value; };
for (const first of ['cells', 'scalar']) test('cells keep the whole score after a tile-floor read, ' + first + ' first', () => {
  const meter = makeMeter();
  try {
    if (first === 'scalar') meter.measure(image);
    const field = meter.cells(image), scalar = meter.measure(image);
    const whole = lookOf(Math.min(scalar.unifiedViews.package, scalar.unifiedViews.native));
    assert.ok(whole > scalar.ssimulacra2 + 5, 'the tile floor binds on actual reconstructed pixels');
    assert.ok(Math.abs(field.score - scalar.ssimulacra2) < 0.1 && field.score < whole - 5, 'the field takes the tile floor too');
    for (const want of [{p: 1}, {margin: 0.1}]) {
      const cellRead = driven(meter.measure(image, want));
      assert.ok(Object.is(cellRead.ssimulacra2, field.score), 'cell scalar stays on the whole-picture field scale');
      assert.equal(cellRead.unifiedJod, undefined);
      assert.equal(cellRead.unifiedTileJod, undefined, 'a whole cell field carries no tile-floor scalar');
      const total = cells => cells.reduce((a, b) => a + b, 0);
      assert.equal(cellRead.cells.length, field.cells.length);
      assert.ok(Math.abs(total(cellRead.cells) - total(field.cells)) <= 1e-9 * total(field.cells), "the twin's cells carry the field's total");
      assert.notEqual(cellRead.cells, field.cells, 'callers receive their own field copy');
    }
    assert.deepEqual(meter.measure(image), scalar, 'asking for cells does not erase the scalar floor');
  } finally { meter.destroy(); }
});

test('cached journal cellsSteps agrees exactly with ordinary cells after scalar settlement', () => {
  const meter = makeMeter();
  try {
    const field = meter.cells(image);
    const scalar = meter.measure(image);
    assert.ok(Math.abs(field.score - scalar.ssimulacra2) < 0.1 && field.score < lookOf(Math.min(scalar.unifiedViews.package, scalar.unifiedViews.native)) - 5);
    const journal = {*step(_name, run, _save, kind) { return kind === 2 ? yield* run() : run(); }};
    const steps = meter.cellsSteps(image);
    let next;
    do { next = journalNext(steps, undefined, journal); } while (!next.done);
    assert.ok(Object.is(next.value.score, field.score), 'resumed and ordinary dead-zone fields use the same whole score');
    assert.deepEqual(next.value.cells, field.cells);
  } finally { meter.destroy(); }
});

function locals(file, names, bindings = {}) {
  const source = readFileSync(new URL('../images/jxl/' + file, import.meta.url), 'utf8');
  const ast = acorn.parse(source, {sourceType: 'module', ecmaVersion: 'latest'}), found = new Map();
  for (const entry of ast.body) {
    const node = entry.type === 'ExportNamedDeclaration' ? entry.declaration : entry;
    if (node?.type === 'FunctionDeclaration') found.set(node.id.name, source.slice(node.start, node.end));
    if (node?.type === 'VariableDeclaration') for (const decl of node.declarations)
      if (decl.id.type === 'Identifier') found.set(decl.id.name, 'const ' + source.slice(decl.start, decl.end) + ';');
  }
  const body = names.map(name => { assert.ok(found.has(name)); return found.get(name); }).join('\n');
  return new Function(...Object.keys(bindings), '"use strict";\n' + body + '\nreturn {' + names.join(',') + '};')(...Object.values(bindings));
}
const {landSampled, SAMPLE, WHOLE} = locals('v7/ordinary-still-window.mjs', ['WHOLE', 'SAMPLE', 'LAND', 'landOnWhole', 'landSampled']);

test('a passing whole reading needs no further tile reconstruction or refit', () => {
  let sampled = 0, read = 0, fitted = 0;
  const answer = landSampled(q => { sampled++; return q + WHOLE.aim - SAMPLE.prior; }, q => { read++; return q + 0.2; },
    () => { fitted++; }, 80, 80, 99.3, 8, 1);
  assert.deepEqual(answer, {q: 80, s: 80.2});
  assert.equal(read, 1);
  assert.equal(sampled, 1, 'the full reading already proves the retained quality');
  assert.equal(fitted, 0, 'no next proposal needs a new tile set');
});

test('an exhausted quality cap needs no further sampled-tile materialization', () => {
  let sampled = 0, fitted = 0;
  const answer = landSampled(() => { sampled++; return 70; }, () => 70, () => { fitted++; }, 99.3, 90, 99.3, 8, 1);
  assert.equal(answer.q, 99.3);
  assert.ok(Number.isNaN(answer.s), 'an unproved cap is not reported as a measured pass');
  assert.equal(sampled, 1);
  assert.equal(fitted, 0);
});

for (const keepMasks of [false, true]) test('whole adapter owns one pooled arena and reports it, masks ' + keepMasks, () => {
  const w = 16, h = 3072, reference = new Uint8Array(w * h * 4), live = new Set();
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const at = (y * w + x) * 4;
    reference[at] = (x * 7 + y * 3) & 255;
    reference[at + 1] = (x * 3 + y * 11) & 255;
    reference[at + 2] = (x * 13 + y * 5) & 255;
    reference[at + 3] = 255;
  }
  const {meterWhole, TILE} = locals('photo-look-meter.mjs', ['TILE', 'tileEdges', 'tilePool', 'wholeOptions', 'wholeHelpers', 'meterWhole'], {
    configuredUnifiedLookScale, lookOf, METER, fault, planPyramid25,
    unifiedMeterBands(...args) {
      const made = unifiedMeterBands(...args), release = made.release;
      live.add(made);
      made.release = () => { live.delete(made); release(); };
      return made;
    },
  });
  const readIndependent = (ref, shown) => {
    const m = unifiedMeterBands(w, h, {...METER, bandRows: 64, poolTiles: {xs: [0], ys: [0, 1024, 2048]}});
    try {
      for (let y = 0; y < h; y += 64) m.push(y, 64, ref.subarray(y * w * 4, (y + 64) * w * 4), shown.subarray(y * w * 4, (y + 64) * w * 4));
      const r = m.finish();
      return {full: lookOf(r.jod), tiles: r.tileJods.flat().map(lookOf)};
    } finally { m.release(); }
  };
  const whole = meterWhole(reference, w, h, keepMasks);
  assert.equal(whole.memoryBytes, 0);
  try {
    for (const delta of [7, 13]) {
      const shown = reference.slice();
      for (let at = 0; at < shown.length; at += 28) shown[at] = Math.min(255, shown[at] + delta);
      const {full, tiles} = readIndependent(reference, shown);
      const reading = whole.begin();
      for (let y = 0; y < h; y += 64) reading.push(y, 64, [shown.subarray(y * w * 4, (y + 64) * w * 4)]);
      assert.ok(Object.is(reading.finish()[0], Math.min(full, Math.min(...tiles) + TILE.under)), 'arena reuse preserves the whole and tile floors exactly');
      assert.deepEqual(whole.last.tiles, tiles, 'the last reading reports each pooled tile in meterTiles order');
      reading.release();
      assert.equal(live.size, 1, 'one whole arena holds the tiles too');
      assert.equal(whole.memoryBytes, [...live].reduce((sum, m) => sum + m.memoryBytes, 0), 'reported retention is the live arena');
    }
  } finally { whole.release(); }
  assert.equal(live.size, 0);
  assert.equal(whole.memoryBytes, 0, 'release relinquishes the retained arena');
});
