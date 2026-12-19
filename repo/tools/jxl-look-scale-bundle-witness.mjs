// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {entryDefines, meterBuildInputs} from './jxl-build-defines.mjs';
import {byteStoresFromMap, createPrecompiledWriter} from './jxl-precompiled.mjs';
import {wasmBytes} from '../images/jxl/wasm-text.mjs';

const out = process.argv[2] && resolve(process.argv[2]);
if (!out) throw new Error('usage: ESBUILD=package-path node jxl-look-scale-bundle-witness.mjs NEW_OUTPUT');
await mkdir(out, {recursive: false});
const repo = resolve(import.meta.dirname, '..'), codec = join(repo, 'images/jxl');
const esbuild = createRequire(import.meta.url)(process.env.ESBUILD || 'esbuild');
assert.equal(esbuild.version, '0.25.10');
const terserRoot = process.env.TERSER || resolve(repo, 'tools/vendor/terser');
const terser = createRequire(import.meta.url)(terserRoot);
assert.equal(JSON.parse(await readFile(join(terserRoot, 'package.json'))).version, '5.51.2');
const buildSource = await readFile(resolve(repo, 'tools/jxl7-build.mjs'), 'utf8');
const compressSource = buildSource.slice(buildSource.indexOf('const SAFE_COMPRESS ='), buildSource.indexOf('for (const [name, set]'));
const compress = new Function(compressSource + '\nreturn PACKED_COMPRESS;')();
const sha = b => createHash('sha256').update(b).digest('hex');
const specs = [['kernels', 'kernels-bytes.mjs', 'KERNELS'], ['jpeg', 'jpeg-kernels-bytes.mjs', 'JPEG_KERNELS'],
  ['decode', 'decode-kernels-bytes.mjs', 'DECODE_KERNELS'], ['rebuild', 'rebuild-kernels-bytes.mjs', 'REBUILD_KERNELS'],
  ['general', 'jpeg-general-rows-bytes.mjs', 'JPEG_GENERAL_ROWS'], ['unified', 'unified-meter-bytes.mjs', 'BESPOKE_METER'],
  ['probe', 'kernels-bytes.mjs', 'SIMD_PROBE'], ['fused', 'ssimulacra2-fused-bytes.mjs', 'S2_FUSED']];
const identities = {};
for (const [name, file, binding] of specs) {
  const value = (await import(pathToFileURL(join(codec, file)).href))[binding];
  const bytes = name === 'general' ? Buffer.from(value, 'base64') : wasmBytes(value);
  identities[name] = {bytes, sha256: sha(bytes), source: file + '#' + binding};
}
const {probe, fused, ...assets} = identities;
const report = {schema: 'as452-fitted-scale-bundle-witness-v1', node: process.version, esbuild: esbuild.version, terser: '5.51.2',
  scope: 'Actual index source bundles and canonical precompiled byte-store removal. Whole-package and held gates remain open.',
  productScaleSha256: sha(await readFile(join(codec, 'look-scale-data.mjs'))), productionQualified: false, cases: []};
const variables = ['JXL_UNIFIED_METER', 'JXL_S2_LOOK', 'JXL_UNIFIED_LOOK', 'JXL_TEACH'];
const saved = Object.fromEntries(variables.map(name => [name, process.env[name]]));
try {
  for (const name of variables) delete process.env[name];
  for (const [name, high, low] of [['default-off', false, false], ['high-only', true, false], ['low-only', false, true], ['both-on', true, true]]) {
    process.env.JXL_UNIFIED_METER = high ? '1' : '0'; process.env.JXL_S2_LOOK = low ? '0' : '1';
    const mode = meterBuildInputs(), outfile = join(out, name + '.mjs');
    const define = {__RAPIER_JXL_VERSION__: JSON.stringify('AS452-fit-integration-witness'), __RAPIER_JXL_PROBES__: 'false',
      __RAPIER_JXL_UNIFIED_METER__: String(high), __RAPIER_JXL_UNIFIED_LOOK__: 'null', ...entryDefines('index')};
    const built = await esbuild.build({absWorkingDir: repo, entryPoints: ['images/jxl/v7/rapier.mjs'], outfile,
      bundle: true, minify: true, format: 'esm', target: 'es2022', external: ['node:*'], legalComments: 'none',
      sourcemap: 'external', sourcesContent: true, metafile: true, define});
    const original = await readFile(outfile, 'utf8'), map = JSON.parse(await readFile(outfile + '.map', 'utf8'));
    const {code} = await terser.minify(original, {module: true, ecma: 2020, compress, mangle: false});
    await writeFile(join(out, name + '.compressed.mjs'), code);
    const live = Object.values(built.metafile.outputs).flatMap(output => Object.entries(output.inputs).filter(([, value]) => value.bytesInOutput > 0).map(([path]) => path));
    const preCompressionMeterKept = live.some(path => path.endsWith('/unified-meter.mjs'));
    const meterKept = code.includes('Unified meter WebAssembly preparation failed');
    const fittedTableKept = code.includes('9d53d9aad22759630ab2054cebbfb58dcc62cbd82df5879041032dbb92752de7');
    assert.equal(meterKept, mode.enabled); assert.equal(fittedTableKept, mode.enabled);
    assert.equal(code.includes('unvalidated-historical-anchors'), false);
    const writer = await createPrecompiledWriter({assets, probe, fused, unified: mode.enabled});
    const stores = byteStoresFromMap(map, {outfile, codec});
    const supplied = Object.keys(assets).filter(owner => owner !== 'unified' || mode.enabled);
    const cut = await writer({code, supplied, file: name + '.precompiled.mjs', stores});
    assert.equal(cut.edits.some(edit => edit.owner === 'unified'), mode.enabled);
    assert.ok(cut.edits.every(edit => edit.replacement === '""'));
    await writeFile(join(out, name + '.precompiled.mjs'), cut.code);
    report.cases.push({name, high, low, meterAssets: mode.enabled, preCompressionMeterKept, meterKept, fittedTableKept,
      bundleBytes: Buffer.byteLength(code), bundleSha256: sha(code), precompiledBytes: Buffer.byteLength(cut.code), precompiledSha256: sha(cut.code),
      removedStores: cut.edits.map(edit => edit.owner)});
  }
} finally {
  for (const name of variables) if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name];
}
await writeFile(join(out, 'REPORT.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
