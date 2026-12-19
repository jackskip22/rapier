import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {declarations} from './check-satellite-support.mjs';
import {frontmatterEngine} from './witnesses/_frontmatter-engine.mjs';
import {_rapierKeepSourceTildes} from '../editor/typed-blocks.mjs';
import * as RapierRenderSanitizer from '../kit/render-sanitize.mjs';
import {createRequire} from 'node:module';

const {JSDOM} = createRequire(import.meta.url)('jsdom');
const engineSource = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
const NAMES = ['_rapierReconcileMarkdownEditRaw', '_rapierInkStrays', '_rapierInkSourceMarkers', '_rapierSpanStrays', '_rapierFinishSanitizedBlock', '_rapierFromLfProjection', '_rapierNormalizeSourceNewlines', '_rapierSharedRuns'];
const program = declarations(engineSource, NAMES.filter(name => engineSource.includes('function ' + name)));

function reconciler() {
	const base = frontmatterEngine();
	base.open('x');
	base.rapier.document.docKind = 'markdown';
	const window = new JSDOM('<!doctype html><html><body></body></html>').window;
	const context = Object.assign(base.context, {
		window, document: window.document, Node: window.Node, DOMParser: window.DOMParser, RapierRenderSanitizer,
		_rapierMarkdownEnvironment: () => ({}), _rapierKeepSourceTildes,
		renderBlock: raw => base.context.md.render(String(raw || ''), {}),
		RAPIER_CALLOUT_TYPES: new Set(['NOTE']), _rapierRenderModule: () => ({_rapierApplyBlockDirection() {}}),
	});
	context.globalThis = context;
	vm.runInContext(program, context);
	return (previous, edited) => context._rapierReconcileMarkdownEditRaw(previous, edited);
}

test('typing next to an entity, an escape, or a backslash keeps the source spelling of the other words', () => {
	const run = reconciler();
	assert.equal(run('R&amp;D and cats', 'R&D and cats!'), 'R&amp;D and cats!');
	assert.equal(run('5 \\*3 apples', '5 *3 apples!'), '5 \\*3 apples!');
	assert.equal(run('path C:\\dir here', 'path C:\\dir here!'), 'path C:\\dir here!');
});

test('two separate edits keep the spelling of the words between and around them', () => {
	const run = reconciler();
	assert.equal(run('R&amp;D met 5 \\*3 apples', 'R&D met now 5 *3 apples!'), 'R&amp;D met now 5 \\*3 apples!');
});
