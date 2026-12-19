import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildRows} from './jxl-check/rows.mjs';
import {KNOWN_RED} from './jxl-check/known-red.mjs';
import {SIZES} from './jxl-check/pictures.mjs';
import {hasCode, floatFindings, relationFindings, estimateRowCost, runScheduled, checkWideExact, MEMORY_BUDGET_MB} from './jxl-release-check.mjs';
import {WHOLE} from '../images/jxl/memory-device.mjs';
import {encode} from '../images/jxl/v7/max.mjs';
import {decode} from '../images/jxl/v7/decode.mjs';
import {encodeLayersSteps} from '../images/jxl/layers-core.mjs';
import {drain} from '../images/jxl/v7/common.mjs';

const here = dirname(fileURLToPath(import.meta.url)), djxl = process.env.JXL_DJXL, skip = djxl ? false : 'JXL_DJXL is not set (the pinned djxl, docs/testing.md)';
const hasBaseline = Boolean(djxl && process.env.JXL_CJXL && process.env.JXL_SSIMULACRA2 && process.env.JXL_BASELINE && process.env.JXL_BASELINE_TARBALL);

test('the rows are unique, keep every KNOWN_RED release row and wide40k threshold, and an error code is JXL_ and upper case', () => {
  const rows = buildRows(), ids = rows.map(r => r.id), idSet = new Set(ids);
  assert.equal(idSet.size, ids.length);
  for (const entry of KNOWN_RED.filter(e => e.check === 'release')) assert.ok(idSet.has(entry.row), `missing KNOWN_RED row ${entry.row}`);
  assert.deepEqual(SIZES.wide40k, [40000, 1040]);
  assert.ok(SIZES.wide40k[0] > 32768 && SIZES.wide40k[0] * SIZES.wide40k[1] > WHOLE);
  assert.ok(hasCode('JXL_OPTIONS') && !hasCode(undefined) && !hasCode('') && !hasCode('ERR_X'));
});
for (const [version, expects] of [['8.3.5', [/FAILED: cc\.kit\|kit-firefox-d15-object-fit-cover\|q92\|e9 - rapier-jxl\/decode against djxl: \d+ samples differ by more than .*; maximum 38/,
    /FAILED: cc\.kit\|kit-firefox-d15-object-fit-cover\|q92\|e9 - ladder: effort 9 writes 117502 B, effort 4 79744 B/,
    /FAILED: jpeg\.recompress\|reserved-60\|-\|e3 - rapier-jxl\/jpeg cannot restore the JPEG: JXL_RECONSTRUCTION/, /FAILED: fuzz833\|4630688\|-\|- - answers a call that must be refused \(JXL_INPUT\)/]]]) {
  test('the check fails on published rapier-jxl ' + version + ' for its real reason', {skip: hasBaseline ? false : 'full release-check environment is not set', timeout: 1200000}, () => {
    const scratch = mkdtempSync(join(tmpdir(), 'release-check-test-'));
    try {
      mkdirSync(join(scratch, 'pack'));
      execFileSync('npm', ['pack', 'rapier-jxl@' + version, '--silent', '--pack-destination', join(scratch, 'pack')], {stdio: 'ignore'});
      const tarball = join(scratch, 'pack', 'rapier-jxl-' + version + '.tgz'), run = spawnSync(process.execPath, [join(here, 'jxl-release-check.mjs'), '--tarball', tarball, '--receipt', join(scratch, 'receipt.json')], {encoding: 'utf8', env: process.env});
      assert.equal(run.status, 1, run.stdout + run.stderr);
      for (const expect of expects) assert.match(run.stdout, expect);
    } finally { rmSync(scratch, {recursive: true, force: true}); }
  });
}

test('the ceiling row\'s float comparison fails empty, short, wrong-size and NaN output, and passes a faithful one', () => {
  const w = 3, h = 2, theirs = Float32Array.from({length: w * h * 3}, (_, i) => i / 20);
  const rgba = new Float32Array(w * h * 4); for (let i = 0; i < w * h; i++) { rgba.set(theirs.subarray(i * 3, i * 3 + 3), i * 4); rgba[i * 4 + 3] = 1; }
  assert.deepEqual(floatFindings({width: w, height: h, data: rgba}, theirs, w, h), []);
  assert.deepEqual(floatFindings({width: w, height: h, data: theirs.slice()}, theirs, w, h), []);
  assert.match(floatFindings({width: w, height: h, data: new Float32Array(0)}, theirs, w, h)[0], /0 float samples for 6 pixels/);
  assert.match(floatFindings({width: w, height: h, data: rgba.subarray(1)}, theirs, w, h)[0], /23 float samples/);
  assert.match(floatFindings({width: w, height: 1, data: rgba}, theirs, w, h)[0], /reads 3x1, the page is 3x2/);
  assert.match(floatFindings({width: w, height: h, data: new Float32Array(w * h * 4).fill(NaN)}, theirs, w, h)[0], /rapier-jxl\/decode reads a sample that is not a number at 0,0/);
  assert.match(floatFindings({width: w, height: h, data: rgba}, theirs.subarray(3), w, h)[0], /djxl gives 15/);
  const off = rgba.slice(); off[4 * 4 + 1] += 0.01;
  assert.match(floatFindings({width: w, height: h, data: off}, theirs, w, h)[0], /2\.55 levels from djxl at 1,1/);
});

test('the relations: the ladder, a quality request against its exact file, and npm 8.3.5, each failing past its line and listing inside it', () => {
  const row = (call, picture, fid, effort, o = {}) => ({id: [call, picture, fid, 'e' + effort].join('|'), call, picture, fid, effort, ...o});
  const sizes = (list, o) => list.map(([fid, effort, bytes]) => ({row: row('index.encode', 'p', fid, effort, o), bytes}));
  const bad = sizes([['q90', 1, 129521], ['q90', 2, 129521], ['q90', 3, 129521], ['q90', 5, 37340], ['q90', 7, 37339]], {against: 'published'});
  const npm = new Map(bad.map(({row}) => [row.id, {1: 147039, 2: 37401, 3: 37401, 5: 37340, 7: 37339}[row.effort]]));
  const red = relationFindings(bad, npm);
  assert.deepEqual(red.failed.map(f => f.id), ['index.encode|p|q90|e2', 'index.encode|p|q90|e3']);
  assert.match(red.failed[0].why[0], /against npm 8\.3\.5: 129521 B, 8\.3\.5 37401 B/);
  const good = sizes([['q90', 1, 129521], ['q90', 2, 37401], ['q90', 3, 37401], ['q90', 5, 37340], ['q90', 7, 37339]], {against: 'published'});
  assert.deepEqual(relationFindings(good, npm), {failed: [], listed: []});
  assert.equal(relationFindings(good, new Map()).failed.length, 5);
  const ladder = relationFindings(sizes([['exact', 1, 1000], ['exact', 2, 1002], ['exact', 3, 1003], ['q80', 5, 1015], ['exact', 5, 1000], ['q80', 6, 1001], ['exact', 6, 1000], ['q80', 4, 1030], ['exact', 4, 1000]]));
  assert.deepEqual(ladder.failed.map(f => f.id + ' ' + f.why[0].split(':')[0]).sort(), ['index.encode|p|exact|e3 ladder', 'index.encode|p|q80|e4 lossy over exact', 'index.encode|p|q80|e6 lossy over exact']);
  assert.deepEqual(ladder.listed.map(f => f.id).sort(), ['index.encode|p|exact|e2', 'index.encode|p|q80|e5']);
  assert.deepEqual(relationFindings([{row: row('index.fit', 'p', 'q80', 1), bytes: 10}, {row: row('index.fit', 'p', 'q80', 3), bytes: 20}]).failed, []);
});

test('the 12 GB scheduler runs slow rows first, never crosses the budget, and backfills light rows beside a heavy one', async () => {
  const wideCost = estimateRowCost({id: 'index.encode|wide40k|exact|e1', call: 'index.encode', picture: 'wide40k', fid: 'exact', effort: 1, mode: 'exact'});
  assert.equal(wideCost.wideExact, true);
  assert.ok(wideCost.verifyMb <= 512, `wide verifyMb ${wideCost.verifyMb}`);
  assert.ok(wideCost.peakMb <= 1024, `wide 40000x1040 peakMb ${wideCost.peakMb}`);

  const rows = [
    {id: 'fast-light-1', estMs: 20, workerMb: 400, djxlMb: 200},
    {id: 'heavy-slow-A', estMs: 500, workerMb: 7000, djxlMb: 600},
    {id: 'heavy-slow-B', estMs: 450, workerMb: 6800, djxlMb: 600},
    {id: 'fast-light-2', estMs: 30, workerMb: 400, djxlMb: 200},
    {id: 'solo-giant', estMs: 600, workerMb: 12000, djxlMb: 400},
  ];
  const starts = [], active = new Set(), encoding = new Set();
  let currentMb = 512, maxConcurrentMb = 0, heavyEncodesTogether = false;
  await runScheduled(rows, {
    jobs: 4,
    budgetMb: MEMORY_BUDGET_MB,
    hostMb: () => 512,
    poolIdleMb: () => 0,
    costOf: r => estimateRowCost(r, {}),
    run: async (row, cost, enterVerify) => {
      starts.push(row.id);
      active.add(row.id);
      encoding.add(row.id);
      if (encoding.has('heavy-slow-A') && encoding.has('heavy-slow-B')) heavyEncodesTogether = true;
      currentMb += cost.workerMb;
      if (active.size > 1) {
        assert.ok(currentMb <= MEMORY_BUDGET_MB, `concurrent memory ${currentMb} crossed ${MEMORY_BUDGET_MB}`);
        maxConcurrentMb = Math.max(maxConcurrentMb, currentMb);
      }
      await new Promise(r => setTimeout(r, 15));
      encoding.delete(row.id);
      currentMb -= cost.workerMb - cost.verifyMb;
      enterVerify();
      await new Promise(r => setTimeout(r, 10));
      currentMb -= cost.verifyMb;
      active.delete(row.id);
    },
  });
  assert.equal(starts[0], 'solo-giant', 'slowest row starts first, alone');
  assert.equal(heavyEncodesTogether, false, 'two 7 GB worker encodes never run concurrently under 12 GB');
  assert.ok(maxConcurrentMb <= MEMORY_BUDGET_MB);
  assert.equal(starts.length, rows.length);
  assert.ok(starts.indexOf('fast-light-2') < starts.indexOf('heavy-slow-B'), `starts=${starts.join(',')}`);
});

test('checkWideExact verifies banded exact files in low memory and catches pixel, seam-offset and framing faults', {skip}, async () => {
  const W = 256, H = 144, data = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    data[i] = (x * 13 + y * 7) & 255; data[i + 1] = (x ^ y * 3) & 255; data[i + 2] = (x + y * 11) & 255; data[i + 3] = 255;
  }
  const b0 = (await encode({width: W, height: 64, data: data.subarray(0, W * 64 * 4)}, {fidelity: 'exact', effort: 1})).bytes;
  const b1 = (await encode({width: W, height: 64, data: data.subarray(W * 64 * 4, W * 128 * 4)}, {fidelity: 'exact', effort: 1})).bytes;
  const b2 = (await encode({width: W, height: 16, data: data.subarray(W * 128 * 4)}, {fidelity: 'exact', effort: 1})).bytes;
  const signal = new AbortController().signal;
  const valid = await drain(encodeLayersSteps({width: W, height: H, layers: [{bytes: b0, y: 0}, {bytes: b1, y: 64}, {bytes: b2, y: 128}]}, {}), {signal});
  assert.deepEqual(await checkWideExact(valid, {width: W, height: H, data}, {djxlPath: djxl, decode}), []);

  const altered = data.slice();
  altered[(143 * W + (W - 1)) * 4 + 2] ^= 1;
  const pixelErr = await checkWideExact(valid, {width: W, height: H, data: altered}, {djxlPath: djxl, decode});
  assert.match(pixelErr[0] ?? '', /exact sample differs at 255,143/);

  const shifted = await drain(encodeLayersSteps({width: W, height: H, layers: [{bytes: b0, y: 0}, {bytes: b1, y: 60}, {bytes: b2, y: 128}]}, {}), {signal});
  const seamErr = await checkWideExact(shifted, {width: W, height: H, data}, {djxlPath: djxl, decode});
  assert.match(seamErr[0] ?? '', /band 1 sits at 0,60/);

  const trailing = new Uint8Array(valid.length + 4); trailing.set(valid);
  const trailErr = await checkWideExact(trailing, {width: W, height: H, data}, {djxlPath: djxl, decode});
  assert.match(trailErr[0] ?? '', /invalid still framing/);
});

test('size laws read the look outside q90-98: larger at a higher look is listed, inside the range it fails', () => {
  const row = (id, fid, effort) => ({id, call: 'index.encode', picture: 'crop64', fid, effort});
  const L = (s2, cv = 9 + s2 / 100, rm = s2) => ({s2, cv, rm, why: {}});
  const results = [{row: row('a', 'q80', 3), bytes: 560, look: L(80)}, {row: row('b', 'q80', 4), bytes: 575, look: L(85)},
    {row: row('c', 'q92', 3), bytes: 560, look: L(80)}, {row: row('d', 'q92', 4), bytes: 575, look: L(85)}];
  const {failed, listed} = relationFindings(results, new Map(), {lookOf: r => r.look});
  assert.deepEqual(failed.map(f => f.id), ['d']);
  assert.ok(listed.some(l => l.id === 'b' && /higher look outside q90-98/.test(l.why[0])));
  const worse = relationFindings([{row: row('a', 'q80', 3), bytes: 560, look: L(85)}, {row: row('b', 'q80', 4), bytes: 575, look: L(80)}], new Map(), {lookOf: r => r.look});
  assert.deepEqual(worse.failed.map(f => f.id), ['b']);
});

test('a meter that cannot read a file is named, and a lower reading on any meter keeps the fault', () => {
  const row = (id, effort) => ({id, call: 'index.encode', picture: 'deep16', fid: 'q80', effort});
  const ours = {s2: 85, cv: 9.5, why: {rm: 'a 16-bit decode (it reads 8-bit only)'}}, theirs = {s2: 80, cv: 9.4, why: {rm: 'a 16-bit decode (it reads 8-bit only)'}};
  const {listed} = relationFindings([{row: row('a', 3), bytes: 560, look: theirs}, {row: row('b', 4), bytes: 575, look: ours}], new Map(), {lookOf: r => r.look});
  assert.match(listed[0].why[0], /the Rapier Meter cannot read a 16-bit decode/);
  const mixed = relationFindings([{row: row('a', 3), bytes: 560, look: {s2: 80, cv: 9.6, rm: 80, why: {}}}, {row: row('b', 4), bytes: 575, look: {s2: 85, cv: 9.5, rm: 85, why: {}}}], new Map(), {lookOf: r => r.look});
  assert.deepEqual(mixed.failed.map(f => f.id), ['b']);
});
