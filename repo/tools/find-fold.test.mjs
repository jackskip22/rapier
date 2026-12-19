import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve, dirname} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const {_rapierFindLiteralHits, _rapierFindFlexibleSeparatorHits} = await import(pathToFileURL(resolve(root, 'editor/visible-source.mjs')));
const find = (text, query, hidden) => _rapierFindLiteralHits(text, query, Infinity, hidden).hits;
const spans = (text, query, find = _rapierFindLiteralHits, hidden = null) => find(text, query, Infinity, hidden).hits.map(hit => text.slice(hit.start, hit.end));

test('composed and decomposed accents find each other', () => {
  const nfc = 'Caf\u00e9 au lait', nfd = 'Cafe\u0301 au lait';
  assert.deepEqual(spans(nfd, 'caf\u00e9'), ['Cafe\u0301']);
  assert.deepEqual(spans(nfc, 'cafe\u0301'), ['Caf\u00e9']);
});

test('accents do not count and a hit takes the whole letter', () => {
  assert.deepEqual(spans('Caf\u00e9 and Cafe\u0301', 'cafe'), ['Caf\u00e9', 'Cafe\u0301']);
  assert.deepEqual(spans('na\u00efve', 'naive'), ['na\u00efve']);
  assert.deepEqual(spans('Cafe\u0301s', 'cafe'), ['Cafe\u0301']);
});

test('Turkish capital I with a dot is an i', () => {
  assert.deepEqual(spans('\u0130stanbul and istanbul', 'istanbul'), ['\u0130stanbul', 'istanbul']);
  assert.deepEqual(spans('\u0130stanbul', '\u0130STANBUL'), ['\u0130stanbul']);
  assert.deepEqual(spans('\u0131s\u0131k', 'isik'), [], 'dotless i is its own letter');
});

test('sharp s and ss', () => {
  assert.deepEqual(spans('Stra\u00dfe and STRASSE', 'strasse'), ['Stra\u00dfe', 'STRASSE']);
  assert.deepEqual(spans('Strasse', 'stra\u00dfe'), ['Strasse']);
  assert.deepEqual(spans('Stra\u00dfe', 'stras'), [], 'half of a sharp s is no hit');
});

test('curly and straight apostrophes', () => {
  assert.deepEqual(spans('don\u2019t and don\'t', "don't"), ['don\u2019t', "don't"]);
});

test('hidden ranges and the flexible separator keep source offsets', () => {
  const text = 'x\u00e9 <!--hidden e\u0301-->stra\u00dfe-f\u00fcr';
  const hidden = [{start: text.indexOf('<!--'), end: text.indexOf('-->') + 3}];
  assert.deepEqual(spans(text, 'e\u0301', _rapierFindLiteralHits, hidden), ['\u00e9', 'e']);
  const late = '<!--h-->a Cafe\u0301 b';
  assert.deepEqual(find(late, 'cafe', [{start: 0, end: 7}]), [{start: 10, end: 15}], 'a hit after a hidden range keeps its true source offsets and takes the whole letter');
  assert.deepEqual(spans(text, 'strasse f\u00fcr', _rapierFindFlexibleSeparatorHits), ['stra\u00dfe-f\u00fcr']);
});

test('plain ASCII finds what it found', () => {
  assert.deepEqual(_rapierFindLiteralHits('Find the find FIND', 'find').hits, [{start: 0, end: 4}, {start: 9, end: 13}, {start: 14, end: 18}]);
  assert.equal(_rapierFindLiteralHits('a a a a', 'a', 2).overflow, true);
});
