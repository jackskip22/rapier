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
import {detectMarkdownSignatures, applyDetectedMarkdownBoxes} from './detect.mjs';
import {writeSignedPdf} from './pdf-writer.mjs';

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

function decodeHtmlEntities(value) {
	return String(value ?? '').replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|([A-Za-z][A-Za-z0-9]+));/g, (whole, dec, hex, named) => {
		if (dec) {
			const cp = Number(dec);
			return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : whole;
		}
		if (hex) {
			const cp = parseInt(hex, 16);
			return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : whole;
		}
		const map = {
			amp: '&',
			lt: '<',
			gt: '>',
			quot: '"',
			apos: "'",
			nbsp: '\u00a0',
			mdash: '\u2014',
			ndash: '\u2013',
			hellip: '\u2026',
			copy: '\u00a9',
			reg: '\u00ae',
			rsquo: '\u2019',
			lsquo: '\u2018',
			rdquo: '\u201d',
			ldquo: '\u201c',
		};
		return Object.hasOwn(map, named) ? map[named] : whole;
	});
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

const HTML_RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title']);

function parseTagAttributes(attrSource) {
	const attrs = new Map();
	const re = /([A-Za-z_:][A-Za-z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
	let m;
	while ((m = re.exec(attrSource)) !== null) {
		const rawVal = m[2] ?? m[3] ?? m[4] ?? '';
		attrs.set(m[1], decodeHtmlEntities(rawVal));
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
			const tail = decodeHtmlEntities(str.slice(pos));
			if (tail) stack[stack.length - 1].children.push({type: 'text', value: tail});
			break;
		}
		if (lt > pos) {
			const chunk = decodeHtmlEntities(str.slice(pos, lt));
			if (chunk) stack[stack.length - 1].children.push({type: 'text', value: chunk});
		}
		if (str.startsWith('<!--', lt)) {
			const endC = str.indexOf('-->', lt + 4);
			pos = endC < 0 ? str.length : endC + 3;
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
			const endPi = str.indexOf('?>', lt + 2);
			pos = endPi < 0 ? str.length : endPi + 2;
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
			} else if (ch === '"' || ch === "'") {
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
				if (cand === targetName || stack[s].local === closeName.split(':').pop().toLowerCase()) {
					stack[s].endOffset = pos;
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
			const closeRe = new RegExp('<\\/' + local + '\\s*>', 'ig');
			closeRe.lastIndex = pos;
			const closeMatch = closeRe.exec(str);
			const rawContent = closeMatch ? str.slice(pos, closeMatch.index) : str.slice(pos);
			if (rawContent) node.children.push({type: 'text', value: rawContent});
			pos = closeMatch ? closeMatch.index + closeMatch[0].length : str.length;
			node.endOffset = pos;
			continue;
		}
		const isVoid = selfClosing || (!xml && HTML_VOID_TAGS.has(local));
		if (!isVoid) stack.push(node);
	}
	return root;
}

function getAttrCI(node, name) {
	const target = name.toLowerCase();
	for (const [k, v] of node.attrs.entries()) {
		if (k.toLowerCase() === target || k.split(':').pop().toLowerCase() === target) return v;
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
	if (!m || /\p{L}[.!?,;]$/u.test(m[0].trim())) return null;
	return m[1].replace(/[*_`~]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Signature';
}

function safeStageImageUrl(url) {
	const s = String(url || '').trim();
	return /^data:image\/(?:png|jpeg|jpg|gif|webp|svg\+xml)(?:;charset=[^;,]+)?;base64,[A-Za-z0-9+/=\s]+$/i.test(s) ||
		/^data:image\/svg\+xml,[A-Za-z0-9%._~!'()*+,;=:@/?-]+$/i.test(s)
		? s
		: '';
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

function collectHtmlRuns(node, style = {}, runs = [], images = [], sigBoxes = [], rawHtml = '') {
	if (node.struck && !style.strike) style = {...style, strike: true};
	if (node.type === 'text') {
		const txt = style.pre ? node.value : node.value.replace(/\s+/g, ' ');
		if (txt) runs.push({...style, text: txt});
		return;
	}
	if (node.type !== 'element') return;
	const tag = node.local;
	if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'template' || tag === 'head') return;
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
					const b64 = src.includes(';base64,') ? src.split(';base64,')[1] : '';
					if (b64) {
						const bin = atob(b64.replace(/\s+/g, ''));
						const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
						const sig = readSignatureSVG(looseDecoder.decode(bytes));
						if (sig) {
							sigBoxes.push(sig);
							return;
						}
					}
				} catch (_) {}
			}
			images.push({dataUrl: src, alt: getAttrCI(node, 'alt') || ''});
		}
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
		...(tag === 'code' || tag === 'kbd' || tag === 'samp' ? {code: true} : {}),
	};
	const from = runs.length, apart = /^(?:p|div|li|ul|ol|dl|dt|dd|table|tr|blockquote|pre|h[1-6]|section|article|address|figure|figcaption|caption|legend|option)$/.test(tag) ? '\n' : /^t[dh]$/.test(tag) ? ' ' : '';
	if (apart && from && !/\s$/.test(runs.at(-1).text)) runs.push({text: apart});
	for (const c of node.children) collectHtmlRuns(c, nextStyle, runs, images, sigBoxes, rawHtml);
	if (apart && runs.length > from) runs.push({text: apart});
}

const HTML_BLOCK_CONTAINERS = new Set([
	'html', 'body', 'main', 'article', 'section', 'div', 'header', 'footer', 'aside', 'nav', 'form', 'fieldset', 'figure', 'figcaption',
]);

function extractHtmlStage(htmlText) {
	const tree = parseMarkupTree(htmlText, {xml: false});
	const carriedScript = findElements(tree, el => el.local === 'script' && getAttrCI(el, 'id') === 'rapier-document' && String(getAttrCI(el, 'type') || '').toLowerCase() === 'text/markdown')[0];
	if (carriedScript) {
		const mdText = textOfNode(carriedScript).replace(/^\uFEFF/, '');
		return extractMarkdownLikeBlocks(mdText, new Map());
	}
	markStruck(tree);
	const bodyEl = findElements(tree, el => el.local === 'body')[0] || tree;
	const blocks = [];
	const boxes = [];
	let autoSeq = 1;
	const addDetectedCue = label => {
		const id = 'sig-' + (autoSeq++);
		boxes.push({id, label, viewW: DEFAULT_SIGNATURE_WIDTH, viewH: DEFAULT_SIGNATURE_HEIGHT, widthPct: 60, offsetPct: 0, strokes: [], existingPaths: [], signedAt: null});
		blocks.push({type: 'signature-slot', boxId: id});
	};
	const addRecoveredBox = sig => {
		const id = sig.id || ('sig-' + (autoSeq++));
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
		});
		blocks.push({type: 'signature-slot', boxId: id});
	};

	const walkBlock = node => {
		if (node.type === 'text') {
			const trimmed = node.value.replace(/\s+/g, ' ').trim();
			if (trimmed) blocks.push({type: 'p', runs: [{text: trimmed, ...(node.struck ? {strike: true} : {})}]});
			return;
		}
		if (node.type !== 'element') return;
		const tag = node.local;
		if (tag === 'head' || tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'template') return;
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
		if (/^h[1-6]$/.test(tag)) {
			const runs = [], imgs = [], sigs = [];
			collectHtmlRuns(node, {}, runs, imgs, sigs, htmlText);
			if (runs.length) blocks.push({type: 'heading', level: Math.min(3, Number(tag[1])), runs});
			for (const s of sigs) addRecoveredBox(s);
			return;
		}
		if (tag === 'pre') {
			blocks.push({type: 'pre', text: textOfNode(node).replace(/^\r?\n/, '')});
			return;
		}
		if (tag === 'hr') {
			blocks.push({type: 'hr'});
			return;
		}
		if (tag === 'ul' || tag === 'ol') {
			const items = [];
			for (const child of node.children) {
				if (child.type === 'element' && child.local === 'li') {
					const runs = [], imgs = [], sigs = [];
					collectHtmlRuns(child, {}, runs, imgs, sigs, htmlText);
					items.push(runs);
				}
			}
			if (items.length) blocks.push({type: 'list', ordered: tag === 'ol', items});
			return;
		}
		if (tag === 'table') {
			const rows = [];
			for (const tr of findElements(node, el => el.local === 'tr')) {
				const cells = [];
				for (const c of tr.children) {
					if (c.type === 'element' && (c.local === 'th' || c.local === 'td')) {
						const runs = [], imgs = [], sigs = [];
						collectHtmlRuns(c, {}, runs, imgs, sigs, htmlText);
						const count = name => Math.min(100, parseInt(getAttrCI(c, name), 10) || 1);
						cells.push({header: c.local === 'th', runs, ...(count('colspan') > 1 ? {colSpan: count('colspan')} : {}), ...(count('rowspan') > 1 ? {rowSpan: count('rowspan')} : {}), sigIds: sigs.map(s => { addRecoveredBox(s); return boxes.at(-1).id; })});
					}
				}
				if (cells.length) rows.push(cells);
			}
			if (rows.length) blocks.push({type: 'table', rows});
			return;
		}
		if (tag === 'blockquote') {
			const runs = [], imgs = [], sigs = [];
			collectHtmlRuns(node, {}, runs, imgs, sigs, htmlText);
			if (runs.length) blocks.push({type: 'blockquote', runs});
			for (const s of sigs) addRecoveredBox(s);
			return;
		}
		if (tag === 'p') {
			const runs = [], imgs = [], sigs = [];
			collectHtmlRuns(node, {}, runs, imgs, sigs, htmlText);
			const plain = runs.map(r => r.text).join('').trim();
			if (plain) blocks.push({type: 'p', runs});
			for (const im of imgs) blocks.push({type: 'image', dataUrl: im.dataUrl, alt: im.alt});
			for (const s of sigs) addRecoveredBox(s);
			const cue = cueLabelFromLine(plain);
			if (cue && !sigs.length) addDetectedCue(cue);
			return;
		}
		if (tag === 'svg' || tag === 'img') {
			const runs = [], imgs = [], sigs = [];
			collectHtmlRuns(node, {}, runs, imgs, sigs, htmlText);
			for (const im of imgs) blocks.push({type: 'image', dataUrl: im.dataUrl, alt: im.alt});
			for (const s of sigs) addRecoveredBox(s);
			return;
		}
		if (HTML_BLOCK_CONTAINERS.has(tag) || node.children.some(c => c.type === 'element' && (HTML_BLOCK_CONTAINERS.has(c.local) || /^(?:p|h[1-6]|ul|ol|table|pre|blockquote|hr)$/.test(c.local)))) {
			for (const c of node.children) walkBlock(c);
			return;
		}
		const runs = [], imgs = [], sigs = [];
		collectHtmlRuns(node, {}, runs, imgs, sigs, htmlText);
		const plain = runs.map(r => r.text).join('').trim();
		if (plain) blocks.push({type: 'p', runs});
		for (const im of imgs) blocks.push({type: 'image', dataUrl: im.dataUrl, alt: im.alt});
		for (const s of sigs) addRecoveredBox(s);
	};

	for (const child of bodyEl.children) walkBlock(child);
	return {blocks, boxes};
}

function parseInlineMarkdownRuns(raw) {
	const text = String(raw || '');
	const runs = [];
	const re = /(\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`)/g;
	let cursor = 0, m;
	while ((m = re.exec(text)) !== null) {
		if (m.index > cursor) runs.push({text: text.slice(cursor, m.index)});
		if (m[2] !== undefined) runs.push({text: m[2], bold: true});
		else if (m[3] !== undefined) runs.push({text: m[3], italic: true});
		else if (m[4] !== undefined) runs.push({text: m[4], code: true});
		cursor = m.index + m[0].length;
	}
	if (cursor < text.length) runs.push({text: text.slice(cursor)});
	return runs;
}

function extractMarkdownLikeBlocks(markdown, assetUrlMap = new Map()) {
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
	const renderedIds = new Set();
	const blocks = [];
	const lines = String(markdown || '').split(/\r?\n/);
	let autoSeq = boxes.length + 1;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const trimmed = line.trim();
		if (!trimmed) continue;
		if (/^\[[^\]]+\]:\s*\S+/.test(trimmed)) continue;

		const blockMatch = /^<!--\s*rapier-block:([A-Za-z0-9_-]+)\s+rapier-signature\s*-->$/.exec(trimmed);
		if (blockMatch) {
			while (i + 1 < lines.length && !lines[i + 1].trim()) i++;
			if (i + 1 < lines.length && /^!\[/.test(lines[i + 1].trim())) i++;
			const box = byId.get(blockMatch[1]);
			if (box && !renderedIds.has(box.id)) {
				renderedIds.add(box.id);
				blocks.push({type: 'signature-slot', boxId: box.id});
			}
			continue;
		}
		const refImgMatch = /^!\[([^\]]*)\]\[([^\]]+)\](?:\s*<!--md-layout:v1[^>]*-->)?$/.exec(trimmed);
		if (refImgMatch) {
			const key = refImgMatch[2].trim().toUpperCase();
			const box = byAsset.get(key);
			if (box && !renderedIds.has(box.id)) {
				renderedIds.add(box.id);
				blocks.push({type: 'signature-slot', boxId: box.id});
				continue;
			}
			const url = resolveImage(refDefs.get(key) || '');
			if (url) blocks.push({type: 'image', dataUrl: url, alt: refImgMatch[1]});
			continue;
		}
		const inlineImgMatch = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)(?:\s*<!--md-layout:v1[^>]*-->)?$/.exec(trimmed);
		if (inlineImgMatch) {
			const url = resolveImage(inlineImgMatch[2]);
			if (url) blocks.push({type: 'image', dataUrl: url, alt: inlineImgMatch[1]});
			continue;
		}
		const fenceOpen = /^(`{3,}|~{3,})[ \t]*([^\r\n]*)/.exec(trimmed);
		if (fenceOpen) {
			const info = fenceOpen[2].trim();
			if (/^rapier-signature\b/.test(info)) {
				const idAttr = /\bid=([A-Za-z0-9_-]+)/.exec(info)?.[1] || '';
				for (i++; i < lines.length && !lines[i].trim().startsWith(fenceOpen[1]); i++);
				if (i + 1 < lines.length && /^<!--md-layout:v1/.test(lines[i + 1].trim())) i++;
				const box = byId.get(idAttr) || boxes.find(b => !renderedIds.has(b.id));
				if (box && !renderedIds.has(box.id)) {
					renderedIds.add(box.id);
					blocks.push({type: 'signature-slot', boxId: box.id});
				}
				continue;
			}
			const codeLines = [];
			for (i++; i < lines.length && !lines[i].trim().startsWith(fenceOpen[1]); i++) codeLines.push(lines[i]);
			blocks.push({type: 'pre', text: codeLines.join('\n')});
			continue;
		}
		const h = /^(#{1,6})\s+(.+)$/.exec(trimmed);
		if (h) {
			blocks.push({type: 'heading', level: Math.min(3, h[1].length), runs: parseInlineMarkdownRuns(h[2])});
			continue;
		}
		if (trimmed.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
			const splitCells = row => row.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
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
			for (; i < lines.length && /^\s*[-*+]\s+/.test(lines[i]); i++) {
				items.push(parseInlineMarkdownRuns(lines[i].replace(/^\s*[-*+]\s+/, '')));
			}
			i--;
			blocks.push({type: 'list', ordered: false, items});
			continue;
		}
		if (/^\d+[.)]\s+/.test(trimmed)) {
			const items = [];
			for (; i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i]); i++) {
				items.push(parseInlineMarkdownRuns(lines[i].replace(/^\s*\d+[.)]\s+/, '')));
			}
			i--;
			blocks.push({type: 'list', ordered: true, items});
			continue;
		}
		if (/^>\s?/.test(trimmed)) {
			blocks.push({type: 'blockquote', runs: parseInlineMarkdownRuns(trimmed.replace(/^>\s?/, ''))});
			continue;
		}
		if (/^<!--md-layout:v1/.test(trimmed)) continue;
		blocks.push({type: 'p', runs: parseInlineMarkdownRuns(trimmed)});
		const cue = !boxes.length ? cueLabelFromLine(trimmed) : null;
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

async function extractWordStage(bytes) {
	const archive = await openArchive(new Blob([bytes]));
	try {
		let mainPath = 'word/document.xml';
		if (archive.has('_rels/.rels')) {
			const relTree = parseMarkupTree(looseDecoder.decode(await archive.read('_rels/.rels')), {xml: true});
			const docRel = findElements(relTree, el => el.local === 'relationship' && /\/officeDocument$/i.test(getAttrCI(el, 'Type') || ''))[0];
			if (docRel && getAttrCI(docRel, 'Target')) {
				mainPath = resolveZipRelativePath('', getAttrCI(docRel, 'Target'));
			}
		}
		if (!archive.has(mainPath)) throw new Error('Word document is missing word/document.xml');
		const docXml = looseDecoder.decode(await archive.read(mainPath));
		const headingStyles = new Map();
		const stylesPath = resolveZipRelativePath(mainPath, 'styles.xml');
		if (archive.has(stylesPath)) {
			const stylesTree = parseMarkupTree(looseDecoder.decode(await archive.read(stylesPath)), {xml: true});
			for (const st of findElements(stylesTree, el => el.local === 'style')) {
				const styleId = getAttrCI(st, 'styleId') || '';
				const nameEl = findElements(st, el => el.local === 'name')[0];
				const styleName = (nameEl && getAttrCI(nameEl, 'val')) || styleId;
				const hm = /^heading\s*([1-6])$/i.exec(styleName) || /^heading([1-6])$/i.exec(styleId);
				if (hm) headingStyles.set(styleId, Math.min(3, Number(hm[1])));
				else if (/^title$/i.test(styleName) || /^title$/i.test(styleId)) headingStyles.set(styleId, 1);
				else if (/^subtitle$/i.test(styleName) || /^subtitle$/i.test(styleId)) headingStyles.set(styleId, 2);
			}
		}
		const relMap = new Map();
		const docRelsPath = relsPathForPart(mainPath);
		if (archive.has(docRelsPath)) {
			const relTree = parseMarkupTree(looseDecoder.decode(await archive.read(docRelsPath)), {xml: true});
			for (const r of findElements(relTree, el => el.local === 'relationship')) {
				const id = getAttrCI(r, 'Id');
				const target = getAttrCI(r, 'Target');
				const mode = getAttrCI(r, 'TargetMode');
				if (id && target && mode !== 'External') {
					relMap.set(id, resolveZipRelativePath(mainPath, target));
				}
			}
		}
		const docTree = parseMarkupTree(docXml, {xml: true});
		const bodyEl = findElements(docTree, el => el.local === 'body')[0] || docTree;
		const blocks = [];
		const boxes = [];
		const places = new Map();
		const cued = [];
		let waiting = null;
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
		let autoSeq = 1;
		let pendingList = null;
		const flushList = () => {
			if (pendingList && pendingList.length) {
				blocks.push({type: 'list', ordered: false, items: pendingList});
			}
			pendingList = null;
		};
		const readParagraph = async pEl => {
			const pPr = pEl.children.find(c => c.type === 'element' && c.local === 'ppr');
			const pStyleEl = pPr && findElements(pPr, el => el.local === 'pstyle')[0];
			const styleId = (pStyleEl && getAttrCI(pStyleEl, 'val')) || '';
			const headingLevel = headingStyles.get(styleId) || (/^heading([1-6])$/i.test(styleId) ? Math.min(3, Number(RegExp.$1)) : 0);
			const isList = Boolean(pPr && findElements(pPr, el => el.local === 'numpr').length);
			const runs = [];
			const images = [];
			const sigs = [];
			const visitRunOwner = async container => {
				for (const child of container.children || []) {
					if (child.type !== 'element') continue;
					if (child.local === 'hyperlink' || child.local === 'ins' || child.local === 'sdt' || child.local === 'sdtcontent' || child.local === 'smarttag') {
						await visitRunOwner(child);
						continue;
					}
					if (child.local !== 'r') continue;
					const rPr = child.children.find(c => c.type === 'element' && c.local === 'rpr');
					const flagOn = name => {
						if (!rPr) return false;
						const f = rPr.children.find(c => c.type === 'element' && c.local === name);
						if (!f) return false;
						const v = getAttrCI(f, 'val');
						return v === null || !['0', 'false', 'none', 'off'].includes(String(v).toLowerCase());
					};
					const style = {
						...(flagOn('b') ? {bold: true} : {}),
						...(flagOn('i') ? {italic: true} : {}),
						...(flagOn('u') ? {underline: true} : {}),
						...(flagOn('strike') || flagOn('dstrike') ? {strike: true} : {}),
					};
					for (const rc of child.children) {
						if (rc.type !== 'element') continue;
						if (rc.local === 't') {
							const t = textOfNode(rc);
							if (t) runs.push({...style, text: t});
						} else if (rc.local === 'tab') {
							runs.push({...style, text: '\t'});
						} else if (rc.local === 'br' || rc.local === 'cr') {
							runs.push({...style, text: '\n'});
						} else if (rc.local === 'drawing') {
							const svgBlip = findElements(rc, el => el.local === 'svgblip')[0];
							const blip = findElements(rc, el => el.local === 'blip')[0];
							const svgRid = svgBlip && getAttrCI(svgBlip, 'embed');
							const pngRid = blip && getAttrCI(blip, 'embed');
							const chosenPath = (svgRid && relMap.get(svgRid)) || (pngRid && relMap.get(pngRid)) || '';
							if (chosenPath && archive.has(chosenPath)) {
								const mBytes = await archive.read(chosenPath);
								const mType = mediaMimeFromPath(chosenPath);
								if (mType === 'image/svg+xml') {
									const sig = readSignatureSVG(looseDecoder.decode(mBytes));
									if (sig) {
										const extent = findElements(rc, el => el.local === 'extent')[0];
										sigs.push({...sig, place: {start: rc.startOffset, end: rc.endOffset, drawing: true, cx: Number(extent && getAttrCI(extent, 'cx')) || 0}});
										continue;
									}
								}
								if (mType) {
									const docPr = findElements(rc, el => el.local === 'docpr')[0];
									images.push({
										dataUrl: `data:${mType};base64,${toBase64(mBytes)}`,
										alt: (docPr && (getAttrCI(docPr, 'descr') || getAttrCI(docPr, 'name'))) || '',
									});
								}
							}
						}
					}
				}
			};
			await visitRunOwner(pEl);
			return {headingLevel, isList, runs, images, sigs};
		};

		for (const child of bodyEl.children) {
			if (child.type !== 'element') continue;
			if (child.local === 'p') {
				const p = await readParagraph(child);
				if (p.sigs.length) waiting = null;
				flushCue();
				if (p.isList && p.runs.length) {
					if (!pendingList) pendingList = [];
					pendingList.push(p.runs);
				} else {
					flushList();
					const plain = p.runs.map(r => r.text).join('').trim();
					if (plain) {
						if (p.headingLevel > 0) blocks.push({type: 'heading', level: p.headingLevel, runs: p.runs});
						else blocks.push({type: 'p', runs: p.runs});
					}
				}
				for (const im of p.images) {
					flushList();
					blocks.push({type: 'image', dataUrl: im.dataUrl, alt: im.alt});
				}
				for (const sig of p.sigs) {
					flushList();
					const id = sig.id || ('sig-' + (autoSeq++));
					if (!places.has(id)) places.set(id, sig.place);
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
					});
					blocks.push({type: 'signature-slot', boxId: id});
				}
				const cue = !p.sigs.length ? cueLabelFromLine(p.runs.map(r => r.text).join('').trim()) : null;
				if (cue) {
					flushList();
					waiting = {label: cue, place: {start: child.endOffset, end: child.endOffset}};
				}
			} else if (child.local === 'tbl') {
				flushCue();
				flushList();
				const rows = [], grid = [];
				const trEls = child.children.filter(c => c.type === 'element' && c.local === 'tr');
				for (let rIdx = 0; rIdx < trEls.length; rIdx++) {
					const tcEls = trEls[rIdx].children.filter(c => c.type === 'element' && c.local === 'tc');
					const cells = [], signable = [];
					for (const tc of tcEls) {
						const cellRuns = [];
						const sigIds = [];
						const paragraphs = [];
						for (const tcp of tc.children.filter(c => c.type === 'element' && c.local === 'p')) {
							const parsedP = await readParagraph(tcp);
							if (cellRuns.length && parsedP.runs.length) cellRuns.push({text: ' '});
							cellRuns.push(...parsedP.runs);
							paragraphs.push({text: parsedP.runs.map(r => r.text).join('').trim(), element: tcp, pictures: parsedP.images.length});
							for (const sig of parsedP.sigs) {
								const id = sig.id || ('sig-' + (autoSeq++));
								if (!places.has(id)) places.set(id, sig.place);
								boxes.push({
									id,
									label: sig.label || '',
									viewW: sig.width || DEFAULT_SIGNATURE_WIDTH,
									viewH: sig.height || DEFAULT_SIGNATURE_HEIGHT,
									widthPct: 100,
									offsetPct: 0,
									strokes: Array.isArray(sig.strokes) ? sig.strokes : [],
									existingPaths: Array.isArray(sig.paths) ? sig.paths : [],
									signedAt: sig.date || null,
								});
								sigIds.push(id);
							}
						}
						cells.push({header: rIdx === 0 && trEls.length > 1, runs: cellRuns, sigIds});
						const wide = findElements(tc, el => el.local === 'tcw')[0];
						const text = paragraphs.map(row => row.text).filter(Boolean).join(' ');
						signable.push({tc, sigIds, paragraphs, text, room: getAttrCI(wide || tc, 'type') === 'dxa' ? Number(getAttrCI(wide, 'w')) * 635 - 137160 : 0,
							empty: !sigIds.length && paragraphs.length > 0 && !paragraphs.some(row => row.pictures) && /^(?:X\s*)?_*$/.test(text)});
					}
					if (cells.length) { rows.push(cells); grid.push(signable); }
				}
				const signHere = (cell, label, after = null) => {
					const last = cell.paragraphs.at(-1).element, box = cueBox(label, 100);
					const place = after ? {start: after.endOffset, end: after.endOffset} : {start: last.startOffset, end: cell.text ? last.startOffset : last.endOffset};
					const at = cell.sigIds.push('') - 1;
					cell.empty = false;
					cued.push({box, place: {...place, room: cell.room}, name: id => { cell.sigIds[at] = id; }});
				};
				grid.forEach((cells, row) => cells.forEach((cell, col) => {
					if (cell.sigIds.length) return;
					const line = cell.paragraphs.find(({text}) => cueLabelFromLine(text)), label = line && cueLabelFromLine(line.text);
					if (!label) return;
					const beside = cells[col + 1], below = row === 0 ? grid.slice(1).map(cellsOf => cellsOf[col]) : [];
					if (/_{3,}/.test(line.text)) signHere(cell, label, line.element);
					else if (beside?.empty) signHere(beside, label);
					else if (below.some(found => found?.empty)) below.forEach((found, at) => {
						if (!found?.empty) return;
						const who = col ? grid[at + 1][0].text : '';
						signHere(found, who && who.length <= 40 && !cueLabelFromLine(who) ? who + ' \u2014 ' + label : label);
					});
					else if (/:$/.test(line.text) && !beside?.sigIds.length) signHere(cell, label, line.element);
				}));
				if (rows.length) blocks.push({type: 'table', rows});
			}
		}
		flushCue();
		flushList();
		const taken = new Set(boxes.map(box => box.id));
		let next = 1;
		for (const {box, place, name} of cued) {
			while (taken.has('sig-' + next)) next++;
			box.id = 'sig-' + next;
			taken.add(box.id);
			places.set(box.id, place);
			name(box.id);
		}
		await archive.verify();
		return {blocks, boxes, places};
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
	}));
	let display = String(rawText || '');
	for (const entry of [...found].sort((a, b) => b.start - a.start)) {
		display = display.slice(0, entry.start) + display.slice(entry.end);
	}
	display = display.replace(/\n{3,}$/, '\n');
	if (!boxes.length) {
		for (const line of display.split(/\r?\n/)) {
			const cue = cueLabelFromLine(line);
			if (cue) {
				boxes.push({
					id: 'sig-1',
					label: cue,
					viewW: DEFAULT_SIGNATURE_WIDTH,
					viewH: DEFAULT_SIGNATURE_HEIGHT,
					widthPct: 60,
					offsetPct: 0,
					strokes: [],
					existingPaths: [],
					signedAt: null,
				});
				break;
			}
		}
	}
	const blocks = [];
	if (display.length) blocks.push({type: 'pre', text: display});
	for (const b of boxes) blocks.push({type: 'signature-slot', boxId: b.id});
	return {blocks, boxes};
}

export async function stageMarkdown({blocks, boxes = []}) {
	const plain = text => text.replace(/_{3,}|[!-/;-@[-`{-~]/g, mark => mark[2] ? mark : '\\' + mark), coded = text => text.replace(/[!-/;-@[-`{-~]/g, mark => '&#' + mark.charCodeAt(0) + ';');
	const say = (runs, write) => (runs || []).map(run => run.strike ? run.text.replace(/[^\n]*\S[^\n]*/g, line => '~~' + write(line) + '~~') : write(run.text)).join('');
	const lines = (runs, lead = '') => say(runs, plain).trim().split(/\s*\n\s*/).map(line => lead + line).join('\n'), rest = new Map(boxes.map(box => [box.id, box]));
	const slot = id => {
		if (!rest.delete(id)) return '';
		const box = boxes.find(row => row.id === id);
		return formatSignatureFence({id, label: box.label, width: box.viewW, height: box.viewH, signed: false}) + '\n\n';
	};
	const write = block => {
		if (block.type === 'signature-slot') return slot(block.boxId);
		if (block.type === 'image') return '![picture][paper-picture]';
		if (block.type === 'hr') return '---';
		if (block.type === 'heading') return '#'.repeat(block.level) + ' ' + lines(block.runs).replace(/\n/g, ' ');
		if (block.type === 'pre') {
			const text = block.runs ? say(block.runs, words => words) : block.text, fence = '`'.repeat(Math.max(3, ...(text.match(/`+/g) || []).map(ticks => ticks.length + 1)));
			return fence + '\n' + text + '\n' + fence;
		}
		if (block.type === 'list') return block.items.map((runs, at) => (block.ordered ? at + 1 + '. ' : '- ') + lines(runs)).join('\n');
		if (block.type === 'table') return '<table>\n' + block.rows.map(row => '<tr>' + row.map(cell => {
			const tag = cell.header ? 'th' : 'td';
			return `<${tag}${cell.colSpan ? ` colspan="${cell.colSpan}"` : ''}${cell.rowSpan ? ` rowspan="${cell.rowSpan}"` : ''}>${say(cell.runs, coded).trim().replace(/\s*\n\s*/g, '<br>')}</${tag}>`;
		}).join('') + '</tr>\n').join('') + '</table>\n\n' + block.rows.flat().flatMap(cell => cell.sigIds || []).map(slot).join('');
		return lines(block.runs, block.type === 'blockquote' ? '> ' : '');
	};
	let text = blocks.map(write).join('\n\n') + '\n\n' + [...rest.keys()].map(slot).join('');
	for (const box of boxes) if (box.strokes.length || box.existingPaths.length)
		text = (await updateMarkdownSignatureBox(text, box.id, {signed: true, date: box.signedAt || '', signer: box.signer || '', strokes: box.strokes, paths: box.existingPaths})).source;
	return text;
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
		return {stage: 'document', kind: resolved, filename, bytes: u8, blocks: parsed.blocks, boxes: parsed.boxes};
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
				strokes: box.strokes,
				layout: layoutObj,
			});
			if (updated) {
				md = updated.source;
				continue;
			}
		}
		const detected = detectMarkdownSignatures(md);
		const hit = detected.find(d => d.id === box.id) || (detected.length === 1 && mergedBoxes.length === 1 ? detected[0] : null);
		if (hit) {
			md = await applyDetectedMarkdownBoxes(md, [{
				...hit,
				id: box.id,
				label: box.label || hit.label,
				width: box.viewW,
				height: box.viewH,
				signed: true,
				date: box.date,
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

function findLastAsciiTagOffset(bytes, lowerTag) {
	const needle = encoder.encode(lowerTag);
	const m = needle.byteLength;
	for (let i = bytes.byteLength - m; i >= 0; i--) {
		let ok = true;
		for (let j = 0; j < m; j++) {
			const c = bytes[i + j];
			const lc = c >= 0x41 && c <= 0x5a ? c + 32 : c;
			if (lc !== needle[j]) {
				ok = false;
				break;
			}
		}
		if (ok) return i;
	}
	return -1;
}

function buildSignedHtml(origBytes, mergedBoxes, isoSignedAt, documentSha256) {
	if (!mergedBoxes.length) return origBytes.slice();
	const figures = mergedBoxes.map(box => {
		const svg = buildSignatureSVG({
			id: box.id,
			label: box.label,
			width: box.viewW,
			height: box.viewH,
			signed: true,
			date: box.date,
			signer: box.signer,
			strokes: box.strokes,
		});
		const style = `margin:1.5em 0;max-width:${box.widthPct || 60}%;${box.offsetPct ? `margin-left:${box.offsetPct}%;` : ''}`;
		return `<figure data-rapier-signature="${escapeXml(box.id)}" data-signed-at="${escapeXml(isoSignedAt)}"${documentSha256 ? ` data-document-sha256="${escapeXml(documentSha256)}"` : ''} style="${style}">${svg}</figure>`;
	}).join('\n');
	let insertAt = findLastAsciiTagOffset(origBytes, '</body>');
	if (insertAt < 0) insertAt = findLastAsciiTagOffset(origBytes, '</html>');
	if (insertAt < 0) insertAt = origBytes.byteLength;
	const lead = insertAt > 0 && origBytes[insertAt - 1] !== 0x0a ? '\n' : '';
	const injected = encoder.encode(lead + figures + '\n');
	return concatBytes([origBytes.subarray(0, insertAt), injected, origBytes.subarray(insertAt)]);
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

function signedByLine(merged, isoSignedAt, documentSha256) {
	const signer = merged.find(box => box.signer)?.signer;
	return signer ? `\nSigned by ${signer}, ${isoSignedAt}${documentSha256 ? ', SHA-256 ' + documentSha256 : ''}\n` : '';
}

export async function buildSignedDocument({
	kind,
	filename,
	originalBytes,
	metaBoxes = [],
	sigBoxes = [],
	signedAt = '',
	documentSha256 = '',
	signerName = '',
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
		const bytes = await writeSignedPdf(orig, placements, {signedAt: isoSignedAt, documentSha256, signerName});
		return {kind: resolved, filename: outName, bytes};
	}

	if (resolved === 'markdown') {
		const {bom, text} = decodeUtf8WithBom(orig);
		const signedMd = await applySignedBoxesToMarkdownText(text, merged);
		const bytes = encoder.encode((bom ? '\uFEFF' : '') + signedMd + signedByLine(merged, isoSignedAt, documentSha256));
		return {kind: resolved, filename: outName, bytes};
	}

	if (resolved === 'text') {
		const bytes = concatBytes([buildSignedPlainText(orig, merged, isoSignedAt, documentSha256), encoder.encode(signedByLine(merged, isoSignedAt, documentSha256))]);
		return {kind: resolved, filename: outName, bytes};
	}

	if (resolved === 'html') {
		const bytes = buildSignedHtml(orig, merged, isoSignedAt, documentSha256);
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
