// SPDX-License-Identifier: MIT
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {join, dirname} from 'node:path';
import {precompiledMap} from './jxl-precompiled-map.mjs';

const require = createRequire(import.meta.url);
const root = process.env.TERSER || dirname(require.resolve('terser/package.json'));
const library = createRequire(join(root, 'package.json'))('@jridgewell/source-map');
const {SourceMapConsumer, SourceMapGenerator} = library;
const sha = text => createHash('sha256').update(text).digest('hex');
const before = 'const label="é🖌";const payload=`first\nsecond`;\nexport const answer=42;';
const start = before.indexOf('`'), end = before.lastIndexOf('`') + 1;
const edits = [{start, end, replacement: '""'}], after = before.slice(0, start) + '""' + before.slice(end);
const map = () => {
  const generated = new SourceMapGenerator({file: 'module.mjs'});
  generated.addMapping({generated: {line: 1, column: 0}, source: 'source.mjs', original: {line: 3, column: 0}});
  generated.addMapping({generated: {line: 1, column: start}, source: 'bytes.mjs', original: {line: 1, column: 20}});
  generated.addMapping({generated: {line: 2, column: 2}, source: 'bytes.mjs', original: {line: 2, column: 2}});
  generated.addMapping({generated: {line: 3, column: 0}, source: 'source.mjs', original: {line: 9, column: 0}});
  generated.setSourceContent('source.mjs', 'export const answer=42;');
  generated.setSourceContent('bytes.mjs', 'const bytes="firstsecond";');
  return {...generated.toJSON(), x_rapier_sha256: sha(before), x_rapier_utf8_bytes: Buffer.byteLength(before),
    x_rapier_utf16_units: before.length, x_rapier_source_commit: 'a'.repeat(40)};
};

test('surviving lines and Unicode columns map to their original owners after a multiline literal is removed', () => {
  const changed = precompiledMap(map(), before, after, edits, 'module.precompiled.mjs', library);
  assert.equal(changed.x_rapier_sha256, sha(after));
  assert.equal(changed.x_rapier_utf8_bytes, Buffer.byteLength(after));
  assert.equal(changed.x_rapier_utf16_units, after.length);
  const consumer = new SourceMapConsumer(changed);
  try {
    assert.deepEqual(consumer.originalPositionFor({line: 2, column: 0}), {source: 'source.mjs', line: 9, column: 0, name: null});
    assert.deepEqual(consumer.originalPositionFor({line: 1, column: start}), {source: 'bytes.mjs', line: 1, column: 20, name: null});
    const rows = []; consumer.eachMapping(row => rows.push(row));
    assert.equal(rows.length, 3, 'mappings inside erased bytes leave the output');
  } finally { consumer.destroy(); }
});

test('a stale map or a different edit cannot be admitted', () => {
  assert.throws(() => precompiledMap(map(), before + ' ', after, edits, 'module.precompiled.mjs', library), /does not match/);
  assert.throws(() => precompiledMap(map(), before, after + ' ', edits, 'module.precompiled.mjs', library), /differ from emitted/);
  assert.throws(() => precompiledMap(map(), before, after, [edits[0], edits[0]], 'module.precompiled.mjs', library), /invalid payload/);
  const text = 'x;\ny;', invalid = new SourceMapGenerator({file: 'bad.mjs'});
  invalid.addMapping({generated: {line: 1, column: 4}, source: 'source.mjs', original: {line: 1, column: 0}});
  const beyondLine = {...invalid.toJSON(), x_rapier_sha256: sha(text), x_rapier_utf8_bytes: Buffer.byteLength(text),
    x_rapier_utf16_units: text.length};
  assert.throws(() => precompiledMap(beyondLine, text, text, [], 'bad.mjs', library), /column is outside its line/);
});
