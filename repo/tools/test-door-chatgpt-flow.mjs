// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {shims, workspace, attachPage, reattach, tick, TEXT} from './witnesses/door-custody.mjs';

let restore;
test.before(() => { restore = shims(); });
test.after(() => restore());

const rowsOf = async (w, fn) => { const before = w.counts.rows; const value = await fn(); return {value, rows: w.counts.rows - before}; };

test('ChatGPT: create, edit through the view, view closes, the agent reopens it, the edit lands', async () => {
  const w = await workspace({custody: true, text: TEXT});
  let page = await attachPage(w);
  assert.ok(page.door, 'the view in the chat holds the document: ' + page.refused);

  const first = await rowsOf(w, () => w.agent('edit', {document: w.document, revision: 0, changes: [{old: 'The opening line.', new: 'The opening line, edited in the chat.'}]}));
  assert.equal(first.value.outcome, 'applied', JSON.stringify(first.value).slice(0, 300));
  assert.equal(first.rows, 0, 'an edit through the view writes no row');
  assert.match(page.door.state.text, /edited in the chat/);

  page.socket.client.close(1006, 'gone'); await w.owner.webSocketClose(page.socket.server);
  const closedRead = await rowsOf(w, () => w.agent('read', {document: w.document}));
  assert.equal(closedRead.value.reason, 'page_closed', JSON.stringify(closedRead.value).slice(0, 300));
  assert.match(closedRead.value.hint, /open \{document\}/);
  assert.doesNotMatch(closedRead.value.hint, /latest text you have/, 'how Rapier works, never how to be an agent');
  assert.doesNotMatch(closedRead.value.hint, /ask the person/);
  assert.equal(closedRead.rows, 0);

  const reopened = await w.agent('open', {document: w.document});
  assert.ok(['resumed', 'ok'].includes(reopened.outcome), JSON.stringify(reopened).slice(0, 300));
  const resumed = await reattach(w, page);
  assert.equal(resumed?.resumed, true, JSON.stringify(resumed));
  const second = await rowsOf(w, () => w.agent('edit', {document: w.document, revision: page.door.state.revision, changes: [{old: 'A closing line.', new: 'A closing line, after reopening.'}]}));
  assert.equal(second.value.outcome, 'applied', JSON.stringify(second.value).slice(0, 300));
  assert.equal(second.rows, 0, 'the edit after reopening writes no row');
  assert.match(page.door.state.text, /edited in the chat/);
  assert.match(page.door.state.text, /after reopening/);

  await w.owner.webSocketMessage(page.socket.server, JSON.stringify({type: 'release', custody: page.door.custody()}));
  for (let index = 0; index < 20 && w.ctx.storage.kv.get('head').custody; index++) await tick();
  const back = await w.agent('open', {document: w.document});
  assert.ok(['resumed', 'ok'].includes(back.outcome), JSON.stringify(back).slice(0, 300));
  page = await attachPage(w);
  assert.ok(page.door, 'the reopened view holds the document: ' + page.refused);
  assert.match(page.door.state.text, /after reopening/, 'the reopened view has every word');
  const third = await rowsOf(w, () => w.agent('edit', {document: w.document, revision: page.door.state.revision, changes: [{old: '# Plan', new: '# Plan, kept'}]}));
  assert.equal(third.value.outcome, 'applied', JSON.stringify(third.value).slice(0, 300));
  assert.equal(third.rows, 0);
  assert.match(page.door.state.text, /^# Plan, kept/);
});

test('the Door asks the holding page for its words for one answer and keeps nothing', async () => {
  const {sourceHash} = await import('../mcp/custody-wire.mjs');
  const w = await workspace({custody: true, text: TEXT});
  const page = await attachPage(w);
  assert.ok(page.door);
  const handle = page.socket.client.onmessage;
  let forge = false;
  page.socket.client.onmessage = async message => {
    if (message.type !== 'source') return handle(message);
    const state = page.door.state;
    await w.owner.webSocketMessage(page.socket.server, JSON.stringify({type: 'source', turn: message.turn, text: state.text,
      revision: state.revision, filename: state.filename, docKind: state.docKind, hash: forge ? '0'.repeat(64) : sourceHash(state.text)}));
  };
  const before = w.counts.rows;
  const source = await w.owner.relay.source();
  assert.equal(source?.text, page.door.state.text);
  assert.equal(source.revision, page.door.state.revision);
  assert.equal(w.counts.rows - before, 0, 'the words are kept nowhere');
  forge = true;
  assert.equal(await w.owner.relay.source(), null, 'an answer that fails its digest is refused');
  page.socket.client.close(1006, 'gone'); await w.owner.webSocketClose(page.socket.server);
  assert.equal(await w.owner.relay.source(), null, 'no page, no words');
});

test('DOOR_PAGE_KEEPS: the page keeps the document on close and hands nothing back; off, nothing changes', async () => {
  const {custodySocket} = await import('../editor/live-custody.mjs');
  const {analyzeMarkdown, checkMarkdownReferences} = await import('../agent/markdown-server.mjs');
  const {analyzeDocument} = await import('../agent/structure.mjs');
  const RULES = {analyzeMarkdown, checkMarkdownReferences, analyzeDocument};
  for (const keeps of [false, true]) {
    const w = await workspace({custody: true, text: TEXT});
    if (keeps) w.env.DOOR_PAGE_KEEPS = '1';
    const page = await attachPage(w);
    const frame = page.socket.client.inbox.find(row => row.type === 'custody' && row.handover);
    assert.equal(frame.keep === true, keeps, 'the handover says whether the page keeps the document');
    const sent = [], listeners = {};
    class Real {
      constructor() { this.readyState = 1; Real.last = this; setImmediate(() => this.onopen?.()); }
      send(data) { sent.push(JSON.parse(data)); }
      close(code, reason) { this.readyState = 3; this.closed = {code, reason}; }
      deliver(value) { return this.onmessage?.({data: JSON.stringify(value)}); }
    }
    const events = {addEventListener: (type, fn) => { listeners[type] = fn; }, removeEventListener() {}, document: {visibilityState: 'visible'}};
    const Socket = custodySocket(Real, {key: 'k', rules: RULES, events, store: {read: async () => null, write: async () => {}, clear: async () => {}}});
    const socket = new Socket('wss://door.test/live', ['rapier-live-v1', 'k']);
    for (let index = 0; index < 20 && !sent.length; index++) await tick();
    await Real.last.deliver({type: 'custody', handover: frame.handover, ...(frame.keep ? {keep: true} : {})});
    for (let index = 0; index < 20 && socket.mode !== 'custody'; index++) await tick();
    assert.equal(socket.mode, 'custody');
    listeners.pagehide({type: 'pagehide', persisted: false});
    socket.close(1000, 'left');
    for (let index = 0; index < 20; index++) await tick();
    assert.equal(sent.some(row => row.type === 'release'), !keeps, keeps ? 'a keeping page hands nothing back' : 'today the page hands back');
  }
});
