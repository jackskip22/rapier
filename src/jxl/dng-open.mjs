// SPDX-License-Identifier: AGPL-3.0-only
import {equal, interleaved, losslessJpeg, md5, tiffOf} from './dng-core.mjs';

const TAG = {NewSubfileType: 254, ImageWidth: 256, ImageLength: 257, BitsPerSample: 258, Compression: 259, Photometric: 262, StripOffsets: 273,
	SamplesPerPixel: 277, RowsPerStrip: 278, StripByteCounts: 279, PlanarConfiguration: 284, TileWidth: 322, TileLength: 323, TileOffsets: 324, TileByteCounts: 325,
	SubIFDs: 330, SampleFormat: 339, JPEGInterchangeFormat: 513, ExifIFD: 34665, GPSIFD: 34853, InteropIFD: 40965, LinearizationTable: 50712, DNGVersion: 50706,
	DNGBackwardVersion: 50707, DNGPrivateData: 50740, MakerNote: 37500, ExtraCameraProfiles: 50933, RowInterleaveFactor: 50975,
	NewRawImageDigest: 51111, ColumnInterleaveFactor: 52547, JXLDistance: 52553, JXLEffort: 52554};
const JXL = 52546, CFA = 32803, LINEAR_RAW = 34892, RGB = 2, YCBCR = 6, MASK = 4;
const gone = node => [TAG.RowInterleaveFactor, TAG.ColumnInterleaveFactor, TAG.JXLDistance, TAG.JXLEffort, ...node.tag(TAG.LinearizationTable)?.count === 0 ? [TAG.LinearizationTable] : []];
const SINCE = {52525: 6, 52526: 6, 52528: 6, 52529: 6, 52530: 6, 52536: 6, 52543: 6, 52544: 7, 52550: 7, 52551: 7};

const refused = (message, code = 'JXL_UNSUPPORTED') => Object.assign(new Error(message), {code, shown: true});
const damaged = () => refused('This DNG is damaged.', 'JXL_INPUT');

const everyDirectory = tiff => { const all = node => [node, ...node.subs.flat().flatMap(all), ...node.exif ? all(node.exif) : [], ...node.gps ? all(node.gps) : [], ...node.exif?.interop ? all(node.exif.interop) : []]; return tiff.top.flatMap(all); };

export function holdsJpegXl(bytes) {
	try { const tiff = tiffOf(bytes); return !!tiff.ifd0.tag(TAG.DNGVersion) && everyDirectory(tiff).some(node => node.get(TAG.Compression) === JXL); } catch (_) { return false; }
}

export function codesXyb(file) {
	let at = 0;
	if (file[0] !== 0xFF) for (let box = 0; box + 8 <= file.length;) {
		const size = (file[box] << 24 | file[box + 1] << 16 | file[box + 2] << 8 | file[box + 3]) >>> 0, type = String.fromCharCode(...file.subarray(box + 4, box + 8));
		if (type === 'jxlc' || type === 'jxlp') { at = box + (type === 'jxlp' ? 12 : 8); break; }
		if (size < 8) return true;
		box += size;
	}
	if (file[at] !== 0xFF || file[at + 1] !== 0x0A) return true;
	let bit = (at + 2) * 8;
	const u = n => { let value = 0; for (let i = 0; i < n; i++, bit++) value |= (file[bit >> 3] >> (bit & 7) & 1) << i; return value >>> 0; };
	const u32 = (...choices) => { const [base, bits] = choices[u(2)]; return base + u(bits); };
	const size = () => { const small = u(1), side = () => small ? u(5) * 8 + 8 : u32([1, 9], [1, 13], [1, 18], [1, 30]); side(); if (!u(3)) side(); };
	size();
	if (u(1)) return true;
	if (u(1)) { u(3); const intrinsic = u(1), preview = u(1), animation = u(1); if (intrinsic) size(); if (preview || animation) return true; }
	if (u(1)) { u32([32, 0], [16, 0], [24, 0], [1, 6]); u(4); } else u32([8, 0], [10, 0], [12, 0], [1, 6]);
	u(1);
	if (u32([0, 0], [1, 0], [2, 4], [1, 12])) return true;
	return !!u(1);
}


function table(counts) {
	const freq = [...counts, 1], size = new Array(18).fill(0), chain = new Array(18).fill(-1);
	for (;;) {
		let a = -1, b = -1;
		for (let i = 0; i < 18; i++) if (freq[i] && (a < 0 || freq[i] <= freq[a])) a = i;
		for (let i = 0; i < 18; i++) if (freq[i] && i !== a && (b < 0 || freq[i] <= freq[b])) b = i;
		if (b < 0) break;
		freq[a] += freq[b]; freq[b] = 0;
		for (size[a]++; chain[a] >= 0; size[a]++) a = chain[a];
		chain[a] = b;
		for (size[b]++; chain[b] >= 0; size[b]++) b = chain[b];
	}
	const lengths = new Array(33).fill(0);
	for (let i = 0; i < 18; i++) if (size[i]) lengths[size[i]]++;
	for (let i = 32; i > 16; i--) while (lengths[i]) {
		let j = i - 2;
		while (!lengths[j]) j--;
		lengths[i] -= 2; lengths[i - 1]++; lengths[j + 1] += 2; lengths[j]--;
	}
	let longest = 16;
	while (!lengths[longest]) longest--;
	lengths[longest]--;
	const symbols = [...Array(17).keys()].filter(i => size[i]).sort((a, b) => size[a] - size[b] || a - b);
	const codes = [], bits = lengths.slice(1, 17);
	let code = 0, k = 0;
	for (const n of bits) { for (let i = 0; i < n; i++) codes[symbols[k++]] = code++; code <<= 1; }
	const widths = [];
	k = 0;
	bits.forEach((n, i) => { for (let j = 0; j < n; j++) widths[symbols[k++]] = i + 1; });
	return {bits, symbols, codes, widths};
}

export function writeLosslessJpeg(samples, width, height, components, precision) {
	const row = width * components, middle = 1 << precision - 1;
	const each = visit => {
		for (let y = 0, o = 0; y < height; y++) for (let x = 0; x < width; x++) for (let c = 0; c < components; c++, o++) {
			const guess = x ? samples[o - components] : y ? samples[o - row] : middle, diff = samples[o] - guess << 16 >> 16;
			visit(c, diff, diff ? 32 - Math.clz32(diff < 0 ? -diff : diff) : 0);
		}
	};
	const counts = Array.from({length: components}, () => new Array(17).fill(0));
	each((c, diff, size) => { counts[c][size]++; });
	const tables = counts.map(table);
	let out = new Uint8Array(Math.ceil(samples.length * 2.5) + 1024), at = 0;
	const byte = value => { out[at++] = value; };
	const word = value => { byte(value >> 8); byte(value & 0xFF); };
	word(0xFFD8);
	word(0xFFC3); word(8 + 3 * components); byte(precision); word(height); word(width); byte(components);
	for (let c = 0; c < components; c++) { byte(c); byte(0x11); byte(0); }
	tables.forEach((t, c) => { word(0xFFC4); word(19 + t.symbols.length); byte(c); for (const n of t.bits) byte(n); for (const s of t.symbols) byte(s); });
	word(0xFFDA); word(6 + 2 * components); byte(components);
	for (let c = 0; c < components; c++) { byte(c); byte(c << 4); }
	byte(1); byte(0); byte(0);
	let held = 0, bits = 0;
	const put = (value, n) => {
		held = held << n | value; bits += n;
		while (bits >= 8) {
			bits -= 8;
			const next = held >>> bits & 0xFF;
			out[at++] = next;
			if (next === 0xFF) out[at++] = 0;
		}
		held &= (1 << bits) - 1;
	};
	each((c, diff, size) => {
		if (at + 16 > out.length) { const more = new Uint8Array(out.length * 2); more.set(out); out = more; }
		put(tables[c].codes[size], tables[c].widths[size]);
		if (size && size < 16) put(diff < 0 ? diff + (1 << size) - 1 : diff, size);
	});
	if (bits) put((1 << 8 - bits) - 1, 8 - bits);
	word(0xFFD9);
	return out.slice(0, at);
}


function pictureOf(node) {
	const width = node.get(TAG.ImageWidth), height = node.get(TAG.ImageLength), planes = node.get(TAG.SamplesPerPixel, 1), bits = node.get(TAG.BitsPerSample, 1);
	const float = node.get(TAG.SampleFormat, 1) === 3, photometric = node.get(TAG.Photometric), type = node.get(TAG.NewSubfileType, 0);
	if (!width || !height || !node.chunks || planes > 4 || (float ? bits !== 16 && bits !== 24 && bits !== 32 : bits < 8 || bits > 16) || node.all(TAG.BitsPerSample).some(each => each !== bits)
		|| node.get(TAG.PlanarConfiguration, 1) !== 1 || node.get(TAG.SampleFormat, 1) !== 1 && !float) throw refused('This DNG has a picture in a layout the converter cannot write.');
	const tileWidth = node.tiled ? node.get(TAG.TileWidth) : width, tileHeight = node.tiled ? node.get(TAG.TileLength) : Math.min(height, node.get(TAG.RowsPerStrip, height) || height);
	const across = Math.ceil(width / tileWidth), down = Math.ceil(height / tileHeight);
	if (node.chunks.length !== across * down) throw damaged();
	const rows = node.get(TAG.RowInterleaveFactor, 1), cols = node.get(TAG.ColumnInterleaveFactor, 1);
	const packed = float || (photometric === RGB || photometric === YCBCR) && !!(type & 1) ? 1 : 7;
	return {width, height, planes, bits, float, photometric, type, tileWidth, tileHeight, across, down, rows, cols, packed};
}

async function decoded(node, P, codec, signal, progress) {
	const Array_ = P.float ? Float32Array : P.bits === 8 ? Uint8Array : Uint16Array, row = P.width * P.planes, data = new Array_(row * P.height);
	let lossy = node.get(TAG.JXLDistance, 0) > 0;
	for (let k = 0; k < node.chunks.length; k++) {
		signal?.throwIfAborted();
		const chunk = node.chunks[k], w = P.tileWidth, ty = Math.floor(k / P.across), tx = k % P.across;
		const h = node.tiled ? P.tileHeight : Math.min(P.tileHeight, P.height - ty * P.tileHeight);
		if (codesXyb(chunk)) lossy = true;
		const out = await codec('decode', chunk, {format: P.float ? 'float32' : P.bits === 8 ? 'uint8' : 'uint16', colorSpace: 'original', applyOrientation: false}, {signal});
		const stride = out.data.length / (w * h);
		if (out.width !== w || out.height !== h || stride < P.planes) throw damaged();
		const cw = Math.min(w, P.width - tx * w), ch = Math.min(h, P.height - ty * P.tileHeight);
		for (let y = 0; y < ch; y++) {
			let to = (ty * P.tileHeight + y) * row + tx * w * P.planes, from = y * w * stride;
			for (let x = 0; x < cw; x++, from += stride) for (let p = 0; p < P.planes; p++) data[to++] = out.data[from + p];
		}
		progress((k + 1) / node.chunks.length);
	}
	return {data, lossy};
}

function piece(data, node, P, k) {
	const ty = Math.floor(k / P.across), tx = k % P.across, w = P.tileWidth, h = node.tiled ? P.tileHeight : Math.min(P.tileHeight, P.height - ty * P.tileHeight);
	if (w === P.width && ty * P.tileHeight + h <= P.height) return {samples: data.subarray(ty * P.tileHeight * w * P.planes, (ty * P.tileHeight + h) * w * P.planes), w, h};
	const samples = new data.constructor(w * h * P.planes);
	for (let y = 0; y < h; y++) {
		const from = Math.min(ty * P.tileHeight + y, P.height - 1) * P.width;
		for (let x = 0; x < w; x++) {
			const s = (from + Math.min(tx * w + x, P.width - 1)) * P.planes;
			for (let p = 0; p < P.planes; p++) samples[(y * w + x) * P.planes + p] = data[s + p];
		}
	}
	return {samples, w, h};
}

function packed({samples, w, h}, P, le) {
	if (P.packed === 7) {
		const two = P.planes === 1 && !(w & 1), components = two ? 2 : P.planes;
		return writeLosslessJpeg(samples, two ? w / 2 : w, h, components, P.bits === 8 ? 8 : 16);
	}
	if (!P.float && P.bits === 8) return new Uint8Array(samples);
	const size = P.float ? 4 : 2, out = new Uint8Array(samples.length * size), view = new DataView(out.buffer);
	for (let i = 0; i < samples.length; i++) P.float ? view.setFloat32(i * 4, samples[i], le) : view.setUint16(i * 2, samples[i], le);
	return out;
}

function cellsDigest(data, width, height, planes, size) {
	const cells = [];
	for (let r0 = 0; r0 < height; r0 += 256) for (let c0 = 0; c0 < width; c0 += 256) {
		const w = Math.min(256, width - c0), h = Math.min(256, height - r0), buffer = new (size === 1 ? Uint8Array : size === 2 ? Uint16Array : Float32Array)(w * h * planes);
		let at = 0;
		for (let p = 0; p < planes; p++) for (let y = r0; y < r0 + h; y++) for (let x = c0; x < c0 + w; x++) buffer[at++] = data[(y * width + x) * planes + p];
		cells.push(md5(new Uint8Array(buffer.buffer)));
	}
	return md5(join(cells));
}
const join = parts => { const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0)); let at = 0; for (const part of parts) { out.set(part, at); at += part.length; } return out; };


function rebuilt(bytes, tiff, changes) {
	const {le} = tiff, nodes = everyDirectory(tiff);
	const cuts = changes.flatMap(({node, chunks}) => node.spans.map(([from, to], k) => ({from, to, node, k, by: chunks[k]}))).sort((a, b) => a.from - b.from);
	const inside = (from, to) => cuts.some(cut => from < cut.to && to > cut.from);
	cuts.forEach((cut, i) => { if (cut.from < 8 || i && cut.from < cuts[i - 1].to) throw refused('This DNG shares image data between pictures.'); });
	for (const node of nodes) {
		if (inside(node.at, node.end) || node.tags.some(tag => tag.bytes.length > 4 && inside(tag.from, tag.from + tag.bytes.length))) throw refused('This DNG keeps a tag inside its image data.');
		if (!changes.some(change => change.node === node) && node.spans?.some(span => inside(...span))) throw refused('This DNG shares image data between pictures.');
	}
	let grown = 0;
	const moves = cuts.map(cut => { const length = cut.by.length + ((cut.by.length - (cut.to - cut.from)) & 1), move = {...cut, at: cut.from + grown, length}; grown += length - (cut.to - cut.from); return move; });
	const size = bytes.length + grown;
	if (size > 0xFFFFFFF0) throw refused('This DNG would be larger than a DNG can be.');
	const of = offset => {
		const last = moves.findLast(move => move.from <= offset);
		if (!last) return offset;
		return offset < last.to ? last.at + (offset - last.from) : last.at + last.length + (offset - last.to);
	};
	const out = new Uint8Array(size);
	let done = 0;
	for (const move of moves) { out.set(bytes.subarray(done, move.from), of(done)); out.set(move.by, move.at); done = move.to; }
	out.set(bytes.subarray(done), of(done));
	const view = new DataView(out.buffer), was = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	view.setUint32(4, of(was.getUint32(4, le)), le);
	for (const node of nodes) {
		const change = changes.find(each => each.node === node);
		for (const tag of node.tags) {
			if ((tag.code === TAG.MakerNote || tag.code === TAG.DNGPrivateData) && tag.bytes.length > 4 && of(tag.from) !== tag.from) throw refused('This DNG keeps a maker note behind its image data, where it would move.');
			const entry = of(tag.entry);
			if (tag.bytes.length > 4) view.setUint32(entry + 8, of(tag.from), le);
			const values = tag.bytes.length > 4 ? of(tag.from) : entry + 8;
			const offsets = list => {
				const wide = tag.type === 4 || tag.type === 13;
				if (!wide && (tag.type !== 3 || tag.count !== 1 && list.some(value => value > 0xFFFF))) throw refused('This DNG has offsets in a form the converter cannot move.');
				if (!wide && list[0] > 0xFFFF) view.setUint16(entry + 2, 4, le);
				const long = wide || list[0] > 0xFFFF;
				list.forEach((value, i) => long ? view.setUint32(values + i * 4, value, le) : view.setUint16(values + i * 2, value, le));
			};
			if ([TAG.SubIFDs, TAG.ExifIFD, TAG.GPSIFD, TAG.InteropIFD, TAG.ExtraCameraProfiles, TAG.JPEGInterchangeFormat].includes(tag.code)) offsets(node.all(tag.code).map(value => value && of(value)));
			else if (node.chunks && tag.code === (node.tiled ? TAG.TileOffsets : TAG.StripOffsets)) offsets(node.spans.map(([from]) => of(from)));
			else if (change && tag.code === (node.tiled ? TAG.TileByteCounts : TAG.StripByteCounts)) offsets(change.chunks.map(chunk => chunk.length));
		}
		const next = was.getUint32(node.end - 4, le);
		if (next) view.setUint32(of(node.end - 4), of(next), le);
	}
	return {out, of};
}

function write(out, le, entry, bytes) {
	const view = new DataView(out.buffer), unit = {1: 1, 2: 1, 3: 2, 4: 4, 7: 1}[view.getUint16(entry + 2, le)] || 1, length = view.getUint32(entry + 4, le) * unit;
	out.set(bytes.subarray(0, length), length <= 4 ? entry + 8 : view.getUint32(entry + 8, le));
}
const shorts = (values, le) => { const out = new Uint8Array(values.length * 2), view = new DataView(out.buffer); values.forEach((value, i) => view.setUint16(i * 2, value, le)); return out; };

function drop(out, le, at, codes) {
	const view = new DataView(out.buffer), count = view.getUint16(at, le), next = view.getUint32(at + 2 + count * 12, le);
	let kept = 0;
	for (let i = 0; i < count; i++) {
		const entry = at + 2 + i * 12;
		if (codes.includes(view.getUint16(entry, le))) continue;
		out.copyWithin(at + 2 + kept++ * 12, entry, entry + 12);
	}
	if (kept === count) return;
	out.fill(0, at + 2 + kept * 12, at + 2 + count * 12 + 4);
	view.setUint16(at, kept, le); view.setUint32(at + 2 + kept * 12, next, le);
}

export async function fromJxlDng(bytes, {codec, signal, progress = () => {}} = {}) {
	const tiff = tiffOf(bytes), {le} = tiff, nodes = everyDirectory(tiff);
	if (!tiff.ifd0.tag(TAG.DNGVersion)) throw refused('This is not a DNG file.', 'JXL_INPUT');
	const found = nodes.filter(node => node.get(TAG.Compression) === JXL);
	if (!found.length) throw refused('This DNG has no JPEG XL inside.', 'JXL_ALREADY');
	const total = found.reduce((sum, node) => sum + node.get(TAG.ImageWidth) * node.get(TAG.ImageLength), 0);
	const changes = [];
	let done = 0;
	for (const node of found) {
		const P = pictureOf(node), pixels = P.width * P.height;
		const {data, lossy} = await decoded(node, P, codec, signal, value => progress((done + value * pixels * 0.6) / total * 0.9));
		const whole = P.rows > 1 || P.cols > 1 ? interleaved(data, P.width, P.height, P.planes, P.rows, P.cols, false) : data;
		const chunks = node.chunks.map((_, k) => { signal?.throwIfAborted(); return packed(piece(whole, node, P, k), P, le); });
		changes.push({node, P, chunks, data: whole, lossy});
		done += pixels;
		progress(done / total * 0.9);
	}
	const {out, of} = rebuilt(bytes, tiff, changes);
	const entry = (node, code) => { const tag = node.tag(code); return tag && of(tag.entry); };
	for (const {node, P} of changes) {
		write(out, le, entry(node, TAG.Compression), shorts([P.packed], le));
		if (P.float && P.bits !== 32) write(out, le, entry(node, TAG.BitsPerSample), shorts(Array(P.planes).fill(32), le));
		if (P.packed === 1 && P.photometric === YCBCR) write(out, le, entry(node, TAG.Photometric), shorts([RGB], le));
	}
	const raw = nodes.find(node => node.get(TAG.NewSubfileType, 0) === 0 && node.chunks && [CFA, LINEAR_RAW].includes(node.get(TAG.Photometric)));
	const main = changes.find(change => change.node === raw);
	if (main) {
		const {P, data} = main, linear = raw.tag(TAG.LinearizationTable), small = P.bits === 8 || !P.float && linear && linear.count > 0 && linear.count <= 256;
		let digest = cellsDigest(data, P.width, P.height, P.planes, P.float ? 4 : small ? 1 : 2);
		const mask = changes.find(change => change.P.type === MASK);
		if (mask) digest = md5(join([digest, cellsDigest(mask.data, mask.P.width, mask.P.height, mask.P.planes, mask.P.bits === 8 ? 1 : 2)]));
		else if (nodes.some(node => node.get(TAG.NewSubfileType) === MASK)) throw refused('This DNG has a transparency mask the converter cannot put in its checksum.');
		for (const node of [tiff.ifd0, raw]) if (node.tag(TAG.NewRawImageDigest)) write(out, le, entry(node, TAG.NewRawImageDigest), digest);
	}
	const newest = nodes.reduce((most, node) => node.tags.reduce((m, tag) => Math.max(m, SINCE[tag.code] || 0), most), 4);
	for (const [code, minor] of [[TAG.DNGVersion, newest], [TAG.DNGBackwardVersion, 4]]) {
		const tag = tiff.ifd0.tag(code);
		if (tag && (tag.bytes[0] > 1 || tag.bytes[1] > minor)) write(out, le, entry(tiff.ifd0, code), Uint8Array.of(1, minor, 0, 0));
	}
	for (const {node} of changes) drop(out, le, of(node.at), gone(node));
	signal?.throwIfAborted();
	progress(0.92);
	await checked(out, tiff, changes, signal);
	progress(1);
	const big = changes.find(change => change === main) || changes[0];
	return {bytes: out, before: bytes.length, width: big.P.width, height: big.P.height, lossy: main ? main.lossy : big.lossy,
		pictures: changes.map(({node, P, lossy}) => ({width: P.width, height: P.height, type: P.type, photometric: P.photometric, compression: P.packed, lossy}))};
}

async function checked(out, tiff, changes, signal) {
	const wrong = () => Object.assign(new Error('The DNG did not hold the same picture'), {code: 'JXL_CHECK'});
	const made = tiffOf(out), a = everyDirectory(tiff), b = everyDirectory(made), free = new Set([TAG.Compression, TAG.BitsPerSample, TAG.Photometric, TAG.DNGVersion, TAG.DNGBackwardVersion, TAG.NewRawImageDigest,
		TAG.StripOffsets, TAG.StripByteCounts, TAG.TileOffsets, TAG.TileByteCounts, TAG.SubIFDs, TAG.ExifIFD, TAG.GPSIFD, TAG.InteropIFD, TAG.JPEGInterchangeFormat, TAG.ExtraCameraProfiles]);
	if (a.length !== b.length) throw wrong();
	for (let i = 0; i < a.length; i++) {
		const x = a[i], y = b[i], change = changes.find(each => each.node === x);
		const want = x.tags.filter(tag => !(change && gone(x).includes(tag.code)));
		if (want.length !== y.tags.length || want.some((tag, k) => y.tags[k].code !== tag.code || y.tags[k].count !== tag.count || !free.has(tag.code) && !equal(tag.bytes, y.tags[k].bytes))) throw wrong();
		if (!!x.jpeg !== !!y.jpeg || x.jpeg && !equal(x.jpeg, y.jpeg) || x.chunks?.length !== y.chunks?.length) throw wrong();
		if (!change) { if (x.chunks?.some((chunk, k) => !equal(chunk, y.chunks[k]))) throw wrong(); continue; }
		const {P, data} = change;
		for (let k = 0; k < y.chunks.length; k++) {
			signal?.throwIfAborted();
			const {samples} = piece(data, x, P, k);
			if (P.packed === 7) { if (!equal(losslessJpeg(y.chunks[k], samples.length), samples)) throw wrong(); }
			else if (!equal(new Uint8Array(y.chunks[k]), packed({samples}, P, tiff.le))) throw wrong();
		}
	}
}
