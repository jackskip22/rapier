// SPDX-License-Identifier: AGPL-3.0-only
const SDR_WHITE = 203, KNEE = 0.5, OFFSET = 1 / 64, GAIN_QUALITY = 0.85, BASE_QUALITY = 0.9;
const XMP = 'http://ns.adobe.com/xap/1.0/\0';
const encodeSrgb = v => v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;

function toneOf(top) {
	if (top <= 1) return L => L;
	const room = (top - KNEE) / (1 - KNEE);
	return L => { if (L <= KNEE) return L; const e = (L - KNEE) / (1 - KNEE); return KNEE + (1 - KNEE) * e * (1 + e / (room * room)) / (1 + e); };
}

function segment(marker, body) {
	const out = new Uint8Array(body.length + 4);
	out.set([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255]); out.set(body, 4);
	return out;
}
const ascii = text => new TextEncoder().encode(text);
const xmpSegment = xml => segment(0xe1, ascii(XMP + xml));
const after = (jpeg, ...parts) => {
	const out = new Uint8Array(jpeg.length + parts.reduce((n, p) => n + p.length, 0));
	out.set(jpeg.subarray(0, 2)); let at = 2;
	for (const part of parts) { out.set(part, at); at += part.length; }
	out.set(jpeg.subarray(2), at);
	return out;
};
const description = (attributes, inner = '') => '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
	`<rdf:Description rdf:about="" xmlns:hdrgm="http://ns.adobe.com/hdr-gain-map/1.0/"${attributes}${inner ? `>${inner}</rdf:Description>` : '/>'}</rdf:RDF></x:xmpmeta>`;

function mpf(primarySize, gainSize, gainAt) {
	const body = new Uint8Array(4 + 8 + 2 + 3 * 12 + 4 + 32), view = new DataView(body.buffer);
	body.set(ascii('MPF\0')); body.set([0x4d, 0x4d, 0, 0x2a], 4); view.setUint32(8, 8);
	view.setUint16(12, 3);
	const entry = (at, tag, type, count, value) => { view.setUint16(at, tag); view.setUint16(at + 2, type); view.setUint32(at + 4, count); view.setUint32(at + 8, value); };
	entry(14, 0xb000, 7, 4, 0x30313030); entry(26, 0xb001, 4, 1, 2); entry(38, 0xb002, 7, 32, 50);
	view.setUint32(54, 0x030000); view.setUint32(58, primarySize); view.setUint32(62, 0);
	view.setUint32(70, 0); view.setUint32(74, gainSize); view.setUint32(78, gainAt);
	return segment(0xe2, body);
}

export async function hdrShareCopies(bytes, {codec, jpeg, signal}) {
	const picture = await codec('decode', bytes, {format: 'float32', colorSpace: 'linear-srgb', unpremultiplyAlpha: true}, {signal});
	const target = picture.header?.toneMapping?.intensityTarget ?? 255, curve = picture.header?.colorEncoding?.transferFunction;
	if (target <= 255 && curve !== 'pq' && curve !== 'hlg') return null;
	const {width, height, data} = picture, count = width * height, scale = target / SDR_WHITE;
	const light = new Float32Array(count);
	let top = 0;
	for (let i = 0; i < count; i++) { const L = Math.max(0, 0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2]) * scale; light[i] = L; if (L > top) top = L; }
	const tone = toneOf(top), base = new Uint8ClampedArray(count * 4), logs = new Float32Array(count);
	let low = Infinity, high = -Infinity;
	for (let i = 0; i < count; i++) {
		const L = light[i], shown = tone(L), k = L > 0 ? shown / L : 1;
		for (let c = 0; c < 3; c++) base[i * 4 + c] = Math.round(255 * encodeSrgb(Math.min(1, Math.max(0, data[i * 4 + c] * scale * k))));
		base[i * 4 + 3] = 255;
		const log = Math.log2((L + OFFSET) / (shown + OFFSET)); logs[i] = log;
		if (log < low) low = log; if (log > high) high = log;
	}
	if (!(high > low)) high = low + 1 / 256;
	const map = new Uint8ClampedArray(count * 4);
	for (let i = 0; i < count; i++) { const g = Math.round(255 * (logs[i] - low) / (high - low)); map.set([g, g, g, 255], i * 4); }
	const sdr = await jpeg(base, width, height, BASE_QUALITY);
	const number = value => String(Math.round(value * 1e6) / 1e6);
	const gainXmp = description(` hdrgm:Version="1.0" hdrgm:GainMapMin="${number(low)}" hdrgm:GainMapMax="${number(high)}" hdrgm:Gamma="1"` +
		` hdrgm:OffsetSDR="${number(OFFSET)}" hdrgm:OffsetHDR="${number(OFFSET)}" hdrgm:HDRCapacityMin="0" hdrgm:HDRCapacityMax="${number(Math.max(high, Math.log2(top)))}" hdrgm:BaseRenditionIsHDR="False"`);
	const gain = after(await jpeg(map, width, height, GAIN_QUALITY), xmpSegment(gainXmp));
	const primaryXmp = xmpSegment(description(' xmlns:Container="http://ns.google.com/photos/1.0/container/" xmlns:Item="http://ns.google.com/photos/1.0/container/item/" hdrgm:Version="1.0"',
		'<Container:Directory><rdf:Seq><rdf:li rdf:parseType="Resource"><Container:Item Item:Semantic="Primary" Item:Mime="image/jpeg"/></rdf:li>' +
		`<rdf:li rdf:parseType="Resource"><Container:Item Item:Semantic="GainMap" Item:Mime="image/jpeg" Item:Length="${gain.length}"/></rdf:li></rdf:Seq></Container:Directory>`));
	const primarySize = sdr.length + primaryXmp.length + mpf(0, 0, 0).length, tiffAt = 2 + primaryXmp.length + 8;
	const primary = after(sdr, primaryXmp, mpf(primarySize, gain.length, primarySize - tiffAt));
	const ultra = new Uint8Array(primary.length + gain.length);
	ultra.set(primary); ultra.set(gain, primary.length);
	return {sdr, ultra, peakNits: top * SDR_WHITE};
}

const halfToFloat = h => {
	const e = (h >> 10) & 31, m = h & 1023, s = h & 0x8000 ? -1 : 1;
	return e === 31 ? (m ? NaN : s * Infinity) : s * (e ? 2 ** (e - 15) * (1 + m / 1024) : 2 ** -14 * (m / 1024));
};

export function hdrToSrgb({width, height, data, options = {}}) {
	const count = width * height, channels = Math.max(3, Math.round(data.length / count));
	const isHalf = options?.sampleFormat === 'float16' || data instanceof Uint16Array;
	const target = options?.intensityTarget ?? options?.whiteLuminance ?? 255, scale = target > 255 ? target / SDR_WHITE : 1;
	const read = idx => isHalf ? halfToFloat(data[idx]) : Number(data[idx]);
	const light = new Float32Array(count);
	let top = 0;
	for (let i = 0; i < count; i++) {
		const o = i * channels;
		const r = Math.max(0, read(o) || 0), g = Math.max(0, read(o + 1) || 0), b = Math.max(0, read(o + 2) || 0);
		const L = (0.2126 * r + 0.7152 * g + 0.0722 * b) * scale;
		light[i] = L;
		if (L > top) top = L;
	}
	const tone = toneOf(top), out = new Uint8Array(count * 4);
	for (let i = 0; i < count; i++) {
		const o = i * channels, L = light[i], shown = tone(L), k = L > 0 ? shown / L : 1;
		for (let c = 0; c < 3; c++) {
			const v = Math.max(0, read(o + c) || 0) * scale * k;
			out[i * 4 + c] = Math.round(255 * encodeSrgb(Math.min(1, v)));
		}
		if (channels >= 4) {
			const a = read(o + 3);
			out[i * 4 + 3] = Number.isFinite(a) ? Math.round(255 * Math.min(1, Math.max(0, a))) : 255;
		} else {
			out[i * 4 + 3] = 255;
		}
	}
	return {width, height, data: out};
}
