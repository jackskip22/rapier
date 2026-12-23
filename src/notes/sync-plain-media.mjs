// SPDX-License-Identifier: AGPL-3.0-only
import {isFilePath, filePaths, relinkFiles} from './note-files.mjs';
import {sha256State} from '../kit/ledger/hash.mjs';
import {lockedSyncBoundary} from './sync-state.mjs';
import {exactBytes} from './integrity.mjs';
import {manifestName, parseCanonical, serializeManifest, bindMedia} from './history.mjs';

const hex = bytes => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
const digest = async bytes => bytes instanceof Uint8Array && bytes.byteLength < 65536 ? (() => { const h = sha256State(); h.update(bytes); return h.finish(); })() : hex(await crypto.subtle.digest('SHA-256', bytes));
const MAX_BYTES = 150000000;
const stale = () => Object.assign(new Error('this file or note changed: read both versions again before choosing.'), {code: 'media_stale'});
const td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const mediaPath = path => { if (!isFilePath(path)) throw stale(); };
async function identity(bytes) {
	if (!(bytes instanceof Uint8Array) || bytes.length > MAX_BYTES) throw stale();
	return {hash: await digest(bytes), size: bytes.length};
}
const sameContent = (a, b) => a?.hash === b?.hash && a?.size === b?.size;

export async function plainMediaChoice({folder, store, file, id, path, guard = () => {}}) {
	const privacy = await lockedSyncBoundary(folder, guard); guard = privacy.guard;
	mediaPath(path);
	if (!await privacy.allows(file) || !await privacy.allows(path) || typeof store.area !== 'function') throw stale();
	const note = await folder.readCanonical({file, id});
	if (note.index.notes[file]?.trashed || !filePaths(note.text, file).includes(path)) throw stale();
	await guard();
	const local = await identity(await folder.store.read(path)), remote = await store.area('files').get(path);
	if (!remote || typeof remote.rev !== 'string' || !remote.rev) throw stale();
	const other = await identity(remote.bytes);
	if (sameContent(local, other)) throw stale();
	await guard();
	return {kind: 'media', file, id: note.id, digest: note.digest, ledger: note.ledger.sha256, path, local, remote: {...other, rev: remote.rev}};
}

export async function resolvePlainMedia({folder, store, choice, guard = () => {}, now = Date.now, publishCopy = null}) {
	choice = structuredClone(choice);
	if (!['local', 'remote'].includes(choice.version)) throw stale();
	const {file, id, path} = choice; mediaPath(path);
	const dir = path.slice(0, path.lastIndexOf('/') + 1), name = path.slice(dir.length);
	const privacy = await lockedSyncBoundary(folder, guard); guard = privacy.guard;
	if (!await privacy.allows(file) || !await privacy.allows(path) || typeof store.area !== 'function') throw stale();
	const remote = store.area('files');
	const matches = current => current.id === id && current.digest === choice.digest && current.ledger === choice.ledger &&
		sameContent(current.local, choice.local) && sameContent(current.remote, choice.remote) && current.remote.rev === choice.remote.rev;
	if (!matches(await plainMediaChoice({folder, store, file, id, path, guard}))) throw stale();
	const localBytes = await folder.store.read(path), remoteFile = await remote.get(path);
	if (!sameContent(await identity(localBytes), choice.local) || !remoteFile || remoteFile.rev !== choice.remote.rev ||
		!sameContent(await identity(remoteFile.bytes), choice.remote)) throw stale();
	const extension = /\.[a-z0-9]{1,24}$/i.exec(name)?.[0] || '';
	const copies = Object.fromEntries(['local', 'remote'].map(version => [version, dir + 'sync-' + choice[version].hash + extension]));
	const stem = name.slice(0, name.length - extension.length).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const held = new RegExp('^' + stem + ' \\(conflict \\d{4}-\\d{2}-\\d{2}(?: [0-9a-f]{12})?\\)' + extension.replace('.', '\\.') + '$');
	const beside = (await folder.store.list('files')).filter(at => at.startsWith(dir) && held.test(at.slice(dir.length))).sort(), reuse = {};
	const started = await folder.store.read(copies.local) != null || await folder.store.read(copies.remote) != null;
	for (const version of started ? [] : ['local', 'remote']) {
		for (const leaf of beside) {
			if (Object.values(reuse).includes(leaf) || !await privacy.allows(leaf)) continue;
			if (!sameContent(await identity(await folder.store.read(leaf)), choice[version])) continue;
			const there = await remote.get(leaf);
			if (there && sameContent(await identity(there.bytes), choice[version])) { reuse[version] = leaf; break; }
		}
	}
	if (reuse.local && reuse.remote) Object.assign(copies, reuse);
	for (const [version, bytes] of [['local', localBytes], ['remote', remoteFile.bytes]]) {
		const kept = copies[version];
		await guard();
		if (!await privacy.allows(kept)) throw stale();
		let here = await folder.store.read(kept);
		if (here == null) { await folder.createFiles([{path: kept, bytes}], {guard}); here = await folder.store.read(kept); }
		if (!sameContent(await identity(here), choice[version])) throw stale();
		if (publishCopy) await publishCopy(kept, bytes);
		let there = await remote.get(kept);
		if (!there) {
			if (publishCopy) throw stale();
			await guard();
			try { await remote.put(kept, bytes, {ifAbsent: true}); }
			catch (error) { if (error?.code !== 'conflict') throw error; }
			there = await remote.get(kept);
		}
		if (!there || !sameContent(await identity(there.bytes), choice[version])) throw stale();
	}
	const selected = copies[choice.version];
	const admit = async () => {
		await guard();
		if (!sameContent(await identity(await folder.store.read(path)), choice.local)) throw stale();
		for (const version of ['local', 'remote']) {
			if (!sameContent(await identity(await folder.store.read(copies[version])), choice[version])) throw stale();
			const got = await remote.get(copies[version]);
			if (!got || !sameContent(await identity(got.bytes), choice[version])) throw stale();
		}
		const got = await remote.get(path);
		if (!got || got.rev !== choice.remote.rev || !sameContent(await identity(got.bytes), choice.remote)) throw stale();
		await guard();
	};
	await admit();
	const lease = await folder.owner.acquire(folder.scope);
	try {
		let next;
		const result = await lease.transact(async ({index, bodies}) => {
			const bytes = bodies.get(file), entry = index.notes[file];
			if (!bytes || entry?.id !== id || entry.trashed || entry.canonicalHistory !== choice.ledger || await digest(bytes) !== choice.digest) throw stale();
			const current = td.decode(bytes);
			if (!filePaths(current, file).includes(path)) throw stale();
			next = relinkFiles(current, file, new Map([[path, selected]]));
			if (next === current) throw stale();
			const plan = await folder.planCanonicalChange(index, {file, current, next, operation: 'notes.sync.media', now: now(), wholeReferences: true});
			const history = plan.writes.find(row => row.file === 'history/' + manifestName(id));
			const proof = parseCanonical(history?.bytes, {noteId: id, text: next, now: now()});
			proof.manifest.media = bindMedia(proof.ledger, proof.manifest.media, path, choice.local.hash, text => filePaths(text, file));
			proof.manifest.media = bindMedia(proof.ledger, proof.manifest.media, selected, choice[choice.version].hash, text => filePaths(text, file));
			history.bytes = exactBytes(serializeManifest(proof.manifest));
			return {kind: 'sync-media-choice', index, writes: [{file, bytes: exactBytes(next), expectedDigest: choice.digest}, ...plan.writes], canonical: plan.canonical};
		}, {bodies: [file], admissionGuard: admit});
		if (result.dropped?.includes(file) || td.decode(await folder.store.read(file)) !== next) throw stale();
		const proof = parseCanonical(await folder.store.read('history/' + manifestName(id)), {noteId: id, text: next, now: now()});
		const act = proof.ledger.records.at(-1)?.transaction;
		if (act?.operation !== 'notes.sync.media' || result.index.notes[file]?.canonicalHistory !== proof.ledger.sha256) throw stale();
		return {...result, file, id, text: next, digest: proof.ledger.head.sha256, ledger: proof.ledger, act, media: {...copies, selected}};
	} finally { await lease.release(); }
}
