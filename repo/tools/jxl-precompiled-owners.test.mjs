// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {dirname, join, relative} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import acorn from '../agent/vendor/acorn.mjs';
import {meterBuildInputs} from './jxl-build-defines.mjs';
import {byteStoresFromMap, createPrecompiledWriter} from './jxl-precompiled.mjs';
import {wasmBytes} from '../images/jxl/wasm-text.mjs';

const build = await readFile(new URL('./jxl7-build.mjs', import.meta.url), 'utf8');
const tree = acorn.parse(build, {ecmaVersion: 'latest', sourceType: 'module'}), loops = [];
function visit(node) {
  if (!node || typeof node.type !== 'string') return;
  if (node.type === 'ForOfStatement' && node.right.type === 'Identifier' && node.right.name === 'WASM_MODULES' && build.slice(node.start, node.end).includes('await precompiledEntry(')) loops.push(node);
  for (const value of Object.values(node)) for (const child of Array.isArray(value) ? value : [value]) visit(child);
}
visit(tree);
assert.equal(loops.length, 1, 'one actual host-stub owner selector');
const statements = loops[0].body.body, target = statements.findIndex(statement => statement.type === 'VariableDeclaration'
  && statement.declarations.some(declaration => declaration.id.name === 'target'));
assert.ok(target > 0, 'selector ends at the actual precompiledEntry call');
const selectorText = statements.slice(0, target).map(statement => build.slice(statement.start, statement.end)).join('\n');
const select = new Function('name', 'contents', 'METER_ASSETS', 'names', selectorText + '\nreturn used;');

const codec = fileURLToPath(new URL('../images/jxl', import.meta.url)), outfile = join(codec, 'dist', 'owner-test.mjs');
const definitions = [
  ['kernels', 'kernels-bytes.mjs', 'KERNELS'], ['simd-probe', 'kernels-bytes.mjs', 'SIMD_PROBE'],
  ['jpeg', 'jpeg-kernels-bytes.mjs', 'JPEG_KERNELS'], ['decode', 'decode-kernels-bytes.mjs', 'DECODE_KERNELS'],
  ['rebuild', 'rebuild-kernels-bytes.mjs', 'REBUILD_KERNELS'], ['general', 'jpeg-general-rows-bytes.mjs', 'JPEG_GENERAL_ROWS'],
  ['unified', 'unified-meter-bytes.mjs', 'BESPOKE_METER'], ['s2-fused', 'ssimulacra2-fused-bytes.mjs', 'S2_FUSED'],
];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const input = {assets: {}}, text = new Map(), sources = new Map();
for (const [owner, file, binding] of definitions) {
  const source = join(codec, file), value = (await import(pathToFileURL(source).href))[binding];
  text.set(owner, value);
  const bytes = owner === 'general' ? Buffer.from(value, 'base64') : Buffer.from(wasmBytes(value));
  const record = {bytes, sha256: sha256(bytes)};
  if (owner === 'simd-probe') input.probe = record;
  else if (owner === 's2-fused') input.fused = record;
  else input.assets[owner] = record;
  if (!sources.has(source)) sources.set(source, await readFile(source, 'utf8'));
}
const stores = byteStoresFromMap({version: 3, sources: [...sources.keys()].map(source => relative(dirname(outfile), source)),
  sourcesContent: [...sources.values()], names: [], mappings: ''}, {outfile, codec});
const held = ['images/jxl/jpeg-kernels-bytes.mjs', 'images/jxl/unified-meter-bytes.mjs'];
const payload = owners => 'export const bytes=[' + owners.map(owner => JSON.stringify(text.get(owner))).join(',')
  + '];\nexport const untouched="same program";\n';
function meterMode(high, low) {
  const names = ['JXL_UNIFIED_METER', 'JXL_S2_LOOK', 'JXL_UNIFIED_LOOK'], saved = names.map(name => process.env[name]);
  try {
    process.env.JXL_UNIFIED_METER = high ? '1' : '0'; process.env.JXL_S2_LOOK = low ? '0' : '1';
    delete process.env.JXL_UNIFIED_LOOK;
    return meterBuildInputs();
  } finally {
    names.forEach((name, index) => saved[index] === undefined ? delete process.env[name] : process.env[name] = saved[index]);
  }
}

for (const [name, high, low] of [['disabled', false, false], ['high-only', true, false], ['low-only', false, true], ['both-on', true, true]]) {
  test(name + ': the actual selector and canonical writer agree on the unified owner', async () => {
    const mode = meterMode(high, low), writer = await createPrecompiledWriter({...input, unified: mode.enabled});
    const owners = mode.enabled ? ['jpeg', 'unified'] : ['jpeg'];
    const supplied = select('index', {index: held}, mode.enabled, []);
    const result = await writer({code: payload(owners), supplied, file: 'index.precompiled.mjs', stores});
    assert.deepEqual(supplied, owners);
    assert.deepEqual(result.edits.map(edit => edit.owner), owners);
    assert.deepEqual(result.edits.map(edit => edit.suppliedOwner), owners);
    assert.equal(result.code, 'export const bytes=[' + owners.map(() => '""').join(',') + '];\nexport const untouched="same program";\n');
    assert.equal(result.edits.some(edit => edit.owner === 'unified'), high || low);
  });
}

test('unknown supplied owners and a disabled meter payload still fail closed', async () => {
  const writer = await createPrecompiledWriter({...input, unified: false});
  const supplied = select('index', {index: held}, false, []);
  await assert.rejects(writer({code: payload(['jpeg']), supplied: [...supplied, 'unknown-owner'], file: 'test.mjs', stores}),
    /unknown supplied owner unknown-owner/);
  await assert.rejects(writer({code: payload(['jpeg']), supplied: ['jpeg', 'unified'], file: 'test.mjs', stores}),
    /unknown supplied owner unified/);
  await assert.rejects(writer({code: payload(['jpeg', 'unified']), supplied, file: 'test.mjs', stores}),
    /payload owner is not enabled: unified/);
});

test('an enabled catalog does not add a unified host import to an entry that never held it', async () => {
  const writer = await createPrecompiledWriter({...input, unified: true});
  const supplied = select('index', {index: held.slice(0, 1)}, true, []);
  const result = await writer({code: payload(['jpeg']), supplied, file: 'index.precompiled.mjs', stores});
  assert.deepEqual(supplied, ['jpeg']);
  assert.deepEqual(result.edits.map(edit => edit.owner), ['jpeg']);
});
