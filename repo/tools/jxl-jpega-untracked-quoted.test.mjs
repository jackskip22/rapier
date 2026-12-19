// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {assertJpegaCleanCheckout} from './jxl-jpega-git-clean.mjs';

function git(dir, ...args) {
  return execFileSync('git', args, {cwd: dir, encoding:'utf8', timeout:10000,
    stdio:['ignore','pipe','pipe']}).trim();
}

for (const [label, name] of [
  ['tab', 'untracked\thelper.mjs'],
  ['non-ASCII', 'caf\u00e9-helper.mjs'],
]) {
  test('quoted Git path (' + label + ') cannot hide imported untracked codec source', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'as278-quoted-source-'));
    try {
      const repo = join(dir, 'repo');
      await mkdir(join(repo, 'images/jxl'), {recursive:true});
      git(dir, 'init', '-q');
      await writeFile(join(repo, 'images/jxl/jfif.mjs'),
        'import {value} from ' + JSON.stringify('./' + name) + '; export {value};\n');
      git(dir, 'add', 'repo/images/jxl/jfif.mjs');
      git(dir, '-c', 'user.name=AS278', '-c', 'user.email=as278@example.invalid',
        'commit', '-q', '-m', 'fixture');
      const head = git(dir, 'rev-parse', 'HEAD');
      await writeFile(join(repo, 'images/jxl', name), 'export const value = 11;\n');
      const quoted = git(repo, 'ls-files', '--others', '--', 'images/jxl');
      assert.ok(quoted.startsWith('"'), 'fixture must exercise Git C-style pathname quoting');
      assert.equal(git(dir, 'rev-parse', 'HEAD'), head, 'untracked import changes working inputs but not commit');
      assert.throws(() => assertJpegaCleanCheckout(repo),
        /Untracked build source makes HEAD insufficient to identify build inputs/);
    } finally {
      await rm(dir, {recursive:true, force:true});
    }
  });
}
