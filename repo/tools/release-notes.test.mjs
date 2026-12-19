import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {notesFromMessage, notesMatch, notesShell, readNotes, releaseMessage, sectionNotes, writeNotes} from './release-notes.mjs';
import {releaseWorkflow} from './release-workflow.mjs';

const source = '# Changelog\n\n## 2.3.0 (2026-11-10)\n\n- New `merge` option.\n- Fixed: a crash on empty input.\n\n## 2.2.1 (2026-10-28)\n\n- Older.\n';
const notes = '## 2.3.0 (2026-11-10)\n\n- New `merge` option.\n- Fixed: a crash on empty input.\n';

test('a version\'s notes are its section with its heading, and a release commit carries them after its subject', () => {
  assert.equal(sectionNotes(source, '2.3.0', 'x'), notes);
  assert.throws(() => sectionNotes(source, '2.4.0', 'x'), /no "## 2\.4\.0" section/);
  assert.throws(() => sectionNotes(null, '2.3.0', 'x'), /no CHANGELOG\.md in the source/);
  const message = releaseMessage('rapier-diff 2.3.0', notes);
  assert.equal(message, 'rapier-diff 2.3.0\n\n' + notes.trimEnd());
  assert.equal(releaseMessage('Rapier 1.2.59', null), 'Rapier 1.2.59');
  assert.deepEqual(notesFromMessage(message), {version: '2.3.0', heading: '## 2.3.0 (2026-11-10)', body: '- New `merge` option.\n- Fixed: a crash on empty input.'});
  assert.equal(notesFromMessage(message, '2.2.1'), null);
  assert.equal(notesFromMessage('Update README.md'), null);
  assert.equal(notesMatch(sectionNotes(source, '2.3.0').replace(/^## [^\n]*\n/, ''), notesFromMessage(message).body), true);
});

test('the stage refuses a CHANGELOG.md in the tree and notes that break the shape or voice rules', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'release-notes-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const stage = join(dir, 'stage'); mkdirSync(stage);
  assert.equal(readNotes(stage), null);
  assert.equal(await writeNotes(stage, notes, 'rapier-diff 2.3.0'), notes);
  assert.equal(readFileSync(stage + '.notes.md', 'utf8'), notes);
  await assert.rejects(writeNotes(stage, notes.replace('- Fixed', 'Fixed'), 'x'), /only version headings/);
  const said = t.mock.method(console, 'log', () => {});
  const founder = notes.replace('crash', 'crash, as the founder asked');
  assert.equal(await writeNotes(stage, founder, 'x'), founder);
  assert.match(said.mock.calls.map(call => call.arguments.join(' ')).join('\n'), /NOTICE notes line \d+ \[founder\]/);
  const flourish = notes.replace('input.', 'input, byte for byte.');
  assert.equal(await writeNotes(stage, flourish, 'x'), flourish);
  assert.match(said.mock.calls.map(call => call.arguments.join(' ')).join('\n'), /NOTICE notes line \d+ \[byte flourish\]/);
  said.mock.restore();
  await assert.rejects(writeNotes(stage, notes.replace('input.', '__ZIP_KB__.'), 'x'), /unfilled placeholder/);
  writeFileSync(join(stage, 'CHANGELOG.md'), source);
  await assert.rejects(writeNotes(stage, notes, 'x'), /carries a CHANGELOG\.md/);
});

test('the workflows find the newest commit carrying the version\'s notes and write exactly its lines', t => {
  const dir = mkdtempSync(join(tmpdir(), 'release-notes-shell-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.hooksPath=/dev/null', ...args], {cwd: dir, encoding: 'utf8'}).trim();
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', releaseMessage('rapier-diff 2.2.1', '## 2.2.1 (2026-10-28)\n\n- Older.\n'));
  git('commit', '-q', '--allow-empty', '-m', releaseMessage('rapier-diff 2.3.0', notes));
  const release = git('rev-parse', 'HEAD');
  git('commit', '-q', '--allow-empty', '-m', 'README: a typo');
  const run = version => execFileSync('/bin/bash', ['-c', 'set -eu\nnotes_file=' + join(dir, 'n.md') + '\n' + notesShell() + '\necho "$release"'],
    {cwd: dir, encoding: 'utf8', env: {...process.env, SHA: git('rev-parse', 'HEAD'), version}, stdio: ['ignore', 'pipe', 'pipe']}).trim();
  assert.equal(run('2.3.0'), release);
  assert.equal(readFileSync(join(dir, 'n.md'), 'utf8').trim(), '- New `merge` option.\n- Fixed: a crash on empty input.');
  run('2.2.1');
  assert.equal(readFileSync(join(dir, 'n.md'), 'utf8').trim(), '- Older.');
  assert.throws(() => run('2.3.1'), /carries the 2\.3\.1 notes/);
  assert.match(releaseWorkflow(), /git log -1 --format=%B "\$release"/);
  assert.doesNotMatch(releaseWorkflow(), /CHANGELOG/);
});
