import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

function parseTaskCheckboxLeftExpr(css) {
	const idx = css.indexOf('& input[type="checkbox"]');
	assert.ok(idx >= 0);
	const block = css.slice(idx, idx + 900);
	const m = /\bleft:\s*calc\(([^;]+)\);/.exec(block);
	assert.ok(m);
	return m[1].trim();
}

function evalLeftPx(expr, unitPx) {
	const space5 = 2 * unitPx;
	const taskBox = Math.min(24, Math.max(14, 0.92 * unitPx));
	const jsExpr = expr
		.replaceAll('var(--md-task-box)', String(taskBox))
		.replaceAll('var(--md-space-5)', String(space5))
		.replaceAll('px', '');
	const inputLeft = Function('return (' + jsExpr + ');')();
	const outerStrokeFromColumn = space5 - 16 + inputLeft + (24 - (5 / 9) * taskBox);
	const rightStrokeFromColumn = outerStrokeFromColumn + (10 / 9) * taskBox;
	return {taskBox, space5, inputLeft, outerStrokeFromColumn, rightStrokeFromColumn};
}

test('task-list checkbox outer left stroke aligns with column left edge without clipping across Page mode font sizes', () => {
	const specCss = readFileSync(new URL('./markdown-style.css', import.meta.url), 'utf8');

	const expr = parseTaskCheckboxLeftExpr(specCss);
	for (const unitPx of [14, 16, 18, 20, 22, 26]) {
		const m = evalLeftPx(expr, unitPx);
		assert.ok(m.outerStrokeFromColumn >= -0.01, `unit=${unitPx}px clipped at ${m.outerStrokeFromColumn}px`);
		assert.ok(m.outerStrokeFromColumn <= 0.5, `unit=${unitPx}px shifted too far right: ${m.outerStrokeFromColumn}px`);
		assert.ok(m.rightStrokeFromColumn < m.space5, `unit=${unitPx}px intruded into text start`);
	}
});
