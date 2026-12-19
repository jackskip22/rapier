#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {chmod, cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {publicationFiles} from './publication-files.mjs';
import {jxlVersion} from './jxl-version.mjs';
import {JXL_HISTORY_BASELINE, changelogSection, jxlPublishedWords, jxlReleaseWorkflow} from './changelog.mjs';
import {notesFindings, notesPath, readNotes, sectionNotes} from './release-notes.mjs';
import {runNewExportProbes} from './jxl-new-export-proof.mjs';
import {partitionPackageFiles} from './jxl-package-files.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const VERSION = jxlVersion(repo);
export async function jxlReadme(cache = null) {
  const {sourceDigest} = await import('./jxl-vendor.mjs'), inputs = createHash('sha256').update(sourceDigest().digest);
  for (const path of ['images/jxl/v7/README.md', 'images/jxl/v7/uploads.json', 'images/jxl/v7/comparison.json', 'images/jxl/v7/size-figures.json', 'images/jxl/public/encoder-sizes.json'])
    inputs.update('\0' + path + '\0').update(await readFile(join(repo, path)).catch(() => Buffer.alloc(0)));
  const kept = cache && join(cache, 'readme-' + VERSION + '-' + inputs.digest('hex') + '.md');
  const held = kept && await readFile(kept, 'utf8').catch(() => null);
  if (held) return {readme: held, built: false};
  const scratch = await mkdtemp(join(tmpdir(), 'rapier-jxl-readme-'));
  try {
    const env = {...process.env, JXL7_OUT: scratch}; delete env.JXL_TEACH;
    execFileSync(process.execPath, [join(repo, 'tools/jxl7-build.mjs')], {stdio: ['ignore', 2, 2], env});
    const readme = await readFile(join(scratch, 'README.md'), 'utf8');
    if (kept) { await mkdir(cache, {recursive: true}); await writeFile(kept, readme); }
    return {readme, built: true};
  } finally { await rm(scratch, {recursive: true, force: true}); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes('--readme-only')) {
  const out = process.argv.slice(2).find(arg => !arg.startsWith('--'));
  if (!out) { console.error('usage: node tools/stage-jxl-repo.mjs <output-directory> --readme-only'); process.exit(2); }
  const {readme, built} = await jxlReadme(process.env.RAPIER_JXL_PROOF_CACHE ? resolve(process.env.RAPIER_JXL_PROOF_CACHE) : null);
  await mkdir(resolve(out), {recursive: true}); await writeFile(join(resolve(out), 'README.md'), readme);
  console.log('rapier-jxl ' + VERSION + ' README: ' + (built ? 'built' : 'kept from the last build of these inputs'));
  process.exit(0);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes('--list-files')) {
  console.log(JSON.stringify(await publicationFiles('jxl', repo))); process.exit(0);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes('--seven')) {
  const printManifest = console.log.bind(console);
  console.log = (...args) => console.error(...args);
  const warnings = new Set(), warn = message => warnings.add(String(message));
  process.once('exit', code => {
    if (!warnings.size || code === 0 && process.env.RAPIER_RELEASE_WARNINGS === 'collect') return;
    console.error('\nRelease warnings:');
    for (const message of warnings) console.error('- ' + message);
  });
  const PUBLISH_NODE = 'v22.23.4';
  if (process.version !== PUBLISH_NODE) warn('rapier-jxl: staged on Node ' + process.version + '; size figures can differ from Node ' + PUBLISH_NODE + '.');
  const out = resolve(process.argv[process.argv.indexOf('--seven') + 1] || join(repo, 'dist/jxl7'));
  const env = {...process.env, JXL7_OUT: out}; delete env.JXL_TEACH;
  execFileSync(process.execPath, [join(repo, 'tools/jxl7-build.mjs')], {stdio: ['ignore', 2, 2], env});
  const hash = bytes => createHash('sha256').update(bytes).digest('hex'), records = {};
  const recordsFolder = out + '.records';
  await rm(recordsFolder, {recursive: true, force: true}); await mkdir(recordsFolder, {recursive: true});
  for (const name of ['sizes.json', 'metafile.json']) {
    try { records[name] = hash(await readFile(join(out, name))); await rename(join(out, name), join(recordsFolder, name)); }
    catch (error) {
      if (name === 'metafile.json') throw error;
      warn('rapier-jxl: size record unavailable: ' + error.message);
    }
  }
  const {PLAIN_NAME, REAL_NAME, SOURCE_NAME, renamed} = await import('./jxl-names.mjs');
  if (PLAIN_NAME) {
    const {files: named, changed} = await renamed(out, REAL_NAME);
    for (const [path, text] of Object.entries(named)) if (text !== null) await writeFile(join(out, path), text);
    console.error(REAL_NAME + ': ' + changed.map(({path, uses}) => path + ' ' + uses).join(', '));
  }
  try { execFileSync(process.execPath, [join(repo, 'tools/jxl-docs.mjs'), '--check', '--build', out], {stdio: ['ignore', 'pipe', 'pipe']}); }
  catch (error) { warn('rapier-jxl: reference pages failed in-memory render check: ' + String(error.stderr || error.message).trim().slice(-1600)); }
  let sizes = null;
  try { sizes = JSON.parse(await readFile(join(recordsFolder, 'sizes.json'), 'utf8')); }
  catch (error) { warn('rapier-jxl: size figures could not be read: ' + error.message); }
  const uploadsMeasured = sizes?.readme?.UPLOADS_MEASURED === true;
  const stagedReadme = await readFile(join(out, 'README.md'), 'utf8');
  const readmeNote = text => warn('rapier-jxl: README: ' + text);
  if (/\bpending\b/i.test(stagedReadme)) readmeNote('it says something is pending.');
  if (!uploadsMeasured && /^## Uploads$/m.test(stagedReadme)) readmeNote('the Uploads figures have no current measurement.');
  if (sizes?.readme?.COMPARISON_MEASURED === false || stagedReadme.includes('…'))
    readmeNote('comparison figures have not been measured on this head.');
  const {GPU_FROM} = await import(new URL('../images/jxl/gpu-gate.mjs', import.meta.url).href);
  const {GPU_EFFORT} = await import(new URL('../images/jxl/v7/webgpu.mjs', import.meta.url).href);
  if (/WebGPU/.test(stagedReadme) && !Object.hasOwn(GPU_FROM, String(GPU_EFFORT)))
    readmeNote(`WebGPU at effort ${GPU_EFFORT} has no entry in gpu-gate.mjs.`);
  const version = JSON.parse(await readFile(join(out, 'package.json'), 'utf8')).version;
  const packageName = JSON.parse(await readFile(join(out, 'package.json'), 'utf8')).name;
  if (packageName !== (PLAIN_NAME ? REAL_NAME : SOURCE_NAME)) throw new Error('rapier-jxl: staged package has the wrong name: ' + packageName);
  if (existsSync(join(out, 'CHANGELOG.md'))) throw new Error('rapier-jxl ' + version + ': the package carries a CHANGELOG.md. Notes ship only in the GitHub Release.');
  let notes = readNotes(out);
  if (notes === null && Object.hasOwn(JXL_HISTORY_BASELINE.notes, version)) {
    const source = await readFile(join(repo, 'images/jxl/v7/CHANGELOG.md'), 'utf8');
    if (!jxlPublishedWords(version, changelogSection(source, version)))
      throw new Error('rapier-jxl ' + version + ': the source section differs from its published notes.');
    notes = sectionNotes(source, version, 'rapier-jxl');
    await writeFile(notesPath(out), notes);
  }
  if (notes === null) throw new Error('rapier-jxl ' + version + ': no release notes (' + notesPath(out) + '): repo/images/jxl/v7/CHANGELOG.md needs a "## ' + version + '" section.');
  if (!notes.startsWith('## ' + version + ' (')) throw new Error('rapier-jxl ' + version + ': the release notes name another version.');
  const notesFindingsAll = await notesFindings(notes);
  const noteContentFault = finding => /\[(?!byte flourish\])/.test(finding) ||
    /unfilled placeholder|headings read|a version appears once|newest first|the compare link ends at this version/.test(finding);
  for (const finding of notesFindingsAll.filter(finding => !noteContentFault(finding))) warn('rapier-jxl: ' + finding);
  const notesFaults = notesFindingsAll.filter(noteContentFault);
  if (notesFaults.length) throw new Error('rapier-jxl ' + version + ': ' + notesFaults.join('\n'));
  await mkdir(join(out, '.github/workflows'), {recursive: true});
  await writeFile(join(out, '.github/workflows/publish.yml'), jxlReleaseWorkflow(await readFile(join(repo, 'images/jxl/v7/github/publish.yml'), 'utf8')));
  await cp(join(repo, 'images/jxl/CONTRIBUTING.md'), join(out, '.github/CONTRIBUTING.md'));
  await cp(join(repo, 'images/jxl/v7/jobs'), join(out, 'jobs'), {recursive: true});
  await cp(join(repo, 'images/jxl/photos'), join(out, 'photos'), {recursive: true});
  const jobs = await (await import('./jxl-jobs-refresh.mjs')).refreshJobs(out, false, join(out, 'jobs'));
  if (jobs.stale.length) warn('rapier-jxl ' + version + ': stale jobs/ pins regenerated in the staged copy (' + jobs.stale.join(', ') + ').');
  if (PLAIN_NAME) {
    const {nameUses} = await import('./jxl-names.mjs'), rules = nameUses(SOURCE_NAME, REAL_NAME);
    const walk = async dir => { for (const entry of await readdir(dir, {withFileTypes: true})) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { await walk(path); continue; }
      if (!/\.(?:md|mjs|html|json|toml)$/.test(entry.name)) continue;
      const text = await readFile(path, 'utf8');
      let next = text; for (const [pattern, replacement] of rules) next = next.replace(pattern, replacement);
      if (next !== text) await writeFile(path, next);
    } };
    await walk(join(out, 'jobs'));
  }
  const {stageExtension, extensionFindings} = await import('../jxl-vscode/stage.mjs');
  await stageExtension(out, join(out, 'integrations/vscode'), {published: join(process.env.RAPIER_JXL_CLONE || '/home/user/rapier-jxl', 'integrations/vscode')});
  const extensionFaults = extensionFindings(out);
  if (extensionFaults.length) throw new Error('rapier-jxl ' + version + ': ' + extensionFaults.join('\n'));
  await mkdir(join(out, '.github/ISSUE_TEMPLATE'), {recursive: true});
  await cp(join(repo, 'images/jxl/v7/github/job-result.yml'), join(out, '.github/ISSUE_TEMPLATE/job-result.yml'));
  const {stripOwnTree} = await import('./own-comments.mjs');
  stripOwnTree(out, {skip: path => /^(dist|integrations\/vscode\/dist)\//.test(path)});
  for (const entry of await readdir(out, {recursive: true, withFileTypes: true}))
    await chmod(join(entry.parentPath ?? entry.path, entry.name), entry.isDirectory() ? 0o755 : 0o644);
  await chmod(out, 0o755);
  const files = [];
  const walk = async folder => { for (const entry of (await readdir(folder, {withFileTypes: true})).sort((a, b) => a.name < b.name ? -1 : 1)) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) await walk(path);
    else { const bytes = await readFile(path); files.push({path: path.slice(out.length + 1), bytes: bytes.length, sha256: hash(bytes)}); }
  } };
  await walk(out);
  const refusals = await (await import('./jxl7-bundler-check.mjs')).bundlerRefusals(out, files.map(file => file.path),
    JSON.parse(await readFile(join(recordsFolder, 'metafile.json'), 'utf8')));
  if (refusals.length) throw new Error('rapier-jxl 7.0 does not build in browser bundlers:\n' + refusals.join('\n'));
  const offline = JSON.parse(execFileSync(process.execPath, [join(repo, 'tools/jxl-offline-check.mjs'), '--all', out], {encoding: 'utf8', stdio: ['ignore', 'pipe', 2]}).trim().split('\n').pop());
  const stale = files.filter(({path}) => /^dist\/(worker-runtime|run-codec|parallel-worker)\.mjs$|^dist\/chunk-/.test(path));
  if (stale.length) throw new Error('rapier-jxl ' + version + ': an unshipped file is staged: ' + stale.map(file => file.path).join(', '));
  const packageManifest = JSON.parse(await readFile(join(out, 'package.json'), 'utf8')), {exports: named} = packageManifest;
  const targets = value => typeof value === 'string' ? [value] : value === null ? [] : Object.values(value).flatMap(targets);
  for (const [entry, value] of Object.entries(named)) for (const target of targets(value))
    if (!files.some(file => './' + file.path === target)) throw new Error('rapier-jxl ' + version + ': ' + entry + ' names ' + target + ', which is not staged.');
  const newModuleProbes = await runNewExportProbes({out, imageRoot: join(repo, 'images/jxl'), exportsMap: named, stagedFiles: files});
  const privateWords = await (await import('./check-jxl-public-words.mjs')).publicWordHits(out);
  if (privateWords.length) warn('rapier-jxl ' + version + ': private development words in public files:\n' + privateWords.join('\n'));
  const stalePackageName = await (await import('./check-jxl-package-name.mjs')).packageNameHits(out);
  if (stalePackageName.length) warn('rapier-jxl ' + version + ': advice names rapier-jxl, not jpegxl:\n' + stalePackageName.join('\n'));
  const voice = (await import('./public-voice.mjs')).proseVoiceHits(out);
  for (const hit of voice.filter(hit => hit.kind === 'byte flourish')) warn('rapier-jxl: ' + hit.path + ':' + hit.line + ' [' + hit.kind + '] ' + hit.match);
  const voiceHits = voice.filter(hit => hit.kind !== 'byte flourish');
  if (voiceHits.length) warn('wording: ' + voiceHits.length + ' published lines speak of the development process, not the software:\n' + voiceHits.map(hit => '  ' + hit.path + ':' + hit.line + ' [' + hit.kind + '] ' + hit.match).join('\n') + '\nfix the source the line was staged from (node tools/public-voice.mjs <tree> lists every one)');
  const allFlourish = (await import('./public-voice.mjs')).exactWordHits(out);
  for (const hit of allFlourish) warn('rapier-jxl: ' + hit.path + ':' + hit.line + ': ' + hit.match);
  const packed = JSON.parse(execFileSync('npm', ['pack', out, '--dry-run', '--json'], {encoding: 'utf8'}))[0];
  const {packageFiles, repositoryFiles} = partitionPackageFiles(files, packed.files.map(file => file.path), packageManifest.files);
  files.splice(0, files.length, ...packageFiles);
  const packedPaths = packed.files.map(file => file.path).sort(), stagedPaths = files.map(file => file.path).filter(path => !/(?:^|\/)\.gitignore$/.test(path)).sort();
  if (JSON.stringify(packedPaths) !== JSON.stringify(stagedPaths)) throw new Error('The npm tarball and the staged package differ: ' + JSON.stringify({packedPaths, stagedPaths}));
  const scratch = await (await import('node:fs/promises')).mkdtemp(join((await import('node:os')).tmpdir(), 'rapier-jxl-pack-'));
  const tarball = join(scratch, execFileSync('npm', ['pack', out, '--pack-destination', scratch, '--silent'], {encoding: 'utf8'}).trim().split('\n').pop());
  const manifest = {name: packed.name, version: packed.version, tarball: {file: tarball, bytes: (await readFile(tarball)).length, sha256: hash(await readFile(tarball))},
    uploadsMeasured, records, recordsFolder, offline, newModuleProbes, historyBasis: JXL_HISTORY_BASELINE,
    notes: {file: notesPath(out), sha256: hash(notes)},
    distribution: hash(files.map(file => file.path + ' ' + file.sha256).join('\n')), files, repositoryFiles, warnings: [...warnings]};
  printManifest(JSON.stringify(manifest, null, 1));
  process.exit(0);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.error('usage: node tools/stage-jxl-repo.mjs --seven <output-directory> | <output-directory> --readme-only | --list-files');
  process.exit(2);
}



