// SPDX-License-Identifier: AGPL-3.0-only
import {TAG, CFA, directory, long, written} from './dng-core.mjs';

const unread = () => Object.assign(new Error('Camera RAW not read'), {code: 'IMAGE_UNSUPPORTED'});

export function unpack(bytes, part) {
	const at = part._malloc(bytes.length);
	if (!at) return null;
	try {
		part.HEAPU8.set(bytes, at);
		if (part._raw_open(at, bytes.length)) return null;
		const about = JSON.parse(part.UTF8ToString(part._raw_about()));
		if (!part._raw_values()) return null;
		const length = part._raw_preview(), preview = length ? part.HEAPU8.slice(part._raw_preview_bytes(), part._raw_preview_bytes() + length) : null;
		const from = part._raw_values(), values = new Uint16Array(part.HEAPU8.slice(from, from + about.rawWidth * about.rawHeight * 2).buffer);
		return {about, values, preview};
	} finally { part._raw_close(); part._free(at); }
}


const word = (b, at) => (b[at] << 24 | b[at + 1] << 16 | b[at + 2] << 8 | b[at + 3]) >>> 0;
const named = (b, at, name) => [...name].every((c, i) => b[at + i] === c.charCodeAt(0));

function directoryOf(bytes, at) {
	const le = bytes[0] === 0x49, view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), tags = [];
	if (at === undefined) at = view.getUint32(4, le);
	if (!(at >= 8 && at + 2 <= bytes.length)) throw unread();
	for (let i = 0, count = view.getUint16(at, le); i < count && at + 14 + i * 12 <= bytes.length; i++) {
		const e = at + 2 + i * 12, type = view.getUint16(e + 2, le), n = view.getUint32(e + 4, le), size = n * ([0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4][type] || 0);
		const from = size <= 4 ? e + 8 : view.getUint32(e + 8, le);
		if (size && from + size <= bytes.length) tags.push({code: view.getUint16(e, le), type, count: n, from, bytes: bytes.slice(from, from + size)});
	}
	const end = at + 2 + view.getUint16(at, le) * 12;
	return {at, end, next: end + 4 <= bytes.length ? view.getUint32(end, le) : 0, tags, tag: code => tags.find(t => t.code === code) || null};
}

function under(bytes, node, code) {
	const tag = node.tag(code);
	return tag?.bytes.length === 4 ? directoryOf(bytes, new DataView(tag.bytes.buffer).getUint32(0, bytes[0] === 0x49)) : null;
}

const numbersOf = (bytes, tag) => tag ? Array.from({length: tag.count}, (_, i) => { const view = new DataView(tag.bytes.buffer), le = bytes[0] === 0x49; return tag.type === 3 ? view.getUint16(i * 2, le) : view.getUint32(i * 4, le); }) : [];
const part = (bytes, from, length) => { if (from + length > bytes.length) throw unread(); return bytes.slice(from, from + length); };

function shown(jpeg) {
	const found = {}, XMP = 'http://ns.adobe.com/xap/1.0/\0';
	for (let at = 2; at + 40 < jpeg.length && jpeg[at] === 0xFF && jpeg[at + 1] !== 0xDA; at += 2 + (jpeg[at + 2] << 8 | jpeg[at + 3])) {
		const own = jpeg.subarray(at + 4, at + 2 + (jpeg[at + 2] << 8 | jpeg[at + 3]));
		if (jpeg[at + 1] !== 0xE1) continue;
		if (named(own, 0, 'Exif')) found.exif ||= own.subarray(6);
		if (named(own, 0, XMP)) found.xmp ||= own.slice(XMP.length);
	}
	return found.exif ? withXmp(said(found.exif), found.xmp) : null;
}
const withXmp = (camera, xmp) => { if (xmp && !camera.ifd0.tag(700)) camera.ifd0.tags.push({code: 700, type: 1, count: xmp.length, bytes: xmp}); return camera; };

function rawIn(bytes, ifd0) {
	const all = [ifd0], seen = new Set([ifd0.at]), add = at => { if (at && !seen.has(at)) { seen.add(at); try { all.push(directoryOf(bytes, at)); } catch {   } } };
	for (let i = 0; i < all.length && all.length < 32; i++) { numbersOf(bytes, all[i].tag(TAG.SubIFDs)).forEach(add); add(all[i].next); }
	const held = node => Math.max(...[TAG.StripByteCounts, TAG.TileByteCounts].map(code => numbersOf(bytes, node.tag(code)).reduce((sum, n) => sum + n, 0)));
	return all.reduce((most, node) => held(node) > held(most) ? node : most);
}

function entries(bytes, tags) {
	const out = new Uint8Array(tags.reduce((sum, tag) => sum + 8 + tag.bytes.length, 4)), view = new DataView(out.buffer);
	out.set(bytes.subarray(0, 2)); view.setUint16(2, tags.length);
	let at = 4;
	for (const {code, type, count, bytes: value} of tags) { view.setUint16(at, code); view.setUint16(at + 2, type); view.setUint32(at + 4, count); out.set(value, at + 8); at += 8 + value.length; }
	return out;
}

function olympus(bytes, note) {
	let end = note.from + note.bytes.length;
	const reach = (at, deeper) => { for (const tag of directoryOf(bytes, at).tags) if (tag.code !== 0x0100) { end = Math.max(end, tag.from + tag.bytes.length); if (deeper && tag.code >= 0x2010 && tag.code <= 0x5000 && tag.type === 7) reach(tag.from, false); } };
	reach(note.from + 8, true);
	return {from: note.from, bytes: bytes.slice(note.from, end)};
}

function sony(bytes, ifd0, note) {
	const tag = ifd0.tag(50740);
	if (tag?.bytes.length !== 4) return [];
	const [at] = numbersOf(bytes, {...tag, type: 4, count: 1});
	if (named(bytes, at, '\0MRI')) return [['MRI ', part(bytes, at, 8 + numbersOf(bytes, {type: 4, count: 1, bytes: bytes.slice(at + 4, at + 8)})[0])]];
	const node = directoryOf(bytes, at);
	const [from] = numbersOf(bytes, node.tag(0x7200)), [length] = numbersOf(bytes, node.tag(0x7201));
	const end = Math.max(node.end + 4, ...node.tags.map(tag => tag.from + tag.bytes.length), from && length ? from + length : 0);
	const out = new Uint8Array(6 + end - at);
	out.set(bytes.subarray(0, 2)); new DataView(out.buffer).setUint32(2, at); out.set(part(bytes, at, end - at), 6);
	const [hidden, size] = numbersOf(bytes, note && directoryOf(bytes, note.from).tag(0x2044));
	return [['SR2 ', out], ...hidden && size ? [['Hidn', part(bytes, hidden, size)]] : []];
}

function said(bytes) {
	if (named(bytes, 0, 'FUJIFILMCCD-RAW')) {
		const camera = shown(bytes.subarray(word(bytes, 84), word(bytes, 84) + word(bytes, 88)));
		if (!camera) throw unread();
		const tables = [[92, 96], [120, 124]].map(([at, length]) => [word(bytes, at), word(bytes, length)]).filter(([at, length]) => at && length);
		const beside = new Uint8Array(6 + 144 + tables.reduce((sum, [, length]) => sum + 4 + length, 4)), view = new DataView(beside.buffer);
		beside.set([0x4D, 0x4D]); view.setUint32(2, 144); beside.set(bytes.subarray(16, 160), 6);
		let to = 150;
		for (const [at, length] of tables) { view.setUint32(to, length); beside.set(part(bytes, at, length), to + 4); to += 4 + length; }
		const head = bytes.subarray(word(bytes, 100), word(bytes, 100) + word(bytes, 104));
		const picture = head[0] === 0x49 && head[1] === 0x49 && under(head, directoryOf(head), 0xF000);
		return {...camera, own: picture?.tags || [], head, beside: [['RAF ', beside]]};
	}
	if (named(bytes, 4, 'ftypcrx ')) {
		const box = {}, beside = [];
		let note = null, xmp = null, track = {};
		const walk = (from, to) => {
			for (let at = from; at + 8 <= to;) {
				let size = word(bytes, at), head = 8;
				if (size === 1) { size = word(bytes, at + 8) * 2 ** 32 + word(bytes, at + 12); head = 16; }
				if (size < head || at + size > to) break;
				if (['moov', 'mdia', 'minf', 'stbl'].some(name => named(bytes, at + 4, name))) walk(at + head, at + size);
				else if (named(bytes, at + 4, 'trak')) {
					track = {}; walk(at + head, at + size);
					if (track.stsd && named(bytes, track.stsd + 12, 'CTMD')) beside.push(['CTMD', part(bytes, word(bytes, track.co64 + 12), word(bytes, track.stsz + 4))]);
				}
				else if (['stsd', 'stsz', 'co64'].some(name => named(bytes, at + 4, name))) track[String.fromCharCode(...bytes.subarray(at + 4, at + 8))] = at + head;
				else if (named(bytes, at + 4, 'uuid')) { if (word(bytes, at + head) === 0xBE7ACFCB) xmp = bytes.slice(at + head + 16, at + size); else walk(at + head + 16, at + size); }
				else if (named(bytes, at + 4, 'CMT3')) note = {bytes: bytes.subarray(at + head + 8, at + size), from: 8};
				else if (['CMT1', 'CMT2', 'CMT4'].some(name => named(bytes, at + 4, name))) {
					const own = bytes.subarray(at + head, at + size);
					box[String.fromCharCode(bytes[at + 7])] = {le: own[0] === 0x49, ifd0: directoryOf(own)};
				}
				at += size;
			}
		};
		walk(0, bytes.length);
		if (!box[1]) throw unread();
		if ([box[2], box[4]].some(each => each && each.le !== box[1].le)) throw unread();
		return withXmp({le: box[1].le, ifd0: box[1].ifd0, exif: box[2]?.ifd0 || null, gps: box[4]?.ifd0 || null, note, beside}, xmp);
	}
	const ifd0 = directoryOf(bytes), preview = ifd0.tag(46), camera = preview && shown(preview.bytes);
	if (camera) {
		camera.ifd0.tags.push(...ifd0.tags.filter(tag => tag.code >= 512 && !camera.ifd0.tag(tag.code)));
		return {...camera, own: [], beside: [['Pano', entries(bytes, ifd0.tags.filter(tag => tag.code < 512 && ![46, 273, 279, 280, 295].includes(tag.code)))]]};
	}
	const exif = under(bytes, ifd0, TAG.ExifIFD), raw = rawIn(bytes, ifd0), note = exif?.tag(37500) || null;
	return {le: bytes[0] === 0x49, ifd0, exif, gps: under(bytes, ifd0, TAG.GPSIFD), note: note && named(note.bytes, 0, 'OLYMP\0') ? olympus(bytes, note) : note, interop: exif && under(bytes, exif, TAG.InteropIFD),
		own: raw === ifd0 ? [] : raw.tags, head: bytes, beside: sony(bytes, ifd0, note)};
}


const numbering = le => (code, type, list) => {
	const size = {1: 1, 3: 2, 5: 8, 10: 8}[type], bytes = new Uint8Array(list.length * size), view = new DataView(bytes.buffer);
	list.forEach((value, i) => {
		if (type === 1) bytes[i] = value;
		else if (type === 3) view.setUint16(i * 2, value, le);
		else { view.setInt32(i * 8, Math.round(value * 100000), le); view.setUint32(i * 8 + 4, 100000, le); }
	});
	return {code, type, count: list.length, bytes};
};
const words = (code, text) => { const bytes = new TextEncoder().encode(text + '\0'); return {code, type: 2, count: bytes.length, bytes}; };
const kept = tag => ({code: tag.code, type: tag.type, count: tag.count, bytes: tag.bytes});
const LAID = new Set([254, 255, 256, 257, 258, 259, 262, 266, 273, 277, 278, 279, 284, 317, 322, 323, 324, 325, 330, 339, 513, 514, 529, 530, 531, 532, 33421, 33422, 34665, 34853, 50740, 50752, 0xF000, 0xF007, 0xF008]);
const rest = (node, tags) => { for (const tag of tags) if (tag.type && !LAID.has(tag.code) && !node.tag(tag.code)) node.set(kept(tag)); };
function beside(parts) {
	const out = new Uint8Array(parts.reduce((sum, [, bytes]) => sum + 8 + bytes.length + (bytes.length & 1), 6)), view = new DataView(out.buffer);
	out.set(new TextEncoder().encode('Adobe'));
	let at = 6;
	for (const [name, bytes] of parts) { out.set(new TextEncoder().encode(name), at); view.setUint32(at + 4, bytes.length); out.set(bytes, at + 8); at += 8 + bytes.length + (bytes.length & 1); }
	return out;
}

function coded(values) {
	const seen = new Uint8Array(65536);
	for (const value of values) seen[value] = 1;
	const table = [];
	for (let value = 0; value < 65536; value++) if (seen[value]) table.push(value);
	if (table.length > 4096 || table.at(-1) < table.length * 1.5) return {stored: values};
	const code = new Uint16Array(65536);
	table.forEach((value, i) => { code[value] = i; });
	for (let i = 0; i < values.length; i++) values[i] = code[values[i]];
	return {stored: values, table};
}

function frameOf(b) {
	for (let at = 2; at + 9 < b.length;) {
		const marker = b[at + 1];
		if (b[at] !== 0xFF || marker === 0xFF) { at++; continue; }
		if (marker >= 0xC0 && marker <= 0xC2) return {height: b[at + 5] << 8 | b[at + 6], width: b[at + 7] << 8 | b[at + 8], components: b[at + 9]};
		at += marker === 0xD8 || marker === 0x01 || marker >= 0xD0 && marker <= 0xD7 ? 2 : 2 + (b[at + 2] << 8 | b[at + 3]);
	}
	return null;
}

function repeat(pattern) {
	const holds = (rows, cols) => pattern.every((color, i) => color === pattern[((i >> 4) % rows) * 16 + (i & 15) % cols]);
	for (const [rows, cols] of [[2, 2], [6, 6]]) if (holds(rows, cols)) return [rows, cols];
	return null;
}

const ORIENTATION = {0: 1, 3: 3, 5: 8, 6: 6};

export function cameraDng(found, bytes) {
	if (!found) throw unread();
	const {about, values, preview} = found;
	const camera = said(bytes), {le} = camera, numbers = numbering(le), one = (code, value) => long(code, [value], le);
	const made = (tags, more) => { const node = directory(le, more); for (const tag of tags) node.set(tag); return node; };
	const {rawWidth, rawHeight, width, height, top, left, colors, filters, black, white, asShot, matrix, pattern} = about;
	const tile = filters && about.plain && !about.fuji && !about.dng && about.aspect === 1 && colors === 3 && repeat(pattern);
	if (!tile || !(about.flip in ORIENTATION) || !matrix.slice(0, 9).some(Boolean) || !(white > black) || !asShot.slice(0, 3).every(v => v > 0) || top + height > rawHeight || left + width > rawWidth) throw unread();
	const [rows, cols] = tile, cfa = [], level = [];
	const [, , , , down, across, ...block] = about.cblack;
	for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
		const color = pattern[y * 16 + x];
		cfa.push(color === 3 ? 1 : color);
		level.push(black + about.cblack[color]);
	}
	let [blackRows, blackCols, blacks] = [rows, cols, level];
	if (down && across) {
		const lcm = (a, b) => { for (let n = a; ; n += a) if (!(n % b)) return n; };
		blackRows = lcm(rows, down); blackCols = lcm(cols, across);
		blacks = Array.from({length: blackRows * blackCols}, (_, i) => {
			const y = Math.floor(i / blackCols), x = i % blackCols;
			return level[(y % rows) * cols + x % cols] + block[(y % down) * across + x % across];
		});
	}
	const name = [about.make, about.model].join(' ').trim();
	const {stored, table} = coded(values);
	let strip = new Uint8Array(stored.buffer, stored.byteOffset, stored.byteLength);
	if (!le) { strip = strip.slice(); for (let i = 0; i < strip.length; i += 2) { strip[i] = stored[i / 2] >> 8; strip[i + 1] = stored[i / 2]; } }
	const raw = made([one(TAG.NewSubfileType, 0), one(TAG.ImageWidth, rawWidth), one(TAG.ImageLength, rawHeight), numbers(TAG.BitsPerSample, 3, [16]),
		numbers(TAG.Compression, 3, [1]), numbers(TAG.Photometric, 3, [CFA]), numbers(TAG.SamplesPerPixel, 3, [1]), one(TAG.RowsPerStrip, rawHeight), numbers(TAG.PlanarConfiguration, 3, [1]),
		numbers(TAG.CFARepeatPatternDim, 3, [rows, cols]), numbers(33422, 1, cfa), numbers(50713, 3, [blackRows, blackCols]), numbers(50714, 5, blacks), one(50717, white),
		long(50829, [top, left, top + height, left + width], le)], {chunks: [strip]});
	if (table) raw.set(numbers(50712, 3, table));
	const [cropLeft, cropTop, cropWidth, cropHeight] = about.crop;
	if (cropWidth && cropHeight && cropLeft >= left && cropTop >= top && cropLeft - left + cropWidth <= width && cropTop - top + cropHeight <= height) {
		raw.set(long(50719, [cropLeft - left, cropTop - top], le)); raw.set(long(50720, [cropWidth, cropHeight], le));
	}
	const exif = made((camera.exif?.tags || []).filter(tag => tag.code !== 37500 && tag.code !== TAG.InteropIFD).map(kept), {interop: camera.interop ? made(camera.interop.tags.map(kept)) : null});
	const gps = camera.gps ? made(camera.gps.tags.map(kept)) : null;
	const first = made([one(TAG.NewSubfileType, preview ? 1 : 0), ...[[271, about.make], [272, about.model]].map(([code, name]) => camera.ifd0.tag(code) ? kept(camera.ifd0.tag(code)) : words(code, name)), numbers(274, 3, [ORIENTATION[about.flip]]),
		numbers(TAG.DNGVersion, 1, [1, 4, 0, 0]), numbers(TAG.DNGBackwardVersion, 1, [1, 1, 0, 0]), words(50708, name), numbers(50721, 10, matrix.slice(0, 9)),
		numbers(50728, 5, [asShot[1] / asShot[0], 1, asShot[1] / asShot[2]]), numbers(50778, 3, [21])], {exif: exif.tags.length ? exif : null, gps});
	// Description, software, date, artist, XMP, copyright and all else, as the camera wrote them.
	rest(first, camera.ifd0.tags);
	const {note} = camera, parts = [...camera.beside || []], own = (camera.own || []).filter(tag => tag.type && !LAID.has(tag.code)), open = tag => tag.code > 50000 && tag.code < 0xF000;
	rest(raw, own.filter(open));
	const shut = own.filter(tag => !open(tag) && !raw.tag(tag.code) && !first.tag(tag.code));
	if (shut.length) parts.push(['RawI', entries(camera.head, shut)]);
	if (note) {
		const body = new Uint8Array(6 + note.bytes.length);
		body.set(le ? [0x49, 0x49] : [0x4D, 0x4D]); new DataView(body.buffer).setUint32(2, note.from); body.set(note.bytes, 6);
		parts.unshift(['MakN', body]);
	}
	if (parts.length) { const body = beside(parts); first.set({code: 50740, type: 1, count: body.length, bytes: body}); }
	const frame = preview && frameOf(preview), picture = {data: stored, width: rawWidth, height: rawHeight, planes: 1, bits: 16};
	if (frame?.components === 3) {
		first.chunks = [preview];
		for (const tag of [one(TAG.ImageWidth, frame.width), one(TAG.ImageLength, frame.height), numbers(TAG.BitsPerSample, 3, [8, 8, 8]), numbers(TAG.Compression, 3, [7]),
			numbers(TAG.Photometric, 3, [6]), numbers(TAG.SamplesPerPixel, 3, [3]), one(TAG.RowsPerStrip, frame.height)]) first.set(tag);
		first.subs = [[raw]];
		return {tiff: {le, top: [first], ifd0: first}, node: raw, raw: picture};
	}
	for (const tag of raw.tags) first.set(tag);
	first.chunks = raw.chunks;
	return {tiff: {le, top: [first], ifd0: first}, node: first, raw: picture};
}

export const plainDng = (found, bytes) => written(cameraDng(found, bytes).tiff);
