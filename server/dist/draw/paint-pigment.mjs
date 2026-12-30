// SPDX-License-Identifier: AGPL-3.0-only
import {PAINT_PRIMARY, PAINT_DISPLAY} from './paint-pigment-data.mjs';
import {mixState, MIX_CHANNELS, MIX_WHEEL} from './paint-mix.mjs';
import {wasmBytes} from '../images/jxl/wasm-text.mjs';
import {PAINT_PIGMENT_WASM} from './paint-pigment-bytes.mjs';

const BANDS = PAINT_PRIMARY.length, KM = BANDS + 3;
export const PAINT_PIGMENT_CHANNELS = KM + MIX_CHANNELS;
const clamp = x => Math.max(0, Math.min(1, x));
const GRID = 1023, DEG = Math.PI / 180, ROW_CAP = 4096;

let wasm, memF64, wasmOut, rowRgba, rowMask, rowVol, rowTooth;
let curBR = NaN, curBG = NaN, curBB = NaN;
const toothRowTiles = new Array(64);
const spanPix = new Int32Array(ROW_CAP), spanLen = new Int32Array(ROW_CAP);

function initWasm() {
	wasm = new WebAssembly.Instance(new WebAssembly.Module(wasmBytes(PAINT_PIGMENT_WASM)), {m: Math}).exports;
	const buf = wasm.memory.buffer;
	memF64 = new Float64Array(buf);
	const memF32 = new Float32Array(buf);
	wasmOut = new Float64Array(buf, 0, 3);
	rowRgba = new Float32Array(buf, 0xC22000, ROW_CAP * 4);
	rowMask = new Float32Array(buf, 0xC32000, ROW_CAP);
	rowVol = new Uint8Array(buf, 0xC36000, ROW_CAP);
	rowTooth = new Uint8Array(buf, 0xC37000, ROW_CAP);
	for (let i = 0; i < MIX_WHEEL.length; i++) {
		memF64[76 + i] = MIX_WHEEL[i][0] * DEG;
		memF64[88 + i] = MIX_WHEEL[i][1] * DEG;
	}
	for (let i = 0; i < BANDS; i++) {
		for (let j = 0; j < 6; j++) memF64[104 + j * 40 + i] = PAINT_PRIMARY[i][j];
		for (let j = 0; j < 3; j++) memF64[352 + j * 40 + i] = PAINT_DISPLAY[i][j];
	}
	for (let rem = 0; rem < 3; rem++) {
		const scale = Math.pow(2, rem - 1);
		for (let i = 0; i <= 256; i++) memF32[1056 + rem * 257 + i] = Math.cbrt((1 + i / 256) * scale);
	}
	wasm.init();
}

export function paintPigmentRGB(pigment, out, offset = 0) {
	if (!wasm) initWasm();
	for (let i = 0; i < KM; i++) memF64[4 + i] = pigment[offset + i];
	for (let i = 0; i < MIX_CHANNELS; i++) memF64[68 + i] = pigment[offset + KM + i];
	wasm.kmDecode(32);
	wasm.mixRescue(wasmOut[0], wasmOut[1], wasmOut[2], 0x220);
	out[0] = wasmOut[0]; out[1] = wasmOut[1]; out[2] = wasmOut[2];
	return out;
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
	if (!wasm) initWasm();
	const qr = Math.round(clamp(r) * GRID), qg = Math.round(clamp(g) * GRID), qb = Math.round(clamp(b) * GRID);
	const at = wasm.cellAt(qr, qg, qb) >>> 3;
	for (let i = 0; i < KM; i++) out[offset + i] = memF64[at + i];
	out[offset + BANDS] += r - qr / GRID;
	out[offset + BANDS + 1] += g - qg / GRID;
	out[offset + BANDS + 2] += b - qb / GRID;
	return out;
}
export function paintWetRGB(pigment, out, offset = 0) { return paintPigmentRGB(pigment, out, offset); }

export function writePaintRGB(r, g, b, out) { out[0] = r; out[1] = g; out[2] = b; return out; }
export function readPaintRGB(source, out) { out[0] = source[0]; out[1] = source[1]; out[2] = source[2]; return out; }

export function mixPaintPigment(ar, ag, ab, br, bg, bb, t, out) {
	t = clamp(t);
	if (t === 0 || Math.abs(ar - br) + Math.abs(ag - bg) + Math.abs(ab - bb) < 1e-7) { out[0] = ar; out[1] = ag; out[2] = ab; return out; }
	if (t === 1) { out[0] = br; out[1] = bg; out[2] = bb; return out; }
	if (!wasm) initWasm();
	wasm.mixPair(ar, ag, ab, br, bg, bb, t);
	out[0] = wasmOut[0]; out[1] = wasmOut[1]; out[2] = wasmOut[2];
	return out;
}

export function preparePaintPigment(r, g, b) {
	return {r, g, b};
}

export function mixPreparedPaintPigment(ar, ag, ab, incoming, t, out) {
	const {r: br, g: bg, b: bb} = incoming;
	t = clamp(t);
	if (t === 0 || Math.abs(ar - br) + Math.abs(ag - bg) + Math.abs(ab - bb) < 1e-7) { out[0] = ar; out[1] = ag; out[2] = ab; return out; }
	if (t === 1) { out[0] = br; out[1] = bg; out[2] = bb; return out; }
	if (br !== curBR || bg !== curBG || bb !== curBB) { if (!wasm) initWasm(); wasm.setB(br, bg, bb); curBR = br; curBG = bg; curBB = bb; }
	wasm.mix(ar, ag, ab, t);
	out[0] = wasmOut[0]; out[1] = wasmOut[1]; out[2] = wasmOut[2];
	return out;
}

export function blendPigmentBox(surface, box, r, g, b, alpha, opacity, locked, bodyUnit) {
	if (r !== curBR || g !== curBG || b !== curBB) { if (!wasm) initWasm(); wasm.setB(r, g, b); curBR = r; curBG = g; curBB = b; }
	const {x0, y0, w, h, mask, spans} = box, D = surface.data, W = surface.width, V = surface.volume;
	const bite = surface.bite, body = surface.body, hasTooth = bite > 0 && !locked ? 1 : 0, hasVol = V ? 1 : 0;
	const touchVol = hasVol && (body > 0 || alpha < 1), lockFlag = locked ? 1 : 0;
	let tileTy = -1, tileTx0 = 0, tileSpan = 0, packed = 0, count = 0;
	const flush = () => {
		wasm.blendRow(packed, opacity, alpha, bite, body, bodyUnit, lockFlag, hasTooth, hasVol);
		for (let s = 0, off = 0; s < count; s++) {
			const pix = spanPix[s], len = spanLen[s];
			D.set(rowRgba.subarray(off * 4, (off + len) * 4), pix * 4);
			if (touchVol) V.set(rowVol.subarray(off, off + len), pix);
			off += len;
		}
		packed = 0; count = 0;
	};
	for (let j = 0; j < h; j++) {
		const from = spans ? spans[j * 2] : 0, to = spans ? spans[j * 2 + 1] : w;
		if (from >= to) continue;
		const y = y0 + j, row = (y & 63) * 64;
		if (hasTooth) {
			const ty = y >> 6;
			if (ty !== tileTy) {
				tileTy = ty; tileTx0 = x0 >> 6; tileSpan = ((x0 + w - 1) >> 6) - tileTx0 + 1;
				for (let k = 0; k < tileSpan; k++) toothRowTiles[k] = null;
			}
		}
		for (let i = from; i < to; i += ROW_CAP) {
			const len = Math.min(ROW_CAP, to - i);
			if (packed + len > ROW_CAP) flush();
			const pix = y * W + x0 + i, p0 = pix * 4, m0 = j * w + i;
			rowRgba.set(D.subarray(p0, p0 + len * 4), packed * 4);
			rowMask.set(mask.subarray(m0, m0 + len), packed);
			if (touchVol) rowVol.set(V.subarray(pix, pix + len), packed);
			if (hasTooth) {
				for (let cx = x0 + i, dst = packed, rem = len; rem > 0; ) {
					const xIn = cx & 63, run = Math.min(rem, 64 - xIn), idx = (cx >> 6) - tileTx0;
					let tile = toothRowTiles[idx];
					if (!tile) toothRowTiles[idx] = tile = surface._toothTileFor(cx, y);
					rowTooth.set(tile.subarray(row + xIn, row + xIn + run), dst);
					cx += run; dst += run; rem -= run;
				}
			}
			spanPix[count] = pix; spanLen[count++] = len; packed += len;
		}
	}
	if (packed > 0) flush();
}

export function mixPaintHex(a, b, t, pigment = true) {
	const rgb = hex => [1, 3, 5].map(i => Math.pow(parseInt(hex.slice(i, i + 2), 16) / 255, 2.2));
	const left = rgb(a), right = rgb(b), out = [0, 0, 0];
	if (pigment) mixPaintPigment(...left, ...right, t, out);
	else for (let i = 0; i < 3; i++) out[i] = left[i] * (1 - t) + right[i] * t;
	return '#' + out.map(c => Math.round(Math.pow(clamp(c), 1 / 2.2) * 255).toString(16).padStart(2, '0')).join('');
}
