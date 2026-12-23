// SPDX-License-Identifier: AGPL-3.0-only

export const LARGE_PIXELS = 5_000_000;
export const RECOMMENDED_SIDE = 2048;
export const PIXELS = 268_435_456;

export const exhausted = error => error?.code === 'JXL_MEMORY' ||
	/out of memory|allocation failed|Array buffer allocation|Invalid (?:typed )?array length/i.test(String(error?.message || ''));

export const isLargePhoto = (width, height) => Number(width) * Number(height) > LARGE_PIXELS;

export function recommendedSize(width, height, side = RECOMMENDED_SIDE) {
	const longest = Math.max(width, height);
	if (!(side > 0 && longest > side)) return {width, height};
	return width >= height
		? {width: side, height: Math.max(1, Math.round(height * side / width))}
		: {width: Math.max(1, Math.round(width * side / height)), height: side};
}

import * as RapierHeic from '../images/heic.mjs';
import {wholeFile} from '../images/jxl/v7/whole-file.mjs';

export async function refuseDamaged(file, signal) {
	const read = await wholeFile(file, signal).catch(error => { if (error?.name === 'AbortError') throw error; return null; });
	if (!read || read.opaque || read.sound && !await read.sound()) throw new Error('This picture is damaged and can\u2019t be converted.');
}

export async function pixelsOf(file, options = {}) {
	const read = await decodedPixels(file, options);
	for (let at = 3; at < read.data.length; at += 4) if (read.data[at]) return read;
	await refuseDamaged(file, options.signal);
	return read;
}

async function decodedPixels(file, {raw = false, wide = false, signal = null}) {
	if (file?.type === 'image/svg+xml') {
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
	let bitmap;
	try {
		if (wide && file && typeof file.arrayBuffer === 'function') {
			const head = new Uint8Array(await file.slice(0, 64).arrayBuffer());
			if (RapierHeic.isHeic(head)) {
				const bytes = new Uint8Array(await file.arrayBuffer());
				if (RapierHeic.heicBitDepth(bytes) > 8) {
					const decoded = await RapierHeic.decodeHeic(bytes, {wide: true, signal, maxPixels: PIXELS});
					return {width: decoded.width, height: decoded.height, data: decoded.data, ...(decoded.bitDepth === 16 && {bitDepth: 16})};
				}
			}
		}
		bitmap = await createImageBitmap(file, {premultiplyAlpha: 'none', ...raw && {colorSpaceConversion: 'none'}});
	} catch (hostErr) {
		if (file && typeof file.arrayBuffer === 'function') {
			const bytes = new Uint8Array(await file.arrayBuffer());
			if (RapierHeic.isHeic(bytes)) {
				const decoded = await RapierHeic.decodeHeic(bytes, {wide: Boolean(raw && wide), signal, maxPixels: PIXELS});
				return {width: decoded.width, height: decoded.height, data: decoded.data, ...(decoded.bitDepth === 16 && {bitDepth: 16})};
			}
		}
		throw hostErr;
	}
	try {
		const width = bitmap.width, height = bitmap.height;
		if (width * height > PIXELS) throw Object.assign(new Error('Over ' + PIXELS / 1e6 + ' megapixels.'), {shown: true});
		try {
			const canvas = document.createElement('canvas'), gl = canvas.getContext('webgl', {premultipliedAlpha: false, alpha: true, antialias: false});
			if (!gl || width > gl.getParameter(gl.MAX_TEXTURE_SIZE) || height > gl.getParameter(gl.MAX_TEXTURE_SIZE)) throw new Error('canvas');
			const texture = gl.createTexture(), buffer = gl.createFramebuffer();
			try {
				gl.bindTexture(gl.TEXTURE_2D, texture);
				gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
			gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
				gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
				gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
				if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('canvas');
				const out = new Uint8Array(width * height * 4);
				gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, out);
				return {width, height, data: out};
			} finally {
				gl.bindFramebuffer(gl.FRAMEBUFFER, null);
				gl.bindTexture(gl.TEXTURE_2D, null);
				if (texture) gl.deleteTexture?.(texture);
				if (buffer) gl.deleteFramebuffer?.(buffer);
				gl.getExtension('WEBGL_lose_context')?.loseContext();
				canvas.width = canvas.height = 0;
			}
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

function resizeRgba(src, srcW, srcH, outW, outH) {
	if (srcW === outW && srcH === outH) return src;
	const out = new Uint8Array(outW * outH * 4);
	for (let dy = 0; dy < outH; dy++) {
		const sv = Math.max(0, Math.min(srcH - 1, (dy + 0.5) * srcH / outH - 0.5));
		const y0 = Math.floor(sv), y1 = Math.min(srcH - 1, y0 + 1), fy = sv - y0;
		for (let dx = 0; dx < outW; dx++) {
			const su = Math.max(0, Math.min(srcW - 1, (dx + 0.5) * srcW / outW - 0.5));
			const x0 = Math.floor(su), x1 = Math.min(srcW - 1, x0 + 1), fx = su - x0;
			const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
			const i00 = (y0 * srcW + x0) * 4, i10 = (y0 * srcW + x1) * 4, i01 = (y1 * srcW + x0) * 4, i11 = (y1 * srcW + x1) * 4;
			const dst = (dy * outW + dx) * 4;
			for (let ch = 0; ch < 4; ch++) out[dst + ch] = Math.round(w00 * src[i00 + ch] + w10 * src[i10 + ch] + w01 * src[i01 + ch] + w11 * src[i11 + ch]);
		}
	}
	return out;
}


export function lossyPng(own) {
	const keys = Object.keys(own.options || {});
	if (keys.length && !(keys.length === 1 && keys[0] === 'icc') && !(own.options.colorSpace === 'display-p3' && own.options.transferFunction === 'srgb' && keys.length === 2)) return null;
	return own;
}
