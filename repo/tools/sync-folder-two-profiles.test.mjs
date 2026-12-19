// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {dirname, extname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BUILD_ROOT = resolve(process.env.RAPIER_BUILD_ROOT || join(__dirname, '..'));
const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.txt': 'text/plain; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.png': 'image/png',
	'.svg': 'image/svg+xml',
	'.wasm': 'application/wasm',
	'.webmanifest': 'application/manifest+json',
	'.ico': 'image/x-icon',
};

function findChrome() {
	for (const candidate of [
		process.env.RAPIER_CHROME,
		'/opt/pw-browsers/chrome-for-testing-155.0.8059.39/chrome-linux64/chrome',
		'/usr/bin/google-chrome',
		'/usr/bin/chromium',
	]) {
		if (candidate && existsSync(candidate)) return candidate;
	}
	throw new Error('No Chrome binary found; set RAPIER_CHROME.');
}

async function loadPlaywright() {
	for (const candidate of [
		process.env.RAPIER_PLAYWRIGHT,
		process.env.RAPIER_PLAYWRIGHT_MODULE,
		'/home/user/syi-scratch/pw165/node_modules/playwright-core/index.mjs',
		'/opt/node-tools/node_modules/playwright-core/index.mjs',
	]) {
		if (candidate && existsSync(candidate)) {
			const mod = await import(pathToFileURL(candidate).href);
			return mod.default || mod;
		}
	}
	return (await import('playwright-core')).default;
}

async function startStaticServer(root) {
	const server = createServer(async (req, res) => {
		try {
			const url = new URL(req.url || '/', 'http://localhost');
			let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
			if (!rel || rel === 'notes' || rel === 'notes/') rel = 'rapier.html';
			const full = resolve(root, rel);
			if (!full.startsWith(root + '/') && full !== root) {
				res.writeHead(403); res.end('forbidden'); return;
			}
			const body = await readFile(full);
			res.writeHead(200, {'Content-Type': MIME[extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-store'});
			res.end(body);
		} catch {
			res.writeHead(404); res.end('not found');
		}
	});
	await new Promise(ok => server.listen(0, '127.0.0.1', ok));
	const {port} = server.address();
	return {
		origin: `http://localhost:${port}`,
		close: () => new Promise(ok => server.close(ok)),
	};
}

function safePath(root, relParts) {
	const full = resolve(root, ...relParts);
	if (full !== root && !full.startsWith(root + '/')) throw new Error('path escape');
	return full;
}

async function attachFolderBridge(context, sharedRoot, folderName = 'Shared Notes') {
	await context.exposeFunction('__rapierFsBridge', async (op, relParts, arg) => {
		const target = safePath(sharedRoot, relParts);
		if (op === 'dir') {
			try {
				const st = await stat(target);
				if (!st.isDirectory()) return {err: 'TypeMismatchError'};
				return {ok: true};
			} catch (err) {
				if (err.code !== 'ENOENT') return {err: err.name || 'Error', msg: err.message};
				if (!arg?.create) return {err: 'NotFoundError'};
				await mkdir(target, {recursive: true});
				return {ok: true};
			}
		}
		if (op === 'fileCheck') {
			try {
				const st = await stat(target);
				if (st.isDirectory()) return {err: 'TypeMismatchError'};
				return {ok: true};
			} catch (err) {
				if (err.code !== 'ENOENT') return {err: err.name || 'Error', msg: err.message};
				if (!arg?.create) return {err: 'NotFoundError'};
				await writeFile(target, new Uint8Array());
				return {ok: true};
			}
		}
		if (op === 'readFile') {
			try {
				const st = await stat(target);
				if (st.isDirectory()) return {err: 'TypeMismatchError'};
				const bytes = await readFile(target);
				return {ok: true, b64: bytes.toString('base64'), size: bytes.byteLength, lastModified: Math.floor(st.mtimeMs)};
			} catch (err) {
				if (err.code === 'ENOENT') return {err: 'NotFoundError'};
				return {err: err.name || 'Error', msg: err.message};
			}
		}
		if (op === 'writeFile') {
			const buf = Buffer.from(arg.b64, 'base64');
			await writeFile(target, buf);
			return {ok: true};
		}
		if (op === 'removeEntry') {
			try {
				await rm(target, {recursive: Boolean(arg?.recursive)});
				return {ok: true};
			} catch (err) {
				if (err.code === 'ENOENT') return {err: 'NotFoundError'};
				return {err: err.name || 'Error', msg: err.message};
			}
		}
		if (op === 'entries') {
			try {
				const rows = await readdir(target, {withFileTypes: true});
				return {ok: true, rows: rows.map(r => ({name: r.name, kind: r.isDirectory() ? 'directory' : 'file'}))};
			} catch (err) {
				if (err.code === 'ENOENT') return {err: 'NotFoundError'};
				return {err: err.name || 'Error', msg: err.message};
			}
		}
		return {err: 'UnknownOp'};
	});

	await context.addInitScript(rootLabel => {
		const domErr = (name, msg) => Object.assign(new Error(msg || name), {name});
		const b64ToBytes = b64 => {
			const bin = atob(b64);
			const out = new Uint8Array(bin.length);
			for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
			return out;
		};
		const bytesToB64 = bytes => {
			let bin = '';
			const chunk = 0x8000;
			for (let i = 0; i < bytes.length; i += chunk) {
				bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
			}
			return btoa(bin);
		};
		function makeFileHandle(parts, name) {
			return {
				kind: 'file',
				name,
				isSameEntry: async other => Boolean(other && other.kind === 'file' && other.__partsKey === parts.join('/')),
				__partsKey: parts.join('/'),
				async getFile() {
					const r = await window.__rapierFsBridge('readFile', parts);
					if (!r.ok) throw domErr(r.err, r.msg);
					const bytes = b64ToBytes(r.b64);
					return {
						name,
						size: r.size,
						lastModified: r.lastModified,
						arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
					};
				},
				async createWritable() {
					const chunks = [];
					return {
						async write(chunk) {
							if (chunk instanceof Uint8Array) chunks.push(chunk.slice());
							else if (chunk instanceof ArrayBuffer) chunks.push(new Uint8Array(chunk.slice(0)));
							else if (ArrayBuffer.isView(chunk)) chunks.push(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength).slice());
							else if (chunk && typeof chunk.arrayBuffer === 'function') chunks.push(new Uint8Array(await chunk.arrayBuffer()));
							else chunks.push(new TextEncoder().encode(String(chunk)));
						},
						async close() {
							const total = chunks.reduce((n, c) => n + c.byteLength, 0);
							const out = new Uint8Array(total);
							let at = 0;
							for (const c of chunks) { out.set(c, at); at += c.byteLength; }
							const r = await window.__rapierFsBridge('writeFile', parts, {b64: bytesToB64(out)});
							if (!r.ok) throw domErr(r.err, r.msg);
						},
						async abort() {},
					};
				},
			};
		}
		function makeDirHandle(parts, name) {
			return {
				kind: 'directory',
				name,
				__partsKey: parts.join('/'),
				isSameEntry: async other => Boolean(other && other.kind === 'directory' && other.__partsKey === parts.join('/')),
				queryPermission: async () => 'granted',
				requestPermission: async () => 'granted',
				async getDirectoryHandle(child, opts = {}) {
					const next = [...parts, child];
					const r = await window.__rapierFsBridge('dir', next, {create: Boolean(opts.create)});
					if (!r.ok) throw domErr(r.err, r.msg);
					return makeDirHandle(next, child);
				},
				async getFileHandle(child, opts = {}) {
					const next = [...parts, child];
					const r = await window.__rapierFsBridge('fileCheck', next, {create: Boolean(opts.create)});
					if (!r.ok) throw domErr(r.err, r.msg);
					return makeFileHandle(next, child);
				},
				async removeEntry(child, opts = {}) {
					const r = await window.__rapierFsBridge('removeEntry', [...parts, child], {recursive: Boolean(opts.recursive)});
					if (!r.ok) throw domErr(r.err, r.msg);
				},
				async *entries() {
					const r = await window.__rapierFsBridge('entries', parts);
					if (!r.ok) throw domErr(r.err, r.msg);
					for (const row of r.rows) {
						yield [row.name, row.kind === 'directory' ? makeDirHandle([...parts, row.name], row.name) : makeFileHandle([...parts, row.name], row.name)];
					}
				},
			};
		}
		window.showDirectoryPicker = async () => makeDirHandle([], rootLabel);
	}, folderName);
}

async function openNotesAndConnectFolder(page, origin) {
	await page.goto(`${origin}/notes`, {waitUntil: 'domcontentloaded'});
	await page.waitForFunction(() => {
		for (const id of ['recovery-overlay', 'restore-banner']) document.getElementById(id)?.remove();
		const o = document.getElementById('confirm-overlay');
		if (o && !o.inert && o.getAttribute('aria-hidden') !== 'true') {
			document.getElementById('confirm-accept')?.click();
		}
		return document.body?.classList.contains('rapier-notes-open') && typeof globalThis.__rapierNotesWitness === 'function';
	}, null, {timeout: 30000});
	await page.evaluate(async () => { await globalThis.__rapierNotesWitness().ready(); });
	await page.evaluate(() => globalThis.__rapierNotesWitness().syncUi.open({others: true}));
	await page.locator('[data-sync-key="plain-folder"]').click();
	await page.locator('[data-sync-key="plain-connect"]').click();
	await page.waitForFunction(() => !!document.querySelector('[data-sync-key="sync"]'), null, {timeout: 25000});
	await page.locator('#notes-sync-overlay .notes-sync-close').click();
	await page.waitForFunction(() => !document.getElementById('notes-sync-overlay')?.classList.contains('open'), null, {timeout: 15000});
}

test('two Chrome profiles on one real folder exchange a personal setting, note history, and 30-day removed note restore', {timeout: 180_000}, async () => {
	assert.ok(existsSync(join(BUILD_ROOT, 'rapier.html')), `missing built rapier.html at ${BUILD_ROOT}`);
	const {chromium} = await loadPlaywright();
	const chrome = findChrome();
	const scratch = await mkdtemp(join(process.env.TMPDIR || tmpdir(), 'rapier-folder-2p-'));
	const sharedFolder = join(scratch, 'SharedNotes');
	const profileADir = join(scratch, 'profile-a');
	const profileBDir = join(scratch, 'profile-b');
	await mkdir(sharedFolder, {recursive: true});
	const server = await startStaticServer(BUILD_ROOT);

	const errorsA = [], errorsB = [];
	let ctxA = null, ctxB = null;
	try {
		const launchOpts = {
			executablePath: chrome,
			headless: true,
			viewport: {width: 1280, height: 900},
			args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
		};
		ctxA = await chromium.launchPersistentContext(profileADir, launchOpts);
		await attachFolderBridge(ctxA, sharedFolder, 'Shared Notes');
		const pageA = ctxA.pages()[0] || await ctxA.newPage();
		pageA.on('pageerror', err => errorsA.push(err.message || String(err)));

		await openNotesAndConnectFolder(pageA, server.origin);

		await pageA.evaluate(async () => {
			RapierPreferences.write('theme', 'light');
			const w = globalThis.__rapierNotesWitness();
			await w.store.folder.create('# Field Notes\n\nFirst draft from Profile A.\n', 'Field Notes.md');
			await w.store.folder.create('# Deleted Idea\n\nRestore me on Profile B.\n', 'Deleted Idea.md');
			await w.folderChanged();
		});
		await pageA.waitForFunction(() => document.body.classList.contains('light') && !!document.querySelector('[data-notes-file="Field Notes.md"]'), null, {timeout: 15000});
		const syncA1 = await pageA.evaluate(async () => {
			const ui = globalThis.__rapierNotesWitness().syncUi;
			const r = await ui.syncNow();
			const h = await ui.syncHistory();
			return {synced: r?.synced === true, supported: h?.supported === true, uploadedVersions: h?.uploadedVersions || 0};
		});
		assert.equal(syncA1.synced, true, 'Profile A first sync succeeded');
		assert.equal(syncA1.supported, true, 'Profile A folder sync supports syncHistory');

		const settingsOnDisk = JSON.parse(await readFile(join(sharedFolder, '.rapier-settings.json'), 'utf8'));
		assert.equal(settingsOnDisk.records['preference/theme']?.value, 'light', '.rapier-settings.json carries theme=light');

		await pageA.evaluate(async () => {
			const w = globalThis.__rapierNotesWitness();
			const snap = await w.store.folder.read();
			const entry = snap.index.notes['Field Notes.md'];
			const raw = await w.store.bytes.read('Field Notes.md');
			const digest = await globalThis.RapierNotesIntegrity.sha256(raw);
			await w.store.folder.save({
				file: 'Field Notes.md',
				id: entry.id,
				expectedDigest: digest,
				text: '# Field Notes\n\nSecond draft after revision.\n',
			});
			await w.store.folder.mark(['Deleted Idea.md']);
			await w.folderChanged();
			const ui = w.syncUi;
			await ui.syncNow();
			await ui.syncHistory();
		});

		const histFiles = await readdir(join(sharedFolder, '.rapier', 'history'));
		const remFiles = await readdir(join(sharedFolder, '.rapier', 'removed'));
		assert.ok(histFiles.length >= 1, 'real .rapier/history/ contains archived versions on disk');
		assert.ok(remFiles.length >= 1, 'real .rapier/removed/ contains deleted note on disk');

		ctxB = await chromium.launchPersistentContext(profileBDir, launchOpts);
		await attachFolderBridge(ctxB, sharedFolder, 'Shared Notes');
		const pageB = ctxB.pages()[0] || await ctxB.newPage();
		pageB.on('pageerror', err => errorsB.push(err.message || String(err)));

		await openNotesAndConnectFolder(pageB, server.origin);

		await pageB.waitForFunction(() => document.body.classList.contains('light'), null, {timeout: 15000});
		assert.equal(await pageB.evaluate(() => RapierPreferences.read('theme')), 'light', 'Profile B adopted light theme from shared folder');

		await pageB.waitForFunction(() => !!document.querySelector('[data-notes-file="Field Notes.md"]'), null, {timeout: 15000});
		const bBefore = await pageB.evaluate(async () => {
			const w = globalThis.__rapierNotesWitness();
			const snap = await w.store.folder.read();
			const raw = await w.store.bytes.read('Field Notes.md');
			return {
				fieldText: raw ? new TextDecoder().decode(raw) : null,
				hasDeleted: Boolean(snap.index.notes['Deleted Idea.md'] && !snap.index.notes['Deleted Idea.md'].trashed),
			};
		});
		assert.ok(bBefore.fieldText?.includes('Second draft after revision.'), 'Profile B received v2 of Field Notes.md');
		assert.equal(bBefore.hasDeleted, false, 'Deleted Idea.md is absent on Profile B before restore');

		await pageB.locator('.rapier-notes-card[data-notes-file="Field Notes.md"]').click();
		await pageB.waitForFunction(() => !document.body.classList.contains('rapier-notes-open') && globalThis.__rapierNotesWitness()?.state?.current === 'Field Notes.md' && !!document.getElementById('btn-notes-kebab'), null, {timeout: 15000});
		await pageB.locator('#btn-notes-kebab').click();
		await pageB.locator('[data-notes-act="history-face"]').click();
		const targetVersion = await pageB.waitForFunction(() => {
			const rows = [...document.querySelectorAll('.rapier-notes-sheet--open [data-notes-act="history-put"]')];
			const earlier = rows.find(r => !r.disabled);
			return earlier?.dataset?.notesVersion || null;
		}, null, {timeout: 15000});
		const verId = await targetVersion.jsonValue();
		assert.ok(verId, 'Profile B sees selectable earlier synced version in History sheet');
		await pageB.locator(`.rapier-notes-sheet--open [data-notes-act="history-put"][data-notes-version="${verId}"]`).click();
		await pageB.locator('.rapier-notes-sheet--open [data-notes-act="history-restore"]').click();
		await pageB.waitForFunction(async () => {
			const raw = await globalThis.__rapierNotesWitness().store.bytes.read('Field Notes.md');
			return Boolean(raw && new TextDecoder().decode(raw).includes('First draft from Profile A.'));
		}, null, {timeout: 15000});

		await pageB.locator('#btn-notes-back').click();
		await pageB.waitForFunction(() => document.body.classList.contains('rapier-notes-open') && !document.querySelector('.rapier-notes-lift'), null, {timeout: 15000});
		await pageB.locator('[data-notes-act="menu"]').click();
		await pageB.locator('[data-notes-act="bin-open"]').click();
		await pageB.locator('#rapier-notes-bin-body [data-notes-act="bin-pick-removed"]').first().click();
		await pageB.locator('#rapier-notes-bin-body [data-notes-act="bin-restore-removed"]').click();
		await pageB.waitForFunction(() => !document.querySelector('#rapier-notes-bin-body [data-notes-act="bin-pick-removed"]'), null, {timeout: 15000});
		await pageB.locator('[data-notes-act="bin-close"]').click();
		await pageB.waitForFunction(async () => {
			const card = document.querySelector('[data-notes-file="Deleted Idea.md"]');
			if (!card) return false;
			const raw = await globalThis.__rapierNotesWitness().store.bytes.read('Deleted Idea.md');
			return Boolean(raw && new TextDecoder().decode(raw).includes('Restore me on Profile B.'));
		}, null, {timeout: 15000});

		await pageB.evaluate(() => { RapierPreferences.write('theme', 'dark'); });
		await pageB.waitForFunction(() => !globalThis.__rapierNotesWitness().syncUi.status().busy, null, {timeout: 15000});
		const syncBBack = await pageB.evaluate(async () => {
			await new Promise(r => setTimeout(r, 300));
			const ui = globalThis.__rapierNotesWitness().syncUi;
			for (let attempt = 0; attempt < 20; attempt++) {
				const res = await ui.syncNow();
				if (res?.reason !== 'notes_sync_busy') return res;
				await new Promise(r => setTimeout(r, 250));
			}
			return ui.syncNow();
		});
		assert.equal(syncBBack?.synced, true, 'Profile B dark-theme sync succeeded');
		const settingsBack = JSON.parse(await readFile(join(sharedFolder, '.rapier-settings.json'), 'utf8'));
		assert.equal(settingsBack.records['preference/theme']?.value, 'dark', '.rapier-settings.json updated to theme=dark');
		const syncABack = await pageA.evaluate(async () => {
			const ui = globalThis.__rapierNotesWitness().syncUi;
			for (let attempt = 0; attempt < 20; attempt++) {
				const res = await ui.syncNow();
				if (res?.reason !== 'notes_sync_busy') return res;
				await new Promise(r => setTimeout(r, 250));
			}
			return ui.syncNow();
		});
		assert.equal(syncABack?.synced, true, 'Profile A dark-theme pull succeeded');
		await pageA.waitForFunction(() => !document.body.classList.contains('light'), null, {timeout: 15000});
		assert.equal(await pageA.evaluate(() => RapierPreferences.read('theme')), 'dark', 'Profile A adopted dark theme back from Profile B');

		assert.deepEqual(errorsA, [], 'Profile A had zero page errors');
		assert.deepEqual(errorsB, [], 'Profile B had zero page errors');
	} finally {
		if (ctxB) await ctxB.close().catch(() => {});
		if (ctxA) await ctxA.close().catch(() => {});
		await server.close();
		await rm(scratch, {recursive: true, force: true});
	}
});
