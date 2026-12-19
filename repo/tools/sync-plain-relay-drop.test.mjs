// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {createPlainRelay} from '../notes/plain-relay.mjs';

function createFakeDom({online = true, mode = 'drop-load'} = {}) {
  const messageListeners = new Set();
  const state = {online, mode, framesCreated: 0};
  const win = {
    get navigator() { return {onLine: state.online}; },
    addEventListener(type, fn) { if (type === 'message') messageListeners.add(fn); },
    removeEventListener(type, fn) { if (type === 'message') messageListeners.delete(fn); },
  };
  const doc = {
    createElement(tag) {
      assert.equal(tag, 'iframe');
      state.framesCreated += 1;
      const listeners = new Map();
      const frame = {
        hidden: false,
        title: '',
        src: '',
        dataset: {},
        removed: false,
        contentWindow: {
          postMessage(msg) {
            if (msg.type === 'rapier-plain-storage-fetch') {
              queueMicrotask(() => {
                for (const fn of messageListeners) {
                  fn({
                    origin: 'https://rapier.website',
                    source: frame.contentWindow,
                    data: {type: 'rapier-plain-storage-answer', id: msg.id, status: 200, headers: {'etag': '"v1"'}, empty: true},
                  });
                }
              });
            }
          },
        },
        setAttribute() {},
        addEventListener(type, fn) { listeners.set(type, fn); },
        removeEventListener(type) { listeners.delete(type); },
        remove() { this.removed = true; },
        _emit(type) { listeners.get(type)?.(); },
      };
      return frame;
    },
    body: {
      append(frame) {
        if (state.mode === 'error') {
          setTimeout(() => frame._emit('error'), 10);
        } else if (state.mode === 'drop-load') {
          setTimeout(() => frame._emit('load'), 10);
        } else if (state.mode === 'ready') {
          setTimeout(() => {
            for (const fn of messageListeners) {
              fn({
                origin: 'https://rapier.website',
                source: frame.contentWindow,
                data: {type: 'rapier-plain-storage-ready', target: frame.dataset.target},
              });
            }
            frame._emit('load');
          }, 10);
        }
      },
    },
  };
  return {state, win, doc};
}

test('plain-storage.html relay fails promptly on offline, dropped iframe load, or abort and recovers online', async () => {
  const {state, win, doc} = createFakeDom({online: false, mode: 'drop-load'});
  const relayFetch = createPlainRelay({document: doc, window: win, origin: 'https://rapier.website', timeoutMs: 3000});

  const t0 = Date.now();
  await assert.rejects(
    () => relayFetch('https://dav.example.com/Notes/.rapier-sync', {method: 'HEAD'}),
    err => err?.code === 'network' || err?.code === 'relay'
  );
  assert.ok(Date.now() - t0 < 300, 'offline relay call must fail immediately');

  state.online = true;
  state.mode = 'drop-load';
  const t1 = Date.now();
  await assert.rejects(
    () => relayFetch('https://dav.example.com/Notes/.rapier-sync', {method: 'HEAD'}),
    err => err?.code === 'relay'
  );
  const dropElapsed = Date.now() - t1;
  assert.ok(dropElapsed < 500, `broken relay load must fail fast (<500ms), took ${dropElapsed}ms`);

  state.mode = 'ready';
  const res = await relayFetch('https://dav.example.com/Notes/.rapier-sync', {method: 'HEAD'});
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('etag'), '"v1"');
});
