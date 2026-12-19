import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {JSDOM} from 'jsdom';
import {declarations} from './check-satellite-support.mjs';

function createTableAnnouncementHarness({rtl = false, withAnnouncer = true, mac = false} = {}) {
	const tablesSrc = readFileSync(new URL('../editor/tables.js', import.meta.url), 'utf8');
	const engineSrc = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
	const dom = new JSDOM('<!doctype html><html><body><div id="editor-blocks"></div></body></html>');
	const {document, window} = dom.window;
	const sel = window.getSelection();
	if (typeof sel.setBaseAndExtent !== 'function') {
		sel.setBaseAndExtent = (anchorNode, anchorOffset, focusNode, focusOffset) => {
			const range = document.createRange();
			range.setStart(anchorNode, anchorOffset);
			range.setEnd(focusNode, focusOffset);
			sel.removeAllRanges();
			sel.addRange(range);
		};
	}

	const host = document.getElementById('editor-blocks');
	const wrapper = document.createElement('div');
	if (rtl) wrapper.setAttribute('dir', 'rtl');
	wrapper.dataset.blockId = '11';
	wrapper.className = 'block-wrapper block-wrapper--editing block-wrapper--table';
	const edit = document.createElement('div');
	edit.className = 'block-edit';
	const scroller = document.createElement('div');
	scroller.className = 'table-scroll-wrap';
	const table = document.createElement('table');
	scroller.appendChild(table);
	edit.appendChild(scroller);
	wrapper.appendChild(edit);
	host.appendChild(wrapper);

	const announced = [];
	const applied = [];
	let rawTable = '| Item | Count | Note |\n| --- | ----- | --- |\n| Alpha | 10 | First |\n| Beta | 20 | Second |';
	let activePos = {rowIndex: 0, cellIndex: 0};
	let colWidths = [68, 60, 68];

	const syncDomFromRaw = () => {
		while (table.firstChild) table.removeChild(table.firstChild);
		const lines = rawTable.split('\n').filter((_, idx) => idx !== 1);
		const total = colWidths.reduce((a, b) => a + b, 0);
		lines.forEach((line, rIdx) => {
			const tr = document.createElement('tr');
			const cells = line.trim().replace(/^\||\|$/g, '').split('|').map(s => s.trim());
			let x = rtl ? 16 + total : 16;
			cells.forEach((txt, cIdx) => {
				const cell = document.createElement(rIdx === 0 ? 'th' : 'td');
				cell.textContent = txt;
				const w = colWidths[cIdx] || 68;
				const left = rtl ? x - w : x;
				const right = rtl ? x : x + w;
				x = rtl ? left : right;
				const top = 100 + rIdx * 36;
				cell.getBoundingClientRect = () => ({left, right, top, bottom: top + 36, width: w, height: 36});
				tr.appendChild(cell);
			});
			const top = 100 + rIdx * 36;
			tr.getBoundingClientRect = () => ({left: 16, right: 16 + total, top, bottom: top + 36, width: total, height: 36});
			table.appendChild(tr);
		});
		wrapper.getBoundingClientRect = () => ({left: 0, right: 360, top: 80, bottom: 260, width: 360, height: 180});
		scroller.getBoundingClientRect = () => ({left: 16, right: 344, top: 100, bottom: 240, width: 328, height: 140});
		table.getBoundingClientRect = () => ({left: 16, right: 16 + total, top: 100, bottom: 100 + lines.length * 36, width: total, height: lines.length * 36});
	};
	syncDomFromRaw();

	const origCreate = document.createElement.bind(document);
	const proxiedDocument = new Proxy(document, {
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

	const sandbox = {
		String, Number, Boolean, Array, Object, Math, RegExp, Infinity,
		window,
		document: proxiedDocument,
		getComputedStyle: el => ({
			direction: el?.closest?.('[dir="rtl"]') ? 'rtl' : 'ltr',
			paddingLeft: '10px',
			paddingRight: '10px',
			borderLeftWidth: '1px',
			borderRightWidth: '1px',
			font: '16px sans-serif',
			transform: 'none',
		}),
		md: {inline: {State: class {}, skipToken() {}}},
		_rapierMac: () => mac,
		_rapierTableScaleOf: () => 1,
		_rapierUserMutationBlocked: () => false,
		_rapierTableActionPosition: () => activePos,
		_rapierTableSwallowClick: () => {},
		_rapierCheckpointEdit: () => {},
		_tableRawFromBlock: () => rawTable,
		_tableApply: (blockId, nextRaw, caretTarget) => {
			rawTable = nextRaw;
			applied.push({blockId, nextRaw, caretTarget});
			syncDomFromRaw();
			return true;
		},
		globalThis: {},
	};
	if (withAnnouncer) sandbox.srAnnounce = msg => announced.push(msg);

	const ctx = vm.createContext(sandbox);
	vm.runInContext(
		declarations(engineSrc + '\n' + tablesSrc, [
			'_rapierTableCellsOf',
			'_rapierTableKeys',
			'_rapierChordOf',
			'_rapierChordWords',
			'_tableLf',
			'_tableSplitRow',
			'_tableIsSeparator',
			'_tableInfo',
			'_tableEscapeCell',
			'_tableBuildRow',
			'_rapierTableGrips',
			'_rapierTableWiden',
			'_rapierTableWriteWidth',
			'_rapierTableApplyWidth',
			'_rapierTableGripDown',
			'_rapierTableMove',
			'_rapierTableKey',
			'_rapierTablePickNow',
			'_rapierTablePickShow',
			'_rapierTablePickLine',
		]),
		ctx,
	);

	const fireKey = init => {
		let prevented = false;
		const handled = ctx._rapierTableKey(edit, {
			defaultPrevented: false,
			isComposing: false,
			altKey: false,
			ctrlKey: false,
			metaKey: false,
			shiftKey: false,
			code: '',
			...init,
			preventDefault() { prevented = true; },
		});
		return {handled, prevented};
	};

	const firePointer = (el, type, init) => {
		const ev = new window.Event(type, {bubbles: true, cancelable: true});
		Object.assign(ev, init);
		el.dispatchEvent(ev);
	};

	return {
		ctx,
		wrapper,
		edit,
		table,
		announced,
		applied,
		getRaw: () => rawTable,
		setRaw: next => { rawTable = next; syncDomFromRaw(); },
		setPos: next => { activePos = next; },
		setColWidths: next => { colWidths = next; syncDomFromRaw(); },
		fireKey,
		firePointer,
	};
}

test('keyboard table grip shortcuts pick, move, and resize rows and columns and announce each action to screen readers', () => {
	const h = createTableAnnouncementHarness();

	h.setPos({rowIndex: 1, cellIndex: 0});
	let res = h.fireKey({ctrlKey: true, key: ' '});
	assert.equal(res.handled, true);
	assert.equal(res.prevented, true);
	assert.equal(h.announced.at(-1), 'column selected');

	res = h.fireKey({ctrlKey: true, shiftKey: true, key: ' '});
	assert.equal(res.handled, true);
	assert.equal(h.announced.at(-1), 'row selected');

	h.announced.length = 0;
	h.setPos({rowIndex: 0, cellIndex: 0});
	res = h.fireKey({altKey: true, key: 'ArrowUp'});
	assert.equal(res.handled, true);
	assert.deepEqual(h.announced, []);

	res = h.fireKey({altKey: true, key: 'ArrowDown'});
	assert.equal(res.handled, true);
	assert.deepEqual(h.announced, ['row moved']);
	assert.match(h.getRaw(), /^\| Alpha \| 10 \| First \|\n\| --- \| ----- \| --- \|\n\| Item \| Count \| Note \|/);

	h.announced.length = 0;
	h.setPos({rowIndex: 1, cellIndex: 0});
	res = h.fireKey({altKey: true, key: 'ArrowLeft'});
	assert.equal(res.handled, true);
	assert.deepEqual(h.announced, []);

	res = h.fireKey({altKey: true, key: 'ArrowRight'});
	assert.equal(res.handled, true);
	assert.deepEqual(h.announced, ['column moved']);
	assert.match(h.getRaw(), /^\| 10 \| Alpha \| First \|/);

	h.announced.length = 0;
	h.setPos({rowIndex: 0, cellIndex: 1});
	res = h.fireKey({altKey: true, shiftKey: true, key: 'ArrowRight'});
	assert.equal(res.handled, true);
	assert.deepEqual(h.announced, ['column width 6 characters']);
	assert.match(h.getRaw(), /\| ----- \| ------ \| --- \|/);

	h.announced.length = 0;
	res = h.fireKey({altKey: true, shiftKey: true, key: 'ArrowLeft'});
	assert.equal(res.handled, true);
	assert.deepEqual(h.announced, ['column width 5 characters']);
	assert.match(h.getRaw(), /\| ----- \| ----- \| --- \|/);

	h.setRaw('| A | B |\n| --- | --- |\n| 1 | 2 |');
	h.setColWidths([44, 44]);
	h.setPos({rowIndex: 0, cellIndex: 0});
	h.announced.length = 0;
	res = h.fireKey({altKey: true, shiftKey: true, key: 'ArrowLeft'});
	assert.equal(res.handled, true);
	assert.deepEqual(h.announced, []);
});

test('pointer table grip taps and drags announce row and column selection, moves, and width changes and work in RTL and without srAnnounce', () => {
	const h = createTableAnnouncementHarness();
	h.ctx._rapierTableGrips(h.wrapper, {rowIndex: 0, cellIndex: 0});
	const rowGrip = h.wrapper.querySelector('.table-grip--row');
	const colGrip = h.wrapper.querySelector('.table-grip--col');
	const edgeGrip = h.wrapper.querySelector('.table-grip--edge');

	h.ctx._rapierTableGripDown({
		currentTarget: rowGrip,
		button: 0,
		pointerId: 1,
		clientX: 10,
		clientY: 118,
		preventDefault() {},
		stopPropagation() {},
	});
	h.firePointer(rowGrip, 'pointerup', {clientX: 10, clientY: 118});
	assert.equal(h.announced.at(-1), 'row selected');

	h.ctx._rapierTableGripDown({
		currentTarget: colGrip,
		button: 0,
		pointerId: 2,
		clientX: 40,
		clientY: 80,
		preventDefault() {},
		stopPropagation() {},
	});
	h.firePointer(colGrip, 'pointerup', {clientX: 40, clientY: 80});
	assert.equal(h.announced.at(-1), 'column selected');

	h.announced.length = 0;
	h.ctx._rapierTableGripDown({
		currentTarget: rowGrip,
		button: 0,
		pointerId: 3,
		clientX: 10,
		clientY: 118,
		preventDefault() {},
		stopPropagation() {},
	});
	h.firePointer(rowGrip, 'pointermove', {clientX: 10, clientY: 195});
	h.firePointer(rowGrip, 'pointerup', {clientX: 10, clientY: 195});
	assert.deepEqual(h.announced, ['row moved']);

	h.announced.length = 0;
	h.ctx._rapierTableGrips(h.wrapper, {rowIndex: 0, cellIndex: 0});
	h.ctx._rapierTableGripDown({
		currentTarget: edgeGrip,
		button: 0,
		pointerId: 4,
		clientX: 84,
		clientY: 80,
		preventDefault() {},
		stopPropagation() {},
	});
	h.firePointer(edgeGrip, 'pointermove', {clientX: 116, clientY: 80});
	h.firePointer(edgeGrip, 'pointerup', {clientX: 116, clientY: 80});
	assert.equal(h.announced.length, 1);
	assert.match(h.announced[0], /^column width \d+ characters$/);

	const rtl = createTableAnnouncementHarness({rtl: true});
	rtl.setPos({rowIndex: 0, cellIndex: 0});
	rtl.fireKey({altKey: true, key: 'ArrowLeft'});
	assert.deepEqual(rtl.announced, ['column moved']);

	const headless = createTableAnnouncementHarness({withAnnouncer: false});
	headless.setPos({rowIndex: 0, cellIndex: 0});
	assert.equal(headless.fireKey({ctrlKey: true, key: ' '}).handled, true);
	assert.equal(headless.fireKey({altKey: true, key: 'ArrowDown'}).handled, true);
	assert.equal(headless.fireKey({altKey: true, shiftKey: true, key: 'ArrowRight'}).handled, true);
});
