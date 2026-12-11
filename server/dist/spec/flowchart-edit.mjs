// SPDX-License-Identifier: AGPL-3.0-only
import {FLOWCHART_REASONS, FLOWCHART_RESERVED, FLOWCHART_SHAPES, parseFlowchart} from "./flowchart-parse.mjs";
export function editFlowchartLabel(source, target, value) {
  const labels = {}, parsed = parseFlowchart(source, labels);
  if (!parsed.ok) return parsed;
  if (target?.kind === 'edge') {
    const where = labels.structure.pairs.get(target.id);
    if (where && (where.chain.groups[where.link].length > 1 || where.chain.groups[where.link + 1].length > 1))
      return setFlowchartEdgeLabel(source, target.id, value);
  }
  const span = labels[target?.kind + 's']?.get(target.id);
  if (!span || typeof value !== 'string' || value.includes('"'))
    return {ok: false, reason: 'Use a plain-text label without double quotes.'};
  value = value.replace(/\r\n?|\n/g, '<br>');
  const inserted = span.implicit ? '["' + value + '"]' : '"' + value + '"';
  const next = source.slice(0, span.start) + inserted + source.slice(span.end);
  const admitted = parseFlowchart(next);
  if (!admitted.ok) return admitted;
  return {ok: true, source: next, splice: {pos: span.start, removed: source.slice(span.start, span.end), inserted}};
}
const FLOWCHART_EDIT_REASONS = Object.freeze({
  ...FLOWCHART_REASONS,
  flowchart_empty: 'A flowchart needs at least one box.',
  flowchart_group: 'A subgraph needs at least one box.',
  edit_target: 'That part of the flowchart is gone.',
  edit_same: 'A box cannot connect to itself.',
  edit_twice: 'Those boxes are already connected.',
  edit_label: 'Use a plain-text label without double quotes.',
  edit_shape: 'Rapier does not draw that shape.',
  edit_direction: 'Use TD, TB, BT, LR or RL.'
});
const flowchartReason = code => FLOWCHART_EDIT_REASONS[code] || FLOWCHART_REASONS[code];
const flowchartEol = source => /\r\n|\n|\r/.exec(source)?.[0] || '\n';
const flowchartRefuse = code => ({ok: false, code, reason: flowchartReason(code)});
function flowchartAnalyze(source) {
  const spans = {}, parsed = parseFlowchart(source, spans);
  if (!parsed.ok) return {ok: false, code: parsed.code, reason: flowchartReason(parsed.code)};
  return {ok: true, graph: parsed.graph, spans, structure: spans.structure};
}
function flowchartAdmit(source, next, extra = {}) {
  const parsed = parseFlowchart(next);
  if (!parsed.ok) return {ok: false, code: parsed.code, reason: flowchartReason(parsed.code)};
  return {ok: true, source: next, ...extra};
}
export function nextFlowchartId(graph) {
  const used = new Set([...graph.nodes.map(node => node.id), ...graph.groups.map(group => group.id)].map(id => id.toLowerCase()));
  const free = id => !used.has(id.toLowerCase()) && !FLOWCHART_RESERVED.has(id);
  const letters = 'ABCDEFGHIJKLMNPQRSTUVWYZ';
  for (const letter of letters) if (free(letter)) return letter;
  for (let n = 1; ; n++) for (const letter of letters) if (free(letter + n)) return letter + n;
}
const flowchartLineIndent = (source, at) => {
  const lineStart = Math.max(source.lastIndexOf('\n', at - 1), source.lastIndexOf('\r', at - 1)) + 1;
  return /^[ \t]*/.exec(source.slice(lineStart, at))[0];
};
function flowchartAppend(source, structure, text) {
  const end = source.trimEnd().length;
  const last = structure.statements.at(-1);
  const indent = last ? flowchartLineIndent(source, last.start) : '    ';
  const lead = indent || (structure.statements.length ? '' : '    ');
  return {pos: end, inserted: flowchartEol(source) + lead + text};
}
const flowchartSplice = (source, splice) => ({pos: splice.pos, removed: splice.removed ?? '', inserted: splice.inserted,
  source: source.slice(0, splice.pos) + splice.inserted + source.slice(splice.pos + (splice.removed?.length ?? 0))});
const flowchartQuote = label => {
  if (typeof label !== 'string' || label.includes('"') || !label.trim()) return null;
  return '"' + label.replace(/\r\n?|\n/g, '<br>') + '"';
};
function flowchartWithout(source, tokens, id, index = tokens.findIndex(token => token.id === id)) {
  if (index < 0) return source.slice(tokens[0].start, tokens.at(-1).end);
  if (tokens.length === 1) return '';
  const start = index === tokens.length - 1 ? tokens[index - 1].end : tokens[index].start;
  const end = index === tokens.length - 1 ? tokens[index].end : tokens[index + 1].start;
  return source.slice(tokens[0].start, start) + source.slice(end, tokens.at(-1).end);
}
function flowchartPairRemainder(source, chain, index, from, to, fromIndex, toIndex) {
  const left = chain.groups[index], right = chain.groups[index + 1];
  const join = source.slice(left.at(-1).end, right[0].start);
  const a = flowchartWithout(source, left, from, fromIndex), b = flowchartWithout(source, right, to, toIndex);
  const token = left[fromIndex ?? left.findIndex(token => token.id === from)];
  return [a && a + join + source.slice(right[0].start, right.at(-1).end),
    b && source.slice(token.start, token.end) + join + b].filter(Boolean);
}
export function addFlowchartBox(source, fromId, label) {
  const info = flowchartAnalyze(source);
  if (!info.ok) return info;
  if (!info.graph.nodes.some(node => node.id === fromId)) return flowchartRefuse('edit_target');
  const quoted = flowchartQuote(label);
  if (quoted === null) return flowchartRefuse(typeof label === 'string' && !label.trim() ? 'flowchart_empty_label' : 'edit_label');
  const id = nextFlowchartId(info.graph);
  const splice = flowchartAppend(source, info.structure, fromId + ' --> ' + id + '[' + quoted + ']');
  const next = flowchartSplice(source, splice), admitted = flowchartAdmit(source, next.source, {id, splice: {pos: next.pos, removed: '', inserted: next.inserted}});
  return admitted;
}
export function connectFlowchartBoxes(source, fromId, toId) {
  const info = flowchartAnalyze(source);
  if (!info.ok) return info;
  const known = id => info.graph.nodes.some(node => node.id === id);
  if (!known(fromId) || !known(toId)) return flowchartRefuse('edit_target');
  if (fromId === toId) return flowchartRefuse('edit_same');
  if (info.graph.edges.some(edge => edge.from === fromId && edge.to === toId)) return flowchartRefuse('edit_twice');
  const next = flowchartSplice(source, flowchartAppend(source, info.structure, fromId + ' --> ' + toId));
  return flowchartAdmit(source, next.source, {splice: {pos: next.pos, removed: '', inserted: next.inserted}});
}
function flowchartRemoval(source, start, end) {
  const eol = /\r\n|\n|\r/y;
  let lineStart = start, lineEnd = end;
  while (lineStart > 0 && source[lineStart - 1] !== '\n' && source[lineStart - 1] !== '\r') lineStart--;
  while (lineEnd < source.length && source[lineEnd] !== '\n' && source[lineEnd] !== '\r') lineEnd++;
  const before = source.slice(lineStart, start), after = source.slice(end, lineEnd);
  if (/^[ \t]*$/.test(before) && /^[ \t]*;?[ \t]*$/.test(after)) {
    eol.lastIndex = lineEnd;
    const tail = eol.exec(source)?.[0];
    if (tail) return {pos: lineStart, removed: source.slice(lineStart, lineEnd + tail.length)};
    if (lineStart > 0) {
      const head = /(?:\r\n|\n|\r)$/.exec(source.slice(0, lineStart))[0];
      return {pos: lineStart - head.length, removed: source.slice(lineStart - head.length, lineEnd)};
    }
    return {pos: lineStart, removed: source.slice(lineStart, lineEnd)};
  }
  const semicolon = /^[ \t]*;[ \t]*/.exec(after);
  if (semicolon) return {pos: start, removed: source.slice(start, end + semicolon[0].length)};
  return {pos: start, removed: source.slice(start, end)};
}
function flowchartRechain(source, chain, {dropNode = null, dropPair = null, keep = new Set()}) {
  const groups = chain.groups.map(tokens => tokens.filter(token => token.id !== dropNode));
  const text = token => source.slice(token.start, token.end);
  const linkText = link => source.slice(link.start, link.end).trimEnd();
  const groupText = (index, whole) => {
    const kept = groups[index];
    return !whole && kept.length === chain.groups[index].length
      ? source.slice(kept[0].start, kept.at(-1).end) : kept.map(text).join(' & ');
  };
  const alive = chain.links.map((link, index) => groups[index].length && groups[index + 1].length);
  const pieces = [], mentioned = new Set();
  const run = (from, to) => {
    if (from === to) {
      for (const token of groups[from]) if (keep.has(token.id) || text(token) !== token.id) { pieces.push(text(token)); mentioned.add(token.id); }
      return;
    }
    for (let index = from; index <= to; index++) for (const token of groups[index]) mentioned.add(token.id);
    const intact = groups.slice(from, to + 1).every((kept, index) => kept.length === chain.groups[from + index].length);
    if (intact) { pieces.push(source.slice(groups[from][0].start, groups[to].at(-1).end)); return; }
    let out = groupText(from);
    for (let index = from; index < to; index++) out += ' ' + linkText(chain.links[index]) + ' ' + groupText(index + 1);
    pieces.push(out);
  };
  let from = 0;
  for (let index = 0; index <= chain.links.length; index++) {
    const cut = index === chain.links.length || !alive[index] || (dropPair && dropPair.link === index);
    if (!cut) continue;
    if (groups[from].length) run(from, index);
    if (dropPair && dropPair.link === index && alive[index]) {
      pieces.push(...flowchartPairRemainder(source, chain, index, dropPair.from, dropPair.to, dropPair.fromIndex, dropPair.toIndex));
      for (const [ai, a] of chain.groups[index].entries()) for (const [bi, b] of chain.groups[index + 1].entries())
        if (!(ai === dropPair.fromIndex && bi === dropPair.toIndex)) { mentioned.add(a.id); mentioned.add(b.id); }
    }
    from = index + 1;
  }
  return {pieces, mentioned};
}
function flowchartApplyDrop(source, info, drop, keep) {
  const splices = [], mentioned = new Set();
  for (const row of info.structure.statements) {
    if (row.kind === 'chain') {
      const mentions = drop.node && row.groups.some(tokens => tokens.some(token => token.id === drop.node));
      const pair = drop.pair && drop.pair.chain === row;
      if (!mentions && !pair) { for (const tokens of row.groups) for (const token of tokens) mentioned.add(token.id); continue; }
      const {pieces, mentioned: kept} = flowchartRechain(source, row, {dropNode: drop.node, dropPair: pair ? drop.pair : null, keep});
      for (const id of kept) mentioned.add(id);
      if (!pieces.length) {
        const removal = flowchartRemoval(source, row.start, row.end);
        splices.push({...removal, inserted: ''});
      } else {
        const indent = flowchartLineIndent(source, row.start), eol = flowchartEol(source);
        splices.push({pos: row.start, removed: source.slice(row.start, row.end), inserted: pieces.join(eol + indent)});
      }
    } else if (drop.node && (row.kind === 'class' || row.kind === 'style') && row.ids.includes(drop.node)) {
      const rest = row.ids.filter(id => id !== drop.node);
      if (!rest.length) splices.push({...flowchartRemoval(source, row.start, row.end), inserted: ''});
      else splices.push({pos: row.listStart, removed: source.slice(row.listStart, row.listEnd), inserted: rest.join(',')});
    }
  }
  let next = source;
  for (const splice of splices.sort((a, b) => b.pos - a.pos)) next = next.slice(0, splice.pos) + splice.inserted + next.slice(splice.pos + splice.removed.length);
  return {next, mentioned, splices: splices.sort((a, b) => a.pos - b.pos)};
}
function flowchartDrop(source, info, drop, expect) {
  let result = flowchartApplyDrop(source, info, drop, new Set());
  const missing = expect.filter(id => !result.mentioned.has(id));
  if (missing.length) result = flowchartApplyDrop(source, info, drop, new Set(missing));
  return flowchartAdmit(source, result.next, {splice: result.splices[0], splices: result.splices});
}
export function deleteFlowchartBox(source, id) {
  const info = flowchartAnalyze(source);
  if (!info.ok) return info;
  if (!info.graph.nodes.some(node => node.id === id)) return flowchartRefuse('edit_target');
  return flowchartDrop(source, info, {node: id}, info.graph.nodes.map(node => node.id).filter(other => other !== id));
}
export function deleteFlowchartEdge(source, index) {
  const info = flowchartAnalyze(source);
  if (!info.ok) return info;
  const edge = info.graph.edges[index], where = info.structure.pairs.get(index);
  if (!edge || !where) return flowchartRefuse('edit_target');
  return flowchartDrop(source, info, {pair: {...where, from: edge.from, to: edge.to}}, info.graph.nodes.map(node => node.id));
}
export function setFlowchartShape(source, id, shape) {
  const info = flowchartAnalyze(source);
  if (!info.ok) return info;
  const delimiters = FLOWCHART_SHAPES.find(row => row[2] === shape);
  if (!delimiters) return flowchartRefuse('edit_shape');
  const span = info.spans.nodes.get(id);
  if (!span) return flowchartRefuse('edit_target');
  const [open, close] = delimiters;
  if (span.implicit) {
    const label = info.graph.nodes.find(node => node.id === id).label, quoted = flowchartQuote(label);
    if (quoted === null) return flowchartRefuse('edit_label');
    if (shape === 'rect') return {ok: true, source, splice: null};
    const inserted = open + quoted + close, next = flowchartSplice(source, {pos: span.end, inserted});
    return flowchartAdmit(source, next.source, {splice: {pos: span.end, removed: '', inserted}});
  }
  if (span.shape === shape) return {ok: true, source, splice: null};
  const closed = flowchartSplice(source, {pos: span.closeAt, removed: span.close, inserted: close});
  const opened = flowchartSplice(closed.source, {pos: span.openAt, removed: span.open, inserted: open});
  return flowchartAdmit(source, opened.source, {splice: {pos: span.openAt, removed: source.slice(span.openAt, span.closeAt + span.close.length), inserted: opened.source.slice(span.openAt, span.closeAt + close.length - span.close.length + open.length)}});
}
export function setFlowchartDirection(source, direction) {
  const info = flowchartAnalyze(source);
  if (!info.ok) return info;
  if (!['TD', 'TB', 'BT', 'LR', 'RL'].includes(direction)) return flowchartRefuse('edit_direction');
  const head = info.structure.header;
  const current = source.slice(head.directionStart ?? head.end, head.end);
  if (head.directionStart !== null && (current === direction || current === 'TB' && direction === 'TD' || current === 'TD' && direction === 'TB')) return {ok: true, source, splice: null};
  const splice = head.directionStart === null ? {pos: head.end, removed: '', inserted: ' ' + direction} : {pos: head.directionStart, removed: current, inserted: direction};
  return flowchartAdmit(source, flowchartSplice(source, splice).source, {splice});
}
export function setFlowchartEdgeLabel(source, index, label) {
  const info = flowchartAnalyze(source);
  if (!info.ok) return info;
  const where = info.structure.pairs.get(index);
  if (!where) return flowchartRefuse('edit_target');
  const {chain, link} = where, left = chain.groups[link], right = chain.groups[link + 1];
  if (left.length > 1 || right.length > 1) {
    const quoted = flowchartQuote(label);
    if (quoted === null) return flowchartRefuse('edit_label');
    const edge = info.graph.edges[index], span = info.spans.edges.get(index), op = chain.links[link];
    let join = source.slice(left.at(-1).end, right[0].start);
    const offset = left.at(-1).end;
    if (span) join = join.slice(0, span.start - offset) + quoted + join.slice(span.end - offset);
    else join = join.slice(0, op.specEnd - offset) + '|' + quoted + '|' + join.slice(op.specEnd - offset);
    const a = left[where.fromIndex], b = right[where.toIndex];
    const selected = source.slice(a.start, a.end) + join + source.slice(b.start, b.end);
    const before = link ? source.slice(chain.start, left.at(-1).end) : '';
    const after = link + 1 < chain.links.length ? source.slice(right[0].start, chain.end) : '';
    const parts = [before, ...flowchartPairRemainder(source, chain, link, edge.from, edge.to, where.fromIndex, where.toIndex), selected, after].filter(Boolean);
    const splice = {pos: chain.start, removed: source.slice(chain.start, chain.end),
      inserted: parts.join(flowchartEol(source) + flowchartLineIndent(source, chain.start))};
    return flowchartAdmit(source, flowchartSplice(source, splice).source, {splice});
  }
  if (where.chain.links[where.link].labelled) return editFlowchartLabel(source, {kind: 'edge', id: index}, label);
  const quoted = flowchartQuote(label), spec = where.chain.links[where.link].specEnd;
  if (quoted === null) return flowchartRefuse(typeof label === 'string' && !label.trim() ? 'flowchart_empty_label' : 'edit_label');
  if (spec === null) return flowchartRefuse('edit_target');
  const splice = {pos: spec, removed: '', inserted: '|' + quoted + '|'};
  return flowchartAdmit(source, flowchartSplice(source, splice).source, {splice});
}
function flowchartChanges(source, splices) {
  let next = source;
  for (const splice of splices.slice().sort((a, b) => b.pos - a.pos)) {
    if (source.slice(splice.pos, splice.pos + splice.removed.length) !== splice.removed) return flowchartRefuse('edit_target');
    next = next.slice(0, splice.pos) + splice.inserted + next.slice(splice.pos + splice.removed.length);
  }
  return flowchartAdmit(source, next, {splices, splice: splices[0] || null});
}
export function deleteFlowchartSubgraph(source, id) {
  const info = flowchartAnalyze(source);
  if (!info.ok) return info;
  if (!info.graph.groups.some(group => group.id === id)) return flowchartRefuse('edit_target');
  const splices = info.structure.statements.filter(row => row.id === id && ['subgraph', 'end'].includes(row.kind))
    .map(row => ({...flowchartRemoval(source, row.start, row.end), inserted: ''}));
  return flowchartChanges(source, splices);
}
export function renameFlowchartSubgraph(source, id, title) {
  return editFlowchartLabel(source, {kind: 'group', id}, title);
}
export function moveFlowchartBoxes(source, ids, target = null) {
  const info = flowchartAnalyze(source);
  if (!info.ok) return info;
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length ||
      ids.some(id => !info.graph.nodes.some(node => node.id === id)) ||
      target !== null && !info.graph.groups.some(group => group.id === target)) return flowchartRefuse('edit_target');
  const moving = new Set(ids), splices = [], lifted = [], eol = flowchartEol(source);
  const oldGroups = info.graph.groups.filter(group => group.id !== target && group.members.some(id => moving.has(id)));
  for (const group of oldGroups) {
    const remaining = group.members.filter(id => !moving.has(id));
    const rows = info.structure.statements.filter(row => row.kind === 'chain' && row.group === group.id);
    const affected = rows.filter(row => row.groups.some(tokens => tokens.some(token => moving.has(token.id))));
    for (const row of affected) {
      lifted.push(flowchartLineIndent(source, row.start) + source.slice(row.start, row.end));
      splices.push({...flowchartRemoval(source, row.start, row.end), inserted: ''});
    }
    const retained = new Set(rows.filter(row => !affected.includes(row)).flatMap(row => row.groups.flatMap(tokens => tokens.map(token => token.id))));
    const needed = remaining.filter(id => !retained.has(id));
    if (needed.length) {
      const end = info.structure.statements.find(row => row.kind === 'end' && row.id === group.id);
      splices.push({pos: end.start, removed: '', inserted: needed.join(eol + flowchartLineIndent(source, end.start)) + eol + flowchartLineIndent(source, end.start)});
    }
  }
  if (lifted.length) splices.push({pos: info.structure.header.end, removed: '', inserted: eol + lifted.join(eol)});
  if (target !== null) {
    const group = info.graph.groups.find(group => group.id === target), incoming = ids.filter(id => !group.members.includes(id));
    if (incoming.length) {
      const end = info.structure.statements.find(row => row.kind === 'end' && row.id === target);
      splices.push({pos: end.start, removed: '', inserted: incoming.join(eol + flowchartLineIndent(source, end.start)) + eol + flowchartLineIndent(source, end.start)});
    }
  }
  return flowchartChanges(source, splices);
}
export function addFlowchartSubgraph(source, id, title, members) {
  const info = flowchartAnalyze(source);
  if (!info.ok) return info;
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || FLOWCHART_RESERVED.has(id) ||
      [...info.graph.nodes, ...info.graph.groups].some(node => node.id === id)) return flowchartRefuse('flowchart_id_conflict');
  const quoted = flowchartQuote(title);
  if (quoted === null) return flowchartRefuse('edit_label');
  if (!Array.isArray(members)) return flowchartRefuse('edit_target');
  const ungrouped = members.length ? moveFlowchartBoxes(source, members, null) : {ok:true, source, splices:[]};
  if (!ungrouped.ok) return ungrouped;
  const eol = flowchartEol(source), at = source.length;
  const inserted = (ungrouped.source.endsWith(eol) ? '' : eol) + 'subgraph ' + id + '[' + quoted + ']' + eol +
    members.map(member => '    ' + member).join(eol) + eol + 'end' + eol;
  return flowchartAdmit(source, ungrouped.source + inserted, {id, splices: [...ungrouped.splices, {pos: at, removed: '', inserted}]});
}
