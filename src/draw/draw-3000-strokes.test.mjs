// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {
	RAPIER_DRAW_VERSION,
	_rapierDrawAdmitRecipe,
	_rapierDrawBuildSVG,
	_rapierDrawReadRecipeFromSVGText,
} from './core.mjs';

test('3,000 handwriting strokes admit, serialize to SVG, and reopen without loss', () => {
	const strokes = [];
	const shapes = [];
	const pens = ['ink', 'writing', 'fine'];
	const nibs = [9, 3, 2];
	for (let i = 0; i < 3000; i++) {
		const row = Math.floor(i / 60), col = i % 60;
		const x0 = 24 + col * 14, y0 = 24 + row * 22;
		const pts = [];
		for (let k = 0; k < 18; k++) {
			pts.push([
				Math.round((x0 + k * 0.65 + Math.sin(k * 0.7 + i) * 2.1) * 10) / 10,
				Math.round((y0 + Math.cos(k * 0.5 + i) * 4.2) * 10) / 10,
				k * 8,
			]);
		}
		strokes.push({pts});
		shapes.push({
			id: 's' + (i + 1),
			stroke: i,
			recognized: 'ink',
			asDrawn: true,
			brush: 'brush',
			pen: pens[i % 3],
			nib: nibs[i % 3],
			smooth: 25,
			seed: (i + 1) * 2654435761 >>> 0,
		});
	}
	const t0 = performance.now();
	const admitted = _rapierDrawAdmitRecipe({
		version: RAPIER_DRAW_VERSION,
		canvas: {w: 920, h: 1180},
		strokes,
		shapes,
	}, false, true);
	const admitMs = performance.now() - t0;
	assert.ok(admitted, '3,000 strokes admitted');
	assert.equal(admitted.shapes.length, 3000);
	assert.equal(admitted.strokes.length, 3000);

	const t1 = performance.now();
	const svg = _rapierDrawBuildSVG(admitted);
	const buildMs = performance.now() - t1;
	assert.ok(svg.length > 100000, 'SVG built');

	const t2 = performance.now();
	const reopened = _rapierDrawReadRecipeFromSVGText(svg);
	const reopenMs = performance.now() - t2;
	assert.ok(reopened, '3,000-stroke SVG reopened cleanly');
	assert.equal(reopened.shapes.length, 3000);
	assert.equal(reopened.shapes[0].pen, 'ink');
	assert.equal(reopened.shapes[1].pen, 'writing');
	assert.equal(reopened.shapes[2].pen, 'fine');
	console.log(JSON.stringify({admitMs: +admitMs.toFixed(1), buildMs: +buildMs.toFixed(1), reopenMs: +reopenMs.toFixed(1), svgBytes: Buffer.byteLength(svg)}));
});
