import test from 'node:test';
import assert from 'node:assert/strict';
import {rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {assertSolidBox, lookAt} from './wait-popup-check.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = ms => new Promise(done => setTimeout(done, ms));
const READ_ONLY_LINE = 'Rapier is open from another app and can\'t auto-save the original file. Use SAVE AS to make a file that saves itself, or open Rapier directly first';

async function withPage(run, setup = null) {
	assert.ok(existsSync(join(ROOT, 'rapier.html')), 'rapier.html must be built first');
	const {launch, openPage, serve} = await import('./witness.mjs');
	const {server, origin} = await serve(ROOT);
	const profile = `/tmp/save-answers-test-${process.pid}-${Date.now()}`;
	const browser = await launch(profile);
	try {
		const page = await openPage(browser, null, null);
		try {
			await page.send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 1, mobile: true});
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

test('Save answers at once on every press, then reads saved with a tick in the accent for 2.5 s, already saved included', {timeout: 120_000}, async () => {
	await withPage(async page => {
		await page.evalFn(() => document.getElementById('btn-overflow')?.click());
		await page.waitFor(`document.getElementById('settings-overlay')?.classList.contains('open') === true`, {timeout: 10000, label: 'settings open'});
		await page.settle();
		await page.evalFn(() => {
			let bytes = '';
			const handle = {kind: 'file', name: 'notes.md', isSameEntry: async other => other === handle,
				getFile: async () => new File([bytes], 'notes.md', {type: 'text/markdown', lastModified: 1}),
				createWritable: async () => { let next = ''; return {write: async data => { next += typeof data === 'string' ? data : await new Blob([data?.data ?? data]).text(); },
					close: async () => { bytes = next; }, abort: async () => {}}; },
				queryPermission: async () => 'granted', requestPermission: async () => 'granted'};
			window.showSaveFilePicker = async () => handle;
		});
		const look = () => page.evalFn(() => {
			const button = document.getElementById('settings-save-btn'), done = button.querySelector('.settings-save-done');
			const style = getComputedStyle(button);
			return {pressed: button.dataset.savePressed === 'true', background: style.backgroundColor,
				doneShown: !!done && getComputedStyle(done).visibility === 'visible', doneText: done?.textContent.trim() || '',
				doneColor: done ? getComputedStyle(done).color : '', tick: !!done?.querySelector('svg'),
				accent: getComputedStyle(document.documentElement).getPropertyValue('--color-accent').trim()};
		});
		const idle = await look();
		for (const round of [1, 2]) {
			await page.evalFn(() => document.getElementById('settings-save-btn').click());
			await sleep(120);
			const now = await look();
			assert.equal(now.pressed, true, `press ${round}: the button answers at once`);
			assert.notEqual(now.background, idle.background, `press ${round}: the press is a very noticeable change`);
			await sleep(700);
			const saved = await look();
			assert.equal(saved.pressed, false, `press ${round}: the press ends when the save answers`);
			assert.equal(saved.doneShown, true, `press ${round}: it reads saved once the file holds the document`);
			assert.equal(saved.doneText.toLowerCase(), 'saved');
			assert.ok(saved.tick, 'with a tick next to it');
			const accent = await page.evalFn(() => { const probe = document.createElement('span'); probe.style.color = 'var(--color-accent)';
				document.body.append(probe); const color = getComputedStyle(probe).color; probe.remove(); return color; });
			assert.equal(saved.doneColor, accent, 'in the accent color');
			const lines = await page.evalFn(() => [...document.querySelectorAll('#toast-root > .toast')].map(t => t.textContent));
			const said = round === 1 ? /^Saved notes\.md/ : /^Already saved\./;
			assert.ok(lines.some(line => said.test(line)), `press ${round}: the line says ${said} besides the button: ${JSON.stringify(lines)}`);
			await sleep(1700);
			assert.equal((await look()).doneShown, true, `press ${round}: still saved 2.4 s after the press`);
			await sleep(1000);
			assert.equal((await look()).doneShown, false, `press ${round}: back to save after 2.5 s`);
		}
	});
});

test('a file another app handed over that Rapier cannot write shows his line in the middle of the screen as it opens', {timeout: 120_000}, async () => {
	const text = '# Shared\n\nOpened from another app.\n';
	const frames = [
		JSON.stringify({type: 'begin', id: 1, deliveryGeneration: 1, generation: 'shared-intake', name: 'shared.md', purpose: 'external', transient: true, binary: false}),
		JSON.stringify({v: 1, op: 'intake.chunk', requestId: '1', generation: 'shared-intake', meta: {sequence: 0}, bytes: Buffer.from(text).toString('base64')}),
		JSON.stringify({type: 'end', id: 1, deliveryGeneration: 1}),
	];
	const host = frames => {
		globalThis.RapierHost = {postMessage(raw) {
			const request = JSON.parse(raw);
			const state = request.operation === 'platform.state';
			const accepted = state || request.operation === 'page.ready' || request.operation === 'intake.clear';
			this.onmessage({data: JSON.stringify({type: 'response', id: request.id, ok: accepted,
				result: state ? {platformId: 'native', capabilities: {}, pendingIntake: true} : {},
				...(!accepted ? {error: 'unhandled fixture operation: ' + request.operation} : {})})});
		}};
		globalThis.RapierIntake = {postMessage(raw) {
			if (JSON.parse(raw).type !== 'ready') return;
			for (const data of frames) this.onmessage({data});
		}};
	};
	await withPage(async page => {
		for (let i = 0; i < 100 && (await page.eval('window.RapierAgentBrowser.snapshot().then(s => s.filename)')) !== 'shared.md'; i++) await sleep(200);
		await page.waitFor(`[...document.querySelectorAll('#toast-root > .toast')].some(t => t.textContent.includes('Rapier is open from another app'))`,
			{timeout: 5000, label: 'his line as the file opens'});
		const shown = await page.evalFn(() => {
			const root = document.getElementById('toast-root');
			const toast = [...root.querySelectorAll(':scope > .toast')].find(t => t.textContent.includes('Rapier is open from another app'));
			const box = toast.getBoundingClientRect();
			const style = getComputedStyle(toast);
			return {line: toast.querySelector('.toast__msg').textContent, centered: root.hasAttribute('data-rapier-centered'),
				box: {background: style.backgroundColor, border: parseFloat(style.borderTopWidth), shadow: style.boxShadow},
				close: !!toast.querySelector('.toast__close'),
				middle: (box.top + box.bottom) / 2, height: innerHeight};
		});
		assert.equal(shown.line, READ_ONLY_LINE, 'his words exactly');
		assert.equal(shown.centered, true, 'in the middle of the screen');
		assert.ok(shown.close, 'its x stays');
		assert.doesNotMatch(shown.box.background, /rgba\(.*, 0\.[0-9]+\)$/, 'its own box, not the page showing through');
		assert.ok(shown.box.border >= 1 && shown.box.shadow !== 'none', 'edged and lifted off the page');
		assert.ok(Math.abs(shown.middle - shown.height / 2) < shown.height * 0.15, `the line stands mid-screen (${shown.middle} of ${shown.height})`);
		assertSolidBox(await lookAt(page, () => [...document.querySelectorAll('#toast-root > .toast')].find(t => t.textContent.includes('Rapier is open from another app'))),
			'his read-only line', assert, {outline: true});
	}, '(' + host.toString() + ')(' + JSON.stringify(frames) + ');');
});
