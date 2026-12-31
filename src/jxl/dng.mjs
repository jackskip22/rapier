// SPDX-License-Identifier: AGPL-3.0-only
import {cleanTag, MAP_TAGS, jpegWithoutPlace} from './place.mjs';
import {TAG, JXL, CFA, refused, tiffOf, rawDirectory, layoutOf, readRaw, jxlTile, tilesDigest, md5, long, written, directories, placing, PLACED, pointers, equal} from './dng-core.mjs';

export {md5};

const TILE = 1024;

export function isDng(bytes) {
	try { return !!tiffOf(bytes).ifd0.tag(TAG.DNGVersion); } catch (_) { return false; }
}


const LOSSY_EFFORT = 5;
async function encodeTile(samples, w, h, planes, bits, {effort, quality}, codec, work) {
	const n = w * h, data = new (bits === 8 ? Uint8Array : Uint16Array)(n * 4), opaque = bits === 8 ? 0xFF : 0xFFFF;
	for (let i = 0; i < n; i++) {
		const s = i * planes, d = i * 4;
		data[d] = samples[s]; data[d + 1] = samples[s + (planes === 3 ? 1 : 0)]; data[d + 2] = samples[s + (planes === 3 ? 2 : 0)]; data[d + 3] = opaque;
	}
	if (quality < 100) {
		const made = bare(await codec('encode', {data, width: w, height: h, bitDepth: 16, colorSpace: 'srgb', transferFunction: 'srgb'}, {fidelity: {quality}, effort: Math.min(effort, LOSSY_EFFORT)}, work));
		const single = planes === 1 ? inGray(made) : made;
		if (single) return single;
	}
	const colors = planes === 1 ? {colorEncoding: {space: 'gray', whitePoint: 'd65', transferFunction: 'linear'}} : {colorSpace: 'srgb', transferFunction: 'linear'};
	return bare(await codec('encode', {data, width: w, height: h, ...bits > 8 && {bitDepth: 16}, ...colors}, {fidelity: 'exact', effort}, work));
}

function inGray(stream) {
	let at = 16;
	const out = [], bit = () => stream[at >> 3] >> (at++ & 7) & 1, take = n => { let value = 0; for (let i = 0; i < n; i++) { const b = bit(); out.push(b); value += b * 2 ** i; } return value; };
	const must = (n, value) => { if (take(n) !== value) throw Object.assign(new Error('The encoder wrote a header the DNG cannot say is gray'), {code: 'JXL_TARGET'}); };
	const length = small => take(small ? 5 : [9, 13, 18, 30][take(2)]), small = take(1);
	length(small); if (!take(3)) length(small);
	must(1, 0);
	const extra = take(1);
	if (extra) must(6, 0);
	must(1, 0); if (take(2) === 3) take(6);
	take(1); must(2, 0);
	if (!take(1)) return null;
	must(1, 1); out.pop(); out.push(0, 0, 1, 0, 1, 0, 0, 0, 1, 1, 1, 0, 1, 1, 0);
	if (extra) must(1, 1);
	must(2, 0); must(1, 1);
	const head = new Uint8Array(2 + Math.ceil(out.length / 8)); head.set(stream.subarray(0, 2));
	out.forEach((b, i) => { head[2 + (i >> 3)] |= b << (i & 7); });
	const rest = stream.subarray(Math.ceil(at / 8)), whole = new Uint8Array(head.length + rest.length);
	whole.set(head); whole.set(rest, head.length);
	return whole;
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

const SPOT = 32, OFF = 3000;
const mosaicOf = node => node.get(TAG.Photometric) !== CFA ? [1, 1] : node.all(TAG.CFARepeatPatternDim).length === 2 ? node.all(TAG.CFARepeatPatternDim) : [2, 2];
const side = n => Math.ceil(Math.ceil(n / Math.ceil(n / TILE)) / 16) * 16;


const LINEARIZATION = 50712, light = code => code / 16 + code ** 3 * 15 / 16;
function numbers(node, code, le) {
	const tag = node.tag(code);
	if (tag?.type !== 5) return node.all(code);
	const view = new DataView(tag.bytes.buffer, tag.bytes.byteOffset);
	return Array.from({length: tag.count}, (_, i) => view.getUint32(i * 8, le) / view.getUint32(i * 8 + 4, le));
}
function curved(node, {data, bits}, le) {
	const own = node.all(LINEARIZATION), linear = value => own.length ? own[Math.min(own.length - 1, value)] : value;
	const black = numbers(node, 50714, le), low = black.length ? Math.min(...black) : 0;
	const white = numbers(node, 50717, le);
	let top = white.length ? Math.max(...white) : own.length ? 65535 : (1 << bits) - 1;
	for (let i = 0; i < data.length; i++) { const value = linear(data[i]); if (value > top) top = value; }
	let under = 0;
	for (let step = 1 / 2; step > 1e-7; step /= 2) if (light(under + step) <= low / (top - low)) under += step;
	const table = Uint16Array.from({length: 65536}, (_, code) => Math.max(0, Math.min(65535, Math.round(low + (top - low) * light(code / 65535 * (1 + under) - under)))));
	const codes = new Uint16Array(top + 1);
	for (let value = 0, at = 0; value <= top; value++) {
		while (at < 65535 && table[at + 1] <= value) at++;
		let from = at;
		while (from && table[from - 1] === value) from--;
		codes[value] = table[at] === value ? from + at >> 1 : at < 65535 && table[at + 1] - value < value - table[at] ? at + 1 : at;
	}
	const values = data instanceof Uint16Array ? data : new Uint16Array(data.length);
	for (let i = 0; i < data.length; i++) values[i] = codes[linear(data[i])];
	return {values, table};
}


export async function toJxlDng(source, {codec, effort = 7, quality = 100, location = true, signal, progress = () => {}, sample = 0} = {}) {
	const bytes = source.tiff ? null : source, tiff = source.tiff || tiffOf(bytes), node = source.node || rawDirectory(tiff), {le} = tiff;
	const located = !location && withoutLocation(tiff);
	const raw = source.raw || await readRaw(node, le, codec, signal);
	if (bytes && !asWritten(tiff, node, raw)) throw refused('This DNG is damaged: its raw data is not what its own checksum says.');
	const {width, height, planes} = raw, exact = quality >= 100, {values, table} = exact ? {values: raw.data} : curved(node, raw, le), bits = exact ? raw.bits : 16;
	const [rows, cols] = mosaicOf(node);
	const coded = exact ? 100 : rows > 1 || cols > 1 ? (100 + quality) / 2 : quality;
	const tw = side(width), th = side(height), across = Math.ceil(width / tw), down = Math.ceil(height / th), chunks = [];
	const beside = codec.lanes?.() || 1, running = new Set(), parts = [];
	let failed = null;
	const cut = cutter(values, {width, height, planes, rows, cols}, tw, th), few = Math.min(sample, across * down), some = few && new Set(Array.from({length: few}, (_, i) => Math.floor((i + .5) * across * down / few)));
	for (let ty = 0; ty < down; ty++) for (let tx = 0; tx < across; tx++) {
		signal?.throwIfAborted();
		if (some && !some.has(ty * across + tx)) continue;
		const at = chunks.push(null) - 1, tell = value => { parts[at] = Math.max(0, Math.min(1, value)); progress(parts.reduce((sum, part) => sum + part, 0) / (across * down) * 0.95); };
		const tile = cut(tx, ty), job = (async () => {
			const chunk = await encodeTile(tile, tw, th, planes, bits, {effort, quality: coded}, codec, {signal, progress: value => tell(value * 0.8)});
			if (!some && !agrees(await jxlTile(chunk, tw, th, {bits, planes}, codec, signal, {lane: false}), tile, tw, Math.min(tw, width - tx * tw), Math.min(th, height - ty * th), planes, exact)) throw wrong();
			chunks[at] = chunk; tell(1);
		})().catch(error => { failed ||= {error}; }).finally(() => running.delete(job));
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
	node.set(float(TAG.JXLDistance, exact ? 0 : 0.1 + (100 - coded) * 0.09, le));
	if (!exact) { node.set(short(LINEARIZATION, table, le)); node.set(short(TAG.BitsPerSample, Array(planes).fill(16), le)); }
	node.set(long(TAG.JXLEffort, [Math.min(exact ? 9 : LOSSY_EFFORT, Math.max(1, effort))], le));
	node.chunks = chunks; node.tiled = true;
	for (const n of [tiff.ifd0, node]) if (n.tag(TAG.NewRawImageDigest) || n.tag(TAG.RawImageDigest)) n.set({code: TAG.NewRawImageDigest, type: 1, count: 16, bytes: tilesDigest(chunks)});
	if (!exact) for (const n of [tiff.ifd0, node]) if (n.tag(TAG.RawImageDigest)) n.set({code: TAG.RawImageDigest, type: 1, count: 16, bytes: new Uint8Array(16)});
	if (!location && directories(tiff).some(each => each.tag(TAG.ExtraCameraProfiles))) throw refused('This DNG has camera profiles the converter would lose. Keep the location to convert it.', 'JXL_UNSUPPORTED');
	const made = location && bytes ? exchanged(bytes, tiff, node) : written(tiff);
	if (!made) throw refused('This DNG is laid out in a way the converter would have to change.', 'JXL_UNSUPPORTED');
	if (!wroteAll(tiff, made)) throw Object.assign(new Error('The JPEG XL DNG did not hold every tag and preview'), {code: 'JXL_CHECK'});
	laidOut(rawDirectory(tiffOf(made)), {width, height, planes, bits, rows, cols});
	progress(1);
	return {bytes: made, before: bytes?.length ?? source.before, width, height, located, exact, ...exact && {raw}};
}

const wrong = () => Object.assign(new Error('The JPEG XL DNG did not hold the same raw values'), {code: 'JXL_CHECK'});

function cutter(values, {width, height, planes, rows, cols}, tw, th) {
	const [ys, xs] = [[height, rows], [width, cols]].map(([n, f]) => { const list = new Int32Array(n); let k = 0; for (let first = 0; first < f; first++) for (let v = first; v < n; v += f) list[k++] = v; return list; });
	return (tx, ty) => {
		const tile = new values.constructor(tw * th * planes);
		for (let r = 0; r < th; r++) {
			const y = ys[Math.min(ty * th + r, height - 1)] * width;
			for (let c = 0; c < tw; c++) {
				const from = (y + xs[Math.min(tx * tw + c, width - 1)]) * planes, to = (r * tw + c) * planes;
				for (let p = 0; p < planes; p++) tile[to + p] = values[from + p];
			}
		}
		return tile;
	};
}

function agrees(samples, tile, w, cw, ch, planes, exact) {
	const spot = exact ? 1 : SPOT;
	for (let top = 0; top < ch; top += spot) for (let left = 0; left < cw; left += spot) for (let p = 0; p < planes; p++) {
		let sum = 0;
		const down = Math.min(top + spot, ch), right = Math.min(left + spot, cw);
		for (let r = top; r < down; r++) for (let c = left; c < right; c++) sum += samples[(r * w + c) * planes + p] - tile[(r * w + c) * planes + p];
		if (Math.abs(sum) > (exact ? 0 : OFF) * (down - top) * (right - left)) return false;
	}
	return true;
}

function laidOut(node, {width, height, planes, bits, rows, cols}) {
	const L = layoutOf(node, true);
	if (L.width !== width || L.height !== height || L.planes !== planes || L.bits !== bits || L.compression !== JXL || node.get(TAG.RowInterleaveFactor, 1) !== rows || node.get(TAG.ColumnInterleaveFactor, 1) !== cols) throw wrong();
	return L;
}

async function holds(made, picture, codec, signal) {
	const node = rawDirectory(made), L = laidOut(node, picture), {values, width, height, planes, exact} = picture;
	const cut = cutter(values, picture, L.tileWidth, L.tileHeight);
	for (let ty = 0; ty < L.down; ty++) for (let tx = 0; tx < L.across; tx++) {
		signal?.throwIfAborted();
		const samples = await jxlTile(node.chunks[ty * L.across + tx], L.tileWidth, L.tileHeight, L, codec, signal);
		if (!agrees(samples, cut(tx, ty), L.tileWidth, Math.min(L.tileWidth, width - tx * L.tileWidth), Math.min(L.tileHeight, height - ty * L.tileHeight), planes, exact)) throw wrong();
	}
}

export async function madeOf(made, source, {codec, quality = 100, location = true, signal} = {}) {
	const tiff = tiffOf(source), node = rawDirectory(tiff), to = tiffOf(made), {le} = tiff, exact = quality >= 100;
	if (!location) withoutLocation(tiff);
	const CHANGED = new Set([TAG.DNGVersion, TAG.DNGBackwardVersion, TAG.NewRawImageDigest, ...exact ? [] : [TAG.RawImageDigest]]);
	const RAW = new Set([TAG.Compression, TAG.Predictor, TAG.StripOffsets, TAG.StripByteCounts, TAG.RowsPerStrip, TAG.PlanarConfiguration, TAG.TileWidth, TAG.TileLength, TAG.TileOffsets, TAG.TileByteCounts, ...exact ? [] : [TAG.BitsPerSample, LINEARIZATION]]);
	const from = directories(tiff), all = directories(to), same = from.length === all.length && from.every((x, i) => x.tags.every(tag => {
		if (CHANGED.has(tag.code) || x === node && RAW.has(tag.code)) return true;
		const other = all[i].tag(tag.code);
		return other?.type === tag.type && other.count === tag.count && (pointers.has(tag.code) || equal(other.bytes, tag.bytes));
	}) && (x === node || !x.chunks || x.chunks.length === all[i].chunks?.length && x.chunks.every((chunk, k) => equal(chunk, all[i].chunks[k]))) && (!x.jpeg || !!all[i].jpeg && equal(x.jpeg, all[i].jpeg)));
	if (!same || to.le !== le) return false;
	const raw = await readRaw(node, le, codec, signal), [rows, cols] = mosaicOf(node), {values, table} = exact ? {values: raw.data} : curved(node, raw, le);
	if (table && !equal(rawDirectory(to).all(LINEARIZATION), table)) return false;
	try { await holds(to, {...raw, values, bits: exact ? raw.bits : 16, rows, cols, exact}, codec, signal); }
	catch (error) { if (error.code === 'JXL_CHECK') return false; throw error; }
	return true;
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
