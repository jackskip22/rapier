import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import * as RapierLedger from '../kit/rapier-ledger.mjs';
import * as Paint from './paint.mjs';
import * as Brushes from './brushes.mjs';
import * as AgentPaint from './agent-paint.mjs';

const codec = Paint.createPaintPNGCodec();
const paintToolSrc = readFileSync(new URL('./paint-tool.js', import.meta.url), 'utf8');

function createHarness() {
	const workers = [];
	class SharedTestWorker {
		constructor(url) {
			this.url = url;
			this.terminated = false;
			this.messages = [];
			workers.push(this);
		}
		postMessage(msg) {
			assert.equal(this.terminated, false);
			const copy = structuredClone(msg);
			this.messages.push(copy);
			if (copy.cancel) return;
			const run = async () => {
				const raster = copy.stored ? codec.encode(copy.px) : await codec.compressed(copy.px);
				const shown = copy.stored ? await codec.compressed(copy.px) : null;
				if (!this.terminated) this.onmessage?.({data: {id: copy.id, raster, shown}});
			};
			setTimeout(() => void run(), 1);
		}
		terminate() {
			this.terminated = true;
		}
	}
	let nextShape = 0;
	const revoked = [];
	const ctx = vm.createContext({
		RapierLedger,
		RapierStorage: {scope: ''},
		RAPIER_DRAW_ICON_WRAP: s => s,
		RapierDrawPaint: Paint,
		RapierDrawBrushes: Brushes,
		RapierDrawAgentPaint: AgentPaint,
		RapierDrawCore: {RAPIER_DRAW_RASTER_MAX: 8388608, RAPIER_DRAW_RASTER_TOTAL: 25165824},
		Worker: SharedTestWorker,
		Blob,
		URL: {
			createObjectURL: () => 'blob:paint-png-' + (workers.length + 1),
			revokeObjectURL: url => revoked.push(url),
		},
		performance,
		setTimeout,
		clearTimeout,
		Uint8ClampedArray,
		Uint8Array,
		cancelAnimationFrame() {},
		requestAnimationFrame: fn => setTimeout(fn, 0),
		_rapierDrawState: {
			open: true,
			session: 1,
			gesture: null,
			markerPress: null,
			paintLayer: null,
			paintSetting: false,
			undoStack: [],
			redoStack: [],
			recipe: {shapes: [], canvas: {w: 400, h: 300}},
		},
		_rapierDrawSelection: () => [],
		_rapierDrawSetSelection: () => {},
		_rapierDrawRenderHistory: () => {},
		_rapierDrawRenderAll: () => {},
		_rapierDrawRenderShapes: () => {},
		_rapierDrawUpdateMenu: () => {},
		_rapierDrawSnapshot: () => {},
		_rapierDrawSealHistory: () => ({}),
		_rapierDrawGrowCanvas: () => null,
		_rapierDrawNextId: () => 'shape-' + (++nextShape),
		_rapierDrawShapeById: id => ctx._rapierDrawState.recipe.shapes.find(s => s.id === id) || null,
		_rapierDrawHistoryCopy: v => structuredClone(v),
		remapRefractionRecipeSources: () => {},
		showToast: msg => { throw new Error('Unexpected toast: ' + msg); },
		window: {},
		document: {addEventListener() {}, hidden: false},
		globalThis: null,
	});
	ctx.globalThis = ctx;
	vm.runInContext(paintToolSrc, ctx);
	return {ctx, workers, revoked};
}

function makeLayer(index, w = 32, h = 24) {
	const data = new Uint8ClampedArray(w * h * 4);
	for (let p = 0; p < w * h; p++) {
		const at = p * 4;
		data[at] = (p * 5 + index * 19) & 255;
		data[at + 1] = ((p >> 2) + index * 37) & 255;
		data[at + 2] = (p * 11 + index * 7) & 255;
		data[at + 3] = p % 5 === 0 ? 0 : 210;
	}
	const box = {x0: 0, y0: 0, x1: w - 1, y1: h - 1};
	return {
		data,
		layer: {
			id: null,
			mode: 'paint',
			scale: 3,
			origin: [0, 0],
			brushId: 'rapier/pen',
			session: 1,
			surface: {
				id: index + 1,
				width: w,
				height: h,
				revision: 1,
				settled: true,
				failure: null,
				bounds: () => box,
				sync: async () => {},
				drop: () => {},
				takeReplay: () => null,
				peekReplay: () => [],
				readRGBA8: async () => ({width: w, height: h, data: new Uint8ClampedArray(data)}),
				readBounds: async () => ({
					box,
					pixels: {width: w, height: h, data: new Uint8ClampedArray(data)},
					meta: {revision: 1, width: w, height: h, toothOX: 0, toothOY: 0},
				}),
			},
		},
	};
}

test('layer PNG encoding reuses one shared worker across layers with identical bytes out and terminates on Draw close', async () => {
	const {ctx, workers, revoked} = createHarness();
	for (let i = 0; i < 6; i++) {
		const {data, layer} = makeLayer(i);
		ctx._rapierDrawState.paintLayer = layer;
		const job = ctx._rapierPaintEncodeRevision(layer, true);
		await job.promise;
		const shape = ctx._rapierDrawShapeById(layer.id);
		assert.ok(shape?.raster);
		const expected = await codec.compressed({width: 32, height: 24, data});
		assert.equal(shape.raster, expected);
		const decoded = await codec.decode(shape.raster);
		assert.deepEqual(decoded.data, data);
		ctx._rapierPaintFinishClose(layer);
	}
	assert.equal(workers.length, 1);
	assert.equal(workers[0].terminated, false);
	assert.equal(revoked.length, 0);

	const {data: snapData, layer: snapLayer} = makeLayer(99);
	ctx._rapierDrawState.paintLayer = snapLayer;
	const snapshot = ctx._rapierPaintLayerSnapshot(true);
	assert.ok(snapshot?.encode);
	const snapRaster = await snapshot.encode();
	assert.equal(snapRaster, await codec.compressed({width: 32, height: 24, data: snapData}));
	assert.equal(workers.length, 1);
	ctx._rapierPaintFinishClose(snapLayer);

	ctx._rapierDrawState.open = false;
	ctx._rapierPaintTrimHistory();
	assert.equal(workers[0].terminated, true);
	assert.equal(revoked.length, 1);
});
