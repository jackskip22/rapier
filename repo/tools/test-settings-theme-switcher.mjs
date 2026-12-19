// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('rapiers-settings-panel-the-theme-switcher-loses-its-theme-title', () => {
	const uiHtml = readFileSync(resolve(repo, 'editor/ui.html'), 'utf8');
	const titles = [...uiHtml.matchAll(/class="settings-section__title"[^>]*>([^<]+)</g)].map(m => m[1].trim().toLowerCase());
	assert.equal(titles.includes('theme'), false, 'theme switcher has no THEME section title');

	const themeIdx = uiHtml.indexOf('id="switch-theme"');
	const syncIdx = uiHtml.indexOf('id="settings-notes-section"');
	const accentIdx = uiHtml.indexOf('id="accent-swatches"');
	assert.ok(themeIdx > 0 && themeIdx < syncIdx, 'theme switcher sits near the top of Settings above the Sync sign-in boxes');
	assert.ok(accentIdx > syncIdx, 'accent selector stays lower in Settings where it was');
});
