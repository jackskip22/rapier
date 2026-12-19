// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.__RAPIER_JXL_S2_LOOK__ = false;
globalThis.__RAPIER_JXL_UNIFIED_METER__ = true;
const {complete} = await import('../images/jxl/bits.mjs');
const {photoCoefficientSteps} = await import('../images/jxl/photo-dct.mjs');
const {prepareKernels} = await import('../images/jxl/kernels.mjs');
const {prepareRebuildKernels} = await import('../images/jxl/rebuild-kernels.mjs');
const {prepareMeter} = await import('../images/jxl/unified-meter.mjs');
const {selectedYCbCrRGBA} = await import('../images/jxl/photo-ycbcr-shown.mjs');
const {bespokeLookMeasure: lookMeasure} = await import('../images/jxl/photo-look-bespoke.mjs');
const {lookOf, jodAt, meterScorer} = await import('../images/jxl/photo-look-meter.mjs');
await Promise.all([prepareKernels(), prepareRebuildKernels(), prepareMeter()]);

test('low-plan meter reads the actual YCbCr candidate, unbounded and bounded', () => {
  const width = 32, height = 32, data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = (y * width + x) * 4;
    data[at] = 40 + (x * 7 + y * 3) % 160;
    data[at + 1] = 50 + (x * 3 + y * 5) % 140;
    data[at + 2] = 60 + (x * 5 + y * 7) % 120;
    data[at + 3] = 255;
  }
  const image = complete(photoCoefficientSteps(data, width, height, 75, 'srgb'));
  assert.equal(image.ycbcr, true);
  const native = selectedYCbCrRGBA(image, {space: 'srgb'}, null, true);
  const expected = meterScorer(data, width, height), meter = lookMeasure(data, width, height);
  try {
    const score = lookOf(expected.score(native));
    assert.ok(Object.is(meter.measure(image, {ssimulacra2: true}).ssimulacra2, score));
    for (const minScore of [score - 1, score + 1]) {
      const bounded = lookOf(expected.scoreBounded(native, jodAt(minScore) - 1e-9).jod);
      assert.ok(Object.is(meter.measure(image, {ssimulacra2: true, minScore}).ssimulacra2, bounded));
    }
  } finally { expected.release(); meter.destroy(); }
});
