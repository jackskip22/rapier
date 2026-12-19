import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {encodeOptionsBody, editOptionFields} from './jxl-api-surface.mjs';

const source = (await readFile(new URL('../images/jxl/v7/types.d.mts', import.meta.url), 'utf8'))
  .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
const saved = JSON.parse(await readFile(new URL('../images/jxl/v7/api-surface.json', import.meta.url), 'utf8'));
const fields = body => [...new Set([...body.matchAll(/\b([A-Za-z_$]\w*)\??\s*:/g)].map(match => match[1]))].sort();

test('the shared exact/lossy option composition retains the frozen EncodeOptions keys', () => {
  assert.deepEqual(fields(encodeOptionsBody(source)), saved.typeOptions['types/types.d.mts#EncodeOptions']);
});

test('a missing fidelity arm, altered effort range or omitted option refuses surface extraction', async t => {
  const mutations = [
    ['ordinary effort range widened', 'effort?: Effort;', 'effort?: Effort | 10;'],
    ['ordinary effort range narrowed', 'effort?: Effort;', 'effort?: 1 | 2 | 3;'],
    ['missing measured arm', 'EncodingExecution & (PixelEncoding | MeasuredEncoding);', 'EncodingExecution & PixelEncoding;'],
    ['missing pixel arm', 'EncodingExecution & (PixelEncoding | MeasuredEncoding);', 'EncodingExecution & MeasuredEncoding;'],
    ['extra option arm', 'export type EncodeOptions = StillEncoding;', 'export type EncodeOptions = StillEncoding | EncodingExecution;'],
    ['omitted progressive', 'EncodingExecution & (PixelEncoding', "Omit<EncodingExecution, 'progressive'> & (PixelEncoding"],
  ];
  for (const [label, from, to] of mutations) await t.test(label, () => {
    assert.ok(source.includes(from), 'fixture must mutate the actual declaration');
    assert.throws(() => encodeOptionsBody(source.replace(from, to)), /EncodeOptions composition changed/);
  });
});

test('option extraction keeps a removed base field visible to the frozen-surface comparison', () => {
  assert.ok(source.includes('readAs?: ReadAs;'));
  const actual = fields(encodeOptionsBody(source.replace('readAs?: ReadAs;', '')));
  assert.deepEqual(saved.typeOptions['types/types.d.mts#EncodeOptions'].filter(key => !actual.includes(key)), ['readAs']);
});

test('inline edit properties and their quoted values retain exactly the frozen edit keys', () => {
  const actual = editOptionFields(source);
  assert.deepEqual(actual, saved.options.edit);
  assert.ok(!actual.includes('auto') && !actual.includes('brotli'));
});

test('removed inline and picked edit fields remain visible to the surface comparison', async t => {
  const mutations = [
    ['compress', 'compress?: BrotliCodec | undefined;', ''],
    ['level', " | 'level'>", '>'],
  ];
  for (const [key, from, to] of mutations) await t.test(key, () => {
    assert.ok(source.includes(from), 'fixture must mutate the actual declaration');
    const actual = editOptionFields(source.replace(from, to));
    assert.deepEqual(saved.options.edit.filter(name => !actual.includes(name)), [key]);
  });
});

test('an unknown edit framing composition refuses extraction', () => {
  assert.throws(() => editOptionFields(source.replace('Pick<ReframeOptions,', 'Omit<ReframeOptions,')), /cannot read edit fields/);
});
