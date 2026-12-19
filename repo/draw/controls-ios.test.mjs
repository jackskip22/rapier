// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

import * as RapierLedger from '../kit/rapier-ledger.mjs';
import {PAPER_KINDS, PRO_PAPER_KINDS, paperKindById} from './paper-field.mjs';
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
import {toLinear, waterMixes} from './water-color.mjs';
import {WATER_PIGMENT_DATA} from './water-pigments.mjs';
const waterPigmentColour = pigment => {
	if (typeof pigment === 'string') return waterPigmentById(pigment)?.colour || '#1f4e8c';
	const lin = toLinear(pigment);
	const srgb = c => Math.max(0, Math.min(255, Math.round((c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055) * 255)));
	return '#' + [lin[0], lin[1], lin[2]].map(v => srgb(v).toString(16).padStart(2, '0')).join('');
};
import {WATER_SPECIALTY_PIGMENTS, isWaterSpecialtyPigment} from './water-specialty.mjs';
import * as watercolorOrder from './watercolor-order.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function makeMockRegistryModule() {
	return {
		WATER_PIGMENT_SOURCE: WATER_PIGMENT_DATA,
		WATER_BRUSH_SOURCE: WATER_BRUSHES,
		waterBrushPreview: () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
		controlRegistryHash: live => 'wc1-' + JSON.stringify([live.controls.map(c => [c.id, c.enabled, c.locked]), Object.keys(live.options).map(k => live.options[k].length)]).length,
		WATERCOLOR_CONTROLS: {
			controls: [
				{id: 'pigment', default: 'ultramarine'},
				{id: 'brush', default: 'water/round'},
				{id: 'paper', default: 'cold-press'},
				{id: 'tool', default: 'brush'},
				{id: 'size', default: 50},
				{id: 'water', default: 0.6},
				{id: 'load', default: 0.5},
				{id: 'flow', default: 0.45},
				{id: 'bleed', default: 0.5},
				{id: 'edge', default: 0.5},
				{id: 'granulation', default: 0.45},
				{id: 'dry', default: 0.4},
				{id: 'angle', default: 45},
			],
		},
		buildWatercolorControls(opts = {}) {
			const includeSpecialty = opts.includeSpecialty === true;
			const freeTier = opts.freeTier || 'watercolor';
			const freeColors = watercolorOrder.watercolorFreeColors(WATER_PIGMENTS, freeTier);
			const freeBrushes = watercolorOrder.watercolorFreeBrushes(WATER_BRUSHES, freeTier);
			const orderedPigments = watercolorOrder.watercolorOrdered(opts.pigments || WATER_PIGMENTS);
			const orderedBrushes = watercolorOrder.watercolorBrushesOrdered(opts.brushes || WATER_BRUSHES);
			const papers = [...(opts.papers || PAPER_KINDS), ...(includeSpecialty ? (opts.proPapers || PRO_PAPER_KINDS) : [])];
			const tools = (opts.tools || WATER_TOOLS)
				.filter(t => t.id !== 'dry' && (includeSpecialty || t.id !== 'trace'));
			return {
				version: 1,
				app: 'watercolor',
				freeCounts: {...watercolorOrder.WATERCOLOR_FREE[freeTier]},
				groups: [
					{id: 'paint', label: 'Paint', symbol: 'paintbrush.pointed'},
					{id: 'history', label: 'History', symbol: 'arrow.uturn.backward'},
					{id: 'file', label: 'File', symbol: 'doc'},
					{id: 'pro', label: 'Pro', symbol: 'sparkles'},
				],
				controls: [
					{id: 'pigment', kind: 'choice', group: 'paint', label: 'Color', options: 'pigments', default: 'ultramarine'},
					{id: 'brush', kind: 'choice', group: 'paint', label: 'Brush', options: 'brushes', default: 'water/round'},
					{id: 'paper', kind: 'choice', group: 'paint', label: 'Paper', options: 'papers', default: 'cold-press', proRequired: true},
					{id: 'strength', kind: 'choice', group: 'paint', label: 'Strength', options: 'strengths', default: 'milk'},
					{id: 'tool', kind: 'choice', group: 'paint', label: 'Tool', options: 'tools', default: 'brush', lockedAct: 'waterTools', proRequired: true},
					{id: 'size', kind: 'range', group: 'paint', label: 'Size', min: 0, max: 100, step: 1, default: 50},
					{id: 'water', kind: 'range', group: 'paint', label: 'Water', min: 0, max: 1, step: 0.01, default: 0.6},
					{id: 'load', kind: 'range', group: 'paint', label: 'Load', min: 0, max: 1, step: 0.01, default: 0.5},
					{id: 'flow', kind: 'range', group: 'paint', label: 'Flow', min: 0, max: 1, step: 0.01, default: 0.45},
					{id: 'bleed', kind: 'range', group: 'paint', label: 'Bleed', min: 0, max: 1, step: 0.01, default: 0.5},
					{id: 'edge', kind: 'range', group: 'paint', label: 'Edge', min: 0, max: 1, step: 0.01, default: 0.5},
					{id: 'granulation', kind: 'range', group: 'paint', label: 'Granulation', min: 0, max: 1, step: 0.01, default: 0.45},
					{id: 'dry', kind: 'range', group: 'paint', label: 'Dry', min: 0, max: 1, step: 0.01, default: 0.4},
					{id: 'angle', kind: 'range', group: 'paint', label: 'Brush angle', min: 0, max: 179, step: 1, unit: 'deg', default: 45},
					{id: 'firm', kind: 'toggle', group: 'paint', label: 'Firm', default: true},
					{id: 'follow', kind: 'toggle', group: 'paint', label: 'Follow the stroke', default: false},
					{id: 'sample', kind: 'toggle', group: 'paint', label: 'Pick color', default: false, proRequired: true},
					{id: 'well', kind: 'action', group: 'paint', label: 'Mixing well'},
					{id: 'set', kind: 'action', group: 'paint', label: 'Set'},
					{id: 'undo', kind: 'action', group: 'history', label: 'Undo'},
					{id: 'redo', kind: 'action', group: 'history', label: 'Redo', proRequired: true},
					{id: 'clear', kind: 'action', group: 'history', label: 'Clear'},
					{id: 'save', kind: 'action', group: 'file', label: 'Save', proRequired: true},
					{id: 'share', kind: 'action', group: 'file', label: 'Share', proRequired: true},
					{id: 'timelapse', kind: 'action', group: 'file', label: 'Time-lapse', proRequired: true},
					{id: 'new', kind: 'action', group: 'file', label: 'New', proRequired: true},
					{id: 'open', kind: 'action', group: 'file', label: 'Open', proRequired: true},
					{id: 'pro.buy', kind: 'action', group: 'pro', label: 'Buy'},
					{id: 'pro.restore', kind: 'action', group: 'pro', label: 'Restore'},
				],
				options: {
					pigments: [
						...orderedPigments.map(p => ({id: p.id, label: p.name, swatch: {srgb: p.colour}, specialty: false, free: freeColors.has(p.id)})),
						...(includeSpecialty ? WATER_SPECIALTY_PIGMENTS.map(p => ({id: p.id, label: p.name, swatch: {srgb: p.colour}, specialty: true, free: false})) : []),
					],
					brushes: [
						...orderedBrushes.map(b => ({id: b.id, label: b.name, free: freeBrushes.has(b.id), custom: false})),
						...(opts.customBrushes || []).map(b => ({id: b.id, label: b.name, preview: b.preview, free: false, custom: true})),
					],
					papers: papers.map((p, idx) => ({id: p.id, label: p.name, specialty: !!p.pro, free: idx === 0})),
					strengths: WATER_STRENGTHS.map(s => ({id: s.id, label: s.name, load: s.load, water: s.water})),
					tools: tools.map(t => ({id: t.id, label: t.name, specialty: t.id === 'trace', free: t.id === 'brush'})),
				},
			};
		},
	};
}

function makeSandbox({platformId = 'ios', nativeChrome = true} = {}) {
	const storage = new Map();
	const sharedArtifacts = [];
	const exportedArtifacts = [];
	const dryActions = [];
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

	const context = {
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
		crypto: {
			randomUUID: (() => {
				let seq = 1;
				return () => `uuid-${seq++}`;
			})(),
		},
		localStorage: {
			getItem: k => storage.has(k) ? storage.get(k) : null,
			setItem: (k, v) => storage.set(k, String(v)),
		},
		document: {
			activeElement: null,
			createElement: () => ({style: {}, click() {}, append() {}, setAttribute() {}}),
		},
		RAPIER_DRAW_ICON_WRAP: svg => `<svg>${svg}</svg>`,
		RAPIER_DRAW_ICONS: new Proxy({}, {get: (_, k) => `<svg data-icon="${String(k)}"></svg>`}),
		RAPIER_PAINT_ICON_WATER: '<svg></svg>',
		RAPIER_PAINT_ICON_GAUGE_FIRM: '<svg></svg>',
		RAPIER_PAINT_ICON_GAUGE_LIGHT: '<svg></svg>',
		RAPIER_PAINT_GRAIN: 1,
		RapierWatercolorOrder: watercolorOrder,
		RapierDrawWater: engine,
		RapierWatercolorControls: makeMockRegistryModule(),
		RapierDrawWaterPaths: {
			waterTextPaths: (text, opts) => ({paths: [[[0, 0], [opts.size, 0]]], text}),
		},
		_rapierDrawClamp: (v, a, b) => Math.max(a, Math.min(b, v)),
		_rapierDrawEscapeAttr: s => String(s),
		_rapierDrawNativeChrome: () => nativeChrome,
		_rapierWatercolorApp: () => true,
		_rapierWatercolorDemo: () => false,
		_rapierDrawTool: () => context._activeDrawTool,
		_rapierDrawSetTool: async next => { context._activeDrawTool = next; },
		_rapierDrawSelection: () => context._selection,
		_rapierDrawEditSelection: () => { context._selection = []; },
		_rapierDrawCommand: async fn => { fn(); },
		_rapierBgCommit: next => { context._rapierDrawState.recipe.background = next; },
		_rapierDrawSetAdaptive: async on => {
			context._rapierDrawState.recipe.frame = on ? undefined : {x: 0, y: 0, w: 400, h: 300};
		},
		_rapierDrawResizeStart: () => {
			context._rapierDrawState.resize = {preset: 'free', frame: {x: 0, y: 0, w: 400, h: 300}};
		},
		_rapierDrawResizePreset: preset => {
			if (context._rapierDrawState.resize) context._rapierDrawState.resize.preset = preset;
		},
		_rapierDrawResizeDone: async cancel => {
			if (!cancel && context._rapierDrawState.resize) {
				context._rapierDrawState.recipe.frame = {...context._rapierDrawState.resize.frame};
			}
			context._rapierDrawState.resize = null;
		},
		_rapierDrawZoomAt: (_x, _y, factor) => {
			context._rapierDrawState.view.k = Math.max(0.2, Math.min(8, context._rapierDrawState.view.k * factor));
		},
		_rapierDrawViewBaseReset: () => {
			context._rapierDrawState.view.k = 1;
		},
		_rapierPaintDigest: s => 'digest' + s.length,
		_rapierWaterRunAction: async action => {
			dryActions.push(action);
			return true;
		},
		_rapierWatercolorSaveAs: async () => {
			exportedArtifacts.push({kind: 'saveAs', name: 'Painting.svg'});
			return true;
		},
		_rapierWatercolorExport: async format => {
			exportedArtifacts.push({kind: 'export', format});
			return true;
		},
		_rapierWatercolorShare: async format => {
			sharedArtifacts.push({kind: 'share', format});
			return true;
		},
		showToast: () => {},
		_activeDrawTool: 'water',
		_selection: ['shape-1'],
		_rapierDrawState: {
			open: true,
			finishing: false,
			session: 1,
			view: {x: 0, y: 0, k: 1},
			svgRoot: {getBoundingClientRect: () => ({left: 0, top: 0, width: 800, height: 600})},
			recipe: {canvas: {w: 800, h: 600}, shapes: []},
			undoStack: [],
			redoStack: [],
		},
		RapierPlatform: Object.freeze({
			environment: Object.freeze({
				id: platformId,
				app: 'watercolor',
				native: platformId === 'ios',
				chrome: nativeChrome ? 'native' : 'page',
			}),
			host: Object.freeze({
				share: async (blob, filename, mime) => {
					sharedArtifacts.push({blob, filename, mime});
					return true;
				},
				print: async ({name}) => {
					exportedArtifacts.push({kind: 'print', name});
					return {started: true};
				},
			}),
			files: Object.freeze({
				prepareExportArtifact: async name => async blob => {
					exportedArtifacts.push({kind: 'artifact', name, size: blob.size});
					return {accepted: true};
				},
			}),
			water: Object.freeze({
				available: false,
				authorize: null,
				readPalettes: null,
				writePalettes: null,
				shareVideo: null,
			}),
		}),
	};
	context.RapierLedger = RapierLedger;
	context.globalThis = context;
	context.window = context;

	vm.createContext(context);
	for (const file of ['water-tool.js', 'water-pro.js', 'controls.js']) {
		const code = readFileSync(join(here, file), 'utf8');
		vm.runInContext(code, context, {filename: file});
	}
	context._rapierWaterRunAction = async action => {
		dryActions.push(action);
		return true;
	};
	return {context, sharedArtifacts, exportedArtifacts, dryActions};
}

test('iOS registry keeps settled 12 colors and 6 brushes while unlocking all 14 papers, 7 tools, and time-lapse', async () => {
	const {context} = makeSandbox({platformId: 'ios', nativeChrome: true});
	const desc = context.RapierControls.describe();

	assert.equal(desc.groups.some(g => g.id === 'pro'), false);
	assert.equal(desc.controls.some(c => c.group === 'pro'), false);

	assert.deepEqual(desc.freeCounts, {colors: 12, brushes: 6});
	const standardPigments = desc.options.pigments.filter(p => !p.specialty);
	const specialtyPigments = desc.options.pigments.filter(p => p.specialty);
	assert.equal(standardPigments.length, 18);
	assert.equal(specialtyPigments.length, WATER_SPECIALTY_PIGMENTS.length);
	assert.equal(desc.options.pigments.filter(p => p.free).length, 12);
	assert.equal(desc.options.pigments.filter(p => !p.locked).length, 12);
	assert.equal(standardPigments.filter(p => p.locked).length, 6);
	assert.equal(specialtyPigments.every(p => p.locked && !p.free), true);

	assert.equal(desc.options.brushes.length, 14);
	assert.equal(desc.options.brushes.filter(b => b.free).length, 6);
	assert.equal(desc.options.brushes.filter(b => !b.locked).length, 6);
	assert.equal(desc.options.brushes.filter(b => b.locked).length, 8);

	const lockedBrush = desc.options.brushes.find(b => b.locked);
	const brushRes = await context.RapierControls.invoke('brush', lockedBrush.id);
	assert.equal(brushRes.ok, false);
	assert.equal(brushRes.reason, 'locked');

	assert.equal(desc.options.papers.length, 14);
	assert.equal(desc.options.papers.every(p => !p.locked), true);
	for (const paperId of ['plate-hot-press', 'rough-rag', 'toned-grey', 'handmade-rag']) {
		const res = await context.RapierControls.invoke('paper', paperId);
		assert.equal(res.ok, true);
		assert.equal(res.value, paperId);
	}

	assert.equal(desc.options.tools.map(t => t.id).join(','), 'brush,water,lift,pen,fill,trace,text');
	assert.equal(desc.options.tools.every(t => !t.locked), true);
	const traceRes = await context.RapierControls.invoke('tool', 'trace');
	assert.equal(traceRes.ok, true);
	assert.equal(traceRes.value, 'trace');

	const timelapseCtrl = desc.controls.find(c => c.id === 'timelapse');
	assert.equal(timelapseCtrl.enabled, true);
	assert.equal(timelapseCtrl.locked, false);

	const {context: webCtx} = makeSandbox({platformId: 'web', nativeChrome: false});
	assert.equal(webCtx._rapierWaterProAvailable(), false);
	assert.equal(webCtx._rapierWaterProOffered(), false);
	assert.equal(webCtx.RapierControls.describe().options.papers.length, PAPER_KINDS.length);
});

test('Native chrome preserves wash physics sliders and sets follow=false when angle is turned', async () => {
	const {context: iosCtx} = makeSandbox({platformId: 'ios', nativeChrome: true});
	await iosCtx.RapierControls.invoke('follow', true);
	assert.equal(iosCtx.RapierControls.state().values.follow, true);

	const angleRes = await iosCtx.RapierControls.invoke('angle', 135);
	assert.equal(angleRes.ok, true);
	assert.equal(iosCtx.RapierControls.state().values.angle, 135);
	assert.equal(iosCtx.RapierControls.state().values.follow, false);

	await iosCtx.RapierControls.invoke('flow', 0.82);
	await iosCtx.RapierControls.invoke('granulation', 0.91);
	const iosSettings = iosCtx._rapierWaterInteractiveSettings();
	assert.equal(iosSettings.flow, 0.82);
	assert.equal(iosSettings.granulation, 0.91);

	const {context: webCtx} = makeSandbox({platformId: 'web', nativeChrome: false});
	await webCtx.RapierControls.invoke('flow', 0.82);
	const webSettings = webCtx._rapierWaterInteractiveSettings();
	assert.equal(webSettings.flow, WATER_CONTROLS.flow.default);
});

test('Brush text, dry wash, values, mix, find mix, palettes, custom brushes, canvas, resize, zoom, and exports work', async () => {
	const {context, exportedArtifacts, sharedArtifacts, dryActions} = makeSandbox({platformId: 'ios', nativeChrome: true});
	const Controls = context.RapierControls;

	const textRes = await Controls.invoke('brushText', JSON.stringify({text: 'Harbor', size: 64}));
	assert.equal(textRes.ok, true);
	assert.equal(Controls.state().values.tool, 'text');
	assert.equal(Controls.state().values.brushText, 'Harbor');
	assert.equal(Controls.state().values.brushTextSize, 64);

	const dryRes = await Controls.invoke('dryWash');
	assert.equal(dryRes.ok, true);
	assert.equal(dryActions.length, 1);
	assert.equal(dryActions[0].kind, 'dry');

	await Controls.invoke('values', true);
	assert.equal(Controls.state().values.values, true);
	await Controls.invoke('mix', true);
	assert.equal(Controls.state().values.mix, true);

	const findRes = await Controls.invoke('findMix.hex', '#2E6F4E');
	assert.equal(findRes.ok, true);
	assert.equal(Controls.state().values.findMixHex, '#2E6F4E');
	const mixOptions = JSON.parse(Controls.state().values.findMixOptions);
	assert.ok(mixOptions.length >= 1);
	const useRes = await Controls.invoke('findMix.use', 0);
	assert.equal(useRes.ok, true);
	assert.equal(Controls.state().values.findMixHex, '');

	const palNew = await Controls.invoke('palette.new', 'Coastal Wash');
	assert.equal(palNew.ok, true);
	const palKeep = await Controls.invoke('palette.keep', 'Sea Mist');
	assert.equal(palKeep.ok, true);
	const palettes = JSON.parse(Controls.state().values.palettesJson);
	assert.equal(palettes.length, 1);
	assert.equal(palettes[0].name, 'Coastal Wash');
	assert.equal(palettes[0].entries.length, 2);

	const saveBrushRes = await Controls.invoke('brush.save');
	assert.equal(saveBrushRes.ok, true);
	assert.equal(exportedArtifacts[0].name, 'round.water.json');

	const tipDefinition = waterBrushDefinition('water/own-test', {
		tip: {width: 8, height: 8, mask: Array(64).fill(220)},
	});
	const addBrushRes = await Controls.invoke('brush.add', JSON.stringify({
		name: 'Bristle Spot',
		mime: 'application/json',
		text: JSON.stringify({name: 'Bristle Spot', definition: tipDefinition}),
	}));
	assert.equal(addBrushRes.ok, true);
	assert.equal(Controls.state().values.customBrush, true);
	assert.equal(Controls.describe().options.brushes.some(b => b.custom && b.label === 'Bristle Spot'), true);
	const remBrushRes = await Controls.invoke('brush.remove');
	assert.equal(remBrushRes.ok, true);
	assert.equal(Controls.state().values.customBrush, false);

	await Controls.invoke('canvas.paper', 'black');
	assert.equal(Controls.state().values.canvasDark, true);
	await Controls.invoke('background.kind', 'none');
	assert.equal(Controls.state().values.backgroundKind, 'none');
	await Controls.invoke('background.strength', 0.65);
	assert.equal(Controls.state().values.backgroundKind, 'paper');
	assert.equal(Controls.state().values.backgroundStrength, 0.65);
	await Controls.invoke('canvas.adaptive', false);
	assert.equal(Controls.state().values.adaptive, false);
	await Controls.invoke('canvas.resize', 'preset:16:9');
	assert.equal(Controls.state().values.resizing, true);
	assert.equal(Controls.state().values.resizePreset, '16:9');
	await Controls.invoke('canvas.resize', 'done');
	assert.equal(Controls.state().values.resizing, false);

	await Controls.invoke('zoom', 'in');
	assert.equal(Controls.state().values.zoomPercent, 125);
	await Controls.invoke('zoom', 'fit');
	assert.equal(Controls.state().values.zoomPercent, 100);

	assert.equal((await Controls.invoke('saveAs')).ok, true);
	for (const fmt of ['png', 'jxl', 'ora']) {
		assert.equal((await Controls.invoke('export', fmt)).ok, true);
	}
	for (const fmt of ['png', 'jxl', 'svg']) {
		assert.equal((await Controls.invoke('share', fmt)).ok, true);
	}
	assert.equal((await Controls.invoke('print')).ok, true);
	assert.equal(sharedArtifacts.length, 3);
});

test('water-video.mjs and ORA stored ZIP fallback work cleanly offline on iOS', async () => {
	const videoSource = readFileSync(join(here, 'water-video.mjs'), 'utf8')
		.replace(/^import\s+[^;]+;\s*$/gm, '')
		.replace(/^export\s+\{[^}]+\};\s*$/gm, '')
		.replace(/^export\s+/gm, '');
	const runVideoProbe = async platformId => {
		const ctx = vm.createContext({
			Object, Error, Number, Math, Promise, setTimeout,
			WATER_VIDEO_MAX_BYTES: 32 * 1024 * 1024,
			admitPaintReplay: r => r,
			replayWaterFrames: async () => {},
			WaterMP4: class {},
			RapierPlatform: {environment: {id: platformId}},
		});
		ctx.globalThis = ctx;
		vm.runInContext(videoSource, ctx, {filename: 'water-video.mjs'});
		return ctx.waterVideoFrame('square');
	};
	await assert.rejects(
		() => runVideoProbe('ios'),
		err => err.code === 'water_video_unavailable' && !err.message.includes('Android WebView'),
	);
	await assert.rejects(
		() => runVideoProbe('android'),
		err => err.code === 'water_video_unavailable' && err.message.includes('Android WebView'),
	);

	const drawSrc = readFileSync(join(here, 'draw.js'), 'utf8');
	const zipStart = drawSrc.indexOf('function _rapierZipStoredFallback(entries)');
	const zipEnd = drawSrc.indexOf('globalThis._rapierZipStoredFallback = _rapierZipStoredFallback;');
	assert.ok(zipStart >= 0 && zipEnd > zipStart);
	const zipCtx = vm.createContext({TextEncoder, Uint8Array, DataView, String});
	zipCtx.globalThis = zipCtx;
	vm.runInContext(drawSrc.slice(zipStart, zipEnd + 'globalThis._rapierZipStoredFallback = _rapierZipStoredFallback;'.length), zipCtx);
	const oraBytes = zipCtx._rapierZipStoredFallback([
		{name: 'mimetype', bytes: 'image/openraster'},
		{name: 'stack.xml', bytes: '<image/>'},
	]);
	assert.equal(Buffer.from(oraBytes.subarray(0, 4)).toString('hex'), '504b0304');
	assert.equal(Buffer.from(oraBytes.subarray(30, 38)).toString('utf8'), 'mimetype');
	assert.equal(Buffer.from(oraBytes.subarray(38, 54)).toString('utf8'), 'image/openraster');
});

test('recovery offer uses the page strip on web, Android, Windows and non-native iOS, and native bridge state only on nativeChrome', async () => {
	const drawSrc = readFileSync(join(here, 'draw.js'), 'utf8');
	const startMarker = 'const RAPIER_DRAW_BACKUP_OFFER_MESSAGE =';
	const endMarker = '\nfunction _rapierDrawWaterRuns()';
	const offerStart = drawSrc.indexOf(startMarker);
	const offerEnd = drawSrc.indexOf(endMarker, offerStart);
	assert.ok(offerStart >= 0 && offerEnd > offerStart, 'Could not locate recovery offer block in draw/draw.js');
	const recoveryBlock = drawSrc.slice(offerStart, offerEnd)
		.replace(/\nif \(typeof window !== 'undefined'\) \{[\s\S]*$/, '');

	async function runHost({platformId, nativeChrome, canvasOpen}) {
		const {context} = makeSandbox({platformId, nativeChrome});
		const toasts = [];
		const restoredCalls = [];
		const publishedStates = [];
		const timers = new Map();
		let nextTimerId = 1;
		const sampleRecord = {
			version: 1,
			drawing: '00000000-0000-4000-8000-000000000001',
			revision: 1,
			at: 123456,
			authority: 'doc-1',
			filename: 'Painting.svg',
			files: ['pending.00000000-0000-4000-8000-000000000001.1.json'],
			recipe: {canvas: {w: 800, h: 600}, shapes: [{id: 's1'}], strokes: []},
			fonts: [],
			overKeepLimit: false,
			waiting: 0,
		};

		context._rapierDrawState.open = canvasOpen;
		context._rapierDrawState.editing = null;
		context._rapierDrawState.undoStack = [];
		context._rapierDrawState.redoStack = [];
		context._rapierDrawState.recipe = {canvas: {w: 800, h: 600}, shapes: [], strokes: []};
		context.showToast = (message, type, action) => {
			toasts.push({message, type, action});
		};
		context.rapier = {identity: {loadToken: 1, authority: 'doc-1'}};
		context._rapierMutationStamp = () => ({token: 1});
		context._rapierMutationStampIsCurrent = () => true;
		context.RapierDocumentPort = {stamp: () => context._rapierMutationStamp(), stampIsCurrent: () => context._rapierMutationStampIsCurrent(), imageInsertionTarget: () => context._rapierImageInsertionTarget(),
			loadToken: () => context.rapier.identity.loadToken, authority: () => context.rapier.identity.authority};
		context._rapierDrawCanvasBlank = () => context._rapierDrawState.recipe.shapes.length === 0;
		context._rapierDrawBackupRead = async () => structuredClone(sampleRecord);
		context._rapierDrawClose = async () => { context._rapierDrawState.open = false; };
		context._rapierImageInsertionTarget = () => null;
		context._rapierDrawBackupOwner = () => ({files: new Set(), recovered: false});
		context._rapierDrawBackupTouch = () => { context._rapierDrawBackupOfferSet(null); };
		context._rapierDrawBackupWrite = async () => true;
		context._rapierDrawOpenSurface = opts => {
			restoredCalls.push(opts);
			context._rapierDrawState.open = true;
			context._rapierDrawState.recipe = structuredClone(opts.recipe);
		};
		context.requestAnimationFrame = fn => fn();
		context.setTimeout = (fn, ms) => {
			const id = nextTimerId++;
			timers.set(id, {fn, ms});
			return id;
		};
		context.clearTimeout = id => { timers.delete(id); };

		vm.runInContext(recoveryBlock, context, {filename: 'draw.js#recovery'});
		context.RapierControls.subscribe(nextState => publishedStates.push(nextState));
		return {context, toasts, restoredCalls, publishedStates, timers};
	}

	for (const host of [
		{platformId: 'web', nativeChrome: false, canvasOpen: true},
		{platformId: 'web', nativeChrome: false, canvasOpen: false},
		{platformId: 'android', nativeChrome: false, canvasOpen: true},
		{platformId: 'windows', nativeChrome: false, canvasOpen: true},
		{platformId: 'ios', nativeChrome: false, canvasOpen: true},
	]) {
		const {context, toasts, restoredCalls} = await runHost(host);
		await context._rapierDrawOfferRecovery(false);
		assert.equal(toasts.length, 1, `${host.platformId} (open=${host.canvasOpen}) must show the page recovery strip`);
		assert.equal(toasts[0].message, 'Unfinished drawing kept');
		assert.equal(toasts[0].type, 'info');
		assert.equal(toasts[0].action?.label, 'Open');
		assert.equal(typeof toasts[0].action?.fn, 'function');
		assert.equal(context.RapierControls.state().values.recoveryMessage, '');
		assert.equal(context.RapierControls.state().values.recoveryAction, '');

		toasts[0].action.fn();
		await new Promise(resolve => setTimeout(resolve, 10));
		assert.equal(restoredCalls.length, 1, `${host.platformId} Open button must restore the drawing`);
		assert.equal(restoredCalls[0].recovered, true);
		assert.equal(context._rapierDrawState.recipe.shapes.length, 1);
		assert.equal(toasts.length, 2, `${host.platformId} must keep the page restored toast`);
		assert.equal(toasts[1].message, 'Unfinished drawing restored');
		assert.equal(context.RapierControls.state().values.noticeMessage, '');
	}

	const {context, toasts, restoredCalls, publishedStates, timers} = await runHost({
		platformId: 'ios',
		nativeChrome: true,
		canvasOpen: true,
	});
	await context._rapierDrawOfferRecovery(false);
	assert.equal(toasts.length, 0, 'nativeChrome must not draw the page recovery strip');
	assert.equal(context.RapierControls.state().values.recoveryMessage, 'Unfinished drawing kept');
	assert.equal(context.RapierControls.state().values.recoveryAction, 'Open');
	assert.ok(
		publishedStates.some(s => s.values.recoveryMessage === 'Unfinished drawing kept' && s.values.recoveryAction === 'Open'),
		'RapierControls must publish the recovery offer state through the bridge stream',
	);

	const dismissed = await context.RapierControls.invoke('recovery.dismiss');
	assert.equal(dismissed.ok, true);
	assert.equal(context.RapierControls.state().values.recoveryMessage, '');
	assert.equal(context.RapierControls.state().values.recoveryAction, '');
	assert.equal(toasts.length, 0);
	assert.equal(restoredCalls.length, 0);

	await context._rapierDrawOfferRecovery(false);
	assert.equal(context.RapierControls.state().values.recoveryMessage, 'Unfinished drawing kept');
	context._rapierDrawBackupTouch();
	assert.equal(context.RapierControls.state().values.recoveryMessage, '');
	assert.equal(context.RapierControls.state().values.recoveryAction, '');

	await context._rapierDrawOfferRecovery(false);
	assert.equal(context.RapierControls.state().values.recoveryMessage, 'Unfinished drawing kept');
	const opened = await context.RapierControls.invoke('recovery.open');
	assert.equal(opened.ok, true);
	assert.equal(context.RapierControls.state().values.recoveryMessage, '');
	assert.equal(context.RapierControls.state().values.recoveryAction, '');
	assert.equal(toasts.length, 0, 'nativeChrome must not draw a page toast when restoring the drawing');
	assert.equal(context.RapierControls.state().values.noticeMessage, 'Unfinished drawing restored');
	assert.equal(timers.size, 1);
	assert.equal(restoredCalls.length, 1);
	assert.equal(restoredCalls[0].recovered, true);
	assert.equal(context._rapierDrawState.recipe.shapes.length, 1);
	const noticeDismissed = await context.RapierControls.invoke('notice.dismiss');
	assert.equal(noticeDismissed.ok, true);
	assert.equal(context.RapierControls.state().values.noticeMessage, '');
	assert.equal(timers.size, 0);
});

test('WebGPU unavailable notice keeps the page toast on web, Android, Windows and non-native iOS, and uses native bridge state only on nativeChrome', async () => {
	const drawSrc = readFileSync(join(here, 'draw.js'), 'utf8');
	const noticeStart = drawSrc.indexOf('const RAPIER_DRAW_NATIVE_NOTICE_MS =');
	const noticeEnd = drawSrc.indexOf('\nasync function _rapierDrawOfferRecovery', noticeStart);
	assert.ok(noticeStart >= 0 && noticeEnd > noticeStart, 'Could not locate native notice helpers in draw/draw.js');
	const unavailStart = drawSrc.indexOf('function _rapierDrawWaterUnavailable(');
	const unavailEnd = drawSrc.indexOf('\nfunction _rapierDrawOpenSurface(', unavailStart);
	assert.ok(unavailStart >= 0 && unavailEnd > unavailStart, 'Could not locate _rapierDrawWaterUnavailable in draw/draw.js');
	const snippet = drawSrc.slice(noticeStart, noticeEnd) + '\n' + drawSrc.slice(unavailStart, unavailEnd);

	function runHost({platformId, nativeChrome}) {
		const {context} = makeSandbox({platformId, nativeChrome});
		const toasts = [];
		const timers = new Map();
		let nextTimerId = 1;
		context._rapierDrawState.open = true;
		context.showToast = (message, type, action) => { toasts.push({message, type, action}); };
		context.setTimeout = (fn, ms) => {
			const id = nextTimerId++;
			timers.set(id, {fn, ms});
			return id;
		};
		context.clearTimeout = id => { timers.delete(id); };
		vm.runInContext(snippet, context, {filename: 'draw.js#native-notice'});
		return {context, toasts, timers};
	}

	for (const host of [
		{platformId: 'web', nativeChrome: false},
		{platformId: 'android', nativeChrome: false},
		{platformId: 'windows', nativeChrome: false},
		{platformId: 'ios', nativeChrome: false},
	]) {
		const {context, toasts, timers} = runHost(host);
		assert.equal(context._rapierDrawWaterUnavailable({code: 'water_webgpu_unavailable'}), true);
		assert.equal(toasts.length, 1, `${host.platformId} must keep the page WebGPU toast`);
		assert.equal(toasts[0].message, 'Watercolor needs WebGPU.');
		assert.equal(toasts[0].type, 'info');
		assert.equal(context.RapierControls.state().values.noticeMessage, '');
		assert.equal(timers.size, 0);
	}

	const {context, toasts, timers} = runHost({platformId: 'ios', nativeChrome: true});
	assert.equal(context._rapierDrawWaterUnavailable({code: 'water_webgpu_unavailable'}), true);
	assert.equal(toasts.length, 0, 'nativeChrome must not draw a page WebGPU toast behind native trays');
	assert.equal(context.RapierControls.state().values.noticeMessage, 'Watercolor needs WebGPU.');
	assert.equal(context.RapierControls.state().values.noticeSeq, 1);
	assert.equal(timers.size, 1);

	const dismissed = await context.RapierControls.invoke('notice.dismiss');
	assert.equal(dismissed.ok, true);
	assert.equal(context.RapierControls.state().values.noticeMessage, '');
	assert.equal(context.RapierControls.state().values.noticeSeq, 0);
	assert.equal(timers.size, 0);

	assert.equal(context._rapierDrawWaterUnavailable({code: 'water_webgpu_unavailable'}), true);
	assert.equal(context.RapierControls.state().values.noticeMessage, 'Watercolor needs WebGPU.');
	assert.equal(context.RapierControls.state().values.noticeSeq, 2);
	const [[timerId, entry]] = [...timers.entries()];
	assert.equal(entry.ms, 4500);
	timers.delete(timerId);
	entry.fn();
	assert.equal(context.RapierControls.state().values.noticeMessage, '');
	assert.equal(context.RapierControls.state().values.noticeSeq, 0);

	assert.equal(context._rapierDrawWaterUnavailable({code: 'other_error'}), false);
	assert.equal(context.RapierControls.state().values.noticeMessage, '');
	assert.equal(context.RapierControls.state().values.noticeSeq, 0);
	assert.equal(toasts.length, 0);
	assert.equal(timers.size, 0);
});

test('rapierConfirm keeps the HTML dialog on web/Android/Windows and routes natively under nativeChrome', async () => {
	const engineSrc = readFileSync(join(here, '..', 'editor', 'engine.js'), 'utf8');
	const start = engineSrc.indexOf('const _rapierConfirmRuntime =');
	const end = engineSrc.indexOf('\n// Open and New over unsaved work', start);
	assert.ok(start >= 0 && end > start, 'Could not locate rapierConfirm in editor/engine.js');
	const snippet = engineSrc.slice(start, end);

	for (const host of [
		{platformId: 'web', nativeChrome: false},
		{platformId: 'android', nativeChrome: false},
		{platformId: 'windows', nativeChrome: false},
		{platformId: 'ios', nativeChrome: false},
	]) {
		const {context} = makeSandbox(host);
		const webConfirms = [];
		context._rapierUiOpenConfirm = payload => { webConfirms.push(payload); };
		vm.runInContext(snippet, context, {filename: 'engine.js#confirm'});
		const pending = context.rapierConfirm({
			title: 'Clear the painting?',
			message: 'Undo brings it back.',
			confirmLabel: 'Clear',
			destructive: true,
		});
		assert.equal(webConfirms.length, 1, `${host.platformId} must keep the HTML confirm dialog`);
		assert.equal(context.RapierControls.state().values.confirmJson, '');
		context.rapierResolveConfirm(webConfirms[0].requestId, false);
		assert.equal(await pending, false);
	}

	const {context} = makeSandbox({platformId: 'ios', nativeChrome: true});
	const webConfirms = [];
	context._rapierUiOpenConfirm = payload => { webConfirms.push(payload); };
	vm.runInContext(snippet, context, {filename: 'engine.js#confirm'});

	const pending = context.rapierConfirm({
		title: 'Clear the painting?',
		message: 'Undo brings it back.',
		confirmLabel: 'Clear',
		destructive: true,
	});
	assert.equal(webConfirms.length, 0, 'nativeChrome must never open the web HTML confirm dialog');
	const confirmState = JSON.parse(context.RapierControls.state().values.confirmJson);
	assert.equal(confirmState.title, 'Clear the painting?');
	assert.equal(confirmState.message, 'Undo brings it back.');
	assert.equal(confirmState.confirmLabel, 'Clear');
	assert.equal(confirmState.destructive, true);

	const resolved = await context.RapierControls.invoke('confirm.resolve', JSON.stringify({
		requestId: confirmState.requestId,
		accepted: true,
	}));
	assert.equal(resolved.ok, true);
	assert.equal(await pending, true);
	assert.equal(context.RapierControls.state().values.confirmJson, '');
});

test('drawTool switching, native pinch-zoom camera, and selection actions work through RapierControls', async () => {
	const {context} = makeSandbox({platformId: 'ios', nativeChrome: true});
	const edits = [];
	const sets = [];
	context._rapierDrawEditSelection = action => { edits.push(action); };
	context._rapierPaintSetSet = set => { sets.push(set); };
	context._rapierDrawView = () => context._rapierDrawState.view;
	context._rapierDrawViewBase = () => ({w: 800, h: 600});
	context._rapierDrawApplyView = () => {};
	context._rapierDrawUpdateHandles = () => {};
	context._rapierDrawNextId = () => 'copy-1';
	context._rapierDrawState.recipe.shapes = [
		{id: 'shape-1', recognized: 'rect', nib: 9, opacity: 0.8},
	];
	context._selection = ['shape-1'];

	const switchPen = await context.RapierControls.invoke('drawTool', 'brush');
	assert.equal(switchPen.ok, true);
	assert.equal(context._activeDrawTool, 'brush');

	const switchOil = await context.RapierControls.invoke('drawTool', 'oil');
	assert.equal(switchOil.ok, true);
	assert.equal(sets.at(-1), 'oil');
	assert.equal(context._activeDrawTool, 'paint');

	const switchSelect = await context.RapierControls.invoke('drawTool', 'select');
	assert.equal(switchSelect.ok, true);
	assert.equal(context._activeDrawTool, 'select');
	const sel = JSON.parse(context.RapierControls.state().values.selectionJson);
	assert.equal(sel.count, 1);
	assert.equal(sel.kind, 'rect');
	assert.equal(sel.opacity, 0.8);

	assert.equal((await context.RapierControls.invoke('selection.duplicate')).ok, true);
	assert.equal((await context.RapierControls.invoke('selection.flip', 'x')).ok, true);
	assert.equal((await context.RapierControls.invoke('selection.arrange', 'front')).ok, true);
	assert.equal((await context.RapierControls.invoke('selection.opacity', 0.5)).ok, true);
	assert.equal((await context.RapierControls.invoke('selection.label', 'Hello')).ok, true);
	assert.deepEqual(edits.map(e => e.type), ['duplicate', 'flip', 'front', 'set_look', 'set_label']);

	assert.equal(context.__rapierNativeCamera('begin', 400, 300, 1), true);
	assert.equal(context.__rapierNativeCamera('update', 420, 310, 1.8), true);
	assert.equal(context.RapierControls.state().values.zoomPercent, 180);
	assert.equal(context.__rapierNativeCamera('end', 420, 310, 1.8), true);
	assert.equal((await context.RapierControls.invoke('zoom', 'fit')).ok, true);
	assert.equal(context.RapierControls.state().values.zoomPercent, 100);
});

test('layers add, hide, reorder, opacity, delete and rest-of-draw-mode controls work through RapierControls', async () => {
	const {context} = makeSandbox({platformId: 'ios', nativeChrome: true});
	context._rapierDrawRenderAll = () => {};
	context._rapierDrawSetSelection = ids => { context._selection = ids; };
	context._rapierDrawEditSelection = (action, ids) => {
		if (action.type === 'delete') {
			const drop = new Set(ids || context._selection);
			context._rapierDrawState.recipe.shapes = context._rapierDrawState.recipe.shapes.filter(s => !drop.has(s.id));
		}
	};
	context._rapierDrawState.recipe.shapes = [
		{id: 's1', recognized: 'paint', paint: {mode: 'water'}},
		{id: 's2', recognized: 'ink', nib: 9},
		{id: 's3', recognized: 'rect', nib: 9},
	];
	context._rapierDrawState.textDefaults = {textSize: 24, textFont: 'sans', labelAlign: 'start'};
	context._rapierDrawTextDefaults = () => context._rapierDrawState.textDefaults;
	context._rapierDrawSetTextDefault = (key, val) => { context._rapierDrawState.textDefaults[key] = val; };
	context._rapierDrawSetShapeKind = kind => { context._rapierDrawState.shapeKind = kind; };
	context._rapierDrawSetEraseSoftness = v => { context._rapierDrawState.eraseSoftness = v; };
	context._rapierDrawSetSetting = (which, v) => { context._rapierDrawState[which] = v; };
	context._rapierDrawSetColour = (_scope, ink) => { context._rapierDrawState.ink = ink; };
	context._rapierPaintSetBrush = id => { context._rapierDrawState.paintBrush = id; };
	context._rapierPaintBrushId = () => context._rapierDrawState.paintBrush || 'dieterle/round-1';
	context._rapierPaintSetSize = v => { context._rapierDrawState.paintSize = v; };
	const dips = {};
	context._rapierPaintDip = id => dips[id] || [1, 0];
	context._rapierPaintSetDip = (id, l, w) => { dips[id] = [l, w]; };
	context._rapierBgAsKind = kind => ({kind});
	context.RapierDrawCore = {effectPreset: type => ({type, strength: 0.6})};
	context._rapierDrawEffectsChange = eff => { context._rapierDrawState.recipe.effect = eff; };
	context._rapierDrawEffectsTargets = () => [context._rapierDrawState.recipe];

	let layers = JSON.parse(context.RapierControls.state().values.layersJson);
	assert.deepEqual(layers.map(l => l.id), ['s3', 's2', 's1']);

	assert.equal((await context.RapierControls.invoke('layers.toggleHidden', 's2')).ok, true);
	assert.equal(context._rapierDrawState.recipe.shapes.find(s => s.id === 's2').hidden, true);
	assert.equal((await context.RapierControls.invoke('layers.toggleHidden', 's2')).ok, true);
	assert.equal(context._rapierDrawState.recipe.shapes.find(s => s.id === 's2').hidden, undefined);

	assert.equal((await context.RapierControls.invoke('layers.opacity', JSON.stringify({id: 's1', opacity: 0.4}))).ok, true);
	assert.equal(context._rapierDrawState.recipe.shapes.find(s => s.id === 's1').opacity, 0.4);

	assert.equal((await context.RapierControls.invoke('layers.move', JSON.stringify({id: 's1', toIndex: 0}))).ok, true);
	layers = JSON.parse(context.RapierControls.state().values.layersJson);
	assert.deepEqual(layers.map(l => l.id), ['s1', 's3', 's2']);

	assert.equal((await context.RapierControls.invoke('layers.delete', 's2')).ok, true);
	layers = JSON.parse(context.RapierControls.state().values.layersJson);
	assert.deepEqual(layers.map(l => l.id), ['s1', 's3']);

	assert.equal((await context.RapierControls.invoke('pen.mode', 'pen')).ok, true);
	assert.equal(context._activeDrawTool, 'pen');
	assert.equal((await context.RapierControls.invoke('draw.ink', '#2B6CB0')).ok, true);
	assert.equal((await context.RapierControls.invoke('draw.nib', 14)).ok, true);
	assert.equal((await context.RapierControls.invoke('draw.smooth', 60)).ok, true);
	assert.equal((await context.RapierControls.invoke('shape.kind', 'star')).ok, true);
	assert.equal(context._rapierDrawState.shapeKind, 'star');
	assert.equal((await context.RapierControls.invoke('erase.edge', 75)).ok, true);
	assert.equal(context._rapierDrawState.eraseSoftness, 75);
	assert.equal((await context.RapierControls.invoke('text.setting', JSON.stringify({key: 'textBold', value: true}))).ok, true);
	assert.equal(context._rapierDrawState.textDefaults.textBold, true);
	assert.equal((await context.RapierControls.invoke('paint.brush', 'dieterle/flat2-1')).ok, true);
	assert.equal((await context.RapierControls.invoke('paint.size', 70)).ok, true);
	assert.equal((await context.RapierControls.invoke('paint.dip', JSON.stringify({load: 0.7, water: 0.3}))).ok, true);
	assert.equal((await context.RapierControls.invoke('effect.type', 'copier')).ok, true);
	assert.equal((await context.RapierControls.invoke('effect.strength', 0.85)).ok, true);
	assert.equal(context._rapierDrawState.recipe.effect.strength, 0.85);
	assert.equal((await context.RapierControls.invoke('effect.clear')).ok, true);
	assert.equal(context._rapierDrawState.recipe.effect, null);
	assert.equal((await context.RapierControls.invoke('background.kind', 'grid')).ok, true);
	assert.equal(context._rapierDrawState.recipe.background.kind, 'grid');
});

test('in-place text editing and brush text dialog bridge natively under nativeChrome and stay untouched on web', async () => {
	for (const host of [
		{platformId: 'web', nativeChrome: false},
		{platformId: 'android', nativeChrome: false},
		{platformId: 'windows', nativeChrome: false},
		{platformId: 'ios', nativeChrome: false},
	]) {
		const {context} = makeSandbox(host);
		assert.equal(context.RapierControls.openNativeTextEdit({shapeId: 't1', initialText: '', isNew: true, isText: true}), false);
		assert.equal(context.RapierControls.requestNativeBrushText(), false);
		assert.equal(context.RapierControls.state().values.textEditJson, '');
		assert.equal(context.RapierControls.state().values.brushTextRequestSeq, 0);
	}

	const {context} = makeSandbox({platformId: 'ios', nativeChrome: true});
	const resolvedCalls = [];
	context._rapierDrawResolveNativeTextEdit = (entry, accepted, text) => {
		resolvedCalls.push({shapeId: entry.shapeId, accepted, text});
		return true;
	};
	assert.equal(context.RapierControls.openNativeTextEdit({shapeId: 't1', initialText: 'Hi', isNew: false, isText: true}), true);
	const parsed = JSON.parse(context.RapierControls.state().values.textEditJson);
	assert.equal(parsed.shapeId, 't1');
	assert.equal(parsed.initialText, 'Hi');
	assert.equal(parsed.isNew, false);

	const res = await context.RapierControls.invoke('textEdit.resolve', JSON.stringify({requestId: parsed.requestId, accepted: true, text: 'Hello'}));
	assert.equal(res.ok, true);
	assert.equal(context.RapierControls.state().values.textEditJson, '');
	assert.deepEqual(resolvedCalls, [{shapeId: 't1', accepted: true, text: 'Hello'}]);

	assert.equal(context.RapierControls.requestNativeBrushText(), true);
	assert.equal(context.RapierControls.state().values.brushTextRequestSeq, 1);
});

test('native progress popup bridges under nativeChrome and leaves web/Android/Windows untouched', async () => {
	for (const host of [
		{platformId: 'web', nativeChrome: false},
		{platformId: 'android', nativeChrome: false},
		{platformId: 'windows', nativeChrome: false},
		{platformId: 'ios', nativeChrome: false},
	]) {
		const {context} = makeSandbox(host);
		assert.equal(context.RapierControls.setNativeProgress({label: 'Saving', fraction: 0.4}), false);
		assert.equal(context.RapierControls.state().values.progressJson, '');
	}

	const {context} = makeSandbox({platformId: 'ios', nativeChrome: true});
	let cancelled = 0;
	assert.equal(context.RapierControls.setNativeProgress({label: 'Adding picture', fraction: 0.5, cancel: () => { cancelled += 1; }}), true);
	const parsed = JSON.parse(context.RapierControls.state().values.progressJson);
	assert.equal(parsed.label, 'Adding picture');
	assert.equal(parsed.fraction, 0.5);
	assert.equal(parsed.cancellable, true);

	const res = await context.RapierControls.invoke('progress.cancel');
	assert.equal(res.ok, true);
	assert.equal(cancelled, 1);
	assert.equal(context.RapierControls.state().values.progressJson, '');
});

test('native camera pinch-zoom clears __rapierNativeCameraActive on end, stray update, fit, and tool switch', async () => {
	const {context} = makeSandbox({platformId: 'ios', nativeChrome: true});
	context._rapierDrawView = () => context._rapierDrawState.view;
	context._rapierDrawViewBase = () => ({w: 800, h: 600});
	context._rapierDrawApplyView = () => {};
	context._rapierDrawUpdateHandles = () => {};
	context._rapierDrawState.canvasTouches = new Map([[1, {id: 1}], [2, {id: 2}]]);
	context._rapierDrawState.pointerId = 1;
	context._rapierDrawState.secondPointerId = 2;

	assert.equal(context.RapierControls.camera('begin', 195, 422, 1.0), true);
	assert.equal(context.__rapierNativeCameraActive, true);
	assert.equal(context._rapierDrawState.canvasTouches.size, 0);
	assert.equal(context._rapierDrawState.pointerId, null);

	assert.equal(context.RapierControls.camera('update', 195, 422, 1.85), true);
	assert.equal(context.RapierControls.camera('end', 195, 422, 1.85), true);
	assert.equal(context.__rapierNativeCameraActive, false);

	assert.equal(context.RapierControls.camera('update', 195, 422, 1.85), false);
	assert.equal(context.__rapierNativeCameraActive, false);

	assert.equal(context.RapierControls.camera('begin', 195, 422, 1.0), true);
	assert.equal(context.__rapierNativeCameraActive, true);
	assert.equal((await context.RapierControls.invoke('zoom', 'fit')).ok, true);
	assert.equal(context.__rapierNativeCameraActive, false);

	assert.equal(context.RapierControls.camera('begin', 195, 422, 1.0), true);
	assert.equal(context.__rapierNativeCameraActive, true);
	assert.equal((await context.RapierControls.invoke('drawTool', 'brush')).ok, true);
	assert.equal(context.__rapierNativeCameraActive, false);
});

test('nativeChrome delays host controls publication until the drawing surface is open (prevents blank-screen studio mount)', async () => {
	const described = [];
	const states = [];
	const engine = {
		isAvailable: () => true,
		loadPaper: async () => {},
		createSurface: () => ({}),
		setPigment: () => {},
		setBrush: () => {},
	};
	const context = {
		console, structuredClone, JSON, Math, Number, String, Boolean, Array, Object, Set, Map, Promise, Error, TypeError,
		Uint8Array, DataView, TextEncoder, TextDecoder, Buffer, Blob, URL, setTimeout, clearTimeout,
		requestAnimationFrame: fn => fn(),
		crypto: {randomUUID: () => 'uuid-boot'},
		localStorage: {getItem: () => null, setItem: () => {}},
		document: {activeElement: null, createElement: () => ({style: {}, click() {}, append() {}, setAttribute() {}})},
		RAPIER_DRAW_ICON_WRAP: svg => `<svg>${svg}</svg>`,
		RAPIER_DRAW_ICONS: new Proxy({}, {get: (_, k) => `<svg data-icon="${String(k)}"></svg>`}),
		RAPIER_PAINT_ICON_WATER: '<svg></svg>',
		RAPIER_PAINT_ICON_GAUGE_FIRM: '<svg></svg>',
		RAPIER_PAINT_ICON_GAUGE_LIGHT: '<svg></svg>',
		RAPIER_PAINT_GRAIN: 1,
		RapierWatercolorOrder: watercolorOrder,
		RapierDrawWater: engine,
		RapierWatercolorControls: makeMockRegistryModule(),
		_rapierDrawClamp: (v, a, b) => Math.max(a, Math.min(b, v)),
		_rapierDrawEscapeAttr: s => String(s),
		_rapierDrawNativeChrome: () => true,
		_rapierWatercolorApp: () => true,
		_rapierWatercolorDemo: () => false,
		_rapierDrawTool: () => 'water',
		_rapierDrawSelection: () => [],
		_rapierDrawState: {
			open: false,
			finishing: false,
			session: 0,
			view: {x: 0, y: 0, k: 1},
			svgRoot: {getBoundingClientRect: () => ({left: 0, top: 0, width: 800, height: 600})},
			recipe: {canvas: {w: 800, h: 600}, shapes: []},
			undoStack: [],
			redoStack: [],
		},
		RapierPlatform: Object.freeze({
			environment: Object.freeze({id: 'ios', app: 'watercolor', native: true, chrome: 'native'}),
			host: Object.freeze({
				publishControlsDescribe: d => { described.push(d); },
				publishControlsState: s => { states.push(s); },
			}),
			files: Object.freeze({}),
			water: Object.freeze({available: false, authorize: null, readPalettes: null, writePalettes: null, shareVideo: null}),
		}),
	};
	context.globalThis = context;
	context.window = context;
	vm.createContext(context);
	for (const file of ['water-tool.js', 'water-pro.js', 'controls.js']) {
		vm.runInContext(readFileSync(join(here, file), 'utf8'), context, {filename: file});
	}

	assert.equal(described.length, 0, 'must not publish controls.describe before the canvas opens');
	assert.equal(states.length, 0, 'must not publish controls.state before the canvas opens');

	context.RapierControls.notify();
	assert.equal(described.length, 0, 'notify() while Draw is closed must not mount native studio chrome');

	context._rapierDrawState.open = true;
	context._rapierDrawState.session = 1;
	context.RapierControls.notify();
	assert.equal(described.length, 1, 'publishes controls.describe once Draw is open');
	assert.ok(states.length >= 1, 'publishes controls.state once Draw is open');
});
