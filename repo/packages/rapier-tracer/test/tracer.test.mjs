// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {trace, traceRgbaToSvg, svgTraceWorkerSource} from '../index.mjs';

test('trace recognizes primitives, preserves transparency, and reports progress', () => {
	const w = 96, h = 96, rgba = new Uint8Array(w * h * 4);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const o = (y * w + x) * 4;
			const d = Math.hypot(x + 0.5 - 48, y + 0.5 - 48);
			if (d <= 12) {
				rgba[o] = 255; rgba[o + 1] = 183; rgba[o + 2] = 3; rgba[o + 3] = 255;
			} else if (d <= 28) {
				rgba[o] = 18; rgba[o + 1] = 165; rgba[o + 2] = 148; rgba[o + 3] = 255;
			}
		}
	}
	const steps = [];
	const res = trace(rgba, w, h, {colors: 'auto', detail: 'high'}, p => steps.push(p));
	assert.ok(res.svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
	assert.ok(res.svg.includes('<circle '));
	assert.ok(!res.svg.includes('width="96" height="96" fill='));
	assert.ok(res.shapes.length >= 2);
	assert.ok(steps.length >= 2 && steps.at(-1) === 1);
	assert.equal(traceRgbaToSvg(rgba, w, h, {colors: 'auto', detail: 'high'}).svg, res.svg);
});

test('trace reconstructs linear gradients and handles empty or invalid buffers', () => {
	const w = 64, h = 48, grad = new Uint8Array(w * h * 4);
	for (let y = 0; y < h; y++) {
		const t = y / (h - 1);
		for (let x = 0; x < w; x++) {
			const o = (y * w + x) * 4;
			grad[o] = Math.round(24 * (1 - t) + 245 * t);
			grad[o + 1] = Math.round(48 * (1 - t) + 170 * t);
			grad[o + 2] = Math.round(110 * (1 - t) + 140 * t);
			grad[o + 3] = 255;
		}
	}
	const res = trace(grad, w, h, {detail: 'high'});
	assert.ok(res.svg.includes('<linearGradient '));

	const empty = trace(new Uint8Array(16 * 16 * 4), 16, 16);
	assert.equal(empty.stats.mode, 'empty');
	assert.equal(empty.shapes.length, 0);

	assert.throws(() => trace(new Uint8Array(10), 16, 16), /Invalid image buffer/);
});

test('svgTraceWorkerSource closes network globals and processes trace messages', () => {
	const posted = [];
	const scope = {
		fetch: () => {},
		XMLHttpRequest: function XMLHttpRequest() {},
		WebSocket: function WebSocket() {},
		EventSource: function EventSource() {},
		postMessage(msg) { posted.push(msg); },
	};
	scope.self = scope;
	vm.runInNewContext(svgTraceWorkerSource(), scope);
	assert.equal(scope.fetch, undefined);
	assert.equal(scope.XMLHttpRequest, undefined);
	assert.equal(scope.WebSocket, undefined);
	assert.equal(scope.EventSource, undefined);

	const rgba = new Uint8Array(20 * 20 * 4).fill(255);
	for (let y = 5; y < 15; y++) {
		for (let x = 5; x < 15; x++) {
			const o = (y * 20 + x) * 4;
			rgba[o] = 20; rgba[o + 1] = 100; rgba[o + 2] = 220;
		}
	}
	scope.onmessage({data: {id: 1, rgba, width: 20, height: 20, options: {colors: 4, detail: 'high'}}});
	const done = posted.find(m => m.ok === true);
	assert.ok(done && done.svg.includes('<svg '));
});

test('line-art mode traces centerline strokes whose stroke-width tracks line thickness on transparent ground', () => {
	const w = 128, h = 96, rgba = new Uint8Array(w * h * 4).fill(255);
	for (let x = 16; x < 112; x++) {
		for (let y = 25; y <= 26; y++) {
			const o = (y * w + x) * 4;
			rgba[o] = 20; rgba[o + 1] = 20; rgba[o + 2] = 20;
		}
		for (let y = 63; y <= 68; y++) {
			const o = (y * w + x) * 4;
			rgba[o] = 20; rgba[o + 1] = 20; rgba[o + 2] = 20;
		}
	}
	const res = trace(rgba, w, h, {mode: 'line-art', detail: 'high'});
	assert.equal(res.stats.mode, 'line-art');
	assert.ok(!res.svg.includes('<rect '), 'line-art leaves background transparent');
	assert.ok(res.svg.includes('fill="none"'), 'line-art emits unfilled stroked paths');
	assert.ok(res.shapes.length >= 2 && res.shapes.every(s => s.recognized === 'ink' && s.cut === true));
	const widths = res.shapes.map(s => s.cutWidth).sort((a, b) => a - b);
	assert.ok(widths.at(-1) > widths[0] * 1.8, `thick stroke (${widths.at(-1)}) exceeds thin stroke (${widths[0]})`);
});

test('bw mode picks an automatic threshold under uneven lighting and traces one color on transparent', () => {
	const w = 96, h = 96, rgba = new Uint8Array(w * h * 4);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const o = (y * w + x) * 4;
			const paper = Math.round(245 - 60 * ((x + y) / (w + h)));
			const d = Math.hypot(x - 48, y - 48);
			const isRing = d >= 14 && d <= 28;
			const v = isRing ? 28 : paper;
			rgba[o] = v; rgba[o + 1] = v; rgba[o + 2] = v; rgba[o + 3] = 255;
		}
	}
	const res = trace(rgba, w, h, {mode: 'bw', detail: 'high'});
	assert.equal(res.stats.mode, 'bw');
	assert.equal(res.stats.colors, 1);
	assert.ok(!res.svg.includes('width="96" height="96" fill='), 'bw mode omits opaque background rect');
	assert.ok(res.svg.includes('fill="#000000"'), 'bw mode traces single-color ink');
	assert.ok(res.svg.includes('fill-rule="evenodd"'), 'bw mode preserves transparent inner holes');
});

test('poster, coloring, and silhouette modes produce distinct valid SVGs and support numeric detail', () => {
	const w = 96, h = 96, rgba = new Uint8Array(w * h * 4);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const o = (y * w + x) * 4;
			const d = Math.hypot(x - 48, y - 48);
			if (d <= 26) {
				const t = d / 26;
				rgba[o] = Math.round(240 - 90 * t);
				rgba[o + 1] = Math.round(180 - 110 * t);
				rgba[o + 2] = Math.round(50 + 40 * t);
			} else {
				rgba[o] = 236; rgba[o + 1] = 242; rgba[o + 2] = 248;
			}
			rgba[o + 3] = 255;
		}
	}

	const poster = trace(rgba, w, h, {mode: 'poster', detail: 3});
	assert.equal(poster.stats.mode, 'poster');
	assert.equal(poster.stats.gradients, 0, 'poster mode emits flat colors with zero gradients');
	assert.ok(!poster.svg.includes('Gradient'));

	const coloring = trace(rgba, w, h, {mode: 'coloring', detail: 4});
	assert.equal(coloring.stats.mode, 'coloring');
	assert.ok(!coloring.svg.includes('<rect '), 'coloring mode keeps interiors transparent');
	assert.ok(coloring.svg.includes('fill="none"') && coloring.shapes.every(s => s.recognized === 'ink'));

	const silhouette = trace(rgba, w, h, {mode: 'silhouette', detail: 4});
	assert.equal(silhouette.stats.mode, 'silhouette');
	assert.ok(!silhouette.svg.includes('width="96" height="96" fill='), 'silhouette mode omits backdrop rect');
	assert.equal(silhouette.stats.colors, 1);
	assert.ok(silhouette.shapes.length >= 1);
});
