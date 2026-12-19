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
for (const name of ['rapier.html', 'manifest.json']) if (existsSync(join(ROOT, name))) files.set(name, readFileSync(join(ROOT, name)));
for (const name of readdirSync(join(ROOT, 'parts'))) if (/^rapier-[a-z]+-[0-9a-f]{16}\.txt$/.test(name)) files.set('parts/' + name, readFileSync(join(ROOT, 'parts', name)));
const TYPES = {'.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.txt': 'text/plain'};
const HEADER = '\ufeff---\r\ntags: [café]\r\n---\r\n', whole = body => HEADER + '\r\n# Kept 🌿\r\n\r\n' + body + '\r\n';
const VIEWS = {desktop: {viewport: {width: 1280, height: 900}}, phone: {viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true}};

async function openPage(browser, view) {
	const context = await browser.newContext({...VIEWS[view], serviceWorkers: 'block'});
	await context.route('https://**/*', async original => {
		const url = new URL(original.request().url());
		if (url.origin !== 'https://rapier.website') return original.abort();
		const name = url.pathname === '/' || DOORS[url.pathname] ? 'rapier.html' : url.pathname.slice(1), body = files.get(name);
		return body ? original.fulfill({status: 200, contentType: TYPES[extname(name)] || 'application/octet-stream', body}) : original.fulfill({status: 404, body: ''});
	});
	const page = await context.newPage(), errors = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.goto('https://rapier.website/notes');
	await page.waitForFunction(() => document.body?.classList.contains('rapier-first-ready'), null, {timeout: 120000});
	await page.evaluate(async () => { await RapierParts.need('notes'); const w = __rapierNotesWitness(); await w.ready?.(); await w.store.kind(); });
	return {context, page, errors};
}

const facts = page => page.evaluate(async () => {
	const w = __rapierNotesWitness(), file = w.state.current, bytes = file && await w.store.folder.store.read(file);
	const text = bytes ? new TextDecoder('utf-8', {ignoreBOM: true}).decode(bytes) : null;
	const proof = w.state.currentProof, hex = async value => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))].map(b => b.toString(16).padStart(2, '0')).join('');
	return {file, text, proofText: proof?.text ?? null, proofDigest: proof?.digest ?? null, textDigest: text == null ? null : await hex(text),
		saveFailed: !!w.state.saveFailed, untitled: [...(w.state.untitled || [])], mode: rapier.view.mode,
		edits: (rapier.undo.ledger || []).filter(row => /^document\.edit/.test(row?.transaction?.operation || '')).length};
});
async function storedBecomes(page, expected, what) {
	let last;
	for (const end = Date.now() + 10000; Date.now() < end; await page.waitForTimeout(100)) {
		last = await facts(page);
		if (last.text === expected) return last;
	}
	assert.equal(last.text, expected, what);
}
const quiet = page => page.waitForTimeout(1500);
async function caretAfterWords(page, mode) {
	if (mode === 'source') {
		await page.evaluate(() => {
			const field = document.getElementById('source-textarea'), at = field.value.replace(/\s+$/, '').length;
			field.focus(); field.setSelectionRange(at, at);
		});
		return;
	}
	await page.locator('#editor-blocks .block-wrapper').last().click();
	await page.keyboard.press('End');
}
const press = (page, id) => page.evaluate(id => document.getElementById(id).click(), id);

async function openNote(page, mode, body) {
	await page.evaluate(async text => {
		const w = __rapierNotesWitness();
		if (text != null) { await w.store.folder.create(text, 'A.md'); w.take(await w.store.folder.read()); }
		if (!await w.openNote('A.md')) throw new Error('the note did not open');
	}, body == null ? null : whole(body));
	if (mode === 'source') {
		await press(page, 'view-btn-source');
		await page.waitForFunction(() => rapier.view.mode === 'source' && !!document.getElementById('source-textarea'));
	}
	await caretAfterWords(page, mode);
}

const unsaved = /unsaved changes/;
async function leave(page) {
	await press(page, 'btn-notes-back');
	await quiet(page);
	return page.evaluate(() => !document.getElementById('rapier-notes-surface')?.hidden);
}

async function custody(browser, view, mode) {
	const {context, page, errors} = await openPage(browser, view);
	try {
		await openNote(page, mode, 'Opening words.');
		const opening = await facts(page);
		assert.equal(opening.text, whole('Opening words.'), 'the note opened with its exact bytes');

		await page.evaluate(() => {
			globalThis.__custodyFocus = document.activeElement; globalThis.__custodyWrites = [];
			globalThis.__rapierNotesHoldWrite = async (name, text) => {
				if (name !== __rapierNotesWitness().state.current || typeof text !== 'string' || !text.includes('Zeta')) return;
				const edit = document.querySelector('.block-wrapper--editing .block-edit');
				globalThis.__custodyWrites.push(!!(rapier.undo.flatBurstOpen || edit?._rapierHistoryTimer || edit?._rapierHistoryIdle));
			};
		});
		await page.keyboard.type('Zeta');
		let now = await storedBecomes(page, whole('Opening words.Zeta'), 'the last input was not kept');
		assert.equal((await page.evaluate(() => { globalThis.__rapierNotesHoldWrite = null; return globalThis.__custodyWrites; }))[0], true, 'the last input waited for the periodic save');
		assert.equal(await page.evaluate(() => document.activeElement === globalThis.__custodyFocus && document.hasFocus()), true, 'keeping the input took the caret out of the words');
		await quiet(page); now = await facts(page);
		if (mode === 'edit') assert.equal(now.edits, opening.edits + 1, 'keeping the input split its Undo group');
		await press(page, 'btn-undo');
		await storedBecomes(page, whole('Opening words.'), 'one Undo did not take back the whole kept burst');
		await press(page, 'btn-redo');
		await storedBecomes(page, whole('Opening words.Zeta'), 'Redo did not bring the kept burst back');
		await caretAfterWords(page, mode);

		await page.evaluate(() => {
			let release; const gate = new Promise(resolve => { release = resolve; });
			globalThis.__custody = {held: false, release};
			globalThis.__rapierNotesHoldWrite = async name => {
				if (globalThis.__custody.held || name !== __rapierNotesWitness().state.current) return;
				globalThis.__custody.held = true; await gate;
			};
		});
		await page.keyboard.type('Eta');
		await page.waitForFunction(() => globalThis.__custody.held, null, {timeout: 10000});
		await page.keyboard.type('Theta');
		await page.evaluate(() => { globalThis.__custody.release(); globalThis.__rapierNotesHoldWrite = null; });
		await storedBecomes(page, whole('Opening words.ZetaEtaTheta'), 'a newer input was lost behind the held write');
		await quiet(page); now = await facts(page);
		assert.equal(now.text, whole('Opening words.ZetaEtaTheta'), 'the held write landed after the newer words');
		assert.equal(now.proofText, now.text, 'the admission proof does not name the kept bytes');
		assert.equal(now.proofDigest, now.textDigest, 'the admission proof digest is not the kept bytes');
		assert.equal(now.saveFailed, false, 'the kept words were left unacknowledged');

		const cdp = await context.newCDPSession(page);
		await caretAfterWords(page, mode);
		const composing = (await facts(page)).text;
		await cdp.send('Input.imeSetComposition', {text: 'にほ', selectionStart: 2, selectionEnd: 2});
		await cdp.send('Input.imeSetComposition', {text: 'にほんご', selectionStart: 4, selectionEnd: 4});
		await quiet(page);
		assert.equal((await facts(page)).text, composing, 'an unfinished composition reached the folder');
		await cdp.send('Input.insertText', {text: '日本語'});
		now = await storedBecomes(page, composing.replace(/\r\n$/, '日本語\r\n'), 'compositionend did not keep its final words');
		await quiet(page); now = await facts(page);
		assert.equal(now.proofText, now.text, 'the committed composition was not certified');

		for (const blocked of ['readOnly', 'barrier']) {
			await caretAfterWords(page, mode);
			const settled = (await facts(page)).text;
			await page.evaluate(blocked => { if (blocked === 'readOnly') rapier.access.readOnly = true; else rapier.bindingTransition.busy = true; }, blocked);
			await page.keyboard.type('Lambda');
			await quiet(page);
			assert.equal((await facts(page)).text, settled, blocked + ' input reached the folder');
			await page.evaluate(() => { rapier.access.readOnly = false; rapier.bindingTransition.busy = false; });
			await page.keyboard.type('Mu');
			now = await quiet(page).then(() => facts(page));
			assert.match(now.text, /Mu\r\n$/, 'the input after ' + blocked + ' was not kept');
			assert.equal(now.proofText, now.text, 'the input after ' + blocked + ' was not certified');
		}

		await caretAfterWords(page, mode);
		const before = await facts(page);
		await page.evaluate(mode => {
			const el = document.getElementById(mode === 'source' ? 'source-textarea' : 'editor-blocks');
			el._rapierHeld = [{authority: rapier.identity.authority, epoch: rapier.identity.epoch, text: ' held words'}];
		}, mode);
		assert.equal(await leave(page), true, 'departure did not finish with a held step');
		now = await facts(page);
		assert.equal(now.text, before.text.replace(/\r\n$/, ' held words\r\n'), 'the held step was not kept at departure');
		assert.equal(now.proofText, now.text, 'departure acknowledged the note without its held step');
		assert.equal(await page.evaluate(mode => !!document.getElementById(mode === 'source' ? 'source-textarea' : 'editor-blocks')._rapierHeld?.length, mode), false, 'the step was still held after departure');

		await openNote(page, mode, null);
		const late = ' A later word 🌿.';
		await page.evaluate(([mode, late]) => {
			const store = __rapierNotesWitness().store, settle = store.settle;
			globalThis.__lateSupplied = false;
			store.settle = async function (...args) {
				const result = await settle.apply(this, args);
				if (!globalThis.__lateSupplied) {
					globalThis.__lateSupplied = true; store.settle = settle;
					if (mode === 'source') document.getElementById('source-textarea').focus();
					document.execCommand('insertText', false, late);
				}
				return result;
			};
		}, [mode, late]);
		const atDeparture = (await facts(page)).text;
		let left = await leave(page);
		assert.equal(await page.evaluate(() => globalThis.__lateSupplied), true, 'the later words did not reach the departure boundary');
		if (!left) { await caretAfterWords(page, mode); left = await leave(page); }
		assert.equal(left, true, 'the note could not be left once its later words were kept');
		now = await facts(page);
		assert.equal(now.text, atDeparture.replace(/\r\n$/, late + '\r\n'), 'departure lost the later words');
		assert.equal(now.proofText, now.text, 'departure acknowledged the note without its later words');

		await openNote(page, mode, null);
		const foreign = 'Foreign current words stay here.\r\n';
		await page.evaluate(async foreign => {
			const w = __rapierNotesWitness();
			await w.store.folder.store.write(w.state.current, new TextEncoder().encode(foreign));
		}, foreign);
		await leave(page);
		assert.equal((await facts(page)).text, foreign, 'an unchanged departure replaced another writer\u2019s bytes');

		if (mode === 'edit') {
			await page.evaluate(() => { const surface = document.getElementById('rapier-notes-surface'); surface.tabIndex = surface.tabIndex; surface.focus(); });
			await page.keyboard.press('c');
			await page.waitForFunction(() => { const w = __rapierNotesWitness(); return w.state.current && w.state.untitled.has(w.state.current) && rapier.view.mode === 'edit'; }, null, {timeout: 10000});
			const fresh = await facts(page);
			await page.keyboard.type('Named');
			const typed = await page.evaluate(async () => { for (let i = 0; i < 100; i++) { const w = __rapierNotesWitness(), b = await w.store.folder.store.read(w.state.current); if (b && new TextDecoder().decode(b).includes('Named')) return true; await new Promise(r => setTimeout(r, 100)); } return false; });
			assert.equal(typed, true, 'the new note\u2019s words were not kept');
			now = await facts(page);
			assert.equal(now.untitled.includes(now.file), true, 'a save named the note while it was being written');
			const edits = now.edits;
			assert.equal(await leave(page), true, 'the new note could not be left');
			const named = await page.evaluate(async () => {
				const w = __rapierNotesWitness(), notes = (await w.store.folder.read()).index.notes;
				const rows = [];
				for (const file of Object.keys(notes)) { const b = await w.store.folder.store.read(file); const text = b && new TextDecoder().decode(b); if (text?.includes('Named')) rows.push({file, text}); }
				return {rows, untitled: [...w.state.untitled], edits: (rapier.undo.ledger || []).filter(row => /^document\.edit/.test(row?.transaction?.operation || '')).length};
			});
			assert.equal(named.rows.length, 1, 'the new note\u2019s words are not in exactly one note');
			assert.notEqual(named.rows[0].file, fresh.file, 'leaving the note did not name it by its words');
			assert.equal(named.untitled.includes(named.rows[0].file), false, 'the named note is still untitled');
			assert.equal(named.edits, edits, 'naming at departure added a typing step');
		}

		assert.deepEqual(errors, [], 'the page threw');
	} finally { await context.close(); }
}

async function unfinishedWord(browser, view, word) {
	const {context, page, errors} = await openPage(browser, view);
	try {
		await openNote(page, 'edit', 'Opening words.');
		await page.keyboard.type('Zeta');
		const before = await storedBecomes(page, whole('Opening words.Zeta'), 'the typing before the word was not kept');
		await page.evaluate(word => {
			document.getElementById('editor-blocks')._rapierHeldWord = word === 'commit' ? {commit: ' held word'} : {outside: true, text: ' held word', end: null};
		}, word);
		const left = await leave(page);
		const now = await facts(page);
		assert.equal(left, false, 'departure acknowledged the note with an unfinished word');
		assert.equal(now.text, before.text, 'the unfinished word reached the folder');
		assert.equal(now.proofText, before.text, 'the unfinished word was certified');
		assert.deepEqual(errors, [], 'the page threw');
	} finally { await context.close(); }
}

for (const view of Object.keys(VIEWS)) {
	for (const mode of ['edit', 'source'])
		test(`${view} ${mode}: typing is kept as it lands, newest words win, departure carries every word`, {timeout: 300000}, async () => {
			const browser = await chromium.launch();
			try { await custody(browser, view, mode); } finally { await browser.close(); }
		});
	for (const word of ['commit', 'unplaced'])
		test(`${view}: an unfinished ${word} word is never stored or certified`, {timeout: 300000}, async () => {
			const browser = await chromium.launch();
			try { await unfinishedWord(browser, view, word); } finally { await browser.close(); }
		});
}
