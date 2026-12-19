// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';
import {PARTS} from './parts.mjs';
import * as plainPaste from '../editor/plain-paste.mjs';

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
	return names.map(name => {
		assert.ok(byName.has(name), 'Expected function declaration ' + name);
		return byName.get(name);
	}).join('\n\n');
}

test('PARTS registers paste without fetched so saved copies carry it', () => {
	const pastePart = PARTS.find(part => part.id === 'paste');
	assert.ok(pastePart, 'PARTS must contain paste');
	assert.equal(pastePart.label, 'Paste');
	assert.equal(Boolean(pastePart.fetched), false, 'paste must be carried in saved copies');
	assert.deepEqual(pastePart.scripts, ['editor/paste.js']);

	const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, 'editor/scripts.json'), 'utf8'));
	assert.ok(scripts.includes('editor/paste.js'), 'editor/scripts.json must list editor/paste.js');
});

test('core engine, tables and paste part split cleanly with zero duplicated declarations', () => {
	const engineBody = unwrapEngineBody(fs.readFileSync(path.join(ROOT, 'editor/engine.js'), 'utf8'));
	const tablesBody = fs.readFileSync(path.join(ROOT, 'editor/tables.js'), 'utf8');
	const pasteBody = fs.readFileSync(path.join(ROOT, 'editor/paste.js'), 'utf8');

	const coreNames = new Set([...topDeclaredNames(engineBody), ...topDeclaredNames(tablesBody)]);
	const pasteNames = topDeclaredNames(pasteBody);
	const duplicates = pasteNames.filter(name => coreNames.has(name));
	assert.deepEqual(duplicates, [], 'zero duplicate declarations across core and editor/paste.js');

	const movedGroup4 = [
		'_rapierPasteTextColor',
		'_rapierPasteWordLists',
		'_stripBrowserPasteWrapper',
		'_rapierFoldPastedPictures',
		'_rapierPastedPictureAddress',
		'_rapierLiteralPasteImage',
		'_rapierPasteIsWordHtml',
		'_rapierPreparePasteHtml',
		'_rapierPasteHtmlCarriesOnlyWords',
		'_rapierPrepareInkPasteContent',
		'_rapierPasteCellsText',
		'_rapierPasteSheetTables',
		'_rapierReusePastedAssets',
		'_rapierChunkPasteHtml',
		'_rapierPastedCellsAsTable',
	];
	for (const fn of movedGroup4) {
		assert.ok(pasteNames.includes(fn), fn + ' must live in editor/paste.js');
		assert.equal(coreNames.has(fn), false, fn + ' must not remain declared in core');
	}
});

test('plain paste stays in core while formatted, table and picture payloads route to the paste part', async () => {
	const engineSource = fs.readFileSync(path.join(ROOT, 'editor/engine.js'), 'utf8');
	const slice = extractFunctions(engineSource, [
		'_rapierLinesAllowDelimitedTable',
		'_rapierPlainMayNeedRichPaste',
		'_rapierMarkdownPayloadNeedsPart',
		'_rapierPlainCorePastePayload',
		'_rapierResolvePastePayload',
		'_rapierResolveLargePastePayload',
		'_rapierResolveLargeFlatPastePayload',
		'_rapierSourcePasteNeedsPart',
		'_rapierTableCellPasteNeedsPart',
	]);

	let partLoads = 0;
	const ctx = vm.createContext({
		...plainPaste,
		_rapierPastePart: null,
		rapier: {document: {docKind: 'markdown'}, view: {mode: 'edit'}},
		_rapierHeavyWindowed: () => false,
		_rapierPartReady: async id => {
			assert.equal(id, 'paste');
			partLoads++;
			ctx._rapierPastePart = {
				noteTableArrival() {},
				resolvePayload: value => ({kind: 'rich-sync', markdown: 'RICH:' + (value.html || value.markdown || value.plain), plainText: false}),
				resolveLargePayload: async value => ({kind: 'rich-async', markdown: 'RICH_LARGE:' + (value.html || value.markdown || value.plain), plainText: false}),
				resolveFlatHtml: async html => 'FLAT:' + html,
			};
			return true;
		},
	});
	ctx.globalThis = ctx;
	vm.runInContext(slice, ctx);

	const plainCases = [
		{plain: 'Hello world', html: '', markdown: '', rtf: ''},
		{plain: 'First paragraph, with a comma.\n\nSecond paragraph, still plain prose.', html: '', markdown: '', rtf: ''},
		{plain: 'const x = 1\nconst y = 2\n', html: '<span>const x = 1</span>', markdown: '', rtf: '', insideCode: true},
	];
	for (const sample of plainCases) {
		assert.equal(ctx._rapierMarkdownPayloadNeedsPart(sample), false);
		const syncRes = ctx._rapierResolvePastePayload(sample);
		assert.ok(syncRes);
		const asyncRes = await ctx._rapierResolveLargePastePayload(sample, null);
		assert.deepEqual(asyncRes, syncRes);
	}
	assert.equal(partLoads, 0, 'plain text paste must never request the paste part');

	const richCases = [
		{plain: 'Bold', html: '<strong>Bold</strong>', markdown: '', rtf: ''},
		{plain: 'A\tB\n1\t2', html: '', markdown: '', rtf: ''},
		{plain: '', html: '', markdown: '## Heading', rtf: ''},
	];
	for (const sample of richCases) {
		assert.equal(ctx._rapierMarkdownPayloadNeedsPart(sample), true);
	}
	const resolvedRich = await ctx._rapierResolveLargePastePayload(richCases[0], {queued: []});
	assert.equal(partLoads, 1, 'first rich paste loads the paste part once');
	assert.equal(resolvedRich.markdown, 'RICH_LARGE:<strong>Bold</strong>');
});

test('source pastes arriving while the paste part loads are held and applied in order without loss', async () => {
	const engineSource = fs.readFileSync(path.join(ROOT, 'editor/engine.js'), 'utf8');
	const slice = extractFunctions(engineSource, [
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
		'_rapierReplayQueuedPaste',
		'_rapierDrainQueuedPastes',
		'_rapierHoldSourcePasteForPart',
		'_rapierApplyPaste',
	]);

	let releasePart;
	const partGate = new Promise(resolve => { releasePart = resolve; });

	const textarea = {
		value: 'Start: ',
		selectionStart: 7,
		selectionEnd: 7,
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

	class FakeInputEvent {
		constructor(type, init = {}) {
			this.type = type;
			Object.assign(this, init);
		}
	}

	const ctx = vm.createContext({
		InputEvent: FakeInputEvent,
		_RAPIER_LARGE_PASTE_CHARS: 128 * 1024,
		...plainPaste,
		_rapierPastePart: null,
		RapierTextCodec: {normalizeDocument() {}, maxDocumentBytes: 64 * 1024 * 1024},
		rapier: {
			access: {readOnly: false},
			document: {docKind: 'markdown', source: { get length() { return textarea.value.length; } }},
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
		_rapierPartReady: async () => {
			await partGate;
			ctx._rapierPastePart = {
				foldPictures() {},
				resolvePayload: value => ({
					kind: 'markdown',
					markdown: value.html === '<b>First</b>' ? '**First**' : String(value.plain || ''),
					plainText: false,
				}),
			};
			return true;
		},
		document: {
			getElementById: id => (id === 'source-textarea' ? textarea : null),
			activeElement: textarea,
		},
		window: {},
		showToast(msg) { throw new Error('Unexpected toast: ' + msg); },
		srAnnounce() {},
	});
	ctx.globalThis = ctx;
	vm.runInContext(slice, ctx);

	const makePasteEvent = (plain, html = '') => ({
		target: textarea,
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

	const firstPromise = ctx._rapierApplyPaste(makePasteEvent('First', '<b>First</b>'));
	assert.equal(textarea.value, 'Start: ', 'held rich paste waits for paste part');
	const secondPromise = ctx._rapierApplyPaste(makePasteEvent(' + Second', ''));
	assert.equal(textarea.value, 'Start: ', 'queued paste waits behind held paste');

	releasePart();
	await Promise.all([firstPromise, secondPromise]);
	assert.equal(textarea.value, 'Start: **First** + Second');
});
