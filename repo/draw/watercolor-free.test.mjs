// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import acorn from '../agent/vendor/acorn.mjs';
import * as RapierLedgerActual from '../kit/rapier-ledger.mjs';
import * as ControlsRegistry from '../agent/controls.mjs';
import {nativeProduct, pageProductsSource} from '../family/products.mjs';
import {proStateSource} from '../family/pro-state.mjs';
import * as WaterData from './water-data.mjs';
import * as Order from './watercolor-order.mjs';

const drawSrc = readFileSync(new URL('./draw.js', import.meta.url), 'utf8');
const waterProSrc = readFileSync(new URL('./water-pro.js', import.meta.url), 'utf8');
const waterToolSrc = readFileSync(new URL('./water-tool.js', import.meta.url), 'utf8');
const controlsSrc = readFileSync(new URL('./controls.js', import.meta.url), 'utf8');
const cssSrc = readFileSync(new URL('../editor/styles/rapier-draw.css', import.meta.url), 'utf8');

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
	assert.equal(out.length, wanted.size, 'expected all declarations: ' + [...wanted].join(', '));
	return out.join('\n');
}

const drawSlice = extractDecls(drawSrc, [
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
	'_rapierDrawSetTool',
	'_rapierDrawUndo',
	'_rapierDrawSavePainting',
	'_rapierWatercolorSave',
	'_rapierWatercolorExport',
	'_rapierWatercolorShare',
]);

function parseButtons(html) {
	const out = [];
	const re = /<button\b([^>]*)>([\s\S]*?)<\/button>/g;
	let m;
	while ((m = re.exec(html)) !== null) {
		const attrs = m[1];
		const label = m[2].replace(/<[^>]+>/g, '').trim();
		const act = /\bdata-act="([^"]+)"/.exec(attrs)?.[1] || '';
		const download = /\bdata-download="([^"]+)"/.exec(attrs)?.[1] || '';
		const drawAct = /\bdata-draw-act="([^"]+)"/.exec(attrs)?.[1] || '';
		const drawTool = /\bdata-draw-tool="([^"]+)"/.exec(attrs)?.[1] || '';
		const waterTool = /\bdata-water-tool="([^"]+)"/.exec(attrs)?.[1] || '';
		const waterAct = /\bdata-water-act="([^"]+)"/.exec(attrs)?.[1] || '';
		const className = /\bclass="([^"]+)"/.exec(attrs)?.[1] || '';
		out.push({attrs, label, act, download, drawAct, drawTool, waterTool, waterAct, className});
	}
	return out;
}

class FakeDialog {
	constructor(tag = 'dialog') {
		this.tagName = tag.toUpperCase();
		this.className = '';
		this._html = '';
		this.hidden = false;
		this.disabled = false;
		this.isConnected = true;
		this.attributes = new Map();
		this.listeners = new Map();
		this.dataset = {};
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
			if (actM && btns.some(b => b.act === actM[1])) return {focus: () => { this.focusedAct = actM[1]; }};
			const dlM = /^\[data-download="([^"]+)"\]$/.exec(s);
			if (dlM && btns.some(b => b.download === dlM[1])) return {focus() {}};
		}
		return null;
	}
	querySelectorAll() { return []; }
	async clickButton(predicate) {
		const btn = parseButtons(this.innerHTML).find(predicate);
		assert.ok(btn, 'expected matching button in dialog HTML: ' + this.innerHTML);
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
				if (sel === 'button') return target;
				if (sel.includes(`data-act="${btn.act}"`) && btn.act) return target;
				return null;
			},
		};
		for (const fn of this.listeners.get('click') || []) {
			await fn({target});
		}
		return btn;
	}
}

function makeFreeWatercolorHost({platform = 'windows', unlocked = false} = {}) {
	let proUnlocked = unlocked;
	const prod = nativeProduct(platform, 'watercolor');
	const activeDialogs = [];
	const allOpenedDialogs = [];
	const downloads = [];
	const exportedArtifacts = [];
	const toasts = [];
	let svgSaves = 0;

	const state = {
		open: true,
		session: 1,
		finishing: false,
		tool: 'water',
		toolMenuOpen: false,
		canvasMenuOpen: false,
		resize: null,
		recipe: {shapes: [{id: 's1', recognized: 'paint', paint: {mode: 'water'}}]},
		undoStack: [{step: 1}],
		redoStack: [],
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
	};

	const dialogRuntime = {active: null};
	const ctx = vm.createContext({
		console,
		setTimeout,
		clearTimeout,
		queueMicrotask,
		structuredClone,
		AbortController,
		Blob,
		Uint8Array,
		Promise,
		RAPIER_WATER_CAPTURE: false,
		requestAnimationFrame: fn => { fn(); return 1; },
		RapierWatercolorOrder: Order,
		RapierWatercolorControls: ControlsRegistry,
		RapierDrawWater: WaterData,
		RAPIER_DRAW_ICONS: new Proxy({}, {get: (_, k) => `<svg data-icon="${String(k)}"></svg>`}),
		RAPIER_PAINT_ICON_WATER: '<svg data-icon="water"></svg>',
		RAPIER_WATER_FILL_ICON: '<svg data-icon="fill"></svg>',
		RAPIER_WATER_DRY_ICON: '<svg data-icon="dry"></svg>',
		RapierEmbeddedImages: {
			codec: async (op, img, opts) => {
				assert.equal(op, 'encode');
				assert.equal(opts.fidelity, 'exact');
				return new Uint8Array([0xff, 0x0a, img.width & 0xff, img.height & 0xff]);
			},
		},
		RapierDocumentPort: {
			filename: () => 'Painting.svg',
			docKind: () => 'svg',
			metadata: () => ({filename: 'Painting.svg', docKind: 'svg'}),
			sourceText: () => '<svg/>',
			commitSplices: () => true,
			save: async () => { svgSaves += 1; return {saved: true}; },
			backHold() {},
		},
		RapierLedger: {...RapierLedgerActual, _rapierMetadataDelta: () => null},
		_classifyDocKind: () => 'svg',
		RapierPlatform: {
			environment: {id: platform, app: 'watercolor', native: true, store: true, android: platform === 'android', chrome: 'web'},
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
			water: {
				get available() { return proUnlocked; },
				authorize: async () => ({authorized: proUnlocked}),
				readPalettes: async () => ({revision: 'r0', palettes: []}),
				shareVideo: async () => proUnlocked,
			},
			files: {
				prepareExportArtifact: async name => async blob => {
					exportedArtifacts.push({name, type: blob.type, size: blob.size});
					return {saved: true};
				},
			},
			host: {
				share: async (blob, filename, mime) => {
					exportedArtifacts.push({name: filename, type: mime, size: blob.size, shared: true});
					return true;
				},
				requestClose() {},
			},
		},
		document: {
			activeElement: null,
			body: {},
			createElement: tag => new FakeDialog(tag),
			querySelector: () => null,
		},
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
		_rapierDrawState: state,
		_rapierDrawNativeChrome: () => false,
		_rapierPaints: () => true,
		_rapierEmbedFeatureAllowed: () => true,
		_rapierDrawTool: () => state.tool,
		_rapierDrawEscapeAttr: s => String(s),
		_rapierDrawSetToolMenu: open => { state.toolMenuOpen = !!open; },
		_rapierDrawShowTool: name => { state.shownTool = name; },
		_rapierDrawFinishText: () => true,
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
		_rapierWatercolorJxlEncodeOptions: () => ({fidelity: 'exact', effort: 2}),
		_rapierDrawChangedSinceOpen: () => true,
		_rapierDrawHasContent: () => true,
		_rapierProgressOpen: () => ({set() {}, end() {}}),
		_rapierProgressOver: () => ({
			open: () => ({set() {}, end() {}}),
			notice() {},
			release() {},
		}),
		_rapierPainterBig: () => false,
		_rapierDrawHistoryRecipe: () => state.recipe,
		_rapierDrawRestoreRecipe: r => structuredClone(r),
		_rapierDrawLoadFonts: async () => {},
		_rapierDrawTrimCanvasToContent: () => false,
		_rapierDrawEffectStills: async r => r,
		_rapierBgPaperSnapshot: async () => null,
		_rapierPainterSVG: async () => '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"></svg>',
		_rapierPainterLayers: async () => ({W: 4, H: 4, merged: new Uint8ClampedArray(4 * 4 * 4)}),
		_rapierPainterPNG: async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
		_rapierPngSoftware: b => b,
		_rapierPainterORA: async () => new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
		_rapierExportOutcome: res => res?.saved === true,
		_download: async (blob, name) => { downloads.push({name, type: blob.type, size: blob.size}); return true; },
		_rapierDrawBackupClear: async () => {},
		_rapierWaterEngine: () => WaterData,
		_rapierWaterState: () => state.waterSettings,
		_rapierWaterOwn: () => state.waterBrushes,
		_rapierWaterSet: (k, v) => { state.waterSettings[k] = v; },
		_rapierWaterUpdate() {},
		_rapierDrawCloseSettingPanels() {},
		_rapierRequireFeature: () => false,
		showToast: (msg, kind) => toasts.push({msg, kind}),
	});
	ctx.globalThis = ctx;
	ctx.window = ctx;
	vm.runInContext(pageProductsSource() + '\n' + proStateSource(), ctx);
	vm.runInContext(drawSlice + '\n' + waterProSrc + '\n' + controlsSrc, ctx);

	return {
		ctx,
		state,
		activeDialogs,
		allOpenedDialogs,
		exportedArtifacts,
		downloads,
		toasts,
		get svgSaves() { return svgSaves; },
		setUnlocked(v) { proUnlocked = v; },
		simulateToolbarToolTap(act, drawTool = '') {
			if (ctx._rapierWatercolorDemo() && (act === 'image' || act === 'gallery' || (act === 'tool' && drawTool !== 'water'))) {
				ctx._rapierDrawSetToolMenu(false);
				ctx._rapierWatercolorProOffer();
				return false;
			}
			if (act === 'tool') ctx._rapierDrawSetTool(drawTool);
			return true;
		},
	};
}

test('free Watercolor on Windows and Android unlocks 7 colors, 5 brushes, Undo, Redo, and JPEG XL save while offering Pro for PNG, other formats, and any second tool', async () => {
	assert.doesNotMatch(cssSrc, /\[data-draw-act="undo"\]|\[data-draw-act="redo"\]/);
	assert.match(cssSrc, /\.rapier-draw-save--demo[\s\S]*?opacity:\s*\.5/);
	assert.match(cssSrc, /\.rapier-draw-tool-menu-item--locked\{opacity:\.5\}/);
	assert.ok(waterToolSrc.includes('chip(\'tool\',tool.id || tool.tool || tool.kind,tool.name,_rapierWaterIcon(tool.id || tool.tool || tool.kind),settings.tool === (tool.id || tool.tool || tool.kind),demo)'));

	for (const platform of ['windows', 'android']) {
		const h = makeFreeWatercolorHost({platform, unlocked: false});
		assert.equal(h.ctx._rapierWatercolorDemo(), true, `${platform} starts in free mode`);

		const free = h.ctx._rapierWatercolorFree();
		assert.equal(free.pigments.size, 7, `${platform} gives 7 free colors`);
		assert.equal(free.brushes.size, 5, `${platform} gives 5 free brushes`);

		assert.equal(h.state.undoStack.length, 1);
		assert.equal(h.state.redoStack.length, 0);
		assert.equal(h.ctx._rapierDrawUndo(false), true, 'free Undo succeeds');
		assert.equal(h.state.undoStack.length, 0);
		assert.equal(h.state.redoStack.length, 1);
		assert.equal(h.ctx._rapierDrawUndo(true), true, 'free Redo succeeds');
		assert.equal(h.state.undoStack.length, 1);
		assert.equal(h.state.redoStack.length, 0);
		assert.equal(h.allOpenedDialogs.length, 0, 'Undo and Redo never open the Pro offer');

		let saveDonePromise = h.ctx._rapierDrawSavePainting();
		assert.equal(h.activeDialogs.length, 1, 'Done painting save popup opens');
		let saveOverlay = h.activeDialogs[0];
		assert.equal(saveOverlay.getAttribute('aria-label'), 'Done painting');
		assert.match(saveOverlay.innerHTML, /rapier-draw-save--demo/, 'free save popup wears --demo modifier for half-clear Pro items');
		const saveButtons = parseButtons(saveOverlay.innerHTML);
		assert.deepEqual(
			saveButtons.filter(b => b.act || b.download).map(b => b.act || `dl:${b.download}`),
			['wc-open', 'wc-new', 'wc-save', 'dl:png', 'dl:jpeg', 'dl:ora', 'exit'],
			'all save formats and actions remain visible (nothing hidden)',
		);

		assert.deepEqual(
			parseButtons(saveOverlay.innerHTML).filter(b => /^(wc-save|jxl|png|jpeg|ora)$/.test(b.act || b.download)).map(b => b.act || b.download),
			['wc-save', 'png', 'jpeg', 'ora'],
			'JPEG XL is the first save choice',
		);
		assert.match(saveOverlay.innerHTML, /data-act="wc-save">JPEG XL<\/button>/);
		assert.doesNotMatch(saveOverlay.innerHTML, /rapier-draw-pro-locked" data-act="wc-save"/, 'only JPEG XL is unlocked');
		assert.equal(saveOverlay.innerHTML.match(/rapier-draw-pro-locked/g).length, 5, 'Open, New, PNG, JPEG and Layers carry the Pro lock');
		assert.equal(saveOverlay.focusedAct, 'wc-save', 'JPEG XL is focused');
		await saveOverlay.clickButton(b => b.act === 'wc-save');
		assert.equal(h.svgSaves, 1, `${platform} free user saved JPEG XL`);
		assert.equal(
			h.allOpenedDialogs.some(d => d.getAttribute('aria-label') === 'Watercolor Pro'),
			false,
			'saving JPEG XL does not open the Pro offer',
		);
		await saveDonePromise;
		saveDonePromise = h.ctx._rapierDrawSavePainting();
		saveOverlay = h.activeDialogs[0];

		await saveOverlay.clickButton(b => b.download === 'png');
		await saveDonePromise;
		assert.equal(h.exportedArtifacts.length, 0, 'PNG was not exported for free user');
		assert.equal(h.activeDialogs.length, 1, 'Watercolor Pro sheet replaced save popup');
		const pngProDialog = h.activeDialogs[0];
		assert.equal(pngProDialog.getAttribute('aria-label'), 'Watercolor Pro');
		assert.match(pngProDialog.innerHTML, /class="rapier-wc-pro-title">Watercolor Pro</);
		assert.match(pngProDialog.innerHTML, /<li>Every save format<\/li>/);
		await pngProDialog.clickButton(b => b.act === 'wc-close');
		assert.equal(h.activeDialogs.length, 0, 'Close button dismisses Watercolor Pro sheet');

		for (const pred of [b => b.download === 'jpeg', b => b.download === 'ora']) {
			saveDonePromise = h.ctx._rapierDrawSavePainting();
			const dlg = h.activeDialogs[0];
			await dlg.clickButton(pred);
			await saveDonePromise;
			assert.equal(h.activeDialogs.length, 1);
			assert.equal(h.activeDialogs[0].getAttribute('aria-label'), 'Watercolor Pro');
			await h.activeDialogs[0].clickButton(b => b.act === 'wc-close');
			assert.equal(h.activeDialogs.length, 0);
		}

		assert.equal(h.ctx._rapierDrawToolAllowed('water'), true);
		for (const otherTool of ['brush', 'pen', 'shape', 'text', 'select', 'erase', 'paint', 'oil', 'acrylic', 'effects']) {
			assert.equal(h.ctx._rapierDrawToolAllowed(otherTool), false, `${otherTool} is locked in free Watercolor`);
		}
		h.state.toolMenuOpen = true;
		h.simulateToolbarToolTap('tool', 'brush');
		assert.equal(h.state.toolMenuOpen, false, 'TOOL menu closes when locked tool is tapped');
		assert.equal(h.state.tool, 'water', 'active tool remains water');
		assert.equal(h.activeDialogs.length, 1, 'tapping a second tool opens Watercolor Pro sheet');
		assert.equal(h.activeDialogs[0].getAttribute('aria-label'), 'Watercolor Pro');
		await h.activeDialogs[0].clickButton(b => b.act === 'wc-close');
		assert.equal(h.activeDialogs.length, 0);

		h.setUnlocked(true);
		assert.equal(h.ctx._rapierWatercolorDemo(), false);
		const proSavePromise = h.ctx._rapierDrawSavePainting();
		const proOverlay = h.activeDialogs[0];
		assert.doesNotMatch(proOverlay.innerHTML, /rapier-draw-save--demo/);
		await proOverlay.clickButton(b => b.download === 'png');
		assert.equal(h.exportedArtifacts.at(-1)?.name, 'painting.png');
		assert.equal(h.exportedArtifacts.at(-1)?.type, 'image/png');
		await proOverlay.clickButton(b => b.act === 'wc-save');
		await proSavePromise;
		assert.equal(h.svgSaves, 2, 'Pro owner saves the painting normally');
	}
});
