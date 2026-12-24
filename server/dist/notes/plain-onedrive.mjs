// SPDX-License-Identifier: AGPL-3.0-only
import {createHTTP, jsonBody, providerError, retryAfter, byteCount, refuse, fail, tokenFor, providerId, oneDriveUploadPlace} from './provider-http.mjs';
import {copySource, plainConflict, plainName, plainProbeName, plainIgnoredName, plainBytes, plainFolder, sameBytes, areaName, plainFilesArea} from './plain-store.mjs';
import {plainPoll} from './plain-poll.mjs';
import {createPlainDestination} from './plain-destination.mjs';

const ONEDRIVE_API_ORIGIN = 'https://graph.microsoft.com';
const DRIVE = ONEDRIVE_API_ORIGIN + '/v1.0/me/drive';
const MAX_BYTES = 250000000, SIMPLE_UPLOAD_LIMIT = 4 * 1024 * 1024, SESSION_CHUNK_BYTES = 25 * 320 * 1024;
const FIELDS = 'id,name,size,file,folder,parentReference,eTag,remoteItem,deleted';
const MARKER = '.rapier-sync';
const COPY_WAIT_MS = 60000;
const fold = value => String(value).normalize('NFC').toLowerCase();
const OPERATION_ID = /^[0-9a-f]{32}$/;
const item = id => DRIVE + '/items/' + encodeURIComponent(id);
const validRevision = rev => typeof rev === 'string' && (/^"[\x21\x23-\x7e\x80-\xff]*"(?![\s\S])/.test(rev) || /^[A-Za-z0-9+/=_.{}!~:-]{1,256}$/.test(rev));

export function createOneDrivePlainStore(options = {}) { return oneDrivePlainStore(options); }

function oneDrivePlainStore(options, shared = null) {
	const path = plainFolder(options.folder, 'choose a folder inside Apps/Rapier');
	const http = createHTTP(options), authorization = tokenFor(options.token, 'onedrive');
	const contentArea = () => shared ? path.slice(shared.path.length).join('/') : '';
	const noteName = value => { const file = plainName(value, {area: contentArea()}); if (file.toLowerCase() === MARKER) refuse('authority', 'that file is reserved for sync'); return file; };
	const classify = response => response.status === 429 || response.status >= 500 && response.status !== 507
		? {error: providerError('OneDrive', response, response.status === 429 ? 'rate' : 'server'), delay: retryAfter(response)} : null;
	async function request(url, init = {}, safe = true) {
		const response = await http.retry(() => http.request(url, {...init, origin: ONEDRIVE_API_ORIGIN, headers: {Authorization: authorization, ...init.headers}}), classify, safe);
		if (response.status >= 400 && ![404, 409, 410, 412].includes(response.status)) throw providerError('OneDrive', response, response.status === 401 ? 'auth' : response.status === 403 ? 'permission' : response.status === 507 ? 'quota' : response.status === 413 ? 'too_large' : 'provider');
		return response;
	}
	let folderId = null, driveId = null;
	async function folder(create = true) {
		if (folderId) return folderId;
		let response, parent;
		if (options.parent) {
			const root = await options.parent(); parent = providerId(root.id); driveId = providerId(root.driveId);
		} else {
			response = await request(DRIVE + '/special/approot?$select=' + FIELDS);
			if (response.status !== 200) throw providerError('OneDrive', response);
			const app = jsonBody(response);
			parent = providerId(app.id); driveId = app.parentReference?.driveId || null;
		}
		for (const name of options.parent ? (options.subPath || [path.at(-1)]) : path) {
			const address = item(parent) + ':/' + encodeURIComponent(name) + '?$select=' + FIELDS;
			response = await request(address);
			if (response.status === 404) {
				if (!create) refuse('missing_root', 'the connected OneDrive folder is missing; reconnect before creating another folder');
				if (options.parent) await shared.destination.beforeWrite();
				response = await request(item(parent) + '/children', {method: 'POST', headers: {'Content-Type': 'application/json'},
					body: JSON.stringify({name, folder: {}, '@microsoft.graph.conflictBehavior': 'fail'})}, false);
				if (response.status === 409) response = await request(address);
			}
			if (![200, 201].includes(response.status)) throw providerError('OneDrive', response);
			const row = jsonBody(response);
			if (!row.folder || row.remoteItem || row.deleted || row.parentReference?.id !== parent || typeof row.name !== 'string' || fold(row.name) !== fold(name)) refuse('authority', 'onedrive pointed to a folder outside your sync folder');
			if (driveId && row.parentReference.driveId !== driveId) refuse('authority', 'onedrive pointed to a folder on another drive');
			driveId ||= row.parentReference.driveId || null;
			parent = providerId(row.id);
		}
		return folderId = parent;
	}
	const internalName = (value, expected) => expected === MARKER && typeof value === 'string' && value.toLowerCase() === MARKER
		? value : plainProbeName(value, expected, {area: contentArea()});
	function fileRow(row, parent, expected, listed = false) {
		if (!row || !row.file || row.folder || row.remoteItem || row.deleted || row.parentReference?.id !== parent || driveId && row.parentReference.driveId !== driveId) refuse('authority', 'onedrive pointed to a file outside the sync folder');
		if (!validRevision(row.eTag)) refuse('response', 'onedrive sent an unreadable file version. try syncing again');
		return {name: listed ? row.name : internalName(row.name, expected), rev: row.eTag, size: byteCount(row.size), id: providerId(row.id)};
	}
	const byName = (parent, file, probe) => item(parent) + ':/' + encodeURIComponent(internalName(file, probe));
	const isDownloadHost = url => !!url && url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash &&
		(/^(?:[a-z0-9-]+\.)+files\.1drv\.com$/.test(url.hostname) || /^[a-z0-9-]+\.sharepoint\.com$/.test(url.hostname) || /^[a-z0-9-]+\.microsoftpersonalcontent\.com$/.test(url.hostname));
	function downloadURL(value) {
		const url = URL.parse(value); if (!url) refuse('authority', 'onedrive did not supply a file link. try syncing again');
		if (!isDownloadHost(url)) refuse('authority', 'onedrive pointed to an unknown site outside microsoft. nothing was sent there');
		return url;
	}
	const uploadURL = value => { const url = URL.parse(value); return oneDriveUploadPlace(url) ? url : downloadURL(value); };
	async function fileRequest(url, init = {}) {
		let response = await http.request(url.href, {...init, origin: url.origin});
		if (response.status === 401) {
			if (oneDriveUploadPlace(url)) throw providerError('OneDrive', response, 'server');
			response = await http.request(url.href, {...init, origin: url.origin, headers: {...init.headers, Authorization: authorization}});
			if (response.status === 401) throw providerError('OneDrive', response, 'auth');
		}
		return response;
	}
	const downloadClassify = r => r.status === 429 || r.status >= 500
		? {error: fail(r.status === 429 ? 'rate' : 'server', 'OneDrive refused the download for now; notes are kept'), delay: retryAfter(r)} : null;
	const downloadFromUrl = url => http.retry(() => fileRequest(url, {maxBytes: MAX_BYTES}), downloadClassify);
	async function downloadByContent(id) {
		const endpoint = item(id) + '/content';
		let res;
		try {
			res = await request(endpoint, {manualRedirects: true, maxBytes: MAX_BYTES, inspect: r => r.status === 200});
		} catch (error) {
			if (error?.code !== 'redirect' || error.opaqueRedirect !== true) throw error;
			const followed = await http.retry(() => http.request(endpoint, {
				origin: ONEDRIVE_API_ORIGIN, headers: {Authorization: authorization},
				followRedirectTo: isDownloadHost, maxBytes: MAX_BYTES,
			}), classify, true);
			if (followed.status === 401 && followed.redirected && followed.url) {
				const retryUrl = downloadURL(followed.url);
				const authed = await http.retry(() => http.request(retryUrl.href, {
					origin: retryUrl.origin, maxBytes: MAX_BYTES, headers: {Authorization: authorization},
				}), downloadClassify);
				if (authed.status === 401) throw providerError('OneDrive', authed, 'auth');
				return authed;
			}
			if (followed.status >= 400 && ![404, 409, 410, 412].includes(followed.status)) {
				throw providerError('OneDrive', followed, followed.status === 401 ? 'auth' : followed.status === 403 ? 'permission' : followed.status === 507 ? 'quota' : followed.status === 413 ? 'too_large' : 'provider');
			}
			return followed;
		}
		if (res.status >= 300 && res.status < 400) {
			return downloadFromUrl(downloadURL(res.headers.get('location')));
		}
		return res;
	}
	async function read(file, probe) {
		const parent = await folder();
		const response = await request(byName(parent, file, probe));
		if (response.status === 404) return null;
		if (response.status !== 200) throw providerError('OneDrive', response);
		const meta = jsonBody(response), row = fileRow(meta, parent, file === MARKER ? MARKER : probe);
		if (fold(row.name) !== fold(file) || row.size > MAX_BYTES) refuse('response', 'onedrive sent another file or one too large');
		if (file !== MARKER && row.name !== file) refuse('case', 'the file has another spelling and is kept');
		const rawUrl = meta['@microsoft.graph.downloadUrl'] !== undefined && meta['@microsoft.graph.downloadUrl'] !== null && meta['@microsoft.graph.downloadUrl'] !== ''
			? meta['@microsoft.graph.downloadUrl'] : meta['@content.downloadUrl'];
		const download = rawUrl !== undefined && rawUrl !== null && rawUrl !== ''
			? await downloadFromUrl(downloadURL(rawUrl)) : await downloadByContent(row.id);
		if (download.status !== 200 || download.bytes.length !== row.size) throw fail('download_unconfirmed', 'OneDrive did not supply the whole file; the next sync asks again');
		const checked = await request(byName(parent, file, probe) + '?$select=' + FIELDS);
		if (checked.status !== 200) refuse('busy', 'the file changed while it was read');
		const after = fileRow(jsonBody(checked), parent, file === MARKER ? MARKER : probe);
		if (after.id !== row.id || (file === MARKER ? after.name.toLowerCase() !== row.name.toLowerCase() : after.name !== row.name) || after.rev !== row.rev || after.size !== row.size)
			refuse('busy', 'the file changed while it was read');
		return {bytes: download.bytes, rev: row.rev, name: row.name, id: row.id};
	}
	async function locate(id) {
		providerId(id); await shared.connect();
		const parent = await folder(false), response = await request(item(id) + '?$select=' + FIELDS);
		if (response.status === 404) return null;
		if (response.status !== 200) throw providerError('OneDrive', response);
		const row = fileRow(jsonBody(response), parent, undefined, true);
		if (row.id !== id) refuse('authority', 'onedrive matched another file');
		noteName(row.name);
		return row;
	}
	async function move(from, to, {id, ifRev, operationId} = {}) {
		if (typeof operationId !== 'string' || !OPERATION_ID.test(operationId) || !validRevision(ifRev)) refuse('conditional', 'a rename needs its journaled operation and original file revision');
		providerId(id); noteName(from); noteName(to);
		await shared.connect(); shared.destination.beginPass();
		try {
			await shared.destination.beforeWrite();
			const source = await locate(id, {operationId});
			if (!source || source.name !== from || source.rev !== ifRev) throw plainConflict();
			const response = await request(item(id), {method: 'PATCH', headers: {'Content-Type': 'application/json', 'If-Match': ifRev}, body: JSON.stringify({name: to})}, false);
			if ([404, 409, 412].includes(response.status)) throw plainConflict();
			if (response.status !== 200) throw providerError('OneDrive', response);
			const row = fileRow(jsonBody(response), await folder(false), undefined, true);
			if (row.id !== id || row.name !== to) refuse('response', 'onedrive did not confirm the renamed file');
			return row;
		} finally { shared.destination.endPass(); }
	}
	async function copied(file, bytes, copy, parent) {
		if (bytes.length <= SIMPLE_UPLOAD_LIMIT || !copy.id) return null;
		const id = providerId(copy.id);
		const hashes = row => { const found = row?.file?.hashes || {}; return found.quickXorHash || found.sha256Hash || found.sha1Hash || null; };
		const asked = await request(item(id) + '?$select=' + FIELDS); if (asked.status !== 200) return null;
		const source = jsonBody(asked);
		if (source.id !== id || source.eTag !== copy.rev || source.size !== bytes.length || !hashes(source)) return null;
		const started = await request(item(id) + '/copy?' + new URLSearchParams({'@microsoft.graph.conflictBehavior': 'fail'}), {method: 'POST', headers: {'Content-Type': 'application/json'},
			body: JSON.stringify({parentReference: {...(driveId ? {driveId} : {}), id: parent}, name: file})}, false);
		if (started.status !== 202) return null;
		for (let waited = 0, step = 500; waited < COPY_WAIT_MS; waited += step, step = Math.min(step * 2, 5000)) {
			await http.wait(step);
			const answer = await request(byName(parent, file) + '?$select=' + FIELDS);
			if (answer.status === 404) continue;
			if (answer.status !== 200) return null;
			const value = jsonBody(answer), row = fileRow(value, parent);
			if (row.size !== bytes.length || !hashes(value)) continue;
			if (hashes(value) !== hashes(source)) throw plainConflict();
			return {rev: row.rev, id: row.id, same: true};
		}
		return null;
	}
	async function write(file, bytes, condition = {}, probe) {
		plainBytes(bytes, MAX_BYTES);
		const parent = await folder();
		const createNew = condition.ifAbsent === true;
		if (!createNew && !validRevision(condition.ifRev)) refuse('conditional', 'a file is written only as new or over the eTag last read');
		if (file !== MARKER) await shared.destination.beforeWrite();
		const copy = copySource(condition), kept = copy && await copied(file, bytes, copy, parent);
		if (kept) return kept;
		let response;
		if (createNew && bytes.length > SIMPLE_UPLOAD_LIMIT) {
			const initRes = await request(byName(parent, file, probe) + ':/createUploadSession', {
				method: 'POST',
				headers: {'Content-Type': 'application/json', ...(createNew ? {} : {'If-Match': condition.ifRev})},
				body: JSON.stringify({item: {'@microsoft.graph.conflictBehavior': createNew ? 'fail' : 'replace'}}),
			}, false);
			if (!createNew && initRes.status === 404 || initRes.status === 409 || initRes.status === 412) throw plainConflict();
			if (initRes.status !== 200) throw providerError('OneDrive', initRes);
			const uploadUrl = uploadURL(jsonBody(initRes)?.uploadUrl);
			let offset = 0, retries = 0;
			while (offset < bytes.length) {
				const end = Math.min(offset + SESSION_CHUNK_BYTES, bytes.length);
				try {
					response = await fileRequest(uploadUrl, {
						method: 'PUT',
						headers: {'Content-Range': `bytes ${offset}-${end - 1}/${bytes.length}`},
						body: bytes.subarray(offset, end),
					});
					if (response.status === 429 || response.status >= 500) throw fail('server', 'OneDrive chunk refused', {delay: retryAfter(response)});
				} catch (error) {
					if (!['network', 'timeout', 'server'].includes(error?.code) || ++retries > 4) throw error;
					await http.wait(Math.max(error.delay || 0, 200 * 2 ** (retries - 1)));
					const probeRes = await fileRequest(uploadUrl);
					if (probeRes.status === 404 || probeRes.status === 409 || probeRes.status === 412) throw plainConflict();
					if (probeRes.status !== 200) throw providerError('OneDrive', probeRes);
					const nextMatch = /^(\d+)-/.exec(jsonBody(probeRes)?.nextExpectedRanges?.[0] || '');
					if (!nextMatch) refuse('upload_unconfirmed', 'OneDrive did not report resumable upload progress');
					offset = Number(nextMatch[1]);
					continue;
				}
				retries = 0;
				if (response.status === 202) {
					const nextMatch = /^(\d+)-/.exec(jsonBody(response)?.nextExpectedRanges?.[0] || '');
					const next = nextMatch ? Number(nextMatch[1]) : end;
					if (next <= offset) refuse('upload_unconfirmed', 'OneDrive did not advance the upload session');
					offset = next;
				} else if (response.status === 200 || response.status === 201) {
					offset = bytes.length;
				} else if (response.status === 409 || response.status === 412 || !createNew && response.status === 404) {
					throw plainConflict();
				} else throw providerError('OneDrive', response, 'upload_unconfirmed');
			}
		} else if (createNew) {
			response = await request(byName(parent, file, probe) + ':/content?' + new URLSearchParams({'@microsoft.graph.conflictBehavior': 'fail'}), {method: 'PUT', headers: {'Content-Type': 'text/markdown'}, body: bytes}, false);
		} else {
			response = await request(byName(parent, file, probe) + ':/content', {method: 'PUT', headers: {'Content-Type': 'text/markdown', 'If-Match': condition.ifRev}, body: bytes}, false);
			if (response.status === 404) throw plainConflict();
		}
		if (response.status === 409 || response.status === 412) throw plainConflict();
		if (![200, 201].includes(response.status)) throw providerError('OneDrive', response);
		if (bytes.length <= SIMPLE_UPLOAD_LIMIT && createNew && response.status !== 201) refuse('conditional', 'OneDrive did not confirm a new file');
		const row = fileRow(jsonBody(response), parent, file === MARKER ? MARKER : probe);
		if (fold(row.name) !== fold(file) || row.size !== bytes.length) refuse('response', 'onedrive saved a different file or size than expected. try syncing again');
		return {rev: row.rev};
	}
	async function erase(file, {ifRev} = {}, probe) {
		if (!validRevision(ifRev)) refuse('conditional', 'a file is removed only at the eTag last read');
		const parent = await folder();
		await shared.destination.beforeWrite();
		const response = await request(byName(parent, file, probe), {method: 'DELETE', headers: {'If-Match': ifRev}}, false);
		if (response.status === 404) return false;
		if (response.status === 412 || response.status === 409) throw plainConflict();
		if (response.status !== 204 && response.status !== 200) throw providerError('OneDrive', response);
		return true;
	}
	if (!shared) {
		let rows = new Map(), deltaLink = null;
		let restored = false, proof = false;
		const destination = createPlainDestination({disk: options.disk, place: options.place,
			identity: () => ['onedrive', driveId, folderId], read: () => read(MARKER), write: (bytes, condition) => write(MARKER, bytes, condition),
			stat: async () => {
				const parent = await folder(false), response = await request(byName(parent, MARKER) + '?$select=' + FIELDS);
				if (response.status === 404) return null;
				if (response.status !== 200) throw providerError('OneDrive', response);
				const row = fileRow(jsonBody(response), parent, MARKER);
				if (row.name.toLowerCase() !== MARKER) refuse('authority', 'this onedrive folder does not match your connected sync folder');
				return {rev: row.rev};
			}});
		const markerRow = source => {
			const markers = [...source.values()].filter(row => row.file && row.parentReference?.id === folderId && row.name.toLowerCase() === MARKER);
			if (markers.length > 1) refuse('listing', 'onedrive listed a duplicate sync folder file');
			return markers[0] ? {name: markers[0].name, rev: markers[0].eTag, size: markers[0].size} : null;
		};
		const snapshot = (source = rows, next = deltaLink) => ({deltaLink: next, rows: [...source], proof: true});
		const link = (value, parent) => {
			const url = URL.parse(value); if (!url) refuse('cursor', 'onedrive did not finish checking for changes. try syncing again');
			let path = ''; try { path = decodeURIComponent(url.pathname); } catch {   }
			const own = new RegExp('^/v1\\.0/(?:me/drive|drives/[A-Za-z0-9_.!:-]+)/items/' + parent.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/delta(?:\\(token=\'[^\'/]*\'\\))?$', 'i');
			const drive = /^\/v1\.0\/(?:me\/drive|drives\/[A-Za-z0-9_.!:-]+)(?:\/root)?\/delta(?:\(token='?[^'/)]*'?\))?$/i;
			if (url.origin !== ONEDRIVE_API_ORIGIN || url.username || url.password || url.hash || !(own.test(path) || drive.test(path))) refuse('cursor', 'onedrive pointed outside the sync folder while listing changes');
			return url.href;
		};
		function listingRow(row) {
			const id = providerId(row?.id);
			if (row.remoteItem || row.deleted || !!row.folder === !!row.file || !row.parentReference?.id || driveId && row.parentReference.driveId && row.parentReference.driveId !== driveId) refuse('authority', 'onedrive pointed to a file outside the sync folder');
			if (typeof row.name !== 'string') refuse('listing', 'onedrive listed a file without a name');
			providerId(row.parentReference.id);
			if (row.file) { if (!validRevision(row.eTag)) refuse('listing', 'onedrive listed a file without a readable version'); byteCount(row.size); }
			return id;
		}
		async function restore() {
			if (restored) return;
			const saved = await destination.cursor();
			if (saved) {
				try {
					if (saved.proof !== true || !Array.isArray(saved.rows) || saved.deltaLink !== null && (typeof saved.deltaLink !== 'string' || !saved.deltaLink) || saved.deltaLink === null && saved.rows.length) throw new Error('snapshot');
					const next = saved.deltaLink === null ? null : link(saved.deltaLink, folderId), staged = new Map(), names = new Set();
					for (const pair of saved.rows) {
						if (!Array.isArray(pair) || pair.length !== 2 || pair[0] !== listingRow(pair[1]) || pair[0] === folderId || staged.has(pair[0])) throw new Error('snapshot');
						const name = pair[1].parentReference.id + '/' + fold(pair[1].name);
						if (names.has(name)) throw new Error('snapshot'); names.add(name); staged.set(pair[0], pair[1]);
					}
					if (next && !markerRow(staged)) throw new Error('snapshot');
					rows = staged; deltaLink = next; proof = true;
				} catch {   }
			}
			restored = true;
		}
		const refresh = async () => {
			await connect();
			const parent = await folder(), initial = item(parent) + '/delta?$select=' + FIELDS;
			let address = deltaLink || initial, staged = deltaLink ? new Map(rows) : new Map(), reset = false;
			const seen = new Set();
			for (let pages = 0; pages <= 1000; pages++) {
				if (seen.has(address)) refuse('cursor', 'onedrive did not finish checking for changes. try syncing again'); seen.add(address);
				const response = await request(address);
				if (response.status === 410 && deltaLink && !reset) { address = initial; staged = new Map(); reset = true; seen.clear(); continue; }
				if (response.status !== 200) throw providerError('OneDrive', response);
				const page = jsonBody(response);
				if (!Array.isArray(page.value) || !!page['@odata.nextLink'] === !!page['@odata.deltaLink']) refuse('listing', 'onedrive did not send a complete folder list. try syncing again');
				for (const row of page.value) {
					const id = providerId(row?.id);
					if (row.deleted) {
						if (id === parent) refuse('missing_root', 'the connected OneDrive folder is missing');
						staged.delete(id); continue;
					}
					if (id === parent) continue;
					listingRow(row);
					staged.set(id, row);
				}
				if (page['@odata.nextLink']) { address = link(page['@odata.nextLink'], parent); continue; }
				const next = link(page['@odata.deltaLink'], parent);
				if (deltaLink && !reset && [...staged.values()].some(row => row.parentReference.id !== parent && !staged.get(row.parentReference.id)?.folder)) {
					address = initial; staged = new Map(); reset = true; seen.clear(); continue;
				}
				if (admitted) {
					await destination.check(markerRow(staged));
					await destination.save(snapshot(staged, next));
				}
				http.check(); rows = staged; deltaLink = next; return;
			}
			refuse('cursor', 'onedrive did not finish listing the folder. try syncing again');
		};
		let ready = null, admitted = false;
		const connect = () => {
			ready ??= (async () => {
				destination.beginPass();
				try {
				await folder(false); providerId(driveId);
				await destination.connect();
				await restore();
				if (proof) { admitted = true; return true; }
				const file = '.rapier-plain-check-' + crypto.randomUUID();
				const original = new Uint8Array([0, 13, 10]), changed = new Uint8Array([255, 10, 0]);
				const unsafe = () => refuse('conditional', 'OneDrive did not prove conditional writes and removal');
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
				for (const ifRev of [stale, '"rapier-check-' + crypto.randomUUID() + '"']) {
					await refused(() => write(file, original, {ifRev}, file));
					await refused(() => erase(file, {ifRev}, file));
				}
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
			await folder(create && options.place == null); providerId(driveId);
			await destination.connect({create}); await connect();
			return Object.freeze({driveId, id: folderId, marker: destination.marker, storePlace: destination.place});
		};
		shared = {poll: plainPoll(refresh), rows: () => rows, root: folder, connect, path, destinationIdentity, destination,
			admitted: () => admitted,
			identity: () => admitted ? {driveId, id: folderId} : null,
			markerRows: () => { const row = markerRow(rows); return row ? [row] : []; }};
	}
	const child = sub => oneDrivePlainStore({...options, folder: [...path, ...sub].join('/'), subPath: sub, parent: async () => ({id: await folder(), driveId})}, shared);
	const store = {
		caseInsensitive: true, locate, move,
		pause: http.pause, connect: shared.connect,
		async beginPoll() {
			await shared.connect();
			shared.destination.beginPass();
			try { await shared.poll.begin(); } catch (error) { shared.destination.endPass(); throw error; }
		},
		endPoll() { shared.poll.end(); shared.destination.endPass(); },
		get place() {
			const root = shared.identity();
			if (!root) refuse('connection', 'connect the onedrive folder first.');
			const binding = JSON.parse(shared.destination.place);
			return JSON.stringify([...binding.slice(0, -1), ...path.slice(shared.path.length).map(part => part.toLowerCase()), binding.at(-1)]);
		},
		destinationIdentity: shared.destinationIdentity,
		markerRows: shared.markerRows,
		area: name => name === 'files' ? files ??= plainFilesArea(store, {at: child, list: nested}) : child(['.rapier/history', '.rapier/removed'].includes(name) ? name.split('/') : [noteName(name)]),
		async list() {
			http.check(); await shared.poll.read(); http.check();
			let parent;
			if (options.parent) {
				const root = await options.parent(); driveId = root.driveId;
				let cur = root.id;
				for (const seg of options.subPath || [path.at(-1)]) {
					const matches = [...shared.rows().values()].filter(row => row.folder && row.parentReference?.id === cur && fold(row.name) === fold(seg));
					if (matches.length > 1) refuse('listing', 'onedrive listed one folder twice');
					cur = matches[0]?.id || null;
					if (!cur) { folderId = null; return []; }
				}
				folderId = cur;
				parent = folderId;
			} else parent = await folder();
			const seen = new Set(), out = [];
			for (const row of shared.rows().values()) {
				if (row.folder || row.name.toLowerCase() === MARKER || plainIgnoredName(row.name) || row.parentReference?.id !== parent) continue;
				const file = fileRow(row, parent, undefined, true), key = fold(file.name);
				if (seen.has(key)) refuse('listing', 'onedrive listed one file twice'); seen.add(key);
				out.push(file);
			}
			return out;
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
		const root = await shared.root(), rows = shared.rows();
		const pathOf = row => {
			const parts = [row.name];
			for (let parent = row.parentReference?.id, depth = 0; parent !== root; depth++) {
				const above = rows.get(parent); if (!above?.folder || depth > 16) return null;
				parts.unshift(above.name); parent = above.parentReference?.id;
			}
			return parts.length > 1 ? parts.join('/') : null;
		};
		return [...rows.values()].flatMap(row => {
			const path = row.file && pathOf(row);
			return path && areaName(path, 'files') ? [{name: path, rev: row.eTag, size: byteCount(row.size), id: providerId(row.id)}] : [];
		});
	}
	return Object.freeze(store);
}

