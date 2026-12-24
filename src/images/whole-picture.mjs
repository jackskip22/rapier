// SPDX-License-Identifier: AGPL-3.0-only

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

export function canBeClear(b) {
	if (b[0] === 0xFF && b[1] === 0xD8) return false;
	if (u32(b, 0) === 0x89504E47) {
		if (b[25] === 4 || b[25] === 6) return true;
		for (let at = 8; at + 8 <= b.length && name(b, at + 4) !== 'IDAT'; at += 12 + u32(b, at)) if (name(b, at + 4) === 'tRNS') return true;
		return false;
	}
	if (name(b, 0) === 'RIFF' && name(b, 8) === 'WEBP') return name(b, 12) === 'VP8X' ? !!(b[20] & 16) : name(b, 12) === 'VP8L' && !!(b[24] & 16);
	return name(b, 4) !== 'ftyp' || /auxid:1|auxiliary:alpha|auxv/.test(new TextDecoder('latin1').decode(b.subarray(0, 262144)));
}

const SPARE = 8, SECTOR = 512, RUN = 256;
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
		if (b[at] !== 0xFF) { at++; continue; }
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
			if (mark > 0xC2 || parts.length || !(high = u16(b, body + 1)) || !(wide = u16(b, body + 3))) return false;
			progressive = mark === 0xC2;
			for (let i = 0; i < b[body + 5]; i++) { const p = body + 6 + i * 3; parts.push({id: b[p], h: b[p + 1] >> 4, v: b[p + 1] & 15, seen: null, drawn: false}); }
			for (const part of parts) { if (!part.h || !part.v) return false; widest = Math.max(widest, part.h); highest = Math.max(highest, part.v); }
			for (const part of parts) {
				part.across = Math.ceil(wide / 8 / widest) * part.h; part.down = Math.ceil(high / 8 / highest) * part.v;
				part.ownAcross = Math.ceil(Math.ceil(wide * part.h / widest) / 8); part.ownDown = Math.ceil(Math.ceil(high * part.v / highest) / 8);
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
	function scan(at, own, {from, to, first}) {
		if (!own.length || own.some(({dc, ac}) => (!progressive || !from && first) && !dc || (!progressive || from) && !ac)) return null;
		if (progressive && from && own.length > 1) return null;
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
		const columns = alone ? one.ownAcross : Math.ceil(wide / 8 / widest), rows = alone ? one.ownDown : Math.ceil(high / 8 / highest), total = columns * rows;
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
		if (first && own.some(({ac}) => ac && (!progressive || from) && (ac[0] & 15 || (ac[0] & 255) === 0xF0)))
			if (zeroRun(b, at, codeEnd(at), RUN)) return -1;
		if (!progressive) return sequential(b, at, alone ? own : own.flatMap(row => Array(row.part.h * row.part.v).fill(row)), total, interval);
		if (from) one.seen ||= new Uint32Array(one.across * one.down * 2);
		const spare = () => {
			at = codeLeft(b, at - Math.max(0, count - short >> 3)); held = count = 0;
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
				if (alone) block(one, own[0].dc, own[0].ac, (y * one.across + x) * 2);
				else for (const {part, dc, ac} of own) for (let i = part.h * part.v; i > 0; i--) block(part, dc, ac, 0);
				if (short > count) return -1;
			}
		} catch (stop) { if (stop !== 0) throw stop; return -1; }
		return spare() ? -1 : at;
	}
}

function sequential(b, at, blocks, total, interval) {
	const dcs = blocks.map(row => row.dc), acs = blocks.map(row => row.ac), each = blocks.length, end = b.length;
	let held = 0, count = 0, short = 0, due = interval || total;
	for (let done = 0; done < total; done++) {
		if (done === due) {
			if (short > count || (at = codeLeft(b, at - Math.max(0, count - short >> 3))) < 0) return -1;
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
	return codeLeft(b, at - Math.max(0, count - short >> 3));
}
function codeLeft(b, at) {
	let code = 0, zeros = 0;
	while (at < b.length && !(b[at] === 0xFF && b[at + 1] !== 0)) { if (b[at] === 0) zeros++; else if (b[at] !== 0xFF) code++; at += b[at] === 0xFF ? 2 : 1; }
	return code > SPARE && b[at + 1] !== 0xD9 || zeros >= SECTOR ? -1 : Math.min(at, b.length);
}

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

function webpBroken(b) {
	const end = 8 + u32le(b, 4);
	const chunks = (at, end) => {
		while (at + 8 <= end) {
			const body = at + 8, next = body + u32le(b, at + 4), kind = name(b, at);
			if (next > end || kind === 'VP8L' && !(vp8lLeft(b.subarray(body, next)) < 8) || kind === 'ANMF' && chunks(body + 16, next)) return true;
			at = next + (next & 1);
		}
		return false;
	};
	return end > b.length || chunks(12, end);
}
function vp8lLeft(b) {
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
		let done = 0, x = 0, y = 0;
		const put = v => {
			pixels[done++] = v;
			if (cache.length) cache[Math.imul(v, 0x1e35a7bd) >>> (32 - cacheBits)] = v;
		};
		while (done < total) {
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
		if (bits(8) !== 0x2f) return NaN;
		let width = bits(14) + 1;
		const height = bits(14) + 1, seen = new Set();
		bits(1);
		if (bits(3)) return NaN;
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
		return b.length - Math.ceil(at / 8);
	} catch {
		return NaN;
	}
}

const LENGTH_ORDER = [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
const NEAR = [
	0, 1, 1, 0, 1, 1, -1, 1, 0, 2, 2, 0, 1, 2, -1, 2, 2, 1, -2, 1, 2, 2, -2, 2, 0, 3, 3, 0, 1, 3, -1, 3, 3, 1, -3, 1, 2, 3, -2, 3,
	3, 2, -3, 2, 0, 4, 4, 0, 1, 4, -1, 4, 4, 1, -4, 1, 3, 3, -3, 3, 2, 4, -2, 4, 4, 2, -4, 2, 0, 5, 3, 4, -3, 4, 4, 3, -4, 3, 5, 0,
	1, 5, -1, 5, 5, 1, -5, 1, 2, 5, -2, 5, 5, 2, -5, 2, 4, 4, -4, 4, 3, 5, -3, 5, 5, 3, -5, 3, 0, 6, 6, 0, 1, 6, -1, 6, 6, 1, -6, 1,
	2, 6, -2, 6, 6, 2, -6, 2, 4, 5, -4, 5, 5, 4, -5, 4, 3, 6, -3, 6, 6, 3, -6, 3, 0, 7, 7, 0, 1, 7, -1, 7, 5, 5, -5, 5, 7, 1, -7, 1,
	4, 6, -4, 6, 6, 4, -6, 4, 2, 7, -2, 7, 7, 2, -7, 2, 3, 7, -3, 7, 7, 3, -7, 3, 5, 6, -5, 6, 6, 5, -6, 5, 8, 0, 4, 7, -4, 7, 7, 4,
	-7, 4, 8, 1, 8, 2, 6, 6, -6, 6, 8, 3, 5, 7, -5, 7, 7, 5, -7, 5, 8, 4, 6, 7, -6, 7, 7, 6, -7, 6, 8, 5, 7, 7, -7, 7, 8, 6, 8, 7,
];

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
