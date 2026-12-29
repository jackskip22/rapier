// SPDX-License-Identifier: AGPL-3.0-only

export const LARGE_PIXELS = 5_000_000;
export const RECOMMENDED_SIDE = 2048;
export const PIXELS = 268_435_456;

import * as RapierHeic from '../images/heic.mjs';
import {checkCanvas, refuseEmpty} from '../images/damaged.mjs';
import {exhausted, isPng, readPng} from './png.mjs';
export {exhausted};

export const isLargePhoto = (width, height) => Number(width) * Number(height) > LARGE_PIXELS;

export function recommendedSize(width, height, side = RECOMMENDED_SIDE) {
	const longest = Math.max(width, height);
	if (!(side > 0 && longest > side)) return {width, height};
	return width >= height
		? {width: side, height: Math.max(1, Math.round(height * side / width))}
		: {width: Math.max(1, Math.round(width * side / height)), height: side};
}

export async function pixelsOf(file, options = {}) {
	const read = await decodedPixels(file, options);
	for (let at = 3; at < read.data.length; at += 4) if (read.data[at]) return read;
	options.signal?.throwIfAborted();
	await refuseEmpty(file);
	return read;
}

const FRAME_FORMATS = ['RGBA', 'RGBX', 'BGRA', 'BGRX'];
const tag4 = (b, at) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);
const u32le = (b, at) => (b[at] | b[at + 1] << 8 | b[at + 2] << 16 | b[at + 3] << 24) >>> 0;

function downscale16To8(data) {
	const out = new Uint8Array(data.length);
	for (let i = 0; i < data.length; i++) out[i] = (data[i] + 128) >> 8;
	return out;
}

async function pngHasAlpha(file, head) {
	if (head.length < 26) return false;
	if (head[25] === 4 || head[25] === 6) return true;
	for (let at = 8, n = 0; at + 8 <= file.size && n < 64; n++) {
		const ch = at + 8 <= head.length ? head.subarray(at, at + 8) : await file.slice(at, at + 8).bytes();
		if (ch.length < 8) return false;
		const len = (ch[0] << 24 | ch[1] << 16 | ch[2] << 8 | ch[3]) >>> 0;
		const tag = tag4(ch, 4);
		if (tag === 'tRNS') return true;
		if (tag === 'IDAT' || tag === 'IEND' || len > 0x7fffffff) return false;
		at += 12 + len;
	}
	return false;
}

async function withoutProfile(file, head) {
	if (head.length >= 30 && tag4(head, 0) === 'RIFF' && tag4(head, 8) === 'WEBP' && tag4(head, 12) === 'VP8X' && (head[20] & 0x20)) {
		const limit = u32le(head, 4) + 8;
		if (u32le(head, 16) !== 10 || limit > file.size) return null;
		for (let at = 30, n = 0; at + 8 <= limit && n < 4096; n++) {
			const chunk = await file.slice(at, at + 8).bytes();
			if (chunk.length < 8) return null;
			const size = u32le(chunk, 4), end = at + 8 + size + (size & 1);
			if (end > limit) return null;
			if (tag4(chunk, 0) === 'ICCP') {
				const top = head.slice(0, 30);
				new DataView(top.buffer, top.byteOffset).setUint32(4, u32le(top, 4) - (end - at), true);
				top[20] &= ~0x20;
				return new Blob([top, file.slice(30, at), file.slice(end)], {type: file.type || 'image/webp'});
			}
			at = end;
		}
		return null;
	}
	if (head.length < 4 || head[0] !== 0xFF || head[1] !== 0xD8) return null;
	const cuts = [];
	for (let at = 2, n = 0; at + 4 <= file.size && n < 4096; n++) {
		const marker = at + 18 <= head.length ? head.subarray(at, at + 18) : await file.slice(at, at + 18).bytes();
		if (marker.length < 4 || marker[0] !== 0xFF) return null;
		if (marker[1] === 0xFF) { at++; continue; }
		if (marker[1] === 0xDA || marker[1] === 0xD9) break;
		if (marker[1] === 0x01 || marker[1] >= 0xD0 && marker[1] <= 0xD7) { at += 2; continue; }
		const size = marker[2] << 8 | marker[3];
		if (size < 2 || at + 2 + size > file.size) return null;
		if (marker[1] === 0xE2 && size >= 16 && marker.length >= 16 && String.fromCharCode(...marker.subarray(4, 16)) === 'ICC_PROFILE\0') {
			cuts.push([at, at + 2 + size]);
		}
		at += 2 + size;
	}
	if (!cuts.length) return null;
	const kept = [];
	let from = 0;
	for (const [start, end] of cuts) { kept.push(file.slice(from, start)); from = end; }
	kept.push(file.slice(from));
	return new Blob(kept, {type: file.type || 'image/jpeg'});
}

function unpackFrame(raw, format, width, height, layout) {
	const plane = Array.isArray(layout) ? layout[0] : null;
	const offset = plane?.offset ?? 0, stride = plane?.stride ?? width * 4;
	if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(stride) || stride < width * 4 ||
		offset + (height - 1) * stride + width * 4 > raw.length) return null;
	const bgr = format[0] === 'B', opaque = format[3] === 'X';
	if (offset === 0 && stride === width * 4 && raw.length === width * height * 4) {
		if (bgr) for (let q = 0; q < raw.length; q += 4) { const b = raw[q]; raw[q] = raw[q + 2]; raw[q + 2] = b; }
		if (opaque) for (let q = 3; q < raw.length; q += 4) raw[q] = 255;
		return raw;
	}
	const out = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++) {
		let s = offset + y * stride, d = y * width * 4;
		if (!bgr && !opaque) out.set(raw.subarray(s, s + width * 4), d);
		else for (let x = 0; x < width; x++, s += 4, d += 4) {
			out[d] = raw[bgr ? s + 2 : s];
			out[d + 1] = raw[s + 1];
			out[d + 2] = raw[bgr ? s : s + 2];
			out[d + 3] = opaque ? 255 : raw[s + 3];
		}
	}
	return out;
}

async function decodedPixels(file, {raw = false, wide = false, signal = null}) {
	if (file?.type === 'image/svg+xml') {
		checkCanvas();
		const img = new Image(), url = URL.createObjectURL(file);
		img.decoding = 'async'; img.src = url;
		try { await img.decode(); } finally { URL.revokeObjectURL(url); }
		const width = img.naturalWidth || img.width, height = img.naturalHeight || img.height;
		if (!(width > 0 && height > 0)) throw Object.assign(new Error('Choose a valid SVG image.'), {shown: true});
		if (width * height > PIXELS) throw Object.assign(new Error('Over ' + PIXELS / 1e6 + ' megapixels.'), {shown: true});
		const canvas = document.createElement('canvas');
		canvas.width = width; canvas.height = height;
		try {
			const context = canvas.getContext('2d', {willReadFrequently: true});
			context.drawImage(img, 0, 0, width, height);
			return {width, height, data: new Uint8Array(context.getImageData(0, 0, width, height).data.buffer)};
		} finally { canvas.width = canvas.height = 0; img.removeAttribute('src'); }
	}
	let source = file;
	if (file && typeof file.bytes === 'function' && typeof file.slice === 'function') {
		const head = await file.slice(0, 64).bytes();
		if (isPng(head) && (raw || wide && head[24] === 16 || await pngHasAlpha(file, head))) {
			signal?.throwIfAborted();
			const own = await readPng(await file.bytes(), PIXELS);
			signal?.throwIfAborted();
			if (own?.data && (raw || !Object.keys(own.options || {}).length && own.data.some(Boolean))) {
				const data = own.bitDepth === 16 && !wide ? downscale16To8(own.data) : own.data;
				return {width: own.width, height: own.height, data, ...(wide && own.bitDepth === 16 && {bitDepth: 16})};
			}
		} else if (RapierHeic.isHeic(head)) {
			const bytes = await file.bytes();
			const meta = RapierHeic.parseHeicMeta(bytes);
			if (meta?.width > 0 && meta.height > 0 && (raw || meta.hasAlpha || wide && meta.bitDepth > 8)) {
				const decoded = await RapierHeic.decodeHeic(bytes, {wide: Boolean(wide && meta.bitDepth > 8), signal, maxPixels: PIXELS});
				return {width: decoded.width, height: decoded.height, data: decoded.data, ...(decoded.bitDepth === 16 && {bitDepth: 16})};
			}
		} else if (raw) {
			source = await withoutProfile(file, head) || file;
		}
	}
	let bitmap;
	try {
		bitmap = await createImageBitmap(source, {premultiplyAlpha: 'none', ...raw && {colorSpaceConversion: 'none'}});
	} catch (hostErr) {
		if (file && typeof file.bytes === 'function') {
			const bytes = await file.bytes();
			if (RapierHeic.isHeic(bytes)) {
				const decoded = await RapierHeic.decodeHeic(bytes, {wide: Boolean(raw && wide), signal, maxPixels: PIXELS});
				return {width: decoded.width, height: decoded.height, data: decoded.data, ...(decoded.bitDepth === 16 && {bitDepth: 16})};
			}
		}
		throw hostErr;
	}
	try {
		checkCanvas();
		const width = bitmap.width, height = bitmap.height;
		if (width * height > PIXELS) throw Object.assign(new Error('Over ' + PIXELS / 1e6 + ' megapixels.'), {shown: true});
		try {
			const frame = new VideoFrame(bitmap, {timestamp: 0});
			try {
				const format = frame.format;
				if (FRAME_FORMATS.includes(format)) {
					const byteLength = frame.allocationSize();
					if (Number.isSafeInteger(byteLength) && byteLength >= width * height * 4) {
						const rawBytes = new Uint8Array(byteLength);
						const layout = await frame.copyTo(rawBytes);
						const data = unpackFrame(rawBytes, format, width, height, layout);
						if (data) return {width, height, data};
					}
				}
			} finally { frame.close(); }
		} catch (error) { if (error.shown || exhausted(error)) throw error; }
		const canvas = document.createElement('canvas');
		canvas.width = width; canvas.height = height;
		try {
			const context = canvas.getContext('2d', {willReadFrequently: true});
			context.drawImage(bitmap, 0, 0);
			return {width, height, data: new Uint8Array(context.getImageData(0, 0, width, height).data.buffer)};
		} finally { canvas.width = canvas.height = 0; }
	} finally { bitmap.close(); }
}

export function orientRgba(data, width, height, orientation = 1) {
	if (orientation <= 1 || orientation > 8) return {width, height, data};
	const swap = orientation >= 5, outW = swap ? height : width, outH = swap ? width : height;
	const out = new Uint8Array(outW * outH * 4);
	for (let dy = 0; dy < outH; dy++) {
		for (let dx = 0; dx < outW; dx++) {
			let sx = dx, sy = dy;
			if (orientation === 2) sx = width - 1 - dx;
			else if (orientation === 3) { sx = width - 1 - dx; sy = height - 1 - dy; }
			else if (orientation === 4) sy = height - 1 - dy;
			else if (orientation === 5) { sx = dy; sy = dx; }
			else if (orientation === 6) { sx = dy; sy = height - 1 - dx; }
			else if (orientation === 7) { sx = width - 1 - dy; sy = height - 1 - dx; }
			else if (orientation === 8) { sx = width - 1 - dy; sy = dx; }
			const s = (sy * width + sx) * 4, d = (dy * outW + dx) * 4;
			out[d] = data[s]; out[d + 1] = data[s + 1]; out[d + 2] = data[s + 2]; out[d + 3] = data[s + 3];
		}
	}
	return {width: outW, height: outH, data: out};
}

export function inscribedValid(cx, cy, hw, hh, angle, width, height) {
	if (!(hw > 0 && hh > 0)) return false;
	const rad = angle * Math.PI / 180, c = Math.cos(rad), s = Math.sin(rad), as = Math.abs(s);
	const u0 = cx * c + cy * s, v0 = -cx * s + cy * c;
	return Math.abs(u0) + hw * c + hh * as <= width / 2 + 1e-5 && Math.abs(v0) + hw * as + hh * c <= height / 2 + 1e-5;
}

export function fitCropToAngle(desired, angle, width, height, minSide = 24) {
	const clampedAngle = Math.max(-45, Math.min(45, Math.round(Number(angle) || 0)));
	const rad = clampedAngle * Math.PI / 180, c = Math.cos(rad), s = Math.sin(rad), as = Math.abs(s);
	const minHalf = Math.min(minSide / 2, width / 4, height / 4);
	let hw = Math.max(minHalf, desired.hw), hh = Math.max(minHalf, desired.hh);
	const k = Math.min(1, (width / 2) / (hw * c + hh * as), (height / 2) / (hw * as + hh * c));
	hw *= k; hh *= k;
	const u0 = desired.cx * c + desired.cy * s, v0 = -desired.cx * s + desired.cy * c;
	const uMax = Math.max(0, width / 2 - (hw * c + hh * as)), vMax = Math.max(0, height / 2 - (hw * as + hh * c));
	const cu = Math.max(-uMax, Math.min(uMax, u0)), cv = Math.max(-vMax, Math.min(vMax, v0));
	return {cx: cu * c - cv * s, cy: cu * s + cv * c, hw, hh, angle: clampedAngle};
}

export function panCrop(box, dx, dy, width, height) {
	const rad = box.angle * Math.PI / 180, c = Math.cos(rad), s = Math.sin(rad), as = Math.abs(s);
	const nx = box.cx + dx, ny = box.cy + dy;
	const u0 = nx * c + ny * s, v0 = -nx * s + ny * c;
	const uMax = Math.max(0, width / 2 - (box.hw * c + box.hh * as)), vMax = Math.max(0, height / 2 - (box.hw * as + box.hh * c));
	const cu = Math.max(-uMax, Math.min(uMax, u0)), cv = Math.max(-vMax, Math.min(vMax, v0));
	return {...box, cx: cu * c - cv * s, cy: cu * s + cv * c};
}

function clipPointRay(ax, ay, bx, by, c, s, halfW, halfH) {
	let tMax = 1;
	const du = (bx - ax) * c + (by - ay) * s, uA = ax * c + ay * s;
	const dv = -(bx - ax) * s + (by - ay) * c, vA = -ax * s + ay * c;
	for (const [valA, dVal, lim] of [[uA, du, halfW], [-uA, -du, halfW], [vA, dv, halfH], [-vA, -dv, halfH]]) {
		if (valA + dVal > lim && dVal > 1e-9) tMax = Math.min(tMax, Math.max(0, (lim - valA) / dVal));
	}
	return [ax + (bx - ax) * tMax, ay + (by - ay) * tMax];
}

export function resizeCrop(start, handle, dx, dy, width, height, minSide = 24) {
	const rad = start.angle * Math.PI / 180, c = Math.cos(rad), s = Math.sin(rad), halfW = width / 2, halfH = height / 2;
	const minDim = Math.min(minSide, width * 0.5, height * 0.5);
	let L = start.cx - start.hw, R = start.cx + start.hw, T = start.cy - start.hh, B = start.cy + start.hh;
	const xRange = (y1, y2) => {
		let lo = -Infinity, hi = Infinity;
		for (const y of [y1, y2]) {
			lo = Math.max(lo, (-halfW - y * s) / c); hi = Math.min(hi, (halfW - y * s) / c);
			if (Math.abs(s) > 1e-9) {
				const a = (y * c - halfH) / s, b = (y * c + halfH) / s;
				lo = Math.max(lo, Math.min(a, b)); hi = Math.min(hi, Math.max(a, b));
			}
		}
		return [lo, hi];
	};
	const yRange = (x1, x2) => {
		let lo = -Infinity, hi = Infinity;
		for (const x of [x1, x2]) {
			lo = Math.max(lo, (-halfH + x * s) / c); hi = Math.min(hi, (halfH + x * s) / c);
			if (Math.abs(s) > 1e-9) {
				const a = (-halfW - x * c) / s, b = (halfW - x * c) / s;
				lo = Math.max(lo, Math.min(a, b)); hi = Math.min(hi, Math.max(a, b));
			}
		}
		return [lo, hi];
	};
	if (handle === 'e') { const [, hi] = xRange(T, B); R = Math.max(L + minDim, Math.min(hi, R + dx)); }
	else if (handle === 'w') { const [lo] = xRange(T, B); L = Math.min(R - minDim, Math.max(lo, L + dx)); }
	else if (handle === 's') { const [, hi] = yRange(L, R); B = Math.max(T + minDim, Math.min(hi, B + dy)); }
	else if (handle === 'n') { const [lo] = yRange(L, R); T = Math.min(B - minDim, Math.max(lo, T + dy)); }
	else {
		const moveW = handle.includes('w'), moveN = handle.includes('n');
		const ax = moveW ? R : L, ay = moveN ? B : T;
		const minX = moveW ? ax - minDim : ax + minDim, minY = moveN ? ay - minDim : ay + minDim;
		let tx = moveW ? Math.min(minX, L + dx) : Math.max(minX, R + dx);
		let ty = moveN ? Math.min(minY, T + dy) : Math.max(minY, B + dy);
		const [xLo, xHi] = xRange(ay, ay), [yLo, yHi] = yRange(ax, ax);
		tx = Math.max(xLo, Math.min(xHi, tx));
		ty = Math.max(yLo, Math.min(yHi, ty));
		[tx, ty] = clipPointRay(minX, minY, tx, ty, c, s, halfW, halfH);
		if (moveW) L = tx; else R = tx;
		if (moveN) T = ty; else B = ty;
	}
	const box = {cx: (L + R) / 2, cy: (T + B) / 2, hw: (R - L) / 2, hh: (B - T) / 2, angle: start.angle};
	return inscribedValid(box.cx, box.cy, box.hw, box.hh, box.angle, width, height) ? box : fitCropToAngle(box, start.angle, width, height, minDim);
}

export function normalizeCrop(box, width, height) {
	if (!box) return null;
	const angle = Math.round(box.angle || 0), cx = box.cx / width, cy = box.cy / height, hw = box.hw / width, hh = box.hh / height;
	if (angle === 0 && Math.abs(cx) < 5e-4 && Math.abs(cy) < 5e-4 && hw > 0.4995 && hh > 0.4995) return null;
	return Object.freeze({angle, cx, cy, hw, hh});
}

export function denormalizeCrop(crop, width, height) {
	if (!crop) return {cx: 0, cy: 0, hw: width / 2, hh: height / 2, angle: 0};
	return fitCropToAngle({cx: crop.cx * width, cy: crop.cy * height, hw: crop.hw * width, hh: crop.hh * height}, crop.angle, width, height);
}

export const cropKey = crop => crop ? [crop.angle, crop.cx.toFixed(5), crop.cy.toFixed(5), crop.hw.toFixed(5), crop.hh.toFixed(5)].join(',') : '';

export function cropPixels(picture, crop) {
	if (!crop) return picture;
	const srcW = picture.width, srcH = picture.height, src = picture.data;
	const outW = Math.max(1, Math.round(2 * crop.hw * srcW)), outH = Math.max(1, Math.round(2 * crop.hh * srcH));
	const Ctor = src.constructor, out = new Ctor(outW * outH * 4);
	const maxAlpha = Ctor === Float32Array ? 1 : Ctor === Uint16Array ? 65535 : 255;
	const isFloat = Ctor === Float32Array;
	if (crop.angle === 0) {
		const x0 = Math.max(0, Math.min(srcW - outW, Math.round(srcW / 2 + (crop.cx - crop.hw) * srcW)));
		const y0 = Math.max(0, Math.min(srcH - outH, Math.round(srcH / 2 + (crop.cy - crop.hh) * srcH)));
		for (let y = 0; y < outH; y++) {
			const rowStart = ((y0 + y) * srcW + x0) * 4;
			out.set(src.subarray(rowStart, rowStart + outW * 4), y * outW * 4);
		}
		return {...picture, width: outW, height: outH, data: out};
	}
	const rad = crop.angle * Math.PI / 180, c = Math.cos(rad), s = Math.sin(rad);
	const cxPx = crop.cx * srcW, cyPx = crop.cy * srcH, halfW = crop.hw * srcW, halfH = crop.hh * srcH;
	const stepX = outW > 1 ? 2 * halfW / outW : 0, stepY = outH > 1 ? 2 * halfH / outH : 0;
	const startX = cxPx - halfW + stepX * 0.5, startY = cyPx - halfH + stepY * 0.5;
	const centerSrcX = srcW * 0.5 - 0.5, centerSrcY = srcH * 0.5 - 0.5;
	for (let dy = 0; dy < outH; dy++) {
		const py = startY + dy * stepY;
		for (let dx = 0; dx < outW; dx++) {
			const px = startX + dx * stepX;
			const su = Math.max(0, Math.min(srcW - 1, centerSrcX + px * c + py * s));
			const sv = Math.max(0, Math.min(srcH - 1, centerSrcY - px * s + py * c));
			const x0 = Math.floor(su), y0 = Math.floor(sv), x1 = Math.min(srcW - 1, x0 + 1), y1 = Math.min(srcH - 1, y0 + 1);
			const fx = su - x0, fy = sv - y0;
			const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
			const i00 = (y0 * srcW + x0) * 4, i10 = (y0 * srcW + x1) * 4, i01 = (y1 * srcW + x0) * 4, i11 = (y1 * srcW + x1) * 4;
			const a00 = src[i00 + 3], a10 = src[i10 + 3], a01 = src[i01 + 3], a11 = src[i11 + 3];
			const a = w00 * a00 + w10 * a10 + w01 * a01 + w11 * a11;
			const dst = (dy * outW + dx) * 4;
			if (a00 === maxAlpha && a10 === maxAlpha && a01 === maxAlpha && a11 === maxAlpha || a <= 0) {
				for (let ch = 0; ch < 3; ch++) {
					const v = w00 * src[i00 + ch] + w10 * src[i10 + ch] + w01 * src[i01 + ch] + w11 * src[i11 + ch];
					out[dst + ch] = isFloat ? v : Math.round(v);
				}
			} else {
				const aw00 = w00 * a00, aw10 = w10 * a10, aw01 = w01 * a01, aw11 = w11 * a11;
				for (let ch = 0; ch < 3; ch++) {
					const v = (aw00 * src[i00 + ch] + aw10 * src[i10 + ch] + aw01 * src[i01 + ch] + aw11 * src[i11 + ch]) / a;
					out[dst + ch] = isFloat ? v : Math.max(0, Math.min(maxAlpha, Math.round(v)));
				}
			}
			out[dst + 3] = isFloat ? a : Math.round(a);
		}
	}
	return {...picture, width: outW, height: outH, data: out};
}

export function lossyPng(own) {
	const keys = Object.keys(own.options || {});
	if (keys.length && !(keys.length === 1 && keys[0] === 'icc') && !(own.options.colorSpace === 'display-p3' && own.options.transferFunction === 'srgb' && keys.length === 2)) return null;
	return own;
}
