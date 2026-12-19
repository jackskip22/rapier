// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdtemp, mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gunzipSync} from 'node:zlib';
import worker, {ROBOTS_POLICY, DOORS, GUIDES, SITE_PAGES, doorAssetPath, doorPage, llmsTxt, robotsTxt} from '../door-worker.js';
import {DOCS_CSS_ETAG, DOCS_JS_ETAG, DOCS_RENDERER_REV, verifyRendererSourceHash} from '../jxl-docs-server.js';
import legacy, {doorPage as legacyDoorPage} from './door-worker-legacy.mjs';
import {DOOR_ASSET_NAMES, writeDoorAssets, siteRuntimeFiles} from './door-assets.mjs';
import {PUBLIC_TOP} from './publication-files.mjs';
import {SITE_FILES, stageSiteFiles} from './stage-site.mjs';
import {siteResourcePaths} from './release-resources.mjs';
const CONTENT_SIGNALS = ROBOTS_POLICY.contentSignals;

const repo = fileURLToPath(new URL('..', import.meta.url));
const ORIGIN = 'https://rapier.website';
const BUDGET_MS = 5;
const PUBLIC_PARTS = Object.freeze(['rapier-notes-01f728a755a3f9fd.txt', 'rapier-drawing-3ce2d724ec347173.txt']);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const withoutEarly = text => {
	const anchor = text.indexOf('<div id="rapier-first-screen"></div>'), start = text.lastIndexOf('<template id="rapier-first-early" ', anchor);
	return start >= 0 && text.slice(start, anchor).endsWith('</template>') ? text.slice(0, start) + text.slice(anchor) : text;
};
const withoutPictures = bytes => Buffer.from(withoutEarly(Buffer.from(bytes).toString('utf8').replace(/<script type="application\/rapier-runtime" id="rapier-first-paint-runtime">[^<]*<\/script>\n?/, '')));
const END = Buffer.from('<!-- RAPIER_SEO_END -->');
const HEAD_WINDOW = 65536;
const WINDOW = 1024 * 1024;

const chunked = (bytes, size) => new ReadableStream({start(controller) {
	for (let at = 0; at < bytes.length; at += size) controller.enqueue(bytes.subarray(at, Math.min(bytes.length, at + size)));
	controller.close();
}});
const atCuts = (bytes, cuts) => new ReadableStream({start(controller) {
	const points = [...new Set([0, ...cuts.filter(cut => cut > 0 && cut < bytes.length), bytes.length])].sort((a, b) => a - b);
	for (let i = 0; i < points.length - 1; i++) controller.enqueue(bytes.subarray(points[i], points[i + 1]));
	controller.close();
}});
const insert = (bytes, at, extra) => Buffer.concat([bytes.subarray(0, at), extra, bytes.subarray(at)]);
const fill = length => Buffer.alloc(length, 0x78);
function same(actual, expected, label) {
	const left = Buffer.from(actual), right = Buffer.from(expected);
	if (left.equals(right)) return;
	const n = Math.min(left.length, right.length);
	let at = 0;
	while (at < n && left[at] === right[at]) at++;
	assert.fail(label + ': ' + left.length + ' bytes against ' + right.length + ', first difference at ' + at);
}
function htmlAsset(bytes, headers = {}) {
	return new Response(bytes, {status: 200, headers: {'content-type': 'text/html; charset=utf-8', ...headers}});
}
async function readBody(response) {
	if (response.body === null) return null;
	return Buffer.from(await response.arrayBuffer());
}
async function liveRewrite(path, bytes, source) {
	const env = {ASSETS: {fetch: async request => {
		const pathname = new URL(request.url).pathname;
		if (pathname === doorAssetPath(path)) return new Response(null, {status: 404});
		return htmlAsset(source);
	}}};
	const start = process.cpuUsage();
	const response = await worker.fetch(new Request(ORIGIN + path), env);
	const body = await readBody(response);
	const cpu = process.cpuUsage(start);
	return {body, ms: (cpu.user + cpu.system) / 1000, response};
}
async function legacyRewrite(path, bytes, source) {
	const env = {ASSETS: {fetch: async () => htmlAsset(source, {'content-length': String(bytes.length), etag: '"asset"'})}};
	const response = await legacy.fetch(new Request(ORIGIN + path), env);
	return readBody(response);
}

export async function checkDoorWorker(buildRoot = repo) {
	const page = await readFile(join(buildRoot, 'index.html'));
	const redirects = await readFile(join(repo, '_redirects'), 'utf8');
	const ignore = await readFile(join(repo, '.assetsignore'), 'utf8');
	const wranglerConfig = await readFile(join(repo, 'wrangler.jsonc'), 'utf8');
	assert.equal(await readFile(join(repo, 'robots.txt'), 'utf8'), robotsTxt(), 'robots.txt is generated from door-worker.js');
	assert.equal(await readFile(join(repo, 'llms.txt'), 'utf8'), llmsTxt(), 'llms.txt is generated from door-worker.js');
	const strippedWrangler = wranglerConfig.replace(/^\s*\/\/.*$/gm, '');
	const workerFirst = JSON.parse(/"run_worker_first":\s*(\[[\s\S]*?\]|true|false)/.exec(strippedWrangler)?.[1] ?? '[]');
	const tabs = ['animated', 'xr', 'glitch'], tabRoutes = tabs.flatMap(tab => ['/jxl/' + tab, '/jxl/' + tab + '/']);
	const docsRoutes = ['/jxl/docs', '/jxl/docs/*'];
	const sitePaths = Object.keys(SITE_PAGES);
	const proRoutes = ['/pro', '/pro/', '/pro/thanks', '/pro/thanks/', '/pro/redeem', '/pro/redeem/'];
	const signatureRoutes = ['/signature/s/*'];
	assert.ok(Array.isArray(workerFirst) && workerFirst.every(route => typeof route === 'string' && (route.startsWith('/api/') || tabRoutes.includes(route) || docsRoutes.includes(route) || proRoutes.includes(route) || signatureRoutes.includes(route))), 'only API, tab, docs, Pro and signature relay routes reach the worker first');
	assert.equal(workerFirst.includes('/'), false, '/ never invokes the worker');
	for (const path of sitePaths) assert.equal(workerFirst.includes(path), false, path + ' serves from Static Assets without invoking the worker');
	for (const route of tabRoutes) {
		assert.ok(workerFirst.includes(route), route + ' reaches the worker first');
		const answer = await worker.fetch(new Request(ORIGIN + route + '?from=check'), {ASSETS: {fetch: async () => new Response('', {status: 404})}});
		assert.equal(answer.status, 302, route + ' redirects');
		assert.equal(answer.headers.get('location'), ORIGIN + '/jxl?from=check#' + route.split('/')[2], route + ' opens its tab');
	}
	const rendererHash = verifyRendererSourceHash(await readFile(join(repo, 'jxl-docs-server.js'), 'utf8'));
	assert.equal(rendererHash.ok, true, 'jxl-docs-server.js DOCS_TEMPLATE_HASH matches renderer source (' + rendererHash.actual + ')');
	for (const route of docsRoutes) assert.ok(workerFirst.includes(route), route + ' reaches the worker first');
	const docsSlash = await worker.fetch(new Request(ORIGIN + '/jxl/docs'), {ASSETS: {fetch: async () => new Response('', {status: 404})}});
	assert.equal(docsSlash.status, 308, '/jxl/docs redirects to /jxl/docs/');
	assert.equal(docsSlash.headers.get('location'), ORIGIN + '/jxl/docs/', '/jxl/docs canonical location');
	const docsCss = await worker.fetch(new Request(ORIGIN + '/jxl/docs/docs.css'), {ASSETS: {fetch: async () => new Response('', {status: 404})}});
	assert.equal(docsCss.status, 200, '/jxl/docs/docs.css answers 200');
	assert.match(docsCss.headers.get('content-type') || '', /^text\/css/);
	assert.equal(docsCss.headers.get('etag'), DOCS_CSS_ETAG, '/jxl/docs/docs.css carries byte-derived ETag');
	assert.equal(docsCss.headers.get('x-jxl-docs-renderer'), DOCS_RENDERER_REV, '/jxl/docs/docs.css carries renderer revision');
	const docsJs = await worker.fetch(new Request(ORIGIN + '/jxl/docs/docs.js'), {ASSETS: {fetch: async () => new Response('', {status: 404})}});
	assert.equal(docsJs.status, 200, '/jxl/docs/docs.js answers 200');
	assert.match(docsJs.headers.get('content-type') || '', /^text\/javascript/);
	assert.equal(docsJs.headers.get('etag'), DOCS_JS_ETAG, '/jxl/docs/docs.js carries byte-derived ETag');
	assert.equal(docsJs.headers.get('x-jxl-docs-renderer'), DOCS_RENDERER_REV, '/jxl/docs/docs.js carries renderer revision');
	assert.match(wranglerConfig, /"html_handling": "none"/);
	assert.ok(ignore.split('\n').includes('!/parts/rapier-*.txt'), 'part files in parts/ are deployable');
	for (const name of PUBLIC_PARTS) assert.equal(assetAdmitted(ignore, 'parts/' + name), true, name + ' is admitted in parts/');
	const parts = (await readdir(join(buildRoot, 'parts'))).filter(name => /^rapier-[a-z]+-[0-9a-f]{16}\.txt$/.test(name));
	assert.ok(parts.length, 'the build wrote its parts in parts/');
	for (const name of parts) assert.equal(assetAdmitted(ignore, 'parts/' + name), true, 'parts/' + name + ' is deployable');
	assert.equal(assetAdmitted(ignore, 'rapier-notes-01f728a755a3f9fd.txt'), false, 'no part file is deployed at the root');
	for (const name of await siteResourcePaths({root: repo}))
		assert.equal(assetAdmitted(ignore, name), true, name + ' is deployable');
	assert.equal(assetAdmitted(ignore, 'private-rollout.html'), false, 'a private file stays out of the asset set');
	const before = page.equals(await readFile(join(buildRoot, 'index.html')));
	assert.equal(before, true);
	for (const path of ['/', ...Object.keys(DOORS), '/agents']) same(doorPage(page, path), legacyDoorPage(page, path), 'whole page ' + path);
	same(await legacyRewrite('/notes', page, chunked(page, 16384)), legacyDoorPage(page, '/notes'), 'frozen stream matches its whole-page rewrite');

	for (const path of Object.keys(DOORS)) {
		assert.match(redirects, new RegExp('^' + path + '/ ' + path + ' 308$', 'm'), path + ' drops a trailing slash');
		assert.match(redirects, new RegExp('^' + path + ' ' + doorAssetPath(path) + ' 200$', 'm'), path + ' is its published file');
		assert.ok(ignore.split('\n').includes('!' + doorAssetPath(path)), doorAssetPath(path) + ' is deployable');
		for (const size of [16384, 1024]) {
			const served = await liveRewrite(path, page, chunked(page, size));
			same(served.body, legacyDoorPage(page, path), path + ' in ' + size + '-byte chunks');
			assert.match(served.response.headers.get('vary') || '', /\bAccept\b/i, path + ' stream sets Vary: Accept');
		}
	}
	const home = await liveRewrite('/', page, chunked(page, 4096));
	same(home.body, page, 'the home page is the canonical asset');
	const other = await worker.fetch(new Request(ORIGIN + '/sitemap.xml'), {ASSETS: {fetch: async request => {
		assert.equal(new URL(request.url).pathname, '/sitemap.xml');
		return new Response('map');
	}}});
	assert.equal(await other.text(), 'map', 'a pass-through address is the asset answer');
	const post = await worker.fetch(new Request(ORIGIN + '/privacy', {method: 'POST', body: 'x'}), {ASSETS: {fetch: async () => new Response('no', {status: 405})}});
	assert.equal(post.status, 405, 'a write is the asset answer');

	const markerCuts = [];
	for (const needle of [END, Buffer.from('<!-- RAPIER_SEO_BEGIN -->'), Buffer.from('<!-- RAPIER_DOOR_NOTES_BEGIN -->'), Buffer.from('<!-- RAPIER_DOOR_NOTES_END -->')]) {
		let from = 0;
		while (from < page.length) {
			const at = page.indexOf(needle, from);
			if (at < 0) break;
			markerCuts.push(at, at + 1, at + Math.floor(needle.length / 2), at + needle.length - 1, at + needle.length);
			from = at + needle.length;
		}
	}
	for (const cut of markerCuts) {
		const served = await liveRewrite('/notes', page, atCuts(page, [cut]));
		same(served.body, legacyDoorPage(page, '/notes'), 'marker split at ' + cut);
	}
	same((await liveRewrite('/draw', page, chunked(page, 64))).body, legacyDoorPage(page, '/draw'), 'many 64-byte chunks');

	const firstCut = page.indexOf(END) + END.length;
	const secondTail = page.indexOf(END, firstCut) + END.length;
	const insideWindow = insert(page, firstCut, fill(WINDOW - secondTail));
	const outsideWindow = insert(page, firstCut, fill(WINDOW - secondTail + 1));
	same(await liveRewrite('/commercial', insideWindow, chunked(insideWindow, 1024)).then(result => result.body), legacyDoorPage(insideWindow, '/commercial'), 'a guide closing on the window boundary is rewritten');
	same(await liveRewrite('/commercial', outsideWindow, chunked(outsideWindow, 1024)).then(result => result.body), outsideWindow, 'a guide closing past the window is the original page');
	const headInsert = HEAD_WINDOW - firstCut;
	const headExact = insert(page, page.indexOf(END), fill(headInsert));
	const headOver = insert(page, page.indexOf(END), fill(headInsert + 1));
	same((await liveRewrite('/privacy', headExact, chunked(headExact, 2048))).body, legacyDoorPage(headExact, '/privacy'), 'a head closing on its window boundary is rewritten');
	same((await liveRewrite('/privacy', headOver, chunked(headOver, 2048))).body, headOver, 'a head closing past its window is the original page');

	const bare = Buffer.from(String(page).replace('<!-- RAPIER_SEO_END -->', ''));
	same((await liveRewrite('/privacy', bare, chunked(bare, 128))).body, bare, 'a missing closing marker is the original page');
	const shaped = Buffer.from(String(page).replace(/<link rel="canonical" href="[^"]*">/, ''));
	same((await liveRewrite('/commercial', shaped, chunked(shaped, 1000))).body, shaped, 'a head of another shape is the original page');
	const guideStart = page.indexOf('<!-- RAPIER_DOOR_PRIVACY_BEGIN -->');
	const guideEnd = page.indexOf('<!-- RAPIER_DOOR_PRIVACY_END -->', guideStart);
	const removed = Buffer.concat([page.subarray(0, guideStart), page.subarray(guideEnd + '<!-- RAPIER_DOOR_PRIVACY_END -->'.length)]);
	same((await liveRewrite('/privacy', removed, chunked(removed, 777))).body, removed, 'a missing guide is the original page');
	const heading = page.indexOf('<h1>', guideStart);
	const invalid = Buffer.concat([page.subarray(0, heading + '<h1>'.length), Buffer.from([0xff]), page.subarray(heading + '<h1>'.length)]);
	same((await liveRewrite('/privacy', invalid, chunked(invalid, 4099))).body, invalid, 'invalid text in the guide is the original page');

	const seen = [];
	const encodedDoor = await worker.fetch(new Request(ORIGIN + '/privacy'), {ASSETS: {fetch: async request => {
		const pathname = new URL(request.url).pathname;
		seen.push(pathname);
		return new Response(page.subarray(0, 64), {headers: {'content-type': 'text/html', 'content-encoding': 'gzip', 'x-seen': pathname}});
	}}});
	assert.equal(encodedDoor.headers.get('x-seen'), doorAssetPath('/privacy'), 'an encoded door file is served as the asset layer gives it');
	assert.deepEqual(seen.splice(0), [doorAssetPath('/privacy')], 'an encoded door file rewrites nothing');
	const encoded = await worker.fetch(new Request(ORIGIN + '/privacy'), {ASSETS: {fetch: async request => {
		const pathname = new URL(request.url).pathname;
		seen.push(pathname);
		if (pathname === doorAssetPath('/privacy')) return new Response(null, {status: 404});
		return new Response(page.subarray(0, 64), {headers: {'content-type': 'text/html', 'content-encoding': 'gzip', 'x-seen': pathname}});
	}}});
	assert.equal(encoded.headers.get('x-seen'), '/privacy', 'an encoded page is not rewritten');
	same(await readBody(encoded), page.subarray(0, 64), 'the encoded fallback is the plain response');
	assert.deepEqual(seen, [doorAssetPath('/privacy'), '/index.html', '/privacy'], 'a missing door file and an encoded page fall open');

	let canceled = 0;
	const headAsset = new ReadableStream({
		start(controller) { controller.enqueue(page.subarray(0, 128)); controller.close(); },
		cancel() { canceled++; },
	});
	const head = await worker.fetch(new Request(ORIGIN + '/privacy', {method: 'HEAD'}), {ASSETS: {fetch: async request => {
		const pathname = new URL(request.url).pathname;
		if (pathname === doorAssetPath('/privacy')) return new Response(null, {status: 404});
		assert.equal(request.method, 'HEAD', 'a missing door file is looked up with HEAD');
		return new Response(headAsset, {status: 200, headers: {'content-type': 'text/html; charset=utf-8', etag: '"page"', 'content-length': String(page.length)}});
	}}});
	assert.equal(head.status, 200);
	assert.equal(head.body, null, 'HEAD carries no body');
	assert.equal(head.headers.get('etag'), null, 'a rewritten head does not keep the canonical validator');
	assert.match(head.headers.get('vary') || '', /\bAccept\b/i);
	assert.equal(canceled, 1, 'HEAD releases the unused page body');

	const publishedHead = await worker.fetch(new Request(ORIGIN + '/notes', {method: 'HEAD'}), {ASSETS: {fetch: async request => {
		assert.equal(request.method, 'HEAD');
		assert.equal(new URL(request.url).pathname, doorAssetPath('/notes'));
		return new Response(null, {status: 200, headers: {'content-type': 'text/html; charset=utf-8', etag: '"notes"', 'content-length': '8', 'content-security-policy': "default-src 'none'"}});
	}}});
	assert.equal(publishedHead.status, 200);
	assert.equal(publishedHead.body, null, 'a published HEAD has no body');
	assert.equal(publishedHead.headers.get('etag'), '"notes"');
	assert.equal(publishedHead.headers.get('content-security-policy'), "default-src 'none'");
	assert.match(publishedHead.headers.get('vary') || '', /\bAccept\b/i);

	const lookedUp = [];
	const conditional = await worker.fetch(new Request(ORIGIN + '/draw', {headers: {'if-none-match': '"draw"'}}), {ASSETS: {fetch: async request => {
		assert.equal(request.headers.get('if-none-match'), '"draw"');
		lookedUp.push(new URL(request.url).pathname);
		return new Response(null, {status: 304, headers: {etag: '"draw"', 'cache-control': 'no-cache'}});
	}}});
	assert.equal(conditional.status, 304);
	assert.equal(conditional.body, null, 'a conditional response has no body');
	assert.deepEqual(lookedUp, [doorAssetPath('/draw')], 'a conditional response does not open the canonical page');
	assert.equal(conditional.headers.get('etag'), '"draw"');
	assert.match(conditional.headers.get('vary') || '', /\bAccept\b/i);

	const ranged = await worker.fetch(new Request(ORIGIN + '/watercolor', {headers: {range: 'bytes=4-7'}}), {ASSETS: {fetch: async request => {
		assert.equal(request.headers.get('range'), 'bytes=4-7');
		return new Response(Uint8Array.from([4, 5, 6, 7]), {status: 206, headers: {'content-type': 'text/html', 'content-range': 'bytes 4-7/99', etag: '"water"'}});
	}}});
	assert.equal(ranged.status, 206);
	assert.equal(ranged.headers.get('content-range'), 'bytes 4-7/99');
	same(await readBody(ranged), Uint8Array.from([4, 5, 6, 7]), 'a range is the asset range');

	let reason = null, reads = 0;
	const hanging = new ReadableStream({
		pull(controller) {
			reads++;
			if (reads === 1) { controller.enqueue(new Uint8Array(32)); return; }
			return new Promise(() => {});
		},
		cancel(value) { reason = value; },
	});
	const streamed = await worker.fetch(new Request(ORIGIN + '/notes'), {ASSETS: {fetch: async request => {
		if (new URL(request.url).pathname === doorAssetPath('/notes')) return new Response(null, {status: 404});
		return htmlAsset(hanging);
	}}});
	const reader = streamed.body.getReader();
	const pending = reader.read();
	const untilHung = Date.now() + 1000;
	while (reads < 2) {
		if (Date.now() > untilHung) throw new Error('the rewrite did not wait on the next chunk');
		await new Promise(resolve => setTimeout(resolve, 1));
	}
	await reader.cancel('stop');
	await Promise.race([pending.then(() => {}, () => {}), new Promise(resolve => setTimeout(resolve, 200))]);
	assert.equal(reason, 'stop', 'cancelling the response cancels the page read');

	const temporary = await mkdtemp(join(tmpdir(), 'rapier-door-pages-'));
	try {
		const written = await writeDoorAssets(temporary, page);
		assert.deepEqual(written.sort(), Object.keys(DOORS).map(path => doorAssetPath(path).slice(1)).sort());
		for (const path of Object.keys(DOORS)) {
			const stored = await readFile(join(temporary, doorAssetPath(path).slice(1)));
			same(stored, withoutPictures(legacyDoorPage(page, path)), 'published ' + path);
			let asset = null;
			const response = await worker.fetch(new Request(ORIGIN + path), {ASSETS: {fetch: async request => {
				assert.equal(new URL(request.url).pathname, doorAssetPath(path));
				asset = new Response(stored, {headers: {'content-type': 'text/html; charset=utf-8', etag: '"stored"', 'content-security-policy': "default-src 'none'"}});
				return asset;
			}}});
			assert.equal(response, asset, path + ': the published response is returned without being read or rebuilt');
			assert.equal(response.headers.get('etag'), '"stored"');
			assert.equal(response.headers.get('content-security-policy'), "default-src 'none'");
			assert.match(response.headers.get('vary') || '', /\bAccept\b/i);
			same(await readBody(response), stored, 'served ' + path);

			const mdResponse = await worker.fetch(new Request(ORIGIN + path, {headers: {accept: 'text/markdown'}}), {ASSETS: {fetch: async request => {
				const pathname = new URL(request.url).pathname;
				if (pathname === doorAssetPath(path)) return htmlAsset(stored);
				return new Response(null, {status: 404});
			}}});
			assert.equal(mdResponse.status, 200, path + ' answers Accept: text/markdown');
			assert.equal(mdResponse.headers.get('content-type'), 'text/markdown; charset=utf-8');
			assert.match(mdResponse.headers.get('vary') || '', /\bAccept\b/i);
			assert.equal(mdResponse.headers.get('content-signal'), CONTENT_SIGNALS);
			const mdText = await mdResponse.text();
			assert.ok(mdText.includes('url: ' + ORIGIN + path), path + ' Markdown names its canonical URL');
		}
		await writeFile(join(temporary, 'keep.txt'), 'keep\n');
		const malformed = Buffer.from(page.toString('utf8').replace('<!-- RAPIER_DOOR_PRIVACY_BEGIN -->', '<!-- RAPIER_DOOR_PRIVACY_MISSING -->'));
		assert.deepEqual(await writeDoorAssets(temporary, malformed), [], 'a missing guide publishes no door file');
		for (const name of DOOR_ASSET_NAMES) await assert.rejects(readFile(join(temporary, name)), name + ' from the earlier publication is gone');
		assert.equal(await readFile(join(temporary, 'keep.txt'), 'utf8'), 'keep\n', 'only generated door files are removed');
		await proveStageDropsStaleDoors(page);
		assert.ok(page.equals(await readFile(join(buildRoot, 'index.html'))), 'the site page is unchanged');
	} finally { await rm(temporary, {recursive: true, force: true}); }

	const budgets = [];
	for (const size of [16384, 4096, 1024]) {
		await liveRewrite('/notes', page, chunked(page, size));
		const samples = [];
		for (let i = 0; i < 7; i++) {
			const plain = chunked(page, size), start = process.cpuUsage();
			await readBody(new Response(plain));
			const read = process.cpuUsage(start);
			samples.push((await liveRewrite('/notes', page, chunked(page, size))).ms - (read.user + read.system) / 1000);
		}
		samples.sort((a, b) => a - b);
		const median = samples[3];
		assert.ok(median <= BUDGET_MS, size + '-byte chunks: median CPU ' + median.toFixed(3) + ' ms exceeds ' + BUDGET_MS + ' (' + samples.map(value => value.toFixed(3)).join(', ') + ')');
		budgets.push(size + ' B median ' + median.toFixed(3) + ' ms');
	}
	const routed = await proveAssetRouting(page, buildRoot);
	return 'door worker CPU ' + budgets.join('; ') + '; published files match the frozen rewrite; ' + routed;
}

function assetAdmitted(text, name) {
	let admitted = true;
	for (const raw of text.split('\n')) {
		const line = raw.trim();
		if (!line || line.startsWith('#')) continue;
		const neg = line.startsWith('!');
		const rule = neg ? line.slice(1) : line;
		if (rule === '/*') { admitted = neg; continue; }
		if (!rule.startsWith('/')) continue;
		const pattern = rule.slice(1).replace(/[.+^${}()|[\]\\]/g, '\\$&')
			.replace(/\*\*\/|\*\*|\*/g, token => token === '**/' ? '(?:.*/)?' : token === '**' ? '.*' : '[^/]*');
		if (new RegExp('^' + pattern + '$').test(name)) admitted = neg;
	}
	return admitted;
}

async function proveStageDropsStaleDoors(page) {
	page = withoutPictures(page);
	const root = await mkdtemp(join(tmpdir(), 'rapier-door-stage-'));
	const out = join(root, 'out'), source = join(root, 'source');
	try {
		await mkdir(source);
		await mkdir(join(source, 'dist'));
		await writeFile(join(source, 'dist/BUILD.json'), JSON.stringify({firstPaint: {current: false}}));
		await mkdir(join(root, 'docs'));
		for (const guide of Object.values(GUIDES)) await writeFile(join(root, 'docs', guide.file), await readFile(join(repo, '../docs', guide.file)));
		for (const file of SITE_FILES) {
			const body = file === 'index.html' ? page
				: file === 'sitemap.xml' ? '<urlset><url><loc>https://rapier.website/</loc></url></urlset>\n'
				: file === 'llms.txt' ? llmsTxt()
				: existsSync(join(repo, file)) ? await readFile(join(repo, file)) : file + '\n';
			await writeFile(join(source, file), body);
		}
		const runtimes = siteRuntimeFiles(page.toString('utf8')), [runtime] = runtimes;
		assert.equal(runtimes.length, 2, 'the site page names the editor file and the JPEG XL worker\'s');
		for (const file of runtimes) await writeFile(join(source, file), await readFile(join(repo, file)));
		const pinned = await readFile(join(repo, runtime));
		await stageSiteFiles(source, out, '2026-10-15T00:00:00.000Z', new Map());
		same(await readFile(join(out, runtime)), pinned, 'staged ' + runtime);
		same(await readFile(join(out, runtimes[1])), await readFile(join(repo, runtimes[1])), 'staged ' + runtimes[1]);
		const ignore = await readFile(join(source, '.assetsignore'), 'utf8');
		await writeFile(join(source, '.assetsignore'), ignore.replace(/^!\/rapier-editor-\*\.txt\n/m, ''));
		await assert.rejects(stageSiteFiles(source, join(root, 'out-ignored'), '2026-10-15T00:00:00.000Z', new Map()), /\.assetsignore leaves out/);
		await writeFile(join(source, '.assetsignore'), ignore);
		await stageSiteFiles(source, out, '2026-10-15T00:00:00.000Z', new Map());
		for (const name of DOOR_ASSET_NAMES) same(await readFile(join(out, name)), doorPage(page, '/' + name.slice('door-'.length, -'.html'.length)), 'staged ' + name);
		for (const path of Object.keys(GUIDES)) assert.match(await readFile(join(out, doorAssetPath(path).slice(1)), 'utf8'), new RegExp('<link rel="canonical" href="' + ORIGIN + path + '">'), 'staged ' + path);
		await writeFile(join(source, 'index.html'), Buffer.from(page.toString('utf8').replace('<!-- RAPIER_DOOR_DRAW_BEGIN -->', '<!-- RAPIER_DOOR_DRAW_MISSING -->')));
		await assert.rejects(stageSiteFiles(source, out, '2026-10-15T00:00:00.000Z', new Map()), /door files/);
		for (const name of DOOR_ASSET_NAMES) await assert.rejects(readFile(join(out, name)), 'a later malformed stage does not keep ' + name);
		assert.equal(await readFile(join(out, 'keep-me.txt')).catch(() => null), null);
	} finally { await rm(root, {recursive: true, force: true}); }
}

async function wranglerCommand() {
	if (process.env.WRANGLER) return process.env.WRANGLER;
	const installed = '/tmp/wrangler-tool/node_modules/.bin/wrangler';
	if (!existsSync(installed)) {
		const {execFileSync} = await import('node:child_process');
		await mkdir('/tmp/wrangler-tool', {recursive: true});
		execFileSync('npm', ['install', 'wrangler@4.151.0', '--no-fund', '--no-audit'], {cwd: '/tmp/wrangler-tool', stdio: 'inherit'});
	}
	return installed;
}

async function proveAssetRouting(page, buildRoot) {
	const project = await mkdtemp(join(tmpdir(), 'rapier-door-route-'));
	const site = join(project, 'site');
	let child = null;
	const log = [];
	try {
		await mkdir(site);
		const publicPage = withoutPictures(page);
		await writeFile(join(site, 'rapier.html'), publicPage);
		const written = await writeDoorAssets(site, publicPage);
		assert.deepEqual(written.sort(), [...DOOR_ASSET_NAMES].sort(), 'the page publishes every door file');
		await mkdir(join(site, 'parts'));
		const partNames = (await readdir(join(buildRoot, 'parts'))).filter(name => /^rapier-[a-z]+-[0-9a-f]{16}\.txt$/.test(name));
		assert.ok(partNames.length, 'the build wrote its parts in parts/');
		for (const name of partNames) await writeFile(join(site, 'parts', name), await readFile(join(buildRoot, 'parts', name)));
		await writeFile(join(site, 'private-rollout.html'), 'private app bytes\n');
		for (const file of ['_redirects', '_headers', '.assetsignore']) await writeFile(join(site, file), await readFile(join(repo, file)));
		for (const file of PUBLIC_TOP.filter(path => /\.(?:mjs|js)$/.test(path))) {
			await mkdir(join(project, file, '..'), {recursive: true});
			await writeFile(join(project, file), await readFile(join(repo, file)));
		}
		const config = JSON.parse((await readFile(join(repo, 'wrangler.jsonc'), 'utf8')).replace(/^\s*\/\/.*$/gm, ''));
		delete config.d1_databases;
		await writeFile(join(project, 'wrangler.jsonc'), JSON.stringify({...config, vars: {DOOR_TRACE: '1'}, assets: {...config.assets, directory: './site'}}, null, 2));
		const port = 8799;
		const bin = await wranglerCommand();
		child = spawn(bin, ['dev', '--port', String(port), '--ip', '127.0.0.1', '--show-interactive-dev-session=false'], {cwd: project, detached: true, stdio: ['ignore', 'pipe', 'pipe']});
		const ready = new Promise((resolveReady, rejectReady) => {
			const timer = setTimeout(() => rejectReady(new Error('wrangler did not become ready\n' + log.join(''))), 90000);
			const take = chunk => {
				log.push(String(chunk));
				if (log.join('').includes('Ready on')) { clearTimeout(timer); resolveReady(); }
			};
			child.stdout.on('data', take);
			child.stderr.on('data', take);
			child.once('exit', code => { clearTimeout(timer); rejectReady(new Error('wrangler exited ' + code + '\n' + log.join(''))); });
		});
		await ready;
		const origin = 'http://127.0.0.1:' + port;
		const ask = async (path, options = {}) => {
			const response = await fetch(origin + path, options);
			const body = Buffer.from(await response.arrayBuffer());
			return {status: response.status, headers: response.headers, body};
		};
		const workerHits = () => (log.join('').match(/door-worker \S+/g) || []).length;
		const staticBefore = workerHits();
		const notesFile = await readFile(join(site, 'door-notes.html'));
		const notes = await ask('/notes');
		assert.equal(notes.status, 200);
		same(notes.body, notesFile, 'wrangler /notes');
		assert.equal(notes.headers.get('etag')?.length > 2, true, '/notes carries an asset validator');
		assert.equal(notes.headers.get('content-security-policy')?.includes("default-src 'none'"), true, '/notes keeps the site security policy');
		assert.equal(notes.headers.get('x-content-type-options'), 'nosniff');
		assert.equal(workerHits(), staticBefore, '/notes does not invoke the worker');
		const slash = await fetch(origin + '/notes/', {redirect: 'manual'});
		assert.equal(slash.status, 308);
		assert.equal(new URL(slash.headers.get('location'), origin).pathname, '/notes');
		assert.equal(workerHits(), staticBefore, 'a trailing slash does not invoke the worker');
		const home = await ask('/');
		same(home.body, publicPage, 'wrangler / is the public page');
		assert.equal(workerHits(), staticBefore, '/ does not invoke the worker');
		for (const name of partNames) {
			const part = await ask('/parts/' + name);
			assert.equal(part.status, 200, name);
			same(part.body, await readFile(join(site, 'parts', name)), name);
		}
		assert.equal(workerHits(), staticBefore, 'part files do not invoke the worker');
		const head = await ask('/draw', {method: 'HEAD'});
		assert.equal(head.status, 200);
		assert.equal(head.body.length, 0, 'HEAD has no body');
		assert.equal(head.headers.get('etag'), (await ask('/draw')).headers.get('etag'));
		const etag = notes.headers.get('etag');
		const cached = await ask('/notes', {headers: {'if-none-match': etag}});
		assert.equal(cached.status, 304);
		assert.equal(cached.body.length, 0, '304 has no body');
		assert.equal(cached.headers.get('etag'), etag);
		const ranged = await ask('/notes', {headers: {range: 'bytes=0-3'}});
		if (ranged.status === 206) same(ranged.body, notesFile.subarray(0, 4), 'range bytes');
		else { assert.equal(ranged.status, 200); same(ranged.body, notesFile, 'range falls through as the whole asset'); }
		const encoded = await ask('/watercolor', {headers: {'accept-encoding': 'gzip'}});
		const watercolor = await readFile(join(site, 'door-watercolor.html'));
		const gzipped = encoded.body.length >= 2 && encoded.body[0] === 0x1f && encoded.body[1] === 0x8b;
		same(gzipped ? gunzipSync(encoded.body) : encoded.body, watercolor, 'encoded delivery keeps the door bytes');
		assert.equal(encoded.headers.get('content-security-policy')?.includes("default-src 'none'"), true);
		const hidden = await ask('/private-rollout.html');
		assert.notEqual(hidden.body.toString(), 'private app bytes\n', 'an ignored file is not the asset answer');
		const missed = await ask('/no-such-asset');
		assert.equal(missed.status, 404);
		const tabsBefore = workerHits();
		for (const tab of ['animated', 'xr', 'glitch']) for (const route of ['/jxl/' + tab, '/jxl/' + tab + '/']) {
			const answer = await fetch(origin + route, {redirect: 'manual'});
			assert.equal(answer.status, 302, route + ' redirects');
			assert.equal(new URL(answer.headers.get('location'), origin).href, origin + '/jxl#' + tab, route + ' opens its tab');
		}
		assert.equal(workerHits(), tabsBefore + 6, 'each tab address is answered by the worker');
		const docsBefore = workerHits();
		const docsRedirect = await fetch(origin + '/jxl/docs', {redirect: 'manual'});
		assert.equal(docsRedirect.status, 308, '/jxl/docs redirects through wrangler');
		assert.equal(new URL(docsRedirect.headers.get('location'), origin).pathname, '/jxl/docs/');
		const docsStyle = await ask('/jxl/docs/docs.css');
		assert.equal(docsStyle.status, 200, '/jxl/docs/docs.css answered by the worker');
		const docsScript = await ask('/jxl/docs/docs.js');
		assert.equal(docsScript.status, 200, '/jxl/docs/docs.js answered by the worker');
		assert.equal(workerHits(), docsBefore + 3, 'docs routes are answered by the worker');
		const traced = () => (log.join('').match(/door-worker \S+/g) || []).map(line => line.slice('door-worker '.length));
		const settle = async (count, want) => {
			for (let i = 0; i < 80 && traced().length < want; i++) await new Promise(resolveWait => setTimeout(resolveWait, 25));
			await new Promise(resolveWait => setTimeout(resolveWait, 100));
			return traced().slice(count);
		};
		const routeConfig = JSON.parse((await readFile(join(repo, 'wrangler.jsonc'), 'utf8')).replace(/^\s*\/\/.*$/gm, ''));
		const firstRoutes = routeConfig.assets.run_worker_first;
		const asked = [];
		for (const route of firstRoutes.filter(route => !route.endsWith('*'))) {
			for (const [label, options] of [['HTML', {headers: {accept: 'text/html,application/xhtml+xml,*/*;q=0.8'}}],
				['Markdown', {headers: {accept: 'text/markdown'}}], ['HEAD', {method: 'HEAD'}]]) {
				const count = traced().length;
				const response = await fetch(origin + route, {redirect: 'manual', ...options});
				await response.arrayBuffer();
				assert.deepEqual(await settle(count, count + 1), [route], route + ' (' + label + ') reaches the worker, once');
			}
			asked.push(route);
		}
		assert.deepEqual(firstRoutes.filter(route => !route.endsWith('*') && !asked.includes(route)), [], 'every route the worker takes first was asked for');
		await writeFile(join(site, 'llms.txt'), llmsTxt());
		await writeFile(join(site, 'robots.txt'), robotsTxt());
		const runtimeNames = (await readdir(site)).filter(name => /^rapier-editor-[0-9a-f]{16}\.txt$/.test(name));
		const staticPaths = ['/', '/rapier.html', '/index.html', '/llms.txt', '/robots.txt', ...Object.keys(DOORS), ...DOOR_ASSET_NAMES.map(name => '/' + name),
			...runtimeNames.map(name => '/' + name), ...partNames.map(name => '/parts/' + name)];
		for (let attempt = 0; attempt < 40 && !(await fetch(origin + '/llms.txt')).ok; attempt++) await new Promise(resolveWait => setTimeout(resolveWait, 250));
		const staticCount = traced().length;
		for (const path of staticPaths) {
			const response = await fetch(origin + path, {redirect: 'manual', headers: {accept: 'text/markdown'}});
			await response.arrayBuffer();
			assert.equal(response.status, 200, path + ' is an asset hit');
		}
		assert.deepEqual(await settle(staticCount, staticCount), [], 'the home page, published files, runtime and part files never reach the worker');
		const built = Object.fromEntries(await Promise.all(DOOR_ASSET_NAMES.map(async name => [name, sha256(await readFile(join(site, name)))])));
		const parts = Object.fromEntries(await Promise.all(partNames.map(async name => [name, sha256(await readFile(join(site, 'parts', name)))])));
		await rm(join(site, 'door-commercial.html'));
		await rm(join(site, 'index.html'));
		let gone = null;
		for (let attempt = 0; attempt < 40; attempt++) {
			gone = await ask('/commercial');
			if (gone.status === 404) break;
			await new Promise(resolveWait => setTimeout(resolveWait, 250));
		}
		assert.equal(gone.status, 404, 'a missing door file with no canonical fallback is 404');
		assert.equal(gone.body.includes(Buffer.from('RAPIER_DOOR_')), false);
		return 'built rapier.html ' + sha256(publicPage) + ' build ' + JSON.stringify(built) + ' parts ' + JSON.stringify(parts) + '; wrangler serves /, trailing slashes, published, runtime and part files without the worker, every first route through it, and negotiates HTML and Markdown on doors with Vary: Accept';
	} finally {
		if (child && child.pid) {
			try { process.kill(-child.pid, 'SIGTERM'); } catch (_) {}
			await Promise.race([new Promise(resolveExit => child.once('exit', resolveExit)), new Promise(resolveExit => setTimeout(resolveExit, 3000))]);
			if (child.exitCode === null) { try { process.kill(-child.pid, 'SIGKILL'); } catch (_) {} }
		}
		await rm(project, {recursive: true, force: true});
	}
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	checkDoorWorker(process.argv[2] || repo).then(report => { console.log(report); }, error => { console.error(error); process.exitCode = 1; });
}
