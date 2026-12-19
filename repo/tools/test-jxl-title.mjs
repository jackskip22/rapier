// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('the converter page is titled JPEG XL Converter', {timeout: 120_000}, async () => {
	assert.ok(existsSync(join(ROOT, 'rapier.html')), 'rapier.html must be built first');
	const {launch, openPage, serve} = await import('./witness.mjs');
	const {server, origin} = await serve(ROOT);
	const profile = `/tmp/jxl-title-test-${process.pid}-${Date.now()}`;
	const browser = await launch(profile);
	try {
		const page = await openPage(browser, null, null);
		try {
			const loaded = page.once('Page.loadEventFired', 60_000);
			await page.send('Page.navigate', {url: origin + '/rapier.html#v/jxl'});
			await loaded;
			await page.runtimeSettled();
			await page.waitFor(`typeof _rapierJxlPart === 'object' && _rapierJxlPart.state?.open === true`, {timeout: 30000, label: 'the converter view open'});
			await page.settle();
			assert.equal(await page.evalFn(() => document.title), 'JPEG XL Converter');
			await page.evalFn(() => _rapierJxlPart.close());
			assert.notEqual(await page.evalFn(() => document.title), 'JPEG XL Converter', 'closing the converter gives the page its own title back');
		} finally { await page.close().catch(() => {}); }
	} finally {
		try { browser.proc.kill(); } catch {}
		server.close();
		await rm(profile, {recursive: true, force: true}).catch(() => {});
	}
});

import {readFileSync} from 'node:fs';
test('a Store app names its page: Watercolor and JPEG XL Converter', () => {
	const source = readFileSync(join(ROOT, 'editor/engine.js'), 'utf8');
	const at = source.indexOf('document.title = sheet ?');
	assert.ok(at > 0, 'the document title routine is in engine.js');
	const rule = source.slice(at, source.indexOf(';', source.indexOf("_rapierUiFilenameParts().name", at)));
	const watercolor = rule.indexOf("environment?.app === 'watercolor'"), converter = rule.indexOf("environment?.app === 'converter'"), welcome = rule.indexOf('head.title');
	assert.ok(watercolor > 0 && rule.includes("? 'Watercolor'"), "the Watercolor app is titled 'Watercolor'");
	assert.ok(converter > 0 && rule.includes("? 'JPEG XL Converter'"), "the converter app is titled 'JPEG XL Converter'");
	assert.ok(watercolor < welcome && converter < welcome, "both come before the page's own home title");
});
