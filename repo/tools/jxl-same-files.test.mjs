// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

import {
  FAMILIES,
  FORMAT_SPECS,
  buildPlan,
  encodeJpeg,
  encodePng,
  formatReport,
  makeSyntheticSamples,
  parseArgs,
  runComparison,
} from './jxl-same-files.mjs';
import {readPNG16} from '../images/jxl/source.mjs';
import * as jpegMod from '../images/jxl/v7/jpeg.mjs';

const execFileAsync = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const TOOL = join(HERE, 'jxl-same-files.mjs');
const V7_DIR = resolve(HERE, '../images/jxl/v7');

const isPrime = n => {
  if (n < 2) return false;
  for (let d = 2; d * d <= n; d++) if (n % d === 0) return false;
  return true;
};

test('parseArgs validates required directories, modes, and filters', () => {
  const quick = parseArgs(['--base', 'a/v7', '--head', 'b/v7']);
  assert.equal(quick.mode, 'quick');
  assert.equal(quick.base, 'a/v7');
  assert.equal(quick.head, 'b/v7');
  assert.ok(quick.jobs >= 1);

  const full = parseArgs([
    '--base', 'a/v7',
    '--head', 'b/v7',
    '--full',
    '-j', '2',
    '--family', 'banded-noise',
    '--entry', 'encode',
    '--synthetic-only',
    '--json',
  ]);
  assert.equal(full.mode, 'full');
  assert.equal(full.jobs, 2);
  assert.equal(full.family, 'banded-noise');
  assert.equal(full.entry, 'encode');
  assert.equal(full.syntheticOnly, true);
  assert.equal(full.json, true);

  assert.throws(() => parseArgs(['--base', 'only-base']), /Pass both --base/);
  assert.throws(() => parseArgs(['--base', 'a', '--head', 'b', '--jobs', '0']), /--jobs must be an integer/);
  assert.throws(() => parseArgs(['--base', 'a', '--head', 'b', '--bogus']), /Unknown argument/);
});

test('buildPlan covers required sizes, formats, families, efforts, fidelities, helpers, entries, and photos', () => {
  const fakeAssets = {
    kodak: {
      kodim01: '/tmp/kodim01.png',
      kodim03: '/tmp/kodim03.png',
      kodim08: '/tmp/kodim08.png',
      kodim23: '/tmp/kodim23.png',
    },
    kodakCropPng: '/tmp/kodim23-127x129.png',
    largePng: '/tmp/big-mac-srgb8.png',
    largeName: 'big-mac',
  };

  for (const mode of ['quick', 'full']) {
    const plan = buildPlan(mode, fakeAssets);
    const sizeSet = new Set(plan.filter(r => r.width > 0).map(r => `${r.width}x${r.height}`));
    for (const req of ['1x1', '2x6', '64x48', '127x129', '130x130']) {
      assert.ok(sizeSet.has(req), `${mode} plan missing size ${req}`);
    }
    const synthSides = plan.filter(r => r.family !== 'photo' && r.family !== 'jpeg').flatMap(r => [r.width, r.height]);
    assert.ok(synthSides.every(s => s >= 1 && s <= 130), `${mode} synthetic sides stay within 1..130`);
    assert.ok(synthSides.some(s => s > 1 && s % 2 === 1 && !isPrime(s)), `${mode} includes odd composite side`);
    assert.ok(synthSides.some(s => isPrime(s)), `${mode} includes prime side`);

    for (const fam of FAMILIES) {
      assert.ok(plan.some(r => r.family === fam), `${mode} plan missing family ${fam}`);
    }
    for (const fmt of Object.keys(FORMAT_SPECS)) {
      assert.ok(plan.some(r => r.format === fmt), `${mode} plan missing format ${fmt}`);
    }
    for (let effort = 1; effort <= 10; effort++) {
      const atEffort = plan.filter(r => r.effort === effort);
      assert.ok(atEffort.length > 0, `${mode} plan missing effort ${effort}`);
      if (effort === 10) {
        assert.ok(atEffort.every(r => r.width > 0 && r.width <= 32 && r.height <= 32), 'effort 10 runs on small pictures only');
      }
    }
    for (const fid of ['q90', 'q98', 'exact']) {
      assert.ok(plan.some(r => r.fidelity === fid), `${mode} plan missing fidelity ${fid}`);
    }
    for (const h of [0, 3, 7]) {
      assert.ok(plan.some(r => r.helpers === h), `${mode} plan missing helpers=${h}`);
    }
    for (const entry of ['encode', 'rapier', 'upload', 'still', 'resumable', 'cli', 'format']) {
      assert.ok(plan.some(r => r.entry === entry), `${mode} plan missing entry ${entry}`);
    }
    const jpegRows = plan.filter(r => r.family === 'jpeg');
    assert.ok(jpegRows.every(r => r.fidelity === 'exact'), 'JPEG rows recompress at exact');
    assert.ok(jpegRows.some(r => r.subkind === 'baseline'), 'JPEG rows include baseline');
    assert.ok(jpegRows.some(r => r.subkind.includes('progressive')), 'JPEG rows include progressive');
    assert.ok(jpegRows.some(r => r.subkind.includes('420')), 'JPEG rows include 4:2:0');

    for (const label of ['kodim01', 'kodim03', 'kodim08', 'kodim23', 'big-mac']) {
      assert.ok(plan.some(r => r.family === 'photo' && r.sizeLabel === label), `${mode} plan missing photo ${label}`);
    }
  }
  assert.ok(buildPlan('full', fakeAssets).length > buildPlan('quick', fakeAssets).length);
});

test('synthetic PNG and JPEG generators produce valid codec inputs', async () => {
  for (const fmt of Object.keys(FORMAT_SPECS)) {
    const made = makeSyntheticSamples('gradients', 5, 7, fmt, 'unit');
    const png = encodePng(made);
    const parsed = await readPNG16(png);
    assert.equal(parsed.width, 5);
    assert.equal(parsed.height, 7);
    assert.equal(parsed.bitDepth, FORMAT_SPECS[fmt].depth);
  }

  for (const variant of ['baseline', 'baseline-gray', 'progressive', '420', '420-progressive']) {
    const jpg = encodeJpeg({width: 21, height: 17, variant, seed: 3});
    const recompressed = await jpegMod.recompress(jpg, {effort: 3});
    const restored = await jpegMod.restore(recompressed.bytes);
    assert.deepEqual(restored.bytes, jpg, `lossless JPEG round-trip failed for ${variant}`);
  }
  await jpegMod.close();
});

test('same tree against itself reports nothing and modified tree reports table and reproducer', async () => {
  const clean = await runComparison({
    mode: 'quick',
    base: V7_DIR,
    head: V7_DIR,
    jobs: 2,
    syntheticOnly: true,
    family: 'jpeg',
  });
  assert.equal(clean.errors.length, 0);
  assert.equal(clean.diffs.length, 0);
  assert.equal(clean.report, '');

  const scratch = mkdtempSync(join(tmpdir(), 'jxl-same-test-'));
  try {
    const altJxl = join(scratch, 'jxl');
    cpSync(resolve(V7_DIR, '..'), altJxl, {recursive: true});
    const settingsPath = join(altJxl, 'photo-v6-settings.mjs');
    const origSettings = readFileSync(settingsPath, 'utf8');
    const mutated = origSettings.replace(
      'dcScale: [1.675, 1.35, 1.675]',
      'dcScale: [2.5, 2.5, 2.5]'
    );
    assert.notEqual(mutated, origSettings);
    writeFileSync(settingsPath, mutated);

    const targetId = 'banded-noise/127x129/rgb8/encode/e8/q90/h0';
    const altV7 = join(altJxl, 'v7');
    const diffRun = await runComparison({
      mode: 'quick',
      base: altV7,
      head: V7_DIR,
      jobs: 1,
      syntheticOnly: true,
      only: targetId,
    });
    assert.equal(diffRun.errors.length, 0);
    assert.equal(diffRun.diffs.length, 1);
    assert.equal(diffRun.diffs[0].id, targetId);
    assert.match(diffRun.report, /\| Family\s+\| First differing input/);
    assert.match(diffRun.report, /Reproduce \(banded-noise\): node .* --only banded-noise\/127x129\/rgb8\/encode\/e8\/q90\/h0/);

    const cliSame = await execFileAsync(
      process.execPath,
      [TOOL, '--base', V7_DIR, '--head', V7_DIR, '--only', 'banded-noise/2x6/rgb8/encode/e8/exact/h0', '--synthetic-only'],
      {env: process.env}
    );
    assert.equal(cliSame.stdout, '');
    assert.equal(cliSame.stderr, '');
  } finally {
    rmSync(scratch, {recursive: true, force: true});
  }

  assert.equal(formatReport({diffs: [], errors: [], baseArg: 'a', headArg: 'b', toolDisplay: 'tool.mjs'}), '');
});
