import test from 'node:test';
import assert from 'node:assert/strict';
import {rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = ms => new Promise(done => setTimeout(done, ms));

test('a touch tap leaves no hint behind, hover and keyboard focus show it', {timeout: 120_000}, async () => {
	assert.ok(existsSync(join(ROOT, 'rapier.html')), 'rapier.html must be built first');
	const {launch, openPage, serve} = await import('./witness.mjs');
	const {server, origin} = await serve(ROOT);
	const profile = `/tmp/tip-after-tap-test-${process.pid}-${Date.now()}`;
	const browser = await launch(profile);
	try {
		const page = await openPage(browser, null, null);
		try {
			await page.send('Emulation.setDeviceMetricsOverride', {width: 1000, height: 800, deviceScaleFactor: 1, mobile: false});
			const loaded = page.once('Page.loadEventFired', 60_000);
			await page.send('Page.navigate', {url: origin + '/rapier.html'});
			await loaded;
			await page.runtimeSettled();
			await page.waitFor(`window.RapierAgentBrowser?.status().ready === true`, {timeout: 20000, label: 'rapier booted'});
			await page.send('Emulation.setTouchEmulationEnabled', {enabled: false});
			await page.send('Emulation.setEmulatedMedia', {features: [{name: 'hover', value: 'hover'}, {name: 'any-hover', value: 'hover'}, {name: 'pointer', value: 'fine'}, {name: 'any-pointer', value: 'fine'}]});
			await page.waitFor(`document.getElementById('btn-find')?.dataset.tip`, {timeout: 20000, label: 'tip set'});
			const hushed = () => page.eval(`document.getElementById('btn-find').hasAttribute('data-tip-hush')`);
			const where = await page.evalFn(() => { const r = document.getElementById('btn-find').getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 2}; });
			assert.equal(await hushed(), false, 'a hint is on before any tap');
			await page.tap(where.x, where.y);
			await sleep(300);
			assert.equal(await hushed(), true, 'after a touch tap the control hushes its hint');
			const rule = await page.eval(`[...document.styleSheets].flatMap(s => { try { return [...s.cssRules]; } catch (_) { return []; } }).map(r => r.cssText).join('\\n')`);
			assert.match(rule, /\[data-tip-hush\]:not\(:focus-visible\)::after/, 'the stylesheet hides a hushed hint unless focused by keyboard');
			await page.evalFn(() => document.body.dispatchEvent(new PointerEvent('pointermove', {pointerType: 'mouse', bubbles: true})));
			await sleep(300);
			assert.equal(await hushed(), false, 'a mouse moving over the page brings hover hints back');
		} finally {
			await page.close().catch(() => {});
		}
	} finally {
		try { browser.proc.kill(); } catch {}
		server.close();
		await rm(profile, {recursive: true, force: true}).catch(() => {});
	}
});
