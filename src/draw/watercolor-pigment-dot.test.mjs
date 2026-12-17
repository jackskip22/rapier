// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const css = readFileSync(new URL('../editor/styles/rapier-draw.css', import.meta.url), 'utf8');

test('settings bar inner ring covers both ink and waterPigments dots', () => {
	assert.match(
		css,
		/\.rapier-draw-settings\s+:is\(\[data-draw-act="ink"\],\s*\[data-draw-act="waterPigments"\]\)\s+\.rapier-draw-ink-dot\{margin:0 auto;box-shadow:inset 0 0 0 1\.5px var\(--color-bg\)\}/,
	);
});
