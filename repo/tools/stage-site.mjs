// SPDX-License-Identifier: AGPL-3.0-only
import {existsSync} from 'node:fs';
import {cp, mkdir, readFile, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {SITE_PAGES} from '../door-worker.js';
import {prepareSiteResources, writeResourceEntries} from './release-resources.mjs';
import {aiCatalog, agentsGuide, mcpWellKnown, serverCard, REGISTRY_AUTH} from './discovery.mjs';
import {currentDiscoveryText} from './current-discovery-text.mjs';
import {DOOR_ASSET_NAMES, GUIDE_ASSET_NAMES, readGuides, writeDoorAssets, siteRuntimeFiles} from './door-assets.mjs';
import {assetLinks as appAssetLinks} from './app-links.mjs';
import {OTHER_SYNC} from '../notes/sync-config.mjs';
import {QUEST_ON_SITE, questAssetLinks, questStagedPaths, stageQuestSite} from './quest-site.mjs';
import {writePlaceManifests} from './place-manifests.mjs';
import {writeGalleryPage} from './gallery-page.mjs';
import {writeSvgPage} from './svg-page.mjs';
import {writeNotFoundPage} from './not-found-page.mjs';
import {inlineFonts} from './style-text.mjs';

const SOURCE = join(dirname(fileURLToPath(import.meta.url)), '..');

export function assetLinks(existing = appAssetLinks(), quest = questAssetLinks()) {
	return [...existing, ...quest];
}

export const SITE_FILES = Object.freeze(['index.html', 'rapier.html', 'rapier-reader.html', 'rapier-bench.html', 'sw.js', 'manifest.json', 'icon-192.png', 'icon-512.png', 'icon-64.png',
	...new Set(['og.png', ...Object.values(SITE_PAGES).map(page => page.image).filter(Boolean)]),
	'watercolor-painting.png', '_headers',
	'_redirects', 'llms.txt', 'robots.txt', 'sitemap.xml', 'AGENT-TOOLS.json', '.assetsignore', 'drive-picker.html', 'sync-return.html', 'plain-storage.html', 'feedback.html', 'embed.html', 'embed-sw.js']);

export async function stageSiteFiles(root, out, builtAt, resources = null, target = undefined) {
	if (!/^\d{4}-\d{2}-\d{2}/.test(String(builtAt || ''))) throw new Error('refused: the build receipt carries no date');
	resources ??= await prepareSiteResources({root});
	await mkdir(out, {recursive: true});
	const fontsPath = join(SOURCE, 'shell/fonts/fonts.css');
	const pageFonts = existsSync(fontsPath) ? inlineFonts(await readFile(fontsPath, 'utf8'), 'shell/fonts/fonts.css') : '';
	for (const file of SITE_FILES) {
		if (file === 'llms.txt') await writeFile(join(out, file), currentDiscoveryText(await readFile(join(root, file), 'utf8'), file, target));
		else if (file === 'embed.html' && pageFonts) await writeFile(join(out, file), (await readFile(join(root, file), 'utf8')).replace('/* RAPIER_FONTS */', () => pageFonts));
		else await cp(join(root, file), join(out, file));
	}
	await mkdir(join(out, 'docs'), {recursive: true});
	const jobHtml = existsSync(join(root, 'images/jxl/v7/jobs/run.html')) ? join(root, 'images/jxl/v7/jobs/run.html') : join(SOURCE, 'images/jxl/v7/jobs/run.html');
	if (existsSync(jobHtml)) await cp(jobHtml, join(out, 'docs/jxl-job.html'));
	const runtimes = siteRuntimeFiles(await readFile(join(root, 'index.html'), 'utf8'));
	if (!runtimes.length) throw new Error('refused: the site page names no editor runtime file');
	for (const runtime of runtimes) await cp(join(root, runtime), join(out, runtime));
	await writeResourceEntries(out, resources);
	await writePlaceManifests(root, out);
	await writeGalleryPage(SOURCE, out);
	await writeSvgPage(SOURCE, out);
	await writeNotFoundPage(SOURCE, out);
	if (QUEST_ON_SITE) {
		const ignore = await readFile(join(out, '.assetsignore'), 'utf8');
		for (const file of questStagedPaths(await stageQuestSite(SOURCE, out))) if (assetIgnored(ignore, file))
			throw new Error('refused: .assetsignore leaves out ' + file + ', so a deploy would not upload it');
	}
	await writeFile(join(out, 'fonts.css'), inlineFonts(await readFile(join(SOURCE, 'shell/fonts/fonts.css'), 'utf8'), 'shell/fonts/fonts.css'));
	if (/<lastmod>/.test(await readFile(join(out, 'sitemap.xml'), 'utf8'))) throw new Error('refused: the sitemap must carry no build-stamped dates');
	await mkdir(join(out, '.well-known'), {recursive: true});
	await writeFile(join(out, '.well-known/ai-catalog.json'), JSON.stringify(aiCatalog(target), null, 2) + '\n');
	await writeFile(join(out, '.well-known/mcp.json'), JSON.stringify(mcpWellKnown(target), null, 2) + '\n');
	await mkdir(join(out, '.well-known/mcp'), {recursive: true});
	await writeFile(join(out, '.well-known/mcp/server-card.json'), JSON.stringify(serverCard(target), null, 2) + '\n');
	await writeFile(join(out, 'AGENTS.md'), agentsGuide(target));
	await writeFile(join(out, '.well-known/mcp-registry-auth'), REGISTRY_AUTH);
	await writeFile(join(out, '.well-known/assetlinks.json'), JSON.stringify(assetLinks(), null, 2) + '\n');
	await writeFile(join(out, '.well-known/microsoft-identity-association.json'), JSON.stringify({associatedApplications: [{applicationId: OTHER_SYNC.onedrive.clientId}]}) + '\n');
	const pageBytes = await readFile(join(out, 'index.html'));
	const receipt = JSON.parse(await readFile(join(root, 'dist/BUILD.json'), 'utf8'));
	let firstPaint = null;
	if (receipt.firstPaint?.current) {
		firstPaint = JSON.parse(await readFile(join(root, 'editor/first-paint.json'), 'utf8'));
		if (firstPaint.key !== receipt.firstPaint.key) throw new Error('The site pictures changed since the build');
	}
	let firstScreen = null;
	if (receipt.firstScreen?.current) {
		firstScreen = JSON.parse(await readFile(join(root, 'editor/first-screen.json'), 'utf8'));
		if (firstScreen.key !== receipt.firstScreen.key) throw new Error('The early first screens changed since the build');
	}
	const marked = pageBytes.includes('<!-- RAPIER_SEO_BEGIN -->');
	const guides = marked ? await readGuides(join(root, '../docs'), (text, file) => currentDiscoveryText(text, file, target)) : null;
	const written = await writeDoorAssets(out, pageBytes, guides, firstPaint, firstScreen);
	if ((marked ? DOOR_ASSET_NAMES.length + GUIDE_ASSET_NAMES.length : 0) !== written.length)
		throw new Error('refused: the site page did not publish exactly its door files');
	const ignore = await readFile(join(out, '.assetsignore'), 'utf8');
	for (const file of runtimes) if (assetIgnored(ignore, file))
		throw new Error('refused: .assetsignore leaves out ' + file + ', so a deploy would not upload it');
}

export function assetIgnored(text, file) {
	let ignored = false;
	for (const raw of text.split('\n')) {
		const line = raw.trim();
		if (!line || line.startsWith('#')) continue;
		const keep = line.startsWith('!'), pattern = keep ? line.slice(1) : line;
		const anchored = pattern.startsWith('/'), body = pattern.replace(/^\//, '').replace(/\/$/, '');
		const glob = body.split('**').map(part => part.split('*').map(piece => piece.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*');
		if (new RegExp('^' + (anchored ? '' : '(?:.*/)?') + glob + '(?:/.*)?$').test(file)) ignored = !keep;
	}
	return ignored;
}

export async function stageDocumentation(docs, out, files) {
	await mkdir(join(out, 'docs'), {recursive: true});
	for (const file of files.filter(file => file.endsWith('.md'))) {
		const source = (await readFile(join(docs, file), 'utf8'))
			.replace(/\]\(\.\.\/site\//g, '](https://rapier.website/')
			.replace(/\]\(\.\.\/src\//g, '](https://github.com/jackskip22/rapier/blob/main/src/')
			.replace(/\]\(\.\.\/LICENSE\)/g, '](https://github.com/jackskip22/rapier/blob/main/LICENSE)');
		await writeFile(join(out, 'docs', file), source);
	}
}
