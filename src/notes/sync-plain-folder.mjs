// SPDX-License-Identifier: AGPL-3.0-only
import {createPlainSession} from './sync-plain-session.mjs';
import {deviceLabel} from './sync-device.mjs';
import {createFolderPlainStore} from './plain-folder.mjs';
import {createProviderMetadata} from './sync-provider-metadata.mjs';
import {readSyncState} from './sync-state.mjs';

const fail = (code, message) => Object.assign(new Error(message), {code});

export function folderHandleStore({indexedDB = globalThis.indexedDB, scope = ''} = {}) {
	if (!indexedDB?.open) return null;
	const dbName = 'rapier-sync-folder' + (scope ? ':' + scope : '');
	const table = 'handles', key = 'folder';
	const open = () => new Promise((resolve, reject) => {
		const req = indexedDB.open(dbName, 1);
		req.onupgradeneeded = () => req.result.createObjectStore(table);
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error);
	});
	const run = (mode, act) => open().then(db => new Promise((resolve, reject) => {
		const tx = db.transaction(table, mode), req = act(tx.objectStore(table));
		tx.oncomplete = () => { db.close(); resolve(req.result); };
		tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
	}));
	return Object.freeze({
		get: () => run('readonly', store => store.get(key)),
		set: handle => run('readwrite', store => store.put(handle, key)),
		clear: () => run('readwrite', store => store.delete(key)),
	});
}

export function createPlainFolderSession({
	folder,
	scope = '',
	handles = folderHandleStore({scope}),
	pick = typeof globalThis.showDirectoryPicker === 'function'
		? opts => globalThis.showDirectoryPicker(opts)
		: null,
	now = Date.now,
	personal = null,
} = {}) {
	if (!folder) throw fail('config', 'a plain-files sync needs the notes folder.');
	const meta = createProviderMetadata({folder, provider: 'folder'});
	const device = () => /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(folder.deviceId || '') && folder.deviceId !== 'files' ? folder.deviceId : 'rapier';
	let cachedHandle = null, running = null, activeStore = null, activePlain = null, epoch = 0;
	let handoffs = Promise.resolve();

	const active = ticket => {
		if (ticket !== epoch) throw fail('cancelled', 'sync stopped. your notes are safe here.');
	};
	const once = fn => {
		if (running) throw fail('busy', 'let the current sync finish.');
		const ticket = epoch;
		const task = Promise.resolve().then(() => { active(ticket); return fn(ticket); });
		running = task.finally(() => { running = null; activeStore = null; activePlain = null; });
		return running;
	};

	async function keptHandle() {
		if (cachedHandle?.kind === 'directory') return cachedHandle;
		try {
			const loaded = await handles?.get();
			if (loaded?.kind === 'directory') {
				cachedHandle = loaded;
				return loaded;
			}
		} catch {}
		return null;
	}

	async function queryHandlePermission(handle, mode = 'readwrite') {
		if (!handle) return 'prompt';
		if (typeof handle.queryPermission !== 'function') return 'granted';
		try { return await handle.queryPermission({mode}); }
		catch { return 'prompt'; }
	}

	async function savedFolder() {
		const saved = (await readSyncState(folder)).plain;
		return saved?.provider === 'folder' ? saved : null;
	}

	async function sessionFor(saved, handle, ticket, interactive = false) {
		const store = createFolderPlainStore({
			handle,
			disk: meta.disk,
			place: saved.binding?.storePlace,
			interactive,
		});
		activeStore = store;
		await store.connect();
		active(ticket);
		const plain = createPlainSession({
			folder,
			personal,
			store,
			provider: 'folder',
			place: saved.place,
			device: saved.device || device(),
			deviceLabel: deviceLabel(),
			now,
			guard: () => active(ticket),
			connectionId: saved.connectionId,
			binding: saved.binding,
		});
		activePlain = plain;
		return plain;
	}

	function localOnlySession(saved, ticket) {
		const storePlace = saved.binding?.storePlace || JSON.stringify(['folder', saved.place, '0'.repeat(32)]);
		const plain = createPlainSession({
			folder,
			personal,
			store: {place: storePlace, pause: () => Promise.resolve()},
			provider: 'folder',
			place: saved.place,
			device: saved.device || device(),
			now,
			guard: () => active(ticket),
			connectionId: saved.connectionId,
			binding: saved.binding,
		});
		return plain;
	}

	async function stop() {
		epoch++;
		await Promise.allSettled([
			Promise.resolve().then(() => activeStore?.pause?.()),
			Promise.resolve().then(() => activePlain?.pause?.()),
			running ? running.catch(() => {}) : Promise.resolve(),
		]);
	}

	return Object.freeze({
		busy: () => Boolean(running),
		async status() {
			const saved = await savedFolder();
			const handle = saved ? await keptHandle() : null;
			const permission = handle ? await queryHandlePermission(handle, 'readwrite') : 'prompt';
			return Object.freeze({
				connection: saved ? {provider: 'folder', place: saved.place, connectionId: saved.connectionId} : null,
				handleHeld: Boolean(handle),
				permission,
				busy: Boolean(running),
			});
		},
		async requestAccess() {
			const handle = await keptHandle();
			if (!handle) return 'prompt';
			if (typeof handle.requestPermission !== 'function') return 'granted';
			return handle.requestPermission({mode: 'readwrite'});
		},
		handoffLocal() {
			const ticket = epoch;
			const work = async () => {
				const saved = await savedFolder();
				active(ticket);
				if (!saved) return {queued: false, state: 'saved'};
				for (;;) {
					active(ticket);
					if (running) { await running.catch(() => {}); continue; }
					return once(async innerTicket => {
						const current = await savedFolder();
						active(innerTicket);
						if (!current || current.connectionId !== saved.connectionId) throw fail('connection', 'the plain-files connection changed.');
						return localOnlySession(current, innerTicket).handoffLocal();
					});
				}
			};
			const task = handoffs.then(work, work);
			handoffs = task.catch(() => {});
			return task;
		},
		connect({handle: givenHandle, onProgress = null} = {}) {
			return once(async ticket => {
				let handle = givenHandle || null;
				if (!handle) {
					if (typeof pick !== 'function') throw fail('capability', 'this browser cannot open a folder for sync.');
					try { handle = await pick({id: 'rapier-notes-sync', mode: 'readwrite'}); }
					catch (error) {
						if (error?.name === 'AbortError') throw fail('cancelled', 'sync stopped. your notes are safe here.');
						throw error;
					}
				}
				active(ticket);
				if (!handle || handle.kind !== 'directory') throw fail('collection', 'choose a folder, not a file.');
				if (typeof handle.queryPermission === 'function') {
					let perm = await handle.queryPermission({mode: 'readwrite'});
					if (perm !== 'granted' && typeof handle.requestPermission === 'function') perm = await handle.requestPermission({mode: 'readwrite'});
					if (perm !== 'granted') throw fail('permission', 'allow access to the folder to keep syncing.');
				}
				active(ticket);
				const store = createFolderPlainStore({handle, disk: meta.disk, interactive: true});
				activeStore = store;
				const binding = await store.destinationIdentity({create: true});
				active(ticket);
				await store.connect();
				active(ticket);
				cachedHandle = handle;
				try { await handles?.set(handle); } catch {}
				const placeName = String(handle.name || 'Rapier Notes').replace(/[\x00-\x1f\x7f]/g, '').trim() || 'Rapier Notes';
				const plain = createPlainSession({
					folder,
					personal,
					store,
					provider: 'folder',
					place: placeName,
					device: device(),
					deviceLabel: deviceLabel(),
					now,
					guard: () => active(ticket),
					binding,
				});
				activePlain = plain;
				await plain.connect();
				active(ticket);
				return plain.syncNow({onProgress});
			});
		},
		async pending() {
			const saved = await savedFolder();
			return saved ? localOnlySession(saved, epoch).pending() : {notes: 0, pictures: 0, recordings: 0, files: 0, removals: 0, bytes: 0, total: 0};
		},
		syncNow({interactive = false, handle: givenHandle, onProgress = null} = {}) {
			return once(async ticket => {
				const saved = await savedFolder();
				active(ticket);
				if (!saved) throw fail('connection', 'connect this folder to its plain files first.');
				if (givenHandle?.kind === 'directory') {
					cachedHandle = givenHandle;
					try { await handles?.set(givenHandle); } catch {}
				}
				const handle = givenHandle || await keptHandle();
				active(ticket);
				if (!handle) throw fail('permission', 'choose the sync folder again to keep syncing.');
				return (await sessionFor(saved, handle, ticket, interactive)).syncNow({onProgress});
			});
		},
		async conflicts() {
			const saved = await savedFolder();
			return saved ? localOnlySession(saved, epoch).conflicts() : [];
		},
		mediaChoice(target) {
			target = structuredClone(target);
			return once(async ticket => {
				const saved = await savedFolder();
				active(ticket);
				if (!saved) throw fail('connection', 'connect this folder to its plain files first.');
				const handle = await keptHandle();
				if (!handle) throw fail('permission', 'choose the sync folder again to keep syncing.');
				return (await sessionFor(saved, handle, ticket, true)).mediaChoice(target);
			});
		},
		resolve(choice) {
			choice = structuredClone(choice);
			return once(async ticket => {
				const saved = await savedFolder();
				active(ticket);
				if (!saved) throw fail('connection', 'connect this folder to its plain files first.');
				if (choice.kind !== 'media') return localOnlySession(saved, ticket).resolve(choice);
				const handle = await keptHandle();
				if (!handle) throw fail('permission', 'choose the sync folder again to keep syncing.');
				return (await sessionFor(saved, handle, ticket, true)).resolve(choice);
			});
		},
		async forget() {
			await stop();
			const saved = await savedFolder();
			if (saved) await localOnlySession(saved, epoch).forget({connectionId: saved.connectionId});
			cachedHandle = null;
			try { await handles?.clear(); } catch {}
			for (const key of await meta.disk.keys()) await meta.disk.delete(key);
		},
		pause: stop,
		async lock() {
			await stop();
			const saved = await savedFolder();
			if (saved) await localOnlySession(saved, epoch).lock();
		},
		syncHistory(options = {}) {
			return once(async ticket => {
				const saved = await savedFolder();
				active(ticket);
				if (!saved) throw fail('connection', 'connect this folder to its plain files first.');
				const handle = await keptHandle();
				active(ticket);
				if (!handle) throw fail('permission', 'choose the sync folder again to keep syncing.');
				return (await sessionFor(saved, handle, ticket, false)).syncHistory(options);
			});
		},
		readNoteHistory(options = {}) {
			return once(async ticket => {
				const saved = await savedFolder();
				active(ticket);
				if (!saved) throw fail('connection', 'connect this folder to its plain files first.');
				const handle = await keptHandle();
				active(ticket);
				if (!handle) throw fail('permission', 'choose the sync folder again to keep syncing.');
				return (await sessionFor(saved, handle, ticket, true)).readNoteHistory(options);
			});
		},
		restoreNoteHistoryMedia(options = {}) {
			return once(async ticket => {
				const saved = await savedFolder();
				active(ticket);
				if (!saved) throw fail('connection', 'connect this folder to its plain files first.');
				const handle = await keptHandle();
				active(ticket);
				if (!handle) throw fail('permission', 'choose the sync folder again to keep syncing.');
				return (await sessionFor(saved, handle, ticket, true)).restoreNoteHistoryMedia(options);
			});
		},
		removedNotes(options = {}) {
			return once(async ticket => {
				const saved = await savedFolder();
				active(ticket);
				if (!saved) throw fail('connection', 'connect this folder to its plain files first.');
				const handle = await keptHandle();
				active(ticket);
				if (!handle) throw fail('permission', 'choose the sync folder again to keep syncing.');
				return (await sessionFor(saved, handle, ticket, false)).removedNotes(options);
			});
		},
		restoreRemovedNote(target) {
			target = structuredClone(target);
			return once(async ticket => {
				const saved = await savedFolder();
				active(ticket);
				if (!saved) throw fail('connection', 'connect this folder to its plain files first.');
				const handle = await keptHandle();
				active(ticket);
				if (!handle) throw fail('permission', 'choose the sync folder again to keep syncing.');
				return (await sessionFor(saved, handle, ticket, true)).restoreRemovedNote(target);
			});
		},
	});
}
