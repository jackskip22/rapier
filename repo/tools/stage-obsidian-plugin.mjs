// SPDX-License-Identifier: AGPL-3.0-only
import {lstat, mkdir, readFile, readdir, realpath, writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {basename, dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {OBSIDIAN_NOTES_HEADING, notesFindings, sectionNotes} from './release-notes.mjs';
import {carryShared} from './stage-jxl-obsidian-repo.mjs';
import {stripOwn} from './own-comments.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..'), source = join(repo, 'jxl-obsidian');
export const FOLDER = 'obsidian';
export const NOTES_HEADING = OBSIDIAN_NOTES_HEADING;
export const PICTURES = Object.freeze(['docs/embed.png', 'docs/convert.png', 'docs/settings.png']);
export const FILES = Object.freeze(['README.md', 'LICENSE', 'THIRD_PARTY_NOTICES', 'manifest.json', 'versions.json', 'package.json',
  'package-lock.json', 'tsconfig.json', 'eslint.config.mjs', 'build.mjs', 'build-config.mjs', 'run-tests.mjs', 'styles.css', '.gitignore']);
export const ROOT_FILES = Object.freeze(['manifest.json', 'versions.json']);
export const POINTER = 'Part of [Rapier](https://rapier.website). [Privacy and terms](PRIVACY.md).';
export const RELEASES = 'on';
const CHECKOUT = 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1';
const SETUP_NODE = 'actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0';
const ATTEST = 'actions/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8 # v4.2.2';
const NODE = '22.23.4';

export function rootReadme(pluginReadme) {
  const ending = /\nMade with \[rapier-jxl\]\(https:\/\/github\.com\/jackskip22\/rapier-jxl\), which is MIT licensed\. This plugin is AGPL-3\.0-only\.\n/;
  if (!ending.test(pluginReadme)) throw new Error('refused: the plug-in README no longer carries its rapier-jxl and AGPL-3.0-only line; update tools/stage-obsidian-plugin.mjs rootReadme');
  const body = pluginReadme.replace(/\]\((docs\/[^)]+)\)/g, '](' + FOLDER + '/$1)');
  for (const picture of PICTURES) if (!body.includes('](' + FOLDER + '/' + picture + ')')) throw new Error('refused: the plug-in README does not show ' + picture);
  return body.replace(ending, '\nMade with [rapier-jxl](https://github.com/jackskip22/rapier-jxl), which is MIT licensed. The plugin is AGPL-3.0-only: [' + FOLDER + '/LICENSE](' + FOLDER + '/LICENSE).\n').replace(/\n*$/, '\n') + '\n---\n\n' + POINTER + '\n';
}

export function releaseWorkflow(releases = RELEASES) {
  if (!['held', 'on'].includes(releases)) throw new Error('refused: plug-in releases are held or on, not ' + releases);
  return `# The JPEG XL plug-in for Obsidian (obsidian/). Obsidian reads manifest.json at the root of main and installs the three files
# attached to the Release whose tag is that version, bare (no "v"). A push to main whose root manifest.json names a version
# with no Release yet tests and builds the plug-in, then creates the tag and the Release. Its notes are the plug-in's changelog
# section, which the newest release commit at or before this one carries under "## ${NOTES_HEADING} <version>". The Release is
# never marked Latest: that stays Rapier's. RELEASES: held makes no tag and no Release. The three files carry GitHub's build
# provenance (gh attestation verify <file> --repo <this repository>): id-token and attestations are what that step needs.
name: obsidian
on:
  push:
    branches: [main]
permissions:
  contents: write
  id-token: write
  attestations: write
concurrency:
  group: obsidian
  cancel-in-progress: false
jobs:
  release:
    runs-on: ubuntu-latest
    env:
      GH_TOKEN: \${{ github.token }}
      RELEASES: '${releases}'
    steps:
      - uses: ${CHECKOUT}
        with:
          fetch-depth: 50
      - uses: ${SETUP_NODE}
        with:
          node-version: '${NODE}'
      - name: the version manifest.json names, unless it is already released
        id: version
        run: |
          set -eu
          version=$(node -p "require('./manifest.json').version")
          printf '%s\\n' "$version" | grep -Eqx '[0-9]+\\.[0-9]+\\.[0-9]+'
          cmp manifest.json ${FOLDER}/manifest.json
          cmp versions.json ${FOLDER}/versions.json
          test "$(node -p "require('./${FOLDER}/package.json').version")" = "$version"
          echo "version=$version" >> "$GITHUB_OUTPUT"
          if [ "$RELEASES" != on ]; then echo "plug-in releases are held: no tag, no Release"; exit 0; fi
          if gh release view "$version" >/dev/null 2>&1; then echo "$version is already released"; else echo "release=1" >> "$GITHUB_OUTPUT"; fi
      - name: the notes, without their heading
        if: steps.version.outputs.release == '1'
        env:
          VERSION: \${{ steps.version.outputs.version }}
        run: |
          set -eu
          heading="## ${NOTES_HEADING} $VERSION"
          release=$(git log -1 --format=%H -F --grep="$heading" "$GITHUB_SHA")
          if [ -z "$release" ]; then echo "::error::no commit at or before $GITHUB_SHA carries $heading"; exit 1; fi
          git log -1 --format=%B "$release" | awk -v h="$heading" 'f && /^## /{exit} f{print} $0 == h || index($0, h " ") == 1 {f=1}' | sed -e '/./,$!d' > "$RUNNER_TEMP/notes.md"
          if ! grep -q '[^[:space:]]' "$RUNNER_TEMP/notes.md"; then echo "::error::the $VERSION notes are empty"; exit 1; fi
      - if: steps.version.outputs.release == '1'
        working-directory: ${FOLDER}
        run: npm ci
      - if: steps.version.outputs.release == '1'
        working-directory: ${FOLDER}
        run: npm test
      - if: steps.version.outputs.release == '1'
        working-directory: ${FOLDER}
        run: npm run build
      - name: build provenance for the three files
        if: steps.version.outputs.release == '1'
        uses: ${ATTEST}
        with:
          subject-path: |
            ${FOLDER}/main.js
            manifest.json
            ${FOLDER}/styles.css
      - name: the tag (the bare version) and a Release with the three files Obsidian installs
        if: steps.version.outputs.release == '1'
        env:
          VERSION: \${{ steps.version.outputs.version }}
        run: |
          set -eu
          gh release create "$VERSION" ${FOLDER}/main.js manifest.json ${FOLDER}/styles.css --target "$GITHUB_SHA" --title "$VERSION" --notes-file "$RUNNER_TEMP/notes.md" --latest=false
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

export function publishedCodec() {
  try { return execFileSync('npm', ['view', 'jpegxl', 'version'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60000}).trim() || null; }
  catch { return null; }
}

const rehearsal = Boolean(process.env.RAPIER_RELEASE_LOCAL);
export async function obsidianEntries({allowOlderCodec = rehearsal, allowMissingPictures = rehearsal, codec = undefined} = {}) {
  const read = async path => readFile(join(source, path));
  const entries = [];
  for (const path of FILES) entries.push({path: FOLDER + '/' + path, bytes: await read(path)});
  for (const path of await listFiles(join(source, 'src'))) entries.push({path: FOLDER + '/src/' + path, bytes: await read('src/' + path)});
  const tests = (await listFiles(join(source, 'test'))).filter(p => !p.startsWith('standin/') && !/^(browser|table|feedback-reader)\.(mjs|ts)$/.test(p) && p !== 'owed-decisions.test.mjs');
  for (const path of tests) entries.push({path: FOLDER + '/test/' + path, bytes: await read('test/' + path)});
  await carryShared(entries, FOLDER + '/');
  const missing = [];
  for (const path of PICTURES) { const bytes = await read(path).catch(() => null); if (bytes) entries.push({path: FOLDER + '/' + path, bytes}); else missing.push(path); }
  if (missing.length && !allowMissingPictures) throw new Error('refused: the README shows ' + missing.join(', ') + ', which are not in repo/jxl-obsidian/docs (--allow-missing-pictures for a rehearsal)');
  const json = path => JSON.parse(entries.find(entry => entry.path === FOLDER + '/' + path).bytes);
  const manifest = json('manifest.json'), pkg = json('package.json'), versions = json('versions.json'), lock = json('package-lock.json');
  const version = manifest.version;
  if (manifest.id !== 'jpeg-xl' || /obsidian/i.test(manifest.id + manifest.name)) throw new Error('refused: the manifest id and name must be jpeg-xl, JPEG XL');
  if (!/^\d+\.\d+\.\d+$/.test(version) || pkg.version !== version || versions[version] !== manifest.minAppVersion) throw new Error('refused: manifest.json, package.json and versions.json disagree on ' + version);
  if (pkg.name !== 'obsidian-jpeg-xl' || pkg.license !== 'AGPL-3.0-only' || !pkg.private) throw new Error('refused: package.json must be the private AGPL-3.0-only obsidian-jpeg-xl package');
  if (manifest.isDesktopOnly !== false) throw new Error('refused: the plug-in must run on phones (isDesktopOnly false)');
  const pin = pkg.dependencies['jpegxl'];
  if (!/^\d+\.\d+\.\d+$/.test(pin)) throw new Error('refused: jpegxl must be pinned to an exact version');
  if (lock.packages?.['node_modules/jpegxl']?.version !== pin) throw new Error('refused: package-lock.json does not resolve jpegxl ' + pin + '; run npm install in repo/jxl-obsidian');
  const published = codec === undefined ? (allowOlderCodec ? null : publishedCodec()) : codec;
  if (!allowOlderCodec && published !== pin)
    throw new Error('refused: the plug-in pins jpegxl ' + pin + ' but npm serves ' + (published || 'nothing (offline?)') + '. Set the pin in repo/jxl-obsidian/package.json, run npm install there, raise the plug-in version with its changelog section, commit, stage again (--allow-older-codec stages a look, never a release)');
  for (const entry of entries) if (/(^|\/)(main|worker)\.js$/.test(entry.path)) throw new Error('refused: a built ' + entry.path + ' in the tree; the workflow builds it');
  const pluginReadme = entries.find(entry => entry.path === FOLDER + '/README.md').bytes.toString('utf8');
  for (const path of ROOT_FILES) entries.push({path, bytes: entries.find(entry => entry.path === FOLDER + '/' + path).bytes});
  entries.push({path: 'README.md', bytes: Buffer.from(rootReadme(pluginReadme))});
  entries.push({path: '.github/workflows/obsidian.yml', bytes: Buffer.from(stripOwn('obsidian.yml', releaseWorkflow()))});
  const section = sectionNotes(await readFile(join(source, 'CHANGELOG.md'), 'utf8').catch(() => null), version, 'obsidian plug-in');
  const findings = await notesFindings(section);
  if (findings.length) throw new Error('obsidian plug-in: release notes refused:\n  ' + findings.join('\n  '));
  const notes = '## ' + NOTES_HEADING + ' ' + section.slice(3);
  return {version, codec: pin, missingPictures: missing, entries, notes};
}

export async function stageObsidian(out, options = {}) {
  const part = await obsidianEntries(options);
  for (const entry of part.entries) {
    await mkdir(dirname(join(out, entry.path)), {recursive: true});
    await writeFile(join(out, entry.path), entry.bytes, {flag: entry.path === 'README.md' ? 'w' : 'wx'});
  }
  return {version: part.version, codec: part.codec, missingPictures: part.missingPictures, notes: part.notes, files: part.entries.length};
}

if (process.argv[1] && await realpath(process.argv[1]).catch(() => null) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), destination = args.find(a => !a.startsWith('--'));
  if (!destination) throw new Error('usage: node tools/stage-obsidian-plugin.mjs <empty dir> [--allow-older-codec] [--allow-missing-pictures]');
  const target = await lstat(resolve(destination)).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (target?.isSymbolicLink() || (target && (!target.isDirectory() || (await readdir(destination)).length))) throw new Error('refused: output must be absent or an empty directory');
  const out = await physical(resolve(destination));
  if (out.startsWith(await realpath(repo) + '/') && !out.startsWith(await physical(join(repo, 'dist')) + '/')) throw new Error('refused: output inside the source tree');
  const result = await stageObsidian(out, {allowOlderCodec: rehearsal || args.includes('--allow-older-codec'), allowMissingPictures: rehearsal || args.includes('--allow-missing-pictures')});
  await writeFile(out + '.notes.md', result.notes);
  console.log(JSON.stringify(result, null, 2));
}
