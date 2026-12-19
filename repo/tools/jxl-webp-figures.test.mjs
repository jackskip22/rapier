import assert from 'node:assert/strict';
import {test} from 'node:test';
import {webpFigures} from './jxl-webp-figures.mjs';

const row = (id, quality, jxlBytes, webpBytes) => ({id, quality, jxlBytes, webpBytes, ok: true});
const receipt = {check: 'jxl-webp-size', ok: true, complete: true, pages: [
  row('a~b~1920', 0.92, 49, 100), row('a~b~1920', 0.8, 90, 100), row('c~b~390', 0.92, 721, 1000), row('c~b~390', 0.8, 801, 1000),
  row('d~b~390', 0.92, 600, 1000), row('d~b~390', 0.8, 850, 1000), {id: 'tall~b~390', quality: 0.92, comparator: 'none', jxlBytes: 5, ok: true}]};

const kinded = {...receipt, pages: receipt.pages.map(r => r.quality === 0.8 && r.comparator !== 'none' ? {...r, pageKind: 'photo'} : r)};
test('figures: case count, median and range at each quality, rounded down', () =>
  assert.deepEqual(webpFigures(kinded), {CASES: '4', MEDIAN_092: '40%', RANGE_092: '27–51%', MEDIAN_08: '15%', RANGE_08: '10–19%', CASES_092: '3', UNDER_092: '3', TALL: ''}));
test('no 0.8 figure (its line left out) when the 0.8 rows name no pageKind', () =>
  assert.equal(webpFigures(receipt).RANGE_08, undefined));
test('refuses a narrowed receipt or another check; a receipt with pages over WebP gives counts, no saving range', () => {
  assert.throws(() => webpFigures({...receipt, complete: false}), /not a complete jxl-webp-size receipt/);
  assert.throws(() => webpFigures({...receipt, check: 'other'}), /not a complete jxl-webp-size receipt/);
  const over = {...kinded, ok: false, pages: kinded.pages.map(r => r.id === 'a~b~1920' && r.quality === 0.92 ? {...r, jxlBytes: 120, ok: false} : r)};
  const f = webpFigures(over);
  assert.deepEqual([f.UNDER_092, f.CASES_092, f.RANGE_092, f.MEDIAN_092], ['2', '3', undefined, undefined]);
});
test('refuses a receipt with no compared case at 0.92', () =>
  assert.throws(() => webpFigures({...receipt, pages: receipt.pages.filter(r => r.quality !== 0.92)}), /no figures at 0.92/));
test('the tall-page line only with a passing case past WebP\'s rows', () => {
  assert.equal(webpFigures({...receipt, pages: receipt.pages.filter(r => r.comparator !== 'none')}).TALL, undefined);
  assert.equal(webpFigures({...receipt, pages: receipt.pages.map(r => r.comparator === 'none' ? {...r, ok: false} : r)}).TALL, undefined);
});
test('judged at 0.8 on photo pages: the 0.8 figures are the photo pages\' alone', () => {
  const rule = {ratioRule: {'0.92': 'JXL bytes < WebP bytes', '0.8': 'JXL bytes < WebP bytes on photo pages'}};
  const pages = receipt.pages.map(r => r.quality === 0.8 && r.comparator !== 'none' ? {...r, pageKind: r.id.startsWith('a~') ? 'text' : 'photo'} : r);
  const f = webpFigures({...receipt, rule, pages: [...pages, {id: 'a~b~1920', quality: 0.8, jxlBytes: 130, webpBytes: 100, ok: true, pageKind: 'text'}].filter((r, i, all) => !(r.id === 'a~b~1920' && r.quality === 0.8 && r.jxlBytes === 90))});
  assert.deepEqual([f.MEDIAN_08, f.RANGE_08], ['17%', '15–19%']);
});
test('the lead\'s signed exceptions: out of the savings, each named in its own words, rounded up', () => {
  const over = (id, j) => ({id, quality: 0.92, jxlBytes: j, webpBytes: 1000, ok: false, why: ['not smaller than WebP']});
  const r = {...kinded, ok: false, pages: [...kinded.pages, over('p~cut~phone', 1112), over('l~viewport~desktop', 1285)]};
  const ex = [{id: 'p~cut~phone', quality: 0.92, ruling: 'lead', words: 'One tall photo page is {pct} larger.'},
    {id: 'l~viewport~desktop', quality: 0.92, ruling: 'lead', words: 'A page with text inside its pictures, kept exact, is {pct} larger.'}];
  const f = webpFigures(r, ex);
  assert.deepEqual([f.RANGE_092, f.UNDER_092, f.CASES_092], ['27–51%', '3', '5']);
  assert.equal(f.EXCEPTIONS, '- One tall photo page is 11.2% larger.\n- A page with text inside its pictures, kept exact, is 28.5% larger.');
  assert.throws(() => webpFigures(r, [{...ex[0], words: 'no figure'}, ex[1]]), /public words with \{pct\}/);
  assert.throws(() => webpFigures(r, [...ex, {id: 'a~b~1920', quality: 0.92, ruling: 'lead', words: '{pct}'}]), /not a row over WebP/);
});
test('at WebP\'s file size: one artifact per page, winning both scores with text exact; gains rounded down, time rounded up', () => {
  const text = {changed: 0, stable: true, sameCapture: true};
  const same = (s2, cvvdp, timeRatio, extra = {}) => ({sameBytes: {jxlBytes: 40, s2Jxl: 80 + s2, s2Webp: 80, cvvdpJxl: 9 + cvvdp, cvvdpWebp: 9, text, timeRatio, sha256: 's', ...extra}});
  const put = list => kinded.pages.map(r => r.quality === 0.92 && r.comparator !== 'none' ? {...r, text, timeRatio: 5, jxlSha256: 'r', ...list.shift()} : r);
  const pages = put([same(5.7, 0.36, 1.1), same(3.2, 0.21, 1.301), same(-1, 0.5, 0.9)]);
  const f = webpFigures({...kinded, pages});
  assert.deepEqual([f.SAME_BYTES_CASES, f.SAME_BYTES_BETTER, f.SAME_BYTES_S2_GAIN, f.SAME_BYTES_CVVDP_GAIN, f.TIME_RATIO], ['3', '2', '4', '0.28', '1.10']);
  assert.equal(webpFigures({...kinded, pages: put([same(5, 1, 1), same(5, 1, 1), same(5, 1, 1, {cvvdpJxl: null})])}).SAME_BYTES_CASES, undefined);
  const diverged = put([same(5, 1, 1.6, {text: {...text, changed: 3}}), same(5, 1, 1.6), same(5, 1, 1.6)]);
  const d = webpFigures({...kinded, pages: diverged});
  assert.deepEqual([d.SAME_BYTES_BETTER, d.TIME_RATIO], ['2', '1.60']);
  const bare = extra => put([same(5, 1, undefined, {text: undefined, ...extra}), same(5, 1, 1), same(5, 1, 1)]);
  assert.equal(webpFigures({...kinded, pages: bare({})}).SAME_BYTES_CASES, undefined);
  const proved = webpFigures({...kinded, pages: bare({sha256: 'r'})});
  assert.deepEqual([proved.SAME_BYTES_CASES, proved.SAME_BYTES_BETTER, proved.TIME_RATIO], ['3', '3', (1).toFixed(2)]);
});
test('N22\'s samebytes.json joins by id; a page that never reaches WebP\'s bytes counts in M, never in N', () => {
  const text = {changed: 0, stable: true, sameCapture: true};
  const file = (s2, cvvdp) => ({jxlBytes: 40, s2Jxl: 80 + s2, s2Webp: 80, cvvdpJxl: 9 + cvvdp, cvvdpWebp: 9, text, timeRatio: 1.2, sha256: 's'});
  const ids = kinded.pages.filter(r => r.quality === 0.92 && r.comparator !== 'none').map(r => r.id);
  const rows = [{id: ids[0], sameBytes: file(4, 0.4)}, {id: ids[1], sameBytes: file(6, 0.2)}, {id: ids[2], sameBytes: null, why: 'no quality in [0.05, 0.92] reaches WebP\'s bytes'}];
  const f = webpFigures(kinded, [], rows);
  assert.deepEqual([f.SAME_BYTES_CASES, f.SAME_BYTES_BETTER, f.SAME_BYTES_S2_GAIN, f.SAME_BYTES_CVVDP_GAIN, f.TIME_RATIO], ['3', '2', '5', '0.30', '1.20']);
  assert.equal(webpFigures(kinded, [], rows.slice(0, 2)).SAME_BYTES_CASES, undefined);
  assert.equal(webpFigures(kinded, [], [...rows.slice(0, 2), {id: ids[2], error: 'no job'}]).SAME_BYTES_CASES, undefined);
});
