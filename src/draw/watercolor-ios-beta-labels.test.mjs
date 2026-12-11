// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {DRAW_TOOLS, WATERCOLOR_CONTROLS} from '../agent/controls.mjs';

test('Watercolor iOS tool menu labels Oil and Acrylic carry (Beta) beside their names as in Rapier draw mode', () => {
	assert.equal(DRAW_TOOLS.find(t => t.id === 'oil')?.label, 'Oil (Beta)');
	assert.equal(DRAW_TOOLS.find(t => t.id === 'acrylic')?.label, 'Acrylic (Beta)');
	assert.equal(WATERCOLOR_CONTROLS.options.drawTools.find(t => t.id === 'oil')?.label, 'Oil (Beta)');
	assert.equal(WATERCOLOR_CONTROLS.options.drawTools.find(t => t.id === 'acrylic')?.label, 'Acrylic (Beta)');
	const drawJs = readFileSync(new URL('./draw.js', import.meta.url), 'utf8');
	assert.match(drawJs, /oil:\s*'Oil \(Beta\)'/);
	assert.match(drawJs, /acrylic:\s*'Acrylic \(Beta\)'/);
});
