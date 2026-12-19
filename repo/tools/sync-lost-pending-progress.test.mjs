// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {owned, edit} from './witnesses/_notes-rig.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {pendingSyncWords, uploadProgressWords} from '../notes/sync-device.mjs';

const error = code => Object.assign(new Error(code), {code});

function trackedRemote(place = 'pending:store') {
	const data = new Map();
	let serial = 0, networkCalls = 0;
	const replace = (path, value) => { const rev = String(++serial); data.set(path, {bytes: value.slice(), rev}); return {rev}; };
	const view = prefix => ({
		place,
		area: name => view(prefix + name + '/'),
		list: async () => {
			networkCalls++;
			return [...data].filter(([name]) => name.startsWith(prefix) && !name.slice(prefix.length).includes('/')).map(([name, row]) => ({name: name.slice(prefix.length), rev: row.rev, size: row.bytes.length}));
		},
		get: async name => {
			networkCalls++;
			const row = data.get(prefix + name);
			return row ? {...row, bytes: row.bytes.slice()} : null;
		},
		put: async (name, value, condition = {}) => {
			networkCalls++;
			const old = data.get(prefix + name);
			if (condition.ifAbsent ? old : !old || old.rev !== condition.ifRev) throw error('conflict');
			return replace(prefix + name, value);
		},
		remove: async (name, condition = {}) => {
			networkCalls++;
			const old = data.get(prefix + name);
			if (old && old.rev !== condition.ifRev) throw error('conflict');
			return data.delete(prefix + name);
		},
	});
	return {store: view(''), data, get calls() { return networkCalls; }, resetCalls() { networkCalls = 0; }};
}

test('pending() counts waiting notes, pictures, recordings and bytes with zero network calls, and settles to empty after sync', async t => {
	const cloud = trackedRemote();
	const row = owned('pending-zero-net');
	t.after(() => row.folder.close());

	const session = createPlainSession({folder: row.folder, store: cloud.store, provider: 'webdav', place: 'Notes', device: 'desk'});
	await session.connect();
	assert.equal(typeof session.pending, 'function');

	const bigPic = new Uint8Array(1_350_000).fill(7);
	const voice = new Uint8Array(60_000).fill(3);
	await row.folder.createAttachment('photo.png', bigPic, {exact: true});
	await row.folder.createAudio('First.md', '', voice, 'rec-20261207-120000-aaaa1111.webm', {exact: true});
	await row.folder.create('# First\n\n![Photo](attachments/photo.png)\n\n[Recording 0:04](audio/rec-20261207-120000-aaaa1111.webm)\n', 'First.md');
	await row.folder.create('# Second\n\nMore words.\n', 'Second.md');

	cloud.resetCalls();
	const counts = await session.pending();
	assert.equal(cloud.calls, 0, 'pending() must make zero network requests');
	assert.equal(counts.notes, 2);
	assert.equal(counts.pictures, 1);
	assert.equal(counts.recordings, 1);
	assert.equal(counts.bytes > 1_410_000, true);
	assert.equal(pendingSyncWords(counts), '2 notes, 1 picture, 1 recording (1.4 MB) waiting');

	const events = [];
	await session.syncNow({onProgress: info => events.push({...info, words: uploadProgressWords(info)})});
	assert.equal(events.length >= 4, true, 'expected progress events for media and notes');
	assert.equal(events.every(e => e.done >= 1 && e.done <= e.total && e.total >= 4), true);
	assert.match(events[1].words, /^Sending 2 of \d+ files \(1\.\d MB\)$/);

	cloud.resetCalls();
	const after = await session.pending();
	assert.equal(cloud.calls, 0);
	assert.equal(after.total, 0);
	assert.equal(pendingSyncWords(after), '');

	await edit(row, '# Second\n\nUpdated offline.\n', 'Second.md');
	cloud.resetCalls();
	const edited = await session.pending();
	assert.equal(cloud.calls, 0);
	assert.equal(edited.notes, 1);
	assert.equal(edited.pictures, 0);
	assert.match(pendingSyncWords(edited), /^1 note \(\d+ bytes\) waiting$/);
});
