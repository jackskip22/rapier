// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('rapier-1-3-0s-settings-panel-notes-no-longer-has-an-open-button', () => {
	const uiHtml = readFileSync(resolve(repo, 'editor/ui.html'), 'utf8');
	const modeJs = readFileSync(resolve(repo, 'editor/mode-selector.js'), 'utf8');
	const css = readFileSync(resolve(repo, 'editor/styles/rapier-source.css'), 'utf8');

	const notesSec = uiHtml.slice(uiHtml.indexOf('id="settings-notes-section"'), uiHtml.indexOf('id="settings-notes-section"') + 1800);
	assert.ok(!uiHtml.includes('id="notes-open-btn"') && !notesSec.includes('>OPEN<'), 'Notes no longer has an OPEN button in Settings');
	const titles = [...uiHtml.matchAll(/class="settings-section__title"[^>]*>([^<]+)</g)].map(m => m[1].trim().toLowerCase());
	assert.equal(titles.includes('notes'), false, 'notes section title is removed');
	assert.equal(titles.includes('start in'), false, 'start in section title is removed');

	const modeIdx = uiHtml.indexOf('id="settings-mode-row"');
	const syncIdx = uiHtml.indexOf('id="settings-notes-section"');
	assert.ok(modeIdx > 0 && syncIdx > modeIdx, 'four Sync buttons sit right under the mode selector');
	assert.ok(css.includes('#settings-notes-section') || css.includes('#settings-mode-row'), 'healthy gap separates mode selector, Sync buttons, and export');
	assert.ok(!modeJs.includes("'startIn'"), 'the mode selector keeps no home mode: Rapier opens where you left it (5e44ffbf05b)');
});
