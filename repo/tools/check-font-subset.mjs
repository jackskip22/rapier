// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import vm from 'node:vm';
import {DOCX_FONTS} from '../shell/fonts/docx-fonts.mjs';

const args = process.argv.slice(2), baselineAt = args.indexOf('--baseline');
if (args.length && (baselineAt !== 0 || args.length !== 2)) throw new Error('Expected --baseline <immutable vendor file>.');
const root = fileURLToPath(new URL('../', import.meta.url));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const load = path => readFileSync(resolve(root, path));
function owner(source) {
  const calls = [];
  const wasm = Object.create(WebAssembly, {instantiate: {value: async (...args) => {
    const result = await WebAssembly.instantiate(...args), exported = result.instance?.exports;
    if (!exported?.hb_set_add) return result;
    return {module: result.module, instance: {exports: {...exported, hb_set_add(pointer, code) {
      calls.push(code); return exported.hb_set_add(pointer, code);
    }}}};
  }}});
  const context = vm.createContext({console, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, WebAssembly: wasm,
    atob, btoa, Blob, Response, CompressionStream, DecompressionStream, setTimeout, clearTimeout});
  vm.runInContext(source, context, {filename: 'font-subset.js'});
  return {async subset(bytes, text, options) { calls.length = 0; const output = await context.RapierFontSubset.subset(bytes, text, options);
    return {output, calls: calls.slice()}; }};
}
const candidate = owner(load('shell/vendor/font-subset/rapier-font-subset-3.js').toString('utf8'));
const baseline = baselineAt >= 0 ? owner(readFileSync(resolve(args[1]), 'utf8')) : null;
const staticFace = DOCX_FONTS.find(font => font.family === 'Geist' && font.weight === 400);
const sfnt = staticFace.read();
assert.equal(sha256(sfnt), staticFace.sha256);
const fonts = {variable: load('shell/fonts/Geist.wght400-700.woff2'), mono: load('shell/fonts/GeistMono.wght400-700.woff2'), sfnt};
const cases = [
  {name: 'repeated Latin, canonical equivalents and astral', font: 'variable', text: 'A\u00e9e\u0301😀'.repeat(1024),
    codes: [65, 101, 233, 769, 128512]},
  {name: 'isolated surrogates cannot join after deduplication', font: 'sfnt', text: 'A\ud800A\udc00'.repeat(80),
    codes: [65, 55296, 56320]},
  {name: 'combining and compatibility-distinct letters', font: 'variable', text: 'Å Å Café cafe\u0301 Straße ﬁ ﬂ 𝒜 Ελληνικά\n'.repeat(12)},
  {name: 'code and punctuation', font: 'mono', text: 'const answer = value => `café ${value + 2}`; // 42\n'.repeat(80)},
  {name: 'missing-glyph fallback', font: 'variable', text: '😀🪴𐐀'.repeat(64), missing: true},
];
let passed = 0;
const failures = [];
for (const item of cases) for (const format of ['woff', 'sfnt']) {
  const name = item.name + ' / ' + format;
  try {
    const bytes = fonts[item.font], inputHash = sha256(bytes), options = {format};
    const expectedCodes = item.codes || [...new Set(item.text + item.text.normalize('NFC') + item.text.normalize('NFD'))]
      .map(character => character.codePointAt(0)).sort((a, b) => a - b);
    const actual = await candidate.subset(bytes, item.text, options);
    assert.equal(sha256(bytes), inputHash, 'Subsetting cannot mutate the source font.');
    if (baseline) {
      const prior = await baseline.subset(bytes, item.text, options);
      assert.deepEqual(actual.output, prior.output, 'The same font and Unicode repertoire must keep every output byte.');
    }
    if (item.missing) {
      assert.equal(actual.output, null, 'An unsupported repertoire stays an explicit missing-font result.');
      assert.equal(actual.calls.length, 0, 'A missing repertoire cannot invoke HarfBuzz.');
    } else {
      assert(actual.output instanceof Uint8Array && actual.output.length > 12, 'The subset has font bytes.');
      assert.equal(actual.calls.length, expectedCodes.length, 'Each repertoire entry reaches HarfBuzz once, independent of document length.');
      assert.deepEqual(actual.calls.slice().sort((a, b) => a - b), expectedCodes, 'Canonical equivalents and isolated surrogate identities are unchanged.');
      const flavor = new DataView(actual.output.buffer, actual.output.byteOffset, actual.output.byteLength).getUint32(0);
      assert.equal(flavor, format === 'woff' ? 0x774f4646 : 0x00010000);
    }
    passed++; console.log('PASS ' + name + (actual.output ? ' bytes=' + actual.output.length + ' sha256=' + sha256(actual.output) : ' null'));
  } catch (error) { failures.push(name + ': ' + error.message); console.error('FAIL ' + name + ': ' + error.message); }
}
for (const weight of [400, 560, 650, 700]) {
  const name = 'PDF axis ' + weight;
  try {
    const text = 'Aée\u0301😀'.repeat(200), options = {format: 'sfnt', coordinates: {wght: weight}};
    const actual = await candidate.subset(fonts.variable, text, options);
    assert.equal(actual.calls.length, 5, 'Pinning an axis cannot repeat character insertion.');
    assert(actual.output instanceof Uint8Array && actual.output.length > 12);
    if (baseline) assert.deepEqual(actual.output, (await baseline.subset(fonts.variable, text, options)).output,
      'The PDF axis keeps every output byte.');
    passed++; console.log('PASS ' + name + ' bytes=' + actual.output.length + ' sha256=' + sha256(actual.output));
  } catch (error) { failures.push(name + ': ' + error.message); console.error('FAIL ' + name + ': ' + error.message); }
}
console.log('Font subset: ' + passed + ' passed, ' + failures.length + ' failed; exact baseline bytes ' + (baseline ? 'checked' : 'not requested'));
if (failures.length) process.exitCode = 1;
