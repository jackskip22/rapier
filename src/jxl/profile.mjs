// SPDX-License-Identifier: AGPL-3.0-only
const ascii = (bytes, at, text) => [...text].every((c, i) => bytes[at + i] === c.charCodeAt(0));
const u32 = (bytes, at) => (bytes[at] << 24 | bytes[at + 1] << 16 | bytes[at + 2] << 8 | bytes[at + 3]) >>> 0;
const le32 = (bytes, at) => (bytes[at] | bytes[at + 1] << 8 | bytes[at + 2] << 16 | bytes[at + 3] << 24) >>> 0;

function jpegProfile(bytes) {
	const parts = new Map();
	let count = 0;
	for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xFF;) {
		const marker = bytes[at + 1];
		if (marker === 0xDA || marker === 0xD9) break;
		if (marker === 0xFF) { at++; continue; }
		if (marker >= 0xD0 && marker <= 0xD8 || marker === 0x01) { at += 2; continue; }
		const length = bytes[at + 2] << 8 | bytes[at + 3];
		if (marker === 0xE2 && ascii(bytes, at + 4, 'ICC_PROFILE\0') && length >= 16) {
			const index = bytes[at + 16], total = bytes[at + 17];
			if (!index || !total || (count && total !== count) || parts.has(index)) return null;
			count = total; parts.set(index, bytes.subarray(at + 18, at + 2 + length));
		}
		at += 2 + length;
	}
	if (!count || parts.size !== count) return null;
	const out = new Uint8Array([...parts.values()].reduce((sum, part) => sum + part.length, 0));
	let to = 0;
	for (let i = 1; i <= count; i++) { if (!parts.has(i)) return null; out.set(parts.get(i), to); to += parts.get(i).length; }
	return out;
}

function webpProfile(bytes) {
	if (!ascii(bytes, 0, 'RIFF') || !ascii(bytes, 8, 'WEBPVP8X') || !(bytes[20] & 32)) return null;
	for (let at = 12; at + 8 <= bytes.length;) {
		const size = le32(bytes, at + 4);
		if (ascii(bytes, at, 'ICCP')) return at + 8 + size <= bytes.length ? bytes.slice(at + 8, at + 8 + size) : null;
		at += 8 + size + (size & 1);
	}
	return null;
}

function* boxes(bytes, at, end) {
	while (at + 8 <= end) {
		let size = u32(bytes, at), head = 8;
		if (size === 1) { if (at + 16 > end || u32(bytes, at + 8)) return; size = u32(bytes, at + 12); head = 16; } else if (size === 0) size = end - at;
		if (size < head || at + size > end) return;
		yield [String.fromCharCode(...bytes.subarray(at + 4, at + 8)), at + head, at + size];
		at += size;
	}
}

function primaryColr(bytes) {
	if (bytes.length < 12 || !ascii(bytes, 4, 'ftyp')) return [];
	const all = [], primary = [];
	for (const [type, from, to] of boxes(bytes, 0, bytes.length)) {
		if (type !== 'meta' || from + 4 > to) continue;
		let primaryId = null;
		const props = [], ipmas = [];
		for (const [inner, iFrom, iTo] of boxes(bytes, from + 4, to)) {
			if (inner === 'pitm' && iFrom + 6 <= iTo) {
				const ver = bytes[iFrom];
				if (ver === 0) primaryId = bytes[iFrom + 4] << 8 | bytes[iFrom + 5];
				else if (iFrom + 8 <= iTo) primaryId = u32(bytes, iFrom + 4);
			} else if (inner === 'iprp') {
				for (const [leaf, lFrom, lTo] of boxes(bytes, iFrom, iTo)) {
					if (leaf === 'ipco') for (const prop of boxes(bytes, lFrom, lTo)) props.push(prop);
					else if (leaf === 'ipma') ipmas.push([lFrom, lTo]);
				}
			}
		}
		for (const [prop, pFrom, pTo] of props) if (prop === 'colr') all.push([pFrom, pTo]);
		if (primaryId !== null && props.length) {
			for (const [mFrom, mTo] of ipmas) {
				if (mFrom + 8 > mTo) continue;
				const ver = bytes[mFrom], wide = !!(bytes[mFrom + 3] & 1), count = u32(bytes, mFrom + 4);
				let at = mFrom + 8;
				for (let i = 0; i < count && at < mTo; i++) {
					const idLen = ver < 1 ? 2 : 4;
					if (at + idLen + 1 > mTo) break;
					const id = ver < 1 ? bytes[at] << 8 | bytes[at + 1] : u32(bytes, at);
					at += idLen;
					const assocs = bytes[at++], step = wide ? 2 : 1;
					if (at + assocs * step > mTo) break;
					for (let j = 0; j < assocs; j++, at += step) {
						if (id !== primaryId) continue;
						const idx = wide ? (bytes[at] << 8 | bytes[at + 1]) & 0x7fff : bytes[at] & 0x7f;
						const hit = idx >= 1 && idx <= props.length ? props[idx - 1] : null;
						if (hit && hit[0] === 'colr') primary.push([hit[1], hit[2]]);
					}
				}
			}
		}
		break;
	}
	return primary.length ? primary : all;
}

function avifProfile(bytes) {
	const profiles = primaryColr(bytes).filter(([from, to]) => to - from > 4 && (ascii(bytes, from, 'prof') || ascii(bytes, from, 'rICC')));
	return profiles.length === 1 ? bytes.slice(profiles[0][0] + 4, profiles[0][1]) : null;
}

export function avifColors(bytes) {
	const found = primaryColr(bytes).filter(([from, to]) => ascii(bytes, from, 'nclx') && to - from >= 11).map(([from]) => from + 4);
	if (found.length !== 1) return null;
	const primaries = bytes[found[0]] << 8 | bytes[found[0] + 1], transfer = bytes[found[0] + 2] << 8 | bytes[found[0] + 3];
	if ((primaries === 12 || primaries === 11) && transfer === 13) return {colorSpace: 'display-p3', transferFunction: 'srgb'};
	return [1, 2, 5, 6].includes(primaries) && [1, 2, 6, 13].includes(transfer) ? null : {browser: true};
}

function curveOf(icc, offset, length) {
	if (offset < 0 || length < 12 || offset + length > icc.length) return null;
	const view = new DataView(icc.buffer, icc.byteOffset + offset, length), type = String.fromCharCode(...icc.subarray(offset, offset + 4));
	if (type === 'curv') {
		const count = view.getUint32(8);
		if (count === 0) return x => x;
		if (count === 1) { const gamma = view.getUint16(12) / 256; return x => x ** gamma; }
		return x => { const at = x * (count - 1), i = Math.min(count - 2, Math.floor(at)), a = view.getUint16(12 + i * 2) / 65535, b = view.getUint16(14 + i * 2) / 65535; return a + (b - a) * (at - i); };
	}
	if (type === 'para') {
		const kind = view.getUint16(8), p = Array.from({length: [1, 3, 4, 5, 7][kind] ?? 0}, (_, i) => view.getInt32(12 + i * 4) / 65536), [g, a, b, c, d, e, f] = p;
		if (kind === 0) return x => x ** g;
		if (kind === 1) return x => x >= -b / a ? (a * x + b) ** g : 0;
		if (kind === 2) return x => x >= -b / a ? (a * x + b) ** g + c : c;
		if (kind === 3) return x => x >= d ? (a * x + b) ** g : c * x;
		if (kind === 4) return x => x >= d ? (a * x + b) ** g + e : c * x + f;
	}
	return null;
}

const SRGB_D50 = [0.4360, 0.2225, 0.0139, 0.3851, 0.7169, 0.0971, 0.1431, 0.0606, 0.7141];
const P3_D50 = [0.5151, 0.2412, -0.0011, 0.2920, 0.6922, 0.0419, 0.1571, 0.0666, 0.7841];
const srgbCurve = x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;

function holds(icc, colorants) {
	try {
		if (String.fromCharCode(...icc.subarray(16, 20)) !== 'RGB ') return false;
		const view = new DataView(icc.buffer, icc.byteOffset, icc.length), tags = new Map();
		for (let i = 0, count = view.getUint32(128); i < count; i++) tags.set(String.fromCharCode(...icc.subarray(132 + i * 12, 136 + i * 12)), [view.getUint32(136 + i * 12), view.getUint32(140 + i * 12)]);
		const found = ['rXYZ', 'gXYZ', 'bXYZ'].flatMap(name => { const [at] = tags.get(name); return [8, 12, 16].map(o => view.getInt32(at + o) / 65536); });
		if (found.some((value, at) => Math.abs(value - colorants[at]) > 0.002)) return false;
		return ['rTRC', 'gTRC', 'bTRC'].every(name => {
			const curve = curveOf(icc, ...tags.get(name));
			return curve && [0.02, 0.1, 0.25, 0.5, 0.75, 1].every(x => Math.abs(curve(x) - srgbCurve(x)) <= 0.002);
		});
	} catch (_) { return false; }
}

export const isSrgbProfile = icc => holds(icc, SRGB_D50);

export const displayP3Profile = icc => holds(icc, P3_D50) ? {colorSpace: 'display-p3', transferFunction: 'srgb'} : null;

export function embeddedProfile(bytes) {
	const icc = (bytes[0] === 0xFF && bytes[1] === 0xD8 ? jpegProfile : bytes[0] === 0x52 ? webpProfile : avifProfile)(bytes);
	if (!icc || icc.length < 132 || u32(icc, 0) !== icc.length) return null;
	const space = String.fromCharCode(...icc.subarray(16, 20));
	return space === 'GRAY' || space === 'RGB ' ? icc : null;
}
