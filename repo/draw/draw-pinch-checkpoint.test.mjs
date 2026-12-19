import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import acorn from '../agent/vendor/acorn.mjs';
import {createLocalPaintClient} from './paint-worker.mjs';
import {createPaintPNGCodec} from './paint-png.mjs';
import {decodePaintRaster} from './agent-paint.mjs';
import {makeTool, curve} from '../tools/witnesses/_paint-live.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

function extractDecls(src, names) {
	const wanted = new Set(names);
	const ast = acorn.parse(src, {ecmaVersion: 'latest', sourceType: 'script'});
	const out = [];
	for (const n of ast.body) {
		if (n.type === 'FunctionDeclaration' && wanted.has(n.id?.name)) out.push(src.slice(n.start, n.end));
		else if (n.type === 'VariableDeclaration' && n.declarations.some(d => wanted.has(d.id?.name))) out.push(src.slice(n.start, n.end));
	}
	return out.join('\n');
}

function blendOver(dst, src, dx, dy, sw, dw, dh) {
	const sh = src.length / (sw * 4);
	for (let y = 0; y < sh; y++) {
		const ty = dy + y;
		if (ty < 0 || ty >= dh) continue;
		for (let x = 0; x < sw; x++) {
			const tx = dx + x;
			if (tx < 0 || tx >= dw) continue;
			const si = (y * sw + x) * 4, di = (ty * dw + tx) * 4;
			const sa = src[si + 3] / 255, da = dst[di + 3] / 255;
			if (!sa) continue;
			const oa = sa + da * (1 - sa);
			for (let c = 0; c < 3; c++) {
				dst[di + c] = Math.round((src[si + c] * sa + dst[di + c] * da * (1 - sa)) / oa);
			}
			dst[di + 3] = Math.round(oa * 255);
		}
	}
}

test('two-finger pinch in and out on a Paint layer turns off live overlay and matches the painting pixel for pixel', async () => {
	const W = 160, H = 120;
	const codec = createPaintPNGCodec();
	const pieceA = {width: 80, height: 80, data: new Uint8ClampedArray(80 * 80 * 4)};
	const pieceB = {width: 80, height: 80, data: new Uint8ClampedArray(80 * 80 * 4)};
	for (let y = 0; y < 80; y++) {
		for (let x = 0; x < 80; x++) {
			const i = (y * 80 + x) * 4;
			pieceA.data[i] = 210; pieceA.data[i + 1] = 45; pieceA.data[i + 2] = 75; pieceA.data[i + 3] = 150;
			pieceB.data[i] = 35; pieceB.data[i + 1] = 120; pieceB.data[i + 2] = 220; pieceB.data[i + 3] = 150;
		}
	}
	const rasterA = codec.encode(pieceA);
	const rasterB = codec.encode(pieceB);

	const expected = new Uint8ClampedArray(W * H * 4);
	for (let i = 0; i < expected.length; i += 4) { expected[i] = 255; expected[i + 1] = 255; expected[i + 2] = 255; expected[i + 3] = 255; }
	blendOver(expected, pieceA.data, 20, 20, 80, W, H);
	blendOver(expected, pieceB.data, 60, 20, 80, W, H);

	const overlayPixels = new Uint8ClampedArray(W * H * 4);
	blendOver(overlayPixels, pieceA.data, 20, 20, 80, W, H);
	blendOver(overlayPixels, pieceB.data, 60, 20, 80, W, H);

	const makeGroup = () => {
		const attrs = new Map();
		return {
			hasAttribute: k => attrs.has(k),
			getAttribute: k => attrs.get(k) ?? null,
			setAttribute: (k, v) => attrs.set(k, String(v)),
			removeAttribute: k => attrs.delete(k),
		};
	};
	const groupA = makeGroup(), groupB = makeGroup();
	const liveCanvas = {width: W, height: H, data: overlayPixels, style: {visibility: 'hidden'}, addEventListener() {}};
	const view = {x: 0, y: 0, k: 1};
	const layer = {
		id: 'p1', mode: 'paint', gpuDisplay: true, displayReady: true,
		liveWanted: false, liveRequest: false, decoding: null, firstDisplay: null, dryFinishing: false,
		retire: ['p2'], raster: rasterA, canvas: liveCanvas,
		mount: {remove() {}, setAttribute() {}, removeAttribute() {}, closest: () => null},
		surface: {gone: false, failure: null, wetState: false, width: W, height: H, endStroke() {}, sync: async () => {}},
	};
	const shapes = [
		{id: 'p1', recognized: 'paint', raster: rasterA, geom: {cx: 60, cy: 60, w: 80, h: 80}},
		{id: 'p2', recognized: 'paint', raster: rasterB, geom: {cx: 100, cy: 60, w: 80, h: 80}},
	];
	const state = {
		open: true, session: 1, tool: 'paint', view,
		recipe: {canvas: {w: W, h: H}, shapes, strokes: []},
		undoStack: [], redoStack: [], paintLayer: layer,
		pointerId: 1, secondPointerId: null, pointerScreen: [45, 60], secondPointerScreen: null,
		pointerPos: [45, 60, 0, 0.5], secondPointerPos: null, gesture: null, canvasTouches: new Map(),
		svg: {querySelector: sel => sel === '[data-shape-id="p1"]' ? groupA : sel === '[data-shape-id="p2"]' ? groupB : null},
		svgRoot: {setPointerCapture() {}, releasePointerCapture() {}},
	};

	const drawSrc = readFileSync(resolve(repoRoot, 'draw/draw.js'), 'utf8');
	const paintSrc = readFileSync(resolve(repoRoot, 'draw/paint-tool.js'), 'utf8');
	const code = [
		extractDecls(paintSrc, ['RAPIER_WATER_CAPTURE', '_rapierPaintLayer', '_rapierPaintRevisionLayers', '_rapierPaintOverlayLost', '_rapierPaintShowLive', '_rapierPaintReleaseStroke']),
		extractDecls(drawSrc, ['RAPIER_DRAW_ZOOM_MIN', 'RAPIER_DRAW_ZOOM_MAX', 'RAPIER_DRAW_DOUBLE_TAP_DIST_PX', 'RAPIER_DRAW_DOUBLE_TAP_DIST_TOUCH_PX', '_rapierDrawTryBeginPinch', '_rapierDrawApplyZoom', '_rapierDrawEndGesture', '_rapierDrawOnPointerMove', '_rapierDrawOnPointerUp']),
	].join('\n');

	const ctx = vm.createContext({
		Math, Number, Array, Object, Map, Set, Promise, String, JSON,
		clearTimeout() {}, cancelAnimationFrame() {}, URL: {revokeObjectURL() {}},
		_rapierDrawState: state, _rapierDrawTool: () => state.tool, _rapierDrawSelection: () => [],
		_rapierDrawSetSelection() {}, _rapierDrawShapeById: id => shapes.find(s => s.id === id) || null,
		_rapierDrawRestoreRecipe: r => r, _rapierDrawView: () => state.view, _rapierDrawViewBase: () => ({w: W, h: H}),
		_rapierDrawPointerGeometry: () => ({rect: {left: 0, top: 0, width: W, height: H}, vb: {x: state.view.x, y: state.view.y, width: W / state.view.k, height: H / state.view.k}}),
		_rapierDrawSurfacePoint: e => [e.clientX, e.clientY, 0, 0.5],
		_rapierDrawDist: (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]),
		_rapierDrawPerimeter: () => 0, _rapierDrawCameraMove() {}, _rapierDrawUpdateHandles() {},
		_rapierDrawRenderAll() {}, _rapierDrawPaintGuides() {}, _rapierDrawEndMarquee() {},
		_rapierDrawClearLivePaint() {}, _rapierDrawHidePressRing() {}, _rapierDrawResetStrokeBuffer() {},
		_rapierPaintHeadHide() {}, _rapierPaintDropNextSheet() {}, _rapierPaintDropSnapshots() {},
		_rapierPaintReleaseSurface() {}, _rapierPaintTrimHistory() {},
		_rapierPaintMountLive: () => layer.mount, _rapierPaintPlaceLive() {},
		_rapierPaintRepaintAll(l = layer) { l.displayReady = true; ctx._rapierPaintShowLive(l.liveWanted, l); },
		_rapierPaintScheduleDry() {},
	});
	ctx.globalThis = ctx;
	vm.runInContext(code, ctx);

	ctx._rapierPaintShowLive(true, layer);
	state.gesture = {
		kind: 'paint', tool: 'paint', selection: [], pointerType: 'touch', origin: [45, 60], scale: 1,
		paint: {pending: false, discarded: false},
		paintRollback: {layer, props: {id: 'p1', raster: rasterA, retire: ['p2']}, previousStroke: null, pixels: 1, recipe: state.recipe, undo: [], redo: [], view: {...state.view}},
	};

	ctx._rapierDrawTryBeginPinch({pointerId: 2, pointerType: 'touch', clientX: 115, clientY: 60, preventDefault() {}});
	ctx._rapierDrawOnPointerMove({pointerId: 1, pointerType: 'touch', clientX: 25, clientY: 60, stopPropagation() {}, preventDefault() {}});
	ctx._rapierDrawOnPointerMove({pointerId: 2, pointerType: 'touch', clientX: 135, clientY: 60, stopPropagation() {}, preventDefault() {}});
	ctx._rapierDrawOnPointerMove({pointerId: 1, pointerType: 'touch', clientX: 45, clientY: 60, stopPropagation() {}, preventDefault() {}});
	ctx._rapierDrawOnPointerMove({pointerId: 2, pointerType: 'touch', clientX: 115, clientY: 60, stopPropagation() {}, preventDefault() {}});
	ctx._rapierDrawOnPointerUp({pointerId: 2, pointerType: 'touch', clientX: 115, clientY: 60, timeStamp: 200, stopPropagation() {}, preventDefault() {}});
	ctx._rapierDrawOnPointerUp({pointerId: 1, pointerType: 'touch', clientX: 45, clientY: 60, timeStamp: 210, stopPropagation() {}, preventDefault() {}});

	const rendered = new Uint8ClampedArray(W * H * 4);
	for (let i = 0; i < rendered.length; i += 4) { rendered[i] = 255; rendered[i + 1] = 255; rendered[i + 2] = 255; rendered[i + 3] = 255; }
	if (!groupA.hasAttribute('data-paint-live')) blendOver(rendered, (await decodePaintRaster(rasterA)).data, 20, 20, 80, W, H);
	if (!groupB.hasAttribute('data-paint-live')) blendOver(rendered, (await decodePaintRaster(rasterB)).data, 60, 20, 80, W, H);
	if (layer.canvas.style.visibility !== 'hidden') blendOver(rendered, layer.canvas.data, 0, 0, W, W, H);

	let diffPixels = 0;
	for (let i = 0; i < expected.length; i += 4) {
		if (rendered[i] !== expected[i] || rendered[i + 1] !== expected[i + 1] || rendered[i + 2] !== expected[i + 2] || rendered[i + 3] !== expected[i + 3]) diffPixels++;
	}
	assert.equal(layer.liveRequest, false);
	assert.equal(layer.liveWanted, false);
	assert.equal(layer.canvas.style.visibility, 'hidden');
	assert.equal(groupA.hasAttribute('data-paint-live'), false);
	assert.equal(diffPixels, 0);
});

test('reopening a document with a painted layer caches checkpoint and first Undo takes no longer than second', async () => {
	const CW = 600, CH = 450, SCALE = 2, W = CW * SCALE, H = CH * SCALE;
	const px = {width: W, height: H, data: new Uint8ClampedArray(W * H * 4)};
	for (let i = 0; i < px.data.length; i += 4) {
		px.data[i] = (i * 13) & 255; px.data[i + 1] = (i * 7 + 40) & 255; px.data[i + 2] = (i * 3 + 90) & 255; px.data[i + 3] = 255;
	}
	const raster = createPaintPNGCodec().encode(px);

	async function runSession() {
		const client = createLocalPaintClient();
		const tool = makeTool({file: resolve(repoRoot, 'draw/paint-tool.js'), client, canvas: {w: CW, h: CH}});
		Object.assign(tool.ctx, {_rapierDrawPaintGuides() {}, _rapierDrawHumanChanged() {}});
		tool.state.paintBrush = 'rapier/pen';
		tool.state.recipe.shapes.push({
			id: 'p1', stroke: null, recognized: 'paint', asDrawn: false, brush: 'ink', style: null,
			geom: {cx: CW / 2, cy: CH / 2, w: CW, h: CH}, raster,
			paint: {brush: 'rapier/pen', px: [W, H], scale: SCALE},
		});
		tool.ctx._rapierPaintWarmTarget();
		for (let i = 0; i < 400 && !tool.ctx._rapierPaintLayer(); i++) {
			if (tool.state.paintRehydrateTask) await tool.state.paintRehydrateTask;
			else await new Promise(r => setTimeout(r, 5));
		}
		await tool.settle();
		const reopenedLayer = tool.ctx._rapierPaintLayer();
		assert.ok(reopenedLayer);
		assert.equal(reopenedLayer.checkpoint?.revision, reopenedLayer.surface.revision);
		assert.equal(reopenedLayer.checkpoint?.raster, raster);
		assert.equal(reopenedLayer.published?.revision, reopenedLayer.surface.revision);
		assert.equal(reopenedLayer.published?.raster, raster);
		const snap = tool.ctx._rapierPaintLayerSnapshot(true);
		assert.equal(snap?.raster, raster);
		assert.equal(snap?.encode, null);

		await tool.stroke({brush: 'rapier/pen', size: 36, points: curve(100, 100, 320, 150, 12)});
		const tFirst = performance.now();
		await tool.ctx._rapierDrawUndo();
		const firstUndoMs = performance.now() - tFirst;
		assert.equal(tool.state.recipe.shapes[0].raster, raster);

		await tool.ctx._rapierDrawUndo(true);
		await tool.stroke({brush: 'rapier/pen', size: 36, points: curve(100, 240, 320, 290, 12)});
		const tSecond = performance.now();
		await tool.ctx._rapierDrawUndo();
		const secondUndoMs = performance.now() - tSecond;
		await client.close();
		return {firstUndoMs, secondUndoMs};
	}

	const samples = [];
	for (let i = 0; i < 3; i++) samples.push(await runSession());
	const median = arr => arr.slice().sort((a, b) => a - b)[1];
	const firstMedian = median(samples.map(s => s.firstUndoMs));
	const secondMedian = median(samples.map(s => s.secondUndoMs));
	assert.ok(firstMedian <= secondMedian * 1.15 + 5, `first Undo (${firstMedian.toFixed(2)}ms) exceeded second Undo (${secondMedian.toFixed(2)}ms)`);
});
