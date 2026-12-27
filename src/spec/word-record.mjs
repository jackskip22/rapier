// SPDX-License-Identifier: MIT
import {markdownParser, markdownBodyOffset} from './md-assets.mjs';
import {commentDigest, commentSplices, commentThreads, parseComments, serializeComments} from './md-comments.mjs';
import {readDocumentSettings, titleSplices} from './document-settings.mjs';
import {WORD_SIDECAR_OPEN, isWordSidecarBlock} from './word-sidecar.mjs';

export const encodeWordRecord = record => JSON.stringify(record).replace(/[<>&-]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

export function alignedText(a, b) {
  const kept = new Int32Array(a.length).fill(-1), split = text => {
    const parts = []; let at = 0;
    for (const part of text.split(/[\u2029\n]/)) { parts.push({part, words: part.replace(/[ \t\u00a0]+/g, ' ').trim(), at}); at += part.length + 1; }
    return parts;
  };
  const pa = split(a), pb = split(b);
  const pair = (from, to, start, end) => {
    const x = a.slice(from, to), y = b.slice(start, end);
    let head = 0, tail = 0;
    while (head < x.length && head < y.length && x[head] === y[head]) kept[from + head] = start + head++;
    while (tail < x.length - head && tail < y.length - head && x[x.length - 1 - tail] === y[y.length - 1 - tail]) { tail++; kept[to - tail] = end - tail; }
    for (const [i, j] of editPairs(x.slice(head, x.length - tail), y.slice(head, y.length - tail), 512)) kept[from + head + i] = start + head + j;
  };
  const anchor = key => {
    for (let span = 1; span <= 32; span++) for (let p = 0; p <= span; p++) {
      const q = span - p;
      if (i + p < pa.length && j + q < pb.length && pa[i + p].words && pa[i + p][key] === pb[j + q][key]) return [i + p, j + q];
    }
    return null;
  };
  const blanks = (rows, at) => { let end = at + 1; while (end < rows.length && !rows[end].part) end++; return end - at; };
  let i = 0, j = 0;
  while (i < pa.length || j < pb.length) {
    const line = i < pa.length && j < pb.length, exact = line && pa[i].part === pb[j].part;
    const same = line && !exact && pa[i].words === pb[j].words && blanks(pa, i) === blanks(pb, j);
    let next = exact || same && pa[i].words ? null : anchor('part');
    if (exact || !next && same) {
      pair(pa[i].at, pa[i].at + pa[i].part.length + 1, pb[j].at, pb[j].at + pb[j].part.length + 1); i++; j++; continue;
    }
    next ||= anchor('words') || [pa.length, pb.length];
    pair(pa[i]?.at ?? a.length, next[0] < pa.length ? pa[next[0]].at : a.length, pb[j]?.at ?? b.length, next[1] < pb.length ? pb[next[1]].at : b.length);
    [i, j] = next;
  }
  return kept;
}

export function editPairs(a, b, limit) {
  const n = a.length, m = b.length, max = Math.min(n + m, limit), off = max + 1, trace = [], v = new Int32Array(2 * max + 3);
  if (!n || !m) return [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || k !== d && v[off + k - 1] < v[off + k + 1] ? v[off + k + 1] : v[off + k - 1] + 1, y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[off + k] = x;
      if (x < n || y < m) continue;
      const pairs = [];
      for (let step = d; step >= 0; step--) {
        const w = trace[step], at = x - y;
        const back = at === -step || at !== step && w[off + at - 1] < w[off + at + 1] ? at + 1 : at - 1;
        const px = w[off + back], py = px - back;
        while (x > px && y > py) pairs.push([--x, --y]);
        x = px; y = py;
      }
      return pairs;
    }
  }
  return [];
}

export function wordRange(from, to, map, length) {
  const start = from === map.length ? length : map[from], end = to === 0 ? 0 : map[to - 1] + 1;
  if (from === to) {
    if (start >= 0 && (from === 0 || end === start)) return [start, start];
    return null;
  }
  if (start < 0 || end - start !== to - from) return null;
  for (let i = from; i < to; i++) if (map[i] !== start + i - from) return null;
  return [start, end];
}

export const changeOf = id => id.replace(/~\d+$/, '');
export function standingChanges(changes, was, now) {
  const map = alignedText(was, now), result = [], ids = new Set(changes.map(row => row.id)); let floor = 0;
  for (const row of changes) {
    const add = (from, to, before) => { from = Math.max(from, floor); to = Math.max(to, from); if (from === to && !before) return; floor = to; parts.push({...row, from, to, before}); }, parts = [];
    const range = row.conflict === true ? null : wordRange(row.from, row.to, map, now.length);
    if (row.conflict === true) { result.push(row); continue; }
    if (range && range[0] >= floor) { floor = range[1]; result.push({...row, from: range[0], to: range[1]}); continue; }
    for (let i = row.from; i < row.to; i++) if (map[i] >= 0) {
      const from = i; while (i + 1 < row.to && map[i + 1] === map[i] + 1) i++;
      add(map[from], map[i] + 1, parts.length ? '' : row.before);
    }
    if (!parts.length && row.before) {
      let left = row.from, stands = false; const end = was.indexOf('\n', row.to), last = end < 0 ? was.length : end;
      for (let i = was.lastIndexOf('\n', row.from - 1) + 1; i < last && !stands; i++) stands = map[i] >= 0 && /\S/.test(was[i]);
      while (left > 0 && map[left - 1] < 0) left--;
      if (stands) add(left ? map[left - 1] + 1 : 0, left ? map[left - 1] + 1 : 0, row.before);
    }
    parts.forEach((part, n) => { if (!n) return; for (let at = 2; ids.has(part.id); at++) part.id = changeOf(row.id) + '~' + at; ids.add(part.id); });
    result.push(...parts);
  }
  return result;
}

const WORD = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}])[\p{L}\p{N}\p{M}])+/gu;
const LOOK = /^<\/?[a-z][a-z0-9]*(?:\s+(?:style|align|valign|class|width|height|colspan|rowspan|dir|start|type)="[^"]*")*\s*\/?>$/i;
const TAGGED = /(?<=^[ \t>]*)\d{1,9}[.)](?=[ \t])|<!--[\s\S]*?-->|<\/?[a-zA-Z][^<>]*>|\]\((?:[^()\s]|\([^()\s]*\))*(?:[ \t]+"[^"\n]*")?\)/gm;
const SYNTAX = /[\uf8f0\uf8f1\r_*~`#>|\\[\]()!<\-+:=$^]/;

const ALONE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u, LETTER = /[\p{L}\p{N}\p{M}\ud800-\udfff]/u;
const edge = (text, at) => { const a = text[at - 1], b = text[at]; return !a || !b || !LETTER.test(a) || !LETTER.test(b) || ALONE.test(a) || ALONE.test(b); };
const breaks = c => c === '\n' || c === '\u2029';

function standing(before, now, syntax) {
  const keep = new Uint8Array(before.length).fill(1), most = Math.min(before.length, now.length);
  let head = 0, tail = 0;
  while (head < most && before[head] === now[head]) head++;
  if (head === before.length && head === now.length) return keep;
  while (head && !breaks(before[head - 1])) head--;
  while (tail < most - head && before[before.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
  while (tail && !breaks(before[before.length - tail])) tail--;
  if (tail) tail--;
  const stop = before.length - tail; now = now.slice(head, now.length - tail);
  const map = alignedText(before.slice(head, stop), now), to = i => map[i - head];
  const tags = syntax ? [...before.slice(head, stop).matchAll(TAGGED)].map(hit => [head + hit.index, head + hit.index + hit[0].length, LOOK.test(hit[0]), /^\d/.test(hit[0])]) : [];
  for (let from = head; from < stop;) {
    let end = from; while (end < stop && !breaks(before[end])) end++;
    const at = to(from), size = end - from; let same = size > 0 && at >= 0 && (!at || breaks(now[at - 1])) && (at + size >= now.length || breaks(now[at + size]));
    for (let i = from + 1; same && i < end; i++) same = to(i) === at + i - from;
    if (size && !same) {
      for (let i = from; i < end; i++) keep[i] = to(i) >= 0 || before[i] === '\ufffc' || syntax && SYNTAX.test(before[i]) ? 1 : 0;
      let words = 0, had = 0;
      for (const hit of before.slice(from, end).matchAll(WORD)) {
        const first = from + hit.index, last = first + hit[0].length, there = to(first); let whole = there >= 0 && edge(now, there) && edge(now, there + last - first);
        for (let i = first + 1; whole && i < last; i++) whole = to(i) === there + i - first;
        keep.fill(whole ? 1 : 0, first, last); words += whole ? 1 : 0; had++;
      }
      if (had && !words) keep.fill(0, from, end);
    }
    from = end + 1;
  }
  for (const [first, last, look, number] of tags) {
    if (number) { let i = last; while (i < stop && !breaks(before[i]) && !(keep[i] && /\S/.test(before[i]))) i++; keep.fill(i < stop && !breaks(before[i]) ? 1 : 0, first, last); continue; }
    let whole = true; for (let i = first; whole && i < last; i++) whole = to(i) >= 0; if (!whole) keep.fill(look ? 1 : 0, first, last); }
  return keep;
}

function plainParagraphs(body) {
  const rows = [], add = text => { if (text.trim()) rows.push(text); };
  for (const token of markdownParser().parse(body.slice(markdownBodyOffset(body)), {})) {
    if (token.type === 'inline') add((token.children || []).map(child => child.type === 'softbreak' || child.type === 'hardbreak' ? '\n' : child.type === 'html_inline' ? /^<br\b/i.test(child.content) ? '\n' : '' : child.type === 'image' || /^math/.test(child.type) ? '\ufffc' : child.content).join(''));
    else if (/^math/.test(token.type)) add('\ufffc');
    else if (token.type === 'html_block') token.content.replace(/<!--[\s\S]*?-->/g, '').replace(/<br\b[^>]*>/gi, '\n').replace(/<\/?(?:a|abbr|b|big|cite|code|del|em|font|i|ins|kbd|mark|q|s|samp|small|span|strike|strong|sub|sup|tt|u|var)\b[^>]*>/gi, '')
      .replace(/<img\b[^>]*>/gi, '\ufffc').split(/<[^>]*>/).forEach(text => add(text.replace(/&(amp|lt|gt|quot|nbsp|#39);/g, (_, name) => ({amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ', '#39': "'"})[name])));
    else if (token.content) add(token.content.replace(/\n$/, ''));
  }
  return rows;
}
const wordsOf = text => (text.match(WORD) || []).join('\n'), has = text => text.match(WORD) !== null;
function standingWords(before, now, map, skipped = []) {
  const words = []; let floor = 0;
  for (const hit of before.matchAll(WORD)) {
    const from = hit.index, to = from + hit[0].length, at = map[from];
    if (at < floor || !edge(now, at) || !edge(now, at + to - from) || skipped.some(([a, b]) => from < b && to > a)) continue;
    let whole = true;
    for (let i = from + 1; whole && i < to; i++) whole = map[i] === at + i - from;
    if (whole) { words.push({from, to, at, end: at + to - from}); floor = at + to - from; }
  }
  return words;
}

function paragraphsNow(rows, body) {
  const texts = plainParagraphs(body), now = texts.join('\u2029'), before = rows.map(row => row.text).join('\u2029'), map = alignedText(before, now);
  const starts = []; let at = 0;
  for (const row of rows) { starts.push(at); at += row.text.length + 1; }
  const words = standingWords(before, now, map), back = new Int32Array(now.length + 1).fill(-1), owns = new Int32Array(now.length + 1).fill(-1);
  for (let i = 0; i < map.length; i++) if (map[i] >= 0) back[map[i]] = i;
  let index = 0;
  for (const word of words) { while (index + 1 < rows.length && starts[index + 1] <= word.from) index++; owns.fill(index, word.at, word.end); }
  const same = text => text.replace(/[\s\u00a0\ufffc]+/g, ' ').trim(), result = [], said = [];
  let start = 0, next = 0;
  for (const text of texts) {
    const count = new Map();
    for (let i = start; i < start + text.length; i++) if (owns[i] >= 0) count.set(owns[i], (count.get(owns[i]) || 0) + 1);
    if (has(text)) said.push({text, start, owner: [...count].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? -1});
    start += text.length + 1;
  }
  for (let i = 0; i < said.length; i++) if (said[i].owner < 0) {
    let end = i; while (end < said.length && said[end].owner < 0) end++;
    const lost = []; for (let k = i ? said[i - 1].owner + 1 : 0; k < (said[end]?.owner ?? rows.length); k++) if (has(rows[k].text)) lost.push(k);
    if (lost.length === end - i) lost.forEach((k, n) => { said[i + n].owner = k; });
    i = end;
  }
  for (const {text, start, owner} of said) {
    if (owner < 0) { result.push({text, pr: '', runs: [], added: true}); continue; }
    for (; next < owner; next++) if (!has(rows[next].text)) result.push(rows[next]);
    next = Math.max(next, owner + 1);
    const row = rows[owner];
    if (same(row.text) === same(text)) { result.push(row); continue; }
    const runs = []; let run = row.runs[0];
    for (let i = 0; i < text.length && run; i++) {
      const place = back[start + i] - starts[owner];
      if (place >= 0 && place < row.text.length) run = row.runs.find(one => one.from <= place && place < one.to) || run;
      if (runs.at(-1)?.pr === run.pr) runs.at(-1).to = i + 1; else runs.push({from: i, to: i + 1, pr: run.pr});
    }
    result.push({...row, text, runs});
  }
  for (; next < rows.length; next++) if (!has(rows[next].text)) result.push(rows[next]);
  return result;
}

const DOTS = {'\uf8f0': 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  '\uf8f1': 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxIiBoZWlnaHQ9IjEiLz4='};
const dotted = text => text.replace(/[\uf8f0-\uf8f2]/g, '').replace(/data:image\/([\w.+-]+);base64,[A-Za-z0-9+/]+={0,2}/g, (_, kind) => kind === 'svg+xml' ? '\uf8f1' : '\uf8f0');
const undotted = text => text.replace(/[\uf8f0\uf8f1]/g, dot => DOTS[dot]);

const NEW = '<!--+ ', ADDED = /<!--\+ ([^<>]*?) -->/g;
function sourceNow(source, body) {
  const before = dotted(source), now = dotted(body), map = alignedText(before, now), keep = standing(before, now, true);
  const bare = now.replace(TAGGED, tag => tag.replace(/[^\n]/g, '\uf8f2')), tags = [...before.matchAll(TAGGED)].map(hit => [hit.index, hit.index + hit[0].length]);
  const words = standingWords(before, bare, map, tags), offset = markdownBodyOffset(before);
  const say = text => text.replace(new RegExp(SYNTAX.source, 'g'), '\uf8f2').replace(/[ \t\uf8f2]*\uf8f2[ \t\uf8f2]*/g, (marks, at, all) =>
    /[ \t]/.test(marks) || at && at + marks.length < all.length && LETTER.test(all[at - 1]) && LETTER.test(all[at + marks.length]) ? ' ' : '').replace(/[ \t]+/g, ' ');
  const puts = new Map(), put = (at, text, own = false) => { if (has(text)) puts.set(at, [...(puts.get(at) || []), [text, own]]); };
  const clear = (from, to) => { for (let i = from; i < to; i++) if (!/\s/.test(before[i]) && !SYNTAX.test(before[i]) && !tags.some(([a, b]) => i >= a && i < b)) keep[i] = 0; };
  const startOf = at => before.lastIndexOf('\n', at - 1) + 1, endOf = at => { const end = before.indexOf('\n', at); return end < 0 ? before.length : end; };
  const closeOf = at => endOf(at) - (/(?:[ \t]*<!--(?!\+)(?:(?!-->).)*-->)*[ \t\r]*$/.exec(before.slice(at, endOf(at)))?.[0].length || 0);
  const place = (from, to, other) => { for (const hit of before.slice(from, to).matchAll(WORD)) if (!keep[from + hit.index] && !tags.some(([a, b]) => from + hit.index >= a && from + hit.index < b)) return from + hit.index; return other; };
  for (let k = 0; k <= words.length; k++) {
    const one = words[k - 1], two = words[k], text = bare.slice(one ? one.end : 0, two ? two.at : bare.length);
    if (!has(text)) continue;
    if (one && two && startOf(one.from) === startOf(two.from)) {
      clear(one.to, two.from);
      const line = one.from < offset || /^\s*[<|]/.test(before.slice(startOf(one.from), one.from));
      put(place(one.to, two.from, one.to), text.split('\n').map(say).filter((part, i, all) => has(part) || !i || i === all.length - 1).join(line ? ' ' : '\n\n'));
      continue;
    }
    const rows = text.split('\n'), tail = one ? rows.shift() : '', lead = two && rows.length ? rows.pop() : '';
    if (one && has(tail)) { clear(one.to, endOf(one.to)); put(place(one.to, endOf(one.to), one.to), say(tail)); }
    const lines = say(rows.join(' ')).trim();
    if (has(lines)) put(one && one.from >= offset ? closeOf(one.to) : offset, NEW + lines + ' -->', true);
    if (two && has(lead)) { clear(startOf(two.from), two.from); put(place(startOf(two.from), two.from, two.from), say(lead)); }
  }
  const standingAt = new Map(words.map(word => [word.from, word]));
  let out = '', owed = false;
  const write = text => { if (owed && LETTER.test(text[0])) out += ' '; owed = false; out += text; };
  for (let i = 0; i <= before.length; i++) {
    for (const [text, own] of puts.get(i) || []) {
      if (own) { out += !out || out.endsWith('\n') ? text + '\n\n' : ' ' + text; owed = false; continue; }
      write(!out || /\s$/.test(out) || SYNTAX.test(out.at(-1)) ? text.trimStart() : text); owed = /\s$/.test(out); out = out.trimEnd() + (owed && !has(text) ? ' ' : '');
    }
    const word = standingAt.get(i);
    if (word) { write(before.slice(word.from, word.to)); i = word.to - 1; }
    else if (i < before.length && keep[i]) write(before[i]);
  }
  out = out.replace(/\n{3,}/g, '\n\n');
  const said = text => wordsOf(plainParagraphs(text.replace(ADDED, ' $1 ')).join('\n'));
  return undotted(said(out) === said(now) ? out : now);
}

function quoteNow(anchor, body) {
  if (anchor.kind === 'document' || anchor.status === 'attached' || !anchor.quote) return anchor;
  const told = /^(target_\w+) /.exec(anchor.reason || '')?.[1];
  if (told) anchor = {...anchor, reason: told};
  if (anchor.reason === 'target_deleted') return {...anchor, quote: '', exact: commentDigest(''), end: anchor.start};
  const words = [...anchor.quote.matchAll(WORD)], stands = text => { for (let at = body.indexOf(text); at >= 0; at = body.indexOf(text, at + 1)) if (edge(body, at) && edge(body, at + text.length)) return true; return false; };
  let quote = stands(anchor.quote) ? anchor.quote : '';
  for (let size = words.length; size > 1 && !quote; size--) for (let i = 0; i + size <= words.length && !quote; i++) {
    const end = words[i + size - 1], text = anchor.quote.slice(words[i].index, end.index + end[0].length);
    if (stands(text)) quote = text;
  }
  return quote === anchor.quote ? anchor : {...anchor, quote, exact: commentDigest(quote), end: anchor.start + quote.length};
}

export function wordRecordLast(source) {
  const at = source.lastIndexOf('\n\n' + WORD_SIDECAR_OPEN), close = at < 0 ? -1 : source.indexOf('\n-->', at), stop = close + 4;
  if (close < 0 || !source.slice(stop).trim()) return source;
  const word = source.slice(at + 2, stop) + '\n', offset = markdownBodyOffset(source), line = source.slice(offset, at + 2).split('\n').length - 1;
  if (at + 2 < offset || !isWordSidecarBlock(word) || !markdownParser().parse(source.slice(offset), {}).some(token => token.type === 'html_block' && !token.level && token.map[0] === line)) return source;
  const behind = source.slice(stop).trim(), rows = [{pos: at, removed: source.slice(at, source.indexOf(behind, stop)), inserted: source[at - 1] === '\n' ? '\n' : '\n\n'}];
  let next = source.slice(0, at) + rows[0].inserted + source.slice(at + rows[0].removed.length);
  rows.push({pos: next.length, removed: '', inserted: (next.endsWith('\n') ? '\n' : '\n\n') + word}); next += rows[1].inserted;
  for (const row of commentSplices(source, rows)) next = next.slice(0, row.pos) + row.inserted + next.slice(row.pos + row.removed.length);
  return next;
}

let last = null;
export function withoutTakenOut(given) {
  if (last?.source === given) return last.clean;
  const source = wordRecordLast(given), parsed = parseComments(source), {record} = parsed, threads = record ? commentThreads(source, parsed) : [];
  const write = (text, rows) => { const at = parseComments(text).record; return text.slice(0, at.start) + serializeComments(rows, text.slice(0, at.start) + text.slice(at.end)) + text.slice(at.end); };
  let clean = source, rows = threads;
  if (record) {
    const from = source.lastIndexOf('\n\n' + WORD_SIDECAR_OPEN), page = source.slice(0, record.start) + '\n' + source.slice(record.end, from > record.end ? from : from < 0 ? undefined : record.end);
    rows = threads.map(thread => { const anchor = quoteNow(thread.anchor, page); return anchor === thread.anchor ? thread : {...thread, anchor}; });
    if (rows.some((thread, i) => JSON.stringify(thread.anchor) !== JSON.stringify(parsed.threads[i].anchor))) clean = write(clean, rows);
  }
  const bound = recordNow(clean, parseComments(clean));
  if (record && bound !== clean) clean = write(bound, rows); else clean = bound;
  last = {source: given, clean};
  return clean;
}
function recordNow(source, {record: comments}) {
  const at = source.lastIndexOf('\n\n' + WORD_SIDECAR_OPEN);
  if (at < 0 || !isWordSidecarBlock(source.slice(at + 2))) return source;
  const tail = source.slice(at + 2), whole = source.slice(0, at), end = tail.lastIndexOf('\n-->');
  let record;
  try { record = JSON.parse(tail.slice(WORD_SIDECAR_OPEN.length, end)); } catch { return source; }
  const body = comments && comments.end <= at ? whole.slice(0, comments.start) + whole.slice(comments.end) : whole;
  const next = {...record}, style = record?.style, review = record?.review;
  if (typeof style?.source === 'string' && Array.isArray(style.paragraphs) && style.source !== body) {
    next.style = {...style, source: sourceNow(style.source, body), paragraphs: paragraphsNow(style.paragraphs, body)};
  }
  const sumless = text => text.replace(/(<!-- md-comments:v1 \{"body":")[^"]*/, '$1');
  if (typeof review?.source === 'string' && Array.isArray(review.changes) && sumless(review.source) !== sumless(whole)) {
    const now = sumless(whole);
    next.review = {source: now, changes: standingChanges(review.changes, review.source, now)};
  }
  return next.style === record.style && next.review === record.review ? source : source.slice(0, at + 2) + WORD_SIDECAR_OPEN + encodeWordRecord(next) + tail.slice(end);
}

export function titledAsShown(given) {
  const source = wordRecordLast(given);
  const at = source.lastIndexOf('\n\n' + WORD_SIDECAR_OPEN), title = readDocumentSettings(source).title;
  if (at < 0 || !title || !isWordSidecarBlock(source.slice(at + 2))) return source;
  let opened;
  try { opened = JSON.parse(source.slice(at + 2 + WORD_SIDECAR_OPEN.length, source.lastIndexOf('\n-->'))).style?.source; } catch { return source; }
  const plain = text => text.replace(/\s+/g, ' ').trim(), body = source.slice(0, at);
  if (typeof opened !== 'string' || readDocumentSettings(opened).title !== title || plain(plainParagraphs(body).join(' ')).includes(plain(title))) return source;
  const tokens = markdownParser().parse(body.slice(markdownBodyOffset(body)), {}), head = tokens.findIndex((token, i) => token.type === 'heading_open' && plain(tokens[i + 1]?.children?.map(child => child.type === 'text' || child.type === 'code_inline' ? child.content : ' ').join('') || ''));
  const heading = head < 0 ? null : plain(tokens[head + 1].children.map(child => child.type === 'text' || child.type === 'code_inline' ? child.content : ' ').join(''));
  let next = source; const rows = titleSplices(source, heading);
  for (const row of [...rows, ...commentSplices(source, rows)]) next = next.slice(0, row.pos) + row.inserted + next.slice(row.pos + row.removed.length);
  return next;
}
