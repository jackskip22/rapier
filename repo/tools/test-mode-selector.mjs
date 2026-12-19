// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

async function openSettings(page) {
	if (!await page.evalFn(() => document.getElementById('settings-overlay')?.classList.contains('open') === true)) {
		await page.evalFn(() => document.getElementById('btn-overflow')?.click());
		await page.waitFor(`document.getElementById('settings-overlay')?.classList.contains('open') === true`, {timeout: 10000, label: 'settings open'});
		await page.settle();
	}
}

test('settings panel five-part mode switch: order, gaps, no home mode, keyboard, all hosts, opens where you left it', {timeout: 150_000}, async () => {
	assert.ok(existsSync(join(ROOT, 'rapier.html')), 'rapier.html must be built first');
	assert.ok(existsSync(join(ROOT, 'parts')), 'parts/ must be built first');
	const {launch, openPage, serve} = await import('./witness.mjs');
	const {server, origin} = await serve(ROOT);
	const profile = `/tmp/mode-selector-test-${process.pid}-${Date.now()}`;
	const browser = await launch(profile);
	try {
		const page = await openPage(browser, null, null);
		try {
			await page.send('Emulation.setDeviceMetricsOverride', {width: 390, height: 1010, deviceScaleFactor: 2, mobile: true});
			const loaded = page.once('Page.loadEventFired', 60_000);
			await page.send('Page.navigate', {url: origin + '/rapier.html'});
			await loaded;
			await page.runtimeSettled();
			await page.waitFor(`window.RapierAgentBrowser?.status().ready === true`, {timeout: 15000, label: 'rapier booted'});

			await openSettings(page);

			const initial = await page.evalFn(() => {
				const compare = document.getElementById('settings-compare-btn');
				const theme = document.getElementById('switch-theme');
				const row = document.getElementById('settings-mode-row');
				const sw = row?.querySelector('.mode-switch');
				const syncSection = document.getElementById('settings-notes-section');
				const titles = [...document.querySelectorAll('#settings-panel .settings-section__title')].map(el => el.textContent.trim().toLowerCase());
				const btns = [...(sw?.querySelectorAll('.mode-switch__btn') || [])];
				const compareRect = compare?.getBoundingClientRect();
				const themeRect = theme?.getBoundingClientRect();
				const swRect = sw?.getBoundingClientRect();
				const syncRect = syncSection?.getBoundingClientRect();
				const syncButtons = [...(syncSection?.querySelectorAll(':scope > button') || [])].map(b => b.id);
				const swStyle = sw ? getComputedStyle(sw) : null;
				const themeStyle = theme ? getComputedStyle(theme) : null;
				const activeStyle = btns[0] ? getComputedStyle(btns[0]) : null;
				return {
					noDropdownDom: !document.getElementById('settings-mode-btn') && !document.getElementById('settings-mode-menu') &&
						!document.getElementById('settings-mode-picker') && !document.getElementById('settings-mode-label') &&
						!document.getElementById('settings-mode-home') && !document.querySelector('.rapier-mode-scrim-host'),
					noDropdownGlobals: typeof globalThis._rapierModeMenuOpen === 'undefined' &&
						typeof globalThis._rapierModeMenuSetOpen === 'undefined' &&
						typeof globalThis._rapierModeMenuCloseAll === 'undefined' &&
						typeof globalThis._rapierModeMenuCloseActive === 'undefined' &&
						typeof globalThis._rapierModeMenuItems === 'undefined',
					noOldSections: !document.getElementById('settings-door-row') && !document.getElementById('notes-open-btn') &&
						!document.getElementById('settings-start-section') && !document.getElementById('switch-start-in'),
					titles,
					orderOk: !!(compare && theme && row && syncSection &&
						(compare.compareDocumentPosition(theme) & Node.DOCUMENT_POSITION_FOLLOWING) &&
						(theme.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING) &&
						(row.compareDocumentPosition(syncSection) & Node.DOCUMENT_POSITION_FOLLOWING)),
					syncButtons,
					gapCompareToTheme: themeRect && compareRect ? Math.round(themeRect.top - compareRect.bottom) : null,
					gapThemeToSwitch: swRect && themeRect ? Math.round(swRect.top - themeRect.bottom) : null,
					gapSwitchToSync: syncRect && swRect ? Math.round(syncRect.top - swRect.bottom) : null,
					fullWidthLeftDelta: swRect && compareRect ? Math.abs(swRect.left - compareRect.left) : null,
					fullWidthRightDelta: swRect && compareRect ? Math.abs(swRect.right - compareRect.right) : null,
					swRole: sw?.getAttribute('role'),
					swLabel: sw?.getAttribute('aria-label'),
					swBgMatchesTheme: swStyle && themeStyle ? swStyle.backgroundColor === themeStyle.backgroundColor : false,
					swPadding: swStyle?.padding,
					swGap: swStyle?.gap,
					activeBg: activeStyle?.backgroundColor,
					activeColor: activeStyle?.color,
					parts: btns.map(b => {
						const r = b.getBoundingClientRect();
						const svgR = b.querySelector('svg')?.getBoundingClientRect();
						const spanR = b.querySelector('span')?.getBoundingClientRect();
						return {
							id: b.id,
							mode: b.dataset.mode,
							action: b.dataset.action,
							text: b.querySelector('span')?.textContent?.trim(),
							role: b.getAttribute('role'),
							checked: b.getAttribute('aria-checked'),
							active: b.hasAttribute('data-active'),
							tabIndex: b.tabIndex,
							ariaLabel: b.getAttribute('aria-label'),
							width: Math.round(r.width),
							height: Math.round(r.height),
							iconAboveText: !!(svgR && spanR && svgR.bottom <= spanR.top + 1),
						};
					}),
					noHome: !document.querySelector('.mode-homes, .mode-homes__slot') && typeof globalThis._rapierSetHomeMode === 'undefined' &&
						![...document.querySelectorAll('.settings-mode-row svg path')].some(p => /M3 9l9-7 9 7/.test(p.getAttribute('d') || '')),
				};
			});

			assert.equal(initial.noDropdownDom, true, 'no dropdown markup or scrim host remains');
			assert.equal(initial.noDropdownGlobals, true, 'no _rapierModeMenu* globals remain');
			assert.equal(initial.noOldSections, true, 'old door, notes OPEN, and start-in sections stay removed');
			assert.equal(initial.titles.includes('mode'), false, 'no mode title anywhere');
			assert.equal(initial.titles.includes('theme'), false, 'no theme title anywhere');
			assert.equal(initial.titles.includes('notes'), false, 'no notes title anywhere');
			assert.equal(initial.titles.includes('start in'), false, 'no start in title anywhere');
			assert.equal(initial.orderOk, true, 'order: COMPARE -> theme switcher -> mode switch -> Sync buttons');
			assert.deepEqual(initial.syncButtons, ['notes-sync-apple-btn', 'notes-sync-microsoft-btn', 'notes-sync-btn', 'notes-sync-other-btn'],
				'Sync buttons order: Apple, Microsoft, Cloudflare, other sync options');
			assert.ok(Math.abs(initial.gapCompareToTheme - 48) <= 2, `COMPARE to theme switcher is 48px (got ${initial.gapCompareToTheme}px)`);
			assert.ok(Math.abs(initial.gapThemeToSwitch - 48) <= 2, `theme switcher to mode switch is 48px (got ${initial.gapThemeToSwitch}px)`);
			assert.ok(Math.abs(initial.gapSwitchToSync - 48) <= 2, `mode switch to first Sync box is 48px (got ${initial.gapSwitchToSync}px)`);
			assert.equal(initial.noHome, true, 'no house, no home row and no home setter: the home mode is gone');
			assert.ok(initial.fullWidthLeftDelta <= 1 && initial.fullWidthRightDelta <= 1, 'mode switch runs full width matching COMPARE');
			assert.equal(initial.swRole, 'radiogroup');
			assert.equal(initial.swLabel, 'mode');
			assert.equal(initial.swBgMatchesTheme, true, 'mode switch uses theme-switcher surface-2 ground');
			assert.equal(initial.swPadding, '5px');
			assert.equal(initial.swGap, '5px');
			assert.notEqual(initial.activeBg, 'rgba(0, 0, 0, 0)', 'active part is filled with text color');
			assert.notEqual(initial.activeBg, initial.activeColor, 'active part contrasts text on fill');
			assert.deepEqual(initial.parts.map(p => [p.id, p.mode, p.action, p.text]), [
				['settings-docs-btn', 'docs', 'open-docs', 'docs'],
				['settings-notes-btn', 'notes', 'notes-open', 'notes'],
				['settings-draw-btn', 'draw', 'open-draw', 'draw'],
				['settings-sign-btn', 'sign', 'open-sign', 'sign'],
				['settings-jxl-btn', 'jxl', 'open-jxl', 'JPEG XL'],
			]);
			assert.deepEqual(initial.parts.map(p => p.checked), ['true', 'false', 'false', 'false', 'false']);
			assert.deepEqual(initial.parts.map(p => p.active), [true, false, false, false, false]);
			assert.deepEqual(initial.parts.map(p => p.tabIndex), [0, -1, -1, -1, -1]);
			assert.deepEqual(initial.parts.map(p => p.ariaLabel), [null, null, null, null, null], 'no part announces home');
			const widths = initial.parts.map(p => p.width);
			assert.ok(Math.max(...widths) - Math.min(...widths) <= 2, `five parts have equal widths (${widths.join(', ')})`);
			for (const p of initial.parts) {
				assert.equal(p.role, 'radio');
				assert.equal(p.height, 64, `${p.mode} part height is 64px`);
				assert.equal(p.iconAboveText, true, `${p.mode} icon sits above its word`);
			}

			await page.send('Accessibility.enable');
			const docNode = await page.send('DOM.getDocument', {depth: 0});
			const swNode = await page.send('DOM.querySelector', {nodeId: docNode.root.nodeId, selector: '#settings-mode-row .mode-switch'});
			const swAx = await page.send('Accessibility.getPartialAXTree', {nodeId: swNode.nodeId, fetchRelatives: false});
			const groupAx = swAx.nodes.find(n => n.role?.value === 'radiogroup');
			assert.ok(groupAx, 'mode switch exposes radiogroup role in Chrome AX tree');
			assert.equal(String(groupAx.name?.value || '').toLowerCase(), 'mode');
			const docsNode = await page.send('DOM.querySelector', {nodeId: docNode.root.nodeId, selector: '#settings-docs-btn'});
			const docsAx = await page.send('Accessibility.getPartialAXTree', {nodeId: docsNode.nodeId, fetchRelatives: false});
			const docsRadio = docsAx.nodes.find(n => n.role?.value === 'radio');
			assert.ok(docsRadio, 'docs part exposes radio role');
			assert.equal(String(docsRadio.name?.value || '').toLowerCase(), 'docs', 'docs part is named docs, nothing about home');

			await page.evalFn(() => document.getElementById('settings-draw-btn').dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true})));
			await page.settle();
			const afterHold = await page.evalFn(() => ({
				settingsOpen: document.getElementById('settings-overlay').classList.contains('open'),
				notesOpen: document.body.classList.contains('rapier-notes-open'),
				drawOpen: document.body.classList.contains('rapier-draw-open'),
				currentMode: _rapierCurrentMode(),
				lastMode: RapierPreferences.read('lastMode'),
				labels: [...document.querySelectorAll('#settings-mode-row .mode-switch__btn')].map(b => b.getAttribute('aria-label')),
			}));
			assert.deepEqual(afterHold, {settingsOpen: true, notesOpen: false, drawOpen: false, currentMode: 'docs', lastMode: 'editor',
				labels: [null, null, null, null, null]}, 'a long press does nothing');

			await page.evalFn(() => document.getElementById('settings-docs-btn').focus());
			await page.key('ArrowRight');
			assert.equal(await page.evalFn(() => document.activeElement?.dataset.mode), 'notes');
			await page.key('End', {keyCode: 35});
			assert.equal(await page.evalFn(() => document.activeElement?.dataset.mode), 'jxl');
			await page.key('Home', {keyCode: 36});
			assert.equal(await page.evalFn(() => document.activeElement?.dataset.mode), 'docs');
			await page.key('ArrowLeft');
			assert.equal(await page.evalFn(() => document.activeElement?.dataset.mode), 'jxl');
			await page.key('ArrowLeft');
			assert.equal(await page.evalFn(() => document.activeElement?.dataset.mode), 'sign');

			await page.key(' ', {code: 'Space', keyCode: 32, text: ' '});
			await page.waitFor(`!!document.querySelector('.rapier-signature-view:not([hidden])')`, {timeout: 20000, label: 'Sign opened via Space'});
			const signTopBar = await page.evalFn(() => {
				const head = document.querySelector('.rapier-signature-head');
				const row = head?.querySelector('.settings-mode-row');
				const sw = row?.querySelector('.mode-switch');
				const theme = head?.querySelector('.rapier-signature-theme');
				const active = sw?.querySelector('.mode-switch__btn[data-active]');
				const rowRect = row?.getBoundingClientRect();
				const themeRect = theme?.getBoundingClientRect();
				return {
					activeMode: active?.dataset.mode,
					hasTheme: !!theme && theme.querySelectorAll(':scope > .theme-switcher__btn').length === 3,
					ownRowOnPhone: !!(rowRect && themeRect && themeRect.top >= rowRect.bottom - 1),
					partCount: sw?.querySelectorAll('.mode-switch__btn').length,
				};
			});
			assert.deepEqual(signTopBar, {activeMode: 'sign', hasTheme: true, ownRowOnPhone: true, partCount: 5});
			await page.evalFn(() => document.querySelector('.rapier-signature-head .mode-switch__btn[data-mode="docs"]')?.click());
			await page.waitFor(`!document.querySelector('.rapier-signature-view:not([hidden])')`, {timeout: 10000, label: 'Sign closed back to Docs'});

			await openSettings(page);
			await page.tap('#settings-draw-btn');
			await page.waitFor(`document.body.classList.contains('rapier-draw-open') && document.getElementById('rapier-draw-surface')?.hidden === false`, {timeout: 20000, label: 'Draw opened'});
			await page.evalFn(() => document.querySelector('#rapier-draw-surface [data-draw-act="done"]')?.click());
			await page.waitFor(`!!document.querySelector('.rapier-draw-save .mode-switch')`, {timeout: 15000, label: 'Draw popup with shared mode switch'});
			const drawPop = await page.evalFn(() => ({
				activeMode: document.querySelector('.rapier-draw-save .mode-switch__btn[data-active]')?.dataset.mode,
				partCount: document.querySelectorAll('.rapier-draw-save .mode-switch__btn').length,
			}));
			assert.deepEqual(drawPop, {activeMode: 'draw', partCount: 5});
			await page.evalFn(() => document.querySelector('.rapier-draw-save .mode-switch__btn[data-mode="docs"]')?.click());
			await page.waitFor(`!document.body.classList.contains('rapier-draw-open')`, {timeout: 15000, label: 'Draw closed back to Docs'});

			await openSettings(page);
			await page.tap('#settings-jxl-btn');
			await page.waitFor(`!!document.querySelector('.rapier-jxl-view')`, {timeout: 20000, label: 'JPEG XL opened'});
			await openSettings(page);
			assert.equal(await page.evalFn(() => document.querySelector('#settings-mode-row .mode-switch__btn[data-active]')?.dataset.mode), 'jxl');
			await page.tap('#settings-docs-btn');
			await page.waitFor(`!document.querySelector('.rapier-jxl-view')`, {timeout: 10000, label: 'JPEG XL closed back to Docs'});

			await openSettings(page);
			await page.tap('#settings-notes-btn');
			await page.waitFor(`(() => {
				const s = document.getElementById('rapier-notes-surface');
				if (s && !s.hidden) return true;
				const o = document.getElementById('confirm-overlay');
				return !!o && !o.inert && o.getAttribute('aria-hidden') !== 'true';
			})()`, {timeout: 20000, label: 'Notes or storage confirm opened'});
			if (await page.evalFn(() => { const s = document.getElementById('rapier-notes-surface'); return !(s && !s.hidden); })) {
				await page.evalFn(() => document.getElementById('confirm-accept')?.click());
			}
			await page.waitFor(`document.getElementById('rapier-notes-surface')?.hidden === false`, {timeout: 15000, label: 'Notes opened'});
			await page.evalFn(() => document.querySelector('.rapier-notes-head [data-notes-act="menu"]')?.click());
			await page.waitFor(`document.getElementById('rapier-notes-settings-overlay')?.classList.contains('open') === true`, {timeout: 10000, label: 'Notes settings opened'});
			await page.settle();
			const notesPanel = await page.evalFn(() => {
				const panel = document.getElementById('rapier-notes-settings-panel');
				const sw = panel?.querySelector('.mode-switch');
				const syncWrap = panel?.querySelector('.rapier-notes-settings-sync');
				const swRect = sw?.getBoundingClientRect();
				const syncRect = syncWrap?.getBoundingClientRect();
				return {
					activeMode: sw?.querySelector('.mode-switch__btn[data-active]')?.dataset.mode,
					partCount: sw?.querySelectorAll('.mode-switch__btn').length,
					syncActs: [...(syncWrap?.querySelectorAll(':scope > button') || [])].map(b => b.dataset.notesAct),
					leftDelta: swRect && syncRect ? Math.abs(swRect.left - syncRect.left) : null,
					rightDelta: swRect && syncRect ? Math.abs(swRect.right - syncRect.right) : null,
					gapSwitchToSync: swRect && syncRect ? Math.round(syncRect.top - swRect.bottom) : null,
				};
			});
			assert.equal(notesPanel.activeMode, 'notes');
			assert.equal(notesPanel.partCount, 5);
			assert.deepEqual(notesPanel.syncActs, ['sync-apple', 'sync-microsoft', 'sync', 'sync-other']);
			assert.ok(notesPanel.leftDelta <= 1 && notesPanel.rightDelta <= 1, 'Notes mode switch aligns with Notes sync boxes');
			assert.ok(Math.abs(notesPanel.gapSwitchToSync - 48) <= 2, `Notes mode switch to sync gap is 48px (got ${notesPanel.gapSwitchToSync}px)`);

			assert.equal(await page.evalFn(() => RapierPreferences.read('lastMode')), 'notes', 'Notes is kept as the last mode');
			const reloadInto = async label => {
				const reloaded = page.once('Page.loadEventFired', 60_000);
				await page.send('Page.navigate', {url: origin + '/rapier.html'});
				await reloaded;
				await page.waitFor(`window.RapierAgentBrowser?.status().ready === true`, {timeout: 15000, label});
			};
			await reloadInto('reloaded in Notes');
			await page.waitFor(`document.getElementById('rapier-notes-surface')?.hidden === false`, {timeout: 15000, label: 'Rapier opened in Notes, where it was left'});
			await page.evalFn(() => document.querySelector('.rapier-notes-head [data-notes-act="menu"]')?.click());
			await page.waitFor(`document.getElementById('rapier-notes-settings-overlay')?.classList.contains('open') === true`, {timeout: 10000, label: 'Notes settings opened after reload'});
			await page.settle();
			assert.equal(await page.evalFn(() => document.querySelectorAll('.mode-homes, .mode-homes__slot').length), 0, 'no house in Notes settings either');
			await page.tap('#rapier-notes-settings-panel .mode-switch__btn[data-mode="docs"]');
			await page.waitFor(`document.getElementById('rapier-notes-surface')?.hidden === true`, {timeout: 15000, label: 'Docs returned from Notes'});
			assert.equal(await page.evalFn(() => RapierPreferences.read('lastMode')), 'editor', 'Docs is kept as the last mode');
			await reloadInto('reloaded in Docs');
			await page.settle();
			assert.equal(await page.evalFn(() => _rapierCurrentMode()), 'docs', 'Rapier opened in the editor, where it was left');

			assert.deepEqual(page.exceptions, [], 'no uncaught page exceptions in full build');
		} finally {
			await page.close().catch(() => {});
		}
	} finally {
		try { browser.proc.kill(); } catch {}
		server.close();
		await rm(profile, {recursive: true, force: true}).catch(() => {});
	}
});

test('reader build strips the editor-only mode row and boots cleanly', {timeout: 60_000}, async () => {
	assert.ok(existsSync(join(ROOT, 'rapier-reader.html')), 'rapier-reader.html must be built first');
	const {launch, openPage, serve} = await import('./witness.mjs');
	const {server, origin} = await serve(ROOT);
	const profile = `/tmp/mode-selector-reader-${process.pid}-${Date.now()}`;
	const browser = await launch(profile);
	try {
		const page = await openPage(browser, null, null);
		try {
			await page.send('Emulation.setDeviceMetricsOverride', {width: 1280, height: 800, deviceScaleFactor: 1, mobile: false});
			const loaded = page.once('Page.loadEventFired', 60_000);
			await page.send('Page.navigate', {url: origin + '/rapier-reader.html'});
			await loaded;
			await page.waitFor(`!!document.getElementById('btn-overflow')`, {timeout: 15000, label: 'reader booted'});
			await page.evalFn(() => document.getElementById('btn-overflow').click());
			await page.waitFor(`document.getElementById('settings-overlay')?.classList.contains('open') === true`, {timeout: 10000, label: 'reader settings open'});
			const readerState = await page.evalFn(() => ({
				hasModeRow: !!document.getElementById('settings-mode-row'),
				hasNotesSection: !!document.getElementById('settings-notes-section'),
			}));
			assert.equal(readerState.hasModeRow, false, 'reader build excludes RAPIER_EDITOR_ONLY settings-mode-row');
			assert.equal(readerState.hasNotesSection, false, 'reader build excludes RAPIER_NOTES settings-notes-section');
			assert.deepEqual(page.exceptions, [], 'no uncaught page exceptions in reader build');
		} finally {
			await page.close().catch(() => {});
		}
	} finally {
		try { browser.proc.kill(); } catch {}
		server.close();
		await rm(profile, {recursive: true, force: true}).catch(() => {});
	}
});
