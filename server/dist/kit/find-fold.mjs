// SPDX-License-Identifier: AGPL-3.0-only
function _rapierFindPatternHits(text, pattern, limit = Infinity, hidden = null) {
	const hits = [];
	let match, cursor = 0, characters = null;
	const whole = at => at <= 0 || at >= text.length || text.charCodeAt(at) < 0x80 && text.charCodeAt(at - 1) < 0x80
		|| (characters ||= new Intl.Segmenter(undefined, { granularity: 'grapheme' })).segment(text.slice(Math.max(0, at - 64), at + 64)).containing(Math.min(at, 64)).index === Math.min(at, 64);
	while (hits.length <= limit && (match = pattern.exec(text)) !== null) {
		const length = String(match[0] || '').length;
		if (!length) { pattern.lastIndex++; continue; }
		if (!whole(match.index) || !whole(match.index + length)) continue;
		if (hidden) {
			while (cursor < hidden.length && hidden[cursor].end <= match.index) cursor++;
			if (cursor < hidden.length && hidden[cursor].start < match.index + length) {
				pattern.lastIndex = Math.max(pattern.lastIndex, hidden[cursor].end);
				continue;
			}
		}
		hits.push({ start: match.index, end: match.index + length });
	}
	const overflow = hits.length > limit;
	if (overflow) hits.length = limit;
	return { hits, overflow };
}

const _RAPIER_FOLD_MARKS = /([\p{sc=Latin}\p{sc=Greek}\p{sc=Cyrillic}\p{sc=Arabic}\p{sc=Hebrew}])\p{M}+|[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7\u0610-\u061a\u0640\u064b-\u065f\u0670\u06d6-\u06ed]/gu;
const _RAPIER_FOLD_MAP = {'\u2018': "'", '\u2019': "'", 'ß': 'ss', 'ς': 'σ', 'ٱ': 'ا', 'ى': 'ي', 'ی': 'ي', 'ة': 'ه', 'ک': 'ك', 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ'};
const _RAPIER_FOLD_CHARS = /[\u2018\u2019ßςſµϐϑϕϖϰϱϵ\u1c80-\u1c88ٱىیةکךםןףץ]/g;

function _rapierUnicodeFold(value) {
	const s = String(value ?? '');
	if (!/[^\x00-\x7f]/.test(s)) return s.toLowerCase();
	return s.normalize('NFD').replace(_RAPIER_FOLD_MARKS, '$1').toLowerCase().replace(_RAPIER_FOLD_CHARS, ch => _RAPIER_FOLD_MAP[ch] ?? ch.toUpperCase().toLowerCase());
}

function _rapierFoldedTextMap(text) {
	const spans = [];
	const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
	let folded = '', at = 0;
	while (at < text.length) {
		if (text.charCodeAt(at) < 0x80) {
			let end = at + 1;
			while (end < text.length && text.charCodeAt(end) < 0x80) end++;
			const safeEnd = end < text.length ? end - 1 : end;
			if (safeEnd > at) {
				const chunk = text.slice(at, safeEnd).toLowerCase();
				spans.push({ fStart: folded.length, fEnd: folded.length + chunk.length, sStart: at, sEnd: safeEnd, ascii: true });
				folded += chunk;
				at = safeEnd;
				continue;
			}
		}
		let end = at + 1;
		while (end < text.length && (text.charCodeAt(end) >= 0x80 || (end + 1 < text.length && text.charCodeAt(end + 1) >= 0x80))) end++;
		for (const { segment, index } of seg.segment(text.slice(at, end))) {
			const part = _rapierUnicodeFold(segment);
			spans.push({ fStart: folded.length, fEnd: folded.length + part.length, sStart: at + index, sEnd: at + index + segment.length, ascii: false });
			folded += part;
		}
		at = end;
	}
	return { folded, spans };
}

function _rapierFindFoldedPatternHits(text, pattern, limit = Infinity, hidden = null, prebuilt = null) {
	const { folded, spans } = prebuilt || _rapierFoldedTextMap(text);
	const hits = [];
	let match, cursor = 0;
	const locateStart = fPos => {
		let lo = 0, hi = spans.length;
		while (lo < hi) { const mid = (lo + hi) >> 1; if (spans[mid].fEnd <= fPos) lo = mid + 1; else hi = mid; }
		const sp = spans[lo];
		if (!sp) return -1;
		if (sp.ascii) return sp.sStart + (fPos - sp.fStart);
		return fPos === sp.fStart ? sp.sStart : -1;
	};
	const locateEnd = fPos => {
		let lo = 0, hi = spans.length;
		while (lo < hi) { const mid = (lo + hi) >> 1; if (spans[mid].fEnd < fPos) lo = mid + 1; else hi = mid; }
		const sp = spans[lo];
		if (!sp) return -1;
		if (sp.ascii) return sp.sStart + (fPos - sp.fStart);
		return fPos === sp.fEnd ? sp.sEnd : -1;
	};
	while (hits.length <= limit && (match = pattern.exec(folded)) !== null) {
		const length = String(match[0] || '').length;
		if (!length) { pattern.lastIndex++; continue; }
		const sStart = locateStart(match.index), sEnd = locateEnd(match.index + length);
		if (sStart < 0 || sEnd <= sStart) continue;
		if (hidden) {
			while (cursor < hidden.length && hidden[cursor].end <= sStart) cursor++;
			if (cursor < hidden.length && hidden[cursor].start < sEnd) continue;
		}
		hits.push({ start: sStart, end: sEnd });
	}
	const overflow = hits.length > limit;
	if (overflow) hits.length = limit;
	return { hits, overflow };
}

function _rapierFindLiteralHits(textValue, queryValue, limit = Infinity, hidden = null) {
	const text = String(textValue == null ? '' : textValue);
	const query = String(queryValue == null ? '' : queryValue);
	if (!query) return { hits: [], overflow: false };
	if (!/[^\x00-\x7f]/.test(text) && !/[^\x00-\x7f]/.test(query)) {
		let pattern;
		try { pattern = new RegExp(_rapierEscapeRegExp(query), 'giu'); }
		catch (_) { pattern = new RegExp(_rapierEscapeRegExp(query), 'gi'); }
		return _rapierFindPatternHits(text, pattern, limit, hidden);
	}
	const foldedQuery = _rapierUnicodeFold(query);
	if (!foldedQuery) {
		let pattern;
		try { pattern = new RegExp(_rapierEscapeRegExp(query), 'giu'); }
		catch (_) { pattern = new RegExp(_rapierEscapeRegExp(query), 'gi'); }
		return _rapierFindPatternHits(text, pattern, limit, hidden);
	}
	let pattern;
	try { pattern = new RegExp(_rapierEscapeRegExp(foldedQuery), 'gu'); }
	catch (_) { pattern = new RegExp(_rapierEscapeRegExp(foldedQuery), 'g'); }
	return _rapierFindFoldedPatternHits(text, pattern, limit, hidden);
}

function _rapierEscapeRegExp(value) {
	return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export { _RAPIER_FOLD_MARKS, _RAPIER_FOLD_MAP, _RAPIER_FOLD_CHARS, _rapierUnicodeFold, _rapierFoldedTextMap, _rapierFindFoldedPatternHits, _rapierFindPatternHits, _rapierFindLiteralHits, _rapierEscapeRegExp };
