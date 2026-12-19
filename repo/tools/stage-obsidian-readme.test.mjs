// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FOLDER, PICTURES, POINTER, rootReadme} from './stage-obsidian-plugin.mjs';

const source = readFileSync(new URL('../jxl-obsidian/README.md', import.meta.url), 'utf8');

test('the line after the plug-in is one line pointing to Rapier, and names no repository', () => {
  assert.doesNotMatch(POINTER, /\n/);
  assert.match(POINTER, /\[Rapier\]\(https:\/\/rapier\.website\)/);
  assert.doesNotMatch(POINTER, /repositor|rapier-plugins|agent plugins/i);
});

test('the root README is the plug-in README, then the line', () => {
  const made = rootReadme(source);
  assert.ok(made.endsWith('\n---\n\n' + POINTER + '\n'));
  for (const picture of PICTURES) assert.ok(made.includes('](' + FOLDER + '/' + picture + ')'), picture);
  assert.ok(made.includes('[' + FOLDER + '/LICENSE](' + FOLDER + '/LICENSE)'));
});

test('lines after the plug-in README\'s license line stay in the root README', () => {
  const extra = 'Convert pictures online at [rapier.website/jxl](https://rapier.website/jxl).\n';
  const base = source.includes('AGPL-3.0-only.\n\n') ? source : source.replace(/AGPL-3\.0-only\.\n[\s\S]*$/, 'AGPL-3.0-only.\n');
  const made = rootReadme(base.replace(/AGPL-3\.0-only\.\n[\s\S]*$/, 'AGPL-3.0-only.\n\n' + extra));
  assert.ok(made.includes('AGPL-3.0-only: [' + FOLDER + '/LICENSE](' + FOLDER + '/LICENSE).\n\n' + extra + '\n---\n\n' + POINTER + '\n'));
});

test('both stages carry the shared modules and point every import at them', async () => {
  const {mkdtemp, readFile, rm} = await import('node:fs/promises');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  const {SHARED, stageJxlObsidian} = await import('./stage-jxl-obsidian-repo.mjs');
  const {obsidianEntries} = await import('./stage-obsidian-plugin.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'obsidian-stage-'));
  try {
    const staged = await stageJxlObsidian(join(dir, 'tree'), {allowOlderCodec: true, allowMissingPictures: true});
    const plugin = await obsidianEntries({allowOlderCodec: true, allowMissingPictures: true, codec: null});
    for (const [path] of SHARED) {
      assert.ok(staged.files.some(file => file.path === path), 'obsidian-jpeg-xl stage carries ' + path);
      assert.ok(plugin.entries.some(entry => entry.path === FOLDER + '/' + path), 'rapier-plugins stage carries ' + path);
    }
    const read = path => readFile(join(dir, 'tree', path), 'utf8');
    const text = path => plugin.entries.find(entry => entry.path === FOLDER + '/' + path).bytes.toString('utf8');
    for (const [name, body] of [['obsidian-jpeg-xl', path => read(path)], ['rapier-plugins', async path => text(path)]]) {
      for (const path of ['src/main.ts', 'build.mjs', 'test/client-lifecycle.test.mjs'])
        assert.doesNotMatch(await body(path), /\.\.\/\.\.\/(family|jxl|apps)\//, name + ' ' + path + ' reaches above the repository');
      assert.match(await body('src/main.ts'), /from '\.\.\/family\/video-trim\.mjs'/, name);
    }
  } finally { await rm(dir, {recursive: true, force: true}); }
});
