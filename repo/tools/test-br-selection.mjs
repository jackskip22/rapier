// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ensureSettingsClosed, neutralizeFilePickers, openFileViaInput, writeTempFile} from './witnesses/_share-lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function parseAlpha(color) {
	const s = String(color || '').trim();
	if (!s || s === 'transparent') return 0;
	const slash = /\/\s*([0-9.]+)\s*\)/.exec(s);
	if (slash) return Number(slash[1]);
	const rgba = /^rgba\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\s*\)$/.exec(s);
	if (rgba) return Number(rgba[1]);
	return 1;
}

async function measureParagraphSelection(page) {
	const layout = await page.evalFn(() => {
		const p = document.querySelector('#editor-blocks .block-wrapper--editing .block-edit p, #editor-blocks .md-render p');
		if (!p) return null;
		const brs = [...p.querySelectorAll('br')];
		const range = document.createRange();
		range.selectNodeContents(p);
		const sel = getSelection();
		sel.removeAllRanges();
		sel.addRange(range);
		const lines = [];
		const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
		let node;
		while ((node = walker.nextNode())) {
			if (!node.data.trim()) continue;
			const r = document.createRange();
			r.selectNodeContents(node);
			const box = r.getBoundingClientRect();
			lines.push({
				text: node.data.trim(),
				left: box.left,
				right: box.right,
				midY: (box.top + box.bottom) / 2,
			});
		}
		const pBox = p.getBoundingClientRect();
		return {
			dpr: window.devicePixelRatio || 1,
			pSelBg: getComputedStyle(p, '::selection').backgroundColor,
			brCount: brs.length,
			brSelBgs: brs.map(br => getComputedStyle(br, '::selection').backgroundColor),
			lines,
			bgX: Math.min(window.innerWidth - 12, Math.ceil(pBox.right) - 8),
		};
	});
	await page.settle();
	const {data} = await page.send('Page.captureScreenshot', {format: 'png'});
	const sampled = await page.evalFn(async (b64, info) => {
		const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
		const bmp = await createImageBitmap(new Blob([bin], {type: 'image/png'}));
		const canvas = new OffscreenCanvas(bmp.width, bmp.height);
		const ctx = canvas.getContext('2d');
		ctx.drawImage(bmp, 0, 0);
		const px = (cssX, cssY) => {
			const x = Math.max(0, Math.min(bmp.width - 1, Math.round(cssX * info.dpr)));
			const y = Math.max(0, Math.min(bmp.height - 1, Math.round(cssY * info.dpr)));
			return [...ctx.getImageData(x, y, 1, 1).data];
		};
		const dist = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
		return info.lines.map((line, idx) => {
			const bg = px(info.bgX, line.midY);
			const inside = px(line.left + 24, line.midY);
			const afterBreak = px(Math.ceil(line.right) + 3, line.midY);
			return {
				idx,
				text: line.text,
				bg,
				inside,
				afterBreak,
				insideDiff: dist(inside, bg),
				afterBreakDiff: dist(afterBreak, bg),
			};
		});
	}, data, layout);
	return {layout, sampled};
}

test('selection across two line breaks paints no stray block at either break in light and dark', {timeout: 120_000}, async () => {
	assert.ok(existsSync(join(ROOT, 'rapier.html')), 'rapier.html must be built first');
	const {launch, openPage, serve} = await import('./witness.mjs');
	const {server, origin} = await serve(ROOT);
	const profile = `/tmp/test-br-selection-${process.pid}-${Date.now()}`;
	const browser = await launch(profile);
	try {
		const page = await openPage(browser, null, null);
		try {
			const url = origin + '/rapier.html';
			const loaded = page.once('Page.loadEventFired', 60_000);
			await page.send('Page.navigate', {url});
			await loaded;
			await page.runtimeSettled();
			await neutralizeFilePickers(page, url);
			await page.waitFor(`window.RapierAgentBrowser?.status().ready === true`, {timeout: 20_000, label: 'rapier booted'});

			const md = 'First line before a break  \nSecond line between two breaks  \nThird line after the second break\n';
			await openFileViaInput(page, writeTempFile('br-selection.md', md));
			await ensureSettingsClosed(page);
			await page.waitFor(`document.getElementById('editor-blocks')?.textContent.includes('First line before a break')`, {timeout: 10_000, label: 'document loaded'});
			await page.send('Emulation.setDeviceMetricsOverride', {width: 800, height: 480, deviceScaleFactor: 2, mobile: false});
			await page.settle();

			for (const theme of ['light', 'dark']) {
				await page.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: theme}]});
				await page.evalFn(t => {
					document.querySelector(`#switch-theme [data-val="${t}"]`)?.click();
				}, theme);
				await page.settle();

				const rest = await measureParagraphSelection(page);
				assert.equal(rest.layout.brCount, 2, `${theme} (at rest): paragraph has two <br> line breaks`);
				assert.ok(parseAlpha(rest.layout.pSelBg) > 0, `${theme} (at rest): text selection keeps accent highlight`);
				for (let i = 0; i < rest.layout.brSelBgs.length; i++) {
					assert.equal(parseAlpha(rest.layout.brSelBgs[i]), 0, `${theme} (at rest): br[${i}]::selection background must be transparent, got ${rest.layout.brSelBgs[i]}`);
				}
				for (const row of rest.sampled) {
					assert.ok(row.insideDiff >= 15, `${theme} (at rest) line ${row.idx + 1}: words are visibly selected (diff=${row.insideDiff})`);
				}
				for (const i of [0, 1]) {
					assert.equal(rest.sampled[i].afterBreakDiff, 0, `${theme} (at rest) break ${i + 1}: stray selection block painted past line end (${JSON.stringify(rest.sampled[i])})`);
				}

				const pt = await page.evalFn(() => {
					getSelection().removeAllRanges();
					const p = document.querySelector('#editor-blocks .block-wrapper p');
					const r = p.getBoundingClientRect();
					return {x: r.left + 24, y: r.top + 10};
				});
				await page.tap(pt.x, pt.y);
				await page.waitFor(`!!document.querySelector('#editor-blocks .block-wrapper--editing .block-edit')`, {timeout: 10_000, label: 'editing block open'});
				await page.settle();

				const editing = await measureParagraphSelection(page);
				assert.equal(editing.layout.brCount, 2, `${theme} (editing): paragraph has two <br> line breaks`);
				for (let i = 0; i < editing.layout.brSelBgs.length; i++) {
					assert.equal(parseAlpha(editing.layout.brSelBgs[i]), 0, `${theme} (editing): br[${i}]::selection background must be transparent, got ${editing.layout.brSelBgs[i]}`);
				}
				for (const i of [0, 1]) {
					assert.equal(editing.sampled[i].afterBreakDiff, 0, `${theme} (editing) break ${i + 1}: stray selection block painted past line end (${JSON.stringify(editing.sampled[i])})`);
				}

				await page.evalFn(() => document.activeElement?.blur?.());
				await page.settle();
			}
		} finally {
			await page.close();
		}
	} finally {
		browser.proc.kill('SIGKILL');
		server.close();
		await rm(profile, {recursive: true, force: true}).catch(() => {});
	}
});
