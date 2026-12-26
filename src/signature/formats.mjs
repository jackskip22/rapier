import {signingPenPath} from '../draw/pen-path.mjs';
import {crc32} from '../images/crc32.mjs';
import {openArchive, openTextBundle} from '../images/archive.mjs';
import {readOpenRasterMembers} from '../images/openraster.mjs';
import {zipStored} from '../notes/zip-records.mjs';
import {blockText} from '../agent/text-surface.mjs';
import {
	DEFAULT_SIGNATURE_WIDTH,
	DEFAULT_SIGNATURE_HEIGHT,
	normalizeSignatureStrokes,
	normalizeSignatureBox,
	buildSignatureSVG,
	readSignatureSVG,
	normalizeSignatureLayout,
	findMarkdownSignatureBoxes,
	addMarkdownSignatureBox,
	updateMarkdownSignatureBox,
	formatSignatureFence,
} from './box.mjs';
import {detectMarkdownSignatures, applyDetectedMarkdownBoxes, saysWhoSigned} from './detect.mjs';
import {writeSignedPdf} from './pdf-writer.mjs';
import {decodeEntities, pictureName, withoutLook, writtenWords} from './pictures.mjs';
import {parseLayout} from '../spec/md-layout.mjs';
import {codeFence, definedAddress, isFileLine, pictureLine, signatureFence, signatureMark} from './lines.mjs';
import {drawnMarkdown, numberNotes} from './drawn.mjs';
import {lookLines} from './looks.mjs';
import {decodeCarried} from '../kit/ledger/carried.mjs';
import {signedBy} from './signed-by.mjs';
import {asWritten, inlineRuns} from './inline.mjs';

const encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const looseDecoder = new TextDecoder('utf-8', {fatal: false, ignoreBOM: true});

export const SIGNATURE_KINDS = Object.freeze([
	'pdf',
	'markdown',
	'text',
	'html',
	'docx',
	'dotx',
	'textpack',
	'ora',
]);

const KIND_SET = new Set(SIGNATURE_KINDS);

const DEFAULT_EXT_BY_KIND = Object.freeze({
	pdf: '.pdf',
	markdown: '.md',
	text: '.txt',
	html: '.html',
	docx: '.docx',
	dotx: '.dotx',
	textpack: '.textpack',
	ora: '.ora',
});

export function isSignatureKind(kind) {
	return typeof kind === 'string' && KIND_SET.has(kind);
}

export function classifySignatureFormat(filename, mime = '') {
	const name = String(filename || '').trim().toLowerCase();
	const type = String(mime || '').toLowerCase().split(';')[0].trim();
	if (name.endsWith('.pdf') || type === 'application/pdf') return 'pdf';
	if (name.endsWith('.ora') || type === 'image/openraster') return 'ora';
	if (name.endsWith('.dotx') || type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.template') return 'dotx';
	if (name.endsWith('.docx') || type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return 'docx';
	if (name.endsWith('.textpack')) return 'textpack';
	if (/\.x?html?$/.test(name) || type === 'text/html' || type === 'application/xhtml+xml') return 'html';
	if (name.endsWith('.txt') || type === 'text/plain') return 'text';
	if (name.endsWith('.md') || name.endsWith('.markdown') || type === 'text/markdown') return 'markdown';
	return null;
}

export function defaultFilenameForKind(kind) {
	return 'document' + (DEFAULT_EXT_BY_KIND[kind] || '.bin');
}

export function mimeForSignatureFormat(filename, kind = '') {
	const lower = String(filename || '').trim().toLowerCase();
	const resolved = isSignatureKind(kind) ? kind : (classifySignatureFormat(filename) || 'pdf');
	if (lower.endsWith('.xhtml')) return 'application/xhtml+xml';
	if (resolved === 'html') return 'text/html;charset=utf-8';
	if (resolved === 'markdown') return 'text/markdown;charset=utf-8';
	if (resolved === 'text') return 'text/plain;charset=utf-8';
	if (resolved === 'docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
	if (resolved === 'dotx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.template';
	if (resolved === 'textpack') return 'application/zip';
	if (resolved === 'ora') return 'image/openraster';
	return 'application/pdf';
}

export function sanitizeSignatureFilename(name, kind = 'pdf') {
	const fallback = defaultFilenameForKind(kind);
	const cleaned = String(name || fallback)
		.replace(/[\\/:*?"<>|\u0000-\u001f\u007f-\u009f]+/g, '-')
		.replace(/^\.+/, '')
		.replace(/[. ]+$/, '')
		.trim()
		.slice(0, 140);
	return cleaned || fallback;
}

export function signedFilenameFor(filename, kind = '') {
	const resolved = isSignatureKind(kind) ? kind : (classifySignatureFormat(filename) || 'pdf');
	const cleaned = sanitizeSignatureFilename(filename, resolved);
	const compound = /^(.*)(\.rapier\.html)$/i.exec(cleaned);
	let stem, ext;
	if (compound && compound[1]) {
		stem = compound[1];
		ext = compound[2];
	} else {
		const m = /^(.*?)(\.[A-Za-z0-9]{1,16})$/.exec(cleaned);
		if (m && m[1]) {
			stem = m[1];
			ext = m[2];
		} else {
			stem = cleaned;
			ext = DEFAULT_EXT_BY_KIND[resolved] || '.pdf';
		}
	}
	stem = stem.slice(0, 100) || 'document';
	return (stem.endsWith('-signed') ? stem : stem + '-signed') + ext;
}

function escapeXml(value) {
	return String(value ?? '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

function concatBytes(parts) {
	const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
	const out = new Uint8Array(total);
	let off = 0;
	for (const p of parts) {
		out.set(p, off);
		off += p.byteLength;
	}
	return out;
}

function hasUtf8Bom(bytes) {
	return bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
}

function decodeUtf8WithBom(bytes) {
	const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
	const bom = hasUtf8Bom(u8);
	const slice = bom ? u8.subarray(3) : u8;
	let text;
	try {
		text = utf8Decoder.decode(slice);
	} catch (_) {
		text = looseDecoder.decode(slice);
	}
	return {bom, text};
}

function toBase64(bytes) {
	const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	let bin = '';
	for (let i = 0; i < u8.length; i += 0x8000) {
		bin += String.fromCharCode(...u8.subarray(i, Math.min(u8.length, i + 0x8000)));
	}
	return btoa(bin);
}

async function zlibCompress(rawBytes) {
	const cs = new CompressionStream('deflate');
	const writer = cs.writable.getWriter();
	const writeDone = writer.write(rawBytes).then(() => writer.close());
	const out = new Uint8Array(await new Response(cs.readable).arrayBuffer());
	await writeDone;
	return out;
}

async function zlibDecompress(compBytes) {
	const ds = new DecompressionStream('deflate');
	const writer = ds.writable.getWriter();
	const writeDone = writer.write(compBytes).then(() => writer.close());
	const out = new Uint8Array(await new Response(ds.readable).arrayBuffer());
	await writeDone;
	return out;
}

function pngChunk(type, data) {
	const typeBytes = encoder.encode(type);
	const out = new Uint8Array(12 + data.byteLength);
	const dv = new DataView(out.buffer);
	dv.setUint32(0, data.byteLength, false);
	out.set(typeBytes, 4);
	out.set(data, 8);
	const sum = crc32(out.subarray(4, 8 + data.byteLength));
	dv.setUint32(8 + data.byteLength, sum >>> 0, false);
	return out;
}

const PNG_SIG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export async function encodePngRgba(width, height, rgba) {
	const w = Math.max(1, Math.round(width));
	const h = Math.max(1, Math.round(height));
	const stride = w * 4;
	const raw = new Uint8Array(h * (1 + stride));
	for (let y = 0; y < h; y++) {
		raw[y * (1 + stride)] = 0;
		raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (1 + stride) + 1);
	}
	const ihdr = new Uint8Array(13);
	const idv = new DataView(ihdr.buffer);
	idv.setUint32(0, w, false);
	idv.setUint32(4, h, false);
	ihdr[8] = 8;
	ihdr[9] = 6;
	ihdr[10] = 0;
	ihdr[11] = 0;
	ihdr[12] = 0;
	const idat = await zlibCompress(raw);
	return concatBytes([
		PNG_SIG,
		pngChunk('IHDR', ihdr),
		pngChunk('IDAT', idat),
		pngChunk('IEND', new Uint8Array(0)),
	]);
}

function paethPredictor(a, b, c) {
	const p = a + b - c;
	const pa = Math.abs(p - a);
	const pb = Math.abs(p - b);
	const pc = Math.abs(p - c);
	if (pa <= pb && pa <= pc) return a;
	return pb <= pc ? b : c;
}

export async function decodePngRgba(pngBytes) {
	const u8 = pngBytes instanceof Uint8Array ? pngBytes : new Uint8Array(pngBytes);
	if (u8.byteLength < 33) throw new Error('Invalid PNG');
	for (let i = 0; i < 8; i++) {
		if (u8[i] !== PNG_SIG[i]) throw new Error('Invalid PNG header');
	}
	const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
	let width = 0, height = 0, bitDepth = 8, colorType = 6, interlace = 0;
	let palette = null, trns = null;
	const idats = [];
	let at = 8;
	while (at + 12 <= u8.byteLength) {
		const len = dv.getUint32(at, false);
		const type = String.fromCharCode(u8[at + 4], u8[at + 5], u8[at + 6], u8[at + 7]);
		const start = at + 8;
		const end = start + len;
		if (end + 4 > u8.byteLength) break;
		const chunk = u8.subarray(start, end);
		if (type === 'IHDR') {
			width = dv.getUint32(start, false);
			height = dv.getUint32(start + 4, false);
			bitDepth = chunk[8];
			colorType = chunk[9];
			interlace = chunk[12];
		} else if (type === 'PLTE') {
			palette = chunk;
		} else if (type === 'tRNS') {
			trns = chunk;
		} else if (type === 'IDAT') {
			idats.push(chunk);
		} else if (type === 'IEND') {
			break;
		}
		at = end + 4;
	}
	if (!width || !height || !idats.length || interlace !== 0) {
		throw new Error('Unsupported PNG layout');
	}
	const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
	const rowBytes = Math.ceil((width * channels * bitDepth) / 8);
	const bpp = Math.max(1, Math.ceil((channels * bitDepth) / 8));
	const inflated = await zlibDecompress(concatBytes(idats));
	const unfiltered = new Uint8Array(height * rowBytes);
	for (let y = 0; y < height; y++) {
		const filter = inflated[y * (1 + rowBytes)] || 0;
		const srcOff = y * (1 + rowBytes) + 1;
		const dstOff = y * rowBytes;
		const prevOff = (y - 1) * rowBytes;
		for (let x = 0; x < rowBytes; x++) {
			const raw = inflated[srcOff + x] || 0;
			const left = x >= bpp ? unfiltered[dstOff + x - bpp] : 0;
			const up = y > 0 ? unfiltered[prevOff + x] : 0;
			const upLeft = y > 0 && x >= bpp ? unfiltered[prevOff + x - bpp] : 0;
			let val = raw;
			if (filter === 1) val = (raw + left) & 0xff;
			else if (filter === 2) val = (raw + up) & 0xff;
			else if (filter === 3) val = (raw + ((left + up) >> 1)) & 0xff;
			else if (filter === 4) val = (raw + paethPredictor(left, up, upLeft)) & 0xff;
			unfiltered[dstOff + x] = val;
		}
	}
	const rgba = new Uint8Array(width * height * 4);
	const readSample = (rowOff, sampleIdx) => {
		if (bitDepth === 8) return unfiltered[rowOff + sampleIdx];
		if (bitDepth === 16) return unfiltered[rowOff + sampleIdx * 2];
		const perByte = 8 / bitDepth;
		const byteVal = unfiltered[rowOff + Math.floor(sampleIdx / perByte)];
		const shift = 8 - bitDepth * ((sampleIdx % perByte) + 1);
		const mask = (1 << bitDepth) - 1;
		return (byteVal >> shift) & mask;
	};
	const scaleDepth = bitDepth < 8 && colorType !== 3 ? 255 / ((1 << bitDepth) - 1) : 1;
	for (let y = 0; y < height; y++) {
		const rowOff = y * rowBytes;
		for (let x = 0; x < width; x++) {
			const outIdx = (y * width + x) * 4;
			if (colorType === 6) {
				rgba[outIdx] = readSample(rowOff, x * 4);
				rgba[outIdx + 1] = readSample(rowOff, x * 4 + 1);
				rgba[outIdx + 2] = readSample(rowOff, x * 4 + 2);
				rgba[outIdx + 3] = readSample(rowOff, x * 4 + 3);
			} else if (colorType === 2) {
				const r = readSample(rowOff, x * 3);
				const g = readSample(rowOff, x * 3 + 1);
				const b = readSample(rowOff, x * 3 + 2);
				rgba[outIdx] = r;
				rgba[outIdx + 1] = g;
				rgba[outIdx + 2] = b;
				rgba[outIdx + 3] = trns && trns.byteLength >= 6 && r === trns[1] && g === trns[3] && b === trns[5] ? 0 : 255;
			} else if (colorType === 4) {
				const g = readSample(rowOff, x * 2);
				rgba[outIdx] = g;
				rgba[outIdx + 1] = g;
				rgba[outIdx + 2] = g;
				rgba[outIdx + 3] = readSample(rowOff, x * 2 + 1);
			} else if (colorType === 3) {
				const idx = readSample(rowOff, x);
				rgba[outIdx] = palette ? (palette[idx * 3] || 0) : 0;
				rgba[outIdx + 1] = palette ? (palette[idx * 3 + 1] || 0) : 0;
				rgba[outIdx + 2] = palette ? (palette[idx * 3 + 2] || 0) : 0;
				rgba[outIdx + 3] = trns && idx < trns.byteLength ? trns[idx] : 255;
			} else {
				const rawG = readSample(rowOff, x);
				const g = Math.round(rawG * scaleDepth);
				rgba[outIdx] = g;
				rgba[outIdx + 1] = g;
				rgba[outIdx + 2] = g;
				rgba[outIdx + 3] = trns && trns.byteLength >= 2 && rawG === trns[1] ? 0 : 255;
			}
		}
	}
	return {width, height, rgba};
}

function svgPathToPolygons(d, mapPt) {
	const tokens = String(d || '').match(/[A-Za-z]|[+-]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][+-]?\d+)?/g) || [];
	const arities = {M: 2, L: 2, Q: 4, T: 2, C: 6};
	const polys = [];
	let cur = null;
	let at = 0, cmd = '', prev = '', x = 0, y = 0, sx = 0, sy = 0, qx = 0, qy = 0;
	while (at < tokens.length) {
		if (/^[A-Za-z]$/.test(tokens[at])) cmd = tokens[at++];
		if (!cmd) break;
		const upper = cmd.toUpperCase();
		const rel = cmd !== upper;
		if (upper === 'Z') {
			if (cur && cur.length >= 3) polys.push(cur);
			cur = null;
			x = sx;
			y = sy;
			prev = 'Z';
			cmd = '';
			continue;
		}
		const count = arities[upper];
		if (!count || at + count > tokens.length) break;
		const p = tokens.slice(at, at + count).map(Number);
		at += count;
		const ax = i => p[i] + (rel ? x : 0);
		const ay = i => p[i] + (rel ? y : 0);
		if (upper === 'M') {
			if (cur && cur.length >= 3) polys.push(cur);
			const nx = ax(0), ny = ay(1);
			cur = [mapPt(nx, ny)];
			sx = x = nx;
			sy = y = ny;
			cmd = rel ? 'l' : 'L';
		} else if (upper === 'L') {
			const nx = ax(0), ny = ay(1);
			if (!cur) cur = [mapPt(x, y)];
			cur.push(mapPt(nx, ny));
			x = nx;
			y = ny;
		} else if (upper === 'Q' || upper === 'T') {
			const cx = upper === 'Q' ? ax(0) : (prev === 'Q' || prev === 'T' ? 2 * x - qx : x);
			const cy = upper === 'Q' ? ay(1) : (prev === 'Q' || prev === 'T' ? 2 * y - qy : y);
			const nx = ax(upper === 'Q' ? 2 : 0);
			const ny = ay(upper === 'Q' ? 3 : 1);
			if (!cur) cur = [mapPt(x, y)];
			for (let s = 1; s <= 6; s++) {
				const t = s / 6;
				const mt = 1 - t;
				cur.push(mapPt(mt * mt * x + 2 * mt * t * cx + t * t * nx, mt * mt * y + 2 * mt * t * cy + t * t * ny));
			}
			qx = cx;
			qy = cy;
			x = nx;
			y = ny;
		} else if (upper === 'C') {
			const c1x = ax(0), c1y = ay(1), c2x = ax(2), c2y = ay(3), nx = ax(4), ny = ay(5);
			if (!cur) cur = [mapPt(x, y)];
			for (let s = 1; s <= 8; s++) {
				const t = s / 8;
				const mt = 1 - t;
				cur.push(mapPt(
					mt * mt * mt * x + 3 * mt * mt * t * c1x + 3 * mt * t * t * c2x + t * t * t * nx,
					mt * mt * mt * y + 3 * mt * mt * t * c1y + 3 * mt * t * t * c2y + t * t * t * ny,
				));
			}
			x = nx;
			y = ny;
		}
		prev = upper;
	}
	if (cur && cur.length >= 3) polys.push(cur);
	return polys;
}

function fillPolygonsSupersampled(width, height, polygons, coverage) {
	const sw = width * 2;
	const sh = height * 2;
	const mask = new Uint8Array(sw * sh);
	for (const poly of polygons) {
		let minY = Infinity, maxY = -Infinity;
		for (const [, py] of poly) {
			if (py < minY) minY = py;
			if (py > maxY) maxY = py;
		}
		const y0 = Math.max(0, Math.floor(minY * 2));
		const y1 = Math.min(sh - 1, Math.ceil(maxY * 2));
		for (let sy = y0; sy <= y1; sy++) {
			const scanY = (sy + 0.5) / 2;
			const xs = [];
			for (let i = 0, n = poly.length; i < n; i++) {
				const [x1, y1p] = poly[i];
				const [x2, y2p] = poly[(i + 1) % n];
				if ((y1p <= scanY && y2p > scanY) || (y2p <= scanY && y1p > scanY)) {
					xs.push(x1 + ((scanY - y1p) / (y2p - y1p)) * (x2 - x1));
				}
			}
			xs.sort((a, b) => a - b);
			for (let k = 0; k + 1 < xs.length; k += 2) {
				const xStart = Math.max(0, Math.floor(xs[k] * 2));
				const xEnd = Math.min(sw - 1, Math.floor(xs[k + 1] * 2));
				for (let sx = xStart; sx <= xEnd; sx++) {
					mask[sy * sw + sx] = 1;
				}
			}
		}
	}
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const hits =
				mask[(y * 2) * sw + (x * 2)] +
				mask[(y * 2) * sw + (x * 2 + 1)] +
				mask[(y * 2 + 1) * sw + (x * 2)] +
				mask[(y * 2 + 1) * sw + (x * 2 + 1)];
			if (hits > 0) coverage[y * width + x] = Math.max(coverage[y * width + x], Math.round((hits * 255) / 4));
		}
	}
}

export async function renderSignaturePng(input, {drawLine = true} = {}) {
	const outW = Math.max(32, Math.min(2400, Math.round(Number(input.outWidth || input.width || DEFAULT_SIGNATURE_WIDTH))));
	const outH = Math.max(16, Math.min(1200, Math.round(Number(input.outHeight || input.height || DEFAULT_SIGNATURE_HEIGHT))));
	const viewW = Math.max(1, Number(input.viewW || input.svgWidth || input.width || DEFAULT_SIGNATURE_WIDTH));
	const viewH = Math.max(1, Number(input.viewH || input.svgHeight || input.height || DEFAULT_SIGNATURE_HEIGHT));
	const scaleX = outW / viewW;
	const scaleY = outH / viewH;
	const rgba = new Uint8Array(outW * outH * 4);
	if (drawLine) {
		const baselineY = Math.max(4, Math.min(outH - 2, Math.round((viewH - 22) * scaleY)));
		const x0 = Math.max(2, Math.round(12 * scaleX));
		const x1 = Math.min(outW - 2, Math.round((viewW - 12) * scaleX));
		for (let x = x0; x <= x1; x++) {
			const idx = (baselineY * outW + x) * 4;
			rgba[idx] = 0x8c;
			rgba[idx + 1] = 0x8c;
			rgba[idx + 2] = 0x8c;
			rgba[idx + 3] = 200;
		}
	}
	const strokes = normalizeSignatureStrokes(input.strokes || []);
	const polygons = [];
	const mapPt = (px, py) => [px * scaleX, py * scaleY];
	for (const stroke of strokes) {
		const d = signingPenPath(stroke);
		if (!d) continue;
		for (const poly of svgPathToPolygons(d, mapPt)) polygons.push(poly);
	}
	if (polygons.length) {
		const cov = new Uint8Array(outW * outH);
		fillPolygonsSupersampled(outW, outH, polygons, cov);
		for (let i = 0; i < cov.length; i++) {
			const a = cov[i];
			if (!a) continue;
			const idx = i * 4;
			const dstA = rgba[idx + 3] / 255;
			const srcA = a / 255;
			const outA = srcA + dstA * (1 - srcA);
			if (outA > 0) {
				rgba[idx] = Math.round((0x12 * srcA + rgba[idx] * dstA * (1 - srcA)) / outA);
				rgba[idx + 1] = Math.round((0x12 * srcA + rgba[idx + 1] * dstA * (1 - srcA)) / outA);
				rgba[idx + 2] = Math.round((0x12 * srcA + rgba[idx + 2] * dstA * (1 - srcA)) / outA);
				rgba[idx + 3] = Math.round(outA * 255);
			}
		}
	}
	const pngBytes = await encodePngRgba(outW, outH, rgba);
	return {width: outW, height: outH, rgba, pngBytes};
}

function compositeRgbaOver(dstRgba, dstW, dstH, srcRgba, srcW, srcH, dx, dy) {
	const ox = Math.round(dx);
	const oy = Math.round(dy);
	for (let sy = 0; sy < srcH; sy++) {
		const ty = oy + sy;
		if (ty < 0 || ty >= dstH) continue;
		for (let sx = 0; sx < srcW; sx++) {
			const tx = ox + sx;
			if (tx < 0 || tx >= dstW) continue;
			const sIdx = (sy * srcW + sx) * 4;
			const sa = srcRgba[sIdx + 3];
			if (!sa) continue;
			const dIdx = (ty * dstW + tx) * 4;
			const srcA = sa / 255;
			const dstA = dstRgba[dIdx + 3] / 255;
			const outA = srcA + dstA * (1 - srcA);
			if (outA > 0) {
				dstRgba[dIdx] = Math.round((srcRgba[sIdx] * srcA + dstRgba[dIdx] * dstA * (1 - srcA)) / outA);
				dstRgba[dIdx + 1] = Math.round((srcRgba[sIdx + 1] * srcA + dstRgba[dIdx + 1] * dstA * (1 - srcA)) / outA);
				dstRgba[dIdx + 2] = Math.round((srcRgba[sIdx + 2] * srcA + dstRgba[dIdx + 2] * dstA * (1 - srcA)) / outA);
				dstRgba[dIdx + 3] = Math.round(outA * 255);
			}
		}
	}
}

const HTML_VOID_TAGS = new Set([
	'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
	'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

const HTML_NEVER_SIGNED = new Set(['script', 'noscript', 'template', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'portal', 'canvas', 'noembed', 'noframes', 'audio', 'video', 'source', 'track', 'link', 'base', 'animate', 'animatemotion', 'animatetransform', 'set']);
const HTML_ENDS = {};
for (const [begin, open, within] of [['li', 'li', 'ul ol'], ['td th', 'td th', 'tr table'], ['tr', 'tr td th', 'tbody thead tfoot table'], ['tbody thead tfoot', 'tbody thead tfoot tr td th caption', 'table'], ['dt dd', 'dt dd', 'dl'], ['option', 'option', 'select'],
	['p div ul ol dl table pre blockquote h1 h2 h3 h4 h5 h6 hr section article header footer main nav aside figure address details fieldset form', 'p', 'td th li dd div section article blockquote body button']])
	for (const name of begin.split(' ')) HTML_ENDS[name] = {open: new Set(open.split(' ')), within: new Set(within.split(' '))};
const HTML_RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title', 'iframe', 'noscript', 'noembed', 'noframes', 'xmp', 'plaintext']);

function parseTagAttributes(attrSource) {
	const attrs = new Map();
	const re = /([A-Za-z_:][A-Za-z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
	let m;
	while ((m = re.exec(attrSource)) !== null) {
		const rawVal = m[2] ?? m[3] ?? m[4] ?? '';
		if (!attrs.has(m[1])) attrs.set(m[1], decodeEntities(rawVal));
	}
	return attrs;
}

export function parseMarkupTree(source, {xml = false} = {}) {
	const str = String(source || '');
	const root = {type: 'root', children: []};
	const stack = [root];
	let pos = 0;
	while (pos < str.length) {
		const lt = str.indexOf('<', pos);
		if (lt < 0) {
			const tail = decodeEntities(str.slice(pos));
			if (tail) stack[stack.length - 1].children.push({type: 'text', value: tail});
			break;
		}
		if (lt > pos) {
			const chunk = decodeEntities(str.slice(pos, lt));
			if (chunk) stack[stack.length - 1].children.push({type: 'text', value: chunk});
		}
		if (!xml && !/^<[a-z/!?]/i.test(str.slice(lt, lt + 2))) {
			stack[stack.length - 1].children.push({type: 'text', value: '<'});
			pos = lt + 1;
			continue;
		}
		if (str.startsWith('<!--', lt)) {
			const [over] = xml ? [] : /^<!--(?:-?>)/.exec(str.slice(lt, lt + 6)) || [];
			const ends = [str.indexOf('-->', lt + 4), xml ? -1 : str.indexOf('--!>', lt + 4)].filter(at => at >= 0), endC = Math.min(...ends);
			pos = over ? lt + over.length : ends.length ? endC + (str.startsWith('-->', endC) ? 3 : 4) : str.length;
			continue;
		}
		if (str.startsWith('<![CDATA[', lt)) {
			const endCd = str.indexOf(']]>', lt + 9);
			const cdText = endCd < 0 ? str.slice(lt + 9) : str.slice(lt + 9, endCd);
			if (cdText) stack[stack.length - 1].children.push({type: 'text', value: cdText});
			pos = endCd < 0 ? str.length : endCd + 3;
			continue;
		}
		if (str.startsWith('<?', lt)) {
			const endPi = str.indexOf(xml ? '?>' : '>', lt + 2);
			pos = endPi < 0 ? str.length : endPi + (xml ? 2 : 1);
			continue;
		}
		if (str.startsWith('<!', lt)) {
			const endDt = str.indexOf('>', lt + 2);
			pos = endDt < 0 ? str.length : endDt + 1;
			continue;
		}
		let gt = lt + 1;
		let quote = '';
		while (gt < str.length) {
			const ch = str[gt];
			if (quote) {
				if (ch === quote) quote = '';
			} else if ((ch === '"' || ch === "'") && (xml || /=\s*$/.test(str.slice(Math.max(lt, gt - 40), gt)))) {
				quote = ch;
			} else if (ch === '>') {
				break;
			}
			gt++;
		}
		if (gt >= str.length) break;
		const inner = str.slice(lt + 1, gt).trim();
		pos = gt + 1;
		if (!inner) continue;
		if (inner[0] === '/') {
			const closeName = inner.slice(1).trim().split(/\s+/)[0] || '';
			const targetName = xml ? closeName : closeName.toLowerCase();
			for (let s = stack.length - 1; s >= 1; s--) {
				const cand = xml ? stack[s].tag : stack[s].local;
				if (cand === targetName || stack[s].local === closeName.split(':').pop().toLowerCase() || !xml && /^h[1-6]$/.test(targetName) && /^h[1-6]$/.test(stack[s].local)) {
					stack[s].endOffset = pos;
					for (const open of stack.slice(s + 1)) if (HTML_NEVER_SIGNED.has(open.local)) open.endOffset = lt;
					stack.length = s;
					break;
				}
			}
			continue;
		}
		const selfClosing = inner.endsWith('/');
		const body = selfClosing ? inner.slice(0, -1).trim() : inner;
		const nameMatch = /^([A-Za-z_:][A-Za-z0-9_.:-]*)([\s\S]*)$/.exec(body);
		if (!nameMatch) continue;
		const rawTag = nameMatch[1];
		const local = rawTag.includes(':') ? rawTag.slice(rawTag.indexOf(':') + 1).toLowerCase() : rawTag.toLowerCase();
		const attrs = parseTagAttributes(nameMatch[2] || '');
		const ends = xml ? null : HTML_ENDS[local];
		if (ends) for (let s = stack.length - 1, at = 0; s >= 1 && !ends.within.has(stack[s].local); s--) {
			if (ends.open.has(stack[s].local)) at = s;
			if (at !== s || s > 1 && !ends.within.has(stack[s - 1].local)) continue;
			for (const open of stack.slice(at)) open.endOffset = lt;
			stack.length = at;
			break;
		}
		const node = {
			type: 'element',
			tag: rawTag,
			local,
			attrs,
			children: [],
			startOffset: lt,
			endOffset: pos,
		};
		stack[stack.length - 1].children.push(node);
		if (!xml && HTML_RAW_TEXT_TAGS.has(local) && !selfClosing) {
			const closeRe = new RegExp('<\\/' + local + '(?=[\\s/>])[^>]*>', 'ig');
			closeRe.lastIndex = pos;
			const closeMatch = local === 'plaintext' ? null : closeRe.exec(str);
			const rawContent = closeMatch ? str.slice(pos, closeMatch.index) : str.slice(pos);
			if (rawContent) node.children.push({type: 'text', value: rawContent});
			pos = closeMatch ? closeMatch.index + closeMatch[0].length : str.length;
			node.endOffset = pos;
			continue;
		}
		const isVoid = selfClosing || (!xml && (HTML_VOID_TAGS.has(local) || local === 'form' && /^(?:table|tbody|thead|tfoot|tr)$/.test(stack.at(-1).local)));
		if (!isVoid) stack.push(node);
	}
	for (const open of stack.slice(1)) if (HTML_NEVER_SIGNED.has(open.local)) open.endOffset = str.length;
	return root;
}

function getAttrCI(node, name) {
	const target = name.toLowerCase();
	for (const [k, v] of node.attrs.entries()) if (k.toLowerCase() === target) return v;
	for (const [k, v] of node.attrs.entries()) {
		if (k.split(':').pop().toLowerCase() === target) return v;
	}
	return null;
}

function findElements(node, pred, out = []) {
	if (node.type === 'element' && pred(node)) out.push(node);
	for (const child of node.children || []) {
		if (child.type === 'element') findElements(child, pred, out);
	}
	return out;
}

function textOfNode(node) {
	if (!node) return '';
	if (node.type === 'text') return node.value;
	let out = '';
	for (const c of node.children || []) out += textOfNode(c);
	return out;
}

const SIG_LINE_CUE_RE = /^\s*([^:\r\n]{0,48}?\b(?:signatures?|sign\s+here|signed(?:\s+by)?|authorized\s+sign(?:er|atory))\b[^:\r\n]{0,24}?)\s*:?\s*(?:X\s*)?(?:_{3,})?\s*$/i;

function cueLabelFromLine(line) {
	const m = SIG_LINE_CUE_RE.exec(String(line || '').trim());
	if (!m || /\p{L}[.!?,;]$/u.test(m[0].trim()) || saysWhoSigned(m[0])) return null;
	return m[1].replace(/[*_`~]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Signature';
}

function safeStageImageUrl(url) {
	const s = String(url || '').trim();
	return /^data:image\/(?:png|jpeg|jpg|gif|webp|svg\+xml)(?:;charset=[^;,]+)?;base64,[A-Za-z0-9+/=\s]+$/i.test(s) ||
		/^data:image\/svg\+xml,[A-Za-z0-9%._~!'()*+,;=:@/?-]+$/i.test(s)
		? s
		: '';
}

function askInTable(grid, signHere) {
	grid.forEach((cells, row) => cells.forEach((cell, at) => {
		if (cell.sigIds.length) return;
		const line = cell.paragraphs.find(({text}) => cueLabelFromLine(text)), label = line && cueLabelFromLine(line.text);
		if (!label) return;
		const beside = cells[at + 1], below = row === 0 ? grid.slice(1).map(cellsOf => cellsOf.find(({col}) => col === cell.col)) : [];
		if (/_{3,}/.test(line.text)) signHere(cell, label, line.element);
		else if (beside?.empty) signHere(beside, label);
		else if (below.some(found => found?.empty)) below.forEach((found, under) => {
			if (!found?.empty) return;
			const who = at ? grid[under + 1][0].text : '';
			signHere(found, who && who.length <= 40 && !cueLabelFromLine(who) ? who + ' \u2014 ' + label : label);
		});
		else if (/:$/.test(line.text) && !beside?.sigIds.length) signHere(cell, label, line.element);
	}));
}

function nameAsked(boxes, asked, places = null) {
	const taken = new Set(boxes.map(box => box.id));
	let next = 1;
	for (const {box, place, name} of asked) {
		while (taken.has('sig-' + next)) next++;
		box.id = 'sig-' + next;
		taken.add(box.id);
		places?.set(box.id, place);
		name(box.id);
	}
}

function styled(node, name) {
	let said = null;
	for (const [, key, value] of String(getAttrCI(node, 'style') || '').matchAll(/([a-z-]+)\s*:((?:"[^"]*"|'[^']*'|[^;"'])*)/gi)) if (name.test(key)) said = value.replace(/!\s*important\s*$/i, '').trim();
	return said;
}

function markStruck(node, struck = false) {
	const line = node.type === 'element' ? styled(node, /^text-decoration(?:-line)?$/i) : null;
	if (struck || (line === null ? /^(?:s|del|strike)$/.test(node.local) : /line-through/i.test(line))) node.struck = struck = true;
	for (const child of node.children || []) markStruck(child, struck);
}

const LIST_TYPES = {1: 'decimal', a: 'lower-alpha', A: 'upper-alpha', i: 'lower-roman', I: 'upper-roman'};
function listMarks(list) {
	const items = list.children.filter(child => child.type === 'element' && child.local === 'li'), ordered = list.local === 'ol', back = ordered && getAttrCI(list, 'reversed') !== null;
	const kind = node => {
		const said = (styled(node, /^list-style(?:-type)?$/i) || '').replace(/url\((?:"[^"]*"|'[^']*'|[^)]*)\)|\b(?:in|out)side\b/gi, '').trim(), type = String(getAttrCI(node, 'type') || '');
		return /^(?:[a-z][a-z-]*|"[^"\\]*"|'[^'\\]*')$/i.test(said) && !/^(?:inherit|unset|revert.*)$/i.test(said) ? said : LIST_TYPES[type] || (/^(?:disc|circle|square|none)$/i.test(type) ? type.toLowerCase() : '');
	};
	let next = parseInt(getAttrCI(list, 'start'), 10);
	if (!ordered || !Number.isFinite(next)) next = back ? items.length : 1;
	return new Map(items.map(item => {
		const value = parseInt(getAttrCI(item, 'value'), 10), number = Number.isFinite(value) ? value : next;
		next = number + (back ? -1 : 1);
		return [item, {number, mark: kind(item) || kind(list) || (ordered ? 'decimal' : 'disc')}];
	}));
}

const LETTERS = {alpha: 'abcdefghijklmnopqrstuvwxyz', greek: 'αβγδεζηθικλμνξοπρστυφχψω', hangul: '가나다라마바사아자차카타파하', hiragana: 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわゐゑをん',
	katakana: 'アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヰヱヲン'};
function markWords({number, mark}) {
	if (/^["']/.test(mark)) return mark.slice(1, -1);
	const [, upper, name] = /^(?:(upper)-|lower-)?(.*)$/.exec(mark.toLowerCase()), plain = {none: '', disc: '• ', circle: '◦ ', square: '▪ '}[name];
	if (plain !== undefined) return plain;
	const letters = LETTERS[name === 'latin' ? 'alpha' : name];
	let words = '', left = number;
	if (letters && number > 0) for (; left > 0; left = Math.floor((left - 1) / letters.length)) words = letters[(left - 1) % letters.length] + words;
	else if (name === 'roman' && number > 0 && number < 4000) for (const [letter, worth] of Object.entries({m: 1000, cm: 900, d: 500, cd: 400, c: 100, xc: 90, l: 50, xl: 40, x: 10, ix: 9, v: 5, iv: 4, i: 1})) for (; left >= worth; left -= worth) words += letter;
	else if (/^(?:cjk-ideographic|(?:simp|trad)-chinese-informal|japanese-informal)$/.test(name) && number > 0 && number < 100) {
		const digit = value => ' 一二三四五六七八九'[value].trim(), tens = Math.floor(number / 10);
		return (tens > 1 ? digit(tens) : '') + (tens ? '十' : '') + digit(number % 10) + '、';
	} else words = name === 'decimal-leading-zero' ? String(number).padStart(2, '0') : String(number);
	return (upper ? words.toUpperCase() : words) + (/^(?:hiragana|katakana)$/.test(name) ? '、' : '. ');
}

function tableRows(table) {
	const parts = [];
	let open = null;
	const gather = node => {
		for (const child of node.children) {
			if (child.type !== 'element' || /^t[dh]$/.test(child.local)) continue;
			if (child.local === 'tr') { if (!open) parts.push(open = {rows: []}); open.rows.push(child); gather(child); }
			else if (/^(?:thead|tbody|tfoot)$/.test(child.local)) { parts.push(open = {name: child.local, rows: []}); gather(child); open = null; }
			else gather(child);
		}
	};
	gather(table);
	const head = parts.find(part => part.name === 'thead'), foot = parts.find(part => part.name === 'tfoot');
	return [head, ...parts.filter(part => part !== head && part !== foot), foot].filter(Boolean).flatMap(({rows}) => {
		const down = [], count = (cell, name, most) => { const said = parseInt(getAttrCI(cell, name), 10); return said > 0 ? Math.min(said, most) : name === 'rowspan' && said === 0 ? most : 1; };
		return rows.map((row, at) => {
			let next = 0;
			return row.children.filter(child => child.type === 'element' && /^t[dh]$/.test(child.local)).map(element => {
				while (down[next] > at) next++;
				const col = next, colSpan = count(element, 'colspan', 1000), rowSpan = count(element, 'rowspan', rows.length - at);
				for (; next < col + colSpan; next++) down[next] = at + rowSpan;
				return {element, col, colSpan, rowSpan};
			});
		});
	});
}

const pictureWidth = said => { const width = Math.round(said); return width >= 48 && width <= 4000 ? {width} : {}; };

function collectHtmlRuns(node, style = {}, runs = [], images = [], sigBoxes = [], rawHtml = '') {
	if (node.struck && !style.strike) style = {...style, strike: true};
	if (node.type === 'text') {
		const words = style.pre ? node.value : node.value.replace(/\s+/g, ' '), txt = runs.at(-1)?.mark ? words.trimStart() : words;
		if (txt) runs.push({...style, text: txt});
		return;
	}
	if (node.type !== 'element') return;
	const tag = node.local;
	if (tag === 'style' || tag === 'head' || HTML_NEVER_SIGNED.has(tag)) return;
	const said = name => String(getAttrCI(node, name) || '').trim();
	if (tag === 'input') {
		const mark = /^(?:checkbox|radio)$/i.test(said('type')) ? (getAttrCI(node, 'checked') === null ? '[ ] ' : '[x] ') : '', text = mark + (said('value') || said('placeholder') || (said('type').toLowerCase() === 'image' ? said('alt') : ''));
		if (text) runs.push({...style, text: ' ' + text + ' '});
		return;
	}
	if (tag === 'option') runs.push({...style, text: getAttrCI(node, 'selected') === null ? ' [ ] ' : ' [x] '});
	if (tag === 'svg') {
		const slice = rawHtml && node.endOffset > node.startOffset ? rawHtml.slice(node.startOffset, node.endOffset) : '';
		const sig = slice ? readSignatureSVG(slice) : null;
		if (sig) {
			sigBoxes.push(sig);
			return;
		}
		if (slice) {
			images.push({dataUrl: 'data:image/svg+xml;base64,' + toBase64(encoder.encode(slice)), alt: getAttrCI(node, 'aria-label') || 'Drawing'});
		}
		return;
	}
	if (tag === 'img') {
		const src = safeStageImageUrl(getAttrCI(node, 'src'));
		if (src) {
			if (/^data:image\/svg\+xml/i.test(src)) {
				try {
					const at = src.indexOf(','), svg = /;base64$/i.test(src.slice(0, at)) ? looseDecoder.decode(Uint8Array.from(atob(src.slice(at + 1).replace(/\s+/g, '')), c => c.charCodeAt(0))) : decodeURIComponent(src.slice(at + 1));
					const sig = readSignatureSVG(svg);
					if (sig) {
						sigBoxes.push(sig);
						return;
					}
				} catch (_) {}
			}
			images.push({dataUrl: src, alt: said('alt'), title: said('title'), ...pictureWidth(/^\s*(\d+(?:\.\d+)?)\s*px\s*$/i.exec(styled(node, /^width$/i) || '')?.[1] ?? (styled(node, /^width$/i) === null && /^\d+$/.test(said('width')) ? said('width') : 0))});
		} else if (said('src') || said('alt')) runs.push({...style, text: ' ' + pictureName({alt: said('alt'), url: said('src'), kept: /^data:/i.test(said('src'))}) + ' '});
		return;
	}
	if (tag === 'br') {
		runs.push({...style, text: '\n'});
		return;
	}
	const nextStyle = {
		...style,
		...(tag === 'strong' || tag === 'b' ? {bold: true} : {}),
		...(tag === 'em' || tag === 'i' ? {italic: true} : {}),
		...(tag === 'u' ? {underline: true} : {}),
		...(tag === 'pre' ? {pre: true} : {}),
		...(tag === 'code' || tag === 'kbd' || tag === 'samp' ? {code: true} : {}),
	};
	const block = HTML_LINES.has(tag), from = runs.length, marks = tag === 'ol' || tag === 'ul' ? listMarks(node) : null;
	const newLine = () => { if (runs.length && !runs.at(-1).mark && !runs.at(-1).text.endsWith('\n')) runs.push({...style, text: '\n'}); };
	if (block) newLine();
	else if (/^t[dh]$/.test(tag) && from && !/\s$/.test(runs.at(-1).text)) runs.push({text: ' '});
	for (const c of node.children) {
		const mark = marks?.has(c) ? markWords(marks.get(c)) : '';
		if (mark) { newLine(); runs.push({text: mark, mark: true}); }
		collectHtmlRuns(c, nextStyle, runs, images, sigBoxes, rawHtml);
	}
	if (block && runs.length > from) runs.push({...style, text: '\n'});
	if (tag === 'sup') for (const run of runs.slice(from)) run.text = /^\s*\d+\s*$/.test(run.text) ? run.text.replace(/\d/g, digit => '⁰¹²³⁴⁵⁶⁷⁸⁹'[digit]) : '^' + run.text;
	const shown = tag === 'a' ? runs.slice(from).map(run => run.text).join('').trim() : '';
	if (tag === 'a' && said('href') && !said('href').startsWith('#') && ![shown, 'mailto:' + shown].includes(said('href'))) runs.push({...style, text: ' (' + said('href') + ')'});
}

const HTML_LINES = new Set(['p', 'div', 'li', 'ul', 'ol', 'dl', 'dt', 'dd', 'table', 'caption', 'tr', 'blockquote', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'article', 'address', 'figure', 'figcaption', 'details', 'summary', 'legend', 'option']);
const HTML_BLOCK_CONTAINERS = new Set([
	'html', 'body', 'main', 'article', 'section', 'div', 'header', 'footer', 'aside', 'nav', 'form', 'fieldset', 'figure', 'figcaption',
]);

function extractHtmlStage(htmlText) {
	const tree = parseMarkupTree(htmlText, {xml: false});
	markStruck(tree);
	const carriedScript = findElements(tree, el => el.local === 'script' && getAttrCI(el, 'id') === 'rapier-document' && String(getAttrCI(el, 'type') || '').toLowerCase() === 'text/markdown')[0];
	if (carriedScript) {
		const mdText = decodeCarried(textOfNode(carriedScript)).replace(/^\uFEFF/, '');
		return {...extractMarkdownLikeBlocks(mdText, new Map(), true), asked: new Set()};
	}
	const blocks = [];
	const boxes = [];
	let autoSeq = 1;
	const asked = [];
	let waiting = null;
	const askBox = (label, widthPct) => {
		const box = {id: '', label, viewW: DEFAULT_SIGNATURE_WIDTH, viewH: DEFAULT_SIGNATURE_HEIGHT, widthPct, offsetPct: 0, strokes: [], existingPaths: [], signedAt: null};
		boxes.push(box);
		return box;
	};
	const flushAsk = () => {
		if (!waiting) return;
		const slot = {type: 'signature-slot', boxId: ''};
		blocks.push(slot);
		asked.push({box: askBox(waiting, 60), name: id => { slot.boxId = id; }});
		waiting = null;
	};
	const addRecoveredBox = (sig, inCell = false) => {
		let id = /^[\w-]{1,128}$/.test(sig.id) ? sig.id : 'sig-' + autoSeq++;
		while (boxes.some(box => box.id === id)) id = 'sig-' + autoSeq++;
		waiting = null;
		boxes.push({
			id,
			label: sig.label || '',
			viewW: sig.width || DEFAULT_SIGNATURE_WIDTH,
			viewH: sig.height || DEFAULT_SIGNATURE_HEIGHT,
			widthPct: 60,
			offsetPct: 0,
			strokes: Array.isArray(sig.strokes) ? sig.strokes : [],
			existingPaths: Array.isArray(sig.paths) ? sig.paths : [],
			signedAt: sig.date || null,
			...(sig.signer ? {signer: sig.signer} : {}),
			signed: sig.signed === true,
		});
		if (!inCell) blocks.push({type: 'signature-slot', boxId: id});
	};

	const walkBlock = node => {
		if (node.type === 'text') {
			const trimmed = node.value.replace(/\s+/g, ' ').trim();
			if (trimmed) { flushAsk(); blocks.push({type: 'p', runs: [{text: trimmed, ...(node.struck ? {strike: true} : {})}]}); }
			return;
		}
		if (node.type !== 'element') return;
		const tag = node.local;
		if (tag === 'style' || tag === 'title' || HTML_NEVER_SIGNED.has(tag)) return;
		const pictures = imgs => { for (const im of imgs) blocks.push({type: 'image', ...im}); };
		if (tag === 'head') { for (const c of node.children) walkBlock(c); return; }
		const sigAttr = getAttrCI(node, 'data-rapier-signature');
		if (sigAttr) {
			const svgNode = findElements(node, el => el.local === 'svg')[0];
			if (svgNode) {
				const slice = htmlText.slice(svgNode.startOffset, svgNode.endOffset);
				const sig = readSignatureSVG(slice);
				if (sig) {
					addRecoveredBox({...sig, id: sigAttr});
					return;
				}
			}
		}
		const isBox = HTML_BLOCK_CONTAINERS.has(tag) || tag === 'svg' || tag === 'img' || tag === 'p' || !textOfNode(node).trim();
		if (!isBox) flushAsk();
		if (/^h[1-6]$/.test(tag)) {
			const runs = [], imgs = [], sigs = [];
			collectHtmlRuns(node, {}, runs, imgs, sigs, htmlText);
			if (runs.length) blocks.push({type: 'heading', level: Math.min(3, Number(tag[1])), runs});
			pictures(imgs);
			for (const s of sigs) addRecoveredBox(s);
			return;
		}
		if (tag === 'pre') {
			const runs = [], imgs = [], sigs = [];
			collectHtmlRuns(node, {}, runs, imgs, sigs, htmlText);
			if (runs.length) { runs[0].text = runs[0].text.replace(/^\r?\n/, ''); runs.at(-1).text = runs.at(-1).text.replace(/\n$/, ''); }
			blocks.push({type: 'pre', text: runs.map(run => run.text).join(''), runs: runs.filter(run => run.text)});
			pictures(imgs);
			for (const s of sigs) addRecoveredBox(s);
			return;
		}
		if (tag === 'hr') {
			blocks.push({type: 'hr'});
			return;
		}
		if (tag === 'ul' || tag === 'ol') {
			const items = [], numbers = [], marks = [], all = [], found = [], worn = listMarks(node), usual = tag === 'ol' ? 'decimal' : 'disc';
			for (const child of node.children) {
				const runs = [], item = worn.get(child);
				collectHtmlRuns(child, {}, runs, all, found, htmlText);
				if (!item && !runs.map(run => run.text).join('').trim()) continue;
				items.push(runs); marks.push(item?.mark ?? 'none'); numbers.push(item?.number ?? 0);
			}
			const own = marks.some(mark => mark !== usual);
			if (items.length) blocks.push({type: 'list', ordered: tag === 'ol', items, ...(tag === 'ol' || own ? {numbers} : {}), ...(own ? {marks} : {})});
			pictures(all);
			for (const s of found) addRecoveredBox(s);
			return;
		}
		if (tag === 'table') {
			const rows = [], grid = [], all = [];
			const loose = child => {
				if (child.type === 'element' && child.local !== 'caption' && findElements(child, el => el.local === 'tr').length) { for (const c of child.children) if (!/^t[dh]$/.test(c.local)) loose(c); return; }
				const runs = [], sigs = [];
				collectHtmlRuns(child, {}, runs, all, sigs, htmlText);
				if (runs.map(run => run.text).join('').trim()) blocks.push({type: 'p', runs});
				for (const s of sigs) addRecoveredBox(s);
			};
			for (const c of node.children) loose(c);
			for (const row of tableRows(node)) {
				const cells = [], signable = [];
				for (const {element, col, colSpan, rowSpan} of row) {
					const runs = [], imgs = [], sigs = [];
					collectHtmlRuns(element, {}, runs, imgs, sigs, htmlText);
					all.push(...imgs);
					const sigIds = sigs.map(s => { addRecoveredBox(s, true); return boxes.at(-1).id; }), text = runs.map(run => run.mark ? '' : run.text).join('').trim();
					cells.push({header: element.local === 'th', runs, sigIds, ...(colSpan > 1 ? {colSpan} : {}), ...(rowSpan > 1 ? {rowSpan} : {})});
					signable.push({col, sigIds, text, paragraphs: [{text, element}], empty: !sigIds.length && !imgs.length && /^(?:X\s*)?_*$/.test(text)});
				}
				rows.push(cells); grid.push(signable);
			}
			askInTable(grid, (cell, label) => {
				const at = cell.sigIds.push('') - 1;
				cell.empty = false;
				asked.push({box: askBox(label, 100), name: id => { cell.sigIds[at] = id; }});
			});
			if (rows.some(row => row.length)) blocks.push({type: 'table', rows});
			pictures(all);
			return;
		}
		if (tag === 'blockquote') {
			const runs = [], imgs = [], sigs = [];
			collectHtmlRuns(node, {}, runs, imgs, sigs, htmlText);
			if (runs.length) blocks.push({type: 'blockquote', runs});
			pictures(imgs);
			for (const s of sigs) addRecoveredBox(s);
			return;
		}
		if (tag === 'p') {
			const runs = [], imgs = [], sigs = [];
			collectHtmlRuns(node, {}, runs, imgs, sigs, htmlText);
			const plain = runs.map(r => r.text).join('').trim();
			if (sigs.length) waiting = null;
			if (plain) { flushAsk(); blocks.push({type: 'p', runs}); }
			pictures(imgs);
			for (const s of sigs) addRecoveredBox(s);
			const cue = cueLabelFromLine(plain);
			if (cue && !sigs.length) waiting = cue;
			return;
		}
		if (tag === 'svg' || tag === 'img') {
			const runs = [], imgs = [], sigs = [];
			collectHtmlRuns(node, {}, runs, imgs, sigs, htmlText);
			const named = runs.map(run => run.text).join('').trim();
			if (imgs.length || named) flushAsk();
			if (named) blocks.push({type: 'p', runs});
			pictures(imgs);
			for (const s of sigs) addRecoveredBox(s);
			return;
		}
		if (node.children.some(c => c.type === 'element' && (HTML_BLOCK_CONTAINERS.has(c.local) || /^(?:p|h[1-6]|ul|ol|table|pre|blockquote|hr|svg|img)$/.test(c.local)))) {
			for (const c of node.children) walkBlock(c);
			return;
		}
		const runs = [], imgs = [], sigs = [];
		collectHtmlRuns(node, {}, runs, imgs, sigs, htmlText);
		const plain = runs.map(r => r.text).join('').trim();
		if (sigs.length) waiting = null;
		if (plain) { flushAsk(); blocks.push({type: 'p', runs}); }
		pictures(imgs);
		for (const s of sigs) addRecoveredBox(s);
		const cue = cueLabelFromLine(plain);
		if (cue && !sigs.length && HTML_BLOCK_CONTAINERS.has(tag)) waiting = cue;
	};

	for (const child of tree.children) walkBlock(child);
	flushAsk();
	nameAsked(boxes, asked);
	const tidy = runs => {
		const look = run => JSON.stringify([run.bold, run.italic, run.underline, run.strike, run.code, run.mark]), out = [];
		for (const run of runs) if (run.text) { if (out.length && look(out.at(-1)) === look(run)) out.at(-1).text += run.text; else out.push({...run}); }
		for (const run of out) run.text = run.text.replace(/\s*\n\s*/g, '\n');
		if (out.length) { out[0].text = out[0].text.replace(/^\s+/, ''); out.at(-1).text = out.at(-1).text.replace(/\s+$/, ''); }
		return out.filter(run => run.text);
	};
	for (const block of blocks) {
		if (block.runs && block.type !== 'pre') block.runs = tidy(block.runs);
		if (block.items) block.items = block.items.map(tidy);
		if (block.rows) for (const cell of block.rows.flat()) cell.runs = tidy(cell.runs);
	}
	return {blocks, boxes, asked: new Set(asked.map(({box}) => box.id))};
}

const parseInlineMarkdownRuns = raw => inlineRuns(asWritten(raw, withoutLook));

function extractMarkdownLikeBlocks(markdown, assetUrlMap = new Map(), every = false) {
	const found = findMarkdownSignatureBoxes(markdown);
	const boxes = found.map(entry => ({
		id: entry.id,
		label: entry.box.label || '',
		viewW: entry.box.width || DEFAULT_SIGNATURE_WIDTH,
		viewH: entry.box.height || DEFAULT_SIGNATURE_HEIGHT,
		widthPct: entry.layoutProps?.width ?? 60,
		offsetPct: entry.layoutProps?.x ?? 0,
		strokes: Array.isArray(entry.box.strokes) ? entry.box.strokes : [],
		existingPaths: Array.isArray(entry.box.paths) ? entry.box.paths : [],
		signedAt: entry.box.date || null,
		...(entry.box.signer ? {signer: entry.box.signer} : {}),
		...(entry.box.unconfirmed ? {unconfirmed: true} : {}),
		signed: entry.box.signed === true,
		assetLabel: entry.assetLabel || '',
	}));
	const byId = new Map(boxes.map(b => [b.id, b]));
	const byAsset = new Map(boxes.filter(b => b.assetLabel).map(b => [b.assetLabel.toUpperCase(), b]));
	const refDefs = new Map();
	for (const line of String(markdown || '').split(/\r?\n/)) {
		const defMatch = /^\s*\[([^\]]+)\]:\s*(\S+)/.exec(line);
		if (defMatch) refDefs.set(defMatch[1].trim().toUpperCase(), defMatch[2].trim().replace(/^<|>$/g, ''));
	}
	const resolveImage = rawTarget => {
		const clean = String(rawTarget || '').trim().replace(/^<|>$/g, '').replace(/^\.\//, '');
		let decoded = clean;
		try { decoded = decodeURIComponent(clean); } catch (_) {}
		if (assetUrlMap.has(decoded)) return assetUrlMap.get(decoded);
		if (assetUrlMap.has(clean)) return assetUrlMap.get(clean);
		return safeStageImageUrl(clean);
	};
	const named = (alt, url) => blocks.push({type: 'p', runs: [{text: pictureName({alt, url, kept: /^data:/i.test(url)})}]});
	const renderedIds = new Set();
	const blocks = [];
	const written = numberNotes(drawnMarkdown(markdown).split(/\r?\n/), number => '[' + number + ']'), lines = lookLines(written);
	let autoSeq = boxes.length + 1;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const trimmed = line.trim();
		if (!trimmed) continue;
		if (isFileLine(line) || assetUrlMap.size && resolveImage(definedAddress(line))) continue;

		const place = (box, end) => {
			if (!box || renderedIds.has(box.id)) return false;
			renderedIds.add(box.id);
			blocks.push({type: 'signature-slot', boxId: box.id});
			i = end;
			return true;
		};
		const mark = signatureMark(lines, i), picture = mark || pictureLine(line);
		if (picture && place(mark && byId.get(mark.id) || byAsset.get(picture.label), mark ? mark.end : i)) {
			const name = writtenWords(picture.alt), box = boxes.find(row => row.id === blocks.at(-1).boxId);
			if (name && name !== (box.label || 'Signature')) blocks.push({type: 'p', runs: [{text: name}]});
			continue;
		}
		if (picture && !mark) {
			const url = resolveImage(refDefs.get(picture.label) || '');
			if (url) blocks.push({type: 'image', dataUrl: url, alt: picture.alt});
			else if (refDefs.has(picture.label)) named(picture.alt, refDefs.get(picture.label));
			else blocks.push({type: 'p', runs: [{text: trimmed}]});
			continue;
		}
		const inlineImgMatch = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)(?:\s*(<!--md-layout:v1[^>]*-->))?$/.exec(trimmed);
		if (inlineImgMatch && (!inlineImgMatch[3] || parseLayout(inlineImgMatch[3]))) {
			const url = resolveImage(inlineImgMatch[2]);
			if (url) blocks.push({type: 'image', dataUrl: url, alt: inlineImgMatch[1]});
			else named(inlineImgMatch[1], inlineImgMatch[2]);
			continue;
		}
		const fence = codeFence(lines, i);
		if (fence) {
			const signature = signatureFence(lines, i);
			if (signature && place(signature.id ? byId.get(signature.id) : boxes.find(b => !renderedIds.has(b.id)), signature.end)) continue;
			blocks.push({type: 'pre', text: lines.slice(i, fence.end + 1).join('\n')});
			i = fence.end;
			continue;
		}
		const h = /^(#{1,6})\s+(.+)$/.exec(trimmed);
		if (h) {
			blocks.push({type: 'heading', level: Math.min(3, h[1].length), runs: parseInlineMarkdownRuns(h[2])});
			continue;
		}
		if (trimmed.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
			const splitCells = row => row.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map(c => c.trim());
			const rows = [splitCells(line).map(c => ({header: true, runs: parseInlineMarkdownRuns(c), sigIds: []}))];
			i += 2;
			for (; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) {
				rows.push(splitCells(lines[i]).map(c => ({header: false, runs: parseInlineMarkdownRuns(c), sigIds: []})));
			}
			i--;
			blocks.push({type: 'table', rows});
			continue;
		}
		if (/^[-*+]\s+/.test(trimmed)) {
			const items = [];
			for (; i < lines.length && /^\s*[-*+]\s+/.test(lines[i]) && !codeFence(lines, i); i++) {
				items.push(parseInlineMarkdownRuns(lines[i].replace(/^\s*[-*+]\s+/, '')));
			}
			i--;
			blocks.push({type: 'list', ordered: false, items});
			continue;
		}
		if (/^\d+[.)]\s+/.test(trimmed)) {
			const items = [], numbers = [];
			for (; i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i]) && !codeFence(lines, i); i++) {
				numbers.push(Number(/\d+/.exec(lines[i])[0]));
				items.push(parseInlineMarkdownRuns(lines[i].replace(/^\s*\d+[.)]\s+/, '')));
			}
			i--;
			blocks.push({type: 'list', ordered: true, items, numbers});
			continue;
		}
		if (/^>\s?/.test(trimmed)) {
			blocks.push({type: 'blockquote', runs: parseInlineMarkdownRuns(trimmed.replace(/^>\s?/, ''))});
			continue;
		}
		blocks.push({type: 'p', runs: parseInlineMarkdownRuns(trimmed)});
		const cue = !found.length && (every || !boxes.length) ? cueLabelFromLine(written[i]) : null;
		if (cue) {
			const id = 'sig-' + (autoSeq++);
			boxes.push({id, label: cue, viewW: DEFAULT_SIGNATURE_WIDTH, viewH: DEFAULT_SIGNATURE_HEIGHT, widthPct: 60, offsetPct: 0, strokes: [], existingPaths: [], signedAt: null});
			renderedIds.add(id);
			blocks.push({type: 'signature-slot', boxId: id});
		}
	}
	for (const b of boxes) {
		if (!renderedIds.has(b.id)) blocks.push({type: 'signature-slot', boxId: b.id});
	}
	return {blocks, boxes};
}

function resolveZipRelativePath(baseFile, target) {
	const cleanTarget = String(target || '').replace(/^\/+/, '');
	if (String(target || '').startsWith('/')) return cleanTarget;
	const slash = baseFile.lastIndexOf('/');
	const dir = slash >= 0 ? baseFile.slice(0, slash + 1) : '';
	const parts = (dir + cleanTarget).split('/');
	const resolved = [];
	for (const p of parts) {
		if (!p || p === '.') continue;
		if (p === '..') resolved.pop();
		else resolved.push(p);
	}
	return resolved.join('/');
}

function relsPathForPart(partPath) {
	const slash = partPath.lastIndexOf('/');
	const dir = slash >= 0 ? partPath.slice(0, slash + 1) : '';
	const leaf = slash >= 0 ? partPath.slice(slash + 1) : partPath;
	return dir + '_rels/' + leaf + '.rels';
}

function mediaMimeFromPath(path) {
	const lower = String(path || '').toLowerCase();
	if (lower.endsWith('.svg')) return 'image/svg+xml';
	if (lower.endsWith('.png')) return 'image/png';
	if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
	if (lower.endsWith('.gif')) return 'image/gif';
	if (lower.endsWith('.webp')) return 'image/webp';
	return '';
}

const WORD_WITHIN = /^(?:sdt|sdtcontent|customxml|smarttag|ins|moveto|hyperlink|fldsimple|dir|bdo|omathpara)$/, WORD_GONE = /^(?:del|movefrom)$/;
const elements = node => (node?.children || []).filter(child => child.type === 'element'), childOf = (node, name) => elements(node).find(child => child.local === name), valueOf = (node, name) => { const found = childOf(node, name); return found ? getAttrCI(found, 'val') ?? '' : null; };
const isOn = said => said !== null && !['0', 'false', 'none', 'off'].includes(said.toLowerCase());
const wordTexts = (node, out = []) => { if (node.type === 'element' && node.local === 't') out.push(node); else if (!WORD_GONE.test(node.local)) for (const child of elements(node)) wordTexts(child, out); return out; };
const SYMBOL_FONT = ' !∀#∃%&∋()∗+,−./0123456789:;<=>?≅ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ[∴]⊥_‾αβχδεφγηιϕκλμνοπθρστυϖωξψζ{|}∼' + ' '.repeat(33) + '€ϒ′≤⁄∞ƒ♣♦♥♠↔←↑→↓°±″≥×∝∂•÷≠≡≈…⏐⎯↵ℵℑℜ℘⊗⊕∅∩∪⊃⊇⊄⊂⊆∈∉∠∇®©™∏√⋅¬∧∨⇔⇐⇑⇒⇓◊〈®©™∑⎛⎜⎝⎡⎢⎣⎧⎨⎩⎪ 〉∫⌠⎮⌡⎞⎟⎠⎤⎥⎦⎫⎬⎭';
const DINGS = {
	wingdings: {0x20: ' ', 0x22: '✂', 0x28: '☎', 0x2a: '✉', 0x36: '⌛', 0x3f: '✍', 0x41: '✌', 0x45: '☜', 0x46: '☞', 0x47: '☝', 0x48: '☟', 0x4a: '☺', 0x4c: '☹', 0x4e: '☠', 0x51: '✈', 0x52: '☼', 0x54: '❄', 0x6c: '●', 0x6e: '■', 0x6f: '☐', 0x71: '☐', 0x72: '☐', 0x73: '⬧', 0x75: '◆', 0x76: '❖', 0x78: '☒', 0x80: '⓪', 0x81: '①', 0x82: '②', 0x83: '③', 0x84: '④', 0x85: '⑤', 0x86: '⑥', 0x87: '⑦', 0x88: '⑧', 0x89: '⑨', 0x8a: '⑩',
		0x8c: '❶', 0x8d: '❷', 0x8e: '❸', 0x8f: '❹', 0x90: '❺', 0x91: '❻', 0x92: '❼', 0x93: '❽', 0x94: '❾', 0x95: '❿', 0x9e: '·', 0x9f: '•', 0xa7: '▪', 0xa8: '☐', 0xab: '★', 0xd8: '➢', 0xdf: '←', 0xe0: '→', 0xe1: '↑', 0xe2: '↓', 0xe7: '←', 0xe8: '→', 0xe9: '↑', 0xea: '↓', 0xef: '⇦', 0xf0: '⇨', 0xf1: '⇧', 0xf2: '⇩', 0xfb: '✗', 0xfc: '✓', 0xfd: '☒', 0xfe: '☑'},
	'wingdings 2': {0x20: ' ', 0x4f: '✗', 0x50: '✓', 0x51: '☒', 0x52: '☑', 0x53: '☒', 0x54: '☒', 0x97: '●', 0xa2: '■', 0xa3: '☐', 0xa4: '☐', 0xa5: '☐'}, 'wingdings 3': {0x20: ' ', 0x66: '←', 0x67: '→', 0x68: '↑', 0x69: '↓', 0x7d: '▶'}, webdings: {0x20: ' ', 0x31: '☐', 0x61: '✓', 0x63: '☐', 0x67: '■', 0x6e: '●', 0x72: '✗'},
};
const symbolFont = font => { const name = String(font || '').trim().toLowerCase(); return name === 'symbol' || Object.hasOwn(DINGS, name) ? name : ''; };
const symbolOf = (code, font) => { const name = symbolFont(font) || 'symbol', at = code & 0xff; return (name === 'symbol' ? at > 31 && (at < 127 || at > 159) && SYMBOL_FONT[at - 32]?.trim() || (at === 32 ? ' ' : '') : DINGS[name][at]) || `[${font || 'Symbol'} ${at.toString(16).toUpperCase()}]`; };
const plainWord = (text, font = '', high = font) => [...text].map(letter => { const code = letter.codePointAt(0), own = code < 0x80 ? font : high; return code >= 0xf000 && code <= 0xf0ff ? symbolOf(code, high || font) : code < 0x100 && symbolFont(own) ? symbolOf(code, own) : letter; }).join('');
const raisedWords = text => /^\s*\d+\s*$/.test(text) ? text.replace(/\d/g, digit => '⁰¹²³⁴⁵⁶⁷⁸⁹'[digit]) : '^' + text;

function numberSaid(number, order) {
	const small = 'One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve Thirteen Fourteen Fifteen Sixteen Seventeen Eighteen Nineteen'.split(' '), tens = 'Twenty Thirty Forty Fifty Sixty Seventy Eighty Ninety'.split(' '), rest = number % 100;
	const words = [number > 99 ? small[Math.floor(number / 100) - 1] + ' Hundred' : '', rest > 19 ? tens[Math.floor(rest / 10) - 2] + (rest % 10 ? '-' + small[rest % 10 - 1].toLowerCase() : '') : rest ? small[rest - 1] : ''].filter(Boolean).join(' ');
	return order ? words.replace(/[a-z]+$/i, last => ({one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth'}[last.toLowerCase()]?.replace(/^./, first => /^[A-Z]/.test(last) ? first.toUpperCase() : first) || last.replace(/y$/, 'ie') + 'th')) : words;
}

function wordNumber(form, number) {
	const repeated = text => { const letters = [...text]; return letters[(number - 1) % letters.length].repeat(Math.ceil(number / letters.length)); }, of = mark => markWords({number, mark}).replace(/[.、] ?$/, '');
	if (number > 0) switch (form) {
		case 'lowerLetter': return repeated(LETTERS.alpha);
		case 'upperLetter': return repeated(LETTERS.alpha).toUpperCase();
		case 'russianLower': return repeated('абвгдежзиклмнопрстуфхцчшщэюя');
		case 'russianUpper': return repeated('АБВГДЕЖЗИКЛМНОПРСТУФХЦЧШЩЭЮЯ');
		case 'arabicAlpha': return repeated('أبتثجحخدذرزسشصضطظعغفقكلمنهوي');
		case 'arabicAbjad': return repeated('أبجدهوزحطيكلمنسعفصقرشتثخذضظغ');
		case 'hebrew2': return repeated('אבגדהוזחטיכלמנסעפצקרשת');
		case 'hebrew1': if (number < 500) return 'קרשת'.charAt(Math.floor(number / 100) - 1) + (/1[56]$/.test(number) ? 'ט' + 'וז'[number % 10 - 5] : 'יכלמנסעפצ'.charAt(Math.floor(number / 10) % 10 - 1) + 'אבגדהוזחט'.charAt(number % 10 - 1)); break;
		case 'chicago': return repeated('*†‡§');
		case 'hex': return number.toString(16).toUpperCase();
		case 'cardinalText': case 'ordinalText': if (number < 1000) return numberSaid(number, form === 'ordinalText'); break;
		case 'ganada': return repeated(LETTERS.hangul);
		case 'chosung': return repeated('ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ');
		case 'aiueo': case 'aiueoFullWidth': return repeated(LETTERS.katakana);
		case 'iroha': case 'irohaFullWidth': return repeated('イロハニホヘトチリヌルヲワカヨタレソツネナラムウヰノオクヤマケフコエテアサキユメミシヱヒモセスン');
		case 'lowerRoman': return of('lower-roman');
		case 'upperRoman': return of('upper-roman');
		case 'japaneseCounting': case 'chineseCounting': case 'chineseCountingThousand': case 'taiwaneseCounting': case 'taiwaneseCountingThousand': case 'ideographDigital': case 'koreanDigital2': return of('cjk-ideographic');
		case 'decimalEnclosedCircle': case 'decimalEnclosedCircleChinese': if (number <= 20) return String.fromCodePoint(0x245f + number); break;
		case 'decimalFullWidth': case 'decimalFullWidth2': return String(number).replace(/\d/g, digit => String.fromCharCode(0xff10 + Number(digit)));
		case 'ordinal': return number + (/1[123]$/.test(number) ? 'th' : {1: 'st', 2: 'nd', 3: 'rd'}[number % 10] || 'th');
	}
	return form === 'decimalZero' ? String(number).padStart(2, '0') : form === 'numberInDash' ? '- ' + number + ' -' : String(number);
}

function wordNumbering(tree, styles) {
	const abstracts = new Map(), numbers = new Map(), counts = new Map(), begun = new Set();
	for (const node of tree ? findElements(tree, el => el.local === 'abstractnum') : []) abstracts.set(getAttrCI(node, 'abstractNumId'), node);
	for (const node of tree ? findElements(tree, el => el.local === 'num') : []) numbers.set(getAttrCI(node, 'numId'), node);
	const levelsOf = (node, hops = 0) => {
		const linked = valueOf(node, 'numstylelink'), id = linked && hops < 9 && styles.get(linked)?.numId;
		return id && numbers.has(id) ? levelsOf(abstracts.get(valueOf(numbers.get(id), 'abstractnumid')), hops + 1) : new Map(elements(node).filter(el => el.local === 'lvl').map(el => [Number(getAttrCI(el, 'ilvl')), el]));
	};
	return (own, styleId, again = false) => {
		const kept = again && new Map(counts), style = styles.get(styleId) || {}, id = own?.numId ?? style.numId, num = id && id !== '0' && numbers.get(id), abstract = num && valueOf(num, 'abstractnumid');
		if (!abstracts.has(abstract)) return '';
		const levels = levelsOf(abstracts.get(abstract)), changed = at => elements(num).find(el => el.local === 'lvloverride' && Number(getAttrCI(el, 'ilvl')) === at), levelAt = at => childOf(changed(at), 'lvl') || levels.get(at);
		const at = own?.level ?? style.level ?? [...levels].find(([, el]) => valueOf(el, 'pstyle') === styleId)?.[0] ?? 0, level = levelAt(at);
		if (!level) return '';
		const startOf = depth => { const again = valueOf(changed(depth), 'startoverride') ?? valueOf(levelAt(depth), 'start'); return again === null ? 1 : Number(again) || 0; };
		const key = depth => abstract + ':' + depth, first = childOf(changed(at), 'startoverride') && !begun.has(id + ':' + at), number = first || !counts.has(key(at)) ? startOf(at) : counts.get(key(at)) + 1;
		begun.add(id + ':' + at);
		counts.set(key(at), number);
		for (const depth of levels.keys()) if (depth > at) {
			const restart = valueOf(levelAt(depth), 'lvlrestart');
			if (restart !== '0' && (restart === null || at < Number(restart))) counts.delete(key(depth));
		}
		const formOf = node => { const found = childOf(node, 'numfmt') || findElements(node || {children: []}, el => el.local === 'numfmt')[0], long = found && /^0*1(?=,)/.exec(getAttrCI(found, 'format') || '')?.[0]; return long ? long.length : found && getAttrCI(found, 'val') || 'decimal'; };
		const write = (shape, number) => typeof shape === 'number' ? String(number).padStart(shape, '0') : wordNumber(shape, number);
		const form = formOf(level), text = valueOf(level, 'lvltext') ?? '', font = getAttrCI(findElements(level, el => el.local === 'rfonts')[0] || {attrs: new Map()}, 'ascii');
		const said = form === 'none' ? text.replace(/%\d/g, '') : form === 'bullet' ? !text ? '' : text === 'o' ? '◦' : symbolFont(font) || /^[\uf000-\uf0ff]$/.test(text) ? plainWord(text, font).replace(/^\[.*\]$/, '•') : text : plainWord(text).replace(/%(\d)/g, (_, digit) => {
			const depth = digit - 1, shape = formOf(levelAt(depth)), legal = childOf(level, 'islgl') && !/^decimal/.test(shape) && typeof shape !== 'number';
			return shape === 'none' ? '' : write(legal ? 'decimal' : shape, counts.get(key(depth)) ?? startOf(depth));
		});
		if (kept) { counts.clear(); for (const [name, number] of kept) counts.set(name, number); }
		return said;
	};
}

function sameDay(date, words, language) {
	const [, year, month, day] = /^(\d{4})-(\d\d)-(\d\d)(?:T|$)/.exec(date) || [];
	if (!year) return false;
	const numbers = (words.match(/\d+/g) || []).map(Number), take = (...wanted) => { const at = numbers.findIndex(number => wanted.includes(number)); if (at >= 0) numbers.splice(at, 1); return at >= 0; };
	if (!take(Number(year)) && !take(Number(year) % 100) || !take(Number(day))) return false;
	const names = ['long', 'short'].flatMap(width => ['en', language].map(tag => { try { return new Intl.DateTimeFormat(tag, {month: width, day: 'numeric', timeZone: 'UTC'}).formatToParts(new Date(date.slice(0, 10) + 'T00:00:00Z')).find(part => part.type === 'month').value.replace(/\.$/, '').toLowerCase(); } catch (_) { return ''; } })).filter(name => /\p{L}/u.test(name));
	return (take(Number(month)) || names.some(name => words.toLowerCase().includes(name))) && !numbers.length;
}

function looseFields(node, open = []) {
	for (const child of elements(node)) if (child.local === 'fldchar') {
		const type = getAttrCI(child, 'fldCharType');
		if (type === 'begin') open.push(child); else if (type === 'end') open.pop();
	} else if (!WORD_GONE.test(child.local)) looseFields(child, open);
	return open;
}

function mathWords(node) {
	const held = text => /^(?:[\p{L}\p{N}.,]+|\(.*\))$/u.test(text) ? text : '(' + text + ')';
	return elements(node).filter(child => !WORD_GONE.test(child.local)).map(child => {
		const go = name => mathWords({children: [childOf(child, name)].filter(Boolean)}), told = (name, other) => valueOf(childOf(child, child.local + 'pr'), name) ?? other;
		switch (child.local) {
			case 'f': return held(go('num')) + '/' + held(go('den'));
			case 'ssup': return held(go('e')) + '^' + held(go('sup'));
			case 'ssub': return held(go('e')) + '_' + held(go('sub'));
			case 'ssubsup': case 'spre': return held(go('e')) + '_' + held(go('sub')) + '^' + held(go('sup'));
			case 'rad': return (go('deg') ? held(go('deg')) : '') + '√' + held(go('e'));
			case 'nary': return told('chr', '∫') + (go('sub') ? '_' + held(go('sub')) : '') + (go('sup') ? '^' + held(go('sup')) : '') + ' ' + go('e');
			case 'd': return told('begchr', '(') + elements(child).filter(el => el.local === 'e').map(mathWords).join(told('sepchr', '|')) + told('endchr', ')');
			case 'm': return '[' + elements(child).filter(el => el.local === 'mr').map(row => elements(row).map(mathWords).join(', ')).join('; ') + ']';
			case 'eqarr': return elements(child).filter(el => el.local === 'e').map(mathWords).join('\n');
			case 'acc': return go('e') + told('chr', '\u0302');
			case 'bar': return go('e') + (told('pos', 'bot') === 'top' ? '\u0305' : '\u0332');
			case 'groupchr': return go('e');
			case 't': child.read = true; return textOfNode(child);
			default: return /pr$/.test(child.local) ? '' : mathWords(child);
		}
	}).join('');
}

async function extractWordStage(bytes) {
	const archive = await openArchive(new Blob([bytes]));
	try {
		const treeOf = async path => {
			const tree = path && archive.has(path) ? parseMarkupTree(looseDecoder.decode(await archive.read(path)), {xml: true}) : null;
			if (tree) for (const mark of looseFields(tree)) mark.loose = true;
			return tree;
		}, relTrees = new Map();
		const relsOf = async path => {
			if (!relTrees.has(path)) relTrees.set(path, new Map(findElements(await treeOf(relsPathForPart(path)) || {children: []}, el => el.local === 'relationship').map(el => {
				const target = getAttrCI(el, 'Target') || '', type = (getAttrCI(el, 'Type') || '').split('/').pop();
				return [getAttrCI(el, 'Id'), getAttrCI(el, 'TargetMode') === 'External' ? {type, url: target} : {type, path: resolveZipRelativePath(path, target)}];
			})));
			return relTrees.get(path);
		};
		const rootRel = findElements(await treeOf('_rels/.rels') || {children: []}, el => el.local === 'relationship' && /\/officeDocument$/i.test(getAttrCI(el, 'Type') || ''))[0];
		const mainPath = rootRel && getAttrCI(rootRel, 'Target') ? resolveZipRelativePath('', getAttrCI(rootRel, 'Target')) : 'word/document.xml';
		if (!archive.has(mainPath)) throw new Error('Word document is missing word/document.xml');
		const mainRels = await relsOf(mainPath), partOf = type => [...mainRels.values()].find(rel => rel.type === type)?.path;

		const styles = new Map(), styleNodes = new Map(findElements(await treeOf(partOf('styles') || resolveZipRelativePath(mainPath, 'styles.xml')) || {children: []}, el => el.local === 'style').map(el => [getAttrCI(el, 'styleId') || '', el]));
		const lookOf = rPr => {
			const look = {};
			for (const [name, key] of [['b', 'bold'], ['i', 'italic'], ['u', 'underline'], ['strike', 'strike'], ['dstrike', 'strike'], ['vanish', 'hidden']]) if (childOf(rPr, name)) look[key] = isOn(valueOf(rPr, name)) || key === 'strike' && look.strike || false;
			const raised = valueOf(rPr, 'vertalign'), fonts = childOf(rPr, 'rfonts');
			for (const [name, key] of [['ascii', 'font'], ['hAnsi', 'high']]) if (fonts && getAttrCI(fonts, name)) look[key] = getAttrCI(fonts, name);
			if (raised !== null) look.raised = raised === 'superscript';
			return look;
		};
		const numberOf = pPr => { const numPr = childOf(pPr, 'numpr'); return numPr ? {...(valueOf(numPr, 'numid') === null ? {} : {numId: valueOf(numPr, 'numid')}), ...(valueOf(numPr, 'ilvl') === null ? {} : {level: Number(valueOf(numPr, 'ilvl'))})} : null; };
		const styleOf = (id, hops = 0) => {
			if (!id || !styleNodes.has(id) || hops > 20) return {};
			if (styles.has(id)) return styles.get(id);
			const node = styleNodes.get(id), base = styleOf(valueOf(node, 'basedon'), hops + 1), name = valueOf(node, 'name') || id, heading = /^heading\s*([1-6])$/i.exec(name) || /^heading([1-6])$/i.exec(id);
			const level = heading ? Math.min(3, Number(heading[1])) : /^title$/i.test(name) || /^title$/i.test(id) ? 1 : /^subtitle$/i.test(name) || /^subtitle$/i.test(id) ? 2 : base.heading, own = lookOf(childOf(node, 'rpr'));
			styles.set(id, {...base, ...numberOf(childOf(node, 'ppr')), heading: level, look: {...base.look, ...own}});
			return styles.get(id);
		};
		for (const id of styleNodes.keys()) styleOf(id);
		const usualStyle = [...styleNodes].find(([, el]) => getAttrCI(el, 'type') === 'paragraph' && isOn(getAttrCI(el, 'default')))?.[0] || '';
		const numbering = wordNumbering(await treeOf(partOf('numbering')), styles), docTree = await treeOf(mainPath), bodyEl = findElements(docTree, el => el.local === 'body')[0] || docTree;

		const settings = await treeOf(partOf('settings')), noteForm = {};
		for (const [kind, usual] of [['footnote', 'decimal'], ['endnote', 'lowerRoman']]) {
			const said = name => [bodyEl, settings || {children: []}].map(root => findElements(root, el => el.local === kind + 'pr').map(el => valueOf(el, name)).findLast(value => value !== null)).find(value => value !== undefined);
			noteForm[kind] = {form: said('numfmt') || usual, start: Number(said('numstart')) || 1};
		}
		const blocks = [], boxes = [];
		const places = new Map();
		const cued = [];
		let waiting = null, autoSeq = 1, pendingList = null, tracked = false;
		const cueBox = (label, widthPct) => {
			const box = {id: '', label, viewW: DEFAULT_SIGNATURE_WIDTH, viewH: DEFAULT_SIGNATURE_HEIGHT, widthPct, offsetPct: 0, strokes: [], existingPaths: [], signedAt: null};
			boxes.push(box);
			return box;
		};
		const flushCue = () => {
			if (!waiting) return;
			const {label, place} = waiting, box = cueBox(label, 60), slot = {type: 'signature-slot', boxId: ''};
			blocks.push(slot);
			cued.push({box, place, name: id => { slot.boxId = id; }});
			waiting = null;
		};
		const signedBox = (sig, widthPct) => {
			const id = sig.id || ('sig-' + (autoSeq++));
			if (!places.has(id)) places.set(id, sig.place);
			boxes.push({
				id,
				label: sig.label || '',
				viewW: sig.width || DEFAULT_SIGNATURE_WIDTH,
				viewH: sig.height || DEFAULT_SIGNATURE_HEIGHT,
				widthPct,
				offsetPct: 0,
				strokes: Array.isArray(sig.strokes) ? sig.strokes : [],
				existingPaths: Array.isArray(sig.paths) ? sig.paths : [],
				signedAt: sig.date || null,
				...(sig.signer ? {signer: sig.signer} : {}),
				signed: sig.signed === true,
			});
			return id;
		};
		const flushList = () => {
			if (pendingList) blocks.push({type: 'list', ordered: false, items: pendingList.map(({runs}) => runs), marks: pendingList.map(({mark}) => mark ? '"' + mark.replace(/["\\]/g, '”') + ' "' : 'none')});
			pendingList = null;
		};

		const KNOWN_WAYS = /^(?:wps|wpg|wpc|wpi|wp14|w14|w15|w16\w*|a14|c14|c16r\d?|cx\d?|am3d|aink|v|oel)$/;
		const waysOf = node => { const ways = elements(node), chosen = ways.find(way => way.local === 'choice' && (getAttrCI(way, 'Requires') || '').trim().split(/\s+/).every(need => KNOWN_WAYS.test(need))) || ways.find(way => way.local === 'fallback') || ways[0]; return [chosen, ...ways.filter(way => way !== chosen)].filter(Boolean); };
		let relsNow = mainRels, again = 0;
		const within = function* (node) {
			for (const child of elements(node)) {
				if (WORD_GONE.test(child.local)) { tracked = true; continue; }
				if (child.local === 'alternatecontent') {
					const [chosen, ...others] = waysOf(child), says = way => wordTexts(way).map(textOfNode).join('').replace(/\s+/g, '') + JSON.stringify([...new Set(findElements(way, el => el.local === 'blip' || el.local === 'imagedata').map(el => { const rel = relsNow.get(getAttrCI(el, 'embed') || getAttrCI(el, 'link') || getAttrCI(el, 'id')); return rel?.path || rel?.url; }))]), signs = way => findElements(way, el => /^(?:sym|d?strike)$/.test(el.local)).map(el => getAttrCI(el, 'char') || el.local).join();
					if (chosen) yield* within(chosen);
					for (const way of others) if (says(way) === says(chosen) && signs(way) === signs(chosen) || way.local === 'choice' && !says(way).replace('[]', '') && !signs(way)) for (const text of wordTexts(way)) text.read = true; else { again++; yield* within(way); again--; }
				} else if (WORD_WITHIN.test(child.local)) {
					if (/^(?:ins|moveto)$/.test(child.local)) tracked = true;
					yield {local: 'begin', of: child};
					yield* within(child);
					yield {local: 'end', of: child};
				} else yield child;
			}
		};

		const stores = new Map();
		const boundWords = async sdt => {
			const binding = childOf(childOf(sdt, 'sdtpr'), 'databinding');
			if (!binding) return '';
			if (!stores.size) {
				for (const {path, type} of (mainRels.values())) if (type === 'customXml' && path) for (const props of (await relsOf(path)).values()) if (props.type === 'customXmlProps') {
					const item = findElements(await treeOf(props.path) || {children: []}, el => el.local === 'datastoreitem')[0];
					if (item) stores.set((getAttrCI(item, 'itemID') || '').toUpperCase(), path);
				}
				stores.set('{6C3C8BC8-F283-45AE-878A-BAB7291924A1}', 'docProps/core.xml').set('{6668398D-A668-4E3E-A5EB-62B293D839F1}', 'docProps/app.xml');
			}
			const path = (getAttrCI(binding, 'xpath') || '').replace(/\/text\(\)(?:\[1\])?$/, ''), id = (getAttrCI(binding, 'storeItemID') || '').toUpperCase(), shown = wordTexts(sdt).map(textOfNode).join('').trim();
			if (!/^(?:\/{1,2}@?[^/[\]()]+(?:\[\d+\])?)+$/.test(path)) return path ? '{' + path + '}' : '';
			for (const part of id ? [stores.get(id)] : new Set(stores.values())) {
				let node = await treeOf(part);
				for (const [, deep, name, at] of path.matchAll(/(\/{1,2})([^/[]+)(?:\[(\d+)\])?/g)) if (node) {
					const local = name.split(':').pop().toLowerCase(), found = deep === '//' ? findElements({children: node.children}, el => el.local === local) : elements(node).filter(el => el.local === local);
					node = name[0] === '@' ? {type: 'text', value: getAttrCI(node, name.slice(1)) || ''} : found[(Number(at) || 1) - 1];
				}
				if (!node) continue;
				const value = textOfNode(node).trim(), item = findElements(childOf(sdt, 'sdtpr'), el => el.local === 'listitem').find(el => getAttrCI(el, 'value') === value), says = item && getAttrCI(item, 'displayText') || value;
				const day = childOf(childOf(sdt, 'sdtpr'), 'date');
				if (day && sameDay(value, shown, valueOf(day, 'lid') || 'en')) return '';
				return says && says.replace(/\s+/g, '') !== shown.replace(/\s+/g, '') ? says : '';
			}
			return '';
		};

		const notes = [], noteTrees = {}, fields = [];
		let autoNumber = 0, listNumber = 0;
		const fieldWords = ({says}) => {
			const [, name = '', rest = ''] = /^\s*(\S+)\s*([^]*?)\s*$/.exec(says) || [], kind = name.toUpperCase();
			if (kind === 'MACROBUTTON' || kind === 'GOTOBUTTON') return rest.replace(/^\S+\s*/, '');
			if (kind === 'EQ') { let words = rest, last; do { last = words; words = words.replace(/\\f\s*\(([^(),;]*)[,;]([^(),;]*)\)/gi, '$1/$2').replace(/\\r\s*\((?:([^(),;]*)[,;])?([^(),;]*)\)/gi, '$1√$2').replace(/\\(?:[a-eg-qs-z]\w*)\s*/gi, ''); } while (words !== last); return words; }
			if (kind === 'SYMBOL') { const [, code, more] = /^(0x[0-9a-f]+|\d+|\S)\s*([^]*)$/i.exec(rest) || [], number = Number(code), font = /\\f\s*"?([^"\\]+)/i.exec(more || '')?.[1].trim(); return Number.isNaN(number) ? code || '' : symbolFont(font) ? symbolOf(number, font) : decodeEntities('&#' + number + ';'); }
			if (/^AUTONUM/.test(kind)) return ++autoNumber + (kind === 'AUTONUM' ? '.' : '');
			if (kind === 'LISTNUM') return ++listNumber + ')';
			return !kind || /^(?:XE|TC|TA|RD|SET|ASK|PAGE|NUMPAGES|SECTION|SECTIONPAGES|TOC|HYPERLINK|FORMTEXT|FORMCHECKBOX|FORMDROPDOWN|NEXT|NEXTIF|SKIPIF|PRIVATE|ADDIN|DATA|INCLUDEPICTURE|EMBED|LINK|INCLUDETEXT)$/.test(kind) ? '' : '{' + says.trim() + '}';
		};
		const readParagraph = async (pEl, partPath = mainPath) => {
			const pPr = childOf(pEl, 'ppr'), styleId = valueOf(pPr, 'pstyle') ?? usualStyle, style = styles.get(styleId) || {}, rels = relsNow = await relsOf(partPath), runs = [], images = [], sigs = [], floats = [];
			const lookIn = run => ({...style.look, ...styles.get(valueOf(childOf(run, 'rpr'), 'rstyle'))?.look, ...lookOf(childOf(run, 'rpr'))}), unseen = lookOf(childOf(pPr, 'rpr')).hidden && findElements(pEl, el => el.local === 'r').every(run => lookIn(run).hidden);
			const mark = unseen || childOf(childOf(pPr, 'rpr'), 'del') && !wordTexts(pEl).length ? '' : numbering(numberOf(pPr), styleId, again > 0);
			const put = run => { const open = fields.findLast(field => !field.result); if (open) open.says += run.text; else if (run.text) { for (const field of fields) field.text = (field.text || '') + run.text; runs.push(run); } };
			const endField = (field, say) => {
				const shown = (field.text || '').trim(), made = /^\s*(?:MACROBUTTON|GOTOBUTTON|EQ|SYMBOL|AUTONUM\w*|LISTNUM)\b/i.test(field.says);
				if (shown && !made) return;
				const words = fieldWords(field);
				if (words.replace(/\s+/g, '') !== shown.replace(/\s+/g, '')) say((shown ? ' ' : '') + words);
			};
			const picture = async (rel, alt, main, element, svgRel, width = 0) => {
				if (rel?.url) { put({text: ' ' + pictureName({alt, url: rel.url}) + ' '}); return; }
				const path = [svgRel?.path, rel?.path].find(found => found && archive.has(found)), type = path && mediaMimeFromPath(path);
				if (type === 'image/svg+xml' && main) {
					const sig = readSignatureSVG(looseDecoder.decode(await archive.read(path)));
					if (sig) {
						const extent = findElements(element, el => el.local === 'extent')[0];
						sigs.push({...sig, place: {start: element.startOffset, end: element.endOffset, drawing: true, cx: Number(extent && getAttrCI(extent, 'cx')) || 0}});
						return;
					}
				}
				if (type) images.push({dataUrl: `data:${type};base64,${toBase64(await archive.read(path))}`, alt, ...pictureWidth(width)});
				else put({text: ' ' + pictureName({alt: alt || (path || 'picture').split('/').pop(), url: '', kept: true}) + ' '});
			};
			const drawing = async (element, say) => {
				const named = findElements(element, el => el.local === 'docpr')[0], alt = (named && (getAttrCI(named, 'descr') || getAttrCI(named, 'name'))) || '';
				const blips = findElements(element, el => el.local === 'blip'), wide = Number(getAttrCI(findElements(element, el => el.local === 'extent')[0] || {attrs: new Map()}, 'cx')) / 9525;
				let drawn = false;
				element.read = true;
				for (const blip of blips) {
					const svg = findElements(blip, el => el.local === 'svgblip')[0];
					await picture(rels.get(getAttrCI(blip, 'embed')) || rels.get(getAttrCI(blip, 'link')), alt, partPath === mainPath, element, svg && rels.get(getAttrCI(svg, 'embed')), blips.length === 1 ? wide : 0);
					drawn = true;
				}
				for (const shape of findElements(element, el => !!childOf(el, 'imagedata'))) {
					const data = childOf(shape, 'imagedata'), [, size, unit] = /^([\d.]+)(pt|in|px)$/.exec(styled(shape, /^width$/i) || '') || [];
					await picture(rels.get(getAttrCI(data, 'id')) || rels.get(getAttrCI(data, 'href')), getAttrCI(data, 'title') || '', false, element, null, size * ({pt: 96 / 72, in: 96}[unit] || 1) || 0);
					drawn = true;
				}
				for (const held of findElements(element, el => el.local === 'textbox' && !findElements(el, inner => inner.local === 'txbxcontent').length)) { say(' ' + textOfNode(held).trim() + ' '); drawn = true; }
				for (const path of findElements(element, el => el.local === 'textpath')) { say(' ' + (getAttrCI(path, 'string') || '') + ' '); drawn = true; }
				for (const held of findElements(element, el => el.local === 'chart' || el.local === 'relids')) {
					const part = rels.get(getAttrCI(held, held.local === 'chart' ? 'id' : 'dm'))?.path, tree = await treeOf(part);
					if (tree) say(' ' + findElements(tree, el => el.local === 'v' || el.local === 't' || el.local === 'pt' && !elements(el).length).map(textOfNode).filter(text => text.trim()).join(' ') + ' ');
					drawn = true;
				}
				const outer = found => { for (const child of elements(found)) if (child.local === 'txbxcontent') texts.push(child); else if (child.local !== 'alternatecontent') outer(child); else outer(waysOf(child)[0] || child); }, texts = [];
				outer(element);
				for (const box of texts) { floats.push(...await flowBlocks(box, partPath)); drawn = true; }
				if (!drawn && named && getAttrCI(named, 'descr')) say(' ' + getAttrCI(named, 'descr') + ' ');
			};
			const readRun = async run => {
				const look = lookIn(run), shape = Object.fromEntries(['bold', 'italic', 'underline', 'strike'].filter(key => look[key]).map(key => [key, true]));
				if (style.heading) delete shape.bold;
				const say = text => { put({...shape, text: look.raised && text.trim() ? raisedWords(text) : text}); };
				for (const rc of within(run)) switch (rc.local) {
					case 't': rc.read = true; say(plainWord(textOfNode(rc), look.font, look.high || '')); break;
					case 'tab': case 'ptab': say('\t'); break;
					case 'br': case 'cr': say('\n'); break;
					case 'nobreakhyphen': say('\u2011'); break;
					case 'sym': { const code = parseInt(getAttrCI(rc, 'char'), 16), font = getAttrCI(rc, 'font'); rc.read = true; say(code >= 0xf000 && code <= 0xf0ff || symbolFont(font) ? symbolOf(code, font) : String.fromCodePoint(code || 0xfffd)); break; }
					case 'drawing': case 'pict': case 'object': await drawing(rc, say); break;
					case 'r': await readRun(rc); break;
					case 'ruby': {
						for (const base of elements(childOf(rc, 'rubybase'))) await readRun(base);
						put({...shape, text: ' ('}); for (const over of elements(childOf(rc, 'rt'))) await readRun(over); put({...shape, text: ')'}); break;
					}
					case 'footnotereference': case 'endnotereference': {
						const kind = rc.local.slice(0, -9), id = getAttrCI(rc, 'id'), own = isOn(getAttrCI(rc, 'customMarkFollows'));
						let note = notes.find(row => row.kind === kind && row.id === id);
						if (!note) notes.push(note = {kind, id, own, mark: own ? '' : raisedWords(wordNumber(noteForm[kind].form, notes.filter(row => row.kind === kind && !row.own).length + noteForm[kind].start))});
						if (note.mark) put({text: note.mark});
						break;
					}
					case 'footnoteref': case 'endnoteref': if (readParagraph.note?.mark) { put({text: readParagraph.note.mark}); readParagraph.note.told = true; } break;
					case 'instrtext': { const open = fields.findLast(field => !field.result); if (open) open.says += textOfNode(rc); break; }
					case 'fldchar': {
						const type = getAttrCI(rc, 'fldCharType'), box = findElements(rc, el => el.local === 'checkbox')[0], drop = findElements(rc, el => el.local === 'ddlist')[0];
						if (type === 'begin') { if (!rc.loose) fields.push({says: '', box, drop}); }
						else if (type === 'separate' && fields.length) { fields.at(-1).result = true; }
						else if (type === 'end' && fields.length) {
							const field = fields.pop(), link = /^\s*HYPERLINK\s+(?:\\\w\s+)*"([^"]+)"/i.exec(field.says)?.[1];
							if (field.box) say(isOn(valueOf(field.box, 'checked') ?? valueOf(field.box, 'default') ?? 'off') ? '[x] ' : '[ ] ');
							if (field.drop) say(getAttrCI(elements(field.drop).filter(el => el.local === 'listentry')[Number(valueOf(field.drop, 'result') ?? valueOf(field.drop, 'default')) || 0] || {attrs: new Map()}, 'val') || '');
							if (!field.box && !field.drop) endField(field, say);
							if (link && !/^\s*HYPERLINK\s+\\l/i.test(field.says)) linked(link);
						}
						break;
					}
				}
			};
			const linked = url => { if (!runs.map(run => run.text).join('').trimEnd().endsWith(url.replace(/^mailto:/i, ''))) put({text: ' (' + url + ')'}); };
			for (const child of within(pEl)) {
				if (child.local === 'r') await readRun(child);
				else if (child.of?.local === 'fldsimple') { if (child.local === 'begin') fields.push({says: getAttrCI(child.of, 'instr') || '', result: true}); else endField(fields.pop(), text => put({text})); }
				else if (child.local === 'omath') { child.read = true; put({text: ' ' + mathWords(child) + ' '}); }
				else if (child.local === 'end' && child.of.local === 'hyperlink') { const url = rels.get(getAttrCI(child.of, 'id'))?.url; if (url) linked(url); }
				else if (child.local === 'end' && child.of.local === 'sdt') { const says = await boundWords(child.of); if (says) put({text: ' ' + says}); }
				else if (child.local === 'subdoc') put({text: ' ' + (rels.get(getAttrCI(child, 'id'))?.url || rels.get(getAttrCI(child, 'id'))?.path || '') + ' '});
			}
			const joined = [];
			for (const run of runs) { const last = joined.at(-1), alike = last && ['bold', 'italic', 'underline', 'strike'].every(key => !!last[key] === !!run[key]); if (alike) last.text += run.text; else joined.push({...run}); }
			return {mark, heading: style.heading || 0, runs: joined, images, sigs, floats};
		};
		const said = runs => runs.filter(run => !run.mark).map(run => run.text).join('').trim(), marked = ({mark, runs}) => mark ? [{text: mark + ' ', mark: true}, ...runs] : runs;

		const readTable = async (tbl, partPath) => {
			const rows = [], above = new Map();
			const held = async step => { if (step.local !== 'end' || step.of.local !== 'sdt') return; const says = await boundWords(step.of), cell = rows.at(-1)?.at(-1); if (says && cell) cell.runs.push({text: (cell.runs.length ? '\n' : '') + says}); };
			for (const tr of within(tbl)) {
				if (tr.local !== 'tr') { await held(tr); continue; }
				const trPr = childOf(tr, 'trpr'), gone = childOf(trPr, 'del');
				if (gone || childOf(trPr, 'ins')) tracked = true;
				if (gone) { for (const text of wordTexts(tr)) text.read = true; continue; }
				const row = [], before = Number(valueOf(trPr, 'gridbefore')) || 0;
				let col = before;
				rows.push(row);
				if (before) row.push({runs: [], paragraphs: [], sigs: [], images: [], blank: true, col: 0, colSpan: before});
				for (const tc of within(tr)) {
					if (tc.local !== 'tc') { await held(tc); continue; }
					const tcPr = childOf(tc, 'tcpr'), colSpan = Math.max(1, Math.min(63, Number(valueOf(tcPr, 'gridspan')) || 1)), merge = childOf(tcPr, 'vmerge') && (valueOf(tcPr, 'vmerge') || 'continue');
					const cell = {tc, col, colSpan, rowSpan: 1, runs: [], paragraphs: [], sigs: [], images: []}, line = more => { if (more.length) cell.runs.push(...(cell.runs.length ? [{text: '\n'}] : []), ...more); };
					for (const child of within(tc)) {
						if (child.local === 'p') {
							const read = await readParagraph(child, partPath);
							line(marked(read));
							cell.paragraphs.push({text: said(read.runs), element: child, pictures: read.images.length});
							cell.images.push(...read.images); cell.sigs.push(...read.sigs);
							for (const block of read.floats) { line(lineOf(block)); if (block.type === 'image') cell.images.push(block); }
						} else if (child.local === 'tbl') for (const inner of await readTable(child, partPath)) {
							line(inner.flatMap((held, at) => [...(at ? [{text: ' | ', mark: true}] : []), ...held.runs]));
							for (const held of inner) { cell.images.push(...held.images); cell.sigs.push(...held.sigs); }
						} else if (child.local === 'altchunk') for (const block of await chunkBlocks(child, partPath)) line(lineOf(block));
						else if (child.local === 'end' && child.of.local === 'sdt') { const says = await boundWords(child.of); if (says) line([{text: says}]); }
					}
					const owner = above.get(col);
					if (merge === 'continue' && owner?.colSpan === colSpan && !cell.runs.length && !cell.images.length && !cell.sigs.length) owner.rowSpan++;
					else { row.push(cell); if (merge) above.set(col, cell); else above.delete(col); }
					col += colSpan;
				}
			}
			return rows;
		};
		const lineOf = block => block.runs || (block.rows ? block.rows.flatMap((row, at) => [...(at ? [{text: '\n'}] : []), ...row.flatMap((cell, col) => [...(col ? [{text: ' | ', mark: true}] : []), ...cell.runs])]) : block.items ? block.items.flatMap((runs, at) => [...(at ? [{text: '\n'}] : []), ...runs]) : block.text ? [{text: block.text}] : []);
		const chunkBlocks = async (chunk, partPath) => {
			const path = (await relsOf(partPath)).get(getAttrCI(chunk, 'id'))?.path, data = path && archive.has(path) ? await archive.read(path) : null, shown = found => found.blocks.filter(block => block.type !== 'signature-slot').map(block => block.rows ? {...block, rows: block.rows.map(row => row.map(cell => ({...cell, sigIds: []})))} : block);
			if (data && /\.x?html?$/i.test(path)) return shown(extractHtmlStage(looseDecoder.decode(data)));
			if (data && /\.txt$/i.test(path)) return [{type: 'pre', text: looseDecoder.decode(data)}];
			if (data && /\.(?:docx|dotx|docm)$/i.test(path)) return shown(await extractWordStage(data));
			return [{type: 'p', runs: [{text: (path || 'afchunk').split('/').pop()}]}];
		};
		const leftOver = async (root, partPath) => {
			const lost = [], look = node => { for (const child of elements(node)) if (/^(?:t|sym|drawing|pict|object|omath)$/.test(child.local)) { if (!child.read && !(!/^(?:t|sym|omath)$/.test(child.local) && wordTexts(child).some(text => text.read))) lost.push(child); } else if (!WORD_GONE.test(child.local)) look(child); };
			look(root);
			if (!lost.length) return [];
			const read = await readParagraph({type: 'element', local: 'p', attrs: new Map(), children: lost.map(child => child.local === 'omath' ? child : ({type: 'element', local: 'r', attrs: new Map(), children: [child, {type: 'element', local: 't', attrs: new Map(), children: [{type: 'text', value: ' '}]}]}))}, partPath);
			if (read.runs.length) read.runs.at(-1).text = read.runs.at(-1).text.trimEnd();
			return [...(said(read.runs) ? [{type: 'p', runs: read.runs}] : []), ...read.images.map(image => ({type: 'image', ...image})), ...read.floats];
		};
		const flowBlocks = async (node, partPath) => {
			const out = [];
			for (const child of within(node)) {
				if (child.local === 'p') {
					const read = await readParagraph(child, partPath), runs = marked(read);
					if (runs.length && (read.mark || said(read.runs))) out.push({type: 'p', runs});
					for (const image of read.images) out.push({type: 'image', ...image});
					out.push(...read.floats);
				} else if (child.local === 'tbl') {
					const rows = await readTable(child, partPath);
					if (rows.some(row => row.length)) out.push({type: 'table', rows: rows.map(row => row.map(cell => cellOf(cell, false)))}, ...rows.flat().flatMap(cell => cell.images.map(image => ({type: 'image', ...image}))));
				} else if (child.local === 'altchunk') out.push(...await chunkBlocks(child, partPath));
				else if (child.local === 'end' && child.of.local === 'sdt') { const says = await boundWords(child.of); if (says && !childOf(childOf(child.of, 'sdtcontent'), 'r')) out.push({type: 'p', runs: [{text: says}]}); }
			}
			return out;
		};
		const cellOf = (cell, header, sigIds = []) => ({header, runs: cell.runs, sigIds, ...(cell.colSpan > 1 ? {colSpan: cell.colSpan} : {}), ...(cell.rowSpan > 1 ? {rowSpan: cell.rowSpan} : {})});

		for (const child of within(bodyEl)) {
			if (child.local === 'p') {
				const p = await readParagraph(child), plain = said(p.runs);
				if (p.sigs.length) waiting = null;
				flushCue();
				if (p.mark && !p.heading) (pendingList ||= []).push(p);
				else if (plain || p.mark) {
					flushList();
					blocks.push(p.heading ? {type: 'heading', level: p.heading, runs: marked(p)} : {type: 'p', runs: p.runs});
				} else if (!p.images.length && !p.sigs.length && !p.floats.length) flushList();
				for (const image of p.images) { flushList(); blocks.push({type: 'image', ...image}); }
				for (const block of p.floats) { flushList(); blocks.push(block); }
				for (const sig of p.sigs) { flushList(); blocks.push({type: 'signature-slot', boxId: signedBox(sig, 60)}); }
				const cue = !p.sigs.length ? cueLabelFromLine(plain) : null;
				if (cue) {
					flushList();
					waiting = {label: cue, place: {start: child.endOffset, end: child.endOffset}};
				}
			} else if (child.local === 'tbl') {
				flushCue();
				flushList();
				const read = await readTable(child, mainPath), sigIds = new Map(read.flat().map(cell => [cell, cell.sigs.map(sig => signedBox(sig, 100))]));
				const grid = read.map(row => row.map(cell => {
					const wide = childOf(childOf(cell.tc, 'tcpr'), 'tcw'), text = cell.blank ? '' : cell.paragraphs.map(row => row.text).filter(Boolean).join(' ');
					return {col: cell.col, tc: cell.tc, sigIds: sigIds.get(cell), paragraphs: cell.paragraphs, text, room: wide && getAttrCI(wide, 'type') === 'dxa' ? Number(getAttrCI(wide, 'w')) * 635 - 137160 : 0,
						empty: !sigIds.get(cell).length && cell.paragraphs.length > 0 && !cell.images.length && /^(?:X\s*)?_*$/.test(said(cell.runs))};
				}));
				askInTable(grid, (cell, label, after = null) => {
					const last = cell.paragraphs.at(-1).element, box = cueBox(label, 100);
					const place = after ? {start: after.endOffset, end: after.endOffset} : {start: last.startOffset, end: cell.text ? last.startOffset : last.endOffset};
					const at = cell.sigIds.push('') - 1;
					cell.empty = false;
					cued.push({box, place: {...place, room: cell.room}, name: id => { cell.sigIds[at] = id; }});
				});
				if (read.some(row => row.length)) blocks.push({type: 'table', rows: read.map((row, at) => row.map(cell => cellOf(cell, at === 0 && read.length > 1, sigIds.get(cell))))});
				for (const image of read.flat().flatMap(cell => cell.images)) blocks.push({type: 'image', ...image});
			} else if (child.local === 'altchunk') { flushCue(); flushList(); blocks.push(...await chunkBlocks(child, mainPath)); }
			else if (child.local === 'end' && child.of.local === 'sdt') { const says = await boundWords(child.of); if (says) { flushCue(); flushList(); blocks.push({type: 'p', runs: [{text: says}]}); } }
		}
		flushCue();
		flushList();

		blocks.push(...await leftOver(bodyEl, mainPath));
		for (const body of findElements(docTree, el => el.local === 'body').slice(1)) blocks.push(...await flowBlocks(body, mainPath), ...await leftOver(body, mainPath));
		for (let at = 0; at < notes.length; at++) {
			const note = notes[at], path = partOf(note.kind + 's');
			noteTrees[note.kind] ??= new Map(findElements(await treeOf(path) || {children: []}, el => el.local === note.kind).map(el => [getAttrCI(el, 'id'), el]));
			readParagraph.note = note;
			const below = noteTrees[note.kind].has(note.id) ? [...await flowBlocks(noteTrees[note.kind].get(note.id), path), ...await leftOver(noteTrees[note.kind].get(note.id), path)] : [];
			if (note.mark && !note.told && below[0]?.runs) below[0].runs.unshift({text: note.mark + ' '});
			blocks.push(...below);
		}
		readParagraph.note = null;
		const edges = {header: [], footer: []}, seen = new Set();
		for (const reference of findElements(bodyEl, el => el.local === 'headerreference' || el.local === 'footerreference')) {
			const path = mainRels.get(getAttrCI(reference, 'id'))?.path, tree = await treeOf(path), root = tree && elements(tree).find(el => /^(?:hdr|ftr)$/.test(el.local));
			if (!root || seen.has(path)) continue;
			seen.add(path);
			const held = [...await flowBlocks(root, path), ...await leftOver(root, path)], says = JSON.stringify(held);
			if (seen.has(says)) continue;
			seen.add(says);
			edges[reference.local.slice(0, 6)].push(...held);
		}
		blocks.unshift(...edges.header);
		blocks.push(...edges.footer);
		nameAsked(boxes, cued, places);
		await archive.verify();
		const comments = findElements(await treeOf(partOf('comments')) || {children: []}, el => el.local === 'comment').length > 0;
		tracked ||= findElements(bodyEl, el => /^(?:ins|del|movefrom|moveto)$/.test(el.local)).length > 0;
		return {blocks, boxes, places, tracked, comments};
	} finally {
		archive.close();
	}
}

async function extractTextPackStage(bytes) {
	const bundle = await openTextBundle(new Blob([bytes]));
	try {
		const assetUrlMap = new Map();
		for (const [relPath] of bundle.assets.entries()) {
			const mime = mediaMimeFromPath(relPath);
			if (!mime) continue;
			const aBytes = await bundle.readAsset(relPath);
			assetUrlMap.set(relPath, `data:${mime};base64,${toBase64(aBytes)}`);
		}
		await bundle.verify();
		return extractMarkdownLikeBlocks(bundle.markdown, assetUrlMap);
	} finally {
		bundle.close();
	}
}

async function extractOraStage(bytes) {
	const archive = await openArchive(new Blob([bytes]));
	try {
		const picture = await readOpenRasterMembers(archive, {check() {}});
		let width = 0, height = 0;
		const layerBoxes = [];
		if (archive.has('stack.xml')) {
			const stackXml = looseDecoder.decode(await archive.read('stack.xml'));
			const stackTree = parseMarkupTree(stackXml, {xml: true});
			const imgEl = findElements(stackTree, el => el.local === 'image')[0];
			if (imgEl) {
				width = Number(getAttrCI(imgEl, 'w')) || 0;
				height = Number(getAttrCI(imgEl, 'h')) || 0;
			}
			for (const layerEl of findElements(stackTree, el => el.local === 'layer')) {
				const src = getAttrCI(layerEl, 'src') || '';
				const m = /^data\/rapier-signature-(\d+)\.png$/.exec(src);
				if (!m) continue;
				const svgPath = `data/rapier-signature-${m[1]}.svg`;
				if (!archive.has(svgPath)) continue;
				const sig = readSignatureSVG(looseDecoder.decode(await archive.read(svgPath)));
				if (sig) {
					layerBoxes.push({
						id: sig.id,
						pageIndex: 0,
						x: Number(getAttrCI(layerEl, 'x')) || 24,
						y: Number(getAttrCI(layerEl, 'y')) || 24,
						width: sig.width || 180,
						height: sig.height || 60,
						viewW: sig.width || DEFAULT_SIGNATURE_WIDTH,
						viewH: sig.height || DEFAULT_SIGNATURE_HEIGHT,
						label: sig.label || '',
						strokes: sig.strokes || [],
						existingPaths: sig.paths || [],
						signedAt: sig.date || null,
						...(sig.signer ? {signer: sig.signer} : {}),
						signed: sig.signed === true,
					});
				}
			}
		}
		if ((!width || !height) && picture.codec === 'image/png') {
			const decoded = await decodePngRgba(picture.bytes);
			width = decoded.width;
			height = decoded.height;
		}
		if ((!width || !height) && picture.codec === 'image/svg+xml') {
			const svgStr = looseDecoder.decode(picture.bytes);
			const vb = /\bviewBox="\s*[+-]?\d*\.?\d+\s+[+-]?\d*\.?\d+\s+(\d*\.?\d+)\s+(\d*\.?\d+)/i.exec(svgStr);
			if (vb) {
				width = Math.round(Number(vb[1])) || 600;
				height = Math.round(Number(vb[2])) || 400;
			}
		}
		width = Math.max(64, width || 600);
		height = Math.max(64, height || 400);
		return {
			stage: 'ora',
			imageBytes: picture.bytes,
			imageCodec: picture.codec,
			width,
			height,
			boxes: layerBoxes,
		};
	} finally {
		archive.close();
	}
}

function extractPlainTextStage(rawText) {
	const found = findMarkdownSignatureBoxes(rawText);
	const boxes = found.map(entry => ({
		id: entry.id,
		label: entry.box.label || '',
		viewW: entry.box.width || DEFAULT_SIGNATURE_WIDTH,
		viewH: entry.box.height || DEFAULT_SIGNATURE_HEIGHT,
		widthPct: entry.layoutProps?.width ?? 60,
		offsetPct: entry.layoutProps?.x ?? 0,
		strokes: Array.isArray(entry.box.strokes) ? entry.box.strokes : [],
		existingPaths: Array.isArray(entry.box.paths) ? entry.box.paths : [],
		signedAt: entry.box.date || null,
		...(entry.box.signer ? {signer: entry.box.signer} : {}),
		...(entry.box.unconfirmed ? {unconfirmed: true} : {}),
		signed: entry.box.signed === true,
	}));
	let display = String(rawText || '');
	for (const entry of [...found].sort((a, b) => b.start - a.start)) {
		display = display.slice(0, entry.start) + display.slice(entry.end);
	}
	display = display.replace(/\n{3,}$/, '\n');
	const blocks = [], shown = new Set();
	let part = '', next = 1;
	for (const line of display.match(/[^\n]*\n|[^\n]+$/g) || []) {
		part += line;
		const cue = cueLabelFromLine(line);
		if (!cue) continue;
		const id = 'sig-' + next++;
		let box = boxes.find(row => row.id === id);
		if (box && box.label !== cue) continue;
		if (!box) boxes.push(box = {id, label: cue, viewW: DEFAULT_SIGNATURE_WIDTH, viewH: DEFAULT_SIGNATURE_HEIGHT, widthPct: 60, offsetPct: 0, strokes: [], existingPaths: [], signedAt: null});
		blocks.push({type: 'pre', text: part}, {type: 'signature-slot', boxId: id});
		shown.add(id);
		part = '';
	}
	if (part.trim() || !blocks.length && part) blocks.push({type: 'pre', text: part});
	for (const b of boxes) if (!shown.has(b.id)) blocks.push({type: 'signature-slot', boxId: b.id});
	return {blocks, boxes};
}

export async function inspectSignatureDocument({kind, filename, bytes}) {
	const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
	const resolved = isSignatureKind(kind) ? kind : (classifySignatureFormat(filename) || 'pdf');
	if (resolved === 'pdf') {
		return {stage: 'pdf', kind: 'pdf', filename, bytes: u8, boxes: []};
	}
	if (resolved === 'ora') {
		const ora = await extractOraStage(u8);
		return {...ora, kind: 'ora', filename, bytes: u8};
	}
	if (resolved === 'markdown') {
		const {text} = decodeUtf8WithBom(u8);
		return {stage: 'markdown', kind: 'markdown', filename, bytes: u8, markdown: text};
	}
	if (resolved === 'text') {
		const {text} = decodeUtf8WithBom(u8);
		const parsed = extractPlainTextStage(text);
		return {stage: 'document', kind: 'text', filename, bytes: u8, blocks: parsed.blocks, boxes: parsed.boxes};
	}
	if (resolved === 'html') {
		const {text} = decodeUtf8WithBom(u8);
		const parsed = extractHtmlStage(text);
		return {stage: 'document', kind: 'html', filename, bytes: u8, blocks: parsed.blocks, boxes: parsed.boxes};
	}
	if (resolved === 'docx' || resolved === 'dotx') {
		const parsed = await extractWordStage(u8);
		return {stage: 'document', kind: resolved, filename, bytes: u8, blocks: parsed.blocks, boxes: parsed.boxes, tracked: parsed.tracked, comments: parsed.comments};
	}
	if (resolved === 'textpack') {
		const parsed = await extractTextPackStage(u8);
		return {stage: 'document', kind: 'textpack', filename, bytes: u8, blocks: parsed.blocks, boxes: parsed.boxes};
	}
	throw new TypeError('Unsupported signature format: ' + resolved);
}

function mergeSignedBoxes(metaBoxes, sigBoxes, isoDate, signer = '') {
	const baseMap = new Map((metaBoxes || []).map(b => [b.id, b]));
	const out = [];
	for (let i = 0; i < (sigBoxes || []).length; i++) {
		const b = sigBoxes[i];
		if (!b) continue;
		const strokes = normalizeSignatureStrokes(b.strokes);
		if (!strokes.length) continue;
		const base = baseMap.get(b.id) || {};
		const id = String(b.id || base.id || ('sig-' + (i + 1)));
		const label = String(b.label ?? base.label ?? '').slice(0, 160);
		const viewW = Math.round(Number(b.viewW || b.svgWidth || base.viewW || DEFAULT_SIGNATURE_WIDTH));
		const viewH = Math.round(Number(b.viewH || b.svgHeight || base.viewH || DEFAULT_SIGNATURE_HEIGHT));
		const widthPct = Math.round(Number(b.widthPct ?? base.widthPct ?? 60));
		const offsetPct = Math.round(Number(b.offsetPct ?? base.offsetPct ?? 0));
		const pageIndex = Number(b.pageIndex ?? base.pageIndex ?? 0);
		const x = Number(b.x ?? base.x ?? 72);
		const y = Number(b.y ?? base.y ?? 540);
		const width = Number(b.width ?? base.width ?? 180);
		const height = Number(b.height ?? base.height ?? 46);
		out.push({
			id,
			label,
			viewW,
			viewH,
			widthPct,
			offsetPct,
			pageIndex,
			x,
			y,
			width,
			height,
			...(Array.isArray(base.namePlaces) ? {namePlaces: base.namePlaces} : {}),
			date: isoDate,
			...(signer ? {signer} : {}),
			strokes,
		});
	}
	return out;
}

async function applySignedBoxesToMarkdownText(rawText, mergedBoxes) {
	let md = String(rawText || '');
	for (const box of mergedBoxes) {
		const layoutObj = {width: box.widthPct || 60, ...(box.offsetPct ? {x: box.offsetPct} : {})};
		const existing = findMarkdownSignatureBoxes(md);
		if (existing.some(e => e.id === box.id)) {
			const updated = await updateMarkdownSignatureBox(md, box.id, {
				label: box.label,
				width: box.viewW,
				height: box.viewH,
				signed: true,
				date: box.date,
				signer: box.signer,
				strokes: box.strokes,
				layout: layoutObj,
			});
			if (updated) {
				md = updated.source;
				continue;
			}
		}
		const detected = detectMarkdownSignatures(md);
		const hit = detected.find(d => d.id === (box.askedAs || box.id)) || (detected.length === 1 && mergedBoxes.length === 1 ? detected[0] : null);
		if (hit) {
			md = await applyDetectedMarkdownBoxes(md, [{
				...hit,
				id: box.id,
				label: box.label || hit.label,
				width: box.viewW,
				height: box.viewH,
				signed: true,
				date: box.date,
				signer: box.signer,
				strokes: box.strokes,
				layout: normalizeSignatureLayout(layoutObj),
			}]);
			continue;
		}
		const added = await addMarkdownSignatureBox(md, {
			id: box.id,
			label: box.label || 'Signature',
			width: box.viewW,
			height: box.viewH,
			signed: true,
			date: box.date,
			signer: box.signer,
			strokes: box.strokes,
			layout: layoutObj,
		});
		md = added.source;
	}
	return md;
}

function buildSignedPlainText(origBytes, mergedBoxes, isoSignedAt, documentSha256) {
	if (!mergedBoxes.length) return origBytes.slice();
	const fences = mergedBoxes.map(box => {
		const attrs = {
			id: box.id,
			...(box.label ? {label: box.label} : {}),
			...(box.date ? {signed: box.date} : {}),
			width: box.viewW,
			height: box.viewH,
		};
		const body = JSON.stringify({
			signed: true,
			...(box.date ? {date: box.date} : {}),
			...(box.signer ? {signer: box.signer} : {}),
			signedAt: isoSignedAt,
			...(documentSha256 ? {documentSha256} : {}),
			width: box.viewW,
			height: box.viewH,
			strokes: box.strokes,
		});
		return blockText('rapier-signature', attrs, body);
	});
	let sep = '\n\n';
	const n = origBytes.byteLength;
	if (n === 0) {
		sep = '';
	} else if (n >= 2 && origBytes[n - 1] === 0x0a && origBytes[n - 2] === 0x0a) {
		sep = '';
	} else if (n >= 4 && origBytes[n - 4] === 0x0d && origBytes[n - 3] === 0x0a && origBytes[n - 2] === 0x0d && origBytes[n - 1] === 0x0a) {
		sep = '';
	} else if (origBytes[n - 1] === 0x0a) {
		sep = '\n';
	}
	const suffix = encoder.encode(sep + fences.join('\n\n') + '\n');
	return concatBytes([origBytes, suffix]);
}

const sha256Of = async text => [...new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)))].map(byte => byte.toString(16).padStart(2, '0')).join('');
function readOf(blocks) {
	const words = runs => (runs || []).filter(run => !run.mark).map(run => run.strike ? '~~' + run.text + '~~' : run.text).join(''), plain = text => decodeEntities(text).replace(/\[([^\]]*)\]\(([^)\s]+)\)/g, '$1 ($2)').replace(/\\([!-/:-@[-`{-~])/g, '$1').replace(/\s+|_{3,}/g, '');
	return JSON.stringify(blocks.map(block => block.type === 'image' ? block.dataUrl : block.type === 'signature-slot' ? '' : plain(block.type === 'pre' ? block.text
		: block.items ? block.items.map(words).join('') : block.rows ? block.rows.flat().map(cell => words(cell.runs)).join('') : words(block.runs))).filter(Boolean));
}

export async function stageMarkdown({blocks, boxes = []}) {
	const plain = text => text.replace(/_{3,}|[!-/;-@[-`{-~]/g, mark => mark[2] ? mark : '\\' + mark), coded = text => text.replace(/[!-/;-@[-`{-~]/g, mark => '&#' + mark.charCodeAt(0) + ';');
	const around = (text, open, close = open) => text.replace(/\S(?:[^\n]*\S)?/g, part => open + part + close), tags = [text => around(text, '<b><i>', '</i></b>'), text => around(text, '<b>', '</b>'), text => around(text, '<i>', '</i>'), text => around(text, '<s>', '</s>')], bare = [text => text, text => text, text => text, text => around(text, '~~')];
	const say = (runs, write, [both, bold, italic, struck] = tags) => {
		const groups = [];
		for (const run of runs || []) {
			const words = write(run.text), said = run.bold && run.italic ? both(words) : run.bold ? bold(words) : run.italic ? italic(words) : words, last = groups.at(-1);
			if (last && !last.strike === !run.strike) last.said += said; else groups.push({strike: run.strike, said});
		}
		return groups.map(group => group.strike ? struck(group.said) : group.said).join('');
	};
	const lines = (runs, lead = '') => say(runs, plain).split('\n').map(line => lead + line).join('\n'), pictures = [], rest = new Map(boxes.map(box => [box.id, box]));
	const slot = id => {
		if (!rest.delete(id)) return '';
		const box = boxes.find(row => row.id === id);
		return formatSignatureFence({id, label: box.label, width: box.viewW, height: box.viewH, signed: false}) + '\n\n';
	};
	const write = block => {
		if (block.type === 'signature-slot') return slot(block.boxId);
		if (block.type === 'image') return `![${plain((block.alt || '').replace(/\|(?=\d+(?:x\d+)?\s*$)/, ' '))}${block.width ? '|' + block.width : ''}][paper-picture-${pictures.push(block.dataUrl)}]`;
		if (block.type === 'hr') return '---';
		if (block.type === 'heading') return !lines(block.runs).trim() ? '' : '#'.repeat(block.level) + ' ' + lines(block.runs).replace(/\n/g, ' ');
		if (block.type === 'pre') {
			const text = block.runs ? say(block.runs, words => words, bare) : block.text, fence = '`'.repeat(Math.max(3, ...(text.match(/`+/g) || []).map(ticks => ticks.length + 1)));
			return fence + '\n' + text + '\n' + fence;
		}
		if (block.type === 'list') return block.items.map((runs, at) => {
			const mark = block.marks?.[at] || (block.ordered ? 'decimal' : 'disc');
			return (mark === 'decimal' && block.numbers[at] >= 0 ? block.numbers[at] + '. ' : mark === 'disc' ? '- ' : plain(markWords({number: block.numbers?.[at], mark}))) + lines(runs);
		}).join('\n');
		if (block.type === 'table') return '<table>\n' + block.rows.map(row => '<tr>' + row.map(cell => {
			const tag = cell.header ? 'th' : 'td';
			return `<${tag}${cell.colSpan ? ` colspan="${cell.colSpan}"` : ''}${cell.rowSpan ? ` rowspan="${cell.rowSpan}"` : ''}>${say(cell.runs, coded, tags).replace(/\n/g, '<br>')}</${tag}>`;
		}).join('') + '</tr>\n').join('') + '</table>\n\n' + block.rows.flat().flatMap(cell => cell.sigIds || []).map(slot).join('');
		return lines(block.runs, block.type === 'blockquote' ? '> ' : '');
	};
	let text = blocks.map(write).join('\n\n') + '\n\n' + [...rest.keys()].map(slot).join('') + pictures.map((url, at) => `[paper-picture-${at + 1}]: ${url}\n`).join('');
	for (const box of boxes) if (box.strokes.length || box.existingPaths.length)
		text = (await updateMarkdownSignatureBox(text, box.id, {signed: true, date: box.signedAt || '', signer: box.signer || '', unconfirmed: box.unconfirmed === true, strokes: box.strokes, paths: box.existingPaths})).source;
	return text;
}

const SCRIPT_OPEN = /^<script\b(?:"[^"]*"|'[^']*'|[^>"'])*>/i;
async function sharedMarkdown(htmlText, tree, carrier) {
	const attr = (el, name) => getAttrCI(el, name) || '', slice = htmlText.slice(carrier.startOffset, carrier.endOffset), held = slice.slice(SCRIPT_OPEN.exec(slice)?.[0].length).replace(/<\/script\s*>$/i, '');
	const images = new Map(findElements(tree, el => el.local === 'img' && attr(el, 'id')).map(el => [attr(el, 'id'), attr(el, 'src')])), ids = attr(carrier, 'data-images').split(/\s+/).filter(Boolean);
	const source = held.replace(/^\n/, '').replace(/\n$/, '').replace(/&#13;/g, '\r').replace(/#([A-Za-z0-9][A-Za-z0-9._:-]*)/g, (whole, id) => ids.includes(id) && images.get(id) || whole)
		.replace(/&#35;/g, '#').replace(/&#13;/g, '\r').replace(/&lt;/g, '<').replace(/&amp;/g, '&');
	return await sha256Of(source) === attr(carrier, 'data-sha256') ? source : null;
}

let writePage = null;
export function setPageWriter(write) { writePage = write; }

async function signCarriedMarkdown(htmlText, stage, mergedBoxes) {
	const tree = parseMarkupTree(htmlText, {xml: false}), attr = (el, name) => getAttrCI(el, name) || '';
	const carriers = findElements(tree, el => el.local === 'script' && attr(el, 'type').toLowerCase() === 'text/markdown' && attr(el, 'id') !== 'rapier-base'), own = carriers.find(el => attr(el, 'id') === 'rapier-document');
	let source = own ? decodeCarried(textOfNode(own)) : null, carrier = own;
	if (!own) for (const el of carriers) {
		const text = (attr(el, 'data-kind') || 'markdown') === 'markdown' ? await sharedMarkdown(htmlText, tree, el) : null;
		if (text !== null && readOf(extractMarkdownLikeBlocks(text.replace(/^\ufeff/, '')).blocks) === readOf(stage.blocks)) { source = text; carrier = el; break; }
	}
	if (source === null || !own && !writePage) return null;
	if (!writePage) throw Object.assign(new Error('The offline editor package is unavailable on this host.'), {code: 'page_writer_unavailable'});
	source = source.replace(/^\ufeff/, '');
	const asked = detectMarkdownSignatures(source), empty = stage.boxes.filter(box => !box.strokes.length && !box.existingPaths.length);
	const same = asked.length === empty.length && asked.every((place, at) => place.label === empty[at].label), at = box => same ? empty.findIndex(row => row.id === box.id) : -1;
	const boxes = mergedBoxes.map(box => ({...box, ...(at(box) < 0 ? {} : {askedAs: asked[at(box)].id})}));
	return writePage({markdown: await applySignedBoxesToMarkdownText(source, boxes.sort((a, b) => at(b) - at(a))), filename: attr(carrier, own ? 'data-name' : 'data-filename') || 'document.md', editor: !!own});
}

const SIGNED_PAGE = '<!doctype html>\n<html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'"><meta name="viewport" content="width=device-width"><style>' +
	':root{color-scheme:light dark}body{max-width:44rem;margin:2rem auto;padding:0 1rem;font:1rem/1.6 system-ui,sans-serif;overflow-wrap:anywhere}img,svg{max-width:100%;height:auto}pre{white-space:pre-wrap}table{border-collapse:collapse}th,td{border:1px solid #8888;padding:.4rem .7rem;text-align:start}blockquote{margin-inline:0;padding-inline-start:1rem;border-inline-start:3px solid #8888}figure{margin:1.5em 0}</style></head><body>\n';

async function buildSignedHtml(origBytes, mergedBoxes, isoSignedAt, documentSha256) {
	if (!mergedBoxes.length) return origBytes.slice();
	const {text} = decodeUtf8WithBom(origBytes), stage = extractHtmlStage(text), anew = await signCarriedMarkdown(text, stage, mergedBoxes);
	if (anew) return encoder.encode(anew);
	const signed = new Map(mergedBoxes.map(box => [box.id, box])), before = new Map(stage.boxes.map(box => [box.id, box]));
	const written = new Set(), figure = id => {
		if (written.has(id)) return '';
		written.add(id);
		const mine = signed.get(id), box = mine || before.get(id);
		if (!box || !mine && stage.asked.has(id)) return '';
		const svg = buildSignatureSVG({id, label: box.label, width: box.viewW, height: box.viewH, signed: mine ? true : box.signed, date: mine ? box.date : box.signedAt || '', signer: box.signer, unconfirmed: !mine && box.unconfirmed, strokes: box.strokes, ...(box.existingPaths?.length && !box.strokes.length ? {paths: box.existingPaths} : {})});
		return `<figure data-rapier-signature="${escapeXml(id)}"${mine ? ` data-signed-at="${escapeXml(isoSignedAt)}"${documentSha256 ? ` data-document-sha256="${escapeXml(documentSha256)}"` : ''}` : ''} style="max-width:${box.widthPct || 60}%;${box.offsetPct ? `margin-left:${box.offsetPct}%;` : ''}">${svg}</figure>\n`;
	};
	const words = runs => (runs || []).map(run => [['code', run.code], ['s', run.strike], ['u', run.underline], ['em', run.italic], ['strong', run.bold]].reduce((html, [tag, on]) => on ? `<${tag}>${html}</${tag}>` : html, escapeXml(run.text).replace(/\n/g, '<br>'))).join('');
	const write = block => {
		if (block.type === 'signature-slot') return figure(block.boxId);
		if (block.type === 'image') return `<p><img src="${escapeXml(block.dataUrl)}" alt="${escapeXml(block.alt)}"${block.title ? ` title="${escapeXml(block.title)}"` : ''}${block.width ? ` width="${block.width}"` : ''}></p>\n`;
		if (block.type === 'pre') return `<pre dir="auto">\n${words(block.runs)}</pre>\n`;
		if (block.type === 'hr') return '<hr>\n';
		if (block.type === 'heading') return `<h${block.level} dir="auto">${words(block.runs)}</h${block.level}>\n`;
		if (block.type === 'list') { const tag = block.ordered ? 'ol' : 'ul'; return `<${tag}>\n${block.items.map((runs, at) => `<li dir="auto"${block.numbers ? ` value="${block.numbers[at]}"` : ''}${block.marks ? ` style="list-style-type:${escapeXml(block.marks[at])}"` : ''}>${words(runs)}</li>\n`).join('')}</${tag}>\n`; }
		if (block.type === 'table') return `<table>\n${block.rows.map(row => `<tr>${row.map(cell => { const tag = cell.header ? 'th' : 'td'; return `<${tag} dir="auto"${cell.colSpan ? ` colspan="${cell.colSpan}"` : ''}${cell.rowSpan ? ` rowspan="${cell.rowSpan}"` : ''}>${words(cell.runs)}${(cell.sigIds || []).map(figure).join('')}</${tag}>`; }).join('')}</tr>\n`).join('')}</table>\n`;
		const tag = block.type === 'blockquote' ? 'blockquote' : 'p';
		return `<${tag} dir="auto">${words(block.runs)}</${tag}>\n`;
	};
	const body = stage.blocks.map(write).join('');
	return encoder.encode(SIGNED_PAGE + body + [...signed.keys()].filter(id => !written.has(id)).map(figure).join('') + '</body></html>\n');
}

function findWordBodyInsertOffset(docXml) {
	const closeMatch = /<\/(?:[A-Za-z0-9_]+:)?body\s*>/i.exec(docXml);
	if (!closeMatch) return docXml.length;
	const closeIdx = closeMatch.index;
	const beforeClose = docXml.slice(0, closeIdx);
	const trailingSectEnd = /<\/(?:[A-Za-z0-9_]+:)?sectPr\s*>\s*$/i.exec(beforeClose);
	if (trailingSectEnd) {
		const sectCloseStart = trailingSectEnd.index;
		const openRe = /<(?:[A-Za-z0-9_]+:)?sectPr\b/gi;
		let lastOpen = -1, m;
		while ((m = openRe.exec(beforeClose)) !== null) {
			if (m.index < sectCloseStart) lastOpen = m.index;
		}
		if (lastOpen >= 0) {
			const preceding = beforeClose.slice(Math.max(0, lastOpen - 64), lastOpen);
			if (!/<(?:[A-Za-z0-9_]+:)?pPr\b[^>]*>\s*$/i.test(preceding)) {
				return lastOpen;
			}
		}
	}
	return closeIdx;
}

function ensureContentTypesDefaults(ctXml, pairs) {
	let out = ctXml;
	for (const [ext, contentType] of pairs) {
		const re = new RegExp(`<Default\\b[^>]*\\bExtension\\s*=\\s*["']${ext}["']`, 'i');
		if (!re.test(out)) {
			const closeIdx = out.lastIndexOf('</Types>');
			if (closeIdx >= 0) {
				out = out.slice(0, closeIdx) + `<Default Extension="${ext}" ContentType="${contentType}"/>` + out.slice(closeIdx);
			}
		}
	}
	return out;
}

async function buildSignedWord(origBytes, mergedBoxes, modifiedMs) {
	if (!mergedBoxes.length) return origBytes.slice();
	const archive = await openArchive(new Blob([origBytes]));
	try {
		const entries = [];
		const entryMap = new Map();
		for (const meta of archive.entries) {
			if (meta.directory) continue;
			const data = await archive.read(meta.name);
			const row = {name: meta.name, bytes: data};
			entries.push(row);
			entryMap.set(meta.name, row);
		}
		await archive.verify();

		let mainPath = 'word/document.xml';
		if (entryMap.has('_rels/.rels')) {
			const relTree = parseMarkupTree(looseDecoder.decode(entryMap.get('_rels/.rels').bytes), {xml: true});
			const docRel = findElements(relTree, el => el.local === 'relationship' && /\/officeDocument$/i.test(getAttrCI(el, 'Type') || ''))[0];
			if (docRel && getAttrCI(docRel, 'Target')) {
				mainPath = resolveZipRelativePath('', getAttrCI(docRel, 'Target'));
			}
		}
		const docRow = entryMap.get(mainPath);
		if (!docRow) throw new Error('Word archive is missing main document part');
		const docXml = utf8Decoder.decode(docRow.bytes);
		const prefixMatch = /<([A-Za-z0-9_]+):body\b/.exec(docXml);
		const wPfx = prefixMatch ? prefixMatch[1] + ':' : 'w:';

		let maxPrId = 100;
		for (const m of docXml.matchAll(/\bid="(\d+)"/g)) {
			const v = Number(m[1]);
			if (Number.isFinite(v) && v > maxPrId) maxPrId = v;
		}

		const docRelsPath = relsPathForPart(mainPath);
		let relsXml = entryMap.has(docRelsPath)
			? utf8Decoder.decode(entryMap.get(docRelsPath).bytes)
			: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
		const usedRids = new Set([...relsXml.matchAll(/\bId="([^"]+)"/g)].map(m => m[1]));
		let ridSeq = 1;
		const allocRid = tag => {
			while (usedRids.has(`rIdRapierSig${tag}${ridSeq}`)) ridSeq++;
			const id = `rIdRapierSig${tag}${ridSeq++}`;
			usedRids.add(id);
			return id;
		};

		const slash = mainPath.lastIndexOf('/');
		const mainDir = slash >= 0 ? mainPath.slice(0, slash + 1) : '';
		const newRels = [];
		const {places} = await extractWordStage(origBytes);
		const insertAt = findWordBodyInsertOffset(docXml);
		const writes = [];

		for (let i = 0; i < mergedBoxes.length; i++) {
			const box = mergedBoxes[i];
			let mediaNum = i + 1;
			while (entryMap.has(`${mainDir}media/rapier-signature-${mediaNum}.svg`) || entryMap.has(`${mainDir}media/rapier-signature-${mediaNum}.png`)) {
				mediaNum++;
			}
			const svgRelTarget = `media/rapier-signature-${mediaNum}.svg`;
			const pngRelTarget = `media/rapier-signature-${mediaNum}.png`;
			const svgFull = `${mainDir}${svgRelTarget}`;
			const pngFull = `${mainDir}${pngRelTarget}`;

			const svgText = buildSignatureSVG({
				id: box.id,
				label: box.label,
				width: box.viewW,
				height: box.viewH,
				signed: true,
				date: box.date,
				signer: box.signer,
				strokes: box.strokes,
			});
			const svgBytes = encoder.encode(svgText);
			const renderedPng = await renderSignaturePng({
				outWidth: box.viewW,
				outHeight: box.viewH,
				viewW: box.viewW,
				viewH: box.viewH,
				strokes: box.strokes,
			});

			const pngRow = {name: pngFull, bytes: renderedPng.pngBytes};
			const svgRow = {name: svgFull, bytes: svgBytes};
			entries.push(pngRow, svgRow);
			entryMap.set(pngFull, pngRow);
			entryMap.set(svgFull, svgRow);

			const pngRid = allocRid('Png');
			const svgRid = allocRid('Svg');
			newRels.push(
				`<Relationship Id="${pngRid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${pngRelTarget}"/>`,
				`<Relationship Id="${svgRid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${svgRelTarget}"/>`,
			);

			const maxContentEmu = 5943600;
			const targetFrac = Math.max(0.2, Math.min(1, (box.widthPct || 60) / 100));
			const place = places.get(box.id);
			const cx = place?.cx || (place?.room > 0 ? Math.min(place.room, box.viewW * 9525) : Math.max(914400, Math.round(Math.min(maxContentEmu * targetFrac, box.viewW * 9525))));
			const cy = Math.round(cx * (box.viewH / Math.max(1, box.viewW)));
			const prId = ++maxPrId;
			const descr = escapeXml(box.label || 'Signature');

			const drawing =
				`<${wPfx}drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
				`<wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>` +
				`<wp:docPr id="${prId}" name="Signature ${prId}" descr="${descr}"/>` +
				`<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
				`<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
				`<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
				`<pic:nvPicPr><pic:cNvPr id="${prId}" name="Signature ${prId}" descr="${descr}"/><pic:cNvPicPr/></pic:nvPicPr>` +
				`<pic:blipFill><a:blip r:embed="${pngRid}"><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}">` +
				`<asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="${svgRid}"/>` +
				`</a:ext></a:extLst></a:blip><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
				`<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
				`</pic:pic></a:graphicData></a:graphic></wp:inline></${wPfx}drawing>`;
			writes.push({start: place?.start ?? insertAt, end: place?.end ?? insertAt, text: place?.drawing ? drawing : `<${wPfx}p><${wPfx}r>${drawing}</${wPfx}r></${wPfx}p>`});
		}

		let signedXml = '', from = 0;
		for (const write of writes.sort((a, b) => a.start - b.start)) {
			signedXml += docXml.slice(from, write.start) + write.text;
			from = write.end;
		}
		docRow.bytes = encoder.encode(signedXml + docXml.slice(from));

		const relClose = relsXml.lastIndexOf('</Relationships>');
		relsXml = relsXml.slice(0, relClose) + newRels.join('') + relsXml.slice(relClose);
		if (entryMap.has(docRelsPath)) {
			entryMap.get(docRelsPath).bytes = encoder.encode(relsXml);
		} else {
			const relRow = {name: docRelsPath, bytes: encoder.encode(relsXml)};
			entries.push(relRow);
			entryMap.set(docRelsPath, relRow);
		}

		const ctRow = entryMap.get('[Content_Types].xml');
		if (ctRow) {
			const nextCt = ensureContentTypesDefaults(utf8Decoder.decode(ctRow.bytes), [
				['rels', 'application/vnd.openxmlformats-package.relationships+xml'],
				['png', 'image/png'],
				['svg', 'image/svg+xml'],
			]);
			ctRow.bytes = encoder.encode(nextCt);
		}

		return zipStored(entries.map(e => ({name: e.name, bytes: e.bytes, modified: modifiedMs})), {utf8Flag: false});
	} finally {
		archive.close();
	}
}

async function buildSignedTextPack(origBytes, mergedBoxes, modifiedMs) {
	if (!mergedBoxes.length) return origBytes.slice();
	const bundle = await openTextBundle(new Blob([origBytes]));
	let root = '', textMemberName = '';
	try {
		root = bundle.root;
		textMemberName = root + bundle.filename;
		await bundle.verify();
	} finally {
		bundle.close();
	}
	const archive = await openArchive(new Blob([origBytes]));
	try {
		const entries = [];
		const entryMap = new Map();
		for (const meta of archive.entries) {
			if (meta.directory) continue;
			const data = await archive.read(meta.name);
			const row = {name: meta.name, bytes: data};
			entries.push(row);
			entryMap.set(meta.name, row);
		}
		await archive.verify();
		const textRow = entryMap.get(textMemberName);
		if (!textRow) throw new Error('TextPack archive is missing text file');
		const {bom, text} = decodeUtf8WithBom(textRow.bytes);
		const signedMd = await applySignedBoxesToMarkdownText(text, mergedBoxes);
		textRow.bytes = encoder.encode((bom ? '\uFEFF' : '') + signedMd);

		for (let i = 0; i < mergedBoxes.length; i++) {
			const box = mergedBoxes[i];
			const safeId = String(box.id || ('sig-' + (i + 1))).replace(/[^A-Za-z0-9_-]/g, '');
			let assetName = `${root}assets/rapier-signature-${safeId}.svg`;
			let seq = 2;
			while (entryMap.has(assetName)) assetName = `${root}assets/rapier-signature-${safeId}-${seq++}.svg`;
			const svgBytes = encoder.encode(buildSignatureSVG({
				id: box.id,
				label: box.label,
				width: box.viewW,
				height: box.viewH,
				signed: true,
				date: box.date,
				signer: box.signer,
				strokes: box.strokes,
			}));
			const row = {name: assetName, bytes: svgBytes};
			entries.push(row);
			entryMap.set(assetName, row);
		}

		return zipStored(entries.map(e => ({name: e.name, bytes: e.bytes, modified: modifiedMs})));
	} finally {
		archive.close();
	}
}

async function buildSignedOra(origBytes, mergedBoxes, modifiedMs) {
	if (!mergedBoxes.length) return origBytes.slice();
	const archive = await openArchive(new Blob([origBytes]));
	try {
		const entries = [];
		const entryMap = new Map();
		for (const meta of archive.entries) {
			if (meta.directory) continue;
			const data = await archive.read(meta.name);
			const row = {name: meta.name, bytes: data};
			entries.push(row);
			entryMap.set(meta.name, row);
		}
		await archive.verify();
		const mimeRow = entryMap.get('mimetype');
		if (!mimeRow || utf8Decoder.decode(mimeRow.bytes) !== 'image/openraster') {
			throw new Error('Invalid OpenRaster file');
		}
		const mimeIdx = entries.indexOf(mimeRow);
		if (mimeIdx > 0) {
			entries.splice(mimeIdx, 1);
			entries.unshift(mimeRow);
		}

		let canvasW = 600, canvasH = 400;
		let mergedDecoded = null;
		if (entryMap.has('mergedimage.png')) {
			mergedDecoded = await decodePngRgba(entryMap.get('mergedimage.png').bytes);
			canvasW = mergedDecoded.width;
			canvasH = mergedDecoded.height;
		} else if (entryMap.has('stack.xml')) {
			const stTree = parseMarkupTree(looseDecoder.decode(entryMap.get('stack.xml').bytes), {xml: true});
			const imgEl = findElements(stTree, el => el.local === 'image')[0];
			if (imgEl) {
				canvasW = Number(getAttrCI(imgEl, 'w')) || canvasW;
				canvasH = Number(getAttrCI(imgEl, 'h')) || canvasH;
			}
		}

		const newStackLayers = [];
		const svgOverlayGroups = [];

		for (let i = 0; i < mergedBoxes.length; i++) {
			const box = mergedBoxes[i];
			const bw = Math.max(32, Math.min(canvasW, Math.round(Number(box.width) || Math.round(canvasW * 0.45))));
			const bh = Math.max(20, Math.min(canvasH, Math.round(Number(box.height) || Math.round(bw * (box.viewH / Math.max(1, box.viewW))))));
			const bx = Math.max(0, Math.min(canvasW - bw, Math.round(Number.isFinite(box.x) ? box.x : Math.round(canvasW * 0.12))));
			const by = Math.max(0, Math.min(canvasH - bh, Math.round(Number.isFinite(box.y) ? box.y : Math.round(canvasH * 0.72))));

			let layerNum = i + 1;
			while (entryMap.has(`data/rapier-signature-${layerNum}.png`) || entryMap.has(`data/rapier-signature-${layerNum}.svg`)) {
				layerNum++;
			}
			const pngName = `data/rapier-signature-${layerNum}.png`;
			const svgName = `data/rapier-signature-${layerNum}.svg`;

			const rendered = await renderSignaturePng({
				outWidth: bw,
				outHeight: bh,
				viewW: box.viewW,
				viewH: box.viewH,
				strokes: box.strokes,
			});
			const svgBytes = encoder.encode(buildSignatureSVG({
				id: box.id,
				label: box.label,
				width: bw,
				height: bh,
				signed: true,
				date: box.date,
				signer: box.signer,
				strokes: box.strokes.map(st => st.map(pt => [
					(pt[0] * bw) / Math.max(1, box.viewW),
					(pt[1] * bh) / Math.max(1, box.viewH),
					...(pt.length > 2 ? pt.slice(2) : []),
				])),
			}));

			const pngRow = {name: pngName, bytes: rendered.pngBytes};
			const svgRow = {name: svgName, bytes: svgBytes};
			entries.push(pngRow, svgRow);
			entryMap.set(pngName, pngRow);
			entryMap.set(svgName, svgRow);

			newStackLayers.push(
				`<layer name="${escapeXml(box.label || 'Signature')}" src="${pngName}" x="${bx}" y="${by}" opacity="1" visibility="visible" composite-op="svg:src-over"/>`,
			);

			if (mergedDecoded) {
				compositeRgbaOver(mergedDecoded.rgba, mergedDecoded.width, mergedDecoded.height, rendered.rgba, bw, bh, bx, by);
			}

			const sx = Math.round((bw / Math.max(1, box.viewW)) * 10000) / 10000;
			const sy = Math.round((bh / Math.max(1, box.viewH)) * 10000) / 10000;
			const paths = box.strokes.map(st => signingPenPath(st)).filter(Boolean);
			if (paths.length) {
				svgOverlayGroups.push(
					`<g data-rapier-signature="${escapeXml(box.id)}" transform="translate(${bx} ${by}) scale(${sx} ${sy})">` +
					paths.map(d => `<path d="${escapeXml(d)}" fill="#121212"/>`).join('') +
					`</g>`,
				);
			}
		}

		if (mergedDecoded && entryMap.has('mergedimage.png')) {
			entryMap.get('mergedimage.png').bytes = await encodePngRgba(mergedDecoded.width, mergedDecoded.height, mergedDecoded.rgba);
		}

		if (entryMap.has('stack.xml')) {
			const stackXml = utf8Decoder.decode(entryMap.get('stack.xml').bytes);
			const stackOpen = /<stack\b[^>]*>/i.exec(stackXml);
			if (stackOpen) {
				const at = stackOpen.index + stackOpen[0].length;
				entryMap.get('stack.xml').bytes = encoder.encode(stackXml.slice(0, at) + newStackLayers.join('') + stackXml.slice(at));
			}
		} else {
			const stackXml = `<?xml version="1.0" encoding="UTF-8"?>\n<image version="0.0.3" w="${canvasW}" h="${canvasH}"><stack>${newStackLayers.join('')}</stack></image>\n`;
			entries.push({name: 'stack.xml', bytes: encoder.encode(stackXml)});
		}

		if (entryMap.has('drawing.svg') && svgOverlayGroups.length) {
			const drawSvg = utf8Decoder.decode(entryMap.get('drawing.svg').bytes);
			const closeSvg = drawSvg.lastIndexOf('</svg>');
			if (closeSvg >= 0) {
				entryMap.get('drawing.svg').bytes = encoder.encode(drawSvg.slice(0, closeSvg) + svgOverlayGroups.join('') + drawSvg.slice(closeSvg));
			}
		}

		return zipStored(entries.map(e => ({name: e.name, bytes: e.bytes, modified: modifiedMs})));
	} finally {
		archive.close();
	}
}

function signedByLine(merged, isoSignedAt, documentSha256, language) {
	const signer = merged.find(box => box.signer)?.signer;
	return signer ? `\n${signedBy(signer, language)}, ${isoSignedAt}${documentSha256 ? ', SHA-256 ' + documentSha256 : ''}\n` : '';
}

export async function buildSignedDocument(facts = {}) {
	const signed = new Set((facts.sigBoxes || []).map(box => box?.id));
	return {...await sealDocument(facts), open: (facts.metaBoxes || []).filter(box => box?.id && !signed.has(box.id)).map(({strokes, existingPaths, ...box}) => box)};
}

async function sealDocument({
	kind,
	filename,
	originalBytes,
	metaBoxes = [],
	sigBoxes = [],
	signedAt = '',
	documentSha256 = '',
	signerName = '',
	signerLanguage = '',
} = {}) {
	const resolved = isSignatureKind(kind) ? kind : (classifySignatureFormat(filename) || 'pdf');
	const orig = originalBytes instanceof Uint8Array ? originalBytes : new Uint8Array(originalBytes || 0);
	const outName = signedFilenameFor(filename, resolved);
	const isoSignedAt = typeof signedAt === 'number'
		? new Date(signedAt).toISOString()
		: String(signedAt || '2026-12-18T00:00:00.000Z');
	const parsedMs = Date.parse(isoSignedAt);
	const modifiedMs = Number.isFinite(parsedMs) ? parsedMs : 946684800000;
	const isoDate = /^\d{4}-\d{2}-\d{2}/.test(isoSignedAt) ? isoSignedAt.slice(0, 10) : '';
	const held = resolved === 'pdf' ? [] : resolved === 'markdown' || resolved === 'text' ? findMarkdownSignatureBoxes(decodeUtf8WithBom(orig).text).map(entry => ({id: entry.id, strokes: entry.box.strokes}))
		: (await inspectSignatureDocument({kind: resolved, filename, bytes: orig})).boxes;
	const ink = strokes => JSON.stringify(normalizeSignatureStrokes(strokes));
	const merged = mergeSignedBoxes(metaBoxes, sigBoxes, isoDate, String(signerName || '').replace(/\s+/g, ' ').trim().slice(0, 120))
		.filter(box => !held.some(row => row.id === box.id && ink(row.strokes) === ink(box.strokes)));

	if (resolved === 'pdf') {
		const placements = merged.map(b => ({
			id: b.id,
			pageIndex: b.pageIndex,
			x: b.x,
			y: b.y,
			width: b.width,
			height: b.height,
			svgWidth: b.viewW,
			svgHeight: b.viewH,
			namePlaces: b.namePlaces,
			strokes: b.strokes,
		}));
		const bytes = await writeSignedPdf(orig, placements, {signedAt: isoSignedAt, documentSha256, signerName, signerLanguage});
		return {kind: resolved, filename: outName, bytes};
	}

	if (resolved === 'markdown') {
		const {bom, text} = decodeUtf8WithBom(orig);
		const signedMd = await applySignedBoxesToMarkdownText(text, merged);
		const bytes = encoder.encode((bom ? '\uFEFF' : '') + signedMd + signedByLine(merged, isoSignedAt, documentSha256, signerLanguage));
		return {kind: resolved, filename: outName, bytes};
	}

	if (resolved === 'text') {
		const bytes = concatBytes([buildSignedPlainText(orig, merged, isoSignedAt, documentSha256), encoder.encode(signedByLine(merged, isoSignedAt, documentSha256, signerLanguage))]);
		return {kind: resolved, filename: outName, bytes};
	}

	if (resolved === 'html') {
		const bytes = await buildSignedHtml(orig, merged, isoSignedAt, documentSha256);
		return {kind: resolved, filename: outName, bytes};
	}

	if (resolved === 'docx' || resolved === 'dotx') {
		const bytes = await buildSignedWord(orig, merged, modifiedMs);
		return {kind: resolved, filename: outName, bytes};
	}

	if (resolved === 'textpack') {
		const bytes = await buildSignedTextPack(orig, merged, modifiedMs);
		return {kind: resolved, filename: outName, bytes};
	}

	if (resolved === 'ora') {
		const bytes = await buildSignedOra(orig, merged, modifiedMs);
		return {kind: resolved, filename: outName, bytes};
	}

	void normalizeSignatureBox;
	throw new TypeError('Unsupported signature format: ' + resolved);
}
