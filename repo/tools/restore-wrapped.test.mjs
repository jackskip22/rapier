// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../notes/model.mjs';
import * as R from '../notes/restore.mjs';
import * as I from '../notes/import.mjs';
import {zipStored} from '../notes/zip.mjs';
import {createFolder} from '../notes/folder.mjs';
import {createByteStore} from '../notes/opfs.mjs';

const enc = new TextEncoder();

async function backup(tag, {manifest = true, extra = []} = {}) {
	const index = M.emptyIndex();
	Object.assign(index, {folderDeviceId: 'wrapped' + tag, folderGeneration: 3, noteCounters: {['wrapped' + tag]: 1}});
	index.notes['One.md'] = {id: 'wrapped' + tag + ':1', order: 'V'};
	const files = new Map([['One.md', enc.encode('# One ' + tag + '\r\nkept words')], ['attachments/a.bin', Uint8Array.of(0, 255, 128, 42)]]);
	files.set('notes.json', enc.encode(JSON.stringify(index)));
	for (const row of extra) files.set(row.name, row.bytes);
	const rows = [...files].map(([name, bytes]) => ({name, bytes}));
	return manifest ? (await R.withBackupManifest(rows, {appVersion: 'wrapped-proof', stamp: 1790902800000})).entries : rows;
}
const within = (folder, entries) => entries.map(entry => ({...entry, name: folder + entry.name}));
const finder = (folder, entries) => [{name: folder, bytes: new Uint8Array(0)}, {name: folder + 'attachments/', bytes: new Uint8Array(0)},
	...within(folder, entries), {name: folder + '.DS_Store', bytes: Uint8Array.of(0, 0, 0, 1)},
	{name: '__MACOSX/', bytes: new Uint8Array(0)}, {name: '__MACOSX/' + folder + '._notes.json', bytes: Uint8Array.of(0, 5, 22, 7)}];
const archive = async members => ({parts: await I.openBackupFiles([new File([zipStored(members.map(row => ({...row, modified: 0})))], 'Notes.zip')])});

async function restored(input) {
	const memory = new Map(), folder = createFolder({store: createByteStore({memory}), shared: false, namespace: () => 'fresh'});
	try { await folder.restoreSnapshot(input); } finally { folder.close(); }
	return memory;
}

test('a backup inside one folder, as Finder compresses it, restores byte for byte', async () => {
	const source = await backup('a');
	const memory = await restored(await archive(finder('Notes Backup/', source)));
	for (const {name, bytes} of source) if (name !== 'notes.json' && name !== R.BACKUP_MANIFEST_FILE) assert.deepEqual(memory.get(name), bytes, 'exact bytes ' + name);
	assert.ok(memory.has('notes.json'), 'the sidecar is restored');
	assert.ok(![...memory.keys()].some(name => /DS_Store|__MACOSX|^Notes Backup\//.test(name)), 'no wrapper or Finder file lands');
});

test('the same backup given as entries unwraps the same way', async () => {
	const source = await backup('a');
	const plan = await R.restoreSnapshot(finder('Notes Backup/', source));
	assert.deepEqual(plan.files.map(file => file.name).sort(), source.map(file => file.name).filter(name => name !== R.BACKUP_MANIFEST_FILE).sort());
	for (const file of plan.files) assert.deepEqual(file.bytes, source.find(row => row.name === file.name).bytes, 'exact bytes ' + file.name);
});

test('a ZIP of two backups side by side is refused and restores nothing', async () => {
	const members = [...finder('Both/A/', await backup('a')), ...within('Both/B/', await backup('b'))];
	const memory = new Map(), folder = createFolder({store: createByteStore({memory}), shared: false, namespace: () => 'fresh'});
	try { await assert.rejects(async () => folder.restoreSnapshot(await archive(members)), /notes\.json|backup path/); }
	finally { folder.close(); }
	assert.ok(![...memory.keys()].some(name => /^(One\.md|attachments\/)/.test(name)), 'no note or attachment was written');
	await assert.rejects(() => R.restoreSnapshot(members), /notes\.json|backup path/);
});

test('a member outside the wrapper keeps the wrapper on, and the backup is refused', async () => {
	const members = [...within('Notes Backup/', await backup('a')), {name: 'stray.txt', bytes: enc.encode('outside')}];
	await assert.rejects(async () => R.restoreSnapshotStream(await archive(members)), /notes\.json/);
});

test('Finder records only of the wrapper are skipped: another folder, a __MACOSX file of its own or a directory with bytes is refused', async () => {
	const source = await backup('a');
	await assert.rejects(async () => R.restoreSnapshotStream(await archive([...finder('Notes Backup/', source), {name: 'Other/', bytes: new Uint8Array(0)}])), /notes\.json|backup path/);
	await assert.rejects(async () => R.restoreSnapshotStream(await archive([...finder('Notes Backup/', source), {name: '__MACOSX/Notes Backup/Kept.md', bytes: enc.encode('words')}])), /notes\.json|backup path/);
	await assert.rejects(() => R.restoreSnapshot([...finder('Notes Backup/', source), {name: '__MACOSX/Elsewhere/._x', bytes: Uint8Array.of(1)}]), /notes\.json|backup path/);
	await assert.rejects(() => R.restoreSnapshot([...within('Notes Backup/', source), {name: 'Notes Backup/attachments/', bytes: Uint8Array.of(1)}]), /notes\.json|backup path/, 'a directory record with bytes is refused');
	await assert.rejects(() => R.restoreSnapshot([...within('Notes Backup/', source), {name: 'Notes Backup/attachments/', size: 0, bytes: Uint8Array.of(1)}]), /notes\.json|backup path/, 'its bytes count, not a size it claims');
});

test('a .DS_Store stays without a manifest, stays when the manifest lists it, and leaves only when the manifest leaves it out', async () => {
	const finderFile = {name: 'attachments/.DS_Store', bytes: Uint8Array.of(9, 8, 7)};
	const plain = await backup('a', {manifest: false, extra: [finderFile]});
	const kept = await R.restoreSnapshot(within('Notes Backup/', plain));
	assert.deepEqual(kept.files.find(file => file.name === finderFile.name)?.bytes, finderFile.bytes, 'no manifest: kept byte for byte');
	const listed = await backup('a', {extra: [finderFile]});
	const memory = await restored(await archive(within('Notes Backup/', listed)));
	assert.deepEqual(memory.get(finderFile.name), finderFile.bytes, 'listed in the manifest: restored byte for byte');
	const unlisted = await R.restoreSnapshot([...within('Notes Backup/', await backup('a')), {name: 'Notes Backup/' + finderFile.name, bytes: finderFile.bytes}]);
	assert.ok(!unlisted.files.some(file => file.name === finderFile.name), 'left out of the manifest: not restored');
	await assert.rejects(async () => R.restoreSnapshot([...within('', await backup('a')), finderFile]), /manifest file set/, 'an unwrapped backup is unchanged');
});

test('a wrapped backup keeps every manifest check', async () => {
	const source = await backup('a');
	const changed = source.map(row => row.name === 'One.md' ? {...row, bytes: enc.encode('# One a\r\nother words')} : row);
	await assert.rejects(async () => R.restoreSnapshotStream(await archive(finder('Notes Backup/', changed))), /SHA-256|length/);
	const extra = [...finder('Notes Backup/', source), {name: 'Notes Backup/Extra.md', bytes: enc.encode('# Extra')}];
	await assert.rejects(async () => R.restoreSnapshotStream(await archive(extra)), /manifest file set/);
	const missing = finder('Notes Backup/', source.filter(row => row.name !== 'attachments/a.bin'));
	await assert.rejects(async () => R.restoreSnapshotStream(await archive(missing)), /manifest/);
	await assert.rejects(() => R.restoreSnapshot(within('Notes Backup/', source).concat({name: 'Notes Backup/../x', bytes: Uint8Array.of(1)})), /backup path/);
});
