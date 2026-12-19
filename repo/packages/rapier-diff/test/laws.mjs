// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {diff, merge} from '../index.mjs';
import {restore, restoreEdits} from '../restore.mjs';
import {diffLines, diffWords} from '../lines.mjs';

let seed = 1;
const rand = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32, pick = list => list[Math.floor(rand() * list.length)];
const blocks = [['Plant the tomatoes in the sunny south bed after the last frost passes.', 'young heirloom'],
  ['Keep the basil near the kitchen door, and water it every morning.', 'mint evening'],
  ['Café owners naïvely re\u0301sume\u0301 work 👩🏽‍🌾 and 🌱 grow.', 'déjà 👨🏿‍🌾'], ['يزرع المزارع الطماطم في الحديقة الجنوبية.', 'الشمالية الخيار'],
  ['החקלאי שותל עגבניות בגינה הדרומית.', 'הצפונית מלפפונים'], ['今日は東京の天気がとても良いです。', '大阪 非常に'], ['我们在南边的花园里种植番茄。', '黄瓜 北边'],
  ['เกษตรกรปลูกมะเขือเทศในสวนทางใต้', 'แตงกวา ทางเหนือ'], ['किसान दक्षिणी बगीचे में टमाटर लगाते हैं।', 'उत्तरी खीरा'],
  ['농부는 남쪽 정원에 토마토를 심습니다.', '북쪽 오이를'], ['- Buy fresh apples\n- Buy whole milk', 'ripe oat'],
  ['| Item | Qty |\n| --- | --- |\n| Milk | 2 |', 'Pears Count'], ['## Weekly tasks', 'Daily notes'], ['```js\nlet total = 0;\n```', 'sum count']];
const spare = new Map(blocks.map(([text, words]) => [text, words.split(' ')]));
const source = new Map(), base = text => source.get(text) || text;
const words = new Intl.Segmenter('und', {granularity: 'word'}), graphemes = new Intl.Segmenter('und', {granularity: 'grapheme'});
const edges = (text, segmenter, filter = () => true) => new Set([...segmenter.segment(text)].filter(filter).flatMap(s => [s.index, s.index + s.segment.length]));
function edit(block) {
  const own = spare.get(base(block)), word = () => pick(own);
  const spots = [...words.segment(block)].filter(s => s.isWordLike), spot = pick(spots) || {index: block.length, segment: ''};
  const end = spot.index + spot.segment.length;
  const op = rand();
  const mark = /\u0301|\u{1F3FD}/u.exec(block);
  if (mark && op < 0.15) { const next = block.slice(0, mark.index) + (mark[0] === '\u0301' ? '\u0300' : '\u{1F3FF}') + block.slice(mark.index + mark[0].length); source.set(next, base(block)); return next; }
  const spaced = / /.test(block), next = op < 0.4 ? block.slice(0, spot.index) + word() + block.slice(end)
    : op < 0.7 ? block.slice(0, spot.index) + word() + (spaced ? ' ' : '') + block.slice(spot.index)
    : block.slice(0, spot.index) + block.slice(end).replace(/^ /, '');
  source.set(next, base(block)); return next;
}
function revise(doc) {
  const out = [...doc];
  for (let k = 1 + Math.floor(rand() * 3); k--;) {
    const i = Math.floor(rand() * out.length), op = rand();
    if (op < 0.15 && out.length > 2) out.splice(Math.floor(rand() * out.length), 0, ...out.splice(i, 1).map(b => rand() < 0.5 ? edit(b) : b));
    else if (op < 0.25) out.splice(i, 0, pick(blocks)[0]);
    else if (op < 0.32 && out.length > 1) out.splice(i, 1);
    else out[i] = edit(out[i]);
  }
  return out;
}

const subsets = changes => Array.from({length: 2 ** changes.length}, (_, mask) => changes.filter((_, i) => mask & 2 ** i).map(c => c.id));
const rebuild = (before, after, result, ids) => {
  const selected = new Set(ids), old = new Set(result.changes.filter(c => selected.has(c.id)).flatMap(c => c.edits));
  let at = 0, text = '';
  for (const [i, e] of result.edits.entries()) { text += before.slice(at, e.before[0]) + (old.has(i) ? before.slice(...e.before) : after.slice(...e.after)); at = e.before[1]; }
  return text + before.slice(at);
};
let subsetsChecked = 0, moveChoices = 0, budgets = 0;

let pairs = 0, restores = 0, merges = 0;
for (let n = 0; n < 600; n++) {
  const doc = Array.from({length: 2 + Math.floor(rand() * 4)}, () => pick(blocks)[0]), eol = rand() < 0.2 ? '\r\n' : '\n';
  const text = list => list.join('\n\n').replace(/\n/g, eol) + eol, before = text(doc), after = text(revise(doc));
  const result = diff(before, after), {edits, changes} = result;
  assert.deepEqual(changes.flatMap(c => c.edits).sort((a, b) => a - b), edits.map((_, i) => i));
  let a = 0, b = 0;
  for (const e of edits) {
    assert.equal(before.slice(a, e.before[0]), after.slice(b, e.after[0])); a = e.before[1]; b = e.after[1];
  }
  assert.equal(before.slice(a), after.slice(b));
  for (const [side, source] of [['before', before], ['after', after]]) {
    const clusters = edges(source, graphemes), whole = edges(source, words), inside = at => /[\p{L}\p{M}\p{N}]/u.test(source[at - 1] || '') && /[\p{L}\p{M}\p{N}]/u.test(source[at] || '');
    for (const e of edits) for (const at of e[side]) {
      assert(clusters.has(at), JSON.stringify({before, after, at}));
      assert(!inside(at) || whole.has(at) || e.coarse, JSON.stringify({before, after, side, at}));
    }
  }
  assert.equal(restore(before, after, result, []), after);
  assert.equal(restore(before, after, result, changes.map(c => c.id)), before);
  for (const ids of [...changes.map(c => [c.id]), changes.map(c => c.id).filter(() => rand() < 0.5)]) {
    let applied = after;
    for (const op of restoreEdits(before, after, result, ids)) {
      assert.equal(applied.slice(op.pos, op.pos + op.removed.length), op.removed);
      applied = applied.slice(0, op.pos) + op.inserted + applied.slice(op.pos + op.removed.length);
    }
    assert.equal(applied, restore(before, after, result, ids)); restores++;
  }
  if (!changes.some(c => c.kind === 'move') && changes.length <= 8) for (const ids of subsets(changes)) {
    assert.equal(restore(before, after, result, ids), rebuild(before, after, result, ids)); subsetsChecked++;
  }
  for (const f of [diffLines, diffWords]) {
    const parts = f(before, after);
    assert.equal(parts.filter(p => !p.added).map(p => p.value).join(''), before);
    assert.equal(parts.filter(p => !p.removed).map(p => p.value).join(''), after);
    if (f === diffLines) continue;
    for (const [side, source] of [['removed', before], ['added', after]]) {
      const clusters = edges(source, graphemes), whole = edges(source, words);
      let at = 0;
      for (const p of parts) {
        if (p[side === 'removed' ? 'added' : 'removed']) continue;
        for (const edge of [at, at + p.value.length]) assert(clusters.has(edge) && (whole.has(edge) || !/[\p{L}\p{N}]/u.test(source[edge - 1] || '') || !/[\p{L}\p{N}]/u.test(source[edge] || '')), JSON.stringify({before, after, edge}));
        at += p.value.length;
      }
    }
  }
  pairs++;
  const i = Math.floor(rand() * doc.length), j = (i + 1 + Math.floor(rand() * (doc.length - 1))) % doc.length;
  if (doc.filter(block => block === doc[i] || block === doc[j]).length > 2 || doc[i] === doc[j]) continue;
  const mine = doc.map((block, k) => k === i ? edit(block) : block), theirs = doc.map((block, k) => k === j ? edit(block) : block);
  const both = doc.map((block, k) => k === i ? mine[k] : k === j ? theirs[k] : block);
  assert.deepEqual(merge(text(doc), text(mine), text(theirs)), {text: text(both), conflicts: []});
  assert.deepEqual(merge(text(doc), text(mine), text(doc)), {text: text(mine), conflicts: []});
  assert.deepEqual(merge(text(doc), text(mine), text(both)), {text: text(both), conflicts: []}); merges++;
}


for (let n = 0; n < 150; n++) {
  const before = Array.from({length: 1 + Math.floor(rand() * 6)}, (_, i) => `Record ${i}: ${pick(blocks)[0]}`).join('\n\n');
  const after = before.replace(/Record \d+:/g, value => rand() < .5 ? value.replace('Record', 'Entry') : value);
  const r = diff(before, after);
  assert(!r.changes.some(c => c.kind === 'move'));
  for (const ids of subsets(r.changes)) { assert.equal(restore(before, after, r, ids), rebuild(before, after, r, ids)); subsetsChecked++; }
}
for (let n = 0; n < 80; n++) {
  const eol = n % 2 ? '\r\n' : '\n';
  const crop = pick(['tomatoes', 'beans', 'café plants', '水稻', '🌱 seedlings']);
  const original = `Block ${n}: Keep the organic heirloom ${crop} in the sunny south bed ($2.00).`;
  const revised = original.replace('organic', '**organic**').replace('sunny south', 'shady north').replace('2.00', '1.50');
  const rest = [`Second ${n}: Other paragraph here.`, `Third ${n}: Leave these bytes untouched 👩🏽‍🌾 e\u0301.`].join(eol + eol) + eol;
  const first = rand() < .5, place = (body, front) => front ? body + eol + eol + rest : rest + eol + body + eol;
  const before = place(original, first), after = place(revised, !first), r = diff(before, after, {as: 'prose'});
  const move = r.changes.find(c => c.kind === 'move'); assert(move);
  assert.equal(r.changes.length, 4);
  for (const ids of subsets(r.changes)) {
    let body = revised;
    for (const c of r.changes.filter(c => ids.includes(c.id) && c.kind !== 'move')) {
      const old = c.edits.map(i => before.slice(...r.edits[i].before)).join('');
      if (old === 'sunny south') body = body.replace('shady north', old);
      else if (old === '2.00') body = body.replace('1.50', old);
      else { assert.equal(old, ''); body = body.replaceAll('**', ''); }
    }
    const expected = place(body, ids.includes(move.id) ? first : !first);
    const actual = restore(before, after, r, ids);
    assert.equal(actual, expected, JSON.stringify({n, ids, r}));
    for (const marker of [`Block ${n}:`, `Second ${n}:`, `Third ${n}:`]) assert.equal(actual.split(marker).length, 2);
    let applied = after;
    for (const op of restoreEdits(before, after, r, ids)) {
      assert.equal(applied.slice(op.pos, op.pos + op.removed.length), op.removed);
      applied = applied.slice(0, op.pos) + op.inserted + applied.slice(op.pos + op.removed.length);
    }
    assert.equal(applied, expected); moveChoices++;
  }
}
const adversarial = [
  ['a'.repeat(100000), 'b'.repeat(100000)],
  ['a' + '\u0301'.repeat(4000), 'b' + '\u0301'.repeat(4000)],
  ['🇦'.repeat(2000), '🇧'.repeat(2000)],
  ['x\ud800y\r\n'.repeat(3000), 'x\ud800z\r\n'.repeat(3000)],
  [Array.from({length: 2000}, (_, i) => `line ${i % 7}\n`).join(''), Array.from({length: 2000}, (_, i) => `line ${(i + 2) % 7}\n`).join('')],
];
for (const [before, after] of adversarial) for (const limit of [0, 1, 17, 256, 4096, 100000]) {
  const stats = {}, r = diff(before, after, {limit, _stats: stats});
  assert(stats.work >= 0 && stats.work <= limit);
  assert.equal(rebuild(before, after, r, []), after);
  assert.equal(restore(before, after, r, r.changes.map(c => c.id)), before);
  assert.equal(restore(before, after, r, []), after);
  assert.deepEqual(diff(before, after, {limit}), r);
  if (!limit) assert(r.edits.every(e => e.coarse));
  budgets++;
}
console.log(JSON.stringify({pass: true, pairs, restores, merges, subsetsChecked, moveChoices, budgets}));
