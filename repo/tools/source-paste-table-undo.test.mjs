import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {declarations} from './check-satellite-support.mjs';
import {productionParser} from './witnesses/_markdown-standard-lib.mjs';
import * as mdSpec from '../agent/markdown-spec.mjs';
import * as plainPaste from '../editor/plain-paste.mjs';

function createSourceTablePasteHarness() {
	const engineSrc = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
	const pasteSrc = readFileSync(new URL('../editor/paste.js', import.meta.url), 'utf8');
	const tablesSrc = readFileSync(new URL('../editor/tables.js', import.meta.url), 'utf8');

	const branch = [];
	let cursor = 0;
	let pending = null;
	const toasts = [];

	const textarea = {
		value: '# Notes\n\n',
		selectionStart: 9,
		selectionEnd: 9,
		selectionDirection: 'forward',
		focus() {},
		setSelectionRange(s, e, d = 'forward') {
			this.selectionStart = s;
			this.selectionEnd = e;
			this.selectionDirection = d;
		},
		setRangeText(text, start, end) {
			const normalized = String(text).replace(/\r\n?/g, '\n');
			const before = this.value;
			const after = before.slice(0, start) + normalized + before.slice(end);
			pending = {before, after, selBefore: {start, end}, selAfter: {start: start + normalized.length, end: start + normalized.length}};
			this.value = after;
			this.selectionStart = this.selectionEnd = start + normalized.length;
		},
		dispatchEvent(ev) {
			if (ev.type === 'input' && pending) {
				this._staged = pending;
				pending = null;
			}
			return true;
		},
	};

	const flushTypingBurst = () => {
		if (!textarea._staged) return;
		branch.splice(cursor);
		branch.push(textarea._staged);
		cursor = branch.length;
		textarea._staged = null;
	};

	const rapierUndo = () => {
		flushTypingBurst();
		if (cursor <= 0) return false;
		const step = branch[--cursor];
		textarea.value = step.before;
		textarea.setSelectionRange(step.selBefore.start, step.selBefore.end);
		return true;
	};

	class FakeInputEvent {
		constructor(type, init = {}) {
			this.type = type;
			Object.assign(this, init);
		}
	}

	const ctx = vm.createContext({
		String, Number, Boolean, Array, Set, Map, WeakMap, RegExp, Object, Math, Promise, Error,
		InputEvent: FakeInputEvent,
		...plainPaste,
		md: productionParser(),
		RapierMarkdownSpec: mdSpec,
		turndown: {escape: s => String(s).replace(/([\\`*_{}[\]()#+\-.!|])/g, '\\$1')},
		RapierTextCodec: {normalizeDocument() {}, maxDocumentBytes: 64 * 1024 * 1024},
		rapier: {
			access: {readOnly: false},
			revision: {generation: 1},
			document: {docKind: 'markdown', source: {get length() { return textarea.value.length; }}},
			view: {mode: 'source'},
			composition: {block: false, source: false},
			undo: {
				applying: false,
				branch,
				get cursor() { return cursor; },
				flushTypingBurst,
			},
		},
		rapierUndo,
		_rapierTransactionRuntime: {compound: false},
		_rapierEditingRuntime: {pasteJob: null},
		_rapierHeavyWindowed: () => false,
		_rapierHeavyRuntime: {
			restoreSelection() {},
			selection: ta => ({start: ta.selectionStart, end: ta.selectionEnd, direction: ta.selectionDirection}),
			window: null,
		},
		_rapierSelectionOwnsDocument: () => false,
		_rapierAbsPos: p => p,
		_rapierReadOnlyBlocked: () => false,
		_rapierMutationBarrierActive: () => false,
		_rapierMutationStamp: () => ({token: 1}),
		_rapierMutationStampIsCurrent: s => s?.token === 1,
		_rapierSetPasteBusy() {},
		_rapierClearPasteBusy() {},
		_rapierDrainQueuedPastes: async () => {},
		_rapierYieldUserVisibleWork: async () => {},
		_rapierPasteRefusalWords: () => '',
		_rapierTableArriveNext: () => {},
		_rapierPreparePasteRoot: () => null,
		_rapierPasteHtmlCarriesOnlyWords: () => true,
		_rapierPasteIsWordHtml: () => false,
		_rapierPrepareInkPasteContent: c => c,
		_rapierSourceText: () => textarea.value,
		_rapierPartReady: async () => true,
		document: {activeElement: textarea},
		window: {},
		showToast: (msg, kind, action) => { toasts.push({msg, kind, action}); },
		srAnnounce: () => {},
	});
	ctx.globalThis = ctx;

	vm.runInContext(
		declarations(engineSrc + '\n' + tablesSrc + '\n' + pasteSrc, [
			'_tableEscapeCell',
			'_tableBuildRow',
			'_tableSeparator',
			'_rapierLinesAllowDelimitedTable',
			'_rapierPlainMayNeedRichPaste',
			'_rapierMarkdownPayloadNeedsPart',
			'_rapierPlainCorePastePayload',
			'_rapierResolvePastePayload',
			'_rapierResolveLargePastePayload',
			'_rapierValidateSourceInsertion',
			'_rapierPasteTextIntoSource',
			'_rapierTableDelimitedGrid',
			'_rapierTableFromDelimited',
			'_rapierPasteCellsText',
			'_rapierReusePastedAssets',
			'_rapierResolveRichPastePayload',
			'_rapierResolveRichLargePastePayload',
			'_rapierRunLargeSourcePaste',
		]),
		ctx,
	);

	ctx._rapierPastePart = {
		foldPictures() {},
		noteTableArrival() {},
		resolvePayload: ctx._rapierResolveRichPastePayload,
		resolveLargePayload: ctx._rapierResolveRichLargePastePayload,
		runLargeSourcePaste: ctx._rapierRunLargeSourcePaste,
	};

	return {ctx, textarea, branch, toasts, rapierUndo, flushTypingBurst, reset(val = '# Notes\n\n') {
		textarea.value = val;
		textarea.selectionStart = textarea.selectionEnd = val.length;
		textarea._staged = null;
		pending = null;
		branch.length = 0;
		cursor = 0;
		toasts.length = 0;
	}};
}

test('Source-view delimited table paste commits plain text then Markdown table with Pasted as a table Undo offer', async () => {
	const h = createSourceTablePasteHarness();
	const makeEv = () => ({target: h.textarea, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }});

	h.ctx._rapierPasteTextIntoSource(makeEv(), {plain: 'Name\tScore\nAda\t10', html: '', markdown: ''}, h.textarea);
	h.flushTypingBurst();
	assert.equal(h.textarea.value, '# Notes\n\n| Name | Score |\n| --- | --- |\n| Ada | 10 |');
	assert.equal(h.toasts.length, 1, 'expected Pasted as a table toast in Source view');
	assert.equal(h.toasts[0].msg, 'Pasted as a table');
	assert.equal(h.toasts[0].action?.label, 'Undo');
	assert.equal(h.branch.length, 2, 'expected two Undo steps (plain text then table)');

	h.toasts[0].action.fn();
	assert.equal(h.textarea.value, '# Notes\n\nName\tScore\nAda\t10', 'first Undo reverts table to plain TSV text');

	h.rapierUndo();
	assert.equal(h.textarea.value, '# Notes\n\n', 'second Undo restores pre-paste document');

	h.reset('Intro\n\n');
	await h.ctx._rapierRunLargeSourcePaste(makeEv(), {plain: 'City,Pop\nPerth,2100000', html: '', markdown: ''}, h.textarea);
	assert.equal(h.textarea.value, 'Intro\n\n| City | Pop |\n| --- | --- |\n| Perth | 2100000 |');
	assert.equal(h.toasts.length, 1);
	assert.equal(h.toasts[0].msg, 'Pasted as a table');
	assert.equal(h.branch.length, 2);
	h.toasts[0].action.fn();
	assert.equal(h.textarea.value, 'Intro\n\nCity,Pop\nPerth,2100000', 'large source paste Undo reverts table to plain CSV text');
	h.rapierUndo();
	assert.equal(h.textarea.value, 'Intro\n\n');

	h.reset('```txt\n');
	h.ctx._rapierPasteTextIntoSource(makeEv(), {plain: 'Name\tScore\nAda\t10', html: '', markdown: ''}, h.textarea);
	h.flushTypingBurst();
	assert.equal(h.textarea.value, '```txt\nName\tScore\nAda\t10');
	assert.equal(h.toasts.length, 0, 'inside code fence keeps single-step plain paste without table toast');
	assert.equal(h.branch.length, 1);
});
