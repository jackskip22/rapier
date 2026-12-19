// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import acorn from '../agent/vendor/acorn.mjs';

globalThis.__RAPIER_JXL_S2_LOOK__ = false;
globalThis.__RAPIER_JXL_UNIFIED_METER__ = true;
const {complete} = await import('../images/jxl/bits.mjs');
const {photoXYBSteps} = await import('../images/jxl/photo-xyb.mjs');
const {prepareKernels} = await import('../images/jxl/kernels.mjs');
const {prepareRebuildKernels} = await import('../images/jxl/rebuild-kernels.mjs');
const {prepareMeter, unifiedMeterBands, unifiedMeterBandBytes} = await import('../images/jxl/unified-meter.mjs');
const {configuredUnifiedLookScale} = await import('../images/jxl/unified-look-scale.mjs');
const {unifiedRebuildMeasure} = await import('../images/jxl/photo-unified-measure.mjs');
const {lookWhole} = await import('../images/jxl/photo-look.mjs');
const {meterWholeCacheBytes} = await import('../images/jxl/photo-look-meter.mjs');
const {arenaTop} = await import('../images/jxl/kernel-runtime.mjs');
await Promise.all([prepareKernels(), prepareRebuildKernels(), prepareMeter()]);

const width = 1040, height = 64, data = new Uint8Array(width * height * 4);
for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
  const at = (y * width + x) * 4;
  data[at] = x < 1024 ? 90 : (x * 7 + y * 3) & 255;
  data[at + 1] = x < 1024 ? 100 : (x * 3 + y * 11) & 255;
  data[at + 2] = x < 1024 ? 110 : (x * 13 + y * 5) & 255;
  data[at + 3] = 255;
}
const image = complete(photoXYBSteps(data, width, height, 70, {}));
const scale = configuredUnifiedLookScale();
const make = plan => unifiedRebuildMeasure(data, width, height, {}, null, plan, scale);

test('cache planning uses the exact arena size without allocating a Wasm memory', () => {
  for (const [w, h] of [[1, 1], [64, 48], [129, 257]]) for (const options of [
    {}, {keepMasks: true}, {views: 2}, {views: 2, keepMasks: true}, {wantCells: true}, {wantCells: true, keepMasks: true},
    ...(w > 1 ? [{coarse: true}, {coarse: true, keepMasks: true}] : []),
  ]) {
    const Memory = WebAssembly.Memory;
    let planned;
    try {
      WebAssembly.Memory = class { constructor() { throw new Error('planning allocated an arena'); } };
      planned = unifiedMeterBandBytes(w, h, options);
    } finally { WebAssembly.Memory = Memory; }
    const stream = unifiedMeterBands(w, h, options);
    try { assert.equal(planned, stream.memoryBytes); }
    finally { stream.release(); }
  }
});

const MASKS = 2359296, PAIR_MASKS = 2097152;
test('reference caches are refused when their combined arenas exceed the explicit grant', () => {
  for (const [cacheBytes, kept] of [[3 * 1048576, true], [MASKS, true], [MASKS - 1, false], [PAIR_MASKS, false], [0, false]]) {
    const meter = make({known: true, cacheBytes});
    try { assert.equal(meter.retainedMasks, kept, `grant ${cacheBytes}`); }
    finally { meter.destroy(); }
  }
});

test('a whole reading of up to 3 MP keeps no masks, whatever the grant', () => {
  const extra = meterWholeCacheBytes(width, height);
  assert.ok(extra > 0);
  const used = cacheBytes => {
    const whole = lookWhole(data, width, height, cacheBytes), before = arenaTop();
    try {
      const read = whole.begin();
      for (let y = 0; y < height; y += 64) read.push(y, Math.min(64, height - y), [data.subarray(y * width * 4, Math.min(height, y + 64) * width * 4)]);
      read.finish();
      return arenaTop() - before;
    } finally { whole.release(); }
  };
  assert.equal(used(2 * extra), used(0));
});

for (const [w, h] of [[3200, 1024], [3072, 2048], [4096, 3072]]) {
  test(`the floor's whole reading of ${w}x${h} keeps masks only when its grant covers what its arena grows by`, () => {
    const big = new Uint8Array(w * h * 4);
    for (let i = 0; i < big.length; i++) big[i] = (i * 2654435761 >>> 24) & 255;
    const extra = meterWholeCacheBytes(w, h);
    const used = cacheBytes => {
      const whole = lookWhole(big, w, h, cacheBytes), before = arenaTop();
      try {
        const read = whole.begin();
        for (let y = 0; y < h; y += 64) read.push(y, Math.min(64, h - y), [big.subarray(y * w * 4, Math.min(h, y + 64) * w * 4)]);
        read.finish();
        return arenaTop() - before;
      } finally { whole.release(); }
    };
    const bare = used(extra - 1), kept = used(extra);
    assert.ok(kept > bare, 'a grant of the charged extra keeps the masks');
    assert.equal(kept - bare, extra, 'the grant is charged the exact additional arena');
    assert.equal(used(0), bare);
  });
}

test('cached and uncached reconstruction give identical failing and settling readings', () => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {deviceMemory: 16, userAgentData: {mobile: false}}});
  const retained = make(undefined), bounded = make({known: true, cacheBytes: 0});
  try {
    for (const target of [99, 80, 70, 99]) {
      retained.target(() => target); bounded.target(() => target);
      const a = retained.measure(image), b = bounded.measure(image);
      assert.deepEqual(a, b, `target ${target}: cache capacity must not steer the search`);
      if (target === 99) assert.equal(a.unifiedTileJod, undefined, 'a whole rejection has the same margin on either path');
      else assert.ok(Number.isFinite(a.unifiedTileJod), 'settlement reads the exact tile floor before a candidate can pass');
    }
  } finally {
    retained.destroy(); bounded.destroy();
    if (prior) Object.defineProperty(globalThis, 'navigator', prior); else delete globalThis.navigator;
  }
});

async function tracedFactory(live) {
  const url = new URL('../images/jxl/photo-unified-measure.mjs', import.meta.url), source = readFileSync(url, 'utf8');
  const ast = acorn.parse(source, {sourceType: 'module', ecmaVersion: 'latest'}), bindings = {}, declarations = [];
  for (const node of ast.body) {
    if (node.type === 'ImportDeclaration') {
      const imported = await import(new URL(node.source.value, url));
      for (const spec of node.specifiers) bindings[spec.local.name] = imported[spec.imported.name];
    } else declarations.push(source.slice(node.type === 'ExportNamedDeclaration' ? node.declaration.start : node.start, node.end));
  }
  bindings.unifiedMeterBands = (...args) => {
    const meter = unifiedMeterBands(...args), release = meter.release;
    meter.traced = args[2];
    live.add(meter);
    meter.release = () => { live.delete(meter); release(); };
    return meter;
  };
  return new Function(...Object.keys(bindings), '"use strict";\n' + declarations.join('\n') + '\nreturn unifiedRebuildMeasure;')(...Object.values(bindings));
}

test('reported memory includes the field, tile and coarse arenas, and release frees them', async () => {
  const live = new Set(), factory = await tracedFactory(live);
  const meter = factory(data, width, height, {}, null, {known: true, cacheBytes: 0}, scale);
  try {
    meter.measure(image);
    meter.measure(complete(photoXYBSteps(data, width, height, 69, {})), {minScore: 99});
    meter.measure(complete(photoXYBSteps(data, width, height, 68, {})), {minScore: 99});
    meter.cells({...image, lookTag: {}});
    const streams = [...live];
    const field = streams.find(m => m.traced?.views === 2), coarse = streams.find(m => m.traced?.coarse);
    assert.ok(field && coarse, 'whole field, two tiles and coarse stream coexist');
    assert.deepEqual(field.traced.poolTiles, {xs: [0, 1024], ys: [0]}, 'the field stream carries both tiles');
    assert.equal(field.memoryBytes, unifiedMeterBandBytes(width, height, field.traced), 'the field stream reports its tile arenas');
    assert.equal(meter.memoryBytes, streams.reduce((sum, m) => sum + m.memoryBytes, 0));
  } finally { meter.destroy(); }
  assert.equal(live.size, 0);
  assert.equal(meter.memoryBytes, 0);
});
