// SPDX-License-Identifier: AGPL-3.0-only
import {crc32} from '../images/crc32.mjs';
import {tiff, cleanBlock, cleanXmp, isPlace, jpegWithoutPlace, jxlWithoutPlace, joined as join} from './place.mjs';

const ORIENTATION = 0x0112;
const textBytes = said => Uint8Array.from(said, c => c.charCodeAt(0));
const text = (bytes, at, length) => String.fromCharCode(...bytes.subarray(at, at + length));
const big16 = (bytes, at) => bytes[at] << 8 | bytes[at + 1];
const big32 = (bytes, at) => (bytes[at] << 24 | bytes[at + 1] << 16 | bytes[at + 2] << 8 | bytes[at + 3]) >>> 0;

function upright(bytes) {
	const read = tiff(bytes), entry = read?.entries(read.first).find(each => each.tag === ORIENTATION && each.type === 3);
	if (!entry || entry.value + 2 > bytes.length) return;
	bytes[entry.value] = read.little ? 1 : 0; bytes[entry.value + 1] = read.little ? 0 : 1;
}

function uprightXmp(bytes) {
	let source = '';
	for (let at = 0; at < bytes.length; at += 32768) source += String.fromCharCode(...bytes.subarray(at, at + 32768));
	for (const match of source.matchAll(/(tiff:Orientation\s*=\s*["'][ \t]*)([2-8])([ \t]*["'])|(<tiff:Orientation\b[^>]*>[ \t\r\n]*)([2-8])([ \t\r\n]*<\/tiff:Orientation\s*>)/g)) {
		const pre = match[1] ?? match[4];
		bytes[match.index + pre.length] = 0x31;
	}
}

const XMP_JPEG = 'http://ns.adobe.com/xap/1.0/\0';
function jpegSegments(bytes) {
	const found = [];
	let scan = -1;
	for (let at = 2; at + 4 <= bytes.length;) {
		if (bytes[at] !== 0xFF) break;
		const marker = bytes[at + 1];
		if (marker === 0xDA) { scan = at; break; }
		if (marker === 0xD8 || marker >= 0xD0 && marker <= 0xD7 || marker === 0x01 || marker === 0xFF) { at += marker === 0xFF ? 1 : 2; continue; }
		at += 2 + (bytes[at + 2] << 8 | bytes[at + 3]);
	}
	for (let at = 0; at + 10 <= bytes.length; at++) {
		if (bytes[at] !== 0xFF || bytes[at + 1] !== 0xE1) continue;
		const length = bytes[at + 2] << 8 | bytes[at + 3], end = at + 2 + length;
		if (end > bytes.length || length < 8) continue;
		const main = scan < 0 || at < scan;
		if (text(bytes, at + 4, 6) === 'Exif\0\0') found.push({kind: 'exif', main, start: at + 10, end});
		else if (length > 31 && text(bytes, at + 4, XMP_JPEG.length) === XMP_JPEG) found.push({kind: 'xmp', main, start: at + 4 + XMP_JPEG.length, end});
		at = end - 1;
	}
	return found;
}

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

function pngChunks(bytes) {
	const out = [];
	for (let at = 8; at + 12 <= bytes.length;) {
		const size = big32(bytes, at), name = text(bytes, at + 4, 4);
		if (at + 12 + size > bytes.length) break;
		out.push({name, data: bytes.subarray(at + 8, at + 8 + size)});
		if (name === 'IEND') break;
		at += 12 + size;
	}
	return out;
}
function webpChunks(bytes) {
	const out = [];
	for (let at = 12; at + 8 <= bytes.length;) {
		const size = (bytes[at + 4] | bytes[at + 5] << 8 | bytes[at + 6] << 16 | bytes[at + 7] << 24) >>> 0, name = text(bytes, at, 4);
		if (at + 8 + size > bytes.length) break;
		out.push({name, data: bytes.subarray(at + 8, at + 8 + size)});
		at += 8 + size + (size & 1);
	}
	return out;
}

async function inflateZlib(part, limit = 16 << 20) {
	if (typeof DecompressionStream !== 'function') return null;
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

function* isoBoxes(bytes, at, end) {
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

function exifPayloadTiff(raw) {
	if (!raw || raw.length < 12) return null;
	const skip = 4 + big32(raw, 0);
	return skip < raw.length && tiff(raw.subarray(skip)) ? raw.slice(skip) : null;
}

function bmffMetadata(bytes) {
	const kinds = new Map(), cdsc = new Map();
	let primaryId = null, idat = null, iloc = null;
	for (const [type, from, to] of isoBoxes(bytes, 0, bytes.length)) {
		if (type !== 'meta' || from + 4 > to) continue;
		for (const [inner, iFrom, iTo] of isoBoxes(bytes, from + 4, to)) {
			if (inner === 'pitm' && iFrom + 6 <= iTo) primaryId = bytes[iFrom] === 0 ? big16(bytes, iFrom + 4) : iFrom + 8 <= iTo ? big32(bytes, iFrom + 4) : null;
			else if (inner === 'idat') idat = [iFrom, iTo];
			else if (inner === 'iloc') iloc = [iFrom, iTo];
			else if (inner === 'iref' && iFrom + 4 <= iTo) {
				const idLen = bytes[iFrom] === 0 ? 2 : 4;
				for (const [ref, rFrom, rTo] of isoBoxes(bytes, iFrom + 4, iTo)) {
					if (ref !== 'cdsc' || rFrom + idLen + 2 > rTo) continue;
					const fromId = idLen === 2 ? big16(bytes, rFrom) : big32(bytes, rFrom), n = big16(bytes, rFrom + idLen), list = [];
					for (let k = 0, p = rFrom + idLen + 2; k < n && p + idLen <= rTo; k++, p += idLen) list.push(idLen === 2 ? big16(bytes, p) : big32(bytes, p));
					cdsc.set(fromId, list);
				}
			}
			else if (inner === 'iinf' && iFrom + 6 <= iTo) {
				const ver = bytes[iFrom], start = iFrom + 4 + (ver === 0 ? 2 : 4);
				for (const [entry, eFrom, eTo] of isoBoxes(bytes, start, iTo)) {
					if (entry !== 'infe' || eFrom + 12 > eTo) continue;
					const ev = bytes[eFrom];
					if (ev < 2) continue;
					let at = eFrom + 4;
					const id = ev === 2 ? big16(bytes, at) : big32(bytes, at);
					at += (ev === 2 ? 2 : 4) + 2;
					if (at + 4 > eTo) continue;
					const itemType = text(bytes, at, 4); at += 4;
					while (at < eTo && bytes[at] !== 0) at++;
					at++;
					if (itemType === 'Exif') kinds.set(id, 'exif');
					else if (itemType === 'mime' && at < eTo) {
						let end = at;
						while (end < eTo && bytes[end] !== 0) end++;
						const mime = text(bytes, at, end - at);
						const encStart = end + 1;
						const unencoded = encStart >= eTo || bytes[encStart] === 0;
						if (mime === 'application/rdf+xml' && unencoded) kinds.set(id, 'xmp');
					}
				}
			}
		}
		break;
	}
	if (!kinds.size || !iloc) return {exif: null, xmp: null};
	const [lFrom, lTo] = iloc;
	if (lFrom + 8 > lTo) return {exif: null, xmp: null};
	const ver = bytes[lFrom];
	if (ver > 2) return {exif: null, xmp: null};
	let at = lFrom + 4;
	const offSize = bytes[at] >>> 4, lenSize = bytes[at] & 15; at++;
	const baseSize = bytes[at] >>> 4, idxSize = ver === 1 || ver === 2 ? bytes[at] & 15 : 0; at++;
	const count = ver < 2 ? big16(bytes, at) : big32(bytes, at); at += ver < 2 ? 2 : 4;
	const readN = n => {
		if (at + n > lTo) { at = lTo + 1; return 0; }
		let v = 0;
		for (let i = 0; i < n; i++) v = v * 256 + bytes[at++];
		return v;
	};
	let exif = null, xmp = null;
	for (let i = 0; i < count && at < lTo; i++) {
		const id = readN(ver < 2 ? 2 : 4);
		let method = 0;
		if (ver === 1 || ver === 2) method = readN(2) & 15;
		const dataRef = readN(2), base = readN(baseSize), extents = readN(2);
		if (at > lTo) break;
		const want = kinds.get(id);
		const parts = [];
		let ok = !!want && dataRef === 0 && (method === 0 || method === 1 && !!idat);
		const origin = method === 1 && idat ? idat[0] : 0, limit = method === 1 && idat ? idat[1] : bytes.length;
		for (let e = 0; e < extents; e++) {
			if (idxSize) readN(idxSize);
			const off = readN(offSize), len = readN(lenSize);
			if (at > lTo) { ok = false; break; }
			if (ok) {
				const start = origin + base + off;
				if (start < origin || start + len > limit) ok = false;
				else parts.push(bytes.subarray(start, start + len));
			}
		}
		if (!ok || !parts.length) continue;
		const payload = parts.length === 1 ? parts[0].slice() : join(parts);
		const isPrimary = primaryId !== null && Boolean(cdsc.get(id)?.includes(primaryId));
		if (want === 'exif') {
			const t = exifPayloadTiff(payload);
			if (t && (!exif || isPrimary)) exif = t;
		} else if (want === 'xmp' && (!xmp || isPrimary)) xmp = payload;
	}
	return {exif, xmp};
}

export async function metadataOf(bytes, {location = true} = {}) {
	let exif = null, xmp = null;
	if (bytes[0] === 0xFF && bytes[1] === 0xD8) {
		for (const segment of jpegSegments(bytes)) {
			if (!segment.main) continue;
			if (segment.kind === 'exif') exif ||= bytes.slice(segment.start, segment.end);
			else xmp ||= bytes.slice(segment.start, segment.end);
		}
	} else if (bytes[0] === 0x89 && text(bytes, 1, 3) === 'PNG') {
		for (const {name, data} of pngChunks(bytes)) {
			if (name === 'eXIf') exif ||= data.slice();
			else if (name === 'iTXt' && data.length > 21 && text(data, 0, 18) === 'XML:com.adobe.xmp\0' && (data[18] === 0 || data[18] === 1 && data[19] === 0)) {
				let at = 20, nul = 0;
				while (nul < 2 && at < data.length) if (data[at++] === 0) nul++;
				if (nul === 2) xmp ||= data[18] === 0 ? data.slice(at) : await inflateZlib(data.subarray(at));
			}
		}
	} else if (text(bytes, 0, 4) === 'RIFF' && text(bytes, 8, 4) === 'WEBP') {
		for (const {name, data} of webpChunks(bytes)) {
			if (name === 'EXIF') exif ||= data.slice(text(data, 0, 6) === 'Exif\0\0' ? 6 : 0);
			else if (name === 'XMP ') xmp ||= data.slice();
		}
	} else if (bytes.length >= 12 && SIGNATURE.every((value, at) => bytes[at] === value)) {
		for (const [type, from, to] of isoBoxes(bytes, 12, bytes.length)) {
			if (type === 'Exif' && !exif) exif = exifPayloadTiff(bytes.subarray(from, to));
			else if (type === 'xml ' && !xmp && to > from) xmp = bytes.slice(from, to);
		}
	} else if (bytes.length >= 12 && text(bytes, 4, 4) === 'ftyp') {
		({exif, xmp} = bmffMetadata(bytes));
	}
	if (exif && !tiff(exif)) exif = null;
	if (!exif && !xmp) return null;
	let removed = false;
	if (exif) { upright(exif); if (!location && cleanBlock(exif)) removed = true; }
	if (xmp) { uprightXmp(xmp); if (!location && cleanXmp(xmp)) removed = true; }
	return {exif, xmp, removed};
}

export const metadataBytes = meta => meta ? 12 + 20 + 8 + (meta.exif ? 12 + meta.exif.length : 0) + (meta.xmp ? 8 + meta.xmp.length : 0) : 0;

function box(type, ...parts) {
	const size = 8 + parts.reduce((sum, part) => sum + part.length, 0), out = new Uint8Array(size);
	out[0] = size >>> 24; out[1] = size >>> 16 & 255; out[2] = size >>> 8 & 255; out[3] = size & 255;
	for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
	let at = 8;
	for (const part of parts) { out.set(part, at); at += part.length; }
	return out;
}
const SIGNATURE = Uint8Array.of(0, 0, 0, 12, 0x4A, 0x58, 0x4C, 0x20, 0x0D, 0x0A, 0x87, 0x0A);
const FTYP = box('ftyp', Uint8Array.of(0x6A, 0x78, 0x6C, 0x20, 0, 0, 0, 0, 0x6A, 0x78, 0x6C, 0x20));

function makePngChunk(type, data) {
	const out = new Uint8Array(12 + data.length);
	out[0] = data.length >>> 24; out[1] = data.length >>> 16 & 255; out[2] = data.length >>> 8 & 255; out[3] = data.length & 255;
	for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
	out.set(data, 8);
	const sum = crc32(out.subarray(4, 8 + data.length)) >>> 0, end = 8 + data.length;
	out[end] = sum >>> 24; out[end + 1] = sum >>> 16 & 255; out[end + 2] = sum >>> 8 & 255; out[end + 3] = sum & 255;
	return out;
}

const packed = async bytes => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());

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

export async function pngColors({rgbaICC, colorSpace, transferFunction}) {
	const profile = async icc => makePngChunk('iCCP', join([textBytes('ICC profile\0\0'), await packed(icc)]));
	if (rgbaICC?.length) return text(rgbaICC, 16, 4) === 'RGB ' ? [await profile(rgbaICC)] : null;
	if (transferFunction !== 'srgb') return null;
	return colorSpace === 'srgb' ? [makePngChunk('sRGB', Uint8Array.of(1))] : colorSpace === 'display-p3' ? [makePngChunk('cICP', Uint8Array.of(12, 13, 0, 1)), await profile(displayP3Icc())] : null;
}

export async function encodeRgbaPng(width, height, samples, colors = []) {
	const deep = samples instanceof Uint16Array, stride = width * (deep ? 8 : 4), ihdr = new Uint8Array(13), hv = new DataView(ihdr.buffer);
	const data = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
	hv.setUint32(0, width); hv.setUint32(4, height); ihdr[8] = deep ? 16 : 8; ihdr[9] = 6;
	let y = 0;
	const stream = new ReadableStream({pull(c) {
		if (y >= height) { c.close(); return; }
		const rows = Math.min(64, height - y), chunk = new Uint8Array((stride + 1) * rows);
		for (let i = 0; i < rows; i++, y++) {
			const start = i * (stride + 1) + 1, from = y * stride;
			if (!deep) { chunk.set(data.subarray(from, from + stride), start); continue; }
			chunk[start - 1] = 1;
			for (let at = 0; at < stride; at += 2) {
				chunk[start + at] = data[from + at + 1] - (at < 8 ? 0 : data[from + at - 7]);
				chunk[start + at + 1] = data[from + at] - (at < 8 ? 0 : data[from + at - 8]);
			}
		}
		c.enqueue(chunk);
	}}).pipeThrough(new CompressionStream('deflate'));
	const idat = new Uint8Array(await new Response(stream).arrayBuffer());
	return join([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), makePngChunk('IHDR', ihdr), ...colors, makePngChunk('IDAT', idat), makePngChunk('IEND', new Uint8Array(0))]);
}

export function withPngMetadata(png, meta) {
	if (!meta || !meta.exif && !meta.xmp || png.length < 20 || png[0] !== 0x89 || text(png, 1, 3) !== 'PNG') return png;
	const parts = [png.subarray(0, 8)], added = [];
	if (meta.exif) added.push(makePngChunk('eXIf', meta.exif));
	if (meta.xmp) {
		const prefix = Uint8Array.from('XML:com.adobe.xmp\0\0\0\0\0', c => c.charCodeAt(0));
		added.push(makePngChunk('iTXt', join([prefix, meta.xmp])));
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
	if (!meta || !meta.exif && !meta.xmp) return jxl;
	const added = [...meta.exif ? [box('Exif', new Uint8Array(4), meta.exif)] : [], ...meta.xmp ? [box('xml ', meta.xmp)] : []];
	if (jxl[0] === 0xFF && jxl[1] === 0x0A) return join([SIGNATURE, FTYP, ...added, box('jxlc', jxl)]);
	if (!(jxl.length >= 12 && SIGNATURE.every((value, at) => jxl[at] === value))) return jxl;
	const head = [SIGNATURE], tail = [];
	let end = 12;
	for (const [type, from, to, at] of isoBoxes(jxl, 12, jxl.length)) {
		end = to;
		const whole = jxl.subarray(at, to);
		if (type === 'ftyp' || type === 'jxll') head.push(whole);
		else if (!/^(?:Exif|xml )$/.test(type === 'brob' ? text(jxl, from, 4) : type)) tail.push(whole);
	}
	return end === jxl.length ? join([...head, ...added, ...tail]) : jxl;
}

const PIXEL = Uint8Array.of(0xFF, 0x0A, 0, 0x10, 0x10, 0x14, 0x37, 2, 8, 6, 1, 0, 0x20, 0, 0x4B, 0x10, 0x25, 0x60, 5, 8, 0xE2, 0);
export async function unpackedMetadata(jxl, codec, {complete, signal} = {}) {
	if (!(jxl.length >= 12 && SIGNATURE.every((value, at) => jxl[at] === value))) return jxl;
	const packed = [...isoBoxes(jxl, 12, jxl.length)].filter(([type, from]) => type === 'brob' && /^(?:Exif|xml )$/.test(text(jxl, from, 4)));
	if (!packed.length) return jxl;
	await complete?.();
	const {exif, xmp} = await codec('decode', join([SIGNATURE, FTYP, ...packed.map(([, , to, at]) => jxl.subarray(at, to)), box('jxlc', PIXEL)]), {format: 'uint8'}, {signal});
	const own = await metadataOf(jxl) ?? {};
	return withMetadata(jxl, {exif: exif?.[0] ? exifPayloadTiff(exif[0]) : own.exif, xmp: xmp?.[0] ?? own.xmp});
}
