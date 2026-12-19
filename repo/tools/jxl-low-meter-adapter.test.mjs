// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';

const repo = resolve(import.meta.dirname, '..');
function run(fn, options = {}) {
  const script = '(' + fn.toString() + ')(' + JSON.stringify({repo, ...options}) + ').then(value => console.log(JSON.stringify(value))).catch(error => { console.error(error); process.exitCode = 1; });';
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: repo, env: {...process.env, NODE_OPTIONS: ''}, encoding: 'utf8', timeout: 60000, maxBuffer: 1 << 20,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout.trim());
}

test('row adapter is bit-exact against the frozen whole reader across odd sizes and heights above512', () => {
  const result = run(async ({repo}) => {
    const {default: assert} = await import('node:assert/strict');
    const {readFileSync} = await import('node:fs');
    globalThis.__RAPIER_JXL_S2_LOOK__ = false;
    const config = JSON.parse(readFileSync(repo + '/tools/jxl-look-scale-test-data/AS402-METER-CONFIG.json'));
    const {unifiedMeterBands} = await import(repo + '/images/jxl/unified-meter.mjs');
    const {meterWhole, meterScorer} = await import(repo + '/images/jxl/photo-look-meter.mjs');
    const {configuredUnifiedLookScale} = await import(repo + '/images/jxl/unified-look-scale.mjs');
    const g = configuredUnifiedLookScale(), records = [];
    for (const [width, height] of [[1, 1], [7, 19], [63, 65], [128, 513], [257, 1025], [512, 513]]) {
      const reference = new Uint8Array(width * height * 4);
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const at = (y * width + x) * 4;
        reference[at] = (x * 7 + y * 3) & 255; reference[at + 1] = (x * 3 + y * 11) & 255;
        reference[at + 2] = (x * 13 + y * 5) & 255; reference[at + 3] = 255;
      }
      const shown = reference.slice();
      for (let at = 0; at < shown.length; at += 28) shown[at] = Math.min(255, shown[at] + 7);
      const frozen = meterScorer(reference, width, height);
      let expected, identical;
      try { expected = g.toLook(frozen.score(shown)); identical = g.toLook(frozen.score(reference)); } finally { frozen.release(); }
      const whole = meterWhole(reference, width, height);
      assert.equal(whole.memoryBytes, 0);
      const complete = (read, image, chunks) => {
        let y = 0, at = 0;
        while (y < height) {
          const count = Math.min(chunks[at++ % chunks.length], height - y);
          read.push(y, count, [image.subarray(y * width * 4, (y + count) * width * 4)]); y += count;
        }
        const value = read.finish()[0]; assert.ok(Object.is(read.finish()[0], value)); read.release();
        assert.throws(() => read.finish(), /whole-released/);
        return value;
      };
      try {
        assert.ok(Object.is(complete(whole.begin(), shown, [1, 7, 32, 64, 65, 127, 512]), expected));
        const reserved = whole.memoryBytes;
        const control = unifiedMeterBands(width, height, {...config, bandRows: 64});
        try { assert.equal(reserved, control.memoryBytes); } finally { control.release(); }
        assert.ok(Object.is(complete(whole.begin(), reference, [height]), identical));
        assert.equal(whole.memoryBytes, reserved);
        const abandoned = whole.begin();
        const count = Math.min(1, height); abandoned.push(0, count, [shown.subarray(0, count * width * 4)]);
        const restarted = whole.begin();
        assert.throws(() => abandoned.finish(), /whole-released/);
        assert.ok(Object.is(complete(restarted, shown, [512, 3]), expected));
        whole.release(); assert.equal(whole.memoryBytes, 0);
        assert.ok(Object.is(complete(whole.begin(), shown, [64]), expected));
        records.push({width, height, look: expected, arenaBytes: reserved, extraWholeShownRgbaBytes: 0});
      } finally { whole.release(); }
    }
    return {records, actualWasm: true, productionQualified: false};
  });
  assert.equal(result.records.length, 6);
  assert.equal(result.records.filter(row => row.height > 512).length, 3);
});

test('row adapter rejects incomplete, unordered, short and stale reads without reusing an old score', () => {
  run(async ({repo}) => {
    const {default: assert} = await import('node:assert/strict');
    globalThis.__RAPIER_JXL_S2_LOOK__ = false;
    const {meterWhole} = await import(repo + '/images/jxl/photo-look-meter.mjs');
    const width = 17, height = 513, data = new Uint8Array(width * height * 4).fill(100);
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
    const whole = meterWhole(data, width, height), read = whole.begin();
    try {
      assert.throws(() => read.finish(), /whole-incomplete/);
      for (const [y, count, parts] of [[1, 1, [data]], [0, 0, [data]], [0, -1, [data]], [NaN, 1, [data]],
        [0, height + 1, [data]], [0, 1, [new Uint8Array(width * 4 - 1)]], [0, 1, [new Float64Array(width * 4)]], [0, 1, undefined]])
        assert.throws(() => read.push(y, count, parts), /whole-rows/);
      read.push(0, 64, [data.subarray(0, 64 * width * 4)]);
      assert.throws(() => read.push(0, 1, [data]), /whole-rows/);
      assert.throws(() => read.finish(), /whole-incomplete/);
      read.push(64, height - 64, [data.subarray(64 * width * 4)]);
      assert.equal(read.finish()[0], 100);
      assert.throws(() => read.push(height, 1, [data]), /whole-rows/);
      whole.release();
      assert.throws(() => read.finish(), /whole-released/);
    } finally { read.release(); whole.release(); }
    return {badRowsRefused: true};
  });
});

for (const type of ['Float32Array', 'Float64Array']) test(type + ': linear look reference uses the frozen linear meter and accepts either shown domain', () => {
  run(async ({repo, type}) => {
    const {default: assert} = await import('node:assert/strict');
    const {readFileSync} = await import('node:fs');
    globalThis.__RAPIER_JXL_S2_LOOK__ = false;
    const config = JSON.parse(readFileSync(repo + '/tools/jxl-look-scale-test-data/AS402-METER-CONFIG.json'));
    const {unifiedMeterBands} = await import(repo + '/images/jxl/unified-meter.mjs');
    const {lookReferenceLinear} = await import(repo + '/images/jxl/photo-look.mjs');
    const {configuredUnifiedLookScale} = await import(repo + '/images/jxl/unified-look-scale.mjs');
    const Type = globalThis[type], width = 33, height = 35, pixels = width * height;
    const reference = [0, 1, 2].map(channel => Type.from({length: pixels}, (_, i) => .02 + ((i * 17 + channel * 31) % 200) / 220));
    reference[0][0] = -.01; reference[1][1] = 1.02;
    const shown = reference.map((plane, channel) => Type.from(plane, (value, i) => i % 13 === channel ? value + .007 : value));
    const rgba = Uint8Array.from({length: pixels * 4}, (_, i) => i % 4 === 3 ? 255 : (i * 7) & 255);
    const bandedScore = candidate => {
      const stream = unifiedMeterBands(width, height, {...config, bandRows: 64, linearInput: true});
      try {
        stream.push(0, height, {planes: reference, colorSpace: 'linear-srgb'}, candidate);
        return stream.finish().jod;
      } finally { stream.release(); }
    };
    const actual = lookReferenceLinear(reference, width, height), g = configuredUnifiedLookScale();
    try {
      assert.ok(Object.is(actual.readLinear(shown), g.toLook(bandedScore({planes: shown, colorSpace: 'linear-srgb'}))));
      assert.ok(Object.is(actual.read(rgba), g.toLook(bandedScore(rgba))));
      assert.throws(() => actual.readLinear(shown.slice(0, 2)), /three Float32 or Float64 planes/);
    } finally { actual.release(); }
    assert.throws(() => lookReferenceLinear([new Int32Array(pixels), reference[1], reference[2]], width, height), /three Float32 or Float64 planes/);
    return {actualLinearMeter: true, type, productionQualified: false};
  }, {type});
});

test('explicit S2 linear arm retains the exact original S2 arithmetic', () => {
  run(async ({repo}) => {
    globalThis.__RAPIER_JXL_S2_LOOK__ = true;
    const {default: assert} = await import('node:assert/strict');
    const {lookReferenceLinear} = await import(repo + '/images/jxl/photo-look.mjs');
    const {ssimulacra2} = await import(repo + '/images/jxl/ssimulacra2.mjs');
    const width = 32, height = 34, pixels = width * height;
    const reference = [0, 1, 2].map(channel => Float32Array.from({length: pixels}, (_, i) => .1 + ((i * 7 + channel * 13) % 150) / 200));
    const shown = reference.map(plane => Float32Array.from(plane, (value, i) => i % 19 === 0 ? value + .01 : value));
    const expected = ssimulacra2(reference, shown, width, height).score;
    const handle = lookReferenceLinear(reference, width, height);
    try { assert.ok(Object.is(handle.readLinear(shown), expected)); } finally { handle.release(); }
    return {explicitS2Unchanged: true};
  });
});
