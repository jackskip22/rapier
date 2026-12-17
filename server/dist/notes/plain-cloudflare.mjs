// SPDX-License-Identifier: AGPL-3.0-only
import {createHTTP, refuse, retryAfter} from './provider-http.mjs';
import {workspaceOrigin} from './workspace-origin.mjs';
import {plainConflict, plainName, plainIgnoredName, plainBytes, plainFolder, PLAIN_MAX_BYTES} from './plain-store.mjs';
import {plainPoll} from './plain-poll.mjs';
import {createPlainDestination} from './plain-destination.mjs';

const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal: true});
const dailyAllowance = response => {
	let text = ''; try { text = new TextDecoder().decode(response.bytes || new Uint8Array()); } catch {}
	try { if (JSON.parse(text)?.error === 'daily_allowance_reached') return true; } catch {}
	return /error code: 1027\b/.test(text);
};
const ETAG = /^"[^"\x00-\x1f]{1,200}"$/;
const HIDDEN_AREAS = new Set(['.rapier/history', '.rapier/removed']);
const AREAS = new Set(['attachments', 'audio', '.rapier-settings', ...HIDDEN_AREAS]), MARKER = '.rapier-sync', MAX_LIST_ROWS = 100000;
const WORKSPACE_UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

export {workspaceOrigin};

function workspaceIdentity(options) {
	const {accountId, scriptName, workspaceId} = options;
	if (typeof accountId !== 'string' || !/^[a-f0-9]{32}$/.test(accountId) || scriptName !== 'rapier-sync' ||
		typeof workspaceId !== 'string' || !WORKSPACE_UUID.test(workspaceId))
		refuse('connection', 'the workspace identity is not readable. your notes were not sent.');
	return ['cloudflare', accountId, scriptName, workspaceOrigin(options.endpoint), workspaceId,
		plainFolder(options.folder ?? 'notes', 'choose a folder name').join('/')];
}

export function cloudflareStorePlace(options, marker) {
	if (typeof marker !== 'string' || !/^[a-f0-9]{32}$/.test(marker)) refuse('connection', 'the destination marker is not readable');
	return JSON.stringify([...workspaceIdentity(options), marker]);
}

export async function cloudflareWorkspaceRecovery(options = {}) {
	const {fetch: fetchFn, token, signal, workspaceId, at, bookmark, restore = false} = options;
	if (typeof fetchFn !== 'function') refuse('fetch', 'an injected fetch is required');
	if (typeof workspaceId !== 'string' || !WORKSPACE_UUID.test(workspaceId))
		refuse('connection', 'the workspace identity is not readable. your notes were not sent.');
	const origin = workspaceOrigin(options.endpoint);
	const bearer = options.authorizedFetch === true ? null : typeof token === 'string' ? token : token?.accessToken;
	if (options.authorizedFetch !== true && (typeof bearer !== 'string' || !bearer || /[\x00-\x20\x7f]/.test(bearer)))
		refuse('auth', 'sign in to your workspace again');
	const http = createHTTP({fetch: fetchFn, signal, timeoutMs: options.timeoutMs ?? 30000, wait: options.wait, detectBlock: options.detectBlock});
	const method = restore === true ? 'POST' : 'GET';
	if (method === 'POST' && (bookmark !== undefined) === (at !== undefined))
		refuse('config', 'choose one recovery timestamp or bookmark');
	const url = origin + '/workspace/recovery' + (method === 'GET' && at !== undefined ? '?' + new URLSearchParams({at: String(at)}) : '');
	const body = method === 'POST' ? te.encode(JSON.stringify(bookmark !== undefined ? {bookmark} : {at})) : undefined;
	const res = await http.request(url, {
		origin, method, body, exactTarget: true, maxBytes: 64 * 1024,
		headers: {...(bearer ? {authorization: 'Bearer ' + bearer} : {}), 'X-Rapier-Workspace': workspaceId,
			...(body ? {'content-type': 'application/json'} : {})},
		inspect: response => {
			if (response.status === 401) refuse('auth', 'sign in to your workspace again');
			if (response.status === 403) refuse('permission', 'your workspace refused this sign-in');
			if (response.status === 409) refuse('connection', 'the workspace was replaced. recovery was not run.');
			if (response.status === 501) refuse('capability', 'point-in-time recovery is unavailable on this runtime');
			if (response.status === 503) refuse('rate', 'your workspace is busy for now; try recovery again shortly');
			if (response.status === 400) refuse('config', 'the recovery timestamp or bookmark is outside the 30-day window');
			if (response.status === 200 && response.headers.get('X-Rapier-Workspace') !== workspaceId)
				refuse('connection', 'the workspace was replaced. recovery was not run.');
			return response.status === 200;
		},
	});
	if (res.status !== 200) refuse('http', 'your workspace did not confirm recovery (HTTP ' + res.status + ')');
	let answer;
	try { answer = JSON.parse(td.decode(res.bytes)); } catch { refuse('response', 'your workspace recovery reply is not readable'); }
	if (answer?.ok !== true || answer.workspaceId !== workspaceId) refuse('response', 'your workspace recovery reply is not readable');
	return Object.freeze(answer);
}

export function createCloudflarePlainStore(options = {}) { return workspacePlainStore(options); }

function workspacePlainStore(options, shared = null, area = null) {
	const {fetch: fetchFn, token, signal} = options;
	if (typeof fetchFn !== 'function') refuse('fetch', 'an injected fetch is required');
	const identity = workspaceIdentity(options), [, accountId, scriptName, origin, workspaceId, customFolder] = identity;
	const bearer = options.authorizedFetch === true ? null : typeof token === 'string' ? token : token?.accessToken;
	if (options.authorizedFetch !== true && (typeof bearer !== 'string' || !bearer || /[\x00-\x20\x7f]/.test(bearer))) refuse('auth', 'sign in to your workspace again');
	const rootPrefix = customFolder + '/', prefix = rootPrefix + (area ? area + '/' : '');
	const allowAreaRemove = options.allowAreaRemove === true;
	let root = shared;
	const http = shared?.http || createHTTP({fetch: fetchFn, signal, timeoutMs: options.timeoutMs ?? 30000, wait: options.wait, detectBlock: options.detectBlock});
	const contentTypeOf = file => (area && !HIDDEN_AREAS.has(area)) || (HIDDEN_AREAS.has(area) && String(file || '').startsWith('media--')) ? 'application/octet-stream'
		: /\.json$/i.test(file || '') ? 'application/json; charset=utf-8'
		: /\.(?:md|markdown)$/i.test(file || '') ? 'text/markdown; charset=utf-8' : 'application/octet-stream';
	const request = (method, query, {body, file = '', headers = {}, read = method === 'GET', max = PLAIN_MAX_BYTES} = {}) =>
		http.retry(() => http.request(origin + '/workspace/files?' + new URLSearchParams(query), {origin, method, body, exactTarget: true, maxBytes: max,
			headers: {...(bearer ? {authorization: 'Bearer ' + bearer} : {}), 'X-Rapier-Workspace': workspaceId,
				...headers, ...(body ? {'content-type': contentTypeOf(file)} : {})},
			inspect: response => {
				if (response.status === 401) refuse('auth', 'sign in to your workspace again');
				if (response.status === 403) refuse('permission', 'your workspace refused this sign-in');
				if (response.status === 429) return true;
				if (([200, 204, 404, 409, 410, 412, 413].includes(response.status) || response.status === 400 && query.since !== undefined) &&
					response.headers.get('X-Rapier-Workspace') !== workspaceId)
					refuse('connection', 'the workspace was replaced. your notes were not sent.');
				if (response.status === 413) refuse('too_large', 'the file is too large for this workspace; the note is kept');
				if (response.status === 507) refuse('quota', 'your workspace reached its storage allowance; the note is kept');
				return read && (response.status === 200 || response.status === 400 && query.since !== undefined);
			}}), response => response.status === 429 ? dailyAllowance(response) ? root.noteDailyLimit(response)
				: {error: Object.assign(new Error('your workspace is busy for now; notes are kept'), {code: 'rate'}), delay: retryAfter(response)}
			: response.status >= 500 && response.status !== 507 ? {error: Object.assign(new Error('your workspace is not answering for now; notes are kept'), {code: 'server'}), delay: retryAfter(response)} : null,
			method === 'GET' || method === 'HEAD');
	const unconfirmed = status => refuse('http', 'your workspace did not confirm the change (HTTP ' + status + '); the note is kept');
	const tagOf = response => { const tag = response.headers.get('etag')?.trim(); if (!ETAG.test(tag || '')) refuse('etag', 'your workspace gave no ETag; the file cannot be changed safely'); return tag; };
	const checkedName = file => plainName(file, {area});
	const pathOf = file => prefix + checkedName(file);
	const noteName = file => { checkedName(file); if (file === MARKER) refuse('authority', 'the destination marker is kept by sync'); return file; };
	async function read(file, method = 'GET') {
		const res = await request(method, {path: pathOf(file)});
		if (res.status === 404) return null;
		if (res.status !== 200) unconfirmed(res.status);
		return {bytes: res.bytes, rev: tagOf(res)};
	}
	async function write(file, bytes, condition) {
		plainBytes(bytes);
		const headers = condition.ifAbsent === true ? {'if-none-match': '*'} : ETAG.test(condition.ifRev || '') ? {'if-match': condition.ifRev}
			: refuse('conditional', 'a file is written only as new or over the ETag last read');
		if (file !== MARKER) await shared.destination.beforeWrite();
		const res = await request('PUT', {path: pathOf(file)}, {body: bytes, file, headers});
		if ([409, 412].includes(res.status)) throw plainConflict();
		if (res.status !== 200) unconfirmed(res.status);
		return {rev: tagOf(res)};
	}
	if (!shared) {
		let rows = new Map(), acceptedSequence = null, ready = null, held = null, listedMarkerRev = null, allowanceUntil = null;
		const clock = options.now ?? Date.now, allowanceKey = 'sync-allowance:' + JSON.stringify(identity);
		const nextUtcDay = at => Date.UTC(new Date(at).getUTCFullYear(), new Date(at).getUTCMonth(), new Date(at).getUTCDate() + 1);
		const check = (network = true) => { if (held) throw held; if (network) http.check(); };
		async function checkAllowance() {
			const at = clock();
			if (allowanceUntil === null && options.disk) {
				try {
					const bytes = await options.disk.get(allowanceKey);
					const saved = bytes ? JSON.parse(td.decode(bytes)) : null;
					allowanceUntil = Number.isSafeInteger(saved?.until) ? saved.until : 0;
				} catch { allowanceUntil = 0; }
			}
			if (allowanceUntil && at < allowanceUntil) refuse('daily_limit', "your workspace reached today's free limit; notes are kept");
			if (allowanceUntil && at >= allowanceUntil) {
				allowanceUntil = 0;
				try { await options.disk?.delete?.(allowanceKey); } catch {}
			}
		}
		function noteDailyLimit(response) {
			const at = clock(), header = response.headers.get('retry-after')?.trim() || '';
			const parsed = /^\d+(?:\.\d+)?$/.test(header) ? at + Math.ceil(Number(header) * 1000) : Date.parse(header);
			const until = Number.isFinite(parsed) && parsed > at ? Math.ceil(parsed) : nextUtcDay(at);
			allowanceUntil = until;
			try { void options.disk?.put?.(allowanceKey, te.encode(JSON.stringify({until})))?.catch?.(() => {}); } catch {}
			refuse('daily_limit', "your workspace reached today's free limit; notes are kept");
		}
		const readMarker = async () => {
			const row = await read(MARKER);
			if (listedMarkerRev !== null && row && row.rev !== listedMarkerRev) {
				held = Object.assign(new Error('the destination marker changed during the listing'), {code: 'connection'});
				throw held;
			}
			return row;
		};
		const destination = createPlainDestination({disk: options.disk, place: options.place,
			identity: () => identity, read: readMarker,
			write: bytes => write(MARKER, bytes, {ifAbsent: true}), stat: () => read(MARKER, 'HEAD')});
		const scopedPath = path => {
			if (typeof path !== 'string' || path.split('/').some(part => !part || part === '.' || part === '..'))
				refuse('authority', 'the listing names a path outside the connected folder');
			return path;
		};
		const relativeName = path => {
			if (typeof path !== 'string' || !path.startsWith(rootPrefix)) refuse('authority', 'the listing names a file outside the connected folder');
			return scopedPath(path.slice(rootPrefix.length));
		};
		const storedRow = row => {
			if (!row || typeof row.path !== 'string' || !ETAG.test(row.rev || '') || !Number.isSafeInteger(row.size) || row.size < 0)
				refuse('response', 'your workspace sent an incomplete file list. try syncing again');
			scopedPath(row.path);
			return {path: row.path, rev: row.rev, size: row.size};
		};
		async function restore() {
			const saved = await destination.cursor();
			if (!Number.isSafeInteger(saved?.sequence) || saved.sequence < 0 || !Array.isArray(saved.rows)) return;
			const staged = new Map();
			try {
				for (const value of saved.rows) { const row = storedRow(value); if (staged.has(row.path)) return; staged.set(row.path, row); }
			} catch { return; }
			if (staged.get(MARKER)?.size !== 33) return;
			await destination.check(staged.get(MARKER)); http.check();
			rows = staged; acceptedSequence = saved.sequence;
		}
		async function connect() {
			check(); await checkAllowance();
			ready ??= (async () => { await destination.connect(); await restore(); return true; })();
			try { await ready; } catch (error) { ready = null; throw error; }
			destination.place; check(); return true;
		}
		const sequenceOf = response => {
			const value = response.headers.get('X-Rapier-Sequence');
			if (!/^(0|[1-9][0-9]*)$/.test(value || '') || !Number.isSafeInteger(Number(value))) refuse('cursor', 'your workspace did not finish checking for changes. try syncing again');
			return Number(value);
		};
		async function scan() {
			await connect();
			let since = acceptedSequence, staged = since === null ? new Map() : new Map(rows), cursor = null, seenSequence = null, restarts = 0;
			const cursors = new Set(), names = new Set();
			for (let pages = 0; pages < 1000; pages++) {
				const res = await request('GET', {prefix: rootPrefix, ...(since === null ? {} : {since: String(since)}), ...(cursor ? {cursor} : {})}, {max: 4 * 1024 * 1024});
				if (res.status === 400 && since !== null) {
					let problem; try { problem = JSON.parse(td.decode(res.bytes)); } catch {}
					if (problem?.error === 'invalid_sequence') {
						held = Object.assign(new Error('your workspace sync history reset. stop syncing, then connect again'), {code: 'authority'});
						throw held;
					}
				}
				if (res.status === 410 && since !== null) {
					since = null; staged = new Map(); cursor = null; seenSequence = null; cursors.clear(); names.clear(); continue;
				}
				if (res.status === 409 && cursor !== null && restarts < 4) {
					restarts++; staged = since === null ? new Map() : new Map(rows); cursor = null; seenSequence = null; cursors.clear(); names.clear(); continue;
				}
				if (res.status !== 200 && !(res.status === 204 && since !== null && cursor === null)) unconfirmed(res.status);
				const sequence = sequenceOf(res);
				if (acceptedSequence !== null && sequence < acceptedSequence || seenSequence !== null && sequence !== seenSequence)
					refuse('cursor', 'your workspace changed while syncing. try syncing again');
				seenSequence = sequence;
				let page = null;
				if (res.status === 200) {
					try { page = JSON.parse(td.decode(res.bytes)); } catch { refuse('response', 'your workspace listing is not readable'); }
					if (!Array.isArray(page?.files) || typeof page.complete !== 'boolean' || page.seq !== sequence)
						refuse('response', 'your workspace listing is not readable');
					if (since !== null && page.files.length && sequence === since) refuse('cursor', 'your workspace did not finish checking for changes. try syncing again');
					for (const value of page.files) {
						const path = relativeName(value?.path);
						if (since === null && (names.has(path) || 'deleted' in value)) refuse('listing', 'the complete listing repeats or removes a file');
						names.add(path);
						if (value.deleted === true) staged.delete(path);
						else {
							if ('deleted' in value) refuse('response', 'the changed file is not readable');
							const rev = typeof value.etag === 'string' ? '"' + value.etag + '"' : '';
							staged.set(path, storedRow({path, rev, size: value.bytes}));
						}
					}
					if (staged.size > MAX_LIST_ROWS || names.size > MAX_LIST_ROWS) refuse('too_large', 'the folder has too many files to list in one sync');
				}
				if (res.status === 204 || page.complete) {
					listedMarkerRev = staged.get(MARKER)?.rev ?? null;
					try { await destination.check(staged.get(MARKER)); }
					finally { listedMarkerRev = null; }
					if (staged.get(MARKER)?.size !== 33) refuse('connection', 'the sync folder does not match. stop syncing, then connect again.');
					await destination.save({sequence, rows: [...staged.values()]});
					check(); rows = staged; acceptedSequence = sequence; return;
				}
				if (!page.files.length || typeof page.cursor !== 'string' || !page.cursor || cursors.has(page.cursor))
					refuse('cursor', 'your workspace did not finish listing the folder. try syncing again');
				cursor = page.cursor; cursors.add(cursor);
			}
			refuse('too_large', 'the folder has too many files to list in one sync');
		}
		async function destinationIdentity({create = false} = {}) {
			check(); await checkAllowance();
			await destination.connect({create}); await connect();
			return Object.freeze({accountId, scriptName, endpoint: origin, workspaceId, folder: customFolder, marker: destination.marker, storePlace: destination.place});
		}
		const parseRetainedSlot = path => {
			if (typeof path !== 'string' || !path.startsWith('.rapier/removed/')) return null;
			const rest = path.slice('.rapier/removed/'.length), slash = rest.indexOf('/');
			if (slash <= 0) return null;
			const slot = rest.slice(0, slash), after = rest.slice(slash + 1);
			if (!after.startsWith(rootPrefix)) return null;
			const file = after.slice(rootPrefix.length);
			if (!file || file.includes('/') || file === MARKER || plainIgnoredName(file) || file.startsWith('.')) return null;
			try { plainName(file); } catch { return null; }
			const match = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z-/.exec(slot);
			const at = match ? Date.parse(`${match[1]}T${match[2]}:${match[3]}:${match[4]}.${match[5]}Z`) : 0;
			return {retainedPath: path, file, at: Number.isFinite(at) ? at : 0};
		};
		async function serverRemoved() {
			await connect();
			const out = [], cursors = new Set();
			let cursor = null;
			for (let pages = 0; pages < 16; pages++) {
				const res = await request('GET', {prefix: '.rapier/removed/', ...(cursor ? {cursor} : {})}, {max: 4 * 1024 * 1024});
				if (res.status !== 200) unconfirmed(res.status);
				let page;
				try { page = JSON.parse(td.decode(res.bytes)); } catch { refuse('response', 'your workspace listing is not readable'); }
				if (!Array.isArray(page?.files) || typeof page.complete !== 'boolean') refuse('response', 'your workspace listing is not readable');
				for (const row of page.files) {
					const parsed = parseRetainedSlot(row?.path);
					if (!parsed || !/\.(?:md|markdown)$/i.test(parsed.file)) continue;
					const rev = typeof row.etag === 'string' ? '"' + row.etag + '"' : '';
					if (!ETAG.test(rev) || !Number.isSafeInteger(row.bytes) || row.bytes < 0) continue;
					out.push(Object.freeze({...parsed, bytes: row.bytes, rev}));
				}
				if (page.complete) return out.sort((a, b) => b.at - a.at || a.file.localeCompare(b.file));
				if (typeof page.cursor !== 'string' || !page.cursor || cursors.has(page.cursor)) break;
				cursor = page.cursor; cursors.add(cursor);
			}
			return out.sort((a, b) => b.at - a.at || a.file.localeCompare(b.file));
		}
		async function readServerRemoved(retainedPath) {
			const parsed = parseRetainedSlot(retainedPath);
			if (!parsed) refuse('authority', 'the retained file is outside the connected folder');
			await connect();
			const res = await request('GET', {path: retainedPath});
			if (res.status === 404) return null;
			if (res.status !== 200) unconfirmed(res.status);
			return {bytes: res.bytes, rev: tagOf(res)};
		}
		root = shared = {http, destination, destinationIdentity, connect, check, noteDailyLimit, poll: plainPoll(scan), rows: () => rows, serverRemoved, readServerRemoved};
	}
	const areas = new Map();
	return Object.freeze({
		pause: http.pause, prefix, get place() { shared.check(false); return shared.destination.place; },
		connect: shared.connect, destinationIdentity: shared.destinationIdentity,
		...(area ? {} : {serverRemoved: shared.serverRemoved, readServerRemoved: shared.readServerRemoved}),
		async beginPoll() {
			await shared.connect(); shared.destination.beginPass();
			try { await shared.poll.begin(); } catch (error) { shared.destination.endPass(); throw error; }
		},
		endPoll() { shared.poll.end(); shared.destination.endPass(); },
		markerRows() { shared.check(); const row = shared.rows().get(MARKER); return row ? [{name: MARKER, rev: row.rev, size: row.size}] : []; },
		area: name => {
			if (area || !AREAS.has(name)) refuse('authority', 'your workspace keeps only attachments and audio beside notes');
			if (!areas.has(name)) areas.set(name, workspacePlainStore(options, shared, name));
			return areas.get(name);
		},
		async list() {
			shared.check(); await shared.poll.read(); shared.check();
			const relative = prefix.slice(rootPrefix.length);
			return [...shared.rows().values()].filter(row => row.path.startsWith(relative) && row.path.slice(relative.length) !== MARKER &&
				!row.path.slice(relative.length).includes('/') && !plainIgnoredName(row.path.slice(relative.length)))
				.map(({path, rev, size}) => ({name: path.slice(relative.length), rev, size}));
		},
		async get(file) { checkedName(file); await shared.connect(); return read(file); },
		async put(file, bytes, condition = {}) {
			noteName(file); await shared.connect(); shared.destination.beginPass();
			try { return await write(file, bytes, condition); } finally { shared.destination.endPass(); }
		},
		async remove(file, {ifRev} = {}) {
			noteName(file); await shared.connect();
			if (area && !allowAreaRemove && area !== '.rapier-settings' && !HIDDEN_AREAS.has(area)) refuse('conditional', 'your workspace keeps attachments and audio; remove them in your account');
			if (!ETAG.test(ifRev || '')) refuse('conditional', 'a file is removed only at the ETag last read');
			shared.destination.beginPass();
			try {
				await shared.destination.beforeWrite();
				const res = await request('DELETE', {path: pathOf(file)}, {headers: {'if-match': ifRev}});
				if (res.status === 404) return false;
				if (res.status === 412) throw plainConflict();
				if (res.status !== 204) unconfirmed(res.status);
				return true;
			} finally { shared.destination.endPass(); }
		},
	});
}
