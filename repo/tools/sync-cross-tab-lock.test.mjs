// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {createFolder} from '../notes/folder.mjs';
import {createPlainKeySession, createRememberedDevice} from '../notes/sync-api.mjs';
import {owned, memoryDevice} from './witnesses/_notes-rig.mjs';
import {otherWorld, WEBDAV_FIXTURE} from './witnesses/_other-storage-fakes.mjs';

function createFifoWebLocks() {
  const tails = new Map();
  let requests = 0;
  let activeSyncLocks = 0;
  let maxConcurrentSyncLocks = 0;
  return {
    get requests() { return requests; },
    get maxConcurrentSyncLocks() { return maxConcurrentSyncLocks; },
    request(name, optionsOrCallback, maybeCallback) {
      const cb = typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback;
      const isSyncLock = String(name).startsWith('rapier-notes-sync:');
      if (isSyncLock) requests += 1;
      const prev = tails.get(name) || Promise.resolve();
      const next = prev.then(async () => {
        if (isSyncLock) {
          activeSyncLocks += 1;
          if (activeSyncLocks > maxConcurrentSyncLocks) maxConcurrentSyncLocks = activeSyncLocks;
        }
        try { return await cb({name}); }
        finally { if (isSyncLock) activeSyncLocks -= 1; }
      });
      tails.set(name, next.catch(() => {}));
      return next;
    },
  };
}

function createChannelHub() {
  const peers = new Set();
  return () => {
    const handlers = new Set();
    const peer = {
      postMessage(msg) {
        for (const other of peers) if (other !== peer) for (const fn of other.handlers) fn({data: structuredClone(msg)});
      },
      addEventListener(type, fn) { if (type === 'message') handlers.add(fn); },
      removeEventListener(type, fn) { if (type === 'message') handlers.delete(fn); },
      close() { peers.delete(peer); handlers.clear(); },
      handlers,
    };
    peers.add(peer);
    return peer;
  };
}

test('two tabs in the same browser profile serialize replica handoff and sync through folder Web Locks', async t => {
  const seed = owned('shared-tab-store'); const sharedStore = seed.folder.store; seed.folder.close();
  const locks = createFifoWebLocks();
  const makeChannel = createChannelHub();
  const sharedDevice = createRememberedDevice({storage: memoryDevice()});
  const world = otherWorld();

  const jitterFetch = async (url, init) => {
    await new Promise(r => setTimeout(r, 8));
    return world.fetch(url, init);
  };

  const folderA = createFolder({store: sharedStore, scope: 'notes', locks, channel: makeChannel(), shared: true});
  const folderB = createFolder({store: sharedStore, scope: 'notes', locks, channel: makeChannel(), shared: true});
  t.after(() => { folderA.close(); folderB.close(); });

  assert.equal(folderA.locks, locks, 'createFolder must expose locks on the folder');
  assert.equal(folderB.locks, locks, 'second tab folder must expose shared locks');

  const keyA = createPlainKeySession({folder: folderA, fetch: jitterFetch, origin: 'https://rapier.website', device: sharedDevice});
  const keyB = createPlainKeySession({folder: folderB, fetch: jitterFetch, origin: 'https://rapier.website', device: sharedDevice});

  const webdavSettings = {endpoint: WEBDAV_FIXTURE.endpoint, username: WEBDAV_FIXTURE.username, password: WEBDAV_FIXTURE.password};
  await keyA.connect({
    provider: 'webdav',
    place: 'Notes',
    settings: {endpoint: WEBDAV_FIXTURE.endpoint, username: WEBDAV_FIXTURE.username, password: WEBDAV_FIXTURE.password},
  });
  await keyB.status();

  await folderA.create('# Tab A note\n\nWritten in first tab.\n', 'Tab-A.md');
  await folderB.create('# Tab B note\n\nWritten in second tab.\n', 'Tab-B.md');

  const [resA, resB] = await Promise.all([keyA.syncNow({settings: webdavSettings}), keyB.syncNow({settings: webdavSettings})]);
  assert.equal(resA.state, 'synced');
  assert.equal(resB.state, 'synced');
  assert.ok(locks.requests >= 2, 'both tab replica sessions must acquire rapier-notes-sync Web Lock');
  assert.equal(locks.maxConcurrentSyncLocks, 1, 'cross-tab replica sessions must never overlap');

  const profileBFolder = owned('profile-b').folder;
  t.after(() => profileBFolder.close());
  const profileBKey = createPlainKeySession({folder: profileBFolder, fetch: world.fetch, origin: 'https://rapier.website', device: createRememberedDevice({storage: memoryDevice()})});
  await profileBKey.connect({
    provider: 'webdav',
    place: 'Notes',
    settings: {endpoint: WEBDAV_FIXTURE.endpoint, username: WEBDAV_FIXTURE.username, password: WEBDAV_FIXTURE.password},
  });
  const snap = await profileBFolder.read();
  assert.equal(Object.keys(snap.index.notes).filter(n => !snap.index.notes[n].trashed).sort().join(','), 'Tab-A.md,Tab-B.md');
});
