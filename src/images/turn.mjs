// SPDX-License-Identifier: AGPL-3.0-only
import {u32be} from './jxl/v7/heic-items.mjs';

function* turns(tiff) {
	const le = tiff[0] === 0x49, r16 = at => le ? tiff[at] | tiff[at + 1] << 8 : tiff[at] << 8 | tiff[at + 1];
	const first = le ? (tiff[4] | tiff[5] << 8 | tiff[6] << 16 | tiff[7] << 24) >>> 0 : u32be(tiff, 4), count = first + 2 <= tiff.length ? r16(first) : 0;
	for (let i = 0, at = first + 2; i < count && at + 12 <= tiff.length; i++, at += 12) if (r16(at) === 0x0112 && r16(at + 2) === 3) yield [at + 8, le];
}
export function turnOf(tiff) {
	for (const [at, le] of tiff ? turns(tiff) : []) { const turn = le ? tiff[at] | tiff[at + 1] << 8 : tiff[at] << 8 | tiff[at + 1]; if (turn >= 1 && turn <= 8) return turn; }
	return 1;
}
export function uprightExif(tiff) {
	const copy = tiff.slice();
	for (const [at, le] of turns(tiff)) { copy[at] = le ? 1 : 0; copy[at + 1] = le ? 0 : 1; }
	return copy;
}
export function uprightXmp(xmp) {
	const copy = xmp.slice();
	let said = '';
	for (let at = 0; at < xmp.length; at += 32768) said += String.fromCharCode(...xmp.subarray(at, at + 32768));
	for (const match of said.matchAll(/(tiff:Orientation\s*=\s*["'][ \t]*)([2-8])([ \t]*["'])|(<tiff:Orientation\b[^>]*>[ \t\r\n]*)([2-8])([ \t\r\n]*<\/tiff:Orientation\s*>)/g)) copy[match.index + (match[1] ?? match[4]).length] = 0x31;
	return copy;
}
export function turned(picture, turn) {
	if (turn === 1) return picture;
	const {data, width, height} = picture, across = turn > 4, w = across ? height : width, h = across ? width : height;
	const Whole = data.BYTES_PER_ELEMENT === 2 ? BigUint64Array : Uint32Array, from = new Whole(data.buffer, data.byteOffset, width * height), to = new Whole(width * height);
	const right = turn === 2 || turn === 3 || turn === 7 || turn === 8, down = turn === 3 || turn === 4 || turn === 6 || turn === 7;
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
		const a = across ? y : x, b = across ? x : y;
		to[y * w + x] = from[(down ? height - 1 - b : b) * width + (right ? width - 1 - a : a)];
	}
	return {...picture, data: new data.constructor(to.buffer), width: w, height: h};
}
