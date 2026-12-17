// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import acorn from '../agent/vendor/acorn.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

function loadPinchFns() {
	const src = readFileSync(resolve(repoRoot, 'draw/draw.js'), 'utf8');
	const ast = acorn.parse(src, {ecmaVersion: 'latest', sourceType: 'script'});
	const names = new Set(['_rapierDrawTryBeginPinch', '_rapierDrawPromoteHeldTouchToPinch']);
	const found = [];
	for (const n of ast.body) if (n.type === 'FunctionDeclaration' && names.has(n.id?.name)) found.push(src.slice(n.start, n.end));
	assert.equal(found.length, 2, 'pinch and heldPress two-finger promotion functions must exist');
	return {code: found.join('\n'), src};
}

test('pinch takeover on an async-pending paint gesture marks gesture.paint.discarded and heldPress promotes a second touch to pinch', () => {
	const {code, src} = loadPinchFns();
	let released = 0;
	const paintObj = {pending: true, discarded: false};
	const state = {
		open: true,
		pointerId: 1,
		secondPointerId: null,
		pointerScreen: [100, 120],
		gesture: {kind: 'paint', tool: 'paint', selection: [], pointerType: 'touch', paint: paintObj},
		canvasTouches: new Map(),
		svgRoot: {
			setPointerCapture() {},
			releasePointerCapture() {},
		},
		heldPress: null,
	};
	const ctx = vm.createContext({
		Math, Number, Array, Object, Map, Set, clearTimeout() {},
		_rapierDrawState: state,
		_rapierDrawTool: () => 'paint',
		_rapierDrawSelection: () => [],
		_rapierDrawSetSelection() {},
		_rapierPaintReleaseStroke: (_, cancel) => { if (cancel) released++; },
		_rapierDrawHidePressRing() {},
		_rapierDrawEndMarquee() {},
		_rapierDrawClearLivePaint() {},
		_rapierDrawResetStrokeBuffer() {},
		_rapierDrawSurfacePoint: e => [e.clientX, e.clientY, 0, 0.5],
		_rapierDrawView: () => ({x: 0, y: 0, w: 390, h: 600}),
		_rapierDrawRestoreRecipe: r => r,
		_rapierDrawRenderAll() {},
		_rapierPaintShowLive() {},
		_rapierDrawPaintGuides() {},
		_rapierDrawFinishText: () => true,
	});
	vm.runInContext(code, ctx);

	ctx._rapierDrawTryBeginPinch({pointerId: 2, pointerType: 'touch', clientX: 180, clientY: 120, preventDefault() {}});
	assert.equal(released, 1);
	assert.equal(paintObj.discarded, true, 'gesture.paint.discarded must be set on pinch takeover');
	assert.equal(state.gesture.kind, 'zoom');

	state.gesture = null;
	state.pointerId = null;
	state.secondPointerId = null;
	state.canvasTouches = new Map();
	state.heldPress = {down: {pointerId: 10, pointerType: 'touch', clientX: 80, clientY: 140}, moves: [], up: null};
	const promoted = ctx._rapierDrawPromoteHeldTouchToPinch(
		{pointerId: 11, pointerType: 'touch', clientX: 175, clientY: 145, preventDefault() {}},
		state.canvasTouches,
		false
	);
	assert.equal(promoted, true);
	assert.equal(state.heldPress, null, 'heldPress cleared so Finger #1 never replays as a stroke');
	assert.equal(state.canvasTouches.size, 2, 'both fingers registered in canvasTouches');
	assert.equal(state.gesture?.kind, 'zoom', 'two-finger zoom/pan active immediately');
	assert.match(src, /_rapierDrawPromoteHeldTouchToPinch\(evt,\s*canvasTouches,\s*nativeChrome\)/);
});
