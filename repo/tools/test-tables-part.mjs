// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';
import {PARTS, PART_IDS, inlineParts, partElement} from './parts.mjs';
import {inspect} from './size-ledger.mjs';
import {carry} from '../skills/rapier-html/wrap.mjs';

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

test('PARTS registers tables out of core and carries it across saved copies, Share, wrap.mjs, and Android', () => {
	assert.ok(PART_IDS.includes('tables'), 'PART_IDS must include tables');
	const tablesPart = PARTS.find(part => part.id === 'tables');
	assert.ok(tablesPart, 'PARTS must contain tables');
	assert.equal(tablesPart.label, 'Tables');
	assert.equal(Boolean(tablesPart.fetched), false, 'tables must be carried in saved copies');
	assert.deepEqual(tablesPart.scripts, ['editor/tables.js']);
	assert.deepEqual(tablesPart.styles, ['rapier-tables-style']);

	assert.ok(PART_IDS.indexOf('tables') < PART_IDS.indexOf('paste'), 'tables precedes paste in PART_IDS');
	for (const dep of ['paste', 'pen', 'convert', 'word', 'pdf']) {
		const part = PARTS.find(row => row.id === dep);
		assert.ok(part?.needs?.includes('tables'), dep + ' must declare tables in needs');
	}

	const partScripts = new Set(PARTS.flatMap(part => part.scripts));
	const coreScripts = JSON.parse(fs.readFileSync(path.join(ROOT, 'editor/scripts.json'), 'utf8')).filter(item => !partScripts.has(item));
	assert.equal(coreScripts.includes('editor/tables.js'), false, 'editor/tables.js must not remain in core scripts');

	const styles = JSON.parse(fs.readFileSync(path.join(ROOT, 'editor/styles.json'), 'utf8'));
	assert.deepEqual(styles.find(row => row.id === 'rapier-tables-style'), {
		id: 'rapier-tables-style',
		path: 'editor/styles/rapier-tables.css',
	});
	const tablesCss = fs.readFileSync(path.join(ROOT, 'editor/styles/rapier-tables.css'), 'utf8');
	assert.ok(tablesCss.includes('.table-toolbar'), 'rapier-tables.css carries .table-toolbar');
	assert.ok(tablesCss.includes('.table-grip'), 'rapier-tables.css carries .table-grip');
	const appCss = fs.readFileSync(path.join(ROOT, 'editor/styles/rapier-app.css'), 'utf8');
	assert.equal(appCss.includes('.table-toolbar {'), false, 'rapier-app.css drops .table-toolbar');
	assert.ok(appCss.includes('.block-wrapper--table :is(.block-read, .block-edit) :is(th, td)'), 'rapier-app.css keeps passive cell box height');
	assert.ok(appCss.includes('.rapier-cell--num'), 'rapier-app.css keeps passive tabular numerals');

	const shareSrc = fs.readFileSync(path.join(ROOT, 'editor/share.js'), 'utf8');
	assert.ok(/for \(const id of \[[^\]]*'tables'/.test(shareSrc), 'editor/share.js parts loop must include tables');

	const wrapSrc = fs.readFileSync(path.join(ROOT, 'skills/rapier-html/wrap.mjs'), 'utf8');
	assert.ok(wrapSrc.includes("'rapier-part-tables'"), 'skills/rapier-html/wrap.mjs carry() must retain rapier-part-tables');

	const gradle = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle.kts'), 'utf8');
	assert.ok(gradle.includes('"rapier-tables-*.txt"'), 'android/app/build.gradle.kts partFiles must stage rapier-tables-*.txt');

	const baseHtml = '<!doctype html><script type="application/rapier-runtime" id="rapier-editor-runtime">core</script>\n';
	const dummyParts = PART_IDS.map(id => ({id, body: id + '_body', element: partElement(id, id + '_body')}));
	const carried = inlineParts(baseHtml, dummyParts);
	assert.ok(carried.includes('id="rapier-part-tables"'), 'inlineParts embeds rapier-part-tables');
	assert.ok(carry(carried, []).includes('id="rapier-part-tables"'), 'wrap.mjs carry() retains rapier-part-tables in base saved copies');
});

test('passive table read helpers stay in core while interactive table editing lives only in editor/tables.js', () => {
	const engineBody = unwrapEngineBody(fs.readFileSync(path.join(ROOT, 'editor/engine.js'), 'utf8'));
	const tablesBody = fs.readFileSync(path.join(ROOT, 'editor/tables.js'), 'utf8');
	const pasteBody = fs.readFileSync(path.join(ROOT, 'editor/paste.js'), 'utf8');

	const engineNames = new Set(topDeclaredNames(engineBody));
	const tablesNames = new Set(topDeclaredNames(tablesBody));
	const pasteNames = new Set(topDeclaredNames(pasteBody));

	assert.deepEqual([...tablesNames].filter(name => engineNames.has(name)), [], 'zero duplicate declarations across engine.js and tables.js');
	assert.deepEqual([...pasteNames].filter(name => engineNames.has(name) || tablesNames.has(name)), [], 'zero duplicate declarations with paste.js');

	for (const passive of ['_rapierTableCellsOf', '_tableLf', '_tableSplitRow', '_tableIsSeparator', '_tableInfo', '_isTableBlock', '_rapierTableWidths', '_rapierMarkTableCaptionCandidate', '_rapierShapeRenderedTables']) {
		assert.equal(engineNames.has(passive), true, passive + ' stays in core for passive first open');
		assert.equal(tablesNames.has(passive), false, passive + ' is not duplicated in editor/tables.js');
	}
	for (const interactive of ['_createTableToolbar', '_tableApply', '_rapierHandleTableAction', '_rapierHandleTableTab', '_rapierTableGrips', '_rapierTablePinchWatch', '_rapierTableFromSelection', '_rapierTableFromTypedRow', '_rapierPlanTableCells', '_tableRawFromDom']) {
		assert.equal(tablesNames.has(interactive), true, interactive + ' lives in editor/tables.js');
		assert.equal(engineNames.has(interactive), false, interactive + ' must not remain in core');
	}
});

test('passive table open never loads tables, and a first tap or insert while tables loads is replayed without loss', async () => {
	const engineSource = fs.readFileSync(path.join(ROOT, 'editor/engine.js'), 'utf8');
	const slice = extractFunctions(engineSource, [
		'_rapierTableCellsOf',
		'_tableLf',
		'_tableSplitRow',
		'_tableIsSeparator',
		'_tableInfo',
		'_isTableBlock',
		'_rapierTableWidths',
		'_rapierMarkTableCaptionCandidate',
		'_rapierShapeRenderedTables',
		'_rapierFillBlockEl',
		'enterBlockEdit',
	]);

	let partLoads = 0;
	let releasePart;
	const partGate = new Promise(resolve => { releasePart = resolve; });
	const placedCarets = [];
	const refreshedToolbars = [];

	const makeClassList = initial => {
		const set = new Set(initial);
		return {
			add(...items) { items.forEach(i => set.add(i)); },
			remove(...items) { items.forEach(i => set.delete(i)); },
			toggle(name, force) {
				const on = force === undefined ? !set.has(name) : Boolean(force);
				if (on) set.add(name); else set.delete(name);
				return on;
			},
			contains: name => set.has(name),
		};
	};

	const cell00 = {tagName: 'TH', textContent: 'Item', style: {}, classList: makeClassList([]), closest: sel => sel.includes('th') ? cell00 : sel.includes('tr') ? row0 : tableEl};
	const cell01 = {tagName: 'TH', textContent: 'Amount', style: {}, classList: makeClassList([]), closest: sel => sel.includes('th') ? cell01 : sel.includes('tr') ? row0 : tableEl};
	const cell10 = {tagName: 'TD', textContent: 'Apples', style: {}, classList: makeClassList([]), closest: sel => sel.includes('td') ? cell10 : sel.includes('tr') ? row1 : tableEl};
	const cell11 = {tagName: 'TD', textContent: '$12.50', style: {}, classList: makeClassList([]), closest: sel => sel.includes('td') ? cell11 : sel.includes('tr') ? row1 : tableEl};
	const row0 = {children: [cell00, cell01]};
	const row1 = {children: [cell10, cell11]};
	const scroller = {addEventListener() {}};
	const tableEl = {
		tagName: 'TABLE',
		rows: [row0, row1],
		closest: sel => sel === '.table-scroll-wrap' ? scroller : null,
		querySelectorAll: sel => sel === 'tr' ? [row0, row1] : [],
	};
	const readDiv = {
		parentNode: null,
		firstChild: tableEl,
		contains: node => [tableEl, cell00, cell01, cell10, cell11].includes(node),
		closest: sel => sel === '.block-wrapper' ? wrapper : null,
		querySelector: sel => sel === 'table' ? tableEl : null,
		querySelectorAll: sel => sel === 'table' ? [tableEl] : [],
	};
	const editDiv = {
		firstChild: tableEl,
		textContent: 'ItemAmountApples$12.50',
		isConnected: true,
		querySelectorAll: () => [],
		querySelector: sel => sel === 'table' ? tableEl : null,
	};
	const children = [];
	const wrapper = {
		isConnected: true,
		dataset: {blockId: '7'},
		classList: makeClassList(['block-wrapper']),
		appendChild(node) { node.parentNode = wrapper; if (!children.includes(node)) children.push(node); return node; },
		querySelector(sel) {
			if (sel === ':scope > .block-read') return readDiv;
			if (sel === ':scope > .table-toolbar') return children.find(n => n.className === 'table-toolbar') || null;
			return null;
		},
	};
	const block = {
		id: 7,
		type: 'table',
		raw: '| Item | Amount |\n| :----- | ---: |\n| Apples | $12.50 |',
		rendered: '<div class="table-scroll-wrap"><table></table></div>',
	};

	const ctx = vm.createContext({
		Node: {TEXT_NODE: 3, ELEMENT_NODE: 1},
		md: {inline: {State: class {}, skipToken() {}}},
		rapier: {
			access: {readOnly: false},
			bindingTransition: {busy: false},
			sourceTransition: {busy: false},
			undo: {applying: false},
			identity: {epoch: 1},
			document: {blocks: [block]},
			view: {mode: 'read', activeBlockId: null, activeWrapper: null, lastActiveBlockId: null},
		},
		_rapierNotesPart: null,
		_rapierReadOnlyBlocked: () => false,
		_rapierPageBorderBlock: () => false,
		_rapierPictureOnlyBlock: () => false,
		_rapierPictureLeadBlock: () => false,
		_rapierCaptureEditorViewport: () => ({}),
		_rapierRestoreEditorViewport() {},
		_rapierBoundBlock: node => node === wrapper ? block : null,
		_rapierBlockWrapperById: id => id === 7 ? wrapper : null,
		_createBlockReadSurface: () => readDiv,
		_rapierSyncFenceCopyControl() {},
		_syncEmptyClass() {},
		_updateBlockInteractiveState() {},
		_leaveOtherEditingBlocks: () => true,
		_rapierAttachSharedEditHost: () => editDiv,
		_rapierEnsureTypingModel: () => ({session: 0}),
		rapierSetMode(next) { ctx.rapier.view.mode = next; },
		_nodeInside: () => false,
		_blockUsesRawEditor: () => '',
		_rapierIsDiagramFence: () => false,
		_rapierLockRawEditGeometry() {},
		_rapierAdoptReadProjection() {},
		_rapierBlankLineRaw: () => false,
		_rapierPrepareSemanticEditProjection() {},
		_rapierEnsureEditLineBox() {},
		_setBlockEditability() {},
		_rapierSyncSectionMoveHandle() {},
		_rapierResetEditHistoryBurst() {},
		_rapierFocusEditingHost() {},
		_rapierSettleCaretIntoText() {},
		_rapierNudgeCaretOffSealed() {},
		_rapierRecordEditOpening() {},
		_rapierSetCaretFromPoint: () => false,
		_setCursorCharOffset() {},
		_rapierPartReady: async id => {
			assert.equal(id, 'tables');
			partLoads++;
			await partGate;
			ctx._tableApply = () => true;
			ctx._createTableToolbar = item => ({className: 'table-toolbar', id: 'table-toolbar-' + item.id});
			ctx._rapierTableCellActivation = (_root, target) => target === cell11 ? {rowIndex: 1, cellIndex: 1, charOffset: 3} : null;
			ctx._rapierSetTableCaret = (_host, pos) => {
				if (!pos) return false;
				placedCarets.push(pos);
				return true;
			};
			ctx._rapierRefreshTableToolbarState = id => { refreshedToolbars.push(id); };
			return true;
		},
		document: {
			elementFromPoint: () => cell11,
			createRange: () => ({selectNodeContents() {}, collapse() {}}),
		},
		window: {getSelection: () => ({removeAllRanges() {}, addRange() {}})},
	});
	ctx.globalThis = ctx;
	vm.runInContext(slice, ctx);

	ctx._rapierFillBlockEl(wrapper, block, null);
	ctx._rapierShapeRenderedTables(readDiv);
	assert.equal(partLoads, 0, 'passive table rendering must not load the tables part');
	assert.equal(wrapper.classList.contains('block-wrapper--table'), true, 'passive table wrapper gets block-wrapper--table');
	assert.equal(cell00.style.minWidth, 'calc(5ch + 2 * var(--space-3))', 'passive table sets separator dash minWidth');
	assert.equal(cell11.classList.contains('rapier-cell--num'), true, 'passive table marks numeric column');
	assert.equal(wrapper.querySelector(':scope > .table-toolbar'), null, 'passive table builds no edit toolbar before first use');

	const firstTapResult = ctx.enterBlockEdit(block, wrapper, {clientX: 220, clientY: 140, target: cell11});
	assert.equal(firstTapResult, null, 'enterBlockEdit defers synchronously while tables loads');
	assert.equal(partLoads, 1, 'tapping a table requests the tables part once');
	assert.equal(wrapper.classList.contains('block-wrapper--editing'), false, 'table waits for part before entering edit');

	releasePart();
	await new Promise(resolve => setTimeout(resolve, 0));

	assert.equal(wrapper.classList.contains('block-wrapper--editing'), true, 'held tap opens the table once tables arrives');
	assert.ok(wrapper.querySelector(':scope > .table-toolbar'), 'table toolbar mounts when entering edit');
	assert.deepEqual(placedCarets, [{rowIndex: 1, cellIndex: 1, charOffset: 3}], 'caret lands in the tapped cell without losing the first tap');
	assert.deepEqual(refreshedToolbars, [7], 'table toolbar state refreshes on open');
});

test('built artifacts shrink rapier.html, omit inline parts, and carry tables in saved copies', () => {
	const pagePath = path.join(ROOT, 'rapier.html');
	const swPath = path.join(ROOT, 'sw.js');
	const partsDir = path.join(ROOT, 'parts');
	if (!fs.existsSync(partsDir)) return;
	const partFiles = fs.readdirSync(partsDir).filter(file => file.startsWith('rapier-tables-') && file.endsWith('.txt'));
	if (!partFiles.length) return;

	const page = fs.readFileSync(pagePath, 'utf8');
	const codec = inspect(page).elements.find(element => element.id === 'rapier-jxl-worker');
	assert.ok(codec, 'rapier.html carries the codec element');
	const bytes = Buffer.byteLength(page) - (codec.end - codec.start);
	assert.ok(bytes < 1468194, `expected rapier.html without its codec (${bytes}) below 1468194`);
	assert.deepEqual(page.match(/id="rapier-part-[a-z0-9-]*"/g) || [], []);

	const sw = fs.readFileSync(swPath, 'utf8');
	assert.ok(sw.includes(partFiles[0]), 'sw.js SHELL_PARTS lists the built tables part');

	const portablePath = path.join(ROOT, 'dist/chatgpt/rapier.html');
	if (fs.existsSync(portablePath)) {
		const portable = fs.readFileSync(portablePath, 'utf8');
		assert.ok(portable.includes('id="rapier-part-tables"'), 'all-parts copy carries rapier-part-tables inline');
	}
});
