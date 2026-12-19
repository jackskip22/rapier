// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {VERSION} from '../version.mjs';
import {directoryProblems, checkInstalledPlugin, checkDirectoryPlugin, directoryWordProblems} from './plugin-package.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const packageVersion = VERSION.replace(/\d+$/, patch => String(Number(patch) + 1));

test('the staged Claude plug-in has only allowed types, and each broken rule is named', () => {
  const out = mkdtempSync(join(tmpdir(), 'rapier-directory-'));
  try {
    execFileSync(process.execPath, [join(repo, 'tools/stage-plugin.mjs'), out, '--current-endpoint=https://mcp.rapier.website/door/mcp', '--current-package-version=' + packageVersion], {stdio: 'pipe'});
    assert.deepEqual(directoryProblems(out), []);
    assert.deepEqual(checkInstalledPlugin(out, 'claude').problems, []);
    const listed = execFileSync('find', [out, '-type', 'f'], {encoding: 'utf8'}).trim().split('\n').map(path => path.slice(out.length + 1)).sort();
    assert.deepEqual(listed, ['.claude-plugin/marketplace.json', '.claude-plugin/plugin.json', '.mcp.json', 'LICENSE', 'README.md', 'icon-512.png',
      'skills/embed-rapier/SKILL.md', 'skills/rapier-agent-door/SKILL.md', 'skills/rapier-html/SKILL.md', 'skills/rapier-markdown/SKILL.md']);
    const plugin = JSON.parse(readFileSync(join(out, '.claude-plugin/plugin.json'), 'utf8'));
    assert.equal(plugin.skills.length, 4);
    const broken = (path, text) => { mkdirSync(join(out, path, '..'), {recursive: true}); writeFileSync(join(out, path), text); const problems = directoryProblems(out); rmSync(join(out, path)); return problems.join(); };
    assert.match(broken('skills/rapier-html/cli.mjs', 'export {};\n'), /refuses this file: skills\/rapier-html\/cli\.mjs/);
    assert.match(broken('skills/rapier-markdown/style.css', 'a{}'), /refuses this file: .*style\.css/);
    assert.match(broken('skills/rapier-html/package.json', '{}'), /refuses this file: .*package\.json/);
    assert.match(broken('.npmrc', 'x'), /refuses this file: \.npmrc/);
    assert.match(broken('skills/rapier-html/notes.md', '#!/bin/sh\n'), /starting with #!/);
    const skill = join(out, 'skills/rapier-html/SKILL.md'), text = readFileSync(skill, 'utf8');
    for (const word of ['an API key', 'a sandbox_token_missing', 'the Authorization header', 'process.env.HOME', 'MY_API_KEY']) {
      writeFileSync(skill, text + '\nUse ' + word + ' here.\n');
      assert.match(checkInstalledPlugin(out, 'claude').problems.join(), /reads ".+" as a credential: skills\/rapier-html\/SKILL\.md/, word);
    }
    writeFileSync(skill, text);
    writeFileSync(join(out, '.claude-plugin/plugin.json'), JSON.stringify({...plugin, skills: plugin.skills.slice(1)}));
    assert.match(directoryProblems(out).join(), /does not list the skill folder \.\/skills\/embed-rapier/);
  } finally { rmSync(out, {recursive: true, force: true}); }
});

test('the directory build is three skills, the files the directory needs and none of the words its review holds on', () => {
  const out = mkdtempSync(join(tmpdir(), 'rapier-directory-build-'));
  try {
    execFileSync(process.execPath, [join(repo, 'tools/stage-plugin.mjs'), out, '--directory', '--current-endpoint=https://mcp.rapier.website/door/mcp', '--current-package-version=' + packageVersion], {stdio: 'pipe'});
    assert.deepEqual(checkDirectoryPlugin(out).problems, []);
    const listed = execFileSync('find', [out, '-type', 'f'], {encoding: 'utf8'}).trim().split('\n').map(path => path.slice(out.length + 1)).sort();
    assert.deepEqual(listed, ['.claude-plugin/plugin.json', '.mcp.json', 'LICENSE', 'README.md', 'icon-512.png',
      'skills/rapier-agent-door/SKILL.md', 'skills/rapier-html/SKILL.md', 'skills/rapier-markdown/SKILL.md']);
    const plugin = JSON.parse(readFileSync(join(out, '.claude-plugin/plugin.json'), 'utf8'));
    assert.deepEqual(plugin.skills, ['./skills/rapier-agent-door', './skills/rapier-html', './skills/rapier-markdown']);
    assert.ok(plugin.icon && plugin.privacyPolicyUrl);
    assert.equal(plugin.version, packageVersion, 'the portal counts only the plain number: no text after +');
    const skill = join(out, 'skills/rapier-html/SKILL.md'), text = readFileSync(skill, 'utf8');
    for (const word of ['an API key', 'a bearer header', 'OAuth', 'an authenticated API', 'your login', 'a secret']) {
      writeFileSync(skill, text + '\nUse ' + word + ' here.\n');
      assert.match(directoryWordProblems(out).join(), /rapier-html\/SKILL\.md/, word);
    }
  } finally { rmSync(out, {recursive: true, force: true}); }
});
