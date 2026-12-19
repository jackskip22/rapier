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

function loadPalmRuntime() {
	const src = readFileSync(resolve(repoRoot, 'draw/draw.js'), 'utf8');
	const ast = acorn.parse(src, {ecmaVersion: 'latest', sourceType: 'script'});
	const names = new Set(['_rapierDrawTouchContactScale', '_rapierDrawIsPalmTouch', '_rapierDrawNotePenPresence', '_rapierDrawRejectPalmMove']);
	const found = [];
	for (const n of ast.body) if (n.type === 'FunctionDeclaration' && names.has(n.id?.name)) found.push(src.slice(n.start, n.end));
	assert.equal(found.length, 4, 'palm and pen-hover helpers must exist in draw.js');
	let cancelled = 0, released = 0;
	const state = {pencil: false, pointerId: null, gesture: null, heldPress: null};
	const ctx = vm.createContext({
		Math,
		_rapierDrawState: state,
		_rapierPaintReleaseStroke: (_, cancel) => { if (cancel) released++; },
		_rapierDrawCancelGesture: () => { cancelled++; state.gesture = null; state.pointerId = null; },
	});
	vm.runInContext(found.join('\n'), ctx);
	return {ctx, state, counts: () => ({cancelled, released}), src};
}

test('a touch that widens into a palm on pointermove cancels and discards the active stroke without marking', () => {
	const {ctx, state, counts, src} = loadPalmRuntime();
	assert.equal(ctx._rapierDrawIsPalmTouch({pointerType: 'touch', width: 16, height: 16}, false), false);
	assert.equal(ctx._rapierDrawIsPalmTouch({pointerType: 'touch', width: 44, height: 42}, false), true);
	assert.equal(ctx._rapierDrawIsPalmTouch({pointerType: 'touch', width: 56, height: 28}, false), true);
	assert.equal(ctx._rapierDrawIsPalmTouch({pointerType: 'pen', width: 60, height: 60}, false), false);

	const paintObj = {pending: true, discarded: false};
	state.pointerId = 5;
	state.gesture = {kind: 'paint', pointerType: 'touch', paint: paintObj};
	const touches = new Map([[5, {id: 5, screen: [40, 50]}]]);
	const rejected = ctx._rapierDrawRejectPalmMove({
		pointerId: 5, pointerType: 'touch', width: 46, height: 44,
		preventDefault() {}, stopImmediatePropagation() {}, stopPropagation() {},
	}, false, touches);
	assert.equal(rejected, true);
	assert.equal(paintObj.discarded, true);
	assert.equal(counts().released, 1);
	assert.equal(counts().cancelled, 1);
	assert.equal(touches.has(5), false);
	assert.match(src, /_rapierDrawRejectPalmMove\(evt,\s*nativeChrome,\s*canvasTouches\)/);
});

test('stylus hover records state.pencil before pen touchdown', () => {
	const {ctx, state} = loadPalmRuntime();
	assert.equal(state.pencil, false);
	ctx._rapierDrawNotePenPresence({pointerType: 'pen', buttons: 0});
	assert.equal(state.pencil, true);
});

test('an iPhone or iPad finger draws: WebKit gives its contact diameter, so only a hand reads as a palm there', () => {
	const {ctx} = loadPalmRuntime();
	for (const navigator of [{platform: 'iPhone', maxTouchPoints: 5}, {platform: 'iPad', maxTouchPoints: 5}, {platform: 'MacIntel', maxTouchPoints: 5}]) {
		ctx.navigator = navigator;
		assert.equal(ctx._rapierDrawIsPalmTouch({pointerType: 'touch', width: 45.576, height: 45.576}, false), false, navigator.platform);
		assert.equal(ctx._rapierDrawIsPalmTouch({pointerType: 'touch', width: 60, height: 56}, false), false, navigator.platform);
		assert.equal(ctx._rapierDrawIsPalmTouch({pointerType: 'touch', width: 96, height: 90}, false), true, navigator.platform);
		assert.equal(ctx._rapierDrawIsPalmTouch({pointerType: 'touch', width: 112, height: 56}, false), true, navigator.platform);
	}
	for (const navigator of [{platform: 'MacIntel', maxTouchPoints: 0}, {platform: 'Linux armv8l', maxTouchPoints: 5}]) {
		ctx.navigator = navigator;
		assert.equal(ctx._rapierDrawIsPalmTouch({pointerType: 'touch', width: 44, height: 42}, false), true, navigator.platform);
	}
});
