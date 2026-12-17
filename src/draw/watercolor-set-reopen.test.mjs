// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const paintSrc = readFileSync(new URL('./paint-tool.js', import.meta.url), 'utf8');
const waterSrc = readFileSync(new URL('./water-tool.js', import.meta.url), 'utf8');

function extractFn(source, name) {
	for (const prefix of ['async function ', 'function ']) {
		const start = source.indexOf(prefix + name + '(');
		if (start < 0) continue;
		let i = source.indexOf('{', start), depth = 0;
		for (; i < source.length; i++) {
			const ch = source[i];
			if (ch === "'" || ch === '"' || ch === '`') {
				const q = ch; i++;
				while (i < source.length) { if (source[i] === '\\') { i += 2; continue; } if (source[i] === q) break; i++; }
				continue;
			}
			if (ch === '/' && source[i + 1] === '/') { const nl = source.indexOf('\n', i + 2); i = nl < 0 ? source.length : nl; continue; }
			if (ch === '/' && source[i + 1] === '*') { const end = source.indexOf('*/', i + 2); i = end < 0 ? source.length : end + 1; continue; }
			if (ch === '{') depth++;
			else if (ch === '}' && --depth === 0) return source.slice(start, i + 1);
		}
	}
	throw new Error('Could not find function ' + name);
}

const slice = [
	extractFn(paintSrc, '_rapierPaintRevisionLayers'),
	extractFn(paintSrc, '_rapierPaintLayerValid'),
	extractFn(paintSrc, '_rapierPaintRehydrateFor'),
	extractFn(paintSrc, '_rapierPaintEncodeShapeLater'),
	extractFn(waterSrc, '_rapierWaterLayer'),
].join('\n');

function createHarness() {
	const target = {
		id: 'p1',
		recognized: 'paint',
		raster: 'data:image/png;base64,AAA=',
		geom: {x: 0, y: 0, w: 200, h: 200},
		paint: {mode: 'water', paper: 'cold-press', replay: null},
	};
	const cleanSheet = {
		id: null,
		mode: 'water',
		session: 1,
		surface: {bounds: () => null, failure: null, gone: false},
	};
	let openedLayers = 0, closedClean = 0;
	let releaseDecode = null;
	const state = {
		open: true,
		session: 1,
		paintLayer: cleanSheet,
		recipe: {shapes: [target], strokes: []},
	};
	const ctx = vm.createContext({
		JSON,
		Promise,
		Error,
		Object,
		Math,
		_rapierDrawState: state,
		_rapierPaintMode: () => 'water',
		_rapierPaintLayer: () => state.paintLayer,
		_rapierPaintTarget: () => target,
		_rapierPaintTargetFrame: () => ({scale: 1, c0: [0, 0], pw: 200, ph: 200, eux: 1, euy: 0, evx: 0, evy: 1}),
		_rapierPaintTargetKey: shape => `${shape.id}:${shape.raster}`,
		_rapierPaintFrameIsSimple: () => true,
		_rapierPaintGroupMembers: () => [],
		_rapierPaintGroupKey: shape => shape.id,
		_rapierPaintHistoryFor: () => null,
		_rapierWaterSession: () => 'session-1',
		_rapierDrawShapeById: id => id === target.id ? target : null,
		_rapierDrawTool: () => 'water',
		_rapierPaintToolPaints: () => true,
		_rapierPaintIsMaterialTool: () => false,
		_rapierPaintStartPainter: async () => {},
		_rapierPaintCloseLayer: () => {
			if (state.paintLayer === cleanSheet) closedClean++;
			state.paintLayer = null;
			return null;
		},
		_rapierPaintWaterTargetUnion: () => ({x0: 0, y0: 0, w: 200, h: 200}),
		_rapierPaintOpenLayer: () => {
			openedLayers++;
			const reopened = {
				id: null,
				mode: 'water',
				session: 1,
				origin: [0, 0],
				surface: {bounds: () => ({x0: 0, y0: 0, x1: 199, y1: 199}), failure: null, gone: false, fromRGBA8() {}},
			};
			state.paintLayer = reopened;
			return reopened;
		},
		_rapierPaintApplyQueued: async () => {},
		_rapierPaintDiscardChangedTarget: () => {},
		_rapierPaintQueueFallback: () => {},
		_rapierPaintLossSaid: () => false,
		_rapierDrawHistoryCopy: v => structuredClone(v),
		_rapierPaintTask: fn => queueMicrotask(fn),
		_rapierPaintPixelsSurface: px => ({width: px.width, height: px.height, readRGBA8: () => px}),
		_rapierPaintEncodeJXL: async () => ({url: 'data:image/jxl;base64,JXL='}),
		_rapierPaintShownFor: async () => null,
		_rapierPaintRasterBudget: () => 8 * 1024 * 1024,
		_rapierPaintLosslessPieces: async (encode, box) => [{...(await encode(box)), box}],
		_rapierPaintRememberFast: (sources, pieces, raster) => { for (const p of pieces) sources.set(p.url, {source: raster, box: p.box}); },
		_rapierPaintKeepShown: () => {},
		_rapierPaintEncodeLinks: new WeakMap(),
		_rapierPaintBlobs: new Map(),
		_rapierPaintShownAs: new Map(),
		_rapierDrawRenderShapes: () => {},
		_rapierPaintReattachLive: () => {},
		showToast: () => {},
		console,
		Map,
		WeakMap,
		queueMicrotask,
		RapierDrawAgentPaint: {
			waterPaintingIsLive: () => false,
			decodePaintRaster: async () => {
				if (releaseDecode) await releaseDecode;
				return {width: 4, height: 4, data: new Uint8ClampedArray(64)};
			},
			resumeWaterReplay: () => ({replay: null, resume: null}),
		},
	});
	ctx.globalThis = ctx;
	vm.runInContext(slice, ctx, {filename: 'watercolor-set-reopen.vm.js'});
	return {
		ctx,
		state,
		target,
		cleanSheet,
		get counts() { return {openedLayers, closedClean}; },
		holdDecode() {
			let resolve;
			releaseDecode = new Promise(r => { resolve = r; });
			return () => { const fn = resolve; releaseDecode = null; fn(); };
		},
	};
}

test('_rapierWaterLayer(true) reopens the settled Watercolor layer behind a clean sheet after Set', async () => {
	const h = createHarness();
	const layer = await h.ctx._rapierWaterLayer(true);
	assert.equal(layer.id, h.target.id, 'must reopen the settled painting instead of leaving the clean sheet');
	assert.equal(h.counts.closedClean, 1, 'clean sheet is closed before reopening the settled layer');
	assert.equal(h.counts.openedLayers, 1, 'settled painting is reopened into a live layer');
});

test('_rapierWaterLayer(true) upgrades an in-flight ambient rehydrate so Dropper/Fill still reopens the settled layer', async () => {
	const h = createHarness();
	const release = h.holdDecode();
	h.ctx._rapierPaintRehydrateFor(h.target);
	const waterLayerPromise = h.ctx._rapierWaterLayer(true);
	await new Promise(r => setTimeout(r, 10));
	release();
	const layer = await waterLayerPromise;
	assert.equal(layer.id, h.target.id, 'joining an in-flight ambient rehydrate must still reopen the settled painting');
	assert.equal(h.counts.openedLayers, 1);
});

test('_rapierWaterLayer(true) survives Set background PNG->JXL codec upgrade finishing mid-decode', async () => {
	const h = createHarness();
	const pngRaster = h.target.raster;
	const jxlRaster = 'data:image/jxl;base64,JXL=';
	const release = h.holdDecode();
	const waterLayerPromise = h.ctx._rapierWaterLayer(true);
	await new Promise(r => setTimeout(r, 10));
	h.state.paintFastSources = new Map([[jxlRaster, {source: pngRaster, box: {x0: 0, y0: 0, x1: 3, y1: 3}}]]);
	h.target.raster = jxlRaster;
	release();
	const layer = await waterLayerPromise;
	assert.equal(layer.id, h.target.id, 'reopened layer must adopt the upgraded JXL target');
	assert.equal(layer.raster, jxlRaster, 'reopened layer raster must track the upgraded JXL URL');
	assert.equal(h.ctx._rapierPaintLayerValid(true), true, 'reopened layer must stay valid');
});

test('_rapierPaintEncodeShapeLater keeps an already-reopened live layer valid when PNG upgrades to JXL', async () => {
	const h = createHarness();
	const pngRaster = h.target.raster;
	const layer = await h.ctx._rapierWaterLayer(true);
	assert.equal(layer.id, h.target.id);
	assert.equal(layer.raster, pngRaster);
	assert.equal(h.ctx._rapierPaintLayerValid(true), true);
	await h.ctx._rapierPaintEncodeShapeLater(h.target.id, pngRaster, {width: 4, height: 4, data: new Uint8ClampedArray(64)});
	assert.equal(h.target.raster, 'data:image/jxl;base64,JXL=');
	assert.equal(layer.raster, h.target.raster, 'live layer raster must update with lossless codec upgrade');
	assert.equal(h.ctx._rapierPaintLayerValid(true), true, 'live layer must remain valid after background JXL upgrade');
});
