import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {JSDOM} from 'jsdom';
import {declarations} from './check-satellite-support.mjs';
import {productionParser} from './witnesses/_markdown-standard-lib.mjs';
import * as renderMd from '../kit/render-markdown.mjs';
import * as renderSanitize from '../kit/render-sanitize.mjs';
import * as mdMarks from '../spec/md-marks.mjs';
import * as mdSpec from '../agent/markdown-spec.mjs';

function createScriptPlanner() {
	const engineSrc = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
	const planExactSrc = readFileSync(new URL('../editor/plan-exact.js', import.meta.url), 'utf8');
	const dom = new JSDOM('<!doctype html><html><body></body></html>', {url: 'https://rapier.local/rapier.html'});
	const md = productionParser();
	const ctx = vm.createContext({
		String, Number, Boolean, Array, Set, Map, RegExp, Object, Math, JSON,
		document: dom.window.document,
		NodeFilter: dom.window.NodeFilter,
		Node: dom.window.Node,
		Range: dom.window.Range,
		md,
		renderBlock: raw => md.render(String(raw || '')),
		_rapierHighlightColor: value => value || 'default',
		RAPIER_HIGHLIGHT_COLORS: mdSpec.RAPIER_HIGHLIGHT_COLORS,
		globalThis: {
			RapierMarkdownSpec: {...mdSpec, ...mdMarks},
			RapierRenderMarkdown: renderMd,
			RapierRenderSanitize: renderSanitize,
		},
	});
	ctx.globalThis.document = dom.window.document;
	vm.runInContext(
		declarations(engineSrc + '\n' + planExactSrc, [
			'RAPIER_EXACT_MARKS',
			'RAPIER_HTML_MARK_TAG',
			'RAPIER_ZERO_WIDTH_MARK_TOKENS',
			'_rapierTrimProjectionEdgeWhitespace',
			'_rapierZeroWidthTokenAt',
			'_rapierMarkRuns',
			'_rapierHighlightRuns',
			'_rapierRenderedMarkProbe',
			'_rapierOtherSemanticsFingerprint',
			'_rapierHtmlScriptProbe',
			'_rapierPlanHtmlScript',
		]),
		ctx,
	);
	return {plan: ctx._rapierPlanHtmlScript, probe: ctx._rapierHtmlScriptProbe, md};
}

test('subscript and superscript apply and toggle off across bold and highlighted text while preserving semantics', () => {
	const {plan, probe} = createScriptPlanner();

	assert.equal(plan('see https://x.test x', 'x', 'sub', 12, 13), null);
	assert.equal(plan('see https://x.test x', 'x', 'sub', 19, 20), 'see https://x.test <sub>x</sub>');
	assert.equal(plan('[x](https://x.test) and x', 'x', 'sup', 6, 7), '[x](https://x.test) and <sup>x</sup>');

	const cases = [
		{raw: 'H**2**O', words: '2', tag: 'sub', start: 1, end: 2},
		{raw: '**H2O**', words: '2', tag: 'sub', start: 1, end: 2},
		{raw: 'x**2O**', words: '2', tag: 'sup', start: 1, end: 2},
		{raw: '**H2**O', words: '2', tag: 'sub', start: 1, end: 2},
		{raw: 'H==2==O', words: '2', tag: 'sub', start: 1, end: 2},
		{raw: '==H2O==', words: '2', tag: 'sup', start: 1, end: 2},
		{raw: 'H<mark style="background-color:#35c57a">2</mark>O', words: '2', tag: 'sub', start: 1, end: 2},
		{raw: 'x **2** + ==y==', words: '2 + y', tag: 'sup', start: 2, end: 7},
		{raw: '**bold** plain', words: 'ld pl', tag: 'sub', start: 2, end: 7},
		{raw: '==high== plain', words: 'gh pl', tag: 'sup', start: 2, end: 7},
		{raw: '[x **2**](https://x.test)', words: '2', tag: 'sup', start: 2, end: 3},
	];

	for (const item of cases) {
		const wrapped = plan(item.raw, item.words, item.tag, item.start, item.end);
		assert.notEqual(wrapped, null, 'expected script plan for ' + item.raw);
		const afterWrap = probe(wrapped, item.tag);
		assert.ok(afterWrap.runs.some(r => r.start === item.start && r.end === item.end), 'expected exact run after wrap for ' + item.raw);

		const unwrapped = plan(wrapped, item.words, item.tag, item.start, item.end);
		assert.notEqual(unwrapped, null, 'expected unwrap plan for ' + wrapped);
		const afterUnwrap = probe(unwrapped, item.tag);
		assert.equal(afterUnwrap.runs.length, 0, 'expected script run removed after toggle off for ' + item.raw);
		assert.equal(afterUnwrap.text, probe(item.raw, item.tag).text, 'visible text preserved after round-trip for ' + item.raw);
	}
});
