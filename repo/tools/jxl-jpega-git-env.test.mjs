// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {assertJpegaPinnedCheckout, readJpegaGitRef} from './jxl-jpega-git-clean.mjs';

function git(dir, ...args) {
  return execFileSync('git', args, {cwd: dir, timeout: 10000, encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']}).trim();
}

function withGitOverride(key, value, action) {
  const original = process.env[key];
  process.env[key] = value;
  try { action(); } finally {
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  }
}

test('a redirected GIT_WORK_TREE must not certify dirty encoder bytes under a clean HEAD', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'as278-git-env-'));
  const original = join(dir, 'original'), alternate = join(dir, 'alternate');
  try {
    const codec = join(original, 'repo/images/jxl');
    await mkdir(codec, {recursive: true});
    await mkdir(join(alternate, 'repo/images/jxl'), {recursive: true});
    await writeFile(join(codec, 'jfif.mjs'), 'export const x = 1;\n');
    await writeFile(join(alternate, 'repo/images/jxl/jfif.mjs'), 'export const x = 1;\n');
    git(original, 'init', '-q');
    git(original, 'add', 'repo/images/jxl/jfif.mjs');
    git(original, '-c', 'user.name=AS278', '-c', 'user.email=as278@example.invalid',
      'commit', '-q', '-m', 'fixture');
    const repo = join(original, 'repo'), pinned = git(original, 'rev-parse', 'HEAD');
    assertJpegaPinnedCheckout(repo, pinned);
    await writeFile(join(codec, 'jfif.mjs'), 'export const x = 2;\n');
    assert.throws(() => assertJpegaPinnedCheckout(repo, pinned), /Tracked checkout is dirty/);
    withGitOverride('GIT_WORK_TREE', alternate, () => {
      assert.equal(git(original, 'rev-parse', 'HEAD'), pinned);
      assert.equal(git(repo, 'status', '--porcelain=v1', '--untracked-files=no'), '');
      assert.throws(() => assertJpegaPinnedCheckout(repo, pinned), /Uncontrolled Git path override: GIT_WORK_TREE/);
      assert.throws(() => readJpegaGitRef(repo, 'HEAD'), /Uncontrolled Git path override: GIT_WORK_TREE/);
    });
  } finally { await rm(dir, {recursive: true, force: true}); }
});

test('alternate Git index or Git directory cannot supply canonical provenance', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'as278-git-env-ref-'));
  try {
    git(dir, 'init', '-q');
    await writeFile(join(dir, 'test.mjs'), 'export const x = 1;\n');
    git(dir, 'add', 'test.mjs');
    git(dir, '-c', 'user.name=AS278', '-c', 'user.email=as278@example.invalid',
      'commit', '-q', '-m', 'fixture');
    const pinned = git(dir, 'rev-parse', 'HEAD');
    for (const name of ['GIT_DIR', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) {
      withGitOverride(name, join(dir, 'uncontrolled'), () => {
        assert.throws(() => assertJpegaPinnedCheckout(dir, pinned), new RegExp('Uncontrolled Git path override: ' + name));
      });
    }
  } finally { await rm(dir, {recursive: true, force: true}); }
});
