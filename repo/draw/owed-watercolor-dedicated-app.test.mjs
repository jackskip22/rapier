// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import acorn from '../agent/vendor/acorn.mjs';
import * as RapierLedger from '../kit/rapier-ledger.mjs';
import * as ControlsRegistry from '../agent/controls.mjs';
import {nativeProduct, pageProductsSource} from '../family/products.mjs';
import {proStateSource} from '../family/pro-state.mjs';
import { stripNotes } from '../tools/watercolor-profile.mjs';
import * as WaterData from './water-data.mjs';
import * as Order from './watercolor-order.mjs';

const drawSrc = stripNotes(readFileSync(new URL('./draw.js', import.meta.url), 'utf8'));
const portSrc = readFileSync(new URL('./watercolor-port.js', import.meta.url), 'utf8');

function extractDecls(src, names) {
	const wanted = new Set(names);
	const ast = acorn.parse(src, {ecmaVersion: 'latest', sourceType: 'script'});
	const out = [];
	for (const node of ast.body) {
		if (node.type === 'FunctionDeclaration' && wanted.has(node.id?.name)) {
			out.push(src.slice(node.start, node.end));
		} else if (node.type === 'VariableDeclaration') {
			for (const d of node.declarations) {
				if (d.id?.type === 'Identifier' && wanted.has(d.id.name)) {
					out.push(src.slice(node.start, node.end));
					break;
				}
			}
		}
	}
	assert.equal(out.length, wanted.size, 'expected declarations: ' + [...wanted].filter(n => !out.some(s => s.includes(n))).join(', '));
	return out.join('\n');
}

function parseButtons(html) {
	const out = [];
	const re = /<button\b([^>]*)>([\s\S]*?)<\/button>/g;
	let m;
	while ((m = re.exec(html)) !== null) {
		const attrs = m[1];
		const label = m[2].replace(/<[^>]+>/g, '').trim();
		const act = /\bdata-act="([^"]+)"/.exec(attrs)?.[1] || '';
		const download = /\bdata-download="([^"]+)"/.exec(attrs)?.[1] || '';
		const className = /\bclass="([^"]+)"/.exec(attrs)?.[1] || '';
		out.push({attrs, label, act, download, className});
	}
	return out;
}

class FakeDialog {
	constructor(tag = 'dialog') {
		this.tagName = tag.toUpperCase();
		this.className = '';
		this._html = '';
		this.listeners = new Map();
		this.attributes = new Map();
		this._infoHidden = true;
	}
	get innerHTML() { return this._html; }
	set innerHTML(v) { this._html = String(v ?? ''); }
	setAttribute(k, v) { this.attributes.set(k, String(v)); }
	getAttribute(k) { return this.attributes.get(k) ?? null; }
	addEventListener(type, fn) {
		if (!this.listeners.has(type)) this.listeners.set(type, []);
		this.listeners.get(type).push(fn);
	}
	querySelector(sel) {
		if (sel === '#rapier-save-info') {
			const self = this;
			return {
				get hidden() { return self._infoHidden; },
				set hidden(v) { self._infoHidden = !!v; },
			};
		}
		if (sel === '.rapier-pop__actions') return null;
		const btns = parseButtons(this.innerHTML);
		for (const part of sel.split(',')) {
			const s = part.trim();
			const actM = /^\[data-act="([^"]+)"\]$/.exec(s);
			if (actM && btns.some(b => b.act === actM[1])) return {focus() {}};
			const dlM = /^\[data-download="([^"]+)"\]$/.exec(s);
			if (dlM && btns.some(b => b.download === dlM[1])) return {focus() {}};
		}
		return null;
	}
	querySelectorAll() { return []; }
	async clickOutside() {
		for (const fn of this.listeners.get('click') || []) {
			await fn({target: this});
		}
	}
	async clickButton(predicate) {
		const btn = parseButtons(this.innerHTML).find(predicate);
		assert.ok(btn, 'expected button in dialog: ' + this.innerHTML);
		const locked = btn.className.includes('rapier-draw-pro-locked');
		const target = {
			disabled: false,
			isConnected: true,
			dataset: {
				...(btn.act ? {act: btn.act} : {}),
				...(btn.download ? {download: btn.download} : {}),
			},
			hasAttribute: name => new RegExp(`\\b${name}(?:=|\\b)`).test(btn.attrs),
			setAttribute() {},
			focus() {},
			closest(sel) {
				if (sel === '.rapier-draw-pro-locked') return locked ? target : null;
				if (sel === 'button') return target;
				if (btn.act && sel.includes(`data-act="${btn.act}"`)) return target;
				return null;
			},
		};
		for (const fn of this.listeners.get('click') || []) {
			await fn({target});
		}
		return btn;
	}
}

const saveAndCloseSlice = extractDecls(drawSrc, [
	'RAPIER_DRAW_ICON_WRAP',
	'RAPIER_DRAW_TOOLS',
	'RAPIER_WATERCOLOR_LOCKED_ACTS',
	'RAPIER_WATERCOLOR_PRO_CHOICES',
	'_rapierWatercolorApp',
	'_rapierWatercolorFree',
	'_rapierWatercolorDemo',
	'_rapierWatercolorFreeChoice',
	'_rapierWatercolorProOffer',
	'_rapierDrawToolAllowed',
	'_rapierDrawToolListed',
	'_rapierDrawUndo',
	'_rapierDrawSavePainting',
	'_rapierDrawLeaveForClose',
	'_rapierDrawRequestClear',
]);

function makeHost({app = 'watercolor', platform = 'windows', unlocked = false, untouchedCanvas = false} = {}) {
	let proUnlocked = unlocked;
	const prod = nativeProduct(platform, 'watercolor');
	const activeDialogs = [];
	const allOpenedDialogs = [];
	const exportedNames = [];
	const approvedCloses = [];
	const publishedTitles = [];
	const winListeners = new Map();
	let clearedCount = 0;
	let confirmResponse = true;
	const confirms = [];

	const state = {
		open: true,
		session: 1,
		finishing: false,
		editing: false,
		tool: 'water',
		toolMenuOpen: false,
		canvasMenuOpen: false,
		dropper: null,
		watercolorLetGo: 0,
		recipe: {shapes: untouchedCanvas ? [] : [{id: 's1', recognized: 'paint', paint: {mode: 'water'}}]},
		undoStack: untouchedCanvas ? [] : [{step: 1}],
		redoStack: [],
	};

	const dialogRuntime = {active: null};
	const ctx = vm.createContext({
		RapierLedger,
		console,
		setTimeout,
		clearTimeout,
		queueMicrotask,
		structuredClone,
		AbortController,
		Blob,
		Uint8Array,
		TextEncoder,
		Promise,
		Date,
		Math,
		Number,
		String,
		Boolean,
		Array,
		Object,
		Set,
		Map,
		Error,
		RAPIER_WATER_CAPTURE: false,
		requestAnimationFrame: fn => { fn(); return 1; },
		RapierWatercolorOrder: Order,
		RapierWatercolorControls: ControlsRegistry,
		RapierDrawWater: WaterData,
		RAPIER_DRAW_ICONS: new Proxy({}, {get: (_, k) => `<svg data-icon="${String(k)}"></svg>`}),
		RapierEmbeddedImages: {
			codec: async () => new Uint8Array([0xff, 0x0a]),
		},
		_rapierDrawLettersDoor: {asking: false},
		_rapierDrawLettersDismiss() {},
		RapierPlatform: {
			environment: {id: platform, app, native: true, store: true, android: platform === 'android', chrome: 'web'},
			pro: {
				supported: true,
				state: () => ({
					app: prod.app,
					product: prod.product,
					revision: 1,
					state: proUnlocked ? 'unlocked' : 'locked',
					ownership: proUnlocked ? 'owned' : 'absent',
					message: '',
				}),
			},
			files: {
				prepareExportArtifact: async name => {
					exportedNames.push(name);
					return async () => ({saved: true});
				},
			},
			host: {
				publishTitle: title => publishedTitles.push(title),
				publishDirty: async () => {},
				setBackIntercept() {},
				requestClose() {},
				settlePersistence: async () => {},
				approveClose: detail => approvedCloses.push(detail),
			},
		},
		document: {
			activeElement: null,
			body: {},
			createElement: tag => new FakeDialog(tag),
			querySelector: () => null,
		},
		addEventListener(type, fn) {
			if (!winListeners.has(type)) winListeners.set(type, []);
			winListeners.get(type).push(fn);
		},
		removeEventListener() {},
		_rapierDialogRuntime: dialogRuntime,
		_rapierBeginEngineDialog(overlay, onClose) {
			const handle = {
				overlay,
				cancel(flag) {
					if (dialogRuntime.active === handle) dialogRuntime.active = null;
					const idx = activeDialogs.indexOf(overlay);
					if (idx >= 0) activeDialogs.splice(idx, 1);
					onClose?.(flag);
				},
			};
			dialogRuntime.active = handle;
			activeDialogs.push(overlay);
			allOpenedDialogs.push(overlay);
			return handle;
		},
		_rapierShellHasOpenDialog: () => activeDialogs.length > 0,
		_rapierShellHandleBack: () => {
			if (!dialogRuntime.active) return false;
			dialogRuntime.active.cancel(false);
			return true;
		},
		rapierConfirm: async opts => {
			confirms.push(opts);
			return confirmResponse;
		},
		_rapierDrawState: state,
		_rapierDrawClearExits: () => false,
		_rapierDrawCanvasBlank: () => state.recipe.shapes.length === 0,
		_rapierDrawClearAll: async () => {
			clearedCount += 1;
			state.recipe.shapes = [];
		},
		_rapierDrawNativeChrome: () => false,
		_rapierPaints: () => true,
		_rapierEmbedFeatureAllowed: () => true,
		_rapierDrawTool: () => state.tool,
		_rapierDrawEscapeAttr: s => String(s),
		_rapierDrawSetToolMenu: open => { state.toolMenuOpen = !!open; },
		_rapierDrawSetCanvasMenu: open => { state.canvasMenuOpen = !!open; },
		_rapierDrawCloseSettingPanels() {},
		_rapierDrawFinishText: () => true,
		_rapierDrawFlushGeometry() {},
		_rapierDrawReplayEnd() {},
		_rapierDrawCancelGesture() {},
		_rapierPaintWaterPending: () => null,
		_rapierPaintFlushRevision: () => null,
		_rapierPaintLeaveWash: () => null,
		_rapierPaintFlushWet: () => null,
		_rapierPaintAfter: (barrier, next) => (barrier ? barrier.then(next) : next()),
		_rapierDrawUndoWalk(redo) {
			const from = redo ? state.redoStack : state.undoStack;
			const to = redo ? state.undoStack : state.redoStack;
			if (!from.length) return false;
			to.push(from.pop());
			return true;
		},
		_rapierPaintPendingStroke: () => null,
		_rapierPaintSettleOverflow: () => null,
		_rapierDrawEffectsFlush: () => null,
		_rapierJxlEncoderPresent: () => true,
		_rapierWatercolorUnsaved: () => !untouchedCanvas,
		_rapierDrawChangedSinceOpen: () => !untouchedCanvas,
		_rapierDrawHasContent: () => !untouchedCanvas,
		_rapierDrawHasPlace: () => true,
		_rapierDrawFinish: async () => { state.open = false; },
		_rapierDrawClose: async () => { state.open = false; },
		_rapierDrawBackupClear: async () => {},
		_rapierWatercolorSave: async () => { exportedNames.push('painting.jxl'); return true; },
		_rapierProgressOpen: () => ({set() {}, end() {}}),
		_rapierProgressOver: () => ({open: () => ({set() {}, end() {}}), notice() {}, release() {}}),
		_rapierPainterBig: () => false,
		_rapierDrawHistoryRecipe: () => state.recipe,
		_rapierDrawRestoreRecipe: r => structuredClone(r),
		_rapierDrawLoadFonts: async () => {},
		_rapierDrawEffectStills: async r => r,
		_rapierPainterSVG: async () => '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"></svg>',
		_rapierPainterLayers: async () => ({W: 4, H: 4, merged: new Uint8ClampedArray(64)}),
		_rapierPainterPNG: async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
		_rapierPngSoftware: b => b,
		_rapierExportOutcome: res => res?.saved === true,
		_download: async () => true,
		showToast() {},
	});
	ctx.globalThis = ctx;
	ctx.window = ctx;
	vm.runInContext(pageProductsSource() + '\n' + proStateSource(), ctx);
	vm.runInContext(portSrc, ctx, {filename: 'watercolor-port.js'});
	vm.runInContext(saveAndCloseSlice, ctx, {filename: 'draw-slice.js'});
	ctx._rapierDrawPart = {leaveForClose: ctx._rapierDrawLeaveForClose};

	return {
		ctx,
		state,
		activeDialogs,
		allOpenedDialogs,
		exportedNames,
		approvedCloses,
		publishedTitles,
		winListeners,
		confirms,
		get clearedCount() { return clearedCount; },
		setConfirmResponse(v) { confirmResponse = v; },
		setUnlocked(v) { proUnlocked = v; },
	};
}

test('dedicated Watercolor app has no welcome.md title, omits Add to document, saves painting.<ext>, and keeps Store free/Pro rules', async () => {
	assert.equal(Order.WATERCOLOR_FREE.watercolor.colors, 7);
	assert.equal(Order.WATERCOLOR_FREE.watercolor.brushes, 5);
	assert.equal(Order.WATERCOLOR_FREE.ios.colors, 12);

	const h = makeHost({app: 'watercolor', platform: 'windows', unlocked: false});
	assert.equal(h.ctx.RapierDocumentPort.filename(), '', 'fresh Watercolor document carries no welcome.md filename');
	assert.doesNotMatch(h.publishedTitles.join(' '), /welcome\.md/i);

	assert.equal(h.ctx._rapierDrawUndo(false), true, 'free Undo succeeds');
	assert.equal(h.state.undoStack.length, 0);
	assert.equal(h.state.redoStack.length, 1);
	assert.equal(h.ctx._rapierDrawUndo(true), true, 'free Redo succeeds');
	assert.equal(h.state.undoStack.length, 1);
	assert.equal(h.state.redoStack.length, 0);
	assert.equal(h.allOpenedDialogs.length, 0, 'Undo and Redo never open a Pro dialog');

	assert.equal(h.ctx._rapierDrawToolAllowed('water'), true);
	for (const otherTool of ['paint', 'brush', 'shape', 'text', 'select', 'erase', 'image', 'effects']) {
		assert.equal(h.ctx._rapierDrawToolAllowed(otherTool), false, `${otherTool} is Pro-locked in free Store Watercolor`);
	}

	await h.ctx._rapierDrawSavePainting();
	assert.equal(h.activeDialogs.length, 1);
	const saveDlg = h.activeDialogs[0];
	assert.doesNotMatch(saveDlg.innerHTML, /Add to document/i, 'Watercolor save dialog never shows Add to document');
	assert.doesNotMatch(saveDlg.innerHTML, /welcome\.md/i, 'Watercolor save dialog never mentions welcome.md');

	await saveDlg.clickButton(b => b.act === 'wc-save');
	assert.deepEqual(h.exportedNames, ['painting.jxl'], 'free JPEG XL save succeeds');
	assert.equal(h.activeDialogs.length, 0);

	await h.ctx._rapierDrawSavePainting();
	const saveDlg2 = h.activeDialogs[0];
	await saveDlg2.clickButton(b => b.download === 'png');
	assert.equal(h.activeDialogs.length, 1, 'Pro offer dialog opens for PNG');
	const proHtml = h.activeDialogs[0].innerHTML;
	const bullets = [...proHtml.matchAll(/<li>([^<]+)<\/li>/g)].map(m => m[1]);
	assert.deepEqual(bullets, ['All colors', 'All brushes', 'All tools', 'Every save format', 'Saved palettes', 'Time-lapse video']);
	h.ctx._rapierDialogRuntime.active.cancel(false);

	h.setUnlocked(true);
	await h.ctx._rapierDrawSavePainting();
	await h.activeDialogs[0].clickButton(b => b.download === 'png');
	assert.equal(h.exportedNames.at(-1), 'painting.png');
	assert.equal(h.state.watercolorSaved?.session, h.state.session);
	assert.deepEqual(h.state.watercolorSaved?.snapshot, h.state.recipe);
});

test('window close X closes both Watercolor and Rapier Draw mode cleanly and never freezes after a canceled close', async () => {
	const wc = makeHost({app: 'watercolor', platform: 'windows', unlocked: false});
	const closeHandlers = wc.winListeners.get('rapier:platform-close-requested') || [];
	assert.equal(closeHandlers.length, 1, 'watercolor-port registers rapier:platform-close-requested');

	const firstClose = closeHandlers[0]();
	await new Promise(r => setTimeout(r, 0));
	assert.equal(wc.activeDialogs.length, 1, 'X opens Done painting save sheet');
	await wc.activeDialogs[0].clickOutside();
	await firstClose;
	assert.equal(wc.approvedCloses.length, 0, 'tapping outside cancels close and keeps window open');

	const secondClose = closeHandlers[0]();
	await new Promise(r => setTimeout(r, 0));
	assert.equal(wc.activeDialogs.length, 1, 'subsequent X opens Done painting sheet without freezing');
	await wc.activeDialogs[0].clickButton(b => b.act === 'exit');
	await secondClose;
	assert.equal(wc.approvedCloses.length, 1, 'Exit without saving approves native window close');

	const rapierUntouched = makeHost({app: 'rapier', platform: 'windows', unlocked: true, untouchedCanvas: true});
	assert.equal(await rapierUntouched.ctx._rapierDrawLeaveForClose(), true);
	assert.equal(rapierUntouched.state.open, false);

	const rapierDirty = makeHost({app: 'rapier', platform: 'windows', unlocked: true, untouchedCanvas: false});
	const leavePromise = rapierDirty.ctx._rapierDrawLeaveForClose();
	await new Promise(r => setTimeout(r, 0));
	assert.equal(rapierDirty.activeDialogs.length, 1);
	await rapierDirty.activeDialogs[0].clickButton(b => b.act === 'add');
	assert.equal(await leavePromise, true);
	assert.equal(rapierDirty.state.open, false);
});

test('two-finger zoom never stops subsequent mouse painting, and Clear asks confirmation then clears', async () => {
	const h = makeHost({app: 'watercolor', platform: 'windows', unlocked: false});
	h.setConfirmResponse(false);
	await h.ctx._rapierDrawRequestClear();
	assert.equal(h.confirms.length, 1);
	assert.equal(h.confirms[0].title, 'Clear the painting?');
	assert.equal(h.clearedCount, 0, 'canceling Clear preserves painting');

	h.setConfirmResponse(true);
	await h.ctx._rapierDrawRequestClear();
	assert.equal(h.clearedCount, 1, 'confirming Clear clears painting cleanly');
	assert.equal(h.state.recipe.shapes.length, 0);

	const pointerSlice = extractDecls(drawSrc, [
		'_rapierDrawTryBeginPinch',
		'_rapierDrawEndGesture',
		'_rapierDrawCancelGesture',
		'_rapierDrawOnPointerDown',
	]);
	let paintBegins = 0;
	const pState = {
		open: true,
		finishing: false,
		pointerId: 1,
		secondPointerId: null,
		pointerPos: [100, 100],
		pointerScreen: [100, 100],
		pencil: false,
		resize: null,
		handles: [],
		solo: false,
		geomEpoch: 1,
		gesture: {kind: 'paint', tool: 'water', selection: [], pointerType: 'touch', paint: {pending: true, discarded: false}},
		canvasTouches: new Map([[1, [100, 100]], [2, [200, 120]]]),
		svgRoot: {
			viewBox: {baseVal: {x: 0, y: 0, width: 800, height: 600}},
			setPointerCapture() {},
			releasePointerCapture() {},
		},
		recipe: {shapes: []},
		menu: {hidden: true},
	};
	const pCtx = vm.createContext({
		Math, Number, Array, Object, Map, Set, clearTimeout() {},
		_rapierDrawState: pState,
		_rapierDrawFinishText: () => true,
		_rapierDrawFlushGeometry() {},
		_rapierDrawTool: () => 'water',
		_rapierDrawNativeChrome: () => false,
		_rapierWaterActionWanted: () => false,
		_rapierDrawSelection: () => [],
		_rapierDrawSetSelection() {},
		_rapierPaintReleaseStroke() {},
		_rapierPaintCommit() {},
		_rapierPaintBegin: (_evt, gesture) => {
			if (gesture.pointerType === 'mouse') paintBegins += 1;
		},
		_rapierDrawHidePressRing() {},
		_rapierDrawEndMarquee() {},
		_rapierDrawClearLivePaint() {},
		_rapierDrawResetStrokeBuffer() {},
		_rapierDrawNoteStroke() {},
		_rapierDrawPaintGuides() {},
		_rapierDrawRenderAll() {},
		_rapierPaintShowLive() {},
		_rapierDrawPointerGeometry: () => ({rect: {left: 0, top: 0, width: 800, height: 600}}),
		_rapierDrawSurfacePoint: e => [e.clientX, e.clientY, 0, 0.5],
		_rapierDrawView: () => ({x: 0, y: 0, w: 800, h: 600, k: 1}),
		_rapierDrawViewTransform: () => ({scale: 1}),
		_rapierDrawHitSlop: () => 8,
		_rapierDrawHitShape: () => null,
		_rapierDrawShapeById: () => null,
		_rapierDrawDist: (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]),
	});
	vm.runInContext(pointerSlice, pCtx);

	pCtx._rapierDrawTryBeginPinch({pointerId: 2, pointerType: 'touch', clientX: 200, clientY: 120, preventDefault() {}});
	assert.equal(pState.gesture.kind, 'zoom');
	assert.equal(pState.secondPointerId, 2);
	pCtx._rapierDrawEndGesture(false);
	assert.equal(pState.pointerId, null);
	assert.equal(pState.secondPointerId, null);
	assert.equal(pState.gesture, null);

	pCtx._rapierDrawOnPointerDown({
		pointerId: 10,
		pointerType: 'mouse',
		button: 0,
		buttons: 1,
		clientX: 250,
		clientY: 260,
		timeStamp: 500,
		target: {closest: () => null},
		stopPropagation() {},
		preventDefault() {},
	});
	assert.equal(pState.gesture?.kind, 'paint');
	assert.equal(pState.gesture?.pointerType, 'mouse');
	assert.equal(paintBegins, 1, 'mouse stroke begins painting right after two-finger zoom');
});
