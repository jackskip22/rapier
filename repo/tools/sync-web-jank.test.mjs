// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {dirname, extname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = resolve(process.env.RAPIER_BUILD_ROOT || join(HERE, '..'));
const {chromium} = createRequire(import.meta.url)('playwright');
const wait = ms => new Promise(done => setTimeout(done, ms));
const VIEWS = {phone: {viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true}, desktop: {viewport: {width: 1280, height: 900}}};
const {DOORS} = await import(join(ROOT, 'door-worker.js'));
const files = new Map();
for (const name of ['rapier.html', 'manifest.json', 'sw.js', 'sync-return.html']) if (existsSync(join(ROOT, name))) files.set(name, readFileSync(join(ROOT, name)));
for (const name of readdirSync(join(ROOT, 'parts'))) if (/^rapier-[a-z]+-[0-9a-f]{16}\.txt$/.test(name)) files.set('parts/' + name, readFileSync(join(ROOT, 'parts', name)));
for (const name of readdirSync(ROOT)) if (/^rapier-[a-z]+-[0-9a-f]{16}\.txt$/.test(name)) files.set(name, readFileSync(join(ROOT, name)));
const TYPES = {'.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.txt': 'text/plain'};
const serve = path => { const name = path === '/' || DOORS[path] ? 'rapier.html' : path === '/sync/github' ? 'sync-return.html' : path.slice(1), body = files.get(name); return body ? {body, type: TYPES[extname(name)] || 'application/octet-stream'} : null; };
const browser = await chromium.launch();
test.after(() => browser.close());

async function device(view, route = async () => false) {
	const context = await browser.newContext({...VIEWS[view], serviceWorkers: 'block'}), dialogs = [];
	await context.exposeBinding('rapierDialogSeen', (_source, id) => { dialogs.push(id); });
	await context.addInitScript(() => {
		const open = new WeakSet();
		const look = () => { for (const d of document.querySelectorAll('dialog')) { if (d.open && !open.has(d)) { open.add(d); globalThis.rapierDialogSeen?.(d.id || d.className); } else if (!d.open) open.delete(d); } };
		const start = () => { new MutationObserver(look).observe(document.documentElement, {subtree: true, childList: true, attributes: true, attributeFilter: ['open']}); look(); };
		if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
	});
	await context.route('https://**/*', async original => {
		const url = new URL(original.request().url());
		const fulfill = options => {
			const location = options?.headers?.location;
			if (!location || options.status !== 302) return original.fulfill(options);
			return original.fulfill({status: 200, contentType: 'text/html', body: '<!doctype html><script>location.replace(' + JSON.stringify(location) + ')</script>'});
		};
		if (url.origin === 'https://rapier.website') {
			const hit = serve(url.pathname);
			if (hit) return original.fulfill({status: 200, contentType: hit.type, body: hit.body});
			if (await route({request: () => original.request(), fulfill}, url) !== false) return;
			return original.fulfill({status: 404, body: ''});
		}
		if (await route({request: () => original.request(), fulfill}, url) === false) return original.abort();
	});
	return {context, page: await context.newPage(), dialogs};
}
async function apple(view, {slow = 0, revoked = () => false, failWrites = () => false, failReads = () => false, iphoneNotes = null} = {}) {
	const {createICloudFake} = await import(join(ROOT, 'tools/witnesses/_icloud-cloudkit-fake.mjs'));
	const {createICloudPlainStore} = await import(join(ROOT, 'notes/plain-icloud.mjs'));
	const {OTHER_SYNC} = await import(join(ROOT, 'notes/sync-config.mjs'));
	const fake = createICloudFake({...OTHER_SYNC.icloud}), asked = [];
	const made = await device(view, async (request, url) => {
		asked.push(url.hostname);
		if (url.origin === 'https://idmsa.apple.com') {
			const back = fake.consent(url.href, {param: 'ckWebAuthToken'});
			if (iphoneNotes) {
				const iphone = createICloudPlainStore({...OTHER_SYNC.icloud, token: decodeURIComponent(/[?&#]ckWebAuthToken=([^&#]*)/.exec(back)[1]), folder: 'Rapier Notes', fetch: fake.fetch});
				await iphone.destinationIdentity({create: true});
				for (const [name, text] of Object.entries(iphoneNotes)) await iphone.put(name, new TextEncoder().encode(text), {ifAbsent: true});
			}
			return request.fulfill({status: 302, headers: {location: back}, body: ''});
		}
		if (url.origin !== 'https://api.apple-cloudkit.com' && !url.hostname.endsWith('.icloud-content.com')) return false;
		const r = request.request(), cors = {'access-control-allow-origin': 'https://rapier.website', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, PUT, DELETE'};
		if (r.method() === 'OPTIONS') {
			if (url.hostname.endsWith('.icloud-content.com')) return request.fulfill({status: 200, headers: {'access-control-allow-origin': 'https://rapier.website', 'access-control-allow-methods': 'GET,OPTIONS', 'access-control-allow-headers': 'content-type'}});
			return request.fulfill({status: 204, headers: cors});
		}
		if (failWrites() && /\/(records|zones)\/modify$/.test(url.pathname)) return request.fulfill({status: 503, headers: {...cors, 'content-type': 'application/json'}, body: '{}'});
		if (failReads() && /\/(changes\/zone|records\/lookup)$/.test(url.pathname)) return request.fulfill({status: 503, headers: {...cors, 'content-type': 'application/json'}, body: '{}'});
			if (revoked()) return request.fulfill({status: 421, headers: {...cors, 'content-type': 'application/json'}, body: JSON.stringify({serverErrorCode: 'AUTHENTICATION_REQUIRED', reason: 'revoked'})});
		if (slow && !url.searchParams.has('ckWebAuthToken')) await wait(slow);
		const answer = await fake.fetch(url.href, {method: r.method(), headers: r.headers(), body: ['GET', 'HEAD'].includes(r.method()) ? undefined : r.postDataBuffer()});
		return request.fulfill({status: answer.status, headers: {...cors, ...Object.fromEntries(answer.headers)}, body: Buffer.from(await answer.arrayBuffer())});
	});
	return {...made, asked};
}
const ready = page => page.waitForFunction(() => document.body?.classList.contains('rapier-first-ready'), null, {timeout: 120000});
const settle = async page => { await ready(page); await page.evaluate(() => RapierParts.need('notes')); await wait(1500); };
const rowsNow = () => [...document.querySelectorAll('#settings-notes-section button')].map(b => (b.hidden ? '-' : '+') + b.innerText.replace(/\s+/g, ' ').trim().toLowerCase());
const sheet = page => page.evaluate(() => (document.getElementById('notes-sync-overlay')?.innerText || '').replace(/\s+/g, ' '));
const boxNow = page => page.evaluate(() => (document.getElementById('notes-sync-btn')?.innerText || '').replace(/\s+/g, ' ').trim().toLowerCase());
const syncedBox = async (page, ms = 60000) => { let words = ''; for (const at = Date.now(); Date.now() - at < ms && !/apple.*synced/.test(words); ) { await wait(250); words = await boxNow(page).catch(() => ''); } return words; };
const until = async (page, pattern, ms = 60000) => { let words = ''; for (const at = Date.now(); Date.now() - at < ms && !pattern.test(words); ) { await wait(250); words = await sheet(page).catch(() => ''); } return words; };
async function keepGithub(page) {
	await page.goto('https://rapier.website/'); await ready(page);
	await page.evaluate(async () => {
		const notes = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes', {create: true});
		const writable = await (await notes.getFileHandle('.rapier-sync.json', {create: true})).createWritable();
		await writable.write(JSON.stringify({v: 1, plain: {provider: 'github', place: 'Rapier Notes', syncedAt: Date.now() - 60000}})); await writable.close();
	});
}
const pressApple = async page => {
	await page.goto('https://rapier.website/notes'); await settle(page);
	await page.locator('button[aria-label="notes settings"]').first().click(); await wait(800);
	return page.locator('#rapier-notes-settings-panel button', {hasText: /sign in with apple/i}).first();
};

for (const view of Object.keys(VIEWS)) {
	test(view + ': two presses of Sign in with Apple are one sign-in', async () => {
		const {context, page, dialogs, asked} = await apple(view, {slow: 2500});
		try {
			const button = await pressApple(page); dialogs.length = 0;
			await button.evaluate(el => { el.click(); el.click(); });
			await page.waitForURL(/rapier\.website\/notes/, {timeout: 30000}); await ready(page);
			const words = await until(page, /icloud is read only here/i);
			assert.match(words, /icloud is read only here/i, 'the press leaves for Apple once and comes back signed in, read only (his 17 Dec 12:40): ' + words);
			assert.equal(asked.filter(host => host === 'idmsa.apple.com').length, 1, 'one trip to Apple');
			assert.doesNotMatch(words, /busy/i, 'and nothing says the storage is busy');
			assert.deepEqual(dialogs, ['notes-sync-overlay'], 'only the Sync sheet, once, after the sign-in');
		} finally { await context.close(); }
	});

	test(view + ': another service pressed in a tab that has not heard of the kept connection is told to stop it first', async () => {
		const {context, page, asked} = await apple(view);
		try {
			await page.goto('https://rapier.website/'); await settle(page);
			const other = await context.newPage(); await keepGithub(other); await other.close();
			await page.evaluate(() => document.getElementById('notes-sync-apple-btn').click());
			const words = await until(page, /stop syncing the current folder first/i, 8000);
			assert.ok(!asked.some(host => /apple\.com$/.test(host)), 'Apple is never asked: ' + JSON.stringify(asked));
			assert.match(words, /stop syncing the current folder first/i, 'the sheet says why: ' + words);
		} finally { await context.close(); }
	});

	test(view + ': an Apple sign-in that was removed says so on the next read, with the way on', async () => {
		let gone = false;
		const {context, page} = await apple(view, {revoked: () => gone, iphoneNotes: {'From iPhone.md': '# From iPhone\n'}});
		try {
			await (await pressApple(page)).click();
			await page.waitForURL(/rapier\.website\/notes/, {timeout: 30000}); await ready(page);
			await until(page, /icloud is read only here/i);
			await wait(1500); gone = true;
			await page.locator('#notes-sync-body button, .export-choice', {hasText: /^\s*read notes/i}).first().click();
			const words = await until(page, /sign in again/i, 30000);
			assert.match(words, /sign in again/i, 'the sheet says the sign-in is gone: ' + words);
			assert.doesNotMatch(words, /undefined|object|421|\bcode\b/i, 'and no raw error: ' + words);
		} finally { await context.close(); }
	});

	test(view + ': a platform-state event after Notes has loaded leaves a kept account\'s rows alone', async () => {
		const {context, page} = await device(view);
		try {
			await keepGithub(page); await page.reload(); await settle(page);
			const after = await page.evaluate('(() => { window.dispatchEvent(new Event("rapier:platform-state")); return (' + rowsNow + ')(); })()');
			assert.ok(!after.some(row => /^\+(sign in with|other sync options)/.test(row)), 'no sign-in row comes back: ' + JSON.stringify(after));
		} finally { await context.close(); }
	});

	test(view + ': a fresh load shows the kept account before anything is pressed', async () => {
		const {context, page} = await device(view);
		try {
			await keepGithub(page);
			const fresh = await context.newPage(); await page.close();
			await fresh.goto('https://rapier.website/notes'); await settle(fresh);
			const rows = await fresh.evaluate('(' + rowsNow + ')()');
			assert.ok(rows.some(row => /^\+github/.test(row)), 'the kept account shows with nothing pressed: ' + JSON.stringify(rows));
			assert.ok(!rows.some(row => /^\+(sign in with|other sync options)/.test(row)), 'no sign-in is offered beside it: ' + JSON.stringify(rows));
		} finally { await context.close(); }
	});

	test(view + ': a tab looked at again shows the connection another tab made', async () => {
		const {context, page} = await device(view);
		try {
			await page.goto('https://rapier.website/'); await settle(page);
			const other = await context.newPage(); await keepGithub(other); await other.close();
			await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await wait(4000);
			const now = await page.evaluate('(' + rowsNow + ')()');
			assert.ok(!now.some(row => /^\+(sign in with|other sync options)/.test(row)), 'no sign-in is offered beside it: ' + JSON.stringify(now));
			assert.ok(now.some(row => /^\+github/.test(row)), 'the account shows: ' + JSON.stringify(now));
		} finally { await context.close(); }
	});

	test(view + ': GitHub\'s install return opens no dialog of ours on its way to GitHub\'s authorize page', async () => {
		let leaving = false, authorize = false, authCount = 0;
		const made = await device(view, async (request, url) => {
			if (url.hostname === 'rapier.website' && url.pathname === '/api/github/oauth/token') {
				return request.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify({access_token: 'ghu_install_check', refresh_token: 'ghr_install_check', token_type: 'bearer', expires_in: 28800, refresh_token_expires_in: 15897600, scope: ''})});
			}
			if (url.hostname === 'api.github.com' && url.pathname === '/user/installations') {
				const cors = {'access-control-allow-origin': 'https://rapier.website', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS'};
				if (request.request().method() === 'OPTIONS') return request.fulfill({status: 204, headers: cors});
				return request.fulfill({status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({total_count: 0, installations: []})});
			}
			if (url.hostname !== 'github.com') return false;
			if (/\/installations\//.test(url.pathname)) {
				leaving = true; made.dialogs.length = 0;
				return request.fulfill({status: 302, headers: {location: 'https://rapier.website/sync/github?installation_id=1&setup_action=install&state=' + encodeURIComponent(url.searchParams.get('state') || '')}, body: ''});
			}
			if (!leaving && ++authCount === 1) {
				return request.fulfill({status: 302, headers: {location: 'https://rapier.website/sync/github?code=gh_first_check&state=' + encodeURIComponent(url.searchParams.get('state') || '')}, body: ''});
			}
			authorize = true;
			return request.fulfill({status: 200, contentType: 'text/html', body: '<!doctype html><title>authorize</title>'});
		});
		const {context, page, dialogs} = made;
		try {
			await page.goto('https://rapier.website/'); await settle(page);
			await page.evaluate(() => document.getElementById('notes-sync-other-btn').click()); await wait(2500);
			await page.locator('#notes-sync-overlay [data-sync-key="provider:github"]').click();
			for (const at = Date.now(); Date.now() - at < 60000 && !authorize; ) await wait(250);
			assert.ok(leaving, 'the press leaves for GitHub\'s install page');
			assert.ok(authorize, 'the install return goes on to GitHub\'s authorize page');
			assert.deepEqual(dialogs, [], 'and no dialog of ours opens on the way');
		} finally { await context.close(); }
	});

	test(view + ': a first read that fails on return says one plain line, and read notes reads the iPhone\'s notes', async () => {
		let failing = false;
		const {context, page} = await apple(view, {failReads: () => failing, iphoneNotes: {'From iPhone.md': '# From iPhone\n\nRead here.\n'}});
		try {
			await (await pressApple(page)).click();
			failing = true;
			await page.waitForURL(/rapier\.website\/notes/, {timeout: 30000}); await ready(page);
			const words = await until(page, /read notes/i);
			assert.match(words, /icloud is read only here/i, 'the sheet still says what iCloud is here: ' + words);
			assert.match(words, /sign out/i, 'and sign out stays: ' + words);
			assert.doesNotMatch(words, /undefined|object|503|\bcode\b/i, 'and no raw error: ' + words);
			failing = false;
			await page.locator('#notes-sync-body button, .export-choice', {hasText: /^\s*read notes/i}).first().click();
			let entry = null;
			for (const at = Date.now(); Date.now() - at < 30000 && !entry; ) { await wait(250); entry = await page.evaluate(async () => (await globalThis.__rapierNotesWitness?.().store.folder.read())?.index.notes['From iPhone.md'] || null).catch(() => null); }
			assert.equal(entry?.readOnlyFrom, 'icloud', 'one press reads the iPhone\'s note, marked read only');
		} finally { await context.close(); }
	});

	test(view + ': a sign-in\'s token leaves the address before the platform is up, not when the boot ends', async () => {
		const {context, page} = await device(view);
		try {
			await context.addInitScript(() => { const look = setInterval(() => { if (globalThis.RapierPlatform) { globalThis.__atPlatform = location.href; clearInterval(look); } }, 0); });
			await page.goto('https://rapier.website/notes?ckWebAuthToken=TOKEN%2Babc');
			await page.waitForFunction(() => globalThis.__atPlatform !== undefined, null, {timeout: 60000});
			const seen = await page.evaluate(() => globalThis.__atPlatform);
			assert.doesNotMatch(seen, /ckWebAuthToken|TOKEN/, 'the address holds no token once the platform is up: ' + seen);
		} finally { await context.close(); }
	});
}
