// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {assertNoEarlyPopup, assertNoPopup, assertSolidBox, assertWaitShown, contrast} from './wait-popup-check.mjs';

const good = {ms: 1040, words: 'Saving notes.md', middle: 420, height: 844, background: 'rgb(255, 255, 255)', edge: 0, shadow: 'rgba(0, 0, 0, 0.35) 0px 12px 40px 0px',
  wordsColor: 'rgb(20, 20, 20)', wordsOpacity: 1, bar: 8, barColor: 'rgb(0, 40, 100)', trackColor: 'rgba(0, 0, 0, 0.45)', fill: 0.3, fills: true, fillMs: 0};
const dark = {...good, background: 'rgb(17, 17, 17)', wordsColor: 'rgb(240, 240, 240)', barColor: 'rgb(255, 255, 255)', trackColor: 'rgba(255, 255, 255, 0.5)'};

test('a clear wait passes', () => {
  assertWaitShown(good, 'Save', assert);
  assertWaitShown(dark, 'Save in dark', assert);
  assertSolidBox(good, 'a popup', assert);
  assertWaitShown({...good, ms: 80}, 'a size known to be large', assert, {ahead: true});
  assertSolidBox({...good, edge: 1}, 'the read-only line keeps its outline', assert, {outline: true});
  assertNoEarlyPopup(null, 'a wait that ended first', assert);
  assertNoEarlyPopup(good, 'a wait that outlasted the second', assert);
  assert.ok(contrast('color(srgb 0 0 0)', 'rgb(255, 255, 255)') > 20, 'reads color(srgb ...) too');
});

test('each way a wait goes unseen fails', () => {
  for (const [why, change] of [
    ['a thin line', {bar: 2}], ['an empty track, no fill and no run', {fill: 0, fills: false, fillMs: null}], ['a fill that comes late', {fillMs: 450}],
    ['a fill the track hides', {barColor: 'rgb(130, 130, 130)'}], ['a track the box hides', {trackColor: 'rgba(0, 0, 0, 0.12)'}],
    ['faint words', {wordsOpacity: 0.4}], ['see-through words', {wordsColor: 'rgba(20, 20, 20, 0.5)'}], ['words that do not read', {wordsColor: 'rgb(200, 200, 200)'}],
    ['the page showing through', {background: 'rgba(255, 255, 255, 0.6)'}], ['an outline', {edge: 1}], ['no shadow', {shadow: 'none'}], ['no words', {words: ''}],
    ['at the bottom', {middle: 800}], ['before one second', {ms: 300}], ['a flash at once', {ms: 0}], ['late', {ms: 1400}], ['never mid-screen', {late: true}],
  ]) assert.throws(() => assertWaitShown({...good, ...change}, why, assert), assert.AssertionError, why);
  assert.throws(() => assertWaitShown({...dark, trackColor: 'rgba(255, 255, 255, 0.18)'}, 'dark-on-dark track', assert), /the track stands out from its box/);
  assert.throws(() => assertWaitShown({...dark, fill: 0, fills: false, fillMs: null}, 'empty bar in dark', assert), /never an empty track/);
  assert.throws(() => assertWaitShown(null, 'nothing', assert), assert.AssertionError);
  assert.throws(() => assertWaitShown({...good, ms: 80}, 'a flash when the size is not known to be large', assert), /never shows before one second/);
  assert.throws(() => assertWaitShown({...good, ms: 1400}, 'late, even when the size is known to be large', assert, {ahead: true}), /within 1150 ms/);
  assert.throws(() => assertSolidBox({...good, edge: 0}, 'a read-only line with no outline', assert, {outline: true}), /edged off the page/);
  assert.throws(() => assertNoEarlyPopup({...good, ms: 300}, 'a wait that flashed', assert), /no popup before one second/);
});

test('a popup that shows inside the first second fails the no-popup check, and none passes it', () => {
  assertNoPopup({shownAt: null}, 'the search icon', assert);
  assert.throws(() => assertNoPopup({shownAt: 40}, 'the search icon', assert), /no popup shows for a wait under one second/);
  assert.throws(() => assertNoPopup({shownAt: 600}, 'the search icon', assert), assert.AssertionError);
  assert.throws(() => assertNoPopup(null, 'the search icon', assert), assert.AssertionError);
});
