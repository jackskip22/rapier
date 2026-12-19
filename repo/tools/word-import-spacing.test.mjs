import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {finishDocxMarkdown, wordReview} from '../interchange/docx.mjs';
import {readDocumentSettings} from '../spec/document-settings.mjs';
import {layoutTargets} from '../layout/markdown.mjs';
import {markdownParser} from '../images/assets.mjs';
import {importOne} from './probes/docx-roundtrips-lib.mjs';
import {importMarkdown} from './probes/docx-roundtrip-dom.mjs';
import {buildDocx, run} from './witnesses/fixtures/make-docx.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const reviewFixtures = resolve(here, 'witnesses/fixtures/interchange/word-review');

async function importFixture(bytes) {
  const {result} = await importOne(bytes);
  const source = finishDocxMarkdown(importMarkdown(result.html) + '\n', result, {convertHtml: importMarkdown});
  return {result, source, body: wordReview(source).body};
}

function targetLayouts(markdown) {
  return layoutTargets(markdown, markdownParser()).filter(t => t.marker).map(t => ({kind: t.kind, marker: t.marker.text, layout: t.layout}));
}

test('style-inherited paragraph and heading spacing imports from word-styles.docx and libreoffice-styles.docx', async () => {
  for (const file of ['word-styles.docx', 'libreoffice-styles.docx']) {
    const {body} = await importFixture(readFileSync(resolve(reviewFixtures, file)));
    const settings = readDocumentSettings(body);
    assert.deepEqual(settings.spacing, {
      paragraph: {before: 0, after: 10, line: 1.15},
      h1: {before: 24, after: 0, line: 1.15},
      h2: {before: 10, after: 0, line: 1.15},
      h3: {before: 10, after: 0, line: 1.15},
    }, file);
    assert.equal(targetLayouts(body).length, 0, file);
  }
});

test('style-inherited and direct per-block exact spacing imports from word-lists.docx and libreoffice-lists.docx', async () => {
  const word = await importFixture(readFileSync(resolve(reviewFixtures, 'word-lists.docx')));
  const wordLayouts = targetLayouts(word.body).map(row => row.layout);
  assert.deepEqual(wordLayouts.map(l => ({before: l.before, after: l.after, line: l.line})), [
    {before: undefined, after: 7, line: '7.7pt'},
    {before: undefined, after: 7, line: '7.7pt'},
    {before: undefined, after: undefined, line: '7.7pt'},
    {before: undefined, after: 6.8, line: '7.45pt'},
    {before: undefined, after: 8, line: '7.45pt'},
  ]);

  const libre = await importFixture(readFileSync(resolve(reviewFixtures, 'libreoffice-lists.docx')));
  const libreLayouts = targetLayouts(libre.body).map(row => row.layout);
  assert.deepEqual(libreLayouts.map(l => ({before: l.before, after: l.after, line: l.line})), [
    {before: undefined, after: 7, line: '7.7pt'},
    {before: undefined, after: 7, line: '7.7pt'},
    {before: undefined, after: undefined, line: '7.7pt'},
    {before: undefined, after: 6.8, line: undefined},
    {before: undefined, after: 8, line: undefined},
  ]);
});

test('block spacing markers omit differences within twip rounding and emit exact, atLeast, and direct overrides', async () => {
  const styles =
    '<w:docDefaults><w:pPrDefault><w:pPr><w:spacing w:before="0" w:after="200" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Compact"><w:name w:val="Compact"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="80"/></w:pPr></w:style>';
  const body =
    '<w:p>' + run('Baseline paragraph.') + '</w:p>' +
    '<w:p><w:pPr><w:spacing w:after="201" w:line="277" w:lineRule="auto"/></w:pPr>' + run('Twip rounded paragraph.') + '</w:p>' +
    '<w:p><w:pPr><w:pStyle w:val="Compact"/></w:pPr>' + run('Inherited compact style.') + '</w:p>' +
    '<w:p><w:pPr><w:pStyle w:val="Compact"/><w:spacing w:before="360" w:line="280" w:lineRule="atLeast"/></w:pPr>' + run('Direct override on style.') + '</w:p>';
  const imported = await importFixture(buildDocx({styles, body}));
  assert.deepEqual(readDocumentSettings(imported.body).spacing, {paragraph: {before: 0, after: 10, line: 1.15}});
  assert.deepEqual(targetLayouts(imported.body).map(row => row.marker), [
    '<!--md-layout:v1 after=4pt-->',
    '<!--md-layout:v1 before=18pt after=4pt line=14pt+-->',
  ]);
  assert.ok(!imported.body.includes('Twip rounded paragraph. <!--md-layout:v1'));
});

test('untouched Rapier paragraphs keep their exact bytes after Word or LibreOffice save', async () => {
  for (const producer of ['word', 'libreoffice']) {
    const before = readFileSync(resolve(reviewFixtures, producer + '-exact-before.md'), 'utf8');
    const {body} = await importFixture(readFileSync(resolve(reviewFixtures, producer + '-exact-edited.docx')));
    for (const raw of [
      'Untouched __bold__ and \\*literal\\* words.\r\nA wrapped line with  two spaces.\r\n',
      'Untouched [link](https://example.test/a?b=1&c=2).\r\n',
    ]) {
      assert.ok(before.includes(raw));
      assert.ok(body.includes(raw));
    }
    assert.equal(targetLayouts(body).length, 0);
  }
});
