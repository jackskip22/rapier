#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {publicationFiles, PUBLIC_TOP, PUBLIC_PAPERS} from './publication-files.mjs';
import {cp, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {basename, dirname, join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {prepareEmbeds} from './stage-embed.mjs';
import {VERSION} from '../version.mjs';
import {sectionNotes, writeNotes} from './release-notes.mjs';
import {checkPublicTree} from './public-package-boundary.mjs';
import {VERSION as JXL_VERSION, jxlReadme} from './stage-jxl-repo.mjs';
import {stageServer, serverSourceFiles} from './stage-server.mjs';
import {publicSourceSelection, isPrivate, SECRET} from './public-source.mjs';
import {stripTree} from './strip-comments.mjs';
import {stripOwnTree, pinDigests} from './own-comments.mjs';
import {PUBLIC_DOC_FILES, publicReference} from './public-documents.mjs';
import {checkPublicVoice} from './public-voice.mjs';
import {SITE_FILES, stageSiteFiles, stageDocumentation} from './stage-site.mjs';
import {treeDigest} from './release-digest.mjs';
import {proveRebuild, ticketPath} from './public-rebuild-proof.mjs';
import {publicBuildReceipt} from './public-build-receipt.mjs';
import {prepareReleaseResources} from './release-resources.mjs';
import {requiredCurrentPluginTarget} from './plugin-package.mjs';
import {currentDiscoveryText} from './current-discovery-text.mjs';
import {geminiExtension} from './discovery.mjs';
import {stageLinuxPublic} from './stage-linux.mjs';
import {PART_DIRECTORY} from './parts.mjs';
import {stageVscodePublic} from './stage-vscode.mjs';
import {PLAIN_NAME, REAL_NAME, SOURCE_NAME} from './jxl-names.mjs';
import {NATIVE_ONLY_FILES, nativeOnlyShell} from './native-only.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const began = performance.now(), lap = name => console.error('stage-public ' + name + ' at ' + ((performance.now() - began) / 1000).toFixed(0) + ' s');
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes('--list-files')) {
  console.log(JSON.stringify(await publicationFiles('public', repo))); process.exit(0);
}
const docs = resolve(repo, '../docs');
const args = process.argv.slice(2), currentArgs = [];
let outputArg = null, publishedArg = null, proof = true, deferProof = false;
for (let i = 0; i < args.length; i++) {
	const arg = args[i];
	if (arg === '--no-proof') proof = false;
	else if (arg === '--defer-proof') deferProof = true;
	else if (arg.startsWith('--current-endpoint=') || arg.startsWith('--current-package-version=')) currentArgs.push(arg);
	else if (arg === '--published' || arg.startsWith('--published=')) {
		publishedArg = arg === '--published' ? args[++i] : arg.slice('--published='.length);
		if (!publishedArg || publishedArg.startsWith('--')) throw new Error('refused: --published requires the public tree path');
	} else if (arg.startsWith('--') || outputArg !== null) throw new Error('refused: unknown argument ' + arg);
	else outputArg = arg;
}
const currentTarget = requiredCurrentPluginTarget(repo, {
	endpoint: currentArgs.find(arg => arg.startsWith('--current-endpoint='))?.slice('--current-endpoint='.length),
	packageVersion: currentArgs.find(arg => arg.startsWith('--current-package-version='))?.slice('--current-package-version='.length),
});
const out = resolve(repo, outputArg || 'dist/public');
const published = publishedArg === null ? null : resolve(repo, publishedArg);
if (proof && process.env.RAPIER_PACK === 'fast') throw new Error('refused: a public rebuild proof requires release packing');
async function existingPath(path) {
	try { return await realpath(path); }
	catch (error) {
		if (error.code !== 'ENOENT') throw error;
		const info = await lstat(path).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
		if (info) throw new Error('refused: a staging or rebuild cache path has an unresolved symlink: ' + path);
		return join(await existingPath(dirname(path)), basename(path));
	}
}
const proofCache = proof && !deferProof ? await existingPath(resolve(repo, process.env.RAPIER_PUBLIC_PROOF_CACHE || 'dist/public-proof')) : null;
const packCache = proof && !deferProof && process.env.RAPIER_PACK_CACHE ? await existingPath(resolve(repo, process.env.RAPIER_PACK_CACHE)) : null;
const encoderCache = !process.env.RAPIER_JXL_STAGE ? await existingPath(resolve(repo, process.env.RAPIER_JXL_PROOF_CACHE || 'dist/jxl-byte-proof')) : null;
const destination = await existingPath(out), publishedPath = published ? await realpath(published) : null;
const overlaps = (a, b) => a === b || a.startsWith(b + '/') || b.startsWith(a + '/');
for (const cache of [proofCache, packCache, encoderCache].filter(Boolean)) {
	if (overlaps(cache, destination) || (publishedPath && overlaps(cache, publishedPath)))
		throw new Error('refused: release caches must be separate from staging and published trees');
}
if (encoderCache) process.env.RAPIER_JXL_PROOF_CACHE = encoderCache;
if (publishedPath && overlaps(publishedPath, destination)) throw new Error('refused: the published tree and staging output must be separate directories');

const TOP_FILES = PUBLIC_TOP, PAPER_FILES = PUBLIC_PAPERS;
const landing = name => PAPER_FILES[name] || (TOP_FILES.includes(name) ? name : SITE_FILES.includes(name) ? 'site/' + name : null);
function relink(text, fromDir) {
	const rel = target => relative(fromDir || '.', target).split('\\').join('/') || target;
	for (const name of [...Object.keys(PAPER_FILES), 'LICENSE', 'llms.txt', 'AGENT-TOOLS.json']) {
		const to = rel(landing(name)), esc = name.replace(/[.]/g, '\\.');
		text = text.replace(new RegExp('\\]\\(' + esc + '\\)', 'g'), '](' + to + ')')
			.replace(new RegExp('(^|[^\\[])`' + esc + '`', 'g'), (_, lead) => lead + '[`' + name + '`](' + to + ')');
	}
	return text;
}
const PLUGIN_DIR = 'plugin';
const DOC_FILES = PUBLIC_DOC_FILES;
const tracked = new Set(execFileSync('git', ['ls-files', '-z'], {cwd: repo, encoding: 'utf8'}).split('\0').filter(Boolean));
const sha = async p => createHash('sha256').update(await readFile(p)).digest('hex');

const receiptPath = join(repo, 'dist/BUILD.json');
const receiptBytes = await readFile(receiptPath).catch(() => { throw new Error('refused: no current full build receipt; build both profiles, full last, before staging'); });
const receipt = JSON.parse(receiptBytes), page = await readFile(join(repo, 'rapier.html'));
const digest = createHash('sha256').update(page).digest('hex');
const namesPage = row => row?.path === 'rapier.html' && row.bytes === page.length && row.sha256 === digest;
if (receipt.release !== VERSION || receipt.profile !== 'full' || receipt.mode !== 'release' || receipt.packing !== 'zopfli' ||
	!namesPage(receipt.editor) || !namesPage(receipt.profiles?.full)) {
	throw new Error('refused: current full build receipt does not describe this release page; build both profiles, full last, before staging');
}
const benchPage = await readFile(join(repo, 'rapier-bench.html'));
if (receipt.phoneBench?.path !== 'rapier-bench.html' || receipt.phoneBench.bytes !== benchPage.length ||
 receipt.phoneBench.sha256 !== createHash('sha256').update(benchPage).digest('hex') || receipt.phoneBench.editorPageSha256 !== digest) {
 throw new Error('refused: phone benchmark is not bound to this exact editor build');
}
const embeds = await prepareEmbeds({root: repo, receipt, profiles: ['editor', 'reader']});
const resources = await prepareReleaseResources({root: repo});

const {reasons, imported} = await publicSourceSelection(repo);
for (const rel of reasons.keys()) {
	if (isPrivate(rel)) throw new Error('refused: ' + rel + ' is under a private tree and was named for src/ -- the private tree stays private');
	if (SECRET.test(rel)) throw new Error('refused: ' + rel + ' looks like a key or a secret and must never leave the private tree');
	if (!tracked.has(rel)) throw new Error('refused: ' + rel + ' is not tracked by git; commit it or leave it out of the build before staging');
}

const serverSources = await serverSourceFiles();
for (const rel of [...serverSources.keys(), 'server/package.json', 'server/README.md']) {
	if (SECRET.test(rel) || !tracked.has(rel)) throw new Error('refused: server source must be tracked and non-secret: ' + rel);
}
await rm(out, {recursive: true, force: true});
await mkdir(join(out, 'src'), {recursive: true});
await mkdir(join(out, 'docs'), {recursive: true});
for (const f of TOP_FILES) { await mkdir(dirname(join(out, f)), {recursive: true}); await cp(join(repo, f), join(out, f)); }
const partFiles = receipt.profiles.full.parts || [];
for (const part of partFiles) {
	const body = await readFile(join(repo, PART_DIRECTORY, part.file));
	if (body.length !== part.bytes || createHash('sha384').update(body).digest('base64') !== part.sri) throw new Error('refused: ' + part.file + ' is not the part this page pins');
	for (const at of [PART_DIRECTORY, 'site/' + PART_DIRECTORY]) {
		await mkdir(join(out, at), {recursive: true});
		await writeFile(join(out, at, part.file), body);
	}
}
await writeFile(join(out, 'wrangler.jsonc'), (await readFile(join(repo, 'wrangler.jsonc'), 'utf8')).replace(/"directory":\s*"\.\/?"/, '"directory": "./site"'));
if (!(await readFile(join(out, 'wrangler.jsonc'), 'utf8')).includes('"./site"')) throw new Error('refused: wrangler.jsonc does not name an assets directory the stager can move to site/');
await stageSiteFiles(repo, join(out, 'site'), receipt.builtAt, resources.entries.site, currentTarget);
for (const [f, to] of Object.entries(PAPER_FILES)) {
	await mkdir(dirname(join(out, to)), {recursive: true});
	await writeFile(join(out, to), relink(currentDiscoveryText(await readFile(join(repo, f), 'utf8'), f, currentTarget), dirname(to)));
}
const linux = await stageLinuxPublic(out, join(repo, 'dist/linux/rapier-linux'), publishedPath);
await embeds.stage(join(out, 'site'));
const serverPackage = await stageServer(join(out, 'server'), {development: !proof});
await writeFile(join(out, 'server/README.md'), currentDiscoveryText(await readFile(join(repo, 'server/README.md'), 'utf8'), 'README.md', currentTarget));
await mkdir(join(out, '.github/workflows'), {recursive: true});
await cp(join(repo, '.github/cla-workflow.yml'), join(out, '.github/workflows/cla.yml'));
await cp(join(repo, '.github/release-tag-workflow.yml'), join(out, '.github/workflows/release-tag.yml'));
await cp(join(repo, '.github/clean-ci-workflow.yml'), join(out, '.github/workflows/clean-ci.yml'));
const vscode = await stageVscodePublic(out);
for (const f of ['ISSUE_TEMPLATE/bug_report.md', 'ISSUE_TEMPLATE/feature_request.md', 'ISSUE_TEMPLATE/config.yml', 'PULL_REQUEST_TEMPLATE.md']) {
	await mkdir(join(out, '.github', dirname(f)), {recursive: true});
	await cp(join(repo, '.github', f), join(out, '.github', f));
}
{
	let readme = relink(currentDiscoveryText(await readFile(join(repo, 'README.md'), 'utf8'), 'README.md', currentTarget).replace(/\]\(skills\//g, '](' + PLUGIN_DIR + '/skills/'), '');
	if (!linux) readme = readme.split('\n').filter(line => !line.includes('/rapier-linux)')).join('\n');
	else readme = readme.replace(/(\[rapier-linux\]\([^)]*\))/, '$1 (version ' + linux.version + ')');
	await writeFile(join(out, 'README.md'), readme);
}
const releaseNotes = sectionNotes(await readFile(join(repo, 'CHANGELOG.md'), 'utf8').catch(() => null), VERSION, 'rapier');
await mkdir(join(out, 'docs'), {recursive: true});
await mkdir(join(out, 'examples'), {recursive: true});
for (const name of (await readdir(join(repo, 'examples'))).filter(name => name.endsWith('.html'))) await cp(join(repo, 'examples', name), join(out, 'examples', name));
const market = JSON.parse(await readFile(join(repo, '.claude-plugin/marketplace.json'), 'utf8'));
market.plugins = market.plugins.map(entry => entry.name === 'rapier' ? {...entry, source: './' + PLUGIN_DIR} : entry);
await writeFile(join(out, '.claude-plugin/marketplace.json'), JSON.stringify(market, null, 2) + '\n');
await writeFile(join(out, 'gemini-extension.json'), JSON.stringify(geminiExtension(currentTarget), null, 2) + '\n');
const ROOT_DIRS = ['skills'];
execFileSync(process.execPath, [join(repo, 'tools/stage-plugin.mjs'), join(out, PLUGIN_DIR), ...currentArgs], {cwd: repo, stdio: ['ignore', 'ignore', 'inherit']});
await rm(join(out, PLUGIN_DIR, '.claude-plugin/marketplace.json'), {force: true});
const publicLink = target => { const at = landing(target.split('#')[0]); return at ? '../' + at + target.slice(target.split('#')[0].length) : '../src/' + target; };
for (const f of DOC_FILES) {
	if (f === 'build.json') { await writeFile(join(out, 'docs', f), JSON.stringify(publicBuildReceipt(receipt), null, 2) + '\n'); continue; }
	let text = currentDiscoveryText(await readFile(join(docs, f), 'utf8'), f, currentTarget);
	await writeFile(join(out, 'docs', f), text.replace(/\]\(\.\.\/repo\/([^)\s]+)\)/g, (_, target) => '](' + publicLink(target) + ')'));
}
await stageDocumentation(join(out, 'docs'), join(out, 'site'), DOC_FILES);
{
	const reused = process.env.RAPIER_JXL_STAGE, encoder = reused ? resolve(reused) : await mkdtemp(join(tmpdir(), 'rapier-jxl-'));
	let full;
	try {
		if (reused) {
			if (await treeDigest(encoder) !== process.env.RAPIER_JXL_STAGE_SHA256) throw new Error('refused: the shared encoder stage changed or has no proven tree digest');
			const manifest = JSON.parse(await readFile(join(encoder, 'package.json'), 'utf8'));
			if (manifest.name !== (PLAIN_NAME ? REAL_NAME : SOURCE_NAME) || manifest.version !== JXL_VERSION) throw new Error('refused: the shared encoder stage is not this encoder version');
		} else {
			const {readme, built} = await jxlReadme(encoderCache);
			await writeFile(join(encoder, 'README.md'), readme);
			console.error('encoder README: rapier-jxl ' + JXL_VERSION + (built ? ', built here' : ', kept from the last build of these inputs'));
		}
		full = await publicReference({out, repo, encoder, pluginDir: PLUGIN_DIR, target: currentTarget});
		if (reused && await treeDigest(encoder) !== process.env.RAPIER_JXL_STAGE_SHA256)
			throw new Error('refused: the shared encoder stage changed while reading its public reference');
	} finally { if (!reused) await rm(encoder, {recursive: true, force: true}); }
	await writeFile(join(out, 'site', 'llms-full.txt'), full);
}
for (const rel of [...reasons.keys()].sort()) {
	await mkdir(dirname(join(out, 'src', rel)), {recursive: true});
	await cp(join(repo, rel), join(out, 'src', rel));
}
for (const rel of NATIVE_ONLY_FILES) {
	const target = join(out, 'src', rel);
	if (existsSync(target)) await writeFile(target, nativeOnlyShell(rel, await readFile(target, 'utf8')));
}
const PINNED = rel => /(^|\/)vendor\/(rapier-math-|rapier-jxl|font-subset\/rapier-font-subset)/.test(rel);
const pins = pinDigests(out);
const stripped = await stripTree(join(out, 'src'), {skip: PINNED, pins});
const BOUND = rel => /^(src\/|rapier(-reader)?\.html$|parts\/|examples\/|server\/dist\/dist\/|server\/BUILD\.json$|vscode\/dist\/|rapier-linux)/.test(rel);
stripOwnTree(out, {skip: BOUND, pins});
await writeFile(join(out, '.gitignore'), '.wrangler/\nnode_modules/\nsrc/dist/\nsrc/node_modules/\nsrc/AGENT-TOOLS.json\nsrc/rapier-reader.html\n');

checkPublicTree(out);
checkPublicVoice(out);
await writeNotes(out, releaseNotes, 'rapier ' + VERSION);
lap('staged');

let proved = null, unchecked = null, rebuildProof = null;
if (proof) {
	const expected = {'rapier.html': await sha(join(out, 'rapier.html'))};
	if (expected['rapier.html'] !== digest) throw new Error('refused: the staged root page differs from the full build receipt');
	expected['rapier-bench.html'] = await sha(join(out, 'site', 'rapier-bench.html'));
	for (const page of embeds.pages) {
		const stagedAt = join(out, 'site', page.current);
		if (await sha(stagedAt) !== page.sha256) throw new Error('refused: ' + page.current + ' differs from the staged embed');
		if (!page.derived) {
			const rootName = page.current.slice('embed/'.length);
			expected[rootName] = page.sha256;
			if (await sha(join(out, rootName)) !== page.sha256) throw new Error('refused: ' + rootName + ' differs from the ' + page.profile + ' profile');
		}
	}
	for (const file of ['sw.js', 'AGENT-TOOLS.json']) expected[file] = await sha(join(out, 'site', file));
	const settings = {profiles: ['reader', 'full'], packing: 'zopfli', readerMinify: process.env.RAPIER_READER_NOMINIFY !== '1',
		editorEmbedSha256: embeds.pages.find(page => page.derived)?.sha256};
	if (settings.editorEmbedSha256 == null) throw new Error('refused: the editor embed was not staged');
	const ticket = {source: await treeDigest(join(out, 'src')), settings, expected};
	if (deferProof) {
		await writeFile(ticketPath(out), JSON.stringify(ticket) + '\n');
		rebuildProof = {deferred: true, ticket: relative(repo, ticketPath(out))};
	} else {
		({unchecked, rebuildProof, proved} = await proveRebuild({out, ticket, proofCache, packCache}));
	}
}
const count = async d => { let n = 0; for (const e of await readdir(d, {withFileTypes: true})) n += e.isDirectory() ? await count(join(d, e.name)) : 1; return n; };
const by = reason => [...reasons.values()].filter(r => r === reason).length;
console.log(JSON.stringify({out: relative(repo, out), vscode: {id: vscode.id, version: vscode.version}, root: TOP_FILES.length, linux: linux ? {version: linux.version, bytes: linux.bytes, sha256: linux.sha256} : null, plugin: PLUGIN_DIR, rootDirs: ROOT_DIRS, docs: DOC_FILES.length, server: serverPackage,
	embed: {pages: embeds.pages.map(page => ({current: page.current, bytes: page.bytes, proved: proof && !deferProof ? page.sha256.slice(0, 16) : null}))},
	src: {files: await count(join(out, 'src')), product: by('product'), build: by('build'), templates: by('template'), reference: by('reference'), guardedImports: imported.guarded, stripped},
	llmsFull: (await stat(join(out, 'site', 'llms-full.txt'))).size, total: await count(out), proved: proved && proved.slice(0, 16), rebuildProof, unchecked, bytes: (await stat(join(out, 'rapier.html'))).size}, null, 1));
