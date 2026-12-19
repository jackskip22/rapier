import test from 'node:test';
import assert from 'node:assert/strict';
import {rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = ms => new Promise(done => setTimeout(done, ms));

async function boot(page, origin) {
	const loaded = page.once('Page.loadEventFired', 60_000);
	await page.send('Page.navigate', {url: origin + '/rapier.html'});
	await loaded;
	await page.runtimeSettled();
	await page.waitFor(`window.RapierAgentBrowser?.status().ready === true`, {timeout: 15000, label: 'rapier booted'});
	await page.evalFn(() => document.getElementById('btn-overflow')?.click());
	await page.waitFor(`document.getElementById('settings-overlay')?.classList.contains('open') === true`, {timeout: 10000, label: 'settings open'});
	await page.settle();
	await page.evalFn(() => document.getElementById('settings-text-size-title')?.scrollIntoView({block: 'center'}));
	await page.settle();
}

const state = page => page.evalFn(() => ({
	on: document.documentElement.hasAttribute('data-arian-mode'),
	compare: getComputedStyle(document.getElementById('settings-compare-btn')).textTransform,
	doc: getComputedStyle(document.getElementById('document-main')).textTransform,
	stored: localStorage.getItem('rapier:preference:arian-mode'),
}));

test('Arian Mode: seven taps on the Text size title within three seconds, lowercase UI, document unchanged, remembered', {timeout: 120_000}, async () => {
	assert.ok(existsSync(join(ROOT, 'rapier.html')), 'rapier.html must be built first');
	const {launch, openPage, serve} = await import('./witness.mjs');
	const {server, origin} = await serve(ROOT);
	const profile = `/tmp/arian-mode-test-${process.pid}-${Date.now()}`;
	const browser = await launch(profile);
	try {
		const page = await openPage(browser, null, null);
		try {
			await page.send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 1, mobile: true});
			await boot(page, origin);
			const taps = async n => { for (let i = 0; i < n; i++) await page.tap('#settings-text-size-title'); };

			const before = await state(page);
			await taps(6);
			assert.equal((await state(page)).on, false, 'six taps do nothing');
			await sleep(3200);
			await taps(1);
			assert.equal((await state(page)).on, false, 'taps spread over more than three seconds do nothing');

			await taps(7);
			const on = await state(page);
			assert.equal(on.on, true, 'seven taps within three seconds turn Arian Mode on');
			assert.equal(on.compare, 'lowercase', 'the UI is lowercase');
			assert.equal(on.doc, 'none', 'the document keeps its own letters');
			assert.match(String(on.stored), /true/, 'the choice is remembered');

			await boot(page, origin);
			assert.equal((await state(page)).on, true, 'still on after a reload');

			await taps(7);
			const off = await state(page);
			assert.equal(off.on, false, 'seven more taps turn it off');
			assert.equal(off.compare, before.compare, 'the UI has its own letters again');
		} finally {
			await page.close().catch(() => {});
		}
	} finally {
		try { browser.proc.kill(); } catch {}
		server.close();
		await rm(profile, {recursive: true, force: true}).catch(() => {});
	}
});
