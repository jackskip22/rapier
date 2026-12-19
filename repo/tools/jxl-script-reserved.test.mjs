// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {scriptReserved} from './jxl-property-mangle.mjs';

const MODULE = process.env.JXL_MANGLE_MODULE;
const reservedOf = MODULE ? (await import(MODULE)).scriptReserved : scriptReserved;
const pad = n => '  x = x + 1;\n'.repeat(n);
const SCRIPT = [
  'let x = 0;',
  '  // The kernels\' choice, by the model\'s cost: `split(config, tokens)` adds the aggregate\'s tokens.',
  pad(40),
  'export function merge(data, part) {',
  '  for (const key of ["markers", "apps", "comments", "huffman", "inter"]) data[key].push(...part.data[key]);',
  '}',
  pad(40),
  '// The caller\'s copy.',
  'export const done = "end";',
].join('\n');

test('names written as strings stay reserved after a quote in a comment', () => {
  const names = reservedOf(SCRIPT);
  for (const name of ['markers', 'apps', 'comments', 'huffman', 'inter']) assert.ok(names.has(name), name);
});

test('a plain script keeps its string names and its all-capitals names', () => {
  const names = reservedOf("const T = {}; T['width'] = 1; const LIMIT = 2; export {T, LIMIT};");
  assert.ok(names.has('width'));
  assert.ok(names.has('LIMIT'));
});
