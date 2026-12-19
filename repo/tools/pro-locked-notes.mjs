// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createFolder} from '../notes/folder.mjs';
import {createByteStore} from '../notes/opfs.mjs';
import {exactBytes, sha256} from '../notes/integrity.mjs';
import {manifestName} from '../notes/history.mjs';
import {createPrivateDrafts} from '../notes/locked.mjs';
import {createWidgetNotes} from '../notes/widget.mjs';
import {toggleCheck} from '../notes/model.mjs';

const options = id => ({canonical: {author: {kind: 'human', id: 'lock-test'}, principal: 'owner', transport: 'platform', requestId: id, turn_id: id, now: 1720000000000}});
const environment = initial => {
	const data = new Map(initial); let fault = () => {};
	const folder = () => createFolder({store: createByteStore({memory: data, afterStep: (...args) => fault(...args)}), shared: false, namespace: () => 'private-test', clock: () => 1760000000000});
	return {data, folder, set fault(next) { fault = next; }};
};
const original = '\ufeff---\r\ntitle: "α 😀"\r\n---\r\n# A note\r\n\r\n- [ ] First\r\n\r\n<!-- keep spacing -->\r\n';
const e = environment(), folder = e.folder(), created = await folder.create(original, 'Private.md');
const second = await folder.create('Public bytes\r\n', 'Public.md');
let held = await folder.readCanonical({file: created.file, id: created.id});
const changed = await folder.save({file: held.file, id: held.id, expectedDigest: held.digest, expectedLedger: held.ledger.sha256, text: original + 'An edit\r\n'}, options('edit'));
const before = structuredClone(e.data), publicBytes = before.get(second.file);
let packet;
await folder.lockNote({file: changed.file, id: changed.id, digest: changed.digest}, async value => { packet = value; });
assert.equal(e.data.has(changed.file), false);
assert.equal(e.data.has('history/' + manifestName(changed.id)), false);
assert.deepEqual(e.data.get(second.file), publicBytes, 'unselected note bytes are unchanged');
assert.deepEqual(packet.files.get(changed.file), exactBytes(original + 'An edit\r\n'));
const privateEnv = environment(packet.files), privateFolder = privateEnv.folder();
held = await privateFolder.readCanonical({file: changed.file, id: changed.id});
assert.equal(held.ledger.sha256, changed.ledger.sha256, 'the complete canonical ledger travels');
const undone = await privateFolder.save({file: held.file, id: held.id, expectedDigest: held.digest, undo: [changed.act.id]}, options('undo'));
assert.deepEqual(privateEnv.data.get(held.file), exactBytes(original), 'Undo restores exact BOM, CRLF and Unicode');
assert.equal(undone.text, original);

const refused = environment(before), refusal = refused.folder();
await assert.rejects(refusal.lockNote({file: changed.file, id: changed.id, digest: changed.digest}, () => { throw new Error('authentication cancelled'); }));
assert.deepEqual(refused.data.get(changed.file), before.get(changed.file));

const operations = [];
const counted = environment(before); counted.fault = (op, name) => { if (['write', 'remove'].includes(op)) operations.push([op, name]); };
await counted.folder().lockNote({file: changed.file, id: changed.id, digest: changed.digest}, () => {});
const target = {file: changed.file, id: changed.id, digest: changed.digest,
	historyDigest: await sha256(before.get('history/' + manifestName(changed.id))), media: []};
for (let stop = 0; stop < operations.length; stop++) {
	const interrupted = environment(before); let count = 0, sealed, dead = false;
	interrupted.fault = op => { if (['write', 'remove'].includes(op) && count++ === stop) dead = true; if (dead) throw new Error('power lost'); };
	try { await interrupted.folder().lockNote(target, packet => { sealed = structuredClone(packet.files); }); } catch (error) { assert.match(error.message, /power lost/); }
	assert.equal(dead, true, 'fault boundary reached: ' + stop);
	assert.deepEqual(sealed.get(changed.file), exactBytes(original + 'An edit\r\n'));
	interrupted.fault = () => {};
	await interrupted.folder().resumeLock(target);
	assert.equal(interrupted.data.has(changed.file), false);
	assert.equal(interrupted.data.has('history/' + manifestName(changed.id)), false);
	assert.deepEqual(interrupted.data.get(second.file), publicBytes);
}

const encrypted = new Map(), native = {write(token, name, value) { assert.equal(token, 'main-frame'); encrypted.set(name, value); return ''; }, remove(token, name) { assert.equal(token, 'main-frame'); encrypted.delete(name); return ''; }};
const drafts = createPrivateDrafts({initial: {}, token: 'main-frame', native});
drafts.setItem('rapier-notes-pending:one', original);
const restarted = createPrivateDrafts({initial: Object.fromEntries(encrypted), token: 'main-frame', native});
assert.equal(restarted.getItem('rapier-notes-pending:one'), original);
native.write = () => 'disk full';
assert.throws(() => drafts.setItem('rapier-notes-pending:one', 'lost'), /disk full/);
assert.equal(drafts.getItem('rapier-notes-pending:one'), original);
console.log(`PASS: exact bytes, canonical Undo, refused authentication, ${operations.length} interrupted move boundaries, encrypted restart custody`);

const widgets = createWidgetNotes(folder);
assert.equal((await widgets.snapshot()).notes.some(note => note.id === changed.id), false);
const taskSource = '\ufeff# Garden\r\n\r\n- [ ] Water herbs\r\n- [ ] Plant onions\r\n';
const tasks = await folder.create(taskSource, 'Garden.md');
const task = (await widgets.snapshot()).notes.find(note => note.id === tasks.id).checks[0];
const ticked = await widgets.tick(task.action);
assert.deepEqual(e.data.get(tasks.file), exactBytes(toggleCheck(taskSource, 0)));
assert.equal((await widgets.tick(task.action)).already, true, 'a repeated home-screen tap is idempotent');
const restored = await folder.save({file: tasks.file, id: tasks.id, expectedDigest: ticked.digest, undo: [ticked.act.id]}, options('undo-widget'));
assert.equal(restored.text, taskSource);
const stale = {...task.action, digest: '0'.repeat(64)};
await assert.rejects(widgets.tick(stale));
assert.deepEqual(e.data.get(tasks.file), exactBytes(taskSource));
const selected = createWidgetNotes(folder, {selected: [second.id], limits: {notes: 1, checks: 24, previewBytes: 4 * 1024 * 1024}});
assert.equal((await selected.snapshot()).notes[0].id, second.id, 'an explicitly chosen note stays in a bounded projection');
console.log('PASS: widget privacy, exact checklist tick, redelivery, Undo, stale-action refusal and selected-note projection');

const mediaEnv = environment(), mediaFolder = mediaEnv.folder();
const privateAsset = Uint8Array.from([0, 255, 13, 10, 9, 128]), sharedAsset = Uint8Array.from([1, 2, 3, 4]);
await mediaFolder.createAttachment('private.bin', privateAsset);
await mediaFolder.createAttachment('shared.bin', sharedAsset);
const mediaNote = await mediaFolder.create('[Old file](attachments/private.bin)\r\n', 'Media.md');
const sharedNote = await mediaFolder.create('[Shared](attachments/shared.bin)\r\n', 'Shared.md');
const sharedSource = mediaEnv.data.get(sharedNote.file).slice();
const mediaChanged = await mediaFolder.save({file: mediaNote.file, id: mediaNote.id, expectedDigest: mediaNote.digest,
	text: '[Shared](attachments/shared.bin)\r\n'}, options('media-edit'));
let mediaPacket;
await mediaFolder.lockNote({file: mediaChanged.file, id: mediaChanged.id, digest: mediaChanged.digest}, packet => { mediaPacket = packet; });
assert.deepEqual(mediaPacket.files.get('attachments/private.bin'), privateAsset);
assert.deepEqual(mediaPacket.files.get('attachments/shared.bin'), sharedAsset);
assert.equal(mediaEnv.data.has('attachments/private.bin'), false);
assert.deepEqual(mediaEnv.data.get('attachments/shared.bin'), sharedAsset);
assert.deepEqual(mediaEnv.data.get(sharedNote.file), sharedSource);
const codeSource = 'const example = "[literal](attachments/missing.bin)";\r\n';
const code = await mediaFolder.create(codeSource, 'Example.js');
await mediaFolder.lockNote({file: code.file, id: code.id, digest: code.digest}, packet => {
	assert.deepEqual(packet.files.get(code.file), exactBytes(codeSource));
});
console.log('PASS: historical media, shared-file ownership and literal links in code notes');

const {createPlainSession} = await import('../notes/sync-plain-session.mjs');
const {memoryPlainStore} = await import('../notes/sync-plain.mjs');
const {readSyncState, lockedSyncBoundary} = await import('../notes/sync-state.mjs');
const syncedEnv = environment(), syncedFolder = syncedEnv.folder(), remote = memoryPlainStore();
await syncedFolder.createAttachment('secret.bin', privateAsset);
const secretText = '# Secret title\r\n\r\nSecret unique body\r\n[Private file](attachments/secret.bin)\r\n';
const secret = await syncedFolder.create(secretText, 'Secret title.md');
const ordinary = await syncedFolder.create('# Ordinary\r\nPublic control', 'Ordinary.md');
const sync = createPlainSession({folder: syncedFolder, store: remote.store, provider: 'dropbox', place: '/notes', device: 'phone'});
await sync.connect(); await sync.syncNow();
const late = await lockedSyncBoundary(syncedFolder, () => {});
const agreedSecret = JSON.parse((await readSyncState(syncedFolder)).plain.replica.text).base[secret.file];
assert.ok(agreedSecret, 'the sync replica base records the plaintext note before locking');
assert.equal(agreedSecret.hash, await sha256(exactBytes(secretText)));
assert.equal(agreedSecret.rev, (await remote.store.get(secret.file)).rev);
assert.equal(agreedSecret.size, exactBytes(secretText).length);
assert.equal(JSON.stringify(agreedSecret).includes(secretText), false, 'the sync baseline keeps identities, never note bodies');
await syncedFolder.lockNote({file: secret.file, id: secret.id, digest: secret.digest}, () => {});
await assert.rejects(late.guard(), {code: 'notes_locked'});
for (const [path, bytes] of syncedEnv.data) {
 const serial = new TextDecoder().decode(bytes);
 assert.equal(serial.includes('Secret title'), false, 'no readable title in ordinary ' + path);
 assert.equal(serial.includes('Secret unique body'), false, 'no readable body in ordinary ' + path);
 assert.equal(serial.includes('secret.bin'), false, 'no private attachment name in ordinary ' + path);
}
const calls = [], watched = {...remote.store, async get(name) { calls.push(name); return remote.store.get(name); },
 area(dir) { const port = remote.store.area(dir); return {...port, async get(name) { calls.push(dir + '/' + name); return port.get(name); }}; }};
remote.app.write(secret.file, secretText + 'External edit after lock');
remote.app.area('attachments').write('secret.bin', 'External private asset edit');
const afterLockSync = createPlainSession({folder: syncedFolder, store: watched, provider: 'dropbox', place: '/notes', device: 'phone'});
await afterLockSync.syncNow();
assert.equal(calls.includes(secret.file), false);
assert.equal(calls.includes('attachments/secret.bin'), false);
assert.equal(syncedEnv.data.has(secret.file), false);
assert.equal(syncedEnv.data.has('attachments/secret.bin'), false);
assert.equal(remote.app.read(ordinary.file), '# Ordinary\r\nPublic control');
assert.equal((await syncedFolder.capture()).some(row => new TextDecoder().decode(row.bytes).includes('Secret unique body')), false);
const privateOnly = createFolder({store: {...createByteStore({memory: privateEnv.data}), deviceOnly: true}, shared: false});
await assert.rejects(privateOnly.backupSnapshot(), {code: 'notes_locked'});
await assert.rejects(privateOnly.capture(), {code: 'notes_locked'});
await assert.rejects(lockedSyncBoundary(privateOnly, () => {}), {code: 'notes_locked'});
console.log('PASS: title and sync-base retirement, active-sync fence, remote copy excluded, ordinary backup stays private-free, direct private backup/export/sync refusal');

const importedEnv = environment(), importedFolder = importedEnv.folder();
const importedNote = await importedFolder.create('Imported words', 'Imported.md');
importedEnv.data.set('imports/retained.json', exactBytes(JSON.stringify({notes: [{file: importedNote.file, id: importedNote.id, title: 'Imported words'}]})));
const importedBefore = structuredClone(importedEnv.data); let stagedImport = false;
await assert.rejects(importedFolder.lockNote({file: importedNote.file, id: importedNote.id, digest: importedNote.digest}, () => { stagedImport = true; }), /import you can still undo/);
assert.equal(stagedImport, false); assert.deepEqual(importedEnv.data, importedBefore);
console.log('PASS: retained import custody refuses before sealing or source removal');
