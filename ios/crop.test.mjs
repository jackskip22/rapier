// SPDX-License-Identifier: MIT
// Verifies EngineWeb/encoder.mjs crop geometry and straight-alpha cropPixels against repo/jxl/large-photo.mjs.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cropPixels,
  denormalizeCrop,
  fitCropToAngle,
  inscribedValid,
  normalizeCrop,
} from './JPEGXL/EngineWeb/encoder.mjs';
import * as ref from '../jxl/large-photo.mjs';

test('encoder.mjs crop and straighten geometry matches repo/jxl/large-photo.mjs across -45..45 degrees', () => {
  const w = 3024;
  const h = 4032;
  const start = denormalizeCrop(null, w, h);
  assert.deepEqual(start, ref.denormalizeCrop(null, w, h));
  assert.equal(normalizeCrop(start, w, h), null);

  for (const deg of [-45, -22, -5, 0, 9, 28, 45]) {
    const fitted = fitCropToAngle(start, deg, w, h, 32);
    const expected = ref.fitCropToAngle(start, deg, w, h, 32);
    assert.deepEqual(fitted, expected);
    assert.equal(inscribedValid(fitted.cx, fitted.cy, fitted.hw, fitted.hh, fitted.angle, w, h), true);
  }
});

test('cropPixels matches repo/jxl/large-photo.mjs bit-for-bit on 8-bit and 16-bit straight-alpha RGBA', () => {
  const w = 48;
  const h = 36;
  const data8 = new Uint8Array(w * h * 4);
  const data16 = new Uint16Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const a8 = i % 3 === 0 ? 0 : i % 3 === 1 ? 128 : 255;
    data8[i * 4] = a8 ? (i * 17) & 255 : 0;
    data8[i * 4 + 1] = a8 ? (i * 31) & 255 : 0;
    data8[i * 4 + 2] = a8 ? (i * 53) & 255 : 0;
    data8[i * 4 + 3] = a8;
    const a16 = a8 * 257;
    data16[i * 4] = data8[i * 4] * 257;
    data16[i * 4 + 1] = data8[i * 4 + 1] * 257;
    data16[i * 4 + 2] = data8[i * 4 + 2] * 257;
    data16[i * 4 + 3] = a16;
  }
  const spec = { angle: 11, cx: 0.04, cy: -0.03, hw: 0.32, hh: 0.30 };
  const got8 = cropPixels({ width: w, height: h, data: data8 }, spec);
  const exp8 = ref.cropPixels({ width: w, height: h, data: data8 }, spec);
  assert.equal(got8.width, exp8.width);
  assert.equal(got8.height, exp8.height);
  assert.deepEqual([...got8.data], [...exp8.data]);

  const got16 = cropPixels({ width: w, height: h, data: data16 }, spec);
  const exp16 = ref.cropPixels({ width: w, height: h, data: data16 }, spec);
  assert.deepEqual([...got16.data], [...exp16.data]);
});
