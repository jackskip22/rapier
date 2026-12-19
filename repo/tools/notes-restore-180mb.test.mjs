// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import * as R from '../notes/restore.mjs';
import * as I from '../notes/import.mjs';
import * as Z from '../notes/zip.mjs';
import {createFolder} from '../notes/folder.mjs';
import {createByteStore} from '../notes/opfs.mjs';

test('a backup with a 180 MB attachment restores every byte into an empty folder', {timeout: 300000}, async () => {
	const size = 180 * 1024 * 1024, big = new Uint8Array(size);
	for (let i = 0; i < size; i += 4096) big[i] = (i / 4096 * 131 + 7) & 255;
	big[size - 1] = 201;
	const sourceMemory = new Map(), source = createFolder({store: createByteStore({memory: sourceMemory}), shared: false, namespace: () => 'source'});
	try { await source.create('# Big\n\n![file](attachments/big.bin)\n', 'Big.md'); } finally { source.close(); }
	sourceMemory.set('attachments/big.bin', big);
	const {entries} = await R.withBackupManifest([...sourceMemory].map(([name, bytes]) => ({name, bytes})), {appVersion: 'restore-180mb', stamp: 1});
	const archive = {parts: await I.openBackupFiles([new File([Z.zipStored(entries)], 'big.zip')])};
	const memory = new Map(), folder = createFolder({store: createByteStore({memory}), shared: false, namespace: () => 'restored'});
	try {
		await folder.restoreSnapshot(archive);
		const restored = memory.get('attachments/big.bin');
		assert.equal(restored?.length, size, 'the attachment came back whole');
		let differs = -1;
		for (let i = 0; i < size; i++) if (restored[i] !== big[i]) { differs = i; break; }
		assert.equal(differs, -1, 'every byte of the attachment is the original');
		assert.equal(new TextDecoder().decode(memory.get('Big.md')), '# Big\n\n![file](attachments/big.bin)\n', 'the note that links it came back');
		assert.ok((await folder.read()).index.notes['Big.md'], 'the note is in the restored index');
	} finally { folder.close(); }
});
