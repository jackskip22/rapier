// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import * as ControlsRegistry from '../agent/controls.mjs';
import {PRO_FEATURES} from '../family/products.mjs';
import {PAPER_KINDS, PRO_PAPER_KINDS, paperKindById} from './paper-field.mjs';
import {waterMixes} from './water-color.mjs';
import {waterPigmentColour} from './water.mjs';
import {
	WATER_BRUSHES,
	WATER_CONTROLS,
	WATER_PIGMENTS,
	WATER_STRENGTHS,
	WATER_TOOLS,
	admitWaterBrush,
	admitWaterPigment,
	admitWaterTip,
	mixWaterPigments,
	waterBrushById,
	waterBrushDefinition,
	waterHandFromUi,
	waterHandSize,
	waterHandUi,
	waterPigmentById,
	waterStrengthOf,
} from './water-data.mjs';
import {WATER_PIGMENT_DATA} from './water-pigments.mjs';
import {WATER_SPECIALTY_PIGMENTS, isWaterSpecialtyPigment} from './water-specialty.mjs';
import * as watercolorOrder from './watercolor-order.mjs';

const here = dirname(fileURLToPath(import.meta.url));


function createMixingHarness({
	platformId = 'ios',
	app = 'watercolor',
	store = false,
	demo = false,
	proOffered = false,
	waterAvailable = false,
	waterAuthorize = null,
} = {}) {
	const proRequests = [];
	const moreInAppsCalls = [];
	const toasts = [];
	const engine = {
		WATER_PIGMENTS,
		WATER_PIGMENT_DATA,
		WATER_SPECIALTY_PIGMENTS,
		WATER_BRUSHES,
		WATER_PAPERS: PAPER_KINDS,
		WATER_PRO_PAPERS: PRO_PAPER_KINDS,
		WATER_STRENGTHS,
		WATER_TOOLS,
		WATER_CONTROLS,
		WATER_PAPER_UNITS: 1100 / 900,
		WATER_PAPER_SEED: 0.4375,
		WATER_TIP_MAX_PIXELS: 1024 * 1024,
		admitWaterBrush,
		admitWaterPigment,
		admitWaterTip,
		isWaterSpecialtyPigment,
		mixWaterPigments,
		waterBrushById,
		waterBrushDefinition,
		waterHandFromUi,
		waterHandSize,
		waterHandUi,
		waterMixes,
		waterPaperById: paperKindById,
		waterPigmentById,
		waterPigmentColour,
		waterStrengthOf,
	};

	let isDemo = demo;
	const ctx = {
		console,
		structuredClone,
		JSON,
		Math,
		Number,
		String,
		Boolean,
		Array,
		Object,
		Set,
		Map,
		Promise,
		Error,
		TypeError,
		Uint8Array,
		DataView,
		TextEncoder,
		TextDecoder,
		Buffer,
		Blob,
		URL,
		setTimeout,
		clearTimeout,
		localStorage: {
			_m: new Map(),
			getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
			setItem(k, v) { this._m.set(k, String(v)); },
		},
		document: {
			activeElement: null,
			createElement: () => ({style: {}, click() {}, append() {}, setAttribute() {}, querySelectorAll: () => []}),
		},
		RAPIER_DRAW_ICON_WRAP: svg => `<svg>${svg}</svg>`,
		RAPIER_DRAW_ICONS: new Proxy({}, {get: (_, k) => `<svg data-icon="${String(k)}"></svg>`}),
		RAPIER_PAINT_ICON_WATER: '<svg></svg>',
		RAPIER_PAINT_ICON_GAUGE_FIRM: '<svg></svg>',
		RAPIER_PAINT_ICON_GAUGE_LIGHT: '<svg></svg>',
		RAPIER_PAINT_GRAIN: 1,
		RapierWatercolorOrder: watercolorOrder,
		RapierDrawWater: engine,
		RapierWatercolorControls: ControlsRegistry,
		_rapierDrawClamp: (v, a, b) => Math.max(a, Math.min(b, v)),
		_rapierDrawEscapeAttr: s => String(s),
		_rapierDrawNativeChrome: () => platformId === 'ios',
		_rapierWatercolorApp: () => app === 'watercolor',
		_rapierWatercolorDemo: () => isDemo,
		_rapierWatercolorFree: () => ({
			pigments: watercolorOrder.watercolorFreeColors(WATER_PIGMENTS, 'watercolor'),
			brushes: watercolorOrder.watercolorFreeBrushes(WATER_BRUSHES, 'watercolor'),
		}),
		_rapierRequireFeature: (feature, detail) => {
			proRequests.push({feature, detail});
			return false;
		},
		_rapierUiOpenProSheet: detail => {
			proRequests.push({feature: detail?.feature, detail});
		},
		_rapierDrawTool: () => 'water',
		_rapierDrawSetTool: async () => {},
		_rapierDrawSelection: () => [],
		_rapierDrawCommand: async fn => { fn(); },
		_rapierPaintDigest: s => 'd' + s.length,
		_rapierWaterRunAction: async () => true,
		_rapierDrawOpenDropper: async () => {},
		showToast: (msg, kind) => toasts.push({msg, kind}),
		_rapierDrawState: {
			open: true,
			finishing: false,
			session: 1,
			waterMixing: false,
			view: {x: 0, y: 0, k: 1},
			svgRoot: {getBoundingClientRect: () => ({left: 0, top: 0, width: 800, height: 600})},
			recipe: {canvas: {w: 800, h: 600}, shapes: []},
			undoStack: [],
			redoStack: [],
		},
		RapierPlatform: {
			environment: {
				id: platformId,
				app,
				store,
				native: platformId !== 'web',
				chrome: platformId === 'ios' ? 'native' : 'page',
			},
			pro: {
				offered: proOffered,
				supported: store,
			},
			host: {},
			files: {},
			water: {
				available: waterAvailable,
				authorize: waterAuthorize,
				readPalettes: null,
				writePalettes: null,
				shareVideo: null,
			},
		},
	};
	ctx.globalThis = ctx;
	ctx.window = ctx;
	vm.createContext(ctx);
	for (const file of ['water-tool.js', 'water-pro.js', 'controls.js']) {
		vm.runInContext(readFileSync(join(here, file), 'utf8'), ctx, {filename: file});
	}
	ctx._rapierWaterMoreInApps = () => {
		moreInAppsCalls.push('more-in-apps');
	};
	return {
		ctx,
		proRequests,
		moreInAppsCalls,
		toasts,
		setDemo(v) { isDemo = v; },
	};
}

test('mixing wells stay free on iOS across all 6 wells and 12 carried pigments while blocking uncarried pigments', async () => {
	const studioSwift = readFileSync(join(here, '../ios/Watercolor/Native/WatercolorStudio.swift'), 'utf8');
	assert.match(studioSwift, /struct WatercolorWells:\s*View/);
	assert.match(studioSwift, /Show Mixing Wells/);
	assert.match(studioSwift, /row\("Mixing Wells"/);

	const h = createMixingHarness({platformId: 'ios', app: 'watercolor'});
	const ordered = watercolorOrder.watercolorOrdered(WATER_PIGMENTS);
	const carried12 = ordered.slice(0, 12);
	const uncarried6 = ordered.slice(12);

	const readWells = () => h.ctx.RapierControls.state().values.wells.split(',');
	assert.equal(readWells().length, 6);
	assert.deepEqual(readWells(), ['', '', '', '', '', '']);

	for (let i = 0; i < 6; i++) {
		const pA = carried12[i * 2].id;
		const pB = carried12[i * 2 + 1].id;
		const r1 = await h.ctx.RapierControls.invoke('well', `add:${i}:${pA}`);
		assert.equal(r1.ok, true, `well ${i} accepts carried pigment ${pA} free`);
		const singleHex = readWells()[i];
		assert.match(singleHex, /^#[0-9a-f]{6}$/i);

		const r2 = await h.ctx.RapierControls.invoke('well', `add:${i}:${pB}`);
		assert.equal(r2.ok, true, `well ${i} spectrally mixes carried pigment ${pB} free`);
		const mixedHex = readWells()[i];
		assert.match(mixedHex, /^#[0-9a-f]{6}$/i);
		assert.notEqual(mixedHex, singleHex, `well ${i} changes hex after mixing ${pA} + ${pB}`);
	}

	const loadRes = await h.ctx.RapierControls.invoke('well', 'load:0');
	assert.equal(loadRes.ok, true);
	assert.equal(typeof h.ctx._rapierWaterState().pigment, 'object', 'brush carries spectral mix from well 0');

	const rinseRes = await h.ctx.RapierControls.invoke('well', 'rinse:0');
	assert.equal(rinseRes.ok, true);
	assert.equal(readWells()[0], '');
	assert.equal(h.proRequests.length, 0, 'iOS mixing wells never open a Pro offer');

	for (const lockedPigment of uncarried6) {
		const denied = await h.ctx.RapierControls.invoke('well', `add:0:${lockedPigment.id}`);
		assert.deepEqual({...denied}, {ok: false, reason: 'locked'}, `uncarried pigment ${lockedPigment.id} is blocked from well`);
		assert.equal(readWells()[0], '');
	}
});

test('Watercolor mixing stays Pro elsewhere: gated on Web, Android Rapier, Android Watercolor, and Windows Watercolor until Pro unlocks', async () => {
	assert.ok(PRO_FEATURES.some(f => f.id === 'mixing' && f.name === 'Watercolor mixing'), 'PRO_FEATURES catalogs mixing');

	const web = createMixingHarness({platformId: 'web', app: 'rapier', proOffered: true, waterAvailable: false});
	await web.ctx._rapierWaterProAction('mix');
	assert.equal(web.ctx._rapierDrawState.waterMixing, false);
	assert.equal(web.moreInAppsCalls.length, 1);
	await web.ctx._rapierWaterProAction('find');
	assert.equal(web.moreInAppsCalls.length, 2);

	const androidRapier = createMixingHarness({
		platformId: 'android',
		app: 'rapier',
		store: true,
		waterAvailable: false,
		waterAuthorize: async () => ({authorized: false}),
	});
	await androidRapier.ctx._rapierWaterProAction('mix');
	assert.equal(androidRapier.ctx._rapierDrawState.waterMixing, false);
	assert.equal(androidRapier.proRequests.at(-1)?.feature, 'mixing');
	await androidRapier.ctx._rapierWaterProAction('find');
	assert.equal(androidRapier.proRequests.at(-1)?.feature, 'mixing');

	for (const platformId of ['windows', 'android']) {
		const storeApp = createMixingHarness({
			platformId,
			app: 'watercolor',
			store: true,
			demo: true,
			waterAvailable: false,
			waterAuthorize: async () => ({authorized: true}),
		});
		await storeApp.ctx._rapierWaterProAction('mix');
		assert.equal(storeApp.ctx._rapierDrawState.waterMixing, false, `${platformId} free Watercolor keeps Mix locked`);
		assert.equal(storeApp.proRequests.length, 1);
		assert.equal(storeApp.proRequests[0].feature, 'mixing');

		await storeApp.ctx._rapierWaterProAction('find');
		assert.equal(storeApp.proRequests.length, 2);
		assert.equal(storeApp.proRequests[1].feature, 'mixing');

		storeApp.setDemo(false);
		storeApp.ctx.RapierPlatform.water.available = true;
		await storeApp.ctx._rapierWaterProAction('mix');
		assert.equal(storeApp.ctx._rapierDrawState.waterMixing, true, `${platformId} Pro Watercolor unlocks Mix`);
	}
});
