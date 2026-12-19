// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {changedObservations} from './build-reuse.mjs';

test('staging re-reads a docs input beside repo/, and refuses any other path outside it', async () => {
  const top = await mkdtemp(join(tmpdir(), 'rapier-outside-input-')), root = join(top, 'repo');
  try {
    const bytes = Buffer.from('input bytes');
    await mkdir(join(top, 'docs'), {recursive: true});
    await mkdir(join(top, 'apps/other'), {recursive: true});
    await mkdir(root);
    await writeFile(join(top, 'docs/guide.md'), bytes);
    await writeFile(join(top, 'apps/other/file.js'), bytes);
    const observation = path => ({kind: 'file', path, encoding: null, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex')});
    assert.deepEqual(await changedObservations(root, [observation('../docs/guide.md')]), [], 'a recorded docs input reads as changed');
    assert.deepEqual(await changedObservations(root, [observation('../apps/other/file.js')]), ['../apps/other/file.js']);
    await writeFile(join(top, 'docs/guide.md'), 'other bytes');
    assert.deepEqual(await changedObservations(root, [observation('../docs/guide.md')]), ['../docs/guide.md'], 'a changed docs input reads as unchanged');
  } finally { await rm(top, {recursive: true, force: true}); }
});
