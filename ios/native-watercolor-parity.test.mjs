// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import {
	WATERCOLOR_CONTROLS,
	buildWatercolorControls,
	watercolorControls,
	waterBrushPreview,
	controlRegistryHash,
	WATER_PIGMENT_SOURCE,
	RAPIER_WATERCOLOR_LOCKED_ACTS,
} from '../agent/controls.mjs';
import * as watercolorOrder from '../draw/watercolor-order.mjs';
import * as waterData from '../draw/water-data.mjs';
import { nativeProduct } from '../family/products.mjs';
import { proStateSource } from '../family/pro-state.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const nativeDir = join(here, 'Watercolor', 'Native');
const appDir = join(here, 'Watercolor');
const testsDir = join(here, 'WatercolorTests');

const proScope = vm.createContext({});
vm.runInContext(proStateSource(), proScope);
const RapierPro = proScope.RapierPro;

function makeIosControlsHarness(extraSandbox = {}, extraState = {}) {
	let activeTool = 'water';
	const stateObj = {
		open: true,
		finishing: false,
		resize: null,
		session: 1,
		undoStack: [],
		redoStack: [],
		shapes: [],
		selectedIds: new Set(),
		hiddenIds: new Set(),
		recentColours: [],
		recipe: { paper: 'white', crop: true },
		penMode: 'brush',
		nib: 9,
		smooth: 25,
		snap: true,
		repeat: false,
		proportions: false,
		resizeFromCenter: false,
		wand: false,
		wandMove: false,
		crop: true,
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
		waterPalettes: [],
		waterPaletteId: '',
		...extraState,
	};
	const product = nativeProduct('ios', 'watercolor');
	const hostMessages = [];
	const sandbox = {
		console,
		setTimeout,
		clearTimeout,
		structuredClone,
		Buffer,
		Blob,
		File,
		TextEncoder,
		TextDecoder,
		atob,
		btoa,
		requestAnimationFrame: fn => { fn(); return 1; },
		addEventListener: () => {},
		dispatchEvent: () => {},
		CustomEvent: class CustomEvent {
			constructor(type, init = {}) { this.type = type; this.detail = init.detail; }
		},
		RapierWatercolorControls: {
			WATERCOLOR_CONTROLS,
			buildWatercolorControls,
			watercolorControls,
			waterBrushPreview,
			controlRegistryHash,
			WATER_PIGMENT_SOURCE,
			RAPIER_WATERCOLOR_LOCKED_ACTS,
		},
		RapierWatercolorOrder: { ...watercolorOrder },
		RapierDrawWater: waterData,
		RAPIER_DRAW_ICONS: new Proxy({}, { get: (_, k) => `<svg data-icon="${String(k)}"></svg>` }),
		rapier: { document: { filename: 'Study.ora' } },
		RapierPro,
		RapierPlatform: {
			environment: { id: 'ios', app: 'watercolor', store: false, native: true, chrome: 'native' },
			pro: {
				supported: false,
				state: () => ({
					app: product.app,
					product: product.product,
					revision: 1,
					state: 'locked',
					ownership: 'absent',
					message: '',
				}),
			},
			water: {},
			host: {
				publishControlsDescribe: desc => hostMessages.push({ op: 'controls.describe', payload: desc }),
				publishControlsState: st => hostMessages.push({ op: 'controls.state', payload: st }),
			},
		},
		_rapierDrawState: stateObj,
		_rapierWaterEngine: () => waterData,
		_rapierWaterState: () => stateObj.waterSettings,
		_rapierWaterOwn: () => stateObj.waterBrushes,
		_rapierWatercolorApp: () => true,
		_rapierWatercolorDemo: () => false,
		_rapierWatercolorUnsaved: () => false,
		_rapierWatercolorKeepsUnsaved: () => false,
		_rapierDrawTool: () => activeTool,
		_rapierDrawSetTool: async next => {
			if (['brush', 'writing', 'fine', 'pen'].includes(next)) {
				stateObj.penMode = next;
				activeTool = next === 'pen' ? 'pen' : 'brush';
			} else {
				activeTool = next;
			}
		},
		_rapierDrawCanvasBlank: () => stateObj.undoStack.length === 0,
		_rapierWaterSet: (k, v) => { stateObj.waterSettings[k] = v; },
		_rapierWaterUpdate: () => {},
		_rapierDrawRenderAll: () => {},
		_rapierDrawSyncSettingControls: () => {},
		_rapierDrawUpdateToolbar: () => {},
		...extraSandbox,
	};
	sandbox.globalThis = sandbox;
	sandbox.window = sandbox;
	const controlsJs = readFileSync(join(repoRoot, 'draw', 'controls.js'), 'utf8');
	vm.runInNewContext(controlsJs, sandbox, { filename: 'draw/controls.js' });
	return { sandbox, RapierControls: sandbox.RapierControls, stateObj, hostMessages, setActiveTool: t => { activeTool = t; } };
}

test('Pen tool exposes all four web and Android Pen modes (Ink pen, Writing pen, Fine pen, Line) in controls.js and iOS SwiftUI', async () => {
	const { RapierControls, setActiveTool } = makeIosControlsHarness();
	setActiveTool('brush');
	for (const mode of ['brush', 'writing', 'fine', 'pen']) {
		const res = await RapierControls.invoke('pen.mode', mode);
		assert.equal(res.ok, true);
		assert.equal(res.value, mode);
		assert.equal(RapierControls.state().values.penMode, mode);
		assert.equal(RapierControls.state().values.drawTool, 'brush');
	}

	const layersSwift = readFileSync(join(nativeDir, 'WatercolorLayersAndTools.swift'), 'utf8');
	const studioSwift = readFileSync(join(nativeDir, 'WatercolorStudio.swift'), 'utf8');
	const drawJs = readFileSync(join(repoRoot, 'draw', 'draw.js'), 'utf8');

	for (const [id, label] of [
		['brush', 'Ink pen'],
		['writing', 'Writing pen'],
		['fine', 'Fine pen'],
		['pen', 'Line'],
	]) {
		assert.ok(drawJs.includes(`['${id}', '${label}',`), `draw.js missing [${id}, ${label}]`);
		assert.ok(layersSwift.includes(`("${id}", "${label}")`), `WatercolorLayersAndTools.swift missing (${id}, ${label})`);
	}
	assert.match(studioSwift, /Menu\s*\{\s*ForEach\(WatercolorDrawToolSheet\.penModes/);
	assert.match(studioSwift, /\.accessibilityIdentifier\("wc-pen-mode"\)/);
	assert.match(layersSwift, /\.accessibilityIdentifier\("wc-pen-mode-picker"\)/);
});

test('Canvas Crop toggle, Wand touch offset, and one-finger Move pan mode round-trip in controls.js and collapsed Advanced SwiftUI', async () => {
	const { RapierControls, stateObj } = makeIosControlsHarness({
		_rapierDrawSetCrop: async on => {
			stateObj.crop = !!on;
			if (on) delete stateObj.recipe.crop;
			else stateObj.recipe.crop = false;
		},
		_rapierDrawSetAdaptive: async on => {
			if (on) delete stateObj.recipe.frame;
			else stateObj.recipe.frame = { x: 0, y: 0, w: 800, h: 600 };
		},
	});

	assert.equal(RapierControls.state().values.crop, true);
	assert.equal(RapierControls.state().values.wand, false);
	assert.equal(RapierControls.state().values.wandMove, false);

	const cropOff = await RapierControls.invoke('canvas.crop', false);
	assert.equal(cropOff.ok, true);
	assert.equal(cropOff.value, false);
	assert.equal(RapierControls.state().values.crop, false);

	await RapierControls.invoke('canvas.adaptive', false);
	assert.equal(RapierControls.state().values.adaptive, false);
	assert.equal(RapierControls.state().values.crop, false);
	const cropBlocked = await RapierControls.invoke('canvas.crop', true);
	assert.equal(cropBlocked.ok, false);
	assert.equal(cropBlocked.reason, 'unavailable');

	const wandOn = await RapierControls.invoke('canvas.wand', true);
	assert.equal(wandOn.ok, true);
	assert.equal(wandOn.value, true);
	assert.equal(RapierControls.state().values.wand, true);

	const moveOn = await RapierControls.invoke('canvas.wandMove', true);
	assert.equal(moveOn.ok, true);
	assert.equal(moveOn.value, true);
	assert.equal(RapierControls.state().values.wandMove, true);

	const wandOff = await RapierControls.invoke('canvas.wand', false);
	assert.equal(wandOff.ok, true);
	assert.equal(wandOff.value, false);
	assert.equal(RapierControls.state().values.wandMove, false);

	const advSwift = readFileSync(join(nativeDir, 'WatercolorAdvancedControls.swift'), 'utf8');
	for (const id of ['wc-adv-crop', 'wc-adv-wand', 'wc-adv-wand-move', 'wc-wand-banner', 'wc-wand-move', 'wc-wand-done']) {
		assert.ok(advSwift.includes(`"${id}"`), `WatercolorAdvancedControls.swift missing ${id}`);
	}
});

test('Saved palettes support Edit palette and Edit pigment rename and position reorder in controls.js and WatercolorPalettesSheet', async () => {
	const paletteRows = [
		{
			id: 'pal-1',
			name: 'Morning',
			entries: [
				{ id: 'ent-1', name: 'Sky', pigment: 'ultramarine' },
				{ id: 'ent-2', name: 'Dusk', pigment: 'burnt-sienna' },
			],
		},
		{
			id: 'pal-2',
			name: 'Harbor',
			entries: [
				{ id: 'ent-3', name: 'Wave', pigment: 'viridian' },
			],
		},
	];
	const { RapierControls, stateObj } = makeIosControlsHarness({
		_rapierWaterProName: v => String(v || '').trim(),
		_rapierWaterProChange: async fn => {
			fn(paletteRows);
			stateObj.waterPalettes = { revision: '2', palettes: paletteRows };
			return stateObj.waterPalettes;
		},
	}, {
		waterPalettes: { revision: '1', palettes: paletteRows },
		waterPaletteId: 'pal-1',
	});

	const renamePal = await RapierControls.invoke('palette.rename', JSON.stringify({ id: 'pal-1', name: 'First Light', toIndex: 1 }));
	assert.equal(renamePal.ok, true);
	assert.equal(paletteRows[1].id, 'pal-1');
	assert.equal(paletteRows[1].name, 'First Light');

	const movePal = await RapierControls.invoke('palette.move', JSON.stringify({ id: 'pal-1', toIndex: 0 }));
	assert.equal(movePal.ok, true);
	assert.equal(paletteRows[0].id, 'pal-1');

	const renameEntry = await RapierControls.invoke('palette.renameEntry', JSON.stringify({
		paletteId: 'pal-1',
		entryId: 'ent-1',
		name: 'High Sky',
		toIndex: 1,
	}));
	assert.equal(renameEntry.ok, true);
	assert.equal(paletteRows[0].entries[1].id, 'ent-1');
	assert.equal(paletteRows[0].entries[1].name, 'High Sky');

	const moveEntry = await RapierControls.invoke('palette.moveEntry', JSON.stringify({
		paletteId: 'pal-1',
		entryId: 'ent-1',
		toIndex: 0,
	}));
	assert.equal(moveEntry.ok, true);
	assert.equal(paletteRows[0].entries[0].id, 'ent-1');

	const advSwift = readFileSync(join(nativeDir, 'WatercolorAdvancedControls.swift'), 'utf8');
	for (const id of [
		'wc-edit-palette',
		'wc-edit-palette-entry-',
		'wc-palette-item-edit-sheet',
		'wc-palette-edit-name',
		'wc-palette-edit-position',
		'wc-palette-edit-keep',
	]) {
		assert.ok(advSwift.includes(id), `WatercolorAdvancedControls.swift missing ${id}`);
	}
});

test('Background controls expose all 18 web/Android background kinds, presets, colors, glow modes, choices, shuffle, and parameters', async () => {
	const presets = [
		{ kind: 'wave', x1: 0, y1: 0, x2: 1, y2: 1, flow: 0.4, size: 0.5, seed: 11, stops: [{ at: 0, color: '#1d4ed8' }, { at: 1, color: '#93c5fd' }] },
		{ kind: 'rails', form: 'lines', count: 16, glow: 0.35, bend: 0.2, cx: 0.5, cy: 0.5, stops: [{ at: 0, color: '#0f172a' }, { at: 1, color: '#38bdf8' }] },
		{ kind: 'freeform', points: [{ x: 0.3, y: 0.3, color: '#f472b6', spread: 0.6 }, { x: 0.7, y: 0.7, color: '#60a5fa', spread: 0.5 }] },
	];
	let currentBg = { kind: 'paper', paper: 'cold-press', strength: 1 };
	const { RapierControls, stateObj } = makeIosControlsHarness({
		RapierDrawCore: {
			RAPIER_DRAW_BACKGROUND_PRESETS: presets,
			RAPIER_DRAW_PAPERS: [{ id: 'cold-press', name: 'Cold press' }, { id: 'rough', name: 'Rough' }],
			_rapierDrawSampleStops: () => [100, 150, 200],
		},
		_rapierBgCurrent: () => currentBg,
		_rapierBgCommit: next => {
			currentBg = next;
			stateObj.recipe.background = next;
			return true;
		},
		_rapierBgAsKind: kind => {
			if (kind === 'solid') return { kind: 'solid', color: '#fef3c7' };
			if (kind === 'rails') return structuredClone(presets[1]);
			if (kind === 'wave') return structuredClone(presets[0]);
			if (kind === 'freeform') return structuredClone(presets[2]);
			return { kind, stops: [{ at: 0, color: '#111111' }, { at: 1, color: '#eeeeee' }], glow: 0.35, lines: 24, scale: 0.5, swirl: 0.5, weight: 0.5, seed: 7 };
		},
	});

	const detail0 = JSON.parse(RapierControls.state().values.backgroundDetailJson);
	assert.equal(detail0.kinds.length, 18);
	for (const expectedKind of [
		'none', 'paper', 'topo', 'aurora', 'texture', 'flow', 'grid', 'solid',
		'linear', 'radial', 'freeform', 'wave', 'rails', 'bloom', 'ribbon', 'echo', 'rays', 'glyphs',
	]) {
		assert.ok(detail0.kinds.some(k => k.id === expectedKind), `Missing background kind ${expectedKind}`);
	}

	await RapierControls.invoke('background.preset', 0);
	assert.equal(RapierControls.state().values.backgroundKind, 'wave');
	const seedBefore = currentBg.seed;
	const shuffled = await RapierControls.invoke('background.shuffle');
	assert.equal(shuffled.ok, true);
	assert.notEqual(currentBg.seed, seedBefore);

	await RapierControls.invoke('background.param', JSON.stringify({ key: 'flow', value: 0.82 }));
	assert.equal(currentBg.flow, 0.82);

	await RapierControls.invoke('background.stop', JSON.stringify({ op: 'add', at: 0.5 }));
	assert.equal(currentBg.stops.length, 3);
	await RapierControls.invoke('background.stop', JSON.stringify({ op: 'color', index: 1, color: '#22c55e' }));
	assert.equal(currentBg.stops[1].color, '#22c55e');
	await RapierControls.invoke('background.stop', JSON.stringify({ op: 'remove', index: 1 }));
	assert.equal(currentBg.stops.length, 2);

	await RapierControls.invoke('background.kind', 'rails');
	const railsDetail = JSON.parse(RapierControls.state().values.backgroundDetailJson);
	assert.equal(railsDetail.choices.length, 4);
	await RapierControls.invoke('background.choice', JSON.stringify({ key: 'form', value: 'spiral' }));
	assert.equal(currentBg.form, 'spiral');
	await RapierControls.invoke('background.glowMode', 'neon');
	assert.equal(currentBg.glow, 0.85);

	await RapierControls.invoke('background.kind', 'solid');
	await RapierControls.invoke('background.color', '#fde68a');
	assert.equal(currentBg.color, '#fde68a');

	await RapierControls.invoke('background.kind', 'freeform');
	await RapierControls.invoke('background.point', JSON.stringify({ op: 'spread', index: 0, spread: 1.15 }));
	assert.equal(currentBg.points[0].spread, 1.15);

	const advSwift = readFileSync(join(nativeDir, 'WatercolorAdvancedControls.swift'), 'utf8');
	for (const id of [
		'wc-adv-background-kind',
		'wc-adv-background-strength',
		'wc-adv-bg-preset-',
		'wc-adv-bg-solid-color',
		'wc-adv-bg-stop-add',
		'wc-adv-bg-choice',
		'wc-adv-bg-glow-mode',
		'wc-adv-bg-shuffle',
	]) {
		assert.ok(advSwift.includes(id), `WatercolorAdvancedControls.swift missing ${id}`);
	}
});

test('Canvas color dropper, 3/6-digit hex entry/copy, and recent colors round-trip in controls.js, RapierBridge, and SwiftUI', async () => {
	let dropperClosedKeep = null;
	const { RapierControls, stateObj } = makeIosControlsHarness({
		_rapierDrawOpenDropper: async scope => {
			stateObj.dropperPickedHex = '#336699';
			stateObj.dropper = {
				scope,
				close: keep => {
					dropperClosedKeep = keep;
					if (keep) stateObj.ink = stateObj.dropperPickedHex;
					stateObj.dropper = null;
				},
			};
		},
	});

	const started = await RapierControls.invoke('colorDropper.start', 'next');
	assert.equal(started.ok, true);
	assert.equal(RapierControls.state().values.colorDropperActive, true);
	assert.equal(RapierControls.state().values.findingMix, false);
	assert.equal(RapierControls.state().values.colorDropperHex, '#336699');

	const confirmed = await RapierControls.invoke('colorDropper.confirm');
	assert.equal(confirmed.ok, true);
	assert.equal(dropperClosedKeep, true);
	assert.equal(RapierControls.state().values.colorDropperActive, false);
	assert.deepEqual(JSON.parse(RapierControls.state().values.recentInksJson), ['#336699']);

	const shortHex = await RapierControls.invoke('draw.ink', 'f80');
	assert.equal(shortHex.ok, true);
	assert.equal(stateObj.ink, '#ff8800');
	assert.deepEqual(JSON.parse(RapierControls.state().values.recentInksJson), ['#ff8800', '#336699']);

	await RapierControls.invoke('draw.ink', '#1C1C1E');
	assert.deepEqual(JSON.parse(RapierControls.state().values.recentInksJson), ['#ff8800', '#336699']);

	const layersSwift = readFileSync(join(nativeDir, 'WatercolorLayersAndTools.swift'), 'utf8');
	const chromeSwift = readFileSync(join(nativeDir, 'WatercolorDrawChrome.swift'), 'utf8');
	const advSwift = readFileSync(join(nativeDir, 'WatercolorAdvancedControls.swift'), 'utf8');
	const bridgeSwift = readFileSync(join(appDir, 'RapierBridge.swift'), 'utf8');

	for (const id of ['wc-draw-dropper', 'wc-draw-hex-toggle', 'wc-draw-copy-hex', 'wc-draw-recent-']) {
		assert.ok(layersSwift.includes(id), `WatercolorLayersAndTools.swift missing ${id}`);
	}
	for (const id of ['wc-selection-dropper', 'wc-selection-copy-hex', 'wc-selection-hex-field', 'wc-selection-recent-']) {
		assert.ok(chromeSwift.includes(id), `WatercolorDrawChrome.swift missing ${id}`);
	}
	for (const id of ['wc-color-dropper-banner', 'wc-color-dropper-copy', 'wc-color-dropper-cancel', 'wc-color-dropper-use']) {
		assert.ok(advSwift.includes(id), `WatercolorAdvancedControls.swift missing ${id}`);
	}
	assert.ok(bridgeSwift.includes("st.values.colorDropperActive"));
});

test('Raster Brushes expose Firm/Light, Re-dip, Clear erase, 2-color spectral Mix colors, Sample size, and custom .myb Add/Save/Remove/Fit', async () => {
	let dipLoad = 0.3;
	let dipWater = 0.5;
	let exportedId = '';
	const ownRows = [];
	const { RapierControls, stateObj, setActiveTool } = makeIosControlsHarness({
		_rapierPaintEntries: () => [{ id: 'classic/chalk', name: 'Chalk' }, ...ownRows],
		_rapierPaintBrushId: () => stateObj.paintBrush || 'classic/chalk',
		_rapierPaintDip: () => [dipLoad, dipWater],
		_rapierPaintSetDip: (_, l, w) => { dipLoad = l; dipWater = w; },
		_rapierPaintUploadBrush: async file => {
			assert.ok(file.name.endsWith('.myb'));
			const entry = { id: 'own/abcd1234', name: 'Custom MyPaint', own: true };
			ownRows.push(entry);
			stateObj.paintBrush = entry.id;
		},
		_rapierPaintExportBrush: id => { exportedId = id; },
		_rapierPaintRemoveOwn: id => {
			const idx = ownRows.findIndex(r => r.id === id);
			if (idx >= 0) ownRows.splice(idx, 1);
			stateObj.paintBrush = 'classic/chalk';
		},
	}, {
		paintBrush: 'classic/chalk',
	});
	setActiveTool('paint');

	await RapierControls.invoke('paint.strength', 'light');
	assert.equal(RapierControls.state().values.paintStrength, 'light');

	await RapierControls.invoke('paint.clear', true);
	assert.equal(RapierControls.state().values.paintClear, true);

	await RapierControls.invoke('paint.redip');
	assert.equal(RapierControls.state().values.paintDipLoad, 1);
	assert.equal(RapierControls.state().values.paintDipWater, 0);

	await RapierControls.invoke('paint.sampleSize', 11);
	assert.equal(RapierControls.state().values.paintSampleSize, 11);

	const mixRes = await RapierControls.invoke('paint.mix', JSON.stringify({
		a: '#0000ff',
		b: '#ffff00',
		amount: 50,
		use: true,
	}));
	assert.equal(mixRes.ok, true);
	assert.match(mixRes.value, /^#[0-9a-f]{6}$/);
	assert.equal(stateObj.ink, mixRes.value);

	const mybB64 = Buffer.from(JSON.stringify({ version: 3, description: 'Custom MyPaint', settings: {} })).toString('base64');
	const added = await RapierControls.invoke('paint.addBrush', JSON.stringify({
		name: 'sketch.myb',
		mime: 'application/json',
		base64: mybB64,
	}));
	assert.equal(added.ok, true);
	assert.equal(RapierControls.state().values.paintBrushId, 'own/abcd1234');
	assert.equal(RapierControls.state().values.paintOwn, true);
	const brushesList = JSON.parse(RapierControls.state().values.paintBrushesJson);
	assert.ok(brushesList.some(b => b.id === 'own/abcd1234'));

	await RapierControls.invoke('paint.fitFinger', false);
	assert.equal(RapierControls.state().values.paintFitsFinger, false);

	await RapierControls.invoke('paint.saveBrush');
	assert.equal(exportedId, 'own/abcd1234');

	await RapierControls.invoke('paint.removeBrush');
	assert.equal(RapierControls.state().values.paintBrushId, 'classic/chalk');
	assert.equal(RapierControls.state().values.paintOwn, false);

	const layersSwift = readFileSync(join(nativeDir, 'WatercolorLayersAndTools.swift'), 'utf8');
	for (const id of [
		'wc-paint-clear-chip',
		'wc-paint-strength',
		'wc-paint-clear',
		'wc-paint-redip',
		'wc-paint-mix-group',
		'wc-paint-mix-use',
		'wc-paint-sample-size',
		'wc-paint-fit-finger',
		'wc-paint-brush-add',
		'wc-paint-brush-save',
		'wc-paint-brush-remove',
	]) {
		assert.ok(layersSwift.includes(id), `WatercolorLayersAndTools.swift missing ${id}`);
	}
});

test('Typography exposes 8...240 size, Small capitals, Kerning, Leading/Tracking/Word spacing, Pressed & Garden effects, Letter sets, My Fonts upload, and OpenType Figures', async () => {
	let broughtLetterSet = '';
	const customFonts = [];
	const { RapierControls, stateObj } = makeIosControlsHarness({
		RapierDrawLetters: {
			LETTER_SETS: [
				{ id: 'field', name: 'Field' },
				{ id: 'leaf', name: 'Leaf' },
				{ id: 'arabesque', name: 'Arabesque' },
				{ id: 'relief', name: 'Relief' },
			],
		},
		_rapierDrawAnyLetterSet: font => font === 'letters:field' ? { id: 'field', name: 'Field' } : null,
		_rapierDrawLettersBring: async set => { broughtLetterSet = set.id; },
		_rapierDrawOfferedFonts: () => customFonts,
		_rapierDrawFontFigures: fontId => fontId.startsWith('f') ? ['oldstyle', 'lining', 'tabular'] : [],
		_rapierDrawUploadFont: async (files, target) => {
			assert.equal(files.length, 1);
			assert.equal(target, 'default');
			const font = { id: 'f0123456789abcdef01234567', name: 'Custom Serif' };
			customFonts.push(font);
			(stateObj.textDefaults ||= {}).textFont = font.id;
		},
	});

	const fontChoices0 = JSON.parse(RapierControls.state().values.textFontsJson);
	assert.ok(fontChoices0.some(f => f.id === 'letters:field' && f.group === 'letterSets'));

	await RapierControls.invoke('text.setting', JSON.stringify({ key: 'textSize', value: 210, target: 'default' }));
	await RapierControls.invoke('text.setting', JSON.stringify({ key: 'textCase', value: 'small', target: 'default' }));
	await RapierControls.invoke('text.setting', JSON.stringify({ key: 'textKern', value: false, target: 'default' }));
	await RapierControls.invoke('text.setting', JSON.stringify({ key: 'lineHeight', value: 1.6, target: 'default' }));
	await RapierControls.invoke('text.setting', JSON.stringify({ key: 'letterSpacing', value: 0.15, target: 'default' }));
	await RapierControls.invoke('text.setting', JSON.stringify({ key: 'wordSpacing', value: 0.25, target: 'default' }));
	await RapierControls.invoke('text.setting', JSON.stringify({ key: 'textEffect', value: 'garden', target: 'default' }));
	await RapierControls.invoke('text.setting', JSON.stringify({ key: 'effectFlower', value: '#e11d48', target: 'default' }));
	await RapierControls.invoke('text.setting', JSON.stringify({ key: 'effectStem', value: '#15803d', target: 'default' }));
	await RapierControls.invoke('text.setting', JSON.stringify({ key: 'textFont', value: 'letters:field', target: 'default' }));

	const vals = RapierControls.state().values;
	assert.equal(vals.textSize, 210);
	assert.equal(vals.textCase, 'small');
	assert.equal(vals.textKern, false);
	assert.equal(vals.textLeading, 1.6);
	assert.equal(vals.textTracking, 0.15);
	assert.equal(vals.textWordSpacing, 0.25);
	assert.equal(vals.textEffect, 'garden');
	assert.equal(vals.textEffectFlower, '#e11d48');
	assert.equal(vals.textEffectStem, '#15803d');
	assert.equal(broughtLetterSet, 'field');

	const uploaded = await RapierControls.invoke('text.uploadFont', JSON.stringify({
		name: 'CustomSerif.ttf',
		mime: 'font/ttf',
		base64: Buffer.from([0, 1, 0, 0, 0, 10]).toString('base64'),
		target: 'default',
	}));
	assert.equal(uploaded.ok, true);
	assert.equal(RapierControls.state().values.textFont, 'f0123456789abcdef01234567');
	const figChoices = JSON.parse(RapierControls.state().values.textFigureChoicesJson);
	assert.deepEqual(figChoices.map(c => c.id), ['', 'oldstyle', 'lining', 'tabular']);

	const layersSwift = readFileSync(join(nativeDir, 'WatercolorLayersAndTools.swift'), 'utf8');
	for (const id of [
		'8...240',
		'Small capitals',
		'wc-text-font-add',
		'wc-text-figures',
		'wc-text-kern',
		'wc-text-leading',
		'wc-text-tracking',
		'wc-text-word-spacing',
		'wc-text-effect',
		'wc-text-garden-flower',
		'wc-text-garden-stem',
	]) {
		assert.ok(layersSwift.includes(id), `WatercolorLayersAndTools.swift missing ${id}`);
	}
});

test('Effects (Beta) exposes Apply to scope, presets, Original compare, New grain/New swirl reseed, palettes, and section parameters', async () => {
	const { RapierControls, stateObj } = makeIosControlsHarness({
		RapierDrawCore: {
			COPIER_PRESETS: [{ id: 'zine', name: 'Zine' }, { id: 'crisp', name: 'Crisp' }],
			LIQUID_PRESETS: [{ id: 'prism', name: 'Prism' }],
			LIQUID_PALETTES: [{ id: 'amber', name: 'Amber' }, { id: 'cobalt', name: 'Cobalt' }],
			effectPreset: (type, id) => {
				if (type === 'liquid') return { type: 'liquid', preset: id || 'prism', palette: 'amber', strength: 0.7, swirl: 0.45, flow: 0.5, seed: 12 };
				return { type: 'copier', preset: id || 'zine', strength: 0.6, contrast: 0.65, grain: 0.4, seed: 5 };
			},
		},
	});

	await RapierControls.invoke('effect.type', 'liquid');
	await RapierControls.invoke('effect.apply');
	const detail1 = JSON.parse(RapierControls.state().values.effectDetailJson);
	assert.equal(detail1.type, 'liquid');
	assert.equal(detail1.active, true);
	assert.equal(detail1.reseedLabel, 'New swirl');
	assert.equal(detail1.palettes.length, 2);
	assert.ok(detail1.sliders.some(s => s.key === 'swirl'));

	await RapierControls.invoke('effect.scope', 'selection');
	assert.equal(JSON.parse(RapierControls.state().values.effectDetailJson).scope, 'selection');

	await RapierControls.invoke('effect.scope', 'canvas');
	await RapierControls.invoke('effect.param', JSON.stringify({ key: 'swirl', value: 0.88 }));
	assert.equal(stateObj.recipe.effect.swirl, 0.88);

	await RapierControls.invoke('effect.param', JSON.stringify({ key: 'palette', value: 'cobalt' }));
	assert.equal(stateObj.recipe.effect.palette, 'cobalt');

	const seed0 = stateObj.recipe.effect.seed;
	await RapierControls.invoke('effect.reseed');
	assert.notEqual(stateObj.recipe.effect.seed, seed0);

	await RapierControls.invoke('effect.original', true);
	assert.equal(JSON.parse(RapierControls.state().values.effectDetailJson).original, true);

	const layersSwift = readFileSync(join(nativeDir, 'WatercolorLayersAndTools.swift'), 'utf8');
	for (const id of [
		'wc-effect-scope',
		'wc-effect-preset-',
		'wc-effect-palette',
		'wc-effect-original',
		'wc-effect-param-',
		'wc-effect-reseed',
	]) {
		assert.ok(layersSwift.includes(id), `WatercolorLayersAndTools.swift missing ${id}`);
	}
});

test('Selection, Options, and iPad UIKeyCommand shortcuts fix Repeat shape state.repeat and expose Hide/Show hidden, Copy/Cut/Paste, vector Look/Fill/Dash/Border/Arrow, Align/Distribute/Combine, and Edit points', async () => {
	const edits = [];
	const shapes = [
		{ id: 's1', recognized: 'arrow', ink: '#336699', style: 'solid', brush: 'ink', geom: { x1: 10, y1: 10, x2: 90, y2: 60 } },
		{ id: 's2', recognized: 'rect', ink: '#336699', style: 'solid', brush: 'ink', geom: { cx: 100, cy: 100, w: 60, h: 40 } },
		{ id: 's3', recognized: 'star', ink: '#993333', style: 'outline', brush: 'ink', hidden: true, geom: { cx: 200, cy: 120, r: 40, inner: 0.45 } },
	];
	let selIds = ['s1'];
	const { RapierControls, stateObj } = makeIosControlsHarness({
		_rapierDrawSelection: () => selIds,
		_rapierDrawSetSelection: next => { selIds = [...next]; stateObj.selection = selIds; },
		_rapierDrawEditSelection: async op => {
			edits.push(op);
			if (op.type === 'hide') {
				for (const s of shapes) if (selIds.includes(s.id)) s.hidden = true;
			} else if (op.type === 'showAll') {
				for (const s of shapes) delete s.hidden;
			} else if (op.type === 'delete') {
				for (let i = shapes.length - 1; i >= 0; i--) if (selIds.includes(shapes[i].id)) shapes.splice(i, 1);
				selIds = [];
			}
		},
	}, {
		recipe: { paper: 'white', crop: true, canvas: { w: 800, h: 600 }, shapes },
		selection: selIds,
	});

	await RapierControls.invoke('draw.option', JSON.stringify({ key: 'repeat', value: true }));
	assert.equal(stateObj.repeat, true);
	assert.equal(RapierControls.state().values.optRepeat, true);

	assert.equal(RapierControls.state().values.hasHiddenShapes, true);
	await RapierControls.invoke('selection.arrange', 'showAll');
	assert.equal(RapierControls.state().values.hasHiddenShapes, false);

	await RapierControls.invoke('selection.property', JSON.stringify({ key: 'route', value: 'elbow' }));
	assert.equal(shapes[0].route, 'elbow');
	await RapierControls.invoke('selection.property', JSON.stringify({ key: 'dash', value: 'dashed' }));
	assert.equal(shapes[0].dash, 'dashed');
	await RapierControls.invoke('selection.property', JSON.stringify({ key: 'border', value: '#112233' }));
	assert.equal(shapes[0].border, '#112233');

	await RapierControls.invoke('selection.sameInk', '#228844');
	assert.equal(shapes[0].ink, '#228844');
	assert.equal(shapes[1].ink, '#228844');
	assert.equal(shapes[2].ink, '#993333');

	await RapierControls.invoke('selection.pathEdit', 'start');
	assert.equal(RapierControls.state().values.pathEditActive, true);
	await RapierControls.invoke('selection.pathEdit', 'done');
	assert.equal(RapierControls.state().values.pathEditActive, false);

	await RapierControls.invoke('selection.clipboard', 'copy');
	assert.equal(RapierControls.state().values.canPasteSelection, true);
	const pasted = await RapierControls.invoke('selection.clipboard', 'paste');
	assert.equal(pasted.ok, true);
	assert.equal(shapes.length, 4);

	selIds = ['s1', 's2', 's3'];
	await RapierControls.invoke('selection.align', 'center');
	await RapierControls.invoke('selection.distribute', 'x');
	await RapierControls.invoke('selection.combine', 'union');
	assert.ok(edits.some(e => e.type === 'align' && e.alignment === 'center'));
	assert.ok(edits.some(e => e.type === 'distribute' && e.axis === 'x'));
	assert.ok(edits.some(e => e.type === 'combine' && e.mode === 'union'));

	const chromeSwift = readFileSync(join(nativeDir, 'WatercolorDrawChrome.swift'), 'utf8');
	const vcSwift = readFileSync(join(appDir, 'WatercolorViewController.swift'), 'utf8');
	for (const id of [
		'wc-selection-look',
		'wc-selection-fill-style',
		'wc-selection-dash',
		'wc-selection-border-color',
		'wc-selection-arrow-route',
		'wc-selection-edit-points',
		'wc-selection-align-',
		'wc-selection-distribute-x',
		'wc-selection-combine-',
	]) {
		assert.ok(chromeSwift.includes(id), `WatercolorDrawChrome.swift missing ${id}`);
	}
	for (const sel of ['keySelectAll', 'keyDuplicateSelection', 'keyCopySelection', 'keyCutSelection', 'keyPasteSelection', 'keyGroupSelection', 'keyUngroupSelection', 'keyDeleteSelection']) {
		assert.ok(vcSwift.includes(sel), `WatercolorViewController.swift missing ${sel}`);
	}
});
