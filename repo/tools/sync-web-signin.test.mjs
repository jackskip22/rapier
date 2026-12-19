// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {dirname, extname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = resolve(process.env.RAPIER_BUILD_ROOT || join(HERE, '..'));
const require = createRequire(import.meta.url);
const {chromium} = require('playwright');
const wait = ms => new Promise(done => setTimeout(done, ms));
const VIEWS = {phone: {viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true}, desktop: {viewport: {width: 1280, height: 900}}};

const {DOORS} = await import(join(ROOT, 'door-worker.js'));
const files = new Map();
for (const name of ['rapier.html', 'manifest.json', 'sw.js']) if (existsSync(join(ROOT, name))) files.set(name, readFileSync(join(ROOT, name)));
for (const name of readdirSync(join(ROOT, 'parts'))) if (/^rapier-[a-z]+-[0-9a-f]{16}\.txt$/.test(name)) files.set('parts/' + name, readFileSync(join(ROOT, 'parts', name)));
for (const name of readdirSync(ROOT)) if (/^rapier-[a-z]+-[0-9a-f]{16}\.txt$/.test(name)) files.set(name, readFileSync(join(ROOT, name)));
const TYPES = {'.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.txt': 'text/plain'};
const serve = path => { const name = path === '/' || DOORS[path] ? 'rapier.html' : path.slice(1), body = files.get(name); return body ? {body, type: TYPES[extname(name)] || 'application/octet-stream'} : null; };

const browser = await chromium.launch();
test.after(() => browser.close());

async function device(view, route = async () => false) {
	const context = await browser.newContext({...VIEWS[view], serviceWorkers: 'block'});
	await context.route('https://**/*', async original => {
		const url = new URL(original.request().url());
		const fulfill = options => {
			const location = options?.headers?.location;
			if (!location || options.status !== 302) return original.fulfill(options);
			return original.fulfill({status: 200, contentType: 'text/html', body: '<!doctype html><script>location.replace(' + JSON.stringify(location) + ')</script>'});
		};
		if (url.origin === 'https://rapier.website') {
			const hit = serve(url.pathname);
			return hit ? original.fulfill({status: 200, contentType: hit.type, body: hit.body}) : original.fulfill({status: 404, body: ''});
		}
		if (await route({request: () => original.request(), fulfill}, url) === false) return original.abort();
	});
	const page = await context.newPage();
	return {context, page};
}
const ready = page => page.waitForFunction(() => document.body?.classList.contains('rapier-first-ready'), null, {timeout: 120000});
const rows = page => page.evaluate(() => [...document.querySelectorAll('#settings-notes-section button')].map(b => (b.hidden ? '-' : '+') + b.innerText.replace(/\s+/g, ' ').trim().toLowerCase()));
async function keepGithub(page) {
	await page.goto('https://rapier.website/'); await ready(page);
	await page.evaluate(async () => {
		const notes = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes', {create: true});
		const writable = await (await notes.getFileHandle('.rapier-sync.json', {create: true})).createWritable();
		await writable.write(JSON.stringify({v: 1, plain: {provider: 'github', place: 'Rapier Notes', syncedAt: Date.now() - 60000}})); await writable.close();
	});
}

for (const view of Object.keys(VIEWS)) {
	test(view + ': a load with a kept connection shows the account on the Sync row\'s first paint', async () => {
		const {context, page} = await device(view);
		try {
			await keepGithub(page);
			await page.goto('https://rapier.website/', {waitUntil: 'commit'});
			const seen = [];
			const started = Date.now();
			while (Date.now() - started < 6000) {
				const now = await rows(page).catch(() => null);
				if (now && now.length && JSON.stringify(now) !== JSON.stringify(seen[seen.length - 1])) seen.push(now);
				await wait(25);
			}
			const offered = seen.filter(state => state.some(row => /^\+(sign in with|other sync options)/.test(row)));
			assert.deepEqual(offered, [], 'no state of the rows ever offers a sign-in: ' + JSON.stringify(seen));
			const shown = seen.find(state => state.some(row => row.startsWith('+')));
			assert.ok(shown, 'the Sync row is shown: ' + JSON.stringify(seen));
			assert.ok(shown.some(row => /^\+github/.test(row)), 'its first shown state is the account: ' + JSON.stringify(shown));
		} finally { await context.close(); }
	});

	test(view + ': while a connection is kept, no other service signs in', async () => {
		const asked = [];
		const {context, page} = await device(view, async (request, url) => { asked.push(url.origin); return false; });
		try {
			await keepGithub(page);
			await page.reload(); await ready(page); await page.evaluate(() => RapierParts.need('notes')); await wait(1500);
			const settings = await rows(page);
			assert.ok(!settings.some(row => /^\+(sign in with|other sync options)/.test(row)), 'Settings offers no other sign-in: ' + JSON.stringify(settings));
			await page.evaluate(() => { const other = document.getElementById('notes-sync-other-btn'); other.hidden = false; other.click(); }); await wait(2500);
			const list = await page.evaluate(() => [...document.querySelectorAll('#notes-sync-overlay .export-choice__label')].map(n => n.textContent.trim().toLowerCase()));
			assert.ok(list.includes('stop syncing'), 'the sheet offers to stop the kept connection: ' + JSON.stringify(list));
			assert.deepEqual(list.filter(label => /^(icloud|onedrive|google drive|dropbox|webdav|a folder|s3)/.test(label) || /^sign in with (?!github)/.test(label)), [], 'and no other service: ' + JSON.stringify(list));
			await page.evaluate(() => { document.getElementById('notes-sync-overlay')?.querySelector('.notes-sync-close')?.click(); });
			await wait(800);
			await page.evaluate(() => { const apple = document.getElementById('notes-sync-apple-btn'); apple.hidden = false; apple.click(); }); await wait(3000);
			assert.ok(!asked.some(origin => /apple\.com$/.test(new URL(origin).hostname)), 'Apple\'s sign-in is never asked: ' + JSON.stringify(asked));
			assert.match(page.url(), /^https:\/\/rapier\.website\//, 'the page stays');
		} finally { await context.close(); }
	});

	test(view + ': Apple from Settings opens no dialog of ours, the iPhone\'s notes come in read only, and nothing is written to iCloud', async () => {
		const {createICloudFake} = await import(join(ROOT, 'tools/witnesses/_icloud-cloudkit-fake.mjs'));
		const {createICloudPlainStore} = await import(join(ROOT, 'notes/plain-icloud.mjs'));
		const {OTHER_SYNC} = await import(join(ROOT, 'notes/sync-config.mjs'));
		const fake = createICloudFake({...OTHER_SYNC.icloud});
		let returnedFromApple = false;
		const writes = [];
		const {context, page} = await device(view, async (request, url) => {
			if (url.origin === 'https://idmsa.apple.com') {
				returnedFromApple = true;
				const back = fake.consent(url.href, {param: 'ckWebAuthToken'});
				const token = decodeURIComponent(/[?&#]ckWebAuthToken=([^&#]*)/.exec(back)[1]);
				const iphone = createICloudPlainStore({...OTHER_SYNC.icloud, token, folder: 'Rapier Notes', fetch: fake.fetch});
				await iphone.destinationIdentity({create: true});
				await iphone.put('From iPhone.md', new TextEncoder().encode('# From iPhone\n\nRead here.\n'), {ifAbsent: true});
				fake.requests.length = 0;
				return request.fulfill({status: 302, headers: {location: back}, body: ''});
			}
			if (/\/(records\/modify|zones\/modify|assets\/upload)$/.test(url.pathname) || /contentws\.icloud\.com$/.test(url.hostname)) writes.push(url.pathname);
			if (url.origin === 'https://api.apple-cloudkit.com' || url.hostname.endsWith('.icloud-content.com')) {
				const r = request.request(), cors = {'access-control-allow-origin': 'https://rapier.website', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, PUT, DELETE'};
				if (r.method() === 'OPTIONS') return request.fulfill({status: 204, headers: cors});
				const answer = await fake.fetch(url.href, {method: r.method(), headers: r.headers(), body: ['GET', 'HEAD'].includes(r.method()) ? undefined : r.postDataBuffer()});
				return request.fulfill({status: answer.status, headers: {...cors, ...Object.fromEntries(answer.headers)}, body: Buffer.from(await answer.arrayBuffer())});
			}
			return false;
		});
		try {
			await context.addInitScript(() => {
				const log = text => { try { sessionStorage.setItem('signin:dialogs', JSON.stringify([...JSON.parse(sessionStorage.getItem('signin:dialogs') || '[]'), text])); } catch (_) {} };
				const open = new WeakSet();
				const look = () => {
					for (const dialog of document.querySelectorAll('dialog')) {
						if (dialog.open && !open.has(dialog)) { open.add(dialog); log(dialog.id || dialog.className); }
						else if (!dialog.open) open.delete(dialog);
					}
				};
				const start = () => { new MutationObserver(look).observe(document.documentElement, {subtree: true, childList: true, attributes: true, attributeFilter: ['open']}); look(); };
				if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
			});
			await page.goto('https://rapier.website/notes'); await ready(page); await page.evaluate(() => RapierParts.need('notes')); await wait(1500);
			await page.locator('button[aria-label="notes settings"]').first().click(); await wait(800);
			await page.evaluate(() => sessionStorage.setItem('signin:dialogs', '[]'));
			await Promise.all([
				page.waitForNavigation({url: /rapier\.website\/notes/, timeout: 30000}),
				page.locator('#rapier-notes-settings-panel button', {hasText: /sign in with apple/i}).first().click(),
			]);
			assert.ok(returnedFromApple, 'the browser left for Apple sign-in and returned');
			await ready(page);
			const started = Date.now();
			let entry = null;
			while (Date.now() - started < 60000 && !entry) { await wait(250); entry = await page.evaluate(async () => (await globalThis.__rapierNotesWitness?.().store.folder.read())?.index.notes['From iPhone.md'] || null).catch(() => null); }
			assert.equal(entry?.readOnlyFrom, 'icloud', 'the iPhone\'s note came in, marked read only');
			await page.evaluate(() => globalThis.__rapierNotesWitness().openNote('From iPhone.md')); await wait(1500);
			const access = await page.evaluate(() => ({readOnly: rapier.access.readOnly, canEdit: rapier.access.canEdit, text: rapier.document.source.read()}));
			assert.deepEqual(access, {readOnly: true, canEdit: 'icloud', text: '# From iPhone\n\nRead here.\n'}, 'it opens read only, with its words');
			const dialogs = await page.evaluate(() => JSON.parse(sessionStorage.getItem('signin:dialogs') || '[]'));
			assert.deepEqual(dialogs, ['notes-sync-overlay'], 'only the Sync sheet, once, after the sign-in');
			assert.deepEqual(writes, [], 'nothing is written to iCloud');
		} finally { await context.close(); }
	});
}
