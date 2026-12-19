// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {MODULE_CROSSING_RESERVED, crossingSeedEntries, scriptReserved, verifyCrossingNames} from './jxl-property-mangle.mjs';

function verify(entries, base = []) {
  const sources = new Map(entries);
  return verifyCrossingNames(sources, base, new Map(entries.map(([file, raw]) => [file, scriptReserved(raw)])));
}
function failure(entries, base) {
  let caught;
  try { verify(entries, base); } catch (error) { caught = error; }
  assert.ok(caught instanceof Error, 'an unresolved crossing must refuse the build');
  return caught;
}
const names = prefix => Array.from({length: 45}, (_, i) => prefix + String(i).padStart(2, '0'));
const properties = fields => fields.map(name => `value.${name};`).join('\n');
const strings = fields => fields.map(name => `consume('${name}');`).join('\n');

test('one failure lists all shared-property pairs and both reserved-to-property directions', () => {
  const fields = names('as462Shared');
  const entries = [
    ['index.browser.mjs', properties([...fields, 'as462ToCore']) + "\nconsume('as462ToBrowser');"],
    ['index.mjs', properties([...fields, 'as462ToBrowser']) + "\nconsume('as462ToCore');"],
  ];
  const error = failure(entries);
  const missing = fields.map(name => `${name} (index.browser.mjs <-> index.mjs)`).sort();
  const missingStringCross = [
    'as462ToBrowser (index.mjs prop <-> index.browser.mjs res)',
    'as462ToCore (index.browser.mjs prop <-> index.mjs res)',
  ].sort();
  for (const pair of [...missing, ...missingStringCross]) assert.ok(error.message.includes(pair), pair);
  assert.deepEqual(error.crossingContract, {missing, missingStringCross});
  assert.equal(failure([...entries].reverse()).message, error.message, 'source iteration order does not hide or reorder pairs');
});

test('a reserved-to-property-only failure lists more than forty pairs', () => {
  const fields = names('as462Reserved');
  const error = failure([
    ['index.browser.mjs', properties(fields)],
    ['index.mjs', strings(fields)],
  ]);
  const missingStringCross = fields.map(name => `${name} (index.browser.mjs prop <-> index.mjs res)`).sort();
  for (const pair of missingStringCross) assert.ok(error.message.includes(pair), pair);
  assert.deepEqual(error.crossingContract, {missing: [], missingStringCross});
});

test('fixed, seeded, base and mutually reserved names retain their admitted crossings', () => {
  const raw = properties(['hard', 'api', 'width', 'as462Mutual']) + "\nconsume('as462Mutual');";
  const result = verify([['index.browser.mjs', raw], ['index.mjs', raw]], ['width']);
  assert.deepEqual([...result.get('index.mjs')].sort(), ['api', 'as462Mutual', 'hard']);
});

test('a seeded name used as a literal still refuses instead of weakening the contract', () => {
  const name = crossingSeedEntries()[0][0];
  const error = failure([['index.mjs', `value.${name}; consume('${name}');`]]);
  assert.match(error.message, /MODULE_CROSSING_SEEDED name appears as reserved\/runtime\/string/);
  assert.ok(error.message.includes(`${name} (index.mjs)`));
});

test('a fixed seed target used as a property still refuses', () => {
  const target = crossingSeedEntries()[309][1];
  const error = failure([['index.mjs', `value.${target};`]]);
  assert.match(error.message, /Crossing seed code collides with script property\/reserved name/);
  assert.ok(error.message.includes(`${target} (index.mjs prop)`));
});

test('the complete teaching journal contract has a fixed spelling in every communicating pair', () => {
  const fields = ['inputScope', 'j', 'l', 'refers'];
  const verbs = ['10.mjs', 'animation.mjs', 'format.mjs', 'index.mjs'];
  const entries = [
    ...['resumable.mjs', 'resumable.node.mjs'].map(file => [file, properties(fields)]),
    ...verbs.map(file => [file, properties(fields)]),
    ...verbs.map(file => [file.replace('.mjs', '.browser.mjs'), properties(['l'])]),
  ];
  const admitted = verify(entries);
  assert.equal(admitted.size, 10);
  for (const file of verbs) assert.deepEqual([...admitted.get(file)].sort(), fields);
});

test('journal descriptors stay short and added private hooks preserve every earlier seed', () => {
  const entries = crossingSeedEntries(), seeds = new Map(entries);
  assert.ok(MODULE_CROSSING_RESERVED.includes('smoothDc'));
  assert.ok(!seeds.has('smoothDc'));
  assert.ok(!entries.some(([, code]) => code === 'h00'));
  const slots = entries.slice();
  slots.splice(499, 0, ['smoothDc', 'h00']);
  assert.equal(createHash('sha256').update(JSON.stringify(slots.slice(0, 506))).digest('hex'),
    'aaeec7df264e410308de2311b23d0ebbe147df0a0614a69c9a5fea30b36625b5', 'the established seed prefix is append-only');
  for (const name of ['j', 'l']) {
    assert.ok(MODULE_CROSSING_RESERVED.includes(name), `${name} is an already-short saved-value key`);
    assert.ok(!seeds.has(name), `${name} must not grow into a seeded key`);
  }
  assert.equal(seeds.get('inputScope'), 'j00');
  assert.equal(seeds.get('refers'), 'q00');
  assert.equal(seeds.get('trimming'), 'z00');
  for (const name of ['inputScope', 'refers']) {
    assert.ok(slots.findIndex(([key]) => key === name) >= 506, `${name} appends after the established seeds`);
    const error = failure([['index.mjs', `value.${name}; consume('${name}');`]]);
    assert.match(error.message, /MODULE_CROSSING_SEEDED name appears as reserved\/runtime\/string/);
  }
});
