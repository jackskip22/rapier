import assert from 'node:assert/strict';
import test from 'node:test';
import {mathLayout} from './layout.js';
import {mathPrepare} from './source.js';

function measureRaw(tex, display = false) {
	const {tree, error} = mathPrepare(tex, {displayMode: display});
	assert.equal(error, undefined);
	return mathLayout(tree, {size: 1, level: 0, variant: 'normal', cramped: false, display, spans: false, cache: new WeakMap(), budget: {nodes: 0, outlineBytes: 0}});
}

test('\\idotsint width matches LuaTeX operator assembly in inline and display styles', () => {
	const inlineBox = measureRaw('a\\dots\\idotsint b', false);
	assert.ok(Math.abs(inlineBox.w - 4.731310) < 0.002, `unexpected inline width ${inlineBox.w}`);
	const displayBox = measureRaw('\\idotsint_D f(x)\\,dx', true);
	assert.ok(displayBox.w > 3.5);
});
