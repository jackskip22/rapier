// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {TokenCounts, tokenCountsData, tokenCountsFrom} from '../entropy.mjs';
import {smallHostCountsOn, smallHostCounts, smallHost} from '../memory-device.mjs';
import {recompress} from '../v7/jpeg.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const switched = (on, run) => {
  globalThis.__RAPIER_JXL_SMALL_HOST_COUNTS = on;
  try { return run(); } finally { delete globalThis.__RAPIER_JXL_SMALL_HOST_COUNTS; }
};
const filled = () => {
  const counts = new TokenCounts(4096); let s = 7;
  const r = () => (s = (s * 1103515245 + 12345) >>> 0) >>> 8;
  const ctxs = new Int32Array(5000), values = new Int32Array(5000);
  for (let i = 0; i < 5000; i++) { ctxs[i] = r() % 300 * 13; values[i] = r() % 9 ? r() % 64 : 64 + r() % 5000; }
  counts.addTokens(ctxs, values, 5000);
  counts.add(4095, 3); counts.add(4095, 70000);
  return counts;
};
const config = {splitToken: 16, msb: 1, lsb: 1};

test('on by default: sparse rows, and literal false restores dense rows', () => {
  assert.equal(smallHostCountsOn(), true);
  assert.equal(smallHostCounts(), smallHost());
  const counts = new TokenCounts(1000);
  assert.equal(counts.rowAt(5), -1);
  assert.ok(counts.rowSlab().length < 64000);
  for (const value of ['false', 0, null]) {
    globalThis.__RAPIER_JXL_SMALL_HOST_COUNTS = value;
    try { assert.equal(new TokenCounts(1000).rowAt(5), -1, String(value)); }
    finally { delete globalThis.__RAPIER_JXL_SMALL_HOST_COUNTS; }
  }
  const dense = switched(false, () => new TokenCounts(1000));
  assert.equal(dense.rowSlab().length, 64000);
  assert.equal(dense.rowAt(5), 320);
});

test('sparse rows match dense rows on counts, data, histograms, raw bits, merges and round trip', () => {
  const sparse = filled(), dense = switched(false, filled);
  assert.equal(sparse.rowAt(5), -1);
  assert.ok(sparse.rowSlab().length < dense.rowSlab().length / 4);
  assert.deepEqual(tokenCountsData(sparse), tokenCountsData(dense));
  const all = Array.from({length: 4096}, (_, c) => c);
  assert.deepEqual(sparse.tokens(all, {...config, splitExponent: 4}), dense.tokens(all, {...config, splitExponent: 4}));
  assert.equal(sparse.rawBits(all, config), dense.rawBits(all, config));
  assert.deepEqual(tokenCountsData(sparse.aggregate(all)), tokenCountsData(switched(false, () => dense.aggregate(all))));
  const a = switched(false, filled), b = filled();
  switched(false, () => a.merge(dense)); b.merge(sparse);
  assert.deepEqual(tokenCountsData(b), tokenCountsData(a));
  assert.deepEqual(tokenCountsData(tokenCountsFrom(tokenCountsData(dense))), tokenCountsData(dense));
  assert.deepEqual(Array.from(sparse.small), Array.from(dense.small));
});

test('a recompressed JPEG is the same file default on and switched off, at efforts 7 and 9', async () => {
  const jpeg = new Uint8Array(await readFile(new URL('../public/test/fixtures/bands-422.jpg', import.meta.url)));
  for (const effort of [7, 9]) {
    const on = await recompress(jpeg.slice(), {effort});
    globalThis.__RAPIER_JXL_SMALL_HOST_COUNTS = false;
    let off;
    try { off = await recompress(jpeg.slice(), {effort}); } finally { delete globalThis.__RAPIER_JXL_SMALL_HOST_COUNTS; }
    assert.equal(sha(on.bytes ?? on), sha(off.bytes ?? off), `effort ${effort}`);
  }
});
