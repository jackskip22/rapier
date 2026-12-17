// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const drawSrc = readFileSync(new URL('./draw.js', import.meta.url), 'utf8');

test('surface wheel handler translates vertical mouse wheel over overflowing horizontal strips into scrollLeft', () => {
	const idx = drawSrc.indexOf("surface.addEventListener('wheel',");
	assert.notEqual(idx, -1, 'missing wheel listener');
	const block = drawSrc.slice(idx, idx + 900);
	assert.match(block, /\.rapier-draw-brushes/);
	assert.match(block, /!evt\.deltaX && evt\.deltaY/);
	assert.match(block, /scrollLeft \+= evt\.deltaY/);
});
