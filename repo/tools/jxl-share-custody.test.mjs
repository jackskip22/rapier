// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const code = readFileSync(process.env.RAPIER_JXL_SHARE_SOURCE || fileURLToPath(new URL('../editor/parts.js', import.meta.url)), 'utf8');
const start = code.indexOf('// Android: pictures shared to the JPEG XL converter'), end = code.indexOf('// The + menu entries for parts', start);
assert(start >= 0 && end > start, 'the share entry is in editor/parts.js');

function world({items, unreadable = [], refuse = [], closeDuringRead = false, lostAcks = 0}) {
  const inbox = new Map(items.map(([id, name]) => ['jxl-' + id + ':0', {id: 'jxl-' + id + ':0', name, mime: 'image/jpeg', size: 3, digest: 'd' + id}]));
  const notes = {id: '00000000-0000-4000-8000-000000000001:0', name: 'note.md', mime: 'text/markdown', size: 1, digest: 'n'};
  const toasts = [], added = [];
  let open = false, opened = 0, lost = lostAcks;
  const rows = [];
  const view = {
    open() { open = true; opened++; },
    get state() { return {open}; },
    add(files) { if (!open) return; for (const file of files) if (!refuse.includes(file.name)) { rows.push(file); added.push(file.name); } },
    has: file => open && rows.includes(file),
    close() { open = false; rows.length = 0; },
  };
  const host = {
    async shareInbox(operation, args) {
      if (operation === 'list') return {items: [...inbox.values(), notes]};
      assert.equal(operation, 'ack');
      assert.notEqual(args.id, notes.id, 'Notes\' share is never acknowledged here');
      if (lost > 0) { lost--; return {acknowledged: false}; }
      const entry = inbox.get(args.id); if (!entry || entry.digest !== args.digest) return {acknowledged: false};
      inbox.delete(args.id); return {acknowledged: true};
    },
    async readShared(entry) {
      if (closeDuringRead) view.close();
      if (unreadable.includes(entry.name)) throw new Error('unreadable');
      return new Blob([new Uint8Array([1, 2, 3])]);
    },
  };
  const context = vm.createContext({RapierPlatform: {host}, _rapierPartAvailable: () => true, _rapierPartReady: async () => true,
    _rapierJxlPart: view, showToast: words => toasts.push(words), console: {warn() {}}, File, Blob, Map, Set, Promise, String, Array});
  vm.runInContext(code.slice(start, end), context, {filename: 'editor/parts.js share entry'});
  return {receive: () => context.rapierJxlReceiveShares(), inbox, view, toasts, added, set closeDuringRead(value) { closeDuringRead = value; }, get opened() { return opened; }};
}

test('pictures the converter holds are acknowledged; Notes\' share is left alone', async () => {
  const w = world({items: [[1, 'a.jpg'], [2, 'b.jpg']]});
  assert.equal(await w.receive(), true);
  assert.deepEqual(w.added, ['a.jpg', 'b.jpg']);
  assert.equal(w.inbox.size, 0);
});

test('the converter closed while the pictures were read: nothing is acknowledged, and the next return delivers them once', async () => {
  const w = world({items: [[1, 'a.jpg'], [2, 'b.jpg']], closeDuringRead: true});
  assert.equal(await w.receive(), false);
  assert.deepEqual(w.added, []);
  assert.equal(w.inbox.size, 2, 'both stay with the native side');
  w.closeDuringRead = false;
  assert.equal(await w.receive(), true);
  assert.deepEqual(w.added, ['a.jpg', 'b.jpg']);
  assert.equal(w.inbox.size, 0);
});

test('a picture the converter refuses is not acknowledged; the one it took is', async () => {
  const w = world({items: [[1, 'a.jpg'], [2, 'b.jpg']], refuse: ['b.jpg']});
  assert.equal(await w.receive(), false);
  assert.deepEqual(w.added, ['a.jpg']);
  assert.deepEqual([...w.inbox.values()].map(entry => entry.name), ['b.jpg']);
});

test('a lost acknowledgment is retried without adding the picture twice', async () => {
  const w = world({items: [[1, 'a.jpg']], lostAcks: 1});
  assert.equal(await w.receive(), false);
  assert.equal(w.inbox.size, 1);
  assert.equal(await w.receive(), true);
  assert.deepEqual(w.added, ['a.jpg'], 'no duplicate row');
  assert.equal(w.inbox.size, 0, 'no loss: retired only now');
});

test('an unreadable picture is named once and stays with the native side; the rest are delivered', async () => {
  const w = world({items: [[1, 'a.jpg'], [2, 'broken.jpg']], unreadable: ['broken.jpg']});
  await w.receive();
  assert.deepEqual(w.added, ['a.jpg']);
  assert.equal(w.toasts.length, 1); assert.match(w.toasts[0], /broken\.jpg/);
  assert.deepEqual([...w.inbox.values()].map(entry => entry.name), ['broken.jpg']);
  const opened = w.opened;
  assert.equal(await w.receive(), true);
  assert.equal(w.toasts.length, 1, 'not named again');
  assert.equal(w.opened, opened, 'the converter is not opened again for it');
  assert.equal(w.inbox.size, 1);
});
