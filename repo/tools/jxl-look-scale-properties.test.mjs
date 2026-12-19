// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {LOOK_SCALE} from '../images/jxl/look-scale-data.mjs';
import {fittedUnifiedLookScale} from '../images/jxl/unified-look-scale.mjs';
import {MODULE_CROSSING_RESERVED, crossingSeedEntries, scriptReserved, staticReservedProperties,
  verifyCrossingNames} from './jxl-property-mangle.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url), esbuild = require(process.env.ESBUILD || 'esbuild');
const terserRoot = process.env.TERSER || join(repo, 'tools/vendor/terser'), terser = require(terserRoot);
assert.equal(esbuild.version, '0.25.10');
assert.equal(JSON.parse(readFileSync(join(terserRoot, 'package.json'))).version, '5.51.2');
const build = readFileSync(join(repo, 'tools/jxl7-build.mjs'), 'utf8');
const compressSource = build.slice(build.indexOf('const SAFE_COMPRESS ='), build.indexOf('for (const [name, set]'));
const compress = new Function(compressSource + '\nreturn PACKED_COMPRESS;')();
const dataSource = readFileSync(join(repo, 'images/jxl/look-scale-data.mjs'), 'utf8');
const baseReserved = staticReservedProperties(repo);
const groups = ['rebuild', 'floor', 'vuln', 'large', 'hard', 'region', 'wide', 'mosaic', 'slope'];
const dataBundle = (await esbuild.transform(dataSource, {loader: 'js', format: 'esm', target: 'es2022',
  minify: true, legalComments: 'none'})).code;
const load = code => import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
const values = table => [...table.knots.flat(), ...groups.flatMap(group => table.residuals[group])];
const bits = rows => rows.map(value => {const b = Buffer.alloc(8); b.writeDoubleLE(value); return b.toString('hex');});
async function mangle(source) {
  const reserved = [...new Set([...baseReserved, ...MODULE_CROSSING_RESERVED, ...scriptReserved(source)])];
  const result = await terser.minify(source, {module: true, ecma: 2020, compress,
    mangle: {properties: {reserved, keep_quoted: 'strict', cache: {props: new Map(crossingSeedEntries())}}}});
  return result.code;
}

test('the fitted table is admitted in the verifier and both JPEG crossing checks', () => {
  const files = ['verify.mjs', 'jpeg.mjs', 'jpeg.node.mjs'];
  verifyCrossingNames(new Map(files.map(file => [file, dataBundle])), baseReserved,
    new Map(files.map(file => [file, scriptReserved(dataBundle)])));
});

test('independently shortened scale data retains its exact string-keyed calibration and binary64 values', async () => {
  const made = (await load(await mangle(dataBundle))).LOOK_SCALE;
  const scale = fittedUnifiedLookScale(made);
  assert.equal(scale.id, 'fitted:' + LOOK_SCALE.source.scale);
  assert.equal(scale.knots.length, 20);
  assert.deepEqual(Object.keys(made.residuals).sort(), groups.slice().sort());
  assert.equal(values(made).length, 58);
  assert.deepEqual(bits(values(made)), bits(values(LOOK_SCALE)));
});

test('an independently shortened real consumer accepts the fitted table and an authored research config', async () => {
  const contents = `import {fittedUnifiedLookScale, createUnifiedLookScale} from './images/jxl/unified-look-scale.mjs';
    export function fitted(table) { const scale = fittedUnifiedLookScale(table); return [scale.id, scale.knots, scale.toLook(10)]; }
    export function research(config) { const scale = createUnifiedLookScale(config); return [scale.id, scale.knots, scale.toJod(100)]; }`;
  const bundled = await esbuild.build({stdin: {contents, resolveDir: repo, sourcefile: 'look-consumer-witness.mjs'},
    bundle: true, format: 'esm', target: 'es2022', minify: true, write: false, legalComments: 'none'});
  const consumer = await load(await mangle(bundled.outputFiles[0].text));
  const measured = consumer.fitted(structuredClone(LOOK_SCALE));
  assert.equal(measured[0], 'fitted:' + LOOK_SCALE.source.scale);
  assert.deepEqual(bits(measured[1].flat()), bits(LOOK_SCALE.knots.flat()));
  assert.equal(measured[2], 100);
  const config = JSON.parse(JSON.stringify({id: 'authored-research-scale', status: 'calibrated', knots: LOOK_SCALE.knots}));
  const research = consumer.research(config);
  assert.equal(research[0], config.id);
  assert.deepEqual(bits(research[1].flat()), bits(config.knots.flat()));
  assert.equal(research[2], 10);
});

test('the crossing checker still refuses an unrelated unregistered property', () => {
  const source = dataBundle + '\nexport const witness = {unlistedCalibrationWitness: 1};';
  const files = ['verify.mjs', 'jpeg.mjs'];
  assert.throws(() => verifyCrossingNames(new Map(files.map(file => [file, source])), baseReserved,
    new Map(files.map(file => [file, scriptReserved(source)]))), /unlistedCalibrationWitness/);
});
