// SPDX-License-Identifier: AGPL-3.0-only
import {crc32} from './crc32.mjs';

const join = parts => { const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0)); let at = 0; for (const part of parts) { out.set(part, at); at += part.length; } return out; };
export function pngChunk(type, data) {
	const out = new Uint8Array(12 + data.length), view = new DataView(out.buffer);
	view.setUint32(0, data.length);
	for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
	out.set(data, 8);
	view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
	return out;
}
const packed = async bytes => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
export const profileChunk = async icc => pngChunk('iCCP', join([new TextEncoder().encode('ICC profile\0\0'), await packed(icc)]));

export function opaque(data) {
	const full = data.BYTES_PER_ELEMENT === 2 ? 65535 : 255;
	for (let at = 3; at < data.length; at += 4) if (data[at] !== full) return false;
	return true;
}
const WEIGHED = 256;
const paeth = (a, b, c) => { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
export async function pngRows({width, height, data}, channels) {
	const deep = data.BYTES_PER_ELEMENT === 2, step = channels * (deep ? 2 : 1), stride = width * step, skip = step * Math.max(1, Math.floor(width / WEIGHED));
	let row = new Uint8Array(step + stride), above = new Uint8Array(step + stride), y = 0;
	const cost = v => (v &= 255) < 128 ? v : 256 - v;
	const stream = new ReadableStream({pull(controller) {
		if (y >= height) { controller.close(); return; }
		const rows = Math.min(64, height - y), out = new Uint8Array((stride + 1) * rows);
		for (let n = 0; n < rows; n++, y++) {
			for (let x = 0, from = y * width * 4, at = step; x < width; x++, from += 4) for (let c = 0; c < channels; c++) {
				const value = data[from + (channels === 2 && c ? 3 : c)];
				if (deep) row[at++] = value >> 8;
				row[at++] = value;
			}
			let none = 0, left = 0, up = 0, mean = 0, near = 0;
			for (let x = step; x < step + stride; x += skip) for (let at = x; at < x + step; at++) {
				const v = row[at], a = row[at - step], b = above[at], c = above[at - step];
				none += cost(v); left += cost(v - a); up += cost(v - b); mean += cost(v - (a + b >> 1)); near += cost(v - paeth(a, b, c));
			}
			if (!deep) none *= 0.35;
			const filter = [none, left, up, mean, near].indexOf(Math.min(none, left, up, mean, near));
			let to = n * (stride + 1);
			out[to++] = filter;
			if (filter === 0) out.set(row.subarray(step), to);
			else if (filter === 1) for (let at = step; at < row.length; at++) out[to++] = row[at] - row[at - step];
			else if (filter === 2) for (let at = step; at < row.length; at++) out[to++] = row[at] - above[at];
			else if (filter === 3) for (let at = step; at < row.length; at++) out[to++] = row[at] - (row[at - step] + above[at] >> 1);
			else for (let at = step; at < row.length; at++) out[to++] = row[at] - paeth(row[at - step], above[at], above[at - step]);
			[row, above] = [above, row];
		}
		controller.enqueue(out);
	}}).pipeThrough(new CompressionStream('deflate'));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}
export function pngHead(width, height, channels, deep) {
	const head = new Uint8Array(13), view = new DataView(head.buffer);
	view.setUint32(0, width); view.setUint32(4, height); head[8] = deep ? 16 : 8; head[9] = {2: 4, 3: 2, 4: 6}[channels];
	return pngChunk('IHDR', head);
}
export const pngFile = chunks => join([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), ...chunks, pngChunk('IEND', new Uint8Array(0))]);
export async function writePng(picture, colors = [], gray = false) {
	const channels = gray ? 2 : opaque(picture.data) ? 3 : 4;
	return pngFile([pngHead(picture.width, picture.height, channels, picture.data.BYTES_PER_ELEMENT === 2), ...colors, pngChunk('IDAT', await pngRows(picture, channels))]);
}
