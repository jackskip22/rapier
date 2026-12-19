import test from 'node:test';
import assert from 'node:assert/strict';
import {pictureFold, pictureMarks} from '../images/ocr.mjs';
import {fold as notesFold} from '../notes/search.mjs';

const reading = lines => ({lines: lines.map((text, row) => ({text, quad: [[0, row / 4], [1, row / 4], [1, (row + 1) / 4], [0, (row + 1) / 4]],
  spans: Array.from(text, (_, i) => [i / text.length, (i + 1) / text.length])}))});

test('pictureFold equals the Notes fold', () => {
  for (const s of ['Café', 'CAFÉ', 'don’t', 'Straße', 'naïve façade', 'Ελληνικά', 'Привет', 'किताब', 'かぎ', 'plain ASCII', '‘quoted’', '']) {
    assert.equal(pictureFold(s), notesFold(s), JSON.stringify(s));
  }
});

test('a picture find ignores accents, curved apostrophes and case', () => {
  assert.equal(pictureMarks(reading(['A Café menu']), 'cafe').length, 1, 'accent');
  assert.equal(pictureMarks(reading(['Do not say don’t']), "don't").length, 1, 'curved apostrophe');
  assert.equal(pictureMarks(reading(['Hauptstraße 12']), 'strasse').length, 1, 'sharp s');
  assert.equal(pictureMarks(reading(['Köln']), 'KOLN').length, 1, 'case and umlaut');
  assert.equal(pictureMarks(reading(['किताब']), 'कातिब').length, 0, 'an Indic vowel sign is not an accent');
});
