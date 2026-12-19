// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {jpegKernels} from '../images/jxl/jpeg-kernels.mjs';
import {kernelInstance, growArena} from '../images/jxl/kernel-runtime.mjs';
import {capturePlaneHash} from '../images/jxl/capture-kernels.mjs';
import {lowFrequencies} from '../images/jxl/vardct-strategies.mjs';
import {capture} from '../images/jxl/v7/capture.mjs';

test('shared pixel kernel starts at its 3 MiB fixed base and grows on demand', () => {
  const {memory} = kernelInstance();
  assert.equal(memory.buffer.byteLength, 48 * 65536);
  growArena(50 * 65536);
  assert.equal(memory.buffer.byteLength, 50 * 65536);
});

test('JPEG entropy engine keeps its 2 MiB initial arena through a light clustering call', () => {
  const engine = jpegKernels();
  assert.ok(engine, 'JPEG WebAssembly kernels must instantiate');
  assert.equal(engine.memoryBytes(), 32 * 65536);
  engine.row(0, new Uint32Array(64), 0);
  assert.equal(engine.memoryBytes(), 32 * 65536);
});

test('JPEG count table grows the same engine only when requested', () => {
  const engine = jpegKernels();
  const counts = {contexts: 1, small: new Uint32Array(64), totals: new Uint32Array(1), add() { throw new Error('unexpected nonzero'); }};
  assert.equal(engine.countFilled(counts, 0), true);
  assert.equal(engine.memoryBytes(), Math.ceil((7426048 + 256) / 65536) * 65536);
});

test('AS340 arena interleaving: capturePlaneHash and 280x250 capture between lowFrequencies calls leave output unchanged', async () => {
  const c = new Float64Array(256);
  for (let i = 0; i < c.length; i++) c[i] = (i + 1) * 0.25;
  const h1 = capturePlaneHash(new Float64Array([1, 2, 3, 4]));
  assert.equal(typeof h1, 'string');
  const first = lowFrequencies(c, 2, 2);
  assert.ok(first.some(v => v !== 0), 'lowFrequencies output must be non-zero');
  const big = new Float64Array(280 * 250);
  for (let i = 0; i < big.length; i++) big[i] = (i & 255) - 128;
  assert.equal(typeof capturePlaneHash(big), 'string');
  const rgba = new Uint8ClampedArray(280 * 250 * 4);
  for (let i = 0; i < rgba.length; i += 4) { rgba[i] = (i >> 2) & 255; rgba[i + 1] = (i >> 4) & 255; rgba[i + 2] = 64; rgba[i + 3] = 255; }
  const out = await capture({width: 280, height: 250, data: rgba}, {effort: 1});
  assert.ok(out.bytes.length > 0);
  const second = lowFrequencies(c, 2, 2);
  assert.deepEqual(second, first);
});
