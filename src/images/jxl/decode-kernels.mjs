// SPDX-License-Identifier: MIT
import {wasmModule} from './wasm-modules.mjs';
import {wasmBytes} from './wasm-text.mjs';
import {DECODE_KERNELS} from './decode-kernels-bytes.mjs';
import {createKernelEngine} from './kernel-engine.mjs';

let kernelEngine;
const module = () => wasmModule('decode', () => wasmBytes(DECODE_KERNELS));
export function decodeKernels() {
  if (!kernelEngine) {
    const e = createKernelEngine(module), reserve = e.reserve;
    e.top = e.end = e.arena; e.epoch = 0;
    e.reserve = (sizes, at) => {
      if (at === undefined) { e.epoch++; e.m = undefined; at = e.top; }
      const offsets = reserve(sizes, at), last = sizes.length - 1;
      e.end = last >= 0 ? offsets[last] + sizes[last] + (-sizes[last] & 15) : at;
      return offsets;
    };
    kernelEngine = e;
  }
  return kernelEngine;
}
export function streamKernels() { return decodeKernels(); }
export function trimDecodeKernels() {
  if (!kernelEngine) return;
  kernelEngine.top = kernelEngine.end = kernelEngine.arena;
  kernelEngine.m = kernelEngine._mod = undefined;
  if (kernelEngine.buffer.byteLength > 35651584) kernelEngine = undefined;
}
