import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {JSDOM} from 'jsdom';
import {declarations} from './check-satellite-support.mjs';

function setupTableGrips({viewportLeft = 16, viewportRight = 344, colWidths = [110, 110, 108], scrollLeft = 0} = {}) {
	const tablesSrc = readFileSync(new URL('../editor/tables.js', import.meta.url), 'utf8');
	const dom = new JSDOM('<!doctype html><html><body></body></html>');
	const {document} = dom.window;

	const wrapper = document.createElement('div');
	wrapper.className = 'block-wrapper block-wrapper--editing block-wrapper--table';
	const edit = document.createElement('div');
	edit.className = 'block-edit';
	const scroller = document.createElement('div');
	scroller.className = 'table-scroll-wrap';
	const table = document.createElement('table');
	const tr = document.createElement('tr');

	const totalWidth = colWidths.reduce((a, b) => a + b, 0);
	const tableLeft = viewportLeft - scrollLeft;
	let x = tableLeft;
	const cells = colWidths.map(w => {
		const td = document.createElement('td');
		td.textContent = 'word';
		const left = x;
		x += w;
		td.getBoundingClientRect = () => ({left, right: left + w, top: 100, bottom: 136, width: w, height: 36});
		tr.appendChild(td);
		return td;
	});
	table.appendChild(tr);
	scroller.appendChild(table);
	edit.appendChild(scroller);
	wrapper.appendChild(edit);
	document.body.appendChild(wrapper);

	wrapper.getBoundingClientRect = () => ({left: viewportLeft, right: viewportRight, top: 80, bottom: 200, width: viewportRight - viewportLeft, height: 120});
	scroller.getBoundingClientRect = () => ({left: viewportLeft, right: viewportRight, top: 100, bottom: 180, width: viewportRight - viewportLeft, height: 80});
	table.getBoundingClientRect = () => ({left: tableLeft, right: tableLeft + totalWidth, top: 100, bottom: 136, width: totalWidth, height: 36});
	tr.getBoundingClientRect = () => ({left: tableLeft, right: tableLeft + totalWidth, top: 100, bottom: 136, width: totalWidth, height: 36});

	const ctx = vm.createContext({
		String, Number, Boolean, Array, Object, Math,
		document,
		getComputedStyle: () => ({direction: 'ltr', paddingLeft: '10px', paddingRight: '10px', borderLeftWidth: '1px', borderRightWidth: '1px', transform: 'none'}),
		_rapierTableCellsOf: row => Array.from(row?.children || []).filter(el => el.tagName === 'TD' || el.tagName === 'TH'),
		_rapierTableScaleOf: () => 1,
		_rapierTableKeys: () => ({move: 'Alt+', width: 'Alt+Shift+', pick: 'Ctrl+'}),
		_rapierChordWords: s => s,
		_rapierTableGripDown: () => {},
		_rapierTableActionPosition: () => ({rowIndex: 0, cellIndex: 0}),
	});

	vm.runInContext(declarations(tablesSrc, ['_rapierTableGrips']), ctx);
	return {wrapper, cells, place: cellIndex => ctx._rapierTableGrips(wrapper, {rowIndex: 0, cellIndex})};
}

test('column select grip and column width grip never overlap on narrow phone viewports', () => {
	for (const colWidths of [[110, 110, 108], [140, 140, 48], [164, 164]]) {
		const {wrapper, place} = setupTableGrips({viewportLeft: 16, viewportRight: 344, colWidths});
		for (let col = 0; col < colWidths.length; col++) {
			place(col);
			const colGrip = wrapper.querySelector('.table-grip--col');
			const edgeGrip = wrapper.querySelector('.table-grip--edge');
			assert.equal(colGrip.hidden, false);
			assert.equal(edgeGrip.hidden, false);
			const colLeft = parseFloat(colGrip.style.left);
			const edgeLeft = parseFloat(edgeGrip.style.left);
			assert.ok(colLeft + 44 <= edgeLeft, `expected colGrip [${colLeft}, ${colLeft + 44}] not to overlap edgeGrip [${edgeLeft}, ${edgeLeft + 44}] on col ${col} of ${colWidths.join(',')}`);
			assert.ok(colLeft >= 0, 'colGrip stays inside wrapper left edge');
			assert.ok(edgeLeft + 44 <= 328, 'edgeGrip stays inside wrapper right edge');
		}
	}
});
