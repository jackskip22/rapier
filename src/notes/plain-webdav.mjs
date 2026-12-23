// SPDX-License-Identifier: AGPL-3.0-only
import {createHTTP, refuse, retryAfter} from './provider-http.mjs';
import {parseWebDAVMultistatus, isStrongWebDAVETag, checkedWebDAVURL, webDAVLanHost} from './webdav-wire.mjs';
import {copySource, plainConflict, plainName, plainProbeName, plainIgnoredName, plainBytes, sameBytes, PLAIN_MAX_BYTES, areaName, plainFilePath} from './plain-store.mjs';
import {plainPoll} from './plain-poll.mjs';
import {createPlainDestination} from './plain-destination.mjs';

const te = new TextEncoder();
const PROP = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="http://calendarserver.org/ns/"><d:prop><d:resourcetype/><d:getetag/><d:getcontentlength/><c:getctag/></d:prop></d:propfind>';
const FILE_ID = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:prop><oc:fileid/></d:prop></d:propfind>';
const CHECK = '.rapier-plain-check';
const COPY_FLOOR = 1024 * 1024;
const MARKER = '.rapier-sync';
const CONDITIONAL_PROOF = 2;
const AREAS = new Set(['files', '.rapier-cards', '.rapier-settings', '.rapier/history', '.rapier/removed']);

export function createWebDAVPlainStore(options = {}) { return webDAVPlainStore(options); }

function webDAVPlainStore(options, shared = null) {
	const {fetch: fetchFn, endpoint, username, password, authorizeEndpoint, signal} = options;
	if (typeof fetchFn !== 'function' || typeof authorizeEndpoint !== 'function') refuse('config', 'an injected HTTP client and an endpoint authorization check are required');
	if (typeof endpoint !== 'string' || !/^https?:\/\//i.test(endpoint)) refuse('config', 'enter the WebDAV folder for your files');
	const configured = checkedWebDAVURL(endpoint.endsWith('/') ? endpoint : endpoint + '/'), origin = configured.url.origin, folder = configured.parts;
	const area = options.area;
	const checkedName = value => {
		if (!area && typeof value === 'string' && value.includes('/') && /\.md$/i.test(value)) {
			const segs = value.split('/');
			if (segs.length <= 16) {
				for (let i = 0; i < segs.length - 1; i++) plainName(segs[i], {area: 'folder'});
				plainName(segs.at(-1));
				return value;
			}
		}
		return plainName(value, {area});
	};
	if (!folder.length) refuse('config', 'choose a folder inside the WebDAV server, not its root');
	if (typeof username !== 'string' || !username || /[:\x00-\x1f\x7f]/.test(username) || typeof password !== 'string' || !password || /[\x00-\x1f\x7f]/.test(password)) refuse('auth', 'a WebDAV username and app password are required');
	const network = options.network ?? 'public', cleartext = configured.url.protocol === 'http:';
	if (!['public', 'lan'].includes(network) || webDAVLanHost(configured.url.hostname) && network !== 'lan') refuse('network_scope', 'a local server must be chosen as LAN storage');
	if (cleartext && !(network === 'lan' && options.allowInsecureLan === true)) refuse('tls', 'use HTTPS; cleartext is only for an accepted LAN server');
	let binary = ''; for (const b of te.encode(username + ':' + password)) binary += String.fromCharCode(b);
	const authorization = 'Basic ' + btoa(binary), http = createHTTP({fetch: fetchFn, signal, timeoutMs: options.timeoutMs ?? 30000, wait: options.wait});
	const urlFor = (parts, collection = false) => origin + '/' + parts.map(encodeURIComponent).join('/') + (collection ? '/' : '');
	const classify = response => response && (response.status === 429 || response.status >= 500 && ![501, 507].includes(response.status))
		? {error: Object.assign(new Error('the WebDAV server is refusing requests for now; notes are kept'), {code: response.status === 429 ? 'rate' : 'server'}), delay: retryAfter(response)} : null;
	async function request(method, parts, {collection = false, headers = {}, body, read = false, max = PLAIN_MAX_BYTES, probeReport = false} = {}) {
		const url = urlFor(parts, collection);
		return http.retry(() => http.request(url, {origin, method, body, allowHTTP: cleartext, maxBytes: max,
			headers: {Authorization: authorization, ...headers},
			prepare: async requestSignal => {
				if (await authorizeEndpoint(Object.freeze({url, origin, network, cleartext, signal: requestSignal})) !== true) refuse('network_scope', 'this server is not allowed on the current network; no credential was sent');
				return {};
			},
			inspect: response => {
				if (response.status === 401) refuse('auth', 'the WebDAV server refused the username or app password');
				if (response.status === 403 && method !== 'REPORT') refuse('permission', 'the WebDAV server does not allow this folder');
				return read && response.status >= 200 && response.status < 300;
			}}).catch(error => {
				if (probeReport && error?.code === 'network' && error.unanswered === true) return null;
				throw error;
			}), classify, method === 'GET' || method === 'HEAD' || method === 'PROPFIND' || method === 'REPORT');
	}
	const copyTo = (from, to, rev) => request('COPY', from, {headers: {Destination: urlFor(to), Overwrite: 'F', Depth: '0', 'If-Match': rev}});
	async function proveCopy() {
		const names = [0, 1].map(() => CHECK + '-' + crypto.randomUUID()), bodies = [new Uint8Array([0, 13, 10]), new Uint8Array([255, 10])], tags = [];
		try {
			for (let i = 0; i < 2; i++) {
				const made = await request('PUT', at(names[i], names[i]), {headers: {'If-None-Match': '*', 'Content-Type': 'application/octet-stream'}, body: bodies[i]});
				if (![200, 201, 204].includes(made.status)) return false;
				tags[i] = (await read(names[i], names[i]))?.rev; if (!tags[i]) return false;
			}
			if ((await copyTo(at(names[0], names[0]), at(names[1], names[1]), tags[0])).status !== 412) return false;
			const kept = await read(names[1], names[1]);
			return kept?.rev === tags[1] && sameBytes(kept.bytes, bodies[1]);
		} catch (error) { if (error?.unanswered === true || error?.code === 'permission') return false; throw error; }
		finally {
			for (const name of names) try { const left = await read(name, name); if (left) await request('DELETE', at(name, name), {headers: {'If-Match': left.rev}}); } catch {}
		}
	}
	async function copied(file, target, bytes, copy) {
		shared.copies ??= proveCopy(); shared.copies.catch(() => { shared.copies = null; });
		if (!await shared.copies) return null;
		const res = await copyTo([...folder, ...copy.name.split('/')], target, copy.rev);
		if (![201, 204].includes(res.status)) return null;
		const back = await read(file);
		if (!back || !sameBytes(back.bytes, bytes)) throw plainConflict();
		return {rev: back.rev, same: true};
	}
	const unconfirmed = status => refuse(status === 507 ? 'quota' : 'http', `the WebDAV server did not confirm the change (HTTP ${status}); the note is kept`);
	async function listing(parts, depth) {
		const res = await request('PROPFIND', parts, {collection: depth === 1, headers: {Depth: String(depth), 'Content-Type': 'application/xml; charset=utf-8'}, body: PROP, read: true, max: 8 * 1024 * 1024});
		if (res.status === 404) return null;
		if ([200, 405, 501].includes(res.status)) refuse('collection', 'collection');
		if (res.status !== 207) unconfirmed(res.status);
		const rows = parseWebDAVMultistatus(res.bytes), seen = new Set();
		for (const row of rows) {
			const href = checkedWebDAVURL(row.href, origin);
			if (href.parts.length < parts.length || href.parts.length > parts.length + depth || parts.some((part, i) => href.parts[i] !== part)) refuse('authority', 'your webdav server listed a file outside the sync folder');
			const id = href.parts.join('/');
			if (seen.has(id)) refuse('listing', 'your webdav server listed one file twice'); seen.add(id);
			if (row.status < 200 || row.status >= 300) refuse('listing', 'part of the folder list failed. try syncing again');
			row.parts = href.parts;
		}
		return rows;
	}
	const at = (file, expected) => {
		if (!expected && (!area || area === 'files') && typeof file === 'string' && file.includes('/')) {
			checkedName(file);
			return [...folder, ...file.split('/')];
		}
		return [...folder, plainProbeName(file, expected, {area})];
	};
	let collection = null;
	function ensureCollection({creatingMarker = false} = {}) {
		collection ??= (async () => {
			if (shared && folder.length > shared.folder.length + 1) {
				const parent = folder.slice(0, -1), parentSelf = await listing(parent, 0);
				if (!parentSelf) {
					if (!creatingMarker) await destination.beforeWrite();
					const madeParent = await request('MKCOL', parent, {collection: true});
					if (![201, 405].includes(madeParent.status)) refuse('collection', 'the WebDAV folder could not be made; choose an existing folder');
				} else if (parentSelf[0].collection !== true) refuse('collection', 'the WebDAV folder is a file');
			}
			const self = await listing(folder, 0);
			if (!self) {
				if (!creatingMarker) await destination.beforeWrite();
				const made = await request('MKCOL', folder, {collection: true});
				if (made.status !== 201) refuse('collection', 'the WebDAV folder could not be made; choose an existing folder');
			} else if (self[0].collection !== true) refuse('collection', 'the WebDAV folder is a file');
		})();
		collection.catch(() => { collection = null; });
		return collection;
	}
	const destination = shared?.destination || createPlainDestination({disk: options.disk, place: options.place,
		identity: () => ['webdav', urlFor(folder, true), username], read: () => read(MARKER),
		stat: async () => {
			const res = await request('HEAD', at(MARKER));
			if (res.status === 404) return null;
			if (res.status !== 200) unconfirmed(res.status);
			const rev = res.headers.get('etag')?.trim();
			if (!isStrongWebDAVETag(rev)) refuse('etag', 'the WebDAV server gave no strong ETag for the destination marker');
			return {rev};
		},
		write: async bytes => {
			await ensureCollection({creatingMarker: true});
			const res = await request('PUT', at(MARKER), {headers: {'If-None-Match': '*', 'Content-Type': 'application/octet-stream'}, body: bytes});
			if (res.status === 412) throw plainConflict();
			if (![200, 201, 204].includes(res.status)) unconfirmed(res.status);
			return {rev: res.headers.get('etag')?.trim()};
		}});
	let ready = null, admitted = false;
	function connect() {
		if (shared && shared.connect !== connect) return shared.connect();
		if (admitted) destination.place;
		ready ??= (async () => {
			await destination.connect({create: false}); collection = Promise.resolve();
			const saved = await destination.cursor();
			shared.restore(saved);
			if (saved?.proof === CONDITIONAL_PROOF) { admitted = true; return true; }
			destination.beginPass();
			try {
				const name = CHECK + '-' + crypto.randomUUID(), probe = at(name, name);
				const unsafe = () => refuse('conditional', 'this WebDAV server does not enforce conditional writes. syncing would overwrite other apps\' changes, so nothing was written');
				await destination.beforeWrite();
				const first = await request('PUT', probe, {headers: {'If-None-Match': '*', 'Content-Type': 'application/octet-stream'}, body: new Uint8Array()});
				if (first.status !== 201) { if ([200, 204, 412].includes(first.status)) unsafe(); unconfirmed(first.status); }
				const createdTag = first.headers.get('etag')?.trim();
				if (!isStrongWebDAVETag(createdTag)) unsafe();
				let current = await read(name, name), stale;
				if (!current || current.rev !== createdTag || current.bytes.length) unsafe();
				const unchanged = async () => {
					const back = await read(name, name);
					if (!back || back.rev !== current.rev || back.bytes.length !== current.bytes.length || !back.bytes.every((b, i) => b === current.bytes[i])) unsafe();
				};
				const wrong = '"rapier-check-' + crypto.randomUUID() + '"';
				for (const headers of [{'If-None-Match': '*'}, {'If-Match': wrong}]) {
					const result = await request('PUT', probe, {headers: {...headers, 'Content-Type': 'application/octet-stream'}, body: te.encode('rapier check old')});
					if (result.status !== 412) unsafe();
					await unchanged();
				}
				const del = await request('DELETE', probe, {headers: {'If-Match': wrong}});
				if (del.status !== 412) unsafe();
				await unchanged();
				const found = await request('PROPFIND', probe, {headers: {Depth: '0', 'Content-Type': 'application/xml; charset=utf-8'}, body: FILE_ID, read: true, max: 1024 * 1024});
				const pinned = found.status === 207 && /fileid(?:\s[^>]*)?>\s*[^<\s]/.test(new TextDecoder().decode(found.bytes)) ? {'X-OC-Mtime': '1000000000'} : {};
				let sameSecond = false;
				for (let write = 0; write < 8 && (write < 2 || !sameSecond); write++) {
					const expected = te.encode(write % 2 ? 'rapier check two' : 'rapier check one');
					const res = await request('PUT', probe, {headers: {...pinned, 'If-Match': current.rev, 'Content-Type': 'application/octet-stream'}, body: expected});
					if (![200, 204].includes(res.status)) unsafe();
					const answerTag = res.headers.get('etag')?.trim();
					if (!isStrongWebDAVETag(answerTag)) unsafe();
					const next = await read(name, name);
					if (!next || next.rev === current.rev || answerTag !== next.rev || next.bytes.length !== expected.length || !next.bytes.every((b, i) => b === expected[i])) unsafe();
					if (next.bytes.length === current.bytes.length && current.fileIdentity !== undefined && current.fileIdentity === next.fileIdentity) unsafe();
					if (next.second !== undefined && next.second === current.second) sameSecond = true;
					stale = current.rev; current = next;
				}
				if (pinned['X-OC-Mtime'] && !sameSecond) unsafe();
				for (const method of ['PUT', 'DELETE']) {
					const late = await request(method, probe, {headers: {'If-Match': stale, 'Content-Type': 'application/octet-stream'}, ...(method === 'PUT' ? {body: te.encode('rapier check old')} : {})});
					if (late.status !== 412) unsafe();
					await unchanged();
				}
				const removed = await request('DELETE', probe, {headers: {'If-Match': current.rev}});
				if (![200, 204].includes(removed.status) || await read(name, name) !== null) unsafe();
				await destination.save({...saved, proof: CONDITIONAL_PROOF}); admitted = true;
				return true;
			} finally { destination.endPass(); }
		})();
		ready.catch(() => { ready = null; });
		return ready;
	}
	async function read(file, expected) {
		const res = await request('GET', at(file, expected), {read: true});
		if (res.status === 404) return null;
		if (res.status !== 200) unconfirmed(res.status);
		const etag = res.headers.get('etag')?.trim();
		if (!isStrongWebDAVETag(etag)) refuse('etag', 'the WebDAV server gave no strong ETag for this file; it cannot be changed safely');
		const row = {bytes: res.bytes, rev: etag};
		if (expected) {
			const seconds = Date.parse(res.headers.get('last-modified')) / 1000;
			const suffix = `-${seconds}-${res.bytes.length}"`;
			if (Number.isInteger(seconds)) row.second = seconds;
			if (Number.isInteger(seconds) && etag.endsWith(suffix)) row.fileIdentity = etag.slice(1, -suffix.length);
		}
		return row;
	}
	const quoteETag = value => /^[\x21\x23-\x7e\x80-\xff]+$/.test(value || '') ? '"' + value + '"' : value;
	const isNestedDavNote = parts => parts.length > folder.length + 1 && parts.length <= folder.length + 16 &&
		parts.slice(folder.length, -1).every(p => p && !p.startsWith('.') && !plainIgnoredName(p)) &&
		/\.md$/i.test(parts.at(-1)) && !plainFilePath(parts.slice(folder.length).join('/'));
	const inSyncArea = parts => parts.length === folder.length + 1 || parts.length === folder.length + 2 && ['.rapier-cards', '.rapier-settings'].includes(parts[folder.length]) || areaName(parts.slice(folder.length).join('/'), 'files') !== null ||
		parts.length === folder.length + 3 && parts[folder.length] === '.rapier' && ['history', 'removed'].includes(parts[folder.length + 1]) || isNestedDavNote(parts);
	const files = rows => {
		const out = [];
		for (const row of rows) {
			if (row.collection !== false) continue;
			if (area === 'files') {
				const name = areaName(row.parts.slice(folder.length).join('/'), 'files'), etag = quoteETag(row.etag);
				if (name === null) continue;
				if (!isStrongWebDAVETag(etag)) refuse('etag', 'etag');
				out.push({name, rev: etag, ...(Number.isSafeInteger(row.size) ? {size: row.size} : {})}); continue;
			}
			const direct = row.parts.length === folder.length + 1;
			const nested = !area && isNestedDavNote(row.parts);
			if (!direct && !nested) continue;
			const leaf = row.parts.at(-1);
			if (leaf === MARKER || plainIgnoredName(leaf)) continue;
			const name = direct ? leaf : row.parts.slice(folder.length).join('/');
			const etag = quoteETag(row.etag);
			if (!isStrongWebDAVETag(etag)) refuse('etag', 'etag');
			out.push({name, rev: etag, ...(Number.isSafeInteger(row.size) ? {size: row.size} : {})});
		}
		return out;
	};
	if (!shared) {
		let rows = new Map(), token = null, reports = true, fallback = new Map();
		const restore = saved => {
			if (!Array.isArray(saved?.rows)) return;
			rows = new Map(saved.rows); token = saved.token; reports = saved.reports; fallback = new Map(saved.fallback);
		};
		const publish = async (nextRows, nextToken, nextReports, nextFallback) => {
			if (admitted) {
				const marker = nextRows.get([...folder, MARKER].join('/'));
				await destination.check(marker && {rev: marker.etag});
				await destination.save({proof: CONDITIONAL_PROOF, rows: [...nextRows], token: nextToken, reports: nextReports, fallback: [...nextFallback]});
			}
			http.check(); rows = nextRows; token = nextToken; reports = nextReports; fallback = nextFallback;
		};
		const xml = value => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
		const refresh = async () => {
			await connect();
			if (reports) {
				let cursor = token, staged = token ? new Map(rows) : new Map(), reset = false, tryListing = false, changed = !token;
				const seen = new Set();
				for (let pages = 0; pages <= 1000; pages++) {
					const body = '<?xml version="1.0" encoding="utf-8"?><d:sync-collection xmlns:d="DAV:"><d:sync-token>' + xml(cursor || '') + '</d:sync-token><d:sync-level>infinite</d:sync-level><d:prop><d:resourcetype/><d:getetag/><d:getcontentlength/></d:prop></d:sync-collection>';
					const response = await request('REPORT', folder, {collection: true, headers: {Depth: '0', 'Content-Type': 'application/xml; charset=utf-8'},
						body, read: true, max: 8 * 1024 * 1024, probeReport: !token && pages === 0});
					if ([403, 409, 410].includes(response?.status) && cursor && !reset) { cursor = null; staged = new Map(); reset = true; changed = true; seen.clear(); continue; }
					if (!response || [403, 405, 415, 501].includes(response.status)) { tryListing = true; break; }
					if (response.status !== 207) unconfirmed(response.status);
					const page = parseWebDAVMultistatus(response.bytes, {sync: true});
					if (typeof page.syncToken !== 'string' || !page.syncToken || page.syncToken.length > 8192) refuse('cursor', 'your webdav server did not finish checking for changes. try syncing again');
					changed ||= page.rows.length > 0;
					let more = false;
					for (const row of page.rows) {
						const href = checkedWebDAVURL(row.href, origin);
						if (href.parts.length < folder.length || folder.some((part, i) => href.parts[i] !== part)) refuse('authority', 'your webdav server listed a file outside the sync folder');
						const key = href.parts.join('/'); row.parts = href.parts;
						if (row.status === 507 && href.parts.length === folder.length) { more = true; continue; }
						if (row.status === 404) {
							if (href.parts.length === folder.length) refuse('missing_root', 'the connected WebDAV folder is missing');
							for (const path of staged.keys()) if (path === key || path.startsWith(key + '/')) staged.delete(path);
						} else {
							if (row.status < 200 || row.status >= 300 || row.collection === null) refuse('listing', 'part of the folder list failed. try syncing again');
							row.etag = quoteETag(row.etag);
							if (row.parts.length === folder.length + 1 && ['.rapier-cards', '.rapier-settings', '.rapier'].includes(row.parts[folder.length]) && row.collection === false) refuse('listing', 'a sync subfolder is a file instead of a folder');
							if (row.parts.length === folder.length + 2 && row.parts[folder.length] === '.rapier' && ['history', 'removed'].includes(row.parts[folder.length + 1]) && row.collection === false) refuse('listing', 'a sync subfolder is a file instead of a folder');
							if (row.collection === false && inSyncArea(row.parts) && !plainIgnoredName(row.parts.at(-1)) && !isStrongWebDAVETag(row.etag)) refuse('etag', 'the WebDAV listing gave no strong ETag');
							staged.set(key, row);
						}
					}
					if (!more) return publish(staged, changed ? page.syncToken : token, true, new Map());
					if (page.syncToken === cursor || seen.has(page.syncToken)) refuse('cursor', 'your webdav server did not finish checking for changes. try syncing again');
					seen.add(page.syncToken); cursor = page.syncToken;
				}
				if (!tryListing) refuse('cursor', 'your webdav server did not finish listing the folder. try syncing again');
			}
			const root = await listing(folder, 1);
			if (!root?.some(row => row.parts.length === folder.length && row.collection === true))
				refuse('missing_root', 'the connected WebDAV folder is missing');
			const next = new Map(), staged = new Map(root.map(row => [row.parts.join('/'), row]));
			const walkSub = async (parts, depth, mediaDir) => {
				const key = parts.join('/'), was = fallback.get(key), child = staged.get(key);
				if (!child) return;
				if (child.collection !== true) { if (mediaDir) refuse('listing', 'a sync subfolder is a file instead of a folder'); return; }
				const found = child.ctag && child.ctag === was?.ctag ? was.rows : await listing(parts, 1) || [];
				const ctag = found.find(row => row.parts.length === parts.length && row.collection === true)?.ctag;
				for (const row of found) staged.set(row.parts.join('/'), row);
				next.set(key, {rows: found, ctag});
				if (!mediaDir && depth < 15) {
					for (const row of found) {
						if (row.parts.length === parts.length + 1 && row.collection === true) {
							const sub = row.parts.at(-1);
							if (sub && !sub.startsWith('.') && !plainIgnoredName(sub)) await walkSub(row.parts, depth + 1, false);
						}
					}
				}
			};
			for (const sub of ['.rapier-cards', '.rapier-settings']) await walkSub([...folder, sub], 1, true);
			const rapierKey = [...folder, '.rapier'].join('/');
			if (staged.has(rapierKey)) {
				if (staged.get(rapierKey).collection !== true) refuse('listing', 'a sync subfolder is a file instead of a folder');
				const rapierRows = await listing([...folder, '.rapier'], 1) || [];
				for (const row of rapierRows) staged.set(row.parts.join('/'), row);
				for (const sub of ['history', 'removed']) await walkSub([...folder, '.rapier', sub], 1, true);
			}
			for (const row of root) {
				if (row.parts.length === folder.length + 1 && row.collection === true) {
					const sub = row.parts.at(-1);
					if (sub && !sub.startsWith('.') && !plainIgnoredName(sub)) await walkSub(row.parts, 1, false);
				}
			}
			for (const row of staged.values()) {
				if (row.collection === null) refuse('listing', 'your webdav server sent an incomplete folder list. try syncing again');
				row.etag = quoteETag(row.etag);
				if (row.collection === false && inSyncArea(row.parts) && !plainIgnoredName(row.parts.at(-1)) && !isStrongWebDAVETag(row.etag)) {
					refuse('etag', 'the WebDAV listing gave no strong ETag');
				}
			}
			await publish(staged, null, false, next);
		};
		shared = {connect, admitted: () => admitted, destination, restore, folder, poll: plainPoll(refresh), rows: () => rows};
	}
	const areas = new Map();
	return Object.freeze({
		pause: http.pause, connect,
		get place() {
			if (!shared.admitted()) refuse('connection', 'connect the webdav folder first.');
			return area ? JSON.stringify([...JSON.parse(destination.place), ...area.split('/')]) : destination.place;
		},
		get marker() { return destination.marker; },
		async destinationIdentity({create = false} = {}) {
			await destination.connect({create}); await connect();
			return Object.freeze({marker: destination.marker, storePlace: destination.place});
		},
		markerRows() {
			const row = shared.rows().get([...shared.folder, MARKER].join('/'));
			return row ? [{name: MARKER, rev: row.etag, size: row.size}] : [];
		},
		async beginPoll() {
			await connect(); destination.beginPass();
			try { await shared.poll.begin(); } catch (error) { destination.endPass(); throw error; }
		},
		endPoll() { shared.poll.end(); destination.endPass(); },
		area: name => {
			if (area || !AREAS.has(name)) refuse('authority', 'area');
			if (!areas.has(name)) areas.set(name, webDAVPlainStore({...options, area: name, endpoint: urlFor(name === 'files' ? folder : [...folder, ...name.split('/')], true)}, shared));
			return areas.get(name);
		},
		async list() {
			http.check(); await connect(); await shared.poll.read(); http.check();
			return files([...shared.rows().values()].filter(row => folder.every((part, i) => row.parts[i] === part)));
		},
		async get(file) {
			checkedName(file);
			await connect();
			return read(file);
		},
		async put(file, bytes, condition = {}) {
			if (checkedName(file) === MARKER) refuse('authority', 'the destination marker cannot be changed');
			plainBytes(bytes); await connect();
			const precondition = condition.ifAbsent === true ? {'If-None-Match': '*'} : isStrongWebDAVETag(condition.ifRev) ? {'If-Match': condition.ifRev} : refuse('conditional', 'a file is written only as new or over the ETag last read');
			destination.beginPass();
			try {
				await ensureCollection();
				const targetParts = at(file);
				for (let len = folder.length + 1; len < targetParts.length; len++) {
					const subParts = targetParts.slice(0, len);
					const existing = await listing(subParts, 0);
					if (!existing) {
						await destination.beforeWrite();
						const made = await request('MKCOL', subParts, {collection: true});
						if (![201, 405].includes(made.status)) refuse('collection', 'the WebDAV subfolder could not be made');
					}
				}
				await destination.beforeWrite();
				const contentType = area && (!area.startsWith('.rapier/') || String(file).startsWith('media--')) ? 'application/octet-stream' : 'text/markdown; charset=utf-8';
				const copy = copySource(condition), kept = copy && bytes.length >= COPY_FLOOR && await copied(file, targetParts, bytes, copy);
				if (kept) return kept;
				const res = await request('PUT', targetParts, {headers: {...precondition, 'Content-Type': contentType}, body: bytes});
				if (res.status === 412) throw plainConflict();
				if (![200, 201, 204].includes(res.status)) unconfirmed(res.status);
				const tag = res.headers.get('etag')?.trim();
				if (isStrongWebDAVETag(tag)) return {rev: tag};
				const back = await read(file);
				if (!back || back.bytes.length !== bytes.length || !back.bytes.every((b, i) => b === bytes[i])) throw plainConflict();
				return {rev: back.rev};
			} finally { destination.endPass(); }
		},
		async remove(file, {ifRev} = {}) {
			if (checkedName(file) === MARKER) refuse('authority', 'the destination marker cannot be changed');
			if (!isStrongWebDAVETag(ifRev)) refuse('conditional', 'a file is removed only at the ETag last read');
			await connect();
			destination.beginPass();
			try {
				await destination.beforeWrite();
				const res = await request('DELETE', at(file), {headers: {'If-Match': ifRev}});
				if (res.status === 404) return false;
				if (res.status === 412) throw plainConflict();
				if (![200, 204].includes(res.status)) unconfirmed(res.status);
				return true;
			} finally { destination.endPass(); }
		},
	});
}
