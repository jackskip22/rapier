// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {assertJpegaCleanCheckout} from './jxl-jpega-git-clean.mjs';

function git(dir, ...args) {
  return execFileSync('git', args, {cwd:dir, encoding:'utf8', timeout:10000,
    stdio:['ignore','pipe','pipe']}).trim();
}

for (const flag of ['--assume-unchanged', '--skip-worktree']) {
  test('hidden tracked codec change with ' + flag + ' must refuse same-root attribution', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'as278-index-flag-'));
    try {
      const repo = join(dir, 'repo');
      await mkdir(join(repo, 'images/jxl'), {recursive:true});
      git(dir, 'init', '-q');
      const file = join(repo, 'images/jxl/jfif.mjs');
      await writeFile(file, 'export const packed = 1;\n');
      git(dir, 'add', 'repo/images/jxl/jfif.mjs');
      git(dir, '-c', 'user.name=AS278', '-c', 'user.email=as278@example.invalid',
        'commit', '-q', '-m', 'fixture');
      const pinned = git(dir, 'rev-parse', 'HEAD');
      assert.doesNotThrow(() => assertJpegaCleanCheckout(repo));
      git(dir, 'update-index', flag, 'repo/images/jxl/jfif.mjs');
      await writeFile(file, 'export const packed = 2;\n');
      assert.equal(git(dir, 'rev-parse', 'HEAD'), pinned);
      assert.equal(git(dir, 'status', '--porcelain=v1', '--untracked-files=no'), '',
        'old tracked clean check cannot see flag-hidden working bytes');
      assert.throws(() => assertJpegaCleanCheckout(repo),
        /Hidden Git index flag.*images\/jxl\/jfif\.mjs/s);
    } finally { await rm(dir, {recursive:true, force:true}); }
  });
}
