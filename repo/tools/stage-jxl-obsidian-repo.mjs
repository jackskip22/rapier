#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {lstat, mkdir, readFile, readdir, realpath, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {basename, dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {checkPublicTree} from './public-package-boundary.mjs';
import {checkPublicVoice} from './public-voice.mjs';
import {sectionNotes, writeNotes} from './release-notes.mjs';
import {pinnedVersion} from './jxl-vendor.mjs';
import {stripOwn, kindOf, stripOwnTree} from './own-comments.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..'), source = join(repo, 'jxl-obsidian');
export const PICTURES = Object.freeze(['docs/embed.png', 'docs/convert.png', 'docs/settings.png']);
export const FILES = Object.freeze(['README.md', 'LICENSE', 'THIRD_PARTY_NOTICES', 'manifest.json', 'versions.json', 'package.json',
  'package-lock.json', 'tsconfig.json', 'eslint.config.mjs', 'build.mjs', 'build-config.mjs', 'run-tests.mjs', 'styles.css', '.gitignore']);
export const SHARED = Object.freeze([
  ['family/video-trim.mjs', 'family/video-trim.mjs'],
  ['jxl/mediabunny-reader.mjs', 'jxl/mediabunny-reader.mjs'],
  ['jxl/frames.mjs', 'jxl/frames.mjs'],
  ['jxl/choices.mjs', 'jxl/choices.mjs'],
  ['vendor/mediabunny-1.66.5.min.cjs.gz', '../apps/video-shrinker/vendor/mediabunny-1.66.5.min.cjs.gz'],
  ['vendor/MPL-2.0.txt', '../apps/video-shrinker/vendor/MPL-2.0.txt'],
]);
const SHARED_REWRITES = Object.freeze([
  ['run-tests.mjs', ", 'test/owed-decisions.test.mjs'", ''],
  ['src/main.ts', "from '../../family/video-trim.mjs'", "from '../family/video-trim.mjs'"],
  ['src/main.ts', "from '../../jxl/mediabunny-reader.mjs'", "from '../jxl/mediabunny-reader.mjs'"],
  ['src/main.ts', "from '../../jxl/frames.mjs'", "from '../jxl/frames.mjs'"],
  ['src/main.ts', "from '../../jxl/choices.mjs'", "from '../jxl/choices.mjs'"],
  ['src/core/engine.ts', "from '../../../jxl/choices.mjs'", "from '../../jxl/choices.mjs'"],
  ['test/client-lifecycle.test.mjs', "from '../../jxl/choices.mjs'", "from '../jxl/choices.mjs'"],
  ['build.mjs', "'../../apps/video-shrinker/vendor/mediabunny-1.66.5.min.cjs.gz'", "'./vendor/mediabunny-1.66.5.min.cjs.gz'"],
  ['test/client-lifecycle.test.mjs', "symlink(resolve(here, '../family'), join(rootDir, 'repo/family'), 'dir')", "symlink(resolve(here, 'family'), join(scratch, 'family'), 'dir')"],
  ['test/client-lifecycle.test.mjs', "symlink(resolve(here, '../jxl'), join(rootDir, 'repo/jxl'), 'dir')", "symlink(resolve(here, 'jxl'), join(scratch, 'jxl'), 'dir')"],
  ['test/client-lifecycle.test.mjs', "resolve(here, '../../apps/video-shrinker/vendor/mediabunny-1.66.5.min.cjs.gz')", "resolve(here, 'vendor/mediabunny-1.66.5.min.cjs.gz')"],
]);
export async function carryShared(entries, prefix = '') {
  for (const [path, from] of SHARED) entries.push({path: prefix + path, bytes: await readFile(join(repo, from))});
  for (const [path, from, to] of SHARED_REWRITES) {
    const entry = entries.find(row => row.path === prefix + path);
    const text = entry?.bytes.toString('utf8');
    if (!text?.includes(from)) throw new Error('refused: ' + prefix + path + ' no longer reads ' + from + '; update SHARED_REWRITES in tools/stage-jxl-obsidian-repo.mjs');
    entry.bytes = Buffer.from(text.split(from).join(to));
  }
  for (const entry of entries) if (kindOf(entry.path)) entry.bytes = Buffer.from(stripOwn(entry.path, entry.bytes.toString('utf8')));
}

const CHECKOUT = 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1';
const SETUP_NODE = 'actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0';
const NODE = '22.23.4';

export function releaseWorkflow() {
  return `name: Release
on:
  push:
    branches: [main]
permissions:
  contents: write
concurrency:
  group: release
  cancel-in-progress: false
jobs:
  release:
    runs-on: ubuntu-latest
    env:
      GH_TOKEN: \${{ github.token }}
    steps:
      - uses: ${CHECKOUT}
      - uses: ${SETUP_NODE}
        with:
          node-version: '${NODE}'
      - name: the version manifest.json names, unless it is already released
        id: version
        run: |
          set -eu
          version=$(node -p "require('./manifest.json').version")
          test "$(node -p "require('./package.json').version")" = "$version"
          node -e "const v=require('./versions.json'); if(!v['$version']) process.exit(1)"
          echo "version=$version" >> "$GITHUB_OUTPUT"
          if gh release view "$version" >/dev/null 2>&1; then echo "$version is already released"; else echo "release=1" >> "$GITHUB_OUTPUT"; fi
      - if: steps.version.outputs.release == '1'
        run: npm ci
      - if: steps.version.outputs.release == '1'
        run: npm test
      - if: steps.version.outputs.release == '1'
        run: npm run build
      - name: the tag (the bare version) and a Release with the release commit's notes and the three files Obsidian installs
        if: steps.version.outputs.release == '1'
        env:
          VERSION: \${{ steps.version.outputs.version }}
        run: |
          set -eu
          # The notes are the release commit's message body without its own heading line (the title says the version).
          git log -1 --format=%b "$GITHUB_SHA" | sed -e '1{/^## /d;}' | sed -e '/./,$!d' > notes.md
          test -s notes.md
          gh release create "$VERSION" main.js manifest.json styles.css --target "$GITHUB_SHA" --title "$VERSION" --notes-file notes.md
`;
}

async function physical(path) {
  try { return await realpath(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return join(await physical(dirname(path)), basename(path)); }
}
async function listFiles(directory, base = directory) {
  const out = [];
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    const file = join(directory, entry.name);
    if (entry.isDirectory()) out.push(...await listFiles(file, base));
    else out.push(file.slice(base.length + 1));
  }
  return out.sort();
}

const rehearsal = Boolean(process.env.RAPIER_RELEASE_LOCAL);
export async function stageJxlObsidian(destination, {allowOlderCodec = rehearsal, allowMissingPictures = rehearsal} = {}) {
  const target = await lstat(resolve(destination)).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (target?.isSymbolicLink()) throw new Error('refused: output is a symlink');
  const out = await physical(resolve(destination)), owner = await realpath(source);
  if (out === owner || out.startsWith(owner + '/') || owner.startsWith(out + '/')) throw new Error('refused: output overlaps its source');
  if (target && (!target.isDirectory() || (await readdir(out)).length)) throw new Error('refused: output must be absent or an empty directory');
  const read = async path => readFile(join(source, path));
  const entries = [];
  for (const path of FILES) entries.push({path, bytes: await read(path)});
  for (const path of (await listFiles(join(source, 'src'))).map(p => 'src/' + p)) entries.push({path, bytes: await read(path)});
  const tests = (await listFiles(join(source, 'test'))).filter(p => !p.startsWith('standin/') && !/^(browser|table|feedback-reader)\.(mjs|ts)$/.test(p) && p !== 'owed-decisions.test.mjs');
  for (const path of tests) entries.push({path: 'test/' + path, bytes: await read('test/' + path)});
  await carryShared(entries);
  const missing = [];
  for (const path of PICTURES) { const bytes = await read(path).catch(() => null); if (bytes) entries.push({path, bytes}); else missing.push(path); }
  if (missing.length && !allowMissingPictures) throw new Error('refused: the README shows ' + missing.join(', ') + ', which are not in repo/jxl-obsidian/docs yet (--allow-missing-pictures for a rehearsal)');
  const json = path => JSON.parse(entries.find(entry => entry.path === path).bytes);
  const manifest = json('manifest.json'), pkg = json('package.json'), versions = json('versions.json');
  const version = manifest.version;
  if (manifest.id !== 'jpeg-xl' || /obsidian/i.test(manifest.id + manifest.name)) throw new Error('refused: the manifest id and name must be jpeg-xl, JPEG XL');
  if (!/^\d+\.\d+\.\d+$/.test(version) || pkg.version !== version || versions[version] !== manifest.minAppVersion) throw new Error('refused: manifest.json, package.json and versions.json disagree on ' + version);
  if (pkg.name !== 'obsidian-jpeg-xl' || pkg.license !== 'AGPL-3.0-only' || !pkg.private) throw new Error('refused: package.json must be the private AGPL-3.0-only obsidian-jpeg-xl package');
  if (manifest.isDesktopOnly !== false) throw new Error('refused: the plug-in must run on phones (isDesktopOnly false)');
  if (!/^\d+\.\d+\.\d+$/.test(pkg.dependencies['jpegxl'])) throw new Error('refused: jpegxl must be pinned to an exact version');
  const codec = pinnedVersion();
  if (pkg.dependencies['jpegxl'] !== codec && !allowOlderCodec)
    throw new Error('refused: this release waits for jpegxl ' + codec + ' on npm (the codec the page vendors, with its fixes); the plug-in pins ' + pkg.dependencies['jpegxl'] + '. When ' + codec + ' is published: set the pin in repo/jxl-obsidian/package.json, run npm install there to refresh package-lock.json, commit, stage again (--allow-older-codec stages a look, never a release)');
  entries.push({path: '.github/workflows/release.yml', bytes: Buffer.from(stripOwn('release.yml', releaseWorkflow()))});
  const notes = sectionNotes(await readFile(join(source, 'CHANGELOG.md'), 'utf8').catch(() => null), version, 'obsidian-jpeg-xl');
  for (const entry of entries) { await mkdir(dirname(join(out, entry.path)), {recursive: true}); await writeFile(join(out, entry.path), entry.bytes, {flag: 'wx'}); }
  stripOwnTree(out);
  for (const entry of entries) entry.bytes = await readFile(join(out, entry.path));
  checkPublicTree(out); checkPublicVoice(out);
  await writeNotes(out, notes, 'obsidian-jpeg-xl ' + version);
  const files = entries.map(entry => ({path: entry.path, bytes: entry.bytes.length, sha256: createHash('sha256').update(entry.bytes).digest('hex')})).sort((a, b) => a.path.localeCompare(b.path));
  const tree = createHash('sha256').update(files.map(f => f.sha256 + '  ' + f.path + '\n').join('')).digest('hex');
  return {name: pkg.name, version, codec: pkg.dependencies['jpegxl'], missingPictures: missing, notes: out + '.notes.md', tree, files};
}
if (process.argv[1] && await realpath(process.argv[1]).catch(() => null) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), destination = args.find(a => !a.startsWith('--')) || join(repo, 'dist/obsidian-jpeg-xl');
  console.log(JSON.stringify(await stageJxlObsidian(destination, {allowOlderCodec: rehearsal || args.includes('--allow-older-codec'), allowMissingPictures: rehearsal || args.includes('--allow-missing-pictures')}), null, 2));
}
