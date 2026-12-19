import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {JSDOM} from 'jsdom';
import {declarations} from './check-satellite-support.mjs';

function createRtlTableHarness() {
	const tablesSrc = readFileSync(new URL('../editor/tables.js', import.meta.url), 'utf8');
	const engineSrc = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
	const dom = new JSDOM('<!doctype html><html><body></body></html>');
	const {document} = dom.window;

	const moves = [];
	const widths = [];
	let rawTable = '| أ | ب | ج |\n| --- | ----- | --- |\n| ١٠ | ٢٠ | ٣٠ |';
	let activePos = {rowIndex: 0, cellIndex: 0};

	const ctx = vm.createContext({
		String, Number, Boolean, Array, Object, Math, RegExp, Infinity,
		document,
		getComputedStyle: el => ({
			direction: el?.closest?.('[dir="rtl"]') ? 'rtl' : 'ltr',
			paddingLeft: '10px', paddingRight: '10px',
			borderLeftWidth: '1px', borderRightWidth: '1px',
			font: '16px sans-serif', transform: 'none',
		}),
		_rapierBoundBlock: () => null,
		_rapierTableWidths: () => {},
		_rapierTablePinchWatch: () => {},
		_rapierTableCellsOf: row => Array.from(row?.children || []).filter(el => el.tagName === 'TD' || el.tagName === 'TH'),
		_rapierTableScaleOf: () => 1,
		_rapierTableKeys: () => ({move: 'Alt+', width: 'Alt+Shift+', pick: 'Ctrl+'}),
		_rapierChordWords: s => s,
		_rapierChordOf: ev => (ev.altKey ? 'Alt+' : '') + (ev.shiftKey ? 'Shift+' : '') + (ev.ctrlKey ? 'Ctrl+' : '') + ev.key.replace('Arrow', ''),
		_rapierUserMutationBlocked: () => false,
		_rapierTableActionPosition: () => activePos,
		_rapierTableSwallowClick: () => {},
		_rapierTablePickLine: () => {},
		_rapierCheckpointEdit: () => {},
		_tableRawFromBlock: () => rawTable,
		_rapierTableMove: (blockId, axis, from, to) => { moves.push({blockId, axis, from, to}); return true; },
		_rapierTableWriteWidth: (blockId, _table, index, dashes) => { widths.push({blockId, index, dashes}); return true; },
		globalThis: {},
	});

	const origCreate = document.createElement.bind(document);
	ctx.document = new Proxy(document, {
		get(target, prop) {
			if (prop === 'createElement') {
				return tag => {
					if (String(tag).toLowerCase() === 'canvas') {
						return {getContext: () => ({font: '', measureText: () => ({width: 8})})};
					}
					return origCreate(tag);
				};
			}
			const val = target[prop];
			return typeof val === 'function' ? val.bind(target) : val;
		},
	});

	vm.runInContext(
		declarations(engineSrc + '\n' + tablesSrc, [
			'_tableLf',
			'_tableSplitRow',
			'_tableIsSeparator',
			'_tableInfo',
			'_rapierTableMax',
			'_rapierTableShape',
			'_rapierTableGrips',
			'_rapierTableWiden',
			'_rapierTableGripDown',
			'_rapierTableKey',
			'_rapierShapeRenderedTables',
		]),
		ctx,
	);

	return {
		document,
		ctx,
		moves,
		widths,
		setPos: p => { activePos = p; },
		setRaw: r => { rawTable = r; },
	};
}

function buildRtlTableDom(document, {viewportLeft = 16, viewportRight = 344, colWidths = [110, 110, 108]} = {}) {
	const wrapper = document.createElement('div');
	wrapper.setAttribute('dir', 'rtl');
	wrapper.dataset.blockId = '7';
	wrapper.className = 'block-wrapper block-wrapper--editing block-wrapper--table';
	const edit = document.createElement('div');
	edit.className = 'block-edit';
	const scroller = document.createElement('div');
	scroller.className = 'table-scroll-wrap';
	const table = document.createElement('table');

	const total = colWidths.reduce((a, b) => a + b, 0);
	const tableRight = viewportRight;
	const tableLeft = tableRight - total;

	const makeRow = (tag, texts, top) => {
		const tr = document.createElement('tr');
		let right = tableRight;
		texts.forEach((txt, i) => {
			const cell = document.createElement(tag);
			cell.textContent = txt;
			const w = colWidths[i];
			const r = right;
			const l = r - w;
			right = l;
			cell.getBoundingClientRect = () => ({left: l, right: r, top, bottom: top + 36, width: w, height: 36});
			tr.appendChild(cell);
		});
		tr.getBoundingClientRect = () => ({left: tableLeft, right: tableRight, top, bottom: top + 36, width: total, height: 36});
		table.appendChild(tr);
		return tr;
	};

	makeRow('th', ['البند', 'العدد', 'النسبة'], 100);
	makeRow('td', ['كتب', '١٬٢٣٤٫٥', '٤٥٪'], 136);
	makeRow('td', ['أقلام', '۱۲۳', '۸۰٪'], 172);

	scroller.appendChild(table);
	edit.appendChild(scroller);
	wrapper.appendChild(edit);
	document.body.appendChild(wrapper);

	wrapper.getBoundingClientRect = () => ({left: viewportLeft, right: viewportRight, top: 80, bottom: 240, width: viewportRight - viewportLeft, height: 160});
	scroller.getBoundingClientRect = () => ({left: viewportLeft, right: viewportRight, top: 100, bottom: 220, width: viewportRight - viewportLeft, height: 120});
	table.getBoundingClientRect = () => ({left: tableLeft, right: tableRight, top: 100, bottom: 208, width: total, height: 108});

	return {wrapper, edit, table};
}

test('RTL tables detect Arabic numerals and orient grips, resize, drag-reorder, and keyboard shortcuts right-to-left', () => {
	const h = createRtlTableHarness();
	const {wrapper, edit, table} = buildRtlTableDom(h.document);

	h.ctx._rapierTableShape(edit);
	assert.equal(table.rows[1].children[0].classList.contains('rapier-cell--num'), false);
	assert.equal(table.rows[1].children[1].classList.contains('rapier-cell--num'), true, 'Arabic-Indic numerals marked numeric');
	assert.equal(table.rows[1].children[2].classList.contains('rapier-cell--num'), true, 'Arabic percent marked numeric');

	table.querySelectorAll('.rapier-cell--num').forEach(n => n.classList.remove('rapier-cell--num'));
	h.ctx._rapierShapeRenderedTables(edit);
	assert.equal(table.rows[2].children[1].classList.contains('rapier-cell--num'), true, 'engine fallback marks Extended Arabic-Indic numerals numeric');

	h.ctx._rapierTableGrips(wrapper, {rowIndex: 0, cellIndex: 0});
	const rowGrip = wrapper.querySelector('.table-grip--row');
	let colGrip = wrapper.querySelector('.table-grip--col');
	let edgeGrip = wrapper.querySelector('.table-grip--edge');
	assert.equal(parseFloat(rowGrip.style.left), 344 - 16 - 22, 'RTL row grip sits on the right start edge');
	assert.equal(parseFloat(edgeGrip.style.left), (344 - 110) - 16 - 22, 'RTL column width grip sits on the column left end edge');

	h.ctx._rapierTableGrips(wrapper, {rowIndex: 0, cellIndex: 2});
	colGrip = wrapper.querySelector('.table-grip--col');
	edgeGrip = wrapper.querySelector('.table-grip--edge');
	assert.ok(parseFloat(edgeGrip.style.left) + 44 <= parseFloat(colGrip.style.left), 'RTL leftmost column edgeGrip and colGrip do not overlap');

	h.widths.length = 0;
	h.ctx._rapierTableWiden(wrapper, table, 1, edgeGrip, {clientX: 200}, {rowIndex: 0, cellIndex: 1});
	const fire = (el, type, init) => {
		const ev = new h.document.defaultView.Event(type, {bubbles: true, cancelable: true});
		Object.assign(ev, init);
		el.dispatchEvent(ev);
	};
	fire(edgeGrip, 'pointermove', {clientX: 160});
	fire(edgeGrip, 'pointerup', {clientX: 160});
	assert.equal(h.widths.length, 1);
	assert.ok(h.widths[0].dashes > 11, 'dragging leftward in RTL widens the column');

	h.moves.length = 0;
	h.setPos({rowIndex: 0, cellIndex: 0});
	h.ctx._rapierTableGrips(wrapper, {rowIndex: 0, cellIndex: 0});
	colGrip = wrapper.querySelector('.table-grip--col');
	h.ctx._rapierTableGripDown({
		currentTarget: colGrip,
		button: 0,
		pointerId: 1,
		clientX: 290,
		clientY: 80,
		preventDefault: () => {},
		stopPropagation: () => {},
	});
	fire(colGrip, 'pointermove', {clientX: 30, clientY: 80});
	fire(colGrip, 'pointerup', {clientX: 30, clientY: 80});
	assert.deepEqual(h.moves.at(-1), {blockId: 7, axis: 'col', from: 0, to: 2}, 'dragging col 0 leftward in RTL drops at col 2');

	h.moves.length = 0;
	h.setPos({rowIndex: 0, cellIndex: 0});
	h.ctx._rapierTableKey(edit, {altKey: true, shiftKey: false, ctrlKey: false, key: 'ArrowLeft', preventDefault: () => {}});
	assert.deepEqual(h.moves.at(-1), {blockId: 7, axis: 'col', from: 0, to: 1}, 'Alt+Left in RTL moves column toward higher RTL index');

	h.widths.length = 0;
	h.setPos({rowIndex: 0, cellIndex: 1});
	h.ctx._rapierTableKey(edit, {altKey: true, shiftKey: true, ctrlKey: false, key: 'ArrowLeft', preventDefault: () => {}});
	assert.equal(h.widths.at(-1)?.dashes, 6, 'Alt+Shift+Left in RTL widens 5-dash column to 6 dashes');
	h.ctx._rapierTableKey(edit, {altKey: true, shiftKey: true, ctrlKey: false, key: 'ArrowRight', preventDefault: () => {}});
	assert.equal(h.widths.at(-1)?.dashes, 4, 'Alt+Shift+Right in RTL narrows 5-dash column to 4 dashes');
});
