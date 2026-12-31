// SPDX-License-Identifier: AGPL-3.0-only

const TAG = {
	NewSubfileType: 254, ImageWidth: 256, ImageLength: 257, BitsPerSample: 258, Compression: 259, Photometric: 262, FillOrder: 266,
	StripOffsets: 273, SamplesPerPixel: 277, RowsPerStrip: 278, StripByteCounts: 279, PlanarConfiguration: 284, Predictor: 317,
	TileWidth: 322, TileLength: 323, TileOffsets: 324, TileByteCounts: 325, SubIFDs: 330, SampleFormat: 339,
	JPEGInterchangeFormat: 513, JPEGInterchangeFormatLength: 514, CFARepeatPatternDim: 33421, ExifIFD: 34665, GPSIFD: 34853,
	InteropIFD: 40965, SubTileBlockSize: 50830, ExtraCameraProfiles: 50933, DNGVersion: 50706, DNGBackwardVersion: 50707, RawImageDigest: 50972, RowInterleaveFactor: 50975,
	NewRawImageDigest: 51111, ColumnInterleaveFactor: 52547, JXLDistance: 52553, JXLEffort: 52554};
const JXL = 52546;
const CFA = 32803, LINEAR_RAW = 34892;
const UNIT = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4};

const refused = (message, code = 'JXL_INPUT') => Object.assign(new Error(message), {code, shown: true});

function directory(le, more) {
	const node = {tags: [], subs: [], exif: null, gps: null, interop: null, chunks: null, tiled: false, jpeg: null, ...more};
	const values = rec => {
		const out = [], dv = new DataView(rec.bytes.buffer, rec.bytes.byteOffset, rec.bytes.byteLength);
		for (let i = 0; i < rec.count; i++) out.push(rec.type === 3 || rec.type === 8 ? dv.getUint16(i * 2, le) : rec.type === 4 || rec.type === 9 || rec.type === 13 ? dv.getUint32(i * 4, le) : rec.bytes[i]);
		return out;
	};
	node.tag = code => node.tags.find(t => t.code === code) || null;
	node.get = (code, fallback) => { const t = node.tag(code); return t ? values(t)[0] : fallback; };
	node.all = code => { const t = node.tag(code); return t ? values(t) : []; };
	node.set = rec => { const old = node.tag(rec.code); if (old?.from !== undefined && old.bytes.length === rec.bytes.length && old.type === rec.type) (node.was ||= new Map()).set(rec.code, old); node.tags = node.tags.filter(t => t.code !== rec.code).concat(rec).sort((a, b) => a.code - b.code); };
	node.drop = code => { node.tags = node.tags.filter(t => t.code !== code); };
	return node;
}

function tiffOf(bytes) {
	const le = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 42 && bytes[3] === 0;
	if (!le && !(bytes[0] === 0x4D && bytes[1] === 0x4D && bytes[2] === 0 && bytes[3] === 42)) throw refused('This is not a TIFF or DNG file.');
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), seen = new Set();
	const u16 = at => view.getUint16(at, le), u32 = at => view.getUint32(at, le);
	const chain = (start, nested) => {
		const out = [];
		for (let at = start; at;) {
			if (seen.has(at) || at + 2 > bytes.length) throw refused('This DNG is damaged: a directory points outside the file.');
			seen.add(at);
			const count = u16(at), end = at + 2 + count * 12;
			if (end + 4 > bytes.length) throw refused('This DNG is damaged: a directory is cut short.');
			const node = directory(le, {at, end: end + 4});
			for (let i = 0; i < count; i++) {
				const e = at + 2 + i * 12, type = u16(e + 2), n = u32(e + 4), length = n * (UNIT[type] || 0);
				if (!UNIT[type]) throw refused('This DNG has a tag of a kind TIFF does not define.');
				const from = length <= 4 ? e + 8 : u32(e + 8);
				if (from + length > bytes.length) throw refused('This DNG is damaged: a tag points outside the file.');
				node.tags.push({code: u16(e), type, count: n, from, entry: e, bytes: bytes.slice(from, from + length)});
			}
			const tiled = node.tag(TAG.TileOffsets) ? 1 : node.tag(TAG.StripOffsets) ? 0 : -1;
			if (tiled >= 0) {
				const offsets = node.all(tiled ? TAG.TileOffsets : TAG.StripOffsets), counts = node.all(tiled ? TAG.TileByteCounts : TAG.StripByteCounts);
				if (counts.length !== offsets.length || offsets.some((o, k) => o + counts[k] > bytes.length)) throw refused('This DNG is damaged: its image data is cut short.');
				node.chunks = offsets.map((o, k) => bytes.subarray(o, o + counts[k]));
				node.spans = offsets.map((o, k) => [o, o + counts[k]]);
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
			if (out.length) out.at(-1).next = node;
			out.push(node);
			at = u32(end);
		}
		return out;
	};
	const top = chain(u32(4), true);
	if (!top.length) throw refused('This DNG has no image directory.');
	return {le, top, ifd0: top[0], size: bytes.length, base: bytes.byteOffset};
}

function rawDirectory(tiff) {
	const all = tiff.top.flatMap(node => [node, ...node.subs.flat()]);
	const raw = all.find(n => n.get(TAG.NewSubfileType, 0) === 0 && n.chunks && [CFA, LINEAR_RAW, 1, 2].includes(n.get(TAG.Photometric, -1)));
	if (!raw) throw refused('This DNG has no raw image.');
	const [[from, to]] = raw.spans, bits = raw.get(TAG.BitsPerSample, 1), line = Math.ceil(raw.get(TAG.ImageWidth) * raw.get(TAG.SamplesPerPixel, 1) * bits / 8), need = line * raw.get(TAG.ImageLength);
	if (raw.chunks.length === 1 && !raw.tiled && raw.get(TAG.Compression, 1) === 1 && need > 0 && (need > to - from ? bits === 16 && from + need <= tiff.size : to - from - need < line)) {
		raw.spans = [[from, from + need]]; raw.chunks = [new Uint8Array(raw.chunks[0].buffer, raw.chunks[0].byteOffset, need)];
	}
	return raw;
}

function layoutOf(node, made) {
	const width = node.get(TAG.ImageWidth), height = node.get(TAG.ImageLength), planes = node.get(TAG.SamplesPerPixel, 1);
	const bits = node.get(TAG.BitsPerSample, 1), compression = node.get(TAG.Compression, 1);
	if (node.all(TAG.SampleFormat).some(format => format !== 1)) throw refused('This DNG holds floating-point raw data, which the converter does not take yet.', 'JXL_UNSUPPORTED');
	if (compression === JXL && !made) throw refused('This DNG already has JPEG XL inside.', 'JXL_ALREADY');
	if (![1, 7, 8, 32946, ...made ? [JXL] : []].includes(compression)) throw refused('This DNG’s raw data is compressed in a way the converter cannot read.', 'JXL_UNSUPPORTED');
	if (planes !== 1 && planes !== 3 || bits < 8 || bits > 16 || node.all(TAG.BitsPerSample).some(each => each !== bits) || (compression === 8 || compression === 32946) && bits !== 8 && bits !== 16) throw refused('This DNG’s raw data has a layout the converter cannot read.', 'JXL_UNSUPPORTED');
	if (node.get(TAG.PlanarConfiguration, 1) !== 1 || node.get(TAG.FillOrder, 1) !== 1 || node.all(TAG.SubTileBlockSize).some(each => each !== 1) || !made && (node.get(TAG.RowInterleaveFactor, 1) !== 1 || node.get(TAG.ColumnInterleaveFactor, 1) !== 1))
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
		else if (L.compression === 7) { samples = losslessJpeg(chunk, count); if (L.bits === 8 && samples.some(value => value > 0xFF)) throw refused('This DNG is damaged: its raw data cannot be read.'); }
		else if (L.compression === 1) samples = unpacked(chunk, w * L.planes, h, L.bits, le);
		else samples = predicted(unpacked(await inflated(chunk), w * L.planes, h, L.bits, le), w, h, L);
		const x0 = tx * L.tileWidth, y0 = ty * L.tileHeight, cw = Math.min(w, L.width - x0), ch = Math.min(h, L.height - y0);
		for (let r = 0; r < ch; r++) data.set(samples.subarray(r * w * L.planes, (r * w + cw) * L.planes), (y0 + r) * row + x0 * L.planes);
	}
	const rows = node.get(TAG.RowInterleaveFactor, 1), cols = node.get(TAG.ColumnInterleaveFactor, 1);
	return {data: rows > 1 || cols > 1 ? interleaved(data, L.width, L.height, L.planes, rows, cols, false) : data, width: L.width, height: L.height, planes: L.planes, bits: L.bits};
}

function unpacked(chunk, across, rows, bits, le) {
	const count = across * rows, line = Math.ceil(across * bits / 8), size = line * rows;
	if (chunk.length < size) throw refused('This DNG is damaged: its raw data is cut short.');
	for (let at = size; at < chunk.length; at++) if (chunk[at]) throw refused('This DNG’s raw data has a layout the converter cannot read.', 'JXL_UNSUPPORTED');
	if (bits === 8) return chunk.slice(0, count);
	const out = new Uint16Array(count);
	if (bits === 16) {
		const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
		for (let i = 0; i < count; i++) out[i] = view.getUint16(i * 2, le);
		return out;
	}
	for (let y = 0, i = 0; y < rows; y++) for (let x = 0, buffer = 0, held = 0, at = y * line; x < across; x++, i++) {
		while (held < bits) { buffer = (buffer << 8 | chunk[at++]) >>> 0; held += 8; }
		held -= bits;
		out[i] = buffer >>> held & (1 << bits) - 1;
		buffer &= (1 << held) - 1;
	}
	return out;
}

async function inflated(chunk) {
	const stream = new Blob([chunk]).stream().pipeThrough(new DecompressionStream('deflate'));
	return new Response(stream).bytes();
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
	let at = 2, precision = 0, width = 0, height = 0, components = 0, predictor = 1, transform = 0, restart = 0, sampled = false;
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
			if (p + total > end) throw damaged();
			tables[id] = huffman(counts, bytes.subarray(p, p + total));
			p += total;
		}
		else if (marker === 0xC3) { precision = bytes[p]; height = bytes[p + 1] << 8 | bytes[p + 2]; width = bytes[p + 3] << 8 | bytes[p + 4]; components = bytes[p + 5]; sampled = Array.from({length: components}, (_, i) => bytes[p + 7 + i * 3]).some(factors => factors !== 0x11); }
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
	if (!components || width * height * components !== count || selectors.length !== components || selectors.some(s => !tables[s]) || precision < 2 || precision > 16) throw damaged();
	if (sampled && components > 1 || transform || predictor < 1 || predictor > 7 || restart % width) throw refused('This DNG’s raw data is compressed in a way the converter cannot read.', 'JXL_UNSUPPORTED');
	const start = at;
	const out = new Uint16Array(count), row = width * components;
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
			else ended = true;
			buffer = (buffer << 8 | byte) >>> 0; held += 8;
		}
	};
	const bitsOf = n => { if (!n) return 0; fill(); held -= n; return buffer >>> held & (1 << n) - 1; };
	const symbol = table => {
		fill();
		for (let length = 1; length <= 16; length++) {
			const code = buffer >>> held - length & (1 << length) - 1;
			if (code <= table.max[length]) { held -= length; const size = table.symbols[table.first[length] + code - table.min[length]]; if (size > 16) break; return size; }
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
				if (y === firstRow && x === 0) guess = 1 << precision - 1;
				else if (y === firstRow) guess = out[o - components + c];
				else if (x === 0) guess = out[o - row + c];
				else {
					const a = out[o - components + c], b = out[o - row + c], d = out[o - row - components + c];
					guess = [a, a, b, d, a + b - d, a + (b - d >> 1), b + (a - d >> 1), a + b >> 1][predictor];
				}
				out[o + c] = guess + diff;
			}
			sinceRestart++;
		}
	}
	if (!recoded(bytes, start, out, {width, height, components, predictor, restart, middle: 1 << precision - 1, tables: selectors.map(id => tables[id])})) throw damaged();
	return out;
}

function recoded(bytes, at, values, {width, height, components, predictor, restart, middle, tables}) {
	const row = width * components, codes = tables.map(({counts, symbols}) => { const list = []; let code = 0, k = 0; counts.forEach((n, i) => { for (; n--; code++) list[symbols[k++]] ??= [code, i + 1]; code <<= 1; }); return list; });
	let held = 0, bits = 0;
	const put = (value, n) => {
		held = held << n | value; bits += n;
		while (bits >= 8) { const byte = held >>> bits - 8 & 0xFF; if (bytes[at++] !== byte || byte === 0xFF && bytes[at++] !== 0) return false; bits -= 8; }
		held &= (1 << bits) - 1;
		return true;
	};
	const ends = () => { if (bits) { if (bytes[at] >>> 8 - bits !== held) return false; if (bytes[at++] === 0xFF && bytes[at] === 0) at++; } held = bits = 0; return at >= bytes.length || bytes[at] === 0xFF; };
	for (let y = 0, o = 0; y < height; y++) {
		const first = !y || restart && !(y * width % restart);
		if (first && y) { if (!ends()) return false; while (bytes[at + 1] === 0xFF) at++; if (bytes[at + 1] >> 3 !== 0x1A) return false; at += 2; }
		for (let x = 0; x < width; x++) for (let c = 0; c < components; c++, o++) {
			const left = values[o - components], above = values[o - row], corner = values[o - row - components];
			const guess = first ? x ? left : middle : !x ? above : predictor === 1 ? left : predictor === 2 ? above : predictor === 3 ? corner : predictor === 4 ? left + above - corner
				: predictor === 5 ? left + (above - corner >> 1) : predictor === 6 ? above + (left - corner >> 1) : left + above >> 1;
			const diff = values[o] - guess << 16 >> 16, size = diff ? 32 - Math.clz32(Math.abs(diff)) : 0, code = codes[c][size];
			if (!code || !put(...code) || size && size < 16 && !put(diff < 0 ? diff + (1 << size) - 1 : diff, size)) return false;
		}
	}
	return ends();
}

function huffman(counts, symbols) {
	const min = new Int32Array(17), max = new Int32Array(17).fill(-1), first = new Int32Array(17);
	for (let length = 1, code = 0, k = 0; length <= 16; length++, code <<= 1) {
		first[length] = k; min[length] = code;
		code += counts[length - 1]; k += counts[length - 1];
		max[length] = counts[length - 1] ? code - 1 : -1;
	}
	return {min, max, first, counts, symbols};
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

async function jxlTile(chunk, w, h, L, codec, signal, work) {
	const decoded = await codec('decode', chunk, {format: L.bits === 8 ? 'uint8' : 'uint16', colorSpace: 'original', applyOrientation: false}, {...work, signal});
	if (decoded.width !== w || decoded.height !== h) throw refused('This DNG is damaged: a JPEG XL tile has the wrong size.');
	const n = w * h, stride = decoded.data.length / n, out = new (L.bits === 8 ? Uint8Array : Uint16Array)(n * L.planes);
	for (let i = 0; i < n; i++) for (let p = 0; p < L.planes; p++) out[i * L.planes + p] = decoded.data[i * stride + p];
	return out;
}

function tilesDigest(chunks) {
	const all = new Uint8Array(chunks.length * 16);
	chunks.forEach((chunk, i) => all.set(md5(chunk), i * 16));
	return md5(all);
}

const SHIFT = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
	4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
const SINE = Uint32Array.from({length: 64}, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32));
function md5(bytes) {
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

const long = (code, values, le, type = 4) => { const b = new Uint8Array(values.length * 4), v = new DataView(b.buffer); values.forEach((x, i) => v.setUint32(i * 4, x, le)); return {code, type, count: values.length, bytes: b}; };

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

const directories = tiff => { const all = node => [node, ...node.subs.flat().flatMap(all), ...node.exif ? all(node.exif) : [], ...node.gps ? all(node.gps) : [], ...node.interop ? all(node.interop) : []]; return tiff.top.flatMap(all); };

function placing(tiff, raw, room) {
	const cuts = raw.spans.filter(([from, to]) => to > from).sort((a, b) => a[0] - b[0]), first = cuts[0][0] + (cuts[0][0] & 1);
	if (cuts.some(([from], k) => k && from < cuts[k - 1][1])) return null;
	const within = (from, to) => cuts.some(cut => from < cut[1] && to > cut[0]);
	for (const node of directories(tiff)) {
		if (within(node.at, node.end) || node.tags.some(tag => tag.from !== undefined && within(tag.from, tag.from + tag.bytes.length)) || node !== raw && node.spans?.some(span => within(...span))) return null;
		if (node.jpeg && within(node.jpeg.byteOffset - tiff.base, node.jpeg.byteOffset - tiff.base + node.jpeg.length)) return null;
	}
	const rests = [[0, cuts[0][0], 0]];
	let moved = room + 2 * (first - cuts[0][0]);
	cuts.forEach(([from, to], k) => { moved -= to - from & ~1; rests.push([to, cuts[k + 1]?.[0] ?? tiff.size, moved]); });
	const of = o => { const rest = rests.findLast(each => o >= each[0]); return o + rest[2]; };
	return {first, of, end: tiff.size + moved, rests, copy: (bytes, out) => { for (const [from, to, by] of rests) out.set(bytes.subarray(from, to), from + by); }};
}

const PLACED = new Set([37500, 50740]), pointers = new Set([TAG.SubIFDs, TAG.ExifIFD, TAG.GPSIFD, TAG.InteropIFD, TAG.StripOffsets, TAG.TileOffsets, TAG.JPEGInterchangeFormat, TAG.ExtraCameraProfiles]);
const equal = (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };

export {TAG, JXL, CFA, refused, directory, tiffOf, rawDirectory, layoutOf, readRaw, jxlTile, losslessJpeg, unpacked, inflated, interleaved, tilesDigest, md5, long, written, directories, placing, PLACED, pointers, equal};
