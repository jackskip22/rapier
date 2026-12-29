// SPDX-License-Identifier: AGPL-3.0-only
import {cleanTag, MAP_TAGS, jpegWithoutPlace} from './place.mjs';
import {TAG, JXL, CFA, refused, tiffOf, rawDirectory, layoutOf, readRaw, jxlTile, interleaved, tilesDigest, md5, long, written, directories, placing, PLACED, pointers, equal} from './dng-core.mjs';

export {md5};

const TILE = 1024;

export function isDng(bytes) {
	try { return !!tiffOf(bytes).ifd0.tag(TAG.DNGVersion); } catch (_) { return false; }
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
function asWritten(tiff, node, raw) {
	const of = code => (tiff.ifd0.tag(code) || node.tag(code))?.bytes, fresh = of(TAG.NewRawImageDigest), old = of(TAG.RawImageDigest), blank = digest => !digest || digest.every(byte => !byte);
	if (tiff.top.some(top => [top, ...top.subs.flat()].some(each => each.get(254) === 4))) return true;
	if (!blank(fresh)) { const table = node.tag(50712); return equal(fresh, newRawDigest(table && table.count <= 256 ? {...raw, bits: 8} : raw)); }
	return blank(old) || equal(old.subarray(4), rawDigest(raw).subarray(4));
}
function rawDigest({data}) {
	const words = new Uint8Array(data.length * 2);
	for (let i = 0; i < data.length; i++) { words[i * 2] = data[i] & 0xFF; words[i * 2 + 1] = data[i] >> 8; }
	return md5(words);
}


const short = (code, values, le) => { const b = new Uint8Array(values.length * 2), v = new DataView(b.buffer); values.forEach((x, i) => v.setUint16(i * 2, x, le)); return {code, type: 3, count: values.length, bytes: b}; };
const float = (code, value, le) => { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, value, le); return {code, type: 11, count: 1, bytes: b}; };
const version = (node, code, least) => {
	const was = [...(node.tag(code)?.bytes || [1, 0, 0, 0])], newer = was.findIndex((v, i) => v !== least[i]);
	return {code, type: 1, count: 4, bytes: Uint8Array.from(newer >= 0 && was[newer] > least[newer] ? was : least)};
};

function exchanged(bytes, tiff, raw) {
	const {le} = tiff, place = placing(tiff, raw, raw.chunks.reduce((sum, chunk) => sum + chunk.length + (chunk.length & 1), 0));
	if (!place || directories(tiff).some(node => node.tags.some(tag => PLACED.has(tag.code) && tag.bytes.length > 4 && place.of(tag.from) !== tag.from))) return null;
	raw.set(long(TAG.TileOffsets, raw.chunks.map(() => 0), le)); raw.set(long(TAG.TileByteCounts, raw.chunks.map(chunk => chunk.length), le));
	const all = directories(tiff), view = v => new DataView(v.buffer, v.byteOffset, v.byteLength);
	const anew = new Set(all.filter(node => node === raw || node.tags.some(tag => tag.from === undefined && !node.was?.get(tag.code))));
	const out = [], at = new Map();
	let cursor = place.end + (place.end & 1);
	const later = part => { const o = cursor; out.push([o, part]); cursor += part.length + (part.length & 1); return o; };
	let tile = place.first; const tiles = raw.chunks.map(chunk => { const o = tile; tile += chunk.length + (chunk.length & 1); return o; });
	for (const node of anew) { at.set(node, cursor); cursor += 6 + node.tags.length * 12; cursor += cursor & 1; }
	const where = node => at.get(node) ?? place.of(node.at);
	const whole = new Uint8Array(place.end), edit = view(whole);
	place.copy(bytes, whole); raw.chunks.forEach((chunk, k) => whole.set(chunk, tiles[k]));
	const kept = (node, tag) => {
		const list = {[TAG.SubIFDs]: node.subs.map(sub => sub[0]), [TAG.ExifIFD]: node.exif && [node.exif], [TAG.GPSIFD]: node.gps && [node.gps], [TAG.InteropIFD]: node.interop && [node.interop]}[tag.code];
		if (list && list.length === tag.count) return long(tag.code, list.map(where), le, tag.type).bytes;
		if (node === raw && tag.code === TAG.TileOffsets) return long(tag.code, tiles, le).bytes;
		if (node !== raw && node.chunks && tag.code === (node.tiled ? TAG.TileOffsets : TAG.StripOffsets)) return (tag.type === 3 ? short : long)(tag.code, node.spans.map(([from]) => place.of(from)), le).bytes;
		if (tag.code === TAG.ExtraCameraProfiles) return long(tag.code, node.all(tag.code).map(place.of), le, tag.type).bytes;
		if (node.jpeg && tag.code === TAG.JPEGInterchangeFormat) return long(tag.code, [place.of(node.jpeg.byteOffset - bytes.byteOffset)], le).bytes;
		return tag.bytes;
	};
	for (const node of all) {
		const value = tag => kept(node, tag), next = node.next ? where(node.next) : 0;
		if (!anew.has(node)) {
			for (const tag of node.tags) {
				const from = tag.from ?? node.was.get(tag.code).from, entry = place.of(tag.entry ?? node.was.get(tag.code).entry);
				if (tag.bytes.length > 4) edit.setUint32(entry + 8, place.of(from), le);
				whole.set(value(tag), tag.bytes.length > 4 ? place.of(from) : entry + 8);
			}
			edit.setUint32(place.of(node.at) + 2 + node.tags.length * 12, next, le);
			continue;
		}
		const block = new Uint8Array(6 + node.tags.length * 12), v = view(block);
		v.setUint16(0, node.tags.length, le);
		node.tags.forEach((tag, i) => {
			const p = 2 + i * 12, made = value(tag), from = tag.from ?? node.was?.get(tag.code)?.from;
			v.setUint16(p, tag.code, le); v.setUint16(p + 2, tag.type, le); v.setUint32(p + 4, tag.count, le);
			if (made.length <= 4) block.set(made, p + 8);
			else if (from !== undefined) { whole.set(made, place.of(from)); v.setUint32(p + 8, place.of(from), le); }
			else v.setUint32(p + 8, later(made), le);
		});
		v.setUint32(2 + node.tags.length * 12, next, le);
		out.push([at.get(node), block]);
	}
	edit.setUint32(4, where(tiff.ifd0), le);
	const made = new Uint8Array(cursor);
	made.set(whole);
	for (const [o, part] of out) made.set(part, o);
	return made;
}

function wroteAll(tiff, made) {
	const a = directories(tiff), b = directories(tiffOf(made));
	return a.length === b.length && a.every((x, i) => x.tags.length === b[i].tags.length && x.tags.every((t, k) => { const other = b[i].tags[k]; return other.code === t.code && other.type === t.type && other.count === t.count && (pointers.has(t.code) || equal(other.bytes, t.bytes)); })
		&& x.chunks?.length === b[i].chunks?.length && !x.chunks?.some((chunk, k) => !equal(chunk, b[i].chunks[k])) && !!x.jpeg === !!b[i].jpeg && (!x.jpeg || equal(x.jpeg, b[i].jpeg)));
}

const side = n => Math.ceil(Math.ceil(n / Math.ceil(n / TILE)) / 16) * 16;


export async function toJxlDng(bytes, {codec, effort = 7, location = true, signal, progress = () => {}, sample = 0} = {}) {
	const tiff = tiffOf(bytes), node = rawDirectory(tiff), {le} = tiff;
	const located = !location && withoutLocation(tiff);
	const raw = await readRaw(node, le, codec, signal);
	if (!asWritten(tiff, node, raw)) throw refused('This DNG is damaged: its raw data is not what its own checksum says.');
	const {width, height, planes, bits} = raw;
	const [rows, cols] = node.get(TAG.Photometric) === CFA ? (node.all(TAG.CFARepeatPatternDim).length === 2 ? node.all(TAG.CFARepeatPatternDim) : [2, 2]) : [1, 1];
	const stored = rows > 1 || cols > 1 ? interleaved(raw.data, width, height, planes, rows, cols, true) : raw.data;
	const tw = side(width), th = side(height), across = Math.ceil(width / tw), down = Math.ceil(height / th), chunks = [];
	const beside = codec.lanes?.() || 1, running = new Set(), parts = [];
	let failed = null;
	const tile = new stored.constructor(tw * th * planes), few = Math.min(sample, across * down), some = few && new Set(Array.from({length: few}, (_, i) => Math.floor((i + .5) * across * down / few)));
	for (let ty = 0; ty < down; ty++) for (let tx = 0; tx < across; tx++) {
		signal?.throwIfAborted();
		if (some && !some.has(ty * across + tx)) continue;
		for (let r = 0; r < th; r++) {
			const y = Math.min(ty * th + r, height - 1);
			for (let c = 0; c < tw; c++) {
				const x = Math.min(tx * tw + c, width - 1), from = (y * width + x) * planes, to = (r * tw + c) * planes;
				for (let p = 0; p < planes; p++) tile[to + p] = stored[from + p];
			}
		}
		const at = chunks.push(null) - 1, tell = value => { parts[at] = Math.max(0, Math.min(1, value)); progress(parts.reduce((sum, part) => sum + part, 0) / (across * down) * 0.9); };
		const job = encodeTile(tile, tw, th, planes, bits, effort, codec, {signal, progress: tell}).then(chunk => { chunks[at] = chunk; tell(1); }, error => { failed ||= {error}; }).finally(() => running.delete(job));
		running.add(job);
		while (running.size >= beside) await Promise.race(running);
		if (failed) break;
	}
	await Promise.all(running);
	if (failed) throw failed.error;
	if (some) return {about: Math.round(bytes.length - node.chunks.reduce((sum, chunk) => sum + chunk.length, 0) + chunks.reduce((sum, chunk) => sum + chunk.length, 0) / few * across * down)};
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
	for (const n of [tiff.ifd0, node]) if (n.tag(TAG.NewRawImageDigest) || n.tag(TAG.RawImageDigest)) n.set({code: TAG.NewRawImageDigest, type: 1, count: 16, bytes: tilesDigest(chunks)});
	if (!location && directories(tiff).some(each => each.tag(TAG.ExtraCameraProfiles))) throw refused('This DNG has camera profiles the converter would lose. Keep the location to convert it.', 'JXL_UNSUPPORTED');
	const made = location ? exchanged(bytes, tiff, node) : written(tiff);
	if (!made) throw refused('This DNG is laid out in a way the converter would have to change.', 'JXL_UNSUPPORTED');
	if (!wroteAll(tiff, made)) throw Object.assign(new Error('The JPEG XL DNG did not hold every tag and preview'), {code: 'JXL_CHECK'});
	progress(0.92);
	const check = tiffOf(made), kept = rawDirectory(check), L = layoutOf(kept, true), wrong = () => Object.assign(new Error('The JPEG XL DNG did not hold the same raw values'), {code: 'JXL_CHECK'});
	if (L.width !== width || L.height !== height || L.planes !== planes || L.compression !== JXL || kept.get(TAG.RowInterleaveFactor, 1) !== rows || kept.get(TAG.ColumnInterleaveFactor, 1) !== cols) throw wrong();
	const ys = Array.from({length: height}), xs = Array.from({length: width}); for (const [list, n, f] of [[ys, height, rows], [xs, width, cols]]) { let k = 0; for (let first = 0; first < f; first++) for (let v = first; v < n; v += f) list[k++] = v; }
	for (let ty = 0; ty < L.down; ty++) for (let tx = 0; tx < L.across; tx++) {
		signal?.throwIfAborted();
		const w = L.tileWidth, x0 = tx * w, y0 = ty * L.tileHeight, cw = Math.min(w, width - x0), ch = Math.min(L.tileHeight, height - y0), samples = await jxlTile(kept.chunks[ty * L.across + tx], w, L.tileHeight, L, codec, signal);
		for (let r = 0; r < ch; r++) for (let c = 0; c < cw; c++) for (let p = 0; p < planes; p++) if (samples[(r * w + c) * planes + p] !== raw.data[(ys[y0 + r] * width + xs[x0 + c]) * planes + p]) throw wrong();
	}
	progress(1);
	return {bytes: made, before: bytes.length, width, height, located, raw};
}

function withoutLocation(tiff) {
	let removed = false;
	for (const node of directories(tiff)) {
		if (node.gps) { node.gps = null; node.drop(TAG.GPSIFD); removed = true; }
		for (const tag of [...node.tags]) {
			const copy = tag.bytes?.slice();
			if (MAP_TAGS.includes(tag.code)) { node.drop(tag.code); removed = true; }
			else if (copy && cleanTag(tag.code, copy, copy, tag.from, tiff.le)) { node.set({...tag, bytes: copy}); removed = true; }
		}
		const jpegs = node.chunks?.length === 1 && node.chunks[0][0] === 0xFF && node.chunks[0][1] === 0xD8 ? node.chunks : [];
		for (const [k, jpeg] of jpegs.entries()) { const clean = jpegWithoutPlace(jpeg); if (clean.removed) { jpegs[k] = clean.bytes; removed = true; } }
		if (node.jpeg) { const clean = jpegWithoutPlace(node.jpeg); if (clean.removed) { node.jpeg = clean.bytes; removed = true; } }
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
