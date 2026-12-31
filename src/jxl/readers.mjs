// SPDX-License-Identifier: AGPL-3.0-only
import {formatOf} from './formats.mjs';
import {PIXELS} from './large-photo.mjs';
import {BLOCKS} from './bcn.mjs';

const no = message => Object.assign(new Error(message), {shown: true});
const damaged = () => no('This picture is damaged.');
const beyond = () => no('This picture cannot be read or converted.');
const sized = (width, height) => {
	if (!(width > 0 && height > 0)) throw damaged();
	if (width * height > PIXELS) throw no('Over ' + PIXELS / 1e6 + ' megapixels.');
	return width * height;
};
const be32 = (b, at) => (b[at] << 24 | b[at + 1] << 16 | b[at + 2] << 8 | b[at + 3]) >>> 0;
const le16 = (b, at) => b[at] | b[at + 1] << 8;
const le32 = (b, at) => (le16(b, at) | le16(b, at + 2) << 16) >>> 0;
const said = (b, from, to) => String.fromCharCode(...b.subarray(from, to));

function tga(b) {
	if (b.length < 18) throw damaged();
	const type = b[2], kind = type & 7, packed = type & 8, mapped = b[1], first = le16(b, 3), entries = le16(b, 5), entryBits = b[7];
	const width = le16(b, 12), height = le16(b, 14), depth = b[16], flags = b[17], step = depth + 7 >> 3, entryStep = entryBits + 7 >> 3;
	if (![1, 2, 3, 9, 10, 11].includes(type) || mapped > 1 || flags & 0xC0 || ![[8, 16], [15, 16, 24, 32], [8, 16]][kind - 1].includes(depth)
		|| kind === 1 && !(mapped && [15, 16, 24, 32].includes(entryBits))) throw beyond();
	const count = sized(width, height), mapAt = 18 + b[0];
	let at = mapAt + (mapped ? entries * entryStep : 0);
	if (at + (packed ? Math.ceil(count / 128) * (1 + step) : count * step) > b.length) throw damaged();
	const data = new Uint8Array(count * 4);
	const color = (from, bits, o) => {
		if (bits < 24) {
			const v = le16(b, from);
			for (let c = 0; c < 3; c++) data[o + c] = (v >> 10 - c * 5 & 31) * 255 / 31 | 0;
			data[o + 3] = bits === 16 && flags & 15 && !(v & 0x8000) ? 0 : 255;
		} else { data[o] = b[from + 2]; data[o + 1] = b[from + 1]; data[o + 2] = b[from]; data[o + 3] = bits === 32 ? b[from + 3] : 255; }
	};
	const put = (from, o) => {
		if (kind === 2) return color(from, depth, o);
		if (kind === 3) { data[o] = data[o + 1] = data[o + 2] = b[from]; data[o + 3] = step === 2 ? b[from + 1] : 255; return; }
		const i = (step === 2 ? le16(b, from) : b[from]) - first;
		if (i < 0 || i >= entries) throw damaged();
		color(mapAt + i * entryStep, entryBits, o);
	};
	for (let i = 0; i < count;) {
		const head = packed ? b[at++] : 0, run = head > 127, length = packed ? (head & 127) + 1 : count;
		if (i + length > count || at + (run ? 1 : length) * step > b.length) throw damaged();
		for (let k = 0; k < length; k++, i++) {
			const row = i / width | 0, column = i - row * width;
			put(at, ((flags & 32 ? row : height - 1 - row) * width + (flags & 16 ? width - 1 - column : column)) * 4);
			if (!run) at += step;
		}
		if (run) at += step;
	}
	const extension = b.length > 44 && said(b, b.length - 18, b.length - 2) === 'TRUEVISION-XFILE' ? le32(b, b.length - 26) : 0;
	const attributes = extension && extension + 495 <= b.length ? b[extension + 494] : null;
	if (attributes === 4) throw beyond();
	let clear = attributes !== null && attributes < 3;
	if (!clear && attributes === null) { clear = true; for (let o = 3; clear && o < data.length; o += 4) clear = !data[o]; }
	if (clear) for (let o = 3; o < data.length; o += 4) data[o] = 255;
	return {width, height, data};
}

const blank = c => c === 32 || c >= 9 && c <= 13;
function word(b, at) {
	while (blank(b[at]) || b[at] === 35) if (b[at++] === 35) while (at < b.length && b[at] !== 10 && b[at] !== 13) at++;
	let end = at;
	while (end < b.length && !blank(b[end]) && b[end] !== 35) end++;
	if (end === at || end === b.length) throw damaged();
	return [said(b, at, end), end];
}

function pnm(b) {
	const type = b[1] - 48;
	let at = 2, width, height, max = 1, channels = type === 3 || type === 6 ? 3 : 1, tuple = '';
	const next = () => { const [w, end] = word(b, at); at = end; return w; };
	const number = () => { const w = next(); if (!/^\d+$/.test(w)) throw damaged(); return Number(w); };
	if (type === 7) {
		for (let key; (key = next()) !== 'ENDHDR';) {
			if (key === 'WIDTH') width = number();
			else if (key === 'HEIGHT') height = number();
			else if (key === 'DEPTH') channels = number();
			else if (key === 'MAXVAL') max = number();
			else if (key === 'TUPLTYPE') tuple = next();
			else throw beyond();
		}
		const kind = {BLACKANDWHITE: 1, GRAYSCALE: 1, BLACKANDWHITE_ALPHA: 2, GRAYSCALE_ALPHA: 2, RGB: 3, RGB_ALPHA: 4}[tuple] ?? (tuple ? 0 : channels);
		if (!(channels >= 1 && channels <= 4) || kind !== channels) throw beyond();
	} else {
		width = number();
		height = number();
		if (type !== 1 && type !== 4) max = number();
	}
	if (!(max >= 1 && max <= 65535)) throw damaged();
	const pixels = sized(width, height), count = pixels * channels, deep = max > 255, bitmap = type === 1 || type === 4;
	const binary = type > 3;
	if (binary && type === 7) { while (at < b.length && b[at] !== 10) at++; }
	if (binary) at++;
	const row = type === 4 ? width + 7 >> 3 : 0;
	if (binary ? at + (row ? row * height : count * (deep ? 2 : 1)) > b.length : count > b.length - at) throw damaged();
	const samples = deep ? new Uint16Array(count) : new Uint8Array(count);
	for (let i = 0; i < count; i++) {
		let value;
		if (type === 4) value = b[at + (i / width | 0) * row + (i % width >> 3)] >> 7 - (i % width & 7) & 1;
		else if (binary) value = deep ? b[at + i * 2] << 8 | b[at + i * 2 + 1] : b[at + i];
		else if (type === 1) { while (blank(b[at]) || b[at] === 35) if (b[at++] === 35) while (at < b.length && b[at] !== 10 && b[at] !== 13) at++; value = b[at++] - 48; }
		else value = number();
		if (!(value >= 0 && value <= max)) throw damaged();
		samples[i] = bitmap ? 1 - value : value;
	}
	const full = deep ? 65535 : 255, data = new samples.constructor(pixels * 4), gray = channels < 3;
	for (let p = 0, s = 0; p < pixels; p++, s += channels) {
		for (let c = 0; c < 3; c++) data[p * 4 + c] = Math.round(samples[s + (gray ? 0 : c)] * full / max);
		data[p * 4 + 3] = channels % 2 ? full : Math.round(samples[s + channels - 1] * full / max);
	}
	const end = binary ? at + (row ? row * height : count * (deep ? 2 : 1)) : at;
	let more = end;
	while (blank(b[more])) more++;
	return {width, height, data, gray, ...b[more] === 80 && b[more + 1] >= 49 && b[more + 1] <= 55 && {left: 'pictures'}};
}

function pfm(b) {
	let at = 2;
	const next = () => { const [w, end] = word(b, at); at = end; return w; };
	const width = Number(next()), height = Number(next()), scale = Number(next()), channels = b[1] === 0x46 ? 3 : 1;
	if (!Number.isInteger(width) || !Number.isInteger(height) || !scale) throw damaged();
	const pixels = sized(width, height);
	if (b[at] === 13 && b[at + 1] === 10) at++;
	if (++at + pixels * channels * 4 > b.length) throw damaged();
	const view = new DataView(b.buffer, b.byteOffset, b.byteLength), data = new Float32Array(pixels * 4);
	for (let y = 0, o = 0; y < height; y++) for (let x = 0; x < width; x++, o += 4) {
		const from = at + ((height - 1 - y) * width + x) * channels * 4;
		for (let c = 0; c < 3; c++) data[o + c] = view.getFloat32(from + (channels === 3 ? c * 4 : 0), scale < 0);
		data[o + 3] = 1;
	}
	return {width, height, data, float: true};
}

function qoi(b) {
	if (b.length < 22) throw damaged();
	const view = new DataView(b.buffer, b.byteOffset, b.byteLength), width = view.getUint32(4), height = view.getUint32(8);
	if (b[12] < 3 || b[12] > 4 || b[13] > 1) throw beyond();
	const count = sized(width, height), stop = b.length - 8;
	if (count > (stop - 14) * 62) throw damaged();
	const data = new Uint8Array(count * 4), seen = new Uint8Array(256);
	let r = 0, g = 0, bl = 0, a = 255, run = 0, at = 14;
	for (let o = 0; o < data.length; o += 4) {
		if (run) run--;
		else {
			if (at >= stop) throw damaged();
			const op = b[at++];
			if (op === 254) { r = b[at++]; g = b[at++]; bl = b[at++]; }
			else if (op === 255) { r = b[at++]; g = b[at++]; bl = b[at++]; a = b[at++]; }
			else if (op < 64) { r = seen[op * 4]; g = seen[op * 4 + 1]; bl = seen[op * 4 + 2]; a = seen[op * 4 + 3]; }
			else if (op < 128) { r = r + (op >> 4 & 3) - 2 & 255; g = g + (op >> 2 & 3) - 2 & 255; bl = bl + (op & 3) - 2 & 255; }
			else if (op < 192) { const dg = (op & 63) - 32, next = b[at++]; r = r + dg + (next >> 4) - 8 & 255; g = g + dg & 255; bl = bl + dg + (next & 15) - 8 & 255; }
			else run = op & 63;
			const slot = (r * 3 + g * 5 + bl * 7 + a * 11) % 64 * 4;
			seen[slot] = r; seen[slot + 1] = g; seen[slot + 2] = bl; seen[slot + 3] = a;
		}
		data[o] = r; data[o + 1] = g; data[o + 2] = bl; data[o + 3] = a;
	}
	if (run || at !== stop || b.subarray(stop, stop + 7).some(Boolean) || b[stop + 7] !== 1) throw damaged();
	return {width, height, data, ...b[13] && {linear: true}};
}

const FOURCC = {DXT1: 'bc1', DXT3: 'bc2', DXT5: 'bc3', ATI1: 'bc4', BC4U: 'bc4', ATI2: 'bc5', BC5U: 'bc5'};
const DXGI = {70: 'bc1', 71: 'bc1', 72: 'bc1', 73: 'bc2', 74: 'bc2', 75: 'bc2', 76: 'bc3', 77: 'bc3', 78: 'bc3', 79: 'bc4', 80: 'bc4', 82: 'bc5', 83: 'bc5', 97: 'bc7', 98: 'bc7', 99: 'bc7',
	11: [64, 0xFFFF, 0xFFFF0000, 0, 0], 24: [32, 0x3FF, 0xFFC00, 0x3FF00000, 0xC0000000], 28: [32, 0xFF, 0xFF00, 0xFF0000, 0xFF000000], 29: [32, 0xFF, 0xFF00, 0xFF0000, 0xFF000000],
	87: [32, 0xFF0000, 0xFF00, 0xFF, 0xFF000000], 91: [32, 0xFF0000, 0xFF00, 0xFF, 0xFF000000], 88: [32, 0xFF0000, 0xFF00, 0xFF, 0], 93: [32, 0xFF0000, 0xFF00, 0xFF, 0],
	49: [16, 0xFF, 0xFF00, 0, 0], 61: [8, 0xFF, 0, 0, 0], 65: [8, 0, 0, 0, 0xFF], 56: [16, 0xFFFF, 0, 0, 0], 85: [16, 0xF800, 0x7E0, 0x1F, 0], 86: [16, 0x7C00, 0x3E0, 0x1F, 0x8000]};
function dds(b) {
	if (b.length < 128) throw damaged();
	const u32 = at => le32(b, at), height = u32(12), width = u32(16), flags = u32(80), four = said(b, 84, 88);
	const ten = flags & 4 && four === 'DX10';
	if (ten && b.length < 148) throw damaged();
	const count = sized(width, height), start = ten ? 148 : 128;
	const left = u32(112) & 0x20FE00 || ten && u32(140) > 1 ? 'faces' : u32(28) > 1 ? 'mipmaps' : '';
	const form = ten ? DXGI[u32(128)] : flags & 4 ? FOURCC[four] ?? (u32(84) === 36 ? DXGI[11] : null) : null;
	if (ten && (u32(144) & 7) === 2 || (ten || flags & 4) && !form) throw beyond();

	if (typeof form === 'string') {
		const [size, decode] = BLOCKS[form], across = width + 3 >> 2;
		if (start + across * (height + 3 >> 2) * size > b.length) throw damaged();
		const data = new Uint8Array(count * 4), block = new Uint8Array(64);
		for (let y = 0, at = start; y < height; y += 4) for (let x = 0; x < width; x += 4, at += size) {
			decode(b, at, block);
			for (let row = 0; row < 4 && y + row < height; row++) data.set(block.subarray(row * 16, row * 16 + Math.min(4, width - x) * 4), ((y + row) * width + x) * 4);
		}
		return {width, height, data, ...left && {left}};
	}

	let bits, masks;
	if (form) [bits, ...masks] = form;
	else {
		bits = u32(88);
		masks = [92, 96, 100, 104].map(u32);
		if (!(flags & 0x20042) || bits % 8 || bits < 8 || bits > 32) throw beyond();
		if (flags & 0x20000) masks[1] = masks[2] = masks[0] = bits === 8 ? 0xFF : masks[0];
		if (flags & 2 && !(flags & 0x20040)) masks[0] = masks[1] = masks[2] = 0;
		if (!(flags & 3)) masks[3] = 0;
	}
	const parts = masks.map(mask => { const low = mask ? 31 - Math.clz32(mask & -mask) : 0; return [mask >>> 0, low, mask >>> low]; });
	if (parts.some(([, , top]) => top & top + 1 || top > 65535)) throw beyond();
	const step = bits / 8;
	if (start + count * step > b.length) throw damaged();
	const deep = parts.some(([, , top]) => top > 255), full = deep ? 65535 : 255, data = deep ? new Uint16Array(count * 4) : new Uint8Array(count * 4);
	for (let i = 0, at = start; i < count; i++, at += step) {
		if (bits === 64) { for (let c = 0; c < 4; c++) data[i * 4 + c] = le16(b, at + c * 2); continue; }
		const pixel = step === 4 ? u32(at) : step === 3 ? le16(b, at) | b[at + 2] << 16 : step === 2 ? le16(b, at) : b[at];
		for (let c = 0; c < 4; c++) {
			const [mask, low, top] = parts[c];
			data[i * 4 + c] = top ? Math.round(((pixel & mask) >>> low) * full / top) : c === 3 ? full : 0;
		}
	}
	return {width, height, data, ...left && {left}};
}

const SIZES = {icp4: 16, icp5: 32, icp6: 64, ic07: 128, ic08: 256, ic09: 512, ic10: 1024, ic11: 32, ic12: 64, ic13: 256, ic14: 512,
	is32: 16, il32: 32, ih32: 48, it32: 128, ic04: 16, ic05: 32, icsb: 18, icsB: 36, sb24: 24, SB24: 48};
const MASKS = {is32: 's8mk', il32: 'l8mk', ih32: 'h8mk', it32: 't8mk'};
function appleRuns(b, at, length) {
	const out = new Uint8Array(length);
	for (let o = 0; o < length;) {
		const n = b[at++], count = n < 128 ? n + 1 : n - 125;
		if (o + count > length || at + (n < 128 ? count : 1) > b.length) throw damaged();
		if (n < 128) { out.set(b.subarray(at, at + count), o); at += count; }
		else out.fill(b[at++], o, o + count);
		o += count;
	}
	return [out, at];
}
function icns(b, signal) {
	const view = new DataView(b.buffer, b.byteOffset, b.byteLength), end = b.length >= 8 ? view.getUint32(4) : 0;
	if (end < 8 || end > b.length) throw damaged();
	const entries = new Map();
	for (let at = 8; at < end;) {
		const size = at + 8 <= end ? view.getUint32(at + 4) : 0;
		if (size < 8 || at + size > end) throw damaged();
		entries.set(said(b, at, at + 4), b.subarray(at + 8, at + size));
		at += size;
	}
	const pictures = [...entries.keys()].filter(type => type in SIZES);
	if (!pictures.length) throw beyond();
	const type = pictures.reduce((best, next) => SIZES[next] > SIZES[best] ? next : best), side = SIZES[type];
	let body = entries.get(type);
	const left = pictures.length > 1 ? {left: 'sizes'} : {};
	if (body[0] === 0x89 && said(body, 1, 4) === 'PNG') return {png: body.slice(), ...left};
	const argb = said(body, 0, 4) === 'ARGB';
	if (formatOf(body)?.id === 'jp2') return jp2(body, signal).then(picture => ({...picture, ...left}));
	if (!argb && !(type in MASKS)) throw beyond();
	const count = side * side, data = new Uint8Array(count * 4), mask = entries.get(MASKS[type]);
	let at = argb ? 4 : type === 'it32' ? 4 : 0;
	const plain = !argb && body.length === count * 4;
	for (let c = 0; c < (argb ? 4 : 3); c++) {
		const channel = argb ? (c + 3) % 4 : c;
		let plane;
		if (plain) plane = Uint8Array.from({length: count}, (_, i) => body[i * 4 + 1 + c]);
		else [plane, at] = appleRuns(body, at, count);
		for (let i = 0; i < count; i++) data[i * 4 + channel] = plane[i];
	}
	if (mask && mask.length !== count) throw damaged();
	if (!argb) for (let i = 0; i < count; i++) data[i * 4 + 3] = mask ? mask[i] : 255;
	return {width: side, height: side, data, ...left};
}

const JP2_BOXES = {be7acfcb97a942e89c71999491e3afac: 'xmp', '4a706754696666457869662d3e4a5032': 'exif'};
function jp2Metadata(b) {
	const meta = {};
	let ended = b[0] === 0xFF && b[b.length - 2] === 0xFF && b[b.length - 1] === 0xD9;
	for (let at = 0; b[0] !== 0xFF && at + 8 <= b.length;) {
		let size = be32(b, at), head = 8;
		if (size === 1 && at + 16 <= b.length) { size = be32(b, at + 8) * 2 ** 32 + be32(b, at + 12); head = 16; }
		if (!size) size = b.length - at;
		if (size < head || at + size > b.length) break;
		if (said(b, at + 4, at + 8) === 'jp2c') ended = b[at + size - 2] === 0xFF && b[at + size - 1] === 0xD9;
		if (said(b, at + 4, at + 8) === 'uuid' && size >= head + 16) {
			const name = JP2_BOXES[[...b.subarray(at + head, at + head + 16)].map(v => v.toString(16).padStart(2, '0')).join('')];
			let body = b.subarray(at + head + 16, at + size);
			if (name === 'exif' && said(body, 0, 4) === 'Exif') body = body.subarray(6);
			if (name) meta[name] = name === 'exif' ? upright(body) : body.slice();
		}
		at += size;
	}
	if (!ended) throw damaged();
	return meta.exif || meta.xmp ? {meta} : {};
}
async function jp2(b, signal) {
	if (!globalThis.RapierJp2) await globalThis.RapierParts?.need('openjpeg');
	if (!globalThis.RapierJp2) throw Object.assign(new Error('This copy of Rapier cannot make this file.'), {shown: true});
	const answer = await globalThis.RapierJp2.decode(b, PIXELS, signal);
	if (answer.status === 3) throw no('Over ' + PIXELS / 1e6 + ' megapixels.');
	if (answer.status) throw answer.status === 1 ? damaged() : beyond();
	const {width, height, bits, gray, icc} = answer;
	if (icc && said(icc, 16, 20) !== (gray ? 'GRAY' : 'RGB ')) throw beyond();
	return {width, height, gray, data: bits === 16 ? new Uint16Array(answer.data.buffer) : answer.data, ...icc && {icc}, ...jp2Metadata(b)};
}

function upright(exif) {
	const out = exif.slice(), little = out[0] === 0x49, view = new DataView(out.buffer);
	const at = out.length >= 8 ? view.getUint32(4, little) : out.length, count = at + 2 <= out.length ? view.getUint16(at, little) : 0;
	for (let e = at + 2; e < at + 2 + count * 12 && e + 12 <= out.length; e += 12) if (view.getUint16(e, little) === 274 && view.getUint16(e + 2, little) === 3) view.setUint16(e + 8, 1, little);
	return out;
}

function unpackBits(b, at, end, out) {
	let o = 0;
	while (at < end) {
		const n = b[at++];
		if (n === 128) continue;
		const run = n > 128, length = run ? 257 - n : n + 1;
		if (o + length > out.length || at + (run ? 1 : length) > end) throw damaged();
		if (run) out.fill(b[at++], o, o + length);
		else { out.set(b.subarray(at, at + length), o); at += length; }
		o += length;
	}
	if (o !== out.length) throw damaged();
}

function psd(b) {
	const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
	const room = (at, length) => { if (at + length > b.length) throw damaged(); return at + length; };
	room(0, 26);
	const channels = view.getUint16(12), height = view.getUint32(14), width = view.getUint32(18), depth = view.getUint16(22), mode = view.getUint16(24);
	const colors = mode === 3 ? 3 : 1;
	if (view.getUint16(4) !== 1 || ![0, 1, 2, 3].includes(mode) || !(mode === 0 ? depth === 1 : mode === 2 ? depth === 8 : depth === 8 || depth === 16) || channels < colors) throw beyond();
	const count = sized(width, height);
	const section = at => { const from = room(at, 4); return [from, room(from, view.getUint32(at))]; };
	const [paletteAt, resourcesAt] = section(26), [resourceFrom, layersAt] = section(resourcesAt), [layersFrom, picture] = section(layersAt);
	const found = {};
	for (let at = resourceFrom; at + 12 <= layersAt && said(b, at, at + 4) === '8BIM';) {
		const id = view.getUint16(at + 4), name = (b[at + 6] + 2) & ~1, from = at + 10 + name;
		const size = from <= layersAt ? view.getUint32(from - 4) : Infinity;
		if (from + size > layersAt) throw damaged();
		found[id] = b.subarray(from, from + size);
		at = from + size + (size & 1);
	}
	let layers = 0;
	if (layersFrom + 4 <= picture) {
		const length = view.getUint32(layersFrom);
		if (length >= 2) layers = view.getInt16(layersFrom + 4);
		else {
			let at = layersFrom + 4 + length;
			if (at + 4 <= picture) at += 4 + view.getUint32(at);
			while (at + 12 <= picture) {
				if (!/^8B(?:IM|64)$/.test(said(b, at, at + 4))) { at++; continue; }
				const size = view.getUint32(at + 8);
				if (/^L(?:r16|ayr)$/.test(said(b, at + 4, at + 8)) && at + 14 <= picture && size >= 2) layers = view.getInt16(at + 12);
				at += 12 + size;
			}
		}
	}
	if (layers && found[1057]?.[4] === 0) throw beyond();
	const see = layers < 0 && channels > colors ? colors : -1, wanted = colors + (see < 0 ? 0 : 1);
	const rowBytes = depth === 1 ? width + 7 >> 3 : width * (depth >> 3), rows = channels * height;
	const planes = Array.from({length: wanted}, () => new Uint8Array(rowBytes * height));
	const compression = view.getUint16(room(picture, 2) - 2);
	if (compression === 0) {
		room(picture + 2, rowBytes * rows);
		planes.forEach((plane, c) => plane.set(b.subarray(picture + 2 + c * plane.length, picture + 2 + (c + 1) * plane.length)));
	} else if (compression === 1) {
		let at = room(picture + 2, rows * 2);
		for (let c = 0; c < wanted; c++) for (let y = 0; y < height; y++) {
			const end = room(at, view.getUint16(picture + 2 + (c * height + y) * 2));
			unpackBits(b, at, end, planes[c].subarray(y * rowBytes, (y + 1) * rowBytes));
			at = end;
		}
		for (let row = wanted * height; row < rows; row++) at = room(at, view.getUint16(picture + 2 + row * 2));
	} else throw beyond();

	const deep = depth === 16, full = deep ? 65535 : 255, data = deep ? new Uint16Array(count * 4) : new Uint8Array(count * 4);
	const sample = deep ? (plane, i) => plane[i * 2] << 8 | plane[i * 2 + 1] : (plane, i) => plane[i];
	const palette = mode === 2 ? b.subarray(paletteAt, resourcesAt) : null;
	if (palette && palette.length !== 768) throw damaged();
	const clearIndex = found[1047]?.length >= 2 ? found[1047][0] << 8 | found[1047][1] : -1;
	for (let i = 0, o = 0; i < count; i++, o += 4) {
		if (mode === 3) for (let c = 0; c < 3; c++) data[o + c] = sample(planes[c], i);
		else if (mode === 2) { const n = planes[0][i]; data[o] = palette[n]; data[o + 1] = palette[256 + n]; data[o + 2] = palette[512 + n]; }
		else data[o] = data[o + 1] = data[o + 2] = mode === 0 ? planes[0][(i / width | 0) * rowBytes + (i % width >> 3)] & 128 >> (i % width & 7) ? 0 : 255 : sample(planes[0], i);
		data[o + 3] = mode === 2 && planes[0][i] === clearIndex ? 0 : see < 0 ? full : sample(planes[see], i);
	}
	if (see >= 0) {
		let laid = true;
		for (let o = 0; laid && o < data.length; o += 4) laid = Math.min(data[o], data[o + 1], data[o + 2]) >= full - data[o + 3] - 1;
		if (laid) for (let o = 0; o < data.length; o += 4) {
			const alpha = data[o + 3];
			if (alpha) for (let c = 0; c < 3; c++) data[o + c] = Math.max(0, (data[o + c] + alpha - full) * full / alpha);
		}
	}
	const gray = mode < 2, icc = found[1039];
	if (icc && said(icc, 16, 20) !== (gray ? 'GRAY' : 'RGB ')) throw beyond();
	const exif = found[1058], xmp = found[1060];
	return {width, height, data, gray, ...icc && {icc: icc.slice()},
		...(exif || xmp) && {meta: {...exif && {exif: upright(exif)}, ...xmp && {xmp: xmp.slice()}}},
		...layers ? {left: 'layers'} : channels > wanted && {left: 'channels'}};
}

const READERS = {tga, psd, jp2, icns, qoi, dds, pnm, pfm};
export const readPicture = (bytes, name = '', signal) => READERS[formatOf(bytes, name)?.id]?.(bytes, signal) ?? null;
