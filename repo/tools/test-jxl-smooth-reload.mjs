// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import * as C from '../jxl/convert.mjs';

function createFakeStorage() {
	const map = new Map();
	return {
		getItem: k => map.has(k) ? map.get(k) : null,
		setItem: (k, v) => { map.set(String(k), String(v)); },
		removeItem: k => { map.delete(String(k)); },
	};
}

function createFakeIndexedDB() {
	const stores = new Map();
	return {
		open(_name, _ver) {
			const req = {result: null, onupgradeneeded: null, onsuccess: null, onerror: null};
			setTimeout(() => {
				const db = {
					objectStoreNames: {contains: s => stores.has(s)},
					createObjectStore(s) { if (!stores.has(s)) stores.set(s, new Map()); return {}; },
					transaction(s) {
						const map = stores.get(s) || (stores.set(s, new Map()), stores.get(s));
						return {
							objectStore: () => ({
								get(k) {
									const r = {result: map.get(k), onsuccess: null, onerror: null};
									setTimeout(() => r.onsuccess?.(), 0);
									return r;
								},
								put(v, k) {
									map.set(k, v);
									const r = {onsuccess: null, onerror: null};
									setTimeout(() => r.onsuccess?.(), 0);
									return r;
								},
								delete(k) {
									map.delete(k);
									const r = {onsuccess: null, onerror: null};
									setTimeout(() => r.onsuccess?.(), 0);
									return r;
								},
							}),
						};
					},
				};
				req.result = db;
				req.onupgradeneeded?.();
				req.onsuccess?.();
			}, 0);
			return req;
		},
	};
}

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
	dispatch(t, ev = {}) { for (const fn of this._listeners.get(t) || []) fn({target: this, preventDefault() {}, stopPropagation() {}, ...ev}); }
	click() { this.dispatch('click'); }
	focus() {}
	showModal() { this.open = true; }
	close() { this.open = false; }
	contains(n) { for (let p = n; p; p = p.parentNode) if (p === this) return true; return false; }
	closest(sel) {
		for (let p = this; p; p = p.parentNode) {
			if (sel === '[data-effort]' && p._attrs?.has('data-effort')) return p;
		}
		return null;
	}
	querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
	querySelectorAll(sel) {
		const out = [];
		const match = n => {
			if (sel === 'input[type="file"]' || sel === 'input') return n.tagName === 'INPUT';
			if (sel === 'input[type="range"]') return n.tagName === 'INPUT' && n.type === 'range';
			if (sel === 'dialog') return n.tagName === 'DIALOG';
			if (sel.startsWith('.')) return String(n.className || '').split(/\s+/).includes(sel.slice(1));
			return false;
		};
		const walk = list => { for (const c of list) { if (match(c)) out.push(c); if (c.children) walk(c.children); } };
		walk(this.children);
		return out;
	}
}

function mountView({prefs, sessionStorage, indexedDB, onConvert}) {
	const viewSource = readFileSync(new URL('../jxl/view.js', import.meta.url), 'utf8')
		.replace("JSON.parse('RAPIER_JXL_VERSION')", '"8.5.0"')
		.replace("JSON.parse('RAPIER_JXL_UPLOAD_KB')", '353');
	const body = new FakeNode('body');
	const savedFiles = [];
	const ctx = vm.createContext({
		Node: FakeNode, Element: FakeNode, File, Blob, Uint8Array, AbortController, AbortSignal,
		Object, String, Number, Math, Array, Set, Map, Promise, RegExp, Error, RangeError, Date,
		setTimeout, clearTimeout, performance,
		sessionStorage, indexedDB,
		IntersectionObserver: class { observe() {} disconnect() {} },
		window: {RapierMcpApp: {saveFile: async (blob, name) => { savedFiles.push({blob, name}); return true; }}},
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
		RapierPreferences: {
			read: k => prefs.get(k),
			write: (k, v) => { prefs.set(k, v); },
		},
		RapierParts: {status: () => ({status: 'ready'}), pin: () => ({bytes: 100}), check: async () => {}, need: async () => {}},
		_rapierPartAvailable: () => false,
		_rapierJxlEncoderPresent: () => true,
		_rapierJxlMakerPart: {tabs(b, still) { b.append(...still); }, bind: () => ({tab: 'still', show() {}, unbind() {}})},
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
			convert: onConvert,
		},
	});
	vm.runInContext(viewSource, ctx);
	return {part: ctx._rapierJxlPart, body, savedFiles};
}

test('reload restores user-chosen Effort (1..9) and finished converter rows/Blobs/custom names without re-encoding, and close() clears session', async () => {
	const prefs = new Map();
	const sessionStorage = createFakeStorage();
	const indexedDB = createFakeIndexedDB();
	let encodeCalls = 0;
	const onConvert = async file => {
		encodeCalls++;
		return {
			blob: new Blob([new Uint8Array([9, 8, 7, file.size])], {type: 'image/jxl'}),
			crc: 12345, size: 4, before: file.size, mode: 'high', width: 10, height: 10,
		};
	};

	const first = mountView({prefs, sessionStorage, indexedDB, onConvert});
	first.part.open();
	assert.equal(first.part.state.settings.effort, 7);

	const slider = first.body.querySelector('input[type="range"]');
	assert.ok(slider, 'effort slider present');
	slider.value = '5';
	slider.dispatch('input');
	slider.dispatch('change');
	await new Promise(r => setTimeout(r, 20));
	assert.equal(first.part.state.settings.effort, 5);
	assert.equal(prefs.get('jxlEffort'), 5, 'user-selected effort 5 persisted in RapierPreferences');

	let settled = false;
	first.part.settled(() => { settled = true; });
	first.part.add([new File([new Uint8Array(32)], 'sunset.png', {type: 'image/png'})]);
	for (let i = 0; i < 30 && !settled; i++) await new Promise(r => setTimeout(r, 10));
	assert.equal(encodeCalls, 1);

	first.body.querySelector('.rapier-jxl-view__edit').click();
	const dlg = first.body.querySelector('dialog');
	dlg.querySelector('input').value = 'trip.2026';
	dlg.querySelector('.link-dialog__btn--primary').click();
	await new Promise(r => setTimeout(r, 30));
	assert.equal(sessionStorage.getItem('rapier:jxl:open'), '1', 'active session flagged for reload reopen');

	const reloaded = mountView({prefs, sessionStorage, indexedDB, onConvert});
	reloaded.part.open();
	for (let i = 0; i < 30; i++) await new Promise(r => setTimeout(r, 10));

	assert.equal(reloaded.part.state.settings.effort, 5, 'Effort 5 restored after reload');
	assert.equal(encodeCalls, 1, 'finished row restored from IndexedDB without re-encoding!');

	const dlBtn = reloaded.body.querySelector('.rapier-jxl-view__row-download');
	assert.ok(dlBtn && !dlBtn.hidden, 'restored row is immediately downloadable');
	dlBtn.click();
	await new Promise(r => setTimeout(r, 10));
	assert.equal(reloaded.savedFiles.length, 1);
	assert.equal(reloaded.savedFiles[0].name, 'trip.2026.jxl');
	assert.equal(reloaded.savedFiles[0].blob.size, 4);

	reloaded.part.close();
	await new Promise(r => setTimeout(r, 20));
	assert.equal(sessionStorage.getItem('rapier:jxl:open'), null);
	const fresh = mountView({prefs, sessionStorage, indexedDB, onConvert});
	fresh.part.open();
	await new Promise(r => setTimeout(r, 20));
	assert.equal(fresh.body.querySelectorAll('.rapier-jxl-view__row').length, 0, 'fresh open after close() has zero stale rows');
	assert.equal(fresh.part.state.settings.effort, 5, 'Effort preference remains remembered across sessions');
});

function makeTabMiniDom() {
	class Event { constructor(t, o = {}) { this.type = t; this.bubbles = !!o.bubbles; this.cancelable = !!o.cancelable; this.defaultPrevented = false; } preventDefault() { this.defaultPrevented = true; } }
	class CustomEvent extends Event { constructor(t, o = {}) { super(t, o); this.detail = o.detail; } }
	class Node {
		constructor(tag) { this.tagName = tag; this.children = []; this.parentNode = null; this.parentElement = null; this._text = ''; this.attributes = new Map(); this.dataset = {}; this.style = {setProperty() {}}; this.listeners = new Map(); this.className = ''; this.id = ''; this.hidden = false; this.inert = false; this.disabled = false; }
		get childNodes() { return this.children; }
		get firstElementChild() { return this.children[0] || null; }
		get lastElementChild() { return this.children.at(-1) || null; }
		get isConnected() { return true; }
		get textContent() { return this.children.length ? this.children.map(c => c.textContent).join('') : this._text; }
		set textContent(v) { this.children = []; this._text = String(v ?? ''); }
		get classList() {
			const self = this;
			const set = () => new Set(self.className.split(/\s+/).filter(Boolean));
			return {
				add(...c) { const s = set(); c.forEach(x => s.add(x)); self.className = [...s].join(' '); },
				remove(...c) { const s = set(); c.forEach(x => s.delete(x)); self.className = [...s].join(' '); },
				toggle(c, f) { const s = set(); const on = f === undefined ? !s.has(c) : !!f; if (on) s.add(c); else s.delete(c); self.className = [...s].join(' '); return on; },
				contains(c) { return set().has(c); },
			};
		}
		append(...nodes) { for (const n of nodes) { if (!n) continue; const el = typeof n === 'string' ? Object.assign(new Node('#text'), {_text: n}) : n; if (el.tagName === '#fragment') { this.append(...el.children); continue; } el.parentNode = el.parentElement = this; this.children.push(el); } }
		prepend(...nodes) { for (const n of nodes.reverse()) { n.parentNode = n.parentElement = this; this.children.unshift(n); } }
		replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
		replaceWith(n) { if (!this.parentNode) return; const i = this.parentNode.children.indexOf(this); if (i >= 0) { n.parentNode = n.parentElement = this.parentNode; this.parentNode.children[i] = n; } }
		remove() { if (!this.parentNode) return; const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = this.parentElement = null; }
		setAttribute(k, v) { this.attributes.set(k, String(v)); if (k === 'id') this.id = String(v); }
		getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
		removeAttribute(k) { this.attributes.delete(k); }
		hasAttribute(k) { return this.attributes.has(k); }
		toggleAttribute(k, f) { const on = f === undefined ? !this.hasAttribute(k) : !!f; if (on) this.setAttribute(k, ''); else this.removeAttribute(k); return on; }
		addEventListener(t, fn) { if (!this.listeners.has(t)) this.listeners.set(t, []); this.listeners.get(t).push(fn); }
		removeEventListener() {}
		focus() {}
		scrollIntoView() {}
		closest() { return null; }
		contains(n) { return n === this || this.children.some(c => c.contains?.(n)); }
		matches(sel) {
			if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
			if (sel.startsWith('#')) return this.id === sel.slice(1);
			if (sel.startsWith('[')) return false;
			return this.tagName?.toLowerCase() === sel.toLowerCase();
		}
		querySelectorAll(sel) {
			const out = [];
			const walk = n => { for (const c of n.children || []) { if (c.matches?.(sel)) out.push(c); walk(c); } };
			walk(this);
			return out;
		}
		querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
	}
	class Element extends Node {}
	const body = new Element('BODY'), docEl = new Element('HTML');
	const document = {
		body, documentElement: docEl, activeElement: body,
		createElement: t => new Element(t.toUpperCase()),
		createElementNS: (_ns, t) => new Element(t.toUpperCase()),
		createDocumentFragment: () => new Node('#fragment'),
		createTextNode: t => Object.assign(new Node('#text'), {_text: String(t)}),
		getElementById: id => body.querySelector('#' + id),
		querySelector: sel => body.querySelector(sel),
		querySelectorAll: sel => body.querySelectorAll(sel),
	};
	return {Event, CustomEvent, Node, Element, document};
}

test('closing the tab mid-batch and reopening in a new tab (fresh sessionStorage, shared localStorage + WebKit byte-only IndexedDB) keeps finished blobs without re-encoding and finishes remaining files', async () => {
	const makeStorage = () => {
		const map = new Map();
		return {
			getItem: k => map.has(k) ? map.get(k) : null,
			setItem: (k, v) => map.set(k, String(v)),
			removeItem: k => map.delete(k),
		};
	};
	const sharedLocal = makeStorage();
	const idbRecords = new Map();
	const hasBlob = (v, seen = new Set()) => {
		if (!v || typeof v !== 'object') return false;
		if (v instanceof Blob) return true;
		if (ArrayBuffer.isView(v) || v instanceof ArrayBuffer) return false;
		if (seen.has(v)) return false;
		seen.add(v);
		if (Array.isArray(v)) return v.some(x => hasBlob(x, seen));
		return Object.values(v).some(x => hasBlob(x, seen));
	};
	const webkitIdb = {
		open() {
			const req = {result: null, onupgradeneeded: null, onsuccess: null, onerror: null};
			queueMicrotask(() => {
				req.result = {
					objectStoreNames: {contains: () => true},
					createObjectStore: () => ({}),
					transaction() {
						const tx = {oncomplete: null, onerror: null, onabort: null, error: null};
						return Object.assign(tx, {
							objectStore: () => ({
								put(val, key) {
									const r = {onsuccess: null, onerror: null, error: null};
									queueMicrotask(() => {
										if (hasBlob(val)) {
											r.error = tx.error = new Error('UnknownError: Error preparing Blob/File data to be stored in object store');
											r.onerror?.(); tx.onerror?.();
										} else {
											idbRecords.set(key, structuredClone(val));
											r.onsuccess?.(); tx.oncomplete?.();
										}
									});
									return r;
								},
								get(key) {
									const r = {result: undefined, onsuccess: null, onerror: null};
									queueMicrotask(() => { r.result = idbRecords.get(key) ?? null; r.onsuccess?.(); tx.oncomplete?.(); });
									return r;
								},
								delete(key) {
									const r = {onsuccess: null, onerror: null};
									queueMicrotask(() => { idbRecords.delete(key); r.onsuccess?.(); tx.oncomplete?.(); });
									return r;
								},
							}),
						});
					},
				};
				req.onsuccess?.();
			});
			return req;
		},
	};

	const viewCode = readFileSync(new URL('../jxl/view.js', import.meta.url), 'utf8');
	const doorCode = readFileSync(new URL('../jxl/door.js', import.meta.url), 'utf8');
	assert.match(doorCode, /localStorage/, 'door.js checks localStorage for rapier:jxl:open across tab close');

	let encodeCalls = [];
	let holdSecond = null;
	const secondGate = new Promise(r => { holdSecond = r; });
	const bootTab = tabSessionStorage => {
		const dom = makeTabMiniDom();
		const ctx = {
			...dom,
			localStorage: sharedLocal,
			sessionStorage: tabSessionStorage,
			indexedDB: webkitIdb,
			IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
			addEventListener() {}, removeEventListener() {},
			Blob, File, Uint8Array, ArrayBuffer, DataView, TextEncoder, TextDecoder, URL, AbortController, AbortSignal,
			performance, setTimeout, clearTimeout, queueMicrotask, Math, Number, String, Object, Array, Map, Set, WeakMap, Promise, RegExp, Error, DOMException,
			navigator: {hardwareConcurrency: 2},
			RapierPreferences: {read: () => undefined, write: () => {}, look: () => 'light'},
			RapierParts: {status: () => ({status: 'ready'}), check: async () => {}, need: async () => {}, pin: () => ({bytes: 1000})},
			_rapierPartAvailable: id => id === 'jxl',
			_rapierPartWait: async () => {},
			_rapierSwitchSlide: () => {},
			_rapierToolAlso: () => dom.document.createElement('div'),
			_rapierJxlEncoderPresent: () => true,
			_rapierBootFactsPublished: Promise.resolve(),
			_rapierJxlDoor: {born: true, tab: ''},
			_rapierJxlMakerPart: {tabs: (body, still) => body.append(...still), bind: () => ({tab: 'still', unbind() {}})},
			_rapierProgressOpen: () => ({set() {}, now() {}, end() {}}),
			_rapierJxlPart: null,
			RapierJxlConvert: {
				QUALITY: {high: 90, veryhigh: 95, lossless: 100},
				STILL_EFFORT: {min: 1, max: 10, start: 7, long: 9, slow: 10},
				EFFORT: {min: 1, max: 9, start: 7},
				SLOW_WORDS: '',
				RECOMMENDED_SIDE: 2048,
				CARRY_BYTES: 268435456,
				ADVANCED: {limit: 1000000, limits: [500000, 1000000], sides: [0, 2048]},
				LINKS: [], LOCAL_NOTE: ['Runs locally.'],
				COMPARE: {title: 't', lines: [], basis: ''},
				EXAMPLE: {part: 'jxlexample', global: 'E', title: 't', alt: 'a', credit: '', missing: ''},
				CLIP: {part: 'jxlclip', global: 'C', title: 't', alt: 'a', caption: '', local: false, credit: '', missing: ''},
				BIG: {part: 'jxlbig', global: 'B', id: 'b', title: 't', button: 'b', alt: 'a', width: 100, height: 100, rate: 1000, focus: [0, 0], zoom: [0, 0], about: [], missing: ''},
				SCENE: {title: 's', note: '', missing: ''},
				bytesWords: b => b + ' B',
				liftToLabel: () => {},
				pickLabel: s => { s.textContent = 'Choose files'; return s; },
				qualityOf: q => Number(q) || 90,
				effortOf: e => Number(e) || 7,
				cropKey: () => '',
				mediaNote: () => '',
				showMade: () => ({node: dom.document.createElement('img'), end() {}}),
				outputName: (n, taken, ext) => { const o = n.replace(/\.[^.]+$/, '') + ext; taken.add(o.toLowerCase()); return o; },
				createPicture: () => ({source: async () => {}, finish: async () => {}, stop: () => {}, close: () => {}}),
				exhausted: () => false,
				refusal: e => String(e?.message || e),
				async convert(file) {
					encodeCalls.push(file.name);
					if (file.name === 'second.jpg' && holdSecond) await secondGate;
					const out = new Uint8Array([0xFF, 0x0A, file.size & 255]);
					return {blob: new Blob([out], {type: 'image/jxl'}), crc: 123, size: out.length, before: file.size, mode: 'high', jpeg: true};
				},
			},
		};
		ctx.window = ctx;
		ctx.globalThis = ctx;
		vm.runInNewContext(viewCode, ctx);
		return ctx;
	};

	const tab1 = bootTab(makeStorage());
	await new Promise(r => setTimeout(r, 30));
	const f1 = new File([new Uint8Array([1, 2, 3, 4, 5])], 'first.jpg', {type: 'image/jpeg'});
	const f2 = new File([new Uint8Array([6, 7, 8, 9, 10, 11])], 'second.jpg', {type: 'image/jpeg'});
	tab1._rapierJxlPart.add([f1, f2]);

	for (let i = 0; i < 50; i++) {
		const rec = [...idbRecords.values()][0];
		if (rec?.rows?.[0]?.result) break;
		await new Promise(r => setTimeout(r, 15));
	}
	const midRecord = [...idbRecords.values()][0];
	assert.ok(midRecord?.rows?.[0]?.result, 'first.jpg checkpointed to WebKit byte-only IndexedDB mid-batch before batch settled');

	const releaseSecond = holdSecond;
	holdSecond = null;
	releaseSecond();

	encodeCalls = [];
	const tab2 = bootTab(makeStorage());
	for (let i = 0; i < 60; i++) {
		await new Promise(r => setTimeout(r, 20));
		const domRows = tab2.document.querySelectorAll('.rapier-jxl-view__row');
		if (domRows.length === 2 && [...domRows].every(r => !r.querySelector('.rapier-jxl-view__row-download').hidden)) break;
	}
	const domRows2 = tab2.document.querySelectorAll('.rapier-jxl-view__row');
	assert.equal(domRows2.length, 2, 'Tab 2 restored all 2 batch rows after Tab 1 closed mid-batch');
	assert.equal([...domRows2].every(r => !r.querySelector('.rapier-jxl-view__row-download').hidden), true, 'All 2 rows finished in Tab 2');
	assert.deepEqual(encodeCalls, ['second.jpg'], 'Already-finished first.jpg restored from checkpoint without re-encoding');
});
