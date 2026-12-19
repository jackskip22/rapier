// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import acorn from '../agent/vendor/acorn.mjs';
import {LOOK_SCALE} from '../images/jxl/look-scale-data.mjs';
import {METER} from '../images/jxl/look-table.mjs';
import {BESPOKE_DISPLAY_25} from '../images/jxl/unified-meter.mjs';
import {createUnifiedLookScale, fittedUnifiedLookScale, configuredUnifiedLookScale, UNVALIDATED_UNIFIED_LOOK} from '../images/jxl/unified-look-scale.mjs';
import {lookOf, jodAt} from '../images/jxl/photo-look-meter.mjs';
import {entryDefines, meterBuildInputs} from './jxl-build-defines.mjs';

const repo = resolve(import.meta.dirname, '..');
const sha = b => createHash('sha256').update(b).digest('hex');
const fitHash = '9d53d9aad22759630ab2054cebbfb58dcc62cbd82df5879041032dbb92752de7';
const scaleId = 'fitted:' + fitHash;
function child(flags, fn) {
  const options = JSON.stringify({repo, scaleId, ...flags});
  const script = '(' + fn.toString() + ')(' + options + ').then(value => console.log(JSON.stringify(value))).catch(error => { console.error(error); process.exitCode = 1; });';
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: repo, env: {...process.env, NODE_OPTIONS: ''}, encoding: 'utf8', timeout: 60000, maxBuffer: 1 << 20,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout.trim());
}

test('both effort ranges consume the exact fitted binary64 table and one full-hash identity', () => {
  assert.equal(sha(readFileSync(resolve(repo, 'images/jxl/look-scale-data.mjs'))), 'cef556eeae6b5a647747d187e9c44779edf0a12438fff5e1360c9e4955326925');
  const g = configuredUnifiedLookScale();
  assert.equal(g.status, 'calibrated'); assert.equal(g.id, scaleId); assert.equal(g.knots.length, 20);
  assert.equal(configuredUnifiedLookScale(), g);
  for (const [index, [jod, look]] of LOOK_SCALE.knots.entries()) {
    assert.ok(Object.is(g.knots[index][0], jod) && Object.is(g.knots[index][1], look));
    assert.ok(Object.is(g.toLook(jod), look) && Object.is(lookOf(jod), look));
    assert.ok(Object.is(g.toJod(look), jod) && Object.is(jodAt(look), jod));
  }
  for (const jod of [8, 8.6, 9, 9.5, 9.99, 10, 10.1]) assert.ok(Object.is(g.toLook(jod), lookOf(jod)));
  assert.equal(g.toLook(10), 100);
  assert.throws(() => createUnifiedLookScale(), /required/);
  assert.equal(createUnifiedLookScale(UNVALIDATED_UNIFIED_LOOK).status, 'unvalidated');
});

test('empty, provisional, incomplete and malformed fit tables refuse', () => {
  for (const mutate of [x => x.status = 'empty', x => x.status = 'provisional', x => x.source = null,
    x => x.source.scale = '', x => x.source.empty.push('wide'), x => x.residuals.floor = null,
    x => x.residuals.slope = [0, NaN], x => x.knots[0] = x.knots[1].slice()]) {
    const table = structuredClone(LOOK_SCALE); mutate(table);
    assert.throws(() => fittedUnifiedLookScale(table));
  }
});

for (const [name, high, low] of [['unflagged', undefined, undefined], ['both off', false, false],
  ['high only', true, false], ['low only', false, true], ['both on', true, true]]) {
  test(name + ': measured and predicted result contracts retain their actual units', () => {
    const observed = child({high, low}, async ({repo, scaleId, high, low}) => {
      const {default: assert} = await import('node:assert/strict');
      if (high !== undefined) globalThis.__RAPIER_JXL_UNIFIED_METER__ = high;
      if (low !== undefined) globalThis.__RAPIER_JXL_S2_LOOK__ = !low;
      high ??= true; low ??= true;
      const {lookMetadata} = await import(repo + '/images/jxl/look-table.mjs');
      const {predictedFacts} = await import(repo + '/images/jxl/v7/ordinary-still-policy.mjs');
      const {imageResult} = await import(repo + '/images/jxl/v7/result.mjs');
      const {isImageResult} = await import(repo + '/images/jxl/v7/result-shape.mjs');
      const {measuredLook, qualityTarget} = await import(repo + '/images/jxl/photo-quality-table.mjs');
      const metadata = low ? {metric: 'unified-look', scale: scaleId} : {metric: 'ssimulacra2'};
      assert.deepEqual(lookMetadata(), metadata);
      const bytes = Uint8Array.of(255, 10), reference = {width: 1, height: 1};
      const make = (measurements, fidelity = {quality: 95}) => imageResult(bytes, reference, {kept: 'lossy', fidelity, measurements});
      const prediction = predictedFacts({lowIntent: .95, quality: 90, effort: 1}).measurements[0];
      assert.deepEqual(prediction, {...metadata, domain: 'predicted', floor: measuredLook(.95)});
      assert.equal(prediction.score, undefined);
      const predicted = await make([prediction]);
      assert.ok(isImageResult(predicted)); assert.equal(predicted.measurements[0].score, undefined);
      assert.equal(predicted.measurements[0].scale, metadata.scale);
      const fallback = await make(undefined);
      assert.deepEqual(fallback.measurements, [{...metadata, domain: 'predicted', floor: qualityTarget(95)}]);
      const measured = await make([{...metadata, domain: 'encoder-reconstruction', score: 90, floor: 89}]);
      assert.ok(isImageResult(measured)); assert.equal(measured.measurements[0].score, 90);
      const unified = {metric: 'unified-look', scale: scaleId, domain: 'encoder-reconstruction', score: 90, floor: 89};
      if (high || low) {
        const accepted = await make([unified]); assert.ok(isImageResult(accepted));
        for (const row of [{...unified, scale: undefined}, {...unified, scale: ''},
          {metric: 'unified-look', scale: scaleId, domain: 'predicted', floor: 90, score: 90},
          {metric: 'unified-look', scale: scaleId, domain: 'predicted', floor: 90, limit: 1},
          {metric: 'unified-look', domain: 'predicted', floor: 90},
          {metric: 'unified-jod', scale: scaleId, domain: 'predicted', floor: 9}]) {
          await assert.rejects(() => make([row]));
          assert.equal(isImageResult({...accepted, measurements: [row]}), false);
        }
        const official = await make([unified], {ssimulacra2: 85});
        assert.equal(official.meetsTarget, false); assert.equal(official.reason.code, 'JXL_UNSUPPORTED');
        assert.equal(isImageResult({...official, meetsTarget: true, reason: undefined}), false);
      } else await assert.rejects(() => make([unified]));
      const noOfficialScore = await make([{metric: 'ssimulacra2', domain: 'predicted', floor: 90}], {ssimulacra2: 85});
      assert.equal(noOfficialScore.meetsTarget, false);
      const official = await make([{metric: 'ssimulacra2', domain: 'decoded-output', score: 90}], {ssimulacra2: 85});
      assert.equal(official.meetsTarget, true); assert.ok(isImageResult(official));
      if (high) {
        const {unifiedWholeOptions} = await import(repo + '/images/jxl/photo-unified-options.mjs');
        let record;
        const options = unifiedWholeOptions({photoAdmission: {record(...args) { record = args; }}});
        options.photoAdmission.record(bytes, true, [{metric: 'ssimulacra2', domain: 'encoder-reconstruction', score: 90}]);
        assert.deepEqual(record[2], [{metric: 'unified-look', scale: scaleId, domain: 'encoder-reconstruction', score: 90}]);
      }
      return {metric: metadata.metric, scale: metadata.scale, predictionHasScore: false, officialS2Separated: true};
    });
    assert.equal(observed.metric, low !== false ? 'unified-look' : 'ssimulacra2');
  });
}

test('explicit high-only research override stays unvalidated and cannot price low-effort margins', () => {
  const observed = child({}, async ({repo}) => {
    const {default: assert} = await import('node:assert/strict');
    globalThis.__RAPIER_JXL_S2_LOOK__ = true;
    const {UNVALIDATED_UNIFIED_LOOK} = await import(repo + '/images/jxl/unified-look-scale.mjs');
    globalThis.__RAPIER_JXL_UNIFIED_LOOK__ = UNVALIDATED_UNIFIED_LOOK;
    const {configuredUnifiedLookScale} = await import(repo + '/images/jxl/unified-look-scale.mjs');
    assert.equal(configuredUnifiedLookScale().status, 'unvalidated');
    return {explicit: true};
  });
  assert.equal(observed.explicit, true);
  for (const explicit of [false, true]) child({explicit}, async ({repo, explicit}) => {
    const {default: assert} = await import('node:assert/strict');
    if (explicit) globalThis.__RAPIER_JXL_S2_LOOK__ = false;
    const {UNVALIDATED_UNIFIED_LOOK, configuredUnifiedLookScale} = await import(repo + '/images/jxl/unified-look-scale.mjs');
    globalThis.__RAPIER_JXL_UNIFIED_LOOK__ = UNVALIDATED_UNIFIED_LOOK;
    assert.throws(() => configuredUnifiedLookScale(), /research override/);
    return {refused: true};
  });
});

test('build arm choices are independent and every enabled arm requires the fitted table', () => {
  const names = ['JXL_UNIFIED_METER', 'JXL_S2_LOOK', 'JXL_UNIFIED_LOOK', 'JXL_LOOK_PROVISIONAL', 'JXL_TEACH'];
  const before = Object.fromEntries(names.map(name => [name, process.env[name]]));
  try {
    for (const name of names) delete process.env[name];
    assert.deepEqual(meterBuildInputs(), {high: true, low: true, enabled: true});
    assert.throws(() => meterBuildInputs({status: 'empty'}), /complete fitted/);
    for (const high of [false, true]) for (const low of [false, true]) {
      process.env.JXL_UNIFIED_METER = high ? '1' : '0'; process.env.JXL_S2_LOOK = low ? '0' : '1';
      assert.deepEqual(meterBuildInputs(), {high, low, enabled: high || low});
      assert.equal(entryDefines('index').__RAPIER_JXL_S2_LOOK__, String(!low));
      if (high || low) assert.throws(() => meterBuildInputs({status: 'empty'}), /complete fitted/);
    }
    process.env.JXL_UNIFIED_LOOK = '/explicit/research.json';
    assert.throws(() => meterBuildInputs(), /high-effort research/);
    process.env.JXL_S2_LOOK = '1';
    assert.equal(meterBuildInputs({status: 'empty'}).high, true);
    delete process.env.JXL_UNIFIED_LOOK;
    process.env.JXL_UNIFIED_METER = 'yes'; assert.throws(() => meterBuildInputs(), /must be 0 or 1/);
    process.env.JXL_UNIFIED_METER = '0'; process.env.JXL_S2_LOOK = 'yes'; assert.throws(() => meterBuildInputs(), /must be 0 or 1/);
  } finally { for (const name of names) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name]; }
});

test('low, high whole, helped and journaled base readings retain the frozen AS402 meter configuration', () => {
  const raw = readFileSync(resolve(repo, 'tools/jxl-look-scale-test-data/AS402-METER-CONFIG.json'));
  const frozen = JSON.parse(raw);
  assert.equal(sha(JSON.stringify(frozen)), '9c84f8e75eda76260258b21b3fff3a6c41e491802de7756547a61f26202f25e9');
  const meterAst = acorn.parse(readFileSync(resolve(repo, 'images/jxl/unified-meter.mjs'), 'utf8'), {ecmaVersion: 'latest', sourceType: 'module'});
  const literal = node => {
    if (node.type === 'Literal') return node.value;
    if (node.type === 'Identifier' && node.name === 'BESPOKE_DISPLAY_25') return BESPOKE_DISPLAY_25;
    if (node.type === 'UnaryExpression' && node.operator === '-') return -literal(node.argument);
    if (node.type === 'BinaryExpression' && node.operator === '*') return literal(node.left) * literal(node.right);
    throw new Error('Nonliteral meter default');
  };
  const keys = ['display', 'ppd', 'asymC0', 'asymStrength', 'matchBug'];
  const defaults = name => {
    const fn = meterAst.body.find(node => node.type === 'ExportNamedDeclaration' && node.declaration?.id?.name === name).declaration;
    const pattern = fn.params.find(node => node.type === 'AssignmentPattern' && node.left.type === 'ObjectPattern').left;
    return Object.fromEntries(pattern.properties.filter(p => keys.includes(p.key.name)).map(p => [p.key.name, literal(p.value.right)]));
  };
  const semantic = options => Object.fromEntries(keys.filter(k => k !== 'ppd').map(k => [k, k === 'display'
    ? {...options.display, ppd: options.ppd ?? options.display.ppd} : options[k]]));
  assert.deepEqual(semantic({...defaults('unifiedMeterBands'), ...METER}), semantic(frozen));
  const highAst = acorn.parse(readFileSync(resolve(repo, 'images/jxl/photo-unified-measure.mjs'), 'utf8'), {ecmaVersion: 'latest', sourceType: 'module'});
  const objects = [], pairs = [];
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'VariableDeclarator' && node.id?.name === 'pairFor') pairs.push(node);
    if (node.type === 'ObjectExpression' && node.properties.some(p => p.key?.name === 'asymStrength')) objects.push(node);
    for (const value of Object.values(node)) if (Array.isArray(value)) value.forEach(visit); else if (value && typeof value === 'object') visit(value);
  };
  visit(highAst);
  assert.equal(pairs.length, 1); assert.equal(pairs[0].init.params[1].right.value, false);
  let base = 0;
  for (const object of objects) {
    const options = defaults('unifiedMeterBands');
    for (const property of object.properties) if (keys.includes(property.key?.name))
      options[property.key.name] = literal(property.value);
    assert.deepEqual(semantic(options), semantic(frozen)); base++;
  }
  assert.equal(base, 7);
});

test('actual low whole and window readers agree with the frozen JOD and high banded base reading', () => {
  const result = child({}, async ({repo}) => {
    const {default: assert} = await import('node:assert/strict');
    const {readFileSync} = await import('node:fs');
    globalThis.__RAPIER_JXL_UNIFIED_METER__ = true;
    globalThis.__RAPIER_JXL_S2_LOOK__ = false;
    const config = JSON.parse(readFileSync(repo + '/tools/jxl-look-scale-test-data/AS402-METER-CONFIG.json'));
    const {unifiedMeterBands} = await import(repo + '/images/jxl/unified-meter.mjs');
    const {meterReference, meterWhole} = await import(repo + '/images/jxl/photo-look-meter.mjs');
    const {configuredUnifiedLookScale} = await import(repo + '/images/jxl/unified-look-scale.mjs');
    const width = 129, height = 131, reference = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      reference[at] = (x * 7 + y * 3) & 255; reference[at + 1] = (x * 3 + y * 11) & 255;
      reference[at + 2] = (x * 13 + y * 5) & 255; reference[at + 3] = 255;
    }
    const shown = reference.slice();
    for (let at = 0; at < shown.length; at += 28) shown[at] = Math.min(255, shown[at] + 7);
    const banded = unifiedMeterBands(width, height, {ppd: 25.23, asymC0: 1, asymStrength: .45, bandRows: 64});
    let jod;
    try {
      for (let y = 0; y < height; y += 64) { const count = Math.min(64, height - y), start = y * width * 4, end = (y + count) * width * 4;
        banded.push(y, count, reference.subarray(start, end), shown.subarray(start, end)); }
      const score = banded.finish();
      jod = score.jod;
      assert.ok(Object.is(score.baseJod, jod)); assert.equal(score.guardPenalty, 0);
    } finally { banded.release(); }
    const expected = configuredUnifiedLookScale().toLook(jod);
    const window = meterReference(reference, width, height);
    try { assert.ok(Object.is(window.read(shown), expected)); } finally { window.release(); }
    const whole = meterWhole(reference, width, height), read = whole.begin();
    try {
      for (let y = 0; y < height; y += 64) { const count = Math.min(64, height - y); read.push(y, count, [shown.subarray(y * width * 4, (y + count) * width * 4)]); }
      assert.ok(Object.is(read.finish()[0], expected));
    } finally { whole.release(); }
    return {jod, look: expected, actualWasm: true, encoderQualified: false};
  });
  assert.equal(result.actualWasm, true); assert.ok(Number.isFinite(result.jod) && Number.isFinite(result.look));
});
