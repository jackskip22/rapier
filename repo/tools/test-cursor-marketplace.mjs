// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync, statSync} from 'node:fs';
import {join, dirname, relative} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {stageAgentPlugins, checkInstalledPlugin, logoSpecProblem, CURSOR_LISTING, CURSOR_FIELDS_LEFT_OUT, cursorRule, SKILLS, CURSOR_SUBMISSION, cursorSubmissionProblems} from './plugin-package.mjs';
import {checkExamples} from './check-agent-examples.mjs';
import {runCursorValidator} from './check-cursor-marketplace.mjs';
import {VERSION} from '../version.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = mkdtempSync(join(tmpdir(), 'rapier-cursor-market-'));
const stage = (...args) => execFileSync(process.execPath, [join(repo, 'tools/stage-plugin.mjs'), ...args], {cwd: repo, stdio: 'pipe'});
stage(join(out, 'claude'), '--full', '--current-endpoint=' + CURSOR_SUBMISSION.endpoint, '--current-package-version=' + VERSION);
stage(join(out, 'openai'), '--openai');
stageAgentPlugins(repo, join(out, 'portable'), join(out, 'claude'));
const cursor = join(out, 'portable/cursor');
const manifest = () => JSON.parse(readFileSync(join(cursor, '.cursor-plugin/plugin.json'), 'utf8'));
const walk = dir => readdirSync(dir).flatMap(name => statSync(join(dir, name)).isDirectory() ? walk(join(dir, name)) : [join(dir, name)]);
const tree = root => Object.fromEntries(walk(join(root, 'skills')).map(file => [relative(root, file), readFileSync(file, 'utf8')]));
test.after(() => rmSync(out, {recursive: true, force: true}));

test('every staged host package passes its installed check', () => {
  for (const [root, host] of [[join(out, 'portable'), 'agent'], [cursor, 'cursor'], [join(out, 'claude'), 'claude'], [join(out, 'openai'), 'openai']])
    assert.deepEqual(checkInstalledPlugin(root, host).problems, [], host);
});

test('Cursor listing fields match the marketplace reference and the server release', () => {
  const plugin = manifest();
  assert.equal(plugin.name, 'rapier');
  assert.equal(plugin.version, VERSION, 'the canonical package names the server source release');
  assert.equal(plugin.displayName, 'Rapier - Markdown Editor & Art');
  assert.equal(plugin.category, 'productivity');
  assert.equal(plugin.publisher, 'Jack Skipworth');
  assert.equal(plugin.logo, 'assets/logo.png');
  assert.equal(logoSpecProblem(readFileSync(join(cursor, plugin.logo))), null);
  const market = JSON.parse(readFileSync(join(out, 'portable/.cursor-plugin/marketplace.json'), 'utf8'));
  assert.equal(market.plugins[0].name, plugin.name);
  assert.equal(market.plugins[0].source, './cursor');
  assert.ok(readFileSync(join(cursor, 'CHANGELOG.md'), 'utf8').includes('## ' + VERSION));
});

test('the installed check refuses listing regressions', () => {
  const original = readFileSync(join(cursor, '.cursor-plugin/plugin.json'), 'utf8');
  const readme = readFileSync(join(cursor, 'README.md'), 'utf8');
  try {
    for (const [change, expected] of [
      [p => ({...p, category: 'painting'}), /category/],
      [p => { const {publisher, ...rest} = p; return rest; }, /publisher/],
      [p => ({...p, logo: '../icon.png'}), /logo|relative/],
      [p => ({...p, version: '1.2.0+skills.abc'}), /X\.Y\.Z|manifest identity/],
      [p => ({...p, description: 'Rapier.'}), /description/],
    ]) {
      writeFileSync(join(cursor, '.cursor-plugin/plugin.json'), JSON.stringify(change(JSON.parse(original))));
      assert.match(checkInstalledPlugin(cursor, 'cursor').problems.join('; '), expected);
    }
    writeFileSync(join(cursor, '.cursor-plugin/plugin.json'), original);
    writeFileSync(join(cursor, 'README.md'), readme.replace('## Privacy, terms and support', '## Small print'));
    assert.match(checkInstalledPlugin(cursor, 'cursor').problems.join('; '), /Privacy, terms and support/);
  } finally {
    writeFileSync(join(cursor, '.cursor-plugin/plugin.json'), original); writeFileSync(join(cursor, 'README.md'), readme);
  }
});

test('logo spec accepts square PNG/SVG and refuses the rest', () => {
  const png = (w, h) => { const b = Buffer.alloc(33); Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(b); b.write('IHDR', 12, 'latin1'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; };
  assert.equal(logoSpecProblem(png(512, 512)), null);
  assert.match(logoSpecProblem(png(512, 256)), /square/);
  assert.match(logoSpecProblem(png(64, 64)), /256/);
  assert.equal(logoSpecProblem(Buffer.from('<svg viewBox="0 0 24 24"></svg>')), null);
  assert.match(logoSpecProblem(Buffer.from('<svg viewBox="0 0 24 12"></svg>')), /square/);
  assert.match(logoSpecProblem(Buffer.from('<svg viewBox="0 0 2 2" onload="x()"></svg>')), /static/);
  assert.match(logoSpecProblem(Buffer.from('GIF89a')), /PNG or SVG/);
  assert.equal(logoSpecProblem(readFileSync(join(repo, CURSOR_LISTING.logoSource))), null);
});

test('current hosts carry byte-identical skills while the review package stays separate', () => {
  const claude = tree(join(out, 'claude'));
  for (const root of [join(out, 'portable'), cursor]) assert.deepEqual(tree(root), claude, root);
  const ids = [join(out, 'claude'), join(out, 'portable'), cursor].map(root => JSON.parse(readFileSync(join(root, 'SKILLS.json'), 'utf8')).snapshotId);
  assert.equal(new Set(ids).size, 1);
  assert.notEqual(JSON.parse(readFileSync(join(out, 'openai/SKILLS.json'), 'utf8')).snapshotId, ids[0]);
  assert.equal(Object.keys(claude).filter(path => path.endsWith('/SKILL.md')).length, SKILLS.length);
});

test('every host package teaches the same simplest workflow', () => {
  const skill = readFileSync(join(cursor, 'skills/rapier-agent-door/SKILL.md'), 'utf8');
  const surfaces = {skill, rule: cursorRule(), cursorReadme: readFileSync(join(cursor, 'README.md'), 'utf8')};
  for (const [name, text] of Object.entries(surfaces)) {
    assert.match(text, /target:\s*"pair"/, name + ' teaches pairing');
    if (name !== 'cursorReadme') {
      assert.match(text, /filename/, name);
      assert.match(text, /note:"new",\s*title/, name + ' scopes title to a new Note');
      assert.match(text, /to:"sync"/, name + ' teaches current sync');
      assert.match(text, /guide:"(draw|water)"/, name + ' teaches guide reads');
      assert.match(text, /WebGPU/, name);
    }
    assert.doesNotMatch(text, /open\s*\{[^}]*\bsync\b/, name + ' has no legacy open sync');
  }
  for (const journey of ['Document', 'Note', 'Diagram or drawing', 'Painting', 'Pairing']) assert.match(skill, new RegExp('^- ' + journey + '(:| \\()', 'm'), journey);
  for (const root of [join(out, 'claude'), join(out, 'openai')]) {
    const readme = readFileSync(join(root, 'README.md'), 'utf8');
    assert.doesNotMatch(readme, /open\s*\{[^}]*\bsync\b/);
    assert.match(readme, /WebGPU/);
  }
  const problems = checkExamples([join(cursor, 'rules/rapier.mdc'), join(cursor, 'README.md'), join(cursor, 'skills/rapier-agent-door/SKILL.md')]).problems;
  assert.deepEqual(problems, []);
});

test('Cursor validate-plugins.mjs accepts the staged marketplace', {skip: !process.env.CURSOR_PLUGINS_REF && 'CURSOR_PLUGINS_REF not set'}, () => {
  const result = runCursorValidator(join(out, 'portable'), process.env.CURSOR_PLUGINS_REF);
  assert.equal(result.status, 0, result.output);
});

test('every field of Cursor\'s plugin schema is filled or left out for a reason', {skip: !process.env.CURSOR_PLUGINS_REF && 'CURSOR_PLUGINS_REF not set'}, () => {
  const schema = JSON.parse(readFileSync(join(process.env.CURSOR_PLUGINS_REF, 'schemas/plugin.schema.json'), 'utf8'));
  const filled = Object.keys(manifest());
  for (const field of Object.keys(schema.properties))
    assert.ok(filled.includes(field) !== Object.hasOwn(CURSOR_FIELDS_LEFT_OUT, field), field + ': fill it or give the reason it is left out');
});

test('the owner\'s submission sheet pastes what the package says', () => {
  const sheet = readFileSync(join(repo, '../handover/submission/CURSOR-SUBMISSION.md'), 'utf8');
  const paste = field => new RegExp('^\\| ' + field + ' \\| `([^`]*)` \\|$', 'm').exec(sheet)?.[1];
  const plugin = manifest();
  for (const [field, value] of Object.entries({'Organization handle': plugin.name, 'Contact email': plugin.author.email,
    Description: plugin.description, 'GitHub repository': plugin.repository, 'Website URL': new URL(plugin.homepage).origin}))
    assert.equal(paste(field), value, field);
  assert.equal(paste('Organization name').toLowerCase(), plugin.name, 'Organization name');
});

test('the submission stage names the split Door current route; canonical /mcp is refused', () => {
  const door = mkdtempSync(join(tmpdir(), 'rapier-cursor-door-'));
  try {
    stage(join(door, 'claude'), '--full', '--current-endpoint=' + CURSOR_SUBMISSION.endpoint, '--current-package-version=' + VERSION);
    stageAgentPlugins(repo, join(door, 'portable'), join(door, 'claude'));
    assert.deepEqual(cursorSubmissionProblems(join(door, 'portable/cursor')), []);
    assert.deepEqual(checkInstalledPlugin(join(door, 'portable/cursor'), 'cursor').problems, []);
    assert.ok(readFileSync(join(door, 'portable/cursor/README.md'), 'utf8').includes(CURSOR_SUBMISSION.endpoint));
    const configPath = join(cursor, 'mcp.json'), original = readFileSync(configPath, 'utf8');
    try {
      const config = JSON.parse(original); config.mcpServers.rapier.url = 'https://mcp.rapier.website/mcp';
      writeFileSync(configPath, JSON.stringify(config));
      assert.match(cursorSubmissionProblems(cursor).join('; '), /door\/mcp/);
    } finally { writeFileSync(configPath, original); }
  } finally { rmSync(door, {recursive: true, force: true}); }
});
