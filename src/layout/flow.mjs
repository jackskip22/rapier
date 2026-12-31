// SPDX-License-Identifier: MIT

export const FLOAT = 'rapier-flow-float', JUMP = 'data-rapier-jump';
const px = value => Math.round(value * 100) / 100 + 'px';

export function closedRows(obstacles, width) {
  const slices = obstacles.filter(slice => slice.height > 0 && slice.x < width && slice.x + slice.width > 0).sort((a, b) => a.y - b.y), rows = [];
  const steps = [...new Set(slices.flatMap(slice => [slice.y, slice.y + slice.height]).map(y => Math.round(Math.max(0, y) * 100) / 100))].sort((a, b) => a - b);
  let next = 0, open = [];
  for (let index = 0; index + 1 < steps.length; index++) {
    const y = steps[index], end = steps[index + 1], middle = (y + end) / 2;
    while (next < slices.length && slices[next].y < middle) open.push(slices[next++]);
    open = open.filter(slice => slice.y + slice.height > middle);
    rows.push({y, height: end - y, closed: open.map(slice => [Math.max(0, slice.x), Math.min(width, slice.x + slice.width)])});
  }
  for (const row of rows) {
    const runs = row.closed.sort((a, b) => a[0] - b[0]); row.closed = [];
    for (const run of runs) {
      const last = row.closed.at(-1);
      if (last && run[0] <= last[1]) last[1] = Math.max(last[1], run[1]); else row.closed.push(run);
    }
  }
  return rows;
}
export function freeRuns(closed, width, floor) {
  const free = []; let x = 0;
  for (const [left, right] of closed) { if (left - x >= floor) free.push([x, left]); x = Math.max(x, right); }
  if (width - x >= floor) free.push([x, width]);
  return free;
}
function sided(rows, width, floor) {
  const free = rows.map(row => row.closed.length ? freeRuns(row.closed, width, floor) : [[0, width]]);
  for (let at = 0; at < free.length; at++) {
    if (free[at].length < 2) continue;
    let end = at, first = 0, last = 0;
    for (; end < free.length && free[end].length > 1; end++) { const runs = free[end]; first += runs[0][1] - runs[0][0]; last += runs.at(-1)[1] - runs.at(-1)[0]; }
    for (; at < end; at++) free[at] = [last > first * 1.05 ? free[at].at(-1) : free[at][0]];
  }
  return free;
}

export function bandsOf(rows, width, floor, stretches = []) {
  const bands = stretches.flatMap(stretch => stretch.bands), free = sided(rows, width, floor);
  rows.forEach((row, index) => {
    let parts = [[row.y, row.y + row.height]];
    for (const {top, end} of stretches) parts = parts.flatMap(([a, b]) => b <= top || a >= end ? [[a, b]] : [[a, Math.min(b, top)], [Math.max(a, end), b]].filter(([c, d]) => d > c));
    for (const [a, b] of parts) bands.push({y: a, height: b - a, free: free[index]});
  });
  return bands.sort((a, b) => a.y - b.y);
}

export function besideMarks(rows, width, floor, top, end, inset, side = 'left') {
  return bandsOf(rows.filter(row => row.y < end && row.y + row.height > top), width, floor).map(({y, height, free}) => {
    const from = Math.max(y, top), [run] = free;
    return {y: from, height: Math.min(y + height, end) - from, free: !run ? [] : side === 'left' ? [[run[0] > .5 ? run[0] + inset : 0, run[1]]] : [[run[0], run[1] < width - .5 ? run[1] - inset : width]]};
  });
}

export function floatPieces(bands, width, line = 0) {
  const pieces = []; let piece = null, before = null, y = bands.length ? bands[0].y : 0;
  const open = () => { pieces.push(piece = {y, height: 0, left: 0, right: 0, steps: []}); };
  const put = (into, height, left, right) => {
    const last = into.steps.at(-1);
    if (last && last.left === left && last.right === right) last.height += height; else into.steps.push({y: into.height, height, left, right});
    into.left = Math.max(into.left, left); into.right = Math.max(into.right, right); into.height += height;
  };
  const whole = part => part.left >= width || part.right >= width;
  const meets = (part, left, right, room) => Math.max(part.left, left) + Math.max(part.right, right) > width - room;
  const split = () => {
    const from = piece.height - line, {y: top, steps} = piece, parts = [{y: top, height: 0, left: 0, right: 0, steps: []}, {y: top + from, height: 0, left: 0, right: 0, steps: []}];
    for (const step of steps) for (const [part, start, end] of [[parts[0], step.y, Math.min(step.y + step.height, from)], [parts[1], Math.max(step.y, from), step.y + step.height]])
      if (end > start) put(part, end - start, step.left, step.right);
    pieces.splice(-1, 1, ...parts); piece = parts[1];
  };
  const add = (height, left, right) => {
    if (!(height > 0)) return;
    const closed = whole({left, right});
    if (!piece) open();
    else if (meets(piece, left, right, -.01) || !closed && before && meets(before, left, right, 1)) {
      const over = line > 0 && !closed && !whole(piece);
      if (over && piece.height > line) split();
      before = over ? piece : null; open();
    }
    put(piece, height, left, right); y += height;
  };
  for (const {y: top, height, free} of bands) {
    add(top - y, 0, 0);
    add(top + height - Math.max(top, y), free.length ? free[0][0] : width, free.length ? width - free.at(-1)[1] : 0);
  }
  while (pieces.length && !pieces.at(-1).left && !pieces.at(-1).right) pieces.pop();
  return pieces;
}
function outline(piece, side, top) {
  const box = piece[side], points = [[side === 'left' ? 0 : box, top]];
  for (const step of piece.steps) {
    const x = side === 'left' ? step.left : box - step.right;
    points.push([x, top + step.y], [x, top + step.y + step.height]);
  }
  points.push([side === 'left' ? 0 : box, top + piece.height]);
  return 'polygon(' + points.map(([x, y]) => px(x) + ' ' + px(y)).join(',') + ')';
}
export function floatCss(piece, side, first) {
  const box = piece[side], top = first ? piece.y : 0;
  return 'float:' + side + ';clear:' + side + ';width:' + px(box) + ';height:' + px(top + piece.height) + (box ? ';shape-outside:' + outline(piece, side, top) : '');
}
const written = new WeakMap();
export function mountFloats(host, pieces) {
  const old = [...host.children].filter(child => child.classList.contains(FLOAT)); let index = 0;
  pieces.forEach((piece, number) => { for (const side of ['left', 'right']) {
    let box = old[index];
    if (!box) {
      box = host.ownerDocument.createElement('span'); box.className = FLOAT; box.setAttribute('aria-hidden', 'true'); box.setAttribute('contenteditable', 'false'); old.push(box);
    }
    const after = index ? old[index - 1] : null, place = after ? after.nextSibling : host.firstChild;
    if (place !== box) host.insertBefore(box, place);
    const css = floatCss(piece, side, !number);
    if (written.get(box) !== css) { box.style.cssText = css; written.set(box, css); }
    index++;
  } });
  for (const box of old.slice(index)) box.remove();
}

const letters = new Map();
function letterWidth(letter, {font, letterSpacing = 0}, document) {
  const key = letter + font + '|' + letterSpacing;
  if (!letters.has(key)) { const context = document.createElement('canvas').getContext('2d'); context.font = font; letters.set(key, context.measureText(letter).width + letterSpacing); }
  return letters.get(key);
}
const pitches = new Map();
function linePitch(paragraph, css) {
  const key = css.font + '|' + css.lineHeight;
  if (!pitches.has(key)) {
    const probe = paragraph.cloneNode(false); probe.removeAttribute('id'); probe.textContent = 'x\nx\nx\nx\nx';
    probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;padding:0;border:0;min-height:0;height:auto';
    paragraph.after(probe); pitches.set(key, probe.getBoundingClientRect().height / 5); probe.remove();
  }
  return pitches.get(key);
}

const PARTS = /^(A|ABBR|B|CODE|DEL|EM|I|INS|KBD|MARK|S|SAMP|SPAN|STRONG|SUB|SUP|U)$/, EDGES = ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth', 'marginLeft', 'marginRight'];
export function readWords(paragraph, prepare) {
  const view = paragraph.ownerDocument.defaultView, looks = new Map(), own = paragraph.getBoundingClientRect();
  const look = element => { if (!looks.has(element)) looks.set(element, view.getComputedStyle(element)); return looks.get(element); };
  const drawn = element => ['::before', '::after'].some(part => !['none', 'normal'].includes(view.getComputedStyle(element, part).content));
  const base = look(paragraph), language = paragraph.closest('[lang]')?.getAttribute('lang') || '';
  if (base.whiteSpace !== 'normal' || base.textWrapStyle === 'balance' || base.direction === 'rtl' || !/^(start|left)$/.test(base.textAlign) || base.writingMode !== 'horizontal-tb' ||
      Math.abs(own.width - paragraph.offsetWidth) > 1 || !/\S/.test(paragraph.textContent) || /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/.test(paragraph.textContent) || drawn(paragraph)) return null;
  const runs = [], items = [], parts = new Map();
  const partOf = element => {
    if (parts.has(element)) return parts.get(element);
    const css = look(element), box = EDGES.reduce((width, edge) => width + (parseFloat(css[edge]) || 0), 0);
    const part = !PARTS.test(element.tagName) || css.display !== 'inline' || css.cssFloat !== 'none' || !['static', 'relative'].includes(css.position) || box > .01 && element.childNodes.length !== 1 || drawn(element)
      ? null : {box, whole: css.whiteSpace === 'nowrap' || element.hasAttribute('data-rapier-source')};
    parts.set(element, part); return part;
  };
  const objectOf = element => element.nodeType === 1 && element.tagName !== 'BR' && (/^inline-|^math$/.test(look(element).display) || /^(IMG|svg|INPUT|CANVAS|IFRAME)$/.test(element.tagName) || element.matches('.math-rendered'));
  const walker = paragraph.ownerDocument.createTreeWalker(paragraph, 5, node => objectOf(node.parentElement) || node.className === FLOAT ? 2 : 1);
  for (let node; (node = walker.nextNode());) {
    const object = objectOf(node);
    if (node.nodeType === 1 && !object) { if (!partOf(node)) return null; continue; }
    const css = look(node.parentElement), font = `${css.fontStyle} ${css.fontWeight} ${css.fontSize} ${css.fontFamily}`; let extraWidth = 0, whole = object;
    for (let at = node.parentElement; at !== paragraph; at = at.parentElement) { extraWidth += parts.get(at).box; whole ||= parts.get(at).whole; }
    if (object) {
      const own = look(node);
      if (own.position === 'absolute' || own.position === 'fixed') continue;
      extraWidth += node.getBoundingClientRect().width + (parseFloat(own.marginLeft) || 0) + (parseFloat(own.marginRight) || 0) - letterWidth('.', {font}, node.ownerDocument);
    }
    runs.push({node});
    items.push({text: object ? '.' : node.data, font, letterSpacing: object ? 0 : parseFloat(css.letterSpacing) || 0, break: whole ? 'never' : 'normal', extraWidth});
  }
  const flow = prepare(paragraph, items, {whiteSpace: 'normal', wordBreak: base.wordBreak === 'keep-all' ? 'keep-all' : 'normal', language});
  return flow && {paragraph, runs, items, flow, align: base.textAlign, lineHeight: linePitch(paragraph, base)};
}

function spaceBetween(record, a, b) {
  for (let index = a.itemIndex; index <= b.itemIndex; index++) {
    const {text} = record.items[index], from = index === a.itemIndex ? text.slice(0, a.sourceEnd).trimEnd().length : 0, to = index === b.itemIndex ? b.sourceStart : text.length;
    if (/\s/.test(text.slice(from, to))) return letterWidth(' ', record.items[index], record.paragraph.ownerDocument);
  }
  return 0;
}
function boxOf(node, offset) {
  const paragraph = node.parentElement.closest('p, h1, h2, h3, h4, h5, h6'); let whole = node;
  for (let at = node.parentElement, starts = !offset; at !== paragraph; at = at.parentElement) {
    let first = node; while (first.parentElement !== at) first = first.parentElement;
    starts &&= !first.previousSibling;
    if (at.matches('code, kbd, samp, mark, [data-rapier-source]')) { if (!starts) return null; whole = at; }
  }
  return whole;
}
export function planJumps(record, {x, top, width, floor}, rows, {flowLines, slotsForBand}, spare) {
  const line = record.lineHeight, local = rows.flatMap(row => row.closed.map(([left, right]) => ({x: left - x, y: row.y, width: right - left, height: row.height})));
  const plan = flowLines(record.flow, width - spare, top, local, line, floor, 'ltr', 0, record.align);
  if (!plan || !plan.lines.some((row, index) => index && row.y === plan.lines[index - 1].y)) return null;
  const bands = [], jumps = []; let y = 0, at = NaN, cursor = 0, before = null;
  const third = line / 3, open = [[x, x + width]], close = () => {
    const band = before && bands.at(-1);
    if (!band) return;
    const {y: from, free} = band, end = x + Math.min(width, cursor + letterWidth(' ', record.items[before.itemIndex], record.paragraph.ownerDocument) + 2);
    bands.splice(-1, 1, {y: from, height: third, free: open}, {y: from + third, height: third, free: [...free.slice(0, -1), [free.at(-1)[0], end]]}, {y: from + 2 * third, height: third, free: open});
  };
  const foot = Math.max(...local.map(slice => slice.y + slice.height));
  for (const row of plan.lines) {
    if (row.y !== at) {
      close(); before = null;
      const skip = row.y - y, lead = Math.min(third, skip / 2);
      if (skip > 0) bands.push({y: top + y + lead, height: skip - lead, free: []});
      if (top + row.y >= foot) { y = row.y; break; }
      const slots = slotsForBand(width, local, top + row.y, line, Math.min(floor, width));
      bands.push({y: top + row.y, height: line, free: slots.map(slot => [x + slot.x, x + slot.x + slot.width])});
      at = row.y; y = row.y + line; cursor = slots[0].x; before = null;
    }
    const first = row.fragments[0];
    if (before && boxOf(record.runs[first.itemIndex].node, first.sourceStart) === null) return null;
    if (before && record.items[before.itemIndex].text[before.sourceEnd - 1] === '\u00ad') return null;
    const pad = row.x - cursor - (before ? spaceBetween(record, before, first) : 0);
    if (pad > .5) jumps.push({item: first.itemIndex, offset: first.sourceStart, pad, x: x + row.x, y: top + row.y});
    cursor = row.x + row.fragments.reduce((sum, part) => sum + (part.gapBefore || 0) + (part.occupiedWidth || 0), 0);
    before = row.fragments.at(-1);
  }
  close();
  return {top, end: top + y, bands, jumps};
}
function keepCaret(root, act) {
  const selection = root.ownerDocument.getSelection();
  const ends = selection?.anchorNode ? [[selection.anchorNode, selection.anchorOffset], [selection.focusNode, selection.focusOffset]] : [];
  if (!ends.some(([node]) => root.contains(node))) { act(); return; }
  const letters = (node, offset) => { const range = root.ownerDocument.createRange(); range.setStart(root, 0); range.setEnd(node, offset); return range.toString().length; };
  const point = left => {
    const walker = root.ownerDocument.createTreeWalker(root, 4); let last = null;
    for (let node; (node = walker.nextNode()); left -= node.length) {
      const fixed = node.parentElement.closest('[contenteditable="false"]');
      if (fixed && root.contains(fixed)) continue;
      if (left <= node.length) return [node, left];
      last = node;
    }
    return last ? [last, last.length] : [root, 0];
  };
  const places = ends.map(([node, offset]) => root.contains(node) ? letters(node, offset) : null);
  act();
  const stands = ([node, offset], place) => node?.nodeType === 3 && offset <= node.length && root.contains(node) && letters(node, offset) === place;
  const now = [[selection.anchorNode, selection.anchorOffset], [selection.focusNode, selection.focusOffset]];
  const [a, b] = places.map((place, index) => place === null ? ends[index] : stands(now[index], place) ? now[index] : point(place));
  if (selection.anchorNode !== a[0] || selection.anchorOffset !== a[1] || selection.focusNode !== b[0] || selection.focusOffset !== b[1]) selection.setBaseAndExtent(...a, ...b);
}
export function clearJumps(root) {
  const jumps = root.querySelectorAll('[' + JUMP + ']');
  if (jumps.length) keepCaret(root, () => { for (const jump of jumps) { const parent = jump.parentNode; jump.remove(); parent.normalize(); } });
}
export function runAcross(node, offset) {
  const partOf = at => at?.nodeType === 3 || at?.nodeType === 1 && at.hasAttribute(JUMP);
  let first = node, text = node.data, point = offset;
  for (let at = node.previousSibling; partOf(at); at = at.previousSibling) { text = at.textContent + text; point += at.textContent.length; if (at.nodeType === 3) first = at; }
  for (let at = node.nextSibling; partOf(at); at = at.nextSibling) text += at.textContent;
  return {text, point, first};
}
export function setJumps(record, jumps) {
  const words = [];
  keepCaret(record.paragraph, () => {
    for (let index = jumps.length - 1; index >= 0; index--) {
      const {item, offset, pad} = jumps[index], run = record.runs[item].node, word = offset ? run.splitText(offset) : run;
      const jump = word.ownerDocument.createElement('span'); jump.setAttribute(JUMP, ''); jump.style.paddingInlineStart = px(pad);
      boxOf(word, 0).before(jump); words[index] = {word, jump};
    }
  });
  return words;
}
export function settleJumps(record, jumps, words, origin) {
  const letter = record.paragraph.ownerDocument.createRange(); let row = NaN, moved = 0;
  const off = jumps.map((plan, index) => {
    const {word, jump} = words[index], end = jump.getClientRects()[0];
    if (word.nodeType === 3) { letter.setStart(word, 0); letter.setEnd(word, Math.min(1, word.length)); }
    const box = (word.nodeType === 3 ? letter : word).getClientRects()[0];
    if (!box || !end || Math.abs(box.top + box.height / 2 - (origin.top + plan.y + record.lineHeight / 2)) > record.lineHeight / 3 || Math.abs(end.top - box.top) > record.lineHeight / 2) return NaN;
    if (plan.y !== row) { row = plan.y; moved = 0; }
    const by = origin.left + plan.x - end.right - moved; moved += by;
    return by;
  });
  if (!off.every(by => Math.abs(by) < record.lineHeight / 2)) return false;
  off.forEach((by, index) => { if (Math.abs(by) > .05) words[index].jump.style.paddingInlineStart = px(jumps[index].pad + by); });
  return true;
}
export function createFlow({style, page, prepare, model, floorOf, fit}) {
  const jumped = new Set(), fitted = new Set(), bars = new Map(), steps = new Set(); let groups = [], refusals = 0, refused = new WeakMap();
  const rect = element => element.getBoundingClientRect(), topOf = box => box.top - page().top;
  function mount(group) {
    const {column, obstacles, stretches, floor, line} = group;
    group.rows = closedRows(obstacles.map(slice => ({...slice, x: slice.x - column.left, y: slice.y - column.top})), column.width);
    mountFloats(group.host, floatPieces(bandsOf(group.rows, column.width, floor, [...stretches.values()]), column.width, line));
  }
  function open(host, column, em) {
    const group = {host, column, floor: floorOf(em), line: em * 2, obstacles: [], stretches: new Map(), blocks: new Set(), heights: new Map(), end: 0, rows: []};
    groups.push(group);
    return group;
  }
  function add(group, slices) {
    group.obstacles.push(...slices); group.end = Math.max(group.end, ...slices.map(slice => slice.y + slice.height));
    mount(group);
  }
  function lay(group, block) {
    const {element, box, words, top} = block; group.blocks.add(element);
    const relevant = group.obstacles.filter(slice => slice.y + slice.height > top), inside = model.roomEnd(relevant, block.holds);
    if (words) {
      if (inside && /^H[1-6]$/.test(words.tagName)) { style(box, {clear: 'both'}); return; }
      if (words.tagName === 'DETAILS') style(words, {display: 'flow-root'});
      if (/^(P|H[1-6])$/.test(words.tagName)) layJumps(group, block); else layMarks(group, block);
      if (inside && topOf({top: rect(words).bottom}) > inside + .5) style(box, {clear: 'both'});
      return;
    }
    const free = () => { group.stretches.set(element, {top: top - group.column.top - 1, end: topOf({top: rect(box).bottom}) - group.column.top, bands: []}); mount(group); };
    free();
    const {left, top: start} = page(), drawn = block.drawn();
    const met = relevant.filter(slice => drawn.some(bounds => (block.inRow || slice.x < bounds.right - left && slice.x + slice.width > bounds.left - left) &&
      slice.y < bounds.bottom - start && slice.y + slice.height > bounds.top - start));
    const below = Math.max(drawn.length ? inside : 0, ...met.map(slice => slice.y + slice.height));
    if (below) { block.push(below); free(); }
  }
  function layJumps(group, {element, words, left, width, insets, em, open}) {
    const {column, stretches, floor} = group, at = {x: left - column.left, top: topOf(rect(words)) + insets.top - column.top, width, floor};
    const asked = () => JSON.stringify([words.textContent, at, group.rows]);
    if (refused.has(words) && refused.get(words) === asked() || !group.rows.some(row => row.y >= at.top - em && row.closed.length && freeRuns(row.closed, column.width, floor).length > 1)) return;
    const look = words.ownerDocument.defaultView.getComputedStyle(words), set = look.textAlign === 'justify' || look.hyphens === 'auto';
    if (set && !open) { fitJumps(group, element, words, at, linePitch(words, look)); return; }
    if (set) style(words, {'text-align': 'start !important', hyphens: 'manual !important', 'text-wrap': 'wrap !important'});
    const start = page(), origin = {left: start.left + column.left, top: start.top + column.top};
    for (const spare of [0, 4]) {
      const record = readWords(words, prepare), plan = record && planJumps(record, at, group.rows, model, spare);
      if (!plan) return;
      stretches.set(element, plan); mount(group); jumped.add(words);
      if (settleJumps(record, plan.jumps, setJumps(record, plan.jumps), origin)) return;
      clearJumps(words); jumped.delete(words); stretches.delete(element); mount(group);
    }
    refused.set(words, asked()); refusals++;
  }
  function fitJumps(group, element, words, {x, top, width, floor}, line) {
    const local = group.rows.flatMap(row => row.closed.map(([left, right]) => ({x: left - x, y: row.y, width: right - left, height: row.height}))), last = group.rows.at(-1), rows = [], bands = [];
    for (let y = top; fit && line > 0 && y < last.y + last.height; y += line) {
      const runs = model.slotsForBand(width, local, y, line, Math.min(floor, width));
      if (!runs?.length) return;
      rows.push(runs); bands.push({y, height: line, free: runs.map(run => [x + run.x, x + run.x + run.width])});
    }
    if (!rows.some(runs => runs.length > 1)) return;
    group.stretches.set(element, {top, end: top + rows.length * line, bands}); mount(group);
    if (fit.set(words, {lineHeight: line, rows})) fitted.add(words); else { group.stretches.delete(element); mount(group); }
  }
  function layMarks(group, {element, words, top, insets}) {
    const {column} = group, right = words.ownerDocument.defaultView.getComputedStyle(words).direction === 'rtl', inset = right ? insets.right : insets.left;
    if (!(inset > 0)) return;
    for (let pass = 0, was = 0; pass < 3; pass++) {
      const end = topOf({top: rect(words).bottom}) - column.top;
      if (Math.abs(end - was) < .5) break;
      was = end;
      group.stretches.set(element, {top: top - column.top, end, bands: besideMarks(group.rows, column.width, group.floor, top - column.top, end, inset, right ? 'right' : 'left')});
      mount(group);
    }
  }
  function moveMarks(element, lines) {
    const {markers, bars: runs, steps: breaks} = model.edgeMarks(element, lines), document = element.ownerDocument, view = document.defaultView;
    for (const {item, shift} of markers) style(item, {'--md-marker': 'calc(' + (item.style.getPropertyValue('--md-marker') || '0px') + ' + ' + px(shift) + ')'});
    for (const item of breaks) { item.setAttribute('data-rapier-wrap-step', ''); steps.add(item); }
    for (const {quote, runs: parts} of runs) {
      const look = view.getComputedStyle(quote), width = parseFloat(look.borderInlineStartWidth), color = look.borderInlineStartColor;
      const edge = rect(quote).top + (parseFloat(look.borderTopWidth) || 0), drawn = bars.get(element) || [];
      style(quote, {'border-inline-start-color': 'transparent', ...(look.position === 'static' ? {position: 'relative'} : {})});
      for (const part of parts) {
        const bar = document.createElement('span'); bar.className = FLOAT; bar.setAttribute('contenteditable', 'false'); bar.setAttribute('aria-hidden', 'true');
        bar.style.cssText = `position:absolute;inset-inline-start:${px(part.shift - width)};top:${px(part.top - edge)};width:${px(width)};height:${px(part.bottom - part.top)};background:${color}`;
        quote.prepend(bar); drawn.push(bar);
      }
      bars.set(element, drawn);
    }
  }
  function unjump(words) {
    clearJumps(words); jumped.delete(words);
    for (const group of groups) for (const element of group.blocks) if (element.contains(words) && group.stretches.delete(element)) mount(group);
  }
  function clear(within = null, floats = true) {
    const meant = element => !within || within(element), going = floats ? groups.filter(group => meant(group.host)) : [];
    const gone = words => meant(words) || going.some(group => [...group.blocks].some(block => block.contains(words)));
    groups = groups.filter(group => !going.includes(group));
    for (const words of fitted) if (gone(words)) { fit.leave(words); fitted.delete(words); unjump(words); }
    for (const words of jumped) if (gone(words)) unjump(words);
    for (const [element, drawn] of bars) if (meant(element)) { for (const bar of drawn) bar.remove(); bars.delete(element); }
    for (const item of steps) if (meant(item)) { item.removeAttribute('data-rapier-wrap-step'); steps.delete(item); }
    for (const group of going) mountFloats(group.host, []);
  }
  function again(group, block) {
    unjump(block.words);
    layJumps(group, block);
  }
  function fonts() { letters.clear(); pitches.clear(); refused = new WeakMap(); }
  return {open, add, lay, moveMarks, clear, again, fonts, jumped, groups: () => groups, refusals: () => refusals, groupOf: element => groups.find(group => group.blocks.has(element))};
}
