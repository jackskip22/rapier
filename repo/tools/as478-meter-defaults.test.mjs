// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';

const root = resolve(import.meta.dirname, '..');
function encode(explicit) {
  const script = `
    import {createHash} from 'node:crypto';
    if (${explicit}) {
      globalThis.__RAPIER_JXL_UNIFIED_METER__ = true;
      globalThis.__RAPIER_JXL_S2_LOOK__ = false;
    }
    const {encode, configure, close} = await import(${JSON.stringify(root + '/images/jxl/v7/max.mjs')});
    configure({helpers: {count: 0, memoryBytes: 0}});
    const width = 127, height = 129, data = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      data[at] = 35 + (x * 3 + y) % 180;
      data[at + 1] = 40 + (x + y * 2) % 170;
      data[at + 2] = 45 + (x * 2 + y * 3) % 160;
      data[at + 3] = 255;
    }
    const rows = [];
    try {
      for (const effort of [3, 7]) {
        const result = await encode({data: data.slice(), width, height}, {effort, fidelity: {quality: 90}, webgpu: false});
        rows.push({effort, sha256: createHash('sha256').update(result.bytes).digest('hex'),
          bytes: result.bytes.length, measurements: result.measurements, meetsTarget: result.meetsTarget});
      }
    } finally { await close(); }
    console.log(JSON.stringify(rows));
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script],
    {encoding: 'utf8', env: {...process.env, NODE_OPTIONS: ''}, timeout: 120000});
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout.trim());
}

test('default source writes the explicitly enabled meter files at low and high effort', () => {
  const defaults = encode(false), explicit = encode(true);
  assert.deepEqual(defaults, explicit);
  for (const row of defaults) {
    assert.ok(row.bytes > 0);
    assert.ok(row.measurements.some(m => m.metric === 'unified-look' && typeof m.scale === 'string'));
  }
});
