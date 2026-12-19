// SPDX-License-Identifier: AGPL-3.0-only
import {createRequire} from 'node:module';
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {dirname, extname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
const require = createRequire(import.meta.url);
const {chromium} = require('playwright');
const ROOT = resolve(process.env.RAPIER_BUILD_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
const {DOORS} = await import(join(ROOT, 'door-worker.js'));
const files = new Map();
for (const name of ['rapier.html', 'manifest.json', 'sync-return.html']) if (existsSync(join(ROOT, name))) files.set(name, readFileSync(join(ROOT, name)));
for (const name of readdirSync(join(ROOT, 'parts'))) if (/^rapier-[a-z]+-[0-9a-f]{16}\.txt$/.test(name)) files.set('parts/' + name, readFileSync(join(ROOT, 'parts', name)));
const TYPES = {'.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.txt': 'text/plain'};
const WORDS = 'Typed just before signing in 🌿.';

test('the GitHub return is handed to /notes once, after the note is kept, and a reload replays nothing', {timeout: 300000}, async () => {
	const browser = await chromium.launch();
	try {
		const context = await browser.newContext({viewport: {width: 1280, height: 900}, serviceWorkers: 'block'});
		const seen = [], exchanges = [];
		let page, observer;
		await context.route('**/*', async route => {
			const request = route.request(), url = new URL(request.url());
			if (url.origin === 'https://github.com') {
				seen.push({leftFor: url.pathname, stored: await observer.evaluate(async () => {
					try { const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes'); return await (await (await dir.getFileHandle('A.md')).getFile()).text(); }
					catch (error) { return 'unreadable: ' + error.name; }
				})});
				const state = url.searchParams.get('state');
				const back = url.pathname.endsWith('/installations/new')
					? {installation_id: '12', setup_action: 'install', state} : {code: 'code-' + seen.length, state};
				return route.fulfill({status: 302, headers: {Location: 'https://rapier.website/sync/github?' + new URLSearchParams(back)}, body: ''});
			}
			if (url.origin === 'https://rapier.website' && url.pathname === '/api/github/oauth/token') {
				exchanges.push(JSON.parse(request.postData()).code);
				return route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify({access_token: 'ghu_page' + exchanges.length,
					refresh_token: 'ghr_page' + exchanges.length, token_type: 'bearer', expires_in: 28800, refresh_token_expires_in: 15897600, scope: ''})});
			}
			if (url.origin === 'https://api.github.com') {
				const body = url.pathname === '/user/installations' ? {total_count: 1, installations: [{id: 12, app_slug: 'rapier-sync', repository_selection: 'selected',
					suspended_at: null, account: {id: 7}, permissions: {contents: 'write', metadata: 'read'}}]}
					: url.pathname === '/user/installations/12/repositories' ? {total_count: 0, repositories: []} : {};
				return route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify(body)});
			}
			if (url.origin !== 'https://rapier.website') return route.abort();
			if (url.pathname === '/__observer') return route.fulfill({status: 200, contentType: 'text/html', body: '<!doctype html><title>observer</title>'});
			const name = url.pathname === '/sync/github' ? 'sync-return.html' : url.pathname === '/' || DOORS[url.pathname] ? 'rapier.html' : url.pathname.slice(1);
			const body = files.get(name);
			return body ? route.fulfill({status: 200, contentType: TYPES[extname(name)] || 'application/octet-stream', body}) : route.fulfill({status: 404, body: ''});
		});
		observer = await context.newPage(); await observer.goto('https://rapier.website/__observer');
		page = await context.newPage();
		const ready = async () => {
			await page.waitForFunction(() => document.body?.classList.contains('rapier-first-ready'), null, {timeout: 120000});
			await page.evaluate(async () => { await RapierParts.need('notes'); const w = __rapierNotesWitness(); await w.ready?.(); await w.store.kind(); });
		};
		await page.goto('https://rapier.website/notes');
		await ready();
		await page.evaluate(async () => {
			const w = __rapierNotesWitness();
			await w.store.folder.create('# A\n\nOpening words.\n', 'A.md'); w.take(await w.store.folder.read());
			if (!await w.openNote('A.md')) throw new Error('the note did not open');
		});
		await page.locator('#editor-blocks .block-wrapper').last().click();
		await page.keyboard.press('End');
		await page.keyboard.type(WORDS);
		await page.evaluate(() => { void __rapierNotesWitness().syncUi.signIn('github'); });
		await page.waitForFunction(() => location.pathname === '/notes' && !Object.keys(sessionStorage).some(key => key.startsWith('rapier:github:return')), null, {timeout: 60000});
		await page.waitForTimeout(3000);
		await ready();
		assert.ok(seen.length >= 1, 'the page left for GitHub');
		for (const left of seen) assert.match(left.stored || '', /Typed just before signing in 🌿\./, 'the note was kept before the page left for ' + left.leftFor);
		const codes = seen.filter(left => left.leftFor === '/login/oauth/authorize').length;
		assert.ok(codes >= 1, 'GitHub was asked to authorize');
		assert.equal(exchanges.length, codes, 'each code returned to /notes was exchanged exactly once');
		assert.equal(new Set(exchanges).size, exchanges.length, 'no code was sent twice');
		assert.deepEqual(await page.evaluate(() => Object.keys(sessionStorage).filter(key => key.startsWith('rapier:github:return'))), [], 'every handoff was taken');
		const before = exchanges.length;
		await page.reload(); await ready(); await page.waitForTimeout(3000);
		assert.equal(exchanges.length, before, 'a reload replays no code');
	} finally { await browser.close(); }
});
