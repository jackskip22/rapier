// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';

import {createByteStore} from '../notes/opfs.mjs';
import {createFolder} from '../notes/folder.mjs';
import {createFolderPlainStore} from '../notes/plain-folder.mjs';
import {memoryPlainStore} from '../notes/sync-plain.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';

const te = new TextEncoder();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

test('folder plain store list() reads yielded handles directly and overlaps reads concurrently', async () => {
	const files = new Map();
	files.set('.rapier-sync', {bytes: te.encode('0123456789abcdef0123456789abcdef\n'), lastModified: 1000});
	for (let i = 0; i < 12; i++) {
		files.set(`Note-${String(i).padStart(2, '0')}.md`, {
			bytes: te.encode(`# Note ${i}\n\nParagraph ${i}.\n`),
			lastModified: 1000 + i,
		});
	}

	let getFileHandleForNotes = 0;
	let inFlightGetFile = 0;
	let peakInFlightGetFile = 0;

	const makeFileHandle = leaf => ({
		kind: 'file',
		name: leaf,
		async getFile() {
			const row = files.get(leaf);
			if (!row) throw Object.assign(new Error('NotFoundError'), {name: 'NotFoundError'});
			inFlightGetFile++;
			if (inFlightGetFile > peakInFlightGetFile) peakInFlightGetFile = inFlightGetFile;
			await sleep(8);
			inFlightGetFile--;
			const snap = row.bytes.slice();
			return {
				name: leaf,
				size: snap.byteLength,
				lastModified: row.lastModified,
				async arrayBuffer() { return snap.buffer.slice(snap.byteOffset, snap.byteOffset + snap.byteLength); },
			};
		},
		async createWritable() {
			throw new Error('unexpected write');
		},
	});

	const dirHandle = {
		kind: 'directory',
		name: 'Rapier Notes',
		async queryPermission() { return 'granted'; },
		async requestPermission() { return 'granted'; },
		async *entries() {
			for (const k of files.keys()) yield [k, makeFileHandle(k)];
		},
		async getFileHandle(name) {
			if (name !== '.rapier-sync') getFileHandleForNotes++;
			if (!files.has(name)) throw Object.assign(new Error('NotFoundError'), {name: 'NotFoundError'});
			return makeFileHandle(name);
		},
		async getDirectoryHandle() {
			throw Object.assign(new Error('NotFoundError'), {name: 'NotFoundError'});
		},
	};

	const store = createFolderPlainStore({handle: dirHandle});
	await store.connect();
	getFileHandleForNotes = 0;
	peakInFlightGetFile = 0;

	const listed = await store.list();
	assert.equal(listed.length, 12);
	assert.equal(getFileHandleForNotes, 0, 'list() must use file handles already yielded by entries() without re-calling getFileHandle');
	assert.ok(peakInFlightGetFile >= 4, `expected list() to overlap file reads (peak=${peakInFlightGetFile})`);
});

test('first sync overlaps sidecar area listings and .rapier/history snapshot uploads', async () => {
	const folder = createFolder({store: createByteStore({memory: new Map()}), shared: false});
	for (let i = 0; i < 12; i++) {
		await folder.create(`# Speed ${i}\n\nFirst sync body ${i}.\n`, `Speed-${String(i).padStart(2, '0')}.md`);
	}

	const {store: baseRemote} = memoryPlainStore();
	let inFlightList = 0, peakList = 0;
	let inFlightHistoryPut = 0, peakHistoryPut = 0;

	function wrapStore(target, areaName = '') {
		return {
			...target,
			get place() { return target.place; },
			area: target.area ? sub => wrapStore(target.area(sub), sub) : undefined,
			async list(...args) {
				inFlightList++;
				if (inFlightList > peakList) peakList = inFlightList;
				await sleep(10);
				try { return await target.list(...args); }
				finally { inFlightList--; }
			},
			async put(name, bytes, cond) {
				if (areaName === '.rapier/history') {
					inFlightHistoryPut++;
					if (inFlightHistoryPut > peakHistoryPut) peakHistoryPut = inFlightHistoryPut;
					await sleep(10);
					try { return await target.put(name, bytes, cond); }
					finally { inFlightHistoryPut--; }
				}
				return target.put(name, bytes, cond);
			},
		};
	}

	const session = createPlainSession({
		folder,
		store: wrapStore(baseRemote),
		provider: 'webdav',
		place: 'Notes',
		device: 'devSpeed',
	});
	await session.connect();
	const res = await session.syncNow();
	assert.equal(res.state, 'synced');
	assert.ok(peakList >= 3, `expected replica area listings to overlap concurrently (peakList=${peakList})`);
	peakList = 0;
	const hist = await session.syncHistory({deviceLabel: 'Linux desktop'});
	assert.equal(hist.uploadedVersions, 12);
	assert.ok(peakList >= 3, `expected sidecar area listings to overlap concurrently (peakList=${peakList})`);
	assert.ok(peakHistoryPut >= 4, `expected .rapier/history first-sync snapshot puts to overlap concurrently (peakHistoryPut=${peakHistoryPut})`);
});
