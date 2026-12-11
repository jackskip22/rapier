// SPDX-License-Identifier: AGPL-3.0-only
import {brotliDictionary} from './font-brotli-dictionary.mjs';
import {decodeBrotli, setBrotliDictionary} from './font-brotli.mjs';
import {FONT_FILE_BYTES, FONT_BATCH_BYTES, WOFF2_TAGS, FontReader, fontError, writeSfnt, tableView, optionalBlocks} from './font-format.mjs';

setBrotliDictionary(brotliDictionary);

export function decodeFontBrotli(bytes, length = FONT_FILE_BYTES) {
	return decodeBrotli(bytes, length);
}

function pointsToGlyph(contours, ends, points, instructions, bounds, overlap) {
	const flags = [], xs = [], ys = [];
	for (let i = 0; i < points.length; i++) {
		const {x, y, on} = points[i]; let flag = on ? 1 : 0;
		for (const [delta, out, short, same] of [[x, xs, 2, 16], [y, ys, 4, 32]]) {
			if (!delta) flag |= same;
			else if (delta >= -255 && delta <= 255) { flag |= short; if (delta > 0) flag |= same; out.push(Math.abs(delta)); }
			else { out.push((delta >> 8) & 255, delta & 255); }
		}
		if (!i && overlap) flag |= 64;
		flags.push(flag);
	}
	const bytes = new Uint8Array(12 + ends.length * 2 + instructions.length + flags.length + xs.length + ys.length), view = new DataView(bytes.buffer);
	view.setInt16(0, contours); bounds.forEach((value, i) => view.setInt16(2 + i * 2, value));
	ends.forEach((value, i) => view.setUint16(10 + i * 2, value));
	let at = 10 + ends.length * 2; view.setUint16(at, instructions.length); at += 2;
	for (const data of [instructions, flags, xs, ys]) { bytes.set(data, at); at += data.length; }
	return bytes;
}
function transformedGlyf(data, expectedLoca) {
	const reader = new FontReader(data), version = reader.u16(), options = reader.u16(), count = reader.u16(), index = reader.u16();
	if (version || options & ~1 || !count || index > 1 || expectedLoca !== (count + 1) * (index ? 4 : 2)) fontError('The WOFF2 glyph header is invalid.');
	const sizes = Array.from({length: 7}, () => reader.u32());
	const streams = sizes.map(length => new FontReader(reader.part(length))), [contours, pointCounts, flags, glyphs, composites, boxes, instructions] = streams;
	const overlap = options & 1 ? reader.part(Math.ceil(count / 8)) : null; reader.done();
	if (contours.bytes.length !== count * 2) fontError('The WOFF2 contour stream is invalid.');
	const bitmap = boxes.part(Math.ceil(count / 32) * 4), records = [], offsets = [0], xMins = new Int16Array(count);
	let length = 0;
	for (let glyph = 0; glyph < count; glyph++) {
		const n = contours.s16(), boxPresent = !!(bitmap[glyph >> 3] & (128 >> (glyph & 7)));
		let record;
		if (!n) { if (boxPresent) fontError('An empty WOFF2 glyph has a bounding box.'); record = new Uint8Array(); }
		else if (n > 0) {
			const ends = []; let total = 0;
			for (let i = 0; i < n; i++) { const value = pointCounts.uint255(); if (!value || total + value > 65535) fontError('The WOFF2 contour points are invalid.'); total += value; ends.push(total - 1); }
			const points = []; let x = 0, y = 0, minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
			for (let i = 0; i < total; i++) {
				const flag = flags.u8(), code = flag & 127; let dx = 0, dy = 0;
				if (code < 10) dy = (Math.floor(code / 2) * 256 + glyphs.u8()) * (code & 1 ? 1 : -1);
				else if (code < 20) dx = (Math.floor((code - 10) / 2) * 256 + glyphs.u8()) * (code & 1 ? 1 : -1);
				else if (code < 84) { const packed = glyphs.u8(), group = Math.floor((code - 20) / 4); dx = 1 + Math.floor(group / 4) * 16 + (packed >> 4); dy = 1 + (group % 4) * 16 + (packed & 15); }
				else if (code < 120) { const group = Math.floor((code - 84) / 4); dx = 1 + Math.floor(group / 3) * 256 + glyphs.u8(); dy = 1 + group % 3 * 256 + glyphs.u8(); }
				else if (code < 124) { const a = glyphs.u8(), b = glyphs.u8(), c = glyphs.u8(); dx = a * 16 + (b >> 4); dy = (b & 15) * 256 + c; }
				else { dx = glyphs.u16(); dy = glyphs.u16(); }
				if (code >= 20) { dx *= code & 1 ? 1 : -1; dy *= code & 2 ? 1 : -1; }
				dx = (dx << 16) >> 16; dy = (dy << 16) >> 16; x = ((x + dx) << 16) >> 16; y = ((y + dy) << 16) >> 16;
				minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
				points.push({x: dx, y: dy, on: !(flag & 128)});
			}
			const instruction = instructions.part(glyphs.uint255()), bounds = boxPresent ? Array.from({length: 4}, () => boxes.s16()) : [minX, minY, maxX, maxY];
			xMins[glyph] = bounds[0]; record = pointsToGlyph(n, ends, points, instruction, bounds, !!(overlap?.[glyph >> 3] & (128 >> (glyph & 7))));
		} else if (n === -1) {
			if (!boxPresent) fontError('A composite WOFF2 glyph is missing its bounding box.');
			const start = composites.at; let flag = 0, instruction = false, components = 0;
			do {
				flag = composites.u16(); const id = composites.u16();
				if (id >= count || ++components > count) fontError('The WOFF2 composite glyph is invalid.');
				composites.part((flag & 1 ? 4 : 2) + (flag & 8 ? 2 : flag & 64 ? 4 : flag & 128 ? 8 : 0));
				instruction ||= !!(flag & 256);
			} while (flag & 32);
			const body = composites.bytes.subarray(start, composites.at), code = instruction ? instructions.part(glyphs.uint255()) : null;
			record = new Uint8Array(10 + body.length + (code ? 2 + code.length : 0)); const view = new DataView(record.buffer); view.setInt16(0, -1);
			for (let i = 0; i < 4; i++) { const value = boxes.s16(); view.setInt16(2 + i * 2, value); if (!i) xMins[glyph] = value; }
			record.set(body, 10); if (code) { view.setUint16(10 + body.length, code.length); record.set(code, 12 + body.length); }
		} else fontError('The WOFF2 glyph contour count is invalid.');
		records.push(record); length += Math.ceil(record.length / 2) * 2;
		if (length > FONT_FILE_BYTES || !index && length > 131070) fontError('The reconstructed WOFF2 glyphs exceed their offset range.');
		offsets.push(length);
	}
	for (const stream of streams) stream.done();
	const glyf = new Uint8Array(length), loca = new Uint8Array(expectedLoca), view = new DataView(loca.buffer);
	for (let i = 0; i < count; i++) glyf.set(records[i], offsets[i]);
	offsets.forEach((at, i) => index ? view.setUint32(i * 4, at) : view.setUint16(i * 2, at / 2));
	return {glyf, loca, xMins};
}
function transformedHmtx(data, tables) {
	const head = tableView(tables, 'head', 54), hhea = tableView(tables, 'hhea', 36), maxp = tableView(tables, 'maxp', 6);
	const count = maxp.getUint16(4), horizontal = hhea.getUint16(34), index = head.getInt16(50), loca = tableView(tables, 'loca', (count + 1) * (index ? 4 : 2)), glyf = tables.get('glyf');
	if (!count || !horizontal || horizontal > count || !glyf || index < 0 || index > 1) fontError('The WOFF2 horizontal metrics are invalid.');
	const reader = new FontReader(data), flags = reader.u8();
	if (!(flags & 3) || flags & ~3) fontError('The WOFF2 horizontal transform flags are invalid.');
	const widths = Array.from({length: horizontal}, () => reader.u16()), bearings = new Int16Array(count), glyphView = new FontReader(glyf);
	for (let i = 0; i < count; i++) {
		if (!(flags & (i < horizontal ? 1 : 2))) bearings[i] = reader.s16();
		else { const at = index ? loca.getUint32(i * 4) : loca.getUint16(i * 2) * 2, end = index ? loca.getUint32(i * 4 + 4) : loca.getUint16(i * 2 + 2) * 2; if (end < at || end > glyf.length) fontError('The WOFF2 glyph offsets are invalid.'); if (end > at) { glyphView.range(at, 10); bearings[i] = glyphView.view.getInt16(at + 2); } }
	}
	reader.done(); const bytes = new Uint8Array(horizontal * 4 + (count - horizontal) * 2), view = new DataView(bytes.buffer);
	for (let i = 0; i < count; i++) { if (i < horizontal) { view.setUint16(i * 4, widths[i]); view.setInt16(i * 4 + 2, bearings[i]); } else view.setInt16(horizontal * 4 + (i - horizontal) * 2, bearings[i]); }
	return bytes;
}
export async function readWoff2(bytes) {
	const reader = new FontReader(bytes); reader.range(0, 48); reader.at = 4;
	const flavor = reader.u32(), length = reader.u32(), count = reader.u16(), reserved = reader.u16(), sfntSize = reader.u32(), compressedSize = reader.u32();
	if (length !== bytes.length || !count || count > 4096) fontError('The WOFF2 header is invalid.');
	reader.at = 48; const rows = []; let expanded = 0;
	for (let i = 0; i < count; i++) {
		const flags = reader.u8(), tag = (flags & 63) === 63 ? reader.tag() : WOFF2_TAGS[flags & 63], version = flags >> 6, origLength = reader.base128();
		const outline = tag === 'glyf' || tag === 'loca', transform = outline ? version === 0 : tag === 'hmtx' && version === 1;
		if (!/^[ -~]{4}$/.test(tag) || outline && version !== 0 && version !== 3 || !outline && version !== 0 && !(tag === 'hmtx' && version === 1)) fontError('This WOFF2 file uses an unknown table transform.');
		const size = transform ? reader.base128() : origLength;
		if (origLength > FONT_FILE_BYTES || (expanded += size) > FONT_BATCH_BYTES || tag === 'loca' && transform && size) fontError('The WOFF2 table size is invalid.');
		rows.push({tag, origLength, size, transform, data: null});
	}
	const faces = [];
	if (flavor === 0x74746366) {
		const version = reader.u32(), fonts = reader.uint255();
		if (![0x10000, 0x20000].includes(version) || !fonts || fonts > 64) fontError('The WOFF2 collection directory is invalid.');
		for (let n = 0; n < fonts; n++) {
			const count = reader.uint255(), flavor = reader.u32(), indices = [];
			if (!count || count > 256) fontError('The WOFF2 collection face is invalid.');
			for (let i = 0; i < count; i++) { const index = reader.uint255(); if (index >= rows.length || indices.includes(index)) fontError('The WOFF2 collection table index is invalid.'); indices.push(index); }
			faces.push({flavor, indices});
		}
	} else { if (count > 256) fontError('The WOFF2 face has too many tables.'); faces.push({flavor, indices: rows.map((_, i) => i)}); }
	const compressed = reader.part(compressedSize); optionalBlocks(reader, 28, reader.at);
	const stream = decodeBrotli(compressed, expanded);
	if (stream.length !== expanded) fontError('The WOFF2 expanded table size is invalid.');
	let at = 0; for (const row of rows) { row.data = stream.subarray(at, at + row.size); at += row.size; }
	const result = [];
	for (const face of faces) {
		const tables = new Map(), sources = new Map();
		for (const index of face.indices) { const row = rows[index]; if (tables.has(row.tag)) fontError('The WOFF2 face contains duplicate tables.'); tables.set(row.tag, row.data); sources.set(row.tag, row); }
		const glyf = sources.get('glyf'), loca = sources.get('loca');
		if (!!glyf !== !!loca || glyf && glyf.transform !== loca.transform) fontError('The WOFF2 glyph and location transforms disagree.');
		if (glyf?.transform) {
			const rebuilt = transformedGlyf(glyf.data, loca.origLength); tables.set('glyf', rebuilt.glyf); tables.set('loca', rebuilt.loca);
			if (tableView(tables, 'maxp', 6).getUint16(4) !== rebuilt.xMins.length) fontError('The WOFF2 glyph count disagrees with maxp.');
		}
		if (sources.get('hmtx')?.transform) tables.set('hmtx', transformedHmtx(sources.get('hmtx').data, tables));
		result.push(writeSfnt(face.flavor, tables));
	}
	return result;
}
