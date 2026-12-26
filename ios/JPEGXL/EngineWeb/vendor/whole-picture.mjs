// SPDX-License-Identifier: AGPL-3.0-only
// Whether a picture's own file is damaged: cut short, or with a hole where it was never written. A browser answers for such a file with
// the part it can draw, or with an empty picture, and no error. The file's code is followed to its last block or pixel without drawing
// it, so a whole picture that lacks only its end mark, or has other bytes after it, passes. What this cannot read passes too.
// This file needs nothing else: the converter, /svg, the editor, Draw and the iPhone app read the same one.

const u16 = (b, at) => b[at] << 8 | b[at + 1];
const u32 = (b, at) => (b[at] << 24 | b[at + 1] << 16 | b[at + 2] << 8 | b[at + 3]) >>> 0;
const u32le = (b, at) => (b[at] | b[at + 1] << 8 | b[at + 2] << 16 | b[at + 3] << 24) >>> 0;
const name = (b, at) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);

export function pictureBroken(b) {
	if (b.length < 16) return false;
	if (b[0] === 0xFF && b[1] === 0xD8) return jpegBroken(b);
	if (u32(b, 0) === 0x89504E47) return pngBroken(b);
	if (name(b, 0) === 'GIF8') return gifBroken(b);
	if (name(b, 0) === 'RIFF' && name(b, 8) === 'WEBP') return webpBroken(b);
	if (name(b, 4) === 'ftyp') return boxesBroken(b);
	return false;
}

// Whether a picture's kind can hold clear pixels. One that cannot, and came out all clear, was not read at all.
export function canBeClear(b) {
	if (b[0] === 0xFF && b[1] === 0xD8) return false;
	if (u32(b, 0) === 0x89504E47) {
		if (b[25] === 4 || b[25] === 6) return true;
		for (let at = 8; at + 8 <= b.length && name(b, at + 4) !== 'IDAT'; at += 12 + u32(b, at)) if (name(b, at + 4) === 'tRNS') return true;
		return false;
	}
	if (name(b, 0) === 'RIFF' && name(b, 8) === 'WEBP') return name(b, 12) === 'VP8X' ? !!(b[20] & 16) : name(b, 12) === 'VP8L' && !!(b[24] & 16);
	// A HEIC or AVIF says near its start whether it holds a second picture for its transparency.
	return name(b, 4) !== 'ftyp' || /auxid:1|auxiliary:alpha|auxv/.test(new TextDecoder('latin1').decode(b.subarray(0, 262144)));
}

const SPARE = 8, SECTOR = 512; // bytes an encoder may fill up its last word with, and the least a disk leaves unwritten
// Code meets its right place again some way after a hole now and then. Zeros of a flat page's own are cheap, many pixels to a bit, and zeros
// in a picture's hole are as dear as the picture: this many bits a pixel, over a run of this many bytes. A smooth sky's own zeros can be as
// dear. A hole begins and ends where a sector does, and they do not.
const DEAR = 4, HOLE = 256;

// JPEG. Every scan is read code by code. A cut one runs out before its last block, and one with a hole runs into a code that cannot be,
// or has code left over. 958 real files had none left at 19,879 scan ends and restart marks. Some cameras pad with zeros or FF.
function jpegBroken(b) {
	const tables = [], parts = [], end = b.length;
	let at = 2, wide = 0, high = 0, widest = 1, highest = 1, progressive = false, interval = 0, scans = 0;
	const table = (counts, symbols) => {
		const codes = new Uint16Array(65536);
		let code = 0, next = 0;
		for (let length = 1; length <= 16; length++, code <<= 1) for (let i = b[counts + length - 1]; i > 0; i--, code++) {
			const from = code << 16 - length;
			if (from >= 65536) return null;
			codes.fill(length << 8 | b[symbols + next++], from, from + (1 << 16 - length));
		}
		return codes;
	};
	while (at + 4 <= end) {
		// A sector of zeros between two segments may have taken a whole scan with it.
		if (b[at] !== 0xFF) { if (zeroRun(b, at, Math.min(end, at + SECTOR), SECTOR)) return true; at++; continue; }
		const mark = b[at + 1];
		if (mark === 0xFF) { at++; continue; }
		if (mark === 0xD9) break;
		if (mark <= 1 || mark >= 0xD0 && mark <= 0xD8) { at += 2; continue; }
		const body = at + 4, next = at + 2 + u16(b, at + 2);
		if (next > end) return !scans || mark >= 0xC0 && mark < 0xE0;
		if (mark === 0xC4) for (let t = body; t + 17 <= next;) {
			let count = 0;
			for (let i = 1; i <= 16; i++) count += b[t + i];
			if (!(tables[b[t] & 31] = table(t + 1, t + 17))) return true;
			t += 17 + count;
		}
		else if (mark === 0xDD) interval = u16(b, body);
		else if (mark >= 0xC0 && mark <= 0xCF && mark !== 0xC8 && mark !== 0xCC) {
			// Only the kinds browsers draw: baseline, extended and progressive, in Huffman code.
			if (mark > 0xC2 || parts.length || !(high = u16(b, body + 1)) || !(wide = u16(b, body + 3))) return false;
			progressive = mark === 0xC2;
			for (let i = 0; i < b[body + 5]; i++) { const p = body + 6 + i * 3; parts.push({id: b[p], h: b[p + 1] >> 4, v: b[p + 1] & 15, seen: null, drawn: false}); }
			for (const part of parts) { if (!part.h || !part.v) return false; widest = Math.max(widest, part.h); highest = Math.max(highest, part.v); }
			for (const part of parts) {
				part.wide = Math.ceil(wide / 8 / widest) * part.h; part.down = Math.ceil(high / 8 / highest) * part.v;
				part.full = [Math.ceil(Math.ceil(wide * part.h / widest) / 8), Math.ceil(Math.ceil(high * part.v / highest) / 8)]; // blocks across and down, alone in a scan
			}
		} else if (mark === 0xDA) {
			const own = [];
			for (let i = 0; i < b[body]; i++) { const part = parts.find(row => row.id === b[body + 1 + i * 2]), t = b[body + 2 + i * 2]; if (!part) return true; own.push({part, dc: tables[t >> 4], ac: tables[16 | t & 15]}); }
			const p = body + 1 + own.length * 2, left = scan(next, own, {from: b[p], to: b[p + 1], first: !progressive || !(b[p + 2] >> 4)});
			if (left === null) return false;
			if (left < 0) return true;
			at = left; scans++;
			for (const {part} of own) part.drawn = true;
			if (!progressive && parts.every(part => part.drawn)) return false;
			continue;
		}
		at = next;
	}
	return !parts.length || !parts.every(part => part.drawn);

	function codeEnd(at) {
		while ((at = b.indexOf(0xFF, at)) >= 0 && (!b[at + 1] || b[at + 1] >= 0xD0 && b[at + 1] <= 0xD7)) at += 2;
		return at < 0 ? end : at;
	}
	// Where the scan's code ends, -1 for a damaged one, null for one this does not read.
	function scan(at, own, {from, to, first}) {
		if (!own.length || own.some(({dc, ac}) => (!progressive || !from && first) && !dc || (!progressive || from) && !ac)) return null;
		if (progressive && from && own.length > 1) return null;
		const start = at;
		let held = 0, count = 0, short = 0, run = 0;
		const fill = () => {
			while (count <= 16) {
				let byte = 0;
				if (at >= end) short += 8;
				else if (b[at] !== 0xFF) byte = b[at++];
				else if (b[at + 1] === 0) { byte = 0xFF; at += 2; }
				else short += 8;
				held = (held << 8 | byte) & 0xFFFFFF; count += 8;
			}
		};
		const skip = n => { if (count < n) fill(); count -= n; };
		const bit = () => { if (!count) fill(); return held >> --count & 1; };
		const bits = n => { let value = 0; while (n--) value = value << 1 | bit(); return value; };
		const read = codes => { if (count < 16) fill(); const hit = codes[held >> count - 16 & 0xFFFF]; if (!hit) throw 0; count -= hit >> 8; return hit & 255; };
		const alone = own.length === 1, one = own[0].part;
		const columns = alone ? one.full[0] : Math.ceil(wide / 8 / widest), rows = alone ? one.full[1] : Math.ceil(high / 8 / highest), total = columns * rows;
		const refine = (part, spot, codes) => {
			const seen = part.seen; let k = from;
			const walk = zeros => { for (; k <= to; k++) { const word = spot + (k >> 5), mask = 1 << (k & 31); if (seen[word] & mask) bit(); else if (zeros-- === 0) return; } };
			if (!run) while (k <= to) {
				const code = read(codes), size = code & 15, zeros = code >> 4;
				if (!size && zeros < 15) { run = (1 << zeros) + bits(zeros); break; }
				if (size) { if (size !== 1) throw 0; bit(); }
				walk(zeros);
				if (size) { if (k > to) throw 0; seen[spot + (k >> 5)] |= 1 << (k & 31); }
				k++;
			}
			if (run) { walk(-1); run--; }
		};
		const block = (part, dc, ac, spot) => {
			if (!from) { if (first) skip(dcSize(read(dc))); else bit(); return; }
			if (!first) return refine(part, spot, ac);
			if (run) { run--; return; }
			for (let k = from; k <= to; k++) {
				const code = read(ac), size = code & 15, zeros = code >> 4;
				if (!size) { if (zeros === 15) { k += 15; continue; } run = (1 << zeros) - 1 + bits(zeros); return; }
				k += zeros;
				if (k > 63) throw 0;
				part.seen[spot + (k >> 5)] |= 1 << (k & 31);
				skip(size);
			}
		};
		const dcSize = size => { if (size > 16) throw 0; return size; };
		// Zeros read as the first code over and over. Where that is a coefficient, a long run of them gives every block the same 63.
		if (first && own.some(({ac}) => ac && (!progressive || from) && (ac[0] & 15 || (ac[0] & 255) === 0xF0)))
			if (zeroRun(b, at, codeEnd(at), HOLE)) return -1;
		if (!progressive) return sequential(b, at, alone ? own : own.flatMap(row => Array(row.part.h * row.part.v).fill(row)), total, interval);
		if (from) one.seen ||= new Uint32Array(one.wide * one.down * 2);
		// Whether code, or a sector that was never written, is left before the next mark once the last block is read.
		const spare = () => {
			at = codeLeft(b, at - Math.max(0, count - short >> 3), start); held = count = 0;
			return at < 0;
		};
		try {
			for (let done = 0, due = interval || total; done < total; done++) {
				if (done === due) {
					if (short > count || spare()) return -1;
					while (b[at] === 0xFF && b[at + 1] === 0xFF) at++;
					if (at + 2 > end || b[at + 1] < 0xD0 || b[at + 1] > 0xD7) return -1;
					at += 2; short = run = 0; due += interval;
				}
				const x = done % columns, y = done / columns | 0;
				if (alone) block(one, own[0].dc, own[0].ac, (y * one.wide + x) * 2);
				else for (const {part, dc, ac} of own) for (let i = part.h * part.v; i > 0; i--) block(part, dc, ac, 0);
				if (short > count) return -1;
			}
		} catch (stop) { if (stop !== 0) throw stop; return -1; }
		return spare() ? -1 : at;
	}
}

// An ordinary JPEG's scan, the most common one by far, in a loop of its own: a phone reads a 12 megapixel photo's in a blink.
function sequential(b, at, blocks, total, interval) {
	const start = at, dcs = blocks.map(row => row.dc), acs = blocks.map(row => row.ac), each = blocks.length, end = b.length;
	let held = 0, count = 0, short = 0, due = interval || total;
	for (let done = 0; done < total; done++) {
		if (done === due) {
			if (short > count || (at = codeLeft(b, at - Math.max(0, count - short >> 3), start)) < 0) return -1;
			while (b[at] === 0xFF && b[at + 1] === 0xFF) at++;
			if (at + 2 > end || b[at + 1] < 0xD0 || b[at + 1] > 0xD7) return -1;
			at += 2; held = count = short = 0; due += interval;
		}
		for (let i = 0; i < each; i++) {
			const ac = acs[i];
			for (let k = 0, codes = dcs[i]; k < 64; k++, codes = ac) {
				while (count <= 16) {
					let byte = 0;
					if (at >= end) short += 8;
					else if ((byte = b[at]) !== 0xFF) at++;
					else if (b[at + 1] === 0) at += 2;
					else { byte = 0; short += 8; }
					held = held << 8 | byte; count += 8;
				}
				const hit = codes[held >>> count - 16 & 0xFFFF], symbol = hit & 255;
				if (!hit) return -1;
				count -= hit >> 8;
				let size = symbol;
				if (k) {
					size = symbol & 15;
					if (!size) { if (symbol !== 0xF0) break; k += 15; continue; }
					k += symbol >> 4;
					if (k > 63) return -1;
				} else if (size > 16) return -1;
				while (count < size) {
					let byte = 0;
					if (at >= end) short += 8;
					else if ((byte = b[at]) !== 0xFF) at++;
					else if (b[at + 1] === 0) at += 2;
					else { byte = 0; short += 8; }
					held = held << 8 | byte; count += 8;
				}
				count -= size;
			}
		}
		if (short > count) return -1;
	}
	return codeLeft(b, at - Math.max(0, count - short >> 3), start);
}
// The next mark, or -1 where code, or a sector that was never written, is left before it once the last block is read. Other bytes before
// the end mark, and a camera's zeros, are a whole picture's, for viewers pass over them, unless the code from `start` held a hole.
function codeLeft(b, at, start) {
	let code = 0, zeros = 0;
	while (at < b.length && !(b[at] === 0xFF && b[at + 1] !== 0)) { if (b[at] === 0) zeros++; else if (b[at] !== 0xFF) code++; at += b[at] === 0xFF ? 2 : 1; }
	return zeros >= SECTOR || code > SPARE && b[at + 1] !== 0xD9 || code + zeros > SPARE && zeroRun(b, start, at, HOLE) ? -1 : Math.min(at, b.length);
}

// PNG: each chunk that draws carries its own checksum.
const CRC = Uint32Array.from({length: 256}, (_, value) => { for (let i = 0; i < 8; i++) value = value & 1 ? value >>> 1 ^ 0xEDB88320 : value >>> 1; return value; });
function pngBroken(b) {
	for (let at = 8; at + 8 <= b.length;) {
		const end = at + 8 + u32(b, at), kind = name(b, at + 4);
		if (kind === 'IEND') return false;
		if (end + 4 > b.length) return true;
		if (kind < 'a' || kind[1] === 'd') {
			let crc = -1;
			for (let i = at + 4; i < end; i++) crc = CRC[(crc ^ b[i]) & 255] ^ crc >>> 8;
			if (~crc >>> 0 !== u32(b, end)) return true;
		}
		at = end + 4;
	}
	return true;
}

// GIF: every frame's code gives all of its pixels.
function gifBroken(b) {
	let at = 13 + (b[10] & 128 ? 6 << (b[10] & 7) : 0), drawn = false;
	const blocks = () => { while (at < b.length && b[at]) at += b[at] + 1; return ++at <= b.length; };
	while (at < b.length) {
		const kind = b[at];
		if (kind === 0x21) { at += 2; if (!blocks()) return !drawn || at > b.length + 1; continue; }
		if (kind !== 0x2C) break;
		if (at + 11 > b.length) return true;
		const pixels = (b[at + 5] | b[at + 6] << 8) * (b[at + 7] | b[at + 8] << 8);
		at += 10 + (b[at + 9] & 128 ? 6 << (b[at + 9] & 7) : 0);
		const from = at++;
		if (!blocks() || lzwPixels(b, from) < pixels) return true;
		drawn = true;
	}
	return !drawn;
}
function lzwPixels(b, at) {
	const least = b[at++], clear = 1 << least, lengths = new Uint16Array(4096);
	let held = 0, count = 0, left = 0, width = least + 1, next = clear + 2, before = 0, pixels = 0;
	lengths.fill(1, 0, clear);
	for (;;) {
		while (count < width) {
			if (!left) { left = b[at++]; if (!left || at > b.length) return pixels; }
			held |= b[at++] << count; count += 8; left--;
		}
		const code = held & (1 << width) - 1;
		held >>>= width; count -= width;
		if (code === clear) { width = least + 1; next = clear + 2; before = 0; continue; }
		if (code === clear + 1) return pixels;
		if (code > next || code === next && !before) return -1;
		const length = code < next ? lengths[code] : before + 1;
		if (before && next < 4096) { lengths[next++] = before + 1; if (next === 1 << width && width < 12) width++; }
		pixels += before = length;
	}
}

// WebP: whether each still or frame ends where its data ends.
function webpBroken(b) {
	const chunks = (at, end, size) => {
		while (at + 8 <= end) {
			const body = at + 8, next = body + u32le(b, at + 4), kind = name(b, at), data = b.subarray(body, next), size24 = p => (b[p] | b[p + 1] << 8 | b[p + 2] << 16) + 1;
			if (next > end) return false;
			if (kind === 'VP8X') size = {width: size24(body + 4), height: size24(body + 7)};
			const left = kind === 'VP8L' ? vp8lLeft(data, body) : kind === 'VP8 ' ? vp8Left(data) : kind === 'ALPH' && size && (data[0] & 3) === 1 ? vp8lLeft(data.subarray(1), body + 1, size) : 0;
			if (!(left < SPARE) || kind === 'ANMF' && !chunks(body + 16, next, {width: size24(body + 6), height: size24(body + 9)})) return false;
			at = next + (next & 1);
		}
		return true;
	};
	return !chunks(12, Math.min(b.length, 8 + u32le(b, 4)));
}

// Follows a lossy WebP's code, a VP8 key frame (RFC 6386), to its last block. The most bytes any of its parts has left, or NaN.
function vp8Left(b) {
	const headEnd = 10 + ((b[0] | b[1] << 8 | b[2] << 16) >> 5);
	if (b[0] & 1 || b[3] !== 0x9d || b[4] !== 1 || b[5] !== 0x2a || headEnd > b.length) return NaN;
	const across = (b[6] | (b[7] & 63) << 8) + 15 >> 4, down = (b[8] | (b[9] & 63) << 8) + 15 >> 4, head = coded(b, 10, headEnd), {bit, uint} = head;
	const flag = () => bit(128), maybe = n => { if (flag()) uint(n + 1); };
	uint(2);
	const segments = flag(), tree = [255, 255, 255];
	let map = 0;
	if (segments) {
		map = flag();
		if (flag()) { flag(); for (let i = 0; i < 4; i++) maybe(7); for (let i = 0; i < 4; i++) maybe(6); }
		if (map) for (let i = 0; i < 3; i++) if (flag()) tree[i] = uint(8);
	}
	uint(10);
	if (flag() && flag()) for (let i = 0; i < 8; i++) maybe(6);
	const count = 1 << uint(2), parts = [];
	for (let i = 0, at = headEnd + 3 * (count - 1); i < count; i++) {
		const p = headEnd + 3 * i, end = i === count - 1 ? b.length : at + (b[p] | b[p + 1] << 8 | b[p + 2] << 16);
		if (end > b.length || at > end) return NaN;
		parts.push(coded(b, at, end));
		at = end;
	}
	uint(7);
	for (let i = 0; i < 5; i++) maybe(4);
	flag();
	const chances = COEFFICIENTS.slice();
	for (let i = 0; i < 1056; i++) if (bit(CHANGES[i])) chances[i] = uint(8);
	const skips = flag(), skip = skips && uint(8);
	// What each block's neighbors above and to the left were: how its 4 x 4 blocks were predicted, and which had coefficients (4 of light, 2 and 2 of color, 1 of the light's own averages).
	const modesAbove = new Uint8Array(across * 4), fullAbove = new Uint8Array(across * 9), modes = new Uint8Array(4), full = new Uint8Array(9);
	for (let y = 0; y < down; y++) {
		const part = parts[y & count - 1];
		modes.fill(0); full.fill(0);
		for (let x = 0; x < across; x++) {
			if (map) bit(tree[0]) ? bit(tree[2]) : bit(tree[1]);
			const empty = skips && bit(skip), whole = bit(145);
			if (whole) { const mode = bit(156) ? bit(128) ? 1 : 3 : bit(163) ? 2 : 0; modes.fill(mode); modesAbove.fill(mode, x * 4, x * 4 + 4); }
			else for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
				const p = (modesAbove[x * 4 + i] * 10 + modes[j]) * 9;
				let at = 0; while ((at = MODE_TREE[at + bit(MODES[p + (at >> 1)])]) > 0);
				modesAbove[x * 4 + i] = modes[j] = -at;
			}
			if (bit(142) && bit(114)) bit(183);
			const above = x * 9;
			if (empty) { full.fill(0, 0, whole ? 9 : 8); fullAbove.fill(0, above, above + (whole ? 9 : 8)); }
			else {
				if (whole) full[8] = fullAbove[above + 8] = part.block(chances, 1, full[8] + fullAbove[above + 8], 0);
				for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) full[j] = fullAbove[above + i] = part.block(chances, whole ? 0 : 3, full[j] + fullAbove[above + i], whole);
				for (let c = 4; c < 8; c += 2) for (let j = c; j < c + 2; j++) for (let i = c; i < c + 2; i++) full[j] = fullAbove[above + i] = part.block(chances, 2, full[j] + fullAbove[above + i], 0);
			}
			if (part.left() < -SPARE) return NaN;
		}
		if (head.left() < -SPARE) return NaN;
	}
	return Math.max(...[head, ...parts].map(part => Math.abs(part.left())));
}
// One part of it, arithmetic coded: each bit is read against its chance of being 0, in 256ths.
function coded(b, at, end) {
	let range = 255, value = 0, held = -8; // `held`: bits in hand beyond the 8 being compared
	const bit = chance => {
		if (held < 0) { value = value << 8 | (at < end ? b[at] : 0); at++; held += 8; }
		const split = 1 + ((range - 1) * chance >> 8), big = split << held;
		let one = 0;
		if (value >= big) { range -= split; value -= big; one = 1; } else range = split;
		const shift = Math.clz32(range) - 24;
		range <<= shift; held -= shift;
		return one;
	};
	const uint = n => { let v = 0; while (n--) v = v << 1 | bit(128); return v; };
	return {bit, uint, left: () => end - at,
		// One 4 x 4 block's coefficients: whether it has any.
		block(chances, kind, near, n) {
			let p = (kind * 24 + BANDS[n] * 3 + near) * 11;
			if (!bit(chances[p])) return 0;
			for (;;) {
				let size = 0;
				n++;
				if (bit(chances[p + 1])) {
					size = 1;
					if (bit(chances[p + 2])) {
						size = 2;
						if (!bit(chances[p + 3])) { if (bit(chances[p + 4])) bit(chances[p + 5]); }
						else if (!bit(chances[p + 6])) { if (bit(chances[p + 7])) { bit(165); bit(145); } else bit(159); }
						else for (const chance of LARGE[bit(chances[p + 8]) ? 2 + bit(chances[p + 10]) : bit(chances[p + 9])]) bit(chance);
					}
					bit(128);
				}
				if (n === 16) return 1;
				p = (kind * 24 + BANDS[n] * 3 + size) * 11;
				if (size && !bit(chances[p])) return 1;
			}
		}};
}
const BANDS = [0, 1, 2, 3, 6, 4, 5, 6, 6, 6, 6, 6, 6, 6, 6, 7];
const LARGE = [[173, 148, 140], [176, 155, 140, 135], [180, 157, 141, 134, 130], [254, 254, 243, 230, 196, 177, 153, 140, 133, 130, 129]];
// The tree of the ten 4 x 4 predictions: a step up, or the prediction below 0.
const MODE_TREE = [0, 2, -1, 4, -2, 6, 8, 12, -3, 10, -4, -5, -6, 14, -7, 16, -8, -9];
const bytes = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
// A coefficient code's chances by kind, band and neighbors, the chance that a file changes each, and a prediction's by those above and left.
const COEFFICIENTS = /* @__PURE__ */ bytes('gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA/Yj+/+TbgICAgIC9gfL/49X/24CAgGp+4/zW0f//gICAAWL4/+zi//+AgIC1he7+3er/moCAgE6GyvfGtP/bgICAAbn5//P/gICAgIC4lvf/7OCAgICAgE1u2P/s5oCAgICAAWX7//H/gICAgICqi/H87NH//4CAgCV0xPPk////gICAAcz+//X/gICAgIDPoPr/7oCAgICAgGZn5//Tq4CAgICAAZj8//D/gICAgICxh/P/6uGAgICAgFCB0//C4ICAgICAAQH/gICAgICAgID2Af+AgICAgICAgP+AgICAgICAgICAxiPt38G7oqCRmz6DLcbdrLDcnfzdAUQvktCVp92i/9+AAZXx/93g//+AgIC4jer93tz/x4CAgFFjtfKwvvnK//+AAYHo/dbF8sT//4BjedL6ycb/yoCAgBdbo/Kqu/fS//+AAcj2/+r/gICAgIBtsvH/5/X//4CAgCyCyf3NwP//gICAAYTv+9vR/6WAgIBeiOH72r7//4CAgBZkrvW6of/HgICAAbb5/+jrgICAgIB8j/H/4+qAgICAgCNNtfvB0//NgICAAZ33/+zn//+AgIB5jev/4eP//4CAgC1jvPvD2f/ggICAAQH7/9X/gICAgIDLAfj//4CAgICAgIkBsf/g/4CAgICA/Qn4+8/Q/8CAgICvDeDzwbn5xv//gEkRq92hs+yn/+qAAV/3/dS3//+AgIDvWvT609H//4CAgJtNw/i8w///gICAARjv+9rb/82AgIDJM9v/xLqAgICAgEUuvu/J2v/kgICAAb/7//+AgICAgIDfpfn/1f+AgICAgI18+P//gICAgICAARD4//+AgICAgIC+JOb/7P+AgICAgJUB/4CAgICAgICAAeL/gICAgICAgID3wP+AgICAgICAgPCA/4CAgICAgICAAYb8//+AgICAgIDVPvr//4CAgICAgDdd/4CAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAyhjV67q/3KDwr/9+Jrboqbjkrv+7gD0uituXsvCq/9iAAXDm+se/95///4CmbeT809f/roCAgCdNouistPWy//+AATTc9sbH+dz//4B8Sr/zt8H63f//gBhHgtuaqvO2//+AAbbh+dvw/+CAgICVluL82M3/q4CAgBxsqvK3wv7f//+AAVHm/MzL/8CAgIB7ZtH3vMT/6YCAgBRfmfOkrf/LgICAAd74/9jVgICAgICor/b8683//4CAgC901//T1P//gICAAXns/dTW//+AgICNVNX8ycr/24CAgCpQoPCiuf/NgICAAQH/gICAgICAgID0Af+AgICAgICAgO4B/4CAgICAgICA');
const CHANGES = /* @__PURE__ */ bytes('////////////////////////////////////////////sPb////////////f8fz///////////n9/f////////////T8///////////q/v7///////////3///////////////b+///////////v/f7///////////7//v////////////j+///////////7//7///////////////////////////3+///////////7/v7///////////7//v////////////79//7////////6//7//v////////7/////////////////////////////////////////////////////////2f/////////////h/PH9///+/////+r68fr9//3+//////7////////////f/v7//////////+79/v7///////////j+///////////5/v////////////////////////////3////////////3/v////////////////////////////3+///////////8//////////////////////////////7+///////////9//////////////////////////////79///////////6//////////////7/////////////////////////////////////////////////////////uvv6///////////q+/T+//////////v78/3+//7///////3+///////////s/f7///////////v9/f7+//////////7+///////////+/v7///////////////////////////7////////////+/v////////////7////////////////////////////+////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////+P/////////////6/vz+//////////j++f3///////////39///////////2/f3///////////z++/7+//////////78///////////4/v3///////////3//v7///////////v+///////////1+/7///////////39/v////////////v9///////////8/f7////////////+//////////////z////////////5//7//////////////v/////////////9///////////6///////////////////////////////////////////+////////////////////////////');
const MODES = /* @__PURE__ */ bytes('53gwWXNxeJhwmLNAfqp2LkZfr0WPUFVSSJtnODoKq9q9EQ2YchoRoyzDFQqteRhQwxo+LEBVkEcKJqvVkCIaqi43E4igIc5HPxQIcnLQDAniUSgLYLZUHRAkhrdZiWJlaqWUSLtkgp1vIEtQQmanY0o+KOqAKTUJsvGNGghrSisakkmmMRedQSZpoDM0H3OAaE8MG9n/VxEHV0RHLHIzD7oXLykObra3FRHCQi0ZZsW9FxIWWFiTliouLcTNK2G3dVUmI7M9JzXIVxoVK+irOCIzaHJmHV1NJxxVqzqlWmJAIhZ0zhciK6ZJazYgGjMBUSsfRBlqFkCrJOFyIhMVZoS8EEx8PhJOX1U5MjAzwWUjn9dvWS5vPJQfrNvkFRJvcHFNVbP/JnhyKCoBxPXRChltWCsdjKbVJSuaPT8em0MtRAHRZFAIK5oBMxpHjk5OEP+AIsWrKSgFZtO3BAHdMzIRqNHAFxlSih8kqxumJizlQ1c6qVJzGjuzPztatDumXUmaKCgVdI/RIievLw8QtyLfMS23LhEhtwZiDyC3OS4WGIABNhElQSBJcxyAF4DNKAMJczPAEgbfVyUJcztNQBUvaDcs2gk2NYLiQFpGzSgpFxo5NjlwuAUpJqbVHiIahZh0CiCGJxM13RpyIEn/HwlB6gIPAXZJSyAMM8D/oCszWB8jQ2ZVN7pVOBUXbzvNLSXANyZGfElmASJifWIqWGhVda9SX1Q1WYBkcWUtS097LzOAUasBOREFR2Y5NSkxJiENeTlJGgFVKQpDik1uWi9ycxUCCmb/phcGZR0QClWAZcQaORIKZmbVIhQrdRQPJKOARAEaZj1HJSI1H/PARTxHJkl3HN4lRC2AIgEvC/WrPhETRpJVNz5GJSslmmSjVaABPwlciBxAIMlVSw8JCUD/uHcQVgYcBUD/GfgBOAgRhIn/N3SAOg8UUoc5GnkopDIfiZqFGSPaM2csg4N7HwaeVihAh5TgLbeAFhoRg/CaDgHRLRAVW0DeBwHFOBUnmzyKF2bVUwwNNsD/RC8cVRpVVYCAIJKrEgsHP5CrBAT2IxsKkq6rDBqAvlAjY7RQfjYtVX4vV7AzKRQgZUuAi3aSdIBVOCkPsOxVJQk+Rx4Rd3b/ERKKZSY8ijdGKxqOkiQTHqv/YRsUii09PtsBUbxAICkUdZeOFBWjcBMMPcOAMAQY');

// Follows a lossless WebP's code to its last pixel. `start`: where its bytes begin in the file. `alone`: {width, height} of an alpha plane, which has no head of its own.
function vp8lLeft(b, start, alone) {
	const end = b.length * 8;
	let at = 0;
	const bits = n => {
		if (at + n > end) throw new RangeError();
		let v = 0;
		for (let i = 0; i < n; i++, at++) v |= (b[at >> 3] >> (at & 7) & 1) << i;
		return v;
	};

	const codeOf = lengths => {
		const count = new Uint32Array(17);
		let used = 0, only = 0, left = 1, most = 0;
		lengths.forEach((l, i) => { if (l) { count[l]++; used++; only = i; most = Math.max(most, l); } });
		if (used < 2) return {only};
		const next = new Uint32Array(17), table = new Uint32Array(1 << most);
		for (let l = 1; l < 16; l++) {
			left = left * 2 - count[l];
			if (left < 0) throw new RangeError();
			next[l + 1] = (next[l] + count[l]) << 1;
		}
		if (left) throw new RangeError();
		lengths.forEach((l, symbol) => {
			if (!l) return;
			let code = next[l]++, turned = 0;
			for (let i = 0; i < l; i++, code >>= 1) turned = turned << 1 | (code & 1);
			for (let i = turned; i < table.length; i += 1 << l) table[i] = symbol << 4 | l;
		});
		return {table, mask: table.length - 1};
	};
	const read = code => {
		if ('only' in code) return code.only;
		const o = at >> 3, entry = code.table[((b[o] | b[o + 1] << 8 | b[o + 2] << 16) >>> (at & 7)) & code.mask];
		at += entry & 15;
		if (at > end) throw new RangeError();
		return entry >> 4;
	};
	const readCode = size => {
		const lengths = new Uint8Array(size);
		if (bits(1)) {
			const two = bits(1), first = bits(bits(1) ? 8 : 1), second = two ? bits(8) : first;
			if (first >= size || second >= size) throw new RangeError();
			lengths[first] = lengths[second] = 1;
			return codeOf(lengths);
		}
		const own = new Uint8Array(19), count = bits(4) + 4;
		for (let i = 0; i < count; i++) own[LENGTH_ORDER[i]] = bits(3);
		const code = codeOf(own);
		let tokens = bits(1) ? 2 + bits(2 + 2 * bits(3)) : size, last = 8;
		if (tokens > size) throw new RangeError();
		for (let i = 0; i < size && tokens > 0; tokens--) {
			const symbol = read(code);
			if (symbol < 16) { lengths[i++] = symbol; last = symbol || last; continue; }
			const times = symbol === 16 ? 3 + bits(2) : symbol === 17 ? 3 + bits(3) : 11 + bits(7);
			if (i + times > size) throw new RangeError();
			if (symbol === 16) lengths.fill(last, i, i + times);
			i += times;
		}
		return codeOf(lengths);
	};
	const extent = symbol => {
		if (symbol < 4) return symbol + 1;
		const extra = (symbol - 2) >> 1;
		return ((2 + (symbol & 1)) << extra) + bits(extra) + 1;
	};

	const lined = bit => (bit / 8 + start) % SECTOR === 0;
	// Where the next long run of zeros stands, in bits.
	const zeroRun = i => {
		for (i += HOLE - 1; i < b.length; i += HOLE) if (!b[i]) {
			let first = i, last = i + 1;
			while (first && !b[first - 1]) first--;
			while (last < b.length && !b[last]) last++;
			if (last - first >= HOLE) return [first * 8, last * 8];
		}
		return [Infinity];
	};

	// The picture itself is only counted. The small images that steer it are kept: `keep`.
	const image = (width, height, keep) => {
		const cacheBits = bits(1) ? bits(4) : 0, total = width * height;
		if (cacheBits > 11) throw new RangeError();
		let steps = 0, across = 0, groups = 1, steer = null;
		if (!keep && bits(1)) {
			steps = bits(3) + 2;
			across = (width + (1 << steps) - 1) >> steps;
			steer = image(across, (height + (1 << steps) - 1) >> steps, true).map(v => v >>> 8 & 0xffff);
			for (const v of steer) groups = Math.max(groups, v + 1);
		}
		const codes = Array.from({length: groups}, () => [280 + (cacheBits && 1 << cacheBits), 256, 256, 256, 40].map(readCode));
		const pixels = new Uint32Array(keep ? total : 0), cache = new Uint32Array(keep && cacheBits ? 1 << cacheBits : 0);
		let done = 0, x = 0, y = 0, [from, to] = zeroRun(0), before = 0;
		const put = v => {
			pixels[done++] = v;
			if (cache.length) cache[Math.imul(v, 0x1e35a7bd) >>> (32 - cacheBits)] = v;
		};
		while (done < total) {
			if (at >= from) {
				if (at < to) before ||= done;
				else { if (before && (done - before) * DEAR < to - from && lined(from) && lined(to)) throw new RangeError(); [from, to] = zeroRun(to >> 3); before = 0; }
			}
			const code = codes[steer ? steer[(y >> steps) * across + (x >> steps)] : 0], symbol = read(code[0]);
			if (symbol >= 256 && symbol < 280) {
				const length = extent(symbol - 256), near = extent(read(code[4]));
				const back = near > 120 ? near - 120 : Math.max(1, NEAR[near * 2 - 1] * width + NEAR[near * 2 - 2]);
				if (back > done || done + length > total) throw new RangeError();
				if (keep) for (let i = 0; i < length; i++) put(pixels[done - back]);
				else done += length;
				x += length;
			} else {
				const v = symbol < 256 ? (read(code[1]) << 16 | symbol << 8 | read(code[2]) | read(code[3]) << 24) >>> 0 : cache[symbol - 280];
				if (keep) put(v); else done++;
				x++;
			}
			while (x >= width) { x -= width; y++; }
		}
		return pixels;
	};

	try {
		if (!alone && bits(8) !== 0x2f) return NaN;
		let width = alone ? alone.width : bits(14) + 1;
		const height = alone ? alone.height : bits(14) + 1, seen = new Set();
		if (!alone && bits(4) >> 1) return NaN;
		while (bits(1)) {
			const kind = bits(2);
			if (seen.has(kind)) return NaN;
			seen.add(kind);
			if (kind < 2) {
				const steps = bits(3) + 2, size = (1 << steps) - 1;
				image((width + size) >> steps, (height + size) >> steps, true);
			} else if (kind === 3) {
				const colors = bits(8) + 1, packed = colors <= 2 ? 3 : colors <= 4 ? 2 : colors <= 16 ? 1 : 0;
				image(colors, 1, true);
				width = (width + (1 << packed) - 1) >> packed;
			}
		}
		image(width, height, false);
		// An encoder may fill up its last word, with zeros.
		const last = Math.ceil(at / 8);
		return b.subarray(last).every(v => !v) ? b.length - last : NaN;
	} catch {
		return NaN;
	}
}

const LENGTH_ORDER = [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
// The 120 nearest pixels a copy can name in one code, as pairs: how far left, how far up.
const NEAR = [
	0, 1, 1, 0, 1, 1, -1, 1, 0, 2, 2, 0, 1, 2, -1, 2, 2, 1, -2, 1, 2, 2, -2, 2, 0, 3, 3, 0, 1, 3, -1, 3, 3, 1, -3, 1, 2, 3, -2, 3,
	3, 2, -3, 2, 0, 4, 4, 0, 1, 4, -1, 4, 4, 1, -4, 1, 3, 3, -3, 3, 2, 4, -2, 4, 4, 2, -4, 2, 0, 5, 3, 4, -3, 4, 4, 3, -4, 3, 5, 0,
	1, 5, -1, 5, 5, 1, -5, 1, 2, 5, -2, 5, 5, 2, -5, 2, 4, 4, -4, 4, 3, 5, -3, 5, 5, 3, -5, 3, 0, 6, 6, 0, 1, 6, -1, 6, 6, 1, -6, 1,
	2, 6, -2, 6, 6, 2, -6, 2, 4, 5, -4, 5, 5, 4, -5, 4, 3, 6, -3, 6, 6, 3, -6, 3, 0, 7, 7, 0, 1, 7, -1, 7, 5, 5, -5, 5, 7, 1, -7, 1,
	4, 6, -4, 6, 6, 4, -6, 4, 2, 7, -2, 7, 7, 2, -7, 2, 3, 7, -3, 7, 7, 3, -7, 3, 5, 6, -5, 6, 6, 5, -6, 5, 8, 0, 4, 7, -4, 7, 7, 4,
	-7, 4, 8, 1, 8, 2, 6, 6, -6, 6, 8, 3, 5, 7, -5, 7, 7, 5, -7, 5, 8, 4, 6, 7, -6, 7, 7, 6, -7, 6, 8, 5, 7, 7, -7, 7, 8, 6, 8, 7,
];

// HEIC, AVIF and their like: every box and every coded picture lies inside the file. HEVC keeps three zero bytes apart, so a run of
// them in one of its pictures is a hole. A phone's notes and clips beside the pictures can hold such runs.
function boxesBroken(b) {
	const pictures = [], places = new Map(), seen = new Set();
	const boxes = (at, end, each) => {
		while (at + 8 <= end) {
			const large = u32(b, at) === 1, size = large ? u32(b, at + 8) * 2 ** 32 + u32(b, at + 12) : u32(b, at) || end - at;
			if (size < 8 || at + size > end) return at + size;
			each(name(b, at + 4), at + (large ? 16 : 8), at + size);
			at += size;
		}
		return 0;
	};
	let held = 0;
	const past = boxes(0, b.length, (kind, body, end) => {
		if (kind === 'meta' && !seen.has('meta')) boxes(body + 4, end, (kind, body, end) => {
			const version = b[body];
			if (kind === 'idat') held = body;
			if (kind === 'iinf') boxes(body + (version ? 8 : 6), end, (kind, body) => {
				const wide = b[body] > 2;
				if (kind === 'infe' && b[body] >= 2 && ['hvc1', 'av01'].includes(name(b, body + (wide ? 10 : 8)))) pictures.push([wide ? u32(b, body + 4) : u16(b, body + 4), name(b, body + (wide ? 10 : 8))]);
			});
			if (kind === 'iloc' && version < 3) {
				let at = body + 6;
				const number = size => { let value = 0; while (size--) value = value * 256 + b[at++]; return value; };
				const long = version === 2 ? 4 : 2, offset = b[body + 4] >> 4, length = b[body + 4] & 15, base = b[body + 5] >> 4, index = version ? b[body + 5] & 15 : 0;
				for (let items = number(long); items > 0 && at < end; items--) {
					const id = number(long), way = version ? number(2) & 15 : 0, elsewhere = number(2), start = number(base), own = [];
					for (let parts = number(2); parts > 0 && at < end; parts--) { number(index); own.push([way, start + number(offset), number(length)]); }
					if (!elsewhere) places.set(id, own);
				}
			}
		});
		seen.add(kind);
	});
	for (const [id, kind] of pictures) for (const [way, from, size] of places.get(id) || []) {
		if (way > 1) continue;
		const start = (way ? held : 0) + from;
		if (start + size > b.length || kind === 'hvc1' && zeroRun(b, start, start + size, SECTOR)) return true;
	}
	// Other bytes after a file that has its boxes read as one more box, and mean nothing.
	return !pictures.length && past > b.length && !(seen.has('mdat') && (seen.has('meta') || seen.has('moov')));
}
function zeroRun(b, start, end, least) {
	for (let at = start + least - 1; at < end; at += least) {
		if (b[at]) continue;
		let from = at, to = at + 1;
		while (from > start && !b[from - 1]) from--;
		while (to < end && !b[to]) to++;
		if (to - from >= least) return true;
	}
	return false;
}
