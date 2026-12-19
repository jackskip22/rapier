// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, cpSync, readFileSync, writeFileSync, readdirSync, existsSync, rmSync, mkdirSync, symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {familyProduct} from '../family/products.mjs';

import {
	REPO_ROOT,
	QUEST_APP_LINK,
	QUEST_SITE_FILES,
	QUEST_STUDIO_FILES,
	questAssetLink,
	parseStaticModuleSpecifiers,
	walkQuestEngine,
	buildQuestServiceWorker,
	checkQuestServiceWorker,
	inspectServiceWorkerSource,
	readPngHeader,
	verifyStagedHtmlModuleGraph,
} from './quest-site.mjs';

function makeTempDir(prefix) {
	return mkdtempSync(join(tmpdir(), prefix));
}

test('1. Live repo check: quest/sw.js matches static import walk of draw/water.mjs & draw/watercolor-order.mjs, icons, and QUEST_APP_LINK', () => {
	const walk = checkQuestServiceWorker(REPO_ROOT);
	assert.equal(walk.files.length, 16);
	assert.equal(walk.files.includes('water.mjs'), true);
	assert.equal(walk.files.includes('watercolor-order.mjs'), true);
	assert.equal(walk.files.includes('water-gpu.mjs'), true);
	assert.equal(walk.files.includes('water-shaders.mjs'), true);
	assert.equal(walk.files.includes('water-data.mjs'), true);
	assert.match(walk.cacheVersion, /^[0-9a-f]{16}$/);

	const swMeta = inspectServiceWorkerSource(readFileSync(join(REPO_ROOT, 'quest/sw.js'), 'utf8'));
	assert.deepEqual(swMeta.ENGINE_FILES, walk.files);
	assert.deepEqual(swMeta.ENGINE_HASHES, walk.hashes);
	assert.equal(swMeta.CACHE_VERSION, walk.cacheVersion);
	assert.equal(swMeta.CACHE_NAME, `rapier-quest-watercolor-${walk.cacheVersion}`);

	const icon192 = readPngHeader(readFileSync(join(REPO_ROOT, 'quest/icon-192.png')));
	assert.equal(icon192.width, 192);
	assert.equal(icon192.height, 192);

	const icon512 = readPngHeader(readFileSync(join(REPO_ROOT, 'quest/icon-512.png')));
	assert.equal(icon512.width, 512);
	assert.equal(icon512.height, 512);

	const iconMaskable = readPngHeader(readFileSync(join(REPO_ROOT, 'quest/icon-512-maskable.png')));
	assert.equal(iconMaskable.width, 512);
	assert.equal(iconMaskable.height, 512);
	assert.equal(iconMaskable.colorType, 2, 'maskable placeholder PNG is full-bleed opaque RGB');
});

test('2. Static import lexer ignores comments, strings, templates, regexes, and dynamic import()', () => {
	const tricky = `
		const s1 = "import './in-string.mjs'";
		const s2 = \`hello \${foo.import} import './in-template.mjs'\`;
		const re = /import\\s+['"]\\.\\/in-regex\\.mjs['"]/g;
		const dyn = () => import('./dynamic.mjs');
		const meta = import.meta.url;
		import {
			alpha,
			beta as b,
		} from './real-a.mjs';
		import './real-side-effect.mjs';
		export { gamma } from './real-reexport.mjs';
		export * from './real-star.mjs';
	`;
	assert.deepEqual(parseStaticModuleSpecifiers(tricky), [
		'./real-a.mjs',
		'./real-side-effect.mjs',
		'./real-reexport.mjs',
		'./real-star.mjs',
	]);
});

test('3. Refusal & auto-bump: refuses stale/hand-edited sw.js and changes CACHE_VERSION automatically when Draw changes', () => {
	const tmp = makeTempDir('rapier-quest-sw-check-');
	try {
		const fakeRepo = join(tmp, 'repo');
		mkdirSync(join(fakeRepo, 'draw'), {recursive: true});
		cpSync(join(REPO_ROOT, 'quest'), join(fakeRepo, 'quest'), {recursive: true});
		const initialWalk = walkQuestEngine(REPO_ROOT);
		for (const file of initialWalk.files) {
			const dest = join(fakeRepo, 'draw', file);
			mkdirSync(join(dest, '..'), {recursive: true});
			cpSync(join(REPO_ROOT, 'draw', file), dest);
		}

		assert.doesNotThrow(() => checkQuestServiceWorker(fakeRepo));

		const swPath = join(fakeRepo, 'quest', 'sw.js');
		const cleanSw = readFileSync(swPath, 'utf8');

		writeFileSync(swPath, cleanSw.replace("'water.mjs',", "'water.mjs',\n  'hand-added.mjs',"), 'utf8');
		assert.throws(() => checkQuestServiceWorker(fakeRepo), /refused: quest\/sw\.js ENGINE_FILES differs/);

		writeFileSync(swPath, cleanSw.replace("  'water-fill.mjs',\n", ''), 'utf8');
		assert.throws(() => checkQuestServiceWorker(fakeRepo), /refused: quest\/sw\.js ENGINE_FILES differs/);

		writeFileSync(
			swPath,
			cleanSw.replace("  'water.mjs',\n  'water-gpu.mjs',", "  'water-gpu.mjs',\n  'water.mjs',"),
			'utf8'
		);
		assert.throws(() => checkQuestServiceWorker(fakeRepo), /refused: quest\/sw\.js ENGINE_FILES differs/);

		writeFileSync(swPath, cleanSw, 'utf8');
		assert.doesNotThrow(() => checkQuestServiceWorker(fakeRepo));

		const shadersPath = join(fakeRepo, 'draw', 'water-shaders.mjs');
		writeFileSync(shadersPath, readFileSync(shadersPath, 'utf8') + '\n// simulated Draw shader tweak\n', 'utf8');
		assert.throws(() => checkQuestServiceWorker(fakeRepo), /refused: quest\/sw\.js hash for draw\/water-shaders\.mjs is stale/);

		const rebuiltAfterEdit = buildQuestServiceWorker(fakeRepo);
		assert.notEqual(rebuiltAfterEdit.cacheVersion, initialWalk.cacheVersion, 'Draw content change bumps CACHE_VERSION automatically');
		assert.doesNotThrow(() => checkQuestServiceWorker(fakeRepo));

		writeFileSync(join(fakeRepo, 'draw', 'water-extra-leaf.mjs'), 'export const EXTRA_WATER_LEAF = 1;\n', 'utf8');
		const waterMjsPath = join(fakeRepo, 'draw', 'water.mjs');
		writeFileSync(
			waterMjsPath,
			`import {EXTRA_WATER_LEAF} from './water-extra-leaf.mjs';\n` + readFileSync(waterMjsPath, 'utf8'),
			'utf8'
		);
		assert.throws(() => checkQuestServiceWorker(fakeRepo), /refused: quest\/sw\.js ENGINE_FILES differs.*missing: water-extra-leaf\.mjs/);

		const rebuiltAfterImport = buildQuestServiceWorker(fakeRepo);
		assert.equal(rebuiltAfterImport.files.includes('water-extra-leaf.mjs'), true);
		assert.equal(rebuiltAfterImport.files.length, initialWalk.files.length + 1);
		assert.notEqual(rebuiltAfterImport.cacheVersion, rebuiltAfterEdit.cacheVersion);
		assert.doesNotThrow(() => checkQuestServiceWorker(fakeRepo));

		const twaPath = join(fakeRepo, 'quest', 'twa-manifest.json');
		const origTwa = readFileSync(twaPath, 'utf8');
		writeFileSync(twaPath, origTwa.replace(QUEST_APP_LINK.packageName, 'app.drifted.copy'), 'utf8');
		assert.throws(() => checkQuestServiceWorker(fakeRepo), /refused: quest\/twa-manifest\.json packageId/);
		writeFileSync(twaPath, origTwa, 'utf8');
		assert.doesNotThrow(() => checkQuestServiceWorker(fakeRepo));
	} finally {
		rmSync(tmp, {recursive: true, force: true});
	}
});

const REAL_FINGERPRINT = '0A:1B:2C:3D:4E:5F:60:71:82:93:A4:B5:C6:D7:E8:F9:0A:1B:2C:3D:4E:5F:60:71:82:93:A4:B5:C6:D7:E8:F9';

async function stageFixture(tmp, {on, fingerprint}) {
	{
		const fixtureRoot = join(tmp, 'workspace');
		const repoDir = join(fixtureRoot, 'repo');
		const toolsDir = join(repoDir, 'tools');
		const siteSrc = join(fixtureRoot, 'site');
		const docsSrc = join(fixtureRoot, 'docs');
		const outDir = join(tmp, 'staged-out');

		mkdirSync(toolsDir, {recursive: true});
		mkdirSync(join(repoDir, 'images/jxl/v7/jobs'), {recursive: true});
		mkdirSync(join(siteSrc, 'dist'), {recursive: true});
		mkdirSync(docsSrc, {recursive: true});

		writeFileSync(join(repoDir, 'package.json'), '{"type":"module"}\n');
		symlinkSync(join(REPO_ROOT, 'draw'), join(repoDir, 'draw'));
		symlinkSync(join(REPO_ROOT, 'family'), join(repoDir, 'family'));
		symlinkSync(join(REPO_ROOT, 'notes'), join(repoDir, 'notes'));
		cpSync(join(REPO_ROOT, 'quest'), join(repoDir, 'quest'), {recursive: true});
		cpSync(join(REPO_ROOT, 'tools/stage-site.mjs'), join(toolsDir, 'stage-site.mjs'));
		const questSite = readFileSync(join(REPO_ROOT, 'tools/quest-site.mjs'), 'utf8');
		assert.equal(questSite.split('export const QUEST_ON_SITE = false;').length, 2, 'quest-site.mjs states QUEST_ON_SITE once');
		writeFileSync(join(toolsDir, 'quest-site.mjs'), questSite
			.replace('export const QUEST_ON_SITE = false;', `export const QUEST_ON_SITE = ${on};`)
			.replace(`sha256CertFingerprint: '${QUEST_APP_LINK.sha256CertFingerprint}'`, `sha256CertFingerprint: '${fingerprint}'`));
		const twaPath = join(repoDir, 'quest/twa-manifest.json'), twa = JSON.parse(readFileSync(twaPath, 'utf8'));
		twa.fingerprints[0].value = fingerprint;
		writeFileSync(twaPath, JSON.stringify(twa, null, 2) + '\n');

		writeFileSync(join(repoDir, 'images/jxl/v7/jobs/run.html'), '<!doctype html><title>jxl job</title>\n');
		mkdirSync(join(repoDir, 'shell/fonts'), {recursive: true});
		writeFileSync(join(repoDir, 'shell/fonts/fonts.css'), '');
		writeFileSync(join(repoDir, 'door-worker.js'), `export const SITE_PAGES = { '/': { image: 'og.png' }, '/watercolor': { image: 'og-watercolor.png' } };\n`);
		writeFileSync(join(toolsDir, 'release-resources.mjs'), `export async function prepareSiteResources() { return []; }\nexport async function writeResourceEntries() {}\n`);
		writeFileSync(join(toolsDir, 'discovery.mjs'), `export const REGISTRY_AUTH = 'ok';\nexport const aiCatalog = () => ({});\nexport const mcpWellKnown = () => ({});\nexport const agentsGuide = () => '# Agents\\n';\n`);
		writeFileSync(join(toolsDir, 'current-discovery-text.mjs'), `export const currentDiscoveryText = text => text;\n`);
		writeFileSync(join(toolsDir, 'door-assets.mjs'), [
			`export const DOOR_ASSET_NAMES = ['door.js'];`,
			`export const GUIDE_ASSET_NAMES = ['guide.md'];`,
			`export async function readGuides() { return []; }`,
			`export async function writeDoorAssets() { return []; }`,
			`export function siteRuntimeFiles() { return ['rapier-editor-0123456789abcdef.txt']; }`,
			`export function siteRuntimePins() { return [{ file: 'rapier-editor-0123456789abcdef.txt', integrity: 'sha384-test' }]; }`,
		].join('\n') + '\n');

		const existingAndroidStatements = [
			{
				relation: ['delegate_permission/common.handle_all_urls'],
				target: {
					namespace: 'android_app',
					package_name: familyProduct('android-rapier').identity.id,
					sha256_cert_fingerprints: ['11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00'],
				},
			},
			{
				relation: ['delegate_permission/common.handle_all_urls'],
				target: {
					namespace: 'android_app',
					package_name: familyProduct('android-watercolor').identity.id,
					sha256_cert_fingerprints: ['AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99'],
				},
			},
		];
		writeFileSync(
			join(toolsDir, 'app-links.mjs'),
			`export function assetLinks() { return Object.freeze(${JSON.stringify(existingAndroidStatements)}); }\n`
		);
		writeFileSync(join(toolsDir, 'place-manifests.mjs'), `export async function writePlaceManifests() {}\n`);
		writeFileSync(join(toolsDir, 'gallery-page.mjs'), `export async function writeGalleryPage() {}\n`);
		writeFileSync(join(toolsDir, 'svg-page.mjs'), `export async function writeSvgPage() {}\n`);
		writeFileSync(join(toolsDir, 'style-text.mjs'), `export const inlineFonts = css => css;\n`);
		writeFileSync(join(toolsDir, 'not-found-page.mjs'), `export async function writeNotFoundPage() {}\n`);

		const stageMod = await import(pathToFileURL(join(toolsDir, 'stage-site.mjs')).href);

		for (const file of stageMod.SITE_FILES) {
			if (file === 'sitemap.xml') writeFileSync(join(siteSrc, file), '<urlset></urlset>\n');
			else if (file === '.assetsignore') cpSync(join(REPO_ROOT, '.assetsignore'), join(siteSrc, file));
			else writeFileSync(join(siteSrc, file), `stub:${file}\n`);
		}
		writeFileSync(join(siteSrc, 'rapier-editor-0123456789abcdef.txt'), 'editor-runtime');
		writeFileSync(join(siteSrc, 'dist/BUILD.json'), JSON.stringify({builtAt: '2026-11-27T00:00:00Z'}));

		await stageMod.stageSiteFiles(siteSrc, outDir, '2026-11-27');
		const questMod = await import(pathToFileURL(join(toolsDir, 'quest-site.mjs')).href);
		return {outDir, stageMod, questMod, existingAndroidStatements};
	}
}

test('4. tools/stage-site.mjs stages /quest/paper.html, every module it imports, icons, and merged .well-known/assetlinks.json once on', async () => {
	const tmp = makeTempDir('rapier-stage-site-test-');
	try {
		const {outDir, stageMod, questMod, existingAndroidStatements} = await stageFixture(tmp, {on: true, fingerprint: REAL_FINGERPRINT});

		assert.equal(existsSync(join(outDir, 'quest/paper.html')), true);
		const importedModules = verifyStagedHtmlModuleGraph(outDir, 'quest/paper.html');
		assert.equal(importedModules.includes('quest/paper.mjs'), true);
		assert.equal(importedModules.includes('quest/xr.mjs'), true);
		assert.equal(importedModules.includes('quest/poses.mjs'), true);
		assert.equal(importedModules.includes('quest/unlock.mjs'), true);
		const walk = walkQuestEngine(REPO_ROOT);
		for (const drawFile of walk.files) {
			assert.equal(importedModules.includes(`draw/${drawFile}`), true, `paper.html graph includes draw/${drawFile}`);
			assert.equal(existsSync(join(outDir, 'draw', drawFile)), true, `staged out/draw/${drawFile} exists`);
		}
		assert.equal(readdirSync(join(outDir, 'draw')).length, walk.files.length);

		const stagedQuestFiles = readdirSync(join(outDir, 'quest')).sort();
		assert.deepEqual(stagedQuestFiles, [...QUEST_SITE_FILES].sort());
		assert.equal(existsSync(join(outDir, 'quest/twa-manifest.json')), false);
		assert.equal(existsSync(join(outDir, 'quest/PACKAGING.md')), false);
		assert.equal(existsSync(join(outDir, 'quest/unlock.test.mjs')), false);

		const ignoreText = readFileSync(join(outDir, '.assetsignore'), 'utf8');
		for (const file of QUEST_STUDIO_FILES) {
			assert.equal(existsSync(join(outDir, 'quest', file)), true);
			assert.equal(stageMod.assetIgnored(ignoreText, `quest/${file}`), false);
		}
		for (const file of walk.files) {
			assert.equal(stageMod.assetIgnored(ignoreText, `draw/${file}`), false);
		}

		const assetLinksOut = JSON.parse(readFileSync(join(outDir, '.well-known/assetlinks.json'), 'utf8'));
		assert.equal(Array.isArray(assetLinksOut), true);
		assert.equal(assetLinksOut.length, existingAndroidStatements.length + 1);
		assert.deepEqual(assetLinksOut.slice(0, existingAndroidStatements.length), existingAndroidStatements);
		assert.deepEqual(assetLinksOut.at(-1), questMod.questAssetLink());
		assert.equal(assetLinksOut.at(-1).target.package_name, familyProduct('meta-watercolor').identity.id);
		assert.deepEqual(assetLinksOut.at(-1).target.sha256_cert_fingerprints, [REAL_FINGERPRINT]);
	} finally {
		rmSync(tmp, {recursive: true, force: true});
	}
});

test('5. While off, and while the fingerprint is a placeholder, the site carries no /quest/, no /draw/ and no Quest statement', async () => {
	const tmp = makeTempDir('rapier-stage-site-off-');
	try {
		const {outDir, existingAndroidStatements} = await stageFixture(tmp, {on: false, fingerprint: QUEST_APP_LINK.sha256CertFingerprint});
		assert.equal(existsSync(join(outDir, 'quest')), false);
		assert.equal(existsSync(join(outDir, 'draw')), false);
		assert.deepEqual(JSON.parse(readFileSync(join(outDir, '.well-known/assetlinks.json'), 'utf8')), existingAndroidStatements);
	} finally {
		rmSync(tmp, {recursive: true, force: true});
	}
	const tmp2 = makeTempDir('rapier-stage-site-placeholder-');
	try {
		const {outDir, existingAndroidStatements} = await stageFixture(tmp2, {on: true, fingerprint: QUEST_APP_LINK.sha256CertFingerprint});
		assert.equal(existsSync(join(outDir, 'quest/paper.html')), true);
		assert.deepEqual(JSON.parse(readFileSync(join(outDir, '.well-known/assetlinks.json'), 'utf8')), existingAndroidStatements);
	} finally {
		rmSync(tmp2, {recursive: true, force: true});
	}
});

test('6. The live site rules serve /quest/: its own policy loads scripts and its worker from the origin, and a deploy uploads it', async () => {
	const headers = readFileSync(join(REPO_ROOT, '_headers'), 'utf8');
	const block = /^\/quest\/\*\n((?:  .*\n)+)/m.exec(headers);
	assert.ok(block, '_headers has a /quest/* section');
	assert.match(block[1], /^  ! Content-Security-Policy$/m, 'it replaces the site policy, whose script-src has no self');
	const policy = /^  Content-Security-Policy: (.*)$/m.exec(block[1])[1];
	for (const directive of ["script-src 'self'", "worker-src 'self'", "manifest-src 'self'", "connect-src 'self'"]) assert.ok(policy.includes(directive), directive);
	assert.ok(!/'unsafe-inline'[^;]*;/.test(policy.split(';').find(part => part.trim().startsWith('script-src')) + ';'), 'no inline script');
	const {assetIgnored} = await import(pathToFileURL(join(REPO_ROOT, 'tools/stage-site.mjs')).href);
	const ignore = readFileSync(join(REPO_ROOT, '.assetsignore'), 'utf8');
	const {questStagedPaths} = await import(pathToFileURL(join(REPO_ROOT, 'tools/quest-site.mjs')).href);
	for (const file of questStagedPaths(walkQuestEngine(REPO_ROOT))) assert.equal(assetIgnored(ignore, file), false, file);
	assert.equal(assetIgnored(ignore, 'quest-private/x'), true);
});
