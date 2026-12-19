// SPDX-License-Identifier: AGPL-3.0-only
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {mkdir, readdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {BroadcastChannel} from 'node:worker_threads';
import {createFolder} from '../notes/folder.mjs';
import {emptyIndex, serializeIndex} from '../notes/model.mjs';
import {memoryPlainStore} from '../notes/sync-plain.mjs';

export function diskOwner(t, id) {
	const root = mkdtempSync(join(tmpdir(), 'rapier-first-pull-'));
	writeFileSync(join(root, 'notes.json'), serializeIndex(emptyIndex()));
	const sender = new BroadcastChannel(root), receiver = new BroadcastChannel(root);
	const store = {
		async read(key) {
			try { return new Uint8Array(await readFile(join(root, key))); }
			catch (error) { if (error.code === 'ENOENT') return null; throw error; }
		},
		async write(key, bytes) {
			const path = join(root, key);
			await mkdir(dirname(path), {recursive: true});
			const staged = path + '.tmp-' + crypto.randomUUID();
			await writeFile(staged, bytes); await rename(staged, path);
		},
		async list(prefix = '') {
			try { return (await readdir(join(root, prefix), {withFileTypes: true})).filter(row => row.isFile()).map(row => row.name); }
			catch (error) { if (error.code === 'ENOENT') return []; throw error; }
		},
		remove: key => rm(join(root, key), {force: true}),
	};
	const folder = createFolder({store, shared: false, channel: sender, namespace: () => id, clock: () => 1700000000000});
	t.after(async () => {
		const index = JSON.parse(readFileSync(join(root, 'notes.json'), 'utf8'));
		const notes = Object.fromEntries(Object.entries(index.notes).filter(([, row]) => !row.trashed).map(([name, row]) =>
			[name, {text: readFileSync(join(root, name), 'utf8'), order: row.order, pinned: row.pinned, colour: row.colour, category: row.category || ''}]));
		t.diagnostic(JSON.stringify({folder: id, notes, sections: index.sections}));
		sender.close(); receiver.close();
		await rm(root, {recursive: true, force: true});
	});
	return {
		folder, text: name => readFileSync(join(root, name), 'utf8'),
		onArrival(name, act) {
			const done = Promise.withResolvers();
			const arrived = ({data}) => {
				if (data.type !== 'rapier-notes-commit' || !data.changed.includes(name)) return;
				receiver.removeEventListener('message', arrived);
				Promise.resolve().then(act).then(done.resolve, done.reject);
			};
			receiver.addEventListener('message', arrived);
			done.promise.catch(() => {});
			return done.promise;
		},
	};
}

export function countedProvider(t) {
	const cloud = memoryPlainStore(), calls = {list: 0, get: 0, put: 0, remove: 0};
	function observe(store) {
		const result = {...store};
		for (const key of Object.keys(calls)) result[key] = (...args) => { calls[key]++; return store[key](...args); };
		if (store.area) result.area = name => observe(store.area(name));
		return result;
	}
	t.after(() => t.diagnostic(JSON.stringify({provider: calls, notes: Object.fromEntries([...cloud.files]
		.filter(([name]) => name.endsWith('.md')).map(([name, row]) => [name, new TextDecoder().decode(row.bytes)]))})));
	return {...cloud, store: observe(cloud.store), counts: () => ({...calls})};
}

export async function recordPull(t, device, session, cloud, pass) {
	const index = JSON.parse(new TextDecoder().decode(await device.folder.store.read('notes.json')));
	const row = index.notes['First.md'];
	const state = session.status();
	t.diagnostic(JSON.stringify({pass, state: state.state, attention: state.attention, first: row && {
		pinned: row.pinned, colour: row.colour, category: row.category || '', order: row.order,
	}, sections: index.sections, providerCalls: cloud.counts()}));
}
