import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {JXL_HISTORY_BASELINE, JXL_HISTORY_REWRITES, jxlChangelogFindings, jxlPublishedWords, jxlReleaseNotes, jxlReleaseVersion, jxlReleaseWorkflow, jxlWorkflowFindings} from './changelog.mjs';

const fixture = readFileSync(new URL('./fixtures/' + JXL_HISTORY_BASELINE.fixture, import.meta.url), 'utf8');
const published = JSON.parse(fixture);
const source = readFileSync(new URL('../images/jxl/v7/CHANGELOG.md', import.meta.url), 'utf8');
const workflow = readFileSync(new URL('../images/jxl/v7/github/publish.yml', import.meta.url), 'utf8');
const sha256 = text => createHash('sha256').update(text).digest('hex');
const publishedVersions = Object.keys(JXL_HISTORY_BASELINE.notes);
const last = publishedVersions.at(-1);
const [major, minor, patch] = last.split('.').map(Number);
const nextVersion = `${major}.${minor}.${patch + 1}`;
const history = source.split(/(?=^## )/m).filter(part => !/^## /.test(part) || publishedVersions.includes(part.slice(3).split(' ')[0])).join('');
const next = history.replace('# Changelog\n\n', '# Changelog\n\n## ' + nextVersion + ' (__RELEASE_DATE__)\n\n- Effort 7 is __ZIP_KB__ kB.\n\n');
const v = version => version.replaceAll('.', '\\.');

test('the published history is the notes each Release was created with, pinned by hash', () => {
  assert.equal(sha256(fixture), JXL_HISTORY_BASELINE.fixtureSha256);
  assert.equal(publishedVersions[0], JXL_HISTORY_BASELINE.firstVersion);
  assert.deepEqual(publishedVersions, [...publishedVersions].sort((a, b) => a.localeCompare(b, 'en', {numeric: true})));
  assert.equal(JXL_HISTORY_BASELINE.ref, 'v' + last);
  for (const [version, hash] of Object.entries(JXL_HISTORY_BASELINE.notes)) assert.equal(sha256(published[version]), hash, version);
  assert.deepEqual(jxlChangelogFindings(history, last), []);
  assert.equal(jxlPublishedWords('8.3.0', published['8.3.0']), true);
  assert.equal(sha256(source.slice(source.indexOf('## 8.3.0'), source.indexOf('## 8.2.0')).replace(/^## [^\n]*\n/, '').trim()), JXL_HISTORY_REWRITES['8.3.0']);
  assert.equal(jxlPublishedWords('8.2.0', published['8.2.0'] + '\n'), true);
  assert.equal(jxlPublishedWords('8.2.0', published['8.2.0'].replace('24 of 47', '47 of 47')), false);
});

test('the source changelog refuses changed, missing, repeated, pre-8 or unpublished history', () => {
  for (const version of Object.keys(JXL_HISTORY_BASELINE.notes)) {
    const start = next.indexOf('## ' + version + ' '), end = next.indexOf('\n## ', start + 1);
    const missing = next.slice(0, start) + (end < 0 ? '' : next.slice(end + 1));
    assert.match(jxlChangelogFindings(missing, nextVersion).join('\n'), new RegExp('no nonempty "## ' + v(version) + '"'), version);
  }
  assert.match(jxlChangelogFindings(next.replace('24 of 47', '47 of 47'), nextVersion).join('\n'), /8\.2\.0 differs from its published GitHub Release notes/);
  assert.match(jxlChangelogFindings(next + '\n## 7.1.0 (2026-10-28)\n\n- Old.\n', nextVersion).join('\n'), /pre-8\.0\.0 section 7\.1\.0/);
  assert.match(jxlChangelogFindings(next + '\n## 8.0.0 (2026-10-31)\n\n- Changed.\n', nextVersion).join('\n'), /repeats section 8\.0\.0/);
  assert.match(jxlChangelogFindings(next.replace('## ' + nextVersion, '## 8.99.0'), nextVersion).join('\n'), /unrecognized 8\.x section 8\.99\.0/);
  assert.match(jxlChangelogFindings(next, '7.1.0').join('\n'), /at or above 8\.0\.0/);
});

test('the release notes are only this version\'s section, after the history passes', () => {
  assert.equal(jxlReleaseNotes(next, nextVersion, fixture), '## ' + nextVersion + ' (__RELEASE_DATE__)\n\n- Effort 7 is __ZIP_KB__ kB.\n');
  assert.throws(() => jxlReleaseNotes(next, last, fixture), /not-yet-published/);
  assert.throws(() => jxlReleaseNotes(next, nextVersion, fixture.replace('24 of 47', '47 of 47')), /pinned SHA-256/);
  assert.throws(() => jxlReleaseNotes(history, nextVersion, fixture), new RegExp('no nonempty "## ' + v(nextVersion) + '"'));
  assert.throws(() => jxlReleaseNotes(next.replace('Kept on V8', 'Kept on V9'), nextVersion, fixture), /8\.3\.0 differs/);
});

test('the workflow reads no CHANGELOG.md, and tags and releases once after the notes', () => {
  assert.deepEqual(jxlWorkflowFindings(workflow), []);
  assert.equal(jxlReleaseWorkflow(workflow), workflow);
  assert.match(jxlWorkflowFindings(workflow + '# CHANGELOG.md\n').join('\n'), /must not read a CHANGELOG/);
  assert.match(jxlWorkflowFindings(workflow + '          gh release create v8.9.0\n').join('\n'), /once/);
  assert.throws(() => jxlReleaseWorkflow('name: publish\n'), /from the release commit/);
  assert.equal(jxlReleaseVersion('8.0.0-beta.1'), false);
});

test('the workflow tags the release commit and releases it with the notes its message carries', t => {
  const dir = mkdtempSync(join(tmpdir(), 'jxl-workflow-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.hooksPath=/dev/null', ...args], {cwd, encoding: 'utf8'}).trim();
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(dir, 'origin.git')]);
  git(dir, 'clone', '-q', join(dir, 'origin.git'), 'work');
  const work = join(dir, 'work'), bin = join(dir, 'bin');
  execFileSync('mkdir', ['-p', bin]);
  writeFileSync(join(work, 'package.json'), JSON.stringify({name: 'rapier-jxl', version: '8.3.2'}));
  git(work, 'add', '.');
  const notes = '## 8.3.2 (2026-11-10)\n\n- Effort 7 is 41.2 kB.\n- Fixed: a thing.';
  git(work, 'commit', '-qm', 'Rapier JXL 8.3.2', '-m', notes);
  const release = git(work, 'rev-parse', 'HEAD');
  writeFileSync(join(work, 'README.md'), 'Edited on GitHub.\n');
  git(work, 'add', '.'); git(work, 'commit', '-qm', 'Update README.md');
  git(work, 'push', '-q', 'origin', 'main');
  writeFileSync(join(bin, 'npm'), '#!/bin/sh\necho 8.3.2\n'); chmodSync(join(bin, 'npm'), 0o755);
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\n[ "$2" = view ] && exit 1\nprintf "%s\\n" "$@" > "$GH_RECORD"\n'); chmodSync(join(bin, 'gh'), 0o755);
  const step = workflow.slice(workflow.indexOf('- name: tag v<version>'));
  const block = step.slice(step.indexOf('run: |') + 7).split('\n');
  const end = block.findIndex(line => line.trim() && !line.startsWith(' '.repeat(10)));
  const script = block.slice(0, end < 0 ? block.length : end).map(line => line.slice(10)).join('\n');
  const env = {...process.env, PATH: bin + ':' + process.env.PATH, SHA: git(work, 'rev-parse', 'HEAD'), RUNNER_TEMP: dir,
    GITHUB_STEP_SUMMARY: join(dir, 'summary'), GH_RECORD: join(dir, 'gh.txt')};
  execFileSync('/bin/bash', ['-c', script], {cwd: work, env, stdio: 'pipe'});
  assert.equal(git(work, 'ls-remote', 'origin', 'refs/tags/v8.3.2').split('\t')[0], release, 'the tag names the release commit, not the later edit');
  assert.equal(readFileSync(join(dir, 'notes.md'), 'utf8').trim(), '- Effort 7 is 41.2 kB.\n- Fixed: a thing.');
  assert.match(readFileSync(join(dir, 'gh.txt'), 'utf8'), /^release\ncreate\nv8\.3\.2\n--verify-tag\n--title\n8\.3\.2\n--notes-file\n/);
  writeFileSync(join(work, 'package.json'), JSON.stringify({name: 'rapier-jxl', version: '8.3.3'}));
  git(work, 'commit', '-qam', 'Rapier JXL 8.3.3');
  assert.throws(() => execFileSync('/bin/bash', ['-c', script], {cwd: work, env: {...env, SHA: git(work, 'rev-parse', 'HEAD')}, stdio: 'pipe'}), /carries the 8\.3\.3 notes/);
});

test('a version may open with its compare link, ending at that version', async () => {
  const {changelogShapeHits} = await import('./changelog.mjs');
  const link = '**Full Changelog**: https://github.com/jackskip22/rapier-jxl/compare/v8.3.1...v8.3.2';
  const text = body => '# Changelog\n\n## 8.3.2 (2026-11-09)\n\n' + body + '\n';
  assert.deepEqual(changelogShapeHits(text(link + '\n- New.')), []);
  assert.match(changelogShapeHits(text('- New.\n' + link)).map(h => h.match).join('\n'), /comes first/);
  assert.match(changelogShapeHits(text(link.replace('v8.3.2', 'v8.3.3') + '\n- New.')).map(h => h.match).join('\n'), /ends at this version/);
  assert.match(changelogShapeHits(text(link.replace('https://', 'http://') + '\n- New.')).map(h => h.match).join('\n'), /only version headings/);
});
