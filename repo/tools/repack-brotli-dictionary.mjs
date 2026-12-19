// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {brotliCompressSync, constants} from 'node:zlib';
import {brotliDictionary} from '../draw/font-brotli-dictionary.mjs';
import {decodeBrotli} from '../draw/font-brotli.mjs';

const bits = [0, 0, 0, 0, 10, 10, 11, 11, 10, 10, 10, 10, 10, 9, 9, 8, 7, 7, 8, 7, 7, 6, 6, 5, 5];
const words = [];
for (let length = 4; length <= 24; length++)
  for (let id = 0; id < 2 ** bits[length]; id++) words.push(brotliDictionary(length, id, decodeBrotli));
const bytes = Buffer.concat(words);
if (createHash('sha256').update(bytes).digest('hex') !== '20e42eb1b511c21806d4d227d07e5dd06877d8ce7b3a817f378f313653f35c70')
  throw new Error('The normative Brotli words changed');
const input = bytes.reverse().map(byte => byte ^ 128);
const packed = brotliCompressSync(input, {params: {
  [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_MODE]: 0, [constants.BROTLI_PARAM_LGWIN]: 18,
}});
if (!Buffer.from(decodeBrotli(packed, input.length, {dictionary: false})).equals(input))
  throw new Error('The dictionary must bootstrap without dictionary references');
const path = new URL('../draw/font-brotli-dictionary.mjs', import.meta.url);
const source = await readFile(path, 'utf8');
await writeFile(path, source.replace(/const WORD_DATA = "[A-Za-z0-9+/=]+";/, 'const WORD_DATA = ' + JSON.stringify(packed.toString('base64')) + ';'));
console.log('Brotli dictionary: ' + bytes.length + ' exact bytes, ' + packed.length + ' packed bytes');
