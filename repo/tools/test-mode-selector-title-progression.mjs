// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('the-mode-selectors-title-is-a-regular-left-anchored-lowercase-se', () => {
	const uiHtml = readFileSync(resolve(repo, 'editor/ui.html'), 'utf8');
	const css = readFileSync(resolve(repo, 'editor/styles/rapier-source.css'), 'utf8');
	assert.doesNotMatch(uiHtml, />\s*MODE:\s*</, 'uppercase MODE: header is removed');
	assert.match(uiHtml, /id="settings-mode-row"[\s\S]*?class="mode-switch"/, 'newer 9 Dec 15:49 full-width five-part mode switch is present');
	assert.ok(uiHtml.includes('>export<') && css.includes('font: var(--fw-regular) 2rem var(--font-sans)'), 'Settings section titles remain regular left-anchored lowercase like export');
});
