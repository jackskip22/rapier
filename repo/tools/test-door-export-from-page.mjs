// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {shims, workspace, attachPage, TEXT} from './witnesses/door-custody.mjs';
import {configureHostedExportRenderer} from '../mcp/render-export.mjs';
import {sourceHash} from '../mcp/custody-wire.mjs';
import {openArchive} from '../images/archive.mjs';
import {handleMcp} from '../mcp/worker.mjs';

let restore;
test.before(() => { restore = shims(); configureHostedExportRenderer(); });
test.after(() => restore());

function answersSource(w, page) {
  const handle = page.socket.client.onmessage;
  page.socket.client.onmessage = async message => {
    if (message.type !== 'source') return handle(message);
    const state = page.door.state;
    await w.owner.webSocketMessage(page.socket.server, JSON.stringify({type: 'source', turn: message.turn, text: state.text,
      revision: state.revision, filename: state.filename, docKind: state.docKind, hash: sourceHash(state.text)}));
  };
}

test('ChatGPT: an export of the page\'s document is made from its words, the page keeps it, and the Word file opens', async () => {
  const w = await workspace({custody: true, text: TEXT});
  const page = await attachPage(w);
  assert.ok(page.door, page.refused);
  answersSource(w, page);
  const edited = await w.agent('edit', {document: w.document, revision: 0, changes: [{old: 'The opening line.', new: 'The opening line, only on the page.'}]});
  assert.equal(edited.outcome, 'applied');
  const kv = w.ctx.storage.kv, put = kv.put.bind(kv), written = [];
  kv.put = (key, value) => { written.push(String(key)); return put(key, value); };
  const markdown = await w.agent('export', {document: w.document, format: 'markdown'});
  assert.equal(markdown.outcome, 'ok', JSON.stringify(markdown).slice(0, 300));
  assert.equal(markdown.source, 'page');
  assert.ok(w.ctx.storage.kv.get('head').custody, 'the page still holds the document');
  const docx = await w.agent('export', {document: w.document, format: 'docx'});
  assert.equal(docx.outcome, 'ok', JSON.stringify(docx).slice(0, 300));
  assert.ok(w.ctx.storage.kv.get('head').custody, 'the page still holds the document after a Word export');
  assert.equal(w.stored().text.includes('only on the page'), false, 'the Door keeps no copy of the page\'s words');
  assert.deepEqual(written.filter(key => key !== 'head' && !/^export:[^:]+:\d+$/.test(key)), [], 'no document row');
  const bytes = await (await handleMcp(new Request(docx.downloadUrl), w.env)).arrayBuffer();
  const archive = await openArchive(new Blob([bytes]));
  try {
    await archive.verify();
    const xml = new TextDecoder().decode(await archive.read('word/document.xml'));
    assert.match(xml, /only on the page/, 'the Word file has the page\'s words');
  } finally {archive.close();}
});

test('an export with no page holding the document tells the agent to open it, and an old revision is named', async () => {
  const w = await workspace({custody: true, text: TEXT});
  const page = await attachPage(w);
  answersSource(w, page);
  const stale = await w.agent('export', {document: w.document, format: 'docx', revision: 99});
  assert.equal(stale.reason, 'revision_changed');
  page.socket.client.close(1006, 'gone'); await w.owner.webSocketClose(page.socket.server);
  const closed = await w.agent('export', {document: w.document, format: 'docx'});
  assert.equal(closed.reason, 'page_closed', JSON.stringify(closed).slice(0, 300));
  assert.match(closed.hint, /open \{document\}/);
});

test('an exported file is deleted when its link expires', async () => {
  const w = await workspace({custody: true, text: TEXT});
  const page = await attachPage(w);
  answersSource(w, page);
  const docx = await w.agent('export', {document: w.document, format: 'docx'});
  assert.equal(docx.outcome, 'ok');
  const kv = w.ctx.storage.kv, chunks = () => [...kv.list({prefix: 'export:'})].length;
  assert.ok(chunks() > 0);
  const expiresAt = Date.parse(docx.exportExpiresAt);
  assert.ok(Math.abs(expiresAt - Date.now() - 24 * 3600 * 1000) < 60000, 'the link lives a day');
  assert.ok(await w.ctx.storage.getAlarm() <= expiresAt, 'an alarm is set for the expiry');
  const realNow = Date.now;
  Date.now = () => expiresAt + 1;
  try { await w.owner.alarm(); } finally { Date.now = realNow; }
  assert.equal(chunks(), 0, 'the file\'s bytes are deleted');
  assert.deepEqual(kv.get('head').exports, []);
  assert.equal((await handleMcp(new Request(docx.downloadUrl), w.env)).status, 404);
});

test('a page whose words do not come hands the document back for the export, as before', async () => {
  const w = await workspace({custody: true, text: TEXT});
  const page = await attachPage(w, {behavior: {sourceFails: true}});
  const started = Date.now();
  const exported = await w.agent('export', {document: w.document, format: 'markdown'});
  assert.equal(exported.outcome, 'ok', JSON.stringify(exported).slice(0, 300));
  assert.equal(w.ctx.storage.kv.get('head').custody, undefined, 'the page handed the document back');
  assert.ok(Date.now() - started < 5000, 'no wait for a turn that will not come');
  assert.equal(page.recalled, true);
});
