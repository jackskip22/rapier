// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import worker, {
	DOORS,
	GUIDES,
	ROBOTS_POLICY,
	SITE_PAGES,
	STANDALONE,
	canonicalizeGuideMarkdown,
	doorAssetPath,
	doorHead,
	doorPage,
	llmsTxt,
	pageData,
	prefersMarkdown,
	publishedGuideHtml,
	readGuideText,
	readSeoPrefix,
	robotsTxt,
	sheetHtmlToMarkdown,
} from '../door-worker.js';
import {commercialPage} from './commercial-page.mjs';
import {CURRENT_DOOR, MCP_DOOR, mcpServer} from './discovery.mjs';
import {currentDiscoveryText} from './current-discovery-text.mjs';
import {guideSection} from './seo-page.mjs';
const CONTENT_SIGNALS = ROBOTS_POLICY.contentSignals;

const repo = fileURLToPath(new URL('..', import.meta.url));
const ORIGIN = 'https://rapier.website';
const BUDGET_MS = 5;
const LLMS_PLAY = 'https://play.google.com/store/apps/details?id=app.rapier&referrer=utm_source%3Dllms';

const escapeHtml = value => String(value)
	.replace(/&/g, '&amp;')
	.replace(/</g, '&lt;')
	.replace(/>/g, '&gt;')
	.replace(/"/g, '&quot;');

function extractOverlaySheet(uiHtml, id) {
	const marker = 'id="' + id + '"';
	const at = uiHtml.indexOf(marker);
	assert.ok(at >= 0, id + ' present in editor/ui.html');
	const templateStart = uiHtml.indexOf('<template data-rapier-later>', at);
	const templateEnd = uiHtml.indexOf('</template>', templateStart);
	assert.ok(templateStart > at && templateEnd > templateStart, id + ' template present');
	return uiHtml.slice(templateStart + '<template data-rapier-later>'.length, templateEnd).trim();
}

function renderSeoSection(path, uiHtml) {
	const door = SITE_PAGES[path];
	if (path === '/privacy') {
		return '<section id="rapier-seo"><h1>' + escapeHtml(door.name) + '</h1><article>' + extractOverlaySheet(uiHtml, 'privacy-overlay') + '</article></section>';
	}
	if (path === '/commercial') {
		const configured = commercialPage(uiHtml, {
			commercial: 'https://buy.stripe.com/test_commercial',
			whiteLabel: 'https://buy.stripe.com/test_whitelabel',
			agreement: 'https://rapier.website/docs/commercial-agreement.md',
		});
		return '<section id="rapier-seo"><h1>' + escapeHtml(door.name) + '</h1><article>' + extractOverlaySheet(configured, 'commercial-overlay') + '</article></section>';
	}
	const parts = ['<section id="rapier-seo"><h1>' + escapeHtml(door.h1 || door.name) + '</h1><article>'];
	if (door.lead) parts.push('<p>' + escapeHtml(door.lead) + '</p>');
	if (door.picture) {
		parts.push('<figure><img src="/' + escapeHtml(door.picture) + '" alt="' + escapeHtml(door.imageAlt) + '">' +
			(door.pictureCaption ? '<figcaption>' + escapeHtml(door.pictureCaption) + '</figcaption>' : '') + '</figure>');
	}
	if (door.features?.length) {
		parts.push('<h2>Features</h2><ul>' + door.features.map(item => '<li>' + escapeHtml(item) + '</li>').join('') + '</ul>');
	}
	if (door.howTo?.length) {
		const groups = typeof door.howTo[0] === 'string' ? [door.howTo] : door.howTo;
		for (const [heading, steps] of groups) {
			parts.push('<h2>' + escapeHtml(heading) + '</h2><ol>' + steps.map(step => '<li>' + escapeHtml(step) + '</li>').join('') + '</ol>');
		}
	}
	if (door.sections?.length) {
		for (const [heading, body, links] of door.sections) {
			parts.push('<h2>' + escapeHtml(heading) + '</h2><p>' + escapeHtml(body) + '</p>');
			if (links?.length) {
				parts.push('<ul>' + links.map(([label, href]) => '<li><a href="' + escapeHtml(href) + '">' + escapeHtml(label) + '</a></li>').join('') + '</ul>');
			}
		}
	}
	if (door.faq?.length) {
		parts.push('<h2>Questions</h2><dl>' + door.faq.map(([q, a]) => '<dt>' + escapeHtml(q) + '</dt><dd>' + escapeHtml(a) + '</dd>').join('') + '</dl>');
	}
	if (door.related?.length) {
		parts.push('<nav><ul>' + door.related.map(rel => {
			const label = rel === '/' ? 'Rapier - Free Online Markdown Editor & Art' : SITE_PAGES[rel].name;
			return '<li><a href="' + escapeHtml(rel) + '">' + escapeHtml(label) + '</a></li>';
		}).join('') + '</ul></nav>');
	}
	parts.push('</article></section>');
	return parts.join('');
}

function buildCanonicalPageFixture(uiHtml) {
	const templates = Object.keys(DOORS).map(path => {
		const name = 'RAPIER_DOOR_' + path.slice(1).toUpperCase();
		return '<!-- ' + name + '_BEGIN --><template>' + renderSeoSection(path, uiHtml) + '</template><!-- ' + name + '_END -->';
	}).join('\n');
	return Buffer.from([
		'<!DOCTYPE html>',
		'<html lang="en">',
		'<head>',
		'<meta charset="UTF-8">',
		'<meta name="rapier-version" content="1.2.79">',
		'<!-- RAPIER_SEO_BEGIN -->',
		'<title>Rapier - Free Online Markdown Editor &amp; Art</title>',
		'<meta name="description" content="Free online Markdown editor, notes app, drawing and watercolor studio. Offline, private, no account.">',
		'<link rel="canonical" href="https://rapier.website/">',
		'<meta property="og:site_name" content="Rapier Markdown Editor">',
		'<meta property="og:title" content="Rapier - Free Online Markdown Editor &amp; Art">',
		'<meta property="og:description" content="Free online Markdown editor, notes app, drawing and watercolor studio. Offline, private, no account.">',
		'<meta property="og:url" content="https://rapier.website/">',
		'<meta property="og:image" content="https://rapier.website/og.png">',
		'<meta property="og:image:alt" content="The Rapier logo">',
		'<meta property="og:image:width" content="1200">',
		'<meta property="og:image:height" content="630">',
		'<meta name="twitter:card" content="summary_large_image">',
		'<meta name="twitter:title" content="Rapier - Free Online Markdown Editor &amp; Art">',
		'<meta name="twitter:description" content="Free online Markdown editor, notes app, drawing and watercolor studio. Offline, private, no account.">',
		'<meta name="twitter:image" content="https://rapier.website/og.png">',
		'<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebSite","@id":"https://rapier.website/#website","url":"https://rapier.website/","name":"Rapier","alternateName":"Rapier Markdown Editor"}]}</script>',
		'<!-- RAPIER_SEO_END -->',
		'</head>',
		'<body>',
		'<!-- RAPIER_SEO_BEGIN -->',
		'<section id="rapier-seo"><h1 class="rapier-page-id">Free online Markdown editor</h1></section>',
		templates,
		'<!-- RAPIER_SEO_END -->',
		'<div id="rapier-first-screen"></div>',
		'<main id="editor-blocks"></main>',
		'</body>',
		'</html>',
		'',
	].join('\n'));
}

function parseFrontmatter(markdown) {
	const match = /^---\n([\s\S]*?)\n---\n\n([\s\S]*)$/.exec(markdown);
	assert.ok(match, 'Markdown begins with YAML frontmatter');
	const meta = {};
	for (const line of match[1].split('\n')) {
		const colon = line.indexOf(': ');
		assert.ok(colon > 0, 'valid frontmatter line: ' + line);
		const key = line.slice(0, colon);
		let raw = line.slice(colon + 2);
		if (raw.startsWith('"') && raw.endsWith('"')) raw = JSON.parse(raw);
		meta[key] = raw;
	}
	return {meta, body: match[2]};
}

function parseRobots(content) {
	const groups = [];
	const sitemaps = [];
	let currentAgents = [];
	let currentRules = [];
	let currentSignals = [];
	let sawRule = false;
	const flush = () => {
		if (currentAgents.length) {
			groups.push({agents: currentAgents.map(a => a.toLowerCase()), rules: currentRules, signals: currentSignals});
		}
		currentAgents = [];
		currentRules = [];
		currentSignals = [];
		sawRule = false;
	};
	for (const rawLine of content.split(/\r?\n/)) {
		const line = rawLine.replace(/#.*$/, '').trim();
		if (!line) continue;
		const colon = line.indexOf(':');
		assert.ok(colon > 0, 'valid robots.txt directive: ' + line);
		const field = line.slice(0, colon).trim().toLowerCase();
		const value = line.slice(colon + 1).trim();
		if (field === 'user-agent') {
			if (sawRule) flush();
			currentAgents.push(value);
		} else if (field === 'allow' || field === 'disallow') {
			assert.ok(currentAgents.length > 0, field + ' belongs to a User-agent group');
			sawRule = true;
			currentRules.push({type: field, pattern: value});
		} else if (field === 'content-signal') {
			assert.ok(currentAgents.length > 0, 'Content-Signal belongs to a User-agent group');
			sawRule = true;
			currentSignals.push(value);
		} else if (field === 'sitemap') {
			sitemaps.push(value);
		} else {
			assert.fail('unexpected robots.txt directive: ' + field);
		}
	}
	flush();
	return {
		groups,
		sitemaps,
		isAllowed(userAgent, targetPath) {
			const token = userAgent.toLowerCase();
			const specific = groups.filter(g => g.agents.some(a => a !== '*' && token.includes(a)));
			const matched = specific.length ? specific : groups.filter(g => g.agents.includes('*'));
			const rules = matched.flatMap(g => g.rules).filter(r => r.pattern !== '');
			let best = null;
			for (const rule of rules) {
				if (!targetPath.startsWith(rule.pattern)) continue;
				if (!best || rule.pattern.length > best.pattern.length ||
						(rule.pattern.length === best.pattern.length && rule.type === 'allow')) {
					best = rule;
				}
			}
			return best ? best.type === 'allow' : true;
		},
	};
}

function unescapeAttr(value) {
	return value.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

function parseRedirectAliases(redirectsText) {
	const redirected = new Set();
	for (const raw of redirectsText.split('\n')) {
		const line = raw.trim();
		if (!line || line.startsWith('#')) continue;
		const [from, , status] = line.split(/\s+/);
		if (status === '301' || status === '302' || status === '308') redirected.add(from);
	}
	return redirected;
}

function parseNoindexPatterns(headersText) {
	const patterns = [];
	let currentPath = null;
	for (const raw of headersText.split('\n')) {
		if (!raw.trim() || raw.trim().startsWith('#')) continue;
		if (!raw.startsWith(' ')) {
			currentPath = raw.trim();
		} else if (currentPath && /^x-robots-tag:\s*noindex\b/i.test(raw.trim())) {
			patterns.push(currentPath);
		}
	}
	return patterns;
}

function matchesHeaderPattern(pathname, pattern) {
	const regex = '^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$';
	return new RegExp(regex).test(pathname);
}

function assertPublicVoice(prose, label) {
	const withoutCode = prose.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]+`/g, '');
	assert.equal(/\b(?:we|our|us|ourselves)\b/i.test(withoutCode), false, label + ' uses impersonal voice (no we/our/us)');
	assert.equal(/\b(?:byte[- ]for[- ]byte|bit[- ]for[- ]bit|pixel-perfect)\b/i.test(withoutCode), false, label + ' has no byte/bit/pixel-perfect flourishes');
	assert.equal(/including for commercial use/i.test(withoutCode), false, label + ' has no forbidden AGPL qualifier');
	assert.equal(/rapier-plugins/i.test(prose), false, label + ' never promotes rapier-plugins');
}

function assertNoHeadingSkips(mdBody, label) {
	const headings = [...mdBody.replace(/```[\s\S]*?```/g, '').matchAll(/^(#{1,6}) /gm)].map(m => m[1].length);
	assert.ok(headings.length >= 1 && headings[0] === 1, label + ' begins with H1');
	for (let i = 1; i < headings.length; i++) {
		assert.ok(headings[i] <= headings[i - 1] + 1, label + ' has no heading-level skip (' + headings.join('->') + ')');
	}
}

const chunked = (bytes, size) => new ReadableStream({
	start(controller) {
		for (let at = 0; at < bytes.length; at += size) {
			controller.enqueue(bytes.subarray(at, Math.min(bytes.length, at + size)));
		}
		controller.close();
	},
});

const SEO_END = '<!-- RAPIER_SEO_END -->';
const HEAD_LIMIT = 65536, WINDOW_LIMIT = 1024 * 1024;
function markedBytes(length, at) {
	const bytes = new Uint8Array(length).fill(0x61);
	for (const offset of at) bytes.set(Buffer.from(SEO_END), offset);
	return bytes;
}
function expectedPrefix(bytes) {
	const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const first = buffer.indexOf(SEO_END);
	if (first < 0 || first + SEO_END.length > HEAD_LIMIT) return null;
	const second = buffer.indexOf(SEO_END, first + SEO_END.length);
	if (second < 0 || second + SEO_END.length > WINDOW_LIMIT) return null;
	return bytes.subarray(0, second + SEO_END.length);
}
function cutBody(bytes, cuts) {
	const edges = [...new Set([0, ...cuts.filter(cut => cut > 0 && cut < bytes.length), bytes.length])].sort((a, b) => a - b);
	let next = 0;
	const seen = {pulled: 0, cancels: 0, largest: 0};
	const body = new ReadableStream({
		pull(controller) {
			if (next >= edges.length - 1) { controller.close(); return; }
			const chunk = bytes.slice(edges[next], edges[next + 1]);
			next++;
			seen.pulled += chunk.length;
			seen.largest = Math.max(seen.largest, chunk.length);
			controller.enqueue(chunk);
		},
		cancel() { seen.cancels++; },
	}, {highWaterMark: 0});
	return {body, seen};
}
const everyCut = (length, size) => Array.from({length: Math.ceil(length / size)}, (_, i) => i * size);
export async function sheetReaderChecks({readSeoPrefix, readGuideText}) {
	const cases = [
		['late head marker', markedBytes(65686, [65537, 65606]), null],
		['valid', markedBytes(70000, [1000, 50000]), 50023],
		['first marker ends exactly at HEAD_WINDOW', markedBytes(70000, [HEAD_LIMIT - 23, 65600]), 65623],
		['first marker ends one past HEAD_WINDOW', markedBytes(70000, [HEAD_LIMIT - 22, 65600]), null],
		['second marker ends exactly at WINDOW', markedBytes(WINDOW_LIMIT + 1000, [100, WINDOW_LIMIT - 23]), WINDOW_LIMIT],
		['second marker ends one past WINDOW', markedBytes(WINDOW_LIMIT + 1000, [100, WINDOW_LIMIT - 22]), null],
		['early markers in a 2 MiB final chunk', markedBytes(2 * WINDOW_LIMIT, [100, 200]), 223],
		['no second marker in 2 MiB', markedBytes(2 * WINDOW_LIMIT, [100]), null],
		['no marker', markedBytes(70000, []), null],
		['short page with one marker', markedBytes(500, [10]), null],
	];
	for (const [label, bytes, length] of cases) {
		const want = expectedPrefix(bytes);
		assert.equal(want === null ? null : want.length, length, label + ': the expected answer');
		const marks = [];
		for (let at = Buffer.from(bytes).indexOf(SEO_END); at >= 0; at = Buffer.from(bytes).indexOf(SEO_END, at + 1)) marks.push(at);
		const cutsList = [[], [65536], [WINDOW_LIMIT], everyCut(bytes.length, 65536), everyCut(bytes.length, 4093),
			...marks.flatMap(at => [[at], [at + 1], [at + 11], [at + 22], [at + 23]])];
		if (bytes.length <= 70000) cutsList.push(everyCut(bytes.length, 1));
		for (const cuts of cutsList) {
			const {body, seen} = cutBody(bytes, cuts);
			const got = await readSeoPrefix(new Response(body));
			const where = label + ' cut at ' + (cuts.length > 4 ? cuts.length + ' places' : '[' + cuts.join(',') + ']');
			if (want === null) assert.ok(got === null, where + ': null, got ' + got?.length + ' bytes');
			else {
				assert.ok(got, where + ': read');
				assert.equal(got.length, want.length, where + ': ends at the second marker');
				assert.ok(Buffer.from(got).equals(Buffer.from(want)), where + ': the exact bytes');
			}
			assert.ok(seen.cancels <= 1, where + ': cancelled at most once');
			assert.ok(seen.pulled < WINDOW_LIMIT + seen.largest, where + ': stops reading at the window');
		}
	}
	const small = new TextEncoder().encode('# Rapier for agents\n\nConnect.\n');
	assert.equal(await readGuideText(new Response(cutBody(small, [5]).body)), '# Rapier for agents\n\nConnect.\n');
	const big = cutBody(new Uint8Array(4 * WINDOW_LIMIT).fill(0x61), everyCut(4 * WINDOW_LIMIT, 65536));
	assert.equal(await readGuideText(new Response(big.body)), null, 'an oversized guide is refused');
	assert.ok(big.seen.pulled <= 256 * 1024 + 65536, 'an oversized guide is not read whole: ' + big.seen.pulled);
	assert.equal(await readGuideText(new Response(cutBody(new Uint8Array([0x23, 0xff, 0x0a]), []).body)), null, 'invalid UTF-8 is refused');
}

export async function runChecks() {
	const uiHtml = await readFile(join(repo, 'editor/ui.html'), 'utf8');
	const redirectsText = await readFile(join(repo, '_redirects'), 'utf8');
	const headersText = await readFile(join(repo, '_headers'), 'utf8');
	const wranglerText = await readFile(join(repo, 'wrangler.jsonc'), 'utf8');
	const robotsDisk = await readFile(join(repo, 'robots.txt'), 'utf8');
	const llmsDisk = await readFile(join(repo, 'llms.txt'), 'utf8');

	assert.equal(robotsDisk, robotsTxt(), 'robots.txt matches robotsTxt()');
	assert.equal(llmsDisk, llmsTxt(), 'llms.txt matches llmsTxt()');

	const strippedWrangler = wranglerText.replace(/^\s*\/\/.*$/gm, '');
	const wrangler = JSON.parse(strippedWrangler);
	const workerFirst = wrangler.assets.run_worker_first;
	assert.equal(workerFirst.includes('/'), false, 'Home / stays on Static Assets');
	for (const path of Object.keys(SITE_PAGES)) {
		assert.equal(workerFirst.includes(path), false, path + ' serves from Static Assets without invoking door-worker.js');
		assert.equal(workerFirst.includes(path + '/'), false, path + '/ redirects on Static Assets without invoking the worker');
	}
	assert.ok(headersText.includes('/door-*.html\n  Vary: Accept'), '_headers sets Vary: Accept on /door-*.html');
	for (const file of Object.values(STANDALONE).map(page => '/' + page.file)) assert.ok(headersText.includes(file + '\n  Vary: Accept'), '_headers sets Vary: Accept on ' + file);
	assert.ok(headersText.includes("Content-Security-Policy: default-src 'none'; frame-src 'self'"), 'root Content-Security-Policy unchanged');

	assert.equal(prefersMarkdown(null), false);
	assert.equal(prefersMarkdown(''), false);
	assert.equal(prefersMarkdown('*/*'), false);
	assert.equal(prefersMarkdown('text/*'), false);
	assert.equal(prefersMarkdown('text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'), false);
	assert.equal(prefersMarkdown('text/markdown;q=0'), false);
	assert.equal(prefersMarkdown('text/markdown;q=0, text/html;q=0.5'), false);
	assert.equal(prefersMarkdown('text/html, text/markdown;q=0.9'), false);
	assert.equal(prefersMarkdown('text/html, text/markdown'), false);
	assert.equal(prefersMarkdown('text/markdown'), true);
	assert.equal(prefersMarkdown('text/markdown; charset=utf-8'), true);
	assert.equal(prefersMarkdown('text/markdown, text/html;q=0.8'), true);
	assert.equal(prefersMarkdown('text/markdown;q=0.9, text/html;q=0.8'), true);
	assert.equal(prefersMarkdown('text/markdown, */*;q=0.8'), true);
	assert.equal(prefersMarkdown('text/markdown, text/html'), true);
	assert.equal(prefersMarkdown('application/json;q=0.5, text/markdown;q=1.0'), true);
	assert.equal(prefersMarkdown('text/markdown/extra'), false, 'an extra slash is not a media range');
	assert.equal(prefersMarkdown('text/markdown/extra, text/html;q=0.5'), false);
	assert.equal(prefersMarkdown('*/markdown'), false, 'a wildcard type takes a wildcard subtype');
	assert.equal(prefersMarkdown('text /markdown'), false);
	assert.equal(prefersMarkdown('text/markdown;q=1e0'), false, 'an exponent is not a qvalue');
	assert.equal(prefersMarkdown('text/markdown;q=0x1, text/html;q=0.9'), false, 'a hex number is not a qvalue');
	assert.equal(prefersMarkdown('text/markdown;q=0.9999, text/html;q=0.9'), false, 'a qvalue has three decimals at most');
	assert.equal(prefersMarkdown('text/markdown;q=.5, text/html;q=0.4'), false);
	assert.equal(prefersMarkdown('text/markdown;q=1.001'), false);
	assert.equal(prefersMarkdown('text/markdown;q=+1'), false);
	assert.equal(prefersMarkdown('text/markdown;q='), false);
	assert.equal(prefersMarkdown('text/markdown;q="1"'), false, 'a qvalue is never quoted');
	assert.equal(prefersMarkdown('text/markdown;q=0.5;charset=utf-8, text/html;q=0.4'), false, 'nothing follows the weight');
	assert.equal(prefersMarkdown('text/markdown;charset, text/html;q=0.4'), false, 'a parameter has a value');
	assert.equal(prefersMarkdown('text/markdown, text/html;q=0.5, garbage'), false, 'one malformed element ignores the field');
	assert.equal(prefersMarkdown('text/plain;x=", text/markdown;", text/html;q=0.5'), false, 'a quoted comma does not split');
	assert.equal(prefersMarkdown('text/markdown;q=1.000'), true);
	assert.equal(prefersMarkdown('text/markdown;Q=0.8, text/html;q=0.5'), true, 'the weight name is case-insensitive');
	assert.equal(prefersMarkdown('TEXT/Markdown'), true);
	assert.equal(prefersMarkdown('text/markdown, , text/html;q=0.5'), true, 'an empty element is allowed');
	assert.equal(prefersMarkdown('text/markdown ; q=0.9 , text/html ; q=0.8'), true, 'optional whitespace around the separators');
	assert.equal(prefersMarkdown('text/markdown; charset=iso-8859-1, text/html;q=0.5'), false, 'another charset does not match');
	assert.equal(prefersMarkdown('text/markdown;variant=GFM, text/html;q=0.5'), false, 'a parameter the answer lacks does not match');
	assert.equal(prefersMarkdown('text/markdown; charset=utf-8, text/html;q=0.5'), true);
	assert.equal(prefersMarkdown('text/markdown; charset="UTF-8", text/html;q=0.5'), true, 'a quoted charset, any case');
	assert.equal(prefersMarkdown('text/markdown;charset=utf-8;q=0, text/markdown'), false, 'the more specific range decides');
	assert.equal(prefersMarkdown('text/markdown;q=0.5, text/html;charset=iso-8859-1'), true, 'an HTML range that does not match is skipped');

	const parsedRobots = parseRobots(robotsDisk);
	assert.deepEqual(parsedRobots.sitemaps, [ORIGIN + '/sitemap.xml']);
	const starGroup = parsedRobots.groups.find(g => g.agents.includes('*'));
	assert.ok(starGroup, 'User-agent: * group exists');
	assert.deepEqual(starGroup.signals, [CONTENT_SIGNALS]);
	for (const signal of ['search=yes', 'ai-input=yes', 'ai-train=yes']) {
		assert.ok(CONTENT_SIGNALS.includes(signal), 'Content-Signal declares ' + signal);
	}
	for (const allowedBot of ['Googlebot', 'Bingbot', 'OAI-SearchBot', 'ChatGPT-User', 'Claude-SearchBot', 'Claude-User', 'PerplexityBot']) {
		assert.equal(parsedRobots.isAllowed(allowedBot, '/'), true, allowedBot + ' allowed on /');
		for (const path of Object.keys(SITE_PAGES)) {
			assert.equal(parsedRobots.isAllowed(allowedBot, path), true, allowedBot + ' allowed on ' + path);
		}
		assert.equal(parsedRobots.isAllowed(allowedBot, '/api/feedback'), false, allowedBot + ' disallowed on /api/feedback');
	}
	for (const trainingBot of ['GPTBot', 'ClaudeBot', 'Google-Extended']) {
		assert.equal(parsedRobots.isAllowed(trainingBot, '/'), true, trainingBot + ' allowed on /');
		assert.equal(parsedRobots.isAllowed(trainingBot, '/api/feedback'), false, trainingBot + ' disallowed on /api/feedback');
	}
	assertPublicVoice(robotsDisk, 'robots.txt');

	const basePage = buildCanonicalPageFixture(uiHtml);
	const discoveryTarget = {endpoint: CURRENT_DOOR};
	const agentsGuideSource = currentDiscoveryText(await readFile(join(repo, '../docs/agents.md'), 'utf8'), 'agents.md', discoveryTarget);
	const stagedLlms = currentDiscoveryText(llmsDisk, 'llms.txt', discoveryTarget);
	const mcpAddresses = text => [...new Set([...text.matchAll(/https:\/\/mcp\.rapier\.website\/[a-z/]*mcp\b/g)].map(match => match[0]))];
	const genericGuideAddress = /For any other client that supports MCP, add this server address:\n\n`([^`]+)`/.exec(agentsGuideSource)?.[1];
	assert.equal(genericGuideAddress, CURRENT_DOOR, "the staged guide's generic MCP address");
	assert.equal(mcpServer(discoveryTarget).remotes[0].url, genericGuideAddress, 'the Server Card names the guide\'s generic address');
	assert.deepEqual(mcpAddresses(stagedLlms), [genericGuideAddress], 'every MCP address in the staged llms.txt is the guide\'s generic one');
	assert.ok(agentsGuideSource.includes('custom connector with the URL `' + MCP_DOOR + '`'), 'the guide keeps Claude Team\'s own address');
	const assets = new Map();
	assets.set('/index.html', {body: basePage, type: 'text/html; charset=utf-8', vary: false});
	assets.set('/docs/agents.md', {body: Buffer.from(agentsGuideSource), type: 'text/markdown; charset=utf-8', vary: false});
	for (const path of Object.keys(DOORS)) {
		const htmlBytes = Buffer.from(doorPage(basePage, path));
		assert.equal(htmlBytes.equals(basePage), false, 'doorPage rewrote ' + path);
		assets.set(doorAssetPath(path), {body: htmlBytes, type: 'text/html; charset=utf-8', vary: true});
	}
	for (const path of Object.keys(GUIDES)) {
		const section = guideSection(agentsGuideSource, path);
		const htmlBytes = Buffer.from(doorPage(basePage, path, section));
		assert.equal(htmlBytes.equals(basePage), false, 'doorPage rewrote guide ' + path);
		assets.set(doorAssetPath(path), {body: htmlBytes, type: 'text/html; charset=utf-8', vary: true});
	}
	for (const [path, door] of Object.entries(STANDALONE)) {
		const headEnd = basePage.indexOf('<!-- RAPIER_SEO_END -->') + '<!-- RAPIER_SEO_END -->'.length;
		const head = doorHead(basePage.subarray(0, headEnd).toString('utf8'), path) ||
			basePage.subarray(0, headEnd).toString('utf8')
				.replace(/<title>[^<]*<\/title>/, '<title>' + escapeHtml(door.title) + '</title>')
				.replace(/<meta name="description" content="[^"]*">/, '<meta name="description" content="' + escapeHtml(door.description) + '">')
				.replace(/<link rel="canonical" href="[^"]*">/, '<link rel="canonical" href="' + ORIGIN + path + '">')
				.replace(/<meta property="og:title" content="[^"]*">/, '<meta property="og:title" content="' + escapeHtml(door.title) + '">')
				.replace(/<meta property="og:description" content="[^"]*">/, '<meta property="og:description" content="' + escapeHtml(door.description) + '">')
				.replace(/<meta property="og:url" content="[^"]*">/, '<meta property="og:url" content="' + ORIGIN + path + '">')
				.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, '<script type="application/ld+json">' + JSON.stringify(pageData(path)) + '</script>');
		const galleryHtml = head + '\n</head><body><!-- RAPIER_SEO_BEGIN -->\n' + renderSeoSection(path, uiHtml) + '\n<!-- RAPIER_SEO_END --></body></html>\n';
		assets.set('/' + door.file, {body: Buffer.from(galleryHtml), type: 'text/html; charset=utf-8', vary: true});
	}

	const env = {
		ASSETS: {
			async fetch(request) {
				const pathname = new URL(request.url).pathname;
				const entry = assets.get(pathname);
				if (!entry) return new Response('Not found', {status: 404, headers: {'content-type': 'text/plain; charset=utf-8'}});
				const etag = '"' + pathname.slice(1) + '"';
				const headers = {
					'content-type': entry.type,
					etag,
					'content-security-policy': "default-src 'none'",
					...(entry.vary ? {vary: 'Accept'} : {}),
				};
				if (request.headers.get('if-none-match') === etag) return new Response(null, {status: 304, headers});
				if (request.headers.get('range') === 'bytes=0-3') {
					return new Response(entry.body.subarray(0, 4), {status: 206, headers: {...headers, 'content-range': 'bytes 0-3/' + entry.body.length}});
				}
				if (request.method === 'HEAD') return new Response(null, {status: 200, headers});
				return new Response(entry.body, {status: 200, headers});
			},
		},
	};

	for (const [path, door] of Object.entries(SITE_PAGES)) {
		const canonicalUrl = ORIGIN + path;

		const slashRes = await worker.fetch(new Request(canonicalUrl + '/?q=1', {headers: {accept: 'text/markdown'}}), env);
		assert.equal(slashRes.status, 308, path + '/ redirects 308');
		assert.equal(slashRes.headers.get('location'), canonicalUrl + '?q=1');

		const htmlRes = await worker.fetch(new Request(canonicalUrl, {
			headers: {accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'},
		}), env);
		assert.equal(htmlRes.status, 200, path + ' HTML 200');
		assert.match(htmlRes.headers.get('content-type') || '', /^text\/html\b/i);
		assert.match(htmlRes.headers.get('vary') || '', /\bAccept\b/i, path + ' HTML includes Vary: Accept');
		assert.equal(htmlRes.headers.get('content-security-policy'), "default-src 'none'", path + ' preserves CSP');
		const etag = htmlRes.headers.get('etag');
		const htmlText = await htmlRes.text();

		const cachedRes = await worker.fetch(new Request(canonicalUrl, {headers: {'if-none-match': etag}}), env);
		assert.equal(cachedRes.status, 304, path + ' 304 conditional response');
		assert.match(cachedRes.headers.get('vary') || '', /\bAccept\b/i);

		const rangeRes = await worker.fetch(new Request(canonicalUrl, {headers: {range: 'bytes=0-3'}}), env);
		assert.equal(rangeRes.status, 206, path + ' 206 range response');

		const wildcardRes = await worker.fetch(new Request(canonicalUrl, {headers: {accept: '*/*'}}), env);
		assert.match(wildcardRes.headers.get('content-type') || '', /^text\/html\b/i, path + ' Accept: */* serves HTML');

		const startCpu = process.cpuUsage();
		const mdRes = await worker.fetch(new Request(canonicalUrl, {headers: {accept: 'text/markdown'}}), env);
		const cpuMs = (process.cpuUsage(startCpu).user + process.cpuUsage(startCpu).system) / 1000;
		assert.ok(cpuMs <= BUDGET_MS * 4, path + ' Markdown CPU within budget: ' + cpuMs.toFixed(3) + ' ms');
		assert.equal(mdRes.status, 200, path + ' Markdown 200');
		assert.equal(mdRes.headers.get('content-type'), 'text/markdown; charset=utf-8');
		assert.match(mdRes.headers.get('vary') || '', /\bAccept\b/i, path + ' Markdown includes Vary: Accept');
		assert.equal(mdRes.headers.get('content-signal'), CONTENT_SIGNALS);
		const mdText = await mdRes.text();

		const mdHeadRes = await worker.fetch(new Request(canonicalUrl, {method: 'HEAD', headers: {accept: 'text/markdown'}}), env);
		assert.equal(mdHeadRes.status, 200);
		assert.equal(mdHeadRes.body, null, path + ' HEAD Markdown has null body');
		assert.equal(mdHeadRes.headers.get('content-type'), 'text/markdown; charset=utf-8');
		assert.match(mdHeadRes.headers.get('vary') || '', /\bAccept\b/i);

		const htmlTitle = unescapeAttr(/<title>([^<]*)<\/title>/.exec(htmlText)?.[1] || '');
		const htmlDesc = unescapeAttr(/<meta name="description" content="([^"]*)">/.exec(htmlText)?.[1] || '');
		const htmlCanonical = /<link rel="canonical" href="([^"]*)">/.exec(htmlText)?.[1] || '';
		const htmlOgUrl = /<meta property="og:url" content="([^"]*)">/.exec(htmlText)?.[1] || '';
		const ldJsonRaw = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(htmlText)?.[1] || '';
		assert.ok(ldJsonRaw, path + ' embeds JSON-LD');
		const ld = JSON.parse(ldJsonRaw);
		const graph = ld['@graph'];
		const webPageNode = graph.find(node => node['@type'] === 'WebPage' || node['@type'] === 'CollectionPage');
		const breadcrumbNode = graph.find(node => node['@type'] === 'BreadcrumbList');
		const imageNode = graph.find(node => node['@type'] === 'ImageObject');
		const appNode = graph.find(node => node['@type'] === 'WebApplication');
		const articleNode = graph.find(node => node['@type'] === 'TechArticle');
		const codeNode = graph.find(node => node['@type'] === 'SoftwareSourceCode');

		const {meta, body: mdBody} = parseFrontmatter(mdText);
		assertNoHeadingSkips(mdBody, 'Markdown ' + path);

		assert.equal(htmlTitle, door.title, path + ' HTML <title>');
		assert.equal(webPageNode.name, door.title, path + ' JSON-LD WebPage.name');
		assert.equal(meta.title, door.title, path + ' Markdown frontmatter title');

		assert.equal(htmlDesc, door.description, path + ' HTML meta description');
		assert.equal(webPageNode.description, door.description, path + ' JSON-LD WebPage.description');
		assert.equal(meta.description, door.description, path + ' Markdown frontmatter description');

		assert.equal(htmlCanonical, canonicalUrl, path + ' HTML canonical');
		assert.equal(htmlOgUrl, canonicalUrl, path + ' HTML og:url');
		assert.equal(webPageNode.url, canonicalUrl, path + ' JSON-LD WebPage.url');
		assert.equal(breadcrumbNode.itemListElement[1].item, canonicalUrl, path + ' JSON-LD Breadcrumb url');
		assert.equal(breadcrumbNode.itemListElement[1].name, door.name, path + ' JSON-LD Breadcrumb name');
		assert.equal(meta.url, canonicalUrl, path + ' Markdown frontmatter url');

		const expectedLlmsEntry = '- [' + door.name + '](' + canonicalUrl + '): ' + door.description;
		assert.ok(llmsDisk.includes(expectedLlmsEntry), path + ' appears in llms.txt with exact name, canonical URL and description');

		if (door.image) {
			assert.equal(meta.image, ORIGIN + '/' + door.image, path + ' Markdown frontmatter image');
			assert.equal(imageNode.url, ORIGIN + '/' + (door.picture || door.image), path + ' JSON-LD ImageObject.url');
		}

		const seoHtml = publishedGuideHtml(Buffer.from(htmlText));
		assert.ok(seoHtml, path + ' initial HTML contains <section id="rapier-seo"> readable without JS');
		const visibleH1 = unescapeAttr(/<h1>([^<]*)<\/h1>/.exec(seoHtml)?.[1] || '');
		assert.ok(visibleH1.length > 0, path + ' initial HTML has visible <h1>');

		if (DOORS[path]?.h1) {
			assert.equal(visibleH1, door.h1, path + ' visible <h1> matches door.h1');
			assert.ok(appNode, path + ' JSON-LD carries WebApplication');
			assert.equal(appNode.name, door.h1, path + ' JSON-LD WebApplication.name matches visible <h1>');
			assert.equal(appNode.description, door.description, path + ' JSON-LD WebApplication.description');
			assert.equal(appNode.url, canonicalUrl, path + ' JSON-LD WebApplication.url');
			assert.equal(appNode.offers.price, '0', path + ' JSON-LD free offer');
			assert.ok(mdBody.startsWith('# ' + door.h1 + '\n'), path + ' Markdown starts with # ' + door.h1);
			assert.ok(mdBody.includes(door.lead), path + ' Markdown contains lead');
			if (door.features) {
				assert.deepEqual(appNode.featureList, door.features, path + ' JSON-LD featureList matches door.features');
				for (const feat of door.features) {
					assert.ok(seoHtml.includes(escapeHtml(feat)), path + ' HTML includes feature: ' + feat);
					assert.ok(mdBody.includes('- ' + feat), path + ' Markdown includes feature: ' + feat);
				}
			}
			if (door.howTo) {
				const groups = typeof door.howTo[0] === 'string' ? [door.howTo] : door.howTo;
				for (const [heading, steps] of groups) {
					assert.ok(mdBody.includes('## ' + heading), path + ' Markdown includes howTo heading: ' + heading);
					steps.forEach((step, idx) => assert.ok(mdBody.includes((idx + 1) + '. ' + step), path + ' Markdown step: ' + step));
				}
			}
			if (door.faq) {
				assert.equal(graph.some(n => n['@type'] === 'FAQPage'), false, path + ' omits retired FAQPage schema');
				for (const [q, a] of door.faq) {
					assert.ok(mdBody.includes('### ' + q), path + ' Markdown includes question: ' + q);
					assert.ok(mdBody.includes(a), path + ' Markdown includes answer for: ' + q);
				}
			}
			if (door.sections) {
				for (const [heading, textBody, links] of door.sections) {
					assert.ok(mdBody.includes('## ' + heading), path + ' Markdown includes section: ' + heading);
					assert.ok(mdBody.includes(textBody), path + ' Markdown includes section body: ' + heading);
					if (links) {
						for (const [label, href] of links) {
							assert.ok(mdBody.includes('- [' + label + '](' + href + ')'), path + ' Markdown includes section link: ' + href);
						}
					}
				}
			}
			if (door.encoder) {
				assert.ok(codeNode, path + ' JSON-LD carries SoftwareSourceCode');
				assert.equal(codeNode.name, door.encoder.name);
				assert.equal(codeNode.codeRepository, door.encoder.repository);
				assert.equal(codeNode.url, door.encoder.package);
				assert.ok(mdBody.includes(door.encoder.repository), path + ' Markdown includes encoder repository');
				assert.ok(mdBody.includes(door.encoder.package), path + ' Markdown includes encoder npm package');
				assert.ok(llmsDisk.includes('[' + door.encoder.name + '](' + door.encoder.repository + ')'), path + ' encoder repository in llms.txt');
				assert.ok(llmsDisk.includes('(' + door.encoder.package + ')'), path + ' encoder package in llms.txt');
			}
			if (door.related) {
				for (const rel of door.related) {
					assert.ok(mdBody.includes('(' + ORIGIN + rel + ')'), path + ' Markdown links canonical related URL ' + rel);
				}
			}
			assertPublicVoice(mdBody, 'Markdown ' + path);
		} else if (GUIDES[path]) {
			assert.ok(articleNode, path + ' JSON-LD carries TechArticle');
			assert.equal(articleNode.headline, door.name);
			assert.ok(mdBody.startsWith('# Rapier for agents'), '/agents Markdown preserves guide heading');
			assert.ok(mdBody.includes('](https://github.com/jackskip22/rapier/blob/main/docs/embed-contract.md)'), '/agents Markdown canonicalizes doc links to GitHub');
			assert.ok(!/\]\([a-z0-9-]+\.md[)#]/.test(mdBody), '/agents Markdown keeps no relative document link');
			assert.ok(mdBody.includes('`' + genericGuideAddress + '`'), '/agents Markdown names the generic MCP address');
			assert.deepEqual(mcpAddresses(mdBody).sort(), [CURRENT_DOOR, MCP_DOOR].sort(), '/agents Markdown names only the two Door addresses');
		} else if (path === '/privacy') {
			assert.equal(appNode, undefined, '/privacy does not claim WebApplication');
			assert.ok(mdBody.includes('Free and open source. Works offline. No account, no ads and no tracking.'), '/privacy Markdown carries sheet prose from editor/ui.html');
			assert.ok(mdBody.includes('## terms'), '/privacy Markdown carries terms section without heading skip');
			assert.ok(mdBody.includes('hello@rapier.website'), '/privacy Markdown carries contact address');
			assert.ok(mdBody.includes('[Connected apps](https://mcp.rapier.website/oauth/disconnect)'), '/privacy Markdown preserves Connected apps link');
		} else if (path === '/commercial') {
			assert.equal(appNode, undefined, '/commercial does not claim free WebApplication Offer');
			assert.ok(mdBody.includes('## Commercial'), '/commercial Markdown carries Commercial tier without heading skip');
			assert.ok(mdBody.includes('~~US$1,000~~ US$200 once'), '/commercial Markdown carries exact early-adopter price');
			assert.ok(mdBody.includes('## White-label'), '/commercial Markdown carries White-label tier without heading skip');
			assert.ok(mdBody.includes('US$5,000 once'), '/commercial Markdown carries White-label price');
			assert.ok(mdBody.includes('[Buy commercial license](https://buy.stripe.com/test_commercial)'), '/commercial Markdown carries build-injected Stripe commercial link');
			assert.ok(mdBody.includes('[Buy white-label license](https://buy.stripe.com/test_whitelabel)'), '/commercial Markdown carries build-injected Stripe white-label link');
			assert.ok(mdBody.includes('[Read the full agreement](https://rapier.website/docs/commercial-agreement.md)'), '/commercial Markdown carries build-injected agreement link');
			assert.ok(mdBody.includes('[hello@rapier.website](mailto:hello@rapier.website)'), '/commercial Markdown carries mailto contact');
		} else if (STANDALONE[path]) {
			assert.equal(webPageNode['@type'], door.tool ? 'WebPage' : 'CollectionPage', path + ' JSON-LD uses ' + (door.tool ? 'WebPage' : 'CollectionPage'));
			assert.ok(mdBody.startsWith('# ' + door.h1), path + ' Markdown starts with # ' + door.h1);
			assert.ok(mdBody.includes(door.lead), path + ' Markdown carries lead');
			assertPublicVoice(mdBody, 'Markdown ' + path);
		}
	}

	for (const chunkSize of [64, 1024, 16384]) {
		const streamEnv = {
			ASSETS: {
				async fetch(request) {
					const pathname = new URL(request.url).pathname;
					if (pathname === '/index.html') {
						return new Response(chunked(basePage, chunkSize), {status: 200, headers: {'content-type': 'text/html; charset=utf-8'}});
					}
					return new Response('Not found', {status: 404});
				},
			},
		};
		const streamed = await worker.fetch(new Request(ORIGIN + '/notes'), streamEnv);
		assert.equal(streamed.status, 200);
		assert.match(streamed.headers.get('vary') || '', /\bAccept\b/i);
		const streamedBytes = Buffer.from(await streamed.arrayBuffer());
		assert.deepEqual(streamedBytes, Buffer.from(doorPage(basePage, '/notes')), 'streamed /notes matches whole-page rewrite at chunk ' + chunkSize);
	}

	{
		const marks = [];
		for (let at = basePage.indexOf(SEO_END); at >= 0; at = basePage.indexOf(SEO_END, at + 1)) marks.push(at);
		const late = markedBytes(65686, [65537, 65606]);
		for (const [bytes, want] of [[basePage, Buffer.from(doorPage(basePage, '/notes'))], [late, Buffer.from(late)]]) {
			for (const cuts of [[], ...marks.flatMap(at => [[at], [at + 1], [at + 22], [at + 23]]), [65536], [65537], everyCut(bytes.length, 997)]) {
				const cutEnv = {ASSETS: {async fetch(request) {
					if (new URL(request.url).pathname !== '/index.html') return new Response('Not found', {status: 404});
					return new Response(cutBody(bytes, cuts).body, {status: 200, headers: {'content-type': 'text/html; charset=utf-8'}});
				}}};
				const got = Buffer.from(await (await worker.fetch(new Request(ORIGIN + '/notes'), cutEnv)).arrayBuffer());
				assert.ok(got.equals(want), 'doorStream answer at cuts [' + cuts.slice(0, 4).join(',') + '] is the whole-page answer');
			}
		}
	}

	for (const tab of ['animated', 'xr', 'glitch']) {
		const tabRes = await worker.fetch(new Request(ORIGIN + '/jxl/' + tab + '?from=test'), env);
		assert.equal(tabRes.status, 302);
		assert.equal(tabRes.headers.get('location'), ORIGIN + '/jxl?from=test#' + tab);
	}

	const fbGet = await worker.fetch(new Request(ORIGIN + '/api/feedback'), env);
	assert.equal(fbGet.status, 405, '/api/feedback GET returns 405 via receiveFeedback');

	const indexOnlyEnv = {
		ASSETS: {
			async fetch(request) {
				const pathname = new URL(request.url).pathname;
				if (pathname === '/index.html') return new Response(basePage, {status: 200, headers: {'content-type': 'text/html; charset=utf-8'}});
				return new Response('Not found', {status: 404});
			},
		},
	};
	for (const sheetPath of ['/privacy', '/commercial']) {
		const fallbackMd = await worker.fetch(new Request(ORIGIN + sheetPath, {headers: {accept: 'text/markdown'}}), indexOnlyEnv);
		assert.equal(fallbackMd.status, 200, sheetPath + ' Markdown falls back cleanly to index.html template');
		assert.equal(fallbackMd.headers.get('content-type'), 'text/markdown; charset=utf-8');
		assert.match(fallbackMd.headers.get('vary') || '', /\bAccept\b/i);
		assert.ok((await fallbackMd.text()).includes('hello@rapier.website'));
	}

	assert.equal(canonicalizeGuideMarkdown('See [the mount](embed-contract.md#mount) or [Rapier for agents](agents.md).'),
		'See [the mount](https://github.com/jackskip22/rapier/blob/main/docs/embed-contract.md#mount) or [Rapier for agents](https://rapier.website/agents).');
	const rawCommercialMd = sheetHtmlToMarkdown(extractOverlaySheet(uiHtml, 'commercial-overlay'), DOORS['/commercial'].name);
	assert.ok(rawCommercialMd.startsWith('# Commercial license\n\n'));
	assert.equal(rawCommercialMd.includes('COMMERCIAL_CHECKOUT'), false, 'HTML comments stripped cleanly when checkout is unconfigured');

	await sheetReaderChecks({readSeoPrefix, readGuideText});
	const wrongGuideEnv = {ASSETS: {async fetch(request) {
		const pathname = new URL(request.url).pathname;
		if (pathname === '/docs/agents.md') return new Response(cutBody(Buffer.from('# Wrong file\n' + 'x'.repeat(4 << 20)), everyCut(4 << 20, 65536)).body,
			{status: 200, headers: {'content-type': 'text/markdown; charset=utf-8'}});
		return env.ASSETS.fetch(request);
	}}};
	const wrongGuide = await worker.fetch(new Request(ORIGIN + '/agents', {headers: {accept: 'text/markdown'}}), wrongGuideEnv);
	const wrongGuideText = await wrongGuide.text();
	assert.equal(wrongGuide.status, 200, '/agents answers with an oversized guide asset');
	assert.ok(!wrongGuideText.includes('# Wrong file') && wrongGuideText.includes('# Rapier for agents'), '/agents falls back to its HTML guide');

	assertPublicVoice(llmsDisk, 'llms.txt');
	const proseOutsideFences = llmsDisk.replace(/```[\s\S]*?```/g, '');
	assert.equal(proseOutsideFences.includes(';'), false, 'llms.txt prose contains no semicolon-joined clauses');
	const redirectedAliases = parseRedirectAliases(redirectsText);
	const noindexPatterns = parseNoindexPatterns(headersText);
	const markdownLinkUrls = [...llmsDisk.matchAll(/\]\(([^)\s]+)\)/g)].map(m => m[1]);
	const inlineCode = [...proseOutsideFences.matchAll(/`[^`\n]+`/g)].map(m => m[0]);
	for (const code of inlineCode) for (const [rawUrl] of code.matchAll(/https?:\/\/[^\s`]+/g)) {
		assert.equal(new URL(rawUrl).protocol, 'https:', 'HTTPS URL in an llms.txt command: ' + rawUrl);
		assert.equal(/jsdelivr|rapier-plugins/i.test(rawUrl), false, 'no CDN or rapier-plugins address in an llms.txt command: ' + rawUrl);
	}
	assert.ok(llmsDisk.includes('read in the browser at `https://rapier.website/embed/rapier-reader.html`'), 'llms.txt names the reader page to open');
	assert.ok(llmsDisk.includes('`curl --fail -L -o public/rapier/rapier-reader.html https://rapier.website/embed/rapier-reader.html`'), 'llms.txt self-hosting fetches the reader page from rapier.website');
	const bareUrls = [...proseOutsideFences.replace(/`[^`\n]+`/g, '').matchAll(/(?<![(\w])https?:\/\/[^\s)`]+/g)].map(m => m[0].replace(/[.,]+$/, ''));
	const allLlmsUrls = [...markdownLinkUrls, ...bareUrls];
	assert.ok(allLlmsUrls.length >= 25, 'llms.txt carries canonical links');
	for (const rawUrl of allLlmsUrls) {
		assert.equal(rawUrl.includes('<'), false, 'no placeholder angle brackets in URL: ' + rawUrl);
		const parsed = new URL(rawUrl);
		assert.equal(parsed.protocol, 'https:', 'HTTPS URL in llms.txt: ' + rawUrl);
		if (parsed.hostname === 'play.google.com') assert.equal(rawUrl, LLMS_PLAY, 'the Play link in llms.txt is the approved one: ' + rawUrl);
		else assert.equal(parsed.searchParams.has('referrer'), false, 'no referrer parameter outside the Play link in llms.txt: ' + rawUrl);
		assert.equal(/jsdelivr|rapier-plugins/i.test(rawUrl), false, 'no CDN or rapier-plugins link in llms.txt: ' + rawUrl);
		if (parsed.origin === ORIGIN) {
			if (parsed.pathname !== '/') {
				assert.equal(parsed.pathname.endsWith('/'), false, 'no trailing slash on non-root rapier.website URL: ' + rawUrl);
			}
			assert.equal(redirectedAliases.has(parsed.pathname), false, 'not a redirected alias in _redirects: ' + rawUrl);
			for (const pattern of noindexPatterns) {
				assert.equal(matchesHeaderPattern(parsed.pathname, pattern), false, 'not a noindex path (' + pattern + '): ' + rawUrl);
			}
		}
	}
	assert.ok(llmsDisk.includes(ORIGIN + '/'), 'llms.txt links canonical home https://rapier.website/');
	assert.equal(allLlmsUrls.filter(url => url === LLMS_PLAY).length, 1, 'llms.txt carries its Play link once');
	for (const path of Object.keys(SITE_PAGES)) {
		assert.ok(llmsDisk.includes('(' + ORIGIN + path + ')'), 'llms.txt links canonical door ' + path);
	}

	return 'verified 4-surface parity (HTML, JSON-LD, Markdown, llms.txt) across ' + Object.keys(SITE_PAGES).length +
		' door pages, RFC 9110 Accept negotiation + Vary: Accept, chunked doorStream parity, RFC 9309 robots.txt + Content Signals, and ' +
		allLlmsUrls.length + ' canonical URLs in llms.txt';
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	runChecks().then(report => { console.log('PASS: ' + report); }, error => {
		console.error(error);
		process.exitCode = 1;
	});
}
