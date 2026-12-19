// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {assertJpegaCleanCheckout} from './jxl-jpega-git-clean.mjs';

function git(dir, ...args) {
  return execFileSync('git', args, {cwd: dir, timeout: 10000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
}

test('same HEAD with changed tracked JPEG source refuses attribution', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'as278-git-clean-'));
  try {
    git(dir, 'init', '-q');
    const file = join(dir, 'jfif.mjs');
    await writeFile(file, 'export const version = 1;\n');
    git(dir, 'add', 'jfif.mjs');
    git(dir, '-c', 'user.name=AS278', '-c', 'user.email=as278@example.invalid', 'commit', '-q', '-m', 'fixture');
    const head = git(dir, 'rev-parse', 'HEAD');
    assert.doesNotThrow(() => assertJpegaCleanCheckout(dir));
    await writeFile(file, 'export const version = 2;\n');
    assert.equal(git(dir, 'rev-parse', 'HEAD'), head, 'failing-first: SHA-only check misses dirty file');
    assert.throws(() => assertJpegaCleanCheckout(dir), /Tracked checkout is dirty.*HEAD does not identify build inputs/s);
    git(dir, 'add', 'jfif.mjs');
    assert.throws(() => assertJpegaCleanCheckout(dir), /Tracked checkout is dirty/);
    git(dir, 'reset', '--hard', '-q', 'HEAD');
    await writeFile(join(dir, 'measurement-return.json'), '{}\n');
    assert.doesNotThrow(() => assertJpegaCleanCheckout(dir), 'untracked measurement receipt does not alter tracked build inputs');
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('non-git checkout refuses instead of reporting canonical measurements', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'as278-no-git-'));
  try { assert.throws(() => assertJpegaCleanCheckout(dir), /Cannot verify the tracked checkout is clean/); }
  finally { await rm(dir, {recursive: true, force: true}); }
});

test('an untracked imported codec module refuses pinned-build attribution', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'as278-untracked-codec-'));
  try {
    const repo = join(dir, 'repo');
    await mkdir(join(repo, 'images/jxl'), {recursive:true});
    git(dir, 'init', '-q');
    await writeFile(join(repo, 'images/jxl/jfif.mjs'),
      'import {value} from "./untracked-helper.mjs"; export {value};\n');
    git(dir, 'add', 'repo/images/jxl/jfif.mjs');
    git(dir, '-c', 'user.name=AS278', '-c', 'user.email=as278@example.invalid',
      'commit', '-q', '-m', 'fixture');
    const head = git(dir, 'rev-parse', 'HEAD');
    await writeFile(join(repo, 'images/jxl/untracked-helper.mjs'), 'export const value = 7;\n');
    assert.equal(git(dir, 'rev-parse', 'HEAD'), head);
    assert.throws(() => assertJpegaCleanCheckout(repo), /Untracked build source.*untracked-helper\.mjs/s);
  } finally { await rm(dir, {recursive:true, force:true}); }
});

test('an ignored untracked source imported by a tracked codec entry refuses attribution', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'as278-ignored-codec-'));
  try {
    const repo = join(dir, 'repo');
    await mkdir(join(repo, 'images/jxl'), {recursive:true});
    git(dir, 'init', '-q');
    await writeFile(join(dir, '.gitignore'), 'repo/images/jxl/ignored-helper.mjs\n');
    await writeFile(join(repo, 'images/jxl/jfif.mjs'),
      'import {value} from "./ignored-helper.mjs"; export {value};\n');
    git(dir, 'add', '.gitignore', 'repo/images/jxl/jfif.mjs');
    git(dir, '-c', 'user.name=AS278', '-c', 'user.email=as278@example.invalid',
      'commit', '-q', '-m', 'fixture');
    const head = git(dir, 'rev-parse', 'HEAD');
    await writeFile(join(repo, 'images/jxl/ignored-helper.mjs'), 'export const value = 9;\n');
    assert.equal(git(dir, 'rev-parse', 'HEAD'), head);
    assert.equal(git(repo, 'ls-files', '--others', '--exclude-standard', '--', 'images/jxl'), '',
      'ignored source escapes the old untracked check');
    assert.throws(() => assertJpegaCleanCheckout(repo), /Untracked build source.*ignored-helper\.mjs/s);
  } finally { await rm(dir, {recursive:true, force:true}); }
});
