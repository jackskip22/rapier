// SPDX-License-Identifier: AGPL-3.0-only
import {createRequire} from 'node:module';
import {readFileSync, readdirSync, mkdirSync, writeFileSync} from 'node:fs';
import {mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve, extname, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomBytes} from 'node:crypto';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const which = process.argv[2] || 'all', OUT = resolve(process.argv[3] || join(ROOT, 'tools/screens/sync-signin-20261212'));
const SCALE = Number(process.env.SIGNIN_SCALE || 1);
const VIEWS = {phone: {viewport: {width: 412, height: 915}, isMobile: true, hasTouch: true, deviceScaleFactor: SCALE}, desktop: {viewport: {width: 1280, height: 900}, deviceScaleFactor: SCALE}};
const views = (process.env.SIGNIN_VIEW || 'both') === 'both' ? ['phone', 'desktop'] : [process.env.SIGNIN_VIEW];
const LATENCY = Number(process.env.SIGNIN_LATENCY || 0);
mkdirSync(OUT, {recursive: true});

function site(root) {
	const {DOORS, doorPage} = awaitedDoors(root);
	const files = new Map();
	for (const name of ['rapier.html', 'manifest.json', 'icon-192.png', 'icon-512.png', 'sw.js', 'plain-storage.html']) files.set(name, readFileSync(resolve(root, name)));
	files.set('sync-return.html', readFileSync(resolve(ROOT, 'sync-return.html')));
	for (const name of readdirSync(resolve(root, 'parts'))) if (/^rapier-[a-z]+-[0-9a-f]{16}\.txt$/.test(name)) files.set('parts/' + name, readFileSync(resolve(root, 'parts', name)));
	for (const name of readdirSync(root)) if (/^rapier-[a-z]+-[0-9a-f]{16}\.txt$/.test(name)) files.set(name, readFileSync(resolve(root, name)));
	const html = files.get('rapier.html');
	for (const path of Object.keys(DOORS)) files.set('door-' + path.slice(1) + '.html', Buffer.from(doorPage(html, path)));
	const types = {'.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.txt': 'text/plain'};
	return path => {
		const name = path === '/sync/github' ? 'sync-return.html' : path === '/' || DOORS[path] ? 'rapier.html' : path.slice(1);
		const body = files.get(name);
		return body ? {body, type: types[extname(name)] || 'application/octet-stream'} : null;
	};
}
const doorModules = new Map();
function awaitedDoors(root) { return doorModules.get(root); }
async function loadSite(root) { doorModules.set(root, await import(resolve(ROOT, 'door-worker.js'))); return site(root); }

const require = createRequire(import.meta.url);
const {chromium} = require(['playwright', 'playwright-core', '/opt/node22/lib/node_modules/playwright'].find(name => { try { require.resolve(name); return true; } catch (_) { return false; } }));
const browser = await chromium.launch({executablePath: process.env.RAPIER_CHROME || '/opt/pw-browsers/chromium', headless: true});
const wait = ms => new Promise(done => setTimeout(done, ms));
const ready = page => page.waitForFunction(() => document.body?.classList.contains('rapier-first-ready'), null, {timeout: 120000});
const sheet = page => page.evaluate(() => (document.getElementById('notes-sync-overlay')?.innerText || '').replace(/\s+/g, ' ').trim());
const results = [];
const check = (name, ok, detail = '') => { results.push({name, ok: !!ok}); console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail ? '\n   ' + detail : '')); };
let shot = 0;
async function picture(page, label) {
	const file = String(++shot).padStart(2, '0') + '-' + label.replace(/[^a-z0-9]+/gi, '-').toLowerCase() + '.png';
	await page.screenshot({path: join(OUT, file)});
	return file;
}

async function device(serve, route, view, extra = {}) {
	const context = await browser.newContext({...VIEWS[view], serviceWorkers: 'block'});
	await context.route('https://**/*', async original => {
		const request = {request: () => original.request(), abort: (...args) => original.abort(...args), continue: (...args) => original.continue(...args),
			fulfill: options => {
				const location = options?.headers?.location || options?.headers?.Location;
				if (!location || ![301, 302, 303, 307, 308].includes(options.status)) return original.fulfill(options);
				return original.fulfill({status: 200, contentType: 'text/html', body: '<!doctype html><script>location.replace(' + JSON.stringify(location) + ')</script>'});
			}};
		const url = new URL(request.request().url());
		if (url.origin === 'https://rapier.website') {
			const handled = await route(request, url);
			if (handled !== false) return;
			const hit = serve(url.pathname);
			return hit ? request.fulfill({status: 200, contentType: hit.type, body: hit.body}) : request.fulfill({status: 404, body: ''});
		}
		if (await route(request, url) === false) return request.abort();
	});
	const page = await context.newPage();
	page.on('pageerror', error => console.log('   pageerror: ' + String(error).slice(0, 200)));
	if (process.env.SIGNIN_TRACE) {
		page.on('console', message => { if (['error', 'warning'].includes(message.type())) console.log('   console.' + message.type() + ': ' + message.text().slice(0, 300)); });
		page.on('requestfailed', request => console.log('   failed: ' + request.method() + ' ' + request.url().slice(0, 140) + ' ' + (request.failure()?.errorText || '')));
		page.on('request', request => { if (/rapier-editor|\/notes|sync\/github/.test(request.url())) console.log('   request: ' + request.resourceType() + ' ' + request.url().slice(0, 140) + (request.redirectedFrom() ? ' (redirected)' : '')); });
	}
	await page.goto('https://rapier.website/notes' + (extra.hash || ''));
	await ready(page); await page.evaluate(() => RapierParts.need('notes')); await wait(1500);
	return {context, page};
}
const tap = async (page, locator) => { const target = typeof locator === 'string' ? page.locator(locator).first() : locator.first(); await target.waitFor({state: 'visible', timeout: 15000}); await target.tap(); };
const press = (page, locator) => page.evaluate(() => matchMedia('(pointer: coarse)').matches) .then(coarse => coarse ? tap(page, locator) : (typeof locator === 'string' ? page.locator(locator) : locator).first().click({timeout: 15000}));
async function newNote(page, text) {
	await press(page, 'button[aria-label="add a note"]'); await wait(800);
	await page.evaluate(() => { [...document.querySelectorAll('button, [role=menuitem]')].find(n => /^note$/i.test((n.innerText || '').trim()) && n.getBoundingClientRect().width > 0)?.click(); });
	await wait(1200); await page.keyboard.type(text, {delay: 10}); await wait(600);
	await page.keyboard.press('Escape').catch(() => {}); await wait(600);
}
async function openSettings(page) {
	if (await page.evaluate(() => !!document.getElementById('rapier-notes-settings-overlay')?.open)) return;
	await press(page, 'button[aria-label="notes settings"]'); await wait(800);
}
const settingsButton = (page, words) => page.locator('#rapier-notes-settings-panel button', {hasText: words});
const sheetButton = (page, words) => page.locator('#notes-sync-overlay button').filter({has: page.locator('.export-choice__label', {hasText: words})});
async function waitSheet(page, pattern, ms = 120000) {
	const started = Date.now();
	while (Date.now() - started < ms) { if (pattern.test(await sheet(page))) return Date.now() - started; await wait(250); }
	return -1;
}
const syncBoxWords = page => page.evaluate(() => (document.getElementById('notes-sync-btn')?.innerText || '').replace(/\s+/g, ' ').trim());
async function waitBoxSynced(page, ms = 180000) {
	const started = Date.now();
	while (Date.now() - started < ms) { if (/synced/i.test(await syncBoxWords(page))) return Date.now() - started; await wait(250); }
	return -1;
}
const popup = page => page.evaluate(() => [...document.querySelectorAll('#toast-root [role="status"], #toast-root .toast')].map(n => n.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' | '));

async function infoRun(serve, view) {
	const {context, page} = await device(serve, async () => false, view);
	await openSettings(page);
	await press(page, settingsButton(page, /other sync options/i)); await wait(1200);
	const before = await page.evaluate(() => !!document.getElementById('notes-sync-overlay')?.open);
	await press(page, '#notes-sync-overlay [data-action="information"]'); await wait(800);
	const info = await page.evaluate(() => {
		const overlay = document.getElementById('info-overlay'), sheet = document.getElementById('notes-sync-overlay');
		const top = overlay && document.elementFromPoint(innerWidth / 2, innerHeight / 2);
		return {open: !!overlay?.open, title: overlay?.querySelector('#info-sheet-title')?.textContent || '', above: !!top && overlay.contains(top), sheetOpen: !!sheet?.open,
			words: overlay?.querySelector('.info-action-body')?.innerText.slice(0, 80) || ''};
	});
	const file = await picture(page, view + '-sync-info-above-sheet');
	await press(page, '#info-overlay [data-info-close]'); await wait(800);
	const after = await page.evaluate(() => ({info: !!document.getElementById('info-overlay')?.open, sheet: !!document.getElementById('notes-sync-overlay')?.open,
		top: document.getElementById('notes-sync-overlay')?.contains(document.elementFromPoint(innerWidth / 2, innerHeight / 2))}));
	check(view + ': (i) in the Sync sheet opens the sync words above the sheet, and closing them returns to the sheet',
		before && info.open && info.title === 'sync' && info.above && info.sheetOpen && !after.info && after.sheet && after.top,
		JSON.stringify({before, info, after, picture: file}));
	await context.close();
}

async function githubRun(serve, view) {
	const {gitServer} = await import('./witnesses/_sync-plain-github-server.mjs');
	const git = await gitServer();
	const cors = {'access-control-allow-origin': '*', 'access-control-expose-headers': 'ETag, Link, Location, Retry-After, X-GitHub-OTP, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Used, X-RateLimit-Resource, X-RateLimit-Reset, X-OAuth-Scopes, X-Accepted-OAuth-Scopes, X-Poll-Interval, X-GitHub-Media-Type, X-GitHub-SSO, X-GitHub-Request-Id, Deprecation, Sunset'};
	let used = 0, tokens = 0, apiRequests = 0, commits = 0;
	const route = async (request, url) => {
		if (url.origin === 'https://rapier.website' && url.pathname.startsWith('/api/github/oauth/')) {
			tokens++;
			return request.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify({access_token: 'ghu_fixture' + tokens, refresh_token: 'ghr_fixture' + tokens, token_type: 'bearer', expires_in: 28800, refresh_token_expires_in: 15897600, scope: ''})});
		}
		if (url.origin === 'https://rapier.website') return false;
		if (url.origin === 'https://github.com' && url.pathname === '/apps/rapier-sync/installations/new')
			return request.fulfill({status: 302, headers: {location: 'https://rapier.website/sync/github?installation_id=45&setup_action=install&state=' + url.searchParams.get('state')}, body: ''});
		if (url.origin === 'https://github.com' && url.pathname === '/login/oauth/authorize')
			return request.fulfill({status: 302, headers: {location: 'https://rapier.website/sync/github?code=fixturecode' + tokens + '&state=' + url.searchParams.get('state')}, body: ''});
		if (url.origin === 'https://api.github.com') {
			if (request.request().method() === 'OPTIONS') return request.fulfill({status: 204, headers: {...cors, 'access-control-allow-headers': 'Authorization, Accept, Content-Type, X-GitHub-Api-Version', 'access-control-allow-methods': 'GET, POST, PATCH, PUT, DELETE', 'access-control-max-age': '86400'}});
			apiRequests++; if ((request.request().postData() || '').includes('createCommitOnBranch')) commits++;
			if (LATENCY) await wait(LATENCY);
			if (url.pathname === '/user/installations') return request.fulfill({status: 200, headers: {...cors, 'content-type': 'application/json'}, body: JSON.stringify({total_count: 1,
				installations: [{id: 45, app_slug: 'rapier-sync', app_id: 6056969, account: git.metadata.owner, suspended_at: null, repository_selection: 'selected', permissions: {contents: 'write', metadata: 'read'}}]})});
			const forwarded = await git.fetch(url.href, {method: request.request().method(), headers: Object.fromEntries(Object.entries(request.request().headers()).filter(([name]) => ['accept', 'authorization', 'content-type', 'x-github-api-version'].includes(name))), body: request.request().postData() || undefined});
			const body = Buffer.from(await forwarded.arrayBuffer());
			used++;
			if (process.env.SIGNIN_TRACE) console.log('   github ' + request.request().method() + ' ' + url.pathname + url.search + ' ' + ((request.request().postData() || '').match(/createCommitOnBranch|query\(/)?.[0] || '') + ' -> ' + forwarded.status + ' ' + body.length + 'B');
			return request.fulfill({status: forwarded.status, body, headers: {...cors, 'content-type': forwarded.headers.get('content-type') || 'application/json', 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': String(5000 - used), 'x-ratelimit-used': String(used), 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3600), 'x-ratelimit-resource': 'core'}});
		}
		return false;
	};
	const {context, page} = await device(serve, route, view);
	try {
		for (let i = 0; i < 3; i++) await newNote(page, 'Note ' + i + ' written on this phone.');
		await openSettings(page);
		await picture(page, view + '-settings-not-signed-in');
		await press(page, settingsButton(page, /other sync options/i)); await wait(1000);
		await picture(page, view + '-github-other-options');
		await press(page, sheetButton(page, /^\s*github\s*$/i));
		await page.waitForURL(/rapier\.website\/(notes|sync\/github)/, {timeout: 30000}).catch(() => {});
		await ready(page); await wait(2500);
		const during = await popup(page);
		const took = await waitBoxSynced(page, 600000);
		await picture(page, view + '-github-signed-in-synced');
		check(view + ': github signs in and the first sync starts by itself, no sheet', took >= 0 && !(await sheet(page)), 'first connect: ' + took + ' ms, ' + apiRequests + ' GitHub requests, ' + commits + ' commits. popup: ' + during + '. sheet: ' + await sheet(page));
		await openSettings(page);
		const box = () => page.evaluate(() => (document.querySelector('#rapier-notes-settings-panel .rapier-notes-sync')?.innerText || '').replace(/\s+/g, ' ').trim());
		await picture(page, view + '-github-settings-box-synced');
		const boxWords = await box();
		await page.keyboard.press('Escape'); await press(page, 'button[aria-label="close settings"]').catch(() => {}); await wait(600);
		const before = git.count();
		await newNote(page, 'Written after connecting, never synced by hand.');
		let after = before;
		for (let waited = 0; waited < 30000 && after === before; waited += 500) { await wait(500); after = git.count(); }
		check(view + ': github syncs by itself after an edit', after > before, 'commits on the branch ' + before + ' then ' + after + '. box said: ' + boxWords);
		await git.change('Rapier Notes/From another device.md', new TextEncoder().encode('# From another device\n\nWritten on the laptop.\n'));
		await page.reload(); await ready(page); await page.evaluate(() => RapierParts.need('notes'));
		let arrived = false;
		for (let waited = 0; waited < 30000 && !arrived; waited += 500) { await wait(500); arrived = await page.evaluate(() => document.body.innerText.includes('From another device')); }
		check(view + ': github syncs by itself when the page opens', arrived, 'a note written on GitHub after the last sync ' + (arrived ? 'appeared' : 'did not appear') + ' after a reload');
		await openSettings(page);
		await picture(page, view + '-github-settings-box-after-edit');
		await press(page, page.locator('#rapier-notes-settings-panel .rapier-notes-sync'));
		await wait(1500);
		await waitSheet(page, /sign out/i, 30000); await wait(1500);
		await press(page, sheetButton(page, /^\s*sign out( and revoke)?\s*$/i));
		const out = await waitSheet(page, /signed out/i, 60000);
		await picture(page, view + '-github-signed-out');
		check(view + ': github signs out with one line and a way on', out >= 0 && !/remove access again/i.test(await sheet(page)), await sheet(page));
		await press(page, sheetButton(page, /^\s*github\s*$|sign in with github/i));
		await page.waitForURL(/rapier\.website/, {timeout: 30000}).catch(() => {});
		await ready(page); await wait(2500);
		check(view + ': github signs in again and syncs by itself', await waitBoxSynced(page, 120000) >= 0, await syncBoxWords(page));
		await picture(page, view + '-github-signed-in-again');
	} finally { await context.close(); await git.close(); }
}

async function journey(serve, view, name, route, signInWords) {
	const {context, page} = await device(serve, route, view);
	const signIn = async () => {
		await openSettings(page);
		await press(page, settingsButton(page, signInWords));
		await page.waitForURL(/rapier\.website\/notes/, {timeout: 30000}).catch(() => {});
		await ready(page); await wait(2500);
		return await waitBoxSynced(page, 180000) >= 0 && !(await sheet(page));
	};
	try {
		await newNote(page, name + ' note written on this phone.');
		check(view + ': ' + name + ' signs in, the first sync starts by itself and no sheet opens', await signIn(), await syncBoxWords(page));
		await picture(page, view + '-' + name + '-signed-in-synced');
		await openSettings(page);
		await picture(page, view + '-' + name + '-settings-box-synced');
		await press(page, page.locator('#rapier-notes-settings-panel .rapier-notes-sync'));
		await waitSheet(page, /sign out/i, 30000); await wait(1500);
		await press(page, sheetButton(page, /^\s*sign out( and revoke)?\s*$/i));
		await waitSheet(page, /signed out/i, 60000);
		const words = await sheet(page);
		await picture(page, view + '-' + name + '-signed-out');
		check(view + ': ' + name + ' signs out, says once where to remove access, and never loops', /signed out/i.test(words) && !/remove access again|finish removing/i.test(words), words);
		await press(page, 'button[aria-label="close sync choices"]'); await wait(800);
		check(view + ': ' + name + ' signs in again and syncs by itself', await signIn(), await syncBoxWords(page));
		await picture(page, view + '-' + name + '-signed-in-again');
	} finally { await context.close(); }
}
const withCors = (headers = {}) => ({'access-control-allow-origin': 'https://rapier.website', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, PUT, DELETE', 'access-control-expose-headers': 'X-Apple-CloudKit-Web-Auth-Token', ...headers});
async function fulfillFrom(request, response) {
	return request.fulfill({status: response.status, headers: withCors(Object.fromEntries(response.headers)), body: Buffer.from(await response.arrayBuffer())});
}

async function appleRun(serve, view) {
	const {createICloudFake} = await import('./witnesses/_icloud-cloudkit-fake.mjs');
	const {OTHER_SYNC} = await import('../notes/sync-config.mjs');
	const fake = createICloudFake({...OTHER_SYNC.icloud});
	const route = async (request, url) => {
		if (url.origin === 'https://rapier.website') return false;
		if (url.origin === 'https://idmsa.apple.com') return request.fulfill({status: 302, headers: {location: fake.consent(url.href, {param: 'ckWebAuthToken'})}, body: ''});
		if (url.origin === 'https://api.apple-cloudkit.com' || url.hostname.endsWith('.icloud-content.com') || /^p[0-9]+-contentws\.icloud\.com$/.test(url.hostname)) {
			if (request.request().method() === 'OPTIONS') return request.fulfill({status: 204, headers: withCors()});
			const r = request.request();
			return fulfillFrom(request, await fake.fetch(url.href, {method: r.method(), headers: r.headers(), body: ['GET', 'HEAD'].includes(r.method()) ? undefined : r.postDataBuffer()}));
		}
		return false;
	};
	await journey(serve, view, 'apple', route, /sign in with apple/i);
}

async function microsoftRun(serve, view) {
	const {createGraphFake} = await import('./witnesses/_graph-personal-fake.mjs');
	const fake = createGraphFake({});
	await journey(serve, view, 'microsoft', async (request, url) => url.origin === 'https://rapier.website' ? false : fake.handle(request), /sign in with microsoft/i);
}
async function microsoftIdentityRun(serve, view) {
	const {createGraphFake} = await import('./witnesses/_graph-personal-fake.mjs');
	const fake = createGraphFake({tokenScope: 'https://graph.microsoft.com/Files.ReadWrite.AppFolder https://graph.microsoft.com/User.Read openid profile email'});
	await journey(serve, view, 'microsoft-user-read', async (request, url) => url.origin === 'https://rapier.website' ? false : fake.handle(request), /sign in with microsoft/i);
}

async function cloudflareRun(view) {
	const root = process.env.CLOUDFLARE_BUILD;
	if (!root) { check(view + ': cloudflare needs CLOUDFLARE_BUILD, a build with its registration filled in', false); return; }
	const serve = await loadSite(root);
	const {Miniflare} = await import('./sync-journey-tail.mjs');
	globalThis.__rapierSigninMiniflare = {Miniflare, Response: globalThis.Response};
	const shim = join(await mkdtemp(join(tmpdir(), 'signin-mf-')), 'mf.cjs');
	await writeFile(shim, 'module.exports = globalThis.__rapierSigninMiniflare;\n');
	process.env.MINIFLARE_MODULE = shim;
	const {createCloudflareDouble} = await import('./live/cloudflare-double.mjs');
	const {CLOUDFLARE_SYNC} = await import(resolve(root, 'notes/sync-config.mjs'));
	const double = await createCloudflareDouble({provider: 'cloudflare', repoRoot: root, runId: randomBytes(12).toString('hex'), registration: {...CLOUDFLARE_SYNC, scopes: [...CLOUDFLARE_SYNC.scopes]}});
	const route = async (request, url) => {
		const r = request.request();
		const answer = await double.fetch(new Request(url.href, {method: r.method(), headers: r.headers(), body: ['GET', 'HEAD'].includes(r.method()) ? undefined : r.postDataBuffer()}));
		if (process.env.SIGNIN_TRACE) console.log('   cloudflare ' + r.method() + ' ' + url.href.slice(0, 120) + ' -> ' + (answer ? answer.status : 'page'));
		if (!answer) return false;
		return request.fulfill({status: answer.status, headers: Object.fromEntries(answer.headers), body: Buffer.from(await answer.arrayBuffer())});
	};
	const {context, page} = await device(serve, route, view);
	try {
		await openSettings(page);
		await press(page, page.locator('#rapier-notes-settings-panel .rapier-notes-sync'));
		await wait(1000);
		await press(page, sheetButton(page, /sign in with cloudflare/i));
		await page.waitForURL(/consent|oauth2/, {timeout: 30000}).catch(() => {});
		await page.locator('[data-proof-consent]').click({timeout: 15000});
		await page.waitForURL(/rapier\.website\/notes/, {timeout: 30000}).catch(() => {});
		await ready(page); await wait(3000);
		check(view + ': cloudflare signs in', await waitSheet(page, /sign out/i, 60000) >= 0, await sheet(page));
		await picture(page, view + '-cloudflare-signed-in');
		await press(page, sheetButton(page, /^\s*Sync\s*$|sync now/i));
		check(view + ': cloudflare reaches synced', await waitSheet(page, /synced|notes and files match/i, 120000) >= 0, await sheet(page));
		await picture(page, view + '-cloudflare-synced');
		await press(page, sheetButton(page, /^\s*sign out( and revoke)?\s*$/i));
		check(view + ': cloudflare signs out, back at its sign-in', await waitSheet(page, /signed out|sign in with cloudflare/i, 60000) >= 0 && !/remove access again|finish removing/i.test(await sheet(page)), await sheet(page));
		await picture(page, view + '-cloudflare-signed-out');
		await press(page, sheetButton(page, /sign in with cloudflare/i));
		await page.waitForURL(/consent|oauth2/, {timeout: 30000}).catch(() => {});
		await page.locator('[data-proof-consent]').click({timeout: 15000});
		await page.waitForURL(/rapier\.website\/notes/, {timeout: 30000}).catch(() => {});
		await ready(page); await wait(3000);
		check(view + ': cloudflare signs in again', await waitSheet(page, /sign out/i, 60000) >= 0, await sheet(page));
		await picture(page, view + '-cloudflare-signed-in-again');
	} finally { await context.close(); await double.close(); }
}

const serve = await loadSite(process.env.SIGNIN_BUILD ? resolve(process.env.SIGNIN_BUILD) : ROOT);
for (const view of views) {
	if (['info', 'all'].includes(which)) await infoRun(serve, view);
	if (['github', 'all'].includes(which)) await githubRun(serve, view);
	if (['apple', 'all'].includes(which)) await appleRun(serve, view);
	if (['microsoft', 'all'].includes(which)) await microsoftRun(serve, view);
	if (['microsoft-user-read', 'all'].includes(which)) await microsoftIdentityRun(serve, view);
	if (['cloudflare', 'all'].includes(which)) await cloudflareRun(view);
}
await browser.close();
writeFileSync(join(OUT, 'results-' + which + '.json'), JSON.stringify(results, null, 1) + '\n');
console.log(results.filter(row => row.ok).length + ' of ' + results.length + ' passed. pictures: ' + OUT);
process.exit(results.every(row => row.ok) ? 0 : 1);
