// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import acorn from '../agent/vendor/acorn.mjs';
import {CUSTODY_LIMITS} from '../mcp/custody-wire.mjs';

const file = new URL('../mcp/page-relay.mjs', import.meta.url);
const source = readFileSync(file, 'utf8');
const ast = acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'module'});
const declaration = ast.body.find(node => node.type === 'ExportNamedDeclaration' && node.declaration?.id?.name === 'PageRelay').declaration;

function fixture() {
  const timers = new Map(), listeners = new Set();
  let nextTimer = 0, cleared = 0, removed = 0;
  const PageRelay = vm.runInNewContext(source.slice(declaration.start, declaration.end) + '; PageRelay', {
    Map, Promise, CUSTODY_LIMITS, turnId: () => 'turn_' + '0'.repeat(32),
    setTimeout(callback, delay) {
      const timer = ++nextTimer;
      timers.set(timer, {callback, delay});
      return timer;
    },
    clearTimeout(timer) { cleared++; timers.delete(timer); },
  }, {filename: file.pathname});
  const signal = {
    addEventListener(event, listener) { assert.equal(event, 'abort'); listeners.add(listener); },
    removeEventListener(event, listener) { assert.equal(event, 'abort'); removed++; listeners.delete(listener); },
  };
  const relay = new PageRelay({env: {}}, {caller: () => ({}), inFlight: () => [], facts: () => ({})});
  return {relay, signal, resources: () => ({turns: relay.turns.size, timers: timers.size, listeners: listeners.size, cleared, removed})};
}

for (const failure of ['send returns false', 'socket send throws']) {
  test('an unsent relay turn cleans up when ' + failure, async () => {
    const {relay, signal, resources} = fixture();
    if (failure === 'send returns false') relay.send = () => false;
    const socket = {send() { throw new Error('socket is closed'); }};
    const answer = await relay.exchange(socket, {operation: 'read', args: {}}, {}, signal);
    assert.equal(answer.unsent, true);
    assert.deepEqual(resources(), {turns: 0, timers: 0, listeners: 0, cleared: 1, removed: 1});
  });
}
