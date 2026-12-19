// SPDX-License-Identifier: AGPL-3.0-only
import {createFolder} from '../notes/folder.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {readSyncStateBytes} from '../notes/sync-state.mjs';
import {addAttachmentLine} from '../notes/attachments.mjs';
import {sha256} from '../notes/integrity.mjs';
import {CARDS_FILE} from '../notes/sync-plain-cards.mjs';

const td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
let nextReplicaId = 0;

export async function replica({disk, store, now = () => 1700000000000}) {
	const idTag = 'dev-' + (++nextReplicaId);
	const bytesStore = {
		async read(key) {
			const v = await disk.get(key);
			return v == null ? null : new Uint8Array(v).slice();
		},
		async list(prefix = '') {
			return (await disk.keys())
				.filter(k => prefix ? k.startsWith(prefix + '/') && !k.slice(prefix.length + 1).includes('/') : !k.includes('/'))
				.map(k => prefix ? k.slice(prefix.length + 1) : k);
		},
		async write(key, value) { await disk.put(key, new Uint8Array(value).slice()); },
		async remove(key) { await disk.delete(key); },
		async removeThumbnails() {},
		async stat(key) {
			const v = await disk.get(key);
			return v == null ? null : {size: v.byteLength ?? v.length};
		},
	};

	let folder = null, session = null, statusCache = {state: 'saved', attention: []};

	async function refreshStatus(held = [], waitingHint = false) {
		const {state} = await readSyncStateBytes(bytesStore);
		const plain = state.plain;
		let index = {notes: {}, conflicts: []};
		const rawIndex = await bytesStore.read('notes.json');
		if (rawIndex) try { index = JSON.parse(new TextDecoder().decode(rawIndex)); } catch {}
		const unresolved = (index.conflicts || []).filter(row => !row.resolvedBy).map(row => ({
			name: Object.keys(index.notes || {}).find(f => index.notes[f]?.id === row.path?.[1]) || 'note',
			reason: 'conflict',
		}));
		const attention = [...held.map(h => ({name: h.name, reason: h.why || 'held'})), ...unresolved];
		if (attention.length) {
			statusCache = {state: 'attention', attention};
			return;
		}
		const entries = Object.entries(index.notes || {});
		const liveNotes = entries.filter(([, e]) => !e.trashed);
		const trashedIds = new Set(entries.filter(([, e]) => e.trashed).map(([, e]) => e.id));
		const attNames = (await bytesStore.list('attachments')).filter(a => a !== CARDS_FILE);
		if (!plain?.syncedAt) {
			statusCache = {state: waitingHint ? 'waiting' : 'saved', attention: []};
			return;
		}
		const base = plain.base || {}, media = plain.media || {};
		let dirty = waitingHint;
		for (const [file, e] of liveNotes) {
			const b = base[e.id];
			const revHash = /^sha256:([0-9a-f]{64})$/.exec(e.revision || '')?.[1];
			if (!b || b.name !== file || b.hash !== revHash) { dirty = true; break; }
		}
		if (!dirty) for (const id of Object.keys(base)) {
			if (trashedIds.has(id) || !liveNotes.some(([, e]) => e.id === id)) { dirty = true; break; }
		}
		if (!dirty) for (const name of attNames) {
			const p = 'attachments/' + name, b = media[p];
			const raw = await bytesStore.read(p);
			if (!b || !raw || await sha256(raw) !== b.hash) { dirty = true; break; }
		}
		if (!dirty) for (const p of Object.keys(media)) {
			if (p.startsWith('attachments/') && !attNames.includes(p.slice(12))) { dirty = true; break; }
		}
		statusCache = {state: dirty ? 'waiting' : 'synced', attention: []};
	}

	async function open() {
		folder?.close();
		let seq = 0;
		folder = createFolder({store: bytesStore, shared: false, clock: now, namespace: () => idTag + '-' + (++seq)});
		let device = idTag;
		const rawIndex = await bytesStore.read('notes.json');
		if (rawIndex) try {
			const parsed = JSON.parse(new TextDecoder().decode(rawIndex));
			if (parsed.folderDeviceId) device = parsed.folderDeviceId;
		} catch {}
		const {state} = await readSyncStateBytes(bytesStore);
		const place = store.place || state.plain?.place || 'Notes';
		session = createPlainSession({
			folder, store, provider: 'cloudflare', place,
			device: state.plain?.device || device, cards: false, now,
		});
		await refreshStatus([]);
	}

	await open();

	return {
		async save(name, bytes) {
			const text = td.decode(bytes);
			const {index} = await folder.read();
			const entry = index.notes[name];
			if (entry && !entry.trashed) {
				const cur = await bytesStore.read(name);
				await folder.save({file: name, id: entry.id, expectedDigest: await sha256(cur), text});
			} else if (entry && entry.trashed) {
				const cur = await bytesStore.read(name);
				const {state} = await readSyncStateBytes(bytesStore);
				if (state.plain?.base?.[entry.id]) {
					await folder.save({file: name, id: entry.id, expectedDigest: await sha256(cur), text});
				} else {
					await folder.trash({files: [name], mode: 'confirmed', expected: new Map([[name, {id: entry.id, trashed: true, digest: await sha256(cur)}]])});
					await folder.create(text, name);
				}
			} else {
				await folder.create(text, name);
			}
			await refreshStatus([]);
		},
		async remove(name) {
			if (name.startsWith('attachments/')) {
				const file = name.slice('attachments/'.length);
				const rev = await folder.reviewAttachmentDeletion(file);
				await folder.deleteAttachment(rev, {confirmed: true});
			} else {
				const {index} = await folder.read();
				if (index.notes[name] && !index.notes[name].trashed) await folder.mark([name]);
			}
			await refreshStatus([]);
		},
		async rename(from, to) {
			const {index} = await folder.read();
			const trashedDest = index.notes[to];
			if (trashedDest?.trashed) {
				const {state} = await readSyncStateBytes(bytesStore);
				if (!state.plain?.base?.[trashedDest.id]) {
					const curDest = await bytesStore.read(to);
					await folder.trash({files: [to], mode: 'confirmed', expected: new Map([[to, {id: trashedDest.id, trashed: true, digest: await sha256(curDest)}]])});
				}
			}
			const fresh = (await folder.read()).index.notes[from];
			const cur = await bytesStore.read(from);
			await folder.rename({file: from, id: fresh.id, expectedDigest: await sha256(cur), wanted: to});
			await refreshStatus([]);
		},
		async attach(note, file, bytes) {
			const made = await folder.createAttachment(file, bytes);
			const {index} = await folder.read();
			const entry = index.notes[note];
			const cur = await bytesStore.read(note);
			const next = addAttachmentLine(td.decode(cur), {name: made.name, label: file});
			await folder.save({file: note, id: entry.id, expectedDigest: await sha256(cur), text: next});
			await refreshStatus([]);
		},
		async sync() {
			try {
				const {state} = await readSyncStateBytes(bytesStore);
				if (!state.plain) await session.connect();
				const res = await session.syncNow();
				const held = [...(res?.held || []), ...(res?.media?.held || []), ...(res?.cards?.held || [])];
				await refreshStatus(held);
			} catch (err) {
				try { await refreshStatus([], true); } catch {}
				throw err;
			}
		},
		status() { return statusCache; },
		async files() {
			const {index} = await folder.read();
			const out = {};
			for (const [file, entry] of Object.entries(index.notes || {})) {
				if (!entry.trashed) {
					const b = await bytesStore.read(file);
					if (b) out[file] = b;
				}
			}
			for (const a of await bytesStore.list('attachments')) {
				if (a === CARDS_FILE) continue;
				const b = await bytesStore.read('attachments/' + a);
				if (b) out['attachments/' + a] = b;
			}
			return out;
		},
		async restart() { await open(); },
	};
}
