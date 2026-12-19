#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {lstat, mkdir, readFile, readdir, realpath, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {dirname, join, resolve, basename} from 'node:path';
import {fileURLToPath} from 'node:url';
import {checkPublicTree} from './public-package-boundary.mjs';
import {checkPublicVoice} from './public-voice.mjs';
import {sectionNotes, writeNotes} from './release-notes.mjs';
import {RELEASE_WORKFLOW_PATH, releaseWorkflow} from './release-workflow.mjs';
import {stripperFor} from './strip-comments.mjs';
import {stripOwn, kindOf} from './own-comments.mjs';
import {withPrivateFiles} from './public-trim.mjs';
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..'), source = join(repo, 'packages/rapier-diff');
export const FILES = Object.freeze(['package.json', 'LICENSE', 'README.md', 'CONTRIBUTING.md', 'bin/cli.mjs', 'skills/rapier-diff/SKILL.md', 'demo.html', 'index.mjs', 'diff.mjs', 'structure.mjs',
  'tokens.mjs', 'matching.mjs', 'walk.mjs', 'moves.mjs', 'concerns.mjs', 'merge.mjs', 'lines.mjs', 'html.mjs',
  'review.mjs', 'patch.mjs', 'restore.mjs', 'summary.mjs', 'markdown.mjs', 'js.mjs',
  ...['index', 'merge', 'lines', 'html', 'review', 'patch', 'restore', 'summary', 'markdown', 'js'].map(name => name + '.d.mts')]);
export const PUBLISH_FILES = Object.freeze(['.github/publish.mjs', '.github/workflows/publish.yml', '.github/workflows/bootstrap.yml']);
export const PRIVATE_FILES = Object.freeze(['test/check.mjs', 'test/laws.mjs', 'BENCHMARK.md', 'bench/corpus.json', 'bench/run.mjs', 'bench/size.mjs', 'bench/tiers.mjs']);
async function physical(path) {
  try { return await realpath(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return join(await physical(dirname(path)), basename(path)); }
}
export async function stageDiff(destination) {
  const target = await lstat(resolve(destination)).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (target?.isSymbolicLink()) throw new Error('refused: Diff output is a symlink');
  const out = await physical(resolve(destination)), owner = await realpath(source);
  if (out === owner || out.startsWith(owner + '/') || owner.startsWith(out + '/')) throw new Error('refused: Diff output overlaps its source');
  if (target && (!target.isDirectory() || (await readdir(out)).length)) throw new Error('refused: Diff output must be absent or an empty directory');
  const entries = await Promise.all(FILES.map(async path => {
    const bytes = await readFile(join(source, path)), strip = stripperFor(path);
    return {path, bytes: strip ? Buffer.from(strip(bytes.toString('utf8'))) : bytes};
  }));
  const readme = entries.find(entry => entry.path === 'README.md'), sizes = new Map(entries.map(entry => [entry.path, entry.bytes.length]));
  readme.bytes = Buffer.from(readme.bytes.toString('utf8').replace(/^\| `([\w-]+\.mjs)` \| [\d,]+ \|/gm, (row, name) => {
    if (!sizes.has(name)) throw new Error('refused: the Diff README names ' + name + ', which is not published');
    return '| `' + name + '` | ' + sizes.get(name).toLocaleString('en-US') + ' |';
  }));
  entries.push({path: 'index.html', bytes: entries.find(entry => entry.path === 'demo.html').bytes});
  for (const theme of ['light', 'dark']) entries.push({path: 'assets/compare-390-' + theme + '.png', bytes: await readFile(join(repo, 'tools/cursor-pictures/compare-390-' + theme + '.png'))});
  const pkg = JSON.parse(entries.find(entry => entry.path === 'package.json').bytes);
  if (pkg.name !== 'rapier-diff' || pkg.license !== 'MIT' || pkg.private || pkg.scripts || Object.keys(pkg.dependencies || {}).length)
    throw new Error('refused: Diff must remain an independent MIT package without dependencies or lifecycle scripts');
  const notes = sectionNotes(await readFile(join(source, 'CHANGELOG.md'), 'utf8').catch(() => null), pkg.version, 'rapier-diff');
  entries.push({path: RELEASE_WORKFLOW_PATH, bytes: Buffer.from(releaseWorkflow())});
  for (const path of PUBLISH_FILES) entries.push({path, bytes: await readFile(join(source, path))});
  for (const entry of entries) if (kindOf(entry.path)) entry.bytes = Buffer.from(stripOwn(entry.path, entry.bytes.toString('utf8')));
  const staged = new Set(entries.map(entry => entry.path));
  for (const named of [...Object.values(pkg.bin || {}), ...(pkg.files || []).filter(file => !file.includes('*'))].map(file => file.replace(/^\.\//, '')))
    if (!staged.has(named) && ![...staged].some(path => path.startsWith(named + '/'))) throw new Error('refused: rapier-diff names ' + named + ' but the stage lacks it');
  for (const file of Object.values(pkg.exports).flatMap(target => typeof target === 'string' ? [target] : Object.values(target))) if (!FILES.includes(file.replace(/^\.\//, ''))) throw new Error('refused: missing Diff export ' + file);
  for (const entry of entries) { await mkdir(dirname(join(out, entry.path)), {recursive: true}); await writeFile(join(out, entry.path), entry.bytes, {flag: 'wx'}); }
  checkPublicTree(out); checkPublicVoice(out);
  await writeNotes(out, notes, 'rapier-diff ' + pkg.version);
  const privateFiles = await Promise.all(PRIVATE_FILES.map(async path => [path, await readFile(join(source, path))]));
  const {checked, laws} = await withPrivateFiles(out, privateFiles, dir => {
    const run = check => JSON.parse(execFileSync(process.execPath, [check], {cwd: dir, encoding: 'utf8'}));
    return {checked: run('test/check.mjs'), laws: run('test/laws.mjs')};
  });
  return {name: pkg.name, version: pkg.version, checked, laws, notes: out + '.notes.md', files: entries.map(entry => ({path: entry.path,
    bytes: entry.bytes.length, sha256: createHash('sha256').update(entry.bytes).digest('hex')}))};
}
if (process.argv[1] && await realpath(process.argv[1]).catch(() => null) === fileURLToPath(import.meta.url))
  console.log(JSON.stringify(await stageDiff(process.argv[2] || join(repo, 'dist/diff-repo')), null, 2));
