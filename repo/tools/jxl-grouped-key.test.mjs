// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import test from 'node:test';
import {brotliCompressSync, constants, gzipSync} from 'node:zlib';
import acorn from '../agent/vendor/acorn.mjs';
import {storedWasmText, wasmBytes} from '../images/jxl/wasm-text.mjs';
import {S2_FUSED} from '../images/jxl/ssimulacra2-fused-bytes.mjs';
import {chooseGroupedKey, entryGroupedStores} from './jxl-grouped-key.mjs';

const terser = createRequire(import.meta.url)(process.env.TERSER || 'terser');
const parse = {ecmaVersion: 'latest', sourceType: 'module'};
const magic = [0, 97, 115, 109, 1, 0, 0, 0];
function store(data) {
  const size = data.length + 2, length = size < 128 ? [size] : [(size & 127) | 128, size >>> 7];
  return storedWasmText(Uint8Array.from([...magic, 0, ...length, 1, 116, ...data]));
}
let random = 17;
const values = [77, 71, 64, 67, 68, 69, 92, 94, 45, 105, 98, 34];
const sample = store([32, 5, ...Array.from({length: 2048}, () => {
  random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
  return values[(random >>> 16) % values.length];
})]);
const set = new Set([sample]);
const prices = code => [gzipSync(code, {level: 9}).length, brotliCompressSync(code, {params: {
  [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT}}).length];
const init = code => acorn.parse(code, parse).body[0].declarations[0].init;

test('only actual generated grouped sources of the entry are eligible', () => {
  const text = 'export const TEST=' + JSON.stringify(sample) + ';';
  const flat = 'export const PROBE=' + JSON.stringify(store([])) + ';';
  const map = {sources: ['../../repo/images/jxl/kernels-bytes.mjs', '../../repo/images/jxl/other.mjs', 'images/jxl/test-bytes.mjs'], sourcesContent: [text, text, flat]};
  assert.deepEqual(entryGroupedStores(map), set);
  assert.deepEqual(entryGroupedStores({sources: map.sources.slice(1), sourcesContent: [text, flat]}), new Set());
});

test('the whole entry needs one legal key and a saving in both compressors', async () => {
  assert.equal(sample.charCodeAt(0), 205);
  const code = 'const data=' + JSON.stringify(sample) + ';\nexport {data};';
  const selected = await chooseGroupedKey(code, set, terser);
  assert.ok(selected);
  const before = init(code), after = init(selected.code);
  assert.deepEqual(wasmBytes(after.value), wasmBytes(before.value));
  assert.equal(after.value.charCodeAt(0), 190);
  const a = prices(code), b = prices(selected.code);
  assert.ok(b.every((n, i) => n < a[i]));
  for (const [x, y] of [[before.start, after.start], [before.start + 1, after.start + 1], [before.end - 1, after.end - 1], [before.end, after.end], [code.length, selected.code.length]]) assert.equal(selected.position(x), y);
  for (let end = before.start + 1; end < before.start + 250; end++) {
    let original;
    try { original = JSON.parse(code.slice(before.start, end) + '"'); } catch { continue; }
    const from = selected.position(end), prefix = selected.code.slice(after.start, from) + selected.code[after.start];
    assert.equal(acorn.parseExpressionAt(prefix, 0, parse).value.length, original.length);
  }
  const bad = store([32, 5, 62, 14]);
  assert.equal(await chooseGroupedKey(code + 'const bad=' + JSON.stringify(bad), new Set([sample, bad]), terser), null);
  assert.equal(await chooseGroupedKey(code, new Set([bad]), terser), null);
  assert.equal(await chooseGroupedKey(selected.code, new Set([after.value]), terser), null);
});

test('a tagged template keeps its raw spelling', async () => {
  const literal = JSON.stringify(sample).slice(1, -1).replaceAll('`', '\\`').replaceAll('${', '\\${');
  assert.equal(await chooseGroupedKey('const data=String.raw`' + literal + '`;', set, terser), null);
});

test('canonical relaxed SIMD bytes survive a build host without relaxed SIMD', async () => {
  const validate = WebAssembly.validate;
  WebAssembly.validate = () => false;
  try {
    const code = 'const fused=' + JSON.stringify(S2_FUSED) + '; export {fused};';
    const selected = await chooseGroupedKey(code, new Set([S2_FUSED]), terser);
    if (selected) assert.deepEqual(wasmBytes(init(selected.code).value), wasmBytes(S2_FUSED));
    await assert.rejects(chooseGroupedKey('const data=' + JSON.stringify(sample) + ';', set, terser),
      /Grouped Wasm key changed a compiled module/);
  } finally {
    WebAssembly.validate = validate;
  }
});
