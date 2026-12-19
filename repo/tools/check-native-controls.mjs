#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {nativeProduct} from '../family/products.mjs';
import {proStateSource} from '../family/pro-state.mjs';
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
const {WATERCOLOR_FREE, watercolorFreeColors, watercolorFreeBrushes} = watercolorOrder;
import {WATER_PIGMENT_DATA} from '../draw/water-pigments.mjs';
import * as waterData from '../draw/water-data.mjs';
const proScope = vm.createContext({});
vm.runInContext(proStateSource(), proScope);
const RapierPro = proScope.RapierPro;
const storeWatercolor = nativeProduct('windows', 'watercolor');

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

function fail(message) {
	throw new Error('check-native-controls: ' + message);
}

function collectStrings(value, out = []) {
	if (typeof value === 'string') {
		if (!value.startsWith('data:image/')) out.push(value);
		return out;
	}
	if (Array.isArray(value)) {
		for (const item of value) collectStrings(item, out);
		return out;
	}
	if (value && typeof value === 'object') {
		for (const item of Object.values(value)) collectStrings(item, out);
	}
	return out;
}

function checkFrozen(value, path = 'root') {
	if (!value || typeof value !== 'object') return;
	if (!Object.isFrozen(value)) fail(path + ' is not Object.freeze-protected');
	for (const [key, child] of Object.entries(value)) {
		checkFrozen(child, path + '.' + key);
	}
}

export async function verifyNativeControls() {
	const registry = WATERCOLOR_CONTROLS;
	if (registry.version !== 1 || registry.app !== 'watercolor') {
		fail('registry must declare version: 1 and app: watercolor');
	}
	checkFrozen(registry);

	const roundTrip = JSON.parse(JSON.stringify(registry));
	if (JSON.stringify(roundTrip) !== JSON.stringify(registry)) {
		fail('registry is not losslessly JSON-serializable');
	}

	for (const text of collectStrings(registry)) {
		if (text.includes(';')) fail('semicolon found in registry string: ' + text);
		if (/\b(?:Colour|Grey)\b/.test(text)) fail('British spelling found in registry string: ' + text);
	}

	const drawSource = readFileSync(join(repoRoot, 'draw', 'draw.js'), 'utf8');
	const waterToolSource = readFileSync(join(repoRoot, 'draw', 'water-tool.js'), 'utf8');

	const waterStripMatch = /\bwater:\s*\[([^\]]+)\]/.exec(drawSource);
	if (!waterStripMatch) fail('could not locate RAPIER_DRAW_TOOL_SETTINGS.water in draw/draw.js');
	const stripSettings = Array.from(waterStripMatch[1].matchAll(/'([^']+)'/g), m => m[1]);
	if (!stripSettings.length) fail('RAPIER_DRAW_TOOL_SETTINGS.water was empty');

	for (const settingAct of stripSettings) {
		const entry = registry.controls.find(ctrl => ctrl.stripAct === settingAct);
		if (!entry) fail('Draw Watercolor strip control "' + settingAct + '" has no registry entry');
	}

	const toolbarTupleMatches = Array.from(waterToolSource.matchAll(/\['(water[A-Za-z]+)','([^']+)'/g), m => m[1]);
	for (const toolbarAct of toolbarTupleMatches) {
		if (!registry.controls.some(ctrl => ctrl.stripAct === toolbarAct)) {
			fail('water-tool.js toolbar control "' + toolbarAct + '" has no registry entry');
		}
	}

	const requiredIds = [
		'pigment', 'brush', 'paper', 'strength', 'tool',
		'size', 'water', 'load', 'flow', 'bleed', 'edge', 'granulation', 'dry', 'angle',
		'firm', 'follow', 'sample', 'set',
		'undo', 'redo', 'clear',
		'new', 'open', 'save', 'share', 'timelapse',
		'pro.buy', 'pro.restore',
	];
	const controlById = new Map(registry.controls.map(ctrl => [ctrl.id, ctrl]));
	for (const id of requiredIds) {
		if (!controlById.has(id)) fail('missing required control "' + id + '"');
	}
	for (const ctrl of registry.controls) {
		if (!ctrl.symbol || typeof ctrl.symbol !== 'string') fail('control "' + ctrl.id + '" is missing an SF Symbol');
		if (!ctrl.drawIcon || typeof ctrl.drawIcon !== 'string') fail('control "' + ctrl.id + '" is missing a Draw icon key');
	}

	const expectedFreeColors = watercolorFreeColors(WATER_PIGMENT_DATA, 'watercolor');
	const expectedFreeBrushes = watercolorFreeBrushes(waterData.WATER_BRUSHES, 'watercolor');
	if (expectedFreeColors.size !== WATERCOLOR_FREE.watercolor.colors) {
		fail('expectedFreeColors size mismatch');
	}
	if (expectedFreeBrushes.size !== WATERCOLOR_FREE.watercolor.brushes) {
		fail('expectedFreeBrushes size mismatch');
	}
	const actualFreeColors = registry.options.pigments.filter(opt => opt.free).map(opt => opt.id);
	const actualFreeBrushes = registry.options.brushes.filter(opt => opt.free).map(opt => opt.id);
	if (JSON.stringify(actualFreeColors) !== JSON.stringify([...expectedFreeColors])) {
		fail('free colors in registry disagree with watercolorFreeColors');
	}
	if (JSON.stringify(actualFreeBrushes) !== JSON.stringify([...expectedFreeBrushes])) {
		fail('free brushes in registry disagree with watercolorFreeBrushes');
	}

	const calls = [];
	let proUnlocked = false;
	let activeDrawTool = 'water';
	const stateObj = {
		open: true,
		finishing: false,
		resize: null,
		session: 1,
		undoStack: [{id: 'step-1'}],
		redoStack: [{id: 'step-2'}],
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

	const sandbox = {
		console,
		setTimeout,
		clearTimeout,
		structuredClone,
		RapierWatercolorControls: {
			WATERCOLOR_CONTROLS,
			buildWatercolorControls,
			watercolorControls,
			waterBrushPreview,
			controlRegistryHash,
			WATER_PIGMENT_SOURCE,
			RAPIER_WATERCOLOR_LOCKED_ACTS,
		},
		RapierWatercolorOrder: {...watercolorOrder},
		RapierDrawWater: waterData,
		RAPIER_DRAW_ICONS: new Proxy({}, {get: (_, k) => `<svg data-icon="${String(k)}"></svg>`}),
		RapierPro,
		RapierPlatform: {
			environment: {id: 'windows', app: 'watercolor', store: true, native: true, chrome: 'native'},
			pro: {
				supported: true,
				state: () => ({app: storeWatercolor.app, product: storeWatercolor.product, revision: 1, state: proUnlocked ? 'unlocked' : 'locked',
					ownership: proUnlocked ? 'owned' : 'absent', message: ''}),
			},
			water: {
				get available() { return proUnlocked; },
				authorize: async () => ({authorized: proUnlocked}),
				shareVideo: async () => true,
			},
			host: {
				publishControlsDescribe: () => {},
				publishControlsState: () => {},
			},
		},
		_rapierDrawState: stateObj,
		_rapierWaterEngine: () => waterData,
		_rapierWaterState: () => stateObj.waterSettings,
		_rapierWaterOwn: () => stateObj.waterBrushes,
		_rapierWatercolorApp: () => true,
		_rapierWatercolorDemo: () => !proUnlocked,
		_rapierWatercolorUnsaved: () => false,
		_rapierWatercolorKeepsUnsaved: () => false,
		_rapierDrawTool: () => 'water',
		_rapierDrawCanvasBlank: () => false,
		_rapierWaterSet: (key, val) => {
			calls.push(['_rapierWaterSet', key, val]);
			stateObj.waterSettings[key] = val;
		},
		_rapierWaterProChoose: async (key, val) => {
			calls.push(['_rapierWaterProChoose', key, val]);
			stateObj.waterSettings[key] = val;
			return true;
		},
		_rapierWaterStrength: id => {
			calls.push(['_rapierWaterStrength', id]);
			const stop = waterData.WATER_STRENGTHS.find(s => s.id === id);
			if (stop) { stateObj.waterSettings.load = stop.load; stateObj.waterSettings.water = stop.water; }
		},
		_rapierDrawSetSetting: (which, val) => {
			calls.push(['_rapierDrawSetSetting', which, val]);
			if (which === 'nib') stateObj.waterSettings.size = val;
		},
		_rapierWaterUpdate: () => { calls.push(['_rapierWaterUpdate']); },
		_rapierDrawCloseSettingPanels: () => {},
		_rapierPaintRequestSetLayer: async () => { calls.push(['_rapierPaintRequestSetLayer']); },
		_rapierDrawUndo: async redo => { calls.push(['_rapierDrawUndo', redo]); return true; },
		_rapierDrawRequestClear: async () => { calls.push(['_rapierDrawRequestClear']); },
		_rapierWatercolorNew: async () => { calls.push(['_rapierWatercolorNew']); return true; },
		_rapierWatercolorOpen: async () => { calls.push(['_rapierWatercolorOpen']); return true; },
		_rapierWatercolorSave: async () => { calls.push(['_rapierWatercolorSave']); return true; },
		_rapierWatercolorShare: async fmt => { calls.push(['_rapierWatercolorShare', fmt]); return true; },
		_rapierWaterProVideo: async () => { calls.push(['_rapierWaterProVideo']); },
		RapierDrawWaterVideo: {
			waterVideoFrame: async framing => ({framing, width: 1080, height: framing === 'portrait' ? 1920 : 1080}),
			exportDrawingVideo: async spec => { calls.push(['exportDrawingVideo', spec.framing, spec.duration]); return {blob: {size: 1}}; },
		},
		_rapierWaterProSettle: async () => ({}),
		_rapierWaterProScene: (recipe, frame) => ({recipe, frame}),
		_rapierDrawTool: () => activeDrawTool,
		_rapierDrawSetTool: async next => { calls.push(['_rapierDrawSetTool', next]); activeDrawTool = next; },
		_rapierWatercolorBuy: async restore => {
			calls.push(['_rapierWatercolorBuy', restore]);
			proUnlocked = true;
			return true;
		},
	};
	sandbox.globalThis = sandbox;
	sandbox.window = sandbox;

	const controlsJs = readFileSync(join(repoRoot, 'draw', 'controls.js'), 'utf8');
	vm.runInNewContext(controlsJs, sandbox, {filename: 'draw/controls.js'});

	const liveLocked = sandbox.RapierControls.describe();
	const lockedPigments = liveLocked.options.pigments.filter(p => !p.specialty);
	if (lockedPigments.filter(p => !p.locked).length !== WATERCOLOR_FREE.watercolor.colors) {
		fail('RapierControls.describe() free color count disagrees with WATERCOLOR_FREE');
	}
	if (liveLocked.options.brushes.filter(b => !b.locked).length !== WATERCOLOR_FREE.watercolor.brushes) {
		fail('RapierControls.describe() free brush count disagrees with WATERCOLOR_FREE');
	}

	const buyRes = await sandbox.RapierControls.invoke('pro.buy');
	if (!buyRes.ok) fail('pro.buy did not succeed');

	const sampleInput = ctrl => {
		if (ctrl.kind === 'choice') {
			const list = sandbox.RapierControls.describe().options[ctrl.options];
			return list[list.length - 1].id;
		}
		if (ctrl.kind === 'range') return ctrl.max > 1 ? Math.min(ctrl.max, 64) : 0.35;
		if (ctrl.kind === 'toggle') return !ctrl.default;
		return undefined;
	};

	for (const ctrl of registry.controls) {
		if (ctrl.id === 'well') {
			const filled = await sandbox.RapierControls.invoke('well', 'add:0');
			if (!filled.ok) fail('control "well" could not fill a well: ' + JSON.stringify(filled));
			if (String(sandbox.RapierControls.state().values.wells).split(',').length !== 6)
				fail('control "well" state does not list six wells');
		}
		const beforeCount = calls.length;
		const result = await sandbox.RapierControls.invoke(ctrl.id, ctrl.id === 'well' ? 'load:0' : sampleInput(ctrl));
		if (!result.ok) {
			fail('control "' + ctrl.id + '" failed to reach handler: ' + JSON.stringify(result));
		}
		if (calls.length === beforeCount) {
			fail('control "' + ctrl.id + '" did not invoke any underlying Draw/Water handler');
		}
	}

	return {
		controls: registry.controls.length,
		pigments: registry.options.pigments.length,
		brushes: registry.options.brushes.length,
		papers: registry.options.papers.length,
	};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const summary = await verifyNativeControls();
	console.log('check-native-controls: ok (' + JSON.stringify(summary) + ')');
}
