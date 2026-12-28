// SPDX-License-Identifier: AGPL-3.0-only
import {
	WATERCOLOR_FIRST,
	WATERCOLOR_BRUSH_FIRST,
	WATERCOLOR_FREE,
	watercolorFreeCounts,
	watercolorOrdered,
	watercolorBrushesOrdered,
	watercolorFreeColors,
	watercolorFreeBrushes,
} from '../draw/watercolor-order.mjs';
import {WATER_PIGMENT_DATA} from '../draw/water-pigments.mjs';
export {WATER_PIGMENT_DATA as WATER_PIGMENT_SOURCE};
import {
	WATER_BRUSHES,
	WATER_PAPERS,
	WATER_PRO_PAPERS,
	WATER_STRENGTHS,
	WATER_TOOLS,
	WATER_CONTROLS,
	waterStrengthOf,
} from '../draw/water-data.mjs';
export {WATER_BRUSHES as WATER_BRUSH_SOURCE};
import {WATER_SPECIALTY_PIGMENTS} from '../draw/water-specialty.mjs';
import {makeTip} from '../draw/water-materials.mjs';
import {createPaintPNGCodec} from '../draw/paint-png.mjs';

export const RAPIER_WATERCOLOR_LOCKED_ACTS = Object.freeze([
	'toolMenu',
	'canvas',
	'waterTools',
	'timelapse',
]);

let pngCodec = null;
const brushPreviewCache = new Map();

function deepFreeze(value) {
	if (value && typeof value === 'object' && !Object.isFrozen(value)) {
		Object.freeze(value);
		for (const key of Object.getOwnPropertyNames(value)) {
			const desc = Object.getOwnPropertyDescriptor(value, key);
			if (desc && 'value' in desc) deepFreeze(desc.value);
		}
	}
	return value;
}

function normalizeHex(hex) {
	const text = typeof hex === 'string' ? hex.trim().toLowerCase() : '';
	return /^#[0-9a-f]{6}$/.test(text) ? text : '#000000';
}

export function waterBrushPreview(brushOrTip, size = 28) {
	if (typeof brushOrTip === 'string') {
		const cacheKey = brushOrTip + ':' + size;
		const cached = brushPreviewCache.get(cacheKey);
		if (cached) return cached;
		const tip = makeTip(brushOrTip, size);
		const data = new Uint8Array(tip.width * tip.height * 4);
		for (let i = 0; i < tip.width * tip.height; i++) {
			const alpha = tip.rgba[i * 4];
			data[i * 4] = 28;
			data[i * 4 + 1] = 28;
			data[i * 4 + 2] = 30;
			data[i * 4 + 3] = alpha;
		}
		const url = (pngCodec || (pngCodec = createPaintPNGCodec())).encode({width: tip.width, height: tip.height, data});
		brushPreviewCache.set(cacheKey, url);
		return url;
	}
	if (brushOrTip && typeof brushOrTip === 'object' && Number.isSafeInteger(brushOrTip.width) &&
			Number.isSafeInteger(brushOrTip.height) && brushOrTip.width > 0 && brushOrTip.height > 0 &&
			brushOrTip.mask && brushOrTip.mask.length === brushOrTip.width * brushOrTip.height) {
		const width = brushOrTip.width, height = brushOrTip.height;
		const data = new Uint8Array(width * height * 4);
		for (let i = 0; i < width * height; i++) {
			const alpha = Math.max(0, Math.min(255, Number(brushOrTip.mask[i]) | 0));
			data[i * 4] = 28;
			data[i * 4 + 1] = 28;
			data[i * 4 + 2] = 30;
			data[i * 4 + 3] = alpha;
		}
		return (pngCodec || (pngCodec = createPaintPNGCodec())).encode({width, height, data});
	}
	return '';
}

function canonicalJson(value) {
	if (value === null || typeof value !== 'object') return JSON.stringify(value);
	if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
	const keys = Object.keys(value).filter(key => key !== 'hash' && value[key] !== undefined).slice().sort();
	return '{' + keys.map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
}

export function controlRegistryHash(description) {
	const text = canonicalJson(description);
	let h1 = 0x811c9dc5;
	let h2 = 0x01000193;
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
		h2 = Math.imul(h2 ^ ((code << 5) | (code >>> 3)), 0x85ebca6b) >>> 0;
	}
	return 'wc1-' + h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

const TOOL_SYMBOLS = Object.freeze({
	brush: 'paintbrush.pointed',
	water: 'drop',
	lift: 'eraser',
	pen: 'pencil.tip',
	fill: 'eyedropper.halffull',
	trace: 'scribble',
	text: 'textformat',
});

const TOOL_DRAW_ICONS = Object.freeze({
	brush: 'brush',
	water: 'water',
	lift: 'erase',
	pen: 'pen',
	fill: 'paint',
	trace: 'pen',
	text: 'type',
});

export const DRAW_TOOLS = Object.freeze([
	Object.freeze({id: 'water', label: 'Watercolor', section: 'Paint', symbol: 'drop.halffull', drawIcon: 'water'}),
	Object.freeze({id: 'paint', label: 'Brushes', section: 'Paint', symbol: 'paintbrush.pointed', drawIcon: 'paint'}),
	Object.freeze({id: 'oil', label: 'Oil (Beta)', section: 'Paint', symbol: 'paintpalette', drawIcon: 'oil'}),
	Object.freeze({id: 'acrylic', label: 'Acrylic (Beta)', section: 'Paint', symbol: 'paintbrush', drawIcon: 'oil'}),
	Object.freeze({id: 'brush', label: 'Pen', section: 'Vector', symbol: 'scribble.variable', drawIcon: 'pen'}),
	Object.freeze({id: 'shape', label: 'Shape', section: 'Vector', symbol: 'square.on.circle', drawIcon: 'shape'}),
	Object.freeze({id: 'text', label: 'Text', section: 'Vector', symbol: 'textformat', drawIcon: 'text'}),
	Object.freeze({id: 'select', label: 'Select', section: 'Tools', symbol: 'cursorarrow', drawIcon: 'select'}),
	Object.freeze({id: 'erase', label: 'Eraser', section: 'Tools', symbol: 'eraser', drawIcon: 'erase'}),
	Object.freeze({id: 'image', label: 'Image', section: 'Tools', symbol: 'photo', drawIcon: 'image'}),
	Object.freeze({id: 'effects', label: 'Effects (Beta)', section: 'Tools', symbol: 'sparkles', drawIcon: 'effects'}),
]);

export function buildWatercolorControls({
	pigments = WATER_PIGMENT_DATA,
	specialtyPigments = WATER_SPECIALTY_PIGMENTS,
	brushes = WATER_BRUSHES,
	customBrushes = [],
	papers = WATER_PAPERS,
	proPapers = WATER_PRO_PAPERS,
	strengths = WATER_STRENGTHS,
	tools = WATER_TOOLS,
	controls = WATER_CONTROLS,
	icons = null,
	includeSpecialty = true,
	freeTier = 'watercolor',
} = {}) {
	const freeColors = watercolorFreeColors(pigments, freeTier);
	const freeBrushes = watercolorFreeBrushes(brushes, freeTier);
	const freePaperId = papers[0]?.id || '';
	const defaultPigment = WATERCOLOR_FIRST.find(id => pigments.some(row => row.id === id)) || pigments[0]?.id || '';
	const defaultBrush = WATERCOLOR_BRUSH_FIRST.find(id => brushes.some(row => row.id === id)) || brushes[0]?.id || '';
	const defaultStrength = waterStrengthOf(controls.load.default, controls.water.default)?.id || strengths[0]?.id || '';
	const visibleTools = tools.filter(tool => tool.id !== 'dry' && (includeSpecialty || tool.id !== 'trace'));
	const defaultTool = visibleTools[0]?.id || '';

	const readIcon = name => {
		if (!icons || !name) return undefined;
		try {
			const svg = icons[name];
			return typeof svg === 'string' && svg ? svg : undefined;
		} catch (_) {
			return undefined;
		}
	};

	const withIcon = (entry, iconName) => {
		const svg = readIcon(iconName);
		return {
			...entry,
			drawIcon: iconName,
			...(svg ? {icon: svg} : {}),
		};
	};

	const groups = [
		{id: 'paint', label: 'Paint', symbol: 'paintbrush.pointed'},
		{id: 'history', label: 'History', symbol: 'arrow.uturn.backward'},
		{id: 'file', label: 'File', symbol: 'doc'},
		{id: 'pro', label: 'Watercolor Pro', symbol: 'sparkles'},
	];

	const pigmentOptions = [
		...watercolorOrdered(pigments).map(row => ({
			id: row.id,
			label: row.name,
			swatch: {srgb: normalizeHex(row.colour)},
			specialty: false,
			free: freeColors.has(row.id),
		})),
		...(includeSpecialty ? specialtyPigments.map(row => ({
			id: row.id,
			label: row.name,
			swatch: {srgb: normalizeHex(row.colour)},
			specialty: true,
			free: false,
		})) : []),
	];

	const brushOptions = [
		...watercolorBrushesOrdered(brushes).map(row => {
			const entry = {
				id: row.id,
				label: row.name,
				specialty: false,
				custom: false,
				free: freeBrushes.has(row.id),
			};
			Object.defineProperty(entry, 'preview', {enumerable: true, get: () => waterBrushPreview(row.id)});
			return entry;
		}),
		...customBrushes.map(row => {
			const entry = {
				id: row.id,
				label: row.name,
				specialty: false,
				custom: true,
				free: false,
			};
			if (row.preview) entry.preview = row.preview;
			else Object.defineProperty(entry, 'preview', {enumerable: true, get: () => waterBrushPreview(row.water?.tip || row.tip)});
			return entry;
		}),
	];

	const paperOptions = [
		...papers.map(row => ({
			id: row.id,
			label: row.name,
			swatch: {srgb: normalizeHex(row.params?.tint)},
			specialty: false,
			free: row.id === freePaperId,
		})),
		...(includeSpecialty ? proPapers.map(row => ({
			id: row.id,
			label: row.name,
			swatch: {srgb: normalizeHex(row.params?.tint)},
			specialty: true,
			free: false,
		})) : []),
	];

	const strengthOptions = strengths.map(row => ({
		id: row.id,
		label: row.name,
		load: row.load,
		water: row.water,
		specialty: false,
		free: true,
	}));

	const toolOptions = visibleTools.map(row => {
		const drawIcon = TOOL_DRAW_ICONS[row.id] || 'tool';
		const svg = readIcon(drawIcon);
		return {
			id: row.id,
			label: row.name,
			symbol: TOOL_SYMBOLS[row.id] || 'paintbrush.pointed',
			drawIcon,
			...(svg ? {icon: svg} : {}),
			specialty: row.id === 'trace',
			free: row.id === defaultTool,
		};
	});

	const drawToolOptions = DRAW_TOOLS.map(row => {
		const svg = readIcon(row.drawIcon);
		return {
			id: row.id,
			label: row.label,
			section: row.section,
			symbol: row.symbol,
			drawIcon: row.drawIcon,
			...(svg ? {icon: svg} : {}),
			specialty: false,
			free: row.id === 'water',
		};
	});

	const controlEntries = [
		withIcon({
			id: 'drawTool',
			kind: 'choice',
			group: 'paint',
			label: 'Canvas tool',
			symbol: 'drop.halffull',
			options: 'drawTools',
			default: 'water',
		}, 'water'),
		withIcon({
			id: 'pigment',
			kind: 'choice',
			group: 'paint',
			label: 'Color',
			symbol: 'paintpalette',
			options: 'pigments',
			default: defaultPigment,
			stripAct: 'waterPigments',
		}, 'paint'),
		withIcon({
			id: 'brush',
			kind: 'choice',
			group: 'paint',
			label: 'Brush',
			symbol: 'paintbrush.pointed',
			options: 'brushes',
			default: defaultBrush,
			stripAct: 'waterBrushes',
		}, 'brush'),
		withIcon({
			id: 'paper',
			kind: 'choice',
			group: 'paint',
			label: 'Paper',
			symbol: 'doc.plaintext',
			options: 'papers',
			default: freePaperId,
			stripAct: 'waterPaper',
			proRequired: true,
		}, 'canvas'),
		withIcon({
			id: 'strength',
			kind: 'choice',
			group: 'paint',
			label: 'Strength',
			symbol: 'drop',
			options: 'strengths',
			default: defaultStrength,
			stripAct: 'waterLoad',
		}, 'water'),
		withIcon({
			id: 'tool',
			kind: 'choice',
			group: 'paint',
			label: 'Tool',
			symbol: 'wrench.and.screwdriver',
			options: 'tools',
			default: defaultTool,
			stripAct: 'waterTools',
			lockedAct: 'waterTools',
			proRequired: true,
		}, 'tool'),
		withIcon({
			id: 'size',
			kind: 'range',
			group: 'paint',
			label: 'Size',
			symbol: 'circle.lefthalf.filled',
			min: controls.size.min,
			max: controls.size.max,
			step: 1,
			default: controls.size.default,
			unit: 'pt',
			stripAct: 'nib',
		}, 'width'),
		withIcon({
			id: 'water',
			kind: 'range',
			group: 'paint',
			label: 'Water',
			symbol: 'drop.fill',
			min: controls.water.min,
			max: controls.water.max,
			step: 0.01,
			default: controls.water.default,
			unit: '',
		}, 'water'),
		withIcon({
			id: 'load',
			kind: 'range',
			group: 'paint',
			label: 'Paint load',
			symbol: 'paintbrush.fill',
			min: controls.load.min,
			max: controls.load.max,
			step: 0.01,
			default: controls.load.default,
			unit: '',
		}, 'paint'),
		withIcon({
			id: 'flow',
			kind: 'range',
			group: 'paint',
			label: 'Flow',
			symbol: 'wind',
			min: controls.flow.min,
			max: controls.flow.max,
			step: 0.01,
			default: controls.flow.default,
			unit: '',
		}, 'sliders'),
		withIcon({
			id: 'bleed',
			kind: 'range',
			group: 'paint',
			label: 'Bleed',
			symbol: 'aqi.medium',
			min: controls.bleed.min,
			max: controls.bleed.max,
			step: 0.01,
			default: controls.bleed.default,
			unit: '',
		}, 'sliders'),
		withIcon({
			id: 'edge',
			kind: 'range',
			group: 'paint',
			label: 'Edge',
			symbol: 'circle.dashed',
			min: controls.edge.min,
			max: controls.edge.max,
			step: 0.01,
			default: controls.edge.default,
			unit: '',
		}, 'smooth'),
		withIcon({
			id: 'granulation',
			kind: 'range',
			group: 'paint',
			label: 'Granulation',
			symbol: 'circle.grid.3x3.fill',
			min: controls.granulation.min,
			max: controls.granulation.max,
			step: 0.01,
			default: controls.granulation.default,
			unit: '',
		}, 'sliders'),
		withIcon({
			id: 'dry',
			kind: 'range',
			group: 'paint',
			label: 'Drying',
			symbol: 'sun.max',
			min: controls.dry.min,
			max: controls.dry.max,
			step: 0.01,
			default: controls.dry.default,
			unit: '',
		}, 'sliders'),
		withIcon({
			id: 'angle',
			kind: 'range',
			group: 'paint',
			label: 'Brush angle',
			symbol: 'angle',
			min: controls.angle.min,
			max: controls.angle.max,
			step: 1,
			default: controls.angle.default,
			unit: 'deg',
		}, 'angle'),
		withIcon({
			id: 'firm',
			kind: 'toggle',
			group: 'paint',
			label: 'Firm',
			symbol: 'gauge.with.dots.needle.67percent',
			default: controls.firm.default,
		}, 'sliders'),
		withIcon({
			id: 'follow',
			kind: 'toggle',
			group: 'paint',
			label: 'Follow the stroke',
			symbol: 'location.north.line',
			default: controls.follow.default,
		}, 'turn'),
		withIcon({
			id: 'sample',
			kind: 'toggle',
			group: 'paint',
			label: 'Pick color',
			symbol: 'eyedropper',
			default: false,
			proRequired: true,
		}, 'dropper'),
		withIcon({
			id: 'set',
			kind: 'action',
			group: 'paint',
			label: 'Set',
			symbol: 'square.stack.3d.down.right',
			stripAct: 'paintSet',
		}, 'image'),
		withIcon({
			id: 'well',
			kind: 'action',
			group: 'paint',
			label: 'Mixing well',
			symbol: 'circle.grid.2x1',
		}, 'paint'),
		withIcon({
			id: 'undo',
			kind: 'action',
			group: 'history',
			label: 'Undo',
			symbol: 'arrow.uturn.backward',
		}, 'backward'),
		withIcon({
			id: 'redo',
			kind: 'action',
			group: 'history',
			label: 'Redo',
			symbol: 'arrow.uturn.forward',
		}, 'forward'),
		withIcon({
			id: 'clear',
			kind: 'action',
			group: 'history',
			label: 'Clear',
			symbol: 'trash',
		}, 'clear'),
		withIcon({
			id: 'new',
			kind: 'action',
			group: 'file',
			label: 'New',
			symbol: 'doc.badge.plus',
			proRequired: true,
		}, 'add'),
		withIcon({
			id: 'open',
			kind: 'action',
			group: 'file',
			label: 'Open',
			symbol: 'folder',
			proRequired: true,
		}, 'upload'),
		withIcon({
			id: 'save',
			kind: 'action',
			group: 'file',
			label: 'Save',
			symbol: 'square.and.arrow.down',
		}, 'download'),
		withIcon({
			id: 'share',
			kind: 'action',
			group: 'file',
			label: 'Share',
			symbol: 'square.and.arrow.up',
			proRequired: true,
		}, 'upload'),
		withIcon({
			id: 'timelapse',
			kind: 'action',
			group: 'file',
			label: 'Time-lapse',
			symbol: 'film',
			lockedAct: 'timelapse',
			proRequired: true,
		}, 'download'),
		withIcon({
			id: 'pro.buy',
			kind: 'action',
			group: 'pro',
			label: 'Get Watercolor Pro',
			symbol: 'sparkles',
		}, 'lock'),
		withIcon({
			id: 'pro.restore',
			kind: 'action',
			group: 'pro',
			label: 'Restore purchase',
			symbol: 'arrow.clockwise',
		}, 'unlock'),
	];

	return deepFreeze({
		version: 1,
		app: 'watercolor',
		freeCounts: {
			colors: watercolorFreeCounts(freeTier).colors,
			brushes: watercolorFreeCounts(freeTier).brushes,
		},
		groups,
		controls: controlEntries,
		options: {
			pigments: pigmentOptions,
			brushes: brushOptions,
			papers: paperOptions,
			strengths: strengthOptions,
			tools: toolOptions,
			drawTools: drawToolOptions,
		},
	});
}

export function watercolorControls(options) {
	return buildWatercolorControls(options);
}

export const WATERCOLOR_CONTROLS = buildWatercolorControls();
