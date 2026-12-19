// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {readFile, writeFile, mkdir, access, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve, dirname, extname, sep} from 'node:path';
import {pathToFileURL, fileURLToPath} from 'node:url';
import {browserCase} from './browser-case.mjs';

const SOURCE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'https://rapier.website', CRAWL_BYTES = 500_000, BUDGET = 5000, OVER_BUDGET = 'crawler exceeded the 5000 ms navigation and render budget';
const decode = text => text.replace(/&quot;/g, '"').replace(/&#x27;|&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const META = {'description': 'name', 'og:title': 'property', 'og:description': 'property', 'og:url': 'property',
	'og:image': 'property', 'og:image:alt': 'property', 'twitter:title': 'name', 'twitter:description': 'name', 'twitter:image': 'name'};
const UNWANTED = [['startup failure', /could not start|Packed resource is incomplete/i],
	['JPEG XL notice', /can.t show JPEG XL/i], ['license wall', /GNU AFFERO GENERAL PUBLIC LICENSE/i]];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

export async function searchDefinition(source = SOURCE) {
	const [{SITE_PAGES, GUIDES, STANDALONE, doorAssetPath}, {HOME_TITLE, HOME_DESCRIPTION, HOME_H1}] = await Promise.all([
		import(pathToFileURL(join(source, 'door-worker.js')).href), import(pathToFileURL(join(source, 'tools/discovery.mjs')).href)]);
	return Object.fromEntries(['/', ...Object.keys(SITE_PAGES)].map(path => {
		const door = SITE_PAGES[path], title = door?.title || HOME_TITLE, description = door?.description || HOME_DESCRIPTION;
		const address = ORIGIN + path, card = ORIGIN + '/' + (door?.image || 'og.png');
		return [path, {file: path === '/' ? '/index.html' : STANDALONE[path] ? '/' + STANDALONE[path].file : doorAssetPath(path),
			...(GUIDES[path] ? {guideFile: GUIDES[path].file, guideHeading: GUIDES[path].name} : {}), expected: {
			title, description, canonical: address, h1: door ? door.h1 || door.name : HOME_H1,
			'og:title': title, 'og:description': description, 'og:url': address, 'og:image': card,
			'twitter:title': title, 'twitter:description': description, 'twitter:image': card,
			...(door?.image ? {'og:image:alt': door.imageAlt} : {})}}];
	}));
}

function inspect(page, expected) {
	for (const name of ['title', 'canonical', 'h1', ...Object.keys(META)]) {
		const values = page[name] || [];
		if (values.length !== 1 || !values[0]) page.failures.push(name + ': expected one nonempty value, found ' + JSON.stringify(values));
		if (name in expected && values.length === 1 && values[0] !== expected[name])
			page.failures.push(name + ': ' + JSON.stringify(values[0]) + ', expected ' + JSON.stringify(expected[name]));
	}
	for (const [name, pattern] of UNWANTED) if (pattern.test(page.text)) page.failures.push(name + ' in crawlable text');
}

function unique(pages) {
	for (const [key, label] of [['title', 'title'], ['description', 'description']]) {
		const seen = new Map();
		for (const page of pages) {
			const value = key === 'cardHash' ? page[key] : page[key]?.[0];
			if (!value) continue;
			if (seen.has(value)) page.failures.push('same ' + label + ' as ' + seen.get(value));
			else seen.set(value, page.path);
		}
	}
}

async function fromSource(root, file) {
	if (file === '/svg.html') {
		await access(join(root, 'tools/svg-page.mjs'));
		const {svgPage} = await import(pathToFileURL(join(root, 'tools/svg-page.mjs')).href);
		return Buffer.from(await svgPage(root));
	}
	if (file !== '/gallery.html') throw new Error(file + ' is missing');
	await access(join(root, 'tools/gallery-page.mjs'));
	const {galleryPage} = await import(pathToFileURL(join(root, 'tools/gallery-page.mjs')).href);
	return Buffer.from((await galleryPage(root)).html);
}

export async function staticSearchPages(root, definition) {
	definition ??= await searchDefinition();
	const failures = [], pages = [];
	const redirects = await readFile(join(root, '_redirects'), 'utf8');
	for (const [path, {file, expected}] of Object.entries(definition)) {
		const page = {path, file, failures: []}; pages.push(page);
		const escape = text => text.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&');
		if (!new RegExp('^' + escape(path) + '\\s+' + escape(file) + '\\s+200$', 'm').test(redirects)) page.failures.push('_redirects does not serve ' + file);
		let html;
		try { const bytes = await readFile(join(root, file)).catch(() => fromSource(root, file)); page.bytes = bytes.length; page.hash = sha(bytes); html = bytes.toString('utf8'); }
		catch { page.failures.push(file + ' is missing'); continue; }
		if (page.bytes > CRAWL_BYTES) page.failures.push(page.bytes + ' bytes, exceeds the ' + CRAWL_BYTES.toLocaleString('en-US') + '-byte site page ceiling');
		const head = html.slice(0, html.indexOf('<body'));
		const shown = html.replace(/<(template|script|style|noscript)\b[\s\S]*?<\/\1>/gi, '');
		const all = (pattern, text) => [...text.matchAll(pattern)].map(match => decode(match[1].trim()));
		page.title = all(/<title>([^<]*)<\/title>/g, head);
		page.canonical = all(/<link rel="canonical" href="([^"]*)">/g, head);
		page.h1 = all(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g, shown).map(text => text.replace(/<[^>]+>/g, '').trim());
		for (const [name, kind] of Object.entries(META)) page[name] = all(new RegExp('<meta ' + kind + '="' + name + '" content="([^"]*)">', 'g'), head);
		page.text = decode(shown.slice(shown.indexOf('<body')).replace(/<!--[\s\S]*?-->|<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
		inspect(page, expected);
		for (const card of new Set([...page['og:image'], ...page['twitter:image']])) {
			try {
				const address = new URL(card);
				if (address.origin !== ORIGIN || address.search || address.hash) throw Error('not a local card URL');
				const file = resolve(root, '.' + decodeURIComponent(address.pathname));
				if (!file.startsWith(resolve(root) + sep)) throw Error('outside site');
				const bytes = await readFile(file);
				if (bytes.length < 24 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw Error('not a PNG card');
				if (card === page['og:image'][0]) page.cardHash = sha(bytes);
			} catch (error) { page.failures.push('card ' + card + ' is not a nonempty file of the site: ' + error.message); }
		}
	}
	unique(pages);
	const listed = [...(await readFile(join(root, 'sitemap.xml'), 'utf8')).matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
	const addresses = Object.keys(definition).map(path => ORIGIN + path);
	for (const address of addresses) if (!listed.includes(address)) failures.push('sitemap.xml does not list ' + address);
	for (const address of listed) if (!addresses.includes(address)) failures.push('sitemap.xml lists ' + address + ', which is no page of the site');
	if (new Set(listed).size !== listed.length) failures.push('sitemap.xml lists a page twice');
	return {pages, failures: [...failures, ...pages.flatMap(page => page.failures.map(error => page.path + ': ' + error))]};
}

export async function serveSearchSite(root, {port = 0, trunc = 0} = {}) {
	root = resolve(root);
	const redirects = (await readFile(join(root, '_redirects'), 'utf8')).split('\n').map(line => line.trim().split(/\s+/)).filter(row => row.length === 3 && !row[0].startsWith('#'));
	const groups = []; let group;
	for (const line of (await readFile(join(root, '_headers'), 'utf8')).split('\n')) {
		if (!line.trim() || line.trim().startsWith('#')) continue;
		if (/^\S/.test(line)) { group = {path: line.trim(), headers: {}}; groups.push(group); }
		else if (group && line.includes(':')) { const at = line.indexOf(':'); group.headers[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim(); }
	}
	const types = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json',
		'.png': 'image/png', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.md': 'text/markdown; charset=utf-8',
		'.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.css': 'text/css', '.wasm': 'application/wasm'};
	const server = createServer(async (req, res) => {
		try {
			const requested = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
			let path = requested;
			for (const [from, to, code] of redirects) if (from === path) {
				if (code === '200') { path = to; break; }
				res.writeHead(Number(code), {location: to}); res.end(); return;
			}
			const file = resolve(root, '.' + path);
			if (!file.startsWith(root + sep)) { res.writeHead(403); res.end(); return; }
			let body = await readFile(file);
			if (trunc && extname(file) === '.html' && body.length > trunc) body = body.subarray(0, trunc);
			const headers = {};
			for (const group of groups) if (group.path.endsWith('*') ? requested.startsWith(group.path.slice(0, -1)) : group.path === requested) Object.assign(headers, group.headers);
			res.writeHead(200, {...headers, 'content-type': types[extname(file)] || 'application/octet-stream'}); res.end(body);
		} catch {
			const page = await readFile(join(root, '404.html')).catch(() => null);
			res.writeHead(404, page ? {'content-type': types['.html']} : {}); res.end(page || 'not found');
		}
	});
	await new Promise((ok, no) => { server.once('error', no); server.listen(port, '127.0.0.1', ok); });
	return {origin: 'http://127.0.0.1:' + server.address().port, close: () => new Promise(ok => { server.close(ok); server.closeAllConnections(); })};
}

function denyCrawlerStorage() {
	const denied = () => { throw new DOMException('Storage access denied', 'SecurityError'); };
	for (const name of ['localStorage', 'sessionStorage', 'indexedDB', 'caches']) Object.defineProperty(globalThis, name, {get: denied});
	Object.defineProperty(navigator, 'gpu', {value: undefined});
	if (navigator.storage) for (const name of ['getDirectory', 'persist', 'persisted', 'estimate'])
		Object.defineProperty(navigator.storage, name, {value: async () => denied()});
	Object.defineProperty(document, 'cookie', {get: denied, set: denied});
}

function crawlerSnapshot() {
	const clone = document.documentElement.cloneNode(true);
	for (const node of clone.querySelectorAll('script,style,template,noscript')) node.remove();
	const values = (selector, attribute) => [...document.head.querySelectorAll(selector)].map(node => (attribute ? node.getAttribute(attribute) : node.textContent)?.trim() || '');
	const result = {url: location.href, title: values('title'), canonical: values('link[rel="canonical"]', 'href'),
		h1: [...clone.querySelectorAll(clone.querySelector('#editor-blocks h1') ? 'h1:not(.rapier-page-id)' : 'h1')].map(node => node.textContent.trim()),
		staticArticleWithMountedHeading: !!(clone.querySelector('#rapier-seo > article') && clone.querySelector('#editor-blocks h1')),
		text: (clone.querySelector('body')?.textContent || '').replace(/\s+/g, ' ').trim(),
		visible: document.body?.innerText || '', ready: document.body?.classList.contains('rapier-first-ready') || false,
		failed: document.body?.classList.contains('rapier-boot-failed') || false,
		gpu: !!navigator.gpu, storageDenied: ['localStorage', 'sessionStorage', 'indexedDB', 'caches'].every(name => {
			try { void globalThis[name]; return false; } catch (error) { return error.name === 'SecurityError'; }
		})};
	for (const name of ['description', 'twitter:title', 'twitter:description', 'twitter:image']) result[name] = values('meta[name="' + name + '"]', 'content');
	for (const name of ['og:title', 'og:description', 'og:url', 'og:image', 'og:image:alt']) result[name] = values('meta[property="' + name + '"]', 'content');
	return result;
}

function within(promise, ms, label) {
	let timer;
	return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error(label)), Math.max(0, ms)); })]).finally(() => clearTimeout(timer));
}

async function launchCrawler(chromium, profile, options) {
	const timeout = Number(process.env.RAPIER_CRAWL_BROWSER_TIMEOUT_MS || 600000);
	if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2147483647)
		throw Error('RAPIER_CRAWL_BROWSER_TIMEOUT_MS must be an integer from 1 to 2147483647');
	const deadline = performance.now() + timeout;
	let outcome;
	const pending = chromium.launchPersistentContext(profile, {...options, timeout: Math.max(1, Math.ceil(deadline - performance.now()))})
		.then(context => { outcome = {context, readyAt: performance.now()}; }, error => { outcome = {error}; });
	while (!outcome && performance.now() < deadline) {
		let timer;
		await Promise.race([pending, new Promise(resolve => {
			timer = setTimeout(resolve, Math.min(1000, Math.max(1, deadline - performance.now())));
		})]).finally(() => clearTimeout(timer));
	}
	await pending;
	if (outcome.error && outcome.error.name !== 'TimeoutError') throw outcome.error;
	if (outcome.context && outcome.readyAt <= deadline) return outcome.context;
	await outcome.context?.close();
	throw Error('crawler browser did not become ready before the ' + timeout + ' ms startup deadline' +
		(outcome.error ? ': ' + outcome.error.message : ''), {cause: outcome.error});
}

export async function crawlSearchPages(origin, {source = SOURCE, definition, paths, out} = {}) {
	definition ??= await searchDefinition(source); paths ??= Object.keys(definition);
	const siteOrigin = new URL(origin).origin, mapProduction = ['127.0.0.1', 'localhost'].includes(new URL(origin).hostname);
	const pin = JSON.parse(await readFile(join(source, 'tools/toolchain.json'), 'utf8')).chromium.product;
	let chromium;
	try { ({chromium} = await import(process.env.RAPIER_PLAYWRIGHT || 'playwright-core')); }
	catch { throw Error('Install playwright-core in tools/ or set RAPIER_PLAYWRIGHT to its index.mjs'); }
	const version = pin.replace(/^Chrome\//, ''), candidates = [process.env.RAPIER_CHROME,
		join(process.env.PLAYWRIGHT_BROWSERS_PATH || '/opt/pw-browsers', 'chrome-for-testing-' + version, 'chrome-linux64/chrome'),
		'/home/user/cft/chrome/linux-' + version + '/chrome-linux64/chrome'];
	let executablePath;
	for (const candidate of candidates) if (candidate && await access(candidate).then(() => true, () => false)) { executablePath = candidate; break; }
	if (!executablePath) throw Error('Install ' + pin + ' or set RAPIER_CHROME to that browser');
	const env = {...process.env};
	for (const name of Object.keys(env)) if (/^(?:https?|all|no)_proxy$/i.test(name)) delete env[name];
	const profile = await mkdtemp(join(tmpdir(), 'rapier-crawler-profile-'));
	let persistent;
	const pages = [], failures = [];
	try {
		await mkdir(join(profile, 'Default'));
		await writeFile(join(profile, 'Default/Preferences'), JSON.stringify({profile: {default_content_setting_values: {cookies: 2}}}));
		persistent = await launchCrawler(chromium, profile, {executablePath, env,
			args: ['--no-sandbox', '--no-proxy-server', '--disable-gpu', '--disable-webgpu', '--disable-blink-features=WebGPU', '--disable-field-trial-config',
				...(mapProduction ? ['--host-resolver-rules=MAP rapier.website ~NOTFOUND'] : [])]});
		const browser = persistent.browser();
		if ('Chrome/' + browser.version() !== pin) throw Error('Browser is Chrome/' + browser.version() + ', expected ' + pin);
		const userAgent = 'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/' + version + ' Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
		const crawl = async path => {
			if (!definition[path]) return {path, failures: ['not a public page'], errors: [], failedResources: []};
			const row = {path, failures: [], errors: [], failedResources: []};
			const context = await browser.newContext({userAgent, serviceWorkers: 'block', viewport: {width: 412, height: 732}, isMobile: true, hasTouch: true});
			try {
				await context.addInitScript(denyCrawlerStorage);
				const page = await context.newPage();
				page.on('pageerror', error => { if (row.errors.length < 20) row.errors.push(String(error).slice(0, 300)); });
				const offsite = new Set(), blockedResources = new Set(), mappedResources = new Set();
				const isSite = address => address.origin === siteOrigin || (mapProduction && address.origin === ORIGIN);
				context.on('request', request => {
					const address = new URL(request.url());
					if (!isSite(address) && /^https?:$/.test(address.protocol)) {
						if (request.isNavigationRequest() && request.frame() === page.mainFrame()) offsite.add(request.url());
						else blockedResources.add(request.url());
					}
				});
				context.on('response', response => {
					if (response.status() >= 400) row.failedResources.push({url: response.url(), status: response.status()});
					const location = response.headers().location;
					if (response.status() >= 300 && response.status() < 400 && location) {
						const address = new URL(location, response.url()), request = response.request();
						if (!isSite(address)) {
							if (request.isNavigationRequest() && request.frame() === page.mainFrame()) offsite.add(address.href);
							else blockedResources.add(address.href);
						}
					}
				});
				context.on('requestfailed', request => row.failedResources.push({url: request.url(), error: request.failure()?.errorText}));
				const cdp = await context.newCDPSession(page);
				await cdp.send('Network.enable');
				if (Number(process.env.RAPIER_CRAWL_CPU) > 1) await cdp.send('Emulation.setCPUThrottlingRate', {rate: Number(process.env.RAPIER_CRAWL_CPU)});
				await cdp.send('Network.setBlockedURLs', {urlPatterns: [
					{urlPattern: siteOrigin + '/*', block: false},
					...(mapProduction ? [{urlPattern: ORIGIN + '/*', block: false}] : []),
					{urlPattern: 'http://*:*/*', block: true}, {urlPattern: 'https://*:*/*', block: true}]});
				await context.route('**/*', async route => {
					try {
						const request = route.request(), address = new URL(request.url());
						if (/^https?:$/.test(address.protocol) && !isSite(address)) { await route.abort(); return; }
						const navigation = request.isNavigationRequest() && request.frame() === page.mainFrame();
						const mapped = mapProduction && address.origin === ORIGIN;
						if (mapped || navigation) {
							const local = new URL(mapped ? siteOrigin : address.origin); local.pathname = address.pathname; local.search = address.search;
							const response = await fetch(local, {redirect: 'manual', signal: AbortSignal.timeout(BUDGET)});
							if (navigation && response.status >= 300 && response.status < 400) {
								const target = new URL(response.headers.get('location') || '', address);
								row.http = response.status; row.failures.push('HTTP ' + response.status + ' redirect: ' + target.href);
								if (!isSite(target)) offsite.add(target.href);
								await route.abort(); return;
							}
							if (mapped) mappedResources.add(request.url());
							await route.fulfill({status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer())});
						} else await route.continue();
					} catch (error) { row.failures.push('staged request: ' + error.message); await route.abort().catch(() => {}); }
				});
				const started = performance.now(), deadline = started + BUDGET;
				try {
					await within((async () => {
						const response = await page.goto(new URL(path, origin).href, {waitUntil: 'domcontentloaded', timeout: BUDGET});
						row.http = response?.status();
						if (row.http !== 200) row.failures.push('HTTP ' + row.http);
						await new Promise(ok => setTimeout(ok, Math.max(0, deadline - performance.now() - 400)));
						Object.assign(row, await page.evaluate(crawlerSnapshot));
					})(), BUDGET, 'crawler exceeded the 5000 ms navigation and render budget');
				} catch (error) { row.failures.push(error.message); }
				row.ms = Math.round(performance.now() - started);
				if (row.ms > BUDGET && !row.failures.some(error => error.includes('budget'))) row.failures.push('crawler exceeded the 5000 ms navigation and render budget');
				row.blockedOffsiteResources = [...blockedResources].sort();
				row.mappedProductionResources = [...mappedResources].sort();
				for (const address of offsite) row.failures.push('offsite navigation: ' + address);
				if (row.url && !isSite(new URL(row.url))) row.failures.push('final address is offsite: ' + row.url);
				if (row.text !== undefined) {
					const {h1, ...headExpected} = definition[path].expected;
					inspect(row, {...headExpected, ...(definition[path].guideHeading ? {h1: definition[path].guideHeading} : {})});
					if (definition[path].guideFile && row.staticArticleWithMountedHeading)
						row.failures.push('static guide article remains beside its mounted document');
					if (row.gpu || !row.storageDenied) row.failures.push('crawler restrictions were not applied');
					row.textBytes = Buffer.byteLength(row.text);
				}
			} catch (error) { row.failures.push(error.message); }
			finally { await context.close(); }
			return row;
		};
		let next = 0;
		await Promise.all(Array.from({length: Math.max(1, Number(process.env.RAPIER_CRAWL_JOBS) || 4)}, async () => {
			while (next < paths.length) { const at = next++; pages[at] = await browserCase(() => crawl(paths[at])); }
		}));
		for (const [at, first] of pages.entries()) {
			if (!first.failures.length || !first.failures.every(error => error === OVER_BUDGET)) continue;
			const row = await browserCase(() => crawl(paths[at]));
			row.firstAttempt = {ms: first.ms, failures: first.failures, errors: first.errors, failedResources: first.failedResources};
			row.passOnRetry = !row.failures.length;
			pages[at] = row;
		}
	} finally { await persistent?.close(); await rm(profile, {recursive: true, force: true, maxRetries: 10, retryDelay: 200}).catch(error => console.warn('crawler profile left at ' + profile + ': ' + error.code)); }
	unique(pages);
	for (const page of pages) { page.status = page.failures.length ? 'FAIL' : 'PASS'; failures.push(...page.failures.map(error => page.path + ': ' + error)); }
	const report = {browser: pin, node: process.version, budgetMs: BUDGET, restrictions: {webgpu: 'no adapter; navigator.gpu absent in window',
		storage: 'Chrome cookie content setting blocks IDB/Cache/OPFS in windows and workers; window storage getters also denied before scripts',
		serviceWorkers: 'blocked', network: {origin: siteOrigin, productionOriginMapped: mapProduction, offsiteRequests: 'blocked by context routes', pageSubresourceRedirects: 'blocked by CDP', documentRedirects: 'refused before navigation', proxy: 'disabled',
			...(mapProduction ? {productionDNS: 'disabled; production URLs must be fulfilled from staged bytes'} : {})}}, pages, failures};
	if (out) {
		await mkdir(out, {recursive: true});
		for (const page of pages) if (page.text !== undefined) {
			const name = page.path.replace(/\W+/g, '_');
			await writeFile(join(out, name + '.txt'), page.text);
			await writeFile(join(out, name + '.visible.txt'), page.visible);
		}
		await writeFile(join(out, 'crawler.json'), JSON.stringify(report, null, 2) + '\n');
	}
	return report;
}

export async function checkSearchPages(root, {source = SOURCE, out, render = true} = {}) {
	const definition = await searchDefinition(source), staticResult = await staticSearchPages(root, definition);
	const report = {root: resolve(root), source, node: process.version, static: staticResult, rendered: {status: 'NOT PROVEN'}, failures: [...staticResult.failures]};
	if (render) {
		let site;
		try {
			for (const {guideFile} of Object.values(definition)) if (guideFile) {
				const body = await readFile(join(root, 'docs', guideFile)).catch(() => null);
				if (!body?.length) throw Error('rendered check requires the published site, including /docs/' + guideFile);
			}
			site = await serveSearchSite(root);
			report.rendered = await crawlSearchPages(site.origin, {source, definition, out});
			report.failures.push(...report.rendered.failures);
		} catch (error) { report.rendered = {status: 'BLOCKED', error: error.message}; report.failures.push('crawler: ' + error.message); }
		finally { await site?.close(); }
	}
	if (out) { await mkdir(out, {recursive: true}); await writeFile(join(out, 'search-pages.json'), JSON.stringify(report, null, 2) + '\n'); }
	return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const args = process.argv.slice(2), take = name => { const at = args.indexOf(name); return at < 0 ? undefined : args.splice(at, 2)[1]; };
	const source = take('--source'), out = take('--out'), staticAt = args.indexOf('--static'), render = staticAt < 0;
	if (!render) args.splice(staticAt, 1);
	if (args.length > 1 || args.some(arg => arg.startsWith('--'))) throw Error('Usage: check-search-pages.mjs [built-site-dir] [--source source-dir] [--out directory] [--static]');
	const report = await checkSearchPages(resolve(args[0] || '.'), {source: source && resolve(source), out: out && resolve(out), render});
	for (const page of report.static.pages) console.log('HTML', page.path.padEnd(24), page.failures.length ? 'FAIL' : 'PASS', '|', page.title?.[0], '|', page.h1?.join(' / '));
	for (const page of report.rendered.pages || []) console.log('CRAWL', page.path.padEnd(23), page.status + (page.passOnRetry ? ' on retry (first ' + page.firstAttempt.ms + ' ms)' : ''), '|', page.ms + ' ms', '|', page.textBytes + ' text bytes');
	if (!render) console.log('Rendered crawler: NOT PROVEN (--static).');
	if (report.failures.length) { console.error('search pages:\n  ' + report.failures.join('\n  ')); process.exitCode = 1; }
	else console.log('search pages: ' + report.static.pages.length + ' pages passed' + (render ? ' HTML and restricted-browser checks in ' + report.rendered.browser : ' HTML checks'));
}
