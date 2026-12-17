// SPDX-License-Identifier: AGPL-3.0-only
import {crc32} from '../images/crc32.mjs';

const TYPE_BYTES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];
const GPS_IFD = 0x8825, ORIENTATION = 0x0112;
const text = (bytes, at, length) => String.fromCharCode(...bytes.subarray(at, at + length));
const big16 = (bytes, at) => bytes[at] << 8 | bytes[at + 1];
const big32 = (bytes, at) => (bytes[at] << 24 | bytes[at + 1] << 16 | bytes[at + 2] << 8 | bytes[at + 3]) >>> 0;

function tiff(bytes) {
	if (bytes.length < 8) return null;
	const little = bytes[0] === 0x49 && bytes[1] === 0x49;
	if (!little && !(bytes[0] === 0x4D && bytes[1] === 0x4D)) return null;
	const u16 = at => little ? bytes[at] | bytes[at + 1] << 8 : bytes[at] << 8 | bytes[at + 1];
	const u32 = at => (little ? bytes[at] | bytes[at + 1] << 8 | bytes[at + 2] << 16 | bytes[at + 3] << 24 : bytes[at] << 24 | bytes[at + 1] << 16 | bytes[at + 2] << 8 | bytes[at + 3]) >>> 0;
	if (u16(2) !== 42) return null;
	const entries = at => {
		if (!at || at + 2 > bytes.length) return [];
		const count = u16(at), out = [];
		for (let n = 0; n < count && at + 2 + n * 12 + 12 <= bytes.length; n++) {
			const entry = at + 2 + n * 12, type = u16(entry + 2), length = (TYPE_BYTES[type] || 0) * u32(entry + 4);
			out.push({entry, tag: u16(entry), type, length, value: length > 4 ? u32(entry + 8) : entry + 8});
		}
		return out;
	};
	return {little, u16, u32, entries, first: u32(4)};
}

export function blankLocation(bytes) {
	const read = tiff(bytes);
	const pointer = read?.entries(read.first).find(entry => entry.tag === GPS_IFD);
	if (!pointer || pointer.value + 4 > bytes.length) return false;
	const at = read.u32(pointer.value);
	if (!at || at + 2 > bytes.length) return false;
	const entries = read.entries(at);
	if (!entries.length) return false;
	for (const entry of entries) {
		if (entry.length > 4 && entry.value + entry.length <= bytes.length) bytes.fill(0, entry.value, entry.value + entry.length);
		bytes.fill(0, entry.entry, entry.entry + 12);
	}
	bytes.fill(0, at, at + 2);
	const next = at + 2 + entries.length * 12;
	if (next + 4 <= bytes.length) bytes.fill(0, next, next + 4);
	return true;
}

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

export function blankXmpLocation(bytes) {
	let source = '';
	for (let at = 0; at < bytes.length; at += 32768) source += String.fromCharCode(...bytes.subarray(at, at + 32768));
	let found = false;
	for (const pattern of [/<(([\w-]+):GPS\w*)\b[^>]*?(?:\/>|>[\s\S]*?<\/\1\s*>)/g, /\s[\w-]+:GPS\w*\s*=\s*(?:"[^"]*"|'[^']*')/g])
		for (const match of source.matchAll(pattern)) { bytes.fill(0x20, match.index, match.index + match[0].length); found = true; }
	return found;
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

export function jpegWithoutLocation(bytes) {
	const out = bytes.slice();
	let removed = false;
	for (const segment of jpegSegments(out)) {
		const part = out.subarray(segment.start, segment.end);
		if (segment.kind === 'exif' ? blankLocation(part) : blankXmpLocation(part)) removed = true;
	}
	return {bytes: removed ? out : bytes, removed};
}

export function withoutLocation(bytes) {
	if (bytes[0] === 0xFF && bytes[1] === 0xD8) return jpegWithoutLocation(bytes);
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
		if (png ? name === 'eXIf' : name === 'EXIF') changed = blankLocation(data.subarray(!png && text(data, 0, 6) === 'Exif\0\0' ? 6 : 0));
		else if (!png && name === 'XMP ') changed = blankXmpLocation(data);
		else if (png && name === 'iTXt' && size > 21 && text(data, 0, 18) === 'XML:com.adobe.xmp\0') {
			if (data[18] === 0) changed = blankXmpLocation(data);
			else { drop.push([at, next]); removed = true; }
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

export function jpegWithoutMetadata(bytes) {
	const kept = [bytes.subarray(0, 2)];
	let at = 2, removed = false, turn = 1;
	while (at + 4 <= bytes.length && bytes[at] === 0xFF && bytes[at + 1] !== 0xDA) {
		const marker = bytes[at + 1], end = at + 2 + big16(bytes, at + 2);
		if (end > bytes.length) break;
		if (marker === 0xE1 && text(bytes, at + 4, 6) === 'Exif\0\0') {
			const read = tiff(bytes.subarray(at + 10, end)), entry = read?.entries(read.first).find(each => each.tag === ORIENTATION && each.type === 3);
			if (entry) turn = read.u16(entry.value) || 1;
		}
		if (marker === 0xE1 || marker === 0xED || marker === 0xFE) removed = true; else kept.push(bytes.subarray(at, end));
		at = end;
	}
	if (!removed) return {bytes, removed};
	if (turn !== 1) kept.splice(1, 0, Uint8Array.of(0xFF, 0xE1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4D, 0x4D, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, turn, 0, 0, 0, 0, 0, 0));
	kept.push(bytes.subarray(at));
	return {bytes: join(kept), removed};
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
	if (exif) { upright(exif); if (!location && blankLocation(exif)) removed = true; }
	if (xmp) { uprightXmp(xmp); if (!location && blankXmpLocation(xmp)) removed = true; }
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
const join = parts => { const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0)); let at = 0; for (const part of parts) { out.set(part, at); at += part.length; } return out; };

function makePngChunk(type, data) {
	const out = new Uint8Array(12 + data.length);
	out[0] = data.length >>> 24; out[1] = data.length >>> 16 & 255; out[2] = data.length >>> 8 & 255; out[3] = data.length & 255;
	for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
	out.set(data, 8);
	const sum = crc32(out.subarray(4, 8 + data.length)) >>> 0, end = 8 + data.length;
	out[end] = sum >>> 24; out[end + 1] = sum >>> 16 & 255; out[end + 2] = sum >>> 8 & 255; out[end + 3] = sum & 255;
	return out;
}

export async function encodeRgbaPng(width, height, data) {
	const stride = width * 4, ihdr = new Uint8Array(13), hv = new DataView(ihdr.buffer);
	hv.setUint32(0, width); hv.setUint32(4, height); ihdr[8] = 8; ihdr[9] = 6;
	let y = 0;
	const stream = new ReadableStream({pull(c) {
		if (y >= height) { c.close(); return; }
		const rows = Math.min(64, height - y), chunk = new Uint8Array((stride + 1) * rows);
		for (let i = 0; i < rows; i++, y++) chunk.set(data.subarray(y * stride, (y + 1) * stride), i * (stride + 1) + 1);
		c.enqueue(chunk);
	}}).pipeThrough(new CompressionStream('deflate'));
	const idat = new Uint8Array(await new Response(stream).arrayBuffer());
	return join([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), makePngChunk('IHDR', ihdr), makePngChunk('IDAT', idat), makePngChunk('IEND', new Uint8Array(0))]);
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
	for (const [type, , to, at] of isoBoxes(jxl, 12, jxl.length)) {
		end = to;
		const whole = jxl.subarray(at, to);
		if (type === 'ftyp' || type === 'jxll') head.push(whole);
		else if (type !== 'Exif' && type !== 'xml ') tail.push(whole);
	}
	return end === jxl.length ? join([...head, ...added, ...tail]) : jxl;
}
