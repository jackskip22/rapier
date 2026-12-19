// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {MODULE_CROSSING_SEEDED} from './jxl-property-mangle.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');

test('no teaching trace label is a crossing-seeded property name', () => {
  const text = readFileSync(join(repo, 'images/jxl/photo-whole-search.mjs'), 'utf8');
  const labels = [...text.matchAll(/\bdecision: '([^']+)'/g)].map(match => match[1]);
  assert.ok(labels.includes('lexer-start') && labels.includes('lexer-end'), 'the lexer turn is labelled');
  const seeded = new Set(MODULE_CROSSING_SEEDED);
  assert.deepEqual(labels.filter(label => seeded.has(label)), []);
});

test('a JXL_TEACH=1 package builds and keeps its teaching code', {timeout: 2400_000}, () => {
  const out = mkdtempSync(join(tmpdir(), 'jxl-teach-'));
  try {
    const run = spawnSync(process.execPath, ['tools/jxl7-build.mjs'], {cwd: repo, env: {...process.env, JXL_TEACH: '1', JXL7_OUT: out}, encoding: 'utf8', maxBuffer: 1 << 28});
    assert.equal(run.status, 0, (run.stderr || run.stdout).slice(-2000));
    assert.match(readFileSync(join(out, 'dist/rapier.mjs'), 'utf8'), /lexer-start/);
  } finally { rmSync(out, {recursive: true, force: true}); }
});
