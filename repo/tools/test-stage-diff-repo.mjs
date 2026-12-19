#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {FILES, PUBLISH_FILES, stageDiff} from './stage-diff-repo.mjs';
const source = resolve(dirname(fileURLToPath(import.meta.url)), '../packages/rapier-diff');
const temporary = await mkdtemp(join(tmpdir(), 'rapier-diff-stage-test-'));
try {
  const sibling = join(temporary, 'sibling-repo');
  await mkdir(join(sibling, '.git'), {recursive: true});
  await writeFile(join(sibling, '.git', 'keep'), 'repository marker');
  await assert.rejects(stageDiff(sibling), /absent or an empty directory/);
  assert.equal(await readFile(join(sibling, '.git', 'keep'), 'utf8'), 'repository marker');
  assert.deepEqual(await readdir(sibling), ['.git']);

  const uploads = join(temporary, 'uploads');
  await mkdir(uploads); await writeFile(join(uploads, 'owner.txt'), 'owner content');
  await assert.rejects(stageDiff(uploads), /absent or an empty directory/);
  assert.equal(await readFile(join(uploads, 'owner.txt'), 'utf8'), 'owner content');
  assert.deepEqual(await readdir(uploads), ['owner.txt']);
  await assert.rejects(stageDiff(join(uploads, 'owner.txt')), /absent or an empty directory/);

  for (const path of [source, dirname(source), join(source, 'output')])
    await assert.rejects(stageDiff(path), /overlaps its source/);
  const linked = join(temporary, 'linked'); await symlink(uploads, linked);
  await assert.rejects(stageDiff(linked), /symlink/);
  assert.equal(await readFile(join(uploads, 'owner.txt'), 'utf8'), 'owner content');

  const fresh = join(temporary, 'fresh');
  const first = await stageDiff(fresh);
  assert.equal(first.checked.pass, true); assert.deepEqual(first.files.map(row => row.path), [...FILES, 'index.html', 'assets/compare-390-light.png', 'assets/compare-390-dark.png', '.github/workflows/release.yml', ...PUBLISH_FILES]);
  const version = JSON.parse(await readFile(join(source, 'package.json'), 'utf8')).version;
  assert.match(await readFile(fresh + '.notes.md', 'utf8'), new RegExp('^## ' + version.replaceAll('.', '\\.') + ' \\(\\d{4}-\\d{2}-\\d{2}\\)\\n\\n\\*\\*Full Changelog\\*\\*: https://github\\.com/jackskip22/rapier-diff/compare/v[\\d.]+\\.\\.\\.v' + version.replaceAll('.', '\\.') + '\\n\\n- '), 'the notes are this version\'s section');
  assert.equal(first.files.some(row => row.path === 'CHANGELOG.md'), false, 'no CHANGELOG.md is staged');
  assert.deepEqual(await readFile(join(fresh, 'index.html')), await readFile(join(fresh, 'demo.html')), 'the Pages site opens the demo');
  for (const file of ['index.d.mts', 'lines.d.mts']) assert.match(await readFile(join(fresh, file), 'utf8'), /^\/\*\* /m, file + ' keeps its API docs');
  const before = await Promise.all(FILES.map(path => readFile(join(fresh, path))));
  await assert.rejects(stageDiff(fresh), /absent or an empty directory/);
  assert.deepEqual(await Promise.all(FILES.map(path => readFile(join(fresh, path)))), before);
  const empty = join(temporary, 'empty'); await mkdir(empty);
  assert.deepEqual((await stageDiff(empty)).files, first.files);
  console.log(JSON.stringify({pass: true, checks: ['sibling repository preserved', 'unknown upload preserved',
    'file destination refused', 'source/ancestor/descendant refused', 'symlink target preserved',
    'fresh and empty stages pass, with the notes beside the stage and the release workflow', 'existing stage refused without mutation']}));
} finally { await rm(temporary, {recursive: true, force: true}); }
