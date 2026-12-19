// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {brotliDecompressSync} from 'node:zlib';
import {brotliDictionary} from '../draw/font-brotli-dictionary.mjs';
import zlib from 'node:zlib';
import {decodeBrotli, setBrotliDictionary} from '../draw/font-brotli.mjs';
import {unpackFonts} from '../draw/font-format.mjs';
import {encodeBrotliNoDict, countBrotliDictionaryRefs} from './brotli-no-dict.mjs';

test('every RFC 7932 word and transformation keeps its exact bytes', () => {
  const bits = [0, 0, 0, 0, 10, 10, 11, 11, 10, 10, 10, 10, 10, 9, 9, 8, 7, 7, 8, 7, 7, 6, 6, 5, 5];
  const hash = createHash('sha256');
  let count = 0;
  for (let length = 4; length <= 24; length++) for (let id = 0; id < 121 * 2 ** bits[length]; id++) {
    hash.update(brotliDictionary(length, id, decodeBrotli));
    count++;
  }
  assert.equal(count, 1633984);
  assert.equal(hash.digest('hex'), '325e0680973f297b40ee3b2bcd7c3a441f0b30e0ca692eb9e54205de5b3878d6');
});

test('the integer bit mask matches exponentiation through 24 bits', () => {
  for (let n = 0; n <= 24; n++) assert.equal((1 << n) - 1, 2 ** n - 1);
});

test('shipped document faces match the platform Brotli decoder byte for byte', async () => {
  const source = await readFile(new URL('../shell/fonts/docx-fonts.mjs', import.meta.url), 'utf8');
  const packed = Buffer.from(/const PACKED = "([A-Za-z0-9+/=]+)";/.exec(source)[1], 'base64');
  const faces = decodeBrotli(packed, 252004);
  assert.equal(faces.length, 252004);
  assert.ok(Buffer.from(faces).equals(brotliDecompressSync(packed)));
});

test('the dictionary bootstraps with dictionary references disabled', async () => {
  const source = await readFile(new URL('../draw/font-brotli-dictionary.mjs', import.meta.url), 'utf8');
  const packed = Buffer.from(/const WORD_DATA = "([A-Za-z0-9+/=]+)";/.exec(source)[1], 'base64');
  const words = decodeBrotli(packed, 122784, {dictionary: false});
  words.reverse();
  for (let i = 0; i < words.length; i++) words[i] ^= 128;
  assert.equal(createHash('sha256').update(words).digest('hex'), '20e42eb1b511c21806d4d227d07e5dd06877d8ce7b3a817f378f313653f35c70');
  assert.throws(() => decodeBrotli(packed, 122783, {dictionary: false}));
});

test('core decoder drops static dictionary import and decodes dictionary-free streams', async () => {
  const decoderSource = await readFile(new URL('../draw/font-brotli.mjs', import.meta.url), 'utf8');
  assert.equal(decoderSource.includes('font-brotli-dictionary'), false);

  setBrotliDictionary(null);
  const docxSource = await readFile(new URL('../shell/fonts/docx-fonts.mjs', import.meta.url), 'utf8');
  const packedMatch = /const PACKED = "([A-Za-z0-9+/=]+)";/.exec(docxSource);
  assert.ok(packedMatch);
  const packedDocx = Buffer.from(packedMatch[1], 'base64');
  const rawDocx = brotliDecompressSync(packedDocx);
  assert.equal(countBrotliDictionaryRefs(packedDocx, rawDocx), 0);
  assert.ok(Buffer.from(decodeBrotli(packedDocx, rawDocx.length, {dictionary: false})).equals(rawDocx));

  const sample = Buffer.from('function document window element return value configuration implementation '.repeat(100));
  const withDict = zlib.brotliCompressSync(sample, {params: {[zlib.constants.BROTLI_PARAM_QUALITY]: 11}});
  assert.ok(countBrotliDictionaryRefs(withDict, sample) > 0);
  assert.throws(() => decodeBrotli(withDict, sample.length), /dictionary reference/);

  const noDict = encodeBrotliNoDict(sample);
  assert.equal(countBrotliDictionaryRefs(noDict, sample), 0);
  assert.ok(Buffer.from(decodeBrotli(noDict, sample.length)).equals(sample));
  assert.ok(brotliDecompressSync(noDict).equals(sample));
});

test('unpackFonts loads draw/font-woff2.mjs on demand and registers the dictionary', async () => {
  setBrotliDictionary(null);
  const woff2 = await readFile(new URL('../shell/fonts/Geist.wght400-700.woff2', import.meta.url));
  const faces = await unpackFonts(new Uint8Array(woff2));
  assert.equal(faces.length, 1);
  assert.ok(faces[0].byteLength > woff2.byteLength);
});
