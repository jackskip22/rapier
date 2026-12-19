// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {assertJpegaPinnedCheckout} from './jxl-jpega-git-clean.mjs';

function git(dir,...args) {
  return execFileSync('git',args,{cwd:dir,encoding:'utf8',timeout:10000,stdio:['ignore','pipe','pipe']}).trim();
}

test('clean checkout at another commit refuses same-root JPEG A/B measurements', async () => {
  const dir=await mkdtemp(join(tmpdir(),'as278-root-drift-'));
  try {
    git(dir,'init','-q');
    await writeFile(join(dir,'jfif.mjs'),'export const version=1;\n');
    git(dir,'add','jfif.mjs');
    git(dir,'-c','user.name=AS278','-c','user.email=as278@example.invalid','commit','-q','-m','root-A');
    const pinned=git(dir,'rev-parse','HEAD');
    assertJpegaPinnedCheckout(dir,pinned);
    await writeFile(join(dir,'jfif.mjs'),'export const version=2;\n');
    git(dir,'add','jfif.mjs');
    git(dir,'-c','user.name=AS278','-c','user.email=as278@example.invalid','commit','-q','-m','root-B');
    assert.notEqual(git(dir,'rev-parse','HEAD'),pinned);
    assert.throws(() => assertJpegaPinnedCheckout(dir,pinned), /root drift/);
    git(dir,'checkout','-q',pinned);
    assertJpegaPinnedCheckout(dir,pinned);
  } finally { await rm(dir,{recursive:true,force:true}); }
});
