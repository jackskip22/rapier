// SPDX-License-Identifier: AGPL-3.0-only
import {createHTTP, jsonBody, providerError, retryAfter, pinnedURL, byteCount, refuse, tokenFor, providerId} from './provider-http.mjs';
import {sha256State} from '../kit/ledger/hash.mjs';
import {copySource, plainConflict, plainName, plainProbeName, plainIgnoredName, plainBytes, plainFolder, sameBytes, areaName as nameIn, plainFilePath, plainFilesArea} from './plain-store.mjs';
import {plainPoll} from './plain-poll.mjs';

const DRIVE_API_ORIGIN = 'https://www.googleapis.com';
const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
const FILES = DRIVE_API_ORIGIN + '/drive/v3/files';
const UPLOAD = DRIVE_API_ORIGIN + '/upload/drive/v3/files';
const CONDITIONAL_FILES = DRIVE_API_ORIGIN + '/drive/v2/files';
const CONDITIONAL_UPLOAD = DRIVE_API_ORIGIN + '/upload/drive/v2/files';
const FOLDER = 'application/vnd.google-apps.folder';
const MAX_BYTES = 150000000;
const MULTIPART_LIMIT = 5 * 1024 * 1024;
const MARKER = '.rapier-sync';
const OPERATION = /^[a-f0-9]{32}$/;
const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal: true});
const digest = async bytes => bytes instanceof Uint8Array && bytes.byteLength < 65536 ? (() => { const h = sha256State(); h.update(bytes); return h.finish(); })() : [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('');
const randomId = () => [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('');
const reserved = name => name === MARKER || name.startsWith('.rapier-plain-check-');
const personName = (name, area) => { plainName(name, {area}); if (reserved(name)) refuse('authority', 'sync metadata is not a person\'s file'); return name; };
const FIELDS = 'id,name,mimeType,parents,size,trashed,headRevisionId,version,appProperties,createdTime';
const CONDITIONAL_FIELDS = 'id,title,mimeType,parents(id),fileSize,labels(trashed),headRevisionId,version,etag';
const ETAG = /^"[^"\x00-\x20\x7f]{1,512}"$/;
const REVISION = /^(?=.{1,256}$)[A-Za-z0-9_-]{1,256}:(?:0|[1-9][0-9]{0,19})$/;
const REPLACEMENT_UNVERIFIED = 'Drive conditional replacement is unverified; the note is kept';
const TRASH_UNVERIFIED = 'Drive conditional trash is unverified; the file is kept';
const RESTORE_UNVERIFIED = 'Drive conditional restore is unverified; the file is kept';
const quote = value => "'" + value.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
const revision = row => {
	if (typeof row.version !== 'string' || !/^(?:0|[1-9][0-9]{0,19})$/.test(row.version)) refuse('response', 'Drive returned incomplete file metadata');
	const rev = providerId(row.id) + ':' + row.version;
	if (!REVISION.test(rev)) refuse('response', 'Drive returned incomplete file metadata');
	return rev;
};

export function createDrivePlainStore(options = {}) {
	return drivePlainStore(options);
}

function drivePlainStore(options, parentFolder = null, shared = null) {
	const path = parentFolder && ['.rapier/history', '.rapier/removed'].includes(options.folder) ? options.folder.split('/') : plainFolder(options.folder, 'choose a folder name');
	const areaName = parentFolder ? path.join('/') : '';
	const http = shared?.http || createHTTP(options), authorization = tokenFor(options.token, 'drive');
	const driveReasons = response => { try { return (jsonBody(response)?.error?.errors || []).map(e => e?.reason); } catch { return []; } };
	const classify = response => {
		const rate = response.status === 429 || response.status === 403 && driveReasons(response).some(r => ['rateLimitExceeded', 'userRateLimitExceeded'].includes(r));
		return rate || response.status >= 500 && response.status !== 507 ? {error: providerError('Google Drive', response, rate ? 'rate' : 'server'), delay: retryAfter(response)} : null;
	};
	async function request(url, init = {}, safe = true) {
		const response = await http.retry(() => http.request(url, {...init, origin: DRIVE_API_ORIGIN, headers: {Authorization: authorization, ...init.headers}}), classify, safe);
		if (response.status === 403 && driveReasons(response).some(r => ['storageQuotaExceeded', 'teamDriveFileLimitExceeded', 'numChildrenInNonRootLimitExceeded'].includes(r))) throw providerError('Google Drive', response, 'quota');
		if (response.status >= 400 && ![400, 404, 409, 410, 412].includes(response.status)) throw providerError('Google Drive', response, response.status === 401 ? 'auth' : response.status === 403 ? 'permission' : response.status === 507 ? 'quota' : response.status === 413 ? 'too_large' : 'provider');
		return response;
	}
	async function search(q) {
		const out = [], seen = new Set(); let token = null;
		for (let pages = 0; ; pages++) {
			const query = new URLSearchParams({q, spaces: 'drive', corpora: 'user', pageSize: '1000', fields: `nextPageToken,incompleteSearch,files(${FIELDS})`});
			if (token) query.set('pageToken', token);
			const response = await request(FILES + '?' + query);
			if (response.status !== 200) throw providerError('Google Drive', response);
			const page = jsonBody(response);
			if (!Array.isArray(page.files) || page.incompleteSearch === true) refuse('listing', 'Drive did not finish searching the folder');
			out.push(...page.files);
			if (!page.nextPageToken) return out;
			if (typeof page.nextPageToken !== 'string' || seen.has(page.nextPageToken) || pages > 1000) refuse('cursor', 'Drive did not supply an advancing page');
			seen.add(page.nextPageToken);
			token = page.nextPageToken;
		}
	}
	async function newId() {
		const response = await request(FILES + '/generateIds?count=1&space=drive&type=files');
		const ids = response.status === 200 ? jsonBody(response).ids : null;
		if (!Array.isArray(ids) || ids.length !== 1) refuse('response', 'Drive did not allocate a file id');
		return providerId(ids[0]);
	}
	let folderId = parentFolder ? null : options.binding?.id || null;
	const rowName = (row, parent, probe, area = areaName) => probe && row.id === probe.id && parent === probe.parent ? plainProbeName(row.name, probe.name, {area}) : plainName(row.name, {area});
	const censusName = row => { if (typeof row.name !== 'string' || !row.name) refuse('listing', 'Drive returned an unnamed file'); return row.name; };
	if (!parentFolder && options.binding) {
		if (!folderId || !OPERATION.test(options.binding.marker || '')) refuse('authority', 'the saved Drive destination is incomplete');
		providerId(folderId);
	}
	const folderQuery = (name, parent) => `name = ${quote(name)} and ${quote(parent)} in parents and appProperties has { key='rapierPlain' and value='1' } and mimeType = '${FOLDER}' and trashed = false`;
	async function folder(create = false, write = null) {
		http.check();
		if (folderId) return folderId;
		let parent = parentFolder ? await parentFolder(create, write) : 'root';
		for (const name of path) {
			let found = await search(folderQuery(name, parent));
			if (!found.length) {
				if (!create) { if (parentFolder) return null; refuse('missing_root', 'the connected Drive folder is missing or not visible; nothing was created'); }
				const id = await newId();
				if (shared.marker) await shared.beforeWrite(write);
				const response = await request(FILES + '?fields=' + encodeURIComponent(FIELDS), {method: 'POST', headers: {'Content-Type': 'application/json'},
					body: JSON.stringify({id, name, mimeType: FOLDER, parents: [parent], appProperties: {rapierPlain: '1'}})}, false);
				if (![200, 409].includes(response.status)) throw providerError('Google Drive', response);
				found = await search(folderQuery(name, parent));
			}
			const row = found.filter(row => row.mimeType === FOLDER && row.trashed !== true).sort((a, b) => a.id < b.id ? -1 : 1)[0];
			if (!row) refuse('missing_root', 'Drive did not keep the sync folder');
			parent = providerId(row.id);
		}
		return folderId = parent;
	}
	function fileRow(row, parent, probe, census = false) {
		if (!row || row.mimeType === FOLDER || row.trashed === true || !Array.isArray(row.parents) || !row.parents.includes(parent)) refuse('authority', 'Drive returned a file outside the sync folder');
		const name = census ? censusName(row) : rowName(row, parent, probe);
		if (typeof row.headRevisionId !== 'string' || !row.headRevisionId) return null;
		return {id: providerId(row.id), name, rev: revision(row), size: byteCount(row.size), appProperties: row.appProperties};
	}
	const ours = rows => new Set(rows.map(value => value.appProperties?.rapierOp)).size === rows.length && rows.every(value => value.mimeType !== FOLDER && OPERATION.test(value.appProperties?.rapierOp || '') && value.appProperties.rapierMarker === shared.marker);
	const first = (a, b) => (a.createdTime || '') === (b.createdTime || '') ? a.id < b.id ? -1 : 1 : (a.createdTime || '') < (b.createdTime || '') ? -1 : 1;
	async function named(file, create = false) {
		const parent = await folder(create);
		if (!parent) return null;
		const found = await search(`${quote(parent)} in parents and trashed = false and name = ${quote(plainName(file, {area: areaName}))}`), rows = found.sort(first).map(row => fileRow(row, parent)).filter(Boolean).filter(row => row.name === file);
		const same = found.filter(row => row.name === file);
		if (same.length > 1 && !ours(same)) refuse('listing', 'google drive has two files named ' + file + '. rename one to sync it');
		if (found.length && !rows.length) refuse('listing', 'google drive has a google doc or unsupported file named ' + file + '. rename it to sync this note');
		return rows[0] || null;
	}
	async function content(row, maxBytes = MAX_BYTES) {
		if (row.size > maxBytes) refuse('too_large', 'the file is larger than this sync reads');
		const response = await request(FILES + '/' + encodeURIComponent(row.id) + '?alt=media', {maxBytes});
		if (response.status === 404) return null;
		if (response.status !== 200) throw providerError('Google Drive', response);
		return response.bytes;
	}
	function conditionalRow(value, parent, trashed = false, probe) {
		if (!value || value.mimeType === FOLDER || value.labels?.trashed !== trashed || !Array.isArray(value.parents) ||
			!value.parents.some(row => row?.id === parent) || typeof value.headRevisionId !== 'string' || !value.headRevisionId)
			refuse('authority', 'Drive returned a file outside the sync folder');
		if (!ETAG.test(value.etag || '')) refuse('conditional_unverified', trashed ? TRASH_UNVERIFIED : REPLACEMENT_UNVERIFIED);
		return {id: providerId(value.id), name: rowName({id: value.id, name: value.title}, parent, probe), rev: revision(value), size: byteCount(value.fileSize), etag: value.etag, parent, trashed};
	}
	async function conditioned(row, parent, fresh = false, trashed = false, probe) {
		const cached = !fresh && shared.etags.get(row.rev);
		if (cached?.id === row.id && cached.name === row.name && cached.size === row.size && cached.parent === parent && cached.trashed === trashed) return cached;
		const response = await request(CONDITIONAL_FILES + '/' + encodeURIComponent(row.id) + '?fields=' + encodeURIComponent(CONDITIONAL_FIELDS));
		if (response.status === 404) throw plainConflict();
		if (response.status !== 200) throw providerError('Google Drive', response);
		const current = conditionalRow(jsonBody(response), parent, trashed, probe);
		if (current.id !== row.id || current.name !== row.name || current.rev !== row.rev || current.size !== row.size) throw plainConflict();
		shared.etags.set(current.rev, current);
		return current;
	}
	async function replace(row, bytes, parent, write, probe) {
		await shared.beforeWrite(write);
		const response = await request(CONDITIONAL_UPLOAD + '/' + encodeURIComponent(row.id) + '?uploadType=media&fields=' + encodeURIComponent(CONDITIONAL_FIELDS),
			{method: 'PUT', headers: {'Content-Type': 'application/octet-stream', 'If-Match': row.etag}, body: bytes}, false);
		if ([404, 409, 412].includes(response.status)) throw plainConflict();
		if (response.status !== 200) throw providerError('Google Drive', response, 'upload_unconfirmed');
		const made = conditionalRow(jsonBody(response), parent, false, probe);
		if (made.id !== row.id || made.name !== row.name || made.size !== bytes.length || made.rev === row.rev || made.etag === row.etag)
			refuse('response', 'google drive saved a different file or size than expected. try syncing again');
		shared.etags.set(made.rev, made);
		return made;
	}
	async function trash(row, parent, trashed = true, write, probe, title = row.name) {
		await shared.beforeWrite(write);
		const response = await request(CONDITIONAL_FILES + '/' + encodeURIComponent(row.id) + '?fields=' + encodeURIComponent(CONDITIONAL_FIELDS),
			{method: 'PUT', headers: {'Content-Type': 'application/json', 'If-Match': row.etag}, body: JSON.stringify({...(title === row.name ? {} : {title}), labels: {trashed}})}, false);
		if ([404, 409, 412].includes(response.status)) throw plainConflict();
		if (response.status !== 200) throw providerError('Google Drive', response, 'upload_unconfirmed');
		const removed = conditionalRow(jsonBody(response), parent, trashed, probe);
		if (removed.id !== row.id || removed.name !== title || removed.size !== row.size || removed.rev === row.rev || removed.etag === row.etag)
			refuse('response', 'google drive changed a different file than expected. try syncing again');
		shared.etags.set(removed.rev, removed); return removed;
	}
	async function apart(listed, parent, write) {
		if (areaName.startsWith('.rapier')) return;
		for (const name of new Set(listed.map(value => value.name))) {
			const same = listed.filter(value => value.name === name).sort(first);
			if (same.length < 2 || !ours(same)) continue;
			for (const value of same.slice(1)) {
				const dot = name.lastIndexOf('.'), at = dot > 0 ? dot : name.length, taken = new Set(listed.map(row => row.name.normalize('NFC').toLowerCase()));
				const beside = n => { const end = ' ' + n + name.slice(at), stem = [...name.slice(0, at)]; while (te.encode(stem.join('') + end).length > 255) stem.pop(); return stem.join('').trimEnd() + end; };
				let n = 2; while (taken.has(beside(n).normalize('NFC').toLowerCase())) n++;
				const title = plainName(beside(n), {area: areaName}), row = await conditioned(fileRow(value, parent), parent);
				await shared.admit(write); await shared.beforeWrite(write);
				const response = await request(CONDITIONAL_FILES + '/' + encodeURIComponent(row.id) + '?fields=' + encodeURIComponent(CONDITIONAL_FIELDS),
					{method: 'PUT', headers: {'Content-Type': 'application/json', 'If-Match': row.etag}, body: JSON.stringify({title})}, false);
				if ([404, 409, 412].includes(response.status)) throw plainConflict();
				if (response.status !== 200) throw providerError('Google Drive', response, 'upload_unconfirmed');
				const moved = conditionalRow(jsonBody(response), parent);
				if (moved.id !== row.id || moved.name !== title || moved.size !== row.size || moved.rev === row.rev) refuse('response', 'google drive changed a different file than expected. try syncing again');
				shared.etags.set(moved.rev, moved);
				value.name = title; value.version = moved.rev.slice(moved.rev.lastIndexOf(':') + 1);
			}
		}
	}
	function sessionURL(value) {
		const url = pinnedURL(value, DRIVE_API_ORIGIN);
		if (!url.pathname.startsWith('/upload/drive/v3/files') || url.searchParams.get('uploadType') !== 'resumable' || !url.searchParams.get('upload_id')) refuse('authority', 'google drive pointed to an unexpected site for upload. nothing was sent there');
		return url.href;
	}
	async function upload(entry, bytes, write) {
		if (entry.name !== MARKER || shared.marker) await shared.beforeWrite(write);
		const type = entry.mimeType;
		if (bytes.length < MULTIPART_LIMIT) {
			const boundary = 'rapier_' + randomId(), head = te.encode('--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(entry) + '\r\n--' + boundary + '\r\nContent-Type: ' + type + '\r\n\r\n'), tail = te.encode('\r\n--' + boundary + '--\r\n');
			const body = new Uint8Array(head.length + bytes.length + tail.length); body.set(head); body.set(bytes, head.length); body.set(tail, head.length + bytes.length);
			const response = await request(UPLOAD + '?uploadType=multipart&fields=' + encodeURIComponent(FIELDS), {method: 'POST', headers: {'Content-Type': 'multipart/related; boundary=' + boundary}, body}, false);
			if (response.status === 409) throw plainConflict();
			if (![200, 201].includes(response.status)) throw providerError('Google Drive', response, 'upload_unconfirmed');
			return jsonBody(response);
		}
		let response = await request(UPLOAD + '?uploadType=resumable&fields=' + encodeURIComponent(FIELDS), {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Upload-Content-Type': type, 'X-Upload-Content-Length': String(bytes.length)}, body: JSON.stringify(entry)}, false);
		if (response.status === 409) throw plainConflict();
		if (response.status !== 200) throw providerError('Google Drive', response);
		const session = sessionURL(response.headers.get('location'));
		let offset = 0, retries = 0;
		do {
			const end = Math.min(offset + UPLOAD_CHUNK_BYTES, bytes.length);
			try {
				response = await request(session, {method: 'PUT', headers: {'Content-Type': type, 'Content-Range': bytes.length ? `bytes ${offset}-${end - 1}/${bytes.length}` : 'bytes */0'}, body: bytes.subarray(offset, end), resume308: true}, false);
			} catch (error) {
				if (!['network', 'timeout', 'rate', 'server'].includes(error?.code) || ++retries > 4) throw error;
				await http.wait(Math.max(error.retryAfterMs || 0, 200 * 2 ** (retries - 1)));
				response = await request(session, {method: 'PUT', headers: {'Content-Range': `bytes */${bytes.length}`}, body: new Uint8Array(0), resume308: true}, false);
				if (response.status === 308) {
					const match = /^bytes=0-(\d+)$/.exec(response.headers.get('range') || '');
					offset = match ? Number(match[1]) + 1 : 0;
					continue;
				}
				if (response.status === 200 || response.status === 201) { offset = bytes.length; break; }
				throw providerError('Google Drive', response, 'upload_unconfirmed');
			}
			retries = 0;
			if (response.status === 308) {
				const match = /^bytes=0-(\d+)$/.exec(response.headers.get('range') || ''), next = match ? Number(match[1]) + 1 : 0;
				if (next <= offset) refuse('upload_unconfirmed', 'Drive did not advance the upload; the note is kept');
				offset = next;
			} else if (response.status === 200 || response.status === 201) offset = bytes.length;
			else throw providerError('Google Drive', response, 'upload_unconfirmed');
		} while (offset < bytes.length);
		if (![200, 201].includes(response.status)) refuse('upload_unconfirmed', 'Drive did not confirm the upload');
		return jsonBody(response);
	}
	async function copied(entry, bytes, copy, write) {
		let at = await shared.root(), row = null;
		for (const [index, part] of copy.name.split('/').entries()) {
			row = [...(shared.scopes().get(at)?.values() || [])].find(row => row.name === part && !row.trashed && (row.mimeType === FOLDER) === (index < copy.name.split('/').length - 1));
			if (!row) return null; at = row.id;
		}
		const sum = await digest(bytes), fields = encodeURIComponent(FIELDS + ',sha256Checksum'), asked = await request(FILES + '/' + encodeURIComponent(row.id) + '?fields=' + fields);
		if (asked.status !== 200) return null;
		const source = jsonBody(asked);
		if (source.id !== row.id || revision(source) !== copy.rev || source.sha256Checksum !== sum) return null;
		await shared.beforeWrite(write);
		const response = await request(FILES + '/' + encodeURIComponent(row.id) + '/copy?fields=' + fields, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(entry)}, false);
		if (response.status === 409) throw plainConflict();
		if (response.status !== 200) return null;
		const made = jsonBody(response);
		if (made.sha256Checksum !== sum) refuse('response', 'receipt');
		return made;
	}
	async function exact(id, parent, allowTrashed = false) {
		const response = await request(FILES + '/' + encodeURIComponent(providerId(id)) + '?fields=' + encodeURIComponent(FIELDS));
		if (response.status === 404) return null;
		if (response.status !== 200) throw providerError('Google Drive', response);
		const value = jsonBody(response);
		if (value.id !== id) refuse('authority', 'Drive returned a different file id');
		if (value.trashed === true && !allowTrashed) return null;
		const row = fileRow(allowTrashed ? {...value, trashed: false} : value, parent);
		if (!row) refuse('authority', 'Drive returned a file without complete bytes');
		return {...row, trashed: value.trashed === true};
	}
	const operationKey = id => 'drive/create/' + shared.marker + '/' + id;
	function operationId(value) { if (!OPERATION.test(value || '')) refuse('operation', 'Drive creation needs the durable sync operation id'); return value; }
	function operationPort() {
		if (typeof options.operations?.get !== 'function' || typeof options.operations?.put !== 'function') refuse('operation', 'Drive creation needs durable operation storage');
		return options.operations;
	}
	function verifyOperation(value, requestId, parent, file, hash) {
		if (!value || typeof value !== 'object' || value.requestId !== requestId || !OPERATION.test(value.operationId || '') || value.parent !== parent || value.name !== file || value.marker !== shared.marker || !/^[a-f0-9]{64}$/.test(value.sha256 || '') || hash && value.sha256 !== hash)
			refuse('operation', 'the saved Drive creation does not match this operation');
		return {id: providerId(value.id), operationId: value.operationId, requestId, parent, name: file, marker: value.marker, sha256: value.sha256};
	}
	async function saveOperation(record) {
		const port = operationPort(), key = operationKey(record.requestId);
		await port.put(key, {...record});
		const readback = verifyOperation(await port.get(key), record.requestId, record.parent, record.name, record.sha256);
		if (JSON.stringify(readback) !== JSON.stringify(record)) refuse('operation', 'Drive could not read back its durable creation record');
		http.check(); return readback;
	}
	async function operation(condition, parent, file, bytes, allocate = false) {
		const requestId = operationId(condition.operationId), port = operationPort(), hash = bytes && await digest(bytes);
		let old = await port.get(operationKey(requestId));
		const current = old == null ? null : verifyOperation(old, requestId, parent, file, hash);
		if (condition.after !== undefined) {
			const prior = operationId(condition.after);
			if (prior === requestId) refuse('operation', 'Drive retry must name its preceding operation');
			old = await port.get(operationKey(prior));
			if (old == null) {
				if (current) refuse('operation', 'the preceding Drive creation record is missing');
				if (!allocate) return null;
				old = await saveOperation({id: await newId(), operationId: prior, requestId: prior, parent, name: file, marker: shared.marker, sha256: hash});
			}
			const record = verifyOperation(old, prior, parent, file, hash);
			if (current) {
				if (current.id !== record.id || current.operationId !== record.operationId || current.sha256 !== record.sha256) refuse('operation', 'the saved Drive retry names another original creation');
				return current;
			}
			return allocate ? saveOperation({...record, requestId}) : record;
		}
		if (current) return current;
		if (!allocate) return null;
		return saveOperation({id: await newId(), operationId: requestId, requestId, parent, name: file, marker: shared.marker, sha256: hash});
	}
	async function recover(record, parent, allowTrashed = false) {
		const row = await exact(record.id, parent, allowTrashed);
		if (!row) return null;
		if (row.name !== record.name) throw plainConflict();
		if (row.appProperties?.rapierOp !== record.operationId || row.appProperties?.rapierMarker !== record.marker) refuse('authority', 'the allocated Drive file no longer matches its saved operation');
		const bytes = await content(row), after = await exact(record.id, parent, allowTrashed);
		if (!bytes || !after || row.rev !== after.rev || row.trashed !== after.trashed || after.name !== record.name || after.appProperties?.rapierOp !== record.operationId || after.appProperties?.rapierMarker !== record.marker || bytes.length !== row.size || await digest(bytes) !== record.sha256)
			refuse('upload_unconfirmed', 'the allocated Drive file no longer has the exact saved bytes');
		return {...after, bytes};
	}
	const answer = row => { shared.answered.add(row.id); return {rev: row.rev}; };
	async function yieldName(record, parent, write) {
		const row = await exact(record.id, parent);
		if (!row || row.appProperties?.rapierOp !== record.operationId || row.appProperties?.rapierMarker !== record.marker) return;
		const bytes = await content(row);
		if (!bytes || bytes.length !== row.size || await digest(bytes) !== record.sha256) return;
		await shared.admit(write);
		try { await trash(await conditioned(row, parent, true), parent, true, write, undefined, record.name); }
		catch (error) { if (error.code !== 'conflict') throw error; return; }
		if (shared.answered.delete(record.id)) throw plainConflict();
	}
	if (!shared) {
		shared = {http, etags: new Map(), answered: new Set(), marker: options.binding?.marker || null, markerRows: new Map(), firstPass: true, pollDepth: 0, writePass: null};
		const checkMarker = async (rows, parent, force = false) => {
			try {
				const candidates = [...rows.values()].filter(row => row.name === MARKER && row.trashed !== true), next = new Map();
				if (!candidates.length) refuse('authority', 'the Drive destination marker is missing');
				for (const value of candidates) {
					const row = fileRow(value, parent);
					if (!row || row.size !== 33) refuse('authority', 'the Drive destination marker is malformed');
					let marker = !force && shared.markerRows.get(row.id)?.rev === row.rev ? shared.markerRows.get(row.id).marker : null;
					if (!marker) {
						const bytes = await content(row, 33), after = await exact(row.id, parent);
						if (!bytes || !after || after.rev !== row.rev || after.name !== MARKER || bytes.length !== 33) refuse('authority', 'the Drive destination marker changed while it was read');
						try { marker = td.decode(bytes); } catch { refuse('authority', 'the Drive destination marker is malformed'); }
						if (!/^[a-f0-9]{32}\n$/.test(marker)) refuse('authority', 'the Drive destination marker is malformed');
						marker = marker.slice(0, -1);
					}
					next.set(row.id, {rev: row.rev, marker});
				}
				const winner = [...next.values()].map(row => row.marker).sort()[0];
				if (shared.marker && shared.marker !== winner) refuse('authority', 'the Drive destination marker no longer matches this connection');
				shared.marker = winner; shared.markerRows = next; shared.place = JSON.stringify(['drive', parent, winner]);
				return {id: parent, marker: winner};
			} catch (error) { if (shared.writePass) shared.writePass.failure ||= error; throw error; }
		};
		const ensureMarker = async (create = false) => {
			const parent = await folder(create && !shared.marker);
			const identity = await request(FILES + '/' + encodeURIComponent(parent) + '?fields=id,mimeType,trashed');
			if (identity.status === 404) refuse('missing_root', 'the connected Drive folder is missing');
			if (identity.status !== 200) throw providerError('Google Drive', identity);
			const root = jsonBody(identity);
			if (root.id !== parent || root.mimeType !== FOLDER || root.trashed) refuse('missing_root', 'the connected Drive folder is missing');
			const query = `${quote(parent)} in parents and trashed = false and name = ${quote(MARKER)}`;
			let rows = await search(query);
			if (!rows.length && create && !shared.marker) {
				const entry = {id: await newId(), name: MARKER, mimeType: 'application/octet-stream', parents: [parent]};
				let failure = null;
				try { await upload(entry, te.encode(randomId() + '\n')); } catch (error) { failure = error; }
				rows = await search(query);
				if (!rows.length && failure) throw failure;
			}
			return checkMarker(rows, parent, true);
		};
		shared.ensureMarker = async create => {
			try { return await ensureMarker(create); }
			catch (error) { if (shared.writePass) shared.writePass.failure ||= error; throw error; }
		};
		shared.guard = async () => {
			if (shared.writePass?.failure) throw shared.writePass.failure;
			if (!shared.pollDepth) await ensureMarker(false);
		};
		shared.writeContext = () => {
			if (shared.writePass?.failure) throw shared.writePass.failure;
			return shared.writePass || {root: folderId, markers: new Map(shared.markerRows), gate: null, failure: null};
		};
		shared.beforeWrite = async write => {
			if (!write?.root || !write.markers.size) refuse('authority', 'Drive has no validated destination marker');
			if (write.failure) throw write.failure;
			write.gate ??= (async () => {
				const rows = await search(`${quote(write.root)} in parents and trashed = false and name = ${quote(MARKER)}`), seen = new Set();
				if (rows.length !== write.markers.size) refuse('authority', 'the Drive destination marker changed before writing');
				for (const value of rows) {
					const row = fileRow(value, write.root);
					if (!row || row.name !== MARKER || row.size !== 33 || seen.has(row.id) || write.markers.get(row.id)?.rev !== row.rev)
						refuse('authority', 'the Drive destination marker changed before writing');
					seen.add(row.id);
				}
			})().catch(error => { write.failure = error; throw error; });
			return write.gate;
		};
		let scopes = new Map(), token = null;
		const changes = DRIVE_API_ORIGIN + '/drive/v3/changes';
		const directChild = (rows, name) => [...(rows?.values() || [])]
			.filter(row => row.mimeType === FOLDER && !row.trashed && row.name === name && row.appProperties?.rapierPlain === '1')
			.sort((a, b) => a.id < b.id ? -1 : 1)[0] || null;
		const folderTree = (staged, root) => {
			const out = [root];
			for (let at = 0; at < out.length; at++) {
				const names = new Set([...(staged.get(out[at])?.values() || [])].filter(row => row.mimeType === FOLDER && !row.trashed && row.appProperties?.rapierPlain === '1').map(row => row.name));
				for (const name of [...names].sort()) { const child = directChild(staged.get(out[at]), name); if (child && !out.includes(child.id)) out.push(child.id); }
			}
			return out;
		};
		const disk = options.disk;
		if (disk && (typeof disk.get !== 'function' || typeof disk.put !== 'function')) refuse('config', 'Drive cursor storage needs byte get and put');
		let loaded = false;
		const checkpointKey = async () => 'drive/cursor/' + await digest(te.encode(shared.place));
		function checkpointRow(row, parent) {
			if (!row || typeof row.mimeType !== 'string' || !row.mimeType || row.trashed === true || !Array.isArray(row.parents) || !row.parents.includes(parent)) refuse('cursor', 'the saved Drive listing has an invalid parent');
			providerId(row.id); censusName(row); revision(row); for (const id of row.parents) providerId(id);
			if (row.mimeType !== FOLDER) fileRow(row, parent, undefined, true);
			const out = {id: row.id, name: row.name, mimeType: row.mimeType, parents: [...row.parents], trashed: false, version: row.version};
			if (row.size !== undefined) out.size = String(byteCount(row.size));
			if (row.createdTime !== undefined) { if (typeof row.createdTime !== 'string') refuse('cursor', 'the saved Drive listing has an invalid time'); out.createdTime = row.createdTime; }
			if (row.headRevisionId !== undefined) { if (typeof row.headRevisionId !== 'string') refuse('cursor', 'the saved Drive listing has an invalid revision'); out.headRevisionId = row.headRevisionId; }
			const properties = {};
			for (const key of ['rapierPlain', 'rapierOp', 'rapierMarker']) if (row.appProperties?.[key] !== undefined) {
				if (typeof row.appProperties[key] !== 'string') refuse('cursor', 'the saved Drive listing has an invalid private property');
				properties[key] = row.appProperties[key];
			}
			if (Object.keys(properties).length) out.appProperties = properties;
			return out;
		}
		async function restoreCheckpoint(root) {
			if (loaded || !disk) return;
			const bytes = await disk.get(await checkpointKey());
			if (bytes == null) { loaded = true; return; }
			if (!(bytes instanceof Uint8Array)) refuse('cursor', 'the saved Drive checkpoint is not complete bytes');
			let record;
			try { record = JSON.parse(td.decode(bytes)); } catch { refuse('cursor', 'the saved Drive checkpoint is unreadable'); }
			const value = record?.value;
			if (!value || value.format !== 1 || value.place !== shared.place || typeof value.token !== 'string' || !value.token || !Array.isArray(value.scopes) || !/^[a-f0-9]{64}$/.test(record.sha256 || '') || record.sha256 !== await digest(te.encode(JSON.stringify(value)))) refuse('cursor', 'the saved Drive checkpoint failed verification');
			const restored = new Map();
			for (const entry of value.scopes) {
				if (!Array.isArray(entry) || entry.length !== 2 || !Array.isArray(entry[1]) || restored.has(entry[0])) refuse('cursor', 'the saved Drive listing has duplicate directory views');
				const parent = providerId(entry[0]), rows = new Map();
				for (const value of entry[1]) { const row = checkpointRow(value, parent); if (rows.has(row.id)) refuse('cursor', 'the saved Drive listing repeats a file id'); rows.set(row.id, row); }
				restored.set(parent, rows);
			}
			if (!restored.has(root)) refuse('cursor', 'the saved Drive checkpoint has no root listing');
			const required = new Set(folderTree(restored, root));
			if (required.size !== restored.size || [...required].some(id => !restored.has(id))) { loaded = true; return; }
			scopes = restored; token = value.token; loaded = true;
		}
		async function saveCheckpoint(root, staged, next) {
			if (!disk) return;
			const value = {format: 1, place: shared.place, token: next, scopes: [...staged].map(([parent, rows]) => [parent, [...rows.values()].map(row => checkpointRow(row, parent))])};
			const bytes = te.encode(JSON.stringify({value, sha256: await digest(te.encode(JSON.stringify(value)))})), key = await checkpointKey();
			await disk.put(key, bytes.slice()); const confirmed = await disk.get(key);
			if (!(confirmed instanceof Uint8Array) || !sameBytes(bytes, confirmed)) refuse('cursor', 'Drive could not read back its saved cursor and complete listing');
			http.check();
		}
		const scan = async parent => new Map((await search(`${quote(parent)} in parents and trashed = false`)).map(row => {
			providerId(row.id);
			if (!Array.isArray(row.parents) || !row.parents.includes(parent)) refuse('authority', 'Drive returned a file outside the sync folder');
			censusName(row); revision(row);
			if (row.mimeType !== FOLDER) fileRow(row, parent, undefined, true);
			return [row.id, row];
		}));
		const refresh = async () => {
			if (shared.firstPass) await ensureMarker(false);
			const root = await folder(); await restoreCheckpoint(root);
			let cursor = token, staged = new Map([...scopes].map(([key, rows]) => [key, new Map(rows)])), reset = false;
			const seen = new Set();
			for (let pages = 0; pages <= 1000; pages++) {
				if (!cursor) {
					const response = await request(changes + '/startPageToken?fields=startPageToken');
					if (response.status !== 200) throw providerError('Google Drive', response);
					cursor = jsonBody(response).startPageToken;
					if (typeof cursor !== 'string' || !cursor) refuse('cursor', 'Drive returned no start page token');
					const identity = await request(FILES + '/' + encodeURIComponent(root) + '?fields=id,mimeType,trashed');
					if (identity.status === 404) refuse('missing_root', 'the connected Drive folder is missing');
					if (identity.status !== 200) throw providerError('Google Drive', identity);
					const bound = jsonBody(identity);
					if (bound.id !== root || bound.mimeType !== FOLDER || bound.trashed) refuse('missing_root', 'the connected Drive folder is missing');
					staged = new Map([[root, await scan(root)]]);
					await checkMarker(staged.get(root), root);
				}
				if (seen.has(cursor)) refuse('cursor', 'Drive did not supply an advancing change token'); seen.add(cursor);
				const query = new URLSearchParams({pageToken: cursor, pageSize: '1000', spaces: 'drive', includeRemoved: 'true',
					fields: `nextPageToken,newStartPageToken,changes(fileId,removed,changeType,file(${FIELDS}))`});
				const response = await request(changes + '?' + query);
				let expired = response.status === 410;
				if (response.status === 400) { const errors = jsonBody(response)?.error?.errors; expired = Array.isArray(errors) && errors.some(e => e.location === 'pageToken' && ['invalid', 'invalidPageToken'].includes(e.reason)); }
				if (expired && token && !reset) { cursor = null; reset = true; seen.clear(); continue; }
				if (response.status !== 200) throw providerError('Google Drive', response);
				const page = jsonBody(response);
				if (!Array.isArray(page.changes) || !!page.nextPageToken === !!page.newStartPageToken) refuse('listing', 'Drive returned no complete changes page');
				for (const change of page.changes) {
					if (change.changeType && change.changeType !== 'file') continue;
					const id = providerId(change.fileId);
					if (typeof change.removed !== 'boolean') refuse('listing', 'Drive returned an incomplete change');
					const file = change.file;
					if (id === root) { if (change.removed || file?.trashed) refuse('missing_root', 'the connected Drive folder is missing'); continue; }
					if (!change.removed && (!file || file.id !== id || !Array.isArray(file.parents))) refuse('listing', 'Drive returned incomplete file metadata');
					for (const [parent, rows] of staged) {
						rows.delete(id);
						if (!change.removed && !file.trashed && file.parents.includes(parent)) { censusName(file); revision(file); if (file.mimeType !== FOLDER) fileRow(file, parent, undefined, true); rows.set(id, file); }
					}
				}
				if (page.nextPageToken) { if (typeof page.nextPageToken !== 'string') refuse('cursor', 'Drive returned an invalid page token'); cursor = page.nextPageToken; continue; }
				if (typeof page.newStartPageToken !== 'string' || !page.newStartPageToken) refuse('cursor', 'Drive returned no saved page token');
				await checkMarker(staged.get(root) || new Map(), root);
				for (let missing = [root]; missing.length;) {
					missing = folderTree(staged, root).filter(id => !staged.has(id));
					for (const id of missing) staged.set(id, await scan(id));
				}
				const keep = new Set(folderTree(staged, root));
				for (const id of staged.keys()) if (!keep.has(id)) staged.delete(id);
				await saveCheckpoint(root, staged, page.newStartPageToken);
				http.check(); scopes = staged; token = page.newStartPageToken; shared.firstPass = false; return;
			}
			refuse('cursor', 'Drive did not finish listing changes');
		};
		let ready = null;
		const admit = write => {
			ready ??= (async () => {
				const parent = await folder(), id = await newId(), name = '.rapier-plain-check-' + crypto.randomUUID();
				const probe = {id, name, parent};
				const original = new Uint8Array([0, 13, 10]), changed = new Uint8Array([255, 10, 0]);
				const created = fileRow(await upload({id, name, mimeType: 'application/octet-stream', parents: [parent]}, original, write), parent, probe);
				if (!created || created.id !== id || created.name !== name || created.size !== original.length) refuse('response', 'Drive\'s receipt names another file or size');
				try { await upload({id, name, mimeType: 'application/octet-stream', parents: [parent]}, changed, write); refuse('conditional_unverified', 'Drive did not refuse a repeated generated file id'); }
				catch (error) { if (error.code !== 'conflict') throw error; }
				if (!sameBytes(await content(created) || new Uint8Array(), original)) refuse('conditional_unverified', 'Drive changed bytes at a repeated generated file id');
				const first = await conditioned(created, parent, false, false, probe), second = await replace(first, changed, parent, write, probe);
				for (const [url, body, type, why] of [
					[CONDITIONAL_UPLOAD + '/' + encodeURIComponent(id) + '?uploadType=media', original, 'application/octet-stream', REPLACEMENT_UNVERIFIED],
					[CONDITIONAL_FILES + '/' + encodeURIComponent(id), JSON.stringify({labels: {trashed: true}}), 'application/json', TRASH_UNVERIFIED],
				]) {
					const denied = await request(url, {method: 'PUT', headers: {'Content-Type': type, 'If-Match': first.etag}, body}, false);
					if (denied.status !== 412) refuse('conditional_unverified', why);
				}
				const proof = await conditioned(second, parent, true, false, probe), kept = await content(second);
				if (proof.etag !== second.etag || !kept || !sameBytes(kept, changed)) refuse('conditional_unverified', REPLACEMENT_UNVERIFIED);
				const removed = await trash(proof, parent, true, write, probe);
				const denied = await request(CONDITIONAL_FILES + '/' + encodeURIComponent(id), {method: 'PUT', headers: {'Content-Type': 'application/json', 'If-Match': proof.etag}, body: JSON.stringify({labels: {trashed: false}})}, false);
				if (denied.status !== 412) refuse('conditional_unverified', RESTORE_UNVERIFIED);
				const stillTrashed = await conditioned(removed, parent, true, true, probe), trashedBytes = await content(removed);
				if (!trashedBytes || !sameBytes(trashedBytes, changed)) refuse('conditional_unverified', RESTORE_UNVERIFIED);
				const restored = await trash(stillTrashed, parent, false, write, probe), restoreProof = await conditioned(restored, parent, true, false, probe), restoredBytes = await content(restored);
				if (!restoredBytes || !sameBytes(restoredBytes, changed)) refuse('conditional_unverified', RESTORE_UNVERIFIED);
				await trash(restoreProof, parent, true, write, probe);
				return true;
			})();
			ready.catch(() => { ready = null; });
			return ready;
		};
		Object.assign(shared, {root: () => folder(false), poll: plainPoll(refresh), scopes: () => scopes, folderTree, admit,
			connect: async () => { await shared.ensureMarker(false); return admit(shared.writeContext()); }});
	}
	const store = {
		pause: http.pause, connect: shared.connect,
		async beginPoll() { http.check(); await shared.poll.begin(); if (!shared.pollDepth) shared.writePass = shared.writeContext(); shared.pollDepth++; },
		endPoll() { shared.poll.end(); if (shared.pollDepth) shared.pollDepth--; if (!shared.pollDepth) shared.writePass = null; },
		get place() { if (!shared.place) refuse('authority', 'Drive has no validated destination marker'); return shared.place; },
		destinationIdentity: ({create = false} = {}) => shared.ensureMarker(create === true),
		folderId: async ({create = false} = {}) => {
			if (create && parentFolder) { await shared.guard(); return folder(true, shared.writeContext()); }
			return folder(create === true);
		},
		area: name => {
			if (parentFolder || !['files', '.rapier-cards', '.rapier-settings', '.rapier/history', '.rapier/removed'].includes(name)) refuse('authority', 'area');
			return name === 'files' ? files ??= plainFilesArea(store, {at: parts => child(parts.join('/')), list: nested}) : child(name);
		},
		async list() {
			http.check(); await shared.poll.read(); http.check();
			let parent;
			if (parentFolder) {
				let cur = await parentFolder(false);
				for (const seg of path) {
					const rows = shared.scopes().get(cur) || new Map();
					const found = [...rows.values()].filter(row => row.mimeType === FOLDER && !row.trashed && row.name === seg && row.appProperties?.rapierPlain === '1').sort((a, b) => a.id < b.id ? -1 : 1)[0];
					if (!found) { folderId = null; return []; }
					cur = found.id;
				}
				folderId = cur;
				parent = folderId;
			} else parent = await folder();
			const listed = [...(shared.scopes().get(parent)?.values() || [])].filter(row => row.name !== MARKER && !plainIgnoredName(row.name));
			if (shared.writePass && parent) await apart(listed, parent, shared.writePass).catch(error => { if (error.code !== 'conflict') throw error; });
			if (areaName.startsWith('.rapier')) for (const name of new Set(listed.map(value => value.name))) {
				const same = listed.filter(value => value.name === name).sort(first);
				if (same.length > 1 && ours(same)) for (const value of same.slice(1)) listed.splice(listed.indexOf(value), 1);
			}
			const rows = [];
			for (const value of listed) {
				const row = value.mimeType === FOLDER ? null : fileRow(value, parent, undefined, true);
				if (row) { rows.push({name: row.name, rev: row.rev, size: row.size, ...(value.appProperties?.rapierOp ? {made: value.appProperties.rapierOp} : {})}); continue; }
				try { plainName(value.name, {area: areaName}); }
				catch (error) {
					if (error.code !== 'authority') throw error;
					rows.push({name: value.name, rev: revision(value), ...(value.size === undefined ? {} : {size: byteCount(value.size)})});
				}
			}
			const count = new Map(); for (const row of listed) count.set(row.name, (count.get(row.name) || 0) + 1);
			for (const row of rows) if (count.get(row.name) > 1) {
				try { plainName(row.name, {area: areaName}); }
				catch (error) { if (error.code === 'authority') continue; throw error; }
				refuse('listing', 'google drive has two files with the same name. rename one to sync them');
			}
			return rows;
		},
		async observeCreate(file, original, {operationId: requestId, after} = {}) {
			personName(file, areaName); original = plainBytes(original, MAX_BYTES).slice(); operationId(requestId);
			http.check(); await shared.guard();
			const parent = await folder(false);
			if (!parent) return null;
			const record = await operation({operationId: requestId, after}, parent, file, original);
			if (!record) return null;
			const row = await exact(record.id, parent);
			if (!row) return null;
			const holder = await named(file);
			if (holder && holder.id !== row.id) return null;
			if (row.name !== record.name) throw plainConflict();
			const owned = value => value.appProperties?.rapierOp === record.operationId && value.appProperties?.rapierMarker === record.marker;
			if (!owned(row)) refuse('authority', 'the allocated Drive file no longer matches its saved operation');
			let unique = await named(file);
			if (!unique || unique.id !== row.id || unique.rev !== row.rev) throw plainConflict();
			const bytes = await content(row), current = await exact(record.id, parent);
			if (!bytes || !current || current.rev !== row.rev || current.name !== record.name || current.size !== row.size || bytes.length !== row.size || !owned(current))
				refuse('upload_unconfirmed', 'the created Drive file changed while it was observed');
			unique = await named(file);
			if (!unique || unique.id !== current.id || unique.rev !== current.rev) throw plainConflict();
			await shared.ensureMarker(false); http.check();
			return {bytes, rev: current.rev, operationId: requestId};
		},
		async get(file, condition = {}) {
			personName(file, areaName); http.check(); await shared.guard();
			const parent = await folder(false);
			if (!parent) return null;
			if (condition.operationId !== undefined || condition.after !== undefined) {
				const record = await operation(condition, parent, file);
				if (record) {
					const row = await named(file);
					if (row && row.id !== record.id) await yieldName(record, parent, shared.writeContext());
					let found = null, on = row && row.id !== record.id;
					if (!on) try { found = await recover(record, parent); }
					catch (error) { if (!row || error.code !== 'upload_unconfirmed' || !condition.renamed && !areaName && /\.md$/i.test(file)) throw error; on = true; }
					if (found && row?.id !== found.id) throw plainConflict();
					if (!on) return found ? {bytes: found.bytes, rev: found.rev} : null;
				}
			}
			for (let attempt = 0; attempt < 3; attempt++) {
				const row = await named(file);
				if (!row) return null;
				const bytes = await content(row);
				try { await conditioned(row, parent, true); }
				catch (error) { if (error.code === 'conflict') continue; throw error; }
				if (bytes && bytes.length === row.size) return {bytes, rev: row.rev};
			}
			refuse('busy', 'the file kept changing while it was read; the next sync reads it again');
		},
		async put(file, bytes, condition = {}) {
			personName(file, areaName); bytes = plainBytes(bytes, MAX_BYTES).slice(); http.check();
			if (condition.ifAbsent === true && condition.ifRev !== undefined) refuse('conditional', 'a write must name exactly one precondition');
			if (condition.ifAbsent !== true) {
				if (typeof condition.ifRev !== 'string' || !REVISION.test(condition.ifRev)) refuse('conditional', 'a file is written only as new or over the revision last read');
				await shared.guard(); const write = shared.writeContext(), parent = await folder(false);
				if (!parent) throw plainConflict();
				const same = shared.pollDepth ? [...(shared.scopes().get(parent)?.values() || [])].filter(row => row.name === file && !row.trashed) : [];
				if (same.length > 1 && !ours(same)) refuse('listing', 'google drive has two files named ' + file + '. rename one to sync it');
				let row = shared.etags.get(condition.ifRev);
				if (!shared.pollDepth || !row || row.trashed || row.name !== file || row.parent !== parent) {
					row = await named(file, false);
					if (!row || row.rev !== condition.ifRev) throw plainConflict();
					row = await conditioned(row, parent);
				}
				await shared.admit(write); http.check();
				return {rev: (await replace(row, bytes, parent, write)).rev};
			}
			operationId(condition.operationId); operationPort();
			await shared.guard(); const write = shared.writeContext(); await shared.admit(write); http.check();
			const parent = await folder(!!parentFolder, write), record = await operation(condition, parent, file, bytes, true), row = await named(file);
			if (row) {
				if (row.id !== record.id) throw plainConflict();
				const found = await recover(record, parent); if (!found) throw plainConflict(); return answer(found);
			}
			if (condition.after !== undefined) {
				const original = await recover(record, parent, true);
				if (original) {
					if (!original.trashed) throw plainConflict();
					const current = await conditioned(original, parent, true, true);
					await trash(current, parent, false, write);
					const restored = await recover(record, parent), unique = await named(file);
					if (!restored || !unique || restored.id !== unique.id || restored.rev !== unique.rev) throw plainConflict();
					return answer(restored);
				}
			}
			let made, same = false;
			const entry = {id: record.id, name: file, mimeType: 'application/octet-stream', parents: [parent], appProperties: {rapierOp: record.operationId, rapierMarker: record.marker}}, copy = copySource(condition);
			try { made = copy && await copied(entry, bytes, copy, write); same = !!made; made ||= await upload(entry, bytes, write); }
			catch (error) {
				if (write.failure) throw write.failure;
				http.check(); const found = await recover(record, parent), unique = await named(file);
				if (!found) throw error;
				if (!unique || unique.id !== found.id || unique.rev !== found.rev) throw plainConflict();
				return answer(found);
			}
			const mine = fileRow(made, parent); let unique;
			try { unique = await named(file); } catch (error) { if (error.code === 'listing') throw plainConflict(); throw error; }
			if (!mine || mine.id !== record.id || mine.name !== file || mine.size !== bytes.length || mine.appProperties?.rapierOp !== record.operationId || mine.appProperties?.rapierMarker !== record.marker) refuse('response', 'google drive saved a different file or size than expected. try syncing again');
			if (!unique || unique.id !== mine.id || unique.rev !== mine.rev) throw plainConflict();
			return {...answer(mine), ...(same ? {same: true} : {})};
		},
		async remove(file, {ifRev} = {}) {
			personName(file, areaName); http.check();
			if (typeof ifRev !== 'string' || !REVISION.test(ifRev)) refuse('conditional', 'a file is removed only at the revision last read');
			await shared.guard();
			const write = shared.writeContext(), parent = await folder(false), row = await named(file, false);
			if (!row) return false;
			if (row.rev !== ifRev) throw plainConflict();
			await shared.admit(write); http.check();
			await trash(await conditioned(row, parent), parent, true, write);
			return true;
		},
	};
	const child = name => drivePlainStore({...options, folder: name}, folder, shared);
	let files = null;
	async function nested() {
		http.check(); await shared.poll.hold();
		try {
			await shared.poll.read(); http.check();
			const scopes = shared.scopes(), root = await folder(), names = new Map([[root, '']]), out = [];
			for (const id of shared.folderTree(scopes, root)) for (const row of scopes.get(id)?.values() || []) if (row.mimeType === FOLDER && !names.has(row.id)) names.set(row.id, names.get(id) + row.name + '/');
			for (const id of shared.folderTree(scopes, root)) {
				const at = names.get(id);
				if (at && plainFilePath(at + 'x')) for (const row of await child(at.slice(0, -1)).list()) if (nameIn(at + row.name, 'files')) out.push({...row, name: at + row.name});
			}
			return out;
		} finally { shared.poll.end(); }
	}
	return Object.freeze(store);
}

