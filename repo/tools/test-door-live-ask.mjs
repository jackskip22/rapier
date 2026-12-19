import test from 'node:test';
import assert from 'node:assert/strict';
import {LIVE_PROTOCOL} from '../mcp/live-session.mjs';
import {metered, pairedPage} from './witnesses/door-requests.mjs';

class Socket {
  constructor() { this.readyState = 0; this.messages = []; this.saved = null; }
  serializeAttachment(value) { this.saved = structuredClone(value); }
  deserializeAttachment() { return structuredClone(this.saved); }
  send(value) { if (this.readyState !== 1) throw new Error('closed'); this.peer.messages.push(JSON.parse(value)); }
  close(code, reason) { this.readyState = this.peer.readyState = 3; this.closed = {code, reason}; }
}

test('an Ask from a page joined from the link reaches the in-chat view, waiting until one joins, and the page hears it posted', async () => {
  const NativeResponse = globalThis.Response;
  globalThis.Response = class extends NativeResponse {
    constructor(body, init = {}) {
      super(body, init.status === 101 ? {...init, status: 200} : init);
      if (init.status === 101) { this.webSocket = init.webSocket; Object.defineProperty(this, 'status', {value: 101}); }
    }
  };
  globalThis.WebSocketPair = class { constructor() { const client = new Socket(), server = new Socket(); client.peer = server; server.peer = client; return {0: client, 1: server}; } };
  try {
    const {env, fetchDoor} = metered();
    const page = await pairedPage(fetchDoor, env, 'Start.\n');
    const tell = (peer, value) => page.owner.webSocketMessage(peer.server, JSON.stringify(value));
    const heard = (peer, type) => peer.client.messages.filter(message => message.type === type);
    await tell(page.peer, {type: 'hello', name: 'Ada'});
    const id = crypto.randomUUID();
    await tell(page.peer, {type: 'ask', id, text: 'Make the second line shorter.', selection: null});
    assert.deepEqual(heard(page.peer, 'ask').at(-1), {type: 'ask', id, state: 'waiting'}, 'with no view the Ask waits');

    const live = (await page.call('document.sync', {document: page.id, editorKey: page.editorKey})).body.result._meta.rapier.live;
    const upgraded = await fetchDoor(new Request(live.url.replace(/^ws/, 'http'), {headers: {Upgrade: 'websocket', 'Sec-WebSocket-Protocol': LIVE_PROTOCOL + ', ' + live.key}}), 'page');
    assert.equal(upgraded.status, 101);
    const view = {client: upgraded.webSocket, server: upgraded.webSocket.peer};
    await tell(view, {type: 'hello', name: 'View', view: true});
    const asked = heard(view, 'asked');
    assert.equal(asked.length, 1, 'the view receives the held Ask when it joins');
    assert.equal(asked[0].id, id);
    assert.equal(asked[0].text, 'Make the second line shorter.');
    assert.deepEqual(heard(page.peer, 'ask').at(-1), {type: 'ask', id, state: 'sent'});

    await tell(view, {type: 'ask', id, state: 'posted'});
    assert.deepEqual(heard(page.peer, 'ask').at(-1), {type: 'ask', id, state: 'posted'}, 'the page hears its Ask reached the agent');

    const next = crypto.randomUUID();
    await tell(page.peer, {type: 'ask', id: next, text: 'And the title.', selection: {start: 0, end: 5}});
    assert.equal(heard(view, 'asked').at(-1).id, next, 'with a view joined the Ask goes at once');
    assert.equal(heard(page.peer, 'asked').length, 0, 'a page joined from the link is never handed an Ask');
  } finally { globalThis.Response = NativeResponse; delete globalThis.WebSocketPair; }
});
