// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {WATER_PIGMENTS, WATER_BRUSHES, WATER_SPECIALTY_PIGMENTS} from './water-data.mjs';
import * as Order from './watercolor-order.mjs';
import {FAMILY_PRODUCTS, familyProduct, nativeProduct, pageProducts, pageProductsSource, rapierProFeaturesHere} from '../family/products.mjs';
import {proStateSource} from '../family/pro-state.mjs';
import * as ControlsRegistry from '../agent/controls.mjs';
import {carriedSource} from '../tools/carried-palette.mjs';

const platformSrc = readFileSync(new URL('../shell/platform.js', import.meta.url), 'utf8');
const watercolorPageSrc = readFileSync(new URL('./watercolor-page.js', import.meta.url), 'utf8');
const waterProSrc = readFileSync(new URL('./water-pro.js', import.meta.url), 'utf8');
const waterToolSrc = readFileSync(new URL('./water-tool.js', import.meta.url), 'utf8');
const drawJsSrc = readFileSync(new URL('./draw.js', import.meta.url), 'utf8');
const controlsJsSrc = readFileSync(new URL('./controls.js', import.meta.url), 'utf8');
const uiOpenSrc = readFileSync(new URL('../editor/ui-open.js', import.meta.url), 'utf8');
const sheetsSrc = readFileSync(new URL('../editor/sheets.js', import.meta.url), 'utf8');
const proCheckoutRaw = readFileSync(new URL('../pro-checkout.json', import.meta.url), 'utf8').trim();
const drawCssSrc = readFileSync(new URL('../editor/styles/rapier-draw.css', import.meta.url), 'utf8');

function skipStringOrComment(source, idx) {
	const ch = source[idx];
	const next = source[idx + 1];
	if (ch === '/' && next === '/') {
		const nl = source.indexOf('\n', idx + 2);
		return nl < 0 ? source.length : nl + 1;
	}
	if (ch === '/' && next === '*') {
		const end = source.indexOf('*/', idx + 2);
		return end < 0 ? source.length : end + 2;
	}
	if (ch === "'" || ch === '"' || ch === '`') {
		let i = idx + 1;
		while (i < source.length) {
			if (source[i] === '\\') { i += 2; continue; }
			if (source[i] === ch) return i + 1;
			i++;
		}
		return source.length;
	}
	return -1;
}

function extractFn(source, name) {
	const at = source.indexOf('function ' + name + '(');
	assert.ok(at >= 0, 'expected function ' + name);
	let i = source.indexOf('(', at);
	let parenDepth = 0;
	while (i < source.length) {
		const jumped = skipStringOrComment(source, i);
		if (jumped >= 0) { i = jumped; continue; }
		if (source[i] === '(') parenDepth++;
		else if (source[i] === ')' && --parenDepth === 0) { i++; break; }
		i++;
	}
	while (i < source.length && source[i] !== '{') i++;
	let braceDepth = 0;
	while (i < source.length) {
		const jumped = skipStringOrComment(source, i);
		if (jumped >= 0) { i = jumped; continue; }
		if (source[i] === '{') braceDepth++;
		else if (source[i] === '}' && --braceDepth === 0) return source.slice(at, i + 1);
		i++;
	}
	throw new Error('Unclosed function ' + name);
}

const drawFnsSrc = [
	'_rapierWatercolorApp',
	'_rapierWatercolorFree',
	'_rapierWatercolorDemo',
].map(name => extractFn(drawJsSrc, name)).join('\n');

const waterToolFnsSrc = [
	'_rapierWaterLockName',
	'_rapierWaterLockShow',
	'_rapierWaterLockHide',
	'_rapierWaterLockSync',
	'_rapierWaterLockOffer',
	'_rapierWaterWebSite',
	'_rapierWaterMoreInApps',
].map(name => extractFn(waterToolSrc, name)).join('\n');

const windowsProTermsLine = sheetsSrc.match(/^const _sheetsWindowsProTerms\s*=[^\n]+/m)?.[0];
assert.ok(windowsProTermsLine, 'expected _sheetsWindowsProTerms in editor/sheets.js');
const sheetsProSrc = [
	extractFn(sheetsSrc, '_sheetsDom'),
	windowsProTermsLine,
	extractFn(sheetsSrc, '_sheetsEnsureProOverlay'),
	extractFn(sheetsSrc, '_sheetsOpenProSheet'),
	extractFn(sheetsSrc, '_sheetsRenderProSheet'),
	'globalThis._rapierSheetsPart = Object.freeze({openPro: _sheetsOpenProSheet, renderPro: _sheetsRenderProSheet});',
].join('\n');

const uiOpenProSrc = extractFn(uiOpenSrc, '_rapierUiOpenProSheet');

class MiniElement {
	constructor(tagName, ownerDocument) {
		this.tagName = String(tagName || 'div').toUpperCase();
		this.ownerDocument = ownerDocument;
		this.id = '';
		this.className = '';
		this.hidden = false;
		this.disabled = false;
		this.inert = false;
		this.type = '';
		this.value = '';
		this.offsetHeight = 44;
		this._text = '';
		this._html = '';
		this.style = {setProperty() {}};
		this.dataset = {};
		this.attributes = new Map();
		this.children = [];
		this.parentElement = null;
		this.listeners = new Map();
		const self = this;
		this.classList = {
			_set() { return new Set(self.className.split(/\s+/).filter(Boolean)); },
			add(...names) { const s = this._set(); for (const n of names) if (n) s.add(n); self.className = [...s].join(' '); },
			remove(...names) { const s = this._set(); for (const n of names) s.delete(n); self.className = [...s].join(' '); },
			contains(name) { return this._set().has(name); },
			toggle(name, force) {
				const has = this.contains(name);
				const next = force === undefined ? !has : !!force;
				if (next) this.add(name); else this.remove(name);
				return next;
			},
		};
	}
	get isConnected() { return true; }
	get textContent() {
		if (this.children.length) return this.children.map(c => c.textContent).join('');
		return this._text;
	}
	set textContent(v) {
		this.children = [];
		this._html = '';
		this._text = String(v ?? '');
	}
	get innerHTML() { return this._html; }
	set innerHTML(v) {
		this._html = String(v ?? '');
		this._text = '';
	}
	setAttribute(name, value) {
		const str = String(value);
		this.attributes.set(name, str);
		if (name === 'id') this.id = str;
		if (name === 'class') this.className = str;
		if (name.startsWith('data-')) {
			const camel = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
			this.dataset[camel] = str;
		}
	}
	getAttribute(name) {
		if (name === 'id' && this.id) return this.id;
		if (name === 'class' && this.className) return this.className;
		return this.attributes.has(name) ? this.attributes.get(name) : null;
	}
	hasAttribute(name) { return this.attributes.has(name); }
	removeAttribute(name) { this.attributes.delete(name); }
	append(...nodes) {
		for (const node of nodes) {
			if (node && typeof node === 'object') {
				node.parentElement = this;
				this.children.push(node);
			}
		}
	}
	appendChild(node) { this.append(node); return node; }
	replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
	remove() {
		if (!this.parentElement) return;
		this.parentElement.children = this.parentElement.children.filter(c => c !== this);
		this.parentElement = null;
	}
	addEventListener(type, fn) {
		if (!this.listeners.has(type)) this.listeners.set(type, []);
		this.listeners.get(type).push(fn);
	}
	removeEventListener() {}
	focus() {}
	blur() {}
	matches() { return false; }
	getClientRects() { return this.hidden ? [] : [{width: 100, height: 32}]; }
	closest() { return null; }
	_walk(fn) {
		for (const child of this.children) {
			if (fn(child)) return child;
			const hit = child._walk(fn);
			if (hit) return hit;
		}
		return null;
	}
	_collect(fn, out = []) {
		for (const child of this.children) {
			if (fn(child)) out.push(child);
			child._collect(fn, out);
		}
		return out;
	}
	querySelector(sel) {
		return this._walk(el => matchSimpleSelector(el, sel));
	}
	querySelectorAll(sel) {
		return this._collect(el => matchSimpleSelector(el, sel));
	}
}

function matchSimpleSelector(el, sel) {
	const s = sel.trim();
	if (s.startsWith('#')) return el.id === s.slice(1);
	if (s.startsWith('.')) return el.classList.contains(s.slice(1));
	const attrEq = /^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/.exec(s);
	if (attrEq) return el.getAttribute(attrEq[1]) === attrEq[2];
	const attrBare = /^\[([a-zA-Z0-9_-]+)\]$/.exec(s);
	if (attrBare) return el.hasAttribute(attrBare[1]);
	return el.tagName.toLowerCase() === s.toLowerCase();
}

function makeMiniDocument() {
	const doc = {
		activeElement: null,
		createElement(tag) { return new MiniElement(tag, doc); },
		createElementNS(_ns, tag) { return new MiniElement(tag, doc); },
		getElementById(id) { return doc.body._walk(el => el.id === id) || doc.head._walk(el => el.id === id) || null; },
		querySelector(sel) { return doc.body.querySelector(sel) || doc.head.querySelector(sel); },
		querySelectorAll(sel) { return [...doc.head.querySelectorAll(sel), ...doc.body.querySelectorAll(sel)]; },
		addEventListener() {},
		removeEventListener() {},
	};
	doc.documentElement = new MiniElement('html', doc);
	doc.head = new MiniElement('head', doc);
	doc.body = new MiniElement('body', doc);
	return doc;
}

function renderPigmentsHTML(ctx) {
	const ordered = Order.watercolorOrdered(ctx._rapierWaterAllPigments());
	return '<div class="rapier-draw-palette" data-palette="standard">' +
		ordered.map(pigment => '<button type="button" class="rapier-draw-swatch' +
			(ctx._rapierWaterChoiceLocked('pigment', pigment.id) ? ' rapier-draw-swatch--locked' : '') +
			'" data-water-pigment="' + pigment.id + '" aria-label="' + pigment.name + '"></button>').join('') +
		'</div>' + ctx._rapierWaterProPigmentsHTML();
}

function renderBrushesHTML(ctx) {
	const ordered = Order.watercolorBrushesOrdered(ctx._rapierWaterAllBrushes());
	return ordered.map(brush => '<button type="button" class="rapier-draw-chip' +
		(ctx._rapierWaterChoiceLocked('brush', brush.id) ? ' rapier-draw-chip--locked' : '') +
		'" data-water-brush="' + brush.id + '" aria-label="' + brush.name + '"></button>').join('');
}

function parseTrayButtons(html, attr) {
	const re = new RegExp(`<button[^>]*class="([^"]*)"[^>]*data-water-${attr}="([^"]+)"`, 'g');
	const rows = [];
	let m;
	while ((m = re.exec(html)) !== null) {
		rows.push({
			id: m[2],
			className: m[1],
			locked: m[1].includes('--locked'),
		});
	}
	return rows;
}

async function createPlaceHarness({platform, app = '', pathname = '/', unlocked = false} = {}) {
	const doc = makeMiniDocument();
	const surface = doc.createElement('div');
	surface.className = 'rapier-draw-surface';
	const pigmentsPanel = doc.createElement('div');
	pigmentsPanel.setAttribute('data-draw-panel', 'waterPigments');
	pigmentsPanel.hidden = false;
	const brushesPanel = doc.createElement('div');
	brushesPanel.setAttribute('data-draw-panel', 'waterBrushes');
	brushesPanel.hidden = true;
	const lockStrip = doc.createElement('div');
	lockStrip.className = 'rapier-draw-water-lock';
	lockStrip.setAttribute('data-water-lock', '');
	lockStrip.hidden = true;
	const lockName = doc.createElement('span');
	lockName.setAttribute('data-water-lock-name', '');
	const lockOffer = doc.createElement('button');
	lockOffer.setAttribute('data-water-lock-offer', '');
	lockStrip.append(lockName, lockOffer);
	surface.append(pigmentsPanel, brushesPanel, lockStrip);
	doc.body.append(surface);

	const toasts = [];
	const hostCalls = [];
	let watercolorProOffers = 0;
	let hostOnMessage = null;
	let proUnlocked = unlocked;

	const storage = new Map();
	const domListeners = new Map();
	const isWeb = platform === 'web';
	const origin = isWeb ? 'https://rapier.website' : 'http://127.0.0.1:47190';

	const makeReceipt = () => {
		const prod = nativeProduct(platform, app);
		if (!prod) return null;
		return {
			app: prod.app,
			product: prod.product,
			revision: 1,
			state: proUnlocked ? 'unlocked' : 'locked',
			ownership: proUnlocked ? 'owned' : 'absent',
			message: '',
		};
	};

	const env = {
		console,
		setTimeout,
		clearTimeout,
		queueMicrotask,
		structuredClone,
		HTMLElement: MiniElement,
		TextEncoder,
		TextDecoder,
		Uint8Array,
		ArrayBuffer,
		DataView,
		Blob,
		URL,
		URLSearchParams,
		crypto: globalThis.crypto,
		btoa: str => Buffer.from(str, 'binary').toString('base64'),
		atob: b64 => Buffer.from(b64, 'base64').toString('binary'),
		requestAnimationFrame: fn => { fn(); return 1; },
		cancelAnimationFrame() {},
		localStorage: {
			getItem: k => (storage.has(k) ? storage.get(k) : null),
			setItem: (k, v) => { storage.set(k, String(v)); },
			removeItem: k => { storage.delete(k); },
		},
		location: {
			protocol: isWeb ? 'https:' : 'http:',
			hostname: isWeb ? 'rapier.website' : '127.0.0.1',
			port: isWeb ? '' : '47190',
			origin,
			pathname,
			search: '',
			hash: '',
			href: origin + pathname,
		},
		history: {state: null, length: 1, replaceState() {}, pushState() {}, go() {}},
		navigator: {userAgent: 'Mozilla/5.0'},
		document: doc,
		addEventListener: (type, fn) => {
			if (!domListeners.has(type)) domListeners.set(type, new Set());
			domListeners.get(type).add(fn);
		},
		removeEventListener: (type, fn) => domListeners.get(type)?.delete(fn),
		dispatchEvent: evt => {
			for (const fn of domListeners.get(evt.type) || []) fn(evt);
			return true;
		},
		CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
		Event: class Event { constructor(type) { this.type = type; } },
		RapierPreferenceDefinitions: {PREFERENCE_DEFINITIONS: {}},
		RapierWatercolorControls: ControlsRegistry,
		RapierWatercolorOrder: Order,
		RapierDrawWater: {
			WATER_PIGMENTS,
			WATER_SPECIALTY_PIGMENTS,
			WATER_BRUSHES,
			WATER_PAPERS: [{id: 'cold-press', name: 'Cold press'}],
			WATER_PRO_PAPERS: [],
			WATER_STRENGTHS: [{id: 'firm', name: 'Firm', load: 0.5, water: 0.6}],
			WATER_TOOLS: [{id: 'brush', name: 'Brush'}],
			WATER_CONTROLS: {
				size: {min: 0, max: 100, default: 50},
				water: {min: 0, max: 1, default: 0.6},
				load: {min: 0, max: 1, default: 0.5},
				flow: {min: 0, max: 1, default: 0.45},
				bleed: {min: 0, max: 1, default: 0.5},
				edge: {min: 0, max: 1, default: 0.5},
				granulation: {min: 0, max: 1, default: 0.45},
				dry: {min: 0, max: 1, default: 0.4},
				angle: {min: 0, max: 179, default: 45},
				firm: {default: true},
				follow: {default: false},
			},
			isWaterSpecialtyPigment: pid => WATER_SPECIALTY_PIGMENTS.some(r => r.id === pid),
			waterPaperById: () => null,
			waterPigmentById: pid => WATER_PIGMENTS.find(r => r.id === pid) || WATER_SPECIALTY_PIGMENTS.find(r => r.id === pid) || null,
			waterBrushById: bid => WATER_BRUSHES.find(r => r.id === bid) || null,
			waterPigmentColour: pid => (WATER_PIGMENTS.find(r => r.id === pid) || WATER_SPECIALTY_PIGMENTS.find(r => r.id === pid))?.colour || '#1f4e8c',
			waterStrengthOf: () => ({id: 'firm', name: 'Firm'}),
			waterHandUi: v => v,
		},
		RAPIER_DRAW_ICONS: new Proxy({}, {get: (_, k) => `<svg data-icon="${String(k)}"></svg>`}),
		_rapierDocumentNameIsAdmissible: name => typeof name === 'string' && name.length > 0,
		_rapierBootstrapRuntime: {pendingIntake: null, complete: true},
		_rapierDrawState: {
			open: true,
			finishing: false,
			session: 1,
			surface,
			waterPanel: 'waterPigments',
			waterLock: null,
			waterMixing: false,
			waterSettings: {
				brush: 'water/round',
				tool: 'brush',
				pigment: 'ultramarine',
				paper: 'cold-press',
				size: 50,
				water: 0.6,
				load: 0.5,
				flow: 0.45,
				bleed: 0.5,
				edge: 0.5,
				granulation: 0.45,
				dry: 0.4,
				strength: 'firm',
				angle: 45,
				follow: false,
				sampling: false,
			},
			waterBrushes: [],
			undoStack: [],
			redoStack: [],
		},
		_rapierDrawTool: () => 'water',
		_rapierDrawEscapeAttr: s => String(s),
		_rapierWaterEngine: () => env.RapierDrawWater,
		_rapierWaterState: () => env._rapierDrawState.waterSettings,
		_rapierWaterOwn: () => env._rapierDrawState.waterBrushes,
		_rapierWaterSet: (k, v) => { env._rapierDrawState.waterSettings[k] = v; },
		_rapierWatercolorProOffer: () => { watercolorProOffers += 1; },
		showToast: (msg, kind) => { toasts.push({msg, kind}); },
		rapier: {compare: {active: false}, document: {filename: ''}},
		_rapierUi: {refs: {}},
		_rapierUiPlatformFacts: () => ({pro: env.RapierPlatform?.pro?.supported === true}),
		_rapierUiDialogIsOpen: el => !!(el && el.classList?.contains('open')),
		openDialog: el => { if (el) { el.classList.add('open'); el.inert = false; el.removeAttribute('aria-hidden'); } },
		closeDialog: el => { if (el) { el.classList.remove('open'); el.inert = true; el.setAttribute('aria-hidden', 'true'); } },
		_rapierUiCloseProSheet: () => { env.closeDialog(env._rapierUi.refs.proOverlay); },
		_rapierUiProRestoreFields: () => [doc.getElementById('pro-sheet-input'), doc.getElementById('pro-sheet-receipt')],
		_rapierProFeaturesHere: () => rapierProFeaturesHere({
			windows: env.RapierPlatform?.environment?.id === 'windows',
			paints: env.RapierPlatform?.environment?.paints !== false,
		}),
		_rapierFeatureAllowed: feature => {
			if (env.RapierPlatform?.pro?.supported !== true) return true;
			return proUnlocked || !env.RapierProducts.PRO_FEATURES.some(f => f.id === feature);
		},
		_rapierRequireFeature: (feature, detail) => {
			if (env._rapierFeatureAllowed(feature)) return true;
			env._rapierUiOpenProSheet({...(detail || {}), feature});
			return false;
		},
		renderProSheet: () => env._rapierSheetsPart?.renderPro(),
	};

	env._rapierUiPro = {
		feature: '',
		busy: false,
		restoreOpen: false,
		returnFocus: null,
		returnSurface: '',
		get unlocked() { return proUnlocked; },
		featureCopy() {
			const row = env.RapierProducts?.PRO_FEATURES?.find(item => item.id === this.feature);
			return row ? row.name + ' is part of Rapier Pro.' : '';
		},
		statusText() { return ''; },
		restore: async () => {},
	};

	if (!isWeb) {
		env.__RAPIER_NATIVE_PLATFORM_ID = platform;
		env.__RAPIER_NATIVE_APP = app;
		env.RapierHost = {
			postMessage(raw) {
				const parsed = JSON.parse(raw);
				hostCalls.push(parsed);
				if (parsed.operation === 'platform.state' && hostOnMessage) {
					queueMicrotask(() => hostOnMessage({
						data: JSON.stringify({
							type: 'response',
							id: parsed.id,
							ok: true,
							result: {
								platformId: platform,
								capabilities: {
									share: true,
									saveAs: true,
									saveInPlace: true,
									...(platform === 'android' ? {waterPro: true} : {}),
								},
								pro: makeReceipt(),
								recents: [],
								pendingIntake: false,
							},
						}),
					}));
				} else if (parsed.operation === 'water.pro.authorize' && hostOnMessage) {
					queueMicrotask(() => hostOnMessage({
						data: JSON.stringify({
							type: 'response',
							id: parsed.id,
							ok: true,
							result: {authorized: proUnlocked},
						}),
					}));
				} else if (hostOnMessage) {
					queueMicrotask(() => hostOnMessage({
						data: JSON.stringify({type: 'response', id: parsed.id, ok: true, result: {}}),
					}));
				}
			},
			get onmessage() { return hostOnMessage; },
			set onmessage(fn) { hostOnMessage = fn; },
		};
	}

	env.window = env;
	env.self = env;
	env.top = env;
	env.globalThis = env;

	const compiledPlatform = isWeb
		? platformSrc.replace("'RAPIER_PRO_CHECKOUT_CONFIG'", JSON.stringify(proCheckoutRaw))
		: platformSrc;

	vm.createContext(env);
	vm.runInContext(pageProductsSource() + '\n' + proStateSource(), env, {filename: 'rapier-products.js'});
	vm.runInContext(compiledPlatform, env, {filename: 'shell/platform.js'});
	await env.RapierPlatform.environment.ready();
	vm.runInContext(watercolorPageSrc, env, {filename: 'draw/watercolor-page.js'});
	vm.runInContext(drawFnsSrc, env, {filename: 'draw/draw-slice.js'});
	vm.runInContext(waterProSrc, env, {filename: 'draw/water-pro.js'});
	vm.runInContext(waterToolFnsSrc, env, {filename: 'draw/water-tool-slice.js'});
	vm.runInContext(uiOpenProSrc, env, {filename: 'editor/ui-open-slice.js'});
	vm.runInContext(sheetsProSrc, env, {filename: 'editor/sheets-slice.js'});
	vm.runInContext(controlsJsSrc, env, {filename: 'draw/controls.js'});

	const tapTrayItem = async (key, id) => {
		const panel = key === 'pigment' ? 'waterPigments' : 'waterBrushes';
		env._rapierDrawState.waterPanel = panel;
		pigmentsPanel.hidden = panel !== 'waterPigments';
		brushesPanel.hidden = panel !== 'waterBrushes';
		if (!env._rapierWaterCarried(key, id)) {
			env._rapierWaterLockHide();
			env._rapierWaterMoreInRapier();
			return 'exclusive';
		}
		if (env._rapierWaterChoiceLocked(key, id)) {
			env._rapierWaterLockShow(key, id, panel);
			return 'locked-strip';
		}
		env._rapierWaterLockHide();
		const ok = await env._rapierWaterProChoose(key, id);
		return ok ? 'painted' : 'refused';
	};

	return {
		env,
		doc,
		lockStrip,
		lockName,
		lockOffer,
		toasts,
		hostCalls,
		get watercolorProOffers() { return watercolorProOffers; },
		setUnlocked(next) {
			proUnlocked = next;
			if (!isWeb && hostOnMessage) {
				hostOnMessage({
					data: JSON.stringify({
						type: 'event',
						event: 'pro.state',
						detail: makeReceipt(),
					}),
				});
			}
		},
		tapTrayItem,
	};
}

function docRemoveAppsSheet(doc) {
	const el = doc.getElementById('rapier-wc-apps-overlay');
	if (el && el.parentElement) {
		const idx = el.parentElement.children.indexOf(el);
		if (idx >= 0) el.parentElement.children.splice(idx, 1);
	}
}

const EXPECTED_COLOR_IDS = Order.watercolorOrdered(WATER_PIGMENTS).map(p => p.id);
const EXPECTED_SPECIALTY_IDS = WATER_SPECIALTY_PIGMENTS.map(p => p.id);
const EXPECTED_BRUSH_IDS = Order.watercolorBrushesOrdered(WATER_BRUSHES).map(b => b.id);

test('website Draw and /watercolor show 18 colors, 6 specialty pigments, and 14 brushes in the one order, 12 and 6 paint free, locked taps open both Rapier Pro and Watercolor for Android and Windows, and payment stays off', async () => {
	assert.deepEqual(JSON.parse(proCheckoutRaw), {pro: null, publicKey: null}, 'pro-checkout.json keeps payment off at 1.3.0 launch');
	assert.match(drawCssSrc, /\.rapier-draw-chip--locked,\s*\.rapier-draw-swatch--locked\s*\{\s*opacity:\s*\.5\s*\}/, 'locked swatches and brush chips render half clear');

	for (const pathname of ['/', '/watercolor']) {
		const h = await createPlaceHarness({platform: 'web', pathname});
		assert.equal(h.env.RapierPlatform.pro.supported, false, `payment stays off on ${pathname}`);
		assert.equal(h.env._rapierWaterProOffered(), true, `watercolor Pro range is offered on ${pathname}`);
		assert.equal(h.env._rapierWaterProAvailable(), false, `paid items stay locked before Pro on ${pathname}`);

		const pigmentsHtml = renderPigmentsHTML(h.env);
		assert.match(pigmentsHtml, /<span>Specialty pigments<\/span>/);
		const pigmentBtns = parseTrayButtons(pigmentsHtml, 'pigment');
		assert.equal(pigmentBtns.length, 24, `18 standard + 6 specialty pigments on ${pathname}`);
		assert.deepEqual(pigmentBtns.slice(0, 18).map(b => b.id), EXPECTED_COLOR_IDS, '18 standard colors in the one order');
		assert.deepEqual(pigmentBtns.slice(18).map(b => b.id), EXPECTED_SPECIALTY_IDS, '6 specialty pigments in order');
		assert.equal(pigmentBtns.slice(0, 12).every(b => !b.locked), true, 'first 12 colors paint free on website');
		assert.equal(pigmentBtns.slice(12).every(b => b.locked), true, 'remaining 6 colors + 6 specialty pigments are half-clear locked');

		const brushesHtml = renderBrushesHTML(h.env);
		const brushBtns = parseTrayButtons(brushesHtml, 'brush');
		assert.equal(brushBtns.length, 14, `all 14 brushes show on ${pathname}`);
		assert.deepEqual(brushBtns.map(b => b.id), EXPECTED_BRUSH_IDS, '14 brushes in the one order');
		assert.equal(brushBtns.slice(0, 6).every(b => !b.locked), true, 'first 6 brushes paint free on website');
		assert.equal(brushBtns.slice(6).every(b => b.locked), true, 'remaining 8 brushes are half-clear locked');

		const desc = h.env.RapierControls.describe();
		assert.deepEqual(desc.freeCounts, {colors: 12, brushes: 6});
		assert.equal(desc.options.pigments.filter(p => !p.specialty).length, 18);
		assert.equal(desc.options.pigments.filter(p => p.specialty).length, 6);
		assert.equal(desc.options.pigments.filter(p => !p.locked).length, 12);
		assert.equal(desc.options.brushes.length, 14);
		assert.equal(desc.options.brushes.filter(b => !b.locked).length, 6);

		assert.equal(await h.tapTrayItem('pigment', EXPECTED_COLOR_IDS[11]), 'painted');
		assert.equal(h.env._rapierWaterState().pigment, EXPECTED_COLOR_IDS[11]);
		assert.equal(await h.tapTrayItem('brush', EXPECTED_BRUSH_IDS[5]), 'painted');
		assert.equal(h.env._rapierWaterState().brush, EXPECTED_BRUSH_IDS[5]);

		for (const [key, lockedId] of [['pigment', EXPECTED_COLOR_IDS[12]], ['pigment', EXPECTED_SPECIALTY_IDS[0]], ['brush', EXPECTED_BRUSH_IDS[6]]]) {
			docRemoveAppsSheet(h.doc);
			assert.equal(await h.tapTrayItem(key, lockedId), 'locked-strip');
			assert.equal(h.lockStrip.hidden, true, 'website opens More in the apps directly instead of Unlock with Rapier Pro strip');
			const appsOverlay = h.doc.getElementById('rapier-wc-apps-overlay');
			assert.ok(appsOverlay, `More in the apps sheet opens on ${pathname} for ${lockedId}`);
			assert.equal(appsOverlay.getAttribute('aria-label'), 'More in the apps');
			assert.match(appsOverlay.textContent, /More in the apps/);
			assert.match(appsOverlay.textContent, /Coming soon/);
			assert.doesNotMatch(appsOverlay.textContent, /buy|price|usd|\$|opening soon/i);
			const links = appsOverlay.querySelectorAll('a');
			assert.equal(links.length, 2, 'Microsoft Store and Google Play links; App Store is non-linked coming soon');
			assert.equal(links[0].getAttribute('href'), 'https://apps.microsoft.com/detail/9P0C7CK0G1CM');
			assert.equal(links[1].getAttribute('href'), 'https://play.google.com/store/apps/details?id=app.rapier');
		}
	}
});

test('Watercolor for Android shows 18 colors, 6 specialty pigments, and 14 brushes in the one order, 7 and 5 paint free, and a locked tap opens Watercolor Pro', async () => {
	const h = await createPlaceHarness({platform: 'android', app: 'watercolor', unlocked: false});

	const pigmentBtns = parseTrayButtons(renderPigmentsHTML(h.env), 'pigment');
	assert.equal(pigmentBtns.length, 24);
	assert.deepEqual(pigmentBtns.slice(0, 18).map(b => b.id), EXPECTED_COLOR_IDS);
	assert.deepEqual(pigmentBtns.slice(18).map(b => b.id), EXPECTED_SPECIALTY_IDS);
	assert.equal(pigmentBtns.slice(0, 7).every(b => !b.locked), true, 'first 7 colors paint free');
	assert.equal(pigmentBtns.slice(7).every(b => b.locked), true, 'remaining 11 colors + 6 specialty pigments are half-clear locked');

	const brushBtns = parseTrayButtons(renderBrushesHTML(h.env), 'brush');
	assert.equal(brushBtns.length, 14);
	assert.deepEqual(brushBtns.map(b => b.id), EXPECTED_BRUSH_IDS);
	assert.equal(brushBtns.slice(0, 5).every(b => !b.locked), true, 'first 5 brushes paint free');
	assert.equal(brushBtns.slice(5).every(b => b.locked), true, 'remaining 9 brushes are half-clear locked');

	assert.equal(await h.tapTrayItem('pigment', EXPECTED_COLOR_IDS[6]), 'painted');
	assert.equal(await h.tapTrayItem('brush', EXPECTED_BRUSH_IDS[4]), 'painted');

	assert.equal(await h.tapTrayItem('pigment', EXPECTED_COLOR_IDS[7]), 'locked-strip');
	assert.equal(h.lockStrip.hidden, false);
	assert.equal(h.lockOffer.textContent, 'Unlock with Watercolor Pro');
	h.env._rapierWaterLockOffer();
	assert.equal(h.watercolorProOffers, 1, 'Unlock strip opens Watercolor Pro on Android');

	assert.equal(await h.tapTrayItem('brush', EXPECTED_BRUSH_IDS[5]), 'locked-strip');
	h.env._rapierWaterLockOffer();
	assert.equal(h.watercolorProOffers, 2);
});

test('Watercolor for Windows shows 18 colors, 6 specialty pigments, and 14 brushes in the one order, 7 and 5 paint free, and a locked tap opens Watercolor Pro', async () => {
	const h = await createPlaceHarness({platform: 'windows', app: 'watercolor', unlocked: false});

	const pigmentBtns = parseTrayButtons(renderPigmentsHTML(h.env), 'pigment');
	assert.equal(pigmentBtns.length, 24, 'Windows Watercolor now shows all 18 colors and 6 specialty pigments');
	assert.deepEqual(pigmentBtns.slice(0, 18).map(b => b.id), EXPECTED_COLOR_IDS);
	assert.deepEqual(pigmentBtns.slice(18).map(b => b.id), EXPECTED_SPECIALTY_IDS);
	assert.equal(pigmentBtns.slice(0, 7).every(b => !b.locked), true, 'first 7 colors paint free');
	assert.equal(pigmentBtns.slice(7).every(b => b.locked), true, 'remaining 11 colors + 6 specialty pigments are half-clear locked');

	const brushBtns = parseTrayButtons(renderBrushesHTML(h.env), 'brush');
	assert.equal(brushBtns.length, 14);
	assert.deepEqual(brushBtns.map(b => b.id), EXPECTED_BRUSH_IDS);
	assert.equal(brushBtns.slice(0, 5).every(b => !b.locked), true, 'first 5 brushes paint free');
	assert.equal(brushBtns.slice(5).every(b => b.locked), true, 'remaining 9 brushes are half-clear locked');

	assert.equal(await h.tapTrayItem('pigment', EXPECTED_COLOR_IDS[6]), 'painted');
	assert.equal(await h.tapTrayItem('brush', EXPECTED_BRUSH_IDS[4]), 'painted');

	assert.equal(await h.tapTrayItem('pigment', EXPECTED_SPECIALTY_IDS[0]), 'locked-strip');
	assert.equal(h.lockStrip.hidden, false);
	assert.equal(h.lockOffer.textContent, 'Unlock with Watercolor Pro');
	h.env._rapierWaterLockOffer();
	assert.equal(h.watercolorProOffers, 1, 'Unlock strip opens Watercolor Pro on Windows');

	const owned = await createPlaceHarness({platform: 'windows', app: 'watercolor', unlocked: true});
	const unlockedPigments = parseTrayButtons(renderPigmentsHTML(owned.env), 'pigment');
	const unlockedBrushes = parseTrayButtons(renderBrushesHTML(owned.env), 'brush');
	assert.equal(unlockedPigments.length, 24);
	assert.equal(unlockedPigments.every(b => !b.locked), true);
	assert.equal(unlockedBrushes.length, 14);
	assert.equal(unlockedBrushes.every(b => !b.locked), true);
});

test("Rapier for Android's Draw shows 18 colors, 6 specialty pigments, and 14 brushes in the one order, 7 and 5 paint free, and a locked tap opens Rapier Pro", async () => {
	const h = await createPlaceHarness({platform: 'android', app: 'rapier', unlocked: false});

	const pigmentBtns = parseTrayButtons(renderPigmentsHTML(h.env), 'pigment');
	assert.equal(pigmentBtns.length, 24, "Rapier for Android's Draw shows all 18 colors and 6 specialty pigments");
	assert.deepEqual(pigmentBtns.slice(0, 18).map(b => b.id), EXPECTED_COLOR_IDS);
	assert.deepEqual(pigmentBtns.slice(18).map(b => b.id), EXPECTED_SPECIALTY_IDS);
	assert.equal(pigmentBtns.slice(0, 7).every(b => !b.locked), true, 'first 7 colors paint free');
	assert.equal(pigmentBtns.slice(7).every(b => b.locked), true, 'remaining 11 colors + 6 specialty pigments are half-clear locked');

	const brushBtns = parseTrayButtons(renderBrushesHTML(h.env), 'brush');
	assert.equal(brushBtns.length, 14);
	assert.deepEqual(brushBtns.map(b => b.id), EXPECTED_BRUSH_IDS);
	assert.equal(brushBtns.slice(0, 5).every(b => !b.locked), true, 'first 5 brushes paint free');
	assert.equal(brushBtns.slice(5).every(b => b.locked), true, 'remaining 9 brushes are half-clear locked');

	assert.equal(await h.tapTrayItem('pigment', EXPECTED_COLOR_IDS[6]), 'painted');
	assert.equal(await h.tapTrayItem('brush', EXPECTED_BRUSH_IDS[4]), 'painted');

	assert.equal(await h.tapTrayItem('pigment', EXPECTED_SPECIALTY_IDS[1]), 'locked-strip');
	assert.equal(h.lockStrip.hidden, false);
	assert.equal(h.lockOffer.textContent, 'Unlock with Rapier Pro');
	h.env._rapierWaterLockOffer();
	const overlay = h.doc.getElementById('pro-sheet-overlay');
	assert.ok(overlay && overlay.classList.contains('open'), 'Rapier Pro sheet opens on Android Rapier');
	assert.equal(h.doc.getElementById('pro-sheet-buy')?.disabled, false, 'Google Play buy is enabled on Android Rapier');
	assert.equal(h.doc.getElementById('pro-sheet-watercolor')?.hidden, true, 'Android Rapier does not show the website apps row');
});

test('Watercolor for iPhone and iPad is unchanged: 18 colors, 6 specialty pigments, and 14 brushes show, 12 and 6 paint free, and locked thin shells say only Rapier exclusive', async () => {
	const h = await createPlaceHarness({platform: 'ios', app: 'watercolor', unlocked: false});

	const pigmentBtns = parseTrayButtons(renderPigmentsHTML(h.env), 'pigment');
	assert.equal(pigmentBtns.length, 24);
	assert.deepEqual(pigmentBtns.slice(0, 18).map(b => b.id), EXPECTED_COLOR_IDS);
	assert.deepEqual(pigmentBtns.slice(18).map(b => b.id), EXPECTED_SPECIALTY_IDS);
	assert.equal(pigmentBtns.slice(0, 12).every(b => !b.locked), true);
	assert.equal(pigmentBtns.slice(12).every(b => b.locked), true);

	const brushBtns = parseTrayButtons(renderBrushesHTML(h.env), 'brush');
	assert.equal(brushBtns.length, 14);
	assert.deepEqual(brushBtns.map(b => b.id), EXPECTED_BRUSH_IDS);
	assert.equal(brushBtns.slice(0, 6).every(b => !b.locked), true);
	assert.equal(brushBtns.slice(6).every(b => b.locked), true);

	assert.equal(await h.tapTrayItem('pigment', EXPECTED_COLOR_IDS[11]), 'painted');
	assert.equal(await h.tapTrayItem('brush', EXPECTED_BRUSH_IDS[5]), 'painted');

	h.toasts.length = 0;
	assert.equal(await h.tapTrayItem('pigment', EXPECTED_COLOR_IDS[12]), 'exclusive');
	assert.equal(h.lockStrip.hidden, true, 'no Unlock strip on iOS');
	assert.equal(h.watercolorProOffers, 0, 'no Watercolor Pro offer on iOS');
	assert.equal(h.doc.getElementById('pro-sheet-overlay'), null, 'no Rapier Pro sheet on iOS');
	assert.deepEqual(h.toasts.map(t => t.msg), ['Rapier exclusive']);

	h.toasts.length = 0;
	assert.equal(await h.tapTrayItem('pigment', EXPECTED_SPECIALTY_IDS[0]), 'exclusive');
	assert.deepEqual(h.toasts.map(t => t.msg), ['Rapier exclusive']);

	h.toasts.length = 0;
	assert.equal(await h.tapTrayItem('brush', EXPECTED_BRUSH_IDS[6]), 'exclusive');
	assert.deepEqual(h.toasts.map(t => t.msg), ['Rapier exclusive']);
});

test('one shared product table owns the free counts and order, and every paid pigment and brush ships in full outside iOS', () => {
	assert.equal(Order.WATERCOLOR_FREE.rapier, Order.APPS_WATERCOLOR_FREE);
	assert.equal(Order.WATERCOLOR_FREE.watercolor, Order.APPS_WATERCOLOR_FREE);
	assert.deepEqual(Order.APPS_WATERCOLOR_FREE, {colors: 7, brushes: 5});

	assert.equal(Order.WATERCOLOR_FREE.web, Order.WATERCOLOR_CARRIED.ios);
	assert.equal(Order.WATERCOLOR_FREE.ios, Order.WATERCOLOR_CARRIED.ios);
	assert.deepEqual(Order.WATERCOLOR_CARRIED.ios, {colors: 12, brushes: 6});

	for (const id of ['android-rapier', 'android-watercolor', 'windows-watercolor', 'meta-watercolor']) {
		assert.equal(familyProduct(id).free.watercolor, Order.APPS_WATERCOLOR_FREE, `${id} shares the single 7/5 table object`);
	}
	for (const id of ['web-rapier', 'web-watercolor', 'ios-watercolor']) {
		assert.equal(familyProduct(id).free.watercolor, Order.WATERCOLOR_CARRIED.ios, `${id} shares the single 12/6 table object`);
	}

	const projected = pageProducts().WATERCOLOR_FREE;
	assert.deepEqual(projected, {
		rapier: {colors: 7, brushes: 5},
		watercolor: {colors: 7, brushes: 5},
		web: {colors: 12, brushes: 6},
		ios: {colors: 12, brushes: 6},
	});
	assert.equal(FAMILY_PRODUCTS.filter(r => r.free?.watercolor).length, 7);

	for (const rel of ['water-pigments.mjs', 'water-specialty.mjs', 'water-materials.mjs', 'water-materials-k.mjs']) {
		const raw = readFileSync(new URL('./' + rel, import.meta.url), 'utf8');
		assert.equal(carriedSource('draw/' + rel, raw, ''), raw, `${rel} ships 100% unmodified outside iOS`);
	}
	for (const p of WATER_PIGMENTS) {
		assert.equal(p.coefficients.length, 8);
		assert.ok(p.coefficients.some(v => v !== 0), `standard pigment ${p.id} ships full Kubelka-Munk coefficients`);
	}
	for (const sp of WATER_SPECIALTY_PIGMENTS) {
		assert.ok(sp.granulation > 0 || sp.sheen > 0 || (Array.isArray(sp.tint) && sp.tint.some(v => v !== 0)), `specialty pigment ${sp.id} ships full mineral/iridescent data`);
	}
	for (const b of WATER_BRUSHES) {
		assert.ok(typeof b.size === 'number' && b.size > 0, `brush ${b.id} ships full physics parameters`);
	}
});
