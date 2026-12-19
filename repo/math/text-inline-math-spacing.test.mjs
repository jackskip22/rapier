import assert from 'node:assert/strict';
import test from 'node:test';
import {mathLayout} from './layout.js';
import {mathPrepare} from './source.js';

function measureRaw(tex, display = false) {
	const {tree, error} = mathPrepare(tex, {displayMode: display});
	assert.equal(error, undefined);
	return mathLayout(tree, {size: 1, level: 0, variant: 'normal', cramped: false, display, spans: false, cache: new WeakMap(), budget: {nodes: 0, outlineBytes: 0}});
}

test('inline math inside \\text isolates inner class spacing to match LuaTeX width', () => {
	const dollar = measureRaw('\\text{a $\\dots$ b}');
	const cdotsDollar = measureRaw('\\text{a $\\cdots$ b}');
	const cdotsParen = measureRaw('\\text{a \\(\\cdots\\) b}');
	assert.ok(Math.abs(dollar.w - 2.725662) < 0.003, `unexpected width ${dollar.w}`);
	assert.ok(Math.abs(cdotsDollar.w - 2.498667) < 0.003, `unexpected cdots width ${cdotsDollar.w}`);
	assert.ok(Math.abs(cdotsParen.w - cdotsDollar.w) < 1e-6, `unexpected paren cdots width ${cdotsParen.w}`);
});
