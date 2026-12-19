// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  U8, I16, I32, U32, F64, align16, rows2d, rowsOut, lay, drainBits,
  into, both, rect, out, outUpTo, room, made, kernelCall, kernelCaller, BAND, part, partOut, bands,
} from '../images/jxl/kernel-call.mjs';
import {kernelFlat, kernelBuffer} from '../images/jxl/kernel-runtime.mjs';

test('align16 and lay stay non-negative above 1 GiB', () => {
  assert.equal(align16(0), 0);
  assert.equal(align16(1), 16);
  assert.equal(align16(16), 16);
  assert.equal(align16(0x7ffffff1), 0x80000000);
  assert.deepEqual(lay(65536, [12, 32, 5]), [65536, 65552, 65584, 65600]);
});

test('rows2d and rowsOut copy full-width and cropped sub-rectangles identically', () => {
  const src = Uint8Array.from({length: 64}, (_, i) => i + 1);
  const full = new Uint8Array(32);
  rows2d(full, src, 8, 0, 1, 8, 4, 1, 0);
  assert.deepEqual([...full], [...src.subarray(8, 40)]);

  const crop = new Uint8Array(12);
  rows2d(crop, src, 8, 2, 1, 3, 4, 1, 0);
  assert.deepEqual([...crop], [11, 12, 13, 19, 20, 21, 27, 28, 29, 35, 36, 37]);

  const dst = new Uint8Array(64);
  rowsOut(dst, crop, 8, 2, 1, 3, 4, 1, 0);
  for (let y = 1; y < 5; y++) {
    assert.deepEqual([...dst.subarray(y * 8 + 2, y * 8 + 5)], [...src.subarray(y * 8 + 2, y * 8 + 5)]);
  }
});

test('drainBits grows writer buffer and updates bit accumulator state', () => {
  const w = {
    bytes: new Uint8Array(8),
    at: 4,
    acc: 0,
    pending: 0,
    grow(need) {
      const next = new Uint8Array(this.bytes.length + need + 16);
      next.set(this.bytes);
      this.bytes = next;
    },
  };
  const payload = new Uint8Array([9, 8, 7, 6, 5, 4]);
  drainBits(w, payload, 1, 4, 0x55, 7);
  assert.equal(w.at, 8);
  assert.equal(w.acc, 0x55);
  assert.equal(w.pending, 7);
  assert.deepEqual([...w.bytes.subarray(4, 8)], [8, 7, 6, 5]);
});

test('kernelCall marshals TypedArrays, destination sinks, dynamic outputs, legacy specs, and kernelBuffer aliases', () => {
  const rgba = new Uint8Array(16 * 4);
  for (let i = 0; i < 16; i++) {
    rgba[i * 4] = i * 3;
    rgba[i * 4 + 1] = i * 5;
    rgba[i * 4 + 2] = i * 7;
    rgba[i * 4 + 3] = 255;
  }
  const [isOp] = kernelCall(k => k.opaque, [rgba, rgba.length]);
  assert.equal(isOp, 1);

  const sink0 = new Int32Array(16), sink1 = new Int32Array(16), sink2 = new Int32Array(16);
  kernelCall(k => k.fill, [rgba, 16, 3, out(I32, sink0), out(I32, sink1), out(I32, sink2), 0]);
  assert.equal(sink0[0], 0);
  assert.ok(sink0.some(v => v !== 0) || sink1.some(v => v !== 0));

  const kf = kernelFlat();
  const aliasView = new Uint8Array(kernelBuffer(), 65536, 64);
  aliasView.set(rgba);
  const [opAlias] = kernelCall(k => k.opaque, [aliasView, 64]);
  assert.equal(opAlias, 1);
  assert.ok(kf.memory.buffer.byteLength >= 65536);

  const mockMem = new WebAssembly.Memory({initial: 2});
  const mockK = {
    memory: mockMem,
    op(aPtr, bPtr, outPtr, n) {
      const i32 = new Int32Array(mockMem.buffer);
      for (let i = 0; i < n; i++) i32[(outPtr >> 2) + i] = i32[(aPtr >> 2) + i] + i32[(bPtr >> 2) + i];
      return n - 1;
    },
  };
  const call = kernelCaller(fn => ({k: mockK, at: fn(256)}), err => { throw err; });
  const legacySpec = {T: I32, size: 4, put: to => to.set([10, 20, 30, 40]), back: null};
  const [ret, dynOut] = call(k => k.op, [legacySpec, into(I32, new Int32Array([1, 2, 3, 4])), outUpTo(I32, 4, r => r), 4]);
  assert.equal(ret, 3);
  assert.deepEqual([...dynOut], [11, 22, 33]);

  const fullA = new Int32Array([1, 2, 3, 4, 5]), fullB = new Int32Array([10, 20, 30, 40, 50]), fullOut = new Int32Array(5);
  const runBands = bands(call, 2);
  runBands(k => (a, b, o, n) => mockK.op(a, b, o, n), 5, [part(I32, fullA), part(I32, fullB), partOut(I32, fullOut), BAND]);
  assert.deepEqual([...fullOut], [11, 22, 33, 44, 55]);
});
