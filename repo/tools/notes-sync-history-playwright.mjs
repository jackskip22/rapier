// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {dirname, extname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

import {otherWorld, WEBDAV_FIXTURE} from './witnesses/_other-storage-fakes.mjs';
import {createFolder} from '../notes/folder.mjs';
import {sha256} from '../notes/integrity.mjs';
import {emptyIndex, serializeIndex} from '../notes/model.mjs';
import {createPlainKeySession} from '../notes/sync-api.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WORK_PARENT = resolve(ROOT, '../../..');
const SITE = 'https://rapier.website';
const DAV_ORIGIN = new URL(WEBDAV_FIXTURE.endpoint).origin;
const CHROMIUM_BIN = existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : '/usr/bin/google-chrome';

const te = new TextEncoder();
const td = new TextDecoder();

const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.part': 'text/javascript; charset=utf-8',
	'.txt': 'text/plain; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.png': 'image/png',
	'.svg': 'image/svg+xml',
	'.wasm': 'application/wasm',
	'.webmanifest': 'application/manifest+json',
	'.ico': 'image/x-icon',
};

const PNG_BYTES = Uint8Array.from(Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
	'base64'
));

function makeLocalNotes(id, {clock = () => Date.now()} = {}) {
	const data = new Map([['notes.json', te.encode(serializeIndex(emptyIndex()))]]);
	const store = {
		read: async key => data.get(key)?.slice() ?? null,
		list: async (prefix = '') => [...data.keys()]
			.filter(n => prefix ? n.startsWith(prefix + '/') && !n.slice(prefix.length + 1).includes('/') : !n.includes('/'))
			.map(n => prefix ? n.slice(prefix.length + 1) : n),
		write: async (key, value) => { data.set(key, Uint8Array.from(value)); },
		remove: async key => { data.delete(key); },
		stat: async key => data.has(key) ? {size: data.get(key).byteLength} : null,
		removeThumbnails: async () => {},
	};
	const folder = createFolder({store, shared: false, namespace: () => id, clock});
	return {
		folder,
		data,
		store,
		text: file => data.has(file) ? td.decode(data.get(file)) : null,
	};
}

async function editNote(local, file, text) {
	const {index} = await local.folder.read();
	const current = local.text(file);
	return local.folder.save({
		file,
		id: index.notes[file].id,
		expectedDigest: await sha256(te.encode(current)),
		text,
	});
}

async function seedCrossDeviceWebDav(world) {
	const settings = {
		preset: 'other',
		endpoint: WEBDAV_FIXTURE.endpoint,
		username: WEBDAV_FIXTURE.username,
		password: WEBDAV_FIXTURE.password,
	};

	let clock = Date.now() - 180_000;
	const devA = makeLocalNotes('device-android', {clock: () => clock});
	const sessionA = createPlainKeySession({
		folder: devA.folder,
		fetch: world.fetch,
		origin: SITE,
		now: () => clock,
	});
	await devA.folder.createAttachment('ticket.png', PNG_BYTES, {exact: true});
	const attName = 'ticket.png';
	const v1Text = `# Trip\n\nBook train from Zurich.\n\n![Ticket](attachments/${attName})\n`;
	await devA.folder.create(v1Text, 'Trip.md');
	await sessionA.connect({provider: 'webdav', place: 'Rapier Notes', settings});
	await sessionA.syncNow();
	await sessionA.syncHistory({deviceLabel: 'Android phone'});

	clock += 90_000;
	const v2Text = '# Trip\n\nBook night flight instead.\n';
	await editNote(devA, 'Trip.md', v2Text);
	const revAtt = await devA.folder.reviewAttachmentDeletion(attName);
	await devA.folder.deleteAttachment(revAtt, {confirmed: true});
	await sessionA.syncNow();
	await sessionA.syncHistory({deviceLabel: 'Android phone'});

	clock += 30_000;
	const devB = makeLocalNotes('device-windows', {clock: () => clock});
	const sessionB = createPlainKeySession({
		folder: devB.folder,
		fetch: world.fetch,
		origin: SITE,
		now: () => clock,
	});
	await sessionB.connect({provider: 'webdav', place: 'Rapier Notes', settings});
	await devB.folder.create('# Packing List\n\nPassport and charger.\n', 'Packing List.md');
	await sessionB.syncNow();
	await sessionB.syncHistory({deviceLabel: 'Windows'});

	clock += 30_000;
	await devB.folder.mark(['Packing List.md']);
	await sessionB.syncNow();
	await sessionB.syncHistory({deviceLabel: 'Windows'});

	devA.folder.close();
	devB.folder.close();
	return {settings, v1Text, v2Text, attName, ticketSha256: await sha256(PNG_BYTES)};
}

async function launchCdpPage({world, userDataDir}) {
	const proc = spawn(CHROMIUM_BIN, [
		'--headless=new',
		'--no-sandbox',
		'--disable-gpu',
		'--disable-dev-shm-usage',
		'--disable-background-networking',
		'--window-size=390,844',
		'--remote-debugging-port=0',
		`--user-data-dir=${userDataDir}`,
		'about:blank',
	], {stdio: ['ignore', 'pipe', 'pipe']});

	const wsUrl = await new Promise((resolveWs, rejectWs) => {
		let stderr = '';
		const timer = setTimeout(() => rejectWs(new Error('Timed out waiting for Chromium DevTools endpoint:\n' + stderr)), 20000);
		const onData = chunk => {
			stderr += chunk.toString('utf8');
			const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
			if (m) {
				clearTimeout(timer);
				resolveWs(m[1]);
			}
		};
		proc.stderr.on('data', onData);
		proc.once('exit', code => {
			clearTimeout(timer);
			rejectWs(new Error(`Chromium exited prematurely (${code}):\n${stderr}`));
		});
	});

	const browserWs = new WebSocket(wsUrl);
	await new Promise((res, rej) => {
		browserWs.addEventListener('open', res, {once: true});
		browserWs.addEventListener('error', rej, {once: true});
	});

	let nextId = 0;
	const pending = new Map();
	const sessionListeners = new Map();
	const pageErrors = [];

	browserWs.addEventListener('message', event => {
		const msg = JSON.parse(typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8'));
		if (msg.id && pending.has(msg.id)) {
			const {res, rej} = pending.get(msg.id);
			pending.delete(msg.id);
			if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
			else res(msg.result);
			return;
		}
		if (msg.method) {
			const handlers = sessionListeners.get(msg.method) || [];
			for (const fn of handlers) void fn(msg.params, msg.sessionId);
		}
	});

	const send = (method, params = {}, sessionId = undefined) => new Promise((res, rej) => {
		const id = ++nextId;
		pending.set(id, {res, rej});
		browserWs.send(JSON.stringify(sessionId ? {id, method, params, sessionId} : {id, method, params}));
	});
	const on = (method, fn) => {
		const list = sessionListeners.get(method) || [];
		list.push(fn);
		sessionListeners.set(method, list);
	};

	const {targetInfos} = await send('Target.getTargets');
	let pageTarget = targetInfos.find(t => t.type === 'page');
	if (!pageTarget) {
		const created = await send('Target.createTarget', {url: 'about:blank'});
		pageTarget = {targetId: created.targetId};
	}
	const {sessionId} = await send('Target.attachToTarget', {targetId: pageTarget.targetId, flatten: true});

	on('Runtime.exceptionThrown', params => {
		pageErrors.push(params?.exceptionDetails?.text || 'exceptionThrown');
	});

	on('Fetch.requestPaused', async (params, sid) => {
		if (sid !== sessionId) return;
		const {requestId, request} = params;
		try {
			const u = new URL(request.url);
			if (u.origin === SITE) {
				const p = decodeURIComponent(u.pathname);
				const rel = p === '/' || p === '/notes' || p === '/notes/' ? '/rapier.html' : p;
				const file = resolve(ROOT, '.' + rel);
				if (!file.startsWith(ROOT) || !existsSync(file)) {
					await send('Fetch.fulfillRequest', {
						requestId,
						responseCode: 404,
						responseHeaders: [{name: 'Content-Type', value: 'text/plain'}],
						body: Buffer.from('Not found').toString('base64'),
					}, sessionId);
					return;
				}
				const bytes = await readFile(file);
				await send('Fetch.fulfillRequest', {
					requestId,
					responseCode: 200,
					responseHeaders: [
						{name: 'Content-Type', value: MIME[extname(file)] || 'application/octet-stream'},
						{name: 'Cache-Control', value: 'no-store'},
					],
					body: Buffer.from(bytes).toString('base64'),
				}, sessionId);
				return;
			}
			if (u.origin === DAV_ORIGIN) {
				const method = request.method.toUpperCase();
				if (method === 'OPTIONS') {
					await send('Fetch.fulfillRequest', {
						requestId,
						responseCode: 204,
						responseHeaders: [
							{name: 'Access-Control-Allow-Origin', value: SITE},
							{name: 'Access-Control-Allow-Methods', value: 'OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, MKCOL'},
							{name: 'Access-Control-Allow-Headers', value: 'Authorization, Content-Type, Depth, If-Match, If-None-Match'},
							{name: 'Access-Control-Expose-Headers', value: 'ETag, DAV'},
						],
						body: '',
					}, sessionId);
					return;
				}
				let reqBody = undefined;
				if (!['GET', 'HEAD'].includes(method) && (request.hasPostData || typeof request.postData === 'string')) {
					if (Array.isArray(request.postDataEntries) && request.postDataEntries.length) {
						reqBody = Buffer.concat(request.postDataEntries.map(e => Buffer.from(e.bytes || '', 'base64')));
					} else if (typeof request.postData === 'string') {
						reqBody = te.encode(request.postData);
					} else {
						const got = await send('Fetch.getRequestPostData', {requestId}, sessionId);
						reqBody = te.encode(got.postData || '');
					}
				}
				const res = await world.fetch(request.url, {
					method,
					headers: {...(request.headers || {}), Origin: SITE},
					body: reqBody,
				});
				const resBuf = Buffer.from(await res.arrayBuffer());
				const responseHeaders = [
					{name: 'Access-Control-Allow-Origin', value: SITE},
					{name: 'Access-Control-Expose-Headers', value: 'ETag, DAV'},
				];
				res.headers.forEach((value, name) => {
					if (!/^access-control-/i.test(name)) responseHeaders.push({name, value});
				});
				await send('Fetch.fulfillRequest', {
					requestId,
					responseCode: res.status,
					responseHeaders,
					body: resBuf.toString('base64'),
				}, sessionId);
				return;
			}
			await send('Fetch.failRequest', {requestId, errorReason: 'BlockedByClient'}, sessionId);
		} catch {
			await send('Fetch.failRequest', {requestId, errorReason: 'Failed'}, sessionId).catch(() => {});
		}
	});

	await send('Page.enable', {}, sessionId);
	await send('Runtime.enable', {}, sessionId);
	await send('Emulation.setDeviceMetricsOverride', {
		width: 390,
		height: 844,
		deviceScaleFactor: 2,
		mobile: true,
	}, sessionId);
	await send('Emulation.setTouchEmulationEnabled', {enabled: true, maxTouchPoints: 5}, sessionId);
	await send('Fetch.enable', {patterns: [{urlPattern: '*'}]}, sessionId);

	async function evaluate(fnOrExpr, arg) {
		const expression = typeof fnOrExpr === 'function'
			? `(${fnOrExpr.toString()})(${arg === undefined ? '' : JSON.stringify(arg)})`
			: fnOrExpr;
		const out = await send('Runtime.evaluate', {
			expression,
			awaitPromise: true,
			returnByValue: true,
		}, sessionId);
		if (out.exceptionDetails) {
			const desc = out.result?.description || out.exceptionDetails.text || 'Evaluation failed';
			throw new Error(desc);
		}
		return out.result?.value;
	}

	async function waitFor(fn, arg, {timeout = 20000, label = 'condition'} = {}) {
		const deadline = Date.now() + timeout;
		let lastErr = null;
		while (Date.now() < deadline) {
			try {
				const val = await evaluate(fn, arg);
				if (val) return val;
			} catch (err) {
				lastErr = err;
			}
			await new Promise(r => setTimeout(r, 100));
		}
		throw new Error(`Timed out waiting for ${label}${lastErr ? ': ' + lastErr.message : ''}`);
	}

	async function tapSelector(selector) {
		await waitFor(sel => {
			const el = document.querySelector(sel);
			if (!el || el.disabled) return null;
			el.scrollIntoView({block: 'center', inline: 'center'});
			const r = el.getBoundingClientRect();
			if (r.width <= 0 || r.height <= 0) return null;
			el.click();
			return true;
		}, selector, {label: `visible enabled ${selector}`});
	}

	async function close() {
		try { browserWs.close(); } catch {}
		proc.kill('SIGKILL');
		await new Promise(res => proc.once('exit', res));
	}

	return {send, sessionId, evaluate, waitFor, tapSelector, pageErrors, close};
}

test('390x844 phone browser restores synced .rapier/history note version + attachment and .rapier/removed note', async () => {
	const world = otherWorld();
	const seeded = await seedCrossDeviceWebDav(world);
	const userDataDir = await mkdtemp(join(WORK_PARENT, 'chromium-profile-'));
	const page = await launchCdpPage({world, userDataDir});

	try {
		await page.send('Page.navigate', {url: `${SITE}/notes`}, page.sessionId);

		await page.waitFor(() => {
			for (const id of ['recovery-overlay', 'restore-banner']) document.getElementById(id)?.remove();
			if (document.body?.classList.contains('rapier-notes-open')) return true;
			const o = document.getElementById('confirm-overlay');
			if (o && !o.inert && o.getAttribute('aria-hidden') !== 'true') {
				document.getElementById('confirm-accept')?.click();
			}
			const btn = document.getElementById('settings-notes-btn');
			if (btn && !o?.classList.contains('open')) {
			}
			return document.body?.classList.contains('rapier-notes-open') && typeof globalThis.__rapierNotesWitness === 'function';
		}, undefined, {timeout: 25000, label: 'Notes library open'});
		await page.evaluate(async () => {
			await globalThis.__rapierNotesWitness().ready();
		});

		await page.evaluate(() => globalThis.__rapierNotesWitness().syncUi.open({others: true}));
		await page.tapSelector('[data-sync-key="plain-key:webdav"]');
		await page.waitFor(() => document.querySelectorAll('#notes-sync-overlay input.navigator-outline-filter').length >= 4, undefined, {label: 'WebDAV fields'});
		await page.evaluate(cfg => {
			const labels = [...document.querySelectorAll('#notes-sync-overlay label.export-choice')];
			const setField = (label, value) => {
				const row = labels.find(el => el.querySelector('.export-choice__label')?.textContent?.trim() === label);
				const input = row?.querySelector('input');
				if (!input) throw new Error('Missing field: ' + label);
				input.focus();
				input.value = value;
				input.dispatchEvent(new Event('input', {bubbles: true}));
				input.dispatchEvent(new Event('change', {bubbles: true}));
			};
			setField('webdav address', cfg.endpoint);
			setField('user name', cfg.username);
			setField('app password', cfg.password);
			setField('folder name', 'Rapier Notes');
		}, seeded.settings);
		await page.tapSelector('[data-sync-key="plain-connect"]');
		await page.waitFor(() => !!document.querySelector('[data-notes-file="Trip.md"]') && !!document.querySelector('[data-sync-key="sync"]'), undefined, {timeout: 25000, label: 'Trip.md synced'});
		await page.tapSelector('#notes-sync-overlay .notes-sync-close');
		await page.waitFor(() => !document.getElementById('notes-sync-overlay')?.classList.contains('open'), undefined, {label: 'Sync sheet closed'});

		await page.tapSelector('.rapier-notes-card[data-notes-file="Trip.md"]');
		await page.waitFor(() => !document.body.classList.contains('rapier-notes-open') && globalThis.__rapierNotesWitness()?.state?.current === 'Trip.md' && !!document.getElementById('btn-notes-kebab'), undefined, {label: 'Trip.md open in editor'});

		await page.tapSelector('#btn-notes-kebab');
		await page.tapSelector('[data-notes-act="history-face"]');
		const historyAudit = await page.waitFor(() => {
			const rows = [...document.querySelectorAll('.rapier-notes-sheet--open [data-notes-act="history-put"]')];
			if (!rows.length) return null;
			const texts = rows.map(r => r.textContent.trim());
			const sheet = document.querySelector('.rapier-notes-sheet--open');
			const cs = getComputedStyle(sheet);
			const rowStyles = rows.map(r => {
				const s = getComputedStyle(r);
				return {radius: s.borderRadius, shadow: s.boxShadow, outline: s.outlineStyle};
			});
			return {
				texts,
				sheetText: sheet.textContent || '',
				sheetRadius: cs.borderRadius,
				sheetShadow: cs.boxShadow,
				rowStyles,
				scrollWidth: document.documentElement.scrollWidth,
				innerWidth: window.innerWidth,
			};
		}, undefined, {label: 'History rows painted'});

		assert.equal(historyAudit.innerWidth, 390);
		assert.ok(historyAudit.scrollWidth <= 390, `Expected no horizontal overflow at 390px, got ${historyAudit.scrollWidth}`);
		assert.ok(!historyAudit.sheetText.includes(';'), `Expected zero semicolons in History UI copy: ${historyAudit.sheetText}`);
		assert.ok(!/on this device/i.test(historyAudit.sheetText), `Expected no 'on this device' copy: ${historyAudit.sheetText}`);
		assert.ok(!/\b(?:Chrome|Safari|Firefox|Edge)\b/.test(historyAudit.sheetText), `Expected no browser brand names: ${historyAudit.sheetText}`);
		assert.equal(historyAudit.sheetRadius, '0px');
		assert.equal(historyAudit.sheetShadow, 'none');
		for (const st of historyAudit.rowStyles) {
			assert.equal(st.radius, '0px');
			assert.equal(st.shadow, 'none');
		}
		assert.ok(
			historyAudit.texts.some(t => t.includes('Android phone') && !t.includes('now')),
			`Expected earlier synced 'Android phone' version in History sheet, got: ${JSON.stringify(historyAudit.texts)}`
		);

		const targetVersionId = await page.evaluate(() => {
			const rows = [...document.querySelectorAll('.rapier-notes-sheet--open [data-notes-act="history-put"]')];
			const earlier = rows.find(r => !r.disabled && r.textContent.includes('Android phone'));
			return earlier?.dataset.notesVersion || null;
		});
		assert.ok(targetVersionId, 'Expected selectable earlier Android phone version');
		await page.tapSelector(`.rapier-notes-sheet--open [data-notes-act="history-put"][data-notes-version="${targetVersionId}"]`);

		const versionSheet = await page.waitFor(() => {
			const btn = document.querySelector('.rapier-notes-sheet--open [data-notes-act="history-restore"]');
			if (!btn) return null;
			const sheet = document.querySelector('.rapier-notes-sheet--open');
			const bs = getComputedStyle(btn);
			return {
				text: sheet.textContent || '',
				btnText: btn.textContent.trim(),
				btnRadius: bs.borderRadius,
				btnShadow: bs.boxShadow,
			};
		}, undefined, {label: 'Version preview sheet with restore button'});

		assert.equal(versionSheet.btnText, 'Put these words back');
		assert.equal(versionSheet.btnRadius, '0px');
		assert.equal(versionSheet.btnShadow, 'none');
		assert.ok(versionSheet.text.includes('Android phone'), `Expected 'Android phone' on version detail sheet: ${versionSheet.text}`);
		assert.ok(!versionSheet.text.includes(';'), `Expected zero semicolons on version detail sheet: ${versionSheet.text}`);

		await page.tapSelector('.rapier-notes-sheet--open [data-notes-act="history-restore"]');
		const restoredTrip = await page.waitFor(async ({expectedSha, attName}) => {
			const w = globalThis.__rapierNotesWitness();
			const snap = await w.store.folder.read();
			const raw = await w.store.bytes.read('Trip.md');
			const att = await w.store.bytes.read('attachments/' + attName);
			if (!raw || !att) return null;
			const text = new TextDecoder().decode(raw);
			if (!text.includes('Book train from Zurich.')) return null;
			const digest = await globalThis.RapierNotesIntegrity.sha256(att);
			return digest === expectedSha ? {text, live: !snap.index.notes['Trip.md']?.trashed} : null;
		}, {expectedSha: seeded.ticketSha256, attName: seeded.attName}, {timeout: 20000, label: 'Trip.md v1 words and ticket.png restored'});
		assert.equal(restoredTrip.live, true);
		assert.ok(restoredTrip.text.includes('Book train from Zurich.'));

		await page.tapSelector('#btn-notes-back');
		await page.waitFor(() => document.body.classList.contains('rapier-notes-open') && !document.querySelector('.rapier-notes-lift'), undefined, {label: 'Returned to Notes cards'});

		await page.tapSelector('[data-notes-act="menu"]');
		await page.tapSelector('[data-notes-act="bin-open"]');

		const binAudit = await page.waitFor(() => {
			const row = document.querySelector('#rapier-notes-bin-body [data-notes-act="bin-pick-removed"]');
			if (!row) return null;
			const body = document.getElementById('rapier-notes-bin-body');
			const rs = getComputedStyle(row);
			return {
				bodyText: body.textContent || '',
				rowText: row.textContent.trim(),
				rowRadius: rs.borderRadius,
				rowShadow: rs.boxShadow,
				scrollWidth: document.documentElement.scrollWidth,
				innerWidth: window.innerWidth,
			};
		}, undefined, {timeout: 15000, label: 'Recently removed row in Recycle bin'});

		assert.equal(binAudit.innerWidth, 390);
		assert.ok(binAudit.scrollWidth <= 390, `Expected no horizontal overflow in Recycle bin at 390px, got ${binAudit.scrollWidth}`);
		assert.ok(!binAudit.bodyText.includes(';'), `Expected zero semicolons in Recycle bin copy: ${binAudit.bodyText}`);
		assert.ok(binAudit.rowText.includes('Packing List'), `Expected 'Packing List' in Recycle bin row: ${binAudit.rowText}`);
		assert.ok(binAudit.rowText.includes('Windows'), `Expected 'Windows' device label in Recycle bin row: ${binAudit.rowText}`);
		assert.equal(binAudit.rowRadius, '0px');
		assert.equal(binAudit.rowShadow, 'none');

		await page.tapSelector('#rapier-notes-bin-body [data-notes-act="bin-pick-removed"]');
		await page.tapSelector('#rapier-notes-bin-body [data-notes-act="bin-restore-removed"]');

		await page.waitFor(() => !document.querySelector('#rapier-notes-bin-body [data-notes-act="bin-pick-removed"]'), undefined, {timeout: 15000, label: 'Packing List restored out of Recycle bin'});
		await page.tapSelector('[data-notes-act="bin-close"]');

		const restoredPacking = await page.waitFor(async () => {
			const card = document.querySelector('[data-notes-file="Packing List.md"]');
			if (!card) return null;
			const w = globalThis.__rapierNotesWitness();
			const raw = await w.store.bytes.read('Packing List.md');
			return raw ? new TextDecoder().decode(raw) : null;
		}, undefined, {timeout: 15000, label: 'Packing List.md card visible on Notes surface'});
		assert.ok(restoredPacking.includes('Passport and charger.'));
		assert.deepEqual(page.pageErrors, []);
	} finally {
		await page.close();
		await rm(userDataDir, {recursive: true, force: true});
	}
});
