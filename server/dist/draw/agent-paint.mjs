// SPDX-License-Identifier: AGPL-3.0-only
import { PaintSurface, PaintBrush, parseBrush, serializeBrush, createPaintPNGCodec, PAINT_BRUSH_CONTROLS, PAINT_DIP_FULL, paintSizeDefault, paintBrushRadiusOffset, paintBrushDip, paintBrushFeel, paintBrushHead } from './paint.mjs';
import { RAPIER_PAINT_BRUSHES, paintBrushById } from './brushes.mjs';
import {oilTimedArgs} from './oil-material.mjs';
import {admitPaintReplay, paintReplayFits, PAINT_REPLAY_MAX_BYTES} from './paint-history.mjs';
import {AGENT_PAINT_LIMITS, storedPaintPointCount} from './paint-limits.mjs';
import {PICTURE_EDGE} from '../images/limits.mjs';
export {PAINT_REPLAY_MAX_BYTES, paintReplayFits};
export {AGENT_PAINT_LIMITS};
import {canonicalJSON} from '../kit/ledger/data.mjs';
import {WaterSurface, waterReady} from './water.mjs';
import {sha256} from '../kit/ledger/hash.mjs';
import {sha256Yielding, sha256TextOffThread} from '../notes/integrity.mjs';
import {admitWaterActions, admitWaterPigment, waterPaperById, waterRadius, WATER_BRUSHES, WATER_STRENGTHS, WATER_PIGMENTS, WATER_PAPERS, WATER_TOOLS, WATER_CONTROLS, WATER_ACTION_MAX_POINTS, WATER_SOURCE_MAX_BYTES, WATER_TIP_MAX_PIXELS} from './water-data.mjs';
import {watercolorOrdered} from './watercolor-order.mjs';
import {encodePaintLayer} from './paint-layer-encoder.mjs';
import {GpuPaintSurface, paintGpuFits} from './paint-gpu.mjs';
import './paint-gpu-flat.mjs';
import './paint-gpu-wet.mjs';
import {oilGpuFits} from './oil-gpu.mjs';
let replayGpuDevice = null;
export function setPaintReplayGpu(device) { replayGpuDevice = device || null; }
export const agentStrokesUseOil = strokes => Array.isArray(strokes) && strokes.some(stroke => ['rapier/oil', 'rapier/acrylic'].includes(stroke?.brush));
export const agentStrokesUseFlat = strokes => Array.isArray(strokes) && strokes.some(stroke => ['rapier/flat', 'rapier/smudge'].includes(stroke?.brush));
const humanEntryUsesFlat = entry => entry.actor === 'human' && entry.gpu === true && entry.commands?.some(command => command.target === 'stroke' && entry.brushes?.some(row => row.id === command.brushId && row.definition?.rapier?.rapier_ribbon > 0));
export const paintReplayUsesFlat = replay => replay?.entries?.some(entry => !entry.removed && (entry.actor === 'agent' ? entry.gpu === true && agentStrokesUseFlat(entry.strokes) : humanEntryUsesFlat(entry))) || false;
export function requireFlatGpu(width, height, device = replayGpuDevice, sheetFault = null) {
 if (device?.paintLost || sheetFault) throw Object.assign(new Error('The Brushes GPU stopped.'), {code: 'BRUSHES_GPU_LOST'});
 if (device?.paintError) throw device.paintError;
 if (!device) throw Object.assign(new Error('Flat and Smudge need WebGPU.'), {code: 'BRUSHES_GPU_REQUIRED'});
 if (!paintGpuFits(device, width, height)) throw Object.assign(new Error('This paint sheet is too large for this device.'), {code: 'BRUSHES_GPU_SIZE'});
 return device;
}
const humanEntryUsesOil = entry => !entry.removed && entry.commands?.some(command => command.target === 'stroke' && entry.brushes?.some(row => row.id === command.brushId && row.definition?.rapier?.rapier_engine > 0));
export const paintReplayUsesOil = replay => replay?.entries?.some(entry => !entry.removed && (entry.actor === 'agent' ? agentStrokesUseOil(entry.strokes) : humanEntryUsesOil(entry))) || false;
export function requireOilGpu(width, height, device = replayGpuDevice, sheetFault = null) {
	if (device?.paintLost) throw Object.assign(new Error('The Oil GPU stopped.'), {code: 'OIL_GPU_LOST', cause: device.paintLost});
	if (device?.paintError) throw device.paintError;
	if (sheetFault) throw Object.assign(new Error('The GPU stopped.'), {code: 'paint_gpu_lost', cause: sheetFault});
	if (!device) throw Object.assign(new Error('Oil needs WebGPU.'), {code: 'OIL_GPU_REQUIRED'});
	if (!oilGpuFits(device, width, height)) throw Object.assign(new Error('This Oil sheet is too large for this device.'), {code: 'OIL_GPU_SIZE'});
	return device;
}
import {waterTextPaths,waterTracePaths} from './water-paths.mjs';
import {configurePaintRasterDecoder, decodePaintRaster, decodeNativePaintJXL, validatePaintRaster, createPaintRecompressor, portablePaintPNG, withSVGImage, rasterizeSVG, encodeOwnedPaintPNG, deflateOwnedPaintBytes, paintSVGEnvelope, unwrapPaintSVGEnvelope} from '../images/paint-raster.mjs';
export {configurePaintRasterDecoder, decodePaintRaster, decodeNativePaintJXL, validatePaintRaster, createPaintRecompressor, portablePaintPNG, withSVGImage, rasterizeSVG, encodeOwnedPaintPNG, deflateOwnedPaintBytes, paintSVGEnvelope, unwrapPaintSVGEnvelope};

export const AGENT_PAINT_GRAIN = 3;
const PAINT_SHEET_LIMITS = Object.freeze({pixels: 12000000, side: PICTURE_EDGE});
export const AGENT_PAINT_WET = Object.freeze({dryingTime: 1600, cell: 3, maxBytes: 64000000, film: true, filmGain: 0.55,
	flow: 0.55, pin: 1.2, bleed: 0.6, grain: 1, granulation: 0.2, tooth: 0.85, edgeDarkening: 1});
const HAND_PACE = 200;

const finite = n => typeof n === 'number' && Number.isFinite(n);
const unit = n => finite(n) && n >= 0 && n <= 1;
const HEX = /^#[0-9a-f]{6}$/i;
const sameScale = (a, b) => finite(a) && finite(b) && Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(a), Math.abs(b));
const cancelled = signal => { if (signal?.aborted) { const error = new Error('Painting canceled'); error.name = 'AbortError'; throw error; } };
const copy = value => structuredClone(value);

let waterSessionId;
const waterPublications = new Map();
export const waterSession = (scope = '') => (waterSessionId ??= 'water-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)) + (scope === '' ? '' : '-' + String(scope));
const waterJournalKey = replay => sha256(canonicalJSON(copy(replay)));
const rasterDigests = new Map();
const rasterDigest = raster => {
	let digest = rasterDigests.get(raster);
	if (digest === undefined) { digest = sha256(raster); rasterDigests.set(raster, digest); if (rasterDigests.size > 4) rasterDigests.delete(rasterDigests.keys().next().value); }
	return digest;
};
const waterPublicationKey = shape => rasterDigest(shape.raster) + ':' + waterJournalKey(shape.paint.replay);
const waterHeld = new Map();
const idle = typeof requestIdleCallback === 'function' ? run => requestIdleCallback(run, {timeout: 2000}) : run => setTimeout(run, 50);
const heldJournal = row => row.journal ??= sha256(canonicalJSON(JSON.parse(row.text)));
async function settleHeld(session) {
	const held = waterHeld.get(session);
	if (!held?.length || held.settling) return;
	held.settling = true;
	try {
		while (held.length && waterHeld.get(session) === held) {
			const row = held[0], {raster} = row;
			let digest = rasterDigests.get(raster);
			if (digest === undefined) {
				digest = await sha256TextOffThread(raster) ?? await sha256Yielding(new TextEncoder().encode(raster), {subtle: null});
				rasterDigests.set(raster, digest); if (rasterDigests.size > 4) rasterDigests.delete(rasterDigests.keys().next().value);
			}
			if (waterHeld.get(session) !== held) return;
			if (row.journal === undefined) {
				const canonical = canonicalJSON(JSON.parse(row.text));
				row.journal = await sha256TextOffThread(canonical) ?? await sha256Yielding(new TextEncoder().encode(canonical), {subtle: null});
				if (waterHeld.get(session) !== held) return;
			}
			waterPublications.get(session)?.add(digest + ':' + row.journal);
			held.shift();
		}
	} finally { held.settling = false; }
}
export function rememberWaterPainting(shape, session = waterSession()) {
	const replay = shape?.paint?.replay;
	if (shape?.paint?.mode !== 'water' || replay?.session !== session || typeof shape.raster !== 'string') return false;
	let rows = waterPublications.get(session);
	if (!rows) waterPublications.set(session, rows = new Set());
	let held = waterHeld.get(session);
	if (!held) waterHeld.set(session, held = []);
	held.push({raster: shape.raster, text: JSON.stringify(replay), journal: undefined});
	if (!held.settling) idle(() => void settleHeld(session));
	return true;
}
export function waterPaintingIsLive(shape, session = waterSession()) {
	const replay = shape?.paint?.replay;
	if (typeof shape?.raster !== 'string' || replay?.session !== session) return false;
	const rows = waterHeld.get(session)?.filter(row => row.raster === shape.raster);
	if (rows?.length) {
		const text = JSON.stringify(replay);
		if (rows.some(row => row.text === text)) return true;
		const journal = waterJournalKey(replay);
		if (rows.some(row => heldJournal(row) === journal)) return true;
	}
	return waterPublications.get(session)?.has(waterPublicationKey(shape)) === true;
}
export function forgetWaterSession(session) { waterPublications.delete(session); waterHeld.delete(session); }

export function agentPaintBrushRegistry() {
	return {modes: ['paint', 'water'], limits: {paint: {...AGENT_PAINT_LIMITS}, water: {pointsPerAction: WATER_ACTION_MAX_POINTS, retainedSourceBytes: WATER_SOURCE_MAX_BYTES, tipPixels: WATER_TIP_MAX_PIXELS, sheetPixels: PAINT_SHEET_LIMITS.pixels, sheetSidePixels: PAINT_SHEET_LIMITS.side, newLayerPixelsPerUnit: AGENT_PAINT_GRAIN}}, controls: {...PAINT_BRUSH_CONTROLS, modes:{water:WATER_CONTROLS}}, brushes: [...RAPIER_PAINT_BRUSHES.filter(entry => entry.selectable !== false).map(entry => ({id: entry.id, name: entry.name, mode: 'paint', kind: entry.myb.settings.rapier_op?.base_value ? 'material' : 'brush', size: paintSizeDefault(entry.id), pigment: (entry.myb.settings.paint_mode?.base_value ?? 1) > 0})), ...WATER_BRUSHES.map(({id,name,size,water,load,description}) => ({id,name,size,water,load,description,mode:'water'}))], tools: WATER_TOOLS, papers: WATER_PAPERS.map(({id,name})=>({id,name})), pigments: watercolorOrdered(WATER_PIGMENTS).map(({id,name,colour})=>({id,name,colour})), strengths: WATER_STRENGTHS.map(({id,name,load,water})=>({id,name,load,water})), actions: WATER_AGENT_ACTIONS, figure: {kind: 'paint', mode: 'water', seed: 1, paper: 'cold-press', actions: [WATER_AGENT_ACTIONS.stroke]}};
}

const WATER_AGENT_ACTIONS = Object.freeze({
 stroke:{kind:'stroke',brush:'water/round',pigment:'ultramarine',controls:{size:44,water:.68,load:.65},paths:[[[10,10,.65,0],[30,20,.65,12]]]},
 water:{kind:'stroke',tool:'water',paths:[[[10,10,.65,0],[30,20,.65,12]]]},
 lift:{kind:'stroke',tool:'lift',paths:[[[10,10,.65,0],[30,20,.65,12]]]},
 dry:{kind:'dry'},fill:{kind:'fill',at:[10,10],pigment:'hansa-yellow',tolerance:.12},
 text:{kind:'text',text:'Water',at:[10,10],textSize:48,set:'water-hand',brush:'water/round',pigment:'ultramarine'},
 trace:{kind:'trace',shapeId:'inspected-shape-id',brush:'water/round',pigment:'ultramarine'},
 paper:{kind:'paper',paper:'rough'},advance:{kind:'advance',ticks:60},
 tip:{kind:'tip',brush:{brush:'water/own-stamp',tip:{width:2,height:2,mask:[255,128,128,255]}}}
});

function agentStrokeFault(raw, stored) {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return '';
	const entry = typeof raw.brush === 'string' && paintBrushById(raw.brush);
	if (!entry || !stored && entry.selectable === false) return 'brush';
	if (typeof raw.colour !== 'string' || !HEX.test(raw.colour)) return 'colour';
	if (raw.size != null && !(finite(raw.size) && raw.size >= 0 && raw.size <= 100)) return 'size';
	if (raw.pigment != null && typeof raw.pigment !== 'boolean') return 'pigment';
	if (raw.stabilisation != null && !unit(raw.stabilisation)) return 'stabilisation';
	if (raw.response != null && !(finite(raw.response) && raw.response >= .5 && raw.response <= 2)) return 'response';
	if (raw.load != null && !unit(raw.load)) return 'load';
	if (raw.water != null && !unit(raw.water)) return 'water';
	if (raw.angle != null && !(finite(raw.angle) && raw.angle >= 0 && raw.angle <= 179)) return 'angle';
	if (raw.follow != null && typeof raw.follow !== 'boolean') return 'follow';
	if (raw.erase != null && typeof raw.erase !== 'boolean') return 'erase';
	if (!Array.isArray(raw.points) || raw.points.length < 1 ||
		(stored ? storedPaintPointCount(raw.points) : raw.points.length) > AGENT_PAINT_LIMITS.points) return 'points';
	for (const p of raw.points)
		if (!Array.isArray(p) || p.length < 2 || p.length > 3 || !finite(p[0]) || !finite(p[1]) || Math.abs(p[0]) > 1e6 || Math.abs(p[1]) > 1e6 || p.length === 3 && !unit(p[2])) return 'points';
	return null;
}
export function admitAgentStroke(raw, stored = false) {
	if (agentStrokeFault(raw, stored) !== null) return null;
	const entry = paintBrushById(raw.brush), points = raw.points.map(p => p.length === 3 ? [p[0], p[1], p[2]] : [p[0], p[1]]);
	const stroke = {brush: entry.id, colour: raw.colour.toLowerCase(), size: raw.size ?? paintSizeDefault(entry.id), angle: raw.angle ?? 45, follow: raw.follow ?? false, erase: raw.erase ?? false, points};
	for (const key of ['pigment', 'stabilisation', 'response']) if (raw[key] != null) stroke[key] = raw[key];
	if (raw.load != null && raw.load < PAINT_DIP_FULL) stroke.load = raw.load;
	if (raw.water != null && raw.water > 0.005) stroke.water = raw.water;
	return stroke;
}
const STROKE_FAULT_HINTS = {
	'': 'Each stroke is an object with brush, colour, an optional size and points.',
	brush: 'Use a brush id from read {guide:"water"}, for example dieterle/round-1.',
	colour: 'Set colour to a 6-digit hex color such as #2b5b84.',
	size: 'Use a size from 0 to 100, or omit it for the brush default.',
	pigment: 'Set pigment to true or false, or omit it.',
	stabilisation: 'Use a number from 0 to 1, or omit it.',
	response: 'Use a response from 0.5 to 2, or omit it.',
	load: 'Use a load from 0 to 1, or omit it.',
	water: 'Use water from 0 to 1, or omit it.',
	angle: 'Use an angle from 0 to 179, or omit it.',
	follow: 'Set follow to true or false, or omit it.',
	erase: 'Set erase to true or false, or omit it.',
	points: 'Give 1 to ' + AGENT_PAINT_LIMITS.points + ' points, each [x,y] or [x,y,pressure] with pressure from 0 to 1.',
};
export function agentStrokesFault(raw, prefix = 'strokes', stored = false) {
	if (!Array.isArray(raw) || !raw.length || raw.length > AGENT_PAINT_LIMITS.strokes) return {field: prefix, hint: 'Send 1 to ' + AGENT_PAINT_LIMITS.strokes + ' strokes.'};
	for (const [index, stroke] of raw.entries()) {
		const fault = agentStrokeFault(stroke, stored);
		if (fault !== null) return {field: prefix + '[' + index + ']' + (fault ? '.' + fault : ''), hint: STROKE_FAULT_HINTS[fault] || 'Read read {guide:"water"} for this stroke field.'};
	}
	if (raw.reduce((n, s) => n + (stored ? storedPaintPointCount(s.points) : s.points.length), 0) > AGENT_PAINT_LIMITS.total) return {field: prefix, hint: 'Send at most ' + AGENT_PAINT_LIMITS.total + ' points across all strokes.'};
	return null;
}
export function admitAgentStrokes(raw, stored = false) {
	if (agentStrokesFault(raw, 'strokes', stored)) return null;
	return raw.map(stroke => admitAgentStroke(stroke, stored));
}

function prepareAgentStrokes(raw) {
	const strokes = admitAgentStrokes(raw);
	if (!strokes) return null;
	for (const stroke of strokes) stroke.points.unshift(stroke.points[0].slice());
	return admitAgentStrokes(strokes, true);
}

function brushFor(stroke) {
	const def = paintBrushFeel(paintBrushDip(parseBrush(paintBrushById(stroke.brush).myb), stroke.load, stroke.water), stroke);
	return {def, logRadius: def.settings[3].base + paintBrushRadiusOffset(stroke.size)};
}
const colourOf = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);

export function agentPaintFrame(strokes) {
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, reach = 1;
	for (const stroke of strokes) {
		reach = Math.max(reach, 2.5 * Math.exp(brushFor(stroke).logRadius) / AGENT_PAINT_GRAIN + 2);
		for (const [x, y] of stroke.points) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
	}
	const x = x0 - reach, y = y0 - reach, w = Math.ceil((x1 - x0 + 2 * reach) * AGENT_PAINT_GRAIN), h = Math.ceil((y1 - y0 + 2 * reach) * AGENT_PAINT_GRAIN);
	return w > AGENT_PAINT_LIMITS.side || h > AGENT_PAINT_LIMITS.side ? null : {x, y, w, h};
}

export class AgentPaintRun {
	constructor(strokes, frame = agentPaintFrame(strokes), seed = 1, {pixels = null, offset = [0, 0], scale = AGENT_PAINT_GRAIN, deferSettle = false, gpu = true} = {}) {
		this.flatGpu = gpu && agentStrokesUseFlat(strokes);
		const device = agentStrokesUseOil(strokes) ? requireOilGpu(frame.w, frame.h) : this.flatGpu ? requireFlatGpu(frame.w, frame.h) : null;
		this.strokes = strokes; this.frame = frame; this.seed = seed;
		this.surface = new PaintSurface(frame.w, frame.h, {wet: AGENT_PAINT_WET});
		this.surface.paper = null; this.scale = scale; this.surface.scale = scale / AGENT_PAINT_GRAIN;
		this.surface.toothOX = -offset[0]; this.surface.toothOY = -offset[1];
		if (pixels) this.surface.fromRGBA8(pixels.data, pixels.width, pixels.height, offset[0], offset[1]);
		this.deferSettle = deferSettle; this.settling = null;
		this.stroke = 0; this.point = 0; this.brush = null; this.motion = null;
		this.gpu = device ? new GpuPaintSurface(device, this.surface) : null; this.needsGpuSettle = false;
	}
	get done() { return this.stroke >= this.strokes.length; }
	run(until = () => false) {
		const g = AGENT_PAINT_GRAIN, {x: ox, y: oy} = this.frame;
		let laid = 0;
		while (!this.done) {
			const stroke = this.strokes[this.stroke];
			if (!this.brush) {
				const {def, logRadius} = brushFor(stroke), [r, gr, b] = colourOf(stroke.colour);
				if (this.gpu?.stroke) { this.needsGpuSettle = true; break; }
				this.brush = new PaintBrush(def);
				this.brush.seed(this.seed + this.stroke);
				this.brush.setColor(r, gr, b, true);
				this.brush.setBaseValue('radius_logarithmic', logRadius);
				const head = paintBrushHead(stroke, !!def.rapier?.rapier_op);
				this.brush.setHead(head.held, head.clear);
				this.brush.reset(); this.brush.newStroke();
			}
			const points = stroke.points;
			if (until(this.stroke, this.point)) return laid;
			if (!this.motion) {
				const p = points[Math.min(this.point, points.length - 1)], q = points[this.point - 1];
				const lifting = this.point === points.length;
				const dt = lifting ? .016 : q ? Math.min(5, Math.max(.0001, Math.hypot(p[0] - q[0], p[1] - q[1]) / HAND_PACE)) : .0001;
				let target = this.surface;
				if (this.brush.oilEngine && !this.brush.erasing) {
					requireOilGpu(this.surface.width, this.surface.height, this.gpu?.device ?? null, this.gpu?.lost);
					if (!lifting && (p[2] ?? .6) > 0 && !this.brush.oilStroke && this.gpu.stroke) { this.needsGpuSettle = true; break; }
					if (this.surface.wetState) this.surface.settleWet();
					this.gpu.attach(this.surface); this.gpu.open(); target = this.gpu; this.gpuOwner = 'oil';
				}
				if (this.flatGpu && this.brush.rapier?.rapier_ribbon > 0) {
					requireFlatGpu(this.surface.width, this.surface.height, this.gpu?.device ?? null, this.gpu?.lost);
					if (this.surface.wetState) this.surface.settleWet();
					this.gpu.attach(this.surface); this.gpu.open(); target = this.gpu; this.gpuOwner = 'brushes';
				}
				this.motion = this.brush.strokeToWork(target, (p[0] - ox) * g, (p[1] - oy) * g, lifting ? 0 : p[2] ?? .6, 0, 0, dt, 1, 0, 0, true);
			}
			if (!this.motion.next().done) continue;
			this.motion = null;
			if (this.point < points.length) { this.point++; laid++; }
			else { this.stroke++; this.point = 0; this.brush = null; }
		}
		if (!this.deferSettle) this.finishSlice(Infinity);
		return laid;
	}
	async settleGpu() {
		if (this.gpu?.stroke) {
			try { await this.gpu.settle(); }
			catch (error) {
				if (error?.code === 'paint_gpu_lost' && this.gpu.device.paintLost) {
					const flat = this.gpuOwner === 'brushes';
					throw Object.assign(new Error(flat ? 'The Brushes GPU stopped.' : 'The Oil GPU stopped.'), {code: flat ? 'BRUSHES_GPU_LOST' : 'OIL_GPU_LOST', cause: error});
				}
				throw error;
			}
		}
		this.needsGpuSettle = false;
	}
	disposeGpu() { this.gpu?.destroy(); this.gpu = null; }
	finishSlice(until = Infinity, steps = Infinity) {
		if (!this.done) return false;
		if (!this.settling && this.surface.wetState) { this.surface.wetPending = 0; this.settling = this.surface._settleWetWork(); }
		while (this.settling && performance.now() < until && steps-- > 0) if (this.settling.next().done) this.settling = null;
		return !this.settling;
	}
}

export function prepareAgentPainting(raw, seed = 1, options = {}) {
	cancelled(options.signal);
	const admitted = prepareAgentStrokes(raw), frame = admitted && agentPaintFrame(admitted);
	if (!frame || !Number.isInteger(seed) || seed < 0 || seed > 0x7fffffff) return null;
	const strokes = admitted.map(s => ({...s, points: s.points.map(p => [round(p[0] - frame.x), round(p[1] - frame.y), ...p.slice(2)])}));
	return {frame, run: new AgentPaintRun(strokes, {x: 0, y: 0, w: frame.w, h: frame.h}, seed), options};
}

function layerMap(target, side = AGENT_PAINT_LIMITS.side) {
	const geom = target?.geom, px = target?.paint?.px, scale = target?.paint?.scale;
	if (!geom || !Array.isArray(px) || px.length !== 2 || !px.every(n => Number.isInteger(n) && n > 0 && n <= side) || px[0] * px[1] > 12000000 || !(finite(scale) && scale > 0 && scale <= 16)) return null;
	let corners = geom.p;
	if (!corners) {
		if (![geom.cx, geom.cy, geom.w, geom.h, geom.rot ?? 0].every(finite) || geom.w <= 0 || geom.h <= 0) return null;
		const a = (geom.rot || 0) * Math.PI / 180, cs = Math.cos(a), sn = Math.sin(a);
		corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => [geom.cx + x * geom.w / 2 * cs - y * geom.h / 2 * sn, geom.cy + x * geom.w / 2 * sn + y * geom.h / 2 * cs]);
	}
	if (!Array.isArray(corners) || corners.length !== 4 || !corners.every(p => Array.isArray(p) && p.length === 2 && p.every(finite))) return null;
	const [c0, c1, c2, c3] = corners, ux = (c1[0] - c0[0]) / px[0], uy = (c1[1] - c0[1]) / px[0], vx = (c3[0] - c0[0]) / px[1], vy = (c3[1] - c0[1]) / px[1], det = ux * vy - uy * vx;
	if (!finite(det) || Math.abs(det) < 1e-12 || Math.hypot(c2[0] - c1[0] - c3[0] + c0[0], c2[1] - c1[1] - c3[1] + c0[1]) > 1e-6) return null;
	return {px, scale, at: (x, y) => [c0[0] + x * ux + y * vx, c0[1] + x * uy + y * vy],
		local: ([x, y, ...rest]) => [((x - c0[0]) * vy - (y - c0[1]) * vx) / det / scale, ((y - c0[1]) * ux - (x - c0[0]) * uy) / det / scale, ...rest]};
}

export async function prepareAgentLayerPainting(raw, target, seed = 1, options = {}) {
	cancelled(options.signal);
	if(target?.paint?.mode==='water')throw Object.assign(new Error('Use Water for this layer, or paint on a new layer.'),{code:'paint_mode_mismatch'});
	const admitted = prepareAgentStrokes(raw), map = layerMap(target);
	if (!admitted || !map || !Number.isInteger(seed) || seed < 0 || seed > 0x7fffffff || typeof target.raster !== 'string') return null;
	const pixels = await decodePaintRaster(target.raster, options);
	cancelled(options.signal);
	if (!pixels || pixels.width !== map.px[0] || pixels.height !== map.px[1]) return null;
	const local = admitted.map(s => ({...s, points: s.points.map(map.local)}));
	if (local.some(s => s.points.some(p => !finite(p[0]) || !finite(p[1]) || Math.abs(p[0]) > 1e6 || Math.abs(p[1]) > 1e6))) return null;
	const bounds = agentPaintFrame(local);
	if (!bounds) return null;
	const left = Math.max(0, Math.ceil(-bounds.x * map.scale)), top = Math.max(0, Math.ceil(-bounds.y * map.scale));
	const right = Math.max(0, Math.ceil((bounds.x + bounds.w / AGENT_PAINT_GRAIN) * map.scale - pixels.width)), bottom = Math.max(0, Math.ceil((bounds.y + bounds.h / AGENT_PAINT_GRAIN) * map.scale - pixels.height));
	const frame = {x: 0, y: 0, w: pixels.width + left + right, h: pixels.height + top + bottom};
	if (frame.w > AGENT_PAINT_LIMITS.side || frame.h > AGENT_PAINT_LIMITS.side) return null;
	const grow = [left, top, right, bottom], strokes = local.map(s => ({...s, points: s.points.map(([x, y, ...p]) => [round(x + left / map.scale), round(y + top / map.scale), ...p])}));
	const geom = grow.some(Boolean) ? {p: [[-left, -top], [pixels.width + right, -top], [pixels.width + right, pixels.height + bottom], [-left, pixels.height + bottom]].map(p => map.at(...p))} : copy(target.geom);
	const replay = target.paint.replay == null ? {baseRaster: target.raster, px: map.px.slice(), scale: map.scale, entries: []} : admitPaintReplay(target.paint.replay);
	if (!replay) return null;
	if (target.paint.replay != null) {
		const sheet = replayPaintSheet(replay);
		if (!sheet || sheet.px[0] !== pixels.width || sheet.px[1] !== pixels.height || !sameScale(sheet.scale, map.scale)) return null;
		const expected = await replayPaintEntries(replay, {...options, onProgress: undefined});
		if (!samePixels(pixels, expected)) return null;
	}
	return {frame, target, geom, grow, replay, options, run: new AgentPaintRun(strokes, frame, seed, {pixels, offset: [left, top], scale: map.scale})};
}

export async function encodeAgentPainting(prepared) {
	const {run, frame, target, options = {}} = prepared, {strokes, seed} = run;
	cancelled(options.signal);
	await run.settleGpu();
	if (!run.done || run.settling || run.surface.wetState) throw new Error('An agent painting must finish before encoding');
	const total = strokes.reduce((n, stroke) => n + stroke.points.length, 0);
	options.onProgress?.({phase: 'encoding', completed: total, total});
	const px = run.surface.toRGBA8();
	if (!target && !px.data.some((v, i) => i % 4 === 3 && v)) return null;
	const raster = await encodePaintRaster(px, options), w = frame.w / AGENT_PAINT_GRAIN, h = frame.h / AGENT_PAINT_GRAIN;
	cancelled(options.signal);
	const replay = prepared.replay || {baseRaster: null, px: [frame.w, frame.h], scale: run.scale, entries: []};
	const contribution = typeof options.contribution === 'string' ? options.contribution : 'paint-' + seed + '-' + (replay.entries.length + 1);
	const entry = {id: contribution, actor: 'agent', strokes, seed, px: [frame.w, frame.h], scale: run.scale, grow: prepared.grow || [0, 0, 0, 0], ...(run.flatGpu ? {gpu: true} : {})};
	if (replay.entries.some(row => row.id === contribution)) throw new Error('Paint contribution is already present');
	const grown = {...replay, entries: [...replay.entries, entry]};
	if (!paintReplayFits(grown)) throw paintHistoryFull();
	const paint = {...(target?.paint || {}), brush: strokes[0].brush, px: [frame.w, frame.h], scale: run.scale, strokes, seed, replay: grown};
	return {...(target || {}), recognized: 'paint', geom: prepared.geom || {cx: frame.x + w / 2, cy: frame.y + h / 2, w, h}, raster, paint};
}
export async function paintAgentStrokes(raw, seed = 1, target = null, options = {}) {
	if (options.mode === 'water') return paintAgentWater(options.actions ?? raw, seed, target, options);
	if (target?.paint?.mode === 'water') throw Object.assign(new Error('Use Water for this layer, or paint on a new layer.'), {code: 'paint_mode_mismatch'});
	const prepared = target ? await prepareAgentLayerPainting(raw, target, seed, options) : prepareAgentPainting(raw, seed, options);
	if (!prepared) return null;
	try { await finishRun(prepared.run, options); return await encodeAgentPainting(prepared); }
	finally { prepared.run.disposeGpu(); }
}
const round = n => Math.round(n * 1000) / 1000;
export function agentPaintReplayPlan(paint) {
	if (paint?.mode === 'water') return waterReplayPlan(paint);
	const strokes = admitAgentStrokes(paint?.strokes, true), px = paint?.px;
	if (!strokes || !Array.isArray(px) || px.length !== 2 || !px.every(n => Number.isInteger(n) && n >= 1 && n <= AGENT_PAINT_LIMITS.side)) return null;
	const replay = admitPaintReplay(paint.replay), last = replay?.entries.at(-1), sheet = replay && replayPaintSheet(replay);
	if (!last || last.actor !== 'agent' || last.removed || !sheet || sheet.px[0] !== px[0] || sheet.px[1] !== px[1] || last.px[0] !== px[0] || last.px[1] !== px[1] || replay.views?.some(view => view.at === replay.entries.length) || !sameScale(sheet.scale, paint.scale) || JSON.stringify(admitAgentStrokes(last.strokes, true)) !== JSON.stringify(strokes) || last.seed !== paint.seed) return null;
	return {strokes, frame: {x: 0, y: 0, w: px[0], h: px[1]}, seed: paint.seed, scale: paint.scale, replay};
}
export async function agentPaintReplayRun(paint) {
	if(paint?.mode==='water') {
		const plan=waterReplayPlan(paint);if(!plan)return null;
		const last=plan.replay.entries.at(-1),prior=last.resume?{...plan.replay,baseRaster:last.resume.raster,px:last.resume.px.slice(),scale:last.resume.scale,paper:last.resume.paper,entries:[],views:[]}:{...plan.replay,entries:plan.replay.entries.slice(0,-1)};
		const restored=await replayPaintEntries(prior,{surface:true,seed:plan.seed}),surface=restored.surface;
		try {
			await surface.reframe(plan.frame.w,plan.frame.h,last.grow[0]-restored.crop[0],last.grow[1]-restored.crop[1]);
			return new AgentWaterReplayRun({...plan,actions:waterActionsInFrame(plan.actions,surface)},surface);
		} catch(error) {surface.dispose();throw error;}
	}
	const plan = agentPaintReplayPlan(paint);
	if (!plan) return null;
	const prior = {...plan.replay, entries: plan.replay.entries.slice(0, -1)}, last = plan.replay.entries.at(-1);
	const pixels = await replayPaintEntries(prior);
	return new AgentPaintRun(plan.strokes, plan.frame, plan.seed, {pixels, offset: last.grow.slice(0, 2), scale: plan.scale, gpu: last.gpu === true});
}

function replayBrushDefinition(definition) {
	try {
		const parsed = parseBrush(serializeBrush(definition));
		const material = value => Object.fromEntries(['settings', 'rapier', 'wet', 'wetInputs', 'tool'].filter(key => value[key] != null).map(key => [key, value[key]]));
		return canonicalJSON(material(parsed)) === canonicalJSON(material(definition)) ? parsed : null;
	} catch (_) { return null; }
}

function replayPaintSheet(replay) {
	let px = replay.px.slice(), scale = replay.scale, live = null, viewIndex = 0;
	for (let index = 0; index <= replay.entries.length; index++) {
		const view = replay.views?.[viewIndex];
		if (view?.at === index) {
			const [x0, y0, x1, y1] = view.crop;
			if (x1 >= px[0] || y1 >= px[1]) return null;
			px = [x1 - x0 + 1, y1 - y0 + 1]; live = null; viewIndex++;
		}
		const entry = replay.entries[index];
		if (!entry) break;
		if(entry.resume){if(entry.mode!=='water'||entry.resume.px.some((value,i)=>value!==px[i])||!sameScale(entry.resume.scale,scale))return null;live=null;}
		if (entry.actor === 'agent') {
			const [left, top, right, bottom] = entry.grow;
			px = [px[0] + left + right, px[1] + top + bottom];
			if (!boundedSheet(...px) || px[0] !== entry.px[0] || px[1] !== entry.px[1] || !sameScale(scale, entry.scale)) return null;
			live = null;
			continue;
		}
		const sheet = entry.sheet;
		if (entry.mode !== 'water' && entry.brushes.some(brush => !replayBrushDefinition(brush.definition))) return null;
		if (!live || live.id !== sheet.id) {
			if (sheet.offset[0] < 0 || sheet.offset[1] < 0 || sheet.offset[0] + px[0] > sheet.width || sheet.offset[1] + px[1] > sheet.height) return null;
			live = {id: sheet.id, width: sheet.width, height: sheet.height, scale: sheet.scale ?? scale / AGENT_PAINT_GRAIN};
		}
		for (const command of entry.commands || []) if (command.target === 'surface') {
			const args = command.args;
			if (command.method === 'grow') {
				if (args.length !== 4 || args.some(n => !Number.isSafeInteger(n) || n < 0)) return null;
				live.width += args[0] + args[2]; live.height += args[1] + args[3];
				if (!boundedSheet(live.width, live.height)) return null;
			} else if (command.method === 'set' && args[0] === 'scale') {
				if (!(finite(args[1]) && args[1] > 0 && args[1] <= 16)) return null;
				live.scale = args[1];
			}
		}
		const [x0, y0, x1, y1] = entry.crop;
		if (x1 >= live.width || y1 >= live.height) return null;
		px = [x1 - x0 + 1, y1 - y0 + 1]; scale = live.scale * AGENT_PAINT_GRAIN;
	}
	return {px, scale};
}

export function cropPaintReplay(raw, crop) {
	const replay = admitPaintReplay(raw), sheet = replay && replayPaintSheet(replay);
	if (!sheet || !Array.isArray(crop) || crop.length !== 4 || crop.some(n => !Number.isSafeInteger(n) || n < 0) || crop[2] < crop[0] || crop[3] < crop[1] || crop[2] >= sheet.px[0] || crop[3] >= sheet.px[1]) return null;
	const views = replay.views ? replay.views.map(view => ({at: view.at, crop: view.crop.slice()})) : [];
	const at = replay.entries.length, last = views.at(-1);
	if (last?.at === at) last.crop = [last.crop[0] + crop[0], last.crop[1] + crop[1], last.crop[0] + crop[2], last.crop[1] + crop[3]];
	else views.push({at, crop: crop.slice()});
	return {...replay, views};
}

export function agentPaintSheetHolds(paint) {
	if (paint?.mode === 'water' && paint.replay == null) return Array.isArray(paint.px) && paint.px.length === 2 && boundedSheet(...paint.px) && finite(paint.scale) && paint.scale > 0 && paint.scale <= 16 && !!waterPaperById(paint.paper);
	if (paint?.strokes != null) return !!agentPaintReplayPlan(paint);
	const replay = admitPaintReplay(paint?.replay), sheet = replay && replayPaintSheet(replay);
	return !!sheet && Array.isArray(paint.px) && paint.px.length === 2 && sheet.px[0] === paint.px[0] && sheet.px[1] === paint.px[1] && sameScale(sheet.scale, paint.scale);
}

const yieldPainting = () => new Promise(resolve => setTimeout(resolve, 0));
const boundedSheet = (width, height) => Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0 && width <= PAINT_SHEET_LIMITS.side && height <= PAINT_SHEET_LIMITS.side && width * height <= PAINT_SHEET_LIMITS.pixels;
const samePixels = (a, b) => !!a && !!b && a.width === b.width && a.height === b.height && a.data.length === b.data.length && a.data.every((value, i) => value === b.data[i]);
function cropPaintPixels(pixels, [x0, y0, x1, y1]) {
	if (x1 >= pixels.width || y1 >= pixels.height) throw new Error('The paint replay crop leaves its material');
	const width = x1 - x0 + 1, height = y1 - y0 + 1, data = new Uint8ClampedArray(width * height * 4);
	for (let y = 0; y < height; y++) data.set(pixels.data.subarray(((y0 + y) * pixels.width + x0) * 4, ((y0 + y) * pixels.width + x1 + 1) * 4), y * width * 4);
	return {width, height, data};
}
async function finishRun(run, {signal, onProgress} = {}) {
	run.deferSettle = true;
	const total = run.strokes.reduce((n, stroke) => n + stroke.points.length, 0);
	while (!run.done) {
		cancelled(signal);
		const start = performance.now(); let samples = 0;
		run.run(() => samples++ >= (signal ? 1 : 8) || performance.now() - start >= 12);
		if (run.needsGpuSettle) await run.settleGpu();
		const completed = run.strokes.slice(0, run.stroke).reduce((n, stroke) => n + stroke.points.length, 0) + run.point;
		if (run.done || completed < total) onProgress?.({phase: 'painting', completed, total, stroke: run.stroke, point: run.point, strokes: run.strokes.length});
		if (!run.done) await yieldPainting();
	}
	await run.settleGpu();
	while (!run.finishSlice(performance.now() + 12, 64)) { cancelled(signal); await yieldPainting(); }
	cancelled(signal);
}

export function replayPaintPixels(replay, options = {}) { const admitted = admitPaintReplay(replay); if (!admitted) throw new Error('Invalid paint replay'); return replayPaintEntries(admitted, options); }
async function replayPaintEntries(replay, options = {}) {
	cancelled(options.signal);
	checkPaintReplayGpu(replay);
	if(replay.mode==='water'&&!options.observeWater){
		const at=replay.entries.findLastIndex(entry=>entry.resume);
		if(at>=0){const {resume,...first}=replay.entries[at];replay={...replay,baseRaster:resume.raster,px:resume.px.slice(),scale:resume.scale,paper:resume.paper,entries:[first,...replay.entries.slice(at+1)],views:(replay.views||[]).filter(view=>view.at>at).map(view=>({...view,at:view.at-at}))};}
	}
	let pixels = replay.baseRaster === null ? {width:replay.px[0],height:replay.px[1],data:new Uint8ClampedArray(replay.px[0]*replay.px[1]*4)} : await decodePaintRaster(replay.baseRaster, options), live = null, brushes = new Map();
	if (!pixels || pixels.width !== replay.px[0] || pixels.height !== replay.px[1]) throw new Error('The paint replay base does not match its raster');
	if (options.requireEmptyBase === true && pixels.data.some(value => value !== 0)) throw new Error('The new paint layer has unrecorded base material');
	let turn = performance.now(), viewIndex = 0, waterPaper = replay.paper, retainedSurface = null;
	const gpuSheets = [];
	try {
	for (let index = 0; index <= replay.entries.length; index++) {
		cancelled(options.signal);
		const view = replay.views?.[viewIndex];
		if (view?.at === index) {
			pixels = cropPaintPixels(pixels, view.crop);
			if (live?.water) {
				await live.surface.reframe(pixels.width,pixels.height,-live.crop[0]-view.crop[0],-live.crop[1]-view.crop[1]);
				live={surface:live.surface,water:true,crop:[0,0,pixels.width-1,pixels.height-1]};
			} else live=null;
			brushes = new Map(); viewIndex++;
		}
		const entry = replay.entries[index];
		if (!entry) break;
		if(entry.resume){
			if(live?.water)live.surface.dispose();live=null;brushes=new Map();
			pixels=await decodePaintRaster(entry.resume.raster,options);
			if(!pixels||pixels.width!==entry.resume.px[0]||pixels.height!==entry.resume.px[1])throw new Error('The saved Water boundary does not match its pixels');
			waterPaper=entry.resume.paper;
		}
		if (entry.mode === 'water') {
			if (entry.actor === 'agent') {
				const [left,top,right,bottom]=entry.grow, width=pixels.width+left+right, height=pixels.height+top+bottom;
				if (!boundedSheet(width,height) || width!==entry.px[0] || height!==entry.px[1]) throw new Error('The Water replay sheet does not match its growth');
				if(live?.water) await live.surface.reframe(width,height,left-live.crop[0],top-live.crop[1]);
				else {
					const surface=await waterSurface(width,height,entry.scale,waterPaper || entry.paper,entry.seed,undefined,null,options.maxBytes);
					live={surface,water:true};
					if(replay.baseRaster!==null || index>0)await surface.fromRGBA8(pixels.data,pixels.width,pixels.height,left,top);
				}
				live.id=null;live.crop=[0,0,width-1,height-1];
				const actions=entry.removed?entry.actions.filter(action=>action.kind==='tip'):entry.actions;
				await options.onWaterEntry?.({surface:live.surface,index});
				await applyWaterActions(live.surface,waterActionsInFrame(actions,live.surface),{...options,entryIndex:index,replayFrames:true,frameOffset:live.surface.origin.slice()});
				pixels=await live.surface.toRGBA8();waterPaper=live.surface.paperId;brushes=new Map();
			} else {
				const sheet=entry.sheet;
				if(!live || live.id!==sheet.id || !live.water) {
					if(live?.water) await live.surface.reframe(sheet.width,sheet.height,sheet.offset[0]-live.crop[0],sheet.offset[1]-live.crop[1]);
					else {
						const surface=await waterSurface(sheet.width,sheet.height,sheet.scale*AGENT_PAINT_GRAIN,waterPaper || sheet.options.paper,sheet.waterFrame?.seed??sheet.options.seed,sheet.waterFrame?.origin,sheet.waterFrame,options.maxBytes);
						live={surface,water:true};
						if(replay.baseRaster!==null || index>0)await surface.fromRGBA8(pixels.data,pixels.width,pixels.height,...sheet.offset);
					}
					live.id=sheet.id;brushes=new Map();
				}
				const origin=sheet.waterFrame?.origin??[0,0],frameOffset=live.surface.origin.map((value,index)=>value-origin[index]);
				const actions=entry.removed?entry.actions.filter(action=>action.kind==='tip'):entry.actions;
				await options.onWaterEntry?.({surface:live.surface,index});
				await applyWaterActions(live.surface,waterActionsInFrame(actions,live.surface,origin),{...options,entryIndex:index,replayFrames:true,frameOffset});
				waterPaper=live.surface.paperId;
				const [x0,y0,x1,y1]=entry.crop, box={x0,y0,x1,y1};
				pixels=await live.surface.toRGBA8(box);live.crop=entry.crop.slice();
			}
			live.surface.takeWaterReplay();
			continue;
		}
		if (entry.actor === 'agent') {
			live = null; brushes = new Map();
			const grow = entry.grow, width = pixels.width + grow[0] + grow[2], height = pixels.height + grow[1] + grow[3];
			if (!boundedSheet(width, height) || entry.px[0] !== width || entry.px[1] !== height) throw new Error('The paint replay sheet does not match its growth');
			const strokes = admitAgentStrokes(entry.strokes, true);
			if (!strokes) throw new Error('The paint replay brush is unavailable');
			const run = new AgentPaintRun(entry.removed ? [] : strokes, {x: 0, y: 0, w: width, h: height}, entry.seed, {pixels, offset: grow.slice(0, 2), scale: entry.scale, deferSettle: true, gpu: entry.gpu === true});
			try { if (!entry.removed) await finishRun(run, options); pixels = run.surface.toRGBA8(); }
			finally { run.disposeGpu(); }
			continue;
		}
		const humanState = {live, brushes, turn};
		pixels = await stepPaintHuman(entry, humanState, pixels, gpuSheets, replay.scale, options);
		live = humanState.live; brushes = humanState.brushes; turn = humanState.turn;
	}
	cancelled(options.signal);
	if(options.surface && replay.mode==='water') {
		if(!live?.water) {
			const surface=await waterSurface(pixels.width,pixels.height,replay.scale,waterPaper,options.seed,undefined,null,options.maxBytes);
			live={surface,water:true,crop:[0,0,pixels.width-1,pixels.height-1]};
			if(replay.baseRaster!==null)await surface.fromRGBA8(pixels.data,pixels.width,pixels.height);
		}
		retainedSurface=live.surface;
		return {pixels,surface:retainedSurface,crop:live.crop.slice()};
	}
	return options.material ? {pixels,state:null} : pixels;
	} catch (error) { if (error?.code === 'paint_gpu_lost' && paintReplayUsesOil(replay) && gpuSheets.some(sheet => sheet.device.paintLost)) throw Object.assign(new Error('The Oil GPU stopped.'), {code: 'OIL_GPU_LOST', cause: error}); throw error; }
	finally { if (live?.water && live.surface!==retainedSurface) live.surface.dispose(); for (const sheet of gpuSheets) sheet.destroy(); }
}

function checkPaintReplayGpu(replay) {
	for (const entry of replay.entries) if (!entry.removed) {
		if (entry.actor === 'agent' && entry.gpu === true && agentStrokesUseFlat(entry.strokes)) requireFlatGpu(...entry.px);
		if (humanEntryUsesFlat(entry)) {
			let width = entry.sheet.width, height = entry.sheet.height; requireFlatGpu(width, height);
			for (const c of entry.commands) if (c.target === 'surface' && c.method === 'grow') { width += c.args[0] + c.args[2]; height += c.args[1] + c.args[3]; requireFlatGpu(width, height); }
		}
		if (entry.actor === 'agent' && agentStrokesUseOil(entry.strokes)) requireOilGpu(...entry.px);
		else if (humanEntryUsesOil(entry)) {
			let width = entry.sheet.width, height = entry.sheet.height; requireOilGpu(width, height);
			for (const command of entry.commands) if (command.target === 'surface' && command.method === 'grow') {
				width += command.args[0] + command.args[2]; height += command.args[1] + command.args[3]; requireOilGpu(width, height);
			}
		}
	}
}

async function stepPaintHuman(entry, state, pixels, gpuSheets, replayScale, options) {
	const sheet = entry.sheet;
	if (!state.live || state.live.id !== sheet.id) {
		const surface = new PaintSurface(sheet.width, sheet.height, sheet.options);
		if (sheet.offset[0] < 0 || sheet.offset[1] < 0 || sheet.offset[0] + pixels.width > sheet.width || sheet.offset[1] + pixels.height > sheet.height) throw new Error('The paint replay does not hold its previous raster');
		surface.fromRGBA8(pixels.data, pixels.width, pixels.height, ...sheet.offset);
		surface.scale = sheet.scale ?? replayScale / AGENT_PAINT_GRAIN;
		surface.paper = sheet.paper ?? null; surface.toothOX = sheet.toothOX ?? 0; surface.toothOY = sheet.toothOY ?? 0;
		state.live = {id: sheet.id, surface}; state.brushes = new Map();
	}
	const surface = state.live.surface, brushes = state.brushes;
	const needsOil = humanEntryUsesOil(entry);
	const gpu = (needsOil || entry.gpu === true) && replayGpuDevice && !replayGpuDevice.paintLost && !replayGpuDevice.paintError && paintGpuFits(replayGpuDevice, surface.width, surface.height) ? (state.live.gpu ??= (gpuSheets.push(new GpuPaintSurface(replayGpuDevice, surface)), gpuSheets.at(-1))) : null;
	for (const {id, definition} of entry.brushes) if (!brushes.has(id)) {
		const admitted = replayBrushDefinition(definition);
		if (!admitted) throw new Error('The captured paint brush is invalid');
		brushes.set(id, new PaintBrush(admitted));
	}
	for (const command of entry.commands) {
		cancelled(options.signal);
		const args = command.args;
		if (gpu && command.target === 'surface' && (gpu.wetState || gpu.wetPending) && ['settleWet', '_finishWetWork', 'stepWet', 'composeWet', 'advanceWet', 'dryWet', 'tilt'].includes(command.method) && !entry.removed) {
			gpu.attach(surface); gpu.open();
			if (command.method !== '_finishWetWork') await gpu[command.method](...args);
			await gpu.settle(); continue;
		}
		if (gpu?.stroke && command.target === 'surface' && command.method !== 'set') await gpu.settle();
		if (entry.removed && (command.target === 'stroke' || command.target === 'surface' &&
			!['set', 'grow'].includes(command.method))) continue;
		if (command.target === 'brush') {
			const brush = brushes.get(command.id); if (!brush) throw new Error('A replay brush is missing');
			brush[command.method](...args);
		} else if (command.target === 'stroke') {
			const brush = brushes.get(command.brushId); if (!brush) throw new Error('A replay brush is missing');
			const oil = brush.oilEngine && !brush.erasing;
			if (entry.gpu === true && brush.rapier?.rapier_ribbon > 0) requireFlatGpu(surface.width, surface.height, gpu?.device ?? replayGpuDevice, gpu?.lost);
			if (oil) { requireOilGpu(surface.width, surface.height, gpu?.device ?? replayGpuDevice, gpu?.lost); if (surface.wetState) surface.settleWet(); }
			if (oil && args[2] > 0 && !brush.oilStroke && gpu?.stroke) await gpu.settle();
			if (gpu && (oil || entry.gpu === true && (brush.gpuCapable || brush.gpuWetCapable && !surface.wetState)) && !(brush.op === 'posterize' && (surface.volume || surface.oil))) { gpu.attach(surface); gpu.open(); brush.strokeTo(gpu, ...(oil ? oilTimedArgs(args, command.input) : args)); }
			else {
				if (gpu?.wetState) { gpu.attach(surface); gpu.open(); gpu.settleWet(); }
				if (gpu?.stroke) await gpu.settle();
				brush.strokeTo(surface, ...args);
			}
		} else if (command.method === 'set') {
			if (args[0] === 'scale' && !(finite(args[1]) && args[1] > 0 && args[1] <= 16)) throw new Error('Invalid paint replay scale');
			surface[args[0]] = args[1];
		} else if (command.method === 'grow') {
			if (args.length !== 4 || args.some(n => !Number.isSafeInteger(n) || n < 0) || !boundedSheet(surface.width + args[0] + args[2], surface.height + args[1] + args[3])) throw new Error('Invalid paint replay growth');
			if (needsOil) requireOilGpu(surface.width + args[0] + args[2], surface.height + args[1] + args[3]);
			surface.grow(...args);
		} else surface[command.method](...args);
		if (performance.now() - state.turn >= 12) { await yieldPainting(); state.turn = performance.now(); }
	}
	if (gpu?.stroke) await gpu.settle();
	const [x0, y0, x1, y1] = entry.crop;
	if (x1 >= surface.width || y1 >= surface.height) throw new Error('Invalid paint replay publication');
	return surface.toRGBA8({x0, y0, x1, y1});
}

function growPaintPixels(pixels, [left, top, right, bottom]) {
	if (!left && !top && !right && !bottom) return pixels;
	const width = pixels.width + left + right, height = pixels.height + top + bottom, data = new Uint8ClampedArray(width * height * 4);
	for (let y = 0; y < pixels.height; y++) data.set(pixels.data.subarray(y * pixels.width * 4, (y + 1) * pixels.width * 4), ((top + y) * width + left) * 4);
	return {width, height, data};
}

function reconstructFull(pixels, diff) {
	if (!diff) return pixels;
	const data = new Uint8ClampedArray(pixels.data), dw = diff.x1 - diff.x0 + 1, dh = diff.y1 - diff.y0 + 1;
	for (let y = 0; y < dh; y++) data.set(diff.data.subarray(y * dw * 4, (y + 1) * dw * 4), ((diff.y0 + y) * pixels.width + diff.x0) * 4);
	return {width: pixels.width, height: pixels.height, data};
}

function computeDiff(revisedPixels, fullPixels) {
	const {width, height, data: a} = revisedPixels, b = fullPixels.data;
	let x0 = width, y0 = height, x1 = -1, y1 = -1;
	for (let y = 0; y < height; y++) {
		let at = y * width * 4;
		for (let x = 0; x < width; x++, at += 4) {
			if (a[at] !== b[at] || a[at + 1] !== b[at + 1] || a[at + 2] !== b[at + 2] || a[at + 3] !== b[at + 3]) {
				if (x < x0) x0 = x;
				if (y < y0) y0 = y;
				if (x > x1) x1 = x;
				if (y > y1) y1 = y;
			}
		}
	}
	if (x1 < x0) return null;
	const dw = x1 - x0 + 1, dh = y1 - y0 + 1, data = new Uint8ClampedArray(dw * dh * 4);
	for (let y = 0; y < dh; y++) data.set(b.subarray(((y0 + y) * width + x0) * 4, ((y0 + y) * width + x1 + 1) * 4), y * dw * 4);
	return {x0, y0, x1, y1, data};
}

function trackAgentRun(run) {
	const surface = run.surface, W = surface.width, H = surface.height;
	surface.takeDirty();
	let box = null;
	const add = (ax0, ay0, ax1, ay1) => {
		const cx0 = Math.max(0, Math.floor(ax0)), cy0 = Math.max(0, Math.floor(ay0)), cx1 = Math.min(W - 1, Math.ceil(ax1)), cy1 = Math.min(H - 1, Math.ceil(ay1));
		if (cx1 < cx0 || cy1 < cy0) return;
		if (box) {
			if (cx0 < box.x0) box.x0 = cx0;
			if (cy0 < box.y0) box.y0 = cy0;
			if (cx1 > box.x1) box.x1 = cx1;
			if (cy1 > box.y1) box.y1 = cy1;
		} else box = {x0: cx0, y0: cy0, x1: cx1, y1: cy1};
	};
	const origMask = surface._renderMask;
	surface._renderMask = function (...args) {
		const m = origMask.apply(this, args);
		if (m) add(m.x0, m.y0, m.x0 + m.w - 1, m.y0 + m.h - 1);
		return m;
	};
	const origOp = surface.applyOp;
	surface.applyOp = function (op, x, y, radius, h0, s0, a0, ang, str, dx = 0, dy = 0, ...rest) {
		const sc = this.scale || 1, r = radius * sc + Math.abs(dx * sc) + Math.abs(dy * sc) + 8;
		add(x * sc - r, y * sc - r, x * sc + r, y * sc + r);
		return origOp.call(this, op, x, y, radius, h0, s0, a0, ang, str, dx, dy, ...rest);
	};
	const origQuad = surface.drawQuad;
	surface.drawQuad = function (p0, p1, q1, q0, ...rest) {
		const sc = this.scale || 1, wet = rest[8] || 0, edge = rest[9] ?? .5, pad = 2 + edge + 4 * wet;
		add(Math.min(p0[0], p1[0], q1[0], q0[0]) * sc - pad, Math.min(p0[1], p1[1], q1[1], q0[1]) * sc - pad, Math.max(p0[0], p1[0], q1[0], q0[0]) * sc + pad, Math.max(p0[1], p1[1], q1[1], q0[1]) * sc + pad);
		return origQuad.call(this, p0, p1, q1, q0, ...rest);
	};
	const origRibbon = surface.getRibbonColor;
	surface.getRibbonColor = function (x, y, radius) {
		const sc = this.scale || 1, r = radius * sc + 2;
		add(x * sc - r, y * sc - r, x * sc + r, y * sc + r);
		return origRibbon.call(this, x, y, radius);
	};
	const origProbe = surface.oilProbe;
	surface.oilProbe = function (x, y, out) {
		const sc = this.scale || 1, cx = Math.round(x * sc), cy = Math.round(y * sc);
		add(cx - 2, cy - 2, cx + 2, cy + 2);
		return origProbe.call(this, x, y, out);
	};
	if (run.gpu) {
		const gpu = run.gpu;
		const origQueue = gpu.queueDab;
		gpu.queueDab = function (brush, d) {
			const sc = surface.scale || 1, r = (d.radius || 0) * sc + 2;
			add(d.x * sc - r, d.y * sc - r, d.x * sc + r, d.y * sc + r);
			if (d.flags & 2) { const pr = Math.max(1, (d.pr || 0) * sc) + 2; add(d.px * sc - pr, d.py * sc - pr, d.px * sc + pr, d.py * sc + pr); }
			if (d.win) add(d.win[0], d.win[1], d.win[0] + d.win[2] - 1, d.win[1] + d.win[3] - 1);
			return origQueue.call(this, brush, d);
		};
		const origGrow = gpu._grow;
		gpu._grow = function (raw) {
			if (raw) add(raw.x0, raw.y0, raw.x1, raw.y1);
			return origGrow.call(this, raw);
		};
		const wrappedEngines = new WeakSet(), origEngine = gpu.engine;
		gpu.engine = function (name) {
			const eng = origEngine.call(this, name);
			if (eng && !wrappedEngines.has(eng)) {
				wrappedEngines.add(eng);
				if (typeof eng.flatKnot === 'function') {
					const ok = eng.flatKnot;
					eng.flatKnot = k => {
						const sc = eng.scale || surface.scale || 1;
						for (const l of k?.lanes || []) {
							const r = (l.radius || 0) * sc + 2;
							add(l.x * sc - r, l.y * sc - r, l.x * sc + r, l.y * sc + r);
							if (k.smudge) add(l.pick * sc - r, l.feed * sc - r, l.pick * sc + r, l.feed * sc + r);
						}
						return ok(k);
					};
				}
				if (typeof eng.drawQuad === 'function') {
					const oq = eng.drawQuad;
					eng.drawQuad = (p0, p1, q1, q0, ...rest) => {
						const sc = eng.scale || surface.scale || 1, wet = rest[8] || 0, edge = rest[9] ?? .5, pad = 2 + edge + 4 * wet;
						add(Math.min(p0[0], p1[0], q1[0], q0[0]) * sc - pad, Math.min(p0[1], p1[1], q1[1], q0[1]) * sc - pad, Math.max(p0[0], p1[0], q1[0], q0[0]) * sc + pad, Math.max(p0[1], p1[1], q1[1], q0[1]) * sc + pad);
						return oq(p0, p1, q1, q0, ...rest);
					};
				}
			}
			return eng;
		};
	}
	return () => {
		const d = surface.takeDirty();
		if (d) add(d.x0, d.y0, d.x1, d.y1);
		if (!box) return null;
		const pad = surface.oil ? 14 : surface.volume ? 2 : 0;
		return {x0: Math.max(0, box.x0 - pad), y0: Math.max(0, box.y0 - pad), x1: Math.min(W - 1, box.x1 + pad), y1: Math.min(H - 1, box.y1 + pad)};
	};
}

function humanBlockTouchesOmit(replay, revised, startIndex) {
	const sheetId = replay.entries[startIndex].sheet.id;
	for (let j = startIndex; j < replay.entries.length; j++) {
		if (j > startIndex && replay.views?.some(v => v.at === j)) break;
		const entry = replay.entries[j];
		if (entry.actor === 'agent' || entry.sheet.id !== sheetId) break;
		if (!entry.removed && revised.entries[j].removed) return true;
	}
	return false;
}

async function replayPaintUndo(replay, revised, actual, options = {}) {
	cancelled(options.signal);
	checkPaintReplayGpu(replay);
	let pixels = replay.baseRaster === null ? {width: replay.px[0], height: replay.px[1], data: new Uint8ClampedArray(replay.px[0] * replay.px[1] * 4)} : await decodePaintRaster(replay.baseRaster, options);
	if (!pixels || pixels.width !== replay.px[0] || pixels.height !== replay.px[1]) throw new Error('The paint replay base does not match its raster');
	if (options.requireEmptyBase === true && pixels.data.some(value => value !== 0)) throw new Error('The new paint layer has unrecorded base material');
	const stateRev = {live: null, brushes: new Map(), turn: performance.now()};
	const stateFull = {live: null, brushes: new Map(), turn: performance.now()};
	const silentOptions = {...options, onProgress: undefined};
	const gpuSheets = [];
	let diff = null, viewIndex = 0;
	try {
		for (let index = 0; index <= replay.entries.length; index++) {
			cancelled(options.signal);
			const view = replay.views?.[viewIndex];
			if (view?.at === index) {
				const fullBefore = diff ? reconstructFull(pixels, diff) : null;
				pixels = cropPaintPixels(pixels, view.crop);
				if (fullBefore) diff = computeDiff(pixels, cropPaintPixels(fullBefore, view.crop));
				stateRev.live = null; stateRev.brushes = new Map();
				stateFull.live = null; stateFull.brushes = new Map();
				viewIndex++;
			}
			const origEntry = replay.entries[index];
			if (!origEntry) break;
			const revEntry = revised.entries[index];
			const newlyOmitted = !origEntry.removed && revEntry.removed;
			if (origEntry.actor === 'agent') {
				stateRev.live = null; stateRev.brushes = new Map();
				stateFull.live = null; stateFull.brushes = new Map();
				const grow = origEntry.grow, width = pixels.width + grow[0] + grow[2], height = pixels.height + grow[1] + grow[3];
				if (!boundedSheet(width, height) || origEntry.px[0] !== width || origEntry.px[1] !== height) throw new Error('The paint replay sheet does not match its growth');
				const strokes = admitAgentStrokes(origEntry.strokes, true);
				if (!strokes) throw new Error('The paint replay brush is unavailable');
				if (newlyOmitted) {
					const fullBase = reconstructFull(pixels, diff);
					pixels = growPaintPixels(pixels, grow);
					const fullRun = new AgentPaintRun(strokes, {x: 0, y: 0, w: width, h: height}, origEntry.seed, {pixels: fullBase, offset: grow.slice(0, 2), scale: origEntry.scale, deferSettle: true, gpu: origEntry.gpu === true});
					let fullNext;
					try { await finishRun(fullRun, silentOptions); fullNext = fullRun.surface.toRGBA8(); }
					finally { fullRun.disposeGpu(); }
					diff = computeDiff(pixels, fullNext);
					continue;
				}
				if (revEntry.removed) {
					pixels = growPaintPixels(pixels, grow);
					if (diff) diff = {x0: diff.x0 + grow[0], y0: diff.y0 + grow[1], x1: diff.x1 + grow[0], y1: diff.y1 + grow[1], data: diff.data};
					continue;
				}
				const shiftedDiff = diff ? {x0: diff.x0 + grow[0], y0: diff.y0 + grow[1], x1: diff.x1 + grow[0], y1: diff.y1 + grow[1], data: diff.data} : null;
				const run = new AgentPaintRun(strokes, {x: 0, y: 0, w: width, h: height}, revEntry.seed, {pixels, offset: grow.slice(0, 2), scale: revEntry.scale, deferSettle: true, gpu: revEntry.gpu === true});
				const finishTrack = shiftedDiff ? trackAgentRun(run) : null;
				let revNext, touched = null;
				try {
					await finishRun(run, options);
					if (finishTrack) touched = finishTrack();
					revNext = run.surface.toRGBA8();
				} finally { run.disposeGpu(); }
				if (!shiftedDiff) {
					pixels = revNext;
					continue;
				}
				const overlaps = touched && touched.x0 <= shiftedDiff.x1 && touched.x1 >= shiftedDiff.x0 && touched.y0 <= shiftedDiff.y1 && touched.y1 >= shiftedDiff.y0;
				if (!overlaps) {
					pixels = revNext;
					diff = shiftedDiff;
					continue;
				}
				const fullBase = reconstructFull(pixels, diff);
				const fullRun = new AgentPaintRun(strokes, {x: 0, y: 0, w: width, h: height}, origEntry.seed, {pixels: fullBase, offset: grow.slice(0, 2), scale: origEntry.scale, deferSettle: true, gpu: origEntry.gpu === true});
				let fullNext;
				try { await finishRun(fullRun, silentOptions); fullNext = fullRun.surface.toRGBA8(); }
				finally { fullRun.disposeGpu(); }
				pixels = revNext;
				diff = computeDiff(pixels, fullNext);
				continue;
			}
			if (!diff && !stateFull.live && !humanBlockTouchesOmit(replay, revised, index)) {
				pixels = await stepPaintHuman(revEntry, stateRev, pixels, gpuSheets, replay.scale, options);
				continue;
			}
			const fullBase = reconstructFull(pixels, diff);
			pixels = await stepPaintHuman(revEntry, stateRev, pixels, gpuSheets, replay.scale, options);
			const fullNext = await stepPaintHuman(origEntry, stateFull, fullBase, gpuSheets, replay.scale, silentOptions);
			diff = computeDiff(pixels, fullNext);
		}
		cancelled(options.signal);
		if (!samePixels(actual, reconstructFull(pixels, diff))) return null;
		return pixels;
	} catch (error) {
		if (error?.code === 'paint_gpu_lost' && paintReplayUsesOil(replay) && gpuSheets.some(sheet => sheet.device.paintLost)) throw Object.assign(new Error('The Oil GPU stopped.'), {code: 'OIL_GPU_LOST', cause: error});
		throw error;
	} finally {
		for (const sheet of gpuSheets) sheet.destroy();
	}
}

export async function replayAgentPainting(shape, omitIds, options = {}) {
	cancelled(options.signal);
	const replay = admitPaintReplay(shape?.paint?.replay), ids = new Set(omitIds);
	if (!replay || !replayPaintSheet(replay) || !ids.size || [...ids].some(id => !replay.entries.some(entry => !entry.removed && entry.id === id))) return null;
	const water=shape.paint.mode==='water', session=options.waterSession || waterSession();
	if (water && (replay.session !== session || !options.waterAuthorized && !waterPaintingIsLive(shape, session))) return null;
	if(water){const boundary=replay.entries.findLastIndex(entry=>entry.resume);if(replay.entries.some((entry,index)=>index<boundary&&ids.has(entry.id)))return null;}
	const actual=await decodePaintRaster(shape.raster, options);
	const revised = {...replay, entries: replay.entries.map(entry => ids.has(entry.id) ? {...entry, removed: true} : entry)};
	const pixels = water ? await replayPaintEntries(revised, options) : await replayPaintUndo(replay, revised, actual, options);
	if (!pixels) return null;
	if (pixels.width !== actual.width || pixels.height !== actual.height) throw new Error('Paint replay changed the current pixel frame');
	const raster = await encodePaintRaster(pixels,options);
	cancelled(options.signal);
	const paint = {...shape.paint, replay: revised}; delete paint.strokes; delete paint.actions; delete paint.seed;
	if (water) paint.paper=waterReplayPaper(revised);
	const result={...shape, raster, paint};
	if (water) rememberWaterPainting(result, session);
	return result;
}

function paintHistoryFull() {
	return Object.assign(new Error('The paint history is full. Continue on a new layer.'), {code:'paint_history_full'});
}
async function waterSurface(width,height,scale,paper,seed=1,origin,frame=null,maxBytes) {
	const material=frame?Object.fromEntries(['paperScale','paperOrigin','paperSeed'].filter(key=>frame[key]!=null).map(key=>[key,frame[key]])):{};
	const surface=new WaterSurface(width,height,{pixelScale:scale,paper,seed,...(origin?{origin}: {}),...material,...(maxBytes==null?{}:{maxBytes})});
	await surface.ready;
	return surface;
}
async function applyWaterActions(surface,actions,options={}) {
	for(let index=0;index<actions.length;index++) {
		cancelled(options.signal);
		for await(const step of surface.applyWaterSteps(actions[index],{replayFrames:options.replayFrames===true,frameOffset:options.frameOffset})) {cancelled(options.signal);await options.onWaterStep?.({surface,index:options.entryIndex,action:index,step,complete:false});await yieldPainting();}
		await options.onWaterStep?.({surface,index:options.entryIndex,action:index,complete:true});
		options.onProgress?.({phase:'painting',completed:index+1,total:actions.length});
		await yieldPainting();
	}
}
const copyPixels=data=>{const copy=new Uint8Array(data.byteLength);copy.set(new Uint8Array(data.buffer,data.byteOffset,data.byteLength));return copy;};
let rasterPort=null;
export function usePaintRasterPort(port) {
	if(!port||typeof port.postMessage!=='function')return;
	let serial=0;const waiting=new Map();
	port.onmessage=({data})=>{const job=waiting.get(data?.id);if(!job)return;waiting.delete(data.id);
		if(data.error)job.reject(Object.assign(new Error(String(data.error.message)),data.error.code?{code:data.error.code}:{}));else job.resolve(data.bytes);};
	rasterPort=(pixels,signal)=>new Promise((resolve,reject)=>{
		const id=++serial,abort=()=>{if(!waiting.delete(id))return;port.postMessage({id,cancel:true});reject(signal.reason);};
		const done=settle=>value=>{signal?.removeEventListener('abort',abort);settle(value);};
		waiting.set(id,{resolve:done(resolve),reject:done(reject)});signal?.addEventListener('abort',abort,{once:true});
		port.postMessage({id,width:pixels.width,height:pixels.height,data:pixels.data},[pixels.data.buffer]);
	});
}
if(typeof globalThis.WorkerGlobalScope==='function'&&globalThis instanceof globalThis.WorkerGlobalScope&&typeof globalThis.addEventListener==='function')
	globalThis.addEventListener('message',event=>{if(!event.data?.rapierPaintRasterPort)return;event.stopImmediatePropagation();usePaintRasterPort(event.data.rapierPaintRasterPort);});
const pngCodec = createPaintPNGCodec();
export async function encodePaintRaster(pixels,options={}) {
	if(options.picture==='png') {
		const url=await pngCodec.compressed(pixels);
		cancelled(options.signal);
		return options.envelope==='svg' ? paintSVGEnvelope(url,pixels.width,pixels.height) : url;
	}
	cancelled(options.signal);
	const page=globalThis.RapierEmbeddedImages?.codec, owned={data:copyPixels(pixels.data),width:pixels.width,height:pixels.height};
	const bytes=rasterPort ? await rasterPort(owned,options.signal)
		: typeof page==='function' ? await page('encode',owned,{fidelity:'exact',effort:2},{signal:options.signal})
		: await encodePaintLayer(owned,options.signal);
	cancelled(options.signal);
	let binary='';
	for(let at=0;at<bytes.length;at+=16384)binary+=String.fromCharCode(...bytes.subarray(at,at+16384));
	const url='data:image/jxl;base64,'+btoa(binary);
	return options.envelope==='svg' ? paintSVGEnvelope(url,pixels.width,pixels.height) : url;
}
function waterActionMap(actions,map) {
	return actions.map(action=>({...action,...(action.paths?{paths:action.paths.map(path=>path.map(map))}:{}),...(action.at?{at:map(action.at).slice(0,2)}:{})}));
}
function waterActionsInFrame(actions,surface,origin=[0,0]) {
	const dx=(surface.origin[0]-origin[0])/surface.pixelScale,dy=(surface.origin[1]-origin[1])/surface.pixelScale;
	return dx || dy ? waterActionMap(actions,([x,y,...rest])=>[x+dx,y+dy,...rest]) : actions;
}
function waterActionBounds(actions) {
	let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity,reach=4;
	for(const action of actions) {
		const size=action.controls?.size??50;
		reach=Math.max(reach,4+5*(action.controls?.radius??waterRadius(size))/AGENT_PAINT_GRAIN);
		for(const path of action.paths || (action.at?[[action.at]]:[])) for(const [x,y] of path) {x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);}
	}
	return Number.isFinite(x0)?{x:x0-reach,y:y0-reach,w:x1-x0+2*reach,h:y1-y0+2*reach}:null;
}

export function waterReplayEntryId(sheet){return 'water-'+sha256((sheet.options.waterSession||waterSession())+'\0'+String(sheet.id));}

export function resumeWaterReplay(shape,session=waterSession()){
	const {paint,raster}=shape,px=paint?.px,scale=paint?.scale,paper=paint?.paper;
	const prior=paint?.replay?.mode==='water'?admitPaintReplay(paint.replay):null,sheet=prior&&replayPaintSheet(prior);
	if(paint?.replay?.mode==='water'&&(!sheet||sheet.px.some((value,index)=>value!==px?.[index])||!sameScale(sheet.scale,scale)))throw Object.assign(new Error('The retained Water strokes do not fit the saved painting.'),{code:'paint_sheet_invalid'});
	const replay=prior?{...prior,session}:{mode:'water',paper,session,baseRaster:raster,px:px.slice(),scale,entries:[]};
	return {replay,resume:prior?{raster,px:px.slice(),scale,paper}:null};
}

export function waterReplayAt(prior,capture,box,{raster=null,px,scale=AGENT_PAINT_GRAIN,sheet,resume=null}={}) {
	if(!capture || !sheet || !box) return prior || null;
	const actions=admitWaterActions(capture.actions);
	if(!actions) throw Object.assign(new Error('Invalid Water actions'),{code:'paint_strokes_invalid'});
	const session=sheet.options.waterSession || waterSession();
	let replay=prior?.session===session?(Array.isArray(prior.entries)?{...prior,entries:prior.entries.slice()}:null):{mode:'water',paper:sheet.options.paper,session,baseRaster:raster,px:px.slice(),scale,entries:[]};
	if(!replay)throw Object.assign(new Error('Invalid Water source'),{code:'paint_sheet_invalid'});
	replay={...replay,mode:'water',paper:replay.paper || sheet.options.paper};
	const id=waterReplayEntryId(sheet),entry={id,actor:'human',mode:'water',sheet:{...copy(sheet),...(capture.frame?{waterFrame:copy(capture.frame)}:{})},actions,crop:[box.x0,box.y0,box.x1,box.y1]};
	const at=replay.entries.findIndex(row=>row.id===id);
	const boundary=resume||replay.entries[at]?.resume;if(boundary)entry.resume=copy(boundary);
	if(replay.baseRaster===null && (replay.entries.length===0 || at===0))entry.sheet.offset=[0,0];
	if(at<0)replay.entries.push(entry);else replay.entries[at]=entry;
	if(!paintReplayFits(replay))throw paintHistoryFull();
	const admitted=admitPaintReplay(replay);
	if(!admitted)throw Object.assign(new Error('Invalid Water replay frame'),{code:'paint_sheet_invalid'});
	return admitted;
}

export async function restoreWaterReplay(raw,options={}) {
	const replay=admitPaintReplay(raw);
	if(!replay || replay.mode!=='water' || !replayPaintSheet(replay))throw Object.assign(new Error('Invalid Water replay'),{code:'paint_sheet_invalid'});
	if (replay.session !== (options.waterSession || waterSession())) throw Object.assign(new Error('This Water journal belongs to another painting session.'), {code:'paint_target_changed'});
	return replayPaintEntries(replay,{...options,material:true});
}

export async function replayWaterFrames(raw,{signal,onEntry,onStep,onFinish}={}) {
	const replay=admitPaintReplay(raw);
	if(!replay||replay.mode!=='water'||!replayPaintSheet(replay)||!replay.entries.length||replay.entries.some(entry=>entry.mode!=='water'))throw Object.assign(new Error('This layer has no complete Water replay.'),{code:'water_video_source'});
	let result;
	try {
		result=await replayPaintEntries(replay,{signal,surface:true,observeWater:true,onWaterEntry:onEntry,onWaterStep:onStep});
		cancelled(signal);await onFinish?.(result);
	} finally {result?.surface.dispose();}
}

export async function observeAgentPainting(shape,{settle=false,signal}={}) {
	cancelled(signal);
	if (shape?.paint?.mode !== 'water') return null;
	shape = {...shape,geom:shape.geom && copy(shape.geom),paint:{...shape.paint,px:Array.isArray(shape.paint.px) ? shape.paint.px.slice() : shape.paint.px}};
	const replay = admitPaintReplay(shape.paint.replay), sheet = replay && replayPaintSheet(replay), map = layerMap(shape,PAINT_SHEET_LIMITS.side);
	if (!replay || replay.mode !== 'water' || !sheet || !map || sheet.px.some((n,i) => n !== shape.paint.px[i]) || !sameScale(sheet.scale,shape.paint.scale)) return settle ? {unavailable:'water_replay_unavailable'} : {raster:shape.raster,state:'stored',projection:'stored'};
	let result;
	try {
		result = await replayPaintEntries(replay,{signal,surface:true});
		const actual = await decodePaintRaster(shape.raster,{signal});
		cancelled(signal);
		if (!samePixels(actual,result.pixels)) return settle ? {unavailable:'water_replay_mismatch'} : {raster:shape.raster,state:'stored',projection:'stored'};
		const surface = result.surface;
		if (!settle) { cancelled(signal); return {raster:shape.raster,state:surface.wet ? 'wet' : 'settled',projection:'stored',tick:surface.tick}; }
		for await (const _step of surface.settle()) { cancelled(signal); await yieldPainting(); }
		cancelled(signal);
		const capture = await surface.observe(), box = capture.box;
		if (!box || !capture.pixels) return {unavailable:'water_observation_empty'};
		const [x,y] = result.crop, corners = [[box.x0-x,box.y0-y],[box.x1-x+1,box.y0-y],[box.x1-x+1,box.y1-y+1],[box.x0-x,box.y1-y+1]];
		const raster = await encodePaintRaster(capture.pixels,{signal,picture:'png'});
		cancelled(signal);
		return {raster,geom:{p:corners.map(point => map.at(...point))},paint:{brush:shape.paint.brush,mode:'water',paper:surface.paperId,
			px:[capture.pixels.width,capture.pixels.height],scale:shape.paint.scale},state:'settled',projection:'settled',tick:capture.meta.tick};
	} finally {result?.surface.dispose();}
}

export async function sampleAgentPainting(shape,point,options={}) {
	const map=layerMap(shape,PAINT_SHEET_LIMITS.side);
	if(!map || !Array.isArray(point) || point.length!==2 || !point.every(finite))return null;
	cancelled(options.signal);
	const pixels=await decodePaintRaster(shape.raster,options);
	if (!pixels || pixels.width!==map.px[0] || pixels.height!==map.px[1]) return null;
	if(shape.paint?.mode!=='water') {
		const [x,y]=map.local(point).map(n=>Math.floor(n*map.scale));
		if(x<0 || y<0 || x>=pixels.width || y>=pixels.height)return null;
		const rgba=Array.from(pixels.data.subarray((y*pixels.width+x)*4,(y*pixels.width+x)*4+4));
		cancelled(options.signal);
		return {rgba,colour:'#'+rgba.slice(0,3).map(n=>n.toString(16).padStart(2,'0')).join('')};
	}
	await waterReady(); cancelled(options.signal);
	const surface=await waterSurface(pixels.width,pixels.height,map.scale,shape.paint.paper);
	try {
		await surface.fromRGBA8(pixels.data,pixels.width,pixels.height);
		const sample=await surface.samplePigment(...map.local(point));
		cancelled(options.signal);
		return sample?{...sample,pigment:admitWaterPigment(Object.fromEntries(['coefficients','granulation','staining','source','finish'].filter(key=>sample[key]!=null).map(key=>[key,sample[key]])))}:null;
	} finally { surface.dispose(); }
}

async function paintAgentWater(raw,seed,target,options) {
	cancelled(options.signal);
	await waterReady(); cancelled(options.signal);
	let actions=admitWaterActions(lowerWaterActions(raw,options.recipe));
	if(actions?.some(action=>action.frame || action.frames?.some(frame=>frame.length===4)))throw Object.assign(new Error('A new Water action cannot change a stored material frame.'),{code:'paint_strokes_invalid'});
	const paper=options.paper || target?.paint?.paper || 'cold-press';
	const session=options.waterSession || waterSession();
	if(!actions || !actions.length || !waterPaperById(paper) || !Number.isInteger(seed) || seed<0 || seed>0x7fffffff)return null;
	const map=target&&layerMap(target,PAINT_SHEET_LIMITS.side);
	if(target&&!map)return null;
	if(target && options.paper && options.paper!==target.paint?.paper) actions=[{kind:'paper',paper},...actions];
	if(map)actions=waterActionMap(actions,map.local);
	const bounds=waterActionBounds(actions);
	if(!target&&!bounds)return null;
	let pixels=null,replay,geom,frame,resume=null,retained=false,grow=[0,0,0,0],scale=map?.scale || AGENT_PAINT_GRAIN;
	if(target) {
		pixels=await decodePaintRaster(target.raster,options);
		if(!pixels || pixels.width!==map.px[0] || pixels.height!==map.px[1])return null;
		retained=target.paint.replay?.session===session && (options.waterAuthorized || waterPaintingIsLive(target,session));
		if(retained)replay=admitPaintReplay(target.paint.replay);else({replay,resume}=resumeWaterReplay({...target,paint:{...target.paint,paper}},session));
		if(!replay)return null;
		replay={...replay,mode:'water',paper:replay.paper || paper};
		if(bounds)grow=[Math.max(0,Math.ceil(-bounds.x*scale)),Math.max(0,Math.ceil(-bounds.y*scale)),Math.max(0,Math.ceil((bounds.x+bounds.w)*scale-pixels.width)),Math.max(0,Math.ceil((bounds.y+bounds.h)*scale-pixels.height))];
		frame={x:0,y:0,w:pixels.width+grow[0]+grow[2],h:pixels.height+grow[1]+grow[3]};
		actions=waterActionMap(actions,([x,y,...rest])=>[x+grow[0]/scale,y+grow[1]/scale,...rest]);
		geom=grow.some(Boolean)?{p:[[-grow[0],-grow[1]],[pixels.width+grow[2],-grow[1]],[pixels.width+grow[2],pixels.height+grow[3]],[-grow[0],pixels.height+grow[3]]].map(p=>map.at(...p))}:copy(target.geom);
	} else {
		frame={x:bounds.x,y:bounds.y,w:Math.ceil(bounds.w*scale),h:Math.ceil(bounds.h*scale)};
		actions=waterActionMap(actions,([x,y,...rest])=>[x-frame.x,y-frame.y,...rest]);
		replay={mode:'water',paper,session,baseRaster:null,px:[frame.w,frame.h],scale,entries:[]};
		geom={cx:frame.x+frame.w/scale/2,cy:frame.y+frame.h/scale/2,w:frame.w/scale,h:frame.h/scale};
	}
	if(!boundedSheet(frame.w,frame.h))throw Object.assign(new Error('This Water sheet is too large. Reduce the coordinate span or brush size, or split work across layers.'),{code:'WATER_BUDGET'});
	const id=typeof options.contribution==='string'?options.contribution:'paint-'+seed+'-'+(replay.entries.length+1);
	if(replay.entries.some(row=>row.id===id))throw new Error('Paint contribution is already present');
	const entry={id,actor:'agent',mode:'water',actions,seed,paper,px:[frame.w,frame.h],scale,grow,...(resume?{resume}:{})};
	const grown={...replay,entries:[...replay.entries,entry]};
	if(!paintReplayFits(grown))throw paintHistoryFull();
	if(!admitPaintReplay(grown))return null;
	let surface;
	try {
		if(retained) {
			const restored=await replayPaintEntries(replay,{...options,surface:true,seed});surface=restored.surface;
			await surface.reframe(frame.w,frame.h,grow[0]-restored.crop[0],grow[1]-restored.crop[1]);
		} else {
			surface=await waterSurface(frame.w,frame.h,scale,paper,seed);
			if(pixels)await surface.fromRGBA8(pixels.data,pixels.width,pixels.height,...grow.slice(0,2));
		}
		await applyWaterActions(surface,waterActionsInFrame(actions,surface),options);
		const painted=await surface.toRGBA8();
		if(!target&&!painted.data.some((value,index)=>index%4===3&&value))return null;
		const raster=await encodePaintRaster(painted,options);
		if(raster.length>8*1024*1024)throw Object.assign(new Error('The painted layer is full. Continue on a new layer.'),{code:'paint_layer_full'});
		const paint={...(target?.paint||{}),mode:'water',paper:surface.paperId,brush:actions.find(action=>typeof action.brush==='string')?.brush || 'water/round',px:[frame.w,frame.h],scale,seed,replay:grown};
		delete paint.strokes;delete paint.actions;
		const result={...(target||{}),recognized:'paint',geom,raster,paint};
		rememberWaterPainting(result,session);
		return result;
	} finally { surface?.dispose(); }
}

function waterReplayPaper(replay) {
	let paper=replay.paper;
	for (const entry of replay.entries) if (!entry.removed) {
		if(entry.resume)paper=entry.resume.paper;
		for (const action of entry.actions || []) if (action.paper) paper=action.paper;
	}
	return paper;
}

function waterReplayOrigin(replay) {
	let origin=[0,0],water=false,viewIndex=0;
	for(let index=0;index<=replay.entries.length;index++) {
		const view=replay.views?.[viewIndex];
		if(view?.at===index){origin=[origin[0]+view.crop[0],origin[1]+view.crop[1]];viewIndex++;}
		const entry=replay.entries[index];if(!entry)break;
		if(entry.resume){origin=[0,0];water=false;}
		if(entry.mode!=='water'){origin=[0,0];water=false;continue;}
		if(entry.actor==='agent')origin=[0,0];
		else {const frame=entry.sheet.waterFrame;origin=frame?.origin?.slice() || (water?[origin[0]-entry.sheet.offset[0],origin[1]-entry.sheet.offset[1]]:[0,0]);origin=[origin[0]+entry.crop[0],origin[1]+entry.crop[1]];}
		water=true;
	}
	return origin;
}

function waterReplayPlan(paint) {
	const replay=admitPaintReplay(paint?.replay),last=replay?.entries.at(-1),sheet=replay&&replayPaintSheet(replay);
	if(!last || last.actor!=='agent' || last.mode!=='water' || last.removed || !sheet || !Array.isArray(paint.px) || !sameScale(sheet.scale,paint.scale) || sheet.px.some((value,index)=>value!==paint.px[index]) || replay.views?.some(view=>view.at===replay.entries.length))return null;
	const strokes=[],origin=waterReplayOrigin(replay);
	for(const [actionIndex,action] of last.actions.entries())for(const path of action.paths || []) {
		const pigment=WATER_PIGMENTS.find(row=>row.id===action.pigment);
		strokes.push({brush:action.brush,colour:pigment?.colour || '#526581',size:action.controls?.size??50,points:path.map(([x,y,pressure])=>[x-origin[0]/paint.scale,y-origin[1]/paint.scale,pressure]),actionIndex});
	}
	return {mode:'water',paper:last.paper,actions:last.actions,strokes,frame:{x:0,y:0,w:paint.px[0],h:paint.px[1]},seed:last.seed,scale:paint.scale,replay};
}
class AgentWaterReplayRun {
	constructor(plan,surface) {Object.assign(this,plan);this.surface=surface;this.stroke=0;this.point=0;this.action=0;this.path=0;this.iterator=null;}
	get done(){return this.action>=this.actions.length;}
	async run(until=()=>false) {
		let points=0;
		while(!this.done) {
			const indices=this.strokes.map((stroke,index)=>stroke.actionIndex===this.action?index:-1).filter(index=>index>=0);
			const next=indices[this.path];
			if(next!=null&&until(next,this.point))break;
			this.iterator ||= this.surface.applyWaterSteps(this.actions[this.action]);
			const step=await this.iterator.next();
			if(step.done){this.iterator=null;this.action++;this.path=0;this.point=0;continue;}
			if(Number.isSafeInteger(step.value?.path)&&Number.isSafeInteger(step.value?.point)) {
				this.path=step.value.path;this.stroke=indices[this.path];this.point=step.value.point+1;points++;
				if(this.point>=this.strokes[this.stroke].points.length){this.path++;this.stroke=indices[this.path]??this.stroke+1;this.point=0;}
			}
		}
		return points;
	}
	finishSlice(){return this.done;}
}

function lowerWaterActions(raw,recipe) {
	if(!Array.isArray(raw))return raw;
	return raw.map(action=>{
		if(!['text','trace'].includes(action?.kind))return action;
		const {kind,seed=1,brush='water/round',pigment='ultramarine',controls={},paper,pressure=.65,tick=0,speed=180,...input}=action;
		let paths;
		if(kind==='text') {
			const {text,at=[0,0],textSize=48,set='water-hand',align='left',lineHeight=1.5,spacing=.12,...rest}=input;
			if(Object.keys(rest).length || !Array.isArray(at) || at.length!==2)throw Object.assign(new Error('Invalid Water text inputs'),{code:'paint_strokes_invalid'});
			paths=waterTextPaths(text,{x:at[0],y:at[1],size:textSize,set,align,lineHeight,spacing,pressure,tick,speed}).paths;
		}else {
			const {shapeId,...rest}=input;
			const shape=recipe?.shapes?.find(shape=>shape.id===shapeId);
			if(Object.keys(rest).length || !shape)throw Object.assign(new Error('Trace a shape from this inspected drawing.'),{code:'paint_target_invalid'});
			paths=waterTracePaths(shape,recipe,{pressure,tick,speed}).paths;
		}
		return {kind:'stroke',seed,brush,pigment,controls,source:kind,paths,...(paper?{paper}:{})};
	});
}
