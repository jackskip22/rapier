// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {dirname, join, relative} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {byteStoresFromMap, createPrecompiledWriter} from './jxl-precompiled.mjs';
import {wasmBytes, KEY, storedWasmByte} from '../images/jxl/wasm-text.mjs';

const codec = fileURLToPath(new URL('../images/jxl', import.meta.url)), outfile = join(codec, 'dist', 'test.mjs');
const definitions = [
  ['kernels', 'kernels-bytes.mjs', 'KERNELS'], ['simd-probe', 'kernels-bytes.mjs', 'SIMD_PROBE'],
  ['jpeg', 'jpeg-kernels-bytes.mjs', 'JPEG_KERNELS'], ['decode', 'decode-kernels-bytes.mjs', 'DECODE_KERNELS'],
  ['rebuild', 'rebuild-kernels-bytes.mjs', 'REBUILD_KERNELS'], ['general', 'jpeg-general-rows-bytes.mjs', 'JPEG_GENERAL_ROWS'],
  ['s2-fused', 'ssimulacra2-fused-bytes.mjs', 'S2_FUSED'],
];
const sha256 = value => createHash('sha256').update(value).digest('hex');
const stored = bytes => Buffer.from(Uint8Array.from(bytes, byte => storedWasmByte(byte) ^ KEY)).toString('latin1');
const textByOwner = new Map(), bytesByOwner = new Map(), sources = new Map();
for (const [owner, file, binding] of definitions) {
  const source = join(codec, file), imported = await import(pathToFileURL(source).href), value = imported[binding];
  textByOwner.set(owner, value);
  bytesByOwner.set(owner, owner === 'general' ? Buffer.from(value, 'base64') : Buffer.from(wasmBytes(value)));
  if (!sources.has(source)) sources.set(source, await readFile(source, 'utf8'));
}
const mapOf = entries => ({version: 3, sources: entries.map(([source]) => relative(dirname(outfile), source)),
  sourcesContent: entries.map(([, content]) => content), names: [], mappings: ''});
const map = mapOf([...sources]), stores = byteStoresFromMap(map, {outfile, codec});
const input = {assets: {}};
for (const [owner, bytes] of bytesByOwner) {
  const record = {bytes, sha256: sha256(bytes)};
  if (owner === 'simd-probe') input.probe = record;
  else if (owner === 's2-fused') input.fused = record;
  else input.assets[owner] = record;
}
const cut = await createPrecompiledWriter(input), supplied = Object.keys(input.assets);
const store = owner => stores.filter(record => record.owner === owner);
const literal = owner => JSON.stringify(textByOwner.get(owner));
const codeOf = owner => 'export const bytes=' + literal(owner) + ';\n';

test('source maps identify exact canonical paths and exported constant bindings', () => {
  assert.equal(stores.length, 7);
  assert.deepEqual(stores.map(record => record.owner), definitions.map(([owner]) => owner));
  for (const record of stores) {
    assert.equal(record.sha256, sha256(bytesByOwner.get(record.owner)));
    assert.equal(record.sourceContentSha256, sha256(sources.get(record.source)));
  }
  const source = join(codec, 'jpeg-kernels-bytes.mjs'), content = sources.get(source);
  assert.deepEqual(byteStoresFromMap(mapOf([[join(codec, 'unrelated', 'jpeg-kernels-bytes.mjs'), content]]), {outfile, codec}), []);
  assert.throws(() => byteStoresFromMap(mapOf([[source, null]]), {outfile, codec}), /missing byte-store source content/);
  assert.throws(() => byteStoresFromMap(mapOf([[source, content.replace('export const', 'const')]]), {outfile, codec}), /exported literal constant/);
  assert.throws(() => byteStoresFromMap(mapOf([[source, content], [source, content]]), {outfile, codec}), /duplicate canonical byte store/);
  const rootMap = {...mapOf([[source, content]]), sourceRoot: relative(dirname(outfile), codec), sources: ['jpeg-kernels-bytes.mjs']};
  assert.equal(byteStoresFromMap(rootMap, {outfile, codec})[0].sha256, sha256(bytesByOwner.get('jpeg')));
});

test('all seven captured stores are bypassed without changing other program bytes', async () => {
  const prefix = '// café 🚀\nexport const data=[', suffix = '];\nexport const untouched="keep\\nthis";\n';
  const literals = definitions.map(([owner]) => literal(owner));
  literals[1] = '`' + literals[1].slice(1, -1).replace(/`/g, '\\`').replace(/\$\{/g, '\\${') + '`';
  const code = prefix + literals.join(',') + suffix, result = await cut({code, supplied, file: 'test.mjs', stores});
  assert.equal(result.code, prefix + definitions.map(() => '""').join(',') + suffix);
  assert.equal(result.edits.length, 7);
  assert.deepEqual(result.edits.map(edit => edit.owner), definitions.map(([owner]) => owner));
  let previous = 0;
  for (const edit of result.edits) {
    assert.ok(edit.start >= previous); previous = edit.end;
    assert.equal(edit.originalUtf8Start, Buffer.byteLength(code.slice(0, edit.start)));
    assert.equal(edit.originalUtf8Bytes, Buffer.byteLength(code.slice(edit.start, edit.end)));
    assert.equal(edit.binarySha256, sha256(bytesByOwner.get(edit.owner)));
    assert.equal(edit.replacement, '""');
  }
  assert.equal(result.provenance.originalSha256, sha256(code));
  assert.equal(result.provenance.sha256, sha256(result.code));
  assert.equal(result.provenance.utf8Bytes, Buffer.byteLength(result.code));
});

test('a supplied decoder covers rebuild, and ordinary code needs no copy', async () => {
  const result = await cut({code: codeOf('rebuild'), supplied: ['decode'], file: 'rebuild.mjs', stores: store('rebuild')});
  assert.equal(result.edits[0].suppliedOwner, 'decode');
  const code = '/* exact */ export const data = "not wasm";\n';
  const empty = await cut({code, supplied: [], file: 'data.mjs', stores: []});
  assert.equal(empty.code, code); assert.deepEqual(empty.edits, []);
});

test('missing and incorrect providers or canonical assets fail closed', async () => {
  for (const owner of ['kernels', 'simd-probe', 'jpeg', 'decode', 'rebuild', 'general', 's2-fused']) {
    await assert.rejects(cut({code: codeOf(owner), supplied: [], file: 'test.mjs', stores: store(owner)}), /payload owner is not supplied/);
  }
  await assert.rejects(cut({code: codeOf('simd-probe'), supplied: ['jpeg'], file: 'test.mjs', stores: store('simd-probe')}), /payload owner is not supplied/);
  await assert.rejects(cut({code: codeOf('jpeg'), supplied: ['kernels'], file: 'test.mjs', stores: store('jpeg')}), /payload owner is not supplied/);
  await assert.rejects(createPrecompiledWriter({...input, assets: {...input.assets, decode: undefined}}), /canonical bytes and SHA-256 are required/);
  await assert.rejects(createPrecompiledWriter({...input, assets: {...input.assets, jpeg: input.assets.decode}}), /canonical interface differs/);
  const changed = Buffer.concat([input.assets.jpeg.bytes, Buffer.from([0, 2, 1, 120])]);
  assert.ok(WebAssembly.validate(changed));
  await assert.rejects(createPrecompiledWriter({...input, assets: {...input.assets, jpeg: {...input.assets.jpeg, bytes: changed}}}), /canonical bytes do not match their SHA-256/);
});

test('equal exports do not establish payload identity, and actual import and export owners must agree', async () => {
  const changed = Buffer.concat([input.assets.jpeg.bytes, Buffer.from([0, 2, 1, 120])]);
  assert.ok(WebAssembly.validate(changed));
  const code = 'export const bytes=' + JSON.stringify(stored(changed)) + ';';
  await assert.rejects(cut({code, supplied: ['jpeg'], file: 'test.mjs', stores: store('jpeg')}), /no captured canonical owner/);
  const source = join(codec, 'jpeg-kernels-bytes.mjs');
  const badStores = byteStoresFromMap(mapOf([[source, 'export const JPEG_KERNELS=' + literal('decode') + ';']]), {outfile, codec});
  await assert.rejects(cut({code: codeOf('decode'), supplied: ['jpeg'], file: 'test.mjs', stores: badStores}), /interface differs from canonical owner jpeg/);
  const changedImport = Buffer.from(bytesByOwner.get('kernels')), importedEnv = changedImport.indexOf(Buffer.from('env'));
  assert.ok(importedEnv > 0); changedImport[importedEnv + 2] = 120;
  const module = new WebAssembly.Module(changedImport);
  assert.equal(WebAssembly.Module.imports(module)[0].module, 'enx');
  const changedLiteral = JSON.stringify(stored(changedImport));
  const importStores = byteStoresFromMap(mapOf([[join(codec, 'kernels-bytes.mjs'),
    'export const KERNELS=' + changedLiteral + '; export const SIMD_PROBE=' + literal('simd-probe') + ';']]), {outfile, codec});
  await assert.rejects(cut({code: 'export const bytes=' + changedLiteral + ';', supplied, file: 'imports.mjs', stores: importStores}), /interface differs from canonical owner kernels/);
  const emptyWasm = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
  for (const value of [emptyWasm.toString('base64'), emptyWasm.toString('latin1')]) {
    await assert.rejects(cut({code: 'export const bytes=' + JSON.stringify(value) + ';', supplied, file: 'unknown.mjs', stores}), /no captured canonical owner/);
  }
});

test('the probe and fused scorer require complete canonical bytes, and base64 parsing is strict', async () => {
  for (const [owner, file, binding] of definitions.filter(([owner]) => owner === 'simd-probe' || owner === 's2-fused')) {
    const changed = Buffer.concat([bytesByOwner.get(owner), Buffer.from([0, 2, 1, 120])]);
    const replacement = JSON.stringify(stored(changed));
    const content = owner === 'simd-probe'
      ? 'export const KERNELS=' + literal('kernels') + '; export const SIMD_PROBE=' + replacement + ';'
      : 'export const ' + binding + '=' + replacement + ';';
    const changedStores = byteStoresFromMap(mapOf([[join(codec, file), content]]), {outfile, codec});
    await assert.rejects(cut({code: 'export const bytes=' + replacement + ';', supplied, file: 'test.mjs', stores: changedStores}), /differs from its canonical bytes/);
  }
  const malformed = textByOwner.get('general') + '!';
  assert.throws(() => byteStoresFromMap(mapOf([[join(codec, 'jpeg-general-rows-bytes.mjs'),
    'export const JPEG_GENERAL_ROWS=' + JSON.stringify(malformed) + ';']]), {outfile, codec}), /noncanonical base64/);
  await assert.rejects(cut({code: 'export const bytes=tag`' + literal('simd-probe').slice(1, -1) + '`;', supplied,
    file: 'tagged.mjs', stores: store('simd-probe')}), /tagged byte store cannot be replaced/);
});

test('an unsupported fused scorer is allowed by exact identity only', async () => {
  const original = WebAssembly.Module, fusedHash = input.fused.sha256;
  function Module(bytes) {
    if (sha256(bytes) === fusedHash) throw new WebAssembly.CompileError('unsupported optional instruction');
    return new original(bytes);
  }
  Module.exports = original.exports; Module.imports = original.imports;
  WebAssembly.Module = Module;
  try {
    const unsupportedCut = await createPrecompiledWriter(input);
    const result = await unsupportedCut({code: codeOf('s2-fused'), supplied: ['jpeg'], file: 'fused.mjs', stores: store('s2-fused')});
    assert.equal(result.edits[0].identityOnly, true);
    assert.equal(result.edits[0].detailsNotCompiled, true);
    assert.equal(result.edits[0].binarySha256, fusedHash);
  } finally { WebAssembly.Module = original; }
});
