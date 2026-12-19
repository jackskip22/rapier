const graphemes = new Intl.Segmenter('und', {granularity: 'grapheme'});
const collator = new Intl.Collator('und', {numeric: true});

function locateGrapheme(text, at) {
  let radius = 64;
  while (true) {
    let from = Math.max(0, at - radius);
    if (from > 0 && (text.charCodeAt(from) & 0xfc00) === 0xdc00 && (text.charCodeAt(from - 1) & 0xfc00) === 0xd800) from--;
    while (from >= 2 && text.charCodeAt(from - 2) === 0xd83c && text.charCodeAt(from - 1) >= 0xdde6 && text.charCodeAt(from - 1) <= 0xddff) from -= 2;
    let to = Math.min(text.length, at + radius);
    if (to < text.length && (text.charCodeAt(to - 1) & 0xfc00) === 0xd800 && (text.charCodeAt(to) & 0xfc00) === 0xdc00) to++;
    const hit = graphemes.segment(text.slice(from, to)).containing(at - from);
    if (!hit) return {start: at, end: at};
    if ((hit.index === 0 && from > 0 || hit.index + hit.segment.length === to - from && to < text.length) && radius < text.length) {
      radius *= 4;
      continue;
    }
    return {start: from + hit.index, end: from + hit.index + hit.segment.length};
  }
}

export function graphemeStart(text, at) {
  if (at <= 0) return 0;
  if (at >= text.length) return text.length;
  if (text.charCodeAt(at) < 0x80 && text.charCodeAt(at - 1) < 0x80)
    return text.charCodeAt(at - 1) === 13 && text.charCodeAt(at) === 10 ? at - 1 : at;
  return locateGrapheme(text, at).start;
}

export function graphemeEnd(text, at) {
  if (at <= 0) return 0;
  if (at >= text.length) return text.length;
  if (text.charCodeAt(at) < 0x80 && text.charCodeAt(at - 1) < 0x80)
    return text.charCodeAt(at - 1) === 13 && text.charCodeAt(at) === 10 ? at + 1 : at;
  const {start, end} = locateGrapheme(text, at);
  return start === at ? at : end;
}

export const graphemeBoundary = (text, at) => Number.isSafeInteger(at) && at >= 0 && at <= text.length && graphemeStart(text, at) === at;

export const wholeGraphemeSpan = (text, start, end) => graphemeBoundary(text, start) && graphemeBoundary(text, end);

export function clipText(value, length) {
  const text = String(value == null ? '' : value);
  if (!(length > 0) || !text.length) return '';
  return text.length <= length ? text : text.slice(0, graphemeStart(text, Math.floor(length)));
}

export function clipCodePoints(text, maxPoints) {
  if (!(maxPoints > 0) || !text.length) return '';
  if (text.length <= maxPoints) return text;
  let points = 0, end = 0;
  for (const {segment} of graphemes.segment(text)) {
    let step = 0;
    for (const _ of segment) step++;
    if (points + step > maxPoints) break;
    points += step;
    end += segment.length;
  }
  return text.slice(0, end);
}

export function findWholeMatches(text, query, {start = 0, end = text.length, caseSensitive = true, limit = Infinity, accept} = {}) {
  const found = [];
  if (!query || !(limit > 0) || start > end) return found;
  if (!caseSensitive) {
    const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
    pattern.lastIndex = start;
    for (let match; (match = pattern.exec(text)) && match.index < end;) {
      const row = {start: match.index, end: match.index + match[0].length};
      if (row.end > end) break;
      if (!wholeGraphemeSpan(text, row.start, row.end)) {
        pattern.lastIndex = match.index + (text.codePointAt(match.index) > 0xffff ? 2 : 1);
        continue;
      }
      if (!accept || accept(row)) {
        found.push(row);
        if (found.length >= limit) break;
      }
      if (!match[0].length) pattern.lastIndex = match.index + (text.codePointAt(match.index) > 0xffff ? 2 : 1);
    }
  } else {
    let at = start;
    while (at <= end) {
      const hit = text.indexOf(query, at);
      if (hit < 0 || hit + query.length > end) break;
      const row = {start: hit, end: hit + query.length};
      if (!wholeGraphemeSpan(text, row.start, row.end)) {
        at = hit + (text.codePointAt(hit) > 0xffff ? 2 : 1);
        continue;
      }
      if (!accept || accept(row)) {
        found.push(row);
        if (found.length >= limit) break;
      }
      at = hit + Math.max(1, query.length);
    }
  }
  return found;
}

export const compareNames = (a, b) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
