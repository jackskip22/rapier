// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {mkdtemp, mkdir, writeFile, readFile, readdir, stat, rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, extname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const {chromium} = require('/opt/node-tools/node_modules/playwright');

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MIME = {
	'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json',
	'.part': 'text/javascript; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.css': 'text/css; charset=utf-8',
	'.png': 'image/png', '.svg': 'image/svg+xml', '.wasm': 'application/wasm',
	'.webmanifest': 'application/manifest+json', '.md': 'text/markdown; charset=utf-8',
};
const PNG_BYTES = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
	'base64'
);

function startServer(root, extraRoutes = new Map()) {
	return new Promise(ok => {
		const server = createServer(async (req, res) => {
			const url = new URL(req.url, 'http://127.0.0.1');
			const p = decodeURIComponent(url.pathname);
			if (extraRoutes.has(p)) {
				const {type, body} = extraRoutes.get(p);
				res.writeHead(200, {'content-type': type, 'cache-control': 'no-store'});
				res.end(body);
				return;
			}
			const rel = p === '/' ? '/rapier.html' : p;
			const file = resolve(root, '.' + rel);
			if (!file.startsWith(root) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
			try {
				const data = await readFile(file);
				res.writeHead(200, {'content-type': MIME[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store'});
				res.end(data);
			} catch { res.writeHead(404); res.end(); }
		});
		server.listen(0, '127.0.0.1', () => ok({server, base: 'http://127.0.0.1:' + server.address().port}));
	});
}

async function dismissRecovery(page) {
	await page.evaluate(() => {
		for (const id of ['recovery-overlay', 'restore-banner']) document.getElementById(id)?.remove();
	});
}

async function openNotes(page) {
	await page.waitForFunction(() => window.RapierAgentBrowser?.status().ready === true && !!document.getElementById('btn-overflow') && !!document.getElementById('settings-notes-btn'), {timeout: 20000});
	await page.waitForTimeout(150);
	const alreadyOpen = await page.evaluate(() => {
		const s = document.getElementById('rapier-notes-surface');
		return !!s && !s.hidden;
	});
	if (!alreadyOpen) {
		await page.locator('#btn-overflow').tap();
		await page.waitForTimeout(150);
		await page.evaluate(() => document.getElementById('settings-notes-btn')?.scrollIntoView({block: 'center'}));
		await page.locator('#settings-notes-btn').tap();
	}
	await page.waitForFunction(() => {
		const s = document.getElementById('rapier-notes-surface');
		if (s && !s.hidden) return true;
		const o = document.getElementById('confirm-overlay');
		return !!o && !o.inert && o.getAttribute('aria-hidden') !== 'true';
	}, {timeout: 15000});
	const needsConfirm = await page.evaluate(() => {
		const s = document.getElementById('rapier-notes-surface');
		return !(s && !s.hidden);
	});
	if (needsConfirm) await page.locator('#confirm-accept').tap();
	await page.waitForFunction(() => {
		const s = document.getElementById('rapier-notes-surface');
		const f = globalThis.rapierNotesFacts;
		return !!s && !s.hidden && !!f && (!f.reading || f.reading.complete);
	}, {timeout: 20000});
	await page.waitForTimeout(250);
}

async function overflowAction(page, selector, closeAfter = true) {
	const open = await page.evaluate(() => !!document.getElementById('settings-overlay')?.classList.contains('open'));
	if (!open) {
		await page.evaluate(() => document.getElementById('btn-overflow')?.click());
		await page.waitForTimeout(150);
	}
	await page.evaluate(s => document.querySelector(s)?.scrollIntoView({block: 'center'}), selector);
	await page.waitForTimeout(100);
	await page.locator(selector).tap();
	await page.waitForTimeout(200);
	if (closeAfter) {
		const stillOpen = await page.evaluate(() => !!document.getElementById('settings-overlay')?.classList.contains('open'));
		if (stillOpen) {
			await page.locator('[data-action="settings-close"]').tap();
			await page.waitForTimeout(150);
		}
	}
}

async function createNote(page, text) {
	await page.locator('[data-notes-act="adds"]').tap();
	await page.waitForTimeout(150);
	await page.locator('[data-notes-add="note"]').tap();
	await page.waitForFunction(() => {
		const s = document.getElementById('rapier-notes-surface');
		const noteOpen = !!(s && s.hidden && globalThis.rapierNotesFacts?.current);
		const el = document.getElementById('confirm-overlay');
		const confirm = !!(el && el.getAttribute('aria-hidden') !== 'true' && !el.inert);
		return noteOpen || confirm;
	}, {timeout: 15000});
	const hasConfirm = await page.evaluate(() => {
		const el = document.getElementById('confirm-overlay');
		return !!(el && el.getAttribute('aria-hidden') !== 'true' && !el.inert);
	});
	if (hasConfirm) {
		await page.locator('#confirm-secondary').tap();
		await page.waitForTimeout(150);
	}
	await page.waitForFunction(() => {
		const s = document.getElementById('rapier-notes-surface');
		return s && s.hidden && !!globalThis.rapierNotesFacts?.current;
	}, {timeout: 15000});
	await page.waitForTimeout(150);
	await overflowAction(page, '[data-action="source-view"]');
	await page.waitForFunction(() => (document.getElementById('source-textarea')?.getClientRects().length || 0) > 0, {timeout: 8000});
	await page.locator('#source-textarea').tap();
	await page.evaluate(() => {
		const ta = document.getElementById('source-textarea');
		ta.focus();
		ta.setSelectionRange(ta.value.length, ta.value.length);
	});
	await page.keyboard.type(text, {delay: 5});
	await page.waitForTimeout(150);
	await overflowAction(page, '[data-action="wysiwyg-view"]');
	await page.waitForFunction(() => (document.getElementById('source-textarea')?.getClientRects().length || 0) === 0, {timeout: 8000});
	const id = await page.evaluate(() => {
		const cur = globalThis.rapierNotesFacts?.current;
		return cur ? globalThis.rapierNotesFacts?.index?.notes?.[cur]?.id ?? null : null;
	});
	await page.locator('#btn-notes-back').tap();
	await page.waitForFunction(() => {
		const s = document.getElementById('rapier-notes-surface');
		return s && !s.hidden && !document.querySelector('.rapier-notes-lift');
	}, {timeout: 15000});
	await page.waitForTimeout(250);
	const file = await page.evaluate(targetId => {
		const notes = globalThis.rapierNotesFacts?.index?.notes || {};
		return Object.entries(notes).find(([, entry]) => entry.id === targetId)?.[0] ?? null;
	}, id);
	return file;
}

async function openCard(page, file) {
	await page.evaluate(f => document.querySelector('[data-notes-file="' + f + '"]')?.scrollIntoView({block: 'center'}), file);
	await page.locator('[data-notes-file="' + file + '"]').tap();
	await page.waitForFunction(f => {
		const s = document.getElementById('rapier-notes-surface');
		return s && s.hidden && globalThis.rapierNotesFacts?.current === f && globalThis.rapierNotesStanding?.busy === false;
	}, file, {timeout: 15000});
	await page.waitForTimeout(200);
}

async function readOpfs(page, ...parts) {
	return page.evaluate(async parts => {
		try {
			let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes', {create: true});
			for (let i = 0; i < parts.length - 1; i++) dir = await dir.getDirectoryHandle(parts[i]);
			const fh = await dir.getFileHandle(parts.at(-1));
			return await (await fh.getFile()).text();
		} catch { return null; }
	}, parts);
}

async function writeOpfsAttachment(page, name, base64) {
	await page.evaluate(async ({name, base64}) => {
		const bin = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
		const root = await navigator.storage.getDirectory();
		const notes = await root.getDirectoryHandle('notes', {create: true});
		const att = await notes.getDirectoryHandle('attachments', {create: true});
		const fh = await att.getFileHandle(name, {create: true});
		const w = await fh.createWritable();
		await w.write(bin);
		await w.close();
	}, {name, base64});
}

async function main() {
	const extraRoutes = new Map();
	const {server, base} = await startServer(ROOT, extraRoutes);
	const vaultDir = await mkdtemp(join(tmpdir(), 'rapier-obsidian-vault-'));
	const browser = await chromium.launch({
		executablePath: existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : '/usr/bin/chromium',
		headless: true,
		args: ['--no-sandbox', '--disable-dev-shm-usage'],
	});

	try {
		const ctx = await browser.newContext({
			viewport: {width: 390, height: 844},
			deviceScaleFactor: 3,
			isMobile: true,
			hasTouch: true,
		});
		const page = await ctx.newPage();
		const errors = [];
		page.on('pageerror', err => errors.push(String(err)));

		await page.goto(base + '/rapier.html', {waitUntil: 'domcontentloaded'});
		await page.waitForFunction(() => globalThis.RapierReady === true || !!document.getElementById('editor-blocks'), {timeout: 30000});
		await dismissRecovery(page);
		await openNotes(page);

		const first = await createNote(page, '# First\n\nStart\n');
		assert.equal(first, 'First.md');
		await openCard(page, first);

		await page.evaluate(() => { if (typeof rapierSetMode === 'function') rapierSetMode('edit'); });
		await page.waitForTimeout(100);
		const blockLoc = page.locator('#editor-blocks .block-wrapper').last();
		await blockLoc.tap();
		await page.waitForSelector('.block-edit', {timeout: 5000});
		await page.evaluate(() => {
			const edit = document.querySelector('.block-edit');
			edit.focus();
			const sel = getSelection(), r = document.createRange();
			r.selectNodeContents(edit); r.collapse(false);
			sel.removeAllRanges(); sel.addRange(r);
		});
		await page.keyboard.type(' [[Topic]] and [[Topic|shown text]] and [[Topic#Details]]', {delay: 15});
		await page.waitForTimeout(250);

		const inEditCheck = await page.evaluate(() => {
			const links = [...document.querySelectorAll('.block-edit a[href^="?rapier-wiki="]')].map(a => ({
				href: a.getAttribute('href'),
				text: a.textContent,
			}));
			return {links, source: _rapierSourceText()};
		});
		assert.deepEqual(inEditCheck.links, [
			{href: '?rapier-wiki=Topic', text: 'Topic'},
			{href: '?rapier-wiki=Topic', text: 'shown text'},
			{href: '?rapier-wiki=Topic#Details', text: 'Topic#Details'},
		], 'hand-typed wikilinks did not render in editor: ' + JSON.stringify(inEditCheck));
		assert.equal(inEditCheck.source, '# First\n\nStart [[Topic]] and [[Topic|shown text]] and [[Topic#Details]]\n');
		assert.equal(await readOpfs(page, 'Topic.md'), null, 'Topic.md must not exist before first tap');

		await page.locator('.block-edit a[href="?rapier-wiki=Topic"]').first().tap();
		await page.waitForFunction(() => globalThis.rapierNotesFacts?.current === 'Topic.md' && globalThis.rapierNotesStanding?.busy === false, {timeout: 15000});
		await page.waitForTimeout(200);
		assert.equal(await readOpfs(page, 'Topic.md'), '# Topic\n');
		assert.equal(await page.evaluate(() => _rapierSourceText()), '# Topic\n');
		const errorToasts = await page.evaluate(() => [...document.querySelectorAll('.toast--error, [data-toast-kind="error"]')].map(e => e.textContent));
		assert.deepEqual(errorToasts, []);

		const h1Block = page.locator('#editor-blocks .block-wrapper').first();
		await h1Block.tap();
		await page.waitForSelector('.block-edit', {timeout: 5000});
		await page.evaluate(() => {
			const edit = document.querySelector('.block-edit');
			edit.focus();
			const sel = getSelection(), r = document.createRange();
			r.selectNodeContents(edit);
			sel.removeAllRanges(); sel.addRange(r);
		});
		await page.keyboard.type('New name', {delay: 15});
		await page.keyboard.press('Enter');
		await page.keyboard.type('## Details', {delay: 15});
		await page.keyboard.press('Enter');
		await page.keyboard.type('Section body here.', {delay: 15});
		await page.waitForTimeout(300);

		await page.locator('#btn-notes-back').tap();
		await page.waitForFunction(() => globalThis.rapierNotesFacts?.current === 'First.md' && globalThis.rapierNotesStanding?.busy === false, {timeout: 15000});
		await page.waitForTimeout(300);

		assert.equal(await readOpfs(page, 'Topic.md'), null, 'old Topic.md should be gone after rename');
		const newNameDisk = await readOpfs(page, 'New name.md');
		assert.ok(newNameDisk && newNameDisk.startsWith('# New name\n'), 'New name.md missing or wrong: ' + JSON.stringify(newNameDisk));
		const firstAfterRename = await readOpfs(page, 'First.md');
		const expectedFirst = '# First\n\nStart [[New name]] and [[New name|shown text]] and [[New name#Details]]\n';
		assert.equal(firstAfterRename, expectedFirst, 'First.md was not rewritten on rename: ' + JSON.stringify(firstAfterRename));
		assert.equal(await page.evaluate(() => _rapierSourceText()), expectedFirst);

		await page.evaluate(() => { if (typeof rapierSetMode === 'function') rapierSetMode('read'); });
		await page.waitForTimeout(150);
		const readerLinks = await page.evaluate(() => [...document.querySelectorAll('#editor-blocks a[href^="?rapier-wiki="]')].map(a => ({href: a.getAttribute('href'), text: a.textContent})));
		assert.deepEqual(readerLinks, [
			{href: '?rapier-wiki=New%20name', text: 'New name'},
			{href: '?rapier-wiki=New%20name', text: 'shown text'},
			{href: '?rapier-wiki=New%20name#Details', text: 'New name#Details'},
		]);
		await page.locator('#editor-blocks a[href="?rapier-wiki=New%20name#Details"]').tap();
		await page.waitForFunction(() => globalThis.rapierNotesFacts?.current === 'New name.md' && globalThis.rapierNotesStanding?.busy === false, {timeout: 15000});
		await page.waitForTimeout(200);
		const hasDetailsId = await page.evaluate(() => !!document.getElementById('details'));
		assert.equal(hasDetailsId, true, 'heading #details should exist in New name.md');

		await page.locator('#btn-notes-back').tap();
		await page.waitForFunction(() => globalThis.rapierNotesFacts?.current === 'First.md' && globalThis.rapierNotesStanding?.busy === false, {timeout: 15000});
		await page.locator('#btn-notes-back').tap();
		await page.waitForFunction(() => {
			const s = document.getElementById('rapier-notes-surface');
			return s && !s.hidden && !document.querySelector('.rapier-notes-lift');
		}, {timeout: 15000});
		const targetFile = await createNote(page, '---\naliases: [Shortcut]\n---\n# Target\n\nAliased note.\n');
		assert.equal(targetFile, 'Target.md');
		await openCard(page, 'First.md');
		await page.evaluate(() => {
			if (typeof rapierSetMode === 'function') rapierSetMode('edit');
		});
		await page.waitForTimeout(150);
		await page.locator('#editor-blocks .block-wrapper').last().tap();
		await page.waitForSelector('.block-edit', {timeout: 5000});
		await page.waitForTimeout(150);
		await page.evaluate(() => {
			const edit = document.querySelector('.block-edit');
			edit.focus();
			const sel = getSelection(), r = document.createRange();
			r.selectNodeContents(edit); r.collapse(false);
			sel.removeAllRanges(); sel.addRange(r);
		});
		await page.keyboard.type(' [[New', {delay: 15});
		await page.waitForSelector('.rapier-notes-picker [data-notes-pick="New name.md"]', {timeout: 8000});
		await page.locator('.rapier-notes-picker [data-notes-pick="New name.md"]').tap();
		await page.waitForTimeout(150);
		await page.keyboard.type(' [[Short', {delay: 15});
		await page.waitForSelector('.rapier-notes-picker [data-notes-pick="Target.md"]', {timeout: 8000});
		await page.locator('.rapier-notes-picker [data-notes-pick="Target.md"]').tap();
		await page.waitForTimeout(150);
		await page.keyboard.type(' [[Fresh', {delay: 15});
		await page.waitForFunction(() => Array.isArray(globalThis.rapierNotesFacts?.library?.picker) && globalThis.rapierNotesFacts.library.picker[0] === null, {timeout: 8000});
		await page.keyboard.press('Enter');
		await page.waitForFunction(() => _rapierSourceText().includes('[[Fresh]]'), {timeout: 8000});
		await page.keyboard.type(' tail', {delay: 15});
		await page.waitForFunction(() => _rapierSourceText().includes('[[Fresh]] tail'), {timeout: 8000});
		const pickedSource = await page.evaluate(() => _rapierSourceText());
		assert.equal(
			pickedSource,
			'# First\n\nStart [[New name]] and [[New name|shown text]] and [[New name#Details]] [[New name]] [[Target|Shortcut]] [[Fresh]] tail\n'
		);
		assert.equal(await readOpfs(page, 'Fresh.md'), '# Fresh\n');

		await writeOpfsAttachment(page, 'picture.png', PNG_BYTES.toString('base64'));
		await page.keyboard.press('Enter');
		await page.keyboard.type('![[picture.png]]', {delay: 15});
		await page.waitForFunction(() => {
			const img = document.querySelector('img[data-rapier-image-url="?rapier-wiki=picture.png"]');
			return img && img.complete && img.naturalWidth > 0 && img.getAttribute('data-rapier-asset-state') === 'ready';
		}, {timeout: 10000});
		const withPicSource = await page.evaluate(() => _rapierSourceText());
		assert.ok(withPicSource.includes('![[picture.png]]'), 'source lost ![[picture.png]]: ' + JSON.stringify(withPicSource));

		await page.evaluate(() => {
			window.__capturedDownloads = [];
			const origCreate = URL.createObjectURL.bind(URL);
			window.__blobMap = new Map();
			URL.createObjectURL = blob => {
				const u = origCreate(blob);
				window.__blobMap.set(u, blob);
				return u;
			};
			const origClick = HTMLAnchorElement.prototype.click;
			HTMLAnchorElement.prototype.click = function () {
				if (this.download && window.__blobMap.has(this.href)) {
					const blob = window.__blobMap.get(this.href);
					window.__capturedDownloads.push({filename: this.download, blob});
					return;
				}
				return origClick.call(this);
			};
		});
		const canonical = await page.evaluate(() => _rapierSourceText());
		await overflowAction(page, '[data-action="open-export-menu"]', false);
		await page.waitForSelector('[data-action="export-choice"][data-value="txt"]', {timeout: 15000});
		await page.locator('[data-action="export-choice"][data-value="txt"]').tap();
		await page.waitForFunction(() => window.__capturedDownloads.some(d => d.filename.endsWith('.txt')), {timeout: 15000});
		await overflowAction(page, '[data-action="open-export-menu"]', false);
		await page.waitForSelector('[data-action="export-choice"][data-value="html-page"]', {timeout: 15000});
		await page.locator('[data-action="export-choice"][data-value="html-page"]').tap();
		await page.waitForFunction(() => window.__capturedDownloads.some(d => d.filename.endsWith('.html') && !d.filename.endsWith('.rapier.html')), {timeout: 15000});
		await page.evaluate(() => {
			document.getElementById('btn-overflow')?.click();
			const b = document.getElementById('settings-share-btn');
			if (b) { b.hidden = false; b.click(); }
		});
		await page.waitForSelector('[data-action="share-choice"][data-value="source"]', {timeout: 15000});
		await page.locator('[data-action="share-choice"][data-value="source"]').tap();
		await page.waitForFunction(() => window.__capturedDownloads.some(d => d.filename.endsWith('.md')), {timeout: 15000});
		await overflowAction(page, '[data-action="open-export-menu"]', false);
		await page.waitForSelector('[data-action="export-choice"][data-value="html-editor"]', {timeout: 15000});
		await page.locator('[data-action="export-choice"][data-value="html-editor"]').tap();
		await page.waitForSelector('[data-editor-file="go"]', {timeout: 15000});
		await page.locator('[data-editor-file="go"]').tap();
		await page.waitForFunction(() => window.__capturedDownloads.some(d => d.filename.endsWith('.rapier.html')), {timeout: 15000});
		const exportCheck = await page.evaluate(async () => {
			const find = pred => window.__capturedDownloads.find(pred);
			const txt = await find(d => d.filename.endsWith('.txt')).blob.text();
			const html = await find(d => d.filename.endsWith('.html') && !d.filename.endsWith('.rapier.html')).blob.text();
			const md = await find(d => d.filename.endsWith('.md')).blob.text();
			const rapierHtml = await find(d => d.filename.endsWith('.rapier.html')).blob.text();
			return {txt, html, md, rapierHtml};
		});
		exportCheck.canonical = canonical;
		assert.equal(exportCheck.md, canonical, 'Shared .md file did not match canonical byte for byte');
		for (const token of ['[[New name]]', '[[New name|shown text]]', '[[New name#Details]]', '[[Target|Shortcut]]', '[[Fresh]]', '![[picture.png]]']) {
			assert.ok(exportCheck.canonical.includes(token), 'canonical missing ' + token);
			assert.ok(exportCheck.txt.includes(token), 'TXT export lost ' + token + ': ' + exportCheck.txt);
			assert.ok(exportCheck.html.includes(token), 'HTML export lost ' + token);
			assert.ok(exportCheck.rapierHtml.includes(token), '.rapier.html copy lost ' + token);
		}
		extraRoutes.set('/saved-copy.rapier.html', {type: 'text/html; charset=utf-8', body: Buffer.from(exportCheck.rapierHtml, 'utf8')});
		const copyPage = await ctx.newPage();
		await copyPage.goto(base + '/saved-copy.rapier.html', {waitUntil: 'domcontentloaded'});
		await copyPage.waitForFunction(() => typeof _rapierSourceText === 'function' && _rapierSourceText().includes('[[New name]]'), {timeout: 20000});
		const reopened = await copyPage.evaluate(() => _rapierSourceText());
		assert.equal(reopened, exportCheck.canonical, '.rapier.html copy did not round-trip [[ ]] byte for byte');
		await copyPage.close();

		const settingsStillOpen = await page.evaluate(() => !!document.getElementById('settings-overlay')?.classList.contains('open'));
		if (settingsStillOpen) {
			await page.locator('[data-action="settings-close"]').tap();
			await page.waitForTimeout(150);
		}
		await page.locator('#btn-notes-back').tap();
		await page.waitForFunction(() => {
			const s = document.getElementById('rapier-notes-surface');
			return s && !s.hidden;
		}, {timeout: 15000});
		const mdCaller = await createNote(page, '# MdCaller\n\nSee [New name](New%20name.md).\n');
		await openCard(page, 'New name.md');
		await page.locator('#btn-notes-kebab').tap();
		await page.waitForTimeout(150);
		await page.locator('.rapier-notes-sheet [data-notes-act="connections"]').tap();
		await page.waitForSelector('.rapier-notes-sheet--open [data-notes-conn-file]', {timeout: 10000});
		const connFiles = await page.evaluate(() => [...document.querySelectorAll('.rapier-notes-sheet--open [data-notes-conn-file]')].map(b => b.dataset.notesConnFile));
		assert.ok(connFiles.includes('First.md'), 'Connections missing wikilink note First.md: ' + JSON.stringify(connFiles));
		assert.ok(connFiles.includes(mdCaller), 'Connections missing Markdown-link note MdCaller.md: ' + JSON.stringify(connFiles));

		assert.deepEqual(errors, [], 'Uncaught page errors during Journey 1: ' + errors.join('\n'));
		await ctx.close();
		console.log('PASS Journey 1 (390x844 Notes wikilinks, create-on-tap, rename, picker, embeds, Connections, Share/Export/.rapier.html)');

		await mkdir(join(vaultDir, 'sub'), {recursive: true});
		const vaultFiles = {
			'Index.md': '# Vault Index\n\nStart with [[Plants#Watering]] and [[Harvest|autumn harvest]].\n\n![[leaf.png]]\n',
			'Plants.md': '# Plants\n\nSee [[Index]] and [[sub/Harvest]].\n\n## Watering\n\nWater every morning.\n',
			'sub/Harvest.md': '# Harvest\n\nBack to [[Plants]] and [[Index|home page]].\n',
		};
		for (const [rel, content] of Object.entries(vaultFiles)) {
			await writeFile(join(vaultDir, rel), content, 'utf8');
		}
		await writeFile(join(vaultDir, 'leaf.png'), PNG_BYTES);

		const ctx2 = await browser.newContext({
			viewport: {width: 390, height: 844},
			deviceScaleFactor: 3,
			isMobile: true,
			hasTouch: true,
		});
		const page2 = await ctx2.newPage();
		const errors2 = [];
		page2.on('pageerror', err => errors2.push(String(err)));

		await page2.exposeFunction('__vaultList', async relPath => {
			const dir = relPath ? join(vaultDir, relPath) : vaultDir;
			const items = await readdir(dir, {withFileTypes: true});
			return items.map(d => ({name: d.name, kind: d.isDirectory() ? 'directory' : 'file'}));
		});
		await page2.exposeFunction('__vaultStat', async relPath => {
			const full = relPath ? join(vaultDir, relPath) : vaultDir;
			const st = await stat(full);
			return {kind: st.isDirectory() ? 'directory' : 'file', size: st.size, mtime: Math.floor(st.mtimeMs)};
		});
		await page2.exposeFunction('__vaultRead', async relPath => {
			const buf = await readFile(join(vaultDir, relPath));
			return buf.toString('base64');
		});
		await page2.addInitScript(() => {
			const makeHandle = (relPath, kind) => {
				const name = relPath ? relPath.split('/').pop() : 'obsidian-vault';
				const handle = {
					kind, name, _rel: relPath,
					async queryPermission() { return 'granted'; },
					async requestPermission() { return 'granted'; },
					async isSameEntry(other) { return !!other && other.kind === kind && other._rel === relPath; },
				};
				if (kind === 'directory') {
					handle.getFileHandle = async child => {
						const p = relPath ? relPath + '/' + child : child;
						let info;
						try { info = await window.__vaultStat(p); }
						catch { throw Object.assign(new Error('NotFound'), {name: 'NotFoundError'}); }
						if (info.kind !== 'file') throw Object.assign(new Error('TypeMismatch'), {name: 'TypeMismatchError'});
						return makeHandle(p, 'file');
					};
					handle.getDirectoryHandle = async child => {
						const p = relPath ? relPath + '/' + child : child;
						let info;
						try { info = await window.__vaultStat(p); }
						catch { throw Object.assign(new Error('NotFound'), {name: 'NotFoundError'}); }
						if (info.kind !== 'directory') throw Object.assign(new Error('TypeMismatch'), {name: 'TypeMismatchError'});
						return makeHandle(p, 'directory');
					};
					handle.resolve = async target => {
						if (!target || typeof target._rel !== 'string') return null;
						if (!relPath) return target._rel ? target._rel.split('/') : [];
						if (target._rel === relPath) return [];
						if (target._rel.startsWith(relPath + '/')) return target._rel.slice(relPath.length + 1).split('/');
						return null;
					};
					handle.entries = function () {
						let listPromise = null, idx = 0;
						return {
							[Symbol.asyncIterator]() { return this; },
							async next() {
								if (!listPromise) listPromise = window.__vaultList(relPath);
								const items = await listPromise;
								if (idx >= items.length) return {done: true, value: undefined};
								const item = items[idx++];
								const p = relPath ? relPath + '/' + item.name : item.name;
								return {done: false, value: [item.name, makeHandle(p, item.kind)]};
							},
						};
					};
				} else {
					handle.getFile = async () => {
						const info = await window.__vaultStat(relPath);
						const b64 = await window.__vaultRead(relPath);
						const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
						return new File([bytes], name, {lastModified: info.mtime});
					};
				}
				return handle;
			};
			window.showDirectoryPicker = async () => makeHandle('', 'directory');
		});

		await page2.goto(base + '/rapier.html', {waitUntil: 'domcontentloaded'});
		await page2.waitForFunction(() => window.RapierAgentBrowser?.status().ready === true, {timeout: 30000});
		await dismissRecovery(page2);
		await page2.evaluate(async () => {
			if (typeof RapierParts !== 'undefined' && RapierParts.has('notes') && !RapierParts.ready('notes')) await RapierParts.need('notes');
		});
		const chosen = await page2.evaluate(async () => {
			const res = await globalThis.RapierOriginalFolder.choose();
			const opened = await globalThis.RapierOriginalFolder.open('Index.md');
			return {res, opened};
		});
		assert.equal(chosen.opened, true, 'could not open Index.md from 3-note Obsidian folder: ' + JSON.stringify(chosen));

		await page2.waitForFunction(() => {
			const img = document.querySelector('img[data-rapier-image-url="?rapier-wiki=leaf.png"]');
			return img && img.complete && img.naturalWidth > 0 && img.getAttribute('data-rapier-asset-state') === 'ready';
		}, {timeout: 10000});

		await page2.locator('#editor-blocks a[href="?rapier-wiki=Plants#Watering"]').tap();
		await page2.waitForFunction(() => _rapierSourceText().startsWith('# Plants\n'), {timeout: 10000});
		assert.equal(await page2.evaluate(() => !!document.getElementById('watering')), true);

		await page2.locator('#editor-blocks a[href="?rapier-wiki=sub%2FHarvest"]').tap();
		await page2.waitForFunction(() => _rapierSourceText().startsWith('# Harvest\n'), {timeout: 10000});

		await page2.locator('#editor-blocks a[href="?rapier-wiki=Index"]').tap();
		await page2.waitForFunction(() => _rapierSourceText().startsWith('# Vault Index\n'), {timeout: 10000});

		await page2.locator('#editor-blocks a[href="?rapier-wiki=Harvest"]').tap();
		await page2.waitForFunction(() => _rapierSourceText().startsWith('# Harvest\n'), {timeout: 10000});

		await page2.locator('#editor-blocks a[href="?rapier-wiki=Plants"]').tap();
		await page2.waitForFunction(() => _rapierSourceText().startsWith('# Plants\n'), {timeout: 10000});

		await page2.locator('#editor-blocks a[href="?rapier-wiki=Index"]').tap();
		await page2.waitForFunction(() => _rapierSourceText().startsWith('# Vault Index\n'), {timeout: 10000});

		for (const [rel, expected] of Object.entries(vaultFiles)) {
			assert.equal(await readFile(join(vaultDir, rel), 'utf8'), expected, 'disk file altered: ' + rel);
		}
		assert.deepEqual(errors2, [], 'Uncaught page errors during Journey 2: ' + errors2.join('\n'));
		await ctx2.close();
		console.log('PASS Journey 2 (real 3-note Obsidian-style folder on disk: all 6 wikilinks + ![[leaf.png]] resolved)');
	} finally {
		await browser.close();
		server.close();
		await rm(vaultDir, {recursive: true, force: true});
	}
}

await main();
