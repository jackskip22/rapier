import test from 'node:test';
import assert from 'node:assert/strict';
import {createKernel, createState, exportFilename} from '../agent/kernel.mjs';
import {MAX_FILENAME_CHARS} from '../agent/catalog.mjs';
import {stubRuntime, appsCall} from './witnesses/_hosted-lib.mjs';

function makeKernel(text, host = {}, filename = 'notes.md') {
  let id = 0;
  const state = createState({documentId: 'doc_text', filename, text});
  return createKernel({state, host, clock: () => 1700000000000, mintId: prefix => prefix + ++id});
}

const caller = (key = 'k1') => ({actor: 'agent', principal: 'tester', transport: 'mcp', invocationKey: key});

test('finding a letter that is part of a combining sequence or emoji finds no partial match', async () => {
  const sample = 'Cafe\u0301 o\u0308 कि 👩‍💻 👨‍👩‍👧‍👦 👋🏽 ❤️ 🇺🇸🇦🇺 strasse\u0301';
  const kernel = makeKernel(sample);
  let seq = 0;

  for (const query of ['e', '\u0301', 'E', 'o', '\u0308', 'O', 'क', '\u093F', '👩', '💻', '\u200D', '👋', '🏽', '\u2764', '🇺', '🇸', '🇸🇦', 'ß']) {
    const res = await kernel.invoke('document.find', {scope: 'source', query, case_sensitive: query === 'e' || query === 'o'}, caller('f' + ++seq));
    assert.equal(res.outcome, 'ok', query);
    assert.deepEqual(res.matches, [], `document.find must not partially match ${JSON.stringify(query)}`);
  }

  for (const query of ['e\u0301', 'Cafe\u0301', 'o\u0308', 'कि', '👩‍💻', '👨‍👩‍👧‍👦', '👋🏽', '❤️', '🇺🇸', '🇦🇺']) {
    const res = await kernel.invoke('document.find', {scope: 'source', query, case_sensitive: true}, caller('w' + ++seq));
    assert.equal(res.outcome, 'ok', query);
    assert.equal(res.matches.length, query === 'e\u0301' ? 2 : 1, `document.find must find whole ${JSON.stringify(query)}`);
    assert.equal(res.matches[0].matched, query);
  }

  const mixed = makeKernel('Cafe\u0301 has one plain e and 👩‍💻 naast 👩 alone and 🇺🇸🇦🇺 beside 🇺🇸');
  const plainE = await mixed.invoke('document.find', {scope: 'source', query: 'e', case_sensitive: true}, caller('m1'));
  assert.deepEqual(plainE.matches.map(m => m.start), [
    mixed.snapshot().text.indexOf('one') + 2,
    mixed.snapshot().text.indexOf('plain e') + 6,
    mixed.snapshot().text.indexOf('alone') + 4,
    mixed.snapshot().text.indexOf('beside') + 1,
    mixed.snapshot().text.indexOf('beside') + 5,
  ]);

  const env = stubRuntime();
  const opened = await appsCall(env, 'open', {text: sample + '\nPlain e line.\n', filename: 'find.md'});
  const onlyDoc = (await appsCall(env, 'open', {text: sample, filename: 'only.md'})).document;
  for (const query of ['e', 'o', '\u0301', '👩', '💻', '🇺', '🇸🇦', 'क']) {
    const targetDoc = query === 'e' ? onlyDoc : opened.document;
    const readRes = await appsCall(env, 'read', {document: targetDoc, query});
    assert.equal(readRes.outcome, 'ok');
    assert.equal(readRes.matches, 0, `MCP read query must not partially match ${JSON.stringify(query)}`);
  }
  const eRead = await appsCall(env, 'read', {document: opened.document, query: 'e'});
  assert.equal(eRead.matches, 2);
  assert.equal(eRead.text, '2: Plain e line.\n2: Plain e line.');
});

test('export names and excerpts cut at a grapheme boundary for text with emoji, flags and accents', async () => {
  const pdfBudget = MAX_FILENAME_CHARS - '.pdf'.length;
  const htmlBudget = MAX_FILENAME_CHARS - '.rapier.html'.length;

  assert.equal(exportFilename('a'.repeat(pdfBudget - 1) + 'e\u0301.md', 'pdf'), 'a'.repeat(pdfBudget - 1) + '.pdf');
  assert.equal(exportFilename('a'.repeat(pdfBudget - 2) + 'e\u0302\u0323.md', 'pdf'), 'a'.repeat(pdfBudget - 2) + '.pdf');
  assert.equal(exportFilename('a'.repeat(pdfBudget - 1) + '🇺🇸.md', 'pdf'), 'a'.repeat(pdfBudget - 1) + '.pdf');
  assert.equal(exportFilename('a'.repeat(pdfBudget - 2) + '👩‍💻.md', 'pdf'), 'a'.repeat(pdfBudget - 2) + '.pdf');
  assert.equal(exportFilename('a'.repeat(pdfBudget - 1) + '👋🏽.md', 'pdf'), 'a'.repeat(pdfBudget - 1) + '.pdf');
  assert.equal(exportFilename('a'.repeat(pdfBudget - 2) + 'e\u0301.md', 'pdf'), 'a'.repeat(pdfBudget - 2) + 'e\u0301.pdf');
  assert.equal(exportFilename('a'.repeat(htmlBudget - 1) + '🇺🇸.md', 'html'), 'a'.repeat(htmlBudget - 1) + '.rapier.html');

  const env = stubRuntime();
  const longFlagName = 'a'.repeat(htmlBudget - 1) + '🇺🇸.md';
  const openedExport = await appsCall(env, 'open', {text: '# Export\n', filename: longFlagName});
  const exported = await appsCall(env, 'export', {document: openedExport.document, format: 'html'});
  assert.equal(exported.outcome, 'ok');
  assert.equal(exported.filename, 'a'.repeat(htmlBudget - 1) + '.rapier.html');

  for (const cluster of ['e\u0301', '🇺🇸', '👩‍💻', '👋🏽']) {
    const leftPad = 'L'.repeat(64 - 1);
    const rightPad = 'R'.repeat(96 - 1);
    const doc = 'prefix ' + cluster + leftPad + 'TARGET' + rightPad + cluster + ' suffix';
    const kernel = makeKernel(doc);
    const found = await kernel.invoke('document.find', {scope: 'source', query: 'TARGET'}, caller('s_' + cluster));
    assert.equal(found.matches.length, 1);
    const snippet = found.matches[0].snippet;
    assert.equal(snippet.startsWith('\u0301') || snippet.startsWith('🇸') || snippet.startsWith('\u200D') || snippet.startsWith('🏽'), false, `snippet start clean for ${cluster}: ${JSON.stringify(snippet)}`);
    assert.equal(snippet.endsWith('e') || snippet.endsWith('🇺') || snippet.endsWith('👩') || snippet.endsWith('\u200D') || snippet.endsWith('👋'), false, `snippet end clean for ${cluster}: ${JSON.stringify(snippet)}`);

    const clipTail = 'M'.repeat(100) + 'N'.repeat(91) + cluster + 'Z'.repeat(20);
    const k2 = makeKernel(clipTail);
    const f2 = await k2.invoke('document.find', {scope: 'source', query: 'M'.repeat(100)}, caller('c_' + cluster));
    const clippedSnippet = f2.matches[0].snippet;
    assert.equal(clippedSnippet, 'M'.repeat(100) + 'N'.repeat(91), `192-unit clip cuts before ${cluster}`);

    const lineDoc = 'head ' + cluster + 'A'.repeat(119) + 'NEEDLE' + 'B'.repeat(119) + cluster + ' tail';
    const o2 = await appsCall(env, 'open', {text: lineDoc, filename: 'excerpt.md'});
    const r2 = await appsCall(env, 'read', {document: o2.document, query: 'NEEDLE'});
    assert.equal(r2.matches, 1);
    const body = r2.text.replace(/^1: /, '').replace(/^…/, '').replace(/…$/, '');
    assert.equal(body.startsWith('\u0301') || body.startsWith('🇸') || body.startsWith('\u200D') || body.startsWith('🏽'), false, `read excerpt start clean for ${cluster}: ${JSON.stringify(body)}`);
    assert.equal(body.endsWith('e') || body.endsWith('🇺') || body.endsWith('👩') || body.endsWith('\u200D') || body.endsWith('👋'), false, `read excerpt end clean for ${cluster}: ${JSON.stringify(body)}`);
  }

  const titleKernel = makeKernel('# Doc\n', {
    notesFind: async () => [{file: 'n.md', note_ref: 'note_1', title: 'T'.repeat(191) + 'e\u0301'}],
  });
  const listed = await titleKernel.invoke('notes.find', {}, caller('nt1'));
  assert.equal(listed.notes[0].title, 'T'.repeat(191));
});

test('files named 1, 2, 10 and 20 list in that order', async () => {
  const kernelPlain = makeKernel('# Notes\n', {
    notesFind: async () => [
      {file: '20', note_ref: 'n20'},
      {file: '10', note_ref: 'n10'},
      {file: '2', note_ref: 'n2'},
      {file: '1', note_ref: 'n1'},
    ],
  });
  const plainList = await kernelPlain.invoke('notes.find', {}, caller('l1'));
  assert.equal(plainList.outcome, 'ok');
  assert.deepEqual(plainList.notes.map(n => n.file), ['1', '2', '10', '20']);

  const kernelNamed = makeKernel('# Notes\n', {
    notesFind: async () => [
      {file: 'Note 20.md', note_ref: 'n20'},
      {file: 'Note 10.md', note_ref: 'n10'},
      {file: 'Note 2.md', note_ref: 'n2'},
      {file: 'Note 1.md', note_ref: 'n1'},
      {file: 'Skill 10.md', note_ref: 's10', skill: true},
      {file: 'Skill 2.md', note_ref: 's2', skill: true},
    ],
  });
  const readSearch = await kernelNamed.invoke('read', {search: ''}, caller('l2'));
  assert.equal(readSearch.outcome, 'ok');
  assert.deepEqual(readSearch.notes.map(n => n.file), [
    'Skill 2.md',
    'Skill 10.md',
    'Note 1.md',
    'Note 2.md',
    'Note 10.md',
    'Note 20.md',
  ]);
});
