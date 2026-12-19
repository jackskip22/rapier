import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {plain} from './check-satellite-support.mjs';
import * as api from '../editor/rendered-edits.mjs';
import {rng, minimizeString} from './witnesses/_proving-ground.mjs';

const vectorsURL = new URL('./vectors/rendered-edits-a3.json', import.meta.url);

function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

function sequences(alphabet, depth) {
  const all = [[]];
  let level = [[]];
  for (let index = 0; index < depth; index++) {
    level = level.flatMap(row => alphabet.map(item => [...row, item]));
    all.push(...level);
  }
  return all;
}

function editDistance(before, after) {
  let previous = Array.from({length: after.length + 1}, (_, index) => index);
  for (let row = 1; row <= before.length; row++) {
    const next = [row];
    for (let col = 1; col <= after.length; col++) next[col] = before[row - 1] === after[col - 1]
      ? previous[col - 1] : Math.min(previous[col] + 1, next[col - 1] + 1);
    previous = next;
  }
  return previous[after.length];
}

function textParts(text) {
  const parts = [];
  let previous = null;
  for (const character of text) {
    const whitespace = character.trim() === '';
    if (previous === whitespace) parts[parts.length - 1] += character;
    else parts.push(character);
    previous = whitespace;
  }
  return parts;
}

function splice(before, spans) {
  let cursor = 0, output = '';
  for (const span of spans) {
    assert.ok(Number.isInteger(span.start) && Number.isInteger(span.end) && span.start >= cursor
      && span.end >= span.start && span.end <= before.length, 'ordered non-overlapping bounded spans');
    assert.equal(typeof span.insert, 'string');
    output += before.slice(cursor, span.start) + span.insert;
    cursor = span.end;
  }
  return output + before.slice(cursor);
}

function scalarBoundary(text, index) {
  const left = text.charCodeAt(index - 1), right = text.charCodeAt(index);
  return !(left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff);
}

function checkNarrow(api, before, after) {
  assert.ok(before.isWellFormed() && after.isWellFormed(), 'generator supplies valid scalar strings');
  const actual = api._rapierNarrowRenderedEdit(before, after);
  assert.ok(actual.length <= 16, 'public span ceiling');
  assert.equal(splice(before, actual), after, 'splices preserve every untouched gap and produce exact after');
  for (const span of actual) {
    assert.ok(scalarBoundary(before, span.start) && scalarBoundary(before, span.end), 'source endpoints are scalar boundaries');
    assert.ok(span.insert.isWellFormed(), 'inserted source is scalar-safe');
    assert.ok(span.start !== span.end || span.insert !== '', 'no empty edits');
  }
  assert.deepEqual(plain(api._rapierNarrowRenderedEdit(before, after)), plain(actual), 'repeated planning is deterministic');
  return plain(actual);
}

function checkText(api, before, after) {
  const beforeParts = textParts(before), afterParts = textParts(after);
  const distance = editDistance(beforeParts, afterParts);
  const maximum = Math.max(2, Math.min(64, Math.floor(65536 / (beforeParts.length + afterParts.length + 1))));
  const spans = api._rapierRenderedDiffSpans(before, after);
  if (beforeParts.length > 4096 || afterParts.length > 4096 || distance > maximum)
    assert.equal(spans, null, 'package projection never widens token/run admission');
  if (spans !== null) assert.equal(splice(before, spans), after, 'token/run spans reconstruct exact text');
  checkNarrow(api, before, after);
}

function checkEdges(api, before, after) {
  const prefixes = Array.from({length: Math.min(before.length, after.length) + 1}, (_, index) => index)
    .filter(length => before.slice(0, length) === after.slice(0, length));
  const head = Math.max(...prefixes);
  const suffixes = Array.from({length: Math.min(before.length, after.length) - head + 1}, (_, index) => index)
    .filter(length => before.slice(before.length - length) === after.slice(after.length - length));
  assert.deepEqual(plain(api._rapierCommonEdges(before, after)), {head, tail: Math.max(...suffixes)},
    'maximal UTF-16 common edges do not overlap');
}

function checkCoalesce(api, before, spans, limit) {
  freeze(spans);
  const original = JSON.stringify(spans), expected = splice(before, spans);
  const result = api._rapierCoalesceRenderedSpans(before, spans, limit);
  assert.equal(splice(before, result), expected, 'coalescing keeps exact replacement');
  assert.equal(result.length, Math.min(spans.length, limit), 'coalescing earns the requested ceiling');
  assert.equal(JSON.stringify(spans), original, 'frozen input spans remain exact');
  const needed = spans.length - Math.min(spans.length, limit);
  let minimum = Infinity;
  for (let bits = 0; bits < 2 ** Math.max(0, spans.length - 1); bits++) {
    let count = 0, width = 0;
    for (let index = 1; index < spans.length; index++) if (bits & 2 ** (index - 1)) {
      count++;
      width += spans[index].start - spans[index - 1].end;
    }
    if (count === needed) minimum = Math.min(minimum, width);
  }
  const extent = rows => rows.reduce((sum, row) => sum + row.end - row.start, 0);
  assert.equal(extent(result) - extent(spans), minimum, 'minimum unchanged-source coverage for this ceiling');
  for (const span of spans) assert.ok(result.some(row => row.start <= span.start && row.end >= span.end),
    'each original edit belongs to a retained merged range');
  return plain(result);
}

async function shrinkPair(api, before, after, check) {
  const fails = (left, right) => { try { check(api, left, right); return false; } catch { return true; } };
  const first = await minimizeString(before, value => fails(value, after));
  const second = await minimizeString(after, value => fails(first.value, value));
  return {before: first.value, after: second.value, shrinkAttempts: first.attempts + second.attempts};
}

function limitCases(api) {
  let checked = 0;
  for (const count of [4095, 4096, 4097]) {
    const parts = Array.from({length: count}, (_, index) => index % 2 ? ' ' : 'x');
    const result = api._rapierRenderedDiffTokens(parts.join(''));
    assert.equal(result === null, count > 4096, 'exact token ceiling');
    if (result) assert.deepEqual(plain(result.parts), parts, 'ceiling token projection');
    checked++;
  }
  const tooMany = 'x '.repeat(2049);
  assert.equal(api._rapierRenderedDiffSpans(tooMany, 'y'), null);
  assert.deepEqual(checkNarrow(api, tooMany, tooMany), []);
  checkNarrow(api, 'A' + tooMany + 'B', 'C' + tooMany + 'D');
  checked += 3;
  const unicodeBefore = '가 ' + tooMany + ' é', unicodeAfter = '개 ' + tooMany + ' ó';
  assert.deepEqual(checkNarrow(api, unicodeBefore, unicodeAfter),
    [{start: 0, end: unicodeBefore.length, insert: unicodeAfter}], 'token-budget fallback aligns both outer grapheme edges');
  assert.deepEqual(checkNarrow(api, '\u0600 ́', 'X ̀'), [{start: 0, end: 3, insert: 'X ̀'}],
    'overlapping expanded token spans fall back to one exact whole-grapheme edit');
  checked += 2;
  for (const words of [80, 800, 2048]) {
    const beforeParts = Array.from({length: words}, (_, index) => 'word' + index);
    const tokenCount = words * 2 - 1;
    const cap = Math.max(2, Math.min(64, Math.floor(65536 / (tokenCount * 2 + 1))));
    for (const changes of [Math.floor(cap / 2), Math.floor(cap / 2) + 1]) {
      const afterParts = beforeParts.map((word, index) => index < changes ? 'new' + index : word);
      const before = beforeParts.join(' '), after = afterParts.join(' ');
      const result = api._rapierRenderedDiffSpans(before, after);
      assert.equal(result === null, changes * 2 > cap, 'input-size-derived distance admission boundary');
      if (result) assert.equal(splice(before, result), after);
      checkNarrow(api, before, after);
      checked++;
    }
  }
  const splitWords = Array.from({length: 2000}, (_, index) => 'word' + index + '.tail');
  for (const changed of [2, 3]) {
    const before = splitWords.join(' '), after = splitWords.map((word, index) => index < changed ? word.replace('.', ' middle.') : word).join(' ');
    const spans = api._rapierRenderedDiffSpans(before, after);
    assert.equal(spans === null, changed === 3, 'split-token accounting retains the original eight-edit distance cap');
    if (spans) assert.equal(splice(before, spans), after);
    checkNarrow(api, before, after);
    checked++;
  }
  const punctuationBefore = '.,'.repeat(40000), punctuationAfter = ';:'.repeat(40000);
  assert.equal(api._rapierRenderedDiffSpans(punctuationBefore, punctuationAfter), null,
    'package work exhaustion retains the exact whole-edit fallback');
  checkNarrow(api, punctuationBefore, punctuationAfter);
  checked++;
  const before = Array.from({length: 20}, (_, index) => 'aa' + index).join(' keep ');
  const after = before.replaceAll('aa', 'bb');
  const result = checkNarrow(api, before, after);
  assert.equal(result.length, 16, 'more than sixteen separated edits coalesce to the public ceiling');
  checked++;
  return checked;
}

export async function checkRenderedEdits() {
  const started = performance.now(), vectors = JSON.parse(readFileSync(vectorsURL, 'utf8'));
  const counts = {constants: 0, literals: 0, unicodeBoundaries: 0, textPairs: 0, generatedPlans: 0, generatedUnicodePlans: 0, generatedCoalesces: 0, limits: 0};
  for (const [name, expected] of Object.entries(vectors.constants)) {
    const value = api[name];
    assert.deepEqual(expected && typeof expected === 'object' ? {source: value?.source, flags: value?.flags} : value,
      expected, 'preserved constant ' + name);
    counts.constants++;
  }
  for (const row of vectors.edges) {
    assert.deepEqual(plain(api._rapierCommonEdges(row.before, row.after)), row.expected, row.name);
    counts.literals++;
  }
  const segmenter = new Intl.Segmenter('en', {granularity: 'grapheme'});
  for (const row of vectors.boundaries) {
    const independent = [...segmenter.segment(row.text)].map(part => part.index).concat(row.text.length);
    assert.deepEqual(independent, row.expected, row.name + ': retained literal agrees with independent ICU segmentation');
    for (let index = 0; index <= row.text.length; index++) {
      if (!scalarBoundary(row.text, index)) continue;
      const after = row.text.slice(0, index) + 'X' + row.text.slice(index);
      for (const span of checkNarrow(api, row.text, after)) assert.ok(
        row.expected.includes(span.start) && row.expected.includes(span.end),
        row.name + ': insertion at ' + index + ' preserves original grapheme boundaries');
      counts.unicodeBoundaries++;
    }
    for (let index = 1; index < row.expected.length; index++) {
      const after = row.text.slice(0, row.expected[index - 1]) + 'X' + row.text.slice(row.expected[index]);
      for (const span of checkNarrow(api, row.text, after)) assert.ok(
        row.expected.includes(span.start) && row.expected.includes(span.end),
        row.name + ': planned edit keeps the supported original grapheme whole');
    }
    counts.literals++;
  }
  for (const row of vectors.graphemeRegressions) {
    assert.deepEqual([...segmenter.segment(row.before)].map(part => part.index).concat(row.before.length),
      row.boundaries, row.name + ': independently retained Unicode boundary');
    const actual = checkNarrow(api, row.before, row.after);
    assert.deepEqual(actual, row.expected, row.name + ': replace the whole grapheme');
    for (const span of actual) assert.ok(row.boundaries.includes(span.start) && row.boundaries.includes(span.end),
      row.name + ': full grapheme preservation');
    counts.literals++;
  }
  for (const row of vectors.tokens) {
    assert.deepEqual(plain(api._rapierRenderedDiffTokens(row.text)), row.expected, row.name);
    counts.literals++;
  }
  for (const row of vectors.narrow) {
    assert.deepEqual(checkNarrow(api, row.before, row.after), row.expected, row.name);
    counts.literals++;
  }
  for (const row of vectors.coalesce) {
    assert.deepEqual(checkCoalesce(api, row.before, row.spans, row.limit), row.expected, row.name);
    counts.literals++;
  }
  const texts = sequences(['a', ' ', '😀'], 3).map(parts => parts.join(''));
  for (const before of texts) for (const after of texts) {
    checkEdges(api, before, after);
    checkText(api, before, after);
    counts.textPairs++;
  }
  const alphabet = ['a', 'b', 'word', ' ', '\t', '\n', '😀', '😁', 'é', 'è', '👨‍👩‍👧', '🇦🇺', '🇦🇹', '🏻', '́'];
  const unicode = ['ᄀ', 'ᅡ', 'ᅢ', 'ᆨ', 'क', '्', 'ष', 'स', '\u0600', 'a', 'b', ' ', '😀', '́', '👩‍👩‍👦', '🇦🇺'];
  const checkUnicode = (owner, before, after) => {
    const boundaries = new Set([...segmenter.segment(before)].map(row => row.index));
    boundaries.add(before.length);
    for (const span of checkNarrow(owner, before, after)) assert.ok(boundaries.has(span.start) && boundaries.has(span.end),
      'every generated Unicode edit keeps ICU grapheme endpoints');
  };
  for (const seed of vectors.seeds) {
    const random = rng(seed);
    for (let index = 0; index < 600; index++) {
      const before = Array.from({length: random.int(0, 30)}, () => random.pick(alphabet)).join('');
      let after;
      if (index % 2) {
        const scalars = Array.from(before), start = random.int(0, scalars.length), end = random.int(start, scalars.length);
        after = scalars.slice(0, start).join('')
          + Array.from({length: random.int(0, 10)}, () => random.pick(alphabet)).join('')
          + scalars.slice(end).join('');
      } else after = Array.from({length: random.int(0, 30)}, () => random.pick(alphabet)).join('');
      try { checkText(api, before, after); }
      catch (cause) {
        throw new Error(`rendered plan seed ${seed}, case ${index}: ${JSON.stringify(await shrinkPair(api, before, after, checkText))}`, {cause});
      }
      counts.generatedPlans++;
    }
    const unicodeRandom = rng(seed);
    for (let index = 0; index < 1500; index++) {
      const before = Array.from({length: unicodeRandom.int(0, 30)}, () => unicodeRandom.pick(unicode)).join('');
      const scalars = Array.from(before), start = unicodeRandom.int(0, scalars.length), end = unicodeRandom.int(start, scalars.length);
      const after = scalars.slice(0, start).join('')
        + Array.from({length: unicodeRandom.int(0, 10)}, () => unicodeRandom.pick(unicode)).join('')
        + scalars.slice(end).join('');
      try { checkUnicode(api, before, after); }
      catch (cause) {
        throw new Error(`Unicode plan seed ${seed}, case ${index}: ${JSON.stringify(await shrinkPair(api, before, after, checkUnicode))}`, {cause});
      }
      counts.generatedUnicodePlans++;
    }
    for (let index = 0; index < 150; index++) {
      const spans = [];
      let before = '';
      for (let count = random.int(1, 8); count > 0; count--) {
        before += '.'.repeat(random.int(0, 5));
        spans.push({start: before.length, end: before.length + 1, insert: random.pick(['x', '🙂', '', 'longer'])});
        before += 'a';
      }
      before += 'end';
      const limit = random.int(1, spans.length);
      try { checkCoalesce(api, before, spans, limit); }
      catch (cause) {
        throw new Error(`coalesce seed ${seed}, case ${index}: ${JSON.stringify({before, spans, limit})}`, {cause});
      }
      counts.generatedCoalesces++;
    }
  }
  counts.limits = limitCases(api);
  const first = api._rapierNarrowRenderedEdit('cat dog', 'cut dig');
  first[0].start = 99; first.push({start: 0, end: 0, insert: 'dirty'});
  assert.deepEqual(checkNarrow(api, 'cat dog', 'cut dig'),
    [{start: 1, end: 2, insert: 'u'}, {start: 5, end: 6, insert: 'i'}], 'no retained output state');
  return {law: 'rendered-edit-planning', owner: 'editor/rendered-edits.mjs with packages/rapier-diff/index.mjs', node: process.version,
    ...counts, seeds: vectors.seeds, wallMs: Math.round(performance.now() - started)};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(await checkRenderedEdits()));
}
