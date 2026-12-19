// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {cloneSource} from '../agent/clone-source.mjs';

test('cloneSource keeps shared references shared, as structured cloning does', () => {
  const shared = {text: 'x', rows: [1, 2]};
  const copy = cloneSource({a: shared, b: shared, list: [shared]});
  assert.notEqual(copy.a, shared);
  assert.equal(copy.a, copy.b);
  assert.equal(copy.list[0], copy.a);
  assert.deepEqual(copy.a, shared);
});

test('cloneSource of a deeply shared graph stays linear, not exponential', () => {
  let node = {leaf: true};
  for (let i = 0; i < 40; i++) node = {left: node, right: node};
  const started = performance.now();
  const copy = cloneSource(node);
  assert.ok(performance.now() - started < 1000, 'clone took too long');
  assert.equal(copy.left, copy.right);
});

test('cloneSource still copies owned containers, keeps strings, and tolerates cycles and __proto__ keys', () => {
  const source = JSON.parse('{"__proto__": {"polluted": true}, "rows": [{"t": "abc"}], "n": null}');
  const copy = cloneSource(source);
  assert.deepEqual(copy, source);
  assert.notEqual(copy.rows, source.rows);
  assert.equal(Object.getPrototypeOf(copy), Object.prototype);
  assert.equal(({}).polluted, undefined);
  const cyclic = {name: 'c'}; cyclic.self = cyclic;
  const cycleCopy = cloneSource(cyclic);
  assert.equal(cycleCopy.self, cycleCopy);
  assert.notEqual(cycleCopy, cyclic);
  const holes = [1, , 3];
  assert.ok(!(1 in cloneSource(holes)));
});

test('cloneSource copies own enumerable extra array properties, as the baseline walker does', () => {
  const rows = [1, {t: 'a'}]; rows.extra = 'x'; rows.nested = {n: 1};
  const copy = cloneSource({rows});
  assert.equal(copy.rows.length, 2);
  assert.equal(copy.rows.extra, 'x');
  assert.deepEqual(copy.rows.nested, {n: 1});
  assert.notEqual(copy.rows.nested, rows.nested);
  assert.deepEqual(Object.keys(copy.rows), ['0', '1', 'extra', 'nested']);
  const top = ['a']; top.label = 'L';
  assert.equal(cloneSource(top).label, 'L');
});

test('cloneSource reads each getter once: an accessor anywhere delegates before any getter runs', () => {
  let reads = 0;
  const value = {a: {get g() { reads++; return 1; }}, b: new Date(0)};
  const copy = cloneSource(value);
  assert.equal(reads, 1);
  assert.deepEqual(copy.a, {g: 1});
  assert.ok(copy.b instanceof Date);
  reads = 0;
  const shared = {s: 1};
  cloneSource({get g() { reads++; return 2; }, x: shared, y: shared});
  assert.equal(reads, 1);
  reads = 0;
  const list = [{v: 1}]; Object.defineProperty(list, 'k', {enumerable: true, get() { reads++; return 3; }});
  assert.equal(cloneSource({list, f: [() => 0].length}).list.k, 3);
  assert.equal(reads, 1);
});

test('cloneSource keeps holes, ignores inherited and non-enumerable keys', () => {
  const holes = [1, , 3]; holes.length = 5;
  const copy = cloneSource({holes});
  assert.equal(copy.holes.length, 5);
  assert.deepEqual(Object.keys(copy.holes), ['0', '2']);
  const nul = Object.create(null); nul.x = 1;
  const nulCopy = cloneSource({nul});
  assert.equal(nulCopy.nul.x, 1);
  const hidden = {a: 1}; Object.defineProperty(hidden, 'h', {value: 2, enumerable: false});
  assert.deepEqual(Object.keys(cloneSource(hidden)), ['a']);
});
