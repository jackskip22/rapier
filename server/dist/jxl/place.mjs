// SPDX-License-Identifier: MIT

export function placeNames() {
	const POSITION = /gps|latitude|longt?itude|altitude|iso6709|geo(?:tag|loc|coord)|^(?:lat|lon|long|lng)$/i;
	const NAMED = /^(?:city|province|provincestate|stateprovince|country|countrycode|countryname|worldregion|landmark|locality|municipality|county|continent|coverage)$/i;
	const LOCATION = /location/i, OTHER_LOCATION = /^(?:subject|focus|af|file|log)|allocation|relocation/i;
	const isPlace = name => {
		const at = name.lastIndexOf(':'), prefix = name.slice(0, Math.max(0, at)), own = name.slice(at + 1);
		if (prefix === 'xmlns') return false;
		return /^(?:geo|georss)$/i.test(prefix) || POSITION.test(own) || NAMED.test(own) || own === 'State' || LOCATION.test(own) && !OTHER_LOCATION.test(own);
	};
	const spots = text => {
		const TAG = /<!--|<!\[CDATA\[|<\?|<(\/?)([^\s<>/="']+)(?=[\s<>/="'])((?:[^"'<>]|"[^"]*"|'[^']*')*)>/g;
		const ENDS = {'<!--': '-->', '<![CDATA[': ']]>', '<?': '?>'}, out = [];
		let open = null;
		for (let found; (found = TAG.exec(text));) {
			const {0: tag, 1: closing, 2: name, 3: rest, index} = found;
			if (!name) {
				const end = ENDS[tag] ? text.indexOf(ENDS[tag], TAG.lastIndex) : -1;
				if (end < 0) ENDS[tag] = ''; else TAG.lastIndex = end + ENDS[tag].length;
				continue;
			}
			const empty = rest.endsWith('/');
			if (open) {
				if (name !== open.name || !closing && empty) continue;
				open.depth += closing ? -1 : 1;
				if (!open.depth) { out.push([open.from, index + tag.length]); open = null; }
			} else if (closing) continue;
			else if (isPlace(name)) {
				if (empty) out.push([index, index + tag.length]); else open = {name, from: index, depth: 1};
			} else {
				const start = index + 1 + name.length;
				for (const pair of rest.matchAll(/([^\s=/"']+)(?:\s*=\s*("[^"]*"|'[^']*'))?/g))
					if (pair[2] && isPlace(pair[1])) out.push([start + pair.index, start + pair.index + pair[0].length]);
			}
		}
		if (open) out.push([open.from, text.length]);
		return out;
	};
	const clean = text => {
		let out = '', from = 0;
		for (const [at, to] of spots(text)) { out += text.slice(from, at) + ' '.repeat(to - at); from = to; }
		return from ? out + text.slice(from) : text;
	};
	return {isPlace, spots, clean};
}
const {isPlace, spots, clean} = placeNames();
export {isPlace};

const latin = bytes => { let out = ''; for (let at = 0; at < bytes.length; at += 32768) out += String.fromCharCode(...bytes.subarray(at, at + 32768)); return out; };
const text = (bytes, at, length) => latin(bytes.subarray(at, at + length));
const big16 = (bytes, at) => bytes[at] << 8 | bytes[at + 1];
const big32 = (bytes, at) => (bytes[at] << 24 | bytes[at + 1] << 16 | bytes[at + 2] << 8 | bytes[at + 3]) >>> 0;

const TYPE_BYTES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];
function reader(bytes, little) {
	const u16 = at => little ? bytes[at] | bytes[at + 1] << 8 : bytes[at] << 8 | bytes[at + 1];
	const u32 = at => (little ? bytes[at] | bytes[at + 1] << 8 | bytes[at + 2] << 16 | bytes[at + 3] << 24 : bytes[at] << 24 | bytes[at + 1] << 16 | bytes[at + 2] << 8 | bytes[at + 3]) >>> 0;
	const entries = at => {
		if (at + 2 > bytes.length) return [];
		const count = u16(at), out = [];
		for (let n = 0; n < count && at + 2 + n * 12 + 12 <= bytes.length; n++) {
			const entry = at + 2 + n * 12, type = u16(entry + 2), length = (TYPE_BYTES[type] || 0) * u32(entry + 4);
			out.push({entry, tag: u16(entry), type, length, value: length > 4 ? u32(entry + 8) : entry + 8});
		}
		return out;
	};
	const next = at => { const to = at + 2 + u16(at) * 12; return to + 4 <= bytes.length ? u32(to) : 0; };
	return {little, u16, u32, entries, next};
}
export function tiff(bytes) {
	const read = bytes.length < 8 || !/^(?:II|MM)$/.test(text(bytes, 0, 2)) ? null : reader(bytes, bytes[0] === 0x49);
	return read?.u16(2) === 42 ? {...read, first: read.u32(4), entries: at => at ? read.entries(at) : []} : null;
}


export function cleanXmp(bytes) {
	const first = bytes.indexOf(0x3C);
	if (first < 0) return false;
	const width = bytes[first + 1] !== 0 ? 1 : bytes[first + 2] !== 0 || bytes[first + 3] !== 0 ? 2 : 4;
	const lead = first % width === width - 1 ? width - 1 : 0, start = (first - lead) % width;
	let packet = bytes;
	if (width > 1) {
		packet = new Uint8Array(Math.floor((bytes.length - start) / width));
		for (let n = 0; n < packet.length; n++) {
			const at = start + n * width;
			let other = 0;
			for (let k = 0; k < width; k++) if (k !== lead) other |= bytes[at + k];
			packet[n] = other ? 0xFF : bytes[at + lead];
		}
	}
	const found = spots(latin(packet));
	for (const [from, to] of found) {
		bytes.fill(width > 1 ? 0 : 0x20, start + from * width, start + to * width);
		if (width > 1) for (let n = from; n < to; n++) bytes[start + n * width + lead] = 0x20;
	}
	return found.length > 0;
}

const IPTC_PLACES = [26, 27, 90, 92, 95, 100, 101];
export function cleanIptc(bytes) {
	const kept = [];
	let at = 0, removed = false;
	while (at + 5 <= bytes.length && bytes[at] === 0x1C) {
		let size = big16(bytes, at + 3), head = 5;
		if (size & 0x8000) {
			const count = size & 0x7FFF;
			if (count > 4 || at + 5 + count > bytes.length) break;
			size = 0;
			for (let n = 0; n < count; n++) size = size * 256 + bytes[at + 5 + n];
			head += count;
		}
		const end = Math.min(bytes.length, at + head + size);
		if (bytes[at + 1] === 2 && IPTC_PLACES.includes(bytes[at + 2])) removed = true; else kept.push(bytes.slice(at, end));
		at = end;
	}
	if (!removed) return false;
	let to = 0;
	for (const part of kept) { bytes.set(part, to); to += part.length; }
	bytes.fill(0, to, at);
	return true;
}

function cleanPhotoshop(bytes) {
	let removed = false;
	for (let at = 0; at + 12 <= bytes.length;) {
		const id = big16(bytes, at + 4), start = at + 6 + (bytes[at + 6] + 2 & ~1) + 4, size = big32(bytes, start - 4), end = start + size;
		if (!/^[\w ]{4}$/.test(text(bytes, at, 4)) || end > bytes.length) break;
		const part = bytes.subarray(start, end);
		if (id === 0x0404 ? cleanIptc(part) : id === 0x0422 ? cleanExif(part) : id === 0x0424 && cleanXmp(part)) removed = true;
		at = end + (size & 1);
	}
	return removed;
}

const within = left => length => (left -= length) >= 0;
const zero = bytes => { const told = bytes.some(value => value > 0x20 && value !== 0x2D && value !== 0xFF); if (told) bytes.fill(0); return told; };
const PANASONIC_PLACES = [0x67, 0x69, 0x6B, 0x6D, 0x6F, 0x80];
function cleanMaker(note, block, origin, little) {
	const fits = within(block.length), maker = text(note, 0, 10), at = maker.startsWith('PENTAX \0') ? 8 : 4;
	const own = /^[QD](?:VC|CI)\0/.test(maker) ? 'casio' : /^(?:AOC\0|PENTAX \0)/.test(maker) ? 'pentax' : '';
	let removed = false;
	const blank = (part, to) => { if (part.some(value => value !== to)) { part.fill(to); removed = true; } };
	const letters = (length, from) => { if (length > 4 && from >= 0 && from + length <= block.length && fits(length) && zero(block.subarray(from, from + length))) removed = true; };
	if (maker.startsWith('Panasonic') || maker.startsWith('LEICA\0\0\0')) {
		for (const {tag, length, value} of reader(note, little).entries(maker.startsWith('L') ? 8 : 12)) if (PANASONIC_PLACES.includes(tag)) letters(length, value - origin);
	} else if (maker.startsWith('Nikon\0\x02')) {
		const inner = note.subarray(10), read = tiff(inner);
		for (const {tag, length, value} of read?.entries(read.first) ?? [])
			if (tag === 0x39 && length > 9 && value + length <= inner.length && fits(length) && zero(inner.subarray(value + 5, value + length))) removed = true;
	} else if (own === 'pentax') {
		const order = text(note, at, 2);
		for (const {entry, tag, length} of reader(note, /II|MM/.test(order) ? order === 'II' : little).entries(at + 2)) {
			if ((tag === 0x23 || tag === 0x24) && length === 2) blank(note.subarray(entry + 8, entry + 10), 0xFF);
			if (tag === 0x6B && length === 4) blank(note.subarray(entry + 10, entry + 12), 0xFF);
		}
	} else if (own === 'casio') {
		for (const {tag, length, value} of reader(note, !note[7]).entries(6)) if (tag === 0x3006) letters(length, value - origin);
	} else {
		const end = note.length - 4, moved = end > 8 && /^(?:II\*\0|MM\0\*)$/.test(text(note, end - 4, 4)) ? reader(note, little).u32(end) : -1;
		for (const {tag, length, value} of reader(note, little).entries(0)) if (tag === 0x35 && length === 16)
			for (const [part, from] of [[block, value - origin], [note, value - moved]])
				if (from >= 0 && from + 16 <= part.length && reader(part, little).u32(from) === 16) { blank(part.subarray(from + 8, from + 12), 0); break; }
	}
	return removed;
}
function cleanAdobe(bytes) {
	let removed = false;
	if (text(bytes, 0, 6) === 'Adobe\0') for (let at = 6; at + 8 <= bytes.length;) {
		const size = big32(bytes, at + 4), end = at + 8 + size;
		if (end > bytes.length) break;
		if (text(bytes, at, 4) === 'MakN' && size > 6 && cleanMaker(bytes.subarray(at + 14, end), bytes.subarray(at + 14, end), big32(bytes, at + 10), bytes[at + 8] === 0x49)) removed = true;
		at = end + (size & 1);
	}
	return removed;
}

export const cleanTag = (tag, value, block, origin, little) => tag === 0x02BC ? cleanXmp(value) : tag === 0x83BB ? cleanIptc(value)
	: tag === 0x8649 ? cleanPhotoshop(value) : tag === 0x927C ? cleanMaker(value, block, origin, little) : tag === 0xC634 && cleanAdobe(value);
const PLACE_TAGS = [0x02BC, 0x83BB, 0x8649, 0x927C, 0xC634];
export const MAP_TAGS = [0x830E, 0x8480, 0x8482, 0x85D8, 0x87AF, 0x87B0, 0x87B1];

function cleanExif(bytes) {
	const read = tiff(bytes), seen = new Set(), fits = within(bytes.length), listed = within(2 * bytes.length), queue = [];
	let removed = false;
	const emptied = at => {
		const entries = read.entries(at);
		if (!entries.length) return;
		for (const {entry, length, value} of entries) {
			if (length > 4 && value + length <= bytes.length && fits(length)) bytes.fill(0, value, value + length);
			bytes.fill(0, entry, entry + 12);
		}
		bytes.fill(0, at, at + 2);
		const next = at + 2 + entries.length * 12;
		if (next + 4 <= bytes.length) bytes.fill(0, next, next + 4);
		removed = true;
	};
	const once = (value, length) => !seen.has(value) && !!seen.add(value) && fits(length);
	if (read) queue.push(read.first);
	for (const at of queue) {
		if (!at || seen.has(at) || at + 2 > bytes.length || !listed(2 + 12 * Math.min(read.u16(at), (bytes.length - at) / 12))) continue;
		seen.add(at);
		const next = read.next(at);
		for (const {tag, length, value} of read.entries(at)) {
			if (value + 4 > bytes.length) continue;
			if (tag === 0x8825) emptied(read.u32(value));
			else if (tag === 0x8769 || tag === 0x014A) { if (length <= 4 || once(value, length)) for (let n = 0; n < Math.max(4, length) && value + n + 4 <= bytes.length; n += 4) queue.push(read.u32(value + n)); }
			else if (value + length > bytes.length) continue;
			else if (MAP_TAGS.includes(tag)) { if (once(value, length) && zero(bytes.subarray(value, value + length))) removed = true; }
			else if (PLACE_TAGS.includes(tag) && once(value, length) && cleanTag(tag, bytes.subarray(value, value + length), bytes, 0, read.little)) removed = true;
		}
		queue.push(next);
	}
	return removed;
}

function* boxes(bytes, at = 0, end = bytes.length) {
	while (at + 8 <= end) {
		let size = big32(bytes, at), head = 8;
		if (size === 1 && at + 16 <= end) { size = big32(bytes, at + 8) * 2 ** 32 + big32(bytes, at + 12); head = 16; }
		else if (size === 0) size = end - at;
		if (size < head || at + size > end) return;
		yield {type: text(bytes, at + 4, 4), at, from: at + head, to: at + size};
		at += size;
	}
}
const TELLS = /gps(?:lat|lon|pos|alt|coord|info)|latitude|longt?itude|iso6709|\xA9xyz|geo:la|"lat"/i;
const tells = bytes => { const words = latin(bytes); return TELLS.test(words) || TELLS.test(words.replaceAll('\0', '')); };
function cleanUnknown(bytes) {
	const removed = cleanXmp(bytes) || cleanExif(bytes);
	return {removed, clean: !tells(bytes)};
}

export function cleanFilm(bytes, from = 0, to = bytes.length, depth = 0) {
	let removed = false, names = [];
	if (depth > 16) return false;
	const free = box => { bytes.set([0x66, 0x72, 0x65, 0x65], box.at + 4); bytes.fill(0, box.from, box.to); removed = true; };
	for (const box of boxes(bytes, from, to)) {
		const {type} = box, body = bytes.subarray(box.from, box.to);
		if (/^(?:\xA9xyz|loci|gps |GPS )$/.test(type)) free(box);
		else if (type === 'XMP_') { if (cleanXmp(body)) removed = true; }
		else if (type === 'uuid') { const {removed: some, clean} = cleanUnknown(body.subarray(16)); if (!clean) free(box); else if (some) removed = true; }
		else if (type === 'keys') names = [...boxes(bytes, box.from + 8, box.to)].map(({from: at, to: end}) => text(bytes, at, end - at));
		else if (type === 'ilst') for (const item of boxes(bytes, box.from, box.to)) {
			if (item.type === '\xA9xyz' || isPlace(names[big32(bytes, item.at + 4) - 1] ?? '')) free(item);
		}
		else if (type === 'meta') { if (cleanFilm(bytes, box.from + (text(bytes, box.from + 4, 4) === 'hdlr' ? 0 : 4), box.to, depth + 1)) removed = true; }
		else if (/^(?:moov|udta|trak|mdia)$/.test(type) && cleanFilm(bytes, box.from, box.to, depth + 1)) removed = true;
	}
	return removed;
}

const MCC = 0x0AA1;
function cleanSamsung(bytes) {
	const little = at => (bytes[at] | bytes[at + 1] << 8 | bytes[at + 2] << 16 | bytes[at + 3] << 24) >>> 0;
	let removed = false;
	for (let at = bytes.indexOf(0x53); at >= 0; at = bytes.indexOf(0x53, at + 1)) {
		if (bytes[at + 1] !== 0x45 || bytes[at + 2] !== 0x46 || bytes[at + 3] !== 0x48) continue;
		const close = at + 12 + 12 * little(at + 8);
		if (close + 8 > bytes.length || little(close) !== close - at || text(bytes, close + 4, 4) !== 'SEFT') continue;
		const fits = within(at);
		for (let row = at + 12; row < close && fits(little(row + 8)); row += 12) {
			const start = at - little(row + 4), end = start + little(row + 8), value = start + 8 + little(start + 4);
			if ((bytes[row + 2] | bytes[row + 3] << 8) === MCC && start >= 0 && value < end && end <= at && zero(bytes.subarray(value, end))) removed = true;
		}
		at = close + 7;
	}
	return removed;
}

const EXIF = 'Exif\0\0', XMP = 'http://ns.adobe.com/xap/1.0/\0', MORE_XMP = 'http://ns.adobe.com/xmp/extension/\0';
const PHOTOSHOP = 'Photoshop 3.0\0';
function segments(bytes) {
	const out = [];
	let around = [];
	for (let at = bytes.indexOf(0xFF); at >= 0 && at + 10 <= bytes.length; at = bytes.indexOf(0xFF, at + 1)) {
		const marker = bytes[at + 1];
		if (marker !== 0xE1 && marker !== 0xEB && marker !== 0xED) continue;
		const start = at + 4, end = at + 2 + big16(bytes, at + 2), is = head => { let n = 0; while (n < head.length && bytes[start + n] === head.charCodeAt(n)) n++; return n === head.length; };
		if (end > bytes.length || end < at + 10) continue;
		const [kind, head] = marker === 0xED ? is(PHOTOSHOP) ? ['photoshop', PHOTOSHOP.length] : []
			: marker === 0xEB ? is('JP') ? ['jumbf', 8] : []
			: is(EXIF) ? ['exif', EXIF.length] : is(XMP) ? ['xmp', XMP.length] : is(MORE_XMP) ? ['more', MORE_XMP.length + 40] : [];
		if (!kind || start + head > end) continue;
		around = around.filter(to => to > at);
		if (around.length < 3 && around.push(end)) out.push({kind, at, start: start + head, end});
	}
	return out;
}
function together(bytes, parts, cleaner) {
	if (parts.length === 1) return cleaner(bytes.subarray(parts[0].start, parts[0].end));
	const whole = new Uint8Array(parts.reduce((sum, part) => sum + part.end - part.start, 0));
	let at = 0;
	for (const {start, end} of parts) { whole.set(bytes.subarray(start, end), at); at += end - start; }
	if (!cleaner(whole)) return false;
	at = 0;
	for (const {start, end} of parts) { bytes.set(whole.subarray(at, at + end - start), start); at += end - start; }
	return true;
}
function cleanJpeg(bytes) {
	const more = new Map(), runs = [];
	let removed = false, last = null;
	for (const part of segments(bytes)) {
		if (part.kind === 'exif') { if (cleanExif(bytes.subarray(part.start, part.end))) removed = true; }
		else if (part.kind === 'xmp') { if (cleanXmp(bytes.subarray(part.start, part.end))) removed = true; }
		else if (part.kind === 'more') {
			const id = text(bytes, part.start - 40, 32), offset = big32(bytes, part.start - 4);
			if (!more.has(id)) more.set(id, []);
			more.get(id).push({...part, offset});
		} else if (last?.kind === part.kind && last.parts.at(-1).end === part.at) last.parts.push(part);
		else runs.push(last = {kind: part.kind, parts: [part]});
	}
	for (const parts of more.values()) if (together(bytes, parts.sort((a, b) => a.offset - b.offset), cleanXmp)) removed = true;
	for (const {kind, parts} of runs)
		if (together(bytes, parts, kind === 'photoshop' ? cleanPhotoshop : whole => tells(whole) && !!whole.fill(0))) removed = true;
	for (let at = bytes.indexOf(0x66); at >= 0; at = bytes.indexOf(0x66, at + 1)) {
		if (at < 4 || text(bytes, at, 4) !== 'ftyp' || big32(bytes, at - 4) < 8 || big32(bytes, at - 4) > 256) continue;
		let end = at + 1;
		for (const box of boxes(bytes, at - 4)) end = box.to;
		if (cleanFilm(bytes, at - 4, end)) removed = true;
		at = Math.max(at, end - 1);
	}
	return cleanSamsung(bytes) || removed;
}

const cleaned = (bytes, cleaner) => { const out = new Uint8Array(bytes), removed = cleaner(out); return {bytes: removed ? out : bytes, removed}; };
export const jpegWithoutPlace = bytes => cleaned(bytes, cleanJpeg);
export const cleanBlock = bytes => { const own = cleanExif(bytes); return cleanJpeg(bytes) || own; };
export const exifWithoutPlace = bytes => { const {bytes: exif, removed} = cleaned(bytes, cleanBlock); return {exif, removed}; };
export function xmpWithoutPlace(xmp) {
	if (typeof xmp === 'string') { const out = clean(xmp); return {xmp: out, removed: out !== xmp}; }
	const {bytes, removed} = cleaned(xmp, cleanXmp);
	return {xmp: bytes, removed};
}
const CARRIED = [0x41, 0x59, 0xD6, 0x83, 0xEF, 0xFB, 0x49, 0x73, 0x8F, 0x6D, 0x8D, 0xDF, 0x8A, 0x63, 0x7D, 0xDC, 1];
function cleanCarried(body) {
	const parts = [], packed = new Set();
	for (let at = CARRIED.length; at < body.length;) {
		const from = at, words = [];
		for (let n = 0; n < 2; n++) { const size = big16(body, at); words.push(text(body, at + 2, size)); at += 2 + size; }
		const form = body[at + 8], stored = big32(body, at + 9) * 2 ** 32 + big32(body, at + 13);
		at += form ? 25 : 17;
		if (!(at + stored <= body.length)) return null;
		if (form || !/^(?:APP\d+|COM|end)$/.test(words[0])) packed.add(words[0]);
		parts.push({name: words[0], from, start: at, end: at += stored});
	}
	const left = parts.filter(({name}) => !packed.has(name)), removed = together(body, left, cleanJpeg);
	const kept = left.filter(({start, end}) => !tells(body.subarray(start, end)));
	return {removed: removed || kept.length < parts.length, body: kept.length ? joined([body.subarray(0, CARRIED.length), ...kept.map(({from, end}) => body.subarray(from, end))]) : null};
}
export const joined = parts => { const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0)); let at = 0; for (const part of parts) { out.set(part, at); at += part.length; } return out; };
export function jxlWithoutPlace(bytes) {
	if (big32(bytes, 0) !== 12 || text(bytes, 4, 4) !== 'JXL ') return {bytes, removed: false};
	const out = new Uint8Array(bytes), kept = [];
	let removed = false, end = 0, whole = false;
	for (const {type, at, from, to} of boxes(out)) {
		const body = out.subarray(from, to);
		let stays = true;
		if (type === 'Exif') { const exif = body.subarray(4 + big32(body, 0)); if (!tiff(exif)) stays = false; else if (cleanBlock(exif)) removed = true; }
		else if (type === 'xml ') { if (cleanXmp(body)) removed = true; }
		else if (type === 'uuid' && CARRIED.slice(0, 16).every((byte, n) => body[n] === byte)) {
			const made = body[16] === CARRIED[16] ? cleanCarried(body) : null, size = made?.body && made.body.length + 8;
			if (size && made.removed) kept.push(Uint8Array.of(size >>> 24, size >>> 16, size >>> 8, size, 0x75, 0x75, 0x69, 0x64), made.body);
			stays = !!made && !made.removed;
		}
		else if (type === 'uuid') { const {removed: some, clean} = cleanUnknown(body.subarray(16)); stays = clean; if (some) removed = true; }
		else if (type === 'brob') stays = text(body, 0, 4) === 'jhgm';
		else if (type === 'jbrd') stays = false;
		else if (type === 'jxlc' || type === 'jxlp') whole ||= type === 'jxlc' || body[0] > 127;
		else if (tells(body)) stays = false;
		else if (cleanFilm(out, at, to)) removed = true;
		if (stays) kept.push(out.subarray(at, to)); else removed = true;
		end = to;
	}
	if (end !== out.length) { if (!whole) return {bytes, removed: false, unread: true}; removed = true; }
	return removed ? {bytes: joined(kept), removed} : {bytes, removed};
}
