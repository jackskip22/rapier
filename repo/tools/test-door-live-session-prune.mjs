// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {handleMcp} from '../mcp/worker.mjs';
import {LIVE_PROTOCOL, LIVE_SESSION_PRUNE} from '../mcp/live-session.mjs';
import {canonicalLiveAct} from '../kernel/live-act.mjs';
import {authoredBasis} from '../kit/ledger/transport.mjs';
import {stubRuntime, appsRpc} from './witnesses/_hosted-lib.mjs';

const copy = value => structuredClone(value);
class ServerSocket {
  constructor() { this.readyState = 0; this.messages = []; this.saved = null; }
  serializeAttachment(value) { this.saved = copy(value); }
  deserializeAttachment() { return copy(this.saved); }
  send(raw) { if (this.readyState === 1) this.peer.messages.push(JSON.parse(raw)); }
  close() { this.readyState = this.peer.readyState = 3; }
}
const native = {Response: globalThis.Response, WebSocketPair: globalThis.WebSocketPair, now: Date.now};
test.before(() => {
  globalThis.Response = class extends native.Response {
    constructor(body, init = {}) {
      super(body, init.status === 101 ? {...init, status: 200} : init);
      if (init.status === 101) { this.webSocket = init.webSocket; Object.defineProperty(this, 'status', {value: 101}); }
    }
  };
  globalThis.WebSocketPair = class {
    constructor() { const client = new ServerSocket(), server = new ServerSocket(); client.peer = server; server.peer = client; return {0: client, 1: server}; }
  };
});
test.after(() => { globalThis.Response = native.Response; globalThis.WebSocketPair = native.WebSocketPair; Date.now = native.now; });

async function churn(retire) {
  let skew = 0;
  Date.now = () => native.now() + skew;
  const env = stubRuntime({FIXTURE_KIND: 'anonymous', ...(retire ? {LIVE_RETIRE_SESSIONS: 'on'} : {})});
  const opened = (await appsRpc(env, 'tools/call', {name: 'open', arguments: {filename: 'prune.md', text: 'Prune\n'}})).result;
  const live = opened._meta.rapier.live, owner = [...env.__instances.values()][0], ctx = owner.ctx, sockets = [];
  ctx.getWebSockets = () => sockets.filter(socket => socket.readyState === 1);
  ctx.acceptWebSocket = socket => { socket.readyState = socket.peer.readyState = 1; sockets.push(socket); };
  const state = () => owner.readState(ctx.storage.kv.get('head'));
  const join = async hello => {
    const response = await handleMcp(new Request(live.url.replace(/^ws/, 'http'),
      {headers: {Upgrade: 'websocket', 'Sec-WebSocket-Protocol': LIVE_PROTOCOL + ', ' + live.key}}), env);
    assert.equal(response.status, 101);
    const server = response.webSocket.peer, from = server.peer.messages.length;
    await owner.webSocketMessage(server, JSON.stringify({type: 'hello', ...hello}));
    return {server, replies: server.peer.messages.slice(from)};
  };
  const leave = async socket => { socket.close(); await owner.webSocketClose?.(socket, 1000, 'bye', true); };
  const edit = async (server, author, seq, inserted) => {
    const before = state(), at = before.text.length - 1;
    const act = canonicalLiveAct({splices: [{pos: at, removed: '', inserted}], transaction: {id: 'keep-' + seq, actor: author,
      createdAt: 1700000000000 + seq, operation: 'document.edit-block', sourceTransactionId: null, affectedBlockIds: [], reverts: null, reapplies: null}},
    {source: before.text, basis: authoredBasis(before.journal.map(row => ({transaction: row, splices: row.splices, ...(row.authored ? {authored: row.authored} : {})})))});
    const from = server.peer.messages.length;
    await owner.webSocketMessage(server, JSON.stringify({type: 'edit', seq, gen: before.revision, splices: [{at, remove: 0, insert: inserted}], act}));
    return server.peer.messages.slice(from).find(row => row.type === 'ack');
  };

  const keeper = await join({name: 'Keeper'}), keeperHello = keeper.replies.find(row => row.type === 'hello');
  assert.equal((await edit(keeper.server, keeperHello.author, 1, 'K'))?.status, 'applied');
  await leave(keeper.server);
  const watcher = await join({name: 'Watcher'}), watcherHello = watcher.replies.find(row => row.type === 'hello');
  let most = 0;
  for (let index = 1; index <= 2000; index++) {
    if (index % 60 === 0) skew += 61000;
    const peer = await join({});
    assert.ok(peer.replies.some(row => row.type === 'hello'), JSON.stringify(peer.replies.at(-1)));
    await leave(peer.server);
    most = Math.max(most, state().live.sessions.length);
  }
  const clients = state().live.sessions.map(row => row.client);
  skew += 61000;
  const back = await join({client: keeperHello.client, token: keeperHello.token, gen: state().revision});
  const resumed = back.replies.find(row => row.type === 'hello');
  const again = resumed ? await edit(back.server, keeperHello.author, 2, 'L') : null;
  return {most, count: clients.length, keeper: clients.includes(keeperHello.client), watcher: clients.includes(watcherHello.client),
    resumed: !!resumed, again: again?.status, text: state().text, names: new Set(state().live.sessions.map(row => row.author.name)).size === clients.length};
}

test('above 256 stored identities a join prunes idle ones; connected and committed identities stay', async () => {
  const result = await churn(true);
  assert.ok(result.most <= LIVE_SESSION_PRUNE + 1, 'stored identities stay near the pruning goal: ' + result.most);
  assert.equal(result.keeper, true, 'an identity with a committed act is kept');
  assert.equal(result.watcher, true, 'a connected identity is kept');
  assert.equal(result.resumed, true, 'the committed identity resumes after the churn');
  assert.equal(result.again, 'applied');
  assert.equal(result.text, 'PruneKL\n');
  assert.equal(result.names, true, 'default names stay distinct after pruning');
});

test('without LIVE_RETIRE_SESSIONS nothing is pruned', async () => {
  const result = await churn(false);
  assert.equal(result.count, 2002);
  assert.equal(result.keeper && result.watcher && result.resumed, true);
});
