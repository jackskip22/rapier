// SPDX-License-Identifier: AGPL-3.0-only
import {PAINT_PRIMARY, PAINT_DISPLAY} from './paint-pigment-data.mjs';
import {mixState, mixRescue, MIX_CHANNELS} from './paint-mix.mjs';

const BANDS = PAINT_PRIMARY.length, KM = BANDS + 3;
export const PAINT_PIGMENT_CHANNELS = KM + MIX_CHANNELS;
const clamp = x => Math.max(0, Math.min(1, x));
const GRID = 1023, CELL_SLOTS = 1 << 15;
const PRIMARY = new Float64Array(BANDS * 6), DISPLAY = new Float64Array(BANDS * 3);
for (let i = 0; i < BANDS; i++) {
	for (let j = 0; j < 6; j++) PRIMARY[i * 6 + j] = PAINT_PRIMARY[i][j];
	for (let j = 0; j < 3; j++) DISPLAY[i * 3 + j] = PAINT_DISPLAY[i][j];
}
const cellKeys = new Int32Array(CELL_SLOTS).fill(-1), cellData = new Float64Array(CELL_SLOTS * KM);
let lastCellKey = -1, lastCellAt = 0;
const decoded = new Float64Array(3), kmOut = new Float64Array(3);
const za = new Float64Array(MIX_CHANNELS), zb = new Float64Array(MIX_CHANNELS);
let lastAR = -1, lastAG = -1, lastAB = -1, lastAKey = -1, lastAAt = 0, lastYA = 0, lastDAR = 0, lastDAG = 0, lastDAB = 0;

function paintPigmentCellAt(r, g, b) {
	const key = (r << 20) | (g << 10) | b;
	if (key === lastCellKey) return lastCellAt;
	const slot = (Math.imul(key, 0x9e3779b1) >>> 16) & (CELL_SLOTS - 1), at = slot * KM;
	if (cellKeys[slot] !== key) {
		const rn = r / GRID, gn = g / GRID, bn = b / GRID;
		const white = Math.min(rn, gn, bn), rw = rn - white, gw = gn - white, bw = bn - white;
		const w0 = Math.min(gw, bw), w1 = Math.min(rw, bw), w2 = Math.min(rw, gw);
		const w3 = Math.max(0, Math.min(rw - gw, rw - bw)), w4 = Math.max(0, Math.min(gw - rw, gw - bw)), w5 = Math.max(0, Math.min(bw - rw, bw - gw));
		for (let i = 0, p = 0; i < BANDS; i++, p += 6) {
			let reflectance = white + w0 * PRIMARY[p] + w1 * PRIMARY[p + 1] + w2 * PRIMARY[p + 2] + w3 * PRIMARY[p + 3] + w4 * PRIMARY[p + 4] + w5 * PRIMARY[p + 5];
			reflectance = Math.max(.0001, reflectance);
			cellData[at + i] = (1 - reflectance) ** 2 / (2 * reflectance);
		}
		cellData[at + BANDS] = 0; cellData[at + BANDS + 1] = 0; cellData[at + BANDS + 2] = 0;
		kmRGB(cellData, decoded, at);
		cellData[at + BANDS] = rw + white - decoded[0];
		cellData[at + BANDS + 1] = gw + white - decoded[1];
		cellData[at + BANDS + 2] = bw + white - decoded[2];
		cellKeys[slot] = key;
	}
	lastCellKey = key; lastCellAt = at;
	return at;
}

function kmRGB(pigment, out, offset = 0) {
	let r = 0, g = 0, b = 0;
	for (let i = 0, d = 0; i < BANDS; i++, d += 3) {
		const k = Math.max(0, pigment[offset + i]);
		const reflectance = 1 / (1 + k + Math.sqrt(k * k + 2 * k));
		r += reflectance * DISPLAY[d]; g += reflectance * DISPLAY[d + 1]; b += reflectance * DISPLAY[d + 2];
	}
	out[0] = r + pigment[offset + BANDS]; out[1] = g + pigment[offset + BANDS + 1]; out[2] = b + pigment[offset + BANDS + 2];
	return out;
}

export function paintPigmentRGB(pigment, out, offset = 0) {
	kmRGB(pigment, kmOut, offset);
	return mixRescue(kmOut, pigment, out, offset + KM);
}

const lumOf = (r, g, b) => Math.max(.0001, .2126 * r + .7152 * g + .0722 * b);
export function writePaintPigment(r, g, b, out, offset = 0) {
	writePaintKM(r, g, b, out, offset);
	mixState(r, g, b, out, offset + KM, 1 / lumOf(r, g, b));
	return out;
}

export const PAINT_WET_CHANNELS = PAINT_PIGMENT_CHANNELS;
export function writePaintWet(r, g, b, out, offset = 0) { return writePaintPigment(r, g, b, out, offset); }

export function writePaintKM(r, g, b, out, offset = 0) {
	const at = paintPigmentCellAt(Math.round(clamp(r) * GRID), Math.round(clamp(g) * GRID), Math.round(clamp(b) * GRID));
	for (let i = 0; i < KM; i++) out[offset + i] = cellData[at + i];
	out[offset + BANDS] += r - Math.round(clamp(r) * GRID) / GRID;
	out[offset + BANDS + 1] += g - Math.round(clamp(g) * GRID) / GRID;
	out[offset + BANDS + 2] += b - Math.round(clamp(b) * GRID) / GRID;
	return out;
}
export function paintWetRGB(pigment, out, offset = 0) { return paintPigmentRGB(pigment, out, offset); }

export function writePaintRGB(r, g, b, out) { out[0] = r; out[1] = g; out[2] = b; return out; }
export function readPaintRGB(source, out) { out[0] = source[0]; out[1] = source[1]; out[2] = source[2]; return out; }

const SLOTS = 1 << 16, seen = new Float64Array(SLOTS * 3).fill(-1), states = new Float64Array(SLOTS * MIX_CHANNELS);
const bits = new Float64Array(3), words = new Int32Array(bits.buffer);
function wheelOf(r, g, b, out) {
	bits[0] = r; bits[1] = g; bits[2] = b;
	let h = 0; for (let i = 0; i < 6; i++) h = Math.imul(h ^ words[i], 0x9e3779b1);
	const slot = (h ^ h >>> 16) & (SLOTS - 1), at = slot * MIX_CHANNELS, c = slot * 3;
	if (seen[c] !== r || seen[c + 1] !== g || seen[c + 2] !== b) { mixState(r, g, b, states, at); seen[c] = r; seen[c + 1] = g; seen[c + 2] = b; }
	for (let i = 0; i < MIX_CHANNELS; i++) out[i] = states[at + i];
	return out;
}

export function mixPaintPigment(ar, ag, ab, br, bg, bb, t, out) {
	return mixPreparedPaintPigment(ar, ag, ab, preparePaintPigment(br, bg, bb), t, out);
}

export function preparePaintPigment(r, g, b) {
	return {r, g, b, pigment:null, wheel:null, chroma:-1, y:0, dr:0, dg:0, db:0, ar:-1, ag:-1, ab:-1, t:-1, o0:0, o1:0, o2:0};
}
export function mixPreparedPaintPigment(ar, ag, ab, incoming, t, out) {
	const {r:br, g:bg, b:bb} = incoming;
	t = clamp(t);
	if (t === 0 || Math.abs(ar - br) + Math.abs(ag - bg) + Math.abs(ab - bb) < 1e-7) { out[0] = ar; out[1] = ag; out[2] = ab; return out; }
	if (t === 1) { out[0] = br; out[1] = bg; out[2] = bb; return out; }
	if (ar === incoming.ar && ag === incoming.ag && ab === incoming.ab && t === incoming.t) {
		out[0] = incoming.o0; out[1] = incoming.o1; out[2] = incoming.o2;
		return out;
	}
	if (!incoming.pigment) {
		const bAt = paintPigmentCellAt(Math.round(clamp(br) * GRID), Math.round(clamp(bg) * GRID), Math.round(clamp(bb) * GRID));
		incoming.pigment = cellData.slice(bAt, bAt + KM);
		incoming.wheel = wheelOf(br, bg, bb, new Float64Array(MIX_CHANNELS));
		incoming.y = Math.max(.0001, .2126 * br + .7152 * bg + .0722 * bb);
		incoming.dr = br - Math.round(clamp(br) * GRID) / GRID;
		incoming.dg = bg - Math.round(clamp(bg) * GRID) / GRID;
		incoming.db = bb - Math.round(clamp(bb) * GRID) / GRID;
	}
	let aAt, ya, dar, dag, dab;
	if (ar === lastAR && ag === lastAG && ab === lastAB && cellKeys[lastAAt / KM] === lastAKey) {
		aAt = lastAAt; ya = lastYA; dar = lastDAR; dag = lastDAG; dab = lastDAB;
	} else {
		const qr = Math.round(clamp(ar) * GRID), qg = Math.round(clamp(ag) * GRID), qb = Math.round(clamp(ab) * GRID);
		aAt = paintPigmentCellAt(qr, qg, qb);
		ya = Math.max(.0001, .2126 * ar + .7152 * ag + .0722 * ab);
		dar = ar - qr / GRID; dag = ag - qg / GRID; dab = ab - qb / GRID;
		wheelOf(ar, ag, ab, za);
		lastAR = ar; lastAG = ag; lastAB = ab; lastAKey = lastCellKey; lastAAt = aAt; lastYA = ya; lastDAR = dar; lastDAG = dag; lastDAB = dab;
	}
	const b = incoming.pigment, yb = incoming.y;
	const concentration = yb * t / (ya * (1 - t) + yb * t), u = 1 - concentration;
	let r = 0, g = 0, bl = 0;
	for (let i = 0, d = 0; i < BANDS; i++, d += 3) {
		const k = Math.max(0, cellData[aAt + i] * u + b[i] * concentration);
		const reflectance = 1 / (1 + k + Math.sqrt(k * k + 2 * k));
		r += reflectance * DISPLAY[d]; g += reflectance * DISPLAY[d + 1]; bl += reflectance * DISPLAY[d + 2];
	}
	kmOut[0] = clamp((r + (cellData[aAt + BANDS] * u + b[BANDS] * concentration)) + dar * u + incoming.dr * concentration);
	kmOut[1] = clamp((g + (cellData[aAt + BANDS + 1] * u + b[BANDS + 1] * concentration)) + dag * u + incoming.dg * concentration);
	kmOut[2] = clamp((bl + (cellData[aAt + BANDS + 2] * u + b[BANDS + 2] * concentration)) + dab * u + incoming.db * concentration);
	for (let i = 0; i < MIX_CHANNELS; i++) zb[i] = za[i] + (incoming.wheel[i] - za[i]) * t;
	mixRescue(kmOut, zb, out);
	incoming.ar = ar; incoming.ag = ag; incoming.ab = ab; incoming.t = t;
	incoming.o0 = out[0]; incoming.o1 = out[1]; incoming.o2 = out[2];
	return out;
}

export function mixPaintHex(a, b, t, pigment = true) {
	const rgb = hex => [1, 3, 5].map(i => Math.pow(parseInt(hex.slice(i, i + 2), 16) / 255, 2.2));
	const left = rgb(a), right = rgb(b), out = [0, 0, 0];
	if (pigment) mixPaintPigment(...left, ...right, t, out);
	else for (let i = 0; i < 3; i++) out[i] = left[i] * (1 - t) + right[i] * t;
	return '#' + out.map(c => Math.round(Math.pow(clamp(c), 1 / 2.2) * 255).toString(16).padStart(2, '0')).join('');
}
