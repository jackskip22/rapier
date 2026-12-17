// SPDX-License-Identifier: AGPL-3.0-only
import {createHTTP, refuse, retryAfter} from './provider-http.mjs';
import {workspaceOrigin} from './workspace-oauth.mjs';
import {plainConflict, plainName, plainIgnoredName, plainBytes, plainFolder, PLAIN_MAX_BYTES} from './plain-store.mjs';
import {plainPoll} from './plain-poll.mjs';

const td = new TextDecoder('utf-8', {fatal: true});
const ETAG = /^"[^"\x00-\x1f]{1,200}"$/;
const HIDDEN_AREAS = new Set(['.rapier/history', '.rapier/removed']);
const AREAS = new Set(['attachments', 'audio', '.rapier-settings', ...HIDDEN_AREAS]);

export {workspaceOrigin};

export function createWorkspacePlainStore(options = {}) { return workspacePlainStore(options); }

function workspacePlainStore(options, shared = null, area = null) {
	const {fetch: fetchFn, token, signal} = options;
	if (typeof fetchFn !== 'function') refuse('fetch', 'an injected fetch is required');
	const bearer = options.authorizedFetch === true ? null : typeof token === 'string' ? token : token?.accessToken;
	if (options.authorizedFetch !== true && (typeof bearer !== 'string' || !bearer || /[\x00-\x20\x7f]/.test(bearer))) refuse('auth', 'sign in to your workspace again');
	const customFolder = options.folder !== undefined ? plainFolder(options.folder, 'choose a folder name').join('/') : 'notes';
	const rootPrefix = customFolder + '/', prefix = rootPrefix + (area ? area + '/' : '');
	const allowAreaRemove = options.allowAreaRemove === true;
	const origin = workspaceOrigin(options.endpoint);
	const workspaceId = options.workspaceId;
	if (workspaceId !== undefined && (typeof workspaceId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(workspaceId)))
		refuse('connection', 'the workspace identity is not readable. your notes were not sent.');
	const http = shared?.http || createHTTP({fetch: fetchFn, signal, timeoutMs: options.timeoutMs ?? 30000, wait: options.wait});
	const contentTypeOf = file => {
		if (area && !HIDDEN_AREAS.has(area)) return 'application/octet-stream';
		if (HIDDEN_AREAS.has(area)) return /\.(?:md|markdown)$/i.test(file || '') && !String(file).startsWith('media--') ? 'text/markdown; charset=utf-8' : 'application/octet-stream';
		if (/\.json$/i.test(file || '')) return 'application/json; charset=utf-8';
		if (options.folder === undefined) return 'text/markdown; charset=utf-8';
		return /\.(?:md|markdown)$/i.test(file || '') ? 'text/markdown; charset=utf-8' : 'application/octet-stream';
	};
	const request = (method, query, {body, file = '', headers = {}, read = method === 'GET', max = PLAIN_MAX_BYTES} = {}) =>
		http.retry(() => http.request(origin + '/workspace/files?' + new URLSearchParams(query), {origin, method, body, exactTarget: true, maxBytes: max,
			headers: {...(bearer ? {authorization: 'Bearer ' + bearer} : {}), ...(workspaceId ? {'X-Rapier-Workspace': workspaceId} : {}),
				...headers, ...(body ? {'content-type': contentTypeOf(file)} : {})},
			inspect: response => {
				if (response.status === 401) refuse('auth', 'sign in to your workspace again');
				if (response.status === 403) refuse('permission', 'your workspace refused this sign-in');
				if (response.status === 507) refuse('quota', 'your bucket reached its storage allowance; the note is kept');
				if (workspaceId && [200, 204, 404, 409, 412].includes(response.status) && response.headers.get('X-Rapier-Workspace') !== workspaceId)
					refuse('connection', 'the workspace was replaced. your notes were not sent.');
				return read && response.status === 200;
			}}), response => response.status === 429 ? {error: Object.assign(new Error('your workspace reached today\'s allowance; notes are kept'), {code: 'rate'}), delay: retryAfter(response)}
			: response.status >= 500 && response.status !== 507 ? {error: Object.assign(new Error('your workspace is not answering for now; notes are kept'), {code: 'server'}), delay: retryAfter(response)} : null,
			method === 'GET' || method === 'HEAD');
	const unconfirmed = status => refuse(status === 507 ? 'quota' : 'http', `your workspace did not confirm the change (HTTP ${status}); the note is kept`);
	const tagOf = response => { const tag = response.headers.get('etag')?.trim(); if (!ETAG.test(tag || '')) refuse('etag', 'your workspace gave no ETag; the file cannot be changed safely'); return tag; };
	const pathOf = file => prefix + plainName(file, {area});
	if (!shared) {
		let rows = [];
		const scan = async () => {
			const out = [], seen = new Set();
			let cursor = null;
			for (let pages = 0; pages < 1000; pages++) {
				const res = await request('GET', {prefix: rootPrefix, ...(cursor ? {cursor} : {})}, {max: 4 * 1024 * 1024});
				if (res.status !== 200) unconfirmed(res.status);
				let page; try { page = JSON.parse(td.decode(res.bytes)); } catch { refuse('response', 'your workspace listing is not readable'); }
				if (!Array.isArray(page?.files)) refuse('response', 'your workspace listing is not readable');
				for (const row of page.files) {
					if (typeof row?.path !== 'string' || !row.path.startsWith(rootPrefix)) refuse('authority', 'the listing names a file outside notes');
					const name = row.path.slice(rootPrefix.length);
					if (seen.has(name)) refuse('listing', 'the listing names one file twice'); seen.add(name);
					const rev = typeof row.etag === 'string' ? '"' + row.etag + '"' : '';
					if (!Number.isSafeInteger(row.bytes) || row.bytes < 0 || !ETAG.test(rev)) refuse('response', 'your workspace listed a file without a readable size or version');
					if (!name || name.includes('\\') || name.split('/').some(part => !part || part === '.' || part === '..')) refuse('authority', 'the listing names a file outside notes');
					out.push({path: name, rev, size: row.bytes});
				}
				if (page.complete === true) return out;
				if (typeof page.cursor !== 'string' || !page.cursor || page.cursor === cursor) refuse('cursor', 'your workspace did not finish listing the folder. try syncing again');
				cursor = page.cursor;
			}
			refuse('too_large', 'the folder has too many files to list in one sync');
		};
		shared = {http, poll: plainPoll(async () => { const next = await scan(); http.check(); rows = next; }), rows: () => rows};
	}
	const areas = new Map();
	return Object.freeze({
		pause: http.pause, prefix, place: origin + '/' + customFolder + (workspaceId ? '#' + workspaceId : ''),
		async connect() { await shared.poll.begin(); shared.poll.end(); return true; },
		async destinationIdentity() { await this.connect(); return {endpoint: origin, folder: customFolder}; },
		beginPoll: shared.poll.begin, endPoll: shared.poll.end,
		area: name => {
			if (area || !AREAS.has(name)) refuse('authority', 'your workspace keeps only attachments and audio beside notes');
			if (!areas.has(name)) areas.set(name, workspacePlainStore(options, shared, name));
			return areas.get(name);
		},
		async list() {
			http.check(); await shared.poll.read(); http.check();
			const relative = prefix.slice(rootPrefix.length);
			return shared.rows().filter(row => row.path.startsWith(relative) && row.path.slice(relative.length) !== '.rapier-sync' && !row.path.slice(relative.length).includes('/') && !plainIgnoredName(row.path.slice(relative.length)))
				.map(({path, rev, size}) => ({name: path.slice(relative.length), rev, size}));
		},
		async get(file) {
			const res = await request('GET', {path: pathOf(file)});
			if (res.status === 404) return null;
			if (res.status !== 200) unconfirmed(res.status);
			return {bytes: res.bytes, rev: tagOf(res)};
		},
		async put(file, bytes, condition = {}) {
			plainBytes(bytes);
			const headers = condition.ifAbsent === true ? {'if-none-match': '*'} : ETAG.test(condition.ifRev || '') ? {'if-match': condition.ifRev}
				: refuse('conditional', 'a file is written only as new or over the ETag last read');
			const res = await request('PUT', {path: pathOf(file)}, {body: bytes, file, headers});
			if ([409, 412].includes(res.status)) throw plainConflict();
			if (res.status !== 200) unconfirmed(res.status);
			return {rev: tagOf(res)};
		},
		async remove(file, {ifRev} = {}) {
			if (area && !allowAreaRemove && area !== '.rapier-settings' && !HIDDEN_AREAS.has(area)) refuse('conditional', 'your workspace keeps attachments and audio; remove them in your account');
			if (!ETAG.test(ifRev || '')) refuse('conditional', 'a file is removed only at the ETag last read');
			const res = await request('DELETE', {path: pathOf(file)}, {headers: {'if-match': ifRev}});
			if (res.status === 404) return false;
			if (res.status === 412) throw plainConflict();
			if (res.status !== 204) unconfirmed(res.status);
			return true;
		},
	});
}
