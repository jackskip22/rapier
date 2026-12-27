import {htmlAttributes, htmlFence} from '../spec/html-blocks.mjs';
import {markdownParser, markdownBodyOffset, eachBlockWindow} from '../spec/md-assets.mjs';
import {diff} from '../packages/rapier-diff/index.mjs';
import {graphemeStart, graphemeEnd} from './kernel-text.mjs';

let measuredText = '', measuredBytes = 0;
export const textBytes = text => {
  if (text === measuredText) return measuredBytes;
  let bytes = text.length;
  if (/[^\x00-\x7f]/.test(text)) for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at);
    if (code < 0x80) continue;
    if (code < 0x800) bytes += 1;
    else if ((code & 0xfc00) === 0xd800 && (text.charCodeAt(at + 1) & 0xfc00) === 0xdc00) { bytes += 2; at++; }
    else bytes += 2;
  }
  if (text.length > 65536) { measuredText = text; measuredBytes = bytes; }
  return bytes;
};
export function textHead(text, budget = 32768) {
  if (text.length <= budget && textBytes(text) <= budget) return text;
  let lo = 0, hi = Math.min(text.length, budget);
  while (lo < hi) {const mid = Math.ceil((lo + hi) / 2); if (textBytes(text.slice(0, mid)) <= budget) lo = mid; else hi = mid - 1;}
  if (lo && /[\uD800-\uDBFF]/.test(text[lo - 1])) lo--;
  const whole = graphemeStart(text, lo);
  if (whole > 0) lo = whole;
  return text.slice(0, lo);
}
function lineNumber(text, end, from = 0, line = 1) {
  if (!(end > from)) return line;
  const bounded = text.slice(from, Math.ceil(end));
  for (let at = bounded.indexOf('\n'); at !== -1; at = bounded.indexOf('\n', at + 1)) line++;
  return line;
}
const LINE_STRIDE = 4096;
function lineIndex(text) {
  const marks = [1];
  const mark = stride => {
    while (marks.length <= stride) marks.push(lineNumber(text, marks.length * LINE_STRIDE, (marks.length - 1) * LINE_STRIDE, marks.at(-1)));
    return marks[stride];
  };
  return {
    number(offset) {
      const stride = offset > 0 ? Math.floor(Math.min(offset, text.length) / LINE_STRIDE) : 0;
      return lineNumber(text, offset, stride * LINE_STRIDE, mark(stride));
    },
    offset(index) {
      if (!Number.isInteger(index) || index < 0) return text.length;
      while (marks.at(-1) <= index && marks.length * LINE_STRIDE <= text.length) mark(marks.length);
      let low = 0, high = marks.length;
      while (low + 1 < high) {const mid = (low + high) >>> 1; if (marks[mid] <= index) low = mid; else high = mid;}
      let at = low * LINE_STRIDE;
      for (let line = marks[low]; line <= index; line++) {const next = text.indexOf('\n', at); if (next < 0) return text.length; at = next + 1;}
      return at;
    },
  };
}
function headingOutline(text) {
  const offset = markdownBodyOffset(text), body = text.slice(offset);
  const titles = [], levels = [], depths = [], parents = [], starts = [], ends = [], lines = [];
  const path = row => {const heading = []; for (let at = row; at >= 0; at = parents[at]) heading.unshift(titles[at]); return heading;};
  const outline = {titles, levels, depths, parents, starts, ends, path, get count() {return titles.length;},
    row: row => ({heading: path(row), title: titles[row], level: levels[row], start: starts[row], end: ends[row], line: lines[row]})};
  if (!/[#=-]/.test(body)) return outline;
  const parser = markdownParser(), env = {}, kept = [], offsets = new Map();
  const counted = /\r(?!\n)/.test(body) ? lineIndex(text) : null;
  eachBlockWindow(text, offset, parser, env, ({tokens, firstLine, lineStart}) => {
    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index];
      if (token.type === 'heading_open' && token.map) {
        offsets.set(token.map[0] + firstLine, lineStart(token.map[0]));
        token.map = [token.map[0] + firstLine, token.map[1] + firstLine];
        kept.push(token, tokens[++index]);
      } else if (token.type === 'footnote_reference_open' || token.type === 'footnote_reference_close' ||
          token.type === 'inline' && /\[\^|\^\[/.test(token.content)) kept.push(token);
    }
  });
  if (!offsets.size) return outline;
  const rules = parser.core.ruler.getRules(''), block = rules.indexOf(parser.core.ruler.__rules__.find(row => row.name === 'block')?.fn);
  if (block < 0) throw new Error('markdown_block_rule_unavailable');
  const state = new parser.core.State('', parser, env);
  state.tokens = kept;
  for (const rule of rules.slice(block + 1)) rule(state);
  const tokens = state.tokens;
  const stack = [], open = [], firstLine = lineNumber(text, offset);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]; if (token.type !== 'heading_open' || !token.map) continue;
    const level = Number(token.tag.slice(1)), inline = tokens[i + 1];
    const title = inline?.children?.map(child => child.type === 'softbreak' ? ' ' : child.content || '').join('') || inline?.content || '';
    while (stack.length && levels[stack.at(-1)] >= level) stack.pop();
    const row = titles.length, start = offsets.get(token.map[0]);
    if (start !== text.length) for (let deeper = level; deeper < open.length; deeper++) {
      for (const section of open[deeper] || []) ends[section] = start;
      open[deeper] = undefined;
    }
    titles.push(title); levels.push(level); depths.push(stack.length + 1); parents.push(stack.length ? stack.at(-1) : -1);
    starts.push(start); ends.push(text.length); lines.push(counted ? counted.number(start) : firstLine + token.map[0]);
    (open[level] ||= []).push(row); stack.push(row);
  }
  return outline;
}
const WORDS_ONLY = /^[\p{L}\p{N}\p{M} .,;:'"?!()\/%+-]*$/u;
function carriedOutline(text) {
  if (typeof text !== 'string') return undefined;
  let prior = null;
  for (const [key, value] of TARGET_CACHE) if (value.hasOutline && Math.abs(key.length - text.length) <= 4096) prior = key;
  if (prior === null && largeOutline && Math.abs(largeOutline.text.length - text.length) <= 4096) prior = largeOutline.text;
  if (prior === null) return undefined;
  const limit = Math.min(prior.length, text.length);
  let at = 0, tail = 0;
  while (at < limit && prior.charCodeAt(at) === text.charCodeAt(at)) at++;
  while (tail < limit - at && prior.charCodeAt(prior.length - 1 - tail) === text.charCodeAt(text.length - 1 - tail)) tail++;
  if (!WORDS_ONLY.test(prior.slice(at, prior.length - tail)) || !WORDS_ONLY.test(text.slice(at, text.length - tail))) return undefined;
  const lineStart = prior.lastIndexOf('\n', at - 1) + 1, line = prior.slice(lineStart, at);
  const markers = /^[ \t]*(?:(?:[-+*>]|\d{1,9}[.)])[ \t]+)*/.exec(line)[0];
  const paragraph = Math.max(0, prior.lastIndexOf('\n\n', at - 1));
  if (!/[\p{L}\p{N}]/u.test(line.slice(markers.length)) || /^[<[|$:'"(]|^\*\[/.test(line.slice(markers.length)) ||
      at < markdownBodyOffset(prior) || /\r(?!\n)/.test(prior) || prior.slice(paragraph, at).includes(']:')) return undefined;
  const old = prior === largeOutline?.text ? largeOutline.outline : TARGET_CACHE.get(prior).outline, delta = text.length - prior.length;
  let heading = -1;
  for (let row = 0; row < old.count && old.starts[row] <= at; row++) heading = row;
  if (heading >= 0 && old.starts[heading] >= paragraph) return undefined;
  const moved = value => value >= at ? value + delta : value;
  const {titles, levels, depths, parents} = old, starts = old.starts.map(moved), ends = old.ends.map(moved);
  const path = row => {const heading = []; for (let at = row; at >= 0; at = parents[at]) heading.unshift(titles[at]); return heading;};
  return {titles, levels, depths, parents, starts, ends, path, get count() {return titles.length;},
    row: row => ({...old.row(row), start: starts[row], end: ends[row]})};
}
const TARGET_CACHE = new Map();
const TARGET_ENTRY_MAX = 2 * 1024 * 1024, TARGET_TOTAL_MAX = 4 * 1024 * 1024, TARGET_ENTRY_MAX_COUNT = 16;
let targetCacheChars = 0, targetCacheParser = null, largeOutline = null;
export function textTargets(text) {
  let currentParser = null;
  try { currentParser = markdownParser(); } catch {}
  if (currentParser !== targetCacheParser) { TARGET_CACHE.clear(); targetCacheChars = 0; largeOutline = null; targetCacheParser = currentParser; }
  if (typeof text === 'string' && text.length <= TARGET_ENTRY_MAX) {
    const cached = TARGET_CACHE.get(text);
    if (cached) { TARGET_CACHE.delete(text); TARGET_CACHE.set(text, cached); return cached; }
  }
  let outline, blocks, lines, html;
  const entry = {
    get hasOutline() { return outline !== undefined; },
    get outline() {
      if (outline) return outline;
      if (typeof text !== 'string' || text.length <= TARGET_ENTRY_MAX) return outline = carriedOutline(text) || headingOutline(text);
      outline = largeOutline?.text === text ? largeOutline.outline : carriedOutline(text) || headingOutline(text);
      largeOutline = {text, outline};
      return outline;
    },
    get lines() {return lines ||= lineIndex(text);},
    get html() {return html ||= fencedBlocks(text, false, {htmlOnly: true});},
    get blocks() {
      if (!blocks) try {blocks = {rows: fencedBlocks(text, true)};} catch (error) {blocks = {error};}
      if (blocks.error) throw blocks.error;
      return blocks.rows;
    },
  };
  if (typeof text === 'string' && text.length <= TARGET_ENTRY_MAX) {
    while (TARGET_CACHE.size >= TARGET_ENTRY_MAX_COUNT || targetCacheChars + text.length > TARGET_TOTAL_MAX && TARGET_CACHE.size) {
      let victim = TARGET_CACHE.keys().next().value;
      if (TARGET_CACHE.get(victim)?.hasOutline) {
        for (const [key, value] of TARGET_CACHE) if (!value.hasOutline) { victim = key; break; }
      }
      targetCacheChars -= victim.length;
      TARGET_CACHE.delete(victim);
    }
    targetCacheChars += text.length;
    TARGET_CACHE.set(text, entry);
  }
  return entry;
}
export function fencedBlocks(text, all = false, {htmlOnly = false} = {}) {
  if (!text.includes('```') && !text.includes('~~~')) return [];
  const result = []; let offset = 0, line = 0;
  const lineBreak = /\r\n|\r|\n/g;
  const lineEnd = start => {lineBreak.lastIndex = start; return lineBreak.exec(text) ? lineBreak.lastIndex : text.length;};
  while (offset < text.length) {
    const openingEnd = lineEnd(offset), openingLine = ++line;
    const firstCode = text.charCodeAt(offset);
    if (firstCode !== 32 && firstCode !== 96 && firstCode !== 126) {offset = openingEnd; continue;}
    const opening = /^( {0,3})(`{3,}|~{3,})([^\r\n]*)\r?\n?$/.exec(text.slice(offset, openingEnd));
    if (!opening || opening[2][0] === '`' && opening[3].includes('`')) {offset = openingEnd; continue;}
    const start = offset, bodyStart = openingEnd, fence = opening[2];
    let bodyEnd = bodyStart, end = bodyStart, closed = false;
    while (end < text.length) {
      const next = lineEnd(end);
      line++;
      const closeCode = text.charCodeAt(end);
      if (closeCode === 32 || closeCode === 96 || closeCode === 126) {
        const close = /^( {0,3})(`{3,}|~{3,})[ \t]*\r?\n?$/.exec(text.slice(end, next));
        if (close && close[2][0] === fence[0] && close[2].length >= fence.length) {closed = true; end = next; break;}
      }
      bodyEnd = end = next;
    }
    const info = opening[3].trim();
    if (/^html(?:\s|$)/i.test(info) && closed) {
      const attrs = htmlAttributes(info);
      if (attrs) {
        const next = lineEnd(end), object = htmlFence(text.slice(start, next));
        if (object?.marker) {end = next; line++;}
        const id = attrs.id || 'html-line-' + openingLine;
        if (!htmlOnly && result.some(row => row.id === id)) throw new TypeError('Block ids must be unique.');
        result.push({id, kind: 'html', attrs, body: text.slice(bodyStart, bodyEnd).replace(/(?:\r\n|\r|\n)$/, ''), start, end, text: text.slice(start, end)});
      }
    }
    if (!htmlOnly && /^rapier-(draw|water|paint|comment|svg|signature)(?:\s|$)/.test(info)) {
      const kind = info.split(/\s/, 1)[0], attrs = {}, tail = info.slice(kind.length), attr = /\s+([a-z_]+)=((?:"(?:[^"\\]|\\.)*")|[^\s"]+)/gy;
      let at = 0;
      while (at < tail.length && tail.slice(at).trim()) {
        attr.lastIndex = at; const match = attr.exec(tail);
        if (!match || Object.hasOwn(attrs, match[1])) throw new TypeError('Invalid fenced block attributes.');
        attrs[match[1]] = match[2][0] === '"' ? JSON.parse(match[2]) : match[2]; at = attr.lastIndex;
      }
      if (!closed) throw new TypeError('Close the ' + kind + ' fence with matching backticks or tildes.');
      const bodyText = text.slice(bodyStart, bodyEnd).replace(/(?:\r\n|\r|\n)$/, '');
      if (kind === 'rapier-signature' && !attrs.id) {
        if (bodyText.trim()) {
          try {
            const parsed = JSON.parse(bodyText);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.id === 'string' && parsed.id.trim()) attrs.id = parsed.id.trim();
          } catch {}
        }
        if (!attrs.id) {
          let n = 1;
          while (result.some(row => row.id === 'sig-' + n)) n++;
          attrs.id = 'sig-' + n;
        }
      }
      if (!attrs.id || !/^[A-Za-z0-9_-]{1,128}$/.test(attrs.id)) throw new TypeError('Give the ' + kind + ' fence id=NAME on its opening line (1-128 letters, digits, _ or -).');
      if (result.some(row => row.id === attrs.id)) throw new TypeError('Rapier block ids must be unique (duplicate id ' + attrs.id + ').');
      const next = lineEnd(end), layout = kind !== 'rapier-comment' && /^(<!--md-layout:v1 [^>\r\n]{1,180}-->)[ \t]*\r?\n?$/.exec(text.slice(end, next))?.[1];
      if (layout) {end = next; line++;}
      result.push({id: attrs.id, kind, attrs, body: bodyText, start, end, text: text.slice(start, end), ...(layout ? {layout} : {})});
    }
    if (all && !htmlOnly && !result.some(row => row.start === start) && !/^rapier-(draw|water|paint|comment|svg|signature)(?:\s|$)/.test(info) && closed) {
      const id = /(?:^|[\s{])#([A-Za-z][\w-]*)|(?:^|\s)id=([A-Za-z][\w-]*)/.exec(info);
      if (id) {const value = id[1] || id[2]; if (result.some(row => row.id === value)) throw new TypeError('Block ids must be unique.'); result.push({id:value,kind:info.split(/\s/,1)[0],attrs:{id:value},body:text.slice(bodyStart,bodyEnd).replace(/(?:\r\n|\r|\n)$/, ''),start,end,text:text.slice(start,end)});}
    }
    offset = end;
  }
  return result;
}
export function blockText(kind, attrs, body) {
  const runs = body.match(/`+/g) || [], fence = '`'.repeat(Math.max(3, ...runs.map(run => run.length + 1)));
  const info = Object.entries(attrs).filter(([,value]) => value !== undefined).map(([key,value]) => key + '=' + (/^[A-Za-z0-9_-]+$/.test(String(value)) ? value : JSON.stringify(String(value)))).join(' ');
  return `${fence}${kind} ${info}\n${body}\n${fence}`;
}
export function textScope(text, input = {}, targets = textTargets(text)) {
  if (input.block && input.heading) return {reason: 'scope_conflict'};
  if (input.block) {
    const block = targets.blocks.find(row => row.id === input.block);
    return block ? {start: block.start, end: block.end} : {reason: 'block_missing'};
  }
  if (input.heading !== undefined) {
    const path = Array.isArray(input.heading) ? input.heading : [input.heading], outline = targets.outline;
    if (!path.length) return {reason: 'heading_missing'};
    const whole = path.length !== 1 && outline.count ? JSON.stringify(path) : '';
    let found = -1, matches = 0;
    for (let row = 0; row < outline.count && matches < 2; row++) {
      if (path.length === 1 ? outline.titles[row] !== path[0]
        : outline.depths[row] !== path.length || JSON.stringify(outline.path(row)) !== whole) continue;
      found = row; matches++;
    }
    if (!matches && outline.count) {
      const wanted = path.map(value => {
        const match = /^(#{1,6})[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/.exec(String(value));
        return match ? {level: match[1].length, title: match[2]} : {level: 0, title: String(value)};
      });
      if (wanted.some(part => part.level > 0) || path.length > 1) {
        const matchRow = (row, allowSuffix) => {
          if (allowSuffix ? outline.depths[row] < wanted.length : wanted.length > 1 && outline.depths[row] !== wanted.length) return false;
          for (let i = wanted.length - 1, at = row; i >= 0; i--, at = outline.parents[at]) {
            if (at < 0 || outline.titles[at] !== wanted[i].title) return false;
            if (wanted[i].level && outline.levels[at] !== wanted[i].level) return false;
          }
          return true;
        };
        for (const allowSuffix of path.length > 1 ? [false, true] : [false]) {
          found = -1; matches = 0;
          for (let row = 0; row < outline.count && matches < 2; row++) {
            if (!matchRow(row, allowSuffix)) continue;
            found = row; matches++;
          }
          if (matches) break;
        }
      }
    }
    if (!matches && outline.count && !path.some(part => /^\s*#/.test(String(part)))) {
      const fold = value => String(value).replace(/\s+/g, ' ').trim().toLowerCase();
      const asked = path.map(fold);
      const chain = row => { const parts = []; for (let at = row; at >= 0; at = outline.parents[at]) parts.unshift(fold(outline.titles[at])); return parts; };
      for (let row = 0; row < outline.count && matches < 2; row++) {
        const titles = chain(row);
        if (titles.length >= asked.length && asked.every((part, index) => part === titles[titles.length - asked.length + index])) { found = row; matches++; }
      }
      const parts = path.length === 1 ? String(path[0]).replace(/&gt;/g, '>').split(/\s+>\s+/).map(part => part.trim()).filter(Boolean) : [];
      if (!matches && parts.length > 1) return textScope(text, {...input, heading: parts}, targets);
    }
    return matches === 1 ? {start: outline.starts[found], end: outline.ends[found]} : {reason: matches ? 'heading_ambiguous' : 'heading_missing'};
  }
  return {start: 0, end: text.length};
}
export function textContext(text, start = 0, end = start, budget = 1800, lineAt = offset => lineNumber(text, offset)) {
  let from = Math.max(0, Math.min(start, text.length)), to = Math.max(from, Math.min(end, text.length));
  for (let i = 0; i < 3 && from; i++) from = text.lastIndexOf('\n', from - 2) + 1;
  for (let i = 0; i < 3 && to < text.length; i++) {const next = text.indexOf('\n', to); to = next < 0 ? text.length : next + 1;}
  const excerpt = textHead(text.slice(from, to), budget);
  return {line: lineAt(from), text: excerpt, complete: excerpt.length === text.length};
}
export function excerptRow(source, at, length, lines) {
  const line = lines.number(at), lineStart = lines.offset(line - 1), next = source.indexOf('\n', lineStart), lineEnd = next < 0 ? source.length : next;
  const rawFrom = Math.max(lineStart, at - 120), rawTo = Math.min(lineEnd, at + length + 120);
  const from = rawFrom <= lineStart ? lineStart : Math.max(lineStart, graphemeStart(source, rawFrom));
  const to = rawTo >= lineEnd ? lineEnd : Math.min(lineEnd, graphemeEnd(source, rawTo));
  return {line, text: (from > lineStart ? '…' : '') + source.slice(from, to) + (to < lineEnd ? '…' : '')};
}
export function exactMatches(text, query, scope = {start: 0, end: text.length}, limit = Infinity) {
  const rows = []; if (!query) return rows;
  for (let at = text.indexOf(query, scope.start); at >= 0 && at + query.length <= scope.end && rows.length < limit; at = text.indexOf(query, at + 1)) rows.push(at);
  return rows;
}
function subtractRanges(scope, excluded) {
  const out = []; let at = scope.start;
  for (const row of excluded) {
    if (row.end <= at) continue;
    if (row.start >= scope.end) break;
    if (row.start > at) out.push({start: at, end: Math.min(row.start, scope.end)});
    at = Math.max(at, row.end);
  }
  if (at < scope.end) out.push({start: at, end: scope.end});
  return out;
}
const RAPIER_FENCE = /(`{3,}|~{3,})rapier-(?:draw|water|paint|comment|svg|signature)\b[^\r\n]*\r?\n(?:[\s\S]*?\r?\n)??[ \t]{0,3}\1/g;
function fencesOnOwnLines(text, row) {
  if (!row.inserted.includes('rapier-')) return;
  row.inserted = row.inserted.replace(RAPIER_FENCE, (block, ticks, offset, whole) => {
    const before = offset ? whole.slice(0, offset) : text.slice(0, row.pos);
    const after = offset + block.length < whole.length ? whole.slice(offset + block.length) : text.slice(row.pos + row.removed.length);
    return (before && !/(?:^|[\r\n])[ \t]{0,3}$/.test(before) ? '\n\n' : '') + block + (after && !/^[`~]*[ \t]*(?:[\r\n]|$)/.test(after) ? '\n\n' : '');
  });
}
export function planTextChanges(text, changes, targets = textTargets(text), {blocks = true} = {}) {
  if (!Array.isArray(changes) || !changes.length || changes.length > 32) return {reason: 'changes_required'};
  let commentBlocks = [];
  if (text.includes('rapier-comment')) try { commentBlocks = targets.blocks.filter(row => row.kind === 'rapier-comment'); } catch {}
  const planned = [], ranges = [];
  for (let index = 0; index < changes.length; index++) {
    const change = changes[index], whole = Object.hasOwn(change, 'text');
    if (whole) {
      if (changes.length !== 1 || typeof change.text !== 'string') return {reason: 'whole_document_must_be_alone'};
      planned.push({pos: 0, removed: text, inserted: change.text, index}); continue;
    }
    const scope = textScope(text, change, targets); if (scope.reason) return {...scope, index};
    const inserting = Object.hasOwn(change, 'after'), needle = inserting ? change.after : change.old;
    const replacement = inserting ? change.insert : change.new;
    if (typeof needle !== 'string' || typeof replacement !== 'string') return {reason: 'change_invalid', index};
    const directComment = !commentBlocks.length || Boolean(change.block && commentBlocks.some(row => row.id === change.block)) || needle.includes('rapier-comment');
    const scopes = directComment ? [scope] : subtractRanges(scope, commentBlocks);
    let matches = needle === '' && text === '' && inserting ? [0] : [], found = needle;
    if (!matches.length && needle) for (const part of scopes) {
      matches.push(...exactMatches(text, needle, part, 2 - matches.length));
      if (matches.length >= 2) break;
    }
    let looseCount = 0;
    if (!matches.length && needle) {
      const loose = [];
      for (const part of scopes) {
        loose.push(...looseMatches(text, needle, part));
        if (loose.length >= 2) break;
      }
      looseCount = loose.length;
      if (loose.length === 1 && !inserting && dropsMarks(text.slice(loose[0].pos, loose[0].end), replacement)) return {reason: 'text_missing', index};
      if (loose.length === 1) { matches = [loose[0].pos]; found = text.slice(loose[0].pos, inserting ? pastItsMarks(text, loose[0]) : loose[0].end); (planned.loose ??= []).push({index, found}); }
    }
    if (!matches.length && !looseCount && !directComment && needle) {
      for (const cb of commentBlocks) {
        const from = Math.max(scope.start, cb.start), to = Math.min(scope.end, cb.end);
        if (from >= to) continue;
        const headEnd = text.indexOf('\n', cb.start), head = text.slice(cb.start, headEnd < 0 ? cb.end : headEnd);
        const onAttr = /\son=((?:"(?:[^"\\]|\\.)*")|[^\s"]+)/.exec(head);
        const onStart = onAttr ? cb.start + onAttr.index + 1 : -1, onEnd = onAttr ? onStart + onAttr[0].length - 1 : -1;
        for (const at of exactMatches(text, needle, {start: from, end: to}, 4)) {
          if (onStart >= 0 && at >= onStart && at + needle.length <= onEnd) continue;
          matches.push(at);
          if (matches.length >= 2) break;
        }
        if (matches.length >= 2) break;
      }
    }
    if (matches.length !== 1) return {reason: matches.length ? 'text_ambiguous' : 'text_missing', index};
    ranges.push({pos: matches[0], removed: found, inserted: found});
    const pos = matches[0] + (inserting ? found.length : 0);
    planned.push({pos, removed: inserting ? '' : found, inserted: replacement, index});
  }
  planned.sort((a,b) => a.pos - b.pos || a.removed.length - b.removed.length);
  for (let i = 1; i < planned.length; i++) {
    const a = planned[i - 1], b = planned[i];
    if (b.pos < a.pos + a.removed.length || a.pos === b.pos && !b.removed.length) return {reason: 'changes_overlap', index: b.index, other_index: a.index, line: targets.lines.number(b.pos)};
  }
  if (blocks) for (const row of planned) fencesOnOwnLines(text, row);
  const dropped = droppedObjectLayout(text, planned); if (dropped != null) return {reason: 'object_layout_dropped', index: dropped};
  let after = text, delta = 0;
  const receipts = planned.map(row => {const start = row.pos + delta; delta += row.inserted.length - row.removed.length; return {index: row.index, start, inserted: row.inserted};});
  const splices = planned.toReversed().map(({pos, removed, inserted}) => ({pos, removed, inserted}));
  for (const row of splices) after = after.slice(0, row.pos) + row.inserted + after.slice(row.pos + row.removed.length);
  const lines = textTargets(after).lines, ordered = receipts.toSorted((a,b) => a.index - b.index);
  const written = ordered.map(({start, inserted}) => {
    const lead = /^(?:\r\n|\r|\n)/.exec(inserted)?.[0].length || 0, tail = /(?:\r\n|\r|\n)$/.exec(inserted.slice(lead))?.[0].length || 0;
    const last = lines.number(Math.max(start, start + inserted.length - tail - (inserted.length - tail > lead ? 1 : 0)));
    return [Math.min(last, lines.number(start + lead)), last];
  });
  return {text: after, splices, ranges, lines: ordered.map(row => lines.number(row.start)), written,
    ...(planned.loose ? {loose: planned.loose.map(row => ({index: row.index, found: row.found.length > 240 ? row.found.slice(0, 240) + '…' : row.found}))} : {})};
}

export function dropsMarks(span, replacement) {
  const count = value => {
    const counts = {};
    for (const mark of value.match(/[*_`~[\]|]/g) || []) counts[mark] = (counts[mark] || 0) + 1;
    for (const mark of value.match(/^[ \t]*(?:>|[-*+]|\d+[.)])[ \t]/gm) || []) counts[mark.trim()[0]] = (counts[mark.trim()[0]] || 0) + 1;
    return counts;
  };
  const held = count(span), kept = count(String(replacement));
  return Object.entries(held).some(([mark, number]) => (kept[mark] || 0) < number);
}

function codeSpans(text) {
  const spans = []; let fence = null, paragraph = null;
  const inline = end => {
    const runs = [...text.slice(paragraph, end).matchAll(/`+/g)];
    for (let at = 0; at < runs.length; at++) {
      const close = runs.findIndex((run, index) => index > at && index < at + 200 && run[0] === runs[at][0]);
      if (close > at) { spans.push({start: paragraph + runs[at].index, end: paragraph + runs[close].index}); at = close; }
    }
    paragraph = null;
  };
  for (const line of text.matchAll(/[^\n]*(?:\n|$)/g)) {
    const mark = /^ {0,3}(`{3,}|~{3,})([^\n]*)/.exec(line[0]);
    if (fence) { if (mark?.[1][0] === fence.run[0] && mark[1].length >= fence.run.length && !mark[2].trim()) { spans.push({start: fence.start, end: line.index}); fence = null; } continue; }
    if (mark || !line[0].trim()) { if (paragraph !== null) inline(line.index); if (mark) fence = {run: mark[1], start: line.index}; }
    else paragraph ??= line.index;
  }
  if (fence) spans.push({start: fence.start, end: text.length}); else if (paragraph !== null) inline(text.length);
  return spans;
}
const WORD = /[\p{L}\p{N}]/u, LINE_MARKS = /[ \t]*((?:(?:>|[-*+]|\d+[.)])[ \t]+)+)/y, LINK_END = /\]\([^)\s]*\)/y;
const PLAIN = Uint8Array.from({length: 128}, (_, code) => code > 32 && !'*_`\\~[]|-.>+'.includes(String.fromCharCode(code)) ? 1 : 0);
function plainWords(text, from, to, wide) {
  const places = new Int32Array(2 * (to - from) + 2), blank = at => at >= from && at < to && /\s/.test(text[at]), marks = wide ? '*_`\\~[' : '*_`\\';
  let words = '', length = 0, flag = -1, gap = false, begins = from === 0 || text[from - 1] === '\n';
  const put = (word, start, end) => { words += word; for (let each = 0; each < word.length; each++) { places[length++] = start; places[length++] = end; } };
  const past = pattern => { pattern.lastIndex = at; const row = pattern.exec(text); return row && pattern.lastIndex <= to ? pattern.lastIndex : 0; };
  let at = from;
  while (at < to) {
    let end = at;
    if (!begins || !wide) while (end < to && PLAIN[text.charCodeAt(end)] === 1) end++;
    if (end > at) {
      if (gap && words) put(' ', at, at);
      gap = begins = false; words += text.slice(at, end);
      for (; at < end; at++) { places[length++] = at; places[length++] = at + 1; }
      continue;
    }
    const char = text[at]; let word = char;
    if (begins && wide && (end = past(LINE_MARKS))) { gap = true; begins = false; at = end; continue; }
    end = at + 1;
    if (char === '\n') { gap = begins = true; at = end; continue; }
    if (char === ' ' || /\s/.test(char)) { gap = true; at = end; continue; }
    begins = false;
    if (marks.includes(char)) {
      while (end < to && marks.includes(text[end])) end++;
      if (!blank(at - 1) || !blank(end)) { at = end; continue; }
      end = at + 1;
    } else if (wide && char === '|') { gap = true; at = end; continue; }
    else if (wide && char === ']' && past(LINK_END)) { at = past(LINK_END); continue; }
    else if (char === '‘' || char === '’') word = "'";
    else if (char === '“' || char === '”') word = '"';
    else if (char === '-') {
      while (end < to && end < at + 3 && text[end] === '-') end++;
      if (end >= to || !WORD.test(text[end]) || at > from && (WORD.test(text[at - 1]) || text[at - 1] === '-' && flag !== at)) word = '–';
      else { word = '\0'; end = flag = at + 1; }
    } else if ('‐‑‒–—―'.includes(char)) word = '–';
    else if (char === '.' && text.startsWith('...', at) && at + 3 <= to) { word = '…'; end = at + 3; }
    if (gap && words) put(' ', at, at);
    gap = false; put(word, at, end); at = end;
  }
  return {words, places};
}
export function looseMatches(text, needle, scope = {start: 0, end: text.length}) {
  const bare = needle.replace(/\r\n?/g, '\n').replace(/^\d+: /gm, '').replace(/^[ \t]*[•·‣◦▪][ \t]+/gm, '');
  if (bare.length > 4000) return [];
  const read = [];
  for (const [wide, written] of [[false, true], [false, false], [true, false]]) {
    const quoted = plainWords(bare, 0, bare.length, wide), found = [];
    if (quoted.words.length < 2) return [];
    const {words, places} = read[+wide] ??= plainWords(text, scope.start, scope.end, wide), begins = wide && /^[ \t]*((?:(?:>|[-*+]|\d+[.)])[ \t]+)+)/.exec(bare)?.[1].replace(/\s/g, '');
    let code, seen = 0;
    for (let at = words.indexOf(quoted.words); at >= 0 && found.length < 2; at = words.indexOf(quoted.words, at + 1)) {
      let pos = places[2 * at]; const end = places[2 * (at + quoted.words.length) - 1];
      const same = [...quoted.words.matchAll(/[–…]/g)].every(({index}) => {
        const start = places[2 * (at + index)], own = places[2 * (at + index) + 1];
        if (text.slice(start, own) === bare.slice(quoted.places[2 * index], quoted.places[2 * index + 1])) return true;
        if (written) return false;
        code ??= codeSpans(text); while (code[seen]?.end <= pos) seen++;
        for (let span = seen; code[span]?.start < own; span++) if (start < code[span].end) return false;
        return true;
      });
      if (!same) continue;
      if (begins) {
        const row = /(?:^|\n)[ \t]*((?:(?:>|[-*+]|\d+[.)])[ \t]+)+)$/.exec(text.slice(Math.max(scope.start, pos - 200), pos));
        if (row?.[1].replace(/\s/g, '') !== begins) continue;
        pos -= row[1].length;
      }
      found.push({pos, end});
    }
    if (found.length) return found;
  }
  return [];
}
function pastItsMarks(text, {pos, end}) {
  const span = text.slice(pos, end), link = span.lastIndexOf('[') > span.lastIndexOf(']') && /^[*_`~]*\]\([^)\s]*\)/.exec(text.slice(end));
  if (link) end += link[0].length;
  for (const mark of ['**', '__', '~~', '`', '*', '_'])
    if (text.startsWith(mark, end) && text.slice(pos, end).split(mark).length % 2 === 0) return end + mark.length;
  return end;
}

function droppedObjectLayout(text, planned) {
  if (!text.includes('<!--md-layout:v1')) return null;
  let blocks; try {blocks = fencedBlocks(text);} catch (_) {return null;}
  for (const block of blocks) {
    const fence = block.kind === 'html' && htmlFence(block.text), marker = fence?.marker; if (!marker && !block.layout) continue;
    const at = marker ? null : block.start + block.text.lastIndexOf(block.layout), to = marker ? block.start + marker.end : at + block.layout.length, fenceEnd = marker ? block.start + fence.fenceEnd : at;
    const row = planned.find(row => row.removed !== text && row.pos < fenceEnd && row.pos + row.removed.length >= to &&
      new RegExp('^ {0,3}(?:`{3,}|~{3,})' + block.kind, 'im').test(row.inserted) && !row.inserted.includes('<!--md-layout:v1'));
    if (row) return row.index;
  }
  return null;
}

export function projectSegments(source, replacements) {
  const segments = replacements.toSorted((a,b) => a.start - b.start); let end = 0, text = '';
  for (const row of segments) {
    if (row.start < end) throw new TypeError('Block projections overlap.');
    text += source.slice(end, row.start); row.from = text.length; text += row.text; row.to = text.length; end = row.end;
  }
  text += source.slice(end);
  return {text, segments};
}
export function sourcePosition(projection, at, end = false, toSurface = false) {
  const [from, to, start, stop] = toSurface ? ['start', 'end', 'from', 'to'] : ['from', 'to', 'start', 'end'];
  let delta = 0;
  for (const row of projection.segments) {
    if (at < row[from] || at === row[from] && (!end || row.hidden && !toSurface)) break;
    if (at < row[to]) return end ? row[stop] : row[start];
    delta += row[stop] - row[start] - (row[to] - row[from]);
  }
  return at + delta;
}
export function keptRangesAfterSplice(ranges, {pos, removed, inserted}) {
  const until = pos + removed.length, delta = inserted.length - removed.length;
  return ranges.flatMap(({start, end}) => {
    if (start === end) {
      const at = start <= pos ? start : Math.max(pos, start - removed.length) + inserted.length;
      return [{start: at, end: at}];
    }
    if (end <= pos) return [{start, end}];
    if (start >= until) return [{start: start + delta, end: end + delta}];
    return [...(start < pos ? [{start, end: pos}] : []),
      ...(end > until ? [{start: pos + inserted.length, end: end + delta}] : [])];
  });
}
export function expandedChanges(projection, plan) {
  const framing = projection.segments.filter(row => row.kind === 'comments').flatMap(row => {
    const blocks = fencedBlocks(row.text);
    return [{start: row.from, end: row.from}, ...blocks.slice(1).map((block, index) => ({
      start: row.from + blocks[index].end - (/\r?\n$/.exec(blocks[index].text)?.[0].length || 0), end: row.from + block.start}))];
  });
  const ranges = plan.splices.map(row => {
    let start = row.pos, end = row.pos + row.removed.length;
    for (const segment of projection.segments) if (start < segment.to && segment.from < end || start === end && (start > segment.from && start < segment.to || segment.kind === 'comments' && start >= segment.from && start <= segment.to) ||
      segment.word && start <= segment.to + 1 && end >= segment.from - 2) {
      start = Math.min(start, segment.from); end = Math.max(end, segment.to);
    }
    return {start, end, changes: [row]};
  }).sort((a,b) => a.start - b.start || a.end - b.end);
  const merged = [];
  for (const row of ranges) {
    const last = merged.at(-1);
    if (last && row.start < last.end) {last.end = Math.max(last.end, row.end); last.changes.push(...row.changes);}
    else merged.push(row);
  }
  return merged.reverse().map(row => {
    const original = projection.text.slice(row.start, row.end);
    let inserted = original, kept = framing.filter(gap => gap.start >= row.start && gap.end <= row.end)
      .map(gap => ({start: gap.start - row.start, end: gap.end - row.start}));
    for (const change of row.changes.sort((a,b) => b.pos - a.pos || b.removed.length - a.removed.length)) {
      const at = change.pos - row.start; inserted = inserted.slice(0, at) + change.inserted + inserted.slice(at + change.removed.length);
    }
    if (kept.length) {
      const body = text => projectSegments(text, fencedBlocks(text).filter(block => block.kind === 'rapier-comment')
        .map(block => ({start: block.start, end: block.end - (/\r?\n$/.exec(block.text)?.[0].length || 0), text: ''})));
      const before = body(original), after = body(inserted);
      for (const segment of before.segments.toReversed())
        kept = keptRangesAfterSplice(kept, {pos: segment.start, removed: original.slice(segment.start, segment.end), inserted: ''});
      const edits = diff(before.text, after.text, {_unit: 'char'}).edits;
      if (edits.some(edit => edit.coarse && kept.some(gap => gap.start === gap.end
        ? edit.before[0] < gap.start && gap.start < edit.before[1]
        : edit.before[0] < gap.end && gap.start < edit.before[1]))) throw new TypeError('comment_framing_requires_exact_changes');
      for (const edit of edits.toReversed())
        kept = keptRangesAfterSplice(kept, {pos: edit.before[0], removed: before.text.slice(...edit.before), inserted: after.text.slice(...edit.after)});
      kept = kept.map(gap => ({start: sourcePosition(after, gap.start, gap.start !== gap.end), end: sourcePosition(after, gap.end)}));
    }
    return {...row, inserted, framing: kept, pos: sourcePosition(projection, row.start), until: sourcePosition(projection, row.end, true)};
  });
}
