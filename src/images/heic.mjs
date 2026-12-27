// SPDX-License-Identifier: AGPL-3.0-only
import {crc32} from './crc32.mjs';

export const HEIC_VERSION = 'libheif-1.23.7';
export const HEIC_FILES = Object.freeze([
	Object.freeze({
		name: 'runtime',
		flat: 'libheif-1.23.7.js',
		url: 'https://rapier.website/plugins/libheif-1.23.7.js',
		path: 'images/vendor/libheif/libheif.js',
		bytes: 91309,
		sha256: 'ec22b8b60ac056c354d476168e5e27e8f7db92250a0b6f607a96e52ff11db926',
		sri: 'BGZ7YU3CxrG9NMDJNqyQNRf1j849LIDvSPRX5mll2boqkCAMEKc/cwddND7uLbWd',
		license: 'LGPL-3.0-or-later',
	}),
	Object.freeze({
		name: 'wasm',
		flat: 'libheif-1.23.7.wasm',
		url: 'https://rapier.website/plugins/libheif-1.23.7.wasm',
		path: 'images/vendor/libheif/libheif.wasm',
		bytes: 1456884,
		sha256: '9bf5bc3831018db9c8a44772afe4bdd4580d958564284178de141985606e3ede',
		sri: 'RaOY6ttgC/jsF/Gmn0IzUnq/c7q4sV+fvpLHWiN+eOHDcj+/cXu39MPXLKHrAzNu',
		license: 'LGPL-3.0-or-later',
	}),
]);

export const hostedHeicFile = file => 'rapier-heic-' + file.name + '-' + file.sha256.slice(0, 16) + '.txt';

const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1']);
const AVIF_BRANDS = new Set(['avif', 'avis', 'avio']);
const MAX_DIMENSION = 65536;
const MAX_PIXELS = 268_435_456;
const TYPE_BYTES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];
const ORIENTATION_TAG = 0x0112;
const JXL_SIGNATURE = Uint8Array.of(0, 0, 0, 12, 0x4A, 0x58, 0x4C, 0x20, 0x0D, 0x0A, 0x87, 0x0A);

const ascii = (bytes, at, len) => {
	if (at < 0 || at + len > bytes.length) return '';
	let out = '';
	for (let i = 0; i < len; i++) out += String.fromCharCode(bytes[at + i]);
	return out;
};
const u16 = (bytes, at) => (bytes[at] << 8) | bytes[at + 1];
const u32 = (bytes, at) => ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
const toBytes = input => input instanceof Uint8Array ? input : input instanceof ArrayBuffer ? new Uint8Array(input) : ArrayBuffer.isView(input) ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : null;

function* bmffBoxes(bytes, start, end) {
	let at = start;
	while (at + 8 <= end) {
		let size = u32(bytes, at), head = 8;
		if (size === 1) {
			if (at + 16 > end) return;
			const hi = u32(bytes, at + 8), lo = u32(bytes, at + 12);
			size = hi * 4294967296 + lo;
			if (!Number.isSafeInteger(size)) return;
			head = 16;
		} else if (size === 0) {
			size = end - at;
		}
		if (size < head || at + size > end) return;
		yield [ascii(bytes, at + 4, 4), at + head, at + size, at];
		at += size;
	}
}

function readBrands(bytes) {
	if (!bytes || bytes.length < 16 || ascii(bytes, 4, 4) !== 'ftyp') return null;
	let ftypEnd = u32(bytes, 0), head = 8;
	if (ftypEnd === 1) {
		if (bytes.length < 24) return null;
		ftypEnd = u32(bytes, 8) * 4294967296 + u32(bytes, 12);
		head = 16;
	} else if (ftypEnd === 0) {
		ftypEnd = bytes.length;
	}
	if (ftypEnd < head + 8) return null;
	const limit = Math.min(bytes.length, ftypEnd);
	const major = ascii(bytes, head, 4);
	const compat = [];
	for (let at = head + 8; at + 4 <= limit; at += 4) compat.push(ascii(bytes, at, 4));
	return {major, compat};
}

function inspectPrimaryMeta(bytes) {
	const itemTypes = new Map();
	const itemMimes = new Map();
	const cdscRefs = new Map();
	const props = [];
	const ipmas = [];
	let primaryId = null, idat = null, iloc = null, hasMdat = false, hasHevcItem = false, hasAv1Item = false;

	for (const [type, from, to] of bmffBoxes(bytes, 0, bytes.length)) {
		if (type === 'mdat' && to > from) hasMdat = true;
		if (type !== 'meta' || from + 4 > to) continue;
		for (const [inner, iFrom, iTo] of bmffBoxes(bytes, from + 4, to)) {
			if (inner === 'pitm' && iFrom + 6 <= iTo) {
				const ver = bytes[iFrom];
				primaryId = ver === 0 ? u16(bytes, iFrom + 4) : iFrom + 8 <= iTo ? u32(bytes, iFrom + 4) : null;
			} else if (inner === 'idat') {
				idat = [iFrom, iTo];
			} else if (inner === 'iloc') {
				iloc = [iFrom, iTo];
			} else if (inner === 'iinf' && iFrom + 6 <= iTo) {
				const ver = bytes[iFrom], start = iFrom + 4 + (ver === 0 ? 2 : 4);
				for (const [entry, eFrom, eTo] of bmffBoxes(bytes, start, iTo)) {
					if (entry !== 'infe' || eFrom + 12 > eTo) continue;
					const ev = bytes[eFrom];
					if (ev < 2) continue;
					let at = eFrom + 4;
					const id = ev === 2 ? u16(bytes, at) : u32(bytes, at);
					at += (ev === 2 ? 2 : 4) + 2;
					if (at + 4 > eTo) continue;
					const itemType = ascii(bytes, at, 4);
					at += 4;
					itemTypes.set(id, itemType);
					if (itemType === 'hvc1' || itemType === 'hev1') hasHevcItem = true;
					if (itemType === 'av01') hasAv1Item = true;
					while (at < eTo && bytes[at] !== 0) at++;
					at++;
					if (itemType === 'mime' && at < eTo) {
						let end = at;
						while (end < eTo && bytes[end] !== 0) end++;
						const mime = ascii(bytes, at, end - at);
						const encStart = end + 1;
						const unencoded = encStart >= eTo || bytes[encStart] === 0;
						if (unencoded) itemMimes.set(id, mime);
					}
				}
			} else if (inner === 'iref' && iFrom + 4 <= iTo) {
				const ver = bytes[iFrom], idSize = ver === 0 ? 2 : 4;
				for (const [refType, rFrom, rTo] of bmffBoxes(bytes, iFrom + 4, iTo)) {
					if (rFrom + idSize + 2 > rTo) continue;
					const fromId = idSize === 2 ? u16(bytes, rFrom) : u32(bytes, rFrom);
					const count = u16(bytes, rFrom + idSize);
					let at = rFrom + idSize + 2;
					const targets = [];
					for (let i = 0; i < count && at + idSize <= rTo; i++, at += idSize) {
						targets.push(idSize === 2 ? u16(bytes, at) : u32(bytes, at));
					}
					if (refType === 'cdsc') cdscRefs.set(fromId, targets);
				}
			} else if (inner === 'iprp') {
				for (const [leaf, lFrom, lTo] of bmffBoxes(bytes, iFrom, iTo)) {
					if (leaf === 'ipco') {
						for (const prop of bmffBoxes(bytes, lFrom, lTo)) props.push(prop);
					} else if (leaf === 'ipma') {
						ipmas.push([lFrom, lTo]);
					}
				}
			}
		}
	}

	if (primaryId === null) {
		for (const [id, itemType] of itemTypes) {
			if (itemType === 'hvc1' || itemType === 'hev1' || itemType === 'grid' || itemType === 'iden' || itemType === 'iovl') {
				primaryId = id;
				break;
			}
		}
	}

	const primaryProps = [];
	if (primaryId !== null && props.length) {
		for (const [mFrom, mTo] of ipmas) {
			if (mFrom + 8 > mTo) continue;
			const ver = bytes[mFrom], wide = Boolean(bytes[mFrom + 3] & 1), count = u32(bytes, mFrom + 4);
			let at = mFrom + 8;
			for (let i = 0; i < count && at < mTo; i++) {
				const idLen = ver < 1 ? 2 : 4;
				if (at + idLen + 1 > mTo) break;
				const id = ver < 1 ? u16(bytes, at) : u32(bytes, at);
				at += idLen;
				const assocs = bytes[at++], step = wide ? 2 : 1;
				if (at + assocs * step > mTo) break;
				for (let j = 0; j < assocs; j++, at += step) {
					if (id !== primaryId) continue;
					const idx = wide ? u16(bytes, at) & 0x7fff : bytes[at] & 0x7f;
					if (idx >= 1 && idx <= props.length) primaryProps.push(props[idx - 1]);
				}
			}
		}
	}

	return {
		primaryId,
		itemTypes,
		itemMimes,
		cdscRefs,
		props,
		primaryProps: primaryProps.length ? primaryProps : props,
		idat,
		iloc,
		hasMdat,
		hasHevcItem,
		hasAv1Item,
	};
}

export function isHeic(input) {
	const bytes = toBytes(input);
	const brands = bytes ? readBrands(bytes) : null;
	if (!brands) return false;
	const all = [brands.major, ...brands.compat];
	if (HEIC_BRANDS.has(brands.major)) {
		if (brands.major === 'mif1' || brands.major === 'msf1') {
			if (all.some(b => AVIF_BRANDS.has(b)) && !all.some(b => b !== 'mif1' && b !== 'msf1' && HEIC_BRANDS.has(b))) {
				if (bytes.length > 64) {
					const meta = inspectPrimaryMeta(bytes);
					if (meta.hasAv1Item && !meta.hasHevcItem) return false;
				} else {
					return false;
				}
			}
			if (bytes.length > 64) {
				const meta = inspectPrimaryMeta(bytes);
				if (meta.hasAv1Item && !meta.hasHevcItem) return false;
			}
		}
		return true;
	}
	return all.some(b => b !== 'mif1' && b !== 'msf1' && HEIC_BRANDS.has(b));
}

function validIcc(icc) {
	if (!icc || icc.length < 132 || u32(icc, 0) !== icc.length) return null;
	if (ascii(icc, 36, 4) !== 'acsp') return null;
	const space = ascii(icc, 16, 4);
	return space === 'RGB ' || space === 'GRAY' ? icc : null;
}

export function parseHeicMeta(input) {
	const bytes = toBytes(input);
	if (!bytes || !isHeic(bytes)) return null;
	const brands = readBrands(bytes);
	const info = inspectPrimaryMeta(bytes);

	let width = 0, height = 0, bitDepth = 8, hasAlpha = false;
	let rotationDegrees = 0, mirrorAxis = null;
	let icc = null, cicp = null;

	for (const [prop, pFrom, pTo] of info.primaryProps) {
		if (prop === 'ispe' && pFrom + 12 <= pTo) {
			const w = u32(bytes, pFrom + 4), h = u32(bytes, pFrom + 8);
			if (w > 0 && h > 0) { width = w; height = h; }
		} else if (prop === 'pixi' && pFrom + 5 <= pTo) {
			const channels = bytes[pFrom + 4];
			if (channels >= 1 && pFrom + 5 + channels <= pTo) {
				let maxBits = 0;
				for (let c = 0; c < channels; c++) maxBits = Math.max(maxBits, bytes[pFrom + 5 + c]);
				if (maxBits >= 8 && maxBits <= 16) bitDepth = maxBits;
				if (channels >= 4) hasAlpha = true;
			}
		} else if (prop === 'hvcC' && pFrom + 17 <= pTo) {
			const lumaMinus8 = bytes[pFrom + 17] & 0x07;
			const chromaMinus8 = bytes[pFrom + 18] !== undefined ? bytes[pFrom + 18] & 0x07 : 0;
			const hvcBits = 8 + Math.max(lumaMinus8, chromaMinus8);
			if (hvcBits > bitDepth && hvcBits <= 16) bitDepth = hvcBits;
		} else if (prop === 'auxC' && pFrom + 5 < pTo) {
			let end = pFrom + 4;
			while (end < pTo && bytes[end] !== 0) end++;
			const urn = ascii(bytes, pFrom + 4, end - (pFrom + 4));
			if (urn.includes('alpha')) hasAlpha = true;
		} else if (prop === 'irot' && pFrom + 1 <= pTo) {
			rotationDegrees = (bytes[pFrom] & 0x03) * 90;
		} else if (prop === 'imir' && pFrom + 1 <= pTo) {
			mirrorAxis = (bytes[pFrom] & 0x01) === 0 ? 'vertical' : 'horizontal';
		} else if (prop === 'colr' && pFrom + 4 <= pTo) {
			const kind = ascii(bytes, pFrom, 4);
			if ((kind === 'prof' || kind === 'rICC') && !icc && pTo > pFrom + 4) {
				icc = validIcc(bytes.slice(pFrom + 4, pTo));
			} else if (kind === 'nclx' && !cicp && pFrom + 11 <= pTo) {
				cicp = {
					primaries: u16(bytes, pFrom + 4),
					transfer: u16(bytes, pFrom + 6),
					matrix: u16(bytes, pFrom + 8),
					fullRange: Boolean(bytes[pFrom + 10] & 0x80),
				};
			}
		}
	}

	const swap = rotationDegrees === 90 || rotationDegrees === 270;
	const displayWidth = swap ? height : width;
	const displayHeight = swap ? width : height;

	return {
		majorBrand: brands.major,
		compatibleBrands: brands.compat,
		primaryId: info.primaryId,
		width,
		height,
		displayWidth,
		displayHeight,
		bitDepth,
		hasAlpha,
		rotationDegrees,
		mirrorAxis,
		icc,
		cicp,
		hasMdat: info.hasMdat || Boolean(info.idat),
	};
}

export function heicBitDepth(input) {
	return parseHeicMeta(input)?.bitDepth ?? 8;
}

export function heicIcc(input) {
	return parseHeicMeta(input)?.icc ?? null;
}

export function heicCicp(input) {
	const c = parseHeicMeta(input)?.cicp;
	if (!c) return null;
	const colorSpace =
		c.primaries === 9 ? 'rec2020'
		: c.primaries === 11 || c.primaries === 12 ? 'display-p3'
		: [1, 2, 5, 6].includes(c.primaries) ? 'srgb'
		: null;
	const transferFunction =
		c.transfer === 16 ? 'pq'
		: c.transfer === 18 ? 'hlg'
		: c.transfer === 8 ? 'linear'
		: [1, 2, 6, 13, 14, 15].includes(c.transfer) ? 'srgb'
		: null;
	if (!colorSpace || !transferFunction) return null;
	if (colorSpace === 'srgb' && transferFunction === 'srgb') return null;
	return {colorSpace, transferFunction};
}

function parseTiff(bytes) {
	if (!bytes || bytes.length < 8) return null;
	const little = bytes[0] === 0x49 && bytes[1] === 0x49;
	if (!little && !(bytes[0] === 0x4D && bytes[1] === 0x4D)) return null;
	const r16 = at => little ? bytes[at] | (bytes[at + 1] << 8) : (bytes[at] << 8) | bytes[at + 1];
	const r32 = at => (little
		? bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)
		: (bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
	if (r16(2) !== 42) return null;
	const first = r32(4);
	if (!first || first + 2 > bytes.length) return null;
	const count = r16(first), entries = [];
	for (let n = 0; n < count && first + 2 + n * 12 + 12 <= bytes.length; n++) {
		const entry = first + 2 + n * 12, type = r16(entry + 2), length = (TYPE_BYTES[type] || 0) * r32(entry + 4);
		entries.push({entry, tag: r16(entry), type, length, value: length > 4 ? r32(entry + 8) : entry + 8});
	}
	return {little, entries};
}

function resetExifOrientation(tiffBytes) {
	const parsed = parseTiff(tiffBytes);
	const hit = parsed?.entries.find(e => e.tag === ORIENTATION_TAG && e.type === 3);
	if (!hit || hit.value + 2 > tiffBytes.length) return;
	tiffBytes[hit.value] = parsed.little ? 1 : 0;
	tiffBytes[hit.value + 1] = parsed.little ? 0 : 1;
}

function resetXmpOrientation(xmpBytes) {
	let source = '';
	for (let at = 0; at < xmpBytes.length; at += 32768) {
		source += String.fromCharCode(...xmpBytes.subarray(at, at + 32768));
	}
	const re = /(tiff:Orientation\s*=\s*["'][ \t]*)([2-8])([ \t]*["'])|(<tiff:Orientation\b[^>]*>[ \t\r\n]*)([2-8])([ \t\r\n]*<\/tiff:Orientation\s*>)/g;
	for (const match of source.matchAll(re)) {
		const pre = match[1] ?? match[4];
		xmpBytes[match.index + pre.length] = 0x31;
	}
}

function exifPayloadToTiff(raw) {
	if (!raw || raw.length < 10) return null;
	if (parseTiff(raw)) return raw.slice();
	const prefix = u32(raw, 0);
	const skip = 4 + prefix;
	if (skip < raw.length) {
		const sub = raw.subarray(skip);
		if (sub.length >= 6 && ascii(sub, 0, 6) === 'Exif\0\0' && parseTiff(sub.subarray(6))) return sub.slice(6);
		if (parseTiff(sub)) return sub.slice();
	}
	return null;
}

const concatBytes = parts => {
	const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
	let at = 0;
	for (const p of parts) { out.set(p, at); at += p.length; }
	return out;
};

export function extractHeicMetadata(input, {resetOrientation = true} = {}) {
	const bytes = toBytes(input);
	if (!bytes || bytes.length < 16 || ascii(bytes, 4, 4) !== 'ftyp') return {exif: null, xmp: null};
	const info = inspectPrimaryMeta(bytes);
	if (!info.iloc) return {exif: null, xmp: null};

	const candidates = new Map();
	for (const [id, itemType] of info.itemTypes) {
		if (itemType === 'Exif') candidates.set(id, 'exif');
		else if (itemType === 'mime' && info.itemMimes.get(id) === 'application/rdf+xml') candidates.set(id, 'xmp');
	}
	if (!candidates.size) return {exif: null, xmp: null};

	const linksToPrimary = id => {
		if (info.primaryId === null) return false;
		const refs = info.cdscRefs.get(id);
		return Boolean(refs && refs.includes(info.primaryId));
	};

	const [lFrom, lTo] = info.iloc;
	if (lFrom + 8 > lTo) return {exif: null, xmp: null};
	const ver = bytes[lFrom];
	if (ver > 2) return {exif: null, xmp: null};
	let at = lFrom + 4;
	const offSize = bytes[at] >>> 4, lenSize = bytes[at] & 15; at++;
	const baseSize = bytes[at] >>> 4, idxSize = ver === 1 || ver === 2 ? bytes[at] & 15 : 0; at++;
	const count = ver < 2 ? u16(bytes, at) : u32(bytes, at); at += ver < 2 ? 2 : 4;
	const readN = n => {
		if (at + n > lTo) { at = lTo + 1; return 0; }
		let v = 0;
		for (let i = 0; i < n; i++) v = v * 256 + bytes[at++];
		return v;
	};

	let primaryExif = null, fallbackExif = null, primaryXmp = null, fallbackXmp = null;
	for (let i = 0; i < count && at < lTo; i++) {
		const id = readN(ver < 2 ? 2 : 4);
		let method = 0;
		if (ver === 1 || ver === 2) method = readN(2) & 15;
		const dataRef = readN(2), base = readN(baseSize), extents = readN(2);
		if (at > lTo) break;
		const want = candidates.get(id);
		const parts = [];
		let ok = Boolean(want) && dataRef === 0 && (method === 0 || (method === 1 && Boolean(info.idat)));
		const origin = method === 1 && info.idat ? info.idat[0] : 0;
		const limit = method === 1 && info.idat ? info.idat[1] : bytes.length;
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
		const payload = parts.length === 1 ? parts[0].slice() : concatBytes(parts);
		if (want === 'exif') {
			const tiff = exifPayloadToTiff(payload);
			if (tiff) {
				if (linksToPrimary(id)) primaryExif ||= tiff;
				else fallbackExif ||= tiff;
			}
		} else if (want === 'xmp') {
			if (linksToPrimary(id)) primaryXmp ||= payload;
			else fallbackXmp ||= payload;
		}
	}

	const exif = primaryExif || fallbackExif;
	const xmp = primaryXmp || fallbackXmp;
	if (resetOrientation) {
		if (exif) resetExifOrientation(exif);
		if (xmp) resetXmpOrientation(xmp);
	}
	return {exif, xmp};
}

function makeBox(type, ...parts) {
	const size = 8 + parts.reduce((s, p) => s + p.length, 0), out = new Uint8Array(size);
	out[0] = size >>> 24; out[1] = (size >>> 16) & 255; out[2] = (size >>> 8) & 255; out[3] = size & 255;
	for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
	let at = 8;
	for (const p of parts) { out.set(p, at); at += p.length; }
	return out;
}

const JXL_FTYP = makeBox('ftyp', Uint8Array.of(0x6A, 0x78, 0x6C, 0x20, 0, 0, 0, 0, 0x6A, 0x78, 0x6C, 0x20));

function makePngChunk(type, data) {
	const out = new Uint8Array(12 + data.length);
	out[0] = data.length >>> 24; out[1] = (data.length >>> 16) & 255; out[2] = (data.length >>> 8) & 255; out[3] = data.length & 255;
	for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
	out.set(data, 8);
	const sum = crc32(out.subarray(4, 8 + data.length)) >>> 0, end = 8 + data.length;
	out[end] = sum >>> 24; out[end + 1] = (sum >>> 16) & 255; out[end + 2] = (sum >>> 8) & 255; out[end + 3] = sum & 255;
	return out;
}

export function carryHeicMetadata(targetBytes, metaOrSource) {
	const out = toBytes(targetBytes);
	if (!out || !metaOrSource) return out;
	const meta = metaOrSource instanceof Uint8Array || ArrayBuffer.isView(metaOrSource) || metaOrSource instanceof ArrayBuffer
		? extractHeicMetadata(metaOrSource, {resetOrientation: true})
		: metaOrSource;
	if (!meta || (!meta.exif && !meta.xmp)) return out;

	if (out.length >= 2 && out[0] === 0xFF && out[1] === 0x0A) {
		const added = [
			...(meta.exif ? [makeBox('Exif', new Uint8Array(4), meta.exif)] : []),
			...(meta.xmp ? [makeBox('xml ', meta.xmp)] : []),
		];
		return concatBytes([JXL_SIGNATURE, JXL_FTYP, ...added, makeBox('jxlc', out)]);
	}
	if (out.length >= 12 && JXL_SIGNATURE.every((v, i) => out[i] === v)) {
		const added = [
			...(meta.exif ? [makeBox('Exif', new Uint8Array(4), meta.exif)] : []),
			...(meta.xmp ? [makeBox('xml ', meta.xmp)] : []),
		];
		const head = [JXL_SIGNATURE], tail = [];
		let end = 12;
		for (const [type, , to, at] of bmffBoxes(out, 12, out.length)) {
			end = to;
			const whole = out.subarray(at, to);
			if (type === 'ftyp' || type === 'jxll') head.push(whole);
			else if (type !== 'Exif' && type !== 'xml ') tail.push(whole);
		}
		return end === out.length ? concatBytes([...head, ...added, ...tail]) : out;
	}
	if (out.length >= 20 && out[0] === 0x89 && ascii(out, 1, 3) === 'PNG') {
		const parts = [out.subarray(0, 8)], added = [];
		if (meta.exif) added.push(makePngChunk('eXIf', meta.exif));
		if (meta.xmp) {
			const prefix = Uint8Array.from('XML:com.adobe.xmp\0\0\0\0\0', c => c.charCodeAt(0));
			added.push(makePngChunk('iTXt', concatBytes([prefix, meta.xmp])));
		}
		let inserted = false;
		for (let at = 8; at + 12 <= out.length;) {
			const size = u32(out, at), name = ascii(out, at + 4, 4), end = at + 12 + size;
			if (end > out.length) return out;
			if (name === 'IEND') { parts.push(...added, out.subarray(at, end)); inserted = true; break; }
			if (name !== 'eXIf' && !(name === 'iTXt' && size > 18 && ascii(out, at + 8, 18) === 'XML:com.adobe.xmp\0')) {
				parts.push(out.subarray(at, end));
			}
			at = end;
		}
		return inserted ? concatBytes(parts) : out;
	}
	return out;
}


let runtimeLoaded = false;
let assetPromise = null;
let workerState = null;

export function isHeicLoaded() {
	return runtimeLoaded;
}

async function verifySri(bytes, expectedSri) {
	if (!expectedSri || !globalThis.crypto?.subtle) return true;
	const expectedB64 = expectedSri.startsWith('sha384-') ? expectedSri.slice(7) : expectedSri;
	if (!expectedB64) return true;
	const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-384', bytes));
	let bin = '';
	for (let i = 0; i < digest.length; i++) bin += String.fromCharCode(digest[i]);
	return btoa(bin) === expectedB64;
}

function expectedSameOrigin() {
	if (typeof globalThis.__RAPIER_HEIC_ORIGIN === 'string' && globalThis.__RAPIER_HEIC_ORIGIN) {
		return globalThis.__RAPIER_HEIC_ORIGIN;
	}
	const loc = globalThis.location;
	if (loc && typeof loc.origin === 'string' && loc.origin && loc.origin !== 'null') {
		return loc.origin;
	}
	return '';
}

function assertSameOriginUrl(url, origin) {
	const resolved = origin ? new URL(url, origin) : new URL(url);
	if (origin && resolved.origin !== origin) {
		throw Object.assign(new Error('Refused cross-origin HEIC decoder URL.'), {code: 'IMAGE_UNSUPPORTED'});
	}
	return resolved.href;
}

async function fetchSameOriginPair(jsUrl, wasmUrl, origin, verifyPinned) {
	const safeJs = assertSameOriginUrl(jsUrl, origin);
	const safeWasm = assertSameOriginUrl(wasmUrl, origin);
	const [jsRes, wasmRes] = await Promise.all([
		fetch(safeJs, {credentials: 'same-origin'}),
		fetch(safeWasm, {credentials: 'same-origin'}),
	]);
	if (!jsRes.ok || !wasmRes.ok) return null;
	const [jsBuf, wasmBuf] = await Promise.all([jsRes.arrayBuffer(), wasmRes.arrayBuffer()]);
	const jsBytes = new Uint8Array(jsBuf), wasmBytes = new Uint8Array(wasmBuf);
	if (jsBytes.length < 64 || wasmBytes.length < 8 || wasmBytes[0] !== 0x00 || wasmBytes[1] !== 0x61 || wasmBytes[2] !== 0x73 || wasmBytes[3] !== 0x6D) {
		return null;
	}
	if (verifyPinned) {
		const [okJs, okWasm] = await Promise.all([
			verifySri(jsBytes, HEIC_FILES[0].sri),
			verifySri(wasmBytes, HEIC_FILES[1].sri),
		]);
		if (!okJs || !okWasm) return null;
	}
	return {jsText: new TextDecoder().decode(jsBytes), jsBytes, wasmBytes};
}

function decodeResourcePayload(raw) {
	if (!raw) return null;
	if (raw instanceof Uint8Array) return raw;
	if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
	if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
	if (typeof raw === 'string') {
		if (globalThis.RapierBundleIO?.fromBase64) return globalThis.RapierBundleIO.fromBase64(raw);
		const bin = atob(raw);
		const out = new Uint8Array(bin.length);
		for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
		return out;
	}
	if (typeof raw === 'object' && raw.bytes) return decodeResourcePayload(raw.bytes);
	if (typeof raw === 'object' && raw.base64) return decodeResourcePayload(raw.base64);
	return null;
}

async function loadFromPlatformResources() {
	const res = globalThis.window?.RapierPlatform?.resources || globalThis.RapierPlatform?.resources;
	if (!res || typeof res.read !== 'function') return null;
	try {
		if (typeof res.ensure === 'function') {
			await res.ensure('rapier-heic-runtime');
			await res.ensure('rapier-heic-wasm');
		}
		const [rawJs, rawWasm] = await Promise.all([
			res.read('rapier-heic-runtime'),
			res.read('rapier-heic-wasm'),
		]);
		const jsBytes = decodeResourcePayload(rawJs);
		const wasmBytes = decodeResourcePayload(rawWasm);
		if (jsBytes?.length > 64 && wasmBytes?.length > 8 && wasmBytes[0] === 0x00 && wasmBytes[1] === 0x61) {
			return {jsText: new TextDecoder().decode(jsBytes), wasmBytes};
		}
	} catch (_) {}
	return null;
}

async function fetchLibheifAssets() {
	if (assetPromise) return assetPromise;
	assetPromise = (async () => {
		const origin = expectedSameOrigin();

		if (globalThis.__RAPIER_LIBHEIF_URLS) {
			const {jsUrl, wasmUrl} = globalThis.__RAPIER_LIBHEIF_URLS;
			const loaded = await fetchSameOriginPair(jsUrl, wasmUrl, origin, false);
			if (!loaded) throw Object.assign(new Error('This picture could not be opened: the HEIC decoder is unavailable.'), {code: 'IMAGE_UNSUPPORTED'});
			return {jsText: loaded.jsText, wasmBytes: loaded.wasmBytes};
		}

		if (!origin && typeof process === 'object' && process.versions?.node) {
			const fsMod = await import('node:' + 'fs/promises');
			const stackMatch = /(file:\/\/[^\s)]+\/images\/heic\.mjs)/.exec(new Error().stack || '');
			const baseUrl = stackMatch ? stackMatch[1] : new URL('file://' + process.cwd() + '/repo/images/heic.mjs').href;
			const [jsBuf, wasmBuf] = await Promise.all([
				fsMod.readFile(new URL('./vendor/libheif/libheif.js', baseUrl)),
				fsMod.readFile(new URL('./vendor/libheif/libheif.wasm', baseUrl)),
			]);
			return {
				jsText: new TextDecoder().decode(jsBuf),
				wasmBytes: new Uint8Array(wasmBuf.buffer, wasmBuf.byteOffset, wasmBuf.byteLength),
			};
		}

		if (origin === 'https://rapier.local') {
			// Check user-replaceable plugins/libheif.{js,wasm} first (LGPL-3.0 Section 4), then embedded rapier-heic-{runtime,wasm}
			const replaceable = await fetchSameOriginPair('https://rapier.local/plugins/libheif.js', 'https://rapier.local/plugins/libheif.wasm', origin, false).catch(() => null);
			if (replaceable) return {jsText: replaceable.jsText, wasmBytes: replaceable.wasmBytes};
			const embedded = await fetchSameOriginPair('https://rapier.local/plugins/rapier-heic-runtime', 'https://rapier.local/plugins/rapier-heic-wasm', origin, true).catch(() => null);
			if (embedded) return {jsText: embedded.jsText, wasmBytes: embedded.wasmBytes};
		}
		const fromPlatform = await loadFromPlatformResources();
		if (fromPlatform) return fromPlatform;

		if (globalThis.RAPIER_ASSET_BASE !== undefined) {
			const base = new URL(globalThis.RAPIER_ASSET_BASE), [jsUrl, wasmUrl] = HEIC_FILES.map(file => new URL(hostedHeicFile(file), base).href);
			const loaded = await fetchSameOriginPair(jsUrl, wasmUrl, base.origin, true);
			if (loaded) return {jsText: loaded.jsText, wasmBytes: loaded.wasmBytes};
			throw Object.assign(new Error('This picture could not be opened: the HEIC decoder is unavailable.'), {code: 'IMAGE_UNSUPPORTED'});
		}

		if (!origin || (!origin.startsWith('http://') && !origin.startsWith('https://'))) {
			throw Object.assign(new Error('This picture could not be opened: the HEIC decoder is unavailable offline.'), {code: 'IMAGE_UNSUPPORTED'});
		}

		const store = globalThis.RapierBundleIO?.store?.('heic') || null;
		const jsKey = 'runtime:' + HEIC_VERSION, wasmKey = 'wasm:' + HEIC_VERSION;
		if (store) {
			try {
				const [cachedJs, cachedWasm] = await Promise.all([store.get(jsKey), store.get(wasmKey)]);
				const jb = decodeResourcePayload(cachedJs), wb = decodeResourcePayload(cachedWasm);
				if (jb && wb && await verifySri(jb, HEIC_FILES[0].sri) && await verifySri(wb, HEIC_FILES[1].sri)) {
					return {jsText: new TextDecoder().decode(jb), wasmBytes: wb};
				}
			} catch (_) {}
		}

		const candidates = [];
		try {
			const paramDir = new URL(globalThis.location.href).searchParams.get('plugins');
			if (paramDir) {
				const base = assertSameOriginUrl(paramDir.endsWith('/') ? paramDir : paramDir + '/', origin);
				candidates.push([new URL(HEIC_FILES[0].flat, base).href, new URL(HEIC_FILES[1].flat, base).href, true]);
				candidates.push([new URL('libheif.js', base).href, new URL('libheif.wasm', base).href, false]);
			}
		} catch (err) {
			if (err?.code === 'IMAGE_UNSUPPORTED') throw err;
		}
		candidates.push([
			new URL('/plugins/' + HEIC_FILES[0].flat, origin).href,
			new URL('/plugins/' + HEIC_FILES[1].flat, origin).href,
			true,
		]);
		candidates.push([
			new URL('/plugins/heic/' + HEIC_FILES[0].flat, origin).href,
			new URL('/plugins/heic/' + HEIC_FILES[1].flat, origin).href,
			true,
		]);
		candidates.push([
			new URL('/plugins/libheif.js', origin).href,
			new URL('/plugins/libheif.wasm', origin).href,
			false,
		]);

		for (const [jUrl, wUrl, pinned] of candidates) {
			const loaded = await fetchSameOriginPair(jUrl, wUrl, origin, pinned);
			if (loaded) {
				if (store && pinned) {
					Promise.all([store.put(jsKey, loaded.jsBytes), store.put(wasmKey, loaded.wasmBytes)]).catch(() => {});
				}
				return {jsText: loaded.jsText, wasmBytes: loaded.wasmBytes};
			}
		}

		throw Object.assign(new Error('This picture could not be opened: the HEIC decoder is unavailable.'), {code: 'IMAGE_UNSUPPORTED'});
	})().catch(err => {
		assetPromise = null;
		throw err;
	});
	return assetPromise;
}

function decodeWithLib(lib, bytes, wide, fallbackDepth, maxDim, maxPx, primaryHint) {
	function hasHeifError(err, l) {
		if (!err || err.code === undefined || err.code === null) return false;
		const okCode = l && l.heif_error_code && l.heif_error_code.heif_error_Ok;
		if (err.code === okCode) return false;
		const okVal = typeof okCode === 'object' && okCode !== null && 'value' in okCode ? okCode.value : (typeof okCode === 'number' ? okCode : 0);
		const codeVal = typeof err.code === 'object' && err.code !== null && 'value' in err.code ? err.code.value : err.code;
		return Boolean(codeVal) && codeVal !== okVal;
	}
	const ctx = lib.heif_context_alloc();
	if (!ctx) {
		const e = new Error('HEIC decoder allocation failed.');
		e.code = 'IMAGE_UNREADABLE';
		throw e;
	}
	let handle = null;
	let img = null;
	try {
		const readFn = typeof lib.heif_context_read_from_memory === 'function'
			? lib.heif_context_read_from_memory.bind(lib)
			: lib.heif_context_read_from_memory_without_copy.bind(lib);
		const readErr = readFn(ctx, bytes);
		if (hasHeifError(readErr, lib)) {
			const e = new Error(readErr.message || 'Unreadable HEIC container.');
			e.code = 'IMAGE_UNREADABLE';
			throw e;
		}
		if (typeof lib.heif_js_context_get_primary_image_handle === 'function') {
			const primary = lib.heif_js_context_get_primary_image_handle(ctx);
			if (primary && !hasHeifError(primary, lib)) {
				handle = primary;
			} else if (primaryHint != null && typeof lib.heif_js_context_get_image_handle === 'function') {
				const byId = lib.heif_js_context_get_image_handle(ctx, primaryHint);
				if (byId && !hasHeifError(byId, lib)) handle = byId;
			}
			if (!handle && typeof lib.heif_js_context_get_list_of_top_level_image_IDs === 'function') {
				const list = lib.heif_js_context_get_list_of_top_level_image_IDs(ctx);
				if (Array.isArray(list) && list.length) {
					const chosen = primaryHint != null && list.includes(primaryHint) ? primaryHint : list[0];
					const byList = lib.heif_js_context_get_image_handle(ctx, chosen);
					if (byList && !hasHeifError(byList, lib)) handle = byList;
				}
			}
		} else {
			const hRes = lib.heif_context_get_primary_image_handle(ctx);
			if (hRes && !hasHeifError(hRes.error || hRes, lib)) handle = hRes.handle || hRes;
		}
		if (!handle || hasHeifError(handle, lib)) {
			const e = new Error((handle && handle.message) || 'No primary image in HEIC container.');
			e.code = 'IMAGE_UNREADABLE';
			throw e;
		}
		const hWidth = lib.heif_image_handle_get_width(handle);
		const hHeight = lib.heif_image_handle_get_height(handle);
		if (!(hWidth > 0 && hHeight > 0)) {
			const e = new Error('Invalid HEIC dimensions.');
			e.code = 'IMAGE_UNREADABLE';
			throw e;
		}
		if (hWidth > maxDim || hHeight > maxDim || hWidth * hHeight > maxPx) {
			const e = new Error('HEIC dimensions exceed maximum pixel limit.');
			e.code = 'IMAGE_DIMENSIONS';
			throw e;
		}
		let lumaBits = fallbackDepth || 8;
		if (typeof lib._heif_image_handle_get_luma_bits_per_pixel === 'function' && handle.$ && typeof handle.$.ptr === 'number') {
			const b = lib._heif_image_handle_get_luma_bits_per_pixel(handle.$$.ptr);
			if (b > 0) lumaBits = Math.max(lumaBits, b);
		}
		const csRgb = lib.heif_colorspace.heif_colorspace_RGB;
		const chroma8 = lib.heif_chroma.heif_chroma_interleaved_RGBA;
		const chroma16 = lib.heif_chroma.heif_chroma_interleaved_RRGGBBAA_LE !== undefined
			? lib.heif_chroma.heif_chroma_interleaved_RRGGBBAA_LE
			: lib.heif_chroma.heif_chroma_interleaved_RRGGBBAA_BE;
		const isBigEndian16 = lib.heif_chroma.heif_chroma_interleaved_RRGGBBAA_LE === undefined;
		let use16 = Boolean(wide && lumaBits > 8 && chroma16 !== undefined);

		img = lib.heif_js_decode_image2(handle, csRgb, use16 ? chroma16 : chroma8);
		if ((!img || hasHeifError(img, lib) || !img.channels || !img.channels.length) && use16) {
			if (img && img.image && typeof lib.heif_image_release === 'function') lib.heif_image_release(img.image);
			use16 = false;
			img = lib.heif_js_decode_image2(handle, csRgb, chroma8);
		}
		if (!img || hasHeifError(img, lib) || !img.channels || !img.channels.length) {
			const e = new Error((img && img.message) || 'HEIC bitstream decode failed.');
			e.code = 'IMAGE_UNREADABLE';
			throw e;
		}
		const ch = img.channels.find(c => c.id === lib.heif_channel.heif_channel_interleaved) || img.channels[0];
		const width = ch.width || img.width || hWidth;
		const height = ch.height || img.height || hHeight;
		if (!(width > 0 && height > 0)) {
			const e = new Error('Invalid HEIC dimensions.');
			e.code = 'IMAGE_UNREADABLE';
			throw e;
		}
		if (width > maxDim || height > maxDim || width * height > maxPx) {
			const e = new Error('Decoded HEIC dimensions exceed maximum pixel limit.');
			e.code = 'IMAGE_DIMENSIONS';
			throw e;
		}
		const plane = ch.data;

		if (use16) {
			const stride = ch.stride || width * 8;
			const out16 = new Uint16Array(width * height * 4);
			const maxSample = (1 << lumaBits) - 1;
			let alreadyScaled = false;
			for (let k = 0; k + 1 < Math.min(plane.length, 128); k += 2) {
				const v = isBigEndian16 ? ((plane[k] << 8) | plane[k + 1]) : (plane[k] | (plane[k + 1] << 8));
				if (v > maxSample) { alreadyScaled = true; break; }
			}
			for (let y = 0; y < height; y++) {
				const rowOff = y * stride;
				const dstRow = y * width * 4;
				for (let x = 0; x < width * 4; x++) {
					const p = rowOff + x * 2;
					let sample = isBigEndian16 ? ((plane[p] << 8) | plane[p + 1]) : (plane[p] | (plane[p + 1] << 8));
					if (!alreadyScaled && lumaBits < 16 && sample <= maxSample) {
						sample = Math.round((sample * 65535) / maxSample);
					}
					out16[dstRow + x] = sample;
				}
			}
			return {width, height, data: out16, bitDepth: 16, sourceBitDepth: lumaBits};
		}

		const stride = ch.stride || width * 4;
		const rowBytes = width * 4;
		const out8 = new Uint8Array(rowBytes * height);
		if (stride === rowBytes && plane.length >= out8.length) {
			out8.set(plane.subarray(0, out8.length));
		} else {
			for (let y = 0; y < height; y++) {
				out8.set(plane.subarray(y * stride, y * stride + rowBytes), y * rowBytes);
			}
		}
		return {width, height, data: out8, bitDepth: 8, sourceBitDepth: lumaBits};
	} finally {
		if (img && img.image && typeof lib.heif_image_release === 'function') {
			try { lib.heif_image_release(img.image); } catch (_) {}
		}
		if (handle && typeof lib.heif_image_handle_release === 'function') {
			try { lib.heif_image_handle_release(handle); } catch (_) {}
		}
		if (ctx && typeof lib.heif_context_free === 'function') {
			try { lib.heif_context_free(ctx); } catch (_) {}
		}
	}
}

async function instantiateLibheifInline(jsText, wasmBytes) {
	const bin = wasmBytes instanceof Uint8Array ? wasmBytes : new Uint8Array(wasmBytes);
	if (typeof process === 'object' && process.versions?.node) {
		const vmMod = await import('node:' + 'vm');
		const mod = {exports: {}};
		const sandbox = {
			process: undefined, require: undefined, __dirname: '', module: mod, exports: mod.exports,
			WebAssembly, Uint8Array, Uint16Array, Uint32Array, Int8Array, Int16Array, Int32Array, Float32Array, Float64Array,
			ArrayBuffer, DataView, TextDecoder, TextEncoder, URL, crypto, console, setTimeout, clearTimeout, queueMicrotask, performance,
			Math, Date, JSON, Object, Array, Map, Set, WeakMap, WeakSet, Promise, Error, TypeError, RangeError, Symbol, Number, String, Boolean, RegExp, Reflect, Proxy,
		};
		sandbox.self = sandbox;
		sandbox.globalThis = sandbox;
		vmMod.runInNewContext(jsText, sandbox);
		const fn = (mod.exports && (mod.exports.default || mod.exports)) || (typeof sandbox.libheif === 'function' ? sandbox.libheif : null);
		if (typeof fn !== 'function') throw Object.assign(new Error('HEIC decoder runtime failed to initialize.'), {code: 'IMAGE_UNSUPPORTED'});
		return Promise.resolve(fn({wasmBinary: bin, print() {}, printErr() {}}));
	}
	if (typeof document === 'object' && document.head && typeof Blob === 'function' && typeof URL?.createObjectURL === 'function') {
		const slot = '__rapierLibheifFactory_' + Math.random().toString(36).slice(2);
		const wrapped = '(() => { var process = undefined, require = undefined, __dirname = "", module = {exports: {}}, exports = module.exports;\n' +
			jsText + '\nglobalThis[' + JSON.stringify(slot) + '] = (module.exports && (module.exports.default || module.exports)) || (typeof libheif === "function" ? libheif : null); })();';
		const blobUrl = URL.createObjectURL(new Blob([wrapped], {type: 'text/javascript'}));
		try {
			if (globalThis.RAPIER_APPS_HOST === true) {
				const el = document.createElement('script'); el.textContent = wrapped;
				document.head.appendChild(el); el.remove();
			} else
			await new Promise((resolveLoad, rejectLoad) => {
				const el = document.createElement('script');
				el.onload = () => { el.remove(); resolveLoad(); };
				el.onerror = () => { el.remove(); rejectLoad(new Error('HEIC decoder script failed to load.')); };
				el.src = blobUrl;
				document.head.appendChild(el);
			});
			const fn = globalThis[slot];
			if (typeof fn !== 'function') throw Object.assign(new Error('HEIC decoder runtime failed to initialize.'), {code: 'IMAGE_UNSUPPORTED'});
			return Promise.resolve(fn({wasmBinary: bin, print() {}, printErr() {}}));
		} finally {
			delete globalThis[slot];
			URL.revokeObjectURL(blobUrl);
		}
	}
	throw Object.assign(new Error('This picture could not be opened: the HEIC decoder is unavailable.'), {code: 'IMAGE_UNSUPPORTED'});
}

async function inlineDecodeRunner(jsText, wasmBytes, bytes, wide, fallbackDepth, maxDim, maxPx, cachedLib) {
	const lib = cachedLib || await instantiateLibheifInline(jsText, wasmBytes);
	const decoded = decodeWithLib(lib, bytes, wide, fallbackDepth, maxDim, maxPx);
	return {lib, decoded};
}

let inlineLibInstance = null;

function ensureWorker(jsText, wasmBytes) {
	if (workerState) return workerState.ready.then(() => workerState);
	if (typeof Worker !== 'function' || typeof Blob !== 'function' || typeof URL?.createObjectURL !== 'function') {
		return Promise.resolve(null);
	}
	const workerCode = [
		'function __rapierLoadLibheif(wasmBinary) {',
		'  var process = undefined, require = undefined, __dirname = "", module = {exports: {}}, exports = module.exports;',
		jsText,
		'  var fn = (module.exports && (module.exports.default || module.exports)) || (typeof libheif === "function" ? libheif : null);',
		'  var bin = wasmBinary instanceof Uint8Array ? wasmBinary : new Uint8Array(wasmBinary);',
		'  return Promise.resolve(fn({wasmBinary: bin, print: function(){}, printErr: function(){}}));',
		'}',
		'const __rapierDecodeWithLib = ' + decodeWithLib.toString() + ';',
		`let libPromise = null;
self.onmessage = async event => {
	const msg = event.data;
	if (msg.op === 'init') {
		try {
			libPromise = __rapierLoadLibheif(msg.wasmBytes);
			await libPromise;
			self.postMessage({id: msg.id, ok: true});
		} catch (err) {
			self.postMessage({id: msg.id, ok: false, message: err && err.message || String(err), code: err && err.code || 'IMAGE_UNSUPPORTED'});
		}
		return;
	}
	if (msg.op === 'decode') {
		try {
			const lib = await libPromise;
			const res = __rapierDecodeWithLib(lib, new Uint8Array(msg.bytes), msg.wide, msg.fallbackDepth, msg.maxDim, msg.maxPx);
			self.postMessage({id: msg.id, ok: true, result: res}, [res.data.buffer]);
		} catch (err) {
			self.postMessage({id: msg.id, ok: false, message: err && err.message || String(err), code: err && err.code || 'IMAGE_UNREADABLE'});
		}
	}
};`,
	].join('\n');
	let blobUrl = null;
	try {
		blobUrl = URL.createObjectURL(new Blob([workerCode], {type: 'text/javascript'}));
		const worker = new Worker(blobUrl);
		let seq = 1;
		const pending = new Map();
		worker.onmessage = event => {
			const {id, ok, result, message, code} = event.data || {};
			const entry = pending.get(id);
			if (!entry) return;
			pending.delete(id);
			if (ok) entry.resolve(result);
			else entry.reject(Object.assign(new Error(message || 'HEIC worker failed.'), {code: code || 'IMAGE_UNREADABLE'}));
		};
		worker.onerror = event => {
			const err = Object.assign(new Error(event?.message || 'HEIC worker crashed.'), {code: 'IMAGE_UNSUPPORTED'});
			for (const entry of pending.values()) entry.reject(err);
			pending.clear();
			resetHeicWorker();
		};
		const call = (payload, transfer = [], signal = null) => new Promise((resolveCall, rejectCall) => {
			if (signal?.aborted) { rejectCall(signal.reason || new DOMException('Aborted', 'AbortError')); return; }
			const id = seq++;
			const onAbort = () => {
				pending.delete(id);
				resetHeicWorker();
				rejectCall(signal.reason || new DOMException('Aborted', 'AbortError'));
			};
			if (signal) signal.addEventListener('abort', onAbort, {once: true});
			pending.set(id, {
				resolve: val => { if (signal) signal.removeEventListener('abort', onAbort); resolveCall(val); },
				reject: err => { if (signal) signal.removeEventListener('abort', onAbort); rejectCall(err); },
			});
			worker.postMessage({...payload, id}, transfer);
		});
		const wasmCopy = wasmBytes.slice();
		const ready = call({op: 'init', wasmBytes: wasmCopy.buffer}, [wasmCopy.buffer]).finally(() => {
			if (blobUrl) { try { URL.revokeObjectURL(blobUrl); } catch (_) {} blobUrl = null; }
		});
		workerState = {worker, call, pending, ready};
		return ready.then(() => workerState, () => {
			resetHeicWorker();
			return null;
		});
	} catch (_) {
		if (blobUrl) { try { URL.revokeObjectURL(blobUrl); } catch (_) {} }
		return Promise.resolve(null);
	}
}

export function resetHeicWorker() {
	if (workerState) {
		try { workerState.worker.terminate(); } catch (_) {}
		for (const entry of workerState.pending.values()) {
			entry.reject(new DOMException('Aborted', 'AbortError'));
		}
		workerState.pending.clear();
		workerState = null;
	}
	inlineLibInstance = null;
	assetPromise = null;
	runtimeLoaded = false;
}

async function toBytesFromInput(input) {
	const direct = toBytes(input);
	if (direct) return direct;
	if (input && typeof input.arrayBuffer === 'function') return new Uint8Array(await input.arrayBuffer());
	return null;
}

export async function decodeHeic(input, {wide = false, signal = null, maxDimension = MAX_DIMENSION, maxPixels = MAX_PIXELS} = {}) {
	signal?.throwIfAborted();
	const bytes = await toBytesFromInput(input);
	if (!bytes || !isHeic(bytes)) {
		throw Object.assign(new Error('Not a HEIC or HEIF container.'), {code: 'IMAGE_UNREADABLE'});
	}
	const meta = parseHeicMeta(bytes);
	if (!meta || !meta.hasMdat) {
		throw Object.assign(new Error('Incomplete or header-only HEIC file.'), {code: 'IMAGE_UNREADABLE'});
	}
	if ((meta.width > maxDimension || meta.height > maxDimension) || (meta.width > 0 && meta.height > 0 && meta.width * meta.height > maxPixels)) {
		throw Object.assign(new Error('HEIC dimensions exceed maximum pixel limit.'), {code: 'IMAGE_DIMENSIONS'});
	}

	let decoded;
	if (typeof globalThis.__RAPIER_LIBHEIF_FACTORY === 'function') {
		const lib = inlineLibInstance || await globalThis.__RAPIER_LIBHEIF_FACTORY();
		inlineLibInstance = lib;
		runtimeLoaded = true;
		const res = await inlineDecodeRunner('', new Uint8Array(0), bytes, wide, meta.bitDepth, maxDimension, maxPixels, lib);
		decoded = res.decoded;
	} else {
		const assets = await fetchLibheifAssets();
		signal?.throwIfAborted();
		const w = await ensureWorker(assets.jsText, assets.wasmBytes);
		if (w) {
			const copy = bytes.slice();
			decoded = await w.call(
				{op: 'decode', bytes: copy.buffer, wide: Boolean(wide), fallbackDepth: meta.bitDepth, maxDim: maxDimension, maxPx: maxPixels},
				[copy.buffer],
				signal,
			);
			runtimeLoaded = true;
		} else {
			const res = await inlineDecodeRunner(assets.jsText, assets.wasmBytes, bytes, Boolean(wide), meta.bitDepth, maxDimension, maxPixels, inlineLibInstance);
			inlineLibInstance = res.lib;
			decoded = res.decoded;
			runtimeLoaded = true;
		}
	}

	const {exif, xmp} = extractHeicMetadata(bytes, {resetOrientation: true});
	return {
		width: decoded.width,
		height: decoded.height,
		data: decoded.data,
		bitDepth: decoded.bitDepth,
		sourceBitDepth: decoded.sourceBitDepth || meta.bitDepth,
		icc: meta.icc,
		cicp: heicCicp(bytes),
		rawCicp: meta.cicp,
		exif,
		xmp,
	};
}

function downscale16To8(data16) {
	const out = new Uint8Array(data16.length);
	for (let i = 0; i < data16.length; i++) out[i] = (data16[i] + 128) >> 8;
	return out;
}

async function encodePngBytes(width, height, rgba8, icc, meta) {
	const stride = width * 4, ihdr = new Uint8Array(13), hv = new DataView(ihdr.buffer);
	hv.setUint32(0, width); hv.setUint32(4, height); ihdr[8] = 8; ihdr[9] = 6;
	const rawRows = new Uint8Array((stride + 1) * height);
	for (let y = 0; y < height; y++) {
		rawRows[y * (stride + 1)] = 0;
		rawRows.set(rgba8.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
	}
	let idat;
	if (typeof CompressionStream === 'function') {
		const stream = new Blob([rawRows]).stream().pipeThrough(new CompressionStream('deflate'));
		idat = new Uint8Array(await new Response(stream).arrayBuffer());
	} else {
		const zlibMod = await import('node:' + 'zlib');
		idat = new Uint8Array(zlibMod.deflateSync(rawRows));
	}
	const chunks = [Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), makePngChunk('IHDR', ihdr)];
	if (icc?.length) {
		let compIcc;
		if (typeof CompressionStream === 'function') {
			compIcc = new Uint8Array(await new Response(new Blob([icc]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
		} else {
			const zlibMod = await import('node:' + 'zlib');
			compIcc = new Uint8Array(zlibMod.deflateSync(icc));
		}
		const namePrefix = Uint8Array.from('ICC Profile\0\0', c => c.charCodeAt(0));
		chunks.push(makePngChunk('iCCP', concatBytes([namePrefix, compIcc])));
	}
	chunks.push(makePngChunk('IDAT', idat), makePngChunk('IEND', new Uint8Array(0)));
	const png = concatBytes(chunks);
	return carryHeicMetadata(png, meta);
}

export async function heicToBitmap(input, {signal = null} = {}) {
	if (input instanceof Blob && typeof createImageBitmap === 'function') {
		try { return await createImageBitmap(input); } catch (_) {}
	}
	const decoded = await decodeHeic(input, {wide: false, signal});
	const rgba8 = decoded.data instanceof Uint16Array ? downscale16To8(decoded.data) : decoded.data;
	if (typeof createImageBitmap === 'function' && typeof ImageData === 'function') {
		return createImageBitmap(new ImageData(new Uint8ClampedArray(rgba8.buffer, rgba8.byteOffset, rgba8.byteLength), decoded.width, decoded.height));
	}
	return {width: decoded.width, height: decoded.height, data: rgba8, close() {}};
}

export async function heicToBlob(input, {type = 'image/png', quality = 0.92, signal = null} = {}) {
	const decoded = await decodeHeic(input, {wide: false, signal});
	const rgba8 = decoded.data instanceof Uint16Array ? downscale16To8(decoded.data) : decoded.data;
	if (type === 'image/png') {
		const png = await encodePngBytes(decoded.width, decoded.height, rgba8, decoded.icc, {exif: decoded.exif, xmp: decoded.xmp});
		return new Blob([png], {type: 'image/png'});
	}
	if (typeof OffscreenCanvas === 'function') {
		const cv = new OffscreenCanvas(decoded.width, decoded.height);
		cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba8.buffer, rgba8.byteOffset, rgba8.byteLength), decoded.width, decoded.height), 0, 0);
		return cv.convertToBlob({type, quality});
	}
	const png = await encodePngBytes(decoded.width, decoded.height, rgba8, decoded.icc, {exif: decoded.exif, xmp: decoded.xmp});
	return new Blob([png], {type: 'image/png'});
}

export async function heicToBlobUrl(input, options = {}) {
	const blob = await heicToBlob(input, options);
	const url = URL.createObjectURL(blob);
	return {url, blob, revoke: () => URL.revokeObjectURL(url)};
}
