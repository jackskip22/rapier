// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as gitTools from './jxl-jpega-git-clean.mjs';

function git(dir, ...args) {
  return execFileSync('git', args, {cwd:dir, encoding:'utf8', timeout:10000,
    stdio:['ignore','pipe','pipe']}).trim();
}

test('measurement provenance reads Git HEAD and exact tracked source blob, not an undefined function', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'as278-git-ref-'));
  try {
    git(dir, 'init', '-q');
    await writeFile(join(dir,'jfif.mjs'), 'export const pinned = true;\n');
    git(dir,'add','jfif.mjs');
    git(dir,'-c','user.name=AS278','-c','user.email=as278@example.invalid', 'commit','-q','-m','fixture');
    assert.equal(typeof gitTools.readJpegaGitRef, 'function', 'runner needs a defined provenance reader');
    assert.equal(gitTools.readJpegaGitRef(dir, 'HEAD'), git(dir, 'rev-parse','HEAD'));
    assert.equal(gitTools.readJpegaGitRef(dir,'HEAD:jfif.mjs'), git(dir,'rev-parse','HEAD:jfif.mjs'));
    assert.throws(() => gitTools.readJpegaGitRef(dir,'HEAD:absent.mjs'), /Cannot read Git ref/);
  } finally { await rm(dir, {recursive:true,force:true}); }
});
