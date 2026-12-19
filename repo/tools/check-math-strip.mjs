// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {createMathMatcher} from '../math/delimiters.mjs';

const source = readFileSync(new URL('../editor/math-keys.js', import.meta.url), 'utf8');
const start = source.indexOf('\tfunction around('), end = source.indexOf('\n\t}\n', start);
assert(start > 0 && end > start, 'math-keys.js has its around() owner');
const around = vm.runInNewContext(source.slice(start, end + 3) + '\naround', {globalThis: {RapierMarkdownSpec: {createMathMatcher}}});
const at = (text, marker = '|') => {
  const caret = text.indexOf(marker), plain = text.slice(0, caret) + text.slice(caret + 1), math = around(plain, caret);
  return math && [math.tex, math.display];
};
const rows = [
  ['It costs $5 and |$x$ is new.', null],
  ['It costs $5 and $x|$ is new.', ['x', false]],
  ['It costs $5 and $x$ is |new.', null],
  ['$5 to $10, then $a|+b$.', ['a+b', false]],
  ['Price \\$5 and $y|$.', ['y', false]],
  ['A $$\\int| f$$ b', ['\\int f', true]],
  ['$$\na|\n$$', ['\na\n', true]],
  ['typing $\\frac{a}|', ['\\frac{a}', false]],
  ['typing $|', ['', false]],
  ['$5 and $\\fr|', ['\\fr', false]],
  ['a $ b| c', null],
  ['two\n$x|\nlines', ['x', false]],
  ['\\(x|\\) is not math here', null],
  ['Cost $5| today.', null],
  ['Cost $1,250.00|', null],
  ['$5 + |', ['5 + ', false]],
  ['$5|$', ['5', false]],
  ['\\$$x|', null],
  ['\\\\$x|$', ['x', false]],
  ['`$x|$`', null],
  ['``literal `$x|$` ticks``', null],
  ['`$x$` then $y|$', ['y', false]],
  ['\\`$x|$', ['x', false]],
];
for (const [text, expected] of rows) assert.deepEqual(at(text), expected, text);
console.log(JSON.stringify({mathStrip: rows.length, rule: 'createMathMatcher, single dollar, no brackets'}));
