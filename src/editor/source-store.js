globalThis.RapierSourceStore = (() => {

const MAX_BYTES = 64 * 1024 * 1024;
const sourceEncoder = typeof TextEncoder === 'function' ? new TextEncoder() : null;
const utf8Length = text => {
	if (typeof text === 'string' && !/[^\x00-\x7f]/.test(text)) return text.length;
	if (sourceEncoder) return sourceEncoder.encode(text).length;
	const str = String(text == null ? '' : text);
	return scanSpan(str, 0, str.length, scanState(), true).bytes;
};
const PIECE_CHARS = 65536;
const MERGE_CHARS = 4096;
const WORD_CHAR = /[\p{L}\p{N}]/u;
const WORD_SEGMENT_SCRIPT = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}\p{sc=Ethiopic}\p{sc=Tibetan}]/u;
const ASCII_CHAR_CLASS = (() => {
	const table = new Uint8Array(128);
	for (let code = 0; code < 128; code++) {
		if (code === 9 || code === 10 || code === 11 || code === 12 || code === 13 || code === 32) table[code] = 1;
		else if ((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)) table[code] = 2;
	}
	return table;
})();
let fullCharClass = null;
function charClass(code) {
	if (code < 128) return ASCII_CHAR_CLASS[code];
	if (!fullCharClass) {
		const table = new Uint8Array(65536);
		table.set(ASCII_CHAR_CLASS);
		for (let c = 128; c < 65536; c++) {
			if (c >= 0xd800 && c <= 0xdfff) { table[c] = 4; continue; }
			const ch = String.fromCharCode(c);
			if (c === 0x1361 || /\s/.test(ch)) table[c] = 1;
			else if (WORD_CHAR.test(ch)) table[c] = WORD_SEGMENT_SCRIPT.test(ch) ? 3 : 2;
		}
		fullCharClass = table;
	}
	return fullCharClass[code];
}
const MARKDOWN_SYNTAX_HINT = /[<$&[`~:\d]/;
const MARKDOWN_ORDERED_HINT = /\d[.)]/;
const MARKDOWN_ORDERED_RE = /^[\t >]*\d+[.)](?!\S)/gm;
const MARKDOWN_SHORTCODE_HINT = /:[A-Za-z+-]/;
const MARKDOWN_REF_DEF_RE = /^[ \t]{0,3}(?:>[ \t]*)*\[(?!\^)(?:\\.|[^\]\\\r\n])+\]:[ \t]*(?:<[^>\r\n]*>|[^\s<>]+|\r?\n[ \t]+(?:<[^>\r\n]*>|[^\s<>]+))(?:(?:[ \t]+|\r?\n[ \t]*)(?:"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|\((?:\\.|[^()])*\)))?[ \t]*$/gm;
const MARKDOWN_STRIP_RE = /<!--[\s\S]*?-->|<\/?[a-z][\w-]*(?=[\s/>])[^>]*>|&#?\w+;|!\[[^\]]*\](?:\((?:[^()\r\n]|\([^()\r\n]*\))*\)|\[[^\]\r\n]*\])|\[\^[^\]\s]+\]:?|^[\t >]*(?:[-*+] \[[ x]\](?!\S)|```.*|~~~.*)/gim;
const MARKDOWN_LINK_RE = /\[((?:[^\[\]]|\[[^\[\]]*\])*)\]\((?:[ \t]*\r?\n)?[ \t]*(?:<[^>\r\n]*>|[^\s()<][^\s()]*(?:\([^\s()]*\)[^\s()]*)*)?(?:(?:[ \t]*\r?\n)?[ \t]+(?:"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|\((?:\\.|[^()])*\)))?(?:[ \t]*\r?\n)?[ \t]*\)/g;
const MARKDOWN_REF_LINK_RE = /\[((?:[^\[\]]|\[[^\[\]]*\])*)\]\[[^\]\r\n]*\]/g;
const MARKDOWN_SHORTCODE_RE = /(?<![A-Za-z0-9_:/`]):(?:[a-z][a-z0-9_+-]*|[+-]1):(?![A-Za-z0-9_:/`])/gi;
let wordSegmenter = null;
function stripMathSpans(text) {
	let out = '', last = 0, i = 0, noBlockClose = false;
	const len = text.length;
	while (i < len) {
		if (text.charCodeAt(i) !== 36) { i++; continue; }
		let slashes = 0;
		for (let k = i - 1; k >= 0 && text.charCodeAt(k) === 92; k--) slashes++;
		if (slashes & 1) { i++; continue; }
		let run = 1;
		while (i + run < len && text.charCodeAt(i + run) === 36) run++;
		if (run > 2) { i += run; continue; }
		if (run === 2) {
			if (noBlockClose) { i += 2; continue; }
			let close = -1;
			for (let j = i + 2; j + 1 < len; j++) {
				if (text.charCodeAt(j) !== 36 || text.charCodeAt(j + 1) !== 36) continue;
				let bs = 0;
				for (let k = j - 1; k >= i + 2 && text.charCodeAt(k) === 92; k--) bs++;
				if (bs & 1) continue;
				let crun = 2;
				while (j + crun < len && text.charCodeAt(j + crun) === 36) crun++;
				if (crun === 2) { close = j; break; }
				j += crun - 1;
			}
			if (close > i + 2) {
				out += text.slice(last, i) + ' ';
				i = close + 2;
				last = i;
				continue;
			}
			if (close < 0) noBlockClose = true;
			i += 2;
			continue;
		}
		if (i + 1 >= len || charClass(text.charCodeAt(i + 1)) === 1) { i++; continue; }
		let close = -1;
		for (let j = i + 1; j < len; j++) {
			const c = text.charCodeAt(j);
			if (c === 10 || c === 13) break;
			if (c !== 36) continue;
			let bs = 0;
			for (let k = j - 1; k > i && text.charCodeAt(k) === 92; k--) bs++;
			if (bs & 1) continue;
			if (j + 1 < len && text.charCodeAt(j + 1) === 36) {
				while (j + 1 < len && text.charCodeAt(j + 1) === 36) j++;
				continue;
			}
			if (charClass(text.charCodeAt(j - 1)) === 1) continue;
			const next = j + 1 < len ? text.charCodeAt(j + 1) : 0;
			if (next >= 48 && next <= 57) continue;
			close = j;
			break;
		}
		if (close > i + 1) {
			out += text.slice(last, i) + ' ';
			i = close + 1;
			last = i;
			continue;
		}
		i++;
	}
	return last === 0 ? text : out + text.slice(last);
}
function countPlainSpan(text, from, to) {
	let words = 0, i = from;
	while (i < to) {
		while (i < to && charClass(text.charCodeAt(i)) === 1) i++;
		if (i >= to) break;
		const start = i;
		let mask = 0;
		while (i < to) {
			const kind = charClass(text.charCodeAt(i));
			if (kind === 1) break;
			mask |= 1 << kind;
			i++;
		}
		if ((mask & 24) === 0) {
			if (mask & 4) words++;
			continue;
		}
		const run = text.slice(start, i);
		if ((mask & 12) === 0 && !WORD_CHAR.test(run)) continue;
		if ((mask & 8) !== 0 || WORD_SEGMENT_SCRIPT.test(run)) {
			const seg = wordSegmenter || (wordSegmenter = new Intl.Segmenter(undefined, { granularity: 'word' }));
			let n = 0;
			for (const part of seg.segment(run)) if (part.isWordLike) n++;
			words += n > 0 ? n : 1;
		} else {
			words++;
		}
	}
	return words;
}
function measurePieceWords(text, from, to) {
	let first = -1;
	for (let i = from; i < to; i++) {
		if (charClass(text.charCodeAt(i)) === 1) { first = i; break; }
	}
	if (first < 0) return { whole: text.slice(from, to), head: '', tail: '', midWords: 0 };
	let last = to - 1;
	while (last > first && charClass(text.charCodeAt(last)) !== 1) last--;
	return {
		whole: null,
		head: first > from ? text.slice(from, first) : '',
		tail: last + 1 < to ? text.slice(last + 1, to) : '',
		midWords: last > first + 1 ? countPlainSpan(text, first + 1, last) : 0,
	};
}
function countWords(value, markdown = true) {
	let text = typeof value === 'string' ? value : String(value == null ? '' : value);
	if (!text.length) return 0;
	if (markdown && MARKDOWN_SYNTAX_HINT.test(text)) {
		if (text.indexOf('$') >= 0) text = stripMathSpans(text);
		const hasBracket = text.indexOf('[') >= 0;
		if (hasBracket && text.indexOf(']:') >= 0) text = text.replace(MARKDOWN_REF_DEF_RE, ' ');
		if (text.indexOf('<') >= 0 || text.indexOf('&') >= 0 || text.indexOf('```') >= 0 || text.indexOf('~~~') >= 0 ||
				(hasBracket && (text.indexOf('![') >= 0 || text.indexOf('[^') >= 0 || text.indexOf(' [') >= 0))) {
			text = text.replace(MARKDOWN_STRIP_RE, '');
		}
		if (MARKDOWN_ORDERED_HINT.test(text)) text = text.replace(MARKDOWN_ORDERED_RE, '');
		if (hasBracket) {
			if (text.indexOf('](') >= 0) text = text.replace(MARKDOWN_LINK_RE, '$1');
			if (text.indexOf('][') >= 0) text = text.replace(MARKDOWN_REF_LINK_RE, '$1');
		}
		if (text.indexOf(':') >= 0 && MARKDOWN_SHORTCODE_HINT.test(text)) text = text.replace(MARKDOWN_SHORTCODE_RE, ' ');
	}
	return countPlainSpan(text, 0, text.length);
}

const CONTENT_STEP = 256, CONTENT_BASE_A = 65537, CONTENT_BASE_B = 65539;
const CONTENT_PRIME_A = 2147483647, CONTENT_PRIME_B = 2147483629;
const contentKey = (length, a, b) => length + ':' + (a >>> 0).toString(36) + ':' + (b >>> 0).toString(36);
function contentProduct(a, b, prime) {
	return ((a * (b >>> 16) % prime) * 65536 + a * (b & 65535)) % prime;
}
function contentStepA(value, code) {
	const full = value * CONTENT_BASE_A + code;
	const folded = (full & 0x7fffffff) + (full / 2147483648 | 0);
	return folded >= CONTENT_PRIME_A ? folded - CONTENT_PRIME_A : folded;
}
function contentStepB(value, code) {
	const full = value * CONTENT_BASE_B + code;
	const folded = (full & 0x7fffffff) + (full / 2147483648 | 0) * 19;
	return folded >= CONTENT_PRIME_B ? folded - CONTENT_PRIME_B : folded;
}
function contentIdOf(value) {
	const text = String(value == null ? '' : value);
	let a = 0, b = 0;
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i) + 1;
		a = contentStepA(a, code);
		b = contentStepB(b, code);
	}
	return contentKey(text.length, a, b);
}
function contentPower(base, length, prime) {
	let result = 1;
	for (; length; length >>>= 1, base = contentProduct(base, base, prime)) if (length & 1) result = contentProduct(result, base, prime);
	return result;
}
function contentIndex(text) {
	const checkpoints = new Uint32Array((Math.floor(text.length / CONTENT_STEP) + 1) * 2);
	let a = 0, b = 0;
	for (let start = 0; start < text.length; start += CONTENT_STEP) {
		const end = Math.min(text.length, start + CONTENT_STEP);
		let i = start;
		for (; i + 3 < end; i += 4) {
			const c0 = text.charCodeAt(i) + 1, c1 = text.charCodeAt(i + 1) + 1,
				c2 = text.charCodeAt(i + 2) + 1, c3 = text.charCodeAt(i + 3) + 1;
			const fullA = a * 786449 + c0 * 327687 + c1 * 131075 + c2 * 65537 + c3;
			const foldedA = (fullA & 0x7fffffff) + (fullA / 2147483648 | 0);
			a = foldedA >= CONTENT_PRIME_A ? foldedA - CONTENT_PRIME_A : foldedA;
			const fullB0 = b * 393263 + c0 * 65539 + c1;
			const foldedB0 = (fullB0 & 0x7fffffff) + (fullB0 / 2147483648 | 0) * 19;
			b = foldedB0 >= CONTENT_PRIME_B ? foldedB0 - CONTENT_PRIME_B : foldedB0;
			const fullB1 = b * 393263 + c2 * 65539 + c3;
			const foldedB1 = (fullB1 & 0x7fffffff) + (fullB1 / 2147483648 | 0) * 19;
			b = foldedB1 >= CONTENT_PRIME_B ? foldedB1 - CONTENT_PRIME_B : foldedB1;
		}
		for (; i < end; i++) {
			const code = text.charCodeAt(i) + 1;
			a = contentStepA(a, code); b = contentStepB(b, code);
		}
		if (end % CONTENT_STEP === 0) {
			const slot = end / CONTENT_STEP * 2;
			checkpoints[slot] = a; checkpoints[slot + 1] = b;
		}
	}
	return {text, checkpoints, a, b};
}
function contentRange(index, start, end) {
	const prefix = at => {
		if (at === index.text.length) return [index.a, index.b];
		const slot = Math.floor(at / CONTENT_STEP);
		let a = index.checkpoints[slot * 2], b = index.checkpoints[slot * 2 + 1];
		for (let i = slot * CONTENT_STEP; i < at; i++) {
			const code = index.text.charCodeAt(i) + 1;
			a = contentStepA(a, code);
			b = contentStepB(b, code);
		}
		return [a, b];
	};
	const [a, b] = prefix(start), [c, d] = prefix(end);
	const powerA = contentPower(CONTENT_BASE_A, end - start, CONTENT_PRIME_A);
	const powerB = contentPower(CONTENT_BASE_B, end - start, CONTENT_PRIME_B);
	return {contentA: (c - contentProduct(a, powerA, CONTENT_PRIME_A) + CONTENT_PRIME_A) % CONTENT_PRIME_A,
		contentB: (d - contentProduct(b, powerB, CONTENT_PRIME_B) + CONTENT_PRIME_B) % CONTENT_PRIME_B, powerA, powerB};
}

const SPACE = new Uint8Array(65536);
for (const code of [9, 10, 11, 12, 13, 32, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009,
	0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff]) SPACE[code] = 1;

function fnv1a32(str) {
	let h = 0x811c9dc5;
	for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
	return (h >>> 0).toString(36);
}

const scanState = () => ({fnv: 0x811c9dc5, a: 1, b: 0, bytes: 0});
function scanSpan(text, start, end, state, countBytes = false) {
	let {fnv, a, b, bytes} = state;
	for (let at = start; at < end;) {
		const stop = Math.min(end, at + 4096);
		for (; at < stop; at++) {
			const code = text.charCodeAt(at);
			fnv = Math.imul(fnv ^ code, 16777619); a += code; b += a;
			if (countBytes) bytes += code < 0x80 ? 1 : code < 0x800 ? 2
				: (code & 0xfc00) === 0xdc00 && at > 0 && (text.charCodeAt(at - 1) & 0xfc00) === 0xd800 ? 1 : 3;
		}
		a %= 65521; b %= 65521;
	}
	state.fnv = fnv; state.a = a; state.b = b; state.bytes = bytes;
	return state;
}
const finishIntegrity = (chars, state) => ({chars, fnv: (state.fnv >>> 0).toString(36), adler: (((state.b << 16) | state.a) >>> 0).toString(36)});

function textIntegrity(value) {
	const text = String(value == null ? '' : value);
	return finishIntegrity(text.length, scanSpan(text, 0, text.length, scanState()));
}

function rowHash(value) {
	const fact = textIntegrity(value);
	return fact.chars + ':' + fact.fnv + ':' + fact.adler;
}

function rootAfter(root, row) {
	return rowHash(String(root || '') + ':' + row.pos + ':' +
		rowHash(row.removed) + ':' + rowHash(row.inserted));
}

function spliceBytes(at, oldText, newText, length, readSlice, bytesNow) {
	if (!Number.isSafeInteger(at) || at < 0 || at + oldText.length > length ||
			readSlice(at, at + oldText.length) !== oldText) {
		throw Object.assign(new Error('Canonical splice no longer matches the document.'), {
			code: 'target_changed',
		});
	}

	let byteStart = Math.max(0, at - 1);
	let byteEnd = Math.min(length, at + oldText.length + 1);
	const high = code => code >= 0xd800 && code <= 0xdbff;
	const low = code => code >= 0xdc00 && code <= 0xdfff;
	if (byteStart > 0 && low(readSlice(byteStart, byteStart + 1).charCodeAt(0)) &&
			high(readSlice(byteStart - 1, byteStart).charCodeAt(0))) byteStart--;
	if (byteEnd < length && high(readSlice(byteEnd - 1, byteEnd).charCodeAt(0)) &&
			low(readSlice(byteEnd, byteEnd + 1).charCodeAt(0))) byteEnd++;
	const byteBefore = readSlice(byteStart, byteEnd);
	const leftWitness = readSlice(byteStart, at);
	const rightWitness = readSlice(at + oldText.length, byteEnd);
	const nextBytes = bytesNow() - utf8Length(byteBefore) + utf8Length(leftWitness + newText + rightWitness);
	if (nextBytes > MAX_BYTES) {
		throw Object.assign(new Error('document is too large (64 MiB maximum)'), {
			code: 'document_too_large',
		});
	}
	return nextBytes;
}

function create(value, restoredRootId = '', snapshot = null, preparation = null) {
	const initial = String(value == null ? '' : value);
	const buffers = snapshot ? snapshot.buffers.slice() : [initial];
	let bufferChars = buffers.reduce((total, buffer) => total + buffer.length, 0);
	const addBuffer = text => {
		const value = String(text || '');
		bufferChars += value.length;
		return buffers.push(value) - 1;
	};
	let length = snapshot ? snapshot.length : initial.length;
	let utf8Bytes = snapshot ? (snapshot.utf8Bytes ?? null) : null;
	let cached = snapshot ? snapshot.cached : initial;

	let cachedIntegrityValue = snapshot ? (snapshot.cachedIntegrityValue ?? null) : null;
	let rootId = snapshot ? snapshot.rootId : (restoredRootId || null);
	let cacheKey = snapshot ? snapshot.cacheKey : Object.freeze({});
	let mutationEpoch = 0;
	let cachedIntegrityKey = snapshot ? (snapshot.cachedIntegrityKey ?? null) : null;
	let cachedWords = snapshot ? (snapshot.cachedWords ?? null) : null;
	let cachedWordsKey = snapshot ? (snapshot.cachedWordsKey ?? null) : null;
	let coalescing = null;
	let initialRoot = snapshot ? (snapshot.initialRoot ?? null) : (restoredRootId || null);
	const rootNow = () => {
		if (rootId == null) {
			const fact = integrity();
			rootId = fact.chars + ':' + fact.fnv + ':' + fact.adler;
			if (initialRoot == null) initialRoot = rootId;
		}
		return rootId;
	};
	const initialRootNow = () => { if (initialRoot == null) rootNow(); return initialRoot; };
	const bytesNow = () => {
		if (utf8Bytes == null) {
			const text = read(), state = scanSpan(text, 0, text.length, scanState(), true);
			utf8Bytes = state.bytes;
			if (cachedIntegrityKey !== cacheKey) { cachedIntegrityValue = finishIntegrity(text.length, state); cachedIntegrityKey = cacheKey; }
		}
		return utf8Bytes;
	};
	const readWordCount = () => {
		if (cachedWordsKey !== cacheKey || cachedWords == null) {
			let total = 0, carry = '';
			for (let b = 0; b < buckets.length; b++) {
				const rows = buckets[b].rows;
				for (let index = 0; index < rows.length; index++) {
					const piece = rows[index];
					const facts = piece.wordFacts || (piece.wordFacts = measurePieceWords(buffers[piece.buffer], piece.start, piece.start + piece.length));
					if (facts.whole !== null) {
						carry += facts.whole;
						continue;
					}
					const seam = carry + facts.head;
					if (seam.length) total += countPlainSpan(seam, 0, seam.length);
					total += facts.midWords;
					carry = facts.tail;
				}
			}
			if (carry.length) total += countPlainSpan(carry, 0, carry.length);
			cachedWords = total;
			cachedWordsKey = cacheKey;
		}
		return cachedWords;
	};
	const makePiece = (buffer, start, pieceLength) => {
		const text = buffers[buffer].slice(start, start + pieceLength);
		const content = contentIndex(text);
		const ends = [], crlfEnds = [], projectedEnds = [];
		if (text.indexOf('\r') < 0) {
			for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) ends.push(at + 1);
		} else {
			for (let at = 0; at < text.length; at++) {
				const code = text.charCodeAt(at);
				if (code === 10 || code === 13) {
					if (code === 13 && text.charCodeAt(at + 1) === 10) {
						at++; ends.push(at + 1); crlfEnds.push(at + 1); projectedEnds.push(at + 1 - crlfEnds.length);
					} else ends.push(at + 1);
				}
			}
		}
		return { buffer, start, length: pieceLength, projected: pieceLength - crlfEnds.length, breaks: ends.length,
			lineEnds: new Uint32Array(ends), crlfEnds: new Uint32Array(crlfEnds), projectedEnds: new Uint32Array(projectedEnds),
			wordFacts: null, contentIndex: content, contentOffset: 0, ...contentRange(content, 0, text.length) };
	};
	const chunk = (buffer, start, span) => {
		const rows = [];
		const stop = start + span;
		while (start < stop) {
			let end = Math.min(stop, start + PIECE_CHARS);
			if (end < stop && buffers[buffer].charCodeAt(end - 1) === 13 &&
					buffers[buffer].charCodeAt(end) === 10) end++;
			rows.push(makePiece(buffer, start, end - start));
			start = end;
		}
		return rows;
	};
	const BUCKET_TARGET = 8, BUCKET_MAX = 16, BUCKET_MIN = 4;
	const makeBucket = rows => {
		let srcSum = 0, projSum = 0, brkSum = 0, cA = 0, cB = 0, pA = 1, pB = 1;
		for (let i = 0; i < rows.length; i++) {
			const p = rows[i];
			srcSum += p.length;
			projSum += p.projected;
			brkSum += p.breaks;
			cA = (contentProduct(cA, p.powerA, CONTENT_PRIME_A) + p.contentA) % CONTENT_PRIME_A;
			cB = (contentProduct(cB, p.powerB, CONTENT_PRIME_B) + p.contentB) % CONTENT_PRIME_B;
			pA = contentProduct(pA, p.powerA, CONTENT_PRIME_A);
			pB = contentProduct(pB, p.powerB, CONTENT_PRIME_B);
		}
		return {rows, length: srcSum, projected: projSum, breaks: brkSum, contentA: cA, contentB: cB, powerA: pA, powerB: pB};
	};
	const bucketsFromPieces = list => {
		const out = [];
		for (let i = 0; i < list.length; i += BUCKET_TARGET) {
			out.push(makeBucket(list.slice(i, Math.min(list.length, i + BUCKET_TARGET))));
		}
		return out;
	};
	const makeFenwick = () => {
		let bit = new Float64Array(17), vals = new Float64Array(16), cap = 16, count = 0, total = 0, topBit = 1;
		const self = {
			lastStart: 0,
			get length() { return count; },
			get total() { return total; },
			build(items, key) {
				count = items.length;
				if (count > cap) {
					cap = Math.max(16, 1 << (32 - Math.clz32(count)));
					bit = new Float64Array(cap + 1);
					vals = new Float64Array(cap);
				}
				bit.fill(0, 0, count + 1);
				let sum = 0;
				for (let i = 0; i < count; i++) {
					const v = items[i][key];
					vals[i] = v;
					sum += v;
					const idx = i + 1;
					bit[idx] += v;
					const parent = idx + (idx & -idx);
					if (parent <= count) bit[parent] += bit[idx];
				}
				total = sum;
				topBit = count > 1 ? (1 << (31 - Math.clz32(count - 1))) : 1;
			},
			set(index, value) {
				const delta = value - vals[index];
				if (!delta) return;
				vals[index] = value;
				total += delta;
				for (let i = index + 1; i <= count; i += i & -i) bit[i] += delta;
			},
			at(index) {
				let sum = 0;
				for (let i = index; i > 0; i &= i - 1) sum += bit[i];
				return sum;
			},
			seek(offset) {
				let idx = 0, acc = 0;
				for (let step = topBit; step > 0; step >>= 1) {
					const next = idx + step;
					if (next < count && acc + bit[next] <= offset) {
						idx = next;
						acc += bit[next];
					}
				}
				self.lastStart = acc;
				return idx;
			},
			seekLower(target) {
				let idx = 0, acc = 0;
				for (let step = topBit; step > 0; step >>= 1) {
					const next = idx + step;
					if (next < count && acc + bit[next] < target) {
						idx = next;
						acc += bit[next];
					}
				}
				self.lastStart = acc;
				return idx;
			},
		};
		return self;
	};
	let buckets = snapshot
		? (snapshot.buckets ? snapshot.buckets.slice() : bucketsFromPieces(snapshot.pieces))
		: initial && !preparation ? bucketsFromPieces(chunk(0, 0, initial.length)) : [];
	let pieceCount = buckets.reduce((sum, b) => sum + b.rows.length, 0);
	const sourceStarts = makeFenwick(), projectionStarts = makeFenwick(), breakStarts = makeFenwick();
	let segCap = 16, segSize = 1;
	let segA = new Uint32Array(32), segB = new Uint32Array(32), segPA = new Uint32Array(32), segPB = new Uint32Array(32);
	let totalProjected = 0, totalBreaks = 0, contentId = '';
	const updateSegNode = k => {
		const l = k << 1, r = l + 1;
		segA[k] = (contentProduct(segA[l], segPA[r], CONTENT_PRIME_A) + segA[r]) % CONTENT_PRIME_A;
		segB[k] = (contentProduct(segB[l], segPB[r], CONTENT_PRIME_B) + segB[r]) % CONTENT_PRIME_B;
		segPA[k] = contentProduct(segPA[l], segPA[r], CONTENT_PRIME_A);
		segPB[k] = contentProduct(segPB[l], segPB[r], CONTENT_PRIME_B);
	};
	const setBucketSeg = (index, bucket) => {
		let k = segSize + index;
		segA[k] = bucket.contentA;
		segB[k] = bucket.contentB;
		segPA[k] = bucket.powerA;
		segPB[k] = bucket.powerB;
		for (k >>= 1; k >= 1; k >>= 1) updateSegNode(k);
	};
	const reindex = (withContent = true) => {
		const n = buckets.length;
		sourceStarts.build(buckets, 'length');
		projectionStarts.build(buckets, 'projected');
		breakStarts.build(buckets, 'breaks');
		totalProjected = projectionStarts.total;
		totalBreaks = breakStarts.total;
		if (!withContent) return;
		let s = 1;
		while (s < n) s <<= 1;
		if (s > segCap) {
			segCap = Math.max(16, s);
			segA = new Uint32Array(segCap * 2);
			segB = new Uint32Array(segCap * 2);
			segPA = new Uint32Array(segCap * 2);
			segPB = new Uint32Array(segCap * 2);
		}
		segSize = s;
		for (let i = 0; i < n; i++) {
			const b = buckets[i], k = s + i;
			segA[k] = b.contentA;
			segB[k] = b.contentB;
			segPA[k] = b.powerA;
			segPB[k] = b.powerB;
		}
		for (let i = n; i < s; i++) {
			const k = s + i;
			segA[k] = 0;
			segB[k] = 0;
			segPA[k] = 1;
			segPB[k] = 1;
		}
		for (let k = s - 1; k >= 1; k--) updateSegNode(k);
		contentId = contentKey(sourceStarts.total, n ? segA[1] : 0, n ? segB[1] : 0);
	};
	reindex();
	const pieceText = piece => buffers[piece.buffer].slice(piece.start, piece.start + piece.length);
	const pieceAt = (starts, offset) => {
		if (typeof starts.seek === 'function') return starts.seek(offset);
		let low = 0, high = starts.length;
		while (low < high) {
			const middle = (low + high) >>> 1;
			if (starts[middle] <= offset) low = middle + 1; else high = middle;
		}
		return Math.max(0, low - 1);
	};
	const countThrough = (ends, offset) => {
		let low = 0, high = ends.length;
		while (low < high) {
			const middle = (low + high) >>> 1;
			if (ends[middle] <= offset) low = middle + 1; else high = middle;
		}
		return low;
	};
	const slicePiece = (piece, start, end) => {
		const text = buffers[piece.buffer], offset = piece.start;
		if (start > 0 && text.charCodeAt(offset + start - 1) === 13 && text.charCodeAt(offset + start) === 10 ||
				end < piece.length && text.charCodeAt(offset + end - 1) === 13 && text.charCodeAt(offset + end) === 10)
			return makePiece(piece.buffer, offset + start, end - start);
		const cut = ends => ends.slice(countThrough(ends, start), countThrough(ends, end)).map(value => value - start);
		const lineEnds = cut(piece.lineEnds), crlfEnds = cut(piece.crlfEnds);
		const contentOffset = piece.contentOffset + start, stop = piece.contentOffset + end;
		return {buffer: piece.buffer, start: offset + start, length: end - start, projected: end - start - crlfEnds.length,
			breaks: lineEnds.length, lineEnds, crlfEnds, projectedEnds: crlfEnds.map((value, at) => value - at - 1),
			wordFacts: null, contentIndex: piece.contentIndex, contentOffset, ...contentRange(piece.contentIndex, contentOffset, stop)};
	};
	const merge = rows => {
		const out = [];
		for (const source of rows) {
			if (!source.length) continue;
			const prior = out.at(-1);
			if (prior && prior.length + source.length <= MERGE_CHARS) {
				const text = pieceText(prior) + pieceText(source);
				const buffer = addBuffer(text);
				out[out.length - 1] = makePiece(buffer, 0, text.length);
			} else out.push(source);
		}
		for (let index = 1; index < out.length; index++) {
			const prior = out[index - 1], row = out[index];
			if (buffers[prior.buffer].charCodeAt(prior.start + prior.length - 1) !== 13 ||
					buffers[row.buffer].charCodeAt(row.start) !== 10) continue;
			const nextPrior = slicePiece(prior, 0, prior.length - 1);
			const nextRow = slicePiece(row, 1, row.length);
			const buffer = addBuffer('\r\n');
			out[index - 1] = nextPrior;
			out[index] = nextRow;
			out.splice(index, 0, makePiece(buffer, 0, 2));
			if (!nextPrior.length) { out.splice(index - 1, 1); index--; }
			if (!nextRow.length) out.splice(index + 1, 1);
		}
		return out.filter(row => row.length);
	};
	const split = (start, stop = start) => {
		const from = pieceAt(sourceStarts, start), to = pieceAt(sourceStarts, stop);
		const left = pieces.slice(0, from), right = pieces.slice(to + 1);
		const first = pieces[from], last = pieces[to];
		if (first && start > sourceStarts[from]) {
			const firstLen = first.length;
			left.push(start === sourceStarts[from] + firstLen ? first : slicePiece(first, 0, start - sourceStarts[from]));
		}
		if (last) {
			const lastLen = last.length;
			if (stop < sourceStarts[to] + lastLen) right.unshift(stop === sourceStarts[to] ? last : slicePiece(last, stop - sourceStarts[to], lastLen));
		}
		return [left, right];
	};
	let locB = 0, locP = 0, locStart = 0;
	const locateSource = offset => {
		const b = sourceStarts.seek(offset);
		let acc = sourceStarts.lastStart;
		const rows = buckets[b].rows;
		let p = 0;
		while (p + 1 < rows.length && acc + rows[p].length <= offset) {
			acc += rows[p].length;
			p++;
		}
		locB = b;
		locP = p;
		locStart = acc;
	};
	const read = () => {
		if (cached == null) {
			const parts = [];
			for (let b = 0; b < buckets.length; b++) {
				const rows = buckets[b].rows;
				for (let i = 0; i < rows.length; i++) parts.push(pieceText(rows[i]));
			}
			cached = parts.join('');
		}
		return cached;
	};
	const integrity = () => {
		if (cachedIntegrityKey !== cacheKey) {
			cachedIntegrityValue = textIntegrity(read());
			cachedIntegrityKey = cacheKey;
		}
		return cachedIntegrityValue;
	};
	const integrityAsync = async ({yield: yieldWork, signal, onProgress} = {}) => {
		if (signal?.aborted) throw Object.assign(new Error('Canceled'), {name: 'AbortError'});
		if (cachedIntegrityKey === cacheKey) return cachedIntegrityValue;
		const pendingKey = cacheKey, pendingEpoch = mutationEpoch, pendingBuckets = buckets.slice(), chars = length, state = scanState();
		let processed = 0;
		for (const bucket of pendingBuckets) {
			for (const piece of bucket.rows) {
				const text = buffers[piece.buffer], end = piece.start + piece.length;
				for (let start = piece.start; start < end;) {
					const stop = Math.min(end, start + PIECE_CHARS);
					scanSpan(text, start, stop, state);
					processed += stop - start; start = stop;
					onProgress?.(processed / chars);
					if (yieldWork && processed < chars) await yieldWork();
					if (signal?.aborted) throw Object.assign(new Error('Canceled'), {name: 'AbortError'});
					if (cacheKey !== pendingKey || mutationEpoch !== pendingEpoch) return null;
				}
			}
		}
		cachedIntegrityKey = cacheKey;
		cachedIntegrityValue = finishIntegrity(chars, state);
		return cachedIntegrityValue;
	};
	const readSlice = (start = 0, end = length) => {
		const from = Math.max(0, Math.min(length, Number(start) || 0));
		const to = Math.max(from, Math.min(length, Number(end) || 0));
		if (cached != null) return cached.slice(from, to);
		if (!buckets.length || from === to) return '';
		locateSource(from);
		let b = locB, p = locP, atOffset = locStart, out = '';
		while (b < buckets.length && atOffset < to) {
			const rows = buckets[b].rows;
			while (p < rows.length && atOffset < to) {
				const piece = rows[p];
				const localStart = piece.start + Math.max(0, from - atOffset);
				const localEnd = piece.start + Math.min(piece.length, to - atOffset);
				out += buffers[piece.buffer].slice(localStart, localEnd);
				atOffset += piece.length;
				p++;
			}
			b++;
			p = 0;
		}
		return out;
	};
	const lineAt = value => {
		const offset = Math.max(0, Math.min(length, Number(value) || 0));
		if (!buckets.length || offset === length) return totalBreaks;
		locateSource(offset);
		const b = locB, p = locP, local = offset - locStart;
		const rows = buckets[b].rows;
		let breaksBefore = breakStarts.at(b);
		for (let i = 0; i < p; i++) breaksBefore += rows[i].breaks;
		const ends = rows[p].lineEnds;
		let low = 0, high = ends.length;
		while (low < high) {
			const middle = (low + high) >>> 1;
			if (ends[middle] <= local) low = middle + 1; else high = middle;
		}
		return breaksBefore + low;
	};
	const lineStart = value => {
		const line = Math.max(0, Math.floor(Number(value) || 0));
		if (!line) return 0;
		if (line > totalBreaks) return length;
		const b = breakStarts.seekLower(line);
		let breaksAcc = breakStarts.lastStart;
		let srcAcc = sourceStarts.at(b);
		const rows = buckets[b].rows;
		let p = 0;
		while (p + 1 < rows.length && breaksAcc + rows[p].breaks < line) {
			breaksAcc += rows[p].breaks;
			srcAcc += rows[p].length;
			p++;
		}
		return srcAcc + rows[p].lineEnds[line - breaksAcc - 1];
	};
	const lineStarts = () => {
		const starts = new Uint32Array(totalBreaks + 1);
		let at = 1, offset = 0;
		for (let b = 0; b < buckets.length; b++) {
			const rows = buckets[b].rows;
			for (let i = 0; i < rows.length; i++) {
				const piece = rows[i], ends = piece.lineEnds;
				for (let row = 0; row < ends.length; row++) starts[at++] = offset + ends[row];
				offset += piece.length;
			}
		}
		return starts;
	};
	const lineEnd = value => {
		const line = Math.max(0, Math.floor(Number(value) || 0));
		if (line >= totalBreaks) return length;
		const end = lineStart(line + 1);
		return end - (readSlice(Math.max(0, end - 2), end) === '\r\n' ? 2 : 1);
	};
	const presence = new Map(snapshot?.presence?.map(([key, entry]) => [key, {...entry}]) || []);
	const literalCount = (text, entry) => {
		let count = 0, at = 0;
		if (entry.pattern) {
			entry.pattern.lastIndex = 0;
			let match;
			while ((match = entry.pattern.exec(text))) { count++; entry.pattern.lastIndex = match.index + 1; }
		} else while ((at = text.indexOf(entry.needle, at)) >= 0) { count++; at++; }
		return count;
	};
	const contains = (value, ignoreCase = false) => {
		const needle = String(value);
		if (!needle.length) return true;
		const key = (ignoreCase ? 'i:' : ':') + needle;
		let entry = presence.get(key);
		if (entry) return entry.count > 0;
		entry = {needle, pattern: ignoreCase ? new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi') : null, count: 0};
		let tail = '';
		if (cached != null) entry.count = literalCount(cached, entry);
		else for (let b = 0; b < buckets.length; b++) {
			const rows = buckets[b].rows;
			for (let i = 0; i < rows.length; i++) {
				const text = tail + pieceText(rows[i]);
				entry.count += literalCount(text, entry);
				tail = needle.length > 1 ? text.slice(1 - needle.length) : '';
			}
		}
		if (needle.length <= 256) {
			if (presence.size === 8) presence.delete(presence.keys().next().value);
			presence.set(key, entry);
		}
		return entry.count > 0;
	};
	const transportPresence = (at, oldText, newText) => {
		const end = at + oldText.length;
		for (const entry of presence.values()) {
			const from = Math.max(0, at - entry.needle.length + 1);
			const to = Math.min(length, end + entry.needle.length - 1);
			const before = readSlice(from, at), after = readSlice(end, to);
			entry.count += literalCount(before + newText + after, entry) -
				literalCount(before + oldText + after, entry);
		}
	};
	const projectionAtSource = sourceOffset => {
		const offset = Math.max(0, Math.min(length, Number(sourceOffset) || 0));
		if (!buckets.length || offset === length) return totalProjected;
		locateSource(offset);
		const b = locB, p = locP, local = offset - locStart;
		const rows = buckets[b].rows;
		let projAcc = projectionStarts.at(b);
		for (let i = 0; i < p; i++) projAcc += rows[i].projected;
		return projAcc + local - countThrough(rows[p].crlfEnds, local);
	};
	const sourceAtProjection = projectionOffset => {
		const offset = Math.max(0, Math.min(totalProjected, Number(projectionOffset) || 0));
		if (!buckets.length || offset === totalProjected) return length;
		const b = projectionStarts.seek(offset);
		let projAcc = projectionStarts.lastStart;
		let srcAcc = sourceStarts.at(b);
		const rows = buckets[b].rows;
		let p = 0;
		while (p + 1 < rows.length && projAcc + rows[p].projected <= offset) {
			projAcc += rows[p].projected;
			srcAcc += rows[p].length;
			p++;
		}
		const target = offset - projAcc;
		return srcAcc + target + countThrough(rows[p].projectedEnds, target);
	};
	const capture = (options = null) => {
		const coalesce = options?.coalesce === true;
		const savedBuffers = buffers.slice();
		const savedBuckets = buckets.slice();
		const savedPieceCount = pieceCount;
		const savedPresence = Array.from(presence, ([key, entry]) => [key, {...entry}]);
		const savedCacheKey = cacheKey;
		const savedCoalescing = coalescing;
		const savedLength = length, savedBytes = utf8Bytes, savedRoot = rootNow(), savedInitialRoot = initialRootNow(), savedContentId = contentId;
		let savedText = cached;
		let savedIntegrityValue = cachedIntegrityKey === savedCacheKey ? cachedIntegrityValue : null;
		let savedWords = cachedWordsKey === savedCacheKey ? cachedWords : null;
		const savedRead = () => {
			if (savedText == null) {
				const parts = [];
				for (let b = 0; b < savedBuckets.length; b++) {
					const rows = savedBuckets[b].rows;
					for (let i = 0; i < rows.length; i++) {
						const piece = rows[i];
						parts.push(savedBuffers[piece.buffer].slice(piece.start, piece.start + piece.length));
					}
				}
				savedText = parts.join('');
			}
			return savedText;
		};
		const saved = {
			rootId: savedRoot,
			contentId: savedContentId,
			read: savedRead,
			reuseText() {
				if (length !== savedLength) return false;
				let bA = 0, pA = 0, offA = 0, bB = 0, pB = 0, offB = 0;
				while (bA < buckets.length && bB < savedBuckets.length) {
					const a = buckets[bA].rows[pA], b = savedBuckets[bB].rows[pB];
					const count = Math.min(a.length - offA, b.length - offB);
					const aText = buffers[a.buffer], bText = savedBuffers[b.buffer];
					const aStart = a.start + offA, bStart = b.start + offB;
					if (!(aText === bText && aStart === bStart) &&
							aText.slice(aStart, aStart + count) !== bText.slice(bStart, bStart + count)) return false;
					offA += count; offB += count;
					if (offA === a.length) { offA = 0; if (++pA === buckets[bA].rows.length) { bA++; pA = 0; } }
					if (offB === b.length) { offB = 0; if (++pB === savedBuckets[bB].rows.length) { bB++; pB = 0; } }
				}
				if (savedText != null) cached = savedText;
				if (savedIntegrityValue != null) {
					cachedIntegrityValue = savedIntegrityValue;
					cachedIntegrityKey = cacheKey;
				}
				if (savedWords != null) {
					cachedWords = savedWords;
					cachedWordsKey = cacheKey;
				}
				return true;
			},
			integrity() {
				if (savedIntegrityValue == null) savedIntegrityValue = textIntegrity(savedRead());
				return savedIntegrityValue;
			},
			restore() {
				buffers.length = 0; buffers.push(...savedBuffers);
				bufferChars = savedBuffers.reduce((total, buffer) => total + buffer.length, 0);
				buckets = savedBuckets.slice();
				pieceCount = savedPieceCount;
				length = savedLength; utf8Bytes = savedBytes; cached = savedText; rootId = savedRoot; initialRoot = savedInitialRoot;
				cacheKey = savedCacheKey;
				mutationEpoch++;
				coalescing = savedCoalescing && !savedCoalescing.lifecycle.closed ? savedCoalescing : null;
				cachedIntegrityValue = savedIntegrityValue;
				cachedIntegrityKey = savedIntegrityValue == null ? null : savedCacheKey;
				cachedWords = savedWords;
				cachedWordsKey = savedWords == null ? null : savedCacheKey;
				presence.clear();
				for (const [key, entry] of savedPresence) presence.set(key, {...entry});
				reindex();
			},
		};
		if (coalesce) {
			const lifecycle = {token: saved, closed: false};
			saved.seal = () => {
				if (lifecycle.closed || coalescing?.lifecycle !== lifecycle || coalescing.key !== cacheKey) return null;
				if (coalescing.sealed) return coalescing.sealed;
				const splices = [];
				for (let tail = coalescing.tail; tail; tail = tail.previous) splices.push(tail.row);
				splices.reverse();
				const sealed = Object.freeze({splices: Object.freeze(splices), rootId: splices.reduce(rootAfter, savedRoot)});
				rootId = sealed.rootId;
				coalescing = {...coalescing, sealed};
				return sealed;
			};
			saved.release = () => {
				lifecycle.closed = true; lifecycle.token = null;
				if (coalescing?.lifecycle === lifecycle) coalescing = null;
			};
			coalescing = {lifecycle, key: cacheKey, tail: null};
		}
		return Object.freeze(saved);
	};
	const fork = (restoredRootId = '') => create('', restoredRootId || rootNow(), {
		buffers, buckets, length, utf8Bytes, cached, rootId: restoredRootId || rootId, cacheKey,
		initialRoot: restoredRootId || initialRootNow(), cachedIntegrityKey, cachedIntegrityValue,
		cachedWords, cachedWordsKey,
		presence: Array.from(presence, ([key, entry]) => [key, {...entry}]),
	});
	const preview = () => {
		let text = read(), bytes = bytesNow();
		const slice = (start, end) => text.slice(start, end), size = () => bytes;
		return Object.freeze({
			read: () => text,
			splice(start, removed, inserted) {
				const at = Number(start), oldText = String(removed == null ? '' : removed), newText = String(inserted == null ? '' : inserted);
				const nextBytes = spliceBytes(at, oldText, newText, text.length, slice, size);
				text = text.slice(0, at) + newText + text.slice(at + oldText.length); bytes = nextBytes;
				return {pos: at, removed: oldText, inserted: newText};
			},
		});
	};
	const sourceOffsetFromProjection = (projectionOffset, start = 0, end = length) => {
		const from = Math.max(0, Math.min(length, Number(start) || 0));
		const to = Math.max(from, Math.min(length, Number(end) || 0));
		const requested = Math.max(0, Number(projectionOffset) || 0);
		if (!requested || from === to) return from;
		const leadingLf = from > 0 && readSlice(from - 1, from + 1) === '\r\n';
		const target = Math.min(projectionAtSource(to), projectionAtSource(from) +
			requested - (leadingLf ? 1 : 0));
		return Math.min(to, sourceAtProjection(target));
	};
	const projectionOffsetFromSource = (sourceOffset, start = 0) => {
		const from = Math.max(0, Math.min(length, Number(start) || 0));
		const to = Math.max(from, Math.min(length, Number(sourceOffset) || 0));
		return projectionAtSource(to) - projectionAtSource(from) +
			(to > from && from > 0 && readSlice(from - 1, from + 1) === '\r\n' ? 1 : 0);
	};
	const splice = (start, removed, inserted, captureToken = null) => {
		const at = Number(start);
		const oldText = String(removed == null ? '' : removed);
		const newText = String(inserted == null ? '' : inserted);
		const owner = captureToken == null ? null : coalescing;
		if (captureToken != null && (!owner || owner.lifecycle.closed || owner.lifecycle.token !== captureToken || owner.key !== cacheKey)) {
			throw Object.assign(new Error('The captured source no longer owns this splice.'), {code: 'target_changed'});
		}
		const nextBytes = spliceBytes(at, oldText, newText, length, readSlice, bytesNow);
		const priorRoot = rootNow();
		const insertedPieces = newText ? chunk(addBuffer(newText), 0, newText.length) : [];
		transportPresence(at, oldText, newText);
		if (!buckets.length) {
			const merged = merge(insertedPieces);
			buckets = bucketsFromPieces(merged);
			pieceCount = merged.length;
			length += newText.length - oldText.length;
			utf8Bytes = nextBytes;
			cached = null;
			reindex();
		} else {
			const stop = at + oldText.length;
			locateSource(at);
			const bFrom = locB, pFrom = locP, fromStart = locStart;
			locateSource(stop);
			const bTo = locB, pTo = locP, toStart = locStart;
			let bStart = (pFrom === 0 && bFrom > 0) ? bFrom - 1 : bFrom;
			let bEnd = (pTo + 1 >= buckets[bTo].rows.length && bTo + 1 < buckets.length) ? bTo + 1 : bTo;
			let localBeforeCount = 0;
			const prefixKeep = [], suffixKeep = [], midCandidates = [];
			for (let b = bStart; b <= bEnd; b++) localBeforeCount += buckets[b].rows.length;
			for (let b = bStart; b < bFrom; b++) prefixKeep.push(...buckets[b].rows);
			for (let i = 0; i < pFrom; i++) prefixKeep.push(buckets[bFrom].rows[i]);
			if (prefixKeep.length) midCandidates.push(prefixKeep.pop());
			const first = buckets[bFrom].rows[pFrom];
			if (first && at > fromStart) {
				midCandidates.push(at === fromStart + first.length ? first : slicePiece(first, 0, at - fromStart));
			}
			for (let i = 0; i < insertedPieces.length; i++) midCandidates.push(insertedPieces[i]);
			const last = buckets[bTo].rows[pTo];
			if (last && stop < toStart + last.length) {
				midCandidates.push(stop === toStart ? last : slicePiece(last, stop - toStart, last.length));
			}
			for (let i = pTo + 1; i < buckets[bTo].rows.length; i++) suffixKeep.push(buckets[bTo].rows[i]);
			for (let b = bTo + 1; b <= bEnd; b++) suffixKeep.push(...buckets[b].rows);
			if (suffixKeep.length) midCandidates.push(suffixKeep.shift());
			let mergedMid = merge(midCandidates);
			while (mergedMid.length && (prefixKeep.length || bStart > 0)) {
				if (!prefixKeep.length) {
					bStart--;
					localBeforeCount += buckets[bStart].rows.length;
					prefixKeep.push(...buckets[bStart].rows);
				}
				const leftEdge = prefixKeep[prefixKeep.length - 1], rightEdge = mergedMid[0];
				const joins = leftEdge.length + rightEdge.length <= MERGE_CHARS ||
					(buffers[leftEdge.buffer].charCodeAt(leftEdge.start + leftEdge.length - 1) === 13 &&
						buffers[rightEdge.buffer].charCodeAt(rightEdge.start) === 10);
				if (!joins) break;
				prefixKeep.pop();
				mergedMid = merge([leftEdge, ...mergedMid]);
			}
			while (mergedMid.length && (suffixKeep.length || bEnd + 1 < buckets.length)) {
				if (!suffixKeep.length) {
					bEnd++;
					localBeforeCount += buckets[bEnd].rows.length;
					suffixKeep.push(...buckets[bEnd].rows);
				}
				const leftEdge = mergedMid[mergedMid.length - 1], rightEdge = suffixKeep[0];
				const joins = leftEdge.length + rightEdge.length <= MERGE_CHARS ||
					(buffers[leftEdge.buffer].charCodeAt(leftEdge.start + leftEdge.length - 1) === 13 &&
						buffers[rightEdge.buffer].charCodeAt(rightEdge.start) === 10);
				if (!joins) break;
				suffixKeep.shift();
				mergedMid = merge([...mergedMid, rightEdge]);
			}
			const combined = [...prefixKeep, ...mergedMid, ...suffixKeep];
			pieceCount += combined.length - localBeforeCount;
			length += newText.length - oldText.length;
			utf8Bytes = nextBytes;
			cached = null;
			const oldBucketSpan = bEnd - bStart + 1;
			let newBuckets = [];
			if (combined.length > 0) {
				if (oldBucketSpan === 1 && combined.length >= BUCKET_MIN && combined.length <= BUCKET_MAX) {
					newBuckets = [makeBucket(combined)];
				} else if (oldBucketSpan === 2 && combined.length >= BUCKET_MIN * 2 && combined.length <= BUCKET_MAX * 2) {
					const half = combined.length >>> 1;
					newBuckets = [makeBucket(combined.slice(0, half)), makeBucket(combined.slice(half))];
				} else {
					for (let i = 0; i < combined.length; i += BUCKET_TARGET) {
						const rem = combined.length - i;
						if (rem > BUCKET_TARGET && rem < BUCKET_TARGET + BUCKET_MIN) {
							const half = rem >>> 1;
							newBuckets.push(makeBucket(combined.slice(i, i + half)));
							newBuckets.push(makeBucket(combined.slice(i + half)));
							break;
						}
						newBuckets.push(makeBucket(combined.slice(i, Math.min(combined.length, i + BUCKET_TARGET))));
					}
				}
			}
			if (newBuckets.length === oldBucketSpan) {
				for (let k = 0; k < oldBucketSpan; k++) {
					const idx = bStart + k, nb = newBuckets[k];
					buckets[idx] = nb;
					sourceStarts.set(idx, nb.length);
					projectionStarts.set(idx, nb.projected);
					breakStarts.set(idx, nb.breaks);
					setBucketSeg(idx, nb);
				}
				totalProjected = projectionStarts.total;
				totalBreaks = breakStarts.total;
				contentId = contentKey(length, buckets.length ? segA[1] : 0, buckets.length ? segB[1] : 0);
			} else {
				buckets.splice(bStart, oldBucketSpan, ...newBuckets);
				reindex();
			}
		}

		if (buffers.length > pieceCount * 4 + 64 ||
				bufferChars > length + Math.max(1024 * 1024, Math.ceil(length / 2))) {
			const live = [];
			buckets = buckets.map(bucket => ({
				...bucket,
				rows: bucket.rows.map(piece => {
					const text = pieceText(piece);
					const next = {...piece, buffer: live.length, start: 0};
					live.push(text);
					return next;
				}),
			}));
			buffers.length = 0;
			buffers.push(...live);
			bufferChars = live.reduce((total, buffer) => total + buffer.length, 0);
		}
		const row = {pos: at, removed: oldText, inserted: newText};
		rootId = rootAfter(priorRoot, row);
		cacheKey = Object.freeze({});
		mutationEpoch++;
		if (owner) {
			const tail = owner.tail, last = tail?.row;
			let next = row, previous = tail;
			if (last && at === last.pos + last.inserted.length) {
				next = {pos: last.pos, removed: last.removed + oldText, inserted: last.inserted + newText};
				previous = tail.previous;
			} else if (last && !newText && !last.inserted && at + oldText.length === last.pos) {
				next = {pos: at, removed: oldText + last.removed, inserted: ''};
				previous = tail.previous;
			}
			coalescing = {lifecycle: owner.lifecycle, key: cacheKey, tail: {row: Object.freeze({...next}), previous}};
		} else coalescing = null;
		return row;
	};
	const warm = () => { bytesNow(); rootNow(); };
	const warmAsync = async ({yield: yieldWork, signal, onProgress} = {}) => {
		if (signal?.aborted) throw Object.assign(new Error('Canceled'), {name: 'AbortError'});
		if (cachedIntegrityKey === cacheKey && utf8Bytes != null && rootId != null) return true;
		const pending = cacheKey, pendingEpoch = mutationEpoch;
		const text = read(), countBytes = utf8Bytes == null, state = scanState();
		for (let start = 0; start < text.length;) {
			if (signal?.aborted) throw Object.assign(new Error('Canceled'), {name: 'AbortError'});
			const end = Math.min(text.length, start + PIECE_CHARS);
			scanSpan(text, start, end, state, countBytes);
			start = end;
			if (onProgress) onProgress(start / text.length);
			if (yieldWork) await yieldWork();
			if (cacheKey !== pending || mutationEpoch !== pendingEpoch) return false;
		}
		if (signal?.aborted) throw Object.assign(new Error('Canceled'), {name: 'AbortError'});
		if (cacheKey !== pending || mutationEpoch !== pendingEpoch) return false;
		cachedIntegrityKey = pending;
		cachedIntegrityValue = finishIntegrity(text.length, state);
		if (countBytes) utf8Bytes = state.bytes;
		rootNow();
		return true;
	};
	let lastView = null;
	const view = () => {
		if (lastView?.cacheKey === cacheKey) return lastView;
		const spanRows = [];
		for (let b = 0; b < buckets.length; b++) {
			const rows = buckets[b].rows;
			for (let i = 0; i < rows.length; i++) {
				const piece = rows[i];
				spanRows.push(Object.freeze([buffers[piece.buffer], piece.start, piece.length]));
			}
		}
		const spans = Object.freeze(spanRows);
		const viewLength = length, viewKey = cacheKey, viewRoot = rootNow();
		let text = cached, integrityValue = cachedIntegrityKey === cacheKey ? cachedIntegrityValue : null;
		const readView = () => {
			if (text == null) text = cacheKey === viewKey ? read() : spans.map(([buffer, start, count]) => buffer.slice(start, start + count)).join('');
			return text;
		};
		function* parts() {
			let carry = '';
			for (const [buffer, start, count] of spans) {
				let part = carry + buffer.slice(start, start + count);
				carry = '';
				if (part.length && (part.charCodeAt(part.length - 1) & 0xfc00) === 0xd800) { carry = part.slice(-1); part = part.slice(0, -1); }
				if (part) yield part;
			}
			if (carry) yield carry;
		}
		const charFrom = (index, offset) => spans[index][0].charCodeAt(spans[index][1] + offset);
		const self = Object.freeze({
			length: viewLength, rootId: viewRoot, cacheKey: viewKey, spans,
			read: readView, parts,
			async integrityAsync({yield: yieldWork, signal} = {}) {
				if (integrityValue != null) return integrityValue;
				const state = scanState();
				let turn = 0;
				for (const [buffer, start, count] of spans) {
					for (let at = start, end = start + count; at < end;) {
						const stop = Math.min(end, at + PIECE_CHARS);
						scanSpan(buffer, at, stop, state); at = stop;
						if (++turn % 4 === 0 && yieldWork) await yieldWork();
						if (signal?.aborted) throw Object.assign(new Error('Canceled'), {name: 'AbortError'});
					}
				}
				return integrityValue = finishIntegrity(viewLength, state);
			},
			changeFrom(base) {
				const other = base.spans, limit = Math.min(base.length, viewLength);
				let start = 0, i = 0, io = 0, j = 0, jo = 0;
				while (i < spans.length && j < other.length && start < limit) {
					const a = spans[i], b = other[j];
					if (a[0] === b[0] && a[1] + io === b[1] + jo) {
						const step = Math.min(a[2] - io, b[2] - jo, limit - start);
						start += step; io += step; jo += step;
					} else if (charFrom(i, io) === other[j][0].charCodeAt(other[j][1] + jo)) { start++; io++; jo++; }
					else break;
					if (io === a[2]) { i++; io = 0; }
					if (j < other.length && jo === other[j][2]) { j++; jo = 0; }
				}
				let end = 0;
				i = spans.length - 1; io = 0; j = other.length - 1; jo = 0;
				while (i >= 0 && j >= 0 && end < limit - start) {
					const a = spans[i], b = other[j];
					const aEnd = a[1] + a[2] - io, bEnd = b[1] + b[2] - jo;
					if (a[0] === b[0] && aEnd === bEnd) {
						const step = Math.min(a[2] - io, b[2] - jo, limit - start - end);
						end += step; io += step; jo += step;
					} else if (a[0].charCodeAt(aEnd - 1) === b[0].charCodeAt(bEnd - 1)) { end++; io++; jo++; }
					else break;
					if (io === a[2]) { i--; io = 0; }
					if (j >= 0 && jo === other[j][2]) { j--; jo = 0; }
				}
				let inserted = '';
				for (let at = 0, index = 0; index < spans.length && at < viewLength - end; index++) {
					const [buffer, from, count] = spans[index], lo = Math.max(at, start), hi = Math.min(at + count, viewLength - end);
					if (lo < hi) inserted += buffer.slice(from + lo - at, from + hi - at);
					at += count;
				}
				return {start, removed: base.length - start - end, inserted};
			},
		});
		return lastView = self;
	};
	const store = Object.freeze({
		read, integrity, integrityAsync, readSlice, contains, splice, capture, view, fork, preview, lineAt, lineStart, lineStarts, lineEnd, sourceOffsetFromProjection,
		projectionOffsetFromSource, warm, warmAsync,
		get length() { return length; },
		get lineCount() { return totalBreaks + 1; },
		get wordCount() { return readWordCount(); },
		get utf8Bytes() { return bytesNow(); },
		get rootId() { return rootNow(); },
		get contentId() { return contentId; },
		get cacheKey() { return cacheKey; },
		get initialRootId() { return initialRootNow(); },
	});
	if (!preparation) return store;
	let cursor = 0, finished = false, settled = false, failure = null, resolveComplete, rejectComplete;
	const state = scanState();
	const complete = new Promise((resolve, reject) => { resolveComplete = resolve; rejectComplete = reject; });
	complete.catch(() => {});
	const aborted = () => Object.assign(new Error('Canceled'), {name: 'AbortError'});
	const fail = error => {
		if (settled || failure) return;
		failure = error; preparation.signal?.removeEventListener('abort', cancel); rejectComplete(error);
	};
	const cancel = () => fail(aborted());
	const check = () => {
		if (failure) throw failure;
		if (!finished && preparation.signal?.aborted) { cancel(); throw failure; }
	};
	let prepTail = [], prepTailSynced = false;
	const flushPrepTail = () => {
		if (!prepTail.length) return;
		const bucket = makeBucket(prepTail);
		if (prepTailSynced) buckets[buckets.length - 1] = bucket;
		else buckets.push(bucket);
		prepTail = [];
		prepTailSynced = false;
	};
	const advance = () => {
		check();
		let end = Math.min(initial.length, cursor + PIECE_CHARS);
		if (end < initial.length && initial.charCodeAt(end - 1) === 13 && initial.charCodeAt(end) === 10) end++;
		const piece = makePiece(0, cursor, end - cursor);
		pieceCount++;
		prepTail.push(piece);
		if (prepTail.length >= BUCKET_TARGET) flushPrepTail();
		scanSpan(initial, cursor, end, state, true); cursor = end;
	};
	const syncPendingBuckets = () => {
		if (prepTail.length) {
			const bucket = makeBucket(prepTail);
			if (prepTailSynced) buckets[buckets.length - 1] = bucket;
			else { buckets.push(bucket); prepTailSynced = true; }
		}
		reindex(false);
	};
	const finish = () => {
		if (finished) return;
		check();
		flushPrepTail();
		utf8Bytes = state.bytes;
		cachedIntegrityKey = cacheKey;
		cachedIntegrityValue = finishIntegrity(length, state);
		rootNow();
		reindex();
		finished = true;
		preparation.onReady?.(store);
		check();
		settled = true; preparation.signal?.removeEventListener('abort', cancel); resolveComplete(store);
	};
	const ensureComplete = () => {
		check();
		if (finished) return;
		try { while (cursor < initial.length) advance(); finish(); }
		catch (error) { fail(error); throw error; }
	};
	const before = (name, args) => {
		check();
		if (finished || name === 'read' || name === 'length') return;
		if (name === 'readSlice' && Math.max(0, Math.min(length, Number(args[0]) || 0),
			Math.min(length, Number(args[1] ?? length) || 0)) <= cursor) return;
		if (name === 'lineAt' && Math.max(0, Math.min(length, Number(args[0]) || 0)) <= cursor) return;
		const line = Math.max(0, Math.floor(Number(args[0]) || 0));
		if (name === 'lineStart' && line <= totalBreaks || name === 'lineEnd' && line < totalBreaks) return;
		ensureComplete();
	};
	const descriptors = {};
	for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(store))) {
		descriptors[name] = descriptor.get
			? {enumerable: true, get() { before(name, []); return descriptor.get(); }}
			: {enumerable: true, value: (...args) => { before(name, args); return descriptor.value(...args); }};
	}
	descriptors.complete = {enumerable: true, value: complete};
	const pending = Object.freeze(Object.defineProperties({}, descriptors));
	preparation.signal?.addEventListener('abort', cancel, {once: true});
	try {
		check();
		if (cursor < initial.length) advance();
		if (preparation.pending === true) syncPendingBuckets();
		if (cursor === initial.length) finish();
	} catch (error) { fail(error); }
	Promise.resolve().then(async () => {
		try {
			while (!finished) {
				check();
				do { advance(); } while (cursor < initial.length && pieceCount % 4);
				if (preparation.pending === true) syncPendingBuckets();
				preparation.onProgress?.(cursor / initial.length);
				if (cursor === initial.length) finish();
				if (!finished && preparation.yield) await Promise.race([preparation.yield(), complete]);
			}
		} catch (error) { fail(error); }
	});
	return preparation.pending === true ? pending : complete;
}

return Object.freeze({
	create, createAsync: (value, options = {}) => create(value, '', null, options),
	createPending: (value, options = {}) => create(value, '', null, {...options, pending: true}),
	textIntegrity, fnv1a32, rootAfter, contentIdOf, utf8Length, countWords, PIECE_CHARS, MAX_BYTES,
	encoder: sourceEncoder,
});

})();
