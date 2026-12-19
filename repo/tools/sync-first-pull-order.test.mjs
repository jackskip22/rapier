// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {createFolder} from '../notes/folder.mjs';
import {emptyIndex, serializeIndex, orderAfter} from '../notes/model.mjs';
import {createHash} from 'node:crypto';

const te = new TextEncoder(), td = new TextDecoder();
const sha256Hex = bytes => createHash('sha256').update(bytes).digest('hex');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const media = name => /^(attachments|audio)\//.test(name);

function world({notes = 10, pictures = 8, linked = 2} = {}) {
	let now = 1700000000000, rev = 0;
	const data = new Map(), remote = new Map(), index = emptyIndex();
	index.folderDeviceId = 'first-pull-dev';
	const local = {
		async read(key) { return data.get(key)?.slice() ?? null; },
		async list(dir = '') {
			const sub = dir ? dir + '/' : '';
			return [...data.keys()].filter(k => !dir ? !k.includes('/') : k.startsWith(sub) && !k.slice(sub.length).includes('/')).map(k => dir ? k.slice(sub.length) : k);
		},
		async write(key, value) { data.set(key, value.slice()); },
		async remove(key) { data.delete(key); },
	};
	let order = '';
	const pictureNames = Array.from({length: pictures}, (_, i) => `attachments/p${String(i).padStart(2, '0')}.png`);
	for (const [i, picture] of pictureNames.entries()) { const bytes = new Uint8Array(PNG); bytes[bytes.length - 1] ^= i; remote.set(picture, {rev: `"r${++rev}"`, bytes}); }
	const remoteIndex = emptyIndex(); remoteIndex.folderDeviceId = 'peer';
	for (let i = 0; i < notes; i++) {
		const file = `Note-${String(i).padStart(2, '0')}.md`;
		const body = i < linked ? `# Note ${i}\n\n![p](${pictureNames[i]})\n` : `# Note ${i}\n\nwords only\n`;
		const bytes = te.encode(body);
		order = orderAfter(order);
		remoteIndex.notes[file] = {id: `peer:${i}`, created: now, modified: now, order, pinned: false, colour: '', archived: false, revision: 'sha256:' + sha256Hex(bytes)};
		remote.set(file, {rev: `"r${++rev}"`, bytes});
	}
	data.set('notes.json', te.encode(serializeIndex(index)));
	const starts = [], finished = []; let inFlight = 0, peak = 0;
	const area = (prefix = '') => ({
		place: 'first-pull:remote',
		area: name => area(prefix + name + '/'),
		async list() {
			return [...remote].filter(([k]) => prefix ? k.startsWith(prefix) && !k.slice(prefix.length).includes('/') : !k.includes('/'))
				.map(([k, r]) => ({name: prefix ? k.slice(prefix.length) : k, rev: r.rev, size: r.bytes.length}));
		},
		async get(name) {
			const key = prefix + name, row = remote.get(key);
			if (!row) return null;
			starts.push(key); inFlight++; peak = Math.max(peak, inFlight);
			try { for (let turn = 0; turn < 3; turn++) await new Promise(setImmediate); return {bytes: row.bytes.slice(), rev: row.rev}; }
			finally { inFlight--; finished.push(key); }
		},
		async put(name, bytes, cond) {
			const k = prefix + name, old = remote.get(k);
			if (cond.ifAbsent ? old : !old || old.rev !== cond.ifRev) throw Object.assign(new Error('conflict'), {code: 'conflict'});
			const next = `"r${++rev}"`; remote.set(k, {rev: next, bytes: bytes.slice()}); return {rev: next};
		},
		async remove(name, cond) {
			const k = prefix + name, old = remote.get(k);
			if (old && old.rev !== cond.ifRev) throw Object.assign(new Error('conflict'), {code: 'conflict'});
			return remote.delete(k);
		},
	});
	const folder = createFolder({store: local, shared: false, namespace: () => 'first-pull', clock: () => (now += 1000)});
	return {data, remote, area, folder, starts, finished, peak: () => peak, pictureNames, now: () => now};
}

test('a first sync downloads every note before any picture, then pictures a few at a time', async t => {
	const w = world();
	t.after(() => w.folder.close());
	const session = createPlainSession({folder: w.folder, store: w.area(''), provider: 'webdav', place: 'FirstPull', device: 'phone', now: w.now});
	await session.connect();
	const result = await session.syncNow();
	await session.pause();
	assert.equal(result.state, 'synced');
	const firstMedia = w.starts.findIndex(media), lastNote = w.starts.findLastIndex(name => /\.md$/i.test(name));
	assert.ok(firstMedia > lastNote, 'every note is downloaded before the first picture: ' + w.starts.join(' '));
	assert.ok(w.peak() > 1, 'transfers overlap, got ' + w.peak());
	assert.ok(w.peak() <= 6, 'at most 6 transfers at once, got ' + w.peak());
	for (let i = 0; i < 10; i++) assert.ok(w.data.has(`Note-${String(i).padStart(2, '0')}.md`), 'note ' + i);
	for (const picture of w.pictureNames) assert.deepEqual(w.data.get(picture), w.remote.get(picture).bytes, picture);
	assert.match(td.decode(w.data.get('Note-00.md')), /attachments\/p00\.png/);
});
