// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {penPath, strokeHasPressure} from './pen-path.mjs';
import {_rapierDrawPenPathD, _rapierDrawStrokeHasPressure} from './core.mjs';

test('constant-pressure stylus strokes use real pen force via pointerType fallback while placeholder and touch stay unpressured', () => {
	const lightPen = [
		[10, 20, 0, 0.22],
		[60, 20, 16, 0.22],
		[110, 20, 32, 0.22],
		[160, 20, 48, 0.22],
	];
	const firmPen = lightPen.map(([x, y, t]) => [x, y, t, 0.88]);
	const unpressuredPen = lightPen.map(([x, y, t]) => [x, y, t, 0.5]);
	const constantTouch = lightPen.map(([x, y, t]) => [x, y, t, 1]);

	assert.equal(strokeHasPressure(lightPen, 'pen'), true);
	assert.equal(_rapierDrawStrokeHasPressure(firmPen, 'pen'), true);
	assert.equal(strokeHasPressure(unpressuredPen, 'pen'), false);
	assert.equal(strokeHasPressure(constantTouch, 'touch'), false);
	assert.equal(strokeHasPressure(lightPen), true);
	assert.equal(strokeHasPressure(unpressuredPen), false);
	assert.equal(strokeHasPressure(constantTouch), false);

	const lightPath = penPath(lightPen, {size: 10, pointerType: 'pen'});
	const firmPath = penPath(firmPen, {size: 10, pointerType: 'pen'});
	assert.notEqual(lightPath, firmPath);
	assert.equal(_rapierDrawPenPathD(lightPen, 0, true, 10, null, 'ink', 'pen'), lightPath);
});
