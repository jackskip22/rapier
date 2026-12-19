// SPDX-License-Identifier: AGPL-3.0-only
import {createRequire} from 'node:module';
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {dirname, extname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
const require = createRequire(import.meta.url);
const {chromium} = require('playwright');
const ROOT = resolve(process.env.RAPIER_BUILD_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..')), MB = 180;
const R = await import(join(ROOT, 'notes/restore.mjs')), Z = await import(join(ROOT, 'notes/zip.mjs'));
const {createFolder} = await import(join(ROOT, 'notes/folder.mjs')), {createByteStore} = await import(join(ROOT, 'notes/opfs.mjs'));
const size = MB * 1024 * 1024, big = new Uint8Array(size);
for (let i = 0; i < size; i += 4096) big[i] = (i / 4096 * 131 + 7) & 255;
big[size - 1] = 201;
const srcMem = new Map(), src = createFolder({store: createByteStore({memory: srcMem}), shared: false, namespace: () => 'source'});
await src.create('# Big\n\n![file](attachments/big.bin)\n', 'Big.md'); src.close();
srcMem.set('attachments/big.bin', big);
const {entries} = await R.withBackupManifest([...srcMem].map(([name, bytes]) => ({name, bytes})), {appVersion: 'restore-opfs', stamp: 1});
const zip = Buffer.from(Z.zipStored(entries));
const {DOORS} = await import(join(ROOT, 'door-worker.js'));
const files = new Map();
for (const name of ['rapier.html', 'manifest.json', 'sw.js']) if (existsSync(join(ROOT, name))) files.set(name, readFileSync(join(ROOT, name)));
for (const name of readdirSync(join(ROOT, 'parts'))) if (/^rapier-[a-z]+-[0-9a-f]{16}\.txt$/.test(name)) files.set('parts/' + name, readFileSync(join(ROOT, 'parts', name)));
for (const name of readdirSync(ROOT)) if (/^rapier-[a-z]+-[0-9a-f]{16}\.txt$/.test(name)) files.set(name, readFileSync(join(ROOT, name)));
const PIECE = 16 * 1024 * 1024, pieces = Math.ceil(zip.length / PIECE);
for (let i = 0; i < pieces; i++) files.set('big.zip.' + i, zip.subarray(i * PIECE, (i + 1) * PIECE));
const TYPES = {'.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.txt': 'text/plain', '.zip': 'application/zip'};
test('the built page restores a 180 MB attachment into OPFS, every byte', {timeout: 600000}, async () => {
const browser = await chromium.launch();
try {
const context = await browser.newContext({viewport: {width: 1280, height: 900}, serviceWorkers: 'block'});
await context.route('https://**/*', async original => {
	const url = new URL(original.request().url());
	if (url.origin !== 'https://rapier.website') return original.abort();
	const name = url.pathname === '/' || DOORS[url.pathname] ? 'rapier.html' : url.pathname.slice(1), body = files.get(name);
	return body ? original.fulfill({status: 200, contentType: TYPES[extname(name)] || 'application/octet-stream', body}) : original.fulfill({status: 404, body: ''});
});
const page = await context.newPage();
page.on('pageerror', e => console.log('PAGEERROR', e.message.slice(0, 200))); page.on('crash', () => console.log('PAGE CRASHED')); 
await page.goto('https://rapier.website/notes');
await page.waitForFunction(() => document.body?.classList.contains('rapier-first-ready'), null, {timeout: 120000});
await page.evaluate(() => RapierParts.need('notes'));
const out = await page.evaluate(async ([size, pieces]) => {
	const w = globalThis.__rapierNotesWitness();
	await w.ready?.(); const kind = await w.store.kind(); const folder = w.store.folder; if (!folder) return {kind, error: 'no folder'};
	const blobs = [];
	for (let i = 0; i < pieces; i++) blobs.push(await (await fetch('/big.zip.' + i)).blob());
	const zipFile = new File(blobs, 'big.zip'); const archive = {parts: await RapierNotesImport.openBackupFiles([zipFile])}; const before = Object.keys((await folder.read()).index.notes).length, t = performance.now();
	try {
		await folder.restoreSnapshot(archive, {replace: before > 0}); const ms = Math.round(performance.now() - t);
		const got = await folder.store.read('attachments/big.bin');
		const expect = i => (i % 4096 === 0 ? (i / 4096 * 131 + 7) & 255 : 0);
		let differs = -1; if (got) for (let i = 0; i < size; i++) { const want = i === size - 1 ? 201 : expect(i); if (got[i] !== want) { differs = i; break; } }
		return {kind, before, ms, length: got?.length ?? null, differs, note: new TextDecoder().decode(await folder.store.read('Big.md')), opfs: folder.store.durable ?? null};
	} catch (e) { return {kind, before, error: (e.code || '') + ' ' + e.message}; }
}, [size, pieces]);
assert.equal(out.error, undefined, 'the restore finished: ' + out.error);
assert.equal(out.length, size, 'the attachment came back whole');
assert.equal(out.differs, -1, 'every byte of the attachment is the original');
assert.equal(out.note, '# Big\n\n![file](attachments/big.bin)\n', 'the note that links it came back');
} finally { await browser.close(); }
});
