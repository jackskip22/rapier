import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync, cpSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url)), repo = resolve(here, '..'), djxl = process.env.JXL_DJXL;

test('with the ANS-copies fix reverted, --quick fails and names banded-noise', {skip: djxl ? false : 'JXL_DJXL is not set (the pinned djxl, docs/testing.md)', timeout: 600000}, () => {
  const scratch = mkdtempSync(join(tmpdir(), 'gate-revert-'));
  try {
    cpSync(join(repo, 'images/jxl'), join(scratch, 'jxl'), {recursive: true, filter: source => !/images\/jxl\/(public|test)(\/|$)/.test(source)});
    for (const [file, after, before] of [
      ['capture-modular-stream.mjs', 'const room = Math.min(copy ? bndMinSym : Infinity, retry ? 256 : Infinity);', 'const room = retry ? 256 : Infinity;'],
      ['capture-kernels.mjs', 'offset, copy ? Math.min(copy.minSymbol, 256) : 256, lengthConfig,', 'offset, 256, lengthConfig,']]) {
      const path = join(scratch, 'jxl', file), text = readFileSync(path, 'utf8');
      assert.equal(text.split(after).length, 2, `${file} no longer holds the fix's line: ${after}`);
      writeFileSync(path, text.replace(after, before));
    }
    const run = spawnSync(process.execPath, [join(here, 'jxl-decoder-gate.mjs'), '--quick', '--source', join(scratch, 'jxl/v7'), '--out', join(scratch, 'failures')], {env: {...process.env, JXL_DJXL: djxl}, encoding: 'utf8'});
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stdout, /banded-noise/);
  } finally { rmSync(scratch, {recursive: true, force: true}); }
});
