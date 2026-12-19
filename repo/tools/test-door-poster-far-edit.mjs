import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {retiredPosterSplices} from '../spec/html-blocks.mjs';

const gifOf = bytes => 'data:image/gif;base64,' + Buffer.alloc(bytes, 7).toString('base64');
const stillOf = gif => 'rapier-poster-v1-' + createHash('sha256').update('rapier-object-poster-v1\nlight\n' + gif).digest('hex');
const apply = (text, splice) => text.slice(0, splice.pos) + splice.inserted + text.slice(splice.pos + splice.removed.length);

function documentWith(gif, {paragraphs = 1000, fence = '```'} = {}) {
  const objects = Array.from({length: 20}, (_, n) => fence + 'html {#h' + n + '}\n<p>x' + n + '</p><img src="' + gif + '">\n' + fence + '\n\n![g' + n + '](' + gif + ')\n\n').join('');
  const body = Array.from({length: paragraphs}, (_, n) => 'Paragraph ' + n + ' text here.').join('\n\n');
  return '# D\n\n' + objects + body + '\n\n[' + stillOf(gif) + ']: data:image/png;base64,iVBORw0KGgo=\n';
}

test('a one-word edit at the end of a 16 MB document with pictures costs a few milliseconds', () => {
  const gif = gifOf(300000), before = documentWith(gif);
  const at = before.lastIndexOf('Paragraph 998'), splice = {pos: at, removed: 'Paragraph', inserted: 'Para'}, after = apply(before, splice);
  retiredPosterSplices(before, after, [splice]);
  const started = performance.now();
  for (let n = 0; n < 5; n++) assert.deepEqual(retiredPosterSplices(before, after, [splice]), []);
  const each = (performance.now() - started) / 5;
  assert.ok(each < 20, 'a far edit took ' + each.toFixed(1) + ' ms');
});

test('the edit-backward proof answers what the full scan answers, near and inside every kind of object', () => {
  const gif = gifOf(600);
  for (const fence of ['```', '````', '~~~']) {
    const before = documentWith(gif, {paragraphs: 30, fence});
    const spots = [];
    for (const needle of ['<p>x3</p>', 'x7', gif.slice(40, 60), '![g5]', 'Paragraph 2 ', 'Paragraph 29', '# D', fence + '\n\n![g0]', 'html {#h9}'])
      for (let at = before.indexOf(needle); at >= 0 && spots.length < 400; at = before.indexOf(needle, at + 1)) spots.push([at, needle.length]);
    for (const [at, length] of spots) for (const inserted of ['', 'y', '\n\n']) {
      const splice = {pos: at, removed: before.slice(at, at + length), inserted}, after = apply(before, splice);
      const fast = retiredPosterSplices(before, after, [splice]);
      const full = retiredPosterSplices(before, after, [splice], [], {full: true});
      assert.deepEqual(fast, full, fence + ' at ' + at + ' ' + JSON.stringify(splice.removed.slice(0, 30)) + ' -> ' + JSON.stringify(inserted));
    }
    const html = before.indexOf(fence + 'html {#h0}'), end = before.indexOf(fence + '\n\n', html + 10) + fence.length + 1;
    const gone = {pos: html, removed: before.slice(html, end), inserted: ''};
    assert.deepEqual(retiredPosterSplices(before, apply(before, gone), [gone]), retiredPosterSplices(before, apply(before, gone), [gone], [], {full: true}));
  }
});
