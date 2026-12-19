const WAIT_MS = 1000, SHOW_MS = 1150;
import test from 'node:test';
import assert from 'node:assert/strict';
import {rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {assertNoEarlyPopup, assertWaitShown, watchPress} from './wait-popup-check.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const slowFiles = (slowMs, openText) => {
	let bytes = '';
	const handle = {kind: 'file', name: 'notes.md', isSameEntry: async other => other === handle,
		getFile: async () => new File([openText ?? bytes], 'notes.md', {type: 'text/markdown', lastModified: 1}),
		createWritable: async () => { let next = ''; return {write: async data => { next += typeof data === 'string' ? data : await new Blob([data?.data ?? data]).text(); },
			close: async () => { await new Promise(done => setTimeout(done, slowMs)); bytes = next; }, abort: async () => {}}; },
		queryPermission: async () => 'granted', requestPermission: async () => 'granted'};
	window.showSaveFilePicker = async () => handle;
	window.showOpenFilePicker = async () => [handle];
};

async function withPage(run, setup = '', {width = 390, dark = false} = {}) {
	assert.ok(existsSync(join(ROOT, 'rapier.html')), 'rapier.html must be built first');
	const {launch, openPage, serve} = await import('./witness.mjs');
	const {server, origin} = await serve(ROOT);
	const profile = `/tmp/waits-progress-test-${process.pid}-${Date.now()}`;
	const browser = await launch(profile);
	try {
		const page = await openPage(browser, null, null);
		try {
			await page.send('Emulation.setDeviceMetricsOverride', width > 600 ? {width, height: 800, deviceScaleFactor: 1, mobile: false} : {width, height: 844, deviceScaleFactor: 1, mobile: true});
			await page.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: dark ? 'dark' : 'light'}]});
			if (setup) await page.send('Page.addScriptToEvaluateOnNewDocument', {source: setup});
			const loaded = page.once('Page.loadEventFired', 60_000);
			await page.send('Page.navigate', {url: origin + '/rapier.html'});
			await loaded;
			await page.runtimeSettled();
			await page.waitFor(`window.RapierAgentBrowser?.status().ready === true`, {timeout: 20000, label: 'rapier booted'});
			await run(page);
		} finally {
			await page.close().catch(() => {});
		}
	} finally {
		try { browser.proc.kill(); } catch {}
		server.close();
		await rm(profile, {recursive: true, force: true}).catch(() => {});
	}
}

const openSettings = async page => {
	await page.evalFn(() => document.getElementById('btn-overflow')?.click());
	await page.waitFor(`document.getElementById('settings-overlay')?.classList.contains('open') === true`, {timeout: 10000, label: 'settings open'});
	await page.settle();
};

for (const look of [{name: 'light, 390', width: 390, dark: false}, {name: 'dark, 1280', width: 1280, dark: true}]) {
	test(`saving to a file that takes time shows the progress popup after one second (${look.name})`, {timeout: 120_000}, async () => {
		await withPage(async page => {
			await openSettings(page);
			assertWaitShown(await watchPress(page, '#settings-save-btn'), 'Save', assert);
		}, '(' + slowFiles.toString() + ')(2500);', look);
	});

	test(`opening a large document, its size known to be large, shows the progress popup at once (${look.name})`, {timeout: 120_000}, async () => {
		const big = '# Big\n\n' + Array.from({length: 40000}, (_, i) => `Line ${i} of a long document with **bold** words and a [link](https://example.com/${i}).`).join('\n\n') + '\n';
		await withPage(async page => {
			await openSettings(page);
			assertWaitShown(await watchPress(page, '#settings-overlay [data-action="open-document"]'), 'Open', assert, {ahead: true});
		}, '(' + slowFiles.toString() + ')(0, ' + JSON.stringify(big) + ');', look);
	});

	test(`a part downloading on the web (Draw) shows no popup inside the first second (${look.name})`, {timeout: 120_000}, async () => {
		await withPage(async page => {
			await openSettings(page);
			assertNoEarlyPopup(await watchPress(page, '#settings-overlay [data-action="open-draw"]'), 'Draw part', assert);
		}, '', look);
	});

	test(`exporting Word shows no popup inside the first second (${look.name})`, {timeout: 120_000}, async () => {
		await withPage(async page => {
			await openSettings(page);
			await page.evalFn(() => document.getElementById('settings-export-btn')?.click());
			await page.waitFor(`document.getElementById('export-overlay')?.classList.contains('open') === true`, {timeout: 10000, label: 'export open'});
			await page.settle();
			assertNoEarlyPopup(await watchPress(page, '#export-overlay .export-choice[data-value="docx"]'), 'Export Word', assert);
		}, '(' + slowFiles.toString() + ')(0);', look);
	});
}
