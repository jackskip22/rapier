// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import acorn from '../agent/vendor/acorn.mjs';
import * as core from './core.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

function loadDrawFns(names) {
	const src = readFileSync(resolve(repoRoot, 'draw/draw.js'), 'utf8');
	const ast = acorn.parse(src, {ecmaVersion: 'latest', sourceType: 'script'});
	const wanted = new Set(names), snippets = [];
	for (const n of ast.body) {
		if (n.type === 'FunctionDeclaration' && wanted.has(n.id?.name)) snippets.push(src.slice(n.start, n.end));
	}
	return snippets.join('\n');
}

test('drawing strokes snapshot pointer geometry once per unchanged view and skip shape hit-testing outside select and erase', () => {
	let rectReads = 0, hitCalls = 0;
	const state = {
		open: true, session: 1, tool: 'brush', seq: 1, selected: [], smooth: 0, nib: 4, geomEpoch: 0,
		menu: {hidden: true},
		live: {style: {}, classList: {toggle() {}}, setAttribute() {}},
		recipe: {
			version: core.RAPIER_DRAW_VERSION, canvas: {w: 400, h: 300},
			strokes: [{pts: [[10, 50, 0, 0.5], [90, 50, 1, 0.5]]}],
			shapes: [{id: 's1', recognized: 'ink', stroke: 0, asDrawn: true, brush: 'ink', cut: true, smooth: 0}],
		},
		handles: [],
		svgRoot: {
			getBoundingClientRect: () => { rectReads++; return {left: 0, top: 0, width: 400, height: 300}; },
			viewBox: {baseVal: {x: 0, y: 0, width: 400, height: 300}},
			setPointerCapture() {}, releasePointerCapture() {},
		},
	};
	const ctx = vm.createContext({
		...core, console, Math, Number, Array, Object, Set, Map,
		_rapierDrawState: state,
		RAPIER_DRAW_TOOLS: ['select', 'brush', 'pen', 'paint', 'water', 'shape', 'text', 'erase'],
		RAPIER_DRAW_ERASE_MIN_LEN: 4,
		RAPIER_DRAW_DOUBLE_TAP_DIST_TOUCH_PX: 32,
		RAPIER_DRAW_DOUBLE_TAP_DIST_PX: 12,
		RAPIER_DRAW_MOVE_THRESHOLD_PX: 8,
		clearTimeout() {}, setTimeout: () => 0,
		_rapierDrawNativeChrome: () => false,
		_rapierDrawFlushGeometry() {},
		_rapierPaintFlushRevision() {},
		_rapierPaintBrushId: () => 'rapier/oil',
		_rapierPaintMode: () => false,
		_rapierPaintTarget: () => null,
		_rapierDrawFinishText: () => true,
		_rapierDrawPointerGeometry: () => ({rect: state.svgRoot.getBoundingClientRect(), vb: state.svgRoot.viewBox.baseVal}),
		_rapierDrawSurfacePoint: (evt, geom) => {
			const g = geom || ctx._rapierDrawPointerGeometry();
			return [evt.clientX - g.rect.left, evt.clientY - g.rect.top, evt.timeStamp || 0, evt.pressure ?? 0.5];
		},
		_rapierDrawViewTransform: () => ({scale: 1}),
		_rapierDrawHitSlop: () => 4,
		_rapierDrawHitShape: () => { hitCalls++; return 's1'; },
		_rapierDrawPointInShapeFill: () => false,
		_rapierDrawShapeBBox: () => ({minX: 10, minY: 45, maxX: 90, maxY: 55}),
		_rapierDrawLabelHandleAt: () => null,
		_rapierDrawSoloBox: () => false,
		_rapierDrawShowPressRing() {},
		_rapierDrawArmHold() {},
		_rapierDrawBeginMarquee() {},
		_rapierDrawPaintMarquee() {},
		_rapierDrawLeanMarkChanged: () => true,
		_rapierDrawRenderAll() {},
		_rapierDrawSelection: () => state.selected,
		_rapierDrawSetSelection: ids => { state.selected = ids; },
		_rapierDrawShapeById: id => state.recipe.shapes.find(s => s.id === id),
		_rapierDrawResetStrokeBuffer: p => { state.stroke = p ? [p] : []; },
		_rapierDrawAppendStrokePoint: p => state.stroke.push(p),
		_rapierDrawEraseRadius: () => 5,
		_rapierDrawPaintLive() {},
		_rapierDrawNoteStroke() {},
		_rapierDrawPaintGuides() {},
		_rapierDrawHidePressRing() {},
		_rapierDrawUpdateMenu() {},
		_rapierDrawMarkSelection() {},
	});
	vm.runInContext(loadDrawFns(['_rapierDrawTool', '_rapierDrawOnPointerDown', '_rapierDrawOnPointerMove']), ctx);

	const mkEvt = (x, y, t) => ({
		pointerId: 1, pointerType: 'pen', button: 0, buttons: 1, clientX: x, clientY: y,
		pressure: 0.6, timeStamp: t, target: {closest: () => null}, preventDefault() {}, stopPropagation() {},
	});
	ctx._rapierDrawOnPointerDown(mkEvt(30, 40, 10));
	assert.equal(hitCalls, 0, 'brush pointerdown must skip _rapierDrawHitShape');
	for (let i = 1; i <= 40; i++) ctx._rapierDrawOnPointerMove(mkEvt(30 + i * 4, 45, 10 + i * 8));
	assert.equal(rectReads, 1, '40 pointermove samples under unchanged view read bounding rect once');

	state.geomEpoch++;
	ctx._rapierDrawOnPointerMove(mkEvt(200, 50, 400));
	assert.equal(rectReads, 2, 'geomEpoch bump refreshes geometry once');

	state.tool = 'select';
	state.pointerId = null;
	state.gesture = null;
	ctx._rapierDrawOnPointerDown(mkEvt(30, 50, 500));
	assert.equal(hitCalls, 1, 'select tool still hit-tests shapes on pointerdown');
});
