// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import acorn from '../agent/vendor/acorn.mjs';
import {uploadCacheBudget} from '../images/jxl/memory-device.mjs';
import {unifiedMeterBandBytes, prepareMeter} from '../images/jxl/unified-meter.mjs';
import {METER} from '../images/jxl/look-table.mjs';
import * as lowMeter from '../images/jxl/photo-look-meter.mjs';

function locals(file, names, bindings = {}) {
  const source = readFileSync(new URL('../images/jxl/' + file, import.meta.url), 'utf8');
  const ast = acorn.parse(source, {sourceType: 'module', ecmaVersion: 'latest'}), found = new Map();
  for (const entry of ast.body) {
    const node = entry.type === 'ExportNamedDeclaration' ? entry.declaration : entry;
    if (node?.type === 'FunctionDeclaration') found.set(node.id.name, source.slice(node.start, node.end));
    if (node?.type === 'VariableDeclaration') for (const decl of node.declarations)
      if (decl.id.type === 'Identifier') found.set(decl.id.name, 'const ' + source.slice(decl.start, decl.end) + ';');
  }
  const body = names.map(name => { assert.ok(found.has(name)); return found.get(name); }).join('\n');
  return new Function(...Object.keys(bindings), '"use strict";\n' + body + '\nreturn {' + names.join(',') + '};')(...Object.values(bindings));
}
const MiB = 1048576;
const w = 384, h = 256, data = new Uint8Array(w * h * 4);
const tiles = Array.from({length: 6}, (_, i) => ({x0: i % 3 * 128, y0: Math.floor(i / 3) * 128, tw: 128, th: 128}));
function samplerFixture(budget, failAt = Infinity) {
  let live = 0, peak = 0, opened = 0;
  const {tileSampler} = locals('v7/ordinary-still-window.mjs', ['SAMPLE', 'tileSampler'], {
    S2_LOOK: false, sampleThreads: () => null,
    lookTiles: () => tiles,
    uploadCacheBudget: () => budget,
    captureWindowVulnerability: () => ({sum: 0}),
    lookReference() {
      if (++opened === failAt) throw new Error('reference allocation failed');
      live++; peak = Math.max(peak, live);
      let released = false;
      return {read: () => 90, release() { if (!released) { live--; released = true; } }};
    },
  });
  return {tileSampler, get live() { return live; }, get peak() { return peak; }};
}
function wholeFactory(budget, cacheBytes) {
  const {lookWhole} = locals('photo-look.mjs', ['WARM_PIXELS', 'lookWhole'], {
    S2: false, uploadCacheBudget: () => budget,
    meterWholeCacheBytes: () => cacheBytes,
    meterWhole: (_data, _w, _h, retainedMasks) => ({retainedMasks}),
  });
  return lookWhole;
}

test('low whole masks use the exact additional arena charge, including retained tile rows', () => {
  const width = 3072, height = 2048, options = {...METER, bandRows: 64};
  const exact = unifiedMeterBandBytes(width, height, {...options, keepMasks: true}) +
    6 * unifiedMeterBandBytes(1024, 1024, {...options, keepMasks: true}) -
    unifiedMeterBandBytes(width, height, options) - 3 * unifiedMeterBandBytes(1024, 1024, options);
  const budget = uploadCacheBudget(width * height, 0, {deviceMemory: 4, mobile: true});
  assert.equal(exact, 263585792);
  assert.equal(budget, 250098752);
  assert.ok(36 * width * height < budget && exact > budget, 'the old estimate admits an over-budget cache');
  assert.equal(wholeFactory(budget, exact)(null, width, height).retainedMasks, false);
});

test('sampled references reserve their grant before whole-mask admission', () => {
  const budget = 160 * MiB, maskBytes = 128 * MiB, held = {whole: null, cacheBytes: budget};
  const f = samplerFixture(budget), sampler = f.tileSampler(data, w, h, () => {}, held);
  try {
    assert.ok(sampler);
    assert.equal(held.cacheBytes, budget - 96 * MiB);
    const whole = wholeFactory(budget, maskBytes)(data, w, h, held.cacheBytes);
    assert.equal(whole.retainedMasks, false, 'the two individually affordable caches cannot spend the same grant');
  } finally { sampler?.release(); }
  assert.equal(f.live, 0);
});

test('refitting releases replaced samples before acquiring the next references', () => {
  const f = samplerFixture(160 * MiB), held = {whole: null};
  const sampler = f.tileSampler(data, w, h, () => {}, held);
  try {
    assert.equal(f.live, 2);
    sampler.refit({tiles: [6, 5, 4, 3, 2, 1]});
    assert.equal(f.live, 2);
    assert.equal(f.peak, 2, 'a two-reference grant must not briefly retain four references');
  } finally { sampler.release(); }
  assert.equal(f.live, 0);
});

test('a failed sampled-reference acquisition releases earlier references', () => {
  const f = samplerFixture(160 * MiB, 2);
  assert.throws(() => f.tileSampler(data, w, h, () => {}, {whole: null}), /reference allocation failed/);
  assert.equal(f.live, 0);
});

test('the low whole planner matches real cached-minus-uncached live arenas', async () => {
  await prepareMeter();
  const width = 16, height = 3072, source = new Uint8Array(width * height * 4), actual = [];
  for (const keepMasks of [false, true]) {
    const whole = lowMeter.meterWhole(source, width, height, keepMasks);
    try {
      const reading = whole.begin();
      for (let y = 0; y < height; y += 64) reading.push(y, 64, [source.subarray(y * width * 4, (y + 64) * width * 4)]);
      reading.finish(); reading.release(); actual.push(whole.memoryBytes);
    } finally { whole.release(); }
  }
  assert.equal(lowMeter.meterWholeCacheBytes(width, height), actual[1] - actual[0]);
});
