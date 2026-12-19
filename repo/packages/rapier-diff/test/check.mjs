// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const names = {'.': ['diff', 'merge'], './lines': ['diffLines', 'diffWords'], './html': ['toHTML', 'toReview', 'reviewCSS'], './review': ['review', 'blocks', 'marked', 'OPEN', 'CLOSE'], './patch': ['toPatch'],
  './merge': ['merge'], './restore': ['restore', 'restoreEdits'], './summary': ['summary'], './markdown': ['markdown'], './js': ['js']};
assert.deepEqual(Object.keys(packageJson.exports).sort(), Object.keys(names).sort());
const modules = {};
for (const [entry, exports] of Object.entries(names)) {
  modules[entry] = await import('rapier-diff' + entry.slice(1));
  assert.deepEqual(Object.keys(modules[entry]).sort(), exports.sort());
  for (const name of exports) assert.equal(typeof modules[entry][name], /^[A-Z]|CSS$/.test(name) ? 'string' : 'function');
}
const {diff, merge} = modules['.'], {restore, restoreEdits} = modules['./restore'];
for (const eol of ['\n', '\r\n']) {
  const source = ['---', 'title: Note', '---', '# Heading', '', 'Text.', ''].join(eol);
  const blocks = modules['./review'].blocks(source);
  assert.deepEqual(blocks.map(block => block.kind), ['frontmatter', 'heading', 'text']);
  assert.deepEqual(blocks.map(block => source.slice(block.from, block.to)),
    [['---', 'title: Note', '---'].join(eol), '# Heading', 'Text.']);
  const next = source.replace('Text.', 'New text.');
  const items = modules['./review'].review(source, next, diff(source, next)).items;
  const changed = items.filter(item => item.type === 'change');
  assert.equal(changed.length, 1);
  assert.equal(next.slice(changed[0].after[0].from, changed[0].after[0].to), 'New text.');
}
let comparisons = 0, restorations = 0;
function exact(before, after, options = {}) {
  const result = diff(before, after, options);
  assert.deepEqual(result, diff(before, after, options));
  let a = 0, b = 0, rebuiltA = '', rebuiltB = '';
  const ownership = result.changes.flatMap(change => change.edits).sort((a, b) => a - b);
  assert.deepEqual(ownership, result.edits.map((_, index) => index));
  for (const edit of result.edits) {
    const [startA, endA] = edit.before, [startB, endB] = edit.after;
    assert(startA >= a && endA >= startA && endA <= before.length);
    assert(startB >= b && endB >= startB && endB <= after.length);
    const gap = before.slice(a, startA); assert.equal(gap, after.slice(b, startB));
    rebuiltA += gap + before.slice(startA, endA); rebuiltB += gap + after.slice(startB, endB);
    a = endA; b = endB;
  }
  assert.equal(before.slice(a), after.slice(b));
  assert.equal(rebuiltA + before.slice(a), before); assert.equal(rebuiltB + after.slice(b), after);
  assert.equal(restore(before, after, result, []), after);
  assert.equal(restore(before, after, result, result.changes.map(change => change.id)), before);
  for (const change of result.changes) {
    let text = after;
    for (const operation of restoreEdits(before, after, result, [change.id])) {
      assert.equal(text.slice(operation.pos, operation.pos + operation.removed.length), operation.removed);
      text = text.slice(0, operation.pos) + operation.inserted + text.slice(operation.pos + operation.removed.length);
    }
    assert.equal(text, restore(before, after, result, [change.id])); restorations++;
  }
  comparisons++; return result;
}
for (const [before, after] of [
  ['', ''], ['', 'Seed'], ['Seed', ''], ['One note.\n', 'One longer note.\n'],
  ['Line A\r\nLine B\r\n', 'Line A\r\nLine C\r\n'], ['Cafe\u0301 👩🏽‍🌾', 'Cafe\u0301 👩🏽‍🌾 grows'],
  ['x\ud800y', 'x\ud800zy'], ['echo echo end', 'echo end'], ['<img src=x>', '<b>&text</b>']
]) for (const limit of [0, 10, 10000000]) exact(before, after, {limit});
exact('red red blue', 'red green blue', {from: [{pos: 4, removed: 'red', inserted: 'green'}]});
for (const pos of [0, 7]) for (const limit of [0, 17, 10000000]) {
  const result = exact('Echo.\n\nEcho.\n\n', 'Echo.\n\n', {limit, from: [{pos, removed:'Echo.\n\n', inserted:''}]});
  assert.deepEqual(result.edits.map(edit => edit.before), [[pos, pos + 7]]);
}
const linePairs = [['a\nb', 'a\r\nb'], ['a \nb', 'a\nb'], ['a\t\nb', 'a \nb'],
  ['a\n\nb\n', 'a\r\n\r\nb\r\n'], ['é\n👩🏽‍🌾 e\u0301\n', 'é\r\n👩🏽‍🌾 e\u0301 \r\n'],
  ['x\ud800y\nz', 'x\ud800y \r\nz']];
for (const depth of [-1, 0, 3]) {
  const structure = text => ({parts: depth < 0 ? [] : [Array.from({length: depth + 1}, (_, i) => i)
    .reduceRight((child, i) => ({start: 0, end: text.length, kind: 'scope', name: 'scope' + i,
      children: child ? [child] : []}), null)], links: []});
  for (const pair of linePairs) for (const [before, after] of [pair, [...pair].reverse()])
    for (const limit of [0, 15, 10000000]) for (const recorded of [false, true])
      exact(before, after, {structure, limit, from: recorded ? [{pos: 0, removed: before, inserted: after}] : undefined});
}
const reused = {};
assert(exact('a=1', 'a=2', {structure: text => Object.assign(reused,
  {parts: [], links: [], meaning: text})}).changes.every(change => change.kind !== 'format'));
function bindingReader(key, reuse) {
  const leaf = {start: 0, kind: 'definition', key, nameAt: []};
  const parent = {start: 0, kind: 'scope', name: 'root', children: [leaf]}, link = {key, at: []};
  return text => {
    const name = text.slice(0, text.indexOf(' '));
    Object.assign(leaf, {end: name.length, name}); leaf.nameAt.splice(0, 2, 0, name.length);
    parent.end = text.length; link.to = name; link.at.splice(0, 2, name.length + 1, text.length);
    const value = {parts: [parent], links: [link], meaning: text};
    return reuse ? value : structuredClone(value);
  };
}
for (const key of ['binding', 1, true, 0, false]) {
  const owned = exact('oak oak', 'pine pine', {structure: bindingReader(key, false)});
  assert.equal(owned.changes.length, 1); assert.equal(owned.changes[0].kind, 'rename');
  assert.deepEqual(exact('oak oak', 'pine pine', {structure: bindingReader(key, true)}), owned);
}
for (const link of [null, {at: null, to: 'value'}])
  assert.deepEqual(exact('a=1', 'a=2', {as: 'code', structure: text => ({parts: [], links: [link], meaning: text})}),
    {...diff('a=1', 'a=2', {as: 'code'}), fallback: {structure: 'invalid'}});
const thrown = new Error('no parser');
assert.deepEqual(exact('a b', 'a c', {structure: () => { throw thrown; }}), {...diff('a b', 'a c', {as: 'code'}), fallback: {structure: 'threw', error: thrown}});
assert.deepEqual(exact('a b', 'a c', {from: [{pos: 9, removed: 'x', inserted: ''}]}).fallback, {from: 'invalid'});
for (const reader of [() => { throw thrown; }, () => null])
  assert.deepEqual(merge('a\nb\n', 'x\nb\n', 'a\ny\n', {structure: reader}), {text: 'x\ny\n', conflicts: []});
for (const [before, after] of [['🌿a', '🌱a'], ['\r\nx', '\ny'], ['a\u0301x', 'a\u0302x']])
  assert.deepEqual(exact(before, after, {as: 'code', structure: text => ({parts: [
    {start: 0, end: 1, kind: 'piece', name: 'first'},
    {start: 1, end: text.length, kind: 'piece', name: 'second'},
  ], links: []})}), {...diff(before, after, {as: 'code'}), fallback: {structure: 'invalid'}});
const letters = text => ({parts: [...text.matchAll(/[A-Za-z]/g)].map(m =>
  ({start: m.index, end: m.index + 1, kind: 'letter', name: m[0].toLowerCase()})), links: []});
for (const tail of ['\u0301', '\uFE0F', '\u200D'])
  assert.deepEqual(merge('x b y', 'X b' + tail + ' y', 'x b Y', {structure: letters}),
    {text: 'X b' + tail + ' Y', conflicts: []});
const accentBase = 'A:apples e\u0301\nB:beans\n', accentMine = 'B:beans\nA:apples e\u0301\n';
const accentTheirs = 'A:apricots e\u0301\nB:blueberries\n';
for (const corrupt of [p => p.key = {}, p => p.nameAt = [p.start - 1, p.end],
  p => p.children = [{start: p.start, end: p.end + 1}],
  p => p.children = [{start: p.start, end: p.start, key: {}}]]) {
  const structure = text => ({parts: [...text.matchAll(/^([A-Z]):[^\n]*/gm)].map(m => {
    const part = {start: m.index, end: m.index + m[0].length, kind: 'record', name: m[1]};
    if (part.name === 'A') {
      const start = text.indexOf('e\u0301', part.start), child = {start, end: start + 1, kind: 'letter'};
      if (text === accentMine) corrupt(child);
      part.children = [child];
    }
    return part;
  }), links: []});
  assert.deepEqual(merge(accentBase, accentMine, accentTheirs, {structure}),
    {text: accentMine, conflicts: [{at: [0, accentMine.length], theirs: accentTheirs}]});
}
assert.deepEqual(merge('North\nSouth\n', 'New North\nSouth\n', 'North\nNew South\n'),
  {text: 'New North\nNew South\n', conflicts: []});
const conflict = merge('one', 'two', 'three');
assert.equal(conflict.text, 'two');
assert.equal(conflict.conflicts.reduceRight((text, row) => text.slice(0, row.at[0]) + row.theirs + text.slice(row.at[1]), conflict.text), 'three');
const structure = text => ({parts: [...text.matchAll(/^([A-Z]):[^\n]*/gm)].map(match =>
  ({start: match.index, end: match.index + match[0].length, kind: 'record', name: match[1]})), links: []});
const base = 'A:apples\nB:beans\n', moved = 'B:beans\nA:apples\n', edited = 'A:apricots\nB:beans\n';
assert.deepEqual(merge(base, moved, edited, {structure}), {text: 'B:beans\nA:apricots\n', conflicts: []});
assert.deepEqual(merge(base, edited, moved, {structure}), {text: 'B:beans\nA:apricots\n', conflicts: []});
const cycle = {}; cycle.self = cycle;
const malformed = text => ({parts: [{start: 0, end: text.length, kind: 'record', name: 'whole', key: cycle}], links: []});
assert.deepEqual(merge(base, moved, edited, {structure: malformed}), {text: moved, conflicts: [{at: [0, moved.length], theirs: edited}]});
const hostile = '<img src=x onerror="bad()">', html = modules['./html'].toHTML('', hostile, exact('', hostile));
assert(!html.includes('<img')); assert(html.includes('&lt;img'));
{
  const before = '# Garden notes\n\nWe will chek the email before the afternoon market.\n\nThe crew checks each bed every morning.\n\nKeep the mushrooms cool until the van arrives.\n';
  const after = '# Garden notes\n\nKeep the mushrooms cool until the van arrives.\n\nWe will check the email address before the Saturday market.\n\nThe crew checks each bed every morning.\n';
  const marked = modules['./html'].toHTML(before, after, exact(before, after));
  assert.equal(marked.match(/<(del|ins) /g).length, 12);
  assert(!/<(del|ins) [^>]*data-change="(\d+)">[^<]*<\/\1><\1 [^>]*data-change="\2">/.test(marked));
}
const marks = (before, after, result) => result.edits.map(edit => [before.slice(...edit.before), after.slice(...edit.after)]);
let rows = '';
for (let i = 0; i < 3000; i++) rows += `| row | ${i % 7} | ${['open', 'done', 'held'][i % 3]} |\n`;
const table = exact(rows, rows.split('\n').map((row, i) => i % 1000 === 9 ? row + ' x |' : row).join('\n'));
assert.deepEqual([table.edits.length, table.edits.some(edit => edit.coarse)], [3, false]);
{
  let seed = 7;
  const random = () => { seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 2 ** 32; };
  const small = (before, after, count) => {
    const {edits} = diff(before, after);
    let a = 0, b = 0;
    for (const edit of edits) {
      assert(!edit.coarse && edit.before[1] - edit.before[0] + edit.after[1] - edit.after[0] <= 64);
      assert.equal(before.slice(a, edit.before[0]), after.slice(b, edit.after[0])); a = edit.before[1]; b = edit.after[1];
    }
    assert.equal(before.slice(a), after.slice(b)); assert.equal(edits.length, count);
  };
  const same = Array.from({length: 20000}, () => 'the same line of text');
  small(same.join('\n') + '\n', same.map((line, i) => i % 7 === 3 ? 'changed line ' + i : line).join('\n') + '\n', 2857);
  const names = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu'.split(' ');
  let line = '';
  while (line.length < 1e6) line += names[Math.floor(random() * names.length)] + ' ';
  let changed = line;
  for (let k = 0; k < 50; k++) { const at = changed.indexOf(' ', Math.floor(random() * (changed.length - 10))) + 1; changed = changed.slice(0, at) + 'CHANGED ' + changed.slice(at); }
  small(line, changed, 50);
  const {diffLines, diffWords} = modules['./lines'];
  assert.equal(diffWords(line, changed).filter(part => part.added || part.removed).length, 50);
  assert.equal(diffLines(same.join('\n') + '\n', same.map((line, i) => i % 7 === 3 ? 'changed line ' + i : line).join('\n') + '\n')
    .filter(part => part.removed).length, 2857);
  const before = 'start\n' + 'p\nq\n'.repeat(150) + 'x\n', after = 'q\n' + 'p\nq\n'.repeat(151) + 'y\n';
  assert.deepEqual(diff(before, after, {limit: 1e5}).edits, [{before: [0, 6], after: [0, 6]}, {before: [606, 608], after: [606, 608]}]);
  assert.equal(diffLines(before, after, {limit: 1e5}).filter(part => part.added || part.removed).length, 4);
}
{
  const {diffLines, diffWords} = modules['./lines'];
  const parts = (f, before, after) => {
    const out = f(before, after);
    assert.equal(out.filter(p => !p.added).map(p => p.value).join(''), before);
    assert.equal(out.filter(p => !p.removed).map(p => p.value).join(''), after);
    return out.filter(p => p.added || p.removed).map(p => (p.added ? '+' : '-') + p.value);
  };
  assert.deepEqual(parts(diffWords, 'let count = 1;', 'let amount = 1;'), ['-count', '+amount']);
  assert.deepEqual(parts(diffWords, 'Total $2.00 today', 'Total $1.50 today'), ['-2.00', '+1.50']);
  assert.deepEqual(parts(diffWords, '今日は東京の天気がとても良いです。', '明日は東京の天気が非常に良いです。'), ['-今日', '+明日', '-とても', '+非常に']);
  assert.deepEqual(parts(diffWords, 'Family 👨\u200d👩\u200d👧 here', 'Family 👨\u200d👩\u200d👦 here'), ['-👨\u200d👩\u200d👧', '+👨\u200d👩\u200d👦']);
  assert.deepEqual(parts(diffLines, 'a\r\nb\r\nc', 'a\r\nB\r\nc\r\nd'), ['-b\r\nc', '+B\r\nc\r\nd']);
  for (const [before, after] of [['', ''], ['', 'x'], ['x', '']]) { parts(diffLines, before, after); parts(diffWords, before, after); }
}
const words = ['The meeting is on Monday at 10am in room 4.', 'The meeting is on Tuesday at 2pm in the main hall.'];
assert.deepEqual(marks(...words, exact(...words)), [['Monday', 'Tuesday'], ['10am', '2pm'], ['room 4', 'the main hall']]);
for (const [before, after, as, whole, inside] of [['We will chek it.', 'We will check it.', 'prose', ['chek', 'check'], ['', 'c']],
  ['let count = 1;\n', 'let amount = 1;\n', 'code', ['count', 'amount'], ['c', 'am']],
  ['return total;\n', 'return subtotal;\n', 'code', ['total', 'subtotal'], ['', 'sub']],
  ['timeout=30\n', 'timeout=300\n', 'code', ['30', '300'], ['', '0']]]) {
  assert.deepEqual(marks(before, after, exact(before, after, {as})), [whole]);
  assert.deepEqual(marks(before, after, exact(before, after, {as, unit: 'char'})), [inside]);
}
const paragraphs = ['Soil should be loose and drained.', 'Water the seedlings every morning.', 'Harvest the caps.'];
const shifted = exact(paragraphs.join('\n\n'), [...paragraphs.slice(1), paragraphs[0]].join('\n\n'));
assert.equal(shifted.changes[0].kind, 'move');
assert(shifted.changes.every(change => !/\n\S/.test(paragraphs.join('\n\n').slice(...change.context.before))));
assert.equal(restore(paragraphs.join('\n\n'), [...paragraphs.slice(1), paragraphs[0]].join('\n\n'), shifted, [shifted.changes[0].id]), paragraphs.join('\n\n'));
const items = text => ({parts: [...text.matchAll(/^- ([^\n]*)\n/gm)].map(match =>
  ({start: match.index, end: match.index + match[0].length, kind: 'item', name: match[1]})), links: []});
const list = ['- Buy spores at the market\n- Mix the substrate well\n- Wait two weeks\n',
  '- Mix the substrate well\n- Wait two weeks\n- Buy fresh spores at the market\n'];
const carried = diff(...list, {structure: items}), whole = carried.changes.find(change => change.kind === 'move');
assert(whole && carried.changes.every(change => change === whole || change.move === whole.id));
assert.equal(restore(...list, carried, carried.changes.map(change => change.id)), list[0]);
const noted = ['# Plan\n\n- [ ] Order spawn\n\nOld pricing.\n', '# Plan\n\n- [x] Order spawn\n- [ ] Check humidity\n'];
assert.deepEqual(modules['./summary'].summary(...noted, exact(...noted)), {omitted: 0, changes: [
  {id: 1, kind: 'replace', line: 3, removed: ' ', inserted: 'x'},
  {id: 2, kind: 'replace', line: 4, removed: '\nOld pricing.', inserted: '- [ ] Check humidity'}]});
assert.deepEqual(modules['./summary'].summary(...noted, exact(...noted), {chars: 80}).omitted, 1);
const pipes = text => text.split('\n').map(line => line.match(/(?<!\\)\|/g)?.length || 0).join();
const wrong = {
  'moved paragraph with edits': () => {
    const pair = ['Plant the tomatoes in the south bed after the last frost.\n\nWater the seedlings every morning before sunrise.\n',
      'Water the young seedlings every morning before sunrise.\n\nPlant the heirloom tomatoes in the south bed after the last frost.\n'];
    const result = exact(...pair);
    assert.deepEqual(result.changes.map(change => change.kind).sort(), ['insert', 'insert', 'move']);
  },
  'inserted list item': () => {
    const pair = ['# Shopping List\n\n- Buy fresh apples\n- Buy whole milk\n',
      '# Shopping List\n\n- Buy ripe bananas and mangoes\n- Buy organic apples\n- Buy whole milk\n'];
    assert.deepEqual(marks(...pair, exact(...pair)), [['', '- Buy ripe bananas and mangoes\n'], ['fresh', 'organic']]);
  },
  'table cells': () => {
    const pair = ['| Project | Owner | Department | Status | Budget |\n| --- | --- | --- | --- | --- |\n| Q1 Launch | Alice Smith | Engineering | Pending review | $12,000 |\n',
      '| Project | Owner | Department | Status | Budget |\n| --- | --- | --- | --- | --- |\n| Q1 Launch | Bob Jones | Marketing | Approved by Alice | $15,000 |\n'];
    const result = exact(...pair);
    for (const change of result.changes) assert.equal(pipes(restore(...pair, result, [change.id])), pipes(pair[0]));
  },
  'space-free merge': () => assert.deepEqual(merge('今日は東京の天気がとても良いです。明日も晴れるでしょう。',
    '明日は東京の天気がとても良いです。明日も晴れるでしょう。', '今日は東京の天気が非常に良いです。明日も晴れるでしょう。'),
    {text: '明日は東京の天気が非常に良いです。明日も晴れるでしょう。', conflicts: []}),
  'astral letters': () => {
    const pair = ['The variable 𝐀𝐁𝐂𝐃𝐄𝐅𝐆𝐇 is constant.', 'The variable 𝐀𝐁𝐗𝐃𝐄𝐅𝐆𝐇 is constant.'], [change] = exact(...pair, {unit: 'char'}).changes;
    assert.deepEqual([change.unit, pair[0].slice(...change.context.before)], ['char', '𝐀𝐁𝐂𝐃𝐄𝐅𝐆𝐇']);
  },
  'paired emphasis': () => {
    const pair = ['We grow organic heirloom tomatoes.', 'We grow **organic** heirloom tomatoes.'], result = exact(...pair);
    assert.deepEqual(result.changes.map(change => change.edits), [[0, 1]]);
  },
  'decimal number': () => {
    const pair = ['Total price: $2.00 per pound.', 'Total price: $1.50 per pound.'];
    assert.deepEqual(marks(...pair, exact(...pair)), [['2.00', '1.50']]);
  },
  'summary graphemes': () => {
    for (let n = 95; n < 102; n++) {
      const text = 'a'.repeat(n) + '👩🏽‍🌾' + 'b'.repeat(140) + '\r\n' + 'c'.repeat(40);
      const ends = new Set([...new Intl.Segmenter('en').segment(text)].map(cluster => cluster.index));
      const [head, tail] = modules['./summary'].summary('', text, exact('', text)).changes[0].inserted.split(/…\(\d+\)…/);
      assert(ends.has(head.length) && ends.has(text.length - tail.length));
    }
  },
  'times, dates and code numbers': () => {
    for (const [pair, as] of [[['The meeting is at 10:30 today.', 'The meeting is at 11:45 today.']], [['On 2026-10-15 we met.', 'On 2026-11-02 we met.']],
      [['const price = 4.10;\n', 'const price = 0.82;\n'], 'code']]) assert.equal(exact(...pair, {as}).changes.length, 1);
  },
  'CRLF move': () => {
    const pair = ['Call the plumber.\r\nLabel every row.\r\n\r\n', 'Label every row.\r\nCall the plumber.\r\n'];
    assert.deepEqual(exact(...pair).changes.map(change => change.kind), ['move']);
  },
  'rewritten line': () => {
    assert.equal(exact('Water the seedlings every morning, and feed them weekly.\n', 'See the [planting guide](https://x.com/g), and the **spacing** notes.\n').changes.length, 1);
    assert.equal(exact('const total = items.reduce((a, b) => a + b, 0);\n', 'See the [planting guide](https://x.com/g) for details.\n').changes.length, 1);
  },
  'table beside a new list item': () => {
    const pair = ['Intro.\n\n| Item | Qty |\n| --- | --- |\n| Milk | 2 |\n\n- [ ] Order spawn\n', 'Intro.\n\n- [ ] Water the seedlings\n- [ ] Order spawn\n'];
    const result = exact(...pair);
    for (const change of result.changes) assert.equal(pipes(restore(...pair, result, [change.id])).replace(/,0/g, ''), pipes(pair[0]).replace(/,0/g, ''));
  },
  'merge writes text once': () => assert.deepEqual(merge('| Milk | 2 |\n\n## Weekly tasks\n', '| Milk | 2 |\n\n## Daily Weekly tasks\n',
    '| Count | 2 |\n\n## Daily Weekly tasks\n'), {text: '| Count | 2 |\n\n## Daily Weekly tasks\n', conflicts: []}),
};
const red = Object.entries(wrong).flatMap(([name, cell]) => { try { cell(); return []; } catch (error) { return [name]; } });
assert.deepEqual(red, []);
const farmer = 'a'.repeat(96) + '\u{1f469}\u{1f3fd}\u200d\u{1f33e}' + 'b'.repeat(200) + '\r\n' + 'c'.repeat(39), clipped = ['Start.\n', 'Start.\n' + farmer];
assert.equal(modules['./summary'].summary(...clipped, exact(...clipped)).changes[0].inserted, 'a'.repeat(96) + `…(${farmer.length})…` + farmer.slice(-41));
const patch = modules['./patch'].toPatch('old\n', 'new\n', {beforeName: 'a/note', afterName: 'b/note'});
assert(patch.includes('--- a/note') && patch.includes('+++ b/note') && patch.includes('-old') && patch.includes('+new'));
{
  const before = 'On 2026-10-15 we met.', after = 'On 2025-10-16 we met.';
  assert.deepEqual(marks(before, after, exact(before, after)), [['2026-10-15', '2025-10-16']]);
  const a = 'We grow organic tomatoes.', b = 'We grow **organic** tomatoes.';
  const r = exact(a, b, {as: 'prose', structure: () => { throw new Error('reader'); }});
  assert.equal(r.changes.length, 1); assert.equal(restore(a, b, r, [1]), a);
  const patch = modules['./patch'].toPatch('Top old\nLine 1\n\nLine 2\n', 'Top new\nLine 1\nLine 2\n');
  assert(!/^[+-]Line 1$/m.test(patch));
}
{
  const a = 'function a() {\n  return 10;\n}\n\nfunction b() {\n  return 20;\n}\n';
  const b = 'function b() {\n  return 20;\n}\n\nfunction a() {\n  return 11;\n}\n';
  for (const [before, after] of [[a, b], [b, a]]) {
    const r = exact(before, after, {as: 'code'}), move = r.changes.find(c => c.kind === 'move');
    assert(move);
    const wording = r.changes.find(c => c.move === move.id);
    assert(wording);
    assert.equal(restore(before, after, r, [move.id]), before.replace(before === a ? '10' : '11', before === a ? '11' : '10'));
    const row = modules['./summary'].summary(before, after, r).changes.find(c => c.id === wording.id);
    assert.equal(row.removed, before === a ? '10' : '11'); assert.equal(row.inserted, before === a ? '11' : '10');
  }
}
exact('# Alpha\n\nSame words here.\n\n# Beta\n\nAnother body.\n\nTail.\n',
  '# Beta\r\n\r\nAnother body.\r\n\r\n# Alpha\r\n\r\nSame words here.\r\n\r\nTail.\r\n', {
    structure: text => ({parts: [...text.matchAll(/^# [^]*?(?=^# |$(?![^]))/gm)].map(m => ({start: m.index, end: m.index + m[0].length,
      kind: 'section', name: m[0].split(/\r?\n/)[0]})), links: []})
  });
for (const n of [70, 20000]) {
  const before = 'const value = computeDefaultItem();\n'.repeat(n);
  const after = Array.from({length: n}, (_, i) => i % 7 ? 'const value = computeDefaultItem();\n' : 'const value = computeCustomItem();\n').join('');
  const r = n === 70 ? exact(before, after) : diff(before, after); assert.equal(r.edits.length, Math.ceil(n / 7));
  assert.equal(restore(before, after, r, []), after);
  assert.equal(restore(before, after, r, r.changes.map(c => c.id)), before); assert(!r.edits.some(e => e.coarse));
  if (n === 70) for (const change of r.changes) {
    const line = Math.floor(r.edits[change.edits[0]].before[0] / 'const value = computeDefaultItem();\n'.length);
    assert.equal(restore(before, after, r, [change.id]), after.split('\n').map((s, i) => i === line ? s.replace('Custom', 'Default') : s).join('\n'));
  }
}
{
  const {review, blocks} = modules['./review'], {toReview} = modules['./html'];
  const filler = n => Array.from({length: n}, (_, i) => 'Line ' + i + ' of the steady text.').join('\n\n');
  const before = '# Guide\n\n' + filler(5) + '\n\nKeep the room at 18 degrees.\n\n```sh\nweigh --tray all\n```\n\n## Ship\n\n| A | B |\n| - | - |\n| x | 30 |\n\n' + filler(3) + '\n\nSee [the plan](https://a.example/plan).\n';
  const after = '# Guide\n\n' + filler(5) + '\n\nKeep the room at 17 degrees.\n\n```sh\nweigh --tray all --label\n```\n\nLabel every tray.\n\n## Ship\n\n| A | B |\n| - | - |\n| x | 36 |\n\n' + filler(3) + '\n\nSee [the plan](https://b.example/plan).\n';
  const result = exact(before, after), {items} = review(before, after, result);
  assert.deepEqual(items.filter(item => item.type === 'change').flatMap(item => item.edits).sort((a, b) => a - b), result.edits.map((_, i) => i));
  assert.deepEqual(items.map(item => item.type === 'change' ? item.kind : item.type),
    ['same', 'fold', 'replace', 'replace', 'insert', 'same', 'replace', 'fold', 'replace']);
  for (const item of items.filter(item => item.type === 'change')) for (const [side, text] of [['before', before], ['after', after]])
    for (const block of item[side]) for (const [from, to] of block.marks) assert(from >= 0 && to <= block.to - block.from && text.slice(block.from + from, block.from + to).trim());
  assert.equal(items.at(-1).before[0].marks.length, 0, 'a link destination is never marked');
  assert.deepEqual(blocks('- a\n\n  more\n\n```\n\n# not a heading\n```\n# Head\ntext').map(block => block.kind), ['list', 'fence', 'heading', 'text']);
  const page = toReview(before, after, result);
  assert.equal((page.match(/<mark class="rd-(?:del|ins)">/g) || []).length, 5);
  assert(!/[\uFDD0\uFDD1]/.test(page));
  assert(!/[\uFDD0\uFDD1]/.test(toReview(before, after, result, {render: source => '<a title="' + source.replace(/"/g, '') + '">x</a>'})));
  const {marked} = modules['./review'];
  const opening = line => /^[ \t]*(?:>[ \t]?)*[ \t]*(?:(?:[-+*]|\d{1,9}[.)])(?:[ \t]+(?:\[[ xX]\](?:[ \t]+|$))?|$)|#{1,6}(?:[ \t]+|$)|\|)?/.exec(line)[0];
  const lists = [];
  for (const eol of ['\n', '\r\n']) for (const marker of ['- ', '1. ', '- [ ] ', '> - ']) {
    const list = items => items.map(item => marker + item + eol).join('');
    const three = ['one', 'two', 'three'];
    for (const [a, b] of [[['one', 'two'], three], [['one', 'three'], three], [['two', 'three'], three]]) lists.push([list(a), list(b)], [list(b), list(a)]);
    lists.push([list(three), list(['one', 'two', 'four'])], ['| A |' + eol + '| - |' + eol + '| x |' + eol, '| A |' + eol + '| - |' + eol + '| x |' + eol + '| y |' + eol]);
  }
  for (const [listBefore, listAfter] of lists) {
    const compared = exact(listBefore, listAfter);
    for (const item of review(listBefore, listAfter, compared).items.filter(item => item.type === 'change')) {
      for (const [side, text] of [['before', listBefore], ['after', listAfter]]) for (const block of item[side]) {
        const lines = text.slice(block.from, block.to).split('\n'), written = marked(text, block, block.marks).split('\n');
        assert.deepEqual(written.map(opening), lines.map(opening), JSON.stringify([listBefore, listAfter, side]));
      }
      assert([...item.before, ...item.after].some(block => block.marks.length), JSON.stringify([listBefore, listAfter, 'marked']));
    }
  }
  const same = review(before, before, exact(before, before)).items;
  assert(same.every(item => item.type !== 'change'));
  assert.deepEqual(same.flatMap(item => item.blocks || [item.block]).map(block => block.before.from), blocks(before).map(block => block.from));
}
{
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8'), {readdir} = await import('node:fs/promises');
  const rows = [...readme.matchAll(/^\| `([\w-]+\.mjs)` \| ([\d,]+) \|/gm)].map(m => [m[1], Number(m[2].replace(/,/g, ''))]);
  const files = (await readdir(new URL('../', import.meta.url))).filter(name => name.endsWith('.mjs')).sort();
  assert.deepEqual(rows.map(row => row[0]), files);
  for (const [name, bytes] of rows) assert.equal(bytes, (await readFile(new URL('../' + name, import.meta.url))).length, name + ' source bytes in README.md');
  for (const entry of Object.keys(names)) if (entry !== '.') assert(readme.includes("from 'rapier-diff" + entry.slice(1) + "'"), entry + ' in README.md');
}
console.log(JSON.stringify({pass: true, node: process.version, entryPoints: Object.keys(names), comparisons, restorations,
  checks: ['exact source', 'Unicode/CRLF', 'recorded occurrence', 'reader ownership', 'primitive binding keys',
    'conflict alternatives', 'structural transport', 'malformed reader', 'HTML escape', 'review blocks', 'unified patch', 'repetitive text', 'whole words', 'moves', 'summary', 'README sizes']}));
