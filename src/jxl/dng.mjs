// SPDX-License-Identifier: AGPL-3.0-only
// (RapierEmbeddedImages.codec), so the still tab, Explorer's menu and Archive all make the same file. Ported from the iOS app's engine
import {blankXmpLocation, jpegWithoutLocation} from './meta.mjs';

const TAG = {
	NewSubfileType: 254, ImageWidth: 256, ImageLength: 257, BitsPerSample: 258, Compression: 259, Photometric: 262, FillOrder: 266,
	StripOffsets: 273, SamplesPerPixel: 277, RowsPerStrip: 278, StripByteCounts: 279, PlanarConfiguration: 284, Predictor: 317,
	TileWidth: 322, TileLength: 323, TileOffsets: 324, TileByteCounts: 325, SubIFDs: 330, SampleFormat: 339,
	JPEGInterchangeFormat: 513, JPEGInterchangeFormatLength: 514, CFARepeatPatternDim: 33421, ExifIFD: 34665, GPSIFD: 34853,
	InteropIFD: 40965, DNGVersion: 50706, DNGBackwardVersion: 50707, RawImageDigest: 50972, RowInterleaveFactor: 50975,
	NewRawImageDigest: 51111, ColumnInterleaveFactor: 52547, JXLDistance: 52553, JXLEffort: 52554};
const JXL = 52546, CFA = 32803, LINEAR_RAW = 34892;
const UNIT = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4};
const TILE = 1024;

const refused = (message, code = 'JXL_INPUT') => Object.assign(new Error(message), {code, shown: true});


export function isDng(bytes) {
	try { return !!tiffOf(bytes).ifd0.tag(TAG.DNGVersion); } catch (_) { return false; }
}

function tiffOf(bytes) {
	const le = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 42 && bytes[3] === 0;
	if (!le && !(bytes[0] === 0x4D && bytes[1] === 0x4D && bytes[2] === 0 && bytes[3] === 42)) throw refused('This is not a TIFF or DNG file.');
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), seen = new Set();
	const u16 = at => view.getUint16(at, le), u32 = at => view.getUint32(at, le);
	const values = rec => {
		const out = [], dv = new DataView(rec.bytes.buffer, rec.bytes.byteOffset, rec.bytes.byteLength);
		for (let i = 0; i < rec.count; i++) out.push(rec.type === 3 || rec.type === 8 ? dv.getUint16(i * 2, le) : rec.type === 4 || rec.type === 9 || rec.type === 13 ? dv.getUint32(i * 4, le) : rec.bytes[i]);
		return out;
	};
	const chain = (start, nested) => {
		const out = [];
		for (let at = start; at;) {
			if (seen.has(at) || at + 2 > bytes.length) throw refused('This DNG is damaged: a directory points outside the file.');
			seen.add(at);
			const count = u16(at), end = at + 2 + count * 12;
			if (end + 4 > bytes.length) throw refused('This DNG is damaged: a directory is cut short.');
			const node = {tags: [], subs: [], exif: null, gps: null, interop: null, chunks: null, tiled: false, jpeg: null};
			for (let i = 0; i < count; i++) {
				const e = at + 2 + i * 12, type = u16(e + 2), n = u32(e + 4), length = n * (UNIT[type] || 0);
				if (!UNIT[type]) throw refused('This DNG has a tag of a kind TIFF does not define.');
				const from = length <= 4 ? e + 8 : u32(e + 8);
				if (from + length > bytes.length) throw refused('This DNG is damaged: a tag points outside the file.');
				node.tags.push({code: u16(e), type, count: n, bytes: bytes.slice(from, from + length)});
			}
			node.tag = code => node.tags.find(t => t.code === code) || null;
			node.get = (code, fallback) => { const t = node.tag(code); return t ? values(t)[0] : fallback; };
			node.all = code => { const t = node.tag(code); return t ? values(t) : []; };
			node.set = rec => { node.tags = node.tags.filter(t => t.code !== rec.code).concat(rec).sort((a, b) => a.code - b.code); };
			node.drop = code => { node.tags = node.tags.filter(t => t.code !== code); };
			const tiled = node.tag(TAG.TileOffsets) ? 1 : node.tag(TAG.StripOffsets) ? 0 : -1;
			if (tiled >= 0) {
				const offsets = node.all(tiled ? TAG.TileOffsets : TAG.StripOffsets), counts = node.all(tiled ? TAG.TileByteCounts : TAG.StripByteCounts);
				if (counts.length !== offsets.length || offsets.some((o, k) => o + counts[k] > bytes.length)) throw refused('This DNG is damaged: its image data is cut short.');
				node.chunks = offsets.map((o, k) => bytes.subarray(o, o + counts[k]));
				node.tiled = !!tiled;
			}
			const jpegAt = node.get(TAG.JPEGInterchangeFormat, 0), jpegLength = node.get(TAG.JPEGInterchangeFormatLength, 0);
			if (jpegAt && jpegLength && jpegAt + jpegLength <= bytes.length) node.jpeg = bytes.subarray(jpegAt, jpegAt + jpegLength);
			if (nested) {
				node.subs = node.all(TAG.SubIFDs).filter(Boolean).map(o => chain(o, true));
				const exif = node.get(TAG.ExifIFD, 0), gps = node.get(TAG.GPSIFD, 0);
				if (exif) {
					node.exif = chain(exif, false)[0] || null;
					const interop = node.exif?.get(TAG.InteropIFD, 0);
					if (interop) node.exif.interop = chain(interop, false)[0] || null;
				}
				if (gps) node.gps = chain(gps, false)[0] || null;
			}
			out.push(node);
			at = u32(end);
		}
		return out;
	};
	const top = chain(u32(4), true);
	if (!top.length) throw refused('This DNG has no image directory.');
	return {le, top, ifd0: top[0]};
}

function rawDirectory(tiff) {
	const all = tiff.top.flatMap(node => [node, ...node.subs.flat()]);
	const raw = all.find(n => n.get(TAG.NewSubfileType, 0) === 0 && n.chunks && [CFA, LINEAR_RAW, 1, 2].includes(n.get(TAG.Photometric, -1)));
	if (!raw) throw refused('This DNG has no raw image.');
	return raw;
}

function layoutOf(node, made) {
	const width = node.get(TAG.ImageWidth), height = node.get(TAG.ImageLength), planes = node.get(TAG.SamplesPerPixel, 1);
	const bits = node.get(TAG.BitsPerSample, 1), compression = node.get(TAG.Compression, 1);
	if (node.get(TAG.SampleFormat, 1) !== 1) throw refused('This DNG holds floating-point raw data, which the converter does not take yet.', 'JXL_UNSUPPORTED');
	if (compression === JXL && !made) throw refused('This DNG already has JPEG XL inside.', 'JXL_ALREADY');
	if (![1, 7, 8, 32946, ...made ? [JXL] : []].includes(compression)) throw refused('This DNG’s raw data is compressed in a way the converter cannot read.', 'JXL_UNSUPPORTED');
	if (planes !== 1 && planes !== 3 || bits < 8 || bits > 16) throw refused('This DNG’s raw data has a layout the converter cannot read.', 'JXL_UNSUPPORTED');
	if (node.get(TAG.PlanarConfiguration, 1) !== 1 || node.get(TAG.FillOrder, 1) !== 1 || !made && (node.get(TAG.RowInterleaveFactor, 1) !== 1 || node.get(TAG.ColumnInterleaveFactor, 1) !== 1))
		throw refused('This DNG’s raw data has a layout the converter cannot read.', 'JXL_UNSUPPORTED');
	const tileWidth = node.tiled ? node.get(TAG.TileWidth) : width;
	const tileHeight = node.tiled ? node.get(TAG.TileLength) : Math.min(height, node.get(TAG.RowsPerStrip, height) || height);
	const across = Math.ceil(width / tileWidth), down = Math.ceil(height / tileHeight);
	if (node.chunks.length !== across * down) throw refused('This DNG is damaged: its raw image is missing tiles.');
	return {width, height, planes, bits, compression, predictor: node.get(TAG.Predictor, 1), tileWidth, tileHeight, across, down};
}


async function readRaw(node, le, codec, signal, made = false) {
	const L = layoutOf(node, made);
	const Array_ = L.bits === 8 ? Uint8Array : Uint16Array, row = L.width * L.planes;
	const data = new Array_(row * L.height);
	for (let ty = 0; ty < L.down; ty++) for (let tx = 0; tx < L.across; tx++) {
		signal?.throwIfAborted();
		const chunk = node.chunks[ty * L.across + tx];
		const w = L.tileWidth, h = node.tiled ? L.tileHeight : Math.min(L.tileHeight, L.height - ty * L.tileHeight), count = w * h * L.planes;
		let samples;
		if (L.compression === JXL) samples = await jxlTile(chunk, w, h, L, codec, signal);
		else if (L.compression === 7) samples = losslessJpeg(chunk, count);
		else if (L.compression === 1) samples = unpacked(chunk, count, L.bits, le);
		else samples = predicted(unpacked(await inflated(chunk), count, L.bits, le), w, h, L);
		const x0 = tx * L.tileWidth, y0 = ty * L.tileHeight, cw = Math.min(w, L.width - x0), ch = Math.min(h, L.height - y0);
		for (let r = 0; r < ch; r++) data.set(samples.subarray(r * w * L.planes, (r * w + cw) * L.planes), (y0 + r) * row + x0 * L.planes);
	}
	const rows = node.get(TAG.RowInterleaveFactor, 1), cols = node.get(TAG.ColumnInterleaveFactor, 1);
	return {data: rows > 1 || cols > 1 ? interleaved(data, L.width, L.height, L.planes, rows, cols, false) : data, width: L.width, height: L.height, planes: L.planes, bits: L.bits};
}

function unpacked(chunk, count, bits, le) {
	if (bits === 8) { if (chunk.length < count) throw refused('This DNG is damaged: its raw data is cut short.'); return chunk.slice(0, count); }
	const out = new Uint16Array(count);
	if (bits === 16) {
		if (chunk.length < count * 2) throw refused('This DNG is damaged: its raw data is cut short.');
		const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
		for (let i = 0; i < count; i++) out[i] = view.getUint16(i * 2, le);
		return out;
	}
	if (chunk.length * 8 < count * bits) throw refused('This DNG is damaged: its raw data is cut short.');
	for (let i = 0, buffer = 0, held = 0, at = 0; i < count; i++) {
		while (held < bits) { buffer = (buffer << 8 | chunk[at++]) >>> 0; held += 8; }
		held -= bits;
		out[i] = buffer >>> held & (1 << bits) - 1;
		buffer &= (1 << held) - 1;
	}
	return out;
}

async function inflated(chunk) {
	const stream = new Blob([chunk]).stream().pipeThrough(new DecompressionStream('deflate'));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

function predicted(samples, w, h, L) {
	if (L.predictor === 1) return samples;
	const across = {2: 1, 34892: 2, 34893: 4}[L.predictor];
	if (!across) throw refused('This DNG uses a predictor the converter cannot read.', 'JXL_UNSUPPORTED');
	const step = L.planes * across, row = w * L.planes, mask = L.bits === 8 ? 0xFF : 0xFFFF;
	for (let y = 0; y < h; y++) for (let i = y * row + step, end = (y + 1) * row; i < end; i++) samples[i] = samples[i] + samples[i - step] & mask;
	return samples;
}

function losslessJpeg(bytes, count) {
	const damaged = () => refused('This DNG is damaged: its raw data cannot be read.');
	if (bytes[0] !== 0xFF || bytes[1] !== 0xD8) throw damaged();
	const tables = [], selectors = [];
	let at = 2, precision = 0, width = 0, height = 0, components = 0, predictor = 1, transform = 0, restart = 0;
	for (;;) {
		while (at < bytes.length && bytes[at] !== 0xFF) at++;
		while (at < bytes.length && bytes[at] === 0xFF) at++;
		if (at >= bytes.length) throw damaged();
		const marker = bytes[at++];
		if (marker === 0xD8 || marker >= 0xD0 && marker <= 0xD7 || marker === 0x01) continue;
		const length = bytes[at] << 8 | bytes[at + 1], end = at + length;
		if (length < 2 || end > bytes.length) throw damaged();
		let p = at + 2;
		if (marker === 0xC4) while (p < end) {
			const id = bytes[p++] & 15, counts = bytes.subarray(p, p + 16);
			p += 16;
			let total = 0;
			for (const n of counts) total += n;
			tables[id] = huffman(counts, bytes.subarray(p, p + total));
			p += total;
		}
		else if (marker === 0xC3) { precision = bytes[p]; height = bytes[p + 1] << 8 | bytes[p + 2]; width = bytes[p + 3] << 8 | bytes[p + 4]; components = bytes[p + 5]; }
		else if (marker === 0xDD) restart = bytes[p] << 8 | bytes[p + 1];
		else if (marker === 0xDA) {
			const n = bytes[p++];
			for (let i = 0; i < n; i++, p += 2) selectors.push(bytes[p + 1] >> 4);
			predictor = bytes[p]; transform = bytes[p + 2] & 15;
			at = end;
			break;
		}
		else if (marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) throw refused('This DNG’s raw data is compressed in a way the converter cannot read.', 'JXL_UNSUPPORTED');
		at = end;
	}
	if (!components || width * height * components !== count || selectors.length !== components || selectors.some(s => !tables[s])) throw damaged();
	const out = new Uint16Array(count), row = width * components, mask = (1 << precision) - 1;
	let buffer = 0, held = 0, ended = false;
	const fill = () => {
		while (held <= 24) {
			let byte = 0;
			if (!ended && at < bytes.length) {
				byte = bytes[at++];
				if (byte === 0xFF) {
					while (bytes[at] === 0xFF) at++;
					if (bytes[at] === 0) at++; else { ended = true; at--; byte = 0; }
				}
			}
			buffer = (buffer << 8 | byte) >>> 0; held += 8;
		}
	};
	const bitsOf = n => { if (!n) return 0; fill(); held -= n; return buffer >>> held & (1 << n) - 1; };
	const symbol = table => {
		fill();
		for (let length = 1; length <= 16; length++) {
			const code = buffer >>> held - length & (1 << length) - 1;
			if (code <= table.max[length]) { held -= length; return table.symbols[table.first[length] + code - table.min[length]]; }
		}
		throw damaged();
	};
	let sinceRestart = 0, firstRow = 0;
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			if (restart && sinceRestart === restart) {
				buffer = held = 0; ended = false;
				while (at + 1 < bytes.length && !(bytes[at] === 0xFF && bytes[at + 1] >= 0xD0 && bytes[at + 1] <= 0xD7)) at++;
				at += 2;
				sinceRestart = 0; firstRow = y;
			}
			const o = y * row + x * components;
			for (let c = 0; c < components; c++) {
				const s = symbol(tables[selectors[c]]);
				let diff = s === 16 ? 32768 : bitsOf(s);
				if (s && s < 16 && diff < 1 << s - 1) diff -= (1 << s) - 1;
				let guess;
				if (y === firstRow && x === 0) guess = 1 << precision - transform - 1;
				else if (y === firstRow) guess = out[o - components + c] >> transform;
				else if (x === 0) guess = out[o - row + c] >> transform;
				else {
					const a = out[o - components + c] >> transform, b = out[o - row + c] >> transform, d = out[o - row - components + c] >> transform;
					guess = [a, a, b, d, a + b - d, a + (b - d >> 1), b + (a - d >> 1), a + b >> 1][predictor] ?? a;
				}
				out[o + c] = (guess + diff & 0xFFFF) << transform & mask;
			}
			sinceRestart++;
		}
	}
	return out;
}

function huffman(counts, symbols) {
	const min = new Int32Array(17), max = new Int32Array(17).fill(-1), first = new Int32Array(17);
	for (let length = 1, code = 0, k = 0; length <= 16; length++, code <<= 1) {
		first[length] = k; min[length] = code;
		code += counts[length - 1]; k += counts[length - 1];
		max[length] = counts[length - 1] ? code - 1 : -1;
	}
	return {min, max, first, symbols};
}

function interleaved(data, width, height, planes, rows, cols, encode) {
	const out = new data.constructor(data.length);
	const place = (n, f) => { const k = new Int32Array(n); for (let i = 0; i < n; i++) { const field = i % f; k[i] = field * Math.floor(n / f) + Math.min(field, n % f) + Math.floor(i / f); } return k; };
	const R = place(height, rows), C = place(width, cols);
	for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
		const from = (y * width + x) * planes, to = (R[y] * width + C[x]) * planes;
		for (let p = 0; p < planes; p++) encode ? out[to + p] = data[from + p] : out[from + p] = data[to + p];
	}
	return out;
}


async function encodeTile(samples, w, h, planes, bits, effort, codec, work) {
	const n = w * h, data = new (bits === 8 ? Uint8Array : Uint16Array)(n * 4), opaque = bits === 8 ? 0xFF : 0xFFFF;
	for (let i = 0; i < n; i++) {
		const s = i * planes, d = i * 4;
		data[d] = samples[s]; data[d + 1] = samples[s + (planes === 3 ? 1 : 0)]; data[d + 2] = samples[s + (planes === 3 ? 2 : 0)]; data[d + 3] = opaque;
	}
	const colors = planes === 1 ? {colorEncoding: {space: 'gray', whitePoint: 'd65', transferFunction: 'linear'}} : {colorSpace: 'srgb', transferFunction: 'linear'};
	const made = await codec('encode', {data, width: w, height: h, ...bits > 8 && {bitDepth: 16}, ...colors}, {fidelity: 'exact', effort}, work);
	return bare(made);
}

async function jxlTile(chunk, w, h, L, codec, signal) {
	const decoded = await codec('decode', chunk, {format: L.bits === 8 ? 'uint8' : 'uint16', colorSpace: 'original', applyOrientation: false}, {signal});
	if (decoded.width !== w || decoded.height !== h) throw refused('This DNG is damaged: a JPEG XL tile has the wrong size.');
	const n = w * h, stride = decoded.data.length / n, out = new (L.bits === 8 ? Uint8Array : Uint16Array)(n * L.planes);
	for (let i = 0; i < n; i++) for (let p = 0; p < L.planes; p++) out[i * L.planes + p] = decoded.data[i * stride + p];
	return out;
}

function bare(file) {
	if (file[0] === 0xFF && file[1] === 0x0A) return file;
	const parts = [];
	for (let at = 0; at + 8 <= file.length;) {
		let size = (file[at] << 24 | file[at + 1] << 16 | file[at + 2] << 8 | file[at + 3]) >>> 0, head = 8;
		const type = String.fromCharCode(...file.subarray(at + 4, at + 8));
		if (size === 1) { size = Number(new DataView(file.buffer, file.byteOffset + at + 8, 8).getBigUint64(0)); head = 16; }
		if (size === 0) size = file.length - at;
		if (type === 'jxlc') parts.push(file.subarray(at + head, at + size));
		if (type === 'jxlp') parts.push(file.subarray(at + head + 4, at + size));
		at += size;
	}
	if (!parts.length) throw Object.assign(new Error('The encoder made no JPEG XL codestream'), {code: 'JXL_TARGET'});
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let at = 0;
	for (const part of parts) { out.set(part, at); at += part.length; }
	return out;
}


function newRawDigest({data, width, height, planes, bits}) {
	const cw = Math.min(256, width), chh = Math.min(256, height), size = bits === 8 ? 1 : 2, cells = [];
	for (let r0 = 0; r0 < height; r0 += chh) for (let c0 = 0; c0 < width; c0 += cw) {
		const w = Math.min(cw, width - c0), h = Math.min(chh, height - r0), buffer = new Uint8Array(w * h * planes * size);
		let at = 0;
		for (let p = 0; p < planes; p++) for (let y = r0; y < r0 + h; y++) for (let x = c0; x < c0 + w; x++) {
			const v = data[(y * width + x) * planes + p];
			buffer[at++] = v & 0xFF;
			if (size === 2) buffer[at++] = v >> 8;
		}
		cells.push(md5(buffer));
	}
	const all = new Uint8Array(cells.length * 16);
	cells.forEach((cell, i) => all.set(cell, i * 16));
	return md5(all);
}
function rawDigest({data}) {
	const words = new Uint8Array(data.length * 2);
	for (let i = 0; i < data.length; i++) { words[i * 2] = data[i] & 0xFF; words[i * 2 + 1] = data[i] >> 8; }
	return md5(words);
}

const SHIFT = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
	4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
const SINE = Uint32Array.from({length: 64}, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32));
export function md5(bytes) {
	const length = bytes.length, padded = new Uint8Array((length + 72 >>> 6) << 6);
	padded.set(bytes); padded[length] = 0x80;
	const view = new DataView(padded.buffer);
	view.setUint32(padded.length - 8, length * 8 >>> 0, true); view.setUint32(padded.length - 4, Math.floor(length / 0x20000000), true);
	let a0 = 0x67452301, b0 = 0xEFCDAB89, c0 = 0x98BADCFE, d0 = 0x10325476;
	const m = new Uint32Array(16);
	for (let block = 0; block < padded.length; block += 64) {
		for (let i = 0; i < 16; i++) m[i] = view.getUint32(block + i * 4, true);
		let a = a0, b = b0, c = c0, d = d0;
		for (let i = 0; i < 64; i++) {
			let f, g;
			if (i < 16) { f = b & c | ~b & d; g = i; }
			else if (i < 32) { f = d & b | ~d & c; g = (5 * i + 1) & 15; }
			else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) & 15; }
			else { f = c ^ (b | ~d); g = 7 * i & 15; }
			const t = d; d = c; c = b;
			const sum = a + f + SINE[i] + m[g] | 0;
			b = b + (sum << SHIFT[i] | sum >>> 32 - SHIFT[i]) | 0;
			a = t;
		}
		a0 = a0 + a | 0; b0 = b0 + b | 0; c0 = c0 + c | 0; d0 = d0 + d | 0;
	}
	const out = new Uint8Array(16), outView = new DataView(out.buffer);
	[a0, b0, c0, d0].forEach((v, i) => outView.setUint32(i * 4, v, true));
	return out;
}


const short = (code, values, le) => { const b = new Uint8Array(values.length * 2), v = new DataView(b.buffer); values.forEach((x, i) => v.setUint16(i * 2, x, le)); return {code, type: 3, count: values.length, bytes: b}; };
const long = (code, values, le, type = 4) => { const b = new Uint8Array(values.length * 4), v = new DataView(b.buffer); values.forEach((x, i) => v.setUint32(i * 4, x, le)); return {code, type, count: values.length, bytes: b}; };
const float = (code, value, le) => { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, value, le); return {code, type: 11, count: 1, bytes: b}; };
const version = (node, code, least) => {
	const was = [...(node.tag(code)?.bytes || [1, 0, 0, 0])], newer = was.findIndex((v, i) => v !== least[i]);
	return {code, type: 1, count: 4, bytes: Uint8Array.from(newer >= 0 && was[newer] > least[newer] ? was : least)};
};

function written(tiff) {
	const {le} = tiff, nodes = [], next = new Map();
	const gather = node => {
		nodes.push(node);
		for (const sub of node.subs) sub.forEach((n, i) => { if (sub[i + 1]) next.set(n, sub[i + 1]); gather(n); });
		if (node.exif) { gather(node.exif); if (node.exif.interop) gather(node.exif.interop); }
		if (node.gps) gather(node.gps);
	};
	tiff.top.forEach((n, i) => { if (tiff.top[i + 1]) next.set(n, tiff.top[i + 1]); gather(n); });
	const pointers = (node, at) => {
		if (node.subs.length) node.set(long(TAG.SubIFDs, node.subs.map(s => at.get(s[0]) || 0), le, node.tag(TAG.SubIFDs)?.type === 13 ? 13 : 4));
		if (node.exif) node.set(long(TAG.ExifIFD, [at.get(node.exif) || 0], le));
		if (node.gps) node.set(long(TAG.GPSIFD, [at.get(node.gps) || 0], le));
		if (node.interop) node.set(long(TAG.InteropIFD, [at.get(node.interop) || 0], le));
		if (node.chunks) {
			node.set(long(node.tiled ? TAG.TileOffsets : TAG.StripOffsets, node.chunks.map((_, k) => at.get(node.chunks)?.[k] || 0), le));
			node.set(long(node.tiled ? TAG.TileByteCounts : TAG.StripByteCounts, node.chunks.map(c => c.length), le));
		}
		if (node.jpeg) { node.set(long(TAG.JPEGInterchangeFormat, [at.get(node.jpeg) || 0], le)); node.set(long(TAG.JPEGInterchangeFormatLength, [node.jpeg.length], le)); }
	};
	const at = new Map();
	nodes.forEach(n => pointers(n, at));
	let cursor = 8;
	const even = () => { cursor += cursor & 1; };
	for (const n of nodes) {
		even(); at.set(n, cursor);
		cursor += 6 + n.tags.length * 12 + n.tags.reduce((sum, t) => sum + (t.bytes.length > 4 ? t.bytes.length + (t.bytes.length & 1) : 0), 0);
	}
	for (const n of nodes) {
		if (n.chunks) at.set(n.chunks, n.chunks.map(c => { even(); const o = cursor; cursor += c.length; return o; }));
		if (n.jpeg) { even(); at.set(n.jpeg, cursor); cursor += n.jpeg.length; }
	}
	nodes.forEach(n => pointers(n, at));
	const out = new Uint8Array(cursor), view = new DataView(out.buffer);
	out[0] = out[1] = le ? 0x49 : 0x4D; view.setUint16(2, 42, le); view.setUint32(4, at.get(tiff.ifd0), le);
	for (const n of nodes) {
		let p = at.get(n), extra = p + 6 + n.tags.length * 12;
		view.setUint16(p, n.tags.length, le); p += 2;
		for (const t of n.tags) {
			view.setUint16(p, t.code, le); view.setUint16(p + 2, t.type, le); view.setUint32(p + 4, t.count, le);
			if (t.bytes.length <= 4) out.set(t.bytes, p + 8);
			else { view.setUint32(p + 8, extra, le); out.set(t.bytes, extra); extra += t.bytes.length + (t.bytes.length & 1); }
			p += 12;
		}
		view.setUint32(p, next.has(n) ? at.get(next.get(n)) : 0, le);
		if (n.chunks) n.chunks.forEach((c, k) => out.set(c, at.get(n.chunks)[k]));
		if (n.jpeg) out.set(n.jpeg, at.get(n.jpeg));
	}
	return out;
}

const side = n => Math.ceil(Math.ceil(n / Math.ceil(n / TILE)) / 16) * 16;


export async function toJxlDng(bytes, {codec, effort = 7, location = true, signal, progress = () => {}} = {}) {
	const tiff = tiffOf(bytes), node = rawDirectory(tiff), {le} = tiff;
	const located = !location && withoutLocation(tiff);
	const raw = await readRaw(node, le, codec, signal);
	const {width, height, planes, bits} = raw;
	const [rows, cols] = node.get(TAG.Photometric) === CFA ? (node.all(TAG.CFARepeatPatternDim).length === 2 ? node.all(TAG.CFARepeatPatternDim) : [2, 2]) : [1, 1];
	const stored = rows > 1 || cols > 1 ? interleaved(raw.data, width, height, planes, rows, cols, true) : raw.data;
	const tw = side(width), th = side(height), across = Math.ceil(width / tw), down = Math.ceil(height / th), chunks = [];
	const tile = new stored.constructor(tw * th * planes);
	for (let ty = 0; ty < down; ty++) for (let tx = 0; tx < across; tx++) {
		signal?.throwIfAborted();
		for (let r = 0; r < th; r++) {
			const y = Math.min(ty * th + r, height - 1);
			for (let c = 0; c < tw; c++) {
				const x = Math.min(tx * tw + c, width - 1), from = (y * width + x) * planes, to = (r * tw + c) * planes;
				for (let p = 0; p < planes; p++) tile[to + p] = stored[from + p];
			}
		}
		const done = chunks.length, total = across * down;
		chunks.push(await encodeTile(tile, tw, th, planes, bits, effort, codec, {signal, progress: value => progress((done + Math.max(0, Math.min(1, value))) / total * 0.9)}));
		progress((done + 1) / total * 0.9);
	}
	const least = rows > 1 || cols > 1 ? [1, 7, 1, 0] : [1, 7, 0, 0];
	tiff.ifd0.set(version(tiff.ifd0, TAG.DNGVersion, least));
	tiff.ifd0.set(version(tiff.ifd0, TAG.DNGBackwardVersion, least));
	node.set(short(TAG.Compression, [JXL], le));
	for (const code of [TAG.Predictor, TAG.StripOffsets, TAG.StripByteCounts, TAG.RowsPerStrip, TAG.PlanarConfiguration]) node.drop(code);
	node.set(long(TAG.TileWidth, [tw], le)); node.set(long(TAG.TileLength, [th], le));
	if (rows > 1) node.set(short(TAG.RowInterleaveFactor, [rows], le));
	if (cols > 1) node.set(short(TAG.ColumnInterleaveFactor, [cols], le));
	node.set(float(TAG.JXLDistance, 0, le));
	node.set(long(TAG.JXLEffort, [Math.min(9, Math.max(1, effort))], le));
	node.chunks = chunks; node.tiled = true;
	for (const [code, digest] of [[TAG.NewRawImageDigest, newRawDigest], [TAG.RawImageDigest, rawDigest]])
		for (const n of [tiff.ifd0, node]) if (n.tag(code)) n.set({code, type: 1, count: 16, bytes: digest(raw)});
	const made = written(tiff);
	progress(0.92);
	const back = await rawOf(made, {codec, signal});
	if (back.width !== width || back.height !== height || back.planes !== planes || back.data.length !== raw.data.length || back.data.some((v, i) => v !== raw.data[i]))
		throw Object.assign(new Error('The JPEG XL DNG did not hold the same raw values'), {code: 'JXL_CHECK'});
	progress(1);
	return {bytes: made, before: bytes.length, width, height, located, raw};
}

function withoutLocation(tiff) {
	let removed = false;
	for (const node of tiff.top.flatMap(n => [n, ...n.subs.flat(), ...n.exif ? [n.exif] : []])) {
		if (node.gps) { node.gps = null; node.drop(TAG.GPSIFD); removed = true; }
		const xmp = node.tag(700);
		if (xmp) { const copy = xmp.bytes.slice(); if (blankXmpLocation(copy)) { node.set({...xmp, bytes: copy}); removed = true; } }
		const jpegs = node.chunks?.length === 1 && node.chunks[0][0] === 0xFF && node.chunks[0][1] === 0xD8 ? node.chunks : [];
		for (const [k, jpeg] of jpegs.entries()) { const clean = jpegWithoutLocation(jpeg); if (clean.removed) { jpegs[k] = clean.bytes; removed = true; } }
		if (node.jpeg) { const clean = jpegWithoutLocation(node.jpeg); if (clean.removed) { node.jpeg = clean.bytes; removed = true; } }
	}
	return removed;
}

export async function rawOf(bytes, {codec, signal} = {}) {
	const tiff = tiffOf(bytes);
	return readRaw(rawDirectory(tiff), tiff.le, codec, signal, true);
}

export function previewOf(bytes) {
	try {
		const tiff = tiffOf(bytes), all = tiff.top.flatMap(node => [node, ...node.subs.flat()]);
		const jpegs = all.filter(n => n.get(TAG.Compression, 1) === 7 && n.get(TAG.Photometric, -1) === 6 && n.chunks?.length === 1 && n.chunks[0][0] === 0xFF && n.chunks[0][1] === 0xD8)
			.map(n => ({bytes: n.chunks[0], size: n.get(TAG.ImageWidth) * n.get(TAG.ImageLength)}));
		return jpegs.sort((a, b) => b.size - a.size)[0]?.bytes || null;
	} catch (_) { return null; }
}

export function inspect(bytes) {
	const tiff = tiffOf(bytes), node = rawDirectory(tiff);
	return {version: [...tiff.ifd0.tag(TAG.DNGVersion).bytes], backward: [...(tiff.ifd0.tag(TAG.DNGBackwardVersion)?.bytes || [])], compression: node.get(TAG.Compression, 1),
		photometric: node.get(TAG.Photometric), width: node.get(TAG.ImageWidth), height: node.get(TAG.ImageLength), bits: node.get(TAG.BitsPerSample), planes: node.get(TAG.SamplesPerPixel, 1),
		tiles: node.chunks.length, tileWidth: node.get(TAG.TileWidth, 0), tileHeight: node.get(TAG.TileLength, 0), rowInterleave: node.get(TAG.RowInterleaveFactor, 1), columnInterleave: node.get(TAG.ColumnInterleaveFactor, 1),
		exif: !!tiff.ifd0.exif, gps: !!tiff.ifd0.gps, tags: tiff.top.flatMap(n => [n, ...n.subs.flat(), ...n.exif ? [n.exif] : [], ...n.gps ? [n.gps] : []]).map(n => n.tags.map(t => t.code)),
		digests: Object.fromEntries([['new', TAG.NewRawImageDigest], ['old', TAG.RawImageDigest]].map(([k, code]) => [k, tiff.ifd0.tag(code) ? [...tiff.ifd0.tag(code).bytes] : node.tag(code) ? [...node.tag(code).bytes] : null]))};
}
export const digests = raw => ({new: [...newRawDigest(raw)], old: [...rawDigest(raw)]});
