import test from 'node:test';
import assert from 'node:assert/strict';
import {rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {watchPress, watchNoPopup, assertWaitShown, assertNoEarlyPopup, assertNoPopup} from './wait-popup-check.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WAIT_MS = 1000, SHOW_MS = 1150;

function hooks(bigText) {
	window.__wait = {written: 0, downloaded: 0, shared: 0};
	let bytes = '';
	const handle = {kind: 'file', name: 'notes.md', isSameEntry: async other => other === handle,
		getFile: async () => new File([bigText || bytes], 'notes.md', {type: 'text/markdown', lastModified: 1}),
		createWritable: async () => { let next = ''; return {write: async data => { next += typeof data === 'string' ? data : await new Blob([data?.data ?? data]).text(); },
			close: async () => { bytes = next; window.__wait.written++; }, abort: async () => {}}; },
		queryPermission: async () => 'granted', requestPermission: async () => 'granted'};
	window.showSaveFilePicker = async () => handle;
	window.showOpenFilePicker = async () => [handle];
	const click = HTMLAnchorElement.prototype.click;
	HTMLAnchorElement.prototype.click = function () { if (this.download) { window.__wait.downloaded++; return; } return click.call(this); };
	navigator.share = async () => { window.__wait.shared++; };
	navigator.canShare = () => true;
}
const BIG = '# Big\n\n' + Array.from({length: 40000}, (_, i) => `Line ${i} of a long document with **bold** words and a [link](https://example.com/${i}).`).join('\n\n') + '\n';

const photo = (w, h) => `(async () => { const c = document.createElement('canvas'); c.width = ${w}; c.height = ${h}; const g = c.getContext('2d');
	const img = g.createImageData(${w}, ${h}); for (let i = 0; i < img.data.length; i += 4) { img.data[i] = (i * 7) & 255; img.data[i + 1] = (i * 13) & 255; img.data[i + 2] = (i * 3) & 255; img.data[i + 3] = 255; }
	g.putImageData(img, 0, 0); const blob = await new Promise(done => c.toBlob(done, 'image/jpeg', 0.9)); return new File([blob], 'photo.jpg', {type: 'image/jpeg'}); })()`;
const makePhoto = photo(2000, 1300);

const settings = page => page.evalFn(() => document.getElementById('btn-overflow')?.click())
	.then(() => page.waitFor(`document.getElementById('settings-overlay')?.classList.contains('open') === true`, {timeout: 10000, label: 'settings open'}));
const exportSheet = async page => {
	await settings(page);
	await page.evalFn(() => document.getElementById('settings-export-btn')?.click());
	await page.waitFor(`document.getElementById('export-overlay')?.classList.contains('open') === true`, {timeout: 15000, label: 'export open'});
};
const saved = `window.__wait.written + window.__wait.downloaded + window.__wait.shared > 0`;

export const WAITS = [
	{name: 'open a large document', when: 'ahead', words: /open/i, prepare: settings, press: '#settings-overlay [data-action="open-document"]',
		done: `document.getElementById('filename-btn')?.textContent.trim().toLowerCase().startsWith('notes') && !document.querySelector('.rapier-progress')`},
	{name: 'export Word', when: 'quick', words: /word/i, prepare: exportSheet, press: '#export-overlay .export-choice[data-value="docx"]', done: saved},
	{name: 'export PDF', when: 'ahead', words: /pdf/i, prepare: exportSheet, press: '#export-overlay .export-choice[data-value="pdf"]', done: saved},
	{name: 'export HTML page', when: 'ahead', words: /web|html|export/i, prepare: exportSheet,
		press: '#export-web-card .export-choice[data-value="html-page"]', done: saved},
	{name: 'export Portable editor: preparing', when: 'quick', words: /portable editor/i, prepare: exportSheet, press: '#export-overlay .export-choice[data-value="html-editor"]',
		done: `!!document.querySelector('[data-editor-file="go"]')?.getClientRects().length`},
	{name: 'Quote card', words: /quote|card/i, prepare: async page => {
			await page.evalFn(() => { const p = [...document.querySelectorAll('#editor-blocks p')].find(node => node.textContent.length > 40);
				const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT); const text = walker.nextNode(); const r = document.createRange();
				r.setStart(text, 0); r.setEnd(text, Math.min(text.length, 30)); getSelection().removeAllRanges(); getSelection().addRange(r);
				document.dispatchEvent(new Event('selectionchange')); });
			await exportSheet(page); await page.waitFor(`document.getElementById('share-quote-card')?.getAttribute('aria-disabled') === 'false'`, {timeout: 10000, label: 'quote card offered'}); },
		press: '#share-quote-card', done: `${saved} || ((window.__q ||= !!document.querySelector('.rapier-progress')) && !document.querySelector('.rapier-progress'))`},
	{name: 'Collaborate live', when: 'quick', words: /live|connect/i, prepare: exportSheet, press: '#share-live-document', done: `!!document.querySelector('.rapier-progress')`},
	{name: 'Draw loading its part', when: 'quick', words: /draw/i, prepare: settings, press: '#settings-overlay [data-action="open-draw"]', done: `document.body.classList.contains('rapier-draw-open')`},
	{name: 'Notes loading its part', when: 'quick', words: /notes/i, prepare: settings, press: '#settings-overlay [data-action="notes-open"]',
		done: `!!document.querySelector('.rapier-notes-surface') && !document.querySelector('.rapier-notes-surface').hidden && !document.querySelector('.rapier-progress')`},
	{name: 'JPEG XL conversion', when: 'ahead', words: /jpeg xl|convert|reading picture/i, prepare: async page => { await settings(page); await page.evalFn(() => document.querySelector('#settings-overlay [data-action="open-jxl"]').click());
			await page.waitFor(`!!document.querySelector('.rapier-jxl-view input[type=file]')`, {timeout: 30000, label: 'JPEG XL page'});
			await page.eval(`(async () => { window.__photo = await ${makePhoto}; return true; })()`); },
		press: `(() => { const input = document.querySelector('.rapier-jxl-view input[type=file]'); const dt = new DataTransfer(); dt.items.add(window.__photo); input.files = dt.files; input.dispatchEvent(new Event('change', {bubbles: true})); })()`,
		done: `/1 of 1 converted/.test(document.body.textContent)`},
	{name: 'paste a large picture', words: /past|picture|image|embed|jpeg/i, prepare: async page => {
			await page.evalFn(() => { const host = document.getElementById('editor-blocks'); host.focus();
				const first = host.querySelector('p, h1, h2'); if (first) { const r = document.createRange(); r.selectNodeContents(first); r.collapse(false); getSelection().removeAllRanges(); getSelection().addRange(r); } });
			await page.eval(`(async () => { const dt = new DataTransfer(); dt.items.add(await ${photo(3000, 2000)}); document.activeElement.dispatchEvent(new ClipboardEvent('paste', {clipboardData: dt, bubbles: true, cancelable: true})); })()`);
			await page.waitFor(`[...document.querySelectorAll('button')].some(b => b.textContent.trim().toLowerCase() === 'embed' && b.getClientRects().length)`, {timeout: 20000, label: 'embed offered'}); },
		press: `(() => [...document.querySelectorAll('button')].find(b => b.textContent.trim().toLowerCase() === 'embed' && b.getClientRects().length).click())()`,
		done: `document.querySelectorAll('#editor-blocks img').length > window.__imgs && !document.querySelector('.rapier-progress')`,
		before: `window.__imgs = document.querySelectorAll('#editor-blocks img').length`},
];

export async function withPage(run) {
	assert.ok(existsSync(join(ROOT, 'rapier.html')), 'rapier.html must be built first');
	const {launch, openPage, serve} = await import('./witness.mjs');
	const {server, origin} = await serve(ROOT);
	const profile = `/tmp/every-wait-${process.pid}-${Date.now()}`;
	const browser = await launch(profile);
	try {
		const page = await openPage(browser, null, null);
		try {
			await page.send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 1, mobile: true});
			await page.send('Page.addScriptToEvaluateOnNewDocument', {source: '(' + hooks.toString() + ')(' + JSON.stringify(BIG) + ');'});
			const loaded = page.once('Page.loadEventFired', 60_000);
			await page.send('Page.navigate', {url: origin + '/rapier.html'});
			await loaded;
			await page.runtimeSettled();
			await page.waitFor(`window.RapierAgentBrowser?.status().ready === true`, {timeout: 20000, label: 'rapier booted'});
			await page.settle();
			return await run(page);
		} finally {
			await page.close().catch(() => {});
		}
	} finally {
		try { browser.proc.kill(); } catch {}
		server.close();
		await rm(profile, {recursive: true, force: true}).catch(() => {});
	}
}

export async function measure(wait) {
	return withPage(async page => {
		await wait.prepare?.(page);
		await page.settle();
		if (wait.before) await page.eval(wait.before);
		const press = wait.press.startsWith('(') ? wait.press : `document.querySelector(${JSON.stringify(wait.press)}).click()`;
		return page.eval(`new Promise(resolveWait => {
			const pressed = performance.now(); let shown = null, words = '', bar = 0;
			const look = () => {
				const now = performance.now() - pressed;
				const popup = [...document.querySelectorAll('.rapier-progress')].find(node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden');
				if (popup && shown === null) { const box = popup.getBoundingClientRect();
					if (Math.abs((box.top + box.bottom) / 2 - innerHeight / 2) < innerHeight * 0.2) { shown = now; words = popup.querySelector('.rapier-progress__label')?.textContent || '';
						bar = popup.querySelector('.rapier-progress__bar')?.getBoundingClientRect().height || 0; } }
				let over = false; try { over = !!(${wait.done}); } catch (_) {}
				if (over || now > 60000) { resolveWait({doneMs: over ? Math.round(now) : null, shownMs: shown === null ? null : Math.round(shown), words, bar}); return; }
				requestAnimationFrame(look);
			};
			Promise.resolve(${press}).catch(() => {});
			requestAnimationFrame(look);
		})`);
	});
}

if (process.env.RAPIER_WAIT_LIST === '1') {
	for (const wait of WAITS) {
		let row; try { row = await measure(wait); } catch (error) { row = {error: String(error.message || error).slice(0, 120)}; }
		console.log(JSON.stringify({wait: wait.name, ...row}));
	}
	process.exit(0);
}

const pressOf = wait => wait.press.startsWith('(') ? Object.assign(() => {}, {toString: () => '() => ' + wait.press}) : wait.press;
for (const wait of WAITS) {
	test(`${wait.name}: ${wait.when === 'quick' ? 'no popup shows inside the first second' : wait.when === 'ahead' ? 'the progress popup shows at once, the size being known to be large' : 'the progress popup shows after one second, within 1150 ms of the press'}`, {timeout: 180_000}, async () => {
		const seen = await withPage(async page => {
			await wait.prepare?.(page);
			await page.settle();
			if (wait.before) await page.eval(wait.before);
			return watchPress(page, pressOf(wait));
		});
		if (wait.when === 'quick') { assertNoEarlyPopup(seen, wait.name, assert); if (seen) assert.match(seen.words, wait.words); return; }
		assertWaitShown(seen, wait.name, assert, {ahead: wait.when === 'ahead'});
		assert.match(seen.words, wait.words, `${wait.name}: its words say what is happening ("${seen.words}")`);
	});
}

test('pressing the search icon shows no popup', {timeout: 180_000}, async () => {
	const seen = await withPage(async page => {
		await page.settle();
		return watchNoPopup(page, '#btn-find', 950);
	});
	assertNoPopup(seen, 'the search icon', assert);
});
