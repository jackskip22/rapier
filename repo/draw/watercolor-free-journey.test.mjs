// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {APPS_WATERCOLOR_FREE, WATERCOLOR_FREE, watercolorFreeColors, watercolorFreeBrushes} from './watercolor-order.mjs';
import {WATER_PIGMENTS, WATER_BRUSHES} from './water-data.mjs';
import * as RapierLedger from '../kit/rapier-ledger.mjs';
import {RAPIER_WATERCOLOR_LOCKED_ACTS, buildWatercolorControls} from '../agent/controls.mjs';

const drawSrc = readFileSync(new URL('./draw.js', import.meta.url), 'utf8');
const cssSrc = readFileSync(new URL('../editor/styles/rapier-draw.css', import.meta.url), 'utf8');

function skipLit(source, idx) {
	const ch = source[idx], next = source[idx + 1];
	if (ch === '/' && next === '/') { const nl = source.indexOf('\n', idx + 2); return nl < 0 ? source.length : nl + 1; }
	if (ch === '/' && next === '*') { const end = source.indexOf('*/', idx + 2); return end < 0 ? source.length : end + 2; }
	if (ch === "'" || ch === '"' || ch === '`') {
		let i = idx + 1;
		while (i < source.length) { if (source[i] === '\\') { i += 2; continue; } if (source[i] === ch) return i + 1; i++; }
		return source.length;
	}
	return -1;
}

function extractFn(source, name) {
	const pat = source.includes('async function ' + name + '(') ? 'async function ' + name + '(' : 'function ' + name + '(';
	const start = source.indexOf(pat);
	assert.notEqual(start, -1, 'missing ' + name);
	let i = source.indexOf('(', start), p = 0;
	while (i < source.length) { const j = skipLit(source, i); if (j >= 0) { i = j; continue; } if (source[i] === '(') p++; else if (source[i] === ')' && --p === 0) { i++; break; } i++; }
	while (i < source.length && source[i] !== '{') i++;
	let b = 0;
	while (i < source.length) { const j = skipLit(source, i); if (j >= 0) { i = j; continue; } if (source[i] === '{') b++; else if (source[i] === '}' && --b === 0) return source.slice(start, i + 1); i++; }
	throw new Error('unclosed ' + name);
}

class FakeElement {
	constructor(tag) {
		this.tagName = tag.toUpperCase();
		this.className = '';
		this.attributes = new Map();
		this.listeners = new Map();
		this._html = '';
		this.disabled = false;
		this.dataset = {};
	}
	setAttribute(k, v) { this.attributes.set(k, String(v)); }
	getAttribute(k) { return this.attributes.get(k) ?? null; }
	set innerHTML(v) { this._html = String(v); }
	get innerHTML() { return this._html; }
	addEventListener(type, fn) { this.listeners.set(type, fn); }
	querySelector(sel) {
		if (sel === '[data-act="wc-save"]' && this._html.includes('data-act="wc-save"')) return {focus: () => { this.focused = 'wc-save'; }};
		if (sel === '[data-act="wc-buy"]' && this._html.includes('data-act="wc-buy"')) return {focus() {}};
		return null;
	}
	querySelectorAll() { return []; }
}

test('free Store user gets 7 colors and 5 brushes, free Undo and Redo, free JPEG XL save, and Pro sheet on PNG and second tool', async () => {
	assert.deepEqual(APPS_WATERCOLOR_FREE, {colors: 7, brushes: 5});
	assert.deepEqual(WATERCOLOR_FREE.web, {colors: 12, brushes: 6});
	assert.deepEqual(WATERCOLOR_FREE.ios, {colors: 12, brushes: 6});
	assert.equal(watercolorFreeColors(WATER_PIGMENTS, 'watercolor').size, 7);
	assert.equal(watercolorFreeBrushes(WATER_BRUSHES, 'watercolor').size, 5);

	const built = buildWatercolorControls({freeTier: 'watercolor'});
	assert.equal(RAPIER_WATERCOLOR_LOCKED_ACTS.includes('undo'), false);
	assert.equal(RAPIER_WATERCOLOR_LOCKED_ACTS.includes('redo'), false);
	assert.equal(Boolean(built.controls.find(c => c.id === 'undo')?.proRequired), false);
	assert.equal(Boolean(built.controls.find(c => c.id === 'redo')?.proRequired), false);
	assert.equal(Boolean(built.controls.find(c => c.id === 'save')?.proRequired), false);
	assert.doesNotMatch(cssSrc, /\[data-draw-act="undo"\]/);
	assert.doesNotMatch(cssSrc, /\[data-draw-act="redo"\]/);

	const undoWalkCalls = [];
	const overlays = [];
	let activeDialog = null;
	let jxlEncodes = 0, wcSaves = 0;

	const ctx = vm.createContext({
		RapierLedger,
		console,
		AbortController,
		Blob,
		Uint8Array,
		requestAnimationFrame: fn => fn(),
		window: { RapierPlatform: { environment: { native: true, app: 'watercolor' }, files: { prepareExportArtifact: async () => async () => ({status: 'confirmed', ok: true}) } } },
		globalThis: null,
		RAPIER_DRAW_ICON_WRAP: s => '<svg>' + s + '</svg>',
		RAPIER_WATER_CAPTURE: false,
		_rapierDrawState: {
			open: true,
			session: 1,
			finishing: false,
			undoStack: [{id: 's1'}],
			redoStack: [{id: 's1'}],
			paintLayer: null,
			gesture: null,
			markerPress: null,
			waterAction: null,
			paintEraseFan: null,
			paintDeparture: null,
		},
		_rapierDialogRuntime: { get active() { return activeDialog; } },
		_rapierWatercolorApp: () => true,
		_rapierWatercolorDemo: () => true,
		_rapierDrawNativeChrome: () => false,
		_rapierJxlEncoderPresent: () => true,
		_rapierPaintWaterPending: () => null,
		_rapierDrawFinishText: () => true,
		_rapierDrawReplayEnd: () => {},
		_rapierDrawCancelGesture: () => {},
		_rapierPaintFlushRevision: () => null,
		_rapierPaintLeaveWash: () => null,
		_rapierPaintFlushWet: () => null,
		_rapierPaintAfter: (_barrier, next) => next(),
		_rapierDrawUndoWalk: (redo) => { undoWalkCalls.push(redo ? 'redo' : 'undo'); return true; },
		_rapierWatercolorBuy: async () => false,
		_rapierWatercolorSave: async () => true,
		_rapierWatercolorOpen: async () => false,
		_rapierWatercolorNew: async () => false,
		_rapierProgressOpen: () => ({ set() {}, end() {} }),
		_rapierPaintPendingStroke: () => null,
		_rapierPaintSettleOverflow: () => null,
		_rapierDrawEffectsFlush: () => null,
		_rapierDrawHasContent: () => true,
		_rapierWatercolorUnsaved: () => true,
		_rapierWatercolorSave: async () => { wcSaves++; return true; },
		_rapierProgressOver: () => ({ open: () => ({ set() {}, end() {} }), notice() {}, release() {} }),
		_rapierPainterBig: () => false,
		_rapierDrawHistoryRecipe: () => ({}),
		_rapierDrawRestoreRecipe: r => r,
		_rapierDrawLoadFonts: async () => {},
		_rapierDrawEffectStills: async r => r,
		_rapierPainterSVG: async () => '<svg/>',
		_rapierPainterLayers: async () => ({W: 2, H: 2, merged: new Uint8Array(16)}),
		_rapierExportOutcome: () => true,
		showToast: () => {},
		_rapierBeginEngineDialog: (overlay, onCancel) => {
			const handle = {
				overlay,
				cancel(user) {
					if (activeDialog === handle) activeDialog = null;
					onCancel?.(user);
				},
			};
			activeDialog = handle;
			overlays.push(overlay);
			return handle;
		},
		document: { activeElement: null, body: {}, createElement: tag => new FakeElement(tag) },
		RAPIER_WATERCOLOR_PRO_CHOICES: '<button type="button" class="settings-action-btn" data-act="wc-buy">Get Watercolor Pro</button><button type="button" class="settings-action-btn" data-act="wc-restore">Restore purchase</button>',
	});
	ctx.globalThis = ctx;
	ctx.RapierEmbeddedImages = { codec: async () => { jxlEncodes++; return new Uint8Array([0xff, 0x0a]); } };

	vm.runInContext(
		extractFn(drawSrc, '_rapierWatercolorProOffer') + '\n' +
		extractFn(drawSrc, '_rapierDrawUndo') + '\n' +
		extractFn(drawSrc, '_rapierDrawSavePainting'),
		ctx
	);

	assert.equal(ctx._rapierDrawUndo(false), true);
	assert.equal(ctx._rapierDrawUndo(true), true);
	assert.deepEqual(undoWalkCalls, ['undo', 'redo']);
	assert.equal(overlays.length, 0);

	const savePromise = ctx._rapierDrawSavePainting(false, () => {});
	const saveDialog = overlays[0];
	assert.equal(saveDialog.focused, 'wc-save', 'JPEG XL is focused');
	assert.match(saveDialog.innerHTML, /class="settings-action-btn" data-act="wc-save">JPEG XL<\/button>/);
	assert.doesNotMatch(saveDialog.innerHTML, /data-download="jxl"|>Save<\/button>|Save a copy/);
	const order = [...saveDialog.innerHTML.matchAll(/data-(?:act="wc-save"|download="(\w+)")>/g)].map(m => m[1] || 'jxl');
	assert.deepEqual(order, ['jxl', 'png', 'jpeg', 'ora'], 'JPEG XL first, then PNG, JPEG, Layers');
	assert.match(saveDialog.innerHTML, /class="settings-action-btn rapier-draw-pro-locked" data-download="png">PNG<\/button>/);
	assert.match(saveDialog.innerHTML, /class="settings-action-btn rapier-draw-pro-locked" data-download="jpeg">JPEG<\/button>/);
	assert.match(saveDialog.innerHTML, /class="settings-action-btn rapier-draw-pro-locked" data-act="wc-open">Open<\/button>/);
	assert.match(saveDialog.innerHTML, /class="settings-action-btn rapier-draw-pro-locked" data-act="wc-new">New<\/button>/);

	await saveDialog.listeners.get('click')({
		target: {
			closest(sel) {
				if (sel === '.rapier-draw-pro-locked') return null;
				if (sel === 'button') return {hasAttribute: () => false, dataset: {act: 'wc-save'}, isConnected: false, focus() {}};
				return null;
			},
		},
	});
	assert.equal(wcSaves, 1, 'JPEG XL save writes without Pro interruption');
	assert.equal(overlays.filter(o => o.getAttribute('aria-label') === 'Watercolor Pro').length, 0);
	activeDialog?.cancel(true);
	await savePromise;

	const savePromise2 = ctx._rapierDrawSavePainting(false, () => {});
	const saveDialog2 = overlays.at(-1);
	await saveDialog2.listeners.get('click')({
		target: {
			closest(sel) {
				if (sel === '.rapier-draw-pro-locked') return {dataset: {download: 'png'}};
				return null;
			},
		},
	});
	await savePromise2;
	assert.equal(overlays.at(-1).getAttribute('aria-label'), 'Watercolor Pro');

	assert.match(cssSrc, /\.rapier-draw-tool-menu-item--locked\{opacity:\.5\}/);
	assert.match(
		drawSrc,
		/if \(_rapierWatercolorDemo\(\) && \(act === 'image' \|\| act === 'gallery' \|\| \(act === 'tool' && button\.dataset\.drawTool !== 'water'\)\)\) \{ _rapierDrawSetToolMenu\(false\); _rapierWatercolorProOffer\(\); return; \}/
	);
});
