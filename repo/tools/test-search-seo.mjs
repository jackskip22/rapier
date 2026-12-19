#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {access, readFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DOORS, GUIDES, SITE_PAGES, doorAssetPath, doorHead, doorMarkdown, doorPage, llmsTxt, pageData, robotsTxt} from '../door-worker.js';
import {doorPage as legacyDoorPage} from './door-worker-legacy.mjs';
import {seoDoorSections, seoSection} from './seo-page.mjs';
import {privateWordHits} from '../../handover/tools/publication-private-words.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'https://rapier.website';
const stagedDir = process.argv[2] ? resolve(process.argv[2]) : null;

const WATERCOLOR_TITLE = 'Free realistic watercolor painting online | Rapier Watercolor';
const WATERCOLOR_DESCRIPTION = 'Paint real watercolor in your browser with simulated fluid and painting studio. Free, no account, no ads. Use real pigments and watercolor techniques with spectral color mixing. Choose your canvas texture and export paintings with transparent backgrounds in multiple formats.';
const WATERCOLOR_H1 = 'Realistic watercolor painting online';
const DROPPED_LOCALIZED = ['/watercolor-ja', '/paint-es', '/paint-pt', '/draw-es', '/draw-pt'];

const [
	engineSource,
	uiHtml,
	siteHead,
	headersText,
	redirectsText,
	assetsIgnoreText,
	wranglerText,
	sitemapText,
	llmsText,
	robotsText,
	drawDoorSource,
	watercolorPageSource,
	partsSource,
	platformSource,
] = await Promise.all([
	readFile(join(REPO, 'editor/engine.js'), 'utf8'),
	readFile(join(REPO, 'editor/ui.html'), 'utf8'),
	readFile(join(REPO, 'editor/site-head.html'), 'utf8'),
	readFile(join(REPO, '_headers'), 'utf8'),
	readFile(join(REPO, '_redirects'), 'utf8'),
	readFile(join(REPO, '.assetsignore'), 'utf8'),
	readFile(join(REPO, 'wrangler.jsonc'), 'utf8'),
	readFile(join(REPO, 'sitemap.xml'), 'utf8'),
	readFile(join(REPO, 'llms.txt'), 'utf8'),
	readFile(join(REPO, 'robots.txt'), 'utf8'),
	readFile(join(REPO, 'draw/door.js'), 'utf8'),
	readFile(join(REPO, 'draw/watercolor-page.js'), 'utf8'),
	readFile(join(REPO, 'shell/parts.js'), 'utf8'),
	readFile(join(REPO, 'shell/platform.js'), 'utf8'),
]);

const doorSections = seoDoorSections(engineSource, uiHtml);
const syntheticHead = '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="UTF-8">\n<title>Rapier: Free Online Markdown Editor</title>\n' + siteHead.trimEnd();
const syntheticTemplates = Object.entries(doorSections).map(([path, section]) => {
	const name = 'RAPIER_DOOR_' + path.slice(1).toUpperCase();
	return '<!-- ' + name + '_BEGIN -->\n<template>' + section + '</template>\n<!-- ' + name + '_END -->';
}).join('\n');
const syntheticPage = Buffer.from(syntheticHead + '\n</head>\n<body>\n<!-- RAPIER_SEO_BEGIN -->\n' + seoSection() + '\n' + syntheticTemplates + '\n<!-- RAPIER_SEO_END -->\n</body>\n</html>\n');

{
	const agents = GUIDES['/agents'];
	assert.ok(agents.title.length <= 60, '/agents title <= 60 chars: ' + agents.title.length);
	assert.ok(agents.description.length <= 160, '/agents description <= 160 chars: ' + agents.description.length);
	assert.ok(!/WebMCP and one-file HTML/i.test(agents.title), '/agents title avoids jargon pile-up');
	assert.ok(/MCP/i.test(agents.title) && /Markdown/i.test(agents.title), '/agents title names Markdown and MCP');
	assert.ok(!agents.title.includes(';') && !agents.description.includes(';'), '/agents metadata has no semicolons');
}

{
	const pdf = DOORS['/markdown-to-pdf'];
	assert.ok(pdf.title.length <= 60, '/markdown-to-pdf title <= 60 chars: ' + pdf.title.length);
	assert.ok(pdf.description.length <= 160, '/markdown-to-pdf description <= 160 chars: ' + pdf.description.length);
	assert.match(pdf.title, /\.md/i);
	assert.match(pdf.title, /no signup/i);
	assert.match(pdf.description, /clickable links/i);
	assert.match(pdf.description, /page numbers/i);
	assert.ok(pdf.features.length >= 6, '/markdown-to-pdf carries featureList');
	const homeHtml = seoSection();
	const pdfHtml = doorSections['/markdown-to-pdf'];
	const pdfMd = doorMarkdown('/markdown-to-pdf');
	const pdfGraph = pageData('/markdown-to-pdf')['@graph'];
	const pdfApp = pdfGraph.find(node => node['@type'] === 'WebApplication');
	assert.deepEqual(pdfApp.featureList, pdf.features, '/markdown-to-pdf JSON-LD featureList matches door.features');
	for (const [label, text] of [['HTML', pdfHtml], ['Markdown', pdfMd]]) {
		assert.match(text, /clickable/i, label + ' answers clickable links');
		assert.match(text, /pagestyle:\s*plain/i, label + ' documents pagestyle: plain');
		assert.match(text, /custom running header/i, label + ' states header/footer scope honestly');
		assert.match(text, /no signup|sign up|account/i, label + ' answers no signup');
		assert.match(text, /<h2>Features<\/h2>|## Features/, label + ' renders features list');
	}
	assert.match(homeHtml, /clickable links/i, 'home guide mentions clickable links for Markdown to PDF');
	assert.match(homeHtml, /no signup/i, 'home guide mentions no signup for Markdown to PDF');
}

{
	const jxl = DOORS['/jxl'];
	assert.ok(jxl.title.length <= 60, '/jxl title <= 60 chars: ' + jxl.title.length);
	assert.ok(jxl.description.length <= 160, '/jxl description <= 160 chars: ' + jxl.description.length);
	assert.match(jxl.description, /nothing uploaded/i);
	assert.match(jxl.description, /\.jxl/i);
	for (const path of ['/markdown-to-word', '/word-to-markdown', '/pdf-to-markdown']) {
		assert.ok(Array.isArray(DOORS[path].features) && DOORS[path].features.length >= 4, path + ' carries featureList');
		const app = pageData(path)['@graph'].find(node => node['@type'] === 'WebApplication');
		assert.deepEqual(app.featureList, DOORS[path].features, path + ' JSON-LD featureList matches');
	}
	for (const standalone of ['/rapier.html', '/rapier-reader.html', '/rapier-bench.html', '/bench']) {
		const block = new RegExp('^' + standalone.replace('.', '\\.') + '\\n(?:  [^\\n]+\\n)*  X-Robots-Tag: noindex\\b', 'm');
		assert.match(headersText, block, '_headers sets X-Robots-Tag: noindex on ' + standalone);
	}
	for (const publicPath of ['/', '/jxl', '/watercolor', '/markdown-to-pdf']) {
		const block = new RegExp('^' + publicPath.replace('/', '\\/') + '\\n(?:  [^\\n]+\\n)*  X-Robots-Tag: noindex\\b', 'm');
		assert.doesNotMatch(headersText, block, '_headers does not noindex ' + publicPath);
	}
}

{
	const wc = DOORS['/watercolor'];
	assert.equal(wc.title, WATERCOLOR_TITLE, '/watercolor exact title');
	assert.equal(wc.description, WATERCOLOR_DESCRIPTION, '/watercolor exact owner description');
	assert.equal(wc.h1, WATERCOLOR_H1, '/watercolor exact h1');
	assert.ok(!wc.title.includes(';') && !wc.description.includes(';') && !wc.h1.includes(';'), '/watercolor metadata has no semicolons');

	const head = doorHead(syntheticHead, '/watercolor');
	assert.ok(head, '/watercolor doorHead succeeds');
	assert.equal(/<title>([^<]*)<\/title>/.exec(head)?.[1], WATERCOLOR_TITLE, '/watercolor <title>');
	assert.equal(/<meta name="description" content="([^"]*)">/.exec(head)?.[1], WATERCOLOR_DESCRIPTION, '/watercolor meta description');
	assert.equal(/<meta property="og:title" content="([^"]*)">/.exec(head)?.[1], WATERCOLOR_TITLE, '/watercolor og:title');
	assert.equal(/<meta property="og:description" content="([^"]*)">/.exec(head)?.[1], WATERCOLOR_DESCRIPTION, '/watercolor og:description');
	assert.equal(/<meta name="twitter:title" content="([^"]*)">/.exec(head)?.[1], WATERCOLOR_TITLE, '/watercolor twitter:title');
	assert.equal(/<meta name="twitter:description" content="([^"]*)">/.exec(head)?.[1], WATERCOLOR_DESCRIPTION, '/watercolor twitter:description');
	assert.doesNotMatch(head, /hreflang/i, '/watercolor head has no hreflang');

	const graph = pageData('/watercolor')['@graph'];
	const webpage = graph.find(node => node['@type'] === 'WebPage');
	const app = graph.find(node => node['@type'] === 'WebApplication');
	assert.equal(webpage.name, WATERCOLOR_TITLE, '/watercolor JSON-LD WebPage.name');
	assert.equal(webpage.description, WATERCOLOR_DESCRIPTION, '/watercolor JSON-LD WebPage.description');
	assert.equal(webpage.inLanguage, 'en', '/watercolor JSON-LD inLanguage');
	assert.equal(app.name, WATERCOLOR_H1, '/watercolor JSON-LD WebApplication.name');
	assert.equal(app.description, WATERCOLOR_DESCRIPTION, '/watercolor JSON-LD WebApplication.description');
	assert.equal(app.applicationCategory, 'DesignApplication', '/watercolor DesignApplication category');

	assert.ok(doorSections['/watercolor'].includes('<h1>' + WATERCOLOR_H1 + '</h1>'), '/watercolor HTML section h1');
	const wcMd = doorMarkdown('/watercolor');
	assert.ok(wcMd.includes('# ' + WATERCOLOR_H1 + '\n'), '/watercolor Markdown h1');
	assert.ok(wcMd.includes('description: "' + WATERCOLOR_DESCRIPTION + '"'), '/watercolor Markdown description');
	assert.ok(llmsText.includes('- [Watercolor](' + ORIGIN + '/watercolor): ' + WATERCOLOR_DESCRIPTION), 'llms.txt carries exact /watercolor description');
}

{
	assert.equal(robotsText, robotsTxt(), 'robots.txt matches door-worker.js');
	assert.equal(llmsText, llmsTxt(), 'llms.txt matches door-worker.js');

	for (const path of Object.keys(DOORS)) {
		const live = Buffer.from(doorPage(syntheticPage, path));
		const legacy = Buffer.from(legacyDoorPage(syntheticPage, path));
		assert.ok(live.equals(legacy), path + ': door-worker.js matches door-worker-legacy.mjs');
		const head = doorHead(syntheticHead, path);
		assert.ok(head, path + ' doorHead succeeds');
		assert.doesNotMatch(head, /<link rel="alternate" hreflang=/i, path + ' has no hreflang link');
		assert.equal(pageData(path)['@graph'].find(node => node['@type'] === 'WebPage').inLanguage, 'en', path + ' is English');
	}

	assert.doesNotMatch(sitemapText, /<lastmod>/, 'sitemap.xml carries no <lastmod>');
	assert.doesNotMatch(sitemapText, /xhtml:link|hreflang|xmlns:xhtml/i, 'sitemap.xml carries no hreflang alternates');
	const locs = [...sitemapText.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
	const expectedUrls = ['/', ...Object.keys(SITE_PAGES)].map(path => ORIGIN + path);
	assert.deepEqual([...locs].sort(), expectedUrls.sort(), 'sitemap.xml matches SITE_PAGES exactly');
	assert.equal(new Set(locs).size, locs.length, 'sitemap.xml has no duplicate URLs');

	const wrangler = JSON.parse(wranglerText.replace(/^\s*\/\/.*$/gm, ''));
	const workerFirst = wrangler.assets.run_worker_first;
	assert.equal(workerFirst.includes('/'), false, 'wrangler.jsonc run_worker_first excludes /');
	for (const path of Object.keys(SITE_PAGES)) {
		assert.equal(workerFirst.includes(path), false, 'wrangler.jsonc run_worker_first excludes static page ' + path);
		assert.equal(workerFirst.includes(path + '/'), false, 'wrangler.jsonc run_worker_first excludes trailing slash ' + path + '/');
	}
	for (const path of [...Object.keys(DOORS), ...Object.keys(GUIDES)]) {
		const asset = doorAssetPath(path);
		assert.match(redirectsText, new RegExp('^' + path + '/ ' + path + ' 308$', 'm'), '_redirects 308 for ' + path);
		assert.match(redirectsText, new RegExp('^' + path + ' ' + asset + ' 200$', 'm'), '_redirects 200 for ' + path);
		assert.ok(assetsIgnoreText.split('\n').includes('!' + asset), '.assetsignore admits ' + asset);
	}

	for (const dropped of DROPPED_LOCALIZED) {
		assert.equal(dropped in DOORS, false, dropped + ' removed from DOORS');
		assert.equal(dropped in SITE_PAGES, false, dropped + ' removed from SITE_PAGES');
		assert.equal(redirectsText.includes(dropped), false, dropped + ' removed from _redirects');
		assert.equal(assetsIgnoreText.includes(doorAssetPath(dropped)), false, dropped + ' removed from .assetsignore');
		assert.equal(sitemapText.includes(dropped), false, dropped + ' removed from sitemap.xml');
		assert.equal(llmsText.includes(dropped), false, dropped + ' removed from llms.txt');
		assert.equal(workerFirst.includes(dropped), false, dropped + ' absent from wrangler.jsonc');
	}

	const readRegex = (source, prefix) => {
		const match = new RegExp(prefix + '\\/((?:\\\\.|[^/\\\\])+)\\/').exec(source);
		assert.ok(match, 'found regex after ' + prefix);
		return new RegExp(match[1]);
	};
	const drawDoorRegex = readRegex(drawDoorSource, 'const path = ');
	const bareLaunchRegex = readRegex(drawDoorSource, '!');
	const watercolorPageRegex = readRegex(watercolorPageSource, "RAPIER_DRAW_DOOR_AT_BIRTH === 'watercolor' && ");
	const placeManifestRegex = readRegex(platformSource, 'var place = ');
	const engineTitleRegex = readRegex(engineSource, '_rapierIsBuiltInWelcomeDocument\\(\\) \\|\\| ');
	for (const dropped of DROPPED_LOCALIZED) {
		assert.equal(drawDoorRegex.test(dropped), false, 'draw/door.js rejects ' + dropped);
		assert.equal(bareLaunchRegex.test(dropped), false, '_rapierBareLaunch rejects ' + dropped);
		assert.equal(watercolorPageRegex.test(dropped), false, 'draw/watercolor-page.js rejects ' + dropped);
		assert.equal(placeManifestRegex.test(dropped), false, 'shell/platform.js manifest regex rejects ' + dropped);
		assert.equal(engineTitleRegex.test(dropped), false, 'editor/engine.js title regex rejects ' + dropped);
		assert.equal(partsSource.includes("'" + dropped + "'"), false, 'shell/parts.js drops ' + dropped);
	}
	assert.equal(platformSource.includes('ja|es|pt'), false, 'shell/platform.js has no -ja/-es/-pt regex');
	assert.equal(drawDoorRegex.exec('/watercolor')?.[1], 'watercolor');
	assert.equal(watercolorPageRegex.test('/watercolor'), true);
	assert.equal(placeManifestRegex.exec('/watercolor')?.[1], 'watercolor');
	assert.equal(engineTitleRegex.test('/watercolor'), true);
}

for (const rel of ['repo/door-worker.js', 'repo/llms.txt', 'repo/sitemap.xml', 'repo/_headers', 'repo/_redirects', 'repo/tools/seo-page.mjs']) {
	const content = await readFile(join(REPO, '..', rel), 'utf8');
	const hits = privateWordHits('site', content, rel);
	assert.deepEqual(hits, [], rel + ' has private-word hits: ' + JSON.stringify(hits));
}

if (stagedDir) {
	const indexBytes = await readFile(join(stagedDir, 'index.html'));
	assert.ok(indexBytes.length < 500_000, 'staged index.html under 500 KB crawl ceiling (' + indexBytes.length + ' B)');
	for (const dropped of DROPPED_LOCALIZED) {
		const droppedFile = join(stagedDir, doorAssetPath(dropped).slice(1));
		await assert.rejects(access(droppedFile), 'staged site omits dropped ' + droppedFile);
	}
	for (const path of ['/watercolor', '/markdown-to-pdf', '/jxl', '/markdown-to-word', '/word-to-markdown', '/pdf-to-markdown', '/paint', '/draw', '/agents']) {
		const file = doorAssetPath(path).slice(1);
		const html = await readFile(join(stagedDir, file), 'utf8');
		const head = html.slice(0, html.indexOf('<!-- RAPIER_SEO_END -->'));
		const door = SITE_PAGES[path];
		assert.doesNotMatch(head, /hreflang/i, 'staged ' + file + ' has no hreflang');
		assert.ok(head.includes('<title>' + door.title.replace(/&/g, '&amp;') + '</title>'), 'staged ' + file + ' title');
		assert.ok(head.includes('<meta name="description" content="' + door.description.replace(/&/g, '&amp;') + '">'), 'staged ' + file + ' description');
		assert.ok(head.includes('<meta property="og:description" content="' + door.description.replace(/&/g, '&amp;') + '">'), 'staged ' + file + ' og:description');
		assert.ok(head.includes('<link rel="canonical" href="' + ORIGIN + path + '">'), 'staged ' + file + ' canonical');
		if (path === '/watercolor') {
			assert.ok(html.includes('<h1>' + WATERCOLOR_H1 + '</h1>'), 'staged door-watercolor.html h1');
		}
		if (path === '/markdown-to-pdf') {
			assert.match(html, /clickable links/i, 'staged /markdown-to-pdf mentions clickable links');
			assert.match(html, /pagestyle:\s*plain/i, 'staged /markdown-to-pdf documents pagestyle: plain');
		}
		if (DOORS[path]) {
			const stagedBytes = Buffer.from(html);
			assert.ok(stagedBytes.length < 500_000, 'staged ' + file + ' under 500 KB crawl ceiling (' + stagedBytes.length + ' B)');
		}
	}
	console.log('search-seo: all source + staged checks passed (' + stagedDir + ')');
} else {
	console.log('search-seo: all source checks passed');
}
