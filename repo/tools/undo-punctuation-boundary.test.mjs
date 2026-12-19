import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import acorn from '../agent/vendor/acorn.mjs';
import {declarations} from './check-satellite-support.mjs';

const PUNCTUATION = ['。', '、', '！', '？', '،', '؟', '।', '.', '!', '?'];
const LETTERS = ['あ', '漢', 'ب', 'क', 'a'];

function findNestedFunction(source, targetName) {
	const ast = acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'script'});
	let found = null;
	const walk = node => {
		if (!node || typeof node !== 'object' || found) return;
		if (node.type === 'FunctionDeclaration' && node.id?.name === targetName) {
			found = source.slice(node.start, node.end);
			return;
		}
		for (const value of Object.values(node)) {
			if (Array.isArray(value)) value.forEach(walk);
			else if (value && typeof value.type === 'string') walk(value);
		}
	};
	walk(ast);
	assert.ok(found, 'Missing function ' + targetName);
	return found;
}

test('non-Latin sentence punctuation triggers Undo word-boundary checkpoints in WYSIWYG and Source view', () => {
	const engineSrc = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
	const flatFnSrc = findNestedFunction(engineSrc, '_scheduleFlatHistoryBoundary');

	const timers = [];
	const ctx = vm.createContext({
		String, Number, Math, RegExp, Boolean,
		setTimeout: (fn, delay) => {
			const handle = {fn, delay};
			timers.push(handle);
			return handle;
		},
		clearTimeout: () => {},
		_rapierNow: () => 1000,
		_rapierCheckpointEdit: () => {},
	});
	ctx.globalThis = ctx;

	vm.runInContext(
		declarations(engineSrc, ['_rapierAtomicHistoryBoundary', '_rapierScheduleEditCheckpoint']) + '\n' +
		'let _imeComposing = false, _burstStartSel = {start: 0, end: 0}, _burstHasText = true, _burstStartedAt = 1000, _burstChars = 2, _burstBoundaryPending = false, _flatHistoryTimer = null;\n' +
		'function _closeFlatBurst() {}\n' +
		flatFnSrc + '\n' +
		'globalThis.__runFlat = event => { _burstBoundaryPending = false; _scheduleFlatHistoryBoundary(event); return _burstBoundaryPending; };\n',
		ctx,
	);

	for (const mark of PUNCTUATION) {
		timers.length = 0;
		const editDiv = {
			textContent: '言葉',
			querySelectorAll: () => [],
			_rapierHistoryHasText: true,
			_rapierHistoryBurstChars: 2,
			_rapierHistoryBurstStartedAt: 1000,
			_rapierHistoryBoundaryPending: false,
		};
		ctx._rapierScheduleEditCheckpoint(editDiv, {inputType: 'insertText', data: mark});
		assert.equal(editDiv._rapierHistoryBoundaryPending, true, 'WYSIWYG boundary expected for ' + mark);
		assert.equal(timers.at(-1)?.delay, 120, 'WYSIWYG boundary uses 120 ms delay for ' + mark);

		const flatBoundary = ctx.__runFlat({inputType: 'insertText', data: mark});
		assert.equal(flatBoundary, true, 'Source view boundary expected for ' + mark);
	}

	for (const letter of LETTERS) {
		timers.length = 0;
		const editDiv = {
			textContent: '言葉',
			querySelectorAll: () => [],
			_rapierHistoryHasText: true,
			_rapierHistoryBurstChars: 2,
			_rapierHistoryBurstStartedAt: 1000,
			_rapierHistoryBoundaryPending: false,
		};
		ctx._rapierScheduleEditCheckpoint(editDiv, {inputType: 'insertText', data: letter});
		assert.equal(editDiv._rapierHistoryBoundaryPending, false, 'WYSIWYG letter keeps burst open for ' + letter);
		assert.equal(timers.at(-1)?.delay, 360, 'WYSIWYG letter uses ordinary 360 ms delay for ' + letter);

		const flatBoundary = ctx.__runFlat({inputType: 'insertText', data: letter});
		assert.equal(flatBoundary, false, 'Source view letter keeps burst open for ' + letter);
	}
});
