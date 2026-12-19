import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {finishDocxMarkdown, wordReview, decideWordChange, docxPortableHtml} from '../interchange/docx.mjs';
import {importOne} from './probes/docx-roundtrips-lib.mjs';
import {importMarkdown} from './probes/docx-roundtrip-dom.mjs';
import {buildDocx, run} from './witnesses/fixtures/make-docx.mjs';

const openReviewed = async bytes => {
  const {result} = await importOne(bytes);
  const source = finishDocxMarkdown(importMarkdown(result.html) + '\n', result, {convertHtml: importMarkdown});
  return {result, source, review: wordReview(source)};
};

test('word-insertion.docx opens and keeps accepted and rejected text at revision boundaries', async () => {
  const bytes = readFileSync(new URL('./witnesses/fixtures/interchange/word-review/word-insertion.docx', import.meta.url));
  const {result, source, review} = await openReviewed(bytes);
  assert.ok(result.review);
  assert.equal(review.changes.length, 1);
  const [change] = review.changes;
  assert.equal(change.author, 'eng-dept');
  assert.equal(change.date, '2014-06-25T10:40:00Z');
  assert.equal(change.before, '');
  assert.equal(change.conflict, false);
  assert.equal(review.body.slice(change.from, change.to), 'two exciting ');
  assert.ok(review.body.includes('This is a text with two exciting insertions.'));
  assert.ok(review.base.includes('This is a text with insertions.'));
  assert.equal(wordReview(decideWordChange(source, change.id, true)).body, review.body);
  assert.equal(wordReview(decideWordChange(source, change.id, false)).body, review.base);
});

test('built docx with tracked insertion, bookmark, deletion and paragraph mark preserves revision boundaries', async () => {
  const body =
    '<w:p>' +
      run('Keep ') +
      '<w:ins w:id="1" w:author="Alice" w:date="2026-10-15T09:00:00Z">' + run('added ') + '</w:ins>' +
      '<w:bookmarkStart w:id="2" w:name="_GoBack"/><w:bookmarkEnd w:id="2"/>' +
      '<w:del w:id="3" w:author="Bob" w:date="2026-10-15T09:05:00Z"><w:r><w:delText>removed </w:delText></w:r></w:del>' +
      run('words.') +
    '</w:p>' +
    '<w:p><w:pPr><w:rPr><w:ins w:id="4" w:author="Alice" w:date="2026-10-15T09:10:00Z"/></w:rPr></w:pPr>' + run('First line.') + '</w:p>' +
    '<w:p>' + run('Second line.') + '</w:p>';
  const {result, source, review} = await openReviewed(buildDocx({body}));
  assert.equal(docxPortableHtml(result.html), '<p>Keep added words.</p><p>First line.</p><p>Second line.</p>');
  assert.equal(review.changes.length, 3);
  assert.deepEqual(
    review.changes.map(c => ({author: c.author, before: c.before, after: review.body.slice(c.from, c.to), conflict: c.conflict})),
    [
      {author: 'Alice', before: '', after: 'added ', conflict: false},
      {author: 'Bob', before: 'removed ', after: '', conflict: false},
      {author: 'Alice', before: '', after: '\n\n', conflict: false},
    ]
  );
  assert.ok(review.body.includes('Keep added words.\n\nFirst line.\n\nSecond line.'));
  assert.ok(review.base.includes('Keep removed words.\n\nFirst line.Second line.'));
  let accepted = source;
  for (const c of wordReview(accepted).changes.slice().reverse()) accepted = decideWordChange(accepted, c.id, true);
  assert.equal(wordReview(accepted).body, review.body);
  let rejected = source;
  for (const c of wordReview(rejected).changes.slice().reverse()) rejected = decideWordChange(rejected, c.id, false);
  assert.equal(wordReview(rejected).body, review.base);
});
