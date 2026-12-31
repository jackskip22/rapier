// SPDX-License-Identifier: AGPL-3.0-only
import {crc32} from '../images/crc32.mjs';
import {heicMetadata, parseHeicMeta} from '../images/heic-head.mjs';
import {sourceParts} from '../images/jxl/v7/source-parts.mjs';
import {pngChunk, profileChunk} from '../images/png-write.mjs';
import {turnOf, uprightExif, uprightXmp} from '../images/turn.mjs';
import {formatOf} from './formats.mjs';
import {tiff, cleanBlock, cleanXmp, isPlace, jpegWithoutPlace, jxlWithoutPlace, joined as join} from './place.mjs';

const ORIENTATION = 0x0112;
const textBytes = said => Uint8Array.from(said, c => c.charCodeAt(0));
const text = (bytes, at, length) => String.fromCharCode(...bytes.subarray(at, at + length));
const big16 = (bytes, at) => bytes[at] << 8 | bytes[at + 1];
const big32 = (bytes, at) => (bytes[at] << 24 | bytes[at + 1] << 16 | bytes[at + 2] << 8 | bytes[at + 3]) >>> 0;

const XMP_JPEG = 'http://ns.adobe.com/xap/1.0/\0';
export function withoutLocation(bytes) {
	if (bytes[0] === 0xFF && bytes[1] === 0xD8) return jpegWithoutPlace(bytes);
	if (bytes.length >= 12 && SIGNATURE.every((value, at) => bytes[at] === value)) return jxlWithoutPlace(bytes);
	if (bytes[0] === 0xFF && bytes[1] === 0x0A) return {bytes, removed: false};
	const png = bytes[0] === 0x89 && text(bytes, 1, 3) === 'PNG', webp = text(bytes, 0, 4) === 'RIFF' && text(bytes, 8, 4) === 'WEBP';
	if (!png && !webp) return null;
	const out = bytes.slice(), drop = [];
	let removed = false;
	for (let at = png ? 8 : 12; at + (png ? 12 : 8) <= out.length;) {
		const size = png ? big32(out, at) : (out[at + 4] | out[at + 5] << 8 | out[at + 6] << 16 | out[at + 7] << 24) >>> 0, name = text(out, png ? at + 4 : at, 4);
		const start = at + 8, end = start + size, next = png ? end + 4 : end + (size & 1);
		if (end > out.length || png && next > out.length) break;
		const data = out.subarray(start, end);
		let changed = false;
		if (png ? name === 'eXIf' : name === 'EXIF') changed = cleanBlock(data.subarray(!png && text(data, 0, 6) === 'Exif\0\0' ? 6 : 0));
		else if (!png && name === 'XMP ') changed = cleanXmp(data);
		else if (png && /^(?:tEXt|zTXt|iTXt)$/.test(name)) {
			const word = text(data, 0, Math.max(0, data.subarray(0, 80).indexOf(0)));
			if (name === 'iTXt' && word === 'XML:com.adobe.xmp' && data[18] === 0) changed = cleanXmp(data.subarray(20));
			else if (/^XML:com\.adobe\.xmp$|^Raw profile type (?:exif|app1|iptc|8bim|xmp)$/i.test(word) || isPlace(word)) { drop.push([at, next]); removed = true; }
		}
		if (changed) { removed = true; if (png) { const sum = crc32(out.subarray(at + 4, end)) >>> 0; out.set([sum >>> 24, sum >>> 16 & 255, sum >>> 8 & 255, sum & 255], end); } }
		if (png && name === 'IEND') break;
		at = next;
	}
	if (!removed) return {bytes, removed};
	if (!drop.length) return {bytes: out, removed};
	const kept = [];
	let from = 0;
	for (const [at, next] of drop) { kept.push(out.subarray(from, at)); from = next; }
	kept.push(out.subarray(from));
	return {bytes: join(kept), removed};
}

const ICC = 'ICC_PROFILE\0', ISO_GAIN = 'urn:iso:std:iso:ts:21496:-1\0';
const GAIN = /hdrgm:|HDRGainMap:/;
const gainXmp = xmp => xmp.replace(/\s(?!(?:xmlns|rdf|hdrgm|HDRGainMap|apdi|x|xml):)[\w-]+:[\w.-]+\s*=\s*(?:"[^"]*"|'[^']*')|<((?!(?:rdf|hdrgm|HDRGainMap|apdi|x):)[\w-]+:[\w.-]+)(?=[\s>\/])(?:[^>]*\/>|[^]*?<\/\1\s*>)/g, part => ' '.repeat(part.length));
function onePicture(bytes, at) {
	const kept = [bytes.subarray(at, at += 2)];
	let gain = false, turn = 1, scanned = false;
	while (at + 2 <= bytes.length) {
		const from = at, marker = bytes[at + 1];
		if (bytes[at] !== 0xFF) return null;
		if (marker === 0xFF) { at++; continue; }
		if (marker === 0xD9) return scanned ? {kept: [...kept, bytes.subarray(at, at + 2)], gain, turn, end: at + 2} : null;
		if (marker === 0x01 || marker >= 0xD0 && marker <= 0xD7) { kept.push(bytes.subarray(at, at += 2)); continue; }
		at += 2 + big16(bytes, at + 2);
		if (at > bytes.length || !(at >= from + 4)) return null;
		if (marker === 0xDA) {
			scanned = true;
			while (at + 1 < bytes.length && (bytes[at] !== 0xFF || bytes[at + 1] === 0 || bytes[at + 1] >= 0xD0 && bytes[at + 1] <= 0xD7)) at++;
		}
		const body = from + 4, is = head => at - body >= head.length && text(bytes, body, head.length) === head;
		if (marker === 0xE1 && is('Exif\0\0')) {
			const read = tiff(bytes.subarray(body + 6, at)), entry = read?.entries(read.first).find(each => each.tag === ORIENTATION && each.type === 3);
			if (entry) turn = read.u16(entry.value) || 1;
		} else if (marker === 0xE1 && is(XMP_JPEG)) {
			const xmp = text(bytes, body, at - body);
			if (GAIN.test(xmp)) { gain = true; const out = bytes.slice(from, at), trimmed = gainXmp(xmp); for (let n = 0; n < trimmed.length; n++) out[n + 4] = trimmed.charCodeAt(n); kept.push(Object.assign(out, {gain})); }
		} else if (marker === 0xE2 && is(ISO_GAIN)) { gain = true; kept.push(Object.assign(bytes.slice(from, at), {gain})); }
		else if (marker < 0xE0 || marker > 0xEF && marker !== 0xFE || marker === 0xE0 && is('JFIF\0') || marker === 0xE2 && is(ICC) || marker === 0xEE && is('Adobe')) kept.push(bytes.subarray(from, at));
	}
	return scanned ? {kept: [...kept, bytes.subarray(at)], gain, turn, end: bytes.length} : null;
}
function picturesIndex(first, second, back) {
	const out = new Uint8Array(90), view = new DataView(out.buffer);
	out.set([0xFF, 0xE2, 0, 88, 0x4D, 0x50, 0x46, 0, 0x4D, 0x4D, 0, 42, 0, 0, 0, 8, 0, 3]);
	const row = (n, tag, type, count, value) => { const at = 18 + n * 12; view.setUint16(at, tag); view.setUint16(at + 2, type); view.setUint32(at + 4, count); view.setUint32(at + 8, value); };
	row(0, 0xB000, 7, 4, 0x30313030); row(1, 0xB001, 4, 1, 2); row(2, 0xB002, 7, 32, 50);
	view.setUint32(58, 0x030000); view.setUint32(62, first); view.setUint32(78, second); view.setUint32(82, back);
	return out;
}
export function jpegWithoutMetadata(bytes) {
	const main = onePicture(bytes, 0);
	if (!main) return null;
	let map = null;
	for (let at = main.end; !map && (at = bytes.indexOf(0xFF, at)) >= 0 && at + 4 <= bytes.length;) {
		const next = bytes[at + 1] === 0xD8 && bytes[at + 2] === 0xFF ? onePicture(bytes, at) : null;
		if (next?.gain) map = join(next.kept);
		at = next ? next.end : at + 1;
	}
	const kept = main.kept.filter(part => !part.gain);
	if (map) {
		const at = kept.findIndex((part, n) => n && (part[1] < 0xE0 || part[1] > 0xEF)), turned = main.turn > 1 ? 36 : 0;
		const before = turned + kept.slice(0, at).reduce((sum, part) => sum + part.length, 0), first = turned + 90 + kept.reduce((sum, part) => sum + part.length, 0);
		kept.splice(at, 0, picturesIndex(first, map.length, first - before - 8));
		kept.push(map);
	}
	if (main.turn > 1) kept.splice(1, 0, Uint8Array.of(0xFF, 0xE1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4D, 0x4D, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, main.turn, 0, 0, 0, 0, 0, 0));
	const out = join(kept);
	return out.length === bytes.length && out.every((byte, at) => byte === bytes[at]) ? {bytes, removed: false} : {bytes: out, removed: true};
}

const XMP_PREVIEW = /<((?:xmp|xap):Thumbnails)\b[^]*?<\/\1\s*>|\b(?:GImage|GDepth):Data\s*=\s*(?:"[^"]*"|'[^']*')/g;
function blankXmpPreviews(bytes) {
	let said = '';
	for (let at = 0; at < bytes.length; at += 32768) said += String.fromCharCode(...bytes.subarray(at, at + 32768));
	let removed = false;
	for (const match of said.matchAll(XMP_PREVIEW)) { bytes.fill(0x20, match.index, match.index + match[0].length); removed = true; }
	return removed;
}
function blankPictures(bytes, from) {
	const stood = [];
	for (let at = bytes.indexOf(0xFF, from); at >= 0 && at + 4 <= bytes.length; at = bytes.indexOf(0xFF, at + 1)) {
		if (bytes[at + 1] !== 0xD8 || bytes[at + 2] !== 0xFF) continue;
		const picture = onePicture(bytes, at);
		if (!picture) continue;
		if (!picture.gain) { bytes.fill(0, at, picture.end); stood.push([at, picture.end]); }
		at = picture.end - 1;
	}
	return stood;
}
function blankExifPreviews(bytes) {
	const read = tiff(bytes);
	if (!read) return [];
	const stood = [];
	const blank = (from, length) => { if (length > 0 && from >= 8 && from + length <= bytes.length) { bytes.fill(0, from, from + length); stood.push([from, from + length]); } };
	const link = read.first + 2 <= bytes.length ? read.first + 2 + read.u16(read.first) * 12 : bytes.length;
	const second = link + 4 <= bytes.length ? read.u32(link) : 0;
	if (second) {
		const rows = read.entries(second), values = tag => {
			const row = rows.find(each => each.tag === tag), size = row?.type === 3 ? 2 : 4;
			return row ? Array.from({length: row.length / size}, (_, n) => row.value + (n + 1) * size <= bytes.length ? size === 2 ? read.u16(row.value + n * 2) : read.u32(row.value + n * 4) : 0) : [];
		};
		for (const [at, size] of [[0x0201, 0x0202], [0x0111, 0x0117]]) { const lengths = values(size); values(at).forEach((from, n) => blank(from, lengths[n])); }
		blank(second, Math.min(bytes.length - second, 2 + rows.length * 12 + 4));
		bytes.fill(0, link, link + 4);
	}
	return [...stood, ...blankPictures(bytes, 8)];
}
function exifWithoutPreviews(exif) {
	const out = new Uint8Array(exif), stood = blankExifPreviews(out);
	if (!stood.length) return exif;
	let end = out.length;
	for (const [from, to] of stood.sort((a, b) => b[1] - a[1])) if (to >= end - 1) end = Math.min(end, from);
	return out.slice(0, end);
}
const xmpWithoutPreviews = xmp => { const out = new Uint8Array(xmp); return blankXmpPreviews(out) ? out : xmp; };

export function withoutPreview(bytes) {
	const out = new Uint8Array(bytes), png = out[0] === 0x89 && text(out, 1, 3) === 'PNG', webp = text(out, 0, 4) === 'RIFF' && text(out, 8, 4) === 'WEBP';
	let removed = false;
	const exif = part => { if (blankExifPreviews(part).length) removed = true; };
	const xmp = part => { if (blankXmpPreviews(part)) removed = true; };
	if (out[0] === 0xFF && out[1] === 0xD8) {
		for (let at = 2; at + 4 <= out.length && out[at] === 0xFF && out[at + 1] !== 0xDA;) {
			const end = at + 2 + big16(out, at + 2);
			if (end > out.length || end < at + 4) break;
			if (out[at + 1] === 0xE1 && text(out, at + 4, 6) === 'Exif\0\0') exif(out.subarray(at + 10, end));
			else if (out[at + 1] === 0xE1 && text(out, at + 4, XMP_JPEG.length) === XMP_JPEG) xmp(out.subarray(at + 4 + XMP_JPEG.length, end));
			at = end;
		}
		if (blankPictures(out, 2).length) removed = true;
	} else if (png || webp) {
		for (let at = png ? 8 : 12; at + (png ? 12 : 8) <= out.length;) {
			const size = png ? big32(out, at) : (out[at + 4] | out[at + 5] << 8 | out[at + 6] << 16 | out[at + 7] << 24) >>> 0, name = text(out, png ? at + 4 : at, 4);
			const start = at + 8, end = start + size;
			if (end > out.length || png && end + 4 > out.length) break;
			const data = out.subarray(start, end), before = removed;
			removed = false;
			if (png ? name === 'eXIf' : name === 'EXIF') exif(data.subarray(!png && text(data, 0, 6) === 'Exif\0\0' ? 6 : 0));
			else if (png ? name === 'iTXt' : name === 'XMP ') xmp(data);
			if (removed && png) { const sum = crc32(out.subarray(at + 4, end)) >>> 0; out.set([sum >>> 24, sum >>> 16 & 255, sum >>> 8 & 255, sum & 255], end); }
			removed ||= before;
			at = png ? end + 4 : end + (size & 1);
		}
	} else if (out.length >= 12 && SIGNATURE.every((value, at) => out[at] === value)) {
		for (const [type, from, to] of isoBoxes(out, 12, out.length)) {
			if (type === 'Exif') { const block = boxedTiff(out.subarray(from, to)); if (block) exif(block); }
			else if (type === 'xml ') xmp(out.subarray(from, to));
		}
	}
	return removed ? {bytes: out, removed} : {bytes, removed};
}

async function inflateZlib(part, limit = 16 << 20) {
	const reader = new ReadableStream({start(c) { c.enqueue(part); c.close(); }}).pipeThrough(new DecompressionStream('deflate')).getReader();
	const parts = [];
	let total = 0;
	try {
		for (;;) {
			const {value, done} = await reader.read();
			if (done) break;
			if ((total += value.length) > limit) { await reader.cancel().catch(() => {}); return null; }
			parts.push(value);
		}
		return join(parts);
	} catch (_) { await reader.cancel().catch(() => {}); return null; }
}

export function* isoBoxes(bytes, at, end) {
	while (at + 8 <= end) {
		let size = big32(bytes, at), head = 8;
		if (size === 1) {
			if (at + 16 > end) return;
			size = Number(new DataView(bytes.buffer, bytes.byteOffset + at + 8, 8).getBigUint64(0));
			head = 16;
		} else if (size === 0) size = end - at;
		if (size < head || at + size > end) return;
		yield [text(bytes, at + 4, 4), at + head, at + size, at];
		at += size;
	}
}

const boxedTiff = box => { const at = 4 + big32(box, 0); return box.length > 12 && tiff(box.subarray(at)) ? box.subarray(at) : null; };

const TIFF_KEEP = new Set([269, 270, 271, 272, 274, 282, 283, 285, 286, 287, 296, 297, 305, 306, 315, 316, 18246, 18249, 33432, 33550, 33723, 33922, 34264, 34377,
	34665, 34735, 34736, 34737, 34853, 40091, 40092, 40093, 40094, 40095, 42112, 42113]);
const TIFF_BELOW = new Set([34665, 34853, 40965]), TIFF_SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4, 0, 0, 8, 8, 8];
function tiffMetadata(bytes) {
	const little = bytes[0] === 0x49, jxr = bytes[2] === 0xBC, read = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), ifd = read.getUint32(4, little), parts = [];
	let xmp = null;
	let size = 8;
	const dir = (at, keep, depth) => {
		if (depth > 3 || at + 2 > bytes.length) return null;
		const n = read.getUint16(at, little), rows = [];
		for (let i = 0; i < n && at + 14 + i * 12 <= bytes.length; i++) {
			const e = at + 2 + i * 12, tag = read.getUint16(e, little), type = read.getUint16(e + 2, little), count = read.getUint32(e + 4, little);
			if (keep && !keep.has(tag) && tag !== 700) continue;
			const length = (TIFF_SIZE[type] || 1) * count, from = length > 4 ? read.getUint32(e + 8, little) : e + 8;
			if (from + length > bytes.length) continue;
			if (keep && tag === 700) { xmp = bytes.subarray(from, from + length); continue; }
			rows.push({tag, type, count, value: bytes.subarray(from, from + length),
				below: TIFF_BELOW.has(tag) && (type === 4 || type === 13) ? dir(read.getUint32(e + 8, little), null, depth + 1) : undefined});
		}
		const node = {rows, at: 0};
		parts.push(node);
		return node;
	};
	const top = dir(ifd, jxr ? new Set([...TIFF_KEEP].filter(t => t !== 274)) : TIFF_KEEP, 0);
	if (!top?.rows.length) return {xmp};
	for (const node of parts.reverse()) { node.at = size; size += 6 + node.rows.length * 12; for (const row of node.rows) if (row.value.length > 4) size += row.value.length + (row.value.length & 1); }
	const out = new Uint8Array(size), view = new DataView(out.buffer);
	out.set(little ? [0x49, 0x49, 42, 0] : [0x4d, 0x4d, 0, 42]); view.setUint32(4, top.at, little);
	for (const node of parts) {
		let extra = node.at + 6 + node.rows.length * 12;
		view.setUint16(node.at, node.rows.length, little);
		node.rows.sort((a, b) => a.tag - b.tag).forEach((row, i) => {
			const e = node.at + 2 + i * 12;
			view.setUint16(e, row.tag, little); view.setUint16(e + 2, row.type, little); view.setUint32(e + 4, row.count, little);
			if (row.below) view.setUint32(e + 8, row.below.at, little);
			else if (row.value.length > 4) { out.set(row.value, extra); view.setUint32(e + 8, extra, little); extra += row.value.length + (row.value.length & 1); }
			else out.set(row.value, e + 8);
		});
	}
	return {exif: out, xmp};
}
async function pngXmp(chunks) {
	for (const {name, data: chunk} of chunks) {
		const data = chunk.subarray(8, -4);
		if (name !== 'iTXt' || text(data, 0, 18) !== 'XML:com.adobe.xmp\0' || data[19]) continue;
		const at = data.indexOf(0, data.indexOf(0, 20) + 1) + 1;
		if (at > 21) return data[18] ? inflateZlib(data.subarray(at)) : data.subarray(at);
	}
	return null;
}

function withoutGain(xmp) {
	const told = text(xmp, 0, xmp.length);
	if (!/hdrgm:|GainMap/.test(told)) return xmp;
	const kept = told.replace(/\s*<(hdrgm:[\w.-]+)(?=[\s>\/])(?:[^>]*\/>|[^]*?<\/\1\s*>)/g, '')
		.replace(/<[\w:.-]+(?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))+\s*\/?>/g, tag => tag.replace(/\s+([\w:.-]+)\s*=\s*(?:"[^"]*"|'[^']*')/g, (whole, name) => /^(?:xmlns:hdrgm$|hdrgm:)/.test(name) ? '' : whole))
		.replace(/\s*<rdf:li\b[^>]*>\s*<Container:Item\b[^>]*\sItem:Semantic\s*=\s*(["'])GainMap\1[^>]*?(?:\/>|>\s*<\/Container:Item>)\s*<\/rdf:li>/g, '')
		.replace(/\s*<Container:Directory>\s*<rdf:Seq>\s*<\/rdf:Seq>\s*<\/Container:Directory>/g, '');
	return Uint8Array.from(kept, letter => letter.charCodeAt(0));
}

async function heldIn(bytes) {
	if (bytes.length < 12) return {};
	if (SIGNATURE.every((value, at) => bytes[at] === value)) {
		const found = {};
		for (const [type, from, to] of isoBoxes(bytes, 12, bytes.length)) {
			if (type === 'Exif') found.exif ??= boxedTiff(bytes.subarray(from, to));
			else if (type === 'xml ' && to > from) found.xmp ??= bytes.subarray(from, to);
		}
		return found;
	}
	if (text(bytes, 4, 4) === 'ftyp') return heicMetadata(bytes);
	if (/^(?:II[*\xBC]|MM\0\*)/.test(text(bytes, 0, 4))) return tiffMetadata(bytes);
	const {exif, xmp, other} = sourceParts(bytes);
	return {exif, xmp: xmp ?? (bytes[0] === 0x89 ? await pngXmp(other) : null)};
}

export async function metadataOf(bytes, {location = true, changed = false, gain = false} = {}) {
	const held = await heldIn(bytes), turn = turnOf(held.exif);
	if (!held.exif && !held.xmp) return null;
	const stays = turn > 1 && formatOf(bytes)?.id === 'avif' && !parseHeicMeta(bytes).turned;
	let exif = held.exif ? stays ? held.exif.slice() : uprightExif(held.exif) : null, xmp = held.xmp ? stays ? held.xmp.slice() : uprightXmp(held.xmp) : null;
	if (!gain && xmp) xmp = withoutGain(xmp);
	if (changed || turn > 1 && !stays) { exif &&= exifWithoutPreviews(exif); xmp &&= xmpWithoutPreviews(xmp); }
	const placed = !location && [exif && cleanBlock(exif), xmp && cleanXmp(xmp)].some(Boolean);
	return {exif, xmp, turn, removed: placed};
}

export const metadataBytes = meta => meta ? 12 + 20 + 8 + (meta.exif ? 12 + meta.exif.length : 0) + (meta.xmp ? 8 + meta.xmp.length : 0) + (meta.gain?.length || 0) : 0;

export function box(type, ...parts) {
	const size = 8 + parts.reduce((sum, part) => sum + part.length, 0), out = new Uint8Array(size);
	out[0] = size >>> 24; out[1] = size >>> 16 & 255; out[2] = size >>> 8 & 255; out[3] = size & 255;
	for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
	let at = 8;
	for (const part of parts) { out.set(part, at); at += part.length; }
	return out;
}
const SIGNATURE = Uint8Array.of(0, 0, 0, 12, 0x4A, 0x58, 0x4C, 0x20, 0x0D, 0x0A, 0x87, 0x0A);
const FTYP = box('ftyp', Uint8Array.of(0x6A, 0x78, 0x6C, 0x20, 0, 0, 0, 0, 0x6A, 0x78, 0x6C, 0x20));

function displayP3Icc() {
	const words = said => { const out = new Uint8Array(28 + said.length * 2), v = new DataView(out.buffer); out.set(textBytes('mluc')); v.setUint32(8, 1); v.setUint32(12, 12); out.set(textBytes('enUS'), 16); v.setUint32(20, said.length * 2); v.setUint32(24, 28); [...said].forEach((c, i) => v.setUint16(28 + i * 2, c.charCodeAt(0))); return out; };
	const numbers = (type, values, head = 8) => { const out = new Uint8Array(head + values.length * 4), v = new DataView(out.buffer); out.set(textBytes(type)); if (type === 'para') v.setUint16(8, 3); values.forEach((value, i) => v.setInt32(head + i * 4, Math.round(value * 65536))); return out; };
	const curve = numbers('para', [2.4, 1 / 1.055, 0.055 / 1.055, 1 / 12.92, 0.04045], 12);
	const tags = [['desc', words('Display P3')], ['cprt', words('CC0')], ['wtpt', numbers('XYZ ', [0.9642, 1, 0.82491])], ['rXYZ', numbers('XYZ ', [0.51512, 0.2412, -0.00105])],
		['gXYZ', numbers('XYZ ', [0.29198, 0.69225, 0.04189])], ['bXYZ', numbers('XYZ ', [0.1571, 0.06657, 0.78407])], ['rTRC', curve], ['gTRC', curve], ['bTRC', curve]];
	const parts = [], table = new Uint8Array(132 + tags.length * 12), v = new DataView(table.buffer);
	let at = table.length;
	for (const [i, [name, data]] of tags.entries()) {
		const same = tags.findIndex(tag => tag[1] === data);
		if (same < i) table.copyWithin(136 + i * 12, 136 + same * 12, 144 + same * 12);
		else { const whole = new Uint8Array(Math.ceil(data.length / 4) * 4); whole.set(data); parts.push(whole); v.setUint32(136 + i * 12, at); v.setUint32(140 + i * 12, data.length); at += whole.length; }
		table.set(textBytes(name), 132 + i * 12);
	}
	v.setUint32(0, at); v.setUint32(8, 0x04400000); table.set(textBytes('mntrRGB XYZ '), 12); v.setUint16(24, 2026); v.setUint16(26, 1); v.setUint16(28, 1); table.set(textBytes('acsp'), 36);
	[0.9642, 1, 0.82491].forEach((value, i) => v.setInt32(68 + i * 4, Math.round(value * 65536))); v.setUint32(128, tags.length);
	return join([table, ...parts]);
}

export const LINEAR = pngChunk('gAMA', Uint8Array.of(0, 1, 134, 160));
export async function pngColors({rgbaICC, colorSpace, transferFunction}) {
	const profile = profileChunk;
	if (rgbaICC?.length) return text(rgbaICC, 16, 4) === 'RGB ' ? [await profile(rgbaICC)] : null;
	if (transferFunction !== 'srgb') return null;
	return colorSpace === 'srgb' ? [pngChunk('sRGB', Uint8Array.of(1))] : colorSpace === 'display-p3' ? [pngChunk('cICP', Uint8Array.of(12, 13, 0, 1)), await profile(displayP3Icc())] : null;
}

export function withPngMetadata(png, meta) {
	if (!meta || !meta.exif && !meta.xmp || png.length < 20 || png[0] !== 0x89 || text(png, 1, 3) !== 'PNG') return png;
	const parts = [png.subarray(0, 8)], added = [];
	if (meta.exif) added.push(pngChunk('eXIf', meta.exif));
	if (meta.xmp) {
		const prefix = Uint8Array.from('XML:com.adobe.xmp\0\0\0\0\0', c => c.charCodeAt(0));
		added.push(pngChunk('iTXt', join([prefix, meta.xmp])));
	}
	let inserted = false;
	for (let at = 8; at + 12 <= png.length;) {
		const size = big32(png, at), name = text(png, at + 4, 4), end = at + 12 + size;
		if (end > png.length) return png;
		if (name === 'IEND') { parts.push(...added, png.subarray(at, end)); inserted = true; break; }
		if (name !== 'eXIf' && !(name === 'iTXt' && size > 18 && text(png, at + 8, 18) === 'XML:com.adobe.xmp\0')) parts.push(png.subarray(at, end));
		at = end;
	}
	return inserted ? join(parts) : png;
}

export function withMetadata(jxl, meta) {
	if (!meta || !meta.exif && !meta.xmp && !meta.gain) return jxl;
	const added = [...meta.exif ? [box('Exif', new Uint8Array(4), meta.exif)] : [], ...meta.xmp ? [box('xml ', meta.xmp)] : []], behind = meta.gain ? [meta.gain] : [];
	if (jxl[0] === 0xFF && jxl[1] === 0x0A) return join([SIGNATURE, FTYP, ...added, box('jxlc', jxl), ...behind]);
	if (!(jxl.length >= 12 && SIGNATURE.every((value, at) => jxl[at] === value))) return jxl;
	const head = [SIGNATURE], tail = [];
	let end = 12;
	for (const [type, from, to, at] of isoBoxes(jxl, 12, jxl.length)) {
		end = to;
		const whole = jxl.subarray(at, to);
		if (type === 'ftyp' || type === 'jxll') head.push(whole);
		else if (!/^(?:Exif|xml )$/.test(type === 'brob' ? text(jxl, from, 4) : type)) tail.push(whole);
	}
	return end === jxl.length ? join([...head, ...added, ...tail, ...behind]) : jxl;
}

const PIXEL = Uint8Array.of(0xFF, 0x0A, 0, 0x10, 0x10, 0x14, 0x37, 2, 8, 6, 1, 0, 0x20, 0, 0x4B, 0x10, 0x25, 0x60, 5, 8, 0xE2, 0);
export async function unpackedMetadata(jxl, codec, {complete, signal} = {}) {
	if (!(jxl.length >= 12 && SIGNATURE.every((value, at) => jxl[at] === value))) return jxl;
	const packed = [...isoBoxes(jxl, 12, jxl.length)].filter(([type, from]) => type === 'brob' && /^(?:Exif|xml )$/.test(text(jxl, from, 4)));
	if (!packed.length) return jxl;
	await complete?.();
	const {exif, xmp} = await codec('decode', join([SIGNATURE, FTYP, ...packed.map(([, , to, at]) => jxl.subarray(at, to)), box('jxlc', PIXEL)]), {format: 'uint8'}, {signal});
	const own = await metadataOf(jxl, {gain: true}) ?? {};
	return withMetadata(jxl, {exif: exif?.[0] ? boxedTiff(exif[0]) : own.exif, xmp: xmp?.[0] ?? own.xmp});
}
