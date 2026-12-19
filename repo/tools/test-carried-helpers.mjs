// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFileSync, spawnSync} from 'node:child_process';
import {VERSION} from '../version.mjs';
import {SKILLS, stageSkills, readStagedSkills, currentPluginTarget, checkInstalledPlugin, carriedHelperRewrites} from './plugin-package.mjs';
import {stripperFor} from './strip-comments.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const target = currentPluginTarget(repo);
const root = mkdtempSync(join(tmpdir(), 'rapier-carried-'));
const published = join(root, 'published'), carried = join(root, 'carried');
stageSkills(repo, published, target.endpoint, VERSION);
stageSkills(repo, carried, target.endpoint, VERSION, {helpers: 'carried'});
const read = (base, path) => readFileSync(join(base, 'skills', path), 'utf8');
test.after(() => rmSync(root, {recursive: true, force: true}));

test('the published form is the shared source; the carried form differs by its rewrites alone', () => {
  const rewrites = carriedHelperRewrites();
  const stripped = path => { const strip = stripperFor(path), text = readFileSync(join(repo, 'skills', path), 'utf8'); return strip ? strip(text) : text; };
  for (const skill of SKILLS) assert.equal(read(published, skill + '/SKILL.md'), stripped(skill + '/SKILL.md'));
  for (const path of [...SKILLS.map(skill => skill + '/SKILL.md'), 'embed-rapier/README.md']) {
    let expected = read(published, path);
    for (const [from, to] of rewrites[path] || []) { assert.equal(expected.split(from).length, 2, path + ': ' + from.split('\n')[0]); expected = expected.replace(from, () => to); }
    assert.equal(read(carried, path), expected, path);
  }
});

test('the carried form ships the helpers it names, and they load without npm', () => {
  for (const helper of ['rapier-html/cli.mjs', 'rapier-html/page.mjs', 'rapier-html/wrap.mjs', 'rapier-html/return-address.mjs', 'rapier-html/ledger/LICENSE',
    'embed-rapier/cli.mjs', 'embed-rapier/embed.mjs', 'embed-rapier/contract.mjs', 'rapier-markdown/references/repo/spec/md-source.mjs'])
    assert.ok(existsSync(join(carried, 'skills', helper)), helper);
  for (const helper of ['rapier-html/package.json', 'rapier-html/stage.mjs', 'rapier-html/package-files.mjs', 'rapier-html/page.d.mts'])
    assert.equal(existsSync(join(carried, 'skills', helper)), false, helper);
  assert.match(read(carried, 'rapier-html/SKILL.md'), /node cli\.mjs notes\.md --editor page\.html/);
  assert.match(read(carried, 'rapier-agent-door/SKILL.md'), /node cli\.mjs draft\.md --editor page\.html --return/);
  assert.doesNotMatch(read(carried, 'embed-rapier/SKILL.md'), /npx/);
  for (const name of ['rapier-html/cli.mjs', 'embed-rapier/cli.mjs'])
  { const run = spawnSync(process.execPath, [join(carried, 'skills', name), '--help'], {encoding: 'utf8', cwd: root}); assert.match(run.stdout + run.stderr, /^usage: /, name); }
  assert.equal(existsSync(join(published, 'skills/rapier-html/cli.mjs')), false);
});

test('a snapshot is read back in the form it was staged in, and an explicit other form refuses', () => {
  for (const out of [published, carried]) {
    for (const [file, text] of [['plugin.json', '{"name":"rapier","version":"' + VERSION + '","$schema":"https://agent-plugins.org/schemas/1.0.0/plugin.schema.json","description":"x","homepage":"https://rapier.website","repository":"https://github.com/jackskip22/rapier-plugins","license":"AGPL-3.0-only","author":{"name":"x"},"keywords":[]}'],
      ['mcp.json', '{"$schema":"https://agent-plugins.org/schemas/1.0.0/mcp.schema.json","mcpServers":{"rapier":{"type":"streamable-http","url":"' + target.endpoint + '"}}}'],
      ['mcp_config.json', '{"mcpServers":{"rapier":{"serverUrl":"' + target.endpoint + '"}}}']])
      execFileSync('sh', ['-c', 'cat > "$1"', 'sh', join(out, file)], {input: text});
    assert.deepEqual(checkInstalledPlugin(out, 'agent').problems, []);
    assert.equal(readStagedSkills(repo, out, target).snapshotId, JSON.parse(readFileSync(join(out, 'SKILLS.json'), 'utf8')).snapshotId);
  }
  assert.throws(() => readStagedSkills(repo, published, {...target, helpers: 'carried'}), /another source/);
  assert.throws(() => readStagedSkills(repo, carried, {...target, helpers: 'published'}), /another source/);
});
