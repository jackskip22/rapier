// SPDX-License-Identifier: AGPL-3.0-only
export const FONT_FILE_BYTES = 32 * 1024 * 1024;
export const FONT_BATCH_BYTES = 128 * 1024 * 1024;
const pad4 = n => Math.ceil(n / 4) * 4;
export const WOFF2_TAGS = ['cmap','head','hhea','hmtx','maxp','name','OS/2','post','cvt ','fpgm','glyf','loca','prep','CFF ','VORG','EBDT','EBLC','gasp','hdmx','kern','LTSH','PCLT','VDMX','vhea','vmtx','BASE','GDEF','GPOS','GSUB','EBSC','JSTF','MATH','CBDT','CBLC','COLR','CPAL','SVG ','sbix','acnt','avar','bdat','bloc','bsln','cvar','fdsc','feat','fmtx','fvar','gvar','hsty','just','lcar','mort','morx','opbd','prop','trak','Zapf','Silf','Glat','Gloc','Feat','Sill'];
export function fontError(message, code = 'drawing_font_invalid') { throw Object.assign(new Error(message), {code}); }
export class FontReader {
	constructor(bytes) { this.bytes = bytes; this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); this.at = 0; }
	range(at, size) { if (!Number.isSafeInteger(at) || !Number.isSafeInteger(size) || at < 0 || size < 0 || at > this.bytes.length - size) fontError('The font contains a truncated table.'); return at; }
	u8() { return this.bytes[this.range(this.at++, 1)]; }
	u16() { const at = this.range(this.at, 2); this.at += 2; return this.view.getUint16(at); }
	s16() { const at = this.range(this.at, 2); this.at += 2; return this.view.getInt16(at); }
	u32() { const at = this.range(this.at, 4); this.at += 4; return this.view.getUint32(at); }
	part(size) { const at = this.range(this.at, size); this.at += size; return this.bytes.subarray(at, this.at); }
	tag() { return String.fromCharCode(...this.part(4)); }
	base128() {
		let value = 0;
		for (let n = 0; n < 5; n++) {
			const byte = this.u8();
			if (!n && byte === 128 || value > 0x1ffffff) fontError('The WOFF2 directory contains an invalid length.');
			value = value * 128 + (byte & 127);
			if (!(byte & 128)) return value;
		}
		fontError('The WOFF2 directory contains an invalid length.');
	}
	uint255() { const byte = this.u8(); return byte === 253 ? this.u16() : byte >= 254 ? (byte === 254 ? 506 : 253) + this.u8() : byte; }
	done() { if (this.at !== this.bytes.length) fontError('The font table has unexpected trailing data.'); }
}
export function fontChecksum(bytes) {
	let sum = 0;
	for (let at = 0; at < bytes.length; at += 4) sum = (sum + (bytes[at] * 0x1000000 + (bytes[at + 1] || 0) * 65536 + (bytes[at + 2] || 0) * 256 + (bytes[at + 3] || 0))) >>> 0;
	return sum;
}
export function fontTables(bytes, offset = 0, collection = false) {
	const reader = new FontReader(bytes); reader.at = offset;
	const flavor = reader.u32(), count = reader.u16();
	if (![0x00010000, 0x4f54544f, 0x74727565].includes(flavor) || !count || count > 256) fontError('The font table directory is invalid.');
	reader.range(offset, 12 + 16 * count); reader.at = offset + 12;
	const tables = new Map(), spans = [];
	for (let i = 0; i < count; i++) {
		const tag = reader.tag(), checksum = reader.u32(), at = reader.u32(), length = reader.u32();
		if (!/^[ -~]{4}$/.test(tag) || tables.has(tag) || at % 4 || !collection && at < offset + 12 + 16 * count) fontError('The font table directory is invalid.');
		reader.range(at, length);
		tables.set(tag, bytes.subarray(at, at + length));
		if (length) spans.push([at, at + length]);
	}
	spans.sort((a, b) => a[0] - b[0]);
	for (let i = 1; i < spans.length; i++) if (spans[i][0] < spans[i - 1][1]) fontError('The font contains overlapping tables.');
	return {flavor: flavor === 0x74727565 ? 0x00010000 : flavor, tables};
}
export function writeSfnt(flavor, input) {
	const tables = new Map([...input].filter(([tag]) => tag !== 'DSIG').sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
	const count = tables.size, length = 12 + count * 16 + [...tables.values()].reduce((sum, bytes) => sum + pad4(bytes.length), 0);
	if (!count || count > 256 || length > FONT_FILE_BYTES) fontError('This font exceeds the 32 MiB face limit.', 'drawing_font_limit');
	const bytes = new Uint8Array(length), view = new DataView(bytes.buffer), power = 2 ** Math.floor(Math.log2(count));
	view.setUint32(0, flavor); view.setUint16(4, count); view.setUint16(6, power * 16); view.setUint16(8, Math.log2(power)); view.setUint16(10, (count - power) * 16);
	let at = 12 + count * 16, row = 12, head = -1;
	for (const [tag, source] of tables) {
		for (let i = 0; i < 4; i++) bytes[row + i] = tag.charCodeAt(i);
		bytes.set(source, at);
		if (tag === 'head') { if (source.length < 54) fontError('The font head table is invalid.'); head = at; view.setUint32(at + 8, 0); }
		view.setUint32(row + 4, fontChecksum(bytes.subarray(at, at + source.length))); view.setUint32(row + 8, at); view.setUint32(row + 12, source.length);
		at += pad4(source.length); row += 16;
	}
	if (head < 0) fontError('The font is missing its head table.');
	view.setUint32(head + 8, (0xb1b0afba - fontChecksum(bytes)) >>> 0);
	return bytes;
}
async function loadFontWoff2() {
	if (globalThis.RapierFontWoff2) return globalThis.RapierFontWoff2;
	const parts = typeof RapierParts === 'object' && RapierParts ? RapierParts : globalThis.RapierParts;
	if (typeof parts?.need === 'function') {
		if (typeof parts.has === 'function' && !parts.has('fonts')) {
			fontError('This app does not carry WOFF2 font unpacking.', 'font_compression_unavailable');
		}
		await parts.need('fonts');
		if (!globalThis.RapierFontWoff2) fontError('The font library part did not initialize WOFF2 unpacking.', 'font_compression_unavailable');
		return globalThis.RapierFontWoff2;
	}
	return import('./font-woff2.mjs');
}
export async function fontCompression(bytes, format, compress = false, length = FONT_FILE_BYTES) {
	if (!compress && format === 'brotli') return (await loadFontWoff2()).decodeFontBrotli(bytes, length);
	let transform;
	try { transform = new (compress ? CompressionStream : DecompressionStream)(format); }
	catch (_) {
		fontError('This browser cannot ' + (compress ? 'write' : 'read') + ' this compression format.', 'font_compression_unavailable');
	}
	const reader = new Blob([bytes]).stream().pipeThrough(transform).getReader(), parts = [];
	let used = 0;
	try {
		for (;;) { const {done, value} = await reader.read(); if (done) break; used += value.length; if (used > length) fontError('The decompressed font exceeds its declared size.', 'drawing_font_limit'); parts.push(value); }
	} catch (error) { await reader.cancel().catch(() => {}); throw error; }
	const out = new Uint8Array(used); let at = 0;
	for (const part of parts) { out.set(part, at); at += part.length; }
	return out;
}
export function tableView(tables, name, length) {
	const bytes = tables.get(name);
	if (!bytes || bytes.length < length) fontError('The font is missing a valid ' + name.trim() + ' table.');
	return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}
function zeroPadding(reader, start, end) {
	reader.range(start, end - start);
	for (let at = start; at < end; at++) if (reader.bytes[at]) fontError('The webfont has invalid padding.');
}
export function optionalBlocks(reader, header, end) {
	const view = reader.view, metadata = view.getUint32(header), stored = view.getUint32(header + 4), original = view.getUint32(header + 8), privateAt = view.getUint32(header + 12), privateSize = view.getUint32(header + 16);
	if (!metadata && (stored || original) || metadata && (!stored || !original) || !privateAt && privateSize || privateAt && !privateSize) fontError('The webfont optional block header is invalid.');
	for (const [at, size] of [[metadata, stored], [privateAt, privateSize]]) if (at) {
		if (at !== pad4(end)) fontError('The webfont optional blocks overlap or contain extra data.');
		zeroPadding(reader, end, at); reader.range(at, size); end = at + size;
	}
	if (reader.bytes.length > pad4(end) || reader.bytes.length < end || privateAt && end !== reader.bytes.length) fontError('The webfont has unexpected trailing data.');
	zeroPadding(reader, end, reader.bytes.length);
}
async function readWoff(bytes) {
	const reader = new FontReader(bytes); reader.range(0, 44); reader.at = 4;
	const flavor = reader.u32(), size = reader.u32(), count = reader.u16(), reserved = reader.u16(), sfntSize = reader.u32();
	if (size !== bytes.length || reserved || !count || count > 256 || sfntSize > FONT_FILE_BYTES) fontError('The WOFF header is invalid.');
	reader.range(44, count * 20); reader.at = 44;
	const rows = [], tables = new Map(), spans = [];
	let total = 12 + count * 16;
	for (let i = 0; i < count; i++) {
		const tag = reader.tag(), at = reader.u32(), stored = reader.u32(), length = reader.u32(), checksum = reader.u32();
		if (at < 44 + count * 20 || at % 4 || stored > length || length > FONT_FILE_BYTES || tables.has(tag)) fontError('The WOFF table directory is invalid.');
		reader.range(at, stored); tables.set(tag, null); rows.push({tag, at, stored, length, checksum});
		if (stored) spans.push([at, at + stored]); total += pad4(length);
	}
	if (total !== sfntSize || total > FONT_FILE_BYTES) fontError('The WOFF expanded size is invalid.');
	spans.sort((a, b) => a[0] - b[0]);
	let storedEnd = 44 + count * 20;
	for (const [start, end] of spans) { if (start !== pad4(storedEnd)) fontError('The WOFF contains overlapping tables or extra data.'); zeroPadding(reader, storedEnd, start); storedEnd = end; }
	zeroPadding(reader, storedEnd, pad4(storedEnd)); optionalBlocks(reader, 24, pad4(storedEnd));
	for (const row of rows) {
		const source = bytes.subarray(row.at, row.at + row.stored), data = row.stored === row.length ? source : await fontCompression(source, 'deflate', false, row.length);
		if (data.length !== row.length) fontError('The WOFF table has an incorrect expanded size.');
		const sumBytes = row.tag === 'head' ? data.slice() : data;
		if (row.tag === 'head') { if (sumBytes.length < 12) fontError('The font head table is invalid.'); sumBytes.fill(0, 8, 12); }
		if (fontChecksum(sumBytes) !== row.checksum) fontError('The WOFF table checksum is invalid.');
		tables.set(row.tag, data);
	}
	return writeSfnt(flavor, tables);
}
export async function unpackFonts(bytes) {
	if (!(bytes instanceof Uint8Array) || bytes.length < 12 || bytes.length > FONT_BATCH_BYTES) fontError('Choose a valid font file below 128 MiB.', 'drawing_font_limit');
	const reader = new FontReader(bytes), signature = reader.u32();
	if (signature === 0x774f4646) return [await readWoff(bytes)];
	if (signature === 0x774f4632) return (await loadFontWoff2()).readWoff2(bytes);
	if (signature === 0x74746366) {
		const version = reader.u32(), count = reader.u32();
		if (![0x10000, 0x20000].includes(version) || !count || count > 64) fontError('The font collection header is invalid.');
		const offsets = Array.from({length: count}, () => reader.u32()), fonts = [];
		for (const offset of offsets) { const {flavor, tables} = fontTables(bytes, offset, true); fonts.push(writeSfnt(flavor, tables)); }
		return fonts;
	}
	const face = fontTables(bytes);
	return [signature === 0x74727565 ? writeSfnt(face.flavor, face.tables) : bytes.slice()];
}
function base128(value) {
	const bytes = [value % 128];
	while ((value = Math.floor(value / 128))) bytes.unshift(128 | value % 128);
	return bytes;
}
export async function packWoff(bytes) {
	const source = fontTables(bytes), {flavor, tables} = fontTables(writeSfnt(source.flavor, source.tables)), entries = [...tables], parts = [];
	let length = 44 + entries.length * 20;
	for (const [tag, source] of entries) { const compressed = await fontCompression(source, 'deflate', true, FONT_FILE_BYTES), data = compressed.length < source.length ? compressed : source; parts.push({tag, source, data, at: length}); length += pad4(data.length); }
	const out = new Uint8Array(length), view = new DataView(out.buffer);
	view.setUint32(0, 0x774f4646); view.setUint32(4, flavor); view.setUint32(8, length); view.setUint16(12, entries.length); view.setUint32(16, 12 + entries.length * 16 + entries.reduce((sum, [, table]) => sum + pad4(table.length), 0)); view.setUint16(20, 1);
	parts.forEach(({tag, source, data, at}, i) => { const row = 44 + i * 20; for (let k = 0; k < 4; k++) out[row + k] = tag.charCodeAt(k); view.setUint32(row + 4, at); view.setUint32(row + 8, data.length); view.setUint32(row + 12, source.length); const sumBytes = tag === 'head' ? source.slice() : source; if (tag === 'head') sumBytes.fill(0, 8, 12); view.setUint32(row + 16, fontChecksum(sumBytes)); out.set(data, at); });
	return out;
}
export async function packWoff2(bytes) {
	const {flavor, tables} = fontTables(bytes); tables.delete('DSIG');
	const head = tables.get('head')?.slice(); if (head) { new DataView(head.buffer).setUint16(16, new DataView(head.buffer).getUint16(16) | 0x800); tables.set('head', head); }
	const entries = [...fontTables(writeSfnt(flavor, tables)).tables], directory = [];
	let length = 0;
	for (const [tag, source] of entries) { const code = WOFF2_TAGS.indexOf(tag); directory.push((tag === 'glyf' || tag === 'loca' ? 192 : 0) | (code < 0 ? 63 : code)); if (code < 0) for (const character of tag) directory.push(character.charCodeAt(0)); directory.push(...base128(source.length)); length += source.length; }
	const plain = new Uint8Array(length); let at = 0; for (const [, source] of entries) { plain.set(source, at); at += source.length; }
	const compressed = await fontCompression(plain, 'brotli', true, FONT_FILE_BYTES), out = new Uint8Array(pad4(48 + directory.length + compressed.length)), view = new DataView(out.buffer);
	view.setUint32(0, 0x774f4632); view.setUint32(4, flavor); view.setUint32(8, out.length); view.setUint16(12, entries.length); view.setUint32(16, 12 + entries.length * 16 + entries.reduce((sum, [, data]) => sum + pad4(data.length), 0)); view.setUint32(20, compressed.length); view.setUint16(24, 1); out.set(directory, 48); out.set(compressed, 48 + directory.length);
	return out;
}

export function fontCharacterMap(bytes, glyphCount) {
	const reader = new FontReader(bytes), view = reader.view, u16 = at => view.getUint16(reader.range(at, 2)), s16 = at => view.getInt16(reader.range(at, 2)), u32 = at => view.getUint32(reader.range(at, 4));
	if (u16(0) || !u16(2) || u16(2) > 256) fontError('The font character map is invalid.');
	reader.range(4, u16(2) * 8); const mappings = [], variations = [];
	for (let i = 0; i < u16(2); i++) {
		const row = 4 + i * 8, platform = u16(row), encoding = u16(row + 2), at = u32(row + 4), kind = u16(at);
		if (platform === 0 && encoding === 5 && kind === 14) {
			const length = u32(at + 2), count = u32(at + 6); reader.range(at, length);
			if (length < 10 || count > 256 || 10 + count * 11 > length) fontError('The font variation character map is invalid.');
			for (let j = 0; j < count; j++) {
				const atRow = at + 10 + j * 11, selector = bytes[atRow] * 65536 + bytes[atRow + 1] * 256 + bytes[atRow + 2], defaultOffset = u32(atRow + 3), alternateOffset = u32(atRow + 7);
				const defaults = [], alternates = [];
				if (defaultOffset) {
					if (defaultOffset + 4 > length) fontError('The variation character map is truncated.');
					const start = at + defaultOffset, ranges = u32(start); if (defaultOffset + 4 + ranges * 4 > length) fontError('The variation character map is truncated.');
					for (let k = 0; k < ranges; k++) { const position = start + 4 + k * 4, first = bytes[position] * 65536 + bytes[position + 1] * 256 + bytes[position + 2], end = first + bytes[position + 3]; if (end > 0x10ffff || defaults.length && first <= defaults.at(-1)[1]) fontError('The variation character map is invalid.'); defaults.push([first, end]); }
				}
				if (alternateOffset) {
					if (alternateOffset + 4 > length) fontError('The variation character map is truncated.');
					const start = at + alternateOffset, count = u32(start); if (alternateOffset + 4 + count * 5 > length) fontError('The variation character map is truncated.');
					for (let k = 0; k < count; k++) { const position = start + 4 + k * 5, code = bytes[position] * 65536 + bytes[position + 1] * 256 + bytes[position + 2], glyph = u16(position + 3); if (code > 0x10ffff || glyph >= glyphCount || alternates.length && code <= alternates.at(-1)[0]) fontError('The variation character map is invalid.'); alternates.push([code, glyph]); }
				}
				if (variations.length && selector <= variations.at(-1).selector) fontError('The variation selectors are invalid.');
				variations.push({selector, defaults, alternates});
			}
			continue;
		}
		if (platform !== 0 && !(platform === 3 && [0, 1, 10].includes(encoding))) continue;
		let lookup, intervals, priority = 0;
		if (kind === 12 || kind === 13) {
			const length = u32(at + 4), groups = u32(at + 12); reader.range(at, length);
			if (u16(at + 2) || length < 16 || groups > 0x110000 || groups * 12 > length - 16) fontError('The font character ranges are invalid.');
			let prior = -1; intervals = [];
			for (let j = 0; j < groups; j++) { const p = at + 16 + j * 12, start = u32(p), end = u32(p + 4), first = u32(p + 8); if (start <= prior || end < start || end > 0x10ffff || first + (kind === 12 ? end - start : 0) >= glyphCount) fontError('The font character ranges are invalid.'); prior = end; intervals.push([start, end]); }
			lookup = code => { let low = 0, high = groups - 1; while (low <= high) { const mid = (low + high) >> 1, p = at + 16 + mid * 12, start = u32(p), end = u32(p + 4); if (code < start) high = mid - 1; else if (code > end) low = mid + 1; else return u32(p + 8) + (kind === 12 ? code - start : 0); } return 0; }; priority = 50;
		} else if (kind === 4) {
			const length = u16(at + 2), count = u16(at + 6) / 2; reader.range(at, length);
			if (!Number.isInteger(count) || !count || length < 16 + count * 8) fontError('The font character segments are invalid.');
			const ends = at + 14, starts = ends + count * 2 + 2, deltas = starts + count * 2, ranges = deltas + count * 2;
			let prior = -1; intervals = [];
			for (let j = 0; j < count; j++) { const start = u16(starts + j * 2), end = u16(ends + j * 2), range = u16(ranges + j * 2), glyphAt = ranges + j * 2 + range; if (start <= prior || end < start || range % 2 || range && (glyphAt < ranges + count * 2 || glyphAt + (end - start + 1) * 2 > at + length)) fontError('The font character segments are invalid.'); prior = end; intervals.push([start, end]); }
			if (prior !== 65535) fontError('The font character map has no terminal segment.');
			lookup = code => { if (code > 65535) return 0; let low = 0, high = count - 1; while (low <= high) { const mid = (low + high) >> 1, start = u16(starts + mid * 2), end = u16(ends + mid * 2); if (code < start) high = mid - 1; else if (code > end) low = mid + 1; else { const range = u16(ranges + mid * 2), raw = range ? u16(ranges + mid * 2 + range + (code - start) * 2) : code, glyph = !range || raw ? (raw + s16(deltas + mid * 2)) & 65535 : 0; if (glyph >= glyphCount) fontError('A font character refers to a missing glyph.'); return glyph; } } return 0; }; priority = 40;
		} else if (kind === 6 || kind === 10) {
			const wide = kind === 10, length = wide ? u32(at + 4) : u16(at + 2), start = wide ? u32(at + 12) : u16(at + 6), count = wide ? u32(at + 16) : u16(at + 8), data = at + (wide ? 20 : 10); reader.range(at, length);
			if (data + count * 2 > at + length || start + count > 0x110000) fontError('The trimmed character map is invalid.');
			for (let j = 0; j < count; j++) if (u16(data + j * 2) >= glyphCount) fontError('A font character refers to a missing glyph.');
			lookup = code => code >= start && code < start + count ? u16(data + (code - start) * 2) : 0; intervals = [[start, start + count - 1]]; priority = wide ? 45 : 30;
		} else if (kind === 0) {
			if (u16(at + 2) < 262) fontError('The byte character map is invalid.'); reader.range(at, 262);
			for (let j = 0; j < 256; j++) if (bytes[at + 6 + j] >= glyphCount) fontError('A font character refers to a missing glyph.');
			lookup = code => code < 256 ? bytes[at + 6 + code] : 0; intervals = [[0, 255]]; priority = 20;
		}
		if (lookup) mappings.push({lookup, intervals, priority: priority + (platform === 0 ? 2 : encoding === 10 ? 1 : 0), symbol: platform === 3 && encoding === 0});
	}
	if (!mappings.length) fontError('Choose a font with a readable Unicode character map.');
	mappings.sort((a, b) => b.priority - a.priority); const primary = mappings[0];
	return {glyph: code => primary.lookup(code) || (primary.symbol && code < 256 ? primary.lookup(code + 0xf000) : 0), variations,
		*codes() { for (const [start, end] of primary.intervals) for (let code = start; code <= end; code++) if (primary.lookup(code)) yield code; }};
}
