import assert from 'node:assert/strict';
import {_rapierFindLiteralHits} from '../editor/visible-source.mjs';
import {findWholeMatches} from '../agent/kernel-text.mjs';

const cases = [
  ['ΟΔΟΣ and οδοσ and οδος', 'ΟΔΟΣ'],
  ['Mass, MAſS and Maß', 'mass'],
  ['İstanbul and istanbul', 'i̇stanbul'],
  ['Kelvin K and k', 'K'],
  ['Straße STRASSE strasse', 'STRASSE'],
  ['Café and Cafe\u0301', 'cafe'],
];
for (const [text, query] of cases) {
  const editor = _rapierFindLiteralHits(text, query).hits.map(hit => [hit.start, hit.end]);
  const agent = findWholeMatches(text, query, {caseSensitive: false}).map(hit => [hit.start, hit.end]);
  assert.deepEqual(agent, editor, JSON.stringify(query) + ' in ' + JSON.stringify(text));
}
console.log('ok');
