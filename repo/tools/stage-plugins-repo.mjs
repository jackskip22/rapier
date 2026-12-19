#!/usr/bin/env node
import {publicationFiles, EMBED_FILES} from './publication-files.mjs';
import {stageWrapperModules} from '../skills/rapier-html/package-files.mjs';
// SPDX-License-Identifier: AGPL-3.0-only
import {cp, mkdir, mkdtemp, readFile, rm, writeFile, stat} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {VERSION, CDN_ORIGIN, GALLERY_ORIGIN} from '../version.mjs';
import {stageKit} from '../kit/stage.mjs';
import {prepareReleaseResources, stageReleaseResources, checkReleaseResources, resourceDestinations} from './release-resources.mjs';
import {prepareEmbeds} from './stage-embed.mjs';
import {CDN_LIMIT_BYTES, CDN_TAGS, cdnBudget, tagOf, refuseOverBudget} from './cdn-paths.mjs';
import {checkPublicTree} from './public-package-boundary.mjs';
import {PLUGIN_ORIGIN, pluginPackFiles} from './stage-plugin-pack.mjs';
import {checkPublicVoice} from './public-voice.mjs';
import {stripTree} from './strip-comments.mjs';
import {stripOwnTree} from './own-comments.mjs';
import {packageProof} from './package-proof.mjs';
import {MCP_DOOR, mcpServer} from './discovery.mjs';
import {currentDiscoveryText} from './current-discovery-text.mjs';
import {stageMcpSkills, stageAgentPlugins, requiredCurrentPluginTarget} from './plugin-package.mjs';
import {NOTES_HEADING as OBSIDIAN_HEADING, FOLDER as OBSIDIAN_FOLDER, rootReadme} from './stage-obsidian-plugin.mjs';
import {notesPath} from './release-notes.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
async function keepObsidian(published, out) {
  if (!published) throw new Error('refused: the Obsidian plug-in is carried from the published rapier-plugins clone; pass --published=<clone>');
  const clone = resolve(published), files = ['manifest.json', 'versions.json', '.github/workflows/obsidian.yml'];
  const listed = execFileSync('git', ['-C', clone, 'ls-files', 'obsidian'], {encoding: 'utf8'}).trim().split('\n').filter(Boolean);
  if (!listed.length) throw new Error('refused: ' + clone + ' holds no obsidian/ plug-in');
  for (const path of [...listed, ...files]) {
    await mkdir(dirname(join(out, path)), {recursive: true});
    await writeFile(join(out, path), await readFile(join(clone, path)), {flag: 'wx'});
  }
  await writeFile(join(out, 'README.md'), rootReadme(await readFile(join(clone, OBSIDIAN_FOLDER, 'README.md'), 'utf8')));
  const version = JSON.parse(await readFile(join(clone, 'manifest.json'), 'utf8')).version;
  const message = execFileSync('git', ['-C', clone, 'log', '-1', '--format=%B', '--', 'manifest.json'], {encoding: 'utf8'});
  const at = message.indexOf('## ' + OBSIDIAN_HEADING + ' ' + version);
  if (at < 0) throw new Error('refused: the commit that published the Obsidian plug-in ' + version + ' carries no "## ' + OBSIDIAN_HEADING + ' ' + version + '" notes');
  return {version, codec: 'published', files: listed.length + files.length + 1, notes: message.slice(at).trim() + '\n'};
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes('--list-files')) {
  console.log(JSON.stringify(await publicationFiles('plugins', repo))); process.exit(0);
}
const out = resolve(repo, process.argv.slice(2).find(arg => !arg.startsWith('--')) || 'dist/plugins-repo');
const currentArgs = process.argv.slice(2).filter(arg => arg.startsWith('--current-endpoint=') || arg.startsWith('--current-package-version='));
const publishedArg = process.argv.slice(2).find(arg => arg.startsWith('--published='))?.slice('--published='.length);
const published = publishedArg ? resolve(repo, publishedArg) : null;
const target = requiredCurrentPluginTarget(repo, {
  endpoint: currentArgs.find(arg => arg.startsWith('--current-endpoint='))?.slice('--current-endpoint='.length),
  packageVersion: currentArgs.find(arg => arg.startsWith('--current-package-version='))?.slice('--current-package-version='.length),
});
const currentText = async (from, to, kind = 'README.md') => writeFile(to, currentDiscoveryText(await readFile(from, 'utf8'), kind, target));
const sha256 = (bytes, algorithm = 'sha256', encoding = 'hex') => createHash(algorithm).update(bytes).digest(encoding);
const resources = await prepareReleaseResources({root: repo});
const receipt = resources.receipt;
await rm(out, {recursive: true, force: true});
await rm(notesPath(out), {force: true});

const fullSnapshot = await mkdtemp(join(tmpdir(), 'rapier-skills-full-'));
execFileSync(process.execPath, [join(repo, 'tools/stage-plugin.mjs'), join(out, 'claude'), ...currentArgs], {cwd: repo, stdio: 'inherit'});
execFileSync(process.execPath, [join(repo, 'tools/stage-plugin.mjs'), fullSnapshot, '--full', ...currentArgs], {cwd: repo, stdio: 'inherit'});
execFileSync(process.execPath, [join(repo, 'tools/stage-plugin.mjs'), join(out, 'openai'), '--openai'], {cwd: repo, stdio: 'inherit'});
const skillSnapshot = stageMcpSkills(repo, join(repo, 'dist/chatgpt/rapier-skills.json'), {staged: fullSnapshot, ...target});
await rm(join(out, 'claude/.claude-plugin/marketplace.json'), {force: true});
await mkdir(join(out, '.claude-plugin'), {recursive: true});
const market = JSON.parse(await readFile(join(repo, '.claude-plugin/marketplace.json'), 'utf8'));
market.plugins = market.plugins.map(entry => entry.name === 'rapier' ? {...entry, source: './claude'} : entry);
await writeFile(join(out, '.claude-plugin/marketplace.json'), JSON.stringify(market, null, 2) + '\n');
await cp(join(out, 'openai/PRIVACY.md'), join(out, 'PRIVACY.md'));
const agentPlugins = stageAgentPlugins(repo, out, fullSnapshot);
await rm(fullSnapshot, {recursive: true, force: true});
await mkdir(join(out, '.agents/plugins'), {recursive: true});
await writeFile(join(out, '.agents/plugins/marketplace.json'), JSON.stringify({name: 'rapier', interface: {displayName: 'Rapier'},
	plugins: [{name: 'rapier', source: {source: 'local', path: './openai'}, policy: {installation: 'AVAILABLE', authentication: 'ON_INSTALL'}, category: 'Productivity'}]}, null, 2) + '\n');

const offline = receipt.offline, page = resources.pages.get(offline.path);
const html = join(out, 'npm/rapier-html');
await mkdir(html, {recursive: true});
await stageWrapperModules(html, page);
await currentText(join(repo, 'skills/rapier-html/README.md'), join(html, 'README.md'));
await cp(join(repo, 'LICENSE'), join(html, 'LICENSE'));
const pkg = JSON.parse(await readFile(join(repo, 'skills/rapier-html/package.json'), 'utf8'));
if (pkg.version !== VERSION) throw new Error('refused: rapier-html says ' + pkg.version + ', version.mjs says ' + VERSION);
delete pkg.scripts;
pkg.repository = {type: 'git', url: 'git+https://github.com/jackskip22/rapier-plugins.git', directory: 'npm/rapier-html'};
await writeFile(join(html, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
await writeFile(join(html, 'BUILD.json'), JSON.stringify({package: pkg.name, version: VERSION, path: 'dist/rapier.html', bytes: page.length, sha256: sha256(page),
	builtAt: receipt.builtAt, node: receipt.node, canonical: receipt.toolchain?.canonical === true, packing: receipt.packing, plugins: offline.plugins, validation: 'a release build; not a browser test'}, null, 2) + '\n');

await stageKit();
const kit = join(out, 'npm/rapier-markdown-kit');
await mkdir(kit, {recursive: true});
await cp(join(repo, 'kit/dist'), join(kit, 'dist'), {recursive: true});
for (const f of ['LICENSE', 'style.css']) await cp(join(repo, 'kit', f), join(kit, f));
await currentText(join(repo, 'kit/README.md'), join(kit, 'README.md'));
const kitPkg = JSON.parse(await readFile(join(repo, 'kit/package.json'), 'utf8'));
delete kitPkg.scripts;
kitPkg.repository = {type: 'git', url: 'git+https://github.com/jackskip22/rapier-plugins.git', directory: 'npm/rapier-markdown-kit'};
await writeFile(join(kit, 'package.json'), JSON.stringify(kitPkg, null, 2) + '\n');

const embed = join(out, 'npm/rapier-embed');
await mkdir(embed, {recursive: true});
for (const f of EMBED_FILES) {
  await mkdir(dirname(join(embed, f)), {recursive: true});
  await cp(join(repo, 'packages/rapier-embed', f), join(embed, f));
}
await currentText(join(repo, 'packages/rapier-embed/README.md'), join(embed, 'README.md'));
const embedPkg = JSON.parse(await readFile(join(repo, 'packages/rapier-embed/package.json'), 'utf8'));
if (embedPkg.version !== VERSION) throw new Error('refused: rapier-embed says ' + embedPkg.version + ', version.mjs says ' + VERSION);
if (embedPkg.license !== 'MIT' || Object.keys(embedPkg.dependencies || {}).length || embedPkg.scripts) throw new Error('refused: rapier-embed stays MIT, with no dependencies and no scripts');
embedPkg.repository = {type: 'git', url: 'git+https://github.com/jackskip22/rapier-plugins.git', directory: 'npm/rapier-embed'};
const exported = Object.values(embedPkg.exports).flatMap(target => typeof target === 'string' ? [target] : Object.values(target));
for (const f of [...embedPkg.files, ...Object.values(embedPkg.bin || {}), ...exported]) if (!existsSync(join(embed, f.replace(/^\.\//, '')))) throw new Error('refused: rapier-embed names ' + f + ' but the staged package lacks it');
await writeFile(join(embed, 'package.json'), JSON.stringify(embedPkg, null, 2) + '\n');

const packagesStripped = {};
for (const [name, dir, under] of [['rapier-html', html, ['dist']], ['rapier-markdown-kit', kit, ['dist']], ['rapier-embed', embed, ['.']]]) {
  const before = await mkdtemp(join(tmpdir(), 'rapier-package-before-'));
  try {
    await cp(dir, before, {recursive: true});
    packagesStripped[name] = await stripTree(dir, {under});
    packagesStripped[name].proof = await packageProof(name, before, dir);
  } finally { await rm(before, {recursive: true, force: true}); }
}

await stageReleaseResources(out, resources);
for (const part of receipt.profiles.full.parts || []) {
	const body = await readFile(join(repo, 'parts', part.file));
	if (body.length !== part.bytes || sha256(body, 'sha384', 'base64') !== part.sri) throw new Error('refused: ' + part.file + ' is not the part this page pins');
	await mkdir(join(out, 'parts'), {recursive: true});
	await writeFile(join(out, 'parts', part.file), body);
}
for (const tag of CDN_TAGS) await writeFile(join(out, tag.file), tag.text());
{
	const embeds = await prepareEmbeds({root: repo, receipt, profiles: ['editor', 'reader']}), scratch = await mkdtemp(join(tmpdir(), 'rapier-cdn-embed-'));
	try {
		await embeds.stage(scratch);
		await mkdir(join(out, 'embed'), {recursive: true});
		await cp(join(scratch, 'embed'), join(out, 'embed'), {recursive: true});
	} finally { await rm(scratch, {recursive: true, force: true}); }
	const origins = new Map([[CDN_TAGS[0], CDN_ORIGIN], [CDN_TAGS[1], GALLERY_ORIGIN]]);
	for (const file of await pluginPackFiles({root: repo})) for (const path of resourceDestinations(file).plugins) {
		const tag = tagOf(path);
		if (!tag) throw new Error('refused: ' + path + ' is named at a CDN tag but is not in tools/cdn-paths.mjs');
		for (const url of [file.url, file.manifestUrl].filter(Boolean)) if (url.startsWith('https://cdn.jsdelivr.net/gh/') && url.endsWith('/' + path) && !url.startsWith(origins.get(tag)))
			throw new Error('refused: ' + url + ' names the wrong CDN tag: ' + path + ' is in ' + origins.get(tag));
	}
	for (const tag of CDN_TAGS) {
		const budget = await cdnBudget(out, tag.paths), name = tag.prefix + 'v' + VERSION;
		console.error('CDN tag ' + name + ': ' + (budget.bytes / 1048576).toFixed(2) + ' MiB of ' + (CDN_LIMIT_BYTES / 1048576) + ' (' + Object.entries(budget.folders).map(([folder, size]) => folder + ' ' + (size / 1048576).toFixed(1)).join(', ') + ')');
		refuseOverBudget(budget, name);
	}
}
const offerDir = join(out, 'sources', 'reader-' + VERSION), offerTemp = await mkdtemp(join(tmpdir(), 'rapier-reader-offer-'));
try {
  execFileSync(process.execPath, [join(repo, 'tools/reader-plugin-offer.mjs'), join(offerTemp, 'offer')], {stdio: ['ignore', 'ignore', 'inherit']});
  await rm(offerDir, {recursive: true, force: true});
  await cp(join(offerTemp, 'offer'), offerDir, {recursive: true});
} finally { await rm(offerTemp, {recursive: true, force: true}); }
for (const [file, pinned] of Object.entries(JSON.parse(await readFile(join(offerDir, 'tools/reader-plugin-source.json'), 'utf8')).outputs)) {
  const staged = await readFile(join(out, /^rapier-([a-z]+)-/.exec(file)[1], file));
  if (createHash('sha384').update(staged).digest('hex') !== pinned.sha384) throw new Error('refused: the reader plug-in source offer does not build the staged ' + file);
}

await mkdir(join(out, '.github/workflows'), {recursive: true});
await writeFile(join(out, '.github/workflows/publish.yml'), `name: publish
on:
  push:
    branches: [main]
    paths-ignore: ['signatures/**']
  workflow_dispatch:
    inputs:
      package:
        description: which package (all publishes every package the registry lacks at its version)
        type: choice
        required: true
        default: all
        options:
          - all
          - rapier-html
          - rapier-markdown-kit
          - rapier-embed
permissions:
  contents: read
  id-token: write
jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0
        with:
          node-version: 22
      - name: an npm that speaks trusted publishing (11.5.1 or newer)
        run: |
          npm install -g npm@11.21.0
          npm --version
          node -e 'const [a, b, c] = require("child_process").execSync("npm --version").toString().trim().split(".").map(Number); if (a < 11 || (a === 11 && (b < 5 || (b === 5 && c < 1)))) { console.error("trusted publishing needs npm 11.5.1 or newer"); process.exit(1); }'
      - name: publish what the registry lacks (trusted publishing through OIDC; no token, no secret)
        env:
          CHOSEN: \${{ inputs.package }}
        run: |
          set -u
          unset NODE_AUTH_TOKEN NPM_TOKEN NPM_CONFIG__AUTHTOKEN 2>/dev/null || true
          npmrc="\${NPM_CONFIG_USERCONFIG:-$HOME/.npmrc}"; if [ -f "$npmrc" ]; then sed -i '/_authToken/d' "$npmrc"; fi
          only="\${CHOSEN:-all}"
          failed=0
          for dir in npm/rapier-html npm/rapier-markdown-kit npm/rapier-embed; do
            name=$(node -p "require('./$dir/package.json').name")
            version=$(node -p "require('./$dir/package.json').version")
            if [ "$only" != all ] && [ "$only" != "$name" ]; then continue; fi
            if [ -n "$(npm view "$name@$version" version 2>/dev/null)" ]; then
              echo "- $name@$version is already on the registry: skipped" | tee -a "$GITHUB_STEP_SUMMARY"; continue
            fi
            log=$(mktemp)
            if (cd "$dir" && for wait in 0 60 120; do sleep "$wait"; npm publish --access public 2>&1 | tee -a "$log"; [ "\${PIPESTATUS[0]}" = 0 ] && exit 0; grep -q 'previously staged version' "$log" && exit 0; done; exit 1); then
              # A version npm already holds as staged waits for its release on npmjs.com; that is not a failed run.
              if grep -q 'previously staged version' "$log"; then echo "- $name@$version is staged on npmjs.com, waiting for its release there" | tee -a "$GITHUB_STEP_SUMMARY"
              else echo "- published $name@$version" | tee -a "$GITHUB_STEP_SUMMARY"; fi
            else
              echo "- FAILED $name@$version (is the trusted publisher set on npmjs.com: jackskip22 / rapier-plugins / publish.yml, no environment?)" | tee -a "$GITHUB_STEP_SUMMARY"; failed=1
            fi
          done
          exit $failed
`);

const door = JSON.parse(await readFile(join(repo, '.mcp.json'), 'utf8')).mcpServers?.rapier?.url;
if (door !== MCP_DOOR) throw new Error('refused: .mcp.json names ' + door + ' as the door, not ' + MCP_DOOR);
const server = mcpServer(target);
if (server.description.length > 100) throw new Error('refused: the registry keeps a description to 100 characters; this one is ' + server.description.length);
await writeFile(join(out, 'server.json'), JSON.stringify(server, null, 2) + '\n');

await writeFile(join(out, 'llms.txt'), `# Rapier - Markdown Editor & Art: plugins and packages

> Markdown editor for writing, notes, editable diagrams, drawing and painting with your AI assistant. Plugins and packages for shared editing, portable files and embedding the editor or reader in your app.

Connect to \`${target.endpoint}\` over streamable HTTP, then call \`open\`. Open its \`editor_url\` for the person. No account or key is required. Read \`rapier://guide\` and the current document, then edit only the exact text disclosed. Keep the person's typing and Will. Use the returned review and Undo controls.

## Use Rapier

- [1. Work live](https://rapier.website/agents): MCP at \`${target.endpoint}\`, then \`open\`. Edit, draw, paint, comment, review and export with a person in one document.
- [2. Hand over an offline document](https://github.com/jackskip22/rapier-plugins/blob/main/npm/rapier-html/README.md): \`npx rapier-html notes.md\` writes \`notes.rapier.html\`, with the editor and document inside.
- [3. Embed the editor or reader](https://github.com/jackskip22/rapier-plugins/blob/main/npm/rapier-embed/README.md): \`npm install rapier-embed\`. Your app owns storage. The editor's \`agent: true\` connects your app's own agent over WebMCP. The reader is read-only.
- [4. Use Self-contained Markdown](https://github.com/jackskip22/rapier-plugins/blob/main/npm/rapier-markdown-kit/README.md): \`npm install rapier-markdown-kit\`. Pictures, editable drawings and layout travel in one \`.md\` file. Respect [Will/1](https://github.com/jackskip22/will): \`edit\`, \`append\` and \`keep\` regions.
- [5. Encode JPEG XL](https://github.com/jackskip22/rapier-jxl): \`npm install jpegxl\`. Encode images anywhere JavaScript runs, with the encoder Rapier uses.
- [6. Run your own door](https://github.com/jackskip22/rapier/blob/main/server/README.md): \`rapier-server\` serves your folder or S3-compatible bucket through MCP. Supply Node.js and Chromium. Run \`rapier-server serve <folder>\` with the documented browser settings.

## Reference

- [Tool catalog](https://rapier.website/AGENT-TOOLS.json): current tool names, inputs and effects.
- [MCP registry entry](https://github.com/jackskip22/rapier-plugins/blob/main/server.json): streamable HTTP endpoint and registry metadata.
- [Rapier](https://github.com/jackskip22/rapier): full app, document editor and reader builds.
`);
await mkdir(join(out, '.github/workflows'), {recursive: true});
await cp(join(repo, '.github/release-tag-workflow.yml'), join(out, '.github/workflows/release-tag.yml'));
const obsidian = await keepObsidian(published, out);
await writeFile(notesPath(out), obsidian.notes);
stripOwnTree(out, {skip: rel => /^(parts|embed|math|plugins|letters|templates|elements|lettersets|flowchart|docx|pdf|pdfjs-dist-[\d.]+|sources|signatures)\/|^npm\/rapier-html\/dist\/rapier\.html$|(^|\/)SKILLS\.json$/.test(rel)});
const verified = await checkReleaseResources(out, resources);
checkPublicTree(out);
checkPublicVoice(out);
const count = execFileSync('find', [out, '-type', 'f'], {encoding: 'utf8'}).trim().split('\n').length;
console.log(JSON.stringify({out, files: count, packagesStripped, skills: skillSnapshot, agentPlugins, page: {bytes: page.length, sha256: sha256(page).slice(0, 16)}, kit: kitPkg.version, html: pkg.version, embed: embedPkg.version, resources: resources.report.targets.plugins, resourceFilesVerified: verified, obsidian: {version: obsidian.version, codec: obsidian.codec, files: obsidian.files}}));
