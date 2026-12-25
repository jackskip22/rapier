// SPDX-License-Identifier: AGPL-3.0-only
import {createHTTP, jsonBody, providerError, retryAfter, refuse, tokenFor} from './provider-http.mjs';
import {copySource, plainName, plainProbeName, plainIgnoredName, plainFolder, sameBytes, areaName, plainFilesArea} from './plain-store.mjs';
import {plainPoll} from './plain-poll.mjs';
import {createPlainDestination} from './plain-destination.mjs';

const DROPBOX_API_ORIGIN = 'https://api.dropboxapi.com', DROPBOX_CONTENT_ORIGIN = 'https://content.dropboxapi.com';

const MAX_BYTES = 150000000, UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
const conflict = () => Object.assign(new Error('the file changed since it was read; nothing was replaced'), {code: 'conflict'});
const REV = /^[0-9a-f]{9,64}$/i;
const CONTENT_HASH = /^[0-9a-f]{64}$/;
const ID = /^id:[A-Za-z0-9_-]{1,256}$/;
const OPERATION_ID = /^[0-9a-f]{32}$/;
const MARKER = '.rapier-sync';
const asciiJson = value => JSON.stringify(value).replace(/[^\x20-\x7e]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const fold = value => String(value).normalize('NFC').toLowerCase();

export function createDropboxPlainStore(options = {}) { return dropboxPlainStore(options); }

function dropboxPlainStore(options, shared = null) {
	const folder = options.folder;
	if (typeof folder !== 'string' || !folder.startsWith('/') || folder.endsWith('/') || folder.includes('//')) refuse('config', 'choose the Dropbox folder for your files');
	plainFolder(folder, 'choose the Dropbox folder for your files');
	const http = createHTTP({...options, timeoutMs: options.timeoutMs ?? (options.longpoll === true ? 65000 : 30000)}), authorization = tokenFor(options.token, 'dropbox'), lower = folder.toLowerCase();
	let rootId = options.rootId || null;
	const relative = options.relative || '';
	if (rootId !== null && !ID.test(rootId) || relative && !/^\/(?:[^/\\\x00-\x1f\x7f]+\/?)+$/.test(relative)) refuse('config', 'the Dropbox folder identity is not complete');
	const rootPath = () => (shared?.rootId() || rootId) ? (shared?.rootId() || rootId) + relative : folder;
	const errorTag = response => {
		try {
			const error = jsonBody(response).error, tag = error?.['.tag'], sub = error?.[tag];
			return [tag, sub?.['.tag'] ?? sub?.reason?.['.tag'] ?? error?.reason?.['.tag']];
		} catch { return []; }
	};
	const classify = response => {
		let bodySeconds;
		if (response.status === 429 || response.status === 409) { try { bodySeconds = jsonBody(response)?.error?.retry_after; } catch {} }
		if (response.status === 409 && errorTag(response).some(tag => ['too_many_write_operations', 'too_many_requests'].includes(tag))) {
			return {error: providerError('Dropbox', response, 'rate'), delay: retryAfter(response, bodySeconds)};
		}
		return response.status === 429 || response.status >= 500 && response.status !== 507
			? {error: providerError('Dropbox', response, response.status === 429 ? 'rate' : 'server'), delay: retryAfter(response, bodySeconds)} : null;
	};
	async function request(origin, path, args, {body, maxBytes = 4 * 1024 * 1024, safe = true} = {}) {
		const content = origin === DROPBOX_CONTENT_ORIGIN;
		const response = await http.retry(() => http.request(origin + '/2/' + path, {origin, method: 'POST', maxBytes,
			headers: {Authorization: authorization, ...(content ? {'Dropbox-API-Arg': asciiJson(args), ...(body !== undefined ? {'Content-Type': 'application/octet-stream'} : {})} : {'Content-Type': 'application/json'})},
			body: content ? body : JSON.stringify(args)}), classify, safe);
		if (response.status === 409 && errorTag(response).some(tag => ['insufficient_space', 'insufficient_quota'].includes(tag))) throw providerError('Dropbox', response, 'quota');
		if (response.status >= 400 && response.status !== 409) throw providerError('Dropbox', response, response.status === 401 ? 'auth' : response.status === 403 ? 'permission' : response.status === 507 ? 'quota' : response.status === 413 ? 'too_large' : 'provider');
		return response;
	}
	const name = value => plainName(value, {area: relative.slice(1)});
	const noteName = value => { const file = name(value); if (file.toLowerCase() === MARKER) refuse('authority', 'the sync destination marker is not a note'); return file; };
	const moveName = (value, operationId) => typeof operationId === 'string' && OPERATION_ID.test(operationId) && value === '.rapier-case-' + operationId ? value : noteName(value);
	const internalName = (value, expected) => expected === MARKER && typeof value === 'string' && value.toLowerCase() === MARKER
		? value : plainProbeName(value, expected, {area: relative.slice(1)});
	const pathOf = (value, probe) => rootPath() + '/' + internalName(value, probe);
	function fileRow(row, expected, listed = false) {
		if (!row || row['.tag'] !== undefined && row['.tag'] !== 'file' || typeof row.path_lower !== 'string' || fold(row.path_lower) !== fold(lower) + '/' + fold(row.name) || !ID.test(row.id || '') || !REV.test(row.rev || '') || !Number.isSafeInteger(row.size) || row.size < 0) {
			refuse('authority', 'Dropbox returned a file outside the sync folder');
		}
		return {name: listed ? row.name : internalName(row.name, expected), id: row.id, rev: row.rev, size: row.size};
	}
	let resolved = false;
	async function rawIdentity({create = false} = {}) {
		if (resolved) return Object.freeze({id: rootId});
		let response = await request(DROPBOX_API_ORIGIN, 'files/get_metadata', {path: folder, include_deleted: false});
		if (create && !rootId && response.status === 409 && errorTag(response).join('/') === 'path/not_found') {
			const made = await request(DROPBOX_API_ORIGIN, 'files/create_folder_v2', {path: folder, autorename: false});
			if (made.status !== 200 && !(made.status === 409 && errorTag(made).join('/') === 'path/conflict')) throw providerError('Dropbox', made);
			response = await request(DROPBOX_API_ORIGIN, 'files/get_metadata', {path: folder, include_deleted: false});
		}
		if (response.status !== 200) throw providerError('Dropbox', response, 'connection');
		const row = jsonBody(response);
		if (row['.tag'] !== 'folder' || fold(row.path_lower) !== fold(lower) || !ID.test(row.id || '')) refuse('authority', 'dropbox pointed to a different sync folder');
		if (rootId && row.id !== rootId) refuse('connection', 'your dropbox sync folder was replaced. stop syncing, then connect again.');
		rootId = row.id; resolved = true;
		return Object.freeze({id: rootId});
	}
	async function read(file, probe) {
		const response = await request(DROPBOX_CONTENT_ORIGIN, 'files/download', {path: pathOf(file, probe)}, {maxBytes: MAX_BYTES});
		if (response.status === 409 && errorTag(response).join('/') === 'path/not_found') return null;
		if (response.status !== 200) throw providerError('Dropbox', response);
		let meta; try { meta = JSON.parse(response.headers.get('dropbox-api-result')); } catch { refuse('response', 'dropbox sent incomplete file details. try syncing again'); }
		const row = fileRow(meta, file === MARKER ? MARKER : probe);
		if (fold(row.name) !== fold(file) || row.size !== response.bytes.length) refuse('response', 'dropbox sent a different or incomplete file. try syncing again');
		if (file !== MARKER && row.name !== file) refuse('case', 'the file has another spelling and is kept');
		return {bytes: response.bytes, rev: row.rev, name: row.name, id: row.id};
	}
	async function locate(id, {operationId} = {}) {
		if (!ID.test(id || '')) refuse('conditional', 'a rename needs the original file ID');
		await shared.connect();
		const response = await request(DROPBOX_API_ORIGIN, 'files/get_metadata', {path: id, include_deleted: false});
		if (response.status === 409 && errorTag(response).join('/') === 'path/not_found') return null;
		if (response.status !== 200) throw providerError('Dropbox', response);
		const row = fileRow(jsonBody(response), undefined, true);
		if (row.id !== id) refuse('authority', 'dropbox matched another file');
		moveName(row.name, operationId);
		return row;
	}
	async function move(from, to, {id, ifRev, operationId} = {}) {
		if (typeof operationId !== 'string' || !OPERATION_ID.test(operationId) || !ID.test(id || '') || !REV.test(ifRev || '')) refuse('conditional', 'a rename needs its journaled operation and original file revision');
		moveName(from, operationId); moveName(to, operationId);
		await shared.connect(); shared.destination.beginPass();
		try {
			await shared.destination.beforeWrite();
			const source = await locate(id, {operationId});
			if (!source || source.name !== from || source.rev !== ifRev) throw conflict();
			const response = await request(DROPBOX_API_ORIGIN, 'files/move_v2', {from_path: id, to_path: rootPath() + '/' + to, autorename: false}, {safe: false});
			if (response.status === 409) throw conflict();
			if (response.status !== 200) throw providerError('Dropbox', response);
			const row = fileRow(jsonBody(response).metadata, undefined, true);
			if (row.id !== id || row.name !== to) refuse('response', 'Dropbox did not confirm the renamed file');
			return row;
		} finally { shared.destination.endPass(); }
	}
	async function copied(file, bytes, copy) {
		const root = lower.slice(0, lower.length - relative.length), row = shared.rows().get((root + '/' + copy.name).toLowerCase());
		if (row?.['.tag'] !== 'file' || row.rev !== copy.rev || row.size !== bytes.length || !CONTENT_HASH.test(row.content_hash || '')) return null;
		const response = await request(DROPBOX_API_ORIGIN, 'files/copy_v2', {from_path: row.id, to_path: pathOf(file), autorename: false}, {safe: false});
		if (response.status === 409) { if (errorTag(response).slice(0, 2).join('/') === 'to/conflict') throw conflict(); return null; }
		if (response.status !== 200) throw providerError('Dropbox', response);
		const meta = jsonBody(response).metadata, made = fileRow(meta);
		if (fold(made.name) !== fold(file)) refuse('response', 'receipt');
		if (meta.content_hash === row.content_hash && made.size === bytes.length) return {rev: made.rev, id: made.id, same: true};
		return write(file, bytes, {ifRev: made.rev});
	}
	async function write(file, bytes, condition = {}, probe) {
		if (!(bytes instanceof Uint8Array) || bytes.length > MAX_BYTES) refuse('too_large', 'the file exceeds this upload budget; the note is kept');
		const mode = condition.ifAbsent === true ? 'add' : REV.test(condition.ifRev || '') ? {'.tag': 'update', update: condition.ifRev} : refuse('conditional', 'a file is written only as new or over the revision last read');
		if (file !== MARKER) await shared.destination.beforeWrite();
		const copy = copySource(condition), kept = copy && await copied(file, bytes, copy);
		if (kept) return kept;
		let response;
		if (bytes.length > UPLOAD_CHUNK_BYTES) {
			const started = await request(DROPBOX_CONTENT_ORIGIN, 'files/upload_session/start', {close: false}, {body: bytes.subarray(0, UPLOAD_CHUNK_BYTES)});
			if (started.status !== 200) throw providerError('Dropbox', started);
			const sessionId = jsonBody(started)?.session_id;
			if (typeof sessionId !== 'string' || !sessionId) refuse('response', 'dropbox did not start the file upload. try syncing again');
			let offset = UPLOAD_CHUNK_BYTES, retries = 0;
			while (offset < bytes.length) {
				const end = Math.min(offset + UPLOAD_CHUNK_BYTES, bytes.length);
				try {
					const appended = await request(DROPBOX_CONTENT_ORIGIN, 'files/upload_session/append_v2', {cursor: {session_id: sessionId, offset}, close: end === bytes.length}, {body: bytes.subarray(offset, end), safe: false});
					if (appended.status === 409) {
						const correct = jsonBody(appended)?.error?.correct_offset;
						if (Number.isSafeInteger(correct) && correct >= 0 && correct <= bytes.length && ++retries <= 4) { offset = correct; continue; }
						throw providerError('Dropbox', appended);
					}
					if (appended.status !== 200) throw providerError('Dropbox', appended);
					retries = 0; offset = end;
				} catch (error) {
					if (!['network', 'timeout'].includes(error?.code) || ++retries > 4) throw error;
					await http.wait(200 * 2 ** (retries - 1));
					const checkRes = await request(DROPBOX_CONTENT_ORIGIN, 'files/upload_session/append_v2', {cursor: {session_id: sessionId, offset}, close: false}, {body: new Uint8Array(0), safe: false});
					if (checkRes.status === 409 && Number.isSafeInteger(jsonBody(checkRes)?.error?.correct_offset)) offset = jsonBody(checkRes).error.correct_offset;
					else if (checkRes.status !== 200) throw providerError('Dropbox', checkRes);
				}
			}
			response = await request(DROPBOX_CONTENT_ORIGIN, 'files/upload_session/finish', {
				cursor: {session_id: sessionId, offset: bytes.length},
				commit: {path: pathOf(file, probe), mode, autorename: false, strict_conflict: true, mute: true},
			}, {body: new Uint8Array(0), safe: false});
		} else {
			response = await request(DROPBOX_CONTENT_ORIGIN, 'files/upload', {path: pathOf(file, probe), mode, autorename: false, strict_conflict: true, mute: true}, {body: bytes});
		}
		if (response.status === 409 && errorTag(response)[0] === 'path') throw conflict();
		if (response.status !== 200) throw providerError('Dropbox', response);
		const row = fileRow(jsonBody(response), file === MARKER ? MARKER : probe);
		if (fold(row.name) !== fold(file) || row.size !== bytes.length) refuse('response', 'dropbox saved a different file or size than expected. try syncing again');
		return {rev: row.rev};
	}
	async function erase(file, {ifRev} = {}, probe) {
		if (!REV.test(ifRev || '')) refuse('conditional', 'a file is removed only at the revision last read');
		await shared.destination.beforeWrite();
		const response = await request(DROPBOX_API_ORIGIN, 'files/delete_v2', {path: pathOf(file, probe), parent_rev: ifRev});
		if (response.status === 409) { if (errorTag(response).join('/') === 'path_lookup/not_found') return false; throw conflict(); }
		if (response.status !== 200) throw providerError('Dropbox', response);
		return true;
	}
	if (!shared) {
		let rows = new Map(), cursor = null, backoffUntil = 0;
		let restored = false, proof = false;
		const destination = createPlainDestination({disk: options.disk, place: options.place,
			identity: () => ['dropbox', rootId], read: () => read(MARKER), write: (bytes, condition) => write(MARKER, bytes, condition),
			stat: async () => {
				const response = await request(DROPBOX_API_ORIGIN, 'files/get_metadata', {path: pathOf(MARKER), include_deleted: false});
				if (response.status === 409 && errorTag(response).join('/') === 'path/not_found') return null;
				if (response.status !== 200) throw providerError('Dropbox', response);
				const row = fileRow(jsonBody(response), MARKER);
				if (row.name.toLowerCase() !== MARKER) refuse('authority', 'this dropbox folder does not match your connected sync folder');
				return {rev: row.rev};
			}});
		const markerRow = source => source.get(lower + '/' + MARKER);
		const snapshot = (source = rows, next = cursor) => ({cursor: next, rows: [...source], proof: true});
		function listingRow(row) {
			const path = row?.path_lower;
			if (typeof path !== 'string' || !fold(path).startsWith(fold(lower) + '/') || path !== path.toLowerCase() ||
				path.slice(lower.length + 1).split('/').some(part => !part || part === '.' || part === '..' || /[\\\x00-\x1f\x7f]/.test(part)) ||
				!['file', 'folder', 'deleted'].includes(row['.tag'])) refuse('authority', 'Dropbox returned a file outside the sync folder');
			const leaf = row.name;
			if (typeof leaf !== 'string' || fold(path.split('/').at(-1)) !== fold(leaf) || row['.tag'] === 'file' && (!REV.test(row.rev || '') || !Number.isSafeInteger(row.size) || row.size < 0)) refuse('listing', 'dropbox sent incomplete file details. try syncing again');
			return path;
		}
		async function restore() {
			if (restored) return;
			const saved = await destination.cursor();
			if (saved) {
				try {
					if (saved.proof !== true || !Array.isArray(saved.rows) || saved.cursor !== null && (typeof saved.cursor !== 'string' || !saved.cursor) || saved.cursor === null && saved.rows.length) throw new Error('snapshot');
					const staged = new Map();
					for (const pair of saved.rows) {
						if (!Array.isArray(pair) || pair.length !== 2 || pair[0] !== listingRow(pair[1]) || pair[1]['.tag'] === 'deleted' || staged.has(pair[0])) throw new Error('snapshot');
						staged.set(pair[0], pair[1]);
					}
					if (saved.cursor && markerRow(staged)?.['.tag'] !== 'file') throw new Error('snapshot');
					rows = staged; cursor = saved.cursor; proof = true;
				} catch {   }
			}
			restored = true;
		}
		const refresh = async () => {
			await connect();
			http.check();
			let notificationReset = false;
			if (cursor && options.longpoll === true && Date.now() >= backoffUntil) {
				const origin = 'https://notify.dropboxapi.com';
				const response = await http.request(origin + '/2/files/list_folder/longpoll', {origin, method: 'POST',
					headers: {'Content-Type': 'application/json'}, body: JSON.stringify({cursor, timeout: 30})});
				if (response.status === 409 && errorTag(response)[0] === 'reset') notificationReset = true;
				else {
				if (response.status !== 200) throw providerError('Dropbox', response);
				const answer = jsonBody(response);
				if (typeof answer.changes !== 'boolean' || answer.backoff !== undefined && (!Number.isFinite(answer.backoff) || answer.backoff < 0)) refuse('cursor', 'Dropbox returned an incomplete change notification');
				backoffUntil = Date.now() + (answer.backoff || 0) * 1000;
				if (!answer.changes) return;
				}
			}
			let next = notificationReset ? null : cursor, staged = notificationReset ? new Map() : new Map(rows), reset = notificationReset, gone = false;
			const seen = new Set();
			for (let pages = 0; pages <= 1000; pages++) {
				const response = next
					? await request(DROPBOX_API_ORIGIN, 'files/list_folder/continue', {cursor: next})
					: await request(DROPBOX_API_ORIGIN, 'files/list_folder', {path: rootPath(), recursive: true, include_deleted: true, limit: 2000});
				if (response.status === 409 && errorTag(response)[0] === 'reset' && next && !reset) {
					staged = new Map(); next = null; reset = true; seen.clear(); continue;
				}
				if (response.status !== 200) throw providerError('Dropbox', response);
				const page = jsonBody(response);
				if (!Array.isArray(page.entries) || typeof page.has_more !== 'boolean' || typeof page.cursor !== 'string' || !page.cursor) refuse('listing', 'Dropbox returned no complete listing');
				for (const row of page.entries) {
					if (typeof row?.path_lower === 'string' && fold(row.path_lower) === fold(lower) && ['folder', 'deleted'].includes(row['.tag'])) { if (gone = row['.tag'] === 'deleted') staged.clear(); continue; }
					const path = listingRow(row);
					if (row['.tag'] === 'deleted') {
						for (const key of staged.keys()) if (key === path || key.startsWith(path + '/')) staged.delete(key);
					} else { gone = false; staged.set(path, row); }
				}
				if (!page.has_more) {
					if (gone) refuse('missing_root', 'the connected Dropbox folder is missing');
					if (admitted) {
						await destination.check(markerRow(staged));
						await destination.save(snapshot(staged, page.cursor));
					}
					http.check(); rows = staged; cursor = page.cursor; return;
				}
				if (page.cursor === next || seen.has('cursor:' + page.cursor)) refuse('cursor', 'dropbox did not finish checking for changes. try syncing again');
				seen.add('cursor:' + page.cursor); next = page.cursor;
			}
			refuse('cursor', 'dropbox did not finish listing the folder. try syncing again');
		};
		let ready = null, admitted = false;
		const connect = () => {
			ready ??= (async () => {
				destination.beginPass();
				try {
				await rawIdentity({create: false});
				await destination.connect();
				await restore();
				if (proof) { admitted = true; return true; }
				const file = '.rapier-plain-check-' + crypto.randomUUID();
				const original = new Uint8Array([0, 13, 10]), changed = new Uint8Array([255, 10, 0]);
				const unsafe = () => refuse('conditional', 'Dropbox did not prove conditional writes and removal');
				let current = await write(file, original, {ifAbsent: true}, file), expected = original;
				const unchanged = async () => {
					const back = await read(file, file);
					if (!back || back.rev !== current.rev || !sameBytes(back.bytes, expected)) unsafe();
				};
				const refused = async run => {
					try { await run(); } catch (error) { if (error.code !== 'conflict') throw error; await unchanged(); return; }
					unsafe();
				};
				await unchanged();
				await refused(() => write(file, changed, {ifAbsent: true}, file));
				const stale = current.rev;
				current = await write(file, changed, {ifRev: stale}, file); expected = changed;
				if (current.rev === stale) unsafe();
				await unchanged();
				await refused(() => write(file, original, {ifRev: stale}, file));
				await refused(() => erase(file, {ifRev: stale}, file));
				if (!await erase(file, {ifRev: current.rev}, file) || await read(file, file) !== null) unsafe();
				await destination.save(snapshot());
				proof = true; admitted = true;
				return true;
				} finally { destination.endPass(); }
			})();
			ready.catch(() => { ready = null; });
			return ready.then(value => { destination.place; return value; });
		};
		const destinationIdentity = async ({create = false} = {}) => {
			await rawIdentity({create: create && options.place == null});
			await destination.connect({create}); await connect();
			return Object.freeze({id: rootId, marker: destination.marker, storePlace: destination.place});
		};
		shared = {poll: plainPoll(refresh), rows: () => rows, rootId: () => rootId, admitted: () => admitted, destinationIdentity, destination, connect,
			markerRows: () => { const row = markerRow(rows); return row?.['.tag'] === 'file' ? [{name: row.name, rev: row.rev, size: row.size}] : []; }};
	}
	const child = value => dropboxPlainStore({...options, folder: folder + '/' + value, rootId, relative: relative + '/' + value}, shared);
	const store = {
		caseInsensitive: true, caseRenameTemp: true, locate, move,
		pause: http.pause, connect: shared.connect,
		async beginPoll() {
			await shared.connect();
			shared.destination.beginPass();
			try { await shared.poll.begin(); } catch (error) { shared.destination.endPass(); throw error; }
		},
		endPoll() { shared.poll.end(); shared.destination.endPass(); },
		destinationIdentity: shared.destinationIdentity,
		markerRows: shared.markerRows,
		get place() {
			if (!shared.admitted()) refuse('connection', 'connect the dropbox folder first.');
			const root = JSON.parse(shared.destination.place);
			return JSON.stringify([...root.slice(0, -1), ...relative.toLowerCase().split('/').filter(Boolean), root.at(-1)]);
		},
		area: value => value === 'files' ? files ??= plainFilesArea(store, {at: parts => child(parts.join('/')), list: nested}) : child(['.rapier/history', '.rapier/removed'].includes(value) ? value : noteName(value)),
		async list() {
			http.check(); await shared.poll.read(); http.check();
			return [...shared.rows().values()].filter(row => row['.tag'] === 'file' && row.name.toLowerCase() !== MARKER && !plainIgnoredName(row.name) && fold(row.path_lower.slice(0, row.path_lower.lastIndexOf('/'))) === fold(lower)).map(row => fileRow(row, undefined, true));
		},
		async get(file) { noteName(file); await shared.connect(); return read(file); },
		async put(file, bytes, condition = {}) {
			noteName(file); await shared.connect(); shared.destination.beginPass();
			try { return await write(file, bytes, condition); } finally { shared.destination.endPass(); }
		},
		async remove(file, condition = {}) {
			noteName(file); await shared.connect(); shared.destination.beginPass();
			try { return await erase(file, condition); } finally { shared.destination.endPass(); }
		},
	};
	let files = null;
	async function nested() {
		http.check(); await shared.poll.read(); http.check();
		const rows = [...shared.rows().values()], names = new Map(rows.filter(row => row['.tag'] === 'folder').map(row => [row.path_lower, row.name])), base = fold(lower) + '/';
		return rows.flatMap(row => {
			if (row['.tag'] !== 'file' || !fold(row.path_lower).startsWith(base)) return [];
			const parts = row.path_lower.slice(lower.length + 1).split('/'), path = parts.map((part, at) => at === parts.length - 1 ? row.name : names.get(lower + '/' + parts.slice(0, at + 1).join('/')) || part).join('/');
			return areaName(path, 'files') ? [{name: path, id: row.id, rev: row.rev, size: row.size}] : [];
		});
	}
	return Object.freeze(store);
}
