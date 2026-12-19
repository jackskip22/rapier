// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import * as C from '../jxl/convert.mjs';
import {exhausted} from '../jxl/large-photo.mjs';

test('exhausted distinguishes genuine allocation OOM from DataView/TypedArray bounds RangeErrors', () => {
	const dv = new DataView(new ArrayBuffer(4));
	let boundsErr = null;
	try { dv.getUint32(8); } catch (e) { boundsErr = e; }
	assert.ok(boundsErr instanceof RangeError);
	assert.equal(exhausted(boundsErr), false, 'DataView bounds RangeError is corrupt input, not OOM');

	let setErr = null;
	try { new Uint8Array(2).set(new Uint8Array(5), 0); } catch (e) { setErr = e; }
	assert.ok(setErr instanceof RangeError);
	assert.equal(exhausted(setErr), false, 'TypedArray.set RangeError is corrupt input, not OOM');

	assert.equal(exhausted(Object.assign(new Error('oom'), {code: 'JXL_MEMORY'})), true);
	assert.equal(exhausted(new RangeError('Array buffer allocation failed')), true);
	assert.equal(exhausted(new RangeError('Invalid typed array length: 99999999999')), true);
});

test('outputName preserves dotted titles, strips media extensions, and sanitizes blank or illegal characters', () => {
	const taken = new Set();
	assert.equal(C.outputName('photo.jpg', taken, '.jxl'), 'photo.jxl');
	assert.equal(C.outputName('photo.png', taken, '.jxl'), 'photo-2.jxl');
	assert.equal(C.outputName('2026.12.09', taken, '.jxl'), '2026.12.09.jxl');
	assert.equal(C.outputName('Figure 1.2', taken, '.jxl'), 'Figure 1.2.jxl');
	assert.equal(C.outputName('   .jpg', taken, '.jxl'), 'picture.jxl');
	assert.equal(C.outputName('.jxl', taken, '.png'), 'picture.png');
	assert.equal(C.outputName('bad:name*?.png', taken, '.jxl'), 'bad_name__.jxl');
});

test('converter batch avoids .jxl provisional collision, keeps custom dotted renames, and continues past corrupt RangeError file', async () => {
	const viewSource = readFileSync(new URL('../jxl/view.js', import.meta.url), 'utf8')
		.replace("JSON.parse('RAPIER_JXL_VERSION')", '"8.5.0"')
		.replace("JSON.parse('RAPIER_JXL_UPLOAD_KB')", '353');

	class FakeNode {
		constructor(tag = 'div') {
			this.tagName = tag.toUpperCase(); this.className = ''; this.id = ''; this.textContent = '';
			this.value = ''; this.hidden = false; this.disabled = false; this.checked = false; this.inert = false;
			this.dataset = {}; this.children = []; this.parentNode = null; this._attrs = new Map(); this._listeners = new Map();
			this.style = {setProperty() {}, removeProperty() {}};
			this.classList = {add() {}, remove() {}, toggle() {}, contains: () => false};
		}
		get parentElement() { return this.parentNode; }
		get childNodes() { return this.children; }
		get lastElementChild() { return this.children.at(-1) || null; }
		setAttribute(k, v) { this._attrs.set(k, String(v)); if (k.startsWith('data-')) this.dataset[k.slice(5)] = String(v); }
		getAttribute(k) { return this._attrs.get(k) ?? null; }
		removeAttribute(k) { this._attrs.delete(k); }
		hasAttribute(k) { return this._attrs.has(k); }
		toggleAttribute(k, f) { if (f ?? !this._attrs.has(k)) this._attrs.set(k, ''); else this._attrs.delete(k); }
		append(...nodes) {
			for (const n of nodes) {
				if (n?.tagName === '#FRAGMENT') { const kids = [...n.children]; n.children = []; this.append(...kids); continue; }
				const node = typeof n === 'string' ? Object.assign(new FakeNode('#text'), {textContent: n}) : n;
				if (node) { node.parentNode = this; this.children.push(node); }
			}
		}
		prepend(n) { if (n) { n.parentNode = this; this.children.unshift(n); } }
		replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
		replaceWith(n) { if (!this.parentNode) return; const i = this.parentNode.children.indexOf(this); if (i >= 0) { n.parentNode = this.parentNode; this.parentNode.children[i] = n; } }
		remove() { if (!this.parentNode) return; const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = null; }
		addEventListener(t, fn) { if (!this._listeners.has(t)) this._listeners.set(t, []); this._listeners.get(t).push(fn); }
		removeEventListener() {}
		click() { for (const fn of this._listeners.get('click') || []) fn({target: this, preventDefault() {}, stopPropagation() {}}); }
		focus() {}
		showModal() { this.open = true; }
		close() { this.open = false; }
		contains(n) { for (let p = n; p; p = p.parentNode) if (p === this) return true; return false; }
		closest() { return null; }
		querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
		querySelectorAll(sel) {
			const out = [];
			const match = n => {
				if (sel === 'input[type="file"]' || sel === 'input') return n.tagName === 'INPUT';
				if (sel === 'dialog') return n.tagName === 'DIALOG';
				if (sel.startsWith('.')) return String(n.className || '').split(/\s+/).includes(sel.slice(1));
				return false;
			};
			const walk = list => { for (const c of list) { if (match(c)) out.push(c); if (c.children) walk(c.children); } };
			walk(this.children);
			return out;
		}
	}

	const body = new FakeNode('body');
	let settledCount = 0;
	const savedNames = [];
	const ctx = vm.createContext({
		Node: FakeNode, Element: FakeNode, File, Blob, Uint8Array, AbortController, AbortSignal,
		Object, String, Number, Math, Array, Set, Map, Promise, RegExp, Error, RangeError,
		setTimeout, clearTimeout, performance,
		IntersectionObserver: class { observe() {} disconnect() {} },
		window: {RapierMcpApp: {saveFile: async (_b, name) => { savedNames.push(name); return true; }}},
		document: {
			body, activeElement: null,
			documentElement: new FakeNode('html'),
			createElement: t => new FakeNode(t),
			createElementNS: (_ns, t) => new FakeNode(t),
			createDocumentFragment: () => new FakeNode('#fragment'),
			createTextNode: s => Object.assign(new FakeNode('#text'), {textContent: s}),
			querySelector: () => null,
			querySelectorAll: () => [],
			getElementById: () => null,
		},
		RapierPreferences: {read: () => undefined, write() {}},
		RapierParts: {status: () => ({status: 'ready'}), pin: () => ({bytes: 100}), check: async () => {}, need: async () => {}},
		_rapierJxlEncoderPresent: () => true,
		_rapierPartAvailable: () => false,
		_rapierJxlMakerPart: {tabs(b, still) { b.append(...still); }, bind: () => ({tab: 'still', unbind() {}})},
		_rapierSwitchSlide: () => {},
		_rapierToolFooter: () => new FakeNode('div'),
		_rapierToolAlso: () => new FakeNode('div'),
		_rapierErrorWords: (e, d) => e?.message || d,
		_rapierJxlDoor: null,
		_rapierProgressOpen: () => ({set() {}, now() {}, end() {}}),
		_rapierJxlPart: null,
		showToast() {},
		RapierJxlConvert: {
			...C,
			createPicture: () => ({source: async () => {}, finish: async () => {}, stop() {}, close() {}}),
			convert: async file => {
				await new Promise(r => setTimeout(r, 15));
				if (file.name === 'corrupt.png') {
					const dv = new DataView(new ArrayBuffer(2));
					dv.getUint32(4);
				}
				if (/\.jxl$/i.test(file.name)) {
					return {blob: new Blob([new Uint8Array([1, 2])], {type: 'image/jpeg'}), crc: 1, size: 2, before: 4, back: 'jpeg', ext: '.jpg', width: 2, height: 2};
				}
				return {blob: new Blob([new Uint8Array([3, 4])], {type: 'image/jxl'}), crc: 2, size: 2, before: 4, mode: 'high', width: 2, height: 2};
			},
		},
	});
	vm.runInContext(viewSource, ctx);
	const part = ctx._rapierJxlPart;
	part.open();
	let latestSnap = null;
	part.settled(snap => { settledCount++; latestSnap = snap; });

	const f1 = new File([new Uint8Array(8)], 'vacation.jxl', {type: 'image/jxl'});
	const f2 = new File([new Uint8Array(8)], 'corrupt.png', {type: 'image/png'});
	const f3 = new File([new Uint8Array(8)], 'vacation.jpg', {type: 'image/jpeg'});
	const f4 = new File([new Uint8Array(8)], 'custom.jxl', {type: 'image/jxl'});
	part.add([f1, f2, f3, f4]);

	const nameButtons = body.querySelectorAll('.rapier-jxl-view__row-name');
	assert.equal(nameButtons.length, 4);
	const editButtons = body.querySelectorAll('.rapier-jxl-view__icon-btn');
	const rowNodes = body.querySelectorAll('.rapier-jxl-view__row');
	const row4Edit = rowNodes[3].querySelector('.rapier-jxl-view__edit');
	row4Edit.click();
	const dialog = body.querySelector('dialog');
	assert.ok(dialog, 'details dialog opened');
	const input = dialog.querySelector('input');
	input.value = '2026.12.09.family';
	const saveBtn = dialog.querySelectorAll('.link-dialog__btn--primary')[0];
	saveBtn.click();

	for (let i = 0; i < 40 && !settledCount; i++) await new Promise(r => setTimeout(r, 10));
	assert.ok(latestSnap, 'batch settled completely');
	assert.equal(latestSnap.length, 4);
	assert.deepEqual([...latestSnap].map(r => r.state), ['done', 'failed', 'done', 'done']);
	assert.equal(latestSnap[1].name, 'corrupt.png');
	for (const btn of body.querySelectorAll('.rapier-jxl-view__row-download')) if (!btn.hidden) btn.click();
	await new Promise(r => setTimeout(r, 10));
	assert.deepEqual(savedNames, ['vacation.jpg', 'vacation.jxl', '2026.12.09.family.jpg']);
	assert.equal(nameButtons[0].textContent, 'vacation.jxl', 'unrenamed row keeps original input filename label');
	assert.equal(nameButtons[3].textContent, '2026.12.09.family.jpg', 'custom-renamed row syncs label when kept.ext settles');
});
