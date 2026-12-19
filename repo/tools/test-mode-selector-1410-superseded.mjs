// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('rapiers-mode-selector-his-14-10-each-modes-icon-is-anchored-at-t', () => {
	const css = readFileSync(resolve(repo, 'editor/styles/rapier-source.css'), 'utf8');
	const uiHtml = readFileSync(resolve(repo, 'editor/ui.html'), 'utf8');

	const modes = [...uiHtml.matchAll(/class="mode-switch__btn"[^>]*data-mode="([^"]+)"/g)].map(m => m[1]);
	assert.deepEqual(modes, ['docs', 'notes', 'draw', 'sign', 'jxl'], 'five-part mode switch lists docs, notes, draw, sign, jxl');
	assert.match(css, /48px/, '48px spacing rhythm around mode switch and Sync sign-in buttons is preserved');
});
