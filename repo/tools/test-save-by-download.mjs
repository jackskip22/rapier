import test from 'node:test';
import assert from 'node:assert/strict';
import {rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('Save by download clears the unsaved mark and the unsaved state, like a picker save', {timeout: 120_000}, async () => {
	assert.ok(existsSync(join(ROOT, 'rapier.html')), 'rapier.html must be built first');
	const {launch, openPage, serve} = await import('./witness.mjs');
	const {server, origin} = await serve(ROOT);
	const profile = `/tmp/save-by-download-test-${process.pid}-${Date.now()}`;
	const browser = await launch(profile);
	try {
		const page = await openPage(browser, null, null);
		try {
			await page.send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 1, mobile: true});
			await page.send('Page.addScriptToEvaluateOnNewDocument', {source: 'delete window.showSaveFilePicker; delete window.showOpenFilePicker;'});
			const loaded = page.once('Page.loadEventFired', 60_000);
			await page.send('Page.navigate', {url: origin + '/rapier.html'});
			await loaded;
			await page.runtimeSettled();
			await page.waitFor(`window.RapierAgentBrowser?.status().ready === true`, {timeout: 20000, label: 'rapier booted'});
			await page.waitFor(`!!document.querySelector('#editor-blocks .block-wrapper')`, {timeout: 20000, label: 'editor rendered'});
			const at = await page.evalFn(() => { const r = document.querySelector('#editor-blocks .block-wrapper').getBoundingClientRect(); return {x: r.x + 24, y: r.y + r.height / 2}; });
			await page.tap(at.x, at.y);
			await page.waitFor(`!!document.querySelector('.block-wrapper--editing')`, {timeout: 10000, label: 'edit mode'});
			await page.type('a short note ');
			await page.waitFor(`!document.getElementById('filename-dirty').hidden`, {timeout: 8000, label: 'dirty after typing'});
			await page.tap('#btn-overflow');
			await page.waitFor(`document.getElementById('settings-overlay')?.classList.contains('open') === true`, {timeout: 10000, label: 'menu open'});
			await page.settle();
			await page.evalFn(() => document.getElementById('settings-save-btn').click());
			await page.waitFor(`[...document.querySelectorAll('#toast-root > .toast')].some(t => /^Downloaded /.test(t.textContent))`, {timeout: 15000, label: 'Downloaded line'});
			await page.waitFor(`document.getElementById('filename-dirty').hidden === true`, {timeout: 5000, label: 'unsaved mark cleared'});
			const state = await page.evalFn(() => ({
				mark: document.getElementById('filename-dirty').hidden,
				title: document.title,
				snapshot: null,
			}));
			assert.equal(state.mark, true, 'the unsaved mark is gone after the download');
			assert.doesNotMatch(state.title, /\*/, 'the title carries no unsaved star');
			const saved = await page.eval(`window.RapierAgentBrowser.snapshot().then(s => ({dirty: s.dirty ?? s.unsaved ?? null, text: s.text}))`);
			assert.ok(saved.dirty !== true, 'the page no longer says there are unsaved changes');
			await page.tap('#btn-overflow').catch(() => {});
		} finally {
			await page.close().catch(() => {});
		}
	} finally {
		try { browser.proc.kill(); } catch {}
		server.close();
		await rm(profile, {recursive: true, force: true}).catch(() => {});
	}
});
