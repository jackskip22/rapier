#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {HTML_ELEMENTS, htmlRemoved} from '../spec/html-blocks.mjs';
import {EVIL, HTML, MARKDOWN, ALL, BASE_ID, keepWords, markdownCase, mutate} from './hostile-inputs/corpus.mjs';

const VOID = new Set('area base br col embed hr img input link meta source track wbr'.split(' '));

function referenceHtmlRemoved(body) {
  const allowed = new Set(HTML_ELEMENTS), removed = new Set(), source = String(body ?? '');
  const readTag = from => {
    for (let at = from; at < source.length;) {
      const open = source.indexOf('<', at);
      if (open < 0) return null;
      if (source.startsWith('<!--', open)) {
        const closeComment = source.indexOf('-->', open + 4);
        if (closeComment < 0) return null;
        at = closeComment + 3; continue;
      }
      let cursor = open + 1, closing = false;
      if (source[cursor] === '/') { closing = true; cursor++; }
      const nameMatch = /^[A-Za-z][\w:-]*/.exec(source.slice(cursor));
      if (!nameMatch) { at = open + 1; continue; }
      cursor += nameMatch[0].length;
      if (cursor < source.length && !/[\s/>]/.test(source[cursor])) { at = open + 1; continue; }
      let quote = '', end = -1;
      for (; cursor < source.length; cursor++) {
        const ch = source[cursor];
        if (quote) { if (ch === quote) quote = ''; }
        else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '>') { end = cursor; break; }
      }
      if (end < 0) return null;
      let back = end - 1;
      while (back > open && /\s/.test(source[back])) back--;
      return {name: nameMatch[0].toLowerCase(), closing, selfClosing: !closing && source[back] === '/', next: end + 1};
    }
    return null;
  };
  for (let cursor = 0, found; (found = readTag(cursor));) {
    cursor = found.next;
    if (found.closing || allowed.has(found.name)) continue;
    removed.add(found.name);
    if (VOID.has(found.name) || found.selfClosing) continue;
    let depth = 1, scan = cursor;
    for (let inner; depth && (inner = readTag(scan));) {
      scan = inner.next;
      if (inner.name !== found.name || inner.selfClosing) continue;
      depth += inner.closing ? -1 : 1;
    }
    if (depth === 0) cursor = scan;
  }
  return [...removed];
}

let totalCases = 0;
function check(input, label, expected) {
  const actual = htmlRemoved(input);
  const ref = referenceHtmlRemoved(input);
  assert.deepEqual(actual, ref, `${label}: htmlRemoved diverged from reference`);
  if (expected !== undefined) assert.deepEqual(actual, expected, `${label}: unexpected output`);
  totalCases++;
}

check('<div><script>if (a<b) x()</script><form><input><button>Go</button></form><canvas></canvas><b>ok</b></div>', 'test-html-blocks-removed:1', ['script', 'form', 'canvas']);
check('<svg><rect/><circle/></svg><p>plain</p>', 'test-html-blocks-removed:2', []);
check('<div class="card"><b>Static</b></div>', 'test-html-blocks-removed:card-initial', []);
check('```html {#card height=auto}\n<div class="card"><b>Static</b></div>\n```\n', 'test-html-blocks-removed:card-fence', []);
check('<b>Static</b><script>go()</script><canvas></canvas>', 'test-html-blocks-removed:card-edit-fragment', ['script', 'canvas']);
check('<div class="card"><b>Static</b><script>go()</script><canvas></canvas></div>', 'test-html-blocks-removed:card-edited', ['script', 'canvas']);

check('<x->txt</x-><script>alert(1)</script>', 'check-editor-hostile:F3a:1', ['x-', 'script']);
check('<a:b->txt</a:b-><script>alert(1)</script>', 'check-editor-hostile:F3a:2', ['a:b-', 'script']);
check('<custom-tag><custom-tag/></custom-tag><script>alert(1)</script>', 'check-editor-hostile:F3a:3', ['custom-tag', 'script']);
check('<unclosed><script>alert(1)</script>', 'check-editor-hostile:F3a:4', ['unclosed', 'script']);
check('<div title="a>b">ok</div><!-- <fake> --><script>alert(1)</script>', 'check-editor-hostile:F3a:5', ['script']);

const edgeCases = [
  null,
  undefined,
  '',
  0,
  false,
  {toString() { htmlRemoved('<inner></inner><z>'); return '<outer><b>1</b></outer><w>'; }},
  '<!-->',
  '<!--->',
  '<!----><script></script>',
  '<!--><script></script>',
  '<!--><script></script>-->',
  '<!-- unclosed <script></script>',
  '<x title="><y></x><z>">',
  "<x title='><y></x><z>'>",
  '<x title="a\'b>c"><y></x><z>',
  '<x title="unclosed><script></script>',
  '<x><x><y></x><z>',
  '<x><y><x></x></y><z>',
  '<embed><script></script></embed>',
  '<x><embed></x><link>',
  '<area><base><embed><link><meta><track><wbr>',
  '</x><x><y></x><z>',
  '</x/><x><y></x/><z>',
  '<x / ><y></x><z>',
  '<x\u00a0/><y>',
  '<x\u2028a="1"><y></x><z>',
  '<x\u3000/\u2029><y>',
  '<constructor><script></script></constructor><toString><canvas></canvas>',
  '<hasOwnProperty></hasOwnProperty><valueOf/><a:__proto__><form></form></a:__proto__>',
  '<A><B-1><C:2_3><D4567><E56789><F6789012345></E56789><G>',
  '<1bad><_bad><-bad><:bad><x!bad><x?bad><script></script>',
  '<x',
  '</x',
  '<',
  '</',
];
for (let i = 0; i < edgeCases.length; i++) check(edgeCases[i], `edge:${i}`);
for (let len = 1; len <= 24; len++) {
  const tag = 'T' + 'a-1:b_'.repeat(4).slice(0, len - 1);
  check(`<${tag}><script></script></${tag}><canvas/>`, `len:${len}:closed`);
  check(`<${tag}><script></script><canvas/>`, `len:${len}:unclosed`);
}

check(EVIL, 'corpus:EVIL');
check(`<${EVIL.replace('.', '-')}><script></script>`, 'corpus:EVIL-tag');

const corpusSeeds = [EVIL];
for (let i = 0; i < HTML.length; i++) {
  const s0 = HTML[i](i);
  const sBase = HTML[i](BASE_ID + i);
  check(s0, `corpus:HTML[${i}](${i})`);
  check(sBase, `corpus:HTML[${i}](BASE_ID)`);
  corpusSeeds.push(sBase);
}
for (let i = 0; i < MARKDOWN.length; i++) {
  const s = MARKDOWN[i](BASE_ID + HTML.length + i);
  check(s, `corpus:MARKDOWN[${i}]`);
}
for (let i = 0; i < ALL.length; i++) {
  const id = BASE_ID + i;
  const direct = ALL[i].make(id);
  const mc = markdownCase(i);
  const [wa, wb] = keepWords(id);
  check(direct, `corpus:ALL[${i}].make`);
  check(mc.shape, `corpus:markdownCase(${i}).shape`);
  check(mc.text, `corpus:markdownCase(${i}).text`);
  check(wa, `corpus:keepWords(${i})[0]`);
  check(wb, `corpus:keepWords(${i})[1]`);
  corpusSeeds.push(direct, mc.text);
}

let seed = 0x20261129;
const rand = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

let mutatedCases = 0;
const MUTATE_TARGET = 24000;
while (mutatedCases < MUTATE_TARGET) {
  for (let i = 0; i < corpusSeeds.length && mutatedCases < MUTATE_TARGET; i++) {
    const base = corpusSeeds[i];
    const single = mutate(base, rand);
    check(single, `mutate:single:${mutatedCases}`);
    mutatedCases++;
    if (mutatedCases >= MUTATE_TARGET) break;

    let chained = single;
    const steps = 2 + Math.floor(rand() * 5);
    for (let s = 0; s < steps && mutatedCases < MUTATE_TARGET; s++) {
      const next = mutate(chained.length > 3200 ? base : chained, rand);
      chained = next;
      check(chained, `mutate:chain:${mutatedCases}`);
      mutatedCases++;
    }
  }
}
assert.ok(mutatedCases >= 20000, `expected at least 20,000 mutate() cases, ran ${mutatedCases}`);

const atoms = [
  '<x>', '</x>', '<x/>', '<x />', '<X-1:a>', '</X-1:a>', '<longcustomtag123>', '</longcustomtag123>',
  '<y>', '</y>', '<script>', '</script>', '<canvas>', '</canvas>', '<embed>', '</embed>',
  '<div>', '</div>', '<img src="a>b">', '<!-- -->', '<!--', '-->', '<!-->',
  '<a title="><z>">', "<b title='><w>'>", '<constructor>', '</constructor>',
  '<', '</', '>', '/', '"', "'", ' ', '\n', '\u00a0', '&lt;x&gt;', '<x!>', '</x/>',
];
for (let i = 0; i < 4000; i++) {
  const count = Math.floor(rand() * 24);
  let text = '';
  for (let j = 0; j < count; j++) text += atoms[Math.floor(rand() * atoms.length)];
  check(text, `soup:${i}`);
}

console.log(`html removed equivalence: ok (${totalCases} cases, ${mutatedCases} mutated, 0 differences)`);
