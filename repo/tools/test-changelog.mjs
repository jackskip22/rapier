#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {changelogSection, changelogShapeHits, requireChangelogSection} from './changelog.mjs';
import {publicVoiceHits} from './public-voice.mjs';
import {releaseWorkflow} from './release-workflow.mjs';
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const good = '# Changelog\n\n## 1.0.1 (2026-10-02)\n\n- Fixed a thing.\n\n## 1.0.0 (2026-10-01)\n\n- First.\n';
assert.deepEqual(changelogShapeHits(good), []);
assert.equal(changelogSection(good, '1.0.1'), '- Fixed a thing.');
assert.equal(changelogSection(good, '1.0.0'), '- First.');
assert.equal(changelogSection(good, '1.0.2'), null);
assert.throws(() => requireChangelogSection(good, 'x', '1.0.2'), /no "## 1\.0\.2" section/);
assert.throws(() => requireChangelogSection(undefined, 'x', '1.0.0'), /no CHANGELOG\.md/);
const bad = text => changelogShapeHits(text).map(hit => hit.match);
assert.ok(bad(good.replace(' (2026-10-02)', '')).some(m => /headings read/.test(m)));
assert.ok(bad('# Changelog\n\n## 1.0.0 (2026-10-01)\n\n- a\n\n## 1.0.1 (2026-10-02)\n\n- b\n').includes('newest first'));
assert.ok(bad(good + '\n## 1.0.0 (2026-10-01)\n\n- again\n').includes('a version appears once'));
assert.ok(bad('# Changelog\n\n## 1.0.0 (2026-10-01)\n').some(m => /at least one bullet/.test(m)));
assert.deepEqual(bad('# Changelog\n\n## 1.0.0 (2026-10-01)\n\n**Full Changelog**: https://github.com/jackskip22/rapier/compare/v0.9.0...v1.0.0\n'), []);
assert.ok(bad(good.replace('- Fixed a thing.', 'Fixed a thing.')).some(m => /only version headings/.test(m)));
assert.deepEqual(changelogShapeHits(good.replace('Fixed a thing.', 'x'.repeat(400))), []);
assert.deepEqual(changelogShapeHits(good.replace('- First.', Array.from({length: 20}, (_, i) => '- b' + i).join('\n'))), []);
const how = good.replace('- Fixed a thing.\n', '- Fixed a thing.\n\n### Details\n\n- ' + 'y'.repeat(230) + '\n');
assert.deepEqual(changelogShapeHits(how), []);
assert.ok(bad(how.replace('### Details', '### Details\n\n- a\n\n### Details')).includes('one Details part a version'));
assert.ok(bad(how.replace('- Fixed a thing.\n\n', '')).includes('the Details part follows what changed'));
assert.ok(bad(good.replace('- Fixed a thing.\n', '- Fixed a thing.\n\n### Details\n')).includes('a Details part needs at least one bullet'));
assert.ok(bad(good.replace('- Fixed a thing.', '### Notes')).some(m => /only version headings/.test(m)));
const temporary = mkdtempSync(join(tmpdir(), 'rapier-changelog-'));
try {
	writeFileSync(join(temporary, 'CHANGELOG.md'), good.replace('Fixed a thing.', 'Fixed, as the founder asked.'));
	assert.deepEqual(publicVoiceHits(temporary).map(hit => hit.kind), ['founder']);
	writeFileSync(join(temporary, 'CHANGELOG.md'), good.replace(' (2026-10-02)', ''));
	assert.deepEqual(publicVoiceHits(temporary).map(hit => hit.kind), ['changelog']);
	writeFileSync(join(temporary, 'CHANGELOG.md'), good);
	assert.deepEqual(publicVoiceHits(temporary), []);
} finally { rmSync(temporary, {recursive: true, force: true}); }
const version = file => JSON.parse(readFileSync(join(repo, file), 'utf8')).version;
for (const [file, label, current] of [['packages/rapier-diff/CHANGELOG.md', 'rapier-diff', version('packages/rapier-diff/package.json')],
		['packages/rapier-tracer/CHANGELOG.md', 'rapier-tracer', version('packages/rapier-tracer/package.json')],
		['jxl-vscode/CHANGELOG.md', 'jxl-vscode', version('jxl-vscode/package.json')],
		['vscode/CHANGELOG.md', 'rapier-vscode', version('vscode/package.json')],
		['math/CHANGELOG.md', 'rapier-math', JSON.parse(readFileSync(join(repo, 'shell/math-resources.json'), 'utf8')).version],
		...(existsSync(join(repo, 'CHANGELOG.md')) ? [['CHANGELOG.md', 'rapier', /VERSION = '([^']+)'/.exec(readFileSync(join(repo, 'version.mjs'), 'utf8'))[1]]] : [])]) {
	const text = readFileSync(join(repo, file), 'utf8');
	assert.deepEqual(changelogShapeHits(text), [], file);
	if (file === 'CHANGELOG.md') {
		const newest = /^## (\d+\.\d+\.\d+) /m.exec(text)[1], order = (a, b) => a.split('.').reduce((n, part, i) => n || part - b.split('.')[i], 0);
		assert.ok(order(newest, current) >= 0, 'the root changelog is at least at version.mjs');
	} else requireChangelogSection(text, label, current);
}
const workflow = releaseWorkflow();
try {
	const parsed = JSON.parse(execFileSync('python3', ['-I', '-c', 'import json,sys,yaml; print(json.dumps(yaml.safe_load(sys.stdin.read())))'], {input: workflow, encoding: 'utf8'}));
	assert.deepEqual(Object.keys(parsed.true || parsed.on), ['workflow_run', 'workflow_dispatch']);
	assert.equal(parsed.jobs.release.steps.length, 2);
} catch (error) { if (!/No module named/.test(String(error.stderr))) throw error; }
console.log(JSON.stringify({pass: true, checks: ['shape rules', 'section lookup and refusal', 'voice rules on CHANGELOG.md', 'source changelogs', 'release workflow']}));
