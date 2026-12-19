import test from 'node:test';
import assert from 'node:assert/strict';
import {stubRuntime, appsRpc, toolValue} from './witnesses/_hosted-lib.mjs';

const FIRST_READ_BYTE_BOUND = 12288;

function buildLongDocument() {
  const specs = [
    {level: 1, title: 'System Architecture'},
    {level: 2, title: 'Chapter 1: Intake'},
    {level: 3, title: 'Topic 1.1: Admission'},
    {level: 3, title: 'Topic 1.2: Capability Checks'},
    {level: 2, title: 'Chapter 2: Storage'},
    {level: 3, title: 'Topic 2.1: Memory Lifecycle'},
    {level: 3, title: 'Topic 2.2: Checkpoints'},
    {level: 2, title: 'Chapter 3: Surface'},
    {level: 3, title: 'Topic 3.1: Headings'},
    {level: 3, title: 'Topic 3.2: Line Indexing'},
    {level: 2, title: 'Chapter 4: Editing'},
    {level: 3, title: 'Topic 4.1: Atomic Changes'},
    {level: 3, title: 'Topic 4.2: Selective Undo'},
    {level: 2, title: 'Chapter 5: Drawing'},
    {level: 3, title: 'Topic 5.1: Vector Figures'},
    {level: 3, title: 'Topic 5.2: Watercolor Replay'},
    {level: 2, title: 'Chapter 6: Collaboration'},
    {level: 3, title: 'Topic 6.1: Live Presence'},
    {level: 3, title: 'Topic 6.2: Document Will'},
    {level: 2, title: 'Chapter 7: Export'},
    {level: 3, title: 'Topic 7.1: Portable HTML'},
    {level: 3, title: 'Topic 7.2: Print Layout'},
    {level: 2, title: 'Chapter 8: Operations'},
    {level: 3, title: 'Topic 8.1: Traffic Bounds'},
    {level: 3, title: 'Topic 8.2: Verification'},
  ];
  const parts = [];
  for (let i = 0; i < specs.length; i++) {
    const {level, title} = specs[i];
    const headingLine = '#'.repeat(level) + ' ' + title + '\n\n';
    const rows = [];
    for (let p = 0; p < 80; p++) {
      rows.push(`Section ${i} paragraph ${p}: steady prose describing ${title} with exact line landmarks.\n`);
    }
    parts.push(headingLine + rows.join('') + '\n');
  }
  let doc = parts.join('');
  assert.ok(doc.length < 200000);
  const fillerLine = 'Closing verification prose line keeping steady width across the final section.\n';
  while (doc.length + fillerLine.length < 200000) doc += fillerLine;
  const remaining = 200000 - doc.length;
  if (remaining > 1) doc += 'x'.repeat(remaining - 1) + '\n';
  else if (remaining === 1) doc += '\n';
  assert.equal(doc.length, 200000);
  assert.equal(Buffer.byteLength(doc, 'utf8'), 200000);

  const rawLines = doc.split('\n');
  const headingAt = [];
  let offset = 0;
  for (let lineIndex = 0; lineIndex < rawLines.length; lineIndex++) {
    const lineText = rawLines[lineIndex];
    const match = /^(#{1,6}) (.+)$/.exec(lineText);
    if (match) {
      headingAt.push({level: match[1].length, text: match[2], line: lineIndex + 1, start: offset});
    }
    offset += lineText.length + 1;
  }
  const sections = headingAt.map((row, idx) => {
    let endOffset = doc.length;
    let endLine = rawLines.length - 1;
    for (let j = idx + 1; j < headingAt.length; j++) {
      if (headingAt[j].level <= row.level) {
        endOffset = headingAt[j].start;
        endLine = headingAt[j].line - 1;
        break;
      }
    }
    return {
      text: row.text,
      level: row.level,
      lines: [row.line, endLine],
      slice: doc.slice(row.start, endOffset),
    };
  });
  return {doc, sections, totalLines: rawLines.length - 1};
}

const FIXTURE = buildLongDocument();

test('plain read on a 200000-character Markdown document answers within the byte bound with section structure and cursor', async () => {
  const env = stubRuntime();
  const opened = await appsRpc(env, 'tools/call', {
    name: 'open',
    arguments: {text: FIXTURE.doc, filename: 'architecture.md'},
  });
  const document = toolValue(opened.result).document;
  assert.equal(typeof document, 'string');

  const reply = await appsRpc(env, 'tools/call', {
    name: 'read',
    arguments: {document},
  });
  const contentText = reply.result.content[0].text;
  const contentBytes = Buffer.byteLength(contentText, 'utf8');
  const rpcBytes = Buffer.byteLength(JSON.stringify(reply), 'utf8');
  assert.ok(contentBytes <= FIRST_READ_BYTE_BOUND, `expected content bytes <= ${FIRST_READ_BYTE_BOUND}, got ${contentBytes}`);
  assert.ok(rpcBytes <= FIRST_READ_BYTE_BOUND, `expected rpc bytes <= ${FIRST_READ_BYTE_BOUND}, got ${rpcBytes}`);

  const read = toolValue(reply.result);
  assert.equal(read.outcome, 'ok');
  assert.equal(read.complete, false);
  assert.equal(typeof read.next_cursor, 'string');
  assert.ok(read.next_cursor.length > 0);
  assert.ok(read.structure && typeof read.structure === 'object');
  assert.equal(read.structure.lines, FIXTURE.totalLines);
  assert.equal(read.structure.complete, true);
  assert.equal(read.structure.total, FIXTURE.sections.length);
  assert.deepEqual(
    read.structure.sections,
    FIXTURE.sections.map(({text, level, lines}) => ({text, level, lines})),
  );
  assert.equal(typeof read.text, 'string');
  assert.ok(read.text.length > 0);
  assert.ok(FIXTURE.doc.startsWith(read.text));
});

test('read with heading, lines, or cursor on the 200000-character document answers that part text as today', async () => {
  const env = stubRuntime();
  const opened = await appsRpc(env, 'tools/call', {
    name: 'open',
    arguments: {text: FIXTURE.doc, filename: 'architecture.md'},
  });
  const document = toolValue(opened.result).document;

  const firstReply = await appsRpc(env, 'tools/call', {
    name: 'read',
    arguments: {document},
  });
  const first = toolValue(firstReply.result);
  assert.equal(first.outcome, 'ok');
  assert.equal(first.complete, false);
  assert.equal(typeof first.next_cursor, 'string');

  const target = FIXTURE.sections[18];
  const byHeading = toolValue((await appsRpc(env, 'tools/call', {
    name: 'read',
    arguments: {document, heading: target.text},
  })).result);
  assert.equal(byHeading.outcome, 'ok');
  assert.equal(byHeading.complete, true);
  assert.equal(byHeading.text, target.slice);

  const byLines = toolValue((await appsRpc(env, 'tools/call', {
    name: 'read',
    arguments: {document, lines: target.lines},
  })).result);
  assert.equal(byLines.outcome, 'ok');
  assert.equal(byLines.complete, true);
  assert.equal(byLines.text, target.slice);

  let cursor = first.next_cursor;
  let rebuilt = first.text;
  let pages = 1;
  while (cursor) {
    const page = toolValue((await appsRpc(env, 'tools/call', {
      name: 'read',
      arguments: pages === 1 ? {document, cursor} : {cursor},
    })).result);
    assert.equal(page.outcome, 'ok');
    assert.ok(page.text.length > 0);
    rebuilt += page.text;
    cursor = page.next_cursor;
    pages++;
    assert.ok(pages < 40);
  }
  assert.equal(rebuilt, FIXTURE.doc);
});

test('a short document under the bound still answers its whole text in one read', async () => {
  const env = stubRuntime();
  for (const bodyParagraphs of [4, 60]) {
    const shortDoc = '# Overview\n\n## Details\n\n' + Array.from(
      {length: bodyParagraphs},
      (_, i) => `Short paragraph ${i} keeping whole-document reads intact under the byte bound.\n`,
    ).join('') + '\n## Closing\n\nDone.\n';
    assert.ok(Buffer.byteLength(shortDoc, 'utf8') < FIRST_READ_BYTE_BOUND - 1024);

    const opened = await appsRpc(env, 'tools/call', {
      name: 'open',
      arguments: {text: shortDoc, filename: 'short.md'},
    });
    const document = toolValue(opened.result).document;
    const reply = await appsRpc(env, 'tools/call', {
      name: 'read',
      arguments: {document},
    });
    const read = toolValue(reply.result);
    assert.equal(read.outcome, 'ok');
    assert.equal(read.complete, true);
    assert.equal(read.next_cursor, undefined);
    assert.equal(read.structure, undefined);
    assert.equal(read.text, shortDoc);
  }
});

test('a 200000-character document with hundreds of long headings still stays within the byte bound', async () => {
  let manyDoc = '';
  let count = 0;
  while (manyDoc.length < 199500) {
    count++;
    manyDoc += `## Section ${count}: Detailed Subsystem Specification For Module ${count} With Extended Context\n\n` +
      `Body prose for module ${count} explaining boundaries and invariants across this section.\n\n`;
  }
  if (manyDoc.length < 200000) manyDoc += 'z'.repeat(200000 - manyDoc.length - 1) + '\n';
  else manyDoc = manyDoc.slice(0, 199999) + '\n';
  assert.equal(manyDoc.length, 200000);

  const env = stubRuntime();
  const opened = await appsRpc(env, 'tools/call', {
    name: 'open',
    arguments: {text: manyDoc, filename: 'many-headings.md'},
  });
  const document = toolValue(opened.result).document;
  const reply = await appsRpc(env, 'tools/call', {
    name: 'read',
    arguments: {document},
  });
  assert.ok(Buffer.byteLength(reply.result.content[0].text, 'utf8') <= FIRST_READ_BYTE_BOUND);
  assert.ok(Buffer.byteLength(JSON.stringify(reply), 'utf8') <= FIRST_READ_BYTE_BOUND);

  const read = toolValue(reply.result);
  assert.equal(read.outcome, 'ok');
  assert.equal(read.complete, false);
  assert.ok(read.structure.total > 200);
  assert.ok(read.structure.sections.length > 0);
  assert.equal(read.structure.complete, read.structure.sections.length === read.structure.total);
  if (!read.structure.complete) {
    assert.equal(read.structure.omitted, read.structure.total - read.structure.sections.length);
  }
  assert.ok(read.text.length > 0);
  assert.ok(manyDoc.startsWith(read.text));
});
