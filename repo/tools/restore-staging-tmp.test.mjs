import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../notes/model.mjs';
import * as R from '../notes/restore.mjs';
import * as I from '../notes/import.mjs';
import * as O from '../notes/owner.mjs';
import * as H from '../notes/history.mjs';
import {exactBytes, sha256} from '../notes/integrity.mjs';
import {zipStored} from '../notes/zip.mjs';
import {createFolder} from '../notes/folder.mjs';
import {createByteStore} from '../notes/opfs.mjs';
import {createImportReceipt, createImportReceiptWriter, finishImportReceipt} from '../notes/import-receipt.mjs';

const enc = new TextEncoder();

async function buildBackup() {
	const sourceMemory = new Map();
	const sourceFolder = createFolder({store: createByteStore({memory: sourceMemory}), shared: false, namespace: () => 'src', clock: () => 1790902800000});
	try {
		const created = await sourceFolder.create('# One\r\nfirst words\r\n', 'One.md');
		const id = created.index.notes['One.md'].id;
		const firstBytes = sourceMemory.get('One.md');
		await sourceFolder.save({file: 'One.md', id, expectedDigest: await sha256(firstBytes), text: '# One\r\nkept words\r\n'});
		sourceMemory.set('attachments/a.bin', Uint8Array.of(0, 255, 128, 42));
	} finally {
		sourceFolder.close();
	}
	const rows = [...sourceMemory].filter(([name]) => !name.startsWith('.rapier-delete-')).map(([name, bytes]) => ({name, bytes: bytes.slice()}));
	const {entries} = await R.withBackupManifest(rows, {appVersion: 'staging-proof', stamp: 1790902800000});
	const zip = zipStored(entries.map(row => ({...row, modified: 0})));
	return {
		rows: new Map(rows.map(row => [row.name, row.bytes])),
		openArchive: async () => ({parts: await I.openBackupFiles([new File([zip], 'Notes.zip')])}),
	};
}

test('exact restore succeeds in an empty Notes folder holding leftover staging files at top level and in history/texts', async () => {
	const {rows, openArchive} = await buildBackup();
	assert.ok([...rows.keys()].some(name => name.startsWith('history/texts/')), 'backup carries retained history text');
	const memory = new Map([
		['.rapier-write-0123.tmp', enc.encode('interrupted top write')],
		['history/texts/.rapier-write-4567.tmp', enc.encode('interrupted history write')],
	]);
	const folder = createFolder({store: createByteStore({memory}), shared: false, namespace: () => 'fresh'});
	try {
		await folder.restoreSnapshot(await openArchive());
	} finally {
		folder.close();
	}
	for (const [name, bytes] of rows) {
		if (name !== 'notes.json') assert.deepEqual(memory.get(name), bytes, 'restored ' + name);
	}
	assert.ok(memory.has('notes.json'), 'restored notes.json');
	assert.equal(memory.has('.rapier-write-0123.tmp'), false, 'removed top-level staging file');
	assert.equal(memory.has('history/texts/.rapier-write-4567.tmp'), false, 'removed history/texts staging file');
});

test('exact restore also succeeds when target-named atomic staging files sit beside an unused notes.json', async () => {
	const {rows, openArchive} = await buildBackup();
	const memory = new Map();
	const first = createFolder({store: createByteStore({memory}), shared: false, namespace: () => 'fresh'});
	try {
		await first.read();
	} finally {
		first.close();
	}
	assert.ok(memory.has('notes.json'), 'unused sidecar initialized');
	memory.set('.notes.json.0123.tmp', enc.encode('{"half'));
	memory.set('history/texts/.deadbeef.0123.tmp', enc.encode('partial text'));
	memory.set('attachments/.rapier-attachment-99.tmp', Uint8Array.of(1, 2, 3));
	const second = createFolder({store: createByteStore({memory}), shared: false, namespace: () => 'fresh'});
	try {
		await second.restoreSnapshot(await openArchive());
	} finally {
		second.close();
	}
	for (const [name, bytes] of rows) {
		if (name !== 'notes.json') assert.deepEqual(memory.get(name), bytes, 'restored ' + name);
	}
	assert.equal([...memory.keys()].some(name => name.endsWith('.tmp')), false, 'no staging file left behind');
});

test('exact restore still refuses any real note, attachment, saved index metadata or non-staging file', async () => {
	const {openArchive} = await buildBackup();
	const occupiedCases = [
		[['One.md', enc.encode('# Existing\n')]],
		[['.rapier-write-0123.tmp', enc.encode('scratch')], ['One.md', enc.encode('# Existing\n')]],
		[['attachments/a.bin', Uint8Array.of(9, 8, 7)]],
		[['attachments/draft.tmp', Uint8Array.of(7, 0, 255)]],
		[['.DS_Store', Uint8Array.of(0, 0, 0, 1)]],
		[['.rapier-recording-1-voice.partial', Uint8Array.of(1, 2)]],
	];
	for (const entries of occupiedCases) {
		const memory = new Map(entries.map(([k, v]) => [k, v.slice()]));
		const before = new Map(entries.map(([k, v]) => [k, v.slice()]));
		const folder = createFolder({store: createByteStore({memory}), shared: false, namespace: () => 'fresh'});
		try {
			await assert.rejects(async () => folder.restoreSnapshot(await openArchive()), error => error?.code === 'occupied');
		} finally {
			folder.close();
		}
		assert.deepEqual(memory, before, 'occupied folder untouched');
	}
	const metaMemory = new Map([['.rapier-write-0123.tmp', enc.encode('scratch')]]);
	const savedIndex = M.emptyIndex();
	savedIndex.folderDeviceId = 'fresh';
	savedIndex.folderGeneration = 2;
	savedIndex.sections = [{name: 'Work'}];
	metaMemory.set('notes.json', enc.encode(M.serializeIndex(savedIndex)));
	const beforeMeta = new Map([...metaMemory].map(([k, v]) => [k, v.slice()]));
	const metaFolder = createFolder({store: createByteStore({memory: metaMemory}), shared: false, namespace: () => 'fresh'});
	try {
		await assert.rejects(async () => metaFolder.restoreSnapshot(await openArchive()), error => error?.code === 'occupied');
	} finally {
		metaFolder.close();
	}
	assert.deepEqual(metaMemory, beforeMeta, 'folder with saved metadata untouched');
});

test('import undo and exact restore share one staging predicate', async () => {
	assert.equal(typeof O.isStagingFile, 'function');
	for (const owned of [
		'.rapier-write-0123.tmp',
		'.notes.json.0123.tmp',
		'history/texts/.rapier-write-4567.tmp',
		'history/manifests/.a34!9.json.0123.tmp',
		'attachments/.rapier-attachment-9.tmp',
		'audio/.rapier-recording-9.tmp',
		'.rapier-save-stage-' + 'a'.repeat(64) + '.tmp',
	]) assert.equal(O.isStagingFile(owned), true, owned);
	for (const other of [
		'One.md',
		'.memo.md',
		'notes.json',
		'.rapier-owner.json',
		'.rapier-sync.json',
		'.rapier-restore-abc-0',
		'attachments/draft.tmp',
		'.rapier-recording-1-voice.partial',
		'.DS_Store',
		'.tmp',
		'imports/.rec-1.json',
	]) assert.equal(O.isStagingFile(other), false, other);

	const memory = new Map();
	const folder = createFolder({store: createByteStore({memory}), shared: false, namespace: () => 'u1', clock: () => 1790000000000});
	try {
		await folder.create('# Kept\n', 'Kept.md');
		const notes = [{file: 'Arrival.md', text: '# Arrival\n\n[Play](audio/clip.webm)\n', entry: {}}];
		let receipt = createImportReceipt({notes, sources: {markdown: 1}, picked: [{name: 'notes.zip'}]}, {id: 'u1-import', stamp: 1790000000000});
		const landed = await folder.importBatch(({index}) => ({
			notes,
			index,
			importReceipt: receipt,
			audio: [{name: 'clip.webm', mime: 'audio/webm', bytes: Uint8Array.of(1, 2, 3, 4)}],
		}));
		const snap = await folder.read({bodies: ['Arrival.md']});
		receipt = landed.receiptCheckpoint.receipt;
		const writer = createImportReceiptWriter(receipt);
		try {
			await writer.recheckWrite(notes[0], {entry: snap.index.notes['Arrival.md'], bytes: snap.bodies.get('Arrival.md'), created: true});
		} finally {
			receipt = writer.finish();
		}
		receipt = finishImportReceipt(receipt, {status: 'complete'});
		await folder.checkpointImportReceipt(receipt, landed.receiptCheckpoint);
		memory.set('history/manifests/.a34!9.json.0123.tmp', exactBytes('{"half'));
		const preview = await folder.previewImportUndo(receipt);
		const out = await folder.undoImport(preview.receipt, {files: preview.plan.remove});
		assert.deepEqual(out.result.removed, ['Arrival.md']);
		assert.equal(memory.has('Arrival.md'), false);
		assert.equal(memory.has('history/' + H.manifestName(snap.index.notes['Arrival.md'].id)), false);
	} finally {
		folder.close();
	}
});
