// SPDX-License-Identifier: MIT
import {markdownParser, markdownBodyOffset} from './md-assets.mjs';
import {parseComments} from './md-comments.mjs';
import {isInkClose, isPageBreakLine, matchInkOpen} from './md-marks.mjs';
import {pageFrontMatter} from './document-settings.mjs';
import {parseLayout} from './md-layout.mjs';
import {willMarkerOf} from '../agent/will.mjs';
import {WORD_SIDECAR_OPEN, isWordSidecarBlock} from './word-sidecar.mjs';
import {wordRecordLast} from './word-record.mjs';

const EMPTY = '<!-- -->';
const own = comment => isPageBreakLine(comment) || isInkClose(comment) || matchInkOpen(comment)?.length === comment.length || !!parseLayout(comment) || !!willMarkerOf(comment) ||
  /^<!-- rapier-block:[\w-]+ rapier-(?:draw|water|paint|svg|signature) -->$/.test(comment);
const emptied = text => text.replace(/<!--[\s\S]*?(?:-->|$)|<\?[\s\S]*?(?:\?>|$)|<![a-zA-Z[][\s\S]*?(?:>|$)/g, comment => own(comment) ? comment : EMPTY);
const quoted = text => new RegExp(text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&').replace(/\n/g, '\\r?\\n[ \\t>]*'), 'g');

export function withoutRecords(source) {
  source = wordRecordLast(source);
  const {record} = parseComments(source);
  if (record) source = source.slice(0, record.start) + source.slice(record.end);
  const at = source.lastIndexOf('\n' + WORD_SIDECAR_OPEN), offset = markdownBodyOffset(source);
  if (at < 0 || !isWordSidecarBlock(source.slice(at + 1))) return source;
  const line = source.slice(offset, at + 1).split('\n').length - 1;
  return markdownParser().parse(source.slice(offset), {}).some(token => token.type === 'html_block' && !token.level && token.map[0] === line) ? source.slice(0, at + 1) : source;
}

export function sourceForOthers(source) {
  const {record} = parseComments(source);
  if (record) source = source.slice(0, record.start) + source.slice(record.end);
  const at = source.lastIndexOf('\n' + WORD_SIDECAR_OPEN), offset = markdownBodyOffset(source);
  if (!offset && !source.includes('<!') && !source.includes('<?') && !source.includes(']:')) return source;
  const front = offset ? pageFrontMatter(source) : '';
  const body = source.slice(offset), env = {}, tokens = markdownParser().parse(body, env), starts = [0];
  for (let i = body.indexOf('\n'); i >= 0; i = body.indexOf('\n', i + 1)) starts.push(i + 1);
  const lower = body.toLowerCase(), base = label => label.toLowerCase().replace(/\/\d+$/, ''), defined = new Map();
  for (const {type, meta} of tokens) if (type === 'reference_definition') defined.set(base(meta.label), (defined.get(base(meta.label)) || 0) + 1);
  const pointed = (text, label) => text.split('[' + label + ']').length + text.split('[' + label + '/').length - 2;
  const used = label => /^font:/i.test(label) || pointed(lower, base(label)) > (defined.get(base(label)) || 1);
  const place = map => [starts[map[0]], starts[map[1]] ?? body.length], edits = [], covered = new Uint8Array(starts.length + 1);
  let row = null, along = 0;
  for (const token of tokens) {
    if (token.type === 'tr_open') { row = token.map; along = 0; } else if (token.type === 'tr_close') row = null;
    const lines = token.map || token.type === 'inline' && row; if (!lines) continue;
    const [from, to] = place(lines), raw = body.slice(from, to);
    if (token.type !== 'reference_definition' && (token.type === 'inline' || !token.nesting)) covered.fill(1, lines[0], lines[1]);
    if (token.type === 'reference_definition') {
      covered.fill(1, lines[0], lines[1]);
      if (!used(token.meta.label)) edits.push([from + raw.indexOf('['), from + raw.trimEnd().length, EMPTY]);
    }
    if (token.type === 'html_block') {
      const text = offset + from === at + 1 && isWordSidecarBlock(raw) ? '' : emptied(raw);
      if (text !== raw) edits.push([from, to, text]);
    } else if (token.type === 'inline') {
      let cursor = from + (token.map ? 0 : along);
      for (const child of token.children || []) {
        if (child.type !== 'code_inline' && child.type !== 'html_inline' || !child.content) continue;
        const find = quoted(child.content); find.lastIndex = cursor - from;
        const hit = find.exec(raw); if (!hit) continue;
        cursor = from + hit.index + hit[0].length;
        if (child.type === 'html_inline' && emptied(hit[0]) !== hit[0]) edits.push([cursor - hit[0].length, cursor, EMPTY]);
      }
      along = cursor - from;
    }
  }
  for (let line = 0; line < starts.length; line++) {
    const from = starts[line], raw = body.slice(from, starts[line + 1] ?? body.length), start = !covered[line] && /^[ \t>]*\[\^[^\]\n]+\]:/.test(raw); if (!start) continue;
    let next = line + 1;
    while (next < starts.length && !covered[next] && !/^[ \t>]*\[\^[^\]\n]+\]:/.test(body.slice(starts[next], starts[next + 1] ?? body.length))) next++;
    const to = starts[next] ?? body.length;
    edits.push([from, to, EMPTY + /\s*$/.exec(body.slice(from, to))[0]]); line = next - 1;
  }
  let clean = body;
  for (const [from, to, text] of edits.sort((a, b) => b[0] - a[0])) clean = clean.slice(0, from) + text + clean.slice(to);
  if (clean !== body) clean = clean.replace(/\s+$/, '') + (/\r?\n/.exec(body)?.[0] ?? '\n');
  return front + (offset && !front ? clean.replace(/^(?:[ \t]*\r?\n)+/, '') : clean);
}
