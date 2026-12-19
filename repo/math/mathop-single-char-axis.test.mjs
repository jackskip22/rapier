import assert from 'node:assert/strict';
import test from 'node:test';
import {mathLayout} from './layout.js';
import {mathPrepare} from './source.js';

function measureRaw(tex, display = false) {
	const {tree, error} = mathPrepare(tex, {displayMode: display});
	assert.equal(error, undefined);
	return mathLayout(tree, {size: 1, level: 0, variant: 'normal', cramped: false, display, spans: false, cache: new WeakMap(), budget: {nodes: 0, outlineBytes: 0}});
}

test('single-character \\mathop centers vertically on the math axis while multi-char and \\operatorname stay baseline-aligned', () => {
	const single = measureRaw('\\mathop{A}');
	assert.ok(Math.abs((single.h - single.d) / 2 - 0.25) < 0.01, `expected axis center 0.25, got h=${single.h}, d=${single.d}`);
	const expr = measureRaw('a\\dots\\mathop{A}b');
	assert.ok(Math.abs(expr.h - 0.694) < 0.005, `unexpected expr.h ${expr.h}`);
	assert.ok(Math.abs(expr.d - 0.108) < 0.015, `unexpected expr.d ${expr.d}`);
	const multi = measureRaw('\\mathop{AB}');
	assert.ok(multi.d < 0.03, `multi-char mathop should not shift: d=${multi.d}`);
	const opname = measureRaw('\\operatorname{A}');
	assert.ok(opname.d < 0.03, `operatorname should not shift: d=${opname.d}`);
});
