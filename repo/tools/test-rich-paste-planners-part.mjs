// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';
import * as plainPaste from '../editor/plain-paste.mjs';
import {PARTS} from './parts.mjs';
import {unpackGroup} from './packed-group.mjs';
import {importMarkdown} from './probes/docx-roundtrip-dom.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function topDeclaredNames(source, sourceType = 'script') {
	const names = [];
	const ids = pattern => pattern.type === 'Identifier' ? [pattern.name]
		: pattern.type === 'ObjectPattern' ? pattern.properties.flatMap(row => ids(row.value || row.argument))
		: pattern.type === 'ArrayPattern' ? pattern.elements.filter(Boolean).flatMap(ids)
		: pattern.type === 'AssignmentPattern' ? ids(pattern.left) : pattern.type === 'RestElement' ? ids(pattern.argument) : [];
	for (const node of acorn.parse(source, {ecmaVersion: 'latest', sourceType}).body) {
		if (node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') names.push(node.id.name);
		else if (node.type === 'VariableDeclaration') for (const row of node.declarations) names.push(...ids(row.id));
	}
	return names;
}

function unwrapEngineBody(source) {
	const open = "const _rapierShellPort = (function () {\n'use strict';\n";
	const close = "\nreturn shellPort;\n\n})();\n";
	const from = source.indexOf(open);
	const to = source.lastIndexOf(close);
	assert.ok(from >= 0 && to > from, 'editor/engine.js must open and close its one IIFE');
	return source.slice(from + open.length, to);
}

function extractFunctions(source, names) {
	const body = source.includes('_rapierShellPort') ? unwrapEngineBody(source) : source;
	const ast = acorn.parse(body, {ecmaVersion: 'latest', sourceType: 'script'});
	const byName = new Map();
	for (const node of ast.body) {
		if (node.type === 'FunctionDeclaration' && node.id?.name) {
			byName.set(node.id.name, body.slice(node.start, node.end));
		}
	}
	const visit = node => {
		if (!node || typeof node !== 'object') return;
		if (node.type === 'FunctionExpression' && node.id?.name && !byName.has(node.id.name)) {
			byName.set(node.id.name, 'function ' + body.slice(node.id.start, node.end));
		}
		for (const key of Object.keys(node)) {
			const child = node[key];
			if (Array.isArray(child)) child.forEach(visit);
			else if (child && typeof child.type === 'string') visit(child);
		}
	};
	if (names.some(name => !byName.has(name))) visit(ast);
	return names.map(name => {
		assert.ok(byName.has(name), 'Expected function ' + name);
		return byName.get(name);
	}).join('\n\n');
}

const MOVED_PLANNERS = [
	'_rapierClipboardInertBlocks',
	'_clipboardReadRange',
	'_rapierCapturePasteContext',
	'_rapierBeforeBlockPasteContext',
	'_rapierPasteContextIsCurrent',
	'_rapierMarkdownRowsFitDocument',
	'_rapierBuildPastePlan',
	'_rapierRenderPastePlan',
	'_rapierPreparePastePlan',
	'_rapierCommitPasteModel',
	'_rapierFinalizePasteCommit',
	'_rapierPasteEndsInTable',
	'_rapierPasteEndsInPicture',
	'_rapierOpenPasteCaret',
	'_rapierCommitPastePlan',
	'_rapierMountPastePlan',
	'_rapierCommitPastePlanAsync',
	'_rapierReplaceRangeWithBlocks',
	'_rapierReplaceRangeWithMarkdown',
	'_rapierRunLargePaste',
	'_rapierRunLargeSourcePaste',
];

test('rich, clipboard range, and large paste planners live in editor/paste.js and move their HTML sinks out of core', () => {
	const engineBody = unwrapEngineBody(fs.readFileSync(path.join(ROOT, 'editor/engine.js'), 'utf8'));
	const tablesBody = fs.readFileSync(path.join(ROOT, 'editor/tables.js'), 'utf8');
	const imagetoolsBody = fs.readFileSync(path.join(ROOT, 'editor/imagetools.js'), 'utf8');
	const pasteBody = fs.readFileSync(path.join(ROOT, 'editor/paste.js'), 'utf8');

	const engineNames = new Set(topDeclaredNames(engineBody));
	const tablesNames = new Set(topDeclaredNames(tablesBody));
	const imagetoolsNames = new Set(topDeclaredNames(imagetoolsBody));
	const pasteNames = new Set(topDeclaredNames(pasteBody));

	assert.deepEqual([...pasteNames].filter(name => engineNames.has(name) || tablesNames.has(name) || imagetoolsNames.has(name)), [],
		'zero duplicate declarations across engine.js, tables.js, imagetools.js, and paste.js');

	for (const fn of MOVED_PLANNERS) {
		assert.equal(pasteNames.has(fn), true, fn + ' must live in editor/paste.js');
		assert.equal(engineNames.has(fn), false, fn + ' must not remain in editor/engine.js');
	}
	assert.equal(imagetoolsNames.has('_rapierPasteRasterImage'), true, '_rapierPasteRasterImage stays owned by editor/imagetools.js');

	const sinks = JSON.parse(fs.readFileSync(path.join(ROOT, 'security/html-sinks.json'), 'utf8'));
	const engineSinks = sinks.sinks['editor/engine.js'] || {};
	const pasteSinks = sinks.sinks['editor/paste.js'] || {};
	for (const sink of ['cloneFull', 'fullBlockClone', '_rapierRenderPastePlan', '_rapierPreparePastePlan']) {
		assert.ok(Object.hasOwn(pasteSinks, sink), sink + ' sink must be owned by editor/paste.js');
		assert.equal(Object.hasOwn(engineSinks, sink), false, sink + ' sink must not remain on editor/engine.js');
	}
});

test('lib-turndown and createTurndown stay in core and a first tap into a block starts editing at once with no part fetch', () => {
	const buildSrc = fs.readFileSync(path.join(ROOT, 'tools/build.mjs'), 'utf8');
	assert.match(buildSrc, /const textVendorIds = \['lib-dompurify', 'lib-turndown', 'lib-markdownit'\];/,
		'tools/build.mjs must keep lib-turndown in core textVendorIds');

	const pastePart = PARTS.find(part => part.id === 'paste');
	assert.ok(pastePart, 'PARTS must register paste');
	assert.deepEqual(pastePart.vendors || [], [], 'paste part must not move lib-turndown out of core');

	const engineRaw = fs.readFileSync(path.join(ROOT, 'editor/engine.js'), 'utf8');
	const engineNames = new Set(topDeclaredNames(unwrapEngineBody(engineRaw)));
	const pasteNames = new Set(topDeclaredNames(fs.readFileSync(path.join(ROOT, 'editor/paste.js'), 'utf8')));
	assert.equal(engineNames.has('createTurndown'), true, 'createTurndown must stay in editor/engine.js');
	assert.equal(pasteNames.has('createTurndown'), false, 'createTurndown must not move to editor/paste.js');

	const slice = extractFunctions(engineRaw, [
		'_rapierVendorsReady',
		'_isTableBlock',
		'_tableInfo',
		'_tableSplitRow',
		'_tableIsSeparator',
		'_tableLf',
		'enterBlockEdit',
		'_rapierRememberDocumentSelection',
	]);

	const partFetches = [];
	const makeClassList = initial => {
		const set = new Set(initial);
		return {
			add(...items) { items.forEach(item => set.add(item)); },
			remove(...items) { items.forEach(item => set.delete(item)); },
			toggle(name, force) {
				const on = force === undefined ? !set.has(name) : Boolean(force);
				if (on) set.add(name); else set.delete(name);
				return on;
			},
			contains: name => set.has(name),
		};
	};

	const editorBlocks = {
		id: 'editor-blocks',
		getBoundingClientRect: () => ({top: 0, bottom: 800, height: 800}),
	};
	const textNode = {
		nodeType: 3,
		length: 17,
		isConnected: true,
		parentElement: null,
	};
	const readPara = {tagName: 'P', textContent: 'Welcome to Rapier'};
	const readDiv = {
		firstChild: readPara,
		querySelector: () => null,
	};
	const editPara = {
		nodeType: 1,
		tagName: 'P',
		firstChild: textNode,
		textContent: 'Welcome to Rapier',
		closest: sel => (sel === '#editor-blocks' ? editorBlocks : sel === '.block-wrapper' ? wrapper : null),
	};
	textNode.parentElement = editPara;

	let focusedHost = null;
	let openedRecord = null;
	let placedRange = null;
	let selectionCollapsed = true;

	const editDiv = {
		firstChild: editPara,
		innerHTML: '<p>Welcome to Rapier</p>',
		textContent: 'Welcome to Rapier',
		isConnected: true,
		querySelectorAll: () => [],
		querySelector: () => null,
		closest: sel => (sel === '#editor-blocks' ? editorBlocks : sel === '.block-wrapper' ? wrapper : null),
	};
	const wrapper = {
		isConnected: true,
		dataset: {blockId: '1'},
		classList: makeClassList(['block-wrapper']),
		getBoundingClientRect: () => ({top: 40, bottom: 88, height: 48}),
		querySelector: sel => (sel === ':scope > .block-read' ? readDiv : null),
		closest: sel => (sel === '#editor-blocks' ? editorBlocks : sel === '.block-wrapper' ? wrapper : null),
	};
	const paragraphBlock = {
		id: 1,
		type: 'paragraph',
		raw: 'Welcome to Rapier',
		rendered: '<p>Welcome to Rapier</p>',
	};
	const tableWrapper = {
		isConnected: true,
		dataset: {blockId: '2'},
		classList: makeClassList(['block-wrapper', 'block-wrapper--table']),
		getBoundingClientRect: () => ({top: 120, bottom: 200, height: 80}),
		querySelector: () => null,
	};
	const tableBlock = {
		id: 2,
		type: 'table',
		raw: '| A | B |\n| --- | --- |\n| 1 | 2 |',
		rendered: '<table></table>',
	};

	const liveSelection = {
		get anchorNode() { return textNode; },
		get isCollapsed() { return selectionCollapsed; },
		rangeCount: 0,
		removeAllRanges() { this.rangeCount = 0; placedRange = null; },
		addRange(range) { this.rangeCount = 1; placedRange = range; },
	};

	const ctx = vm.createContext({
		Node: {TEXT_NODE: 3, ELEMENT_NODE: 1},
		turndown: null,
		_rapierPastePart: null,
		_rapierNotesPart: null,
		_rapierBootstrapRuntime: {complete: true, failed: false},
		RapierLexer: {stored: () => true},
		rapier: {
			access: {readOnly: false},
			bindingTransition: {busy: false},
			sourceTransition: {busy: false},
			undo: {applying: false},
			identity: {epoch: 1},
			document: {docKind: 'markdown', blocks: [paragraphBlock, tableBlock]},
			view: {mode: 'read', activeBlockId: null, activeWrapper: null, lastActiveBlockId: null},
		},
		document: {
			activeElement: editorBlocks,
			getElementById: id => (id === 'editor-blocks' ? editorBlocks : null),
			createRange: () => ({
				startContainer: editDiv,
				endContainer: editDiv,
				selectNodeContents(node) { this.startContainer = node; this.endContainer = node; },
				setStart(node) { this.startContainer = node; this.endContainer = node; },
				collapse() {},
			}),
		},
		window: {
			getSelection: () => liveSelection,
		},
		_rapierRunStoredVendors: async () => {},
		_rapierRenderModule: () => ({
			_rapierInstallSanitizeHooks() {},
			escapeRapierHtmlText: text => String(text),
		}),
		createTurndown: () => ({turndown: html => importMarkdown(html)}),
		initMarkdownIt() {},
		_rapierUiFailBoot(msg, err) { throw err || new Error(msg); },
		_rapierReadOnlyBlocked: () => false,
		_rapierPageBorderBlock: () => false,
		_rapierPictureOnlyBlock: () => false,
		_rapierPictureLeadBlock: () => false,
		_rapierCaptureEditorViewport: () => ({scrollTop: 0}),
		_rapierRestoreEditorViewport() {},
		_leaveOtherEditingBlocks(nextWrapper) {
			if (wrapper !== nextWrapper && wrapper.classList.contains('block-wrapper--editing')) {
				wrapper.classList.remove('block-wrapper--editing');
			}
			return true;
		},
		_rapierAttachSharedEditHost: () => editDiv,
		_rapierEnsureTypingModel: () => ({session: 0}),
		rapierSetMode(next) { ctx.rapier.view.mode = next; },
		_nodeInside: (root, child) => root === editDiv && (child === editDiv || child === editPara || child === textNode),
		_blockUsesRawEditor: () => '',
		_rapierIsDiagramFence: () => false,
		_rapierLockRawEditGeometry() {},
		_rapierAdoptReadProjection() {},
		_rapierBlankLineRaw: () => false,
		_rapierPrepareSemanticEditProjection() {},
		_rapierEnsureEditLineBox() {},
		_setBlockEditability(el, on) { el.contentEditable = on ? 'true' : 'false'; },
		_rapierSyncSectionMoveHandle() {},
		_rapierResetEditHistoryBurst() {},
		_syncEmptyClass() {},
		_rapierFocusEditingHost(el) { focusedHost = el; },
		_rapierSettleCaretIntoText() {},
		_rapierNudgeCaretOffSealed() {},
		_rapierRecordEditOpening(el, w) { openedRecord = {el, w}; },
		_rapierSetCaretFromPoint: () => false,
		_setCursorCharOffset(el, offset) { placedRange = {el, offset}; },
		_rapierScheduleRestoreCursor() {},
		_rapierBlockWrapperById: id => (id === 1 ? wrapper : id === 2 ? tableWrapper : null),
		_rapierPartAvailable: id => id === 'paste' || id === 'tables',
		_rapierPartReady: id => {
			partFetches.push(id);
			return new Promise(() => {});
		},
		RapierParts: {
			has: id => id === 'paste' || id === 'tables',
			need: id => {
				partFetches.push(id);
				return Promise.resolve();
			},
		},
	});
	ctx.globalThis = ctx;
	vm.runInContext(slice, ctx);

	return ctx._rapierVendorsReady().then(bootOk => {
		assert.equal(bootOk, true);
		assert.ok(ctx.turndown, '_rapierVendorsReady must initialize turndown in core');
		assert.deepEqual(partFetches, [], 'booting core vendors must not fetch any part');

		const opened = ctx.enterBlockEdit(paragraphBlock, wrapper, {charOffset: 17});
		assert.equal(opened, editDiv, 'first tap into a block must return editDiv synchronously at once');
		assert.equal(wrapper.classList.contains('block-wrapper--editing'), true, 'block wrapper enters editing state immediately');
		assert.equal(editDiv.contentEditable, 'true', 'shared edit host becomes editable immediately');
		assert.equal(focusedHost, editDiv, 'shared edit host receives focus immediately');
		assert.equal(ctx.rapier.view.mode, 'edit', 'view switches to edit synchronously');
		assert.equal(ctx.rapier.view.activeBlockId, 1);
		assert.equal(editDiv._rapierHistoryBaselineRaw, 'Welcome to Rapier');
		assert.deepEqual(openedRecord, {el: editDiv, w: wrapper});
		assert.deepEqual(placedRange, {el: editDiv, offset: 17});

		selectionCollapsed = true;
		ctx._rapierRememberDocumentSelection();
		assert.deepEqual(partFetches, [], 'first tap and collapsed typing selectionchange must fetch zero parts');

		assert.equal(ctx._rapierPastePart, null);
		assert.equal(ctx.turndown.turndown('<p>Welcome to Rapier. Typed <strong>immediately</strong>.</p>'),
			'Welcome to Rapier. Typed **immediately**.',
			'core turndown serializes typed block HTML immediately without loading paste');
		assert.deepEqual(partFetches, [], 'serializing typed words must fetch zero parts');

		selectionCollapsed = false;
		ctx._rapierRememberDocumentSelection();
		assert.deepEqual(partFetches, ['paste'], 'non-collapsed range selection warms paste for Copy/Cut');

		partFetches.length = 0;
		const tableOpened = ctx.enterBlockEdit(tableBlock, tableWrapper, {clientX: 20, clientY: 140});
		assert.equal(tableOpened, null);
		assert.equal(wrapper.classList.contains('block-wrapper--editing'), false, 'open paragraph block closes at once when tapping cold table');
		assert.deepEqual(partFetches, ['tables'], 'cold table tap fetches only tables');
	});
});

test('short plain source paste stays in core while cold selectionless, WYSIWYG, and >=128 KB source pastes hold for paste part and replay in order', async () => {
	const engineSource = fs.readFileSync(path.join(ROOT, 'editor/engine.js'), 'utf8');
	const slice = extractFunctions(engineSource, [
		'_rapierReadRangeToClipboard',
		'_rapierCanAdoptPasteTarget',
		'_rapierLinesAllowDelimitedTable',
		'_rapierPlainMayNeedRichPaste',
		'_rapierMarkdownPayloadNeedsPart',
		'_rapierPlainCorePastePayload',
		'_rapierResolvePastePayload',
		'_readPastePayload',
		'_rapierClipboardCarriedMarkdown',
		'_rapierPastePayloadHasText',
		'_rapierShouldPasteRaster',
		'_rapierPastePayloadWeight',
		'_rapierValidateSourceInsertion',
		'_rapierPasteTextIntoSource',
		'_rapierSourcePasteNeedsPart',
		'_rapierTableCellPasteNeedsPart',
		'_rapierInlineWhitespacePayload',
		'_rapierReplayQueuedPaste',
		'_rapierDrainQueuedPastes',
		'_rapierHoldSourcePasteForPart',
		'_rapierHoldRenderedPasteForPart',
		'_rapierApplyPaste',
	]);

	let partLoads = 0;
	let adoptedCalls = 0;
	let releasePart;
	let partGate = new Promise(resolve => { releasePart = resolve; });
	const appliedWysiwyg = [];
	const appliedLargeSource = [];

	const textarea = {
		value: 'Seed: ',
		selectionStart: 6,
		selectionEnd: 6,
		selectionDirection: 'none',
		focus() {},
		setSelectionRange(s, e, d = 'none') {
			this.selectionStart = s;
			this.selectionEnd = e;
			this.selectionDirection = d;
		},
		setRangeText(text, start, end) {
			this.value = this.value.slice(0, start) + text + this.value.slice(end);
			this.selectionStart = this.selectionEnd = start + text.length;
		},
		dispatchEvent() { return true; },
	};
	const wrapper = {dataset: {blockId: '1'}};
	const editDiv = {
		contentEditable: 'true',
		closest: sel => (sel === '.block-wrapper' ? wrapper : sel === '#editor-blocks' ? editDiv : null),
	};
	const liveRange = {};

	class FakeInputEvent {
		constructor(type, init = {}) {
			this.type = type;
			Object.assign(this, init);
		}
	}

	let activeElement = textarea;
	let selectionLess = false;
	const ctx = vm.createContext({
		InputEvent: FakeInputEvent,
		_RAPIER_LARGE_PASTE_CHARS: 128,
		...plainPaste,
		_rapierPastePart: null,
		RapierTextCodec: {normalizeDocument() {}, maxDocumentBytes: 64 * 1024 * 1024},
		rapier: {
			access: {readOnly: false},
			document: {
				docKind: 'markdown',
				blocks: [{id: 1, type: 'paragraph', raw: 'Hello'}],
				source: { get length() { return textarea.value.length; } },
			},
			revision: {settled: 1},
			view: {mode: 'source'},
			undo: {applying: false, flushTypingBurst() {}},
			composition: {block: false, source: false},
		},
		_rapierTransactionRuntime: {compound: false},
		_rapierEditingRuntime: {pasteJob: null, inputPasteReceipts: new WeakMap()},
		_rapierHeavyWindowed: () => false,
		_rapierHeavyRuntime: {
			restoreSelection() {},
			selection: ta => ({start: ta.selectionStart, end: ta.selectionEnd, direction: ta.selectionDirection}),
		},
		_rapierSelectionOwnsDocument: () => false,
		_rapierAbsPos: pos => pos,
		_rapierMutationStamp: () => ({token: 1}),
		_rapierMutationStampIsCurrent: stamp => stamp?.token === 1,
		_rapierMutationBarrierActive: () => Boolean(ctx._rapierEditingRuntime.pasteJob),
		_rapierReadOnlyBlocked: () => false,
		_rapierClipboardOutsideDocument: () => false,
		_rapierPasteIntoOpenMath: () => false,
		_rapierRasterClipboardFile: () => null,
		_rapierSetPasteBusy(job) { ctx._rapierEditingRuntime.pasteJob = job; },
		_rapierClearPasteBusy(job) { if (ctx._rapierEditingRuntime.pasteJob === job) ctx._rapierEditingRuntime.pasteJob = null; },
		_rapierNotesPart: null,
		_nodeAsElement: n => n,
		_activeBlockEditContext: () => (!selectionLess && activeElement === editDiv ? {editDiv, wrapper, block: ctx.rapier.document.blocks[0]} : null),
		_editorHostEl: () => editDiv,
		_resolvePasteTarget: () => selectionLess
			? {activeEdit: null, wrapper: null, selection: null, range: null}
			: {
				activeEdit: editDiv,
				wrapper,
				selection: {rangeCount: 1, getRangeAt: () => liveRange},
				range: liveRange,
			},
		_rapierAdoptPasteTarget: () => {
			assert.ok(ctx._rapierPastePart, '_rapierAdoptPasteTarget must only run after paste part has loaded');
			adoptedCalls++;
			selectionLess = false;
			return editDiv;
		},
		_rangeIntersectsEditor: () => false,
		_rapierPasteCaretInCode: () => '',
		_rapierPastedSvgSource: () => '',
		_rapierCaretBetweenBlocks: () => null,
		_rapierCaretBeforeLeadingPictureAt: () => false,
		_rangeSelectedWrappers: () => [wrapper],
		_rangeBoundaryWrapper: () => wrapper,
		_rapierSelectionIsBackward: () => false,
		_rapierCurrentSelectionTarget: () => ({kind: 'block-range', startBlockId: 1, endBlockId: 1, start: 0, end: 0}),
		_rapierCaptureStableTargetRecord: target => (target ? {target} : null),
		_rapierRestorePasteTarget: () => ({range: liveRange}),
		_rapierPasteUrlOverSelection: () => false,
		_rapierPartReady: async id => {
			assert.equal(id, 'paste');
			partLoads++;
			await partGate;
			ctx._rapierPastePart = {
				readRange: (_r, clip) => { clip?.setData('text/markdown', '**part**'); return {html: '', markdown: '**part**', plain: 'part'}; },
				foldPictures() {},
				resolvePayload: value => ({kind: 'markdown', markdown: String(value.html || value.plain || ''), plainText: false}),
				runLargePaste: async (_record, value) => {
					appliedWysiwyg.push(value.html || value.plain);
					return true;
				},
				runLargeSourcePaste: async (_ev, value, ta) => {
					appliedLargeSource.push(value.plain.length);
					ta.setRangeText(value.plain, ta.selectionStart, ta.selectionEnd);
					return true;
				},
			};
			return true;
		},
		document: {
			getElementById: id => (id === 'source-textarea' ? textarea : null),
			get activeElement() { return activeElement; },
		},
		window: {
			getSelection: () => ({rangeCount: 1, getRangeAt: () => liveRange}),
		},
		showToast(msg) { throw new Error('Unexpected toast: ' + msg); },
		srAnnounce() {},
	});
	ctx.globalThis = ctx;
	vm.runInContext(slice, ctx);

	const makePasteEvent = (target, plain, html = '') => ({
		target,
		defaultPrevented: false,
		preventDefault() { this.defaultPrevented = true; },
		clipboardData: {
			getData(type) {
				if (type === 'text/plain') return plain;
				if (type === 'text/html') return html;
				return '';
			},
		},
	});

	assert.equal(ctx._rapierApplyPaste(makePasteEvent(textarea, 'quick plain')), true);
	assert.equal(textarea.value, 'Seed: quick plain');
	assert.equal(partLoads, 0, 'short plain source paste must not load paste part');

	const bigPlain = 'x'.repeat(160);
	assert.equal(ctx._rapierSourcePasteNeedsPart({plain: bigPlain, html: '', markdown: ''}, null, textarea), true);
	const bigPromise = ctx._rapierApplyPaste(makePasteEvent(textarea, bigPlain));
	assert.equal(partLoads, 1, 'large source paste requests paste part');
	releasePart();
	await bigPromise;
	assert.deepEqual(appliedLargeSource, [160]);

	const copied = new Map();
	const copyOut = ctx._rapierReadRangeToClipboard(liveRange, {setData: (k, v) => copied.set(k, v)});
	assert.equal(copyOut.markdown, '**part**');
	assert.equal(copied.get('text/markdown'), '**part**');

	ctx._rapierPastePart = null;
	partGate = new Promise(resolve => { releasePart = resolve; });
	activeElement = editDiv;
	selectionLess = true;
	ctx.rapier.view.mode = 'read';

	const ev1 = makePasteEvent(editDiv, 'First block', '<p><strong>First</strong> block</p>');
	const p1 = ctx._rapierApplyPaste(ev1);
	assert.equal(ev1.defaultPrevented, true, 'cold selectionless paste prevents default immediately');
	assert.equal(adoptedCalls, 0, 'cold selectionless paste waits for paste before adopting block edit target');
	const p2 = ctx._rapierApplyPaste(makePasteEvent(editDiv, 'Second block', ''));
	assert.deepEqual(appliedWysiwyg, [], 'both pastes wait while paste part loads');
	assert.equal(partLoads, 2);

	releasePart();
	await Promise.all([p1, p2]);
	assert.equal(adoptedCalls, 1, 'selectionless paste adopts target once paste is ready');
	assert.deepEqual(appliedWysiwyg, ['<p><strong>First</strong> block</p>', 'Second block']);
});

test('_rapierBuildPastePlan in editor/paste.js joins inline boundaries and merges trailing matching list items', () => {
	const pasteSource = fs.readFileSync(path.join(ROOT, 'editor/paste.js'), 'utf8');
	const engineSource = fs.readFileSync(path.join(ROOT, 'editor/engine.js'), 'utf8');
	const slice = [
		extractFunctions(engineSource, ['_tableLf', '_tableSplitRow', '_tableIsSeparator', '_isTableBlock', '_isRawInlineSafe', '_joinInlineMarkdownParts', '_rapierEndsInWords', '_rapierHeadingMergeSuffix', '_rapierEmptyBlockFillGap']),
		extractFunctions(pasteSource, ['_rapierMarkdownRowsFitDocument', '_rapierBuildPastePlan']),
	].join('\n\n');

	const startBlock = {id: 10, type: 'paragraph', raw: 'Hello world', order: 1, leading: null};
	const nextListBlock = {id: 11, type: 'bullet_list', raw: '- item two', order: 2, leading: '\n\n'};
	const ctx = vm.createContext({
		TextEncoder,
		_RAPIER_HEADING_MARKER_RE: /^ {0,3}#{1,6}[ \t]+/,
		RapierTextCodec: {maxDocumentBytes: 64 * 1024 * 1024},
		rapier: {
			document: {
				frontmatter: '',
				markdownPrefix: '',
				markdownTail: '',
				blocks: [startBlock, nextListBlock],
			},
			identity: {nextBlockId: 20},
			semantic: {references: new Map()},
		},
		_rapierWholeBlock: () => false,
		_rapierIsRuleBlock: () => false,
		_rapierBlockSeparator: () => '\n\n',
		_rapierHistoryBlock: b => ({id: b.id, raw: b.raw}),
		_rapierReferenceNeutralRows: () => true,
		_rapierBuildReferenceIndex: () => new Map(),
		_rapierMarkdownBodyFromRows: () => '',
	});
	ctx.globalThis = ctx;
	vm.runInContext(slice, ctx);

	const context = {
		startIndex: 0,
		replaceCount: 1,
		startBlock,
		endBlock: startBlock,
		prefixRaw: 'Hello ',
		suffixRaw: '',
		suffixWhole: false,
		blocksBefore: [{id: 10, raw: 'Hello world'}],
	};
	const plan = ctx._rapierBuildPastePlan(context, [
		{raw: '**brave**', type: 'paragraph', leading: null},
		{raw: '- item one', type: 'bullet_list', leading: '\n\n'},
	]);
	assert.ok(plan);
	assert.equal(plan.blocks.length, 2);
	assert.equal(plan.blocks[0].raw, 'Hello **brave**');
	assert.equal(plan.blocks[1].raw, '- item one\n- item two', 'trailing list item joins adjacent matching list block');
	assert.equal(plan.context.replaceCount, 2, 'merged list block extends replaceCount');
});

test('built artifacts keep lib-turndown in core rapier.html, omit inline parts, and carry planners in parts/rapier-paste-*.txt', () => {
	const partsDir = path.join(ROOT, 'parts');
	if (!fs.existsSync(partsDir)) return;
	const pasteFiles = fs.readdirSync(partsDir).filter(file => file.startsWith('rapier-paste-') && file.endsWith('.txt'));
	if (!pasteFiles.length) return;

	const page = fs.readFileSync(path.join(ROOT, 'rapier.html'), 'utf8');
	assert.deepEqual(page.match(/id="rapier-part-[a-z0-9-]*"/g) || [], [], 'rapier.html must have zero inline rapier-part-* elements');
	assert.ok(page.includes('RAPIER_VENDOR_SPAN turndown-7.2.4.es2024.min.js'), 'rapier.html must keep turndown-7.2.4.es2024.min.js in core');

	const runtimeMatch = /<script type="application\/rapier-runtime" id="rapier-editor-runtime">([\s\S]*?)<\/script>/.exec(page);
	assert.ok(runtimeMatch, 'rapier.html must carry rapier-editor-runtime');
	const runtimeDecoded = Buffer.from(unpackGroup(runtimeMatch[1]).bytes).toString('utf8');
	assert.equal(runtimeDecoded.includes('The composing note has no complete paste context.'), true, 'core runtime keeps _rapierFoldCompositionClones delegate');
	assert.equal(runtimeDecoded.includes('runLargeSourcePaste:'), false, 'core runtime must not define paste part surface');

	const pasteRaw = fs.readFileSync(path.join(partsDir, pasteFiles[0]), 'utf8');
	assert.equal(pasteRaw.includes('turndown-7.2.4.es2024.min.js'), false, 'paste part must not carry turndown vendor');
	const pasteDecoded = Buffer.from(unpackGroup(pasteRaw).bytes).toString('utf8');
	for (const prop of ['readRange:', 'captureContext:', 'contextIsCurrent:', 'buildPlan:', 'replaceRangeWithMarkdown:', 'runLargePaste:', 'runLargeSourcePaste:']) {
		assert.equal(pasteDecoded.includes(prop), true, prop + ' must be exported by built paste part');
	}

	const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
	assert.ok(sw.includes(pasteFiles[0]), 'sw.js SHELL_PARTS must list built paste part');
});
