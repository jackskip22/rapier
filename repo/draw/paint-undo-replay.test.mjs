import test from 'node:test';
import assert from 'node:assert/strict';
import {PaintBrush, parseBrush} from './paint.mjs';
import {paintBrushById} from './brushes.mjs';
import {admitPaintReplay} from './paint-history.mjs';
import {
	AGENT_PAINT_GRAIN,
	AGENT_PAINT_WET,
	admitAgentStrokes,
	cropPaintReplay,
	decodePaintRaster,
	encodePaintRaster,
	paintAgentStrokes,
	replayAgentPainting,
	replayPaintPixels,
} from './agent-paint.mjs';

function makeGridPaintingEntry(index, count, width, height) {
	const scale = AGENT_PAINT_GRAIN;
	const cols = Math.ceil(Math.sqrt(count * (width / height)));
	const rows = Math.ceil(count / cols);
	const col = index % cols;
	const row = Math.floor(index / cols);
	const margin = 3;
	const cellW = (width / scale - margin * 2) / cols;
	const cellH = (height / scale - margin * 2) / rows;
	const x0 = margin + (col + 0.5) * cellW;
	const y0 = margin + (row + 0.5) * cellH;
	const span = Math.max(0.2, Math.min(0.9, Math.min(cellW, cellH) * 0.22));
	const colours = ['#275ace', '#cc325a', '#29a24c', '#d97706', '#6d28d9'];
	const angle = index * 0.6180339887 * Math.PI * 2;
	const dx = Math.cos(angle) * span;
	const dy = Math.sin(angle) * span;
	const r3 = n => Math.round(n * 1000) / 1000;
	const strokes = admitAgentStrokes([{
		brush: 'rapier/pen',
		colour: colours[index % colours.length],
		size: 4,
		points: [
			[r3(x0 - dx), r3(y0 - dy), 0.7],
			[r3(x0 - dx), r3(y0 - dy), 0.7],
			[r3(x0), r3(y0), 0.6],
			[r3(x0 + dx), r3(y0 + dy), 0.5],
		],
	}], true);
	return {
		id: 'grid-entry-' + (index + 1),
		actor: 'agent',
		strokes,
		seed: index + 11,
		px: [width, height],
		scale,
		grow: [0, 0, 0, 0],
	};
}

async function buildGridPainting(count = 24, width = 180, height = 135) {
	const scale = AGENT_PAINT_GRAIN;
	const entries = [];
	for (let i = 0; i < count; i++) entries.push(makeGridPaintingEntry(i, count, width, height));
	const replay = admitPaintReplay({baseRaster: null, px: [width, height], scale, entries});
	const pixels = await replayPaintPixels(replay);
	const raster = await encodePaintRaster(pixels, {picture: 'png'});
	return {
		id: 'paint-grid',
		recognized: 'paint',
		geom: {cx: width / scale / 2, cy: height / scale / 2, w: width / scale, h: height / scale},
		raster,
		paint: {brush: 'rapier/pen', px: [width, height], scale, replay},
	};
}

async function twoPassReference(shape, omitIds, options = {}) {
	const ids = new Set(omitIds);
	const replay = admitPaintReplay(shape.paint.replay);
	const actual = await decodePaintRaster(shape.raster, options);
	const full = await replayPaintPixels(replay, options);
	assert.deepEqual(full.data, actual.data);
	const revised = {
		...replay,
		entries: replay.entries.map(entry => ids.has(entry.id) ? {...entry, removed: true} : entry),
	};
	const pixels = await replayPaintPixels(revised, options);
	const raster = await encodePaintRaster(pixels, options);
	return {pixels, raster, revised};
}

test('one selective Undo replays the entries once at start, middle, and end', async () => {
	const count = 24;
	const shape = await buildGridPainting(count);
	const origStrokeToWork = PaintBrush.prototype.strokeToWork;
	try {
		for (const idx of [0, Math.floor(count / 2), count - 1]) {
			const seen = new WeakSet();
			let replayedEntries = 0;
			let progressDone = 0;
			PaintBrush.prototype.strokeToWork = function (...args) {
				if (!seen.has(this)) {
					seen.add(this);
					replayedEntries++;
				}
				return origStrokeToWork.apply(this, args);
			};
			const targetId = shape.paint.replay.entries[idx].id;
			const undone = await replayAgentPainting(shape, [targetId], {
				picture: 'png',
				onProgress(ev) {
					if (ev?.phase === 'painting' && ev.completed === ev.total) progressDone++;
				},
			});
			assert.ok(undone);
			assert.equal(replayedEntries, count, `expected 1 pass (${count} entries) at index ${idx}, got ${replayedEntries}`);
			assert.equal(progressDone, count - 1, `expected progress once per kept entry (${count - 1}) at index ${idx}, got ${progressDone}`);
		}
	} finally {
		PaintBrush.prototype.strokeToWork = origStrokeToWork;
	}
});

test('selective Undo refuses a replay that does not match the saved raster and leaves the painting untouched', async () => {
	const shape = await buildGridPainting(12);
	const onlyFirst = await replayPaintPixels({
		...shape.paint.replay,
		entries: [shape.paint.replay.entries[0]],
	});
	const firstPixelIndex = onlyFirst.data.findIndex((v, i) => i % 4 === 3 && v > 0) - 3;
	assert.ok(firstPixelIndex >= 0);

	const withoutFirst = await replayPaintPixels({
		...shape.paint.replay,
		entries: shape.paint.replay.entries.map((entry, idx) => idx === 0 ? {...entry, removed: true} : entry),
	});
	const otherPixelIndex = withoutFirst.data.findIndex((v, i) => i % 4 === 3 && v > 0) - 3;
	assert.ok(otherPixelIndex >= 0);

	const decoded = await decodePaintRaster(shape.raster);
	for (const tamperOffset of [firstPixelIndex, otherPixelIndex]) {
		const tamperedData = new Uint8ClampedArray(decoded.data);
		tamperedData[tamperOffset] ^= 0x40;
		const tamperedRaster = await encodePaintRaster({width: decoded.width, height: decoded.height, data: tamperedData}, {picture: 'png'});
		const candidate = structuredClone({...shape, raster: tamperedRaster});
		const snapshot = structuredClone(candidate);
		const result = await replayAgentPainting(candidate, [shape.paint.replay.entries[0].id], {picture: 'png'});
		assert.equal(result, null);
		assert.deepEqual(candidate, snapshot);
	}
});

test('selective Undo result is pixel-for-pixel and byte-for-byte identical to two passes across overlapping, growing, cropped, ribbon, and mixed histories', async () => {
	let layered = await paintAgentStrokes([
		{brush: 'dieterle/round-1', colour: '#1d4ed8', size: 32, points: [[12, 14, 0.75], [26, 18, 0.8], [40, 16, 0.65]]},
	], 101, null, {contribution: 'c-1', picture: 'png'});
	assert.ok(layered);
	layered = await paintAgentStrokes([
		{brush: 'dieterle/blender', colour: '#dc2626', size: 28, water: 0.4, points: [[18, 8, 0.7], [24, 22, 0.8], [30, 34, 0.6]]},
	], 102, layered, {contribution: 'c-2', picture: 'png'});
	assert.ok(layered);
	layered = await paintAgentStrokes([
		{brush: 'rapier/blend', colour: '#111827', size: 24, points: [[20, 14, 0.7], [25, 18, 0.75], [32, 20, 0.6]]},
		{brush: 'rapier/smear', colour: '#111827', size: 22, points: [[24, 16, 0.7], [28, 22, 0.7], [34, 26, 0.6]]},
	], 103, layered, {contribution: 'c-3', picture: 'png'});
	assert.ok(layered);
	layered = await paintAgentStrokes([
		{brush: 'rapier/scumble', colour: '#15803d', size: 26, points: [[-4, -3, 0.65], [10, 8, 0.75], [22, 16, 0.7]]},
	], 104, layered, {contribution: 'c-4', picture: 'png'});
	assert.ok(layered);
	layered = await paintAgentStrokes([
		{brush: 'rapier/erode', colour: '#000000', size: 20, points: [[18, 16, 0.65], [26, 20, 0.7]]},
		{brush: 'rapier/pen', colour: '#f59e0b', size: 14, points: [[44, 28, 0.7], [54, 34, 0.75]]},
	], 105, layered, {contribution: 'c-5', picture: 'png'});
	assert.ok(layered);

	const ribbonReplay = admitPaintReplay({
		...layered.paint.replay,
		entries: [
			...layered.paint.replay.entries,
			{
				id: 'c-6',
				actor: 'agent',
				strokes: admitAgentStrokes([
					{brush: 'rapier/flat', colour: '#9333ea', size: 24, points: [[14, 12, 0.7], [14, 12, 0.7], [26, 20, 0.75], [36, 24, 0.6]]},
					{brush: 'rapier/smudge', colour: '#111827', size: 22, points: [[20, 16, 0.7], [20, 16, 0.7], [28, 22, 0.75], [34, 24, 0.6]]},
				], true),
				seed: 106,
				px: layered.paint.px.slice(),
				scale: layered.paint.scale,
				grow: [0, 0, 0, 0],
			},
		],
	});
	const ribbonPixels = await replayPaintPixels(ribbonReplay);
	layered = {
		...layered,
		raster: await encodePaintRaster(ribbonPixels, {picture: 'png'}),
		paint: {...layered.paint, replay: ribbonReplay},
	};

	for (const omit of [['c-1'], ['c-2'], ['c-3'], ['c-4'], ['c-5'], ['c-6'], ['c-1', 'c-4']]) {
		const ref = await twoPassReference(layered, omit, {picture: 'png'});
		const undone = await replayAgentPainting(layered, omit, {picture: 'png'});
		assert.ok(undone);
		assert.equal(undone.raster, ref.raster);
		assert.deepEqual(undone.paint.replay, ref.revised);
		const undonePixels = await decodePaintRaster(undone.raster, {picture: 'png'});
		assert.equal(undonePixels.width, ref.pixels.width);
		assert.equal(undonePixels.height, ref.pixels.height);
		assert.deepEqual(undonePixels.data, ref.pixels.data);
	}

	const jxlRef = await twoPassReference(layered, ['c-1', 'c-4'], {});
	const jxlUndone = await replayAgentPainting(layered, ['c-1', 'c-4'], {});
	assert.ok(jxlUndone);
	assert.equal(jxlUndone.raster, jxlRef.raster);
	assert.deepEqual(jxlUndone.paint.replay, jxlRef.revised);

	const croppedReplay = cropPaintReplay(layered.paint.replay, [4, 4, layered.paint.px[0] - 5, layered.paint.px[1] - 5]);
	const croppedPixels = await replayPaintPixels(croppedReplay);
	const croppedShape = {
		...layered,
		raster: await encodePaintRaster(croppedPixels, {picture: 'png'}),
		paint: {...layered.paint, px: [croppedPixels.width, croppedPixels.height], replay: croppedReplay},
	};
	for (const omit of [['c-1'], ['c-3'], ['c-6']]) {
		const ref = await twoPassReference(croppedShape, omit, {picture: 'png'});
		const undone = await replayAgentPainting(croppedShape, omit, {picture: 'png'});
		assert.ok(undone);
		const undonePixels = await decodePaintRaster(undone.raster, {picture: 'png'});
		assert.deepEqual(undonePixels.data, ref.pixels.data);
		assert.equal(undone.raster, ref.raster);
	}

	const base = await paintAgentStrokes([
		{brush: 'rapier/pen', colour: '#2563eb', size: 18, points: [[8, 10, 0.7], [22, 14, 0.75], [34, 12, 0.65]]},
	], 201, null, {contribution: 'mix-agent-1', picture: 'png'});
	const [bw, bh] = base.paint.px;
	const flatDef = parseBrush(paintBrushById('rapier/flat').myb);
	const humanEntry = {
		id: 'mix-human-2',
		actor: 'human',
		sheet: {
			id: 'human-sheet-1',
			width: bw,
			height: bh,
			offset: [0, 0],
			options: {wet: {...AGENT_PAINT_WET}},
		},
		brushes: [{id: 1, definition: flatDef}],
		commands: [
			{target: 'brush', id: 1, method: 'seed', args: [77]},
			{target: 'brush', id: 1, method: 'setColor', args: [0.85, 0.2, 0.3]},
			{target: 'brush', id: 1, method: 'setBaseValue', args: ['radius_logarithmic', 1.3]},
			{target: 'brush', id: 1, method: 'setHead', args: [31, false]},
			{target: 'brush', id: 1, method: 'reset', args: []},
			{target: 'brush', id: 1, method: 'newStroke', args: []},
			{target: 'stroke', surfaceId: 1, brushId: 1, args: [10, 8, 0.7, 0, 0, 0.0001]},
			{target: 'stroke', surfaceId: 1, brushId: 1, args: [24, 16, 0.75, 0, 0, 0.016]},
			{target: 'stroke', surfaceId: 1, brushId: 1, args: [38, 20, 0, 0, 0, 0.016]},
			{target: 'surface', id: 1, method: 'settleWet', args: []},
		],
		crop: [0, 0, bw - 1, bh - 1],
	};
	const humanReplay = admitPaintReplay({...base.paint.replay, entries: [...base.paint.replay.entries, humanEntry]});
	assert.ok(humanReplay);
	const afterHumanPixels = await replayPaintPixels(humanReplay);
	const withHuman = {
		...base,
		raster: await encodePaintRaster(afterHumanPixels, {picture: 'png'}),
		paint: {
			...base.paint,
			px: [afterHumanPixels.width, afterHumanPixels.height],
			replay: humanReplay,
		},
	};
	const mixed = await paintAgentStrokes([
		{brush: 'rapier/pen', colour: '#16a34a', size: 16, points: [[6, 20, 0.7], [18, 22, 0.7]]},
	], 203, withHuman, {contribution: 'mix-agent-3', picture: 'png'});
	assert.ok(mixed);

	for (const omit of [['mix-agent-1'], ['mix-human-2'], ['mix-agent-3']]) {
		const ref = await twoPassReference(mixed, omit, {picture: 'png'});
		const undone = await replayAgentPainting(mixed, omit, {picture: 'png'});
		assert.ok(undone);
		const undonePixels = await decodePaintRaster(undone.raster, {picture: 'png'});
		assert.deepEqual(undonePixels.data, ref.pixels.data);
		assert.equal(undone.raster, ref.raster);
	}
});
