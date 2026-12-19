// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, extname, join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {ensureCloudflareSyncWorker} from '../notes/cloudflare-setup.mjs';
import {CALLBACK_URI, createOAuthClient as createGitHubOAuthClient} from '../notes/github-oauth.mjs';
import worker, {DOORS, SITE_PAGES, llmsTxt, robotsTxt} from '../door-worker.js';
import {DOCS_CSS_ETAG, DOCS_JS_ETAG, DOCS_RENDERER_REV} from '../jxl-docs-server.js';
import {SYNC_RETURN_PATHS} from './app-links.mjs';
import {SITE_FILES, stageSiteFiles} from './stage-site.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'https://rapier.website';

function parseJsonc(text) {
	return JSON.parse(text.replace(/^\s*\/\/.*$/gm, ''));
}

function compilePathGlob(pattern) {
	const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
	return new RegExp('^' + escaped + '$');
}

export function matchesWorkerFirst(patterns, pathname) {
	if (patterns === true) return true;
	if (!Array.isArray(patterns) || patterns.length === 0) return false;
	const negatives = [], positives = [];
	for (const entry of patterns) {
		if (entry.startsWith('!')) negatives.push(compilePathGlob(entry.slice(1)));
		else positives.push(compilePathGlob(entry));
	}
	if (negatives.some(re => re.test(pathname))) return false;
	return positives.some(re => re.test(pathname));
}

function assetAdmitted(ignoreText, relativePath) {
	let admitted = true;
	for (const raw of ignoreText.split('\n')) {
		const line = raw.trim();
		if (!line || line.startsWith('#')) continue;
		const neg = line.startsWith('!');
		const rule = neg ? line.slice(1) : line;
		if (rule === '/*') { admitted = neg; continue; }
		if (!rule.startsWith('/')) continue;
		const cleaned = rule.slice(1).replace(/\/$/, '');
		const pattern = cleaned.replace(/[.+^${}()|[\]\\]/g, '\\$&')
			.replace(/\*\*\/|\*\*|\*/g, token => token === '**/' ? '(?:.*/)?' : token === '**' ? '.*' : '[^/]*');
		if (new RegExp('^' + pattern + '(?:$|/)').test(relativePath)) admitted = neg;
	}
	return admitted;
}

function parseRedirects(text) {
	const rules = [];
	for (const raw of text.split('\n')) {
		const line = raw.trim();
		if (!line || line.startsWith('#')) continue;
		const [from, to, codeRaw] = line.split(/\s+/);
		rules.push({from, to, status: Number(codeRaw || 301)});
	}
	return rules;
}

function parseHeaders(text) {
	const blocks = [];
	let current = null;
	for (const raw of text.split('\n')) {
		if (!raw.trim() || raw.trim().startsWith('#')) continue;
		if (/^\s/.test(raw)) {
			if (!current) continue;
			const trimmed = raw.trim();
			if (trimmed.startsWith('!')) {
				current.ops.push({detach: trimmed.slice(1).trim().toLowerCase()});
			} else {
				const colon = trimmed.indexOf(':');
				if (colon > 0) {
					current.ops.push({
						name: trimmed.slice(0, colon).trim(),
						value: trimmed.slice(colon + 1).trim(),
					});
				}
			}
		} else {
			const pattern = raw.trim();
			current = {pattern, regex: compilePathGlob(pattern), ops: []};
			blocks.push(current);
		}
	}
	return blocks;
}

function applyCustomHeaders(headers, blocks, requestedPathname) {
	for (const block of blocks) {
		if (!block.regex.test(requestedPathname)) continue;
		for (const op of block.ops) {
			if (op.detach) headers.delete(op.detach);
			else headers.append(op.name, op.value);
		}
	}
}

function contentTypeFor(pathname) {
	const ext = extname(pathname).toLowerCase();
	if (ext === '.html') return 'text/html; charset=utf-8';
	if (ext === '.txt') return 'text/plain; charset=utf-8';
	if (ext === '.md') return 'text/markdown; charset=utf-8';
	if (ext === '.json') return 'application/json';
	if (ext === '.xml') return 'application/xml; charset=utf-8';
	if (ext === '.css') return 'text/css; charset=utf-8';
	if (ext === '.js' || ext === '.mjs') return 'text/javascript; charset=utf-8';
	if (ext === '.png') return 'image/png';
	if (ext === '.webmanifest') return 'application/manifest+json';
	return 'application/octet-stream';
}

function syntheticCanonicalIndexHtml(runtimeName) {
	const templates = Object.entries(DOORS).map(([path, door]) => {
		const name = 'RAPIER_DOOR_' + path.slice(1).toUpperCase();
		return `<!-- ${name}_BEGIN --><template><section id="rapier-seo"><h1>${door.h1 || door.title}</h1><p>${door.description}</p></section></template><!-- ${name}_END -->`;
	}).join('\n');
	return Buffer.from([
		'<!DOCTYPE html>',
		'<html lang="en">',
		'<head>',
		'<meta charset="UTF-8">',
		`<meta name="rapier-runtime-file" content="${runtimeName} sha384-AAAA lib-markdownit">`,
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
		'<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebSite","@id":"https://rapier.website/#website","url":"https://rapier.website/","name":"Rapier"}]}</script>',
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

async function createStagedSiteEdge(extraEnv = {}) {
	const work = await mkdtemp(join(tmpdir(), 'rapier-site-limits-'));
	const source = join(work, 'source');
	const out = join(work, 'out');
	await mkdir(source, {recursive: true});
	await mkdir(join(work, 'docs'), {recursive: true});
	await writeFile(
		join(work, 'docs/agents.md'),
		'# Connect an AI agent to Rapier\n\nFor any other client that supports MCP, add this server address:\n\n`https://mcp.rapier.website/door/mcp`\n',
	);

	const runtimeName = 'rapier-editor-0123456789abcdef.txt';
	const partName = 'rapier-notes-0123456789abcdef.txt';
	const indexBytes = syntheticCanonicalIndexHtml(runtimeName);

	for (const file of SITE_FILES) {
		const body = file === 'index.html' ? indexBytes
			: file === 'rapier.html' ? Buffer.from('<!doctype html><title>Rapier</title>\n')
			: file === 'rapier-reader.html' ? Buffer.from('<!doctype html><title>Rapier Reader</title>\n')
			: file === 'sitemap.xml' ? Buffer.from('<urlset><url><loc>https://rapier.website/</loc></urlset>\n')
			: file === 'llms.txt' ? Buffer.from(llmsTxt())
			: file === 'robots.txt' ? Buffer.from(robotsTxt())
			: await readFile(join(repo, file)).catch(() => Buffer.from(file + '\n'));
		await mkdir(dirname(join(source, file)), {recursive: true});
		await writeFile(join(source, file), body);
	}
	await writeFile(join(source, runtimeName), 'editor runtime bytes\n');
	await mkdir(join(source, 'parts'), {recursive: true});
	await writeFile(join(source, 'parts', partName), 'notes part bytes\n');
	await mkdir(join(source, 'dist'), {recursive: true});
	await writeFile(join(source, 'dist/BUILD.json'), JSON.stringify({firstPaint: {current: false}}));

	await stageSiteFiles(source, out, '2026-12-07T00:00:00.000Z', new Map());
	await mkdir(join(out, 'parts'), {recursive: true});
	await writeFile(join(out, 'parts', partName), 'notes part bytes\n');
	await mkdir(join(out, 'docs'), {recursive: true});
	await writeFile(join(out, 'docs/agents.md'), '# Connect an AI agent to Rapier\n');
	await writeFile(join(out, 'private-rollout.html'), 'private internal file\n');

	const wrangler = parseJsonc(await readFile(join(repo, 'wrangler.jsonc'), 'utf8'));
	const ignoreText = await readFile(join(repo, '.assetsignore'), 'utf8');
	const redirectRules = parseRedirects(await readFile(join(repo, '_redirects'), 'utf8'));
	const headerBlocks = parseHeaders(await readFile(join(repo, '_headers'), 'utf8'));

	async function readAdmittedAsset(assetPathname) {
		const rel = assetPathname.replace(/^\/+/, '');
		if (!rel || ['_headers', '_redirects', '.assetsignore'].includes(rel)) return null;
		if (!assetAdmitted(ignoreText, rel)) return null;
		const bytes = await readFile(join(out, rel)).catch(() => null);
		if (!bytes) return null;
		const etag = '"' + createHash('sha256').update(bytes).digest('hex').slice(0, 16) + '"';
		return {bytes, etag, contentType: contentTypeFor(assetPathname)};
	}

	async function serveStaticAssets(request) {
		const url = new URL(request.url);
		const method = request.method.toUpperCase();
		if (method !== 'GET' && method !== 'HEAD') {
			return new Response(null, {status: 405, headers: {Allow: 'GET, HEAD'}});
		}
		const requestedPath = url.pathname;
		let lookupPath = requestedPath;
		for (const rule of redirectRules) {
			if (rule.from === requestedPath) {
				if ([301, 302, 303, 307, 308].includes(rule.status)) {
					const target = /^https?:\/\//.test(rule.to) ? rule.to : url.origin + rule.to + url.search;
					return Response.redirect(target, rule.status);
				}
				if (rule.status === 200) {
					lookupPath = rule.to;
					break;
				}
			}
		}
		const found = await readAdmittedAsset(lookupPath);
		if (found) {
			const headers = new Headers({
				'Content-Type': found.contentType,
				ETag: found.etag,
			});
			applyCustomHeaders(headers, headerBlocks, requestedPath);
			if (request.headers.get('if-none-match') === found.etag) {
				return new Response(null, {status: 304, headers});
			}
			return new Response(method === 'HEAD' ? null : found.bytes, {status: 200, headers});
		}
		if (wrangler.assets?.not_found_handling === '404-page') {
			const page404 = await readAdmittedAsset('/404.html');
			const headers = new Headers({'Content-Type': 'text/html; charset=utf-8'});
			applyCustomHeaders(headers, headerBlocks, requestedPath);
			return new Response(method === 'HEAD' ? null : (page404?.bytes ?? 'Not found'), {status: 404, headers});
		}
		return new Response('Not found', {status: 404});
	}

	const state = {
		workerInvocations: 0,
		workerPaths: [],
		tracedPaths: [],
		dailyCapExhausted: false,
		runtimeName,
		partName,
		wrangler,
	};

	const env = {
		DOOR_TRACE: '1',
		ASSETS: {
			async fetch(subrequest) {
				const sub = subrequest instanceof Request ? subrequest : new Request(subrequest);
				const subUrl = new URL(sub.url);
				const found = await readAdmittedAsset(subUrl.pathname);
				if (!found) return new Response('Not found', {status: 404});
				const headers = new Headers({'Content-Type': found.contentType, ETag: found.etag});
				applyCustomHeaders(headers, headerBlocks, subUrl.pathname);
				if (sub.headers.get('if-none-match') === found.etag) return new Response(null, {status: 304, headers});
				return new Response(sub.method.toUpperCase() === 'HEAD' ? null : found.bytes, {status: 200, headers});
			},
		},
		...extraEnv,
	};

	async function edgeFetch(input, init) {
		const request = input instanceof Request ? input : new Request(ORIGIN + input, {redirect: 'manual', ...init});
		const url = new URL(request.url);
		if (matchesWorkerFirst(wrangler.assets?.run_worker_first, url.pathname)) {
			if (state.dailyCapExhausted) {
				return new Response('error code: 1027', {status: 429, headers: {'Content-Type': 'text/plain; charset=UTF-8'}});
			}
			state.workerInvocations++;
			state.workerPaths.push(url.pathname);
			const origLog = console.log;
			console.log = (...args) => {
				const line = args.join(' ');
				if (line.startsWith('door-worker ')) state.tracedPaths.push(line.slice('door-worker '.length));
				else origLog(...args);
			};
			try {
				return await worker.fetch(request, env, {waitUntil() {}});
			} finally {
				console.log = origLog;
			}
		}
		return serveStaticAssets(request);
	}

	return {
		state,
		env,
		out,
		edgeFetch,
		cleanup: () => rm(work, {recursive: true, force: true}),
	};
}

test('run_worker_first narrows strictly to code-requiring paths and excludes all static pages', async () => {
	const wrangler = parseJsonc(await readFile(join(repo, 'wrangler.jsonc'), 'utf8'));
	const workerFirst = wrangler.assets?.run_worker_first;
	assert.ok(Array.isArray(workerFirst), 'run_worker_first is an explicit path array');
	assert.ok(workerFirst.length <= 100, 'run_worker_first stays within Cloudflare 100-rule limit');

	for (const staticPath of ['/', ...Object.keys(SITE_PAGES), '/feedback', '/plain-storage.html', '/drive-picker.html',
		'/llms.txt', '/robots.txt', '/AGENTS.md', ...SYNC_RETURN_PATHS, '/parts/rapier-notes-0123456789abcdef.txt']) {
		assert.equal(matchesWorkerFirst(workerFirst, staticPath), false, staticPath + ' must not invoke the Worker');
		if (staticPath !== '/') {
			assert.equal(matchesWorkerFirst(workerFirst, staticPath + '/'), false, staticPath + '/ must redirect on Static Assets');
		}
	}

	const expectedCodeRoutes = [
		'/api/feedback',
		'/api/pro/webhook',
		'/api/pro/restore',
		'/pro/thanks',
		'/pro/thanks/',
		'/pro/redeem',
		'/pro/redeem/',
		'/api/sync/cloudflare/accounts',
		'/api/sync/cloudflare/connect',
		'/api/github/oauth/token',
		'/api/github/oauth/refresh',
		'/jxl/animated',
		'/jxl/animated/',
		'/jxl/xr',
		'/jxl/xr/',
		'/jxl/glitch',
		'/jxl/glitch/',
		'/jxl/docs',
		'/jxl/docs/index.html',
	];
	for (const codePath of expectedCodeRoutes) {
		assert.equal(matchesWorkerFirst(workerFirst, codePath), true, codePath + ' must invoke the Worker first');
	}
});

test('all static pages, redirects, OAuth return pages, runtime parts, and 404s invoke zero Worker requests and survive Worker daily cap exhaustion', async () => {
	const edge = await createStagedSiteEdge();
	try {
		const home = await edge.edgeFetch('/');
		assert.equal(home.status, 200);
		assert.match(home.headers.get('content-security-policy') || '', /^default-src 'none'; frame-src 'self'/);
		assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
		assert.equal(home.headers.get('cache-control'), 'no-cache');

		for (const path of Object.keys(SITE_PAGES)) {
			const slash = await edge.edgeFetch(path + '/?keep=1');
			assert.equal(slash.status, 308, path + '/ redirects 308');
			assert.equal(slash.headers.get('location'), ORIGIN + path + '?keep=1');

			const res = await edge.edgeFetch(path);
			assert.equal(res.status, 200, path + ' serves 200 from Static Assets');
			assert.match(res.headers.get('content-type') || '', /^text\/html\b/);
			assert.match(res.headers.get('content-security-policy') || '', /^default-src 'none'; frame-src 'self'/);
			assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
			assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
			const html = await res.text();
			assert.ok(html.includes(`<link rel="canonical" href="${ORIGIN}${path}">`), path + ' carries its canonical URL');

			const etag = res.headers.get('etag');
			assert.ok(etag, path + ' carries an asset ETag');
			const cached = await edge.edgeFetch(path, {headers: {'If-None-Match': etag}});
			assert.equal(cached.status, 304, path + ' answers 304 on matching ETag');

			const head = await edge.edgeFetch(path, {method: 'HEAD'});
			assert.equal(head.status, 200, path + ' answers HEAD 200');
			assert.equal(await head.text(), '');

			const mdAttempt = await edge.edgeFetch(path, {headers: {Accept: 'text/markdown'}});
			assert.equal(mdAttempt.status, 200);
		}

		const oauthNotesReturn = await edge.edgeFetch('/notes?code=fixture-code&state=fixture-state');
		assert.equal(oauthNotesReturn.status, 200);

		for (const syncPath of SYNC_RETURN_PATHS) {
			const ret = await edge.edgeFetch(syncPath + '?code=one-time&state=s1');
			assert.equal(ret.status, 200, syncPath + ' serves sync-return.html');
			assert.match(ret.headers.get('content-security-policy') || '', /default-src 'none'/);
			assert.equal(ret.headers.get('x-robots-tag'), 'noindex');
		}
		const relay = await edge.edgeFetch('/plain-storage.html');
		assert.equal(relay.status, 200);
		assert.match(relay.headers.get('content-security-policy') || '', /connect-src https:/);

		const fbPage = await edge.edgeFetch('/feedback');
		assert.equal(fbPage.status, 200);
		assert.match(fbPage.headers.get('cache-control') || '', /\bno-store\b/);

		for (const [legacyFrom, legacyTo] of [['/png-to-jxl', '/jxl'], ['/latex', '/math'], ['/gemini', '/agents'], ['/mermaid-editor', '/diagrams'], ['/markdown-diff', '/diff']]) {
			const redir = await edge.edgeFetch(legacyFrom);
			assert.equal(redir.status, 301, legacyFrom + ' redirects 301');
			assert.equal(redir.headers.get('location'), ORIGIN + legacyTo);
		}

		const runtimeRes = await edge.edgeFetch('/' + edge.state.runtimeName);
		assert.equal(runtimeRes.status, 200);
		assert.equal(runtimeRes.headers.get('cache-control'), 'public, max-age=31536000, immutable');

		const partRes = await edge.edgeFetch('/parts/' + edge.state.partName);
		assert.equal(partRes.status, 200);
		assert.equal(partRes.headers.get('cache-control'), 'public, max-age=31536000, immutable');

		for (const discoveryPath of ['/llms.txt', '/robots.txt', '/AGENTS.md', '/.well-known/assetlinks.json']) {
			const disc = await edge.edgeFetch(discoveryPath);
			assert.equal(disc.status, 200, discoveryPath + ' serves 200 from Static Assets');
		}

		const hidden = await edge.edgeFetch('/private-rollout.html');
		assert.equal(hidden.status, 404, '.assetsignore blocks unapproved files');
		const miss = await edge.edgeFetch('/no-such-route');
		assert.equal(miss.status, 404, 'unknown path serves 404.html without Worker');

		assert.equal(edge.state.workerInvocations, 0, 'every static page, asset, redirect, and 404 cost 0 Worker requests');
		assert.deepEqual(edge.state.tracedPaths, []);

		for (const tab of ['animated', 'xr', 'glitch']) {
			for (const suffix of ['', '/']) {
				const route = `/jxl/${tab}${suffix}`;
				const tabRes = await edge.edgeFetch(route + '?from=check');
				assert.equal(tabRes.status, 302);
				assert.equal(tabRes.headers.get('location'), `${ORIGIN}/jxl?from=check#${tab}`);
			}
		}
		const docsRoot = await edge.edgeFetch('/jxl/docs');
		assert.equal(docsRoot.status, 308);
		assert.equal(docsRoot.headers.get('location'), `${ORIGIN}/jxl/docs/`);
		const docsCss = await edge.edgeFetch('/jxl/docs/docs.css');
		assert.equal(docsCss.status, 200);
		assert.equal(docsCss.headers.get('etag'), DOCS_CSS_ETAG);
		assert.equal(docsCss.headers.get('x-jxl-docs-renderer'), DOCS_RENDERER_REV);
		const docsJs = await edge.edgeFetch('/jxl/docs/docs.js');
		assert.equal(docsJs.status, 200);
		assert.equal(docsJs.headers.get('etag'), DOCS_JS_ETAG);

		const proThanks = await edge.edgeFetch('/pro/thanks');
		assert.equal(proThanks.status, 400);
		assert.match(await proThanks.text(), /Restore purchase/);
		const proThanksHead = await edge.edgeFetch('/pro/thanks/', {method: 'HEAD'});
		assert.equal(proThanksHead.status, 204);

		const fbMethod = await edge.edgeFetch('/api/feedback');
		assert.equal(fbMethod.status, 405);
		const setupUnauth = await edge.edgeFetch('/api/sync/cloudflare/accounts');
		assert.equal(setupUnauth.status, 401);
		const ghMethod = await edge.edgeFetch('/api/github/oauth/token');
		assert.equal(ghMethod.status, 405);
		const proRestoreMethod = await edge.edgeFetch('/api/pro/restore');
		assert.equal(proRestoreMethod.status, 405);
		const proWebhookMethod = await edge.edgeFetch('/api/pro/webhook');
		assert.equal(proWebhookMethod.status, 405);

		assert.equal(edge.state.workerInvocations, 16, 'each of the 16 dynamic requests invoked the Worker once');
		assert.equal(edge.state.tracedPaths.length, 16, 'DOOR_TRACE logged all 16 dynamic Worker entries');

		edge.state.dailyCapExhausted = true;
		const beforeCapHits = edge.state.workerInvocations;
		for (const staticAfterCap of ['/', '/notes', '/draw', '/watercolor', '/jxl', '/sync/cloudflare', '/plain-storage.html']) {
			const res = await edge.edgeFetch(staticAfterCap);
			assert.equal(res.status, 200, staticAfterCap + ' stays online at 200 OK even when Worker daily cap is exhausted');
		}
		assert.equal(edge.state.workerInvocations, beforeCapHits);
		const apiAfterCap = await edge.edgeFetch('/api/sync/cloudflare/accounts');
		assert.equal(apiAfterCap.status, 429, 'run_worker_first route returns 429 when Worker daily cap is exhausted');
	} finally {
		await edge.cleanup();
	}
});

const SYNC_LIMIT_WORDS = 'too many tries. wait a minute and try again. your notes are safe here.';

function createClockedLimiter(limit, periodSec, clock) {
	const periodMs = periodSec * 1000;
	const buckets = new Map();
	const seenKeys = [];
	return {
		seenKeys,
		async limit({key} = {}) {
			assert.equal(typeof key, 'string');
			assert.ok(key.length >= 32, 'rate limit key must be a non-empty digest');
			seenKeys.push(key);
			const now = clock.now;
			let entry = buckets.get(key);
			if (!entry || now - entry.start >= periodMs) {
				entry = {start: now, count: 0};
				buckets.set(key, entry);
			}
			if (entry.count >= limit) return {success: false};
			entry.count++;
			return {success: true};
		},
	};
}

test('wrangler.jsonc configures free Workers Rate Limiting bindings with valid periods and non-colliding namespace IDs', async () => {
	const siteWrangler = parseJsonc(await readFile(join(repo, 'wrangler.jsonc'), 'utf8'));
	const mcpWrangler = parseJsonc(await readFile(join(repo, 'mcp/wrangler.jsonc'), 'utf8'));
	const mcpIds = new Set((mcpWrangler.ratelimits || []).map(r => String(r.namespace_id)));
	const bindings = siteWrangler.ratelimits;
	assert.ok(Array.isArray(bindings) && bindings.length === 5, '5 rate limit bindings configured on rapier.website');

	const byName = new Map(bindings.map(b => [b.name, b]));
	const seenIds = new Set();
	for (const [name, expectedLimit] of [
		['SYNC_SETUP_CALLS', 30],
		['GITHUB_OAUTH_CALLS', 20],
		['FEEDBACK_CALLS', 10],
		['RESTORE_CALLS', 20],
		['WEBHOOK_CALLS', 120],
	]) {
		const b = byName.get(name);
		assert.ok(b, `missing binding ${name}`);
		assert.match(String(b.namespace_id), /^[1-9]\d*$/, `${name} namespace_id is a positive integer string`);
		assert.equal(mcpIds.has(String(b.namespace_id)), false, `${name} namespace_id does not collide with rapier-mcp`);
		assert.equal(seenIds.has(String(b.namespace_id)), false, `${name} namespace_id is unique`);
		seenIds.add(String(b.namespace_id));
		assert.equal(b.simple?.period, 60, `${name} uses Cloudflare-supported 60-second period`);
		assert.equal(b.simple?.limit, expectedLimit, `${name} limit matches design threshold`);
	}
});

test('Workers Rate Limiting bindings enforce thresholds per hashed IP, block upstream/D1 work on floods, and reset after 60s', async () => {
	const siteWrangler = parseJsonc(await readFile(join(repo, 'wrangler.jsonc'), 'utf8'));
	const bindingsSpec = new Map((siteWrangler.ratelimits || []).map(b => [b.name, b.simple]));
	const clock = {now: 1_800_000_000_000};
	const makeBinding = name => {
		const spec = bindingsSpec.get(name);
		assert.ok(spec, `binding ${name} must exist in wrangler.jsonc`);
		return createClockedLimiter(spec.limit, spec.period, clock);
	};

	const limiters = {
		SYNC_SETUP_CALLS: makeBinding('SYNC_SETUP_CALLS'),
		GITHUB_OAUTH_CALLS: makeBinding('GITHUB_OAUTH_CALLS'),
		FEEDBACK_CALLS: makeBinding('FEEDBACK_CALLS'),
		RESTORE_CALLS: makeBinding('RESTORE_CALLS'),
		WEBHOOK_CALLS: makeBinding('WEBHOOK_CALLS'),
	};

	let cloudflareApiCalls = 0;
	let d1Calls = 0;
	const accountId = 'a'.repeat(32);

	const env = {
		...limiters,
		GITHUB_CLIENT_ID: 'Iv23liOJVS6E01tCaN5Y',
		GITHUB_CLIENT_SECRET: 'secret-for-local-test',
		PRO_LICENSE_SIGNING_KEY: 'not-used-before-d1',
		PRO_PAYMENT_LINK: 'plink_1RapierProWeb0001',
		STRIPE_WEBHOOK_SECRET: 'whsec_test_secret',
		ASSETS: {fetch: async () => new Response('Not found', {status: 404})},
		FEEDBACK_DB: {
			prepare() {
				d1Calls++;
				return {
					bind() {
						return {
							first: async () => null,
							all: async () => ({success: true, results: []}),
							run: async () => ({success: true, meta: {changes: 0}}),
						};
					},
				};
			},
			async batch() {
				d1Calls++;
				throw new Error('synthetic D1 stop');
			},
		},
		__cloudflareFetch: async url => {
			cloudflareApiCalls++;
			const u = new URL(url);
			if (u.pathname === '/client/v4/accounts') {
				return Response.json({
					success: true,
					result: [{id: accountId, name: 'Personal'}],
					result_info: {page: 1, per_page: 50, total_count: 1, total_pages: 1},
				});
			}
			return Response.json({success: false}, {status: 404});
		},
	};

	const ipA = '198.51.100.44';
	const ipB = '198.51.100.45';

	for (let i = 1; i <= 30; i++) {
		const path = i % 2 === 1 ? '/api/sync/cloudflare/accounts' : `/api/sync/cloudflare/unknown-${i}`;
		const res = await worker.fetch(new Request(ORIGIN + path, {
			headers: {
				Origin: ORIGIN,
				'Sec-Fetch-Site': 'same-origin',
				Authorization: `Bearer token-${i}`,
				'CF-Connecting-IP': ipA,
			},
		}), env, {waitUntil() {}});
		assert.equal(res.status, i % 2 === 1 ? 200 : 404, `sync request #${i} reaches setup handler`);
	}
	const cfCallsAt30 = cloudflareApiCalls;
	assert.equal(cfCallsAt30, 15, '15 /accounts calls reached upstream mock');

	assert.equal(new Set(limiters.SYNC_SETUP_CALLS.seenKeys).size, 1, 'rotating tokens and subpaths from one IP share one hashed key');
	assert.equal(limiters.SYNC_SETUP_CALLS.seenKeys[0].includes(ipA), false, 'rate limit key never contains raw IP');

	const sync31 = await worker.fetch(new Request(ORIGIN + '/api/sync/cloudflare/accounts', {
		headers: {Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin', Authorization: 'Bearer token-31', 'CF-Connecting-IP': ipA},
	}), env, {waitUntil() {}});
	assert.equal(sync31.status, 429, '31st Cloudflare setup request in 60s returns 429');
	assert.equal(sync31.headers.get('retry-after'), '60');
	assert.equal(sync31.headers.get('cache-control'), 'no-store');
	assert.deepEqual(await sync31.json(), {error: {code: 'setup_limit', message: SYNC_LIMIT_WORDS}});
	assert.equal(cloudflareApiCalls, cfCallsAt30, 'rate-limited setup call makes zero upstream Cloudflare API subrequests');

	const syncOtherIp = await worker.fetch(new Request(ORIGIN + '/api/sync/cloudflare/accounts', {
		headers: {Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin', Authorization: 'Bearer token-other', 'CF-Connecting-IP': ipB},
	}), env, {waitUntil() {}});
	assert.equal(syncOtherIp.status, 200, 'another IP sets up Sync normally while attacker IP is limited');

	for (let i = 1; i <= 20; i++) {
		const endpoint = i % 2 === 1 ? '/api/github/oauth/token' : '/api/github/oauth/refresh';
		const res = await worker.fetch(new Request(ORIGIN + endpoint, {
			method: 'POST',
			headers: {Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json', 'CF-Connecting-IP': ipA},
			body: JSON.stringify({}),
		}), env, {waitUntil() {}});
		assert.equal(res.status, 400, `github oauth request #${i} reaches validation`);
	}
	const gh21 = await worker.fetch(new Request(ORIGIN + '/api/github/oauth/token', {
		method: 'POST',
		headers: {Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json', 'CF-Connecting-IP': ipA},
		body: JSON.stringify({}),
	}), env, {waitUntil() {}});
	assert.equal(gh21.status, 429, '21st GitHub OAuth request in 60s returns 429');
	assert.equal(gh21.headers.get('retry-after'), '60');
	assert.deepEqual(await gh21.json(), {error: 'setup_limit', message: SYNC_LIMIT_WORDS});

	const validFeedback = () => JSON.stringify({
		id: crypto.randomUUID(),
		kind: 'bug',
		message: ' test ',
		version: '1.3.0',
		source: 'web',
	});
	for (let i = 1; i <= 10; i++) {
		const res = await worker.fetch(new Request(ORIGIN + '/api/feedback', {
			method: 'POST',
			headers: {Origin: ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': ipA},
			body: validFeedback(),
		}), env, {waitUntil() {}});
		assert.equal(res.status, 503);
	}
	const d1BeforeFb11 = d1Calls;
	const fb11 = await worker.fetch(new Request(ORIGIN + '/api/feedback', {
		method: 'POST',
		headers: {Origin: ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': ipA},
		body: validFeedback(),
	}), env, {waitUntil() {}});
	assert.equal(fb11.status, 429, '11th feedback request in 60s returns 429');
	assert.equal(fb11.headers.get('access-control-allow-origin'), ORIGIN);
	assert.equal(fb11.headers.get('retry-after'), '60');
	assert.deepEqual(await fb11.json(), {error: 'rate limited'});
	assert.equal(d1Calls, d1BeforeFb11, 'rate-limited feedback request performs zero D1 queries/writes');

	for (let i = 1; i <= 20; i++) {
		const res = await worker.fetch(new Request(ORIGIN + '/api/pro/restore', {
			method: 'POST',
			headers: {Origin: ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': ipA},
			body: JSON.stringify({email: 'buyer@example.com', receipt: '1234-5678'}),
		}), env, {waitUntil() {}});
		assert.equal(res.status, 503);
	}
	const d1BeforePro21 = d1Calls;
	const pro21 = await worker.fetch(new Request(ORIGIN + '/api/pro/restore', {
		method: 'POST',
		headers: {Origin: ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': ipA},
		body: JSON.stringify({email: 'buyer@example.com', receipt: '1234-5678'}),
	}), env, {waitUntil() {}});
	assert.equal(pro21.status, 429, '21st Pro restore request in 60s returns 429');
	assert.deepEqual(await pro21.json(), {error: 'limited'});
	assert.equal(d1Calls, d1BeforePro21, 'rate-limited Pro restore performs zero D1 queries/writes');
	const redeem21 = await worker.fetch(new Request(ORIGIN + '/pro/redeem', {
		method: 'POST',
		headers: {Origin: ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded', 'CF-Connecting-IP': ipA},
		body: new URLSearchParams({product: 'opus-converter-windows', device: 'first0computer0AAAAAAA', email: 'buyer@example.com', receipt: '1234-5678'}).toString(),
	}), env, {waitUntil() {}});
	assert.equal(redeem21.status, 429, 'a Pro redeem past restore\'s budget returns 429');
	assert.deepEqual(await redeem21.json(), {error: 'limited'});
	assert.equal(d1Calls, d1BeforePro21, 'rate-limited Pro redeem performs zero D1 queries/writes');

	for (let i = 1; i <= 120; i++) {
		const res = await worker.fetch(new Request(ORIGIN + '/api/pro/webhook', {
			method: 'POST',
			headers: {'CF-Connecting-IP': ipA, 'Stripe-Signature': 't=1,v1=deadbeef'},
			body: '{}',
		}), env, {waitUntil() {}});
		assert.equal(res.status, 400);
	}
	const wh121 = await worker.fetch(new Request(ORIGIN + '/api/pro/webhook', {
		method: 'POST',
		headers: {'CF-Connecting-IP': ipA, 'Stripe-Signature': 't=1,v1=deadbeef'},
		body: '{}',
	}), env, {waitUntil() {}});
	assert.equal(wh121.status, 429, '121st Pro webhook flood request in 60s returns 429');
	assert.deepEqual(await wh121.json(), {error: 'limited'});

	clock.now += 60_000;
	const syncAfterReset = await worker.fetch(new Request(ORIGIN + '/api/sync/cloudflare/accounts', {
		headers: {Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin', Authorization: 'Bearer token-reset', 'CF-Connecting-IP': ipA},
	}), env, {waitUntil() {}});
	assert.equal(syncAfterReset.status, 200, 'rate limit resets after 60-second window');
});

test('when Sync setup or GitHub OAuth hits the Worker rate limit, the page displays the plain Sync message without semicolons', async () => {
	const clock = {now: 1_800_000_000_000};
	const env = {
		SYNC_SETUP_CALLS: createClockedLimiter(0, 60, clock),
		GITHUB_OAUTH_CALLS: createClockedLimiter(0, 60, clock),
		GITHUB_CLIENT_ID: 'Iv23liOJVS6E01tCaN5Y',
		GITHUB_CLIENT_SECRET: 'secret-for-local-test',
		ASSETS: {fetch: async () => new Response('Not found', {status: 404})},
	};
	const edgeFetch = (url, init) => worker.fetch(new Request(url, {
		...init,
		headers: {...(init?.headers || {}), Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin', 'CF-Connecting-IP': '198.51.100.99'},
	}), env, {waitUntil() {}});

	let cfError = null;
	await assert.rejects(
		ensureCloudflareSyncWorker({
			fetch: edgeFetch,
			token: {provider: 'cloudflare', tokenType: 'Bearer', accessToken: 'cf-bearer-token'},
		}),
		err => { cfError = err; return true; },
	);
	assert.equal(cfError.code, 'setup_limit');
	assert.equal(cfError.status, 429);
	assert.equal(cfError.message, SYNC_LIMIT_WORDS);

	const ghClient = createGitHubOAuthClient({
		clientId: 'Iv23liOJVS6E01tCaN5Y',
		appSlug: 'rapier-sync',
		redirectUri: CALLBACK_URI,
		fetch: edgeFetch,
	});
	let ghTokenError = null;
	await assert.rejects(
		ghClient.exchange({code: 'valid-auth-code', verifier: 'v'.repeat(43)}),
		err => { ghTokenError = err; return true; },
	);
	assert.equal(ghTokenError.code, 'setup_limit');
	assert.equal(ghTokenError.status, 429);
	assert.equal(ghTokenError.setupLimit, true);
	assert.equal(ghTokenError.message, SYNC_LIMIT_WORDS);

	let ghRefreshError = null;
	await assert.rejects(
		ghClient.refresh({refreshToken: 'ghr_' + 'r'.repeat(36)}),
		err => { ghRefreshError = err; return true; },
	);
	assert.equal(ghRefreshError.code, 'rate', 'refresh keeps transient rate code so saved grant custody and pending writes stay safe');
	assert.equal(ghRefreshError.status, 429);
	assert.equal(ghRefreshError.setupLimit, true);
	assert.equal(ghRefreshError.message, SYNC_LIMIT_WORDS);

	const syncUiCode = await readFile(join(repo, 'notes/sync-ui.js'), 'utf8');
	class Element {
		constructor(tag) {
			this.tagName = tag.toUpperCase(); this.children = []; this.listeners = new Map(); this.attributes = {};
			this.dataset = {}; this.style = {}; this.className = ''; this.value = ''; this.type = ''; this.disabled = false; this.own = '';
		}
		focus() {}
		set textContent(value) { this.own = String(value); this.children = []; }
		get textContent() { return this.own + this.children.map(c => c.textContent).join(''); }
		append(...children) { this.children.push(...children); }
		replaceChildren(...children) { this.children = children; }
		setAttribute(name, value) { this.attributes[name] = String(value); }
		getAttribute(name) { return this.attributes[name] ?? null; }
		toggleAttribute(name, force) { if (force ?? !this.attributes[name]) this.attributes[name] = ''; else delete this.attributes[name]; }
		addEventListener(type, cb) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(cb); }
		click() { for (const cb of this.listeners.get('click') || []) cb({target: this}); }
		matches(selector) {
			return selector.split(',').some(part => {
				const m = /^([a-z]*)(?:\.([\w-]+))?(?:\[type="(\w+)"\])?$/.exec(part.trim());
				return m && (!m[1] || this.tagName === m[1].toUpperCase()) &&
					(!m[2] || this.className.split(/\s+/).includes(m[2])) && (!m[3] || this.type === m[3]);
			});
		}
		querySelectorAll(selector) { return this.children.flatMap(c => [...(c.matches(selector) ? [c] : []), ...c.querySelectorAll(selector)]); }
		querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
	}
	const overlay = new Element('div'), body = new Element('div'), closeBtn = new Element('button'), heading = new Element('p');
	body.className = 'notes-sync-body'; closeBtn.className = 'notes-sync-close'; heading.className = 'settings-section__title';
	overlay.append(body, closeBtn, heading);

	let nextSyncError = null;
	const fakeSession = {
		status: () => ({provider: 'dropbox', authorized: true, hasConnection: true, busy: false, rememberAvailable: false, rememberDevice: false, notice: ''}),
		inspect: async () => {},
		plainSyncNow: async () => { throw nextSyncError; },
		conflicts: async () => [],
		plainForget: async () => {},
		signOut: async () => {},
		pause: async () => {},
		lock: async () => {},
		cancelSetup: async () => ({revocationPending: false}),
	};
	const ctx = vm.createContext({
		URL, URLSearchParams, Headers, DOMException, Promise, Map, Set, Object, Array, String, Number, Math, Date,
		AbortController, Uint8Array, TextEncoder, TextDecoder, crypto, structuredClone, queueMicrotask,
		fetch: async () => { throw new Error('no network'); },
		setTimeout: () => 1, clearTimeout: () => {},
		location: {href: ORIGIN + '/notes', origin: ORIGIN, protocol: 'https:', hash: '', assign() {}},
		history: {replaceState() {}},
		_rapierBootPathAndQuery: () => '/notes',
		navigator: {onLine: true},
		document: {
			hidden: false,
			createElement: tag => new Element(tag),
			getElementById: id => id === 'notes-sync-overlay' ? overlay : null,
			querySelector: () => null,
			addEventListener: () => {},
		},
		addEventListener: () => {},
		sessionStorage: {getItem: () => null, setItem: () => {}, removeItem: () => {}},
		RapierStorage: {scope: ''},
		RapierProducts: {WEB_FREE_SYNC: ['cloudflare']},
		RapierPlatform: {environment: {id: 'web', ready: () => Promise.resolve()}, pro: {supported: true, state: () => ({unlocked: true})}},
		_rapierFeatureAllowed: () => true,
		_rapierRequireFeature: () => {},
		_rapierNotesReady: async () => {},
		_rapierNotesStore: {folder: {}, kind: async () => 'persistent', fileReferences: async () => ({attachments: new Map(), recordings: new Map()})},
		_rapierNotes: {current: null, index: {notes: {}}, titles: new Map()},
		rapier: {document: {filename: ''}},
		_rapierNotesFlush: async () => 1,
		_rapierNotesStorageKind: async () => 'persistent',
		_rapierIsDirty: () => false,
		_rapierMutationStampIsCurrent: () => true,
		_rapierNotesFolderChanged: async () => {},
		_rapierNotesAdoptStored: async () => {},
		_rapierNotesIsLocked: () => false,
		_rapierNotesSyncBoxWear: () => {},
		_rapierProgressOver: () => ({open: () => ({end() {}}), release() {}}),
		renderSettings: () => {}, openDialog: () => {}, closeDialog: () => {}, showToast: () => {},
		RapierNotesSyncSession: {
			WEB_SYNC_PRO: false,
			PROVIDERS: {dropbox: {label: 'Dropbox'}},
			OTHER_PROVIDERS: ['dropbox'],
			KEY_PLAIN_PROVIDERS: [], KEY_PLAIN_LABELS: {}, PLAIN_DETAIL: 'plain files',
			syncAvailability: () => ({ready: true, reason: ''}),
			providerGate: () => ({ready: true, reason: ''}),
			providerUsesSignIn: () => true,
			pickerRegistered: () => false,
			readSyncState: async () => ({plain: {provider: 'dropbox', place: '/Notes'}}),
			createProviderSession: () => fakeSession,
			createRememberedDevice: () => ({}),
			createDeviceStorage: () => ({}),
		},
	});
	ctx.window = ctx; ctx.top = ctx; ctx.globalThis = ctx;
	const ui = vm.runInContext(syncUiCode + '\n;_rapierNotesSyncUi;', ctx);
	ui.open({others: true, initialize: true});
	for (let i = 0; i < 8; i++) await new Promise(setImmediate);

	for (const err of [cfError, ghTokenError, ghRefreshError]) {
		nextSyncError = err;
		const btn = body.querySelectorAll('button').find(b => b.dataset.syncKey === 'sync');
		assert.ok(btn);
		btn.click();
		for (let i = 0; i < 8; i++) await new Promise(setImmediate);
		const alerts = body.querySelectorAll('p').filter(p => p.getAttribute('role') === 'alert').map(p => p.textContent);
		assert.deepEqual(alerts, [SYNC_LIMIT_WORDS]);
		assert.equal(alerts[0].includes(';'), false, 'zero semicolons');
	}

	nextSyncError = Object.assign(new Error('Dropbox 429'), {code: 'rate', status: 429});
	body.querySelectorAll('button').find(b => b.dataset.syncKey === 'sync').click();
	for (let i = 0; i < 8; i++) await new Promise(setImmediate);
	const storageAlerts = body.querySelectorAll('p').filter(p => p.getAttribute('role') === 'alert').map(p => p.textContent);
	assert.deepEqual(storageAlerts, ['your storage is busy and will try again. your notes are safe here.']);
});
