// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {renderDocx, renderPage} from '../mcp/render-export.mjs';

const source = '# Alpha\n\nBeta **bold** and a list:\n\n- one\n- two\n';

test('hosted Word export renders a .docx with no editor', async () => {
  const docx = await renderDocx(source, {filename: 'alpha.md', docKind: 'markdown'});
  assert.equal(docx.filename, 'alpha.docx');
  assert.deepEqual([...docx.bytes.subarray(0, 2)], [0x50, 0x4b], 'a zip package');
});

test('hosted page export renders a standalone page with no editor', async () => {
  const page = await renderPage(source, {filename: 'alpha.md', docKind: 'markdown'});
  assert.equal(page.mimeType, 'text/html');
  assert.match(page.html, /<strong[^>]*>bold<\/strong>/);
});

test('hosted Word export of text with control characters is a package Word opens', async () => {
  const {openArchive} = await import('../images/archive.mjs');
  const {readDocx} = await import('../interchange/docx.mjs');
  const text = '# Head\u0007ing\n\nPara \u0007bell \u000cfeed \u000bvtab \u001b[0m end\n\n| a\u0007 | b |\n|---|---|\n| c\u000c | d |\n\n[li\u0007nk](https://example.com "ti\u000ctle")\n';
  const docx = await renderDocx(text, {filename: 'controls.md', docKind: 'markdown'});
  const archive = await openArchive(new Blob([docx.bytes]));
  try {
    for (const entry of archive.entries.filter(entry => /\.(xml|rels)$/.test(entry.name))) {
      const xml = new TextDecoder('utf-8', {fatal: true}).decode(await archive.read(entry.name));
      assert.doesNotMatch(xml, /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/, `${entry.name} holds a character XML forbids`);
    }
  } finally {archive.close();}
  const {WriterDOMParser} = await import('./witnesses/_writer-dom.mjs');
  const prior = globalThis.DOMParser;
  globalThis.DOMParser = WriterDOMParser;
  let read;
  try { read = await readDocx(new Blob([docx.bytes]), {name: 'controls.docx'}); }
  finally { globalThis.DOMParser = prior; }
  assert.ok(read.stats.paragraphs >= 3, 'Word paragraphs read back');
  assert.equal(read.stats.tables, 1, 'the table reads back');
});
