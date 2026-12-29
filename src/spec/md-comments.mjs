// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Jack Skipworth. See LICENSE-MIT.
import {ensureMarkdownParser} from './md-parser-runtime.mjs';
import {markdownParser, markdownBodyOffset, documentAssets, parseAssets, projectImageDefinitions, eachBlockWindow} from './md-assets.mjs';
import {isWordSidecarBlock, wordRecordAt} from './word-sidecar.mjs';
import {_rapierTransformSplices as transformSplices} from '../kit/ledger/journal-records.mjs';
import {canonicalJSON} from '../kit/ledger/data.mjs';

export const MARKER = '<!-- md-comments:v1 ';
const int = value => Number.isSafeInteger(value) && value >= 0;
const plain = value => !!value && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value, required, optional = []) => plain(value) && required.every(key => Object.hasOwn(value, key)) &&
  Object.keys(value).every(key => required.includes(key) || optional.includes(key));
const id = value => typeof value === 'string' && value.length <= 128 && /^[A-Za-z0-9_-]+$/.test(value);
const text = value => typeof value === 'string' && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\uD800-\uDFFF]/u.test(value);

const SOURCE_CHANGED = 'source_changed_without_history';
const FIRST = 16777619, SECOND = 2246822519;
export const emptyHash = () => ({length: 0, first: 0, second: 0, firstPower: 1, secondPower: 1});

export function hashText(text) {
  let first = 0, second = 0, firstPower = 1, secondPower = 1;
  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at) + 1;
    first = (Math.imul(first, FIRST) + code) >>> 0;
    second = (Math.imul(second, SECOND) + code) >>> 0;
    firstPower = Math.imul(firstPower, FIRST) >>> 0;
    secondPower = Math.imul(secondPower, SECOND) >>> 0;
  }
  return {length: text.length, first, second, firstPower, secondPower};
}

export function foldHash(left, right) {
  return {length: left.length + right.length,
    first: (Math.imul(left.first, right.firstPower) + right.first) >>> 0,
    second: (Math.imul(left.second, right.secondPower) + right.second) >>> 0,
    firstPower: Math.imul(left.firstPower, right.firstPower) >>> 0,
    secondPower: Math.imul(left.secondPower, right.secondPower) >>> 0};
}

export const digest = hash => 'p1:' + hash.length + ':' + hash.first + ':' + hash.second;
export const commentBodyDigest = text => digest(hashText(text));
export function validCommentTimestamp(value) {
  return value === null || Number.isSafeInteger(value) && value >= -62167219200000 && value <= 253402300799999;
}

export function validCommentDate(value) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))?$/.exec(value);
  if (!match) return false;
  const [, year, month, day, hour, minute, second, zoneHour, zoneMinute] = match.map((part, index) => index ? Number(part) : part);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1] && hour <= 23 && minute <= 59 && second <= 59 &&
    (match[7] === undefined || zoneHour <= 14 && zoneMinute <= 59 && (zoneHour !== 14 || zoneMinute === 0));
}

export function commentDigest(value) {
  let fnv = 0x811c9dc5, a = 1, b = 0;
  for (let offset = 0; offset < value.length; offset += 4096) {
    const end = Math.min(value.length, offset + 4096);
    for (let index = offset; index < end; index++) {
      const code = value.charCodeAt(index);
      fnv = Math.imul(fnv ^ code, 16777619); a += code; b += a;
    }
    a %= 65521; b %= 65521;
  }
  return `${value.length}:${fnv >>> 0}:${((b << 16) | a) >>> 0}`;
}

export function validAnchor(anchor) {
  if (!exactKeys(anchor, ['kind', 'status'], ['start', 'end', 'exact', 'quote', 'objectId', 'reason'])) return false;
  if (!['document', 'text', 'image', 'drawing'].includes(anchor.kind) || !['attached', 'stale'].includes(anchor.status)) return false;
  if (anchor.kind !== 'document' && (!int(anchor.start) || !int(anchor.end) || anchor.end < anchor.start || !text(anchor.exact) || !text(anchor.quote))) return false;
  return (anchor.objectId === undefined || anchor.kind === 'drawing' && id(anchor.objectId)) &&
    (anchor.reason === undefined || text(anchor.reason));
}

export function validData(data) {
  if (!exactKeys(data, ['body', 'threads']) || !text(data.body) || !Array.isArray(data.threads)) return false;
  const threadIds = new Set(), messageIds = new Set();
  return data.threads.every(thread => {
    if (!exactKeys(thread, ['id', 'anchor', 'resolved', 'messages']) || !id(thread.id) || threadIds.has(thread.id) ||
        !validAnchor(thread.anchor) || typeof thread.resolved !== 'boolean' || !Array.isArray(thread.messages) || !thread.messages.length) return false;
    threadIds.add(thread.id);
    const localMessageIds = new Set(thread.messages.map(message => message?.id));
    const validMessages = thread.messages.every((message, index) => {
      if (!exactKeys(message, ['id', 'text', 'author', 'createdAt'], ['recipient', 'date', 'replyTo']) || !id(message.id) || messageIds.has(message.id) ||
          !text(message.text) || !validCommentTimestamp(message.createdAt) ||
          message.date !== undefined && !validCommentDate(message.date) ||
          !exactKeys(message.author, ['kind', 'name']) ||
          !['human', 'agent', 'system'].includes(message.author.kind) || !text(message.author.name) ||
          (message.recipient !== undefined && !text(message.recipient)) || (message.replyTo !== undefined &&
            (!index || !id(message.replyTo) || message.replyTo === message.id || !localMessageIds.has(message.replyTo)))) return false;
      messageIds.add(message.id); return true;
    });
    if (!validMessages) return false;
    const parents = new Map(thread.messages.map(message => [message.id, message.replyTo])), finished = new Set();
    for (const message of thread.messages) {
      const seen = new Set(); let at = message.id;
      while (at !== undefined && !finished.has(at)) {
        if (seen.has(at)) return false;
        seen.add(at); at = parents.get(at);
      }
      for (const id of seen) finished.add(id);
    }
    return true;
  });
}

export function commentProjectionParts(raw) {
  const opening = /^(<!-- md-comments:v1 [^\r\n]*? -->)(?=\r|\n|$)/.exec(raw)?.[1];
  if (!opening) return null;
  let data;
  try { data = JSON.parse(opening.slice(MARKER.length, -4)); } catch { return null; }
  if (!validData(data)) return null;
  if (opening !== raw) return null;
  return {parts: [opening]};
}

export function commentSourceRange(anchor, parsed) {
  if (anchor.kind === 'document' || anchor.status !== 'attached') return null;
  const at = (value, start) => parsed.record && (value > parsed.record.start || start && value === parsed.record.start) ? value + parsed.record.raw.length : value;
  return {start: at(anchor.start, true), end: at(anchor.end, false)};
}

export function commentAnchor(kind, start, end, source, parsed, objectId) {
  if (kind === 'document') return {kind, status: 'attached'};
  const record = parsed.record;
  if (!int(start) || !int(end) || end <= start || end > source.length ||
      record && start < record.end && record.start < end) throw new TypeError('comment_anchor_invalid');
  const at = value => record && value >= record.end ? value - record.raw.length : value;
  const selected = source.slice(start, end), exact = commentDigest(selected), quote = Array.from(selected).slice(0, 256).join('');
  const whole = source.slice(0, source.length), body = record ? whole.slice(0, record.start) + whole.slice(record.end) : whole;
  const near = nearOf((from, to) => body.slice(from, to), body.length, at(start), at(end));
  const stop = body.indexOf('\n', at(start)), line = body.slice(body.lastIndexOf('\n', at(start) - 1) + 1, stop < 0 ? body.length : stop);
  const alone = onePlace(body, quote, exact, end - start, near) === at(start) && body.indexOf(line) === body.lastIndexOf(line);
  return {kind, status: 'attached', start: at(start), end: at(end), exact, quote,
    ...(objectId ? {objectId} : {}), ...(alone ? {reason: 'near:' + near} : {})};
}

function unseenUntil(body, at) {
  const line = body.lastIndexOf('\n', at - 1) + 1;
  if (at && /^ {0,3}\[(?!\^)[^\]\n]{1,999}\]:/.test(body.slice(line, line + 1024))) {
    const end = body.indexOf('\n', at);
    return end < 0 ? body.length : end;
  }
  let start = at;
  while (start > line && !/\s/.test(body[start - 1])) start--;
  const run = body.slice(start, at), address = Math.max(run.lastIndexOf(']('), run.lastIndexOf('://'));
  if (address >= 0 && !/[)>|"]/.test(run.slice(address + 2))) {
    const stop = /[\s)>|"]/g; stop.lastIndex = at + 1;
    return stop.exec(body)?.index ?? body.length;
  }
  const open = at ? body.lastIndexOf('<', at - 1) : -1;
  if (open < 0) return 0;
  const note = body.lastIndexOf('<!--', open), noteEnd = note < 0 ? -1 : body.indexOf('-->', note), close = body.indexOf('>', open);
  if (noteEnd >= at) return noteEnd + 3;
  return close >= at && /[a-z/]/i.test(body[open + 1]) && !/\n\s*\n/.test(body.slice(open, close)) ? close + 1 : 0;
}

const NEAR = /(?:^| )near:([0-9a-z]+\.[0-9a-z]+)$/;
const REACH = 96, PARAGRAPH = /\r?\n[ \t]*\r?\n/;
const small = value => Number(commentDigest(value).split(':')[1]).toString(36);
function nearOf(slice, length, start, end) {
  const before = slice(Math.max(0, start - REACH), start).split(PARAGRAPH).at(-1).replace(/\s+/g, ' ');
  const after = slice(end, Math.min(length, end + REACH)).split(PARAGRAPH)[0].replace(/\s+/g, ' ');
  return small((before.match(/[^ ]+ ?/g) || []).slice(-2).join('').slice(-32)) + '.' +
    small((after.match(/ ?[^ ]+/g) || []).slice(0, 2).join('').slice(0, 32));
}

function onePlace(body, quote, exact, length, near) {
  const slice = (from, to) => body.slice(from, to);
  let found = -1, tries = 0, at = quote ? body.indexOf(quote, markdownBodyOffset(body)) : -1;
  while (at >= 0) {
    if (++tries > 2000) return -1;
    const unseen = unseenUntil(body, at), end = at + length;
    if (!unseen && nearOf(slice, body.length, at, end) === near && commentDigest(body.slice(at, end)) === exact) {
      if (found >= 0) return -1;
      found = at;
    }
    at = body.indexOf(quote, Math.max(at + 1, unseen));
  }
  return found;
}

export function remarkComment(anchor, slice, length, before = anchor) {
  if (anchor.status !== 'attached') {
    const words = LOST.test(anchor.reason || '') ? lengthOf(anchor) : 0, size = anchor.end - anchor.start;
    if (!words || !size || size > words + REACH) return anchor;
    const there = slice(anchor.start, anchor.end), at = there.length - there.trimStart().length;
    if (!there.trim() || there.slice(at + words).trim() || commentDigest(slice(anchor.start + at, anchor.start + at + words)) !== anchor.exact) return anchor;
    anchor = placed(anchor, anchor.start + at);
  } else if (before.status !== 'attached' && LOST.test(before.reason || '') && Number.parseInt(CUT.exec(before.reason)?.[1], 36) < SHORT &&
      !(anchor.start >= before.start && anchor.start <= before.end)) {
    const body = slice(0, length), first = body.indexOf(before.quote);
    if (first !== anchor.start || body.lastIndexOf(before.quote) !== first) return {...before, start: anchor.start, end: anchor.start};
  }
  if (!NEAR.test(anchor.reason || '')) return anchor;
  const reason = 'near:' + nearOf(slice, length, anchor.start, anchor.end);
  return reason === anchor.reason ? anchor : {...anchor, reason};
}

export function findCommentWords(anchor, body, record, present) {
  if (anchor.kind === 'document' || anchor.status !== 'attached' && !anchor.reason?.startsWith(SOURCE_CHANGED)) return anchor;
  const near = NEAR.exec(anchor.reason || '')?.[1], length = anchor.end - anchor.start;
  const unplaced = {...anchor, status: 'stale', reason: near ? SOURCE_CHANGED + ' near:' + near : SOURCE_CHANGED};
  const found = near ? onePlace(body, anchor.quote, anchor.exact, length, near) : -1, end = found + length;
  if (found < 0 || record && found < record.start && end > record.start) return unplaced;
  const placed = {...anchor, status: 'attached', reason: 'near:' + near, start: found, end};
  return present(placed) ? placed : unplaced;
}

export function serializeComments(threads, body) {
  return encodeCommentRecord(threads, commentBodyDigest(body));
}

const LOST = /^target_(?:deleted|changed) cut:/, CUT = / cut:([0-9a-z]+)\.([0-9a-z]+)\.(-?[0-9a-z]+)(?: |$)/, SHORT = 16;
const lengthOf = anchor => Number.parseInt(anchor.exact, 10);
const kept = anchor => { const near = NEAR.exec(anchor.reason || '')?.[1]; return near ? 'near:' + near : ''; };
function placed(anchor, start) {
  const {reason, ...rest} = anchor, near = kept(anchor);
  return {...rest, status: 'attached', start, end: start + lengthOf(anchor), ...(near ? {reason: near} : {})};
}

function broughtBack(anchor, row) {
  const cut = CUT.exec(anchor.reason), whole = cut && row.inserted.trim();
  if (!whole || whole.length !== Number.parseInt(cut[1], 36) || small(whole) !== cut[2]) return null;
  const at = row.inserted.indexOf(whole) + Number.parseInt(cut[3], 36);
  return at >= 0 && commentDigest(row.inserted.slice(at, at + lengthOf(anchor))) === anchor.exact ? placed(anchor, row.pos + at) : null;
}

function pictures(source) {
  const found = [], open = /!\[(?:\\.|[^\]\\])*\](?=[[(])/g;
  for (let match; (match = open.exec(source));) {
    const mark = /[\\()\]]/g, square = source[open.lastIndex] === '[';
    let depth = 0, end = 0;
    mark.lastIndex = open.lastIndex + (square ? 1 : 0);
    for (let row; !end && (row = mark.exec(source));) {
      if (row[0] === '\\') mark.lastIndex++;
      else if (square ? row[0] === ']' : row[0] === '(' ? !++depth : row[0] === ')' && !--depth) end = mark.lastIndex;
    }
    if (end) { found.push({index: match.index, text: source.slice(match.index, end)}); open.lastIndex = end; }
  }
  return found;
}
function samePicture(anchor, row) {
  if (anchor.quote.length !== anchor.end - anchor.start && (row.pos > anchor.start || row.pos + row.removed.length < anchor.end)) return null;
  const from = Math.min(anchor.start, row.pos), head = anchor.quote.slice(0, Math.max(0, row.pos - anchor.start));
  const tail = row.pos + row.removed.length < anchor.end ? anchor.quote.slice(row.pos + row.removed.length - anchor.start) : '';
  const before = pictures(head + row.removed + tail), after = pictures(head + row.inserted + tail);
  if (before.length !== 1 || after.length !== 1 || from + before[0].index !== anchor.start || before[0].text.length !== anchor.end - anchor.start) return null;
  const {text} = after[0], start = from + after[0].index;
  return {...anchor, start, end: start + text.length, exact: commentDigest(text), quote: Array.from(text).slice(0, 256).join('')};
}

const JOINED = /[\p{L}\p{N}]/u;
function untouched(anchor, row) {
  const {removed, inserted} = row, least = Math.min(removed.length, inserted.length);
  const from = anchor.start - row.pos, to = anchor.end - row.pos;
  if (from < 0 || to > removed.length) return null;
  let head = 0, tail = 0;
  while (head < least && removed[head] === inserted[head]) head++;
  while (tail < least && removed[removed.length - 1 - tail] === inserted[inserted.length - 1 - tail]) tail++;
  if (to <= Math.min(head, least - tail)) return anchor;
  const delta = inserted.length - removed.length;
  if (from >= Math.max(removed.length - tail, head + removed.length - least)) return {...anchor, start: anchor.start + delta, end: anchor.end + delta};
  tail = Math.min(tail, least - head);
  const was = removed.slice(head, removed.length - tail), now = inserted.slice(head, inserted.length - tail);
  const once = (text, part) => { const at = part ? text.indexOf(part) : -1; return at === text.lastIndexOf(part) ? at : -1; };
  const inside = once(now, was);
  if (inside >= 0 && from >= head && to <= head + was.length) {
    const at = head + inside, end = at + was.length;
    return JOINED.test(inserted[at - 1] || '') || JOINED.test(inserted[end] || '') ? null : {...anchor, start: anchor.start + inside, end: anchor.end + inside};
  }
  const left = once(was, now);
  return left >= 0 && from >= head + left && to <= head + left + now.length ? {...anchor, start: anchor.start - left, end: anchor.end - left} : null;
}

export function transport(anchor, row) {
  if (anchor.kind === 'document') return anchor;
  const end = row.pos + row.removed.length, delta = row.inserted.length - row.removed.length;
  if (anchor.status !== 'attached' && !(anchor.kind === 'drawing' && anchor.reason === 'object_missing')) {
    if (!LOST.test(anchor.reason || '')) return anchor;
    const back = broughtBack(anchor, row);
    if (back) return back;
    if (end < anchor.start) return {...anchor, start: anchor.start + delta, end: anchor.end + delta};
    return row.pos > anchor.end ? anchor : {...anchor, start: Math.min(anchor.start, row.pos), end: Math.max(anchor.end, end) + delta};
  }
  if (end <= anchor.start) return {...anchor, start: anchor.start + delta, end: anchor.end + delta};
  if (row.pos >= anchor.end) return anchor;
  const stays = !anchor.exact ? null : anchor.kind === 'text' ? untouched(anchor, row) : samePicture(anchor, row);
  if (stays) return stays;
  const whole = row.removed.trim(), covered = anchor.exact && row.pos <= anchor.start && end >= anchor.end, near = kept(anchor);
  const cut = covered && whole ? whole.length.toString(36) + '.' + small(whole) + '.' + (anchor.start - row.pos - row.removed.indexOf(whole)).toString(36) : '0.0.0';
  return {...anchor, status: 'stale', start: Math.min(anchor.start, row.pos), end: Math.max(anchor.end, end) + delta,
    reason: (row.inserted ? 'target_changed' : 'target_deleted') + (anchor.exact ? ' cut:' + cut : '') + (near && ' ' + near)};
}

function carryDefinitions(source, blocks, splices) {
  return blocks.flatMap(block => {
    let {start, end} = block;
    for (const row of splices) {
      const stop = row.pos + row.removed.length;
      if (row.pos <= end && stop >= start) return [];
      if (stop < start) { start += row.inserted.length - row.removed.length; end += row.inserted.length - row.removed.length; }
    }
    if (source.slice(start, end) !== block.source) return [];
    const moved = {...block, start, end};
    for (const key of ['urlStart', 'urlEnd', 'payloadStart', 'payloadEnd']) if (block[key] != null) moved[key] += start - block.start;
    return [moved];
  });
}

export function encodeCommentValue(data) {
  return JSON.stringify(data).replace(/"(?:[^"\\]|\\.)*"/g, value => value.replace(/[<>&-]/g,
    character => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0')));
}

export function threadsWithout(threads, threadId, messageId) {
  const thread = threads.find(row => row.id === threadId), at = messageId === undefined ? 0 : thread?.messages.findIndex(row => row.id === messageId);
  if (!thread || at < 0) return null;
  return at === 0 ? threads.filter(row => row !== thread) : threads.map(row => row !== thread ? row : {...row,
    messages: row.messages.flatMap(({replyTo, ...message}, i) => i === at ? [] : [{...message, ...(replyTo !== undefined && replyTo !== messageId ? {replyTo} : {})}])});
}

export function encodeCommentRecord(threads, digest) {
  const data = {body: digest, threads};
  if (!validData(data)) throw new TypeError('comments_data_invalid');
  return MARKER + encodeCommentValue(data) + ' -->';
}

export function freezeCommentRecord(parsed) {
  for (const thread of parsed.threads) {
    Object.freeze(thread.anchor);
    for (const message of thread.messages) { Object.freeze(message.author); Object.freeze(message); }
    Object.freeze(thread.messages); Object.freeze(thread);
  }
  Object.freeze(parsed.threads);
  if (parsed.record) Object.freeze(parsed.record);
  return Object.freeze(parsed);
}

export function createCommentSourceOwner({readDrawing} = {}) {
  const memos = [], MEMOS = 3;
  const remembered = source => memos.find(row => row.source === source)?.parsed;
  const grammar = new WeakMap();

  function scanComments(source, verifyBody = true, definitions, scopeOffset) {
    const empty = {record: null, threads: [], body: source, current: true};
    if (scopeOffset === undefined && !source.includes('md-comments:')) return empty;
    ensureMarkdownParser();
    if (!definitions) {
      try { definitions = documentAssets(source).blocks; } catch (_) { definitions = []; }
    }
    const offset = scopeOffset ?? markdownBodyOffset(source);
    definitions = definitions.filter(row => row.start >= offset);
    const projected = projectImageDefinitions(source, {blocks: definitions, references: {}});
    const payloadEnds = [], payloadUnits = [];
    for (const row of projected.records) { payloadEnds.push(row.end); payloadUnits.push((payloadUnits.at(-1) || 0) + row.payload.length - 4); }
    const sourceOffset = at => {
      let low = 0, high = payloadEnds.length;
      while (low < high) { const mid = (low + high) >>> 1; if (payloadEnds[mid] <= at) low = mid + 1; else high = mid; }
      return low ? at + payloadUnits[low - 1] : at;
    };
    const parser = markdownParser(), env = {};
    const records = [], blocks = [], referenceRows = [], regions = [], firstDefinitions = [];
    const known = new Map(definitions.map(row => [row.start, row]));
    eachBlockWindow(projected.source, offset, parser, env, ({tokens, lineStart}) => {
      const lineOffset = line => { const at = lineStart(line); return at === undefined ? source.length : sourceOffset(at); };
      for (const token of tokens) {
        const isDefinition = token.type === 'reference_definition';
        if (!token.map || !isDefinition && token.level !== 0) continue;
        const start = lineOffset(token.map[0]), stop = lineOffset(token.map[1]);
        if (isDefinition) {
          let end = stop;
          if (source[end - 1] === '\n') end--;
          if (source[end - 1] === '\r') end--;
          const previous = known.get(start), definition = token.meta.mdImageDefinition;
          let exactReference = definition;
          const projectedURL = previous?.payloadStart != null
            ? previous.url.slice(0, previous.payloadStart - previous.urlStart) + 'AA==' : previous?.url;
          if (previous?.end === end && previous.id === token.meta.label && definition?.href === projectedURL) {
            blocks.push({...previous, topLevel: token.level === 0});
            exactReference = {...definition, href: previous.url};
            if (env.references?.[previous.id] === definition) firstDefinitions.push([previous.id, exactReference]);
          } else {
            for (const row of parseAssets(source.slice(start, end)).blocks) {
              const moved = {...row, start: row.start + start, end: row.end + start};
              for (const key of ['urlStart', 'urlEnd', 'payloadStart', 'payloadEnd']) if (row[key] != null) moved[key] += start;
              blocks.push(moved);
            }
          }
          referenceRows.push({start, label: token.meta.label, definition: exactReference});
        }
        if (token.level !== 0) continue;
        if (token.map[1] > token.map[0]) regions.push({start, stop, type: token.type});
        const match = token.type === 'html_block' && /^(<!-- md-comments:[^\r\n]*? -->)(?:\r\n|\n|\r)?$/.exec(source.slice(start, stop));
        if (match) records.push({start, end: start + match[1].length, raw: match[1]});
      }
    }, true);
    const references = Object.assign(Object.create(null), env.references);
    for (const [label, definition] of firstDefinitions) references[label] = {...definition};
    if (!regions.length || regions[0].start > 0) regions.unshift({start: 0, stop: offset, type: 'trivia'});
    let recordAt = 0, rowAt = 0;
    const scopes = regions.map((region, index) => {
      const next = regions[index + 1]?.start ?? source.length, defined = [];
      while (recordAt < records.length && records[recordAt].start < region.start) recordAt++;
      for (; rowAt < referenceRows.length && referenceRows[rowAt].start < next; rowAt++)
        if (referenceRows[rowAt].start >= region.start) defined.push([referenceRows[rowAt].label, referenceRows[rowAt].definition]);
      return {length: next - region.start, parsedLength: region.stop - region.start, type: region.type,
        record: records[recordAt]?.start === region.start ? records[recordAt].raw : null, references: defined};
    });
    const result = value => { grammar.set(value, {blocks, references, scopes, offset}); return value; };
    if (!records.length) return result(empty);
    if (records.length !== 1) return result({...empty, reason: 'comments_ambiguous'});
    const record = records[0];
    if (!record.raw.startsWith(MARKER)) return result({...empty, reason: 'comments_format_unknown'});
    let data;
    try { data = JSON.parse(record.raw.slice(MARKER.length, -4)); } catch { return result({...empty, reason: 'comments_malformed'}); }
    if (!validData(data)) return result({...empty, reason: 'comments_malformed'});
    const body = source.slice(0, record.start) + source.slice(record.end);
    return result({record, threads: data.threads, body, current: verifyBody && data.body === commentBodyDigest(body)});
  }

  function remember(source, parsed, context = grammar.get(parsed)) {
    freezeCommentRecord(parsed);
    if (context) grammar.set(parsed, context);
    const stale = memos.findIndex(row => row.source === source);
    if (stale >= 0) memos.splice(stale, 1);
    memos.unshift({source, parsed});
    if (memos.length > MEMOS) memos.pop();
    return parsed;
  }

  function parseComments(source) {
    return remembered(source) || remember(source, scanComments(source));
  }

  function objectPresent(source, anchor, parsed, context) {
    if (anchor.kind !== 'drawing' && anchor.kind !== 'image') return true;
    const range = commentSourceRange(anchor, parsed), occurrence = source.slice(range.start, range.end);
    const parser = markdownParser(), assets = context || grammar.get(parsed) || grammar.get(remembered(source)) || documentAssets(source), tokens = [];
    parser.inline.parse(occurrence, parser, {references: assets.references}, tokens);
    if (tokens.length !== 1 || tokens[0].type !== 'image' || tokens[0].meta?.mdImage?.source !== occurrence) return false;
    if (anchor.kind === 'image') return true;
    const url = tokens[0].attrGet('src');
    if (!/^data:image\/svg\+xml(?:;base64)?,/i.test(url || '')) return false;
    let recipe;
    try { recipe = readDrawing?.(url); } catch { return false; }
    return !!recipe && (!anchor.objectId || recipe.shapes.some(shape => shape.id === anchor.objectId));
  }

  function commentThreads(source, parsed = parseComments(source)) {
    return parsed.threads.map(thread => {
      let anchor = {...thread.anchor};
      if (!parsed.current) anchor = findCommentWords(anchor, parsed.body, parsed.record, placed => objectPresent(source, placed, parsed));
      else if (anchor.kind !== 'document' && anchor.status === 'attached') {
        const reason = commentDigest(parsed.body.slice(anchor.start, anchor.end)) !== anchor.exact ? 'target_changed' :
          !objectPresent(source, anchor, parsed) ? 'object_missing' : '';
        if (reason) anchor = {...anchor, status: 'stale', reason};
      }
      return {...thread, anchor, messages: thread.messages.slice()};
    });
  }

  function writeComments(source, threads, parsed = parseComments(source)) {
    if (parsed.reason) throw new TypeError(parsed.reason);
    if (parsed.record && !threads.length && parsed.threads.length) {
      let {start, end} = parsed.record;
      const blank = /^(?:\r?\n){2}/.exec(source.slice(end)), before = /(?:\r?\n){2}$/.exec(source.slice(0, start));
      if (blank) end += blank[0].length; else if (before) start -= before[0].length;
      return {pos: start, removed: source.slice(start, end), inserted: ''};
    }
    if (parsed.record) return {pos: parsed.record.start, removed: parsed.record.raw, inserted: serializeComments(threads, parsed.body)};
    const eol = /\r\n|\n|\r/.exec(source)?.[0] || '\n';
    const prefix = !source || /(?:\r\n|\n|\r){2}$/.test(source) ? '' : /[\r\n]$/.test(source) ? eol : eol + eol;
    const word = wordRecordAt(source, '\n\n') + 2;
    if (word > 1 && isWordSidecarBlock(source.slice(word))) {
      const inserted = serializeComments(threads, source.slice(0, word) + '\n\n' + source.slice(word)) + '\n\n', next = parseComments(source.slice(0, word) + inserted + source.slice(word));
      if (next.record && !next.reason) return {pos: word, removed: '', inserted};
    }
    const body = source + prefix + eol;
    const inserted = prefix + serializeComments(threads, body) + eol;
    const next = parseComments(source + inserted);
    if (!next.record || next.reason) throw new TypeError('comments_appendix_unavailable');
    return {pos: source.length, removed: '', inserted};
  }

  function commentSplices(before, splices) {
    if (!before.includes(MARKER)) return [];
    const parsed = parseComments(before);
    if (!parsed.record || parsed.reason) return [];
    if (!readDrawing && parsed.threads.some(thread => thread.anchor.kind === 'drawing')) return [];
    let position = parsed.record.start, end = parsed.record.end;
    const bodyRows = [];
    for (const row of splices) {
      const stop = row.pos + row.removed.length;
      if (row.pos < end && stop > position || row.pos > position && row.pos < end) return [];
      bodyRows.push({...row, pos: row.pos >= end ? row.pos - parsed.record.raw.length : row.pos});
      if (stop <= position) { position += row.inserted.length - row.removed.length; end += row.inserted.length - row.removed.length; }
    }
    const after = transformSplices(before, splices);
    if (after == null) return [];
    const next = scanComments(after, false, carryDefinitions(after, grammar.get(parsed)?.blocks || [], splices));
    if (!next.record || next.reason || next.record.start !== position || next.record.raw !== parsed.record.raw) return [];
    const threads = commentThreads(before, parsed).map(thread => ({...thread,
      anchor: remarkComment(bodyRows.reduce(transport, thread.anchor), (from, to) => next.body.slice(from, to), next.body.length, thread.anchor)}));
    for (const thread of threads) if (thread.anchor.status === 'attached' && !objectPresent(after, thread.anchor, next)) {
      thread.anchor = {...thread.anchor, status: 'stale', reason: 'object_missing'};
    }
    const row = writeComments(after, threads, next);
    if (row.inserted !== row.removed) {
      const final = after.slice(0, row.pos) + row.inserted + after.slice(row.pos + row.removed.length);
      const context = grammar.get(next);
      remember(final, {...next, current: true, threads,
        record: {...next.record, raw: row.inserted, end: row.pos + row.inserted.length}},
        context && {...context, blocks: carryDefinitions(final, context.blocks, [row])});
    }
    return row.inserted === row.removed ? [] : [row];
  }

  function derivedCommentEdits(base, edits) {
  	const parsed = parseComments(base), submitted = transformSplices(base, edits);
  	if (parsed.reason || submitted === null) return null;
  	if (!parsed.record) return parseComments(submitted).record ? null : {edits, restore: []};
  	let start = parsed.record.start, end = parsed.record.end;
  	const body = [];
  	for (const row of edits) {
  		const stop = row.pos + row.removed.length, delta = row.inserted.length - row.removed.length;
  		if (row.pos < end && stop > start || row.pos > start && row.pos < end) {
  			if (row.pos < start || stop > end) return null;
  			end += delta;
  		} else {
  			body.push({...row, pos: row.pos >= end ? row.pos - (end - start) + parsed.record.raw.length : row.pos});
  			if (stop <= start) { start += delta; end += delta; }
  		}
  	}
  	const clean = transformSplices(base, body), derived = commentSplices(base, body);
  	if (clean === null || transformSplices(clean, derived) !== submitted) return null;
  	const restore = derived.slice().reverse().map(row => ({pos: row.pos, removed: row.inserted, inserted: row.removed}));
  	return {edits: body, restore};
  }

  function compareCommentItems(left, right, timestampOf) {
    const lt = timestampOf(left), rt = timestampOf(right);
    if (lt !== rt) {
      if (lt !== null && rt !== null) return lt < rt ? -1 : 1;
      return lt !== null ? -1 : 1;
    }
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  }

  function mergeOrderedIds(baseOrder, leftOrder, rightOrder, itemOf, compareNew) {
    const leftSet = new Set(leftOrder), rightSet = new Set(rightOrder);
    const leftCommon = leftOrder.filter(key => rightSet.has(key));
    const rightCommon = rightOrder.filter(key => leftSet.has(key));
    let common = leftCommon;
    if (leftCommon.some((key, index) => key !== rightCommon[index])) {
      const baseCommon = baseOrder.filter(key => leftSet.has(key) && rightSet.has(key));
      if (baseCommon.length !== leftCommon.length) return null;
      const leftMatchesBase = leftCommon.every((key, index) => key === baseCommon[index]);
      const rightMatchesBase = rightCommon.every((key, index) => key === baseCommon[index]);
      if (leftMatchesBase) common = rightCommon;
      else if (rightMatchesBase) common = leftCommon;
      else return null;
    }
    const commonIndex = new Map(common.map((key, index) => [key, index]));
    const buckets = (order) => {
      const slots = Array.from({length: common.length + 1}, () => []);
      let slot = 0;
      for (const key of order) {
        if (commonIndex.has(key)) {
          const nextSlot = commonIndex.get(key);
          if (nextSlot < slot) return null;
          slot = nextSlot + 1;
        } else {
          slots[slot].push(key);
        }
      }
      return slots;
    };
    const leftBuckets = buckets(leftOrder), rightBuckets = buckets(rightOrder);
    if (!leftBuckets || !rightBuckets) return null;
    const merged = [];
    for (let index = 0; index <= common.length; index++) {
      const la = leftBuckets[index], ra = rightBuckets[index];
      let li = 0, ri = 0;
      while (li < la.length && ri < ra.length) {
        if (compareNew(itemOf(la[li]), itemOf(ra[ri])) < 0) merged.push(la[li++]);
        else merged.push(ra[ri++]);
      }
      while (li < la.length) merged.push(la[li++]);
      while (ri < ra.length) merged.push(ra[ri++]);
      if (index < common.length) merged.push(common[index]);
    }
    return merged;
  }

  function mergeMessageLists(baseMessages, leftMessages, rightMessages, mergeMessage = null) {
    const baseMap = new Map(baseMessages.map(row => [row.id, row]));
    const leftMap = new Map(leftMessages.map(row => [row.id, row]));
    const rightMap = new Map(rightMessages.map(row => [row.id, row]));
    const surviving = new Map();
    for (const [key, baseMsg] of baseMap) {
      const lMsg = leftMap.get(key), rMsg = rightMap.get(key);
      if (lMsg && rMsg) {
        const bRaw = canonicalJSON(baseMsg), lRaw = canonicalJSON(lMsg), rRaw = canonicalJSON(rMsg);
        if (lRaw === rRaw) surviving.set(key, lMsg);
        else if (lRaw === bRaw) surviving.set(key, rMsg);
        else if (rRaw === bRaw) surviving.set(key, lMsg);
        else {
          const merged = typeof mergeMessage === 'function' ? mergeMessage(baseMsg, lMsg, rMsg) : null;
          if (!merged) return null;
          surviving.set(key, merged);
        }
      } else if (lMsg) {
        if (canonicalJSON(lMsg) !== canonicalJSON(baseMsg)) surviving.set(key, lMsg);
      } else if (rMsg) {
        if (canonicalJSON(rMsg) !== canonicalJSON(baseMsg)) surviving.set(key, rMsg);
      }
    }
    for (const [key, lMsg] of leftMap) if (!baseMap.has(key)) {
      const rMsg = rightMap.get(key);
      if (rMsg && canonicalJSON(lMsg) !== canonicalJSON(rMsg)) return null;
      surviving.set(key, lMsg);
    }
    for (const [key, rMsg] of rightMap) if (!baseMap.has(key) && !surviving.has(key)) surviving.set(key, rMsg);
    const order = mergeOrderedIds(
      baseMessages.map(row => row.id).filter(key => surviving.has(key)),
      leftMessages.map(row => row.id).filter(key => surviving.has(key)),
      rightMessages.map(row => row.id).filter(key => surviving.has(key)),
      key => surviving.get(key),
      (a, b) => compareCommentItems(a, b, row => row.createdAt),
    );
    if (!order || !order.length) return null;
    return order.map(key => structuredClone(surviving.get(key)));
  }

  function settleAnchor(anchor, body) {
    if (anchor.kind === 'document' || anchor.status !== 'attached') return {...anchor};
    if (anchor.start < 0 || anchor.end < anchor.start || anchor.end > body.length ||
        commentDigest(body.slice(anchor.start, anchor.end)) !== anchor.exact) {
      return {...anchor, status: 'stale', reason: 'target_changed'};
    }
    return {...anchor};
  }

  function mergeThreadAnchors(baseThread, leftThread, rightThread, leftSplices, rightSplices, mergedBody) {
    const lMoved = settleAnchor(leftSplices.reduce(transport, leftThread.anchor), mergedBody);
    const rMoved = settleAnchor(rightSplices.reduce(transport, rightThread.anchor), mergedBody);
    if (canonicalJSON(lMoved) === canonicalJSON(rMoved)) return lMoved;
    if (baseThread) {
      const bRaw = canonicalJSON(baseThread.anchor);
      const lRaw = canonicalJSON(leftThread.anchor), rRaw = canonicalJSON(rightThread.anchor);
      const lTargetChanged = leftThread.anchor.kind !== baseThread.anchor.kind ||
        leftThread.anchor.objectId !== baseThread.anchor.objectId || leftThread.anchor.exact !== baseThread.anchor.exact;
      const rTargetChanged = rightThread.anchor.kind !== baseThread.anchor.kind ||
        rightThread.anchor.objectId !== baseThread.anchor.objectId || rightThread.anchor.exact !== baseThread.anchor.exact;
      if (lTargetChanged && !rTargetChanged) return lMoved;
      if (rTargetChanged && !lTargetChanged) return rMoved;
      if (lMoved.kind !== rMoved.kind || lMoved.objectId !== rMoved.objectId) return null;
      if (lMoved.exact === rMoved.exact) {
        if (lMoved.status === 'attached' && rMoved.status !== 'attached') return lMoved;
        if (rMoved.status === 'attached' && lMoved.status !== 'attached') return rMoved;
        if (lMoved.status === 'stale' && rMoved.status === 'stale') {
          if (leftThread.anchor.status === 'attached' && rightThread.anchor.status !== 'attached') return lMoved;
          if (rightThread.anchor.status === 'attached' && leftThread.anchor.status !== 'attached') return rMoved;
          return lMoved.start <= rMoved.start ? lMoved : rMoved;
        }
        if (lRaw === bRaw) return rMoved;
        if (rRaw === bRaw) return lMoved;
        return lMoved.start <= rMoved.start ? lMoved : rMoved;
      }
      if (lRaw === bRaw && rMoved.exact !== baseThread.anchor.exact) return rMoved;
      if (rRaw === bRaw && lMoved.exact !== baseThread.anchor.exact) return lMoved;
      return null;
    }
    if (lMoved.kind !== rMoved.kind || lMoved.objectId !== rMoved.objectId) return null;
    if (lMoved.exact === rMoved.exact) {
      if (lMoved.status === 'attached' && rMoved.status !== 'attached') return lMoved;
      if (rMoved.status === 'attached' && lMoved.status !== 'attached') return rMoved;
      return lMoved.start <= rMoved.start ? lMoved : rMoved;
    }
    return null;
  }

  function mergeCommentThreads(baseThreads, leftThreads, rightThreads, {
    leftSplices = [], rightSplices = [], mergedBody = '', mergeMessage = null,
  } = {}) {
    if (!readDrawing && [...baseThreads, ...leftThreads, ...rightThreads].some(row => row.anchor?.kind === 'drawing')) {
      const drawingChanged = [...leftThreads, ...rightThreads].some(row => {
        if (row.anchor?.kind !== 'drawing') return false;
        const moved = (leftThreads.includes(row) ? leftSplices : rightSplices).reduce(transport, row.anchor);
        return moved.status === 'attached' && commentDigest(mergedBody.slice(moved.start, moved.end)) !== moved.exact;
      });
      if (drawingChanged) return null;
    }
    const baseMap = new Map(baseThreads.map(row => [row.id, row]));
    const leftMap = new Map(leftThreads.map(row => [row.id, row]));
    const rightMap = new Map(rightThreads.map(row => [row.id, row]));
    const surviving = new Map();
    const threadUntouched = (thread, baseThread) =>
      thread.resolved === baseThread.resolved && canonicalJSON(thread.messages) === canonicalJSON(baseThread.messages);
    for (const [key, bThread] of baseMap) {
      const lThread = leftMap.get(key), rThread = rightMap.get(key);
      if (lThread && rThread) {
        const messages = mergeMessageLists(bThread.messages, lThread.messages, rThread.messages, mergeMessage);
        const anchor = mergeThreadAnchors(bThread, lThread, rThread, leftSplices, rightSplices, mergedBody);
        if (!messages || !anchor) return null;
        const resolved = lThread.resolved === rThread.resolved ? lThread.resolved
          : lThread.resolved === bThread.resolved ? rThread.resolved : lThread.resolved;
        surviving.set(key, {...bThread, id: key, anchor, resolved, messages});
      } else if (lThread) {
        if (!threadUntouched(lThread, bThread)) {
          const anchor = settleAnchor(leftSplices.reduce(transport, lThread.anchor), mergedBody);
          surviving.set(key, {...lThread, id: key, anchor, resolved: lThread.resolved, messages: structuredClone(lThread.messages)});
        }
      } else if (rThread) {
        if (!threadUntouched(rThread, bThread)) {
          const anchor = settleAnchor(rightSplices.reduce(transport, rThread.anchor), mergedBody);
          surviving.set(key, {...rThread, id: key, anchor, resolved: rThread.resolved, messages: structuredClone(rThread.messages)});
        }
      }
    }
    for (const [key, lThread] of leftMap) if (!baseMap.has(key)) {
      const rThread = rightMap.get(key);
      if (rThread) {
        const messages = mergeMessageLists([], lThread.messages, rThread.messages, mergeMessage);
        const anchor = mergeThreadAnchors(null, lThread, rThread, leftSplices, rightSplices, mergedBody);
        if (!messages || !anchor) return null;
        surviving.set(key, {...lThread, id: key, anchor, resolved: lThread.resolved || rThread.resolved, messages});
      } else {
        const anchor = settleAnchor(leftSplices.reduce(transport, lThread.anchor), mergedBody);
        surviving.set(key, {...lThread, id: key, anchor, resolved: lThread.resolved, messages: structuredClone(lThread.messages)});
      }
    }
    for (const [key, rThread] of rightMap) if (!baseMap.has(key) && !surviving.has(key)) {
      const anchor = settleAnchor(rightSplices.reduce(transport, rThread.anchor), mergedBody);
      surviving.set(key, {...rThread, id: key, anchor, resolved: rThread.resolved, messages: structuredClone(rThread.messages)});
    }
    const order = mergeOrderedIds(
      baseThreads.map(row => row.id).filter(key => surviving.has(key)),
      leftThreads.map(row => row.id).filter(key => surviving.has(key)),
      rightThreads.map(row => row.id).filter(key => surviving.has(key)),
      key => surviving.get(key),
      (a, b) => compareCommentItems(a, b, row => row.messages[0]?.createdAt ?? null),
    );
    if (!order) return null;
    const threads = order.map(key => surviving.get(key));
    if (!threads.length) return [];
    if (!validData({body: commentBodyDigest(mergedBody), threads})) return null;
    return threads;
  }

  function finalizeMergedComments(cleanBody, recordPosition, threads) {
    if (!threads.length) {
      const parsed = parseComments(cleanBody);
      return parsed.record || parsed.reason ? null : {text: cleanBody, splice: null, parsed};
    }
    if (recordPosition !== null) {
      let currentThreads = threads;
      let raw = serializeComments(currentThreads, cleanBody);
      let doc = cleanBody.slice(0, recordPosition) + raw + cleanBody.slice(recordPosition);
      let parsed = scanComments(doc);
      if (!parsed.record || parsed.reason || !parsed.current) return null;
      let staleUpdated = false;
      const checked = currentThreads.map(thread => {
        if (thread.anchor.status === 'attached' && !objectPresent(doc, thread.anchor, parsed)) {
          staleUpdated = true;
          return {...thread, anchor: {...thread.anchor, status: 'stale', reason: 'object_missing'}};
        }
        return thread;
      });
      if (staleUpdated) {
        currentThreads = checked;
        raw = serializeComments(currentThreads, cleanBody);
        doc = cleanBody.slice(0, recordPosition) + raw + cleanBody.slice(recordPosition);
        parsed = scanComments(doc);
        if (!parsed.record || parsed.reason || !parsed.current) return null;
      }
      remember(doc, parsed);
      return {text: doc, splice: {pos: recordPosition, removed: '', inserted: raw}, parsed};
    }
    let currentThreads = threads;
    let row = writeComments(cleanBody, currentThreads);
    let doc = cleanBody.slice(0, row.pos) + row.inserted + cleanBody.slice(row.pos + row.removed.length);
    let parsed = parseComments(doc);
    if (!parsed.record || parsed.reason || !parsed.current) return null;
    let staleUpdated = false;
    const checked = currentThreads.map(thread => {
      if (thread.anchor.status === 'attached' && !objectPresent(doc, thread.anchor, parsed)) {
        staleUpdated = true;
        return {...thread, anchor: {...thread.anchor, status: 'stale', reason: 'object_missing'}};
      }
      return thread;
    });
    if (staleUpdated) {
      currentThreads = checked;
      row = writeComments(cleanBody, currentThreads);
      doc = cleanBody.slice(0, row.pos) + row.inserted + cleanBody.slice(row.pos + row.removed.length);
      parsed = parseComments(doc);
      if (!parsed.record || parsed.reason || !parsed.current) return null;
    }
    return {text: doc, splice: row, parsed};
  }

  return Object.freeze({scanComments, parseComments, commentThreads, writeComments, commentSplices,
    derivedCommentEdits, mergeCommentThreads, finalizeMergedComments, objectPresent, context: parsed => grammar.get(parsed)});
}

const portable = createCommentSourceOwner();
export const {parseComments, commentThreads, writeComments, commentSplices, derivedCommentEdits,
  mergeCommentThreads, finalizeMergedComments} = portable;
