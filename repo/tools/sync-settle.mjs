// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {plainPlace, plainStore} from '../notes/plain-stores.mjs';
import {authorizeUrl as driveAuthorizeUrl} from '../notes/drive-oauth.mjs';
import {authorizeUrl as dropboxAuthorizeUrl} from '../notes/dropbox-oauth.mjs';
import {authorizeUrl as onedriveAuthorizeUrl} from '../notes/onedrive-oauth.mjs';
import {inspectTextConflicts, resolveTextConflict} from '../kit/ledger/text-merge.mjs';
import {otherWorld, REGISTRATIONS, S3_FIXTURE, WEBDAV_FIXTURE} from './witnesses/_other-storage-fakes.mjs';
import {gitServer} from './witnesses/_sync-plain-github-server.mjs';

const replicaUrl = process.env.RAPIER_SYNC_REPLICA
	? pathToFileURL(resolve(process.env.RAPIER_SYNC_REPLICA)).href
	: new URL('../notes/sync-replica.mjs', import.meta.url).href;
const {replica} = await import(replicaUrl);

const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => realSetTimeout(fn, typeof ms === 'number' && ms >= 500 && ms < 25000 ? 0 : ms, ...rest);

const te = new TextEncoder();
const td = new TextDecoder('utf-8', {fatal: true});
const enc = text => te.encode(text);
const dec = bytes => td.decode(bytes);
const clone = value => value === undefined ? undefined : structuredClone(value);
const sameBytes = (a, b) => a instanceof Uint8Array && b instanceof Uint8Array && a.byteLength === b.byteLength && Buffer.from(a).equals(Buffer.from(b));

export const DRIVERS = Object.freeze(['webdav', 's3', 'github', 'drive', 'dropbox', 'onedrive', 'cloudflare', 'folder']);
export const LIVE_DRIVERS = Object.freeze(['webdav', 's3', 'github', 'drive', 'dropbox', 'onedrive', 'cloudflare']);

const SAMPLE_PNG = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jJFoAAAAASUVORK5CYII=', 'base64'));
const SAMPLE_WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81, 0x01, 0x42, 0xf2, 0x81, 0x04]);

export function createRng(seed = 1) {
	let state = (Number(seed) >>> 0) || 0x9e3779b9;
	const next = () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	return {
		next,
		int(max) { return Math.floor(next() * max); },
		range(min, max) { return min + Math.floor(next() * (max - min + 1)); },
		pick(list) { return list[Math.floor(next() * list.length)]; },
		chance(p) { return next() < p; },
	};
}

function createDurableMap() {
	const data = new Map();
	return {
		data,
		makeDisk(guard = () => {}) {
			return {
				async get(key) { guard('get', key); return clone(data.get(key)); },
				async put(key, value) { guard('put', key); data.set(key, clone(value)); },
				async delete(key) { guard('delete', key); return data.delete(key); },
				async keys(prefix = '') { guard('keys', prefix); return [...data.keys()].filter(k => String(k).startsWith(prefix)); },
			};
		},
	};
}

function createCloudflareDouble({pageSize = Infinity} = {}) {
	const accountId = '1'.repeat(32);
	const workspaceId = '11111111-1111-4111-8111-111111111111';
	const endpoint = 'https://rapier-sync.custody-fixture.workers.dev';
	const files = new Map();
	const changes = new Map();
	let revision = 0;
	const cursors = new Map();
	let cursorSeq = 0;
	const wsHeaders = (extra = {}) => ({'X-Rapier-Workspace': workspaceId, ...extra});

	async function fetchDouble(input, init = {}) {
		const url = new URL(input), method = init.method || 'GET', headers = new Headers(init.headers);
		const body = typeof init.body === 'string' ? enc(init.body) : init.body ? new Uint8Array(init.body).slice() : new Uint8Array();
		if (!/^Bearer cf-token-/.test(headers.get('authorization') || '')) return Response.json({}, {status: 401});
		assert.equal(url.origin, endpoint);
		assert.equal(url.pathname, '/workspace/files');
		if (headers.get('X-Rapier-Workspace') !== workspaceId) return Response.json({error: 'connection'}, {status: 409, headers: wsHeaders()});
		const prefix = url.searchParams.get('prefix');
		if (prefix !== null) {
			const since = url.searchParams.get('since');
			const cursor = url.searchParams.get('cursor');
			if (cursor) {
				const pending = cursors.get(cursor);
				if (!pending || pending.prefix !== prefix) return Response.json({error: 'invalid_cursor'}, {status: 400, headers: wsHeaders({'X-Rapier-Sequence': String(revision)})});
				const slice = pending.rows.slice(pending.offset, pending.offset + pageSize);
				const complete = pending.offset + pageSize >= pending.rows.length;
				const next = complete ? undefined : 'cf-cur-' + (++cursorSeq);
				if (next) cursors.set(next, {...pending, offset: pending.offset + pageSize});
				return Response.json({files: slice, complete, seq: pending.seq, ...(next ? {cursor: next} : {})}, {headers: wsHeaders({'X-Rapier-Sequence': String(pending.seq)})});
			}
			if (since !== null && Number(since) === revision) return new Response(null, {status: 204, headers: wsHeaders({'X-Rapier-Sequence': String(revision)})});
			const all = (since === null
				? [...files].map(([path, v]) => ({path, etag: v.etag, bytes: v.bytes.length}))
				: [...changes.values()].filter(v => v.seq > Number(since)).map(({seq, ...v}) => v)
			).filter(row => row.path.startsWith(prefix));
			const seq = revision;
			const slice = all.slice(0, pageSize);
			const complete = slice.length >= all.length;
			const next = complete ? undefined : 'cf-cur-' + (++cursorSeq);
			if (next) cursors.set(next, {prefix, rows: all, offset: pageSize, seq});
			return Response.json({files: slice, complete, seq, ...(next ? {cursor: next} : {})}, {headers: wsHeaders({'X-Rapier-Sequence': String(seq)})});
		}
		const path = url.searchParams.get('path');
		const held = files.get(path);
		if (method === 'PUT') {
			const create = headers.get('if-none-match') === '*';
			const match = headers.get('if-match');
			if (create ? !!held : !held || '"' + held.etag + '"' !== match) return new Response(null, {status: 412, headers: wsHeaders()});
			const etag = 'cf-rev-' + (++revision);
			files.set(path, {bytes: body, etag});
			changes.set(path, {path, etag, bytes: body.length, seq: revision});
			return Response.json({path, bytes: body.length, etag}, {status: 200, headers: wsHeaders({ETag: '"' + etag + '"'})});
		}
		if (method === 'DELETE') {
			if (!held) return new Response(null, {status: 404, headers: wsHeaders()});
			if (headers.get('if-match') !== '"' + held.etag + '"') return new Response(null, {status: 412, headers: wsHeaders()});
			files.delete(path);
			changes.set(path, {path, deleted: true, seq: ++revision});
			return new Response(null, {status: 204, headers: wsHeaders()});
		}
		if (!held) return new Response(null, {status: 404, headers: wsHeaders()});
		return new Response(method === 'HEAD' ? null : held.bytes.slice(), {
			status: 200,
			headers: wsHeaders({ETag: '"' + held.etag + '"', 'Content-Length': String(held.bytes.length)}),
		});
	}

	return {accountId, workspaceId, endpoint, files, fetch: fetchDouble};
}

function isIgnoredRemoteName(name) {
	return name === '.rapier-sync' || name.startsWith('.rapier-plain-check-') || name === '.DS_Store' || name.startsWith('._') || name === 'Thumbs.db' || name === 'desktop.ini';
}

function flattenVariantConflicts(text) {
	let cur = text;
	for (let guard = 0; guard < 12; guard++) {
		const inner = inspectTextConflicts(cur);
		if (!inner.length) break;
		cur = resolveKeepingBoth(cur, inner[0]);
	}
	return cur;
}

export function resolveKeepingBoth(text, conflict, extraLine = '') {
	const rawV0 = conflict.variants[0]?.text ?? '';
	const flatV0 = flattenVariantConflicts(rawV0);
	let out = resolveTextConflict(text, conflict, 0);
	if (flatV0 !== rawV0) {
		out = out.slice(0, conflict.start) + flatV0 + out.slice(conflict.start + rawV0.length);
	}
	const seenLines = new Set(flatV0.split('\n').map(s => s.trim()).filter(Boolean));
	const extra = [];
	for (let i = 1; i < conflict.variants.length; i++) {
		const flatVi = flattenVariantConflicts(conflict.variants[i]?.text ?? '');
		for (const line of flatVi.split('\n')) {
			if (line.trim() && !seenLines.has(line.trim())) {
				seenLines.add(line.trim());
				extra.push(line);
			}
		}
	}
	if (extraLine) extra.push(extraLine);
	if (extra.length) {
		const insertAt = conflict.start + flatV0.length;
		const sep = insertAt > 0 && out[insertAt - 1] !== '\n' ? '\n' : '';
		const tailSep = out[insertAt] && out[insertAt] !== '\n' ? '\n' : '';
		out = out.slice(0, insertAt) + sep + extra.join('\n') + tailSep + out.slice(insertAt);
	}
	return out;
}

export async function createSharedBackend(driver, {pageSize, folderName = 'Notes', createMarker = true} = {}) {
	if (driver === 'folder') {
		let refused = null;
		try { plainStore('folder', {place: folderName}); } catch (error) { refused = error; }
		return {driver, supported: false, refused, async close() {}};
	}
	if (driver === 'github') {
		const server = await gitServer({initialized: true, files: {'README.md': enc('fixture\n')}});
		const place = 'owner/notes/' + folderName;
		let sharedBinding = null;
		if (createMarker) {
			const bootstrap = plainStore('github', {
				place,
				token: {provider: 'github', tokenType: 'Bearer', accessToken: 'ghu_bootstrap'},
				fetch: server.fetch,
				settings: {branch: 'main', wait: async () => {}},
			});
			sharedBinding = await bootstrap.destinationIdentity({create: true});
		}
		return {
			driver,
			supported: true,
			place,
			baseFetch: server.fetch,
			server,
			sharedBinding,
			async signIn(label) {
				return {provider: 'github', tokenType: 'Bearer', accessToken: 'ghu_' + label};
			},
			openStore({fetch, token, providerDisk, saved, signal}) {
				return plainStore('github', {
					place,
					token,
					fetch,
					settings: {branch: 'main', disk: providerDisk, binding: saved?.binding, signal, wait: async () => {}},
				});
			},
			async readStoreFiles() {
				const out = {};
				const head = server.head();
				if (!head) return out;
				const res = await server.fetch('https://api.github.com/repos/owner/notes/git/trees/' + head + '?recursive=1', {
					headers: {Authorization: 'Bearer ghu_inspect', Accept: 'application/vnd.github+json'},
				});
				if (res.status !== 200) return out;
				const tree = (await res.json()).tree || [];
				const prefix = folderName + '/';
				for (const entry of tree) {
					if (entry.type !== 'blob' || !entry.path.startsWith(prefix)) continue;
					const rel = entry.path.slice(prefix.length);
					if (isIgnoredRemoteName(rel.split('/').pop())) continue;
					const bytes = server.read(entry.path, head);
					if (bytes) out[rel] = bytes;
				}
				return out;
			},
			async close() { await server.close(); },
		};
	}
	if (driver === 'cloudflare') {
		const cf = createCloudflareDouble({pageSize});
		const place = plainPlace('cloudflare', folderName);
		let sharedMarker = null;
		if (createMarker) {
			const bootstrap = plainStore('cloudflare', {
				place,
				token: 'cf-token-bootstrap',
				fetch: cf.fetch,
				settings: {accountId: cf.accountId, scriptName: 'rapier-sync', endpoint: cf.endpoint, workspaceId: cf.workspaceId},
			});
			sharedMarker = await bootstrap.destinationIdentity({create: true});
		}
		return {
			driver,
			supported: true,
			place,
			baseFetch: cf.fetch,
			cf,
			sharedMarker,
			async signIn(label) { return 'cf-token-' + label; },
			openStore({fetch, token, providerDisk, saved, signal}) {
				return plainStore('cloudflare', {
					place,
					token,
					fetch,
					settings: {
						accountId: cf.accountId,
						scriptName: 'rapier-sync',
						endpoint: cf.endpoint,
						workspaceId: cf.workspaceId,
						disk: providerDisk,
						place: saved?.storePlace,
						signal,
						timeoutMs: 30000,
					},
				});
			},
			async readStoreFiles() {
				const out = {}, prefix = folderName + '/';
				for (const [path, row] of cf.files) {
					if (!path.startsWith(prefix)) continue;
					const rel = path.slice(prefix.length);
					if (isIgnoredRemoteName(rel.split('/').pop())) continue;
					out[rel] = row.bytes.slice();
				}
				return out;
			},
			async close() {},
		};
	}

	const world = otherWorld({
		drivePageSize: pageSize || 2,
		...(pageSize ? {pageSize} : {}),
	});
	const place = plainPlace(driver, folderName);

	async function oauthToken(provider, index) {
		const state = (provider + '-' + index + '-').padEnd(36, 'a');
		if (provider === 'drive') {
			const redirect = world.consent(driveAuthorizeUrl({...REGISTRATIONS.drive, state}));
			const params = new URLSearchParams(new URL(redirect).hash.slice(1));
			return {provider: 'drive', tokenType: 'Bearer', accessToken: params.get('access_token')};
		}
		const verifier = ('verifier-' + provider + '-' + index + '-').padEnd(48, 'x');
		const challenge = createHash('sha256').update(verifier).digest('base64url');
		const authFn = provider === 'dropbox' ? dropboxAuthorizeUrl : onedriveAuthorizeUrl;
		const redirect = world.consent(authFn({...REGISTRATIONS[provider], state, challenge}));
		const code = new URL(redirect).searchParams.get('code');
		const tokenUrl = provider === 'dropbox' ? 'https://api.dropboxapi.com/oauth2/token' : 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
		const res = await world.fetch(tokenUrl, {
			method: 'POST',
			body: new URLSearchParams({
				grant_type: 'authorization_code',
				client_id: REGISTRATIONS[provider].clientId,
				redirect_uri: REGISTRATIONS[provider].redirectUri,
				code,
				code_verifier: verifier,
			}).toString(),
		});
		const json = await res.json();
		return {provider, tokenType: 'Bearer', accessToken: json.access_token, refreshToken: json.refresh_token};
	}

	if (driver === 'webdav') {
		const auth = 'Basic ' + Buffer.from(WEBDAV_FIXTURE.username + ':' + WEBDAV_FIXTURE.password).toString('base64');
		await world.fetch(WEBDAV_FIXTURE.endpoint + encodeURIComponent(place) + '/', {method: 'MKCOL', headers: {authorization: auth}});
	} else if (driver === 'dropbox') {
		const tok = await oauthToken('dropbox', 0);
		await world.fetch('https://api.dropboxapi.com/2/files/create_folder_v2', {
			method: 'POST',
			headers: {authorization: 'Bearer ' + tok.accessToken, 'content-type': 'application/json'},
			body: JSON.stringify({path: place, autorename: false}),
		});
	} else if (driver === 'onedrive') {
		const tok = await oauthToken('onedrive', 0);
		await world.fetch('https://graph.microsoft.com/v1.0/me/drive/items/app-root-fixture/children', {
			method: 'POST',
			headers: {authorization: 'Bearer ' + tok.accessToken, 'content-type': 'application/json'},
			body: JSON.stringify({name: place, folder: {}}),
		});
	} else if (driver === 'drive') {
		const tok = await oauthToken('drive', 0);
		const ops = new Map();
		const bootstrap = plainStore('drive', {
			place,
			token: tok,
			fetch: world.fetch,
			settings: {operations: {get: async k => clone(ops.get(k) ?? null), put: async (k, v) => ops.set(k, clone(v)), delete: async k => ops.delete(k)}},
		});
		if (createMarker) await bootstrap.destinationIdentity({create: true});
		else await bootstrap.folderId({create: true});
	}

	if (createMarker && driver !== 'drive') {
		const tok = ['dropbox', 'onedrive'].includes(driver) ? await oauthToken(driver, 99) : undefined;
		const bootstrap = plainStore(driver, {
			place,
			token: tok,
			fetch: world.fetch,
			authorizeEndpoint: driver === 'webdav' ? async () => true : undefined,
			settings: driver === 'webdav' ? {...WEBDAV_FIXTURE, wait: async () => {}}
				: driver === 's3' ? {...S3_FIXTURE, addressingStyle: 'path', clock: () => new Date(), wait: async () => {}}
				: {wait: async () => {}},
		});
		await bootstrap.destinationIdentity({create: true});
	}

	let loginSeq = 1;
	return {
		driver,
		supported: true,
		place,
		world,
		baseFetch: world.fetch,
		async signIn() {
			if (['dropbox', 'onedrive', 'drive'].includes(driver)) return oauthToken(driver, loginSeq++);
			return undefined;
		},
		openStore({fetch, token, providerDisk, operations, saved, clock, signal}) {
			const common = {disk: providerDisk, signal, wait: async () => {}};
			if (driver === 'webdav') {
				return plainStore('webdav', {
					place,
					fetch,
					authorizeEndpoint: async () => true,
					settings: {...WEBDAV_FIXTURE, ...common, place: saved?.storePlace},
				});
			}
			if (driver === 's3') {
				return plainStore('s3', {
					place,
					fetch,
					settings: {...S3_FIXTURE, addressingStyle: 'path', clock, ...common, place: saved?.storePlace},
				});
			}
			if (driver === 'drive') {
				return plainStore('drive', {
					place,
					token,
					fetch,
					settings: {...common, operations, binding: saved?.binding},
				});
			}
			return plainStore(driver, {
				place,
				token,
				fetch,
				settings: {...common, place: saved?.storePlace},
			});
		},
		async readStoreFiles() {
			const out = {};
			if (driver === 'webdav') {
				const prefix = '/dav/' + encodeURIComponent(place) + '/';
				for (const [path, row] of world.stores.webdav) {
					if (!path.startsWith(prefix)) continue;
					const rel = path.slice(prefix.length).split('/').map(decodeURIComponent).join('/');
					if (isIgnoredRemoteName(rel.split('/').pop())) continue;
					out[rel] = row.bytes.slice();
				}
			} else if (driver === 's3') {
				const prefix = place + '/';
				for (const [path, bytes] of world.stores.s3) {
					if (!path.startsWith(prefix)) continue;
					const rel = path.slice(prefix.length);
					if (isIgnoredRemoteName(rel.split('/').pop())) continue;
					out[rel] = bytes.slice();
				}
			} else if (driver === 'dropbox') {
				const rootPrefix = place.toLowerCase() + '/';
				for (const row of world.stores.dropbox.values()) {
					if (row.folder || !row.path.startsWith(rootPrefix)) continue;
					const parts = row.path.slice(rootPrefix.length).split('/');
					if (isIgnoredRemoteName(row.name)) continue;
					const rel = parts.length === 2 ? parts[0] + '/' + row.name : row.name;
					out[rel] = row.bytes.slice();
				}
			} else if (driver === 'onedrive') {
				const od = world.stores.onedrive;
				const root = [...od.values()].find(r => r.folder && r.parent === 'app-root-fixture' && r.name.toLowerCase() === place.toLowerCase());
				if (!root) return out;
				const childFolders = new Map([...od.values()].filter(r => r.folder && r.parent === root.id).map(r => [r.id, r.name.toLowerCase()]));
				for (const row of od.values()) {
					if (row.folder || !row.bytes) continue;
					if (isIgnoredRemoteName(row.name)) continue;
					if (row.parent === root.id) out[row.name] = row.bytes.slice();
					else if (childFolders.has(row.parent)) out[childFolders.get(row.parent) + '/' + row.name] = row.bytes.slice();
				}
			} else if (driver === 'drive') {
				const drv = world.stores.drive;
				const roots = [...drv.values()].filter(r => r.folder && !r.trashed && r.name === place && r.parents?.includes('root')).sort((a, b) => a.id < b.id ? -1 : 1);
				const root = roots[0];
				if (!root) return out;
				const childFolders = new Map();
				for (const area of ['attachments', 'audio']) {
					const found = [...drv.values()].filter(r => r.folder && !r.trashed && r.name === area && r.parents?.includes(root.id)).sort((a, b) => a.id < b.id ? -1 : 1)[0];
					if (found) childFolders.set(found.id, area);
				}
				for (const row of drv.values()) {
					if (row.folder || row.trashed || !row.bytes) continue;
					if (isIgnoredRemoteName(row.name)) continue;
					if (row.parents?.includes(root.id)) out[row.name] = row.bytes.slice();
					else {
						for (const [fid, area] of childFolders) if (row.parents?.includes(fid)) out[area + '/' + row.name] = row.bytes.slice();
					}
				}
			}
			return out;
		},
		async close() {},
	};
}

function isWriteRequest(driver, url, method, _headers, body) {
	if (driver === 'github') return method === 'POST' && url.pathname === '/graphql' && dec(body).includes('createCommitOnBranch');
	if (driver === 'dropbox') return url.pathname.endsWith('/upload') || url.pathname.endsWith('/delete_v2') || url.pathname.endsWith('/move_v2');
	if (driver === 'webdav') return ['PUT', 'DELETE', 'MKCOL'].includes(method);
	return ['PUT', 'POST', 'PATCH', 'DELETE'].includes(method);
}

export async function createCluster(driver, {
	pageSize,
	createMarker = true,
	baseTime = Date.parse('2026-06-15T23:55:00Z'),
	clockOffsetsMs = [-8 * 60_000, 0, 14 * 60_000],
} = {}) {
	const backend = await createSharedBackend(driver, {pageSize, createMarker});
	if (!backend.supported) return {backend, devices: [], close: () => backend.close()};

	let worldTime = baseTime;
	const advanceTime = ms => { worldTime += ms; };
	const devices = [];

	for (let i = 0; i < 3; i++) {
		const id = ['dev-a', 'dev-b', 'dev-c'][i];
		const replicaStore = createDurableMap();
		const providerStore = createDurableMap();
		const driveOpsMap = new Map();
		const token = await backend.signIn(id);
		const state = {
			id,
			clockOffsetMs: clockOffsetsMs[i] ?? 0,
			offline: false,
			dropBeforeWrite: false,
			dropAfterWrite: false,
			dropAfterWriteGoOffline: false,
			slowHook: null,
			killAtRequest: null,
			killAtDiskPut: null,
			requestsSinceArm: 0,
			diskPutsSinceArm: 0,
			saved: null,
			connected: false,
			storeAdmitted: false,
			trashed: new Map(),
			generation: 0,
			abort: new AbortController(),
			store: null,
			replica: null,
		};

		const now = () => worldTime + state.clockOffsetMs;
		const makeFetch = gen => async (input, init = {}) => {
			if (gen !== state.generation) throw Object.assign(new Error('page closed'), {name: 'AbortError', code: 'interrupted'});
			if (state.offline) throw new TypeError('Failed to fetch');
			const url = new URL(input), method = init.method || 'GET', headers = new Headers(init.headers);
			const rawBody = typeof init.body === 'string' ? enc(init.body) : init.body ? new Uint8Array(init.body) : new Uint8Array();
			if (state.killAtRequest !== null && ++state.requestsSinceArm >= state.killAtRequest) {
				if (!(driver === 'github' && isWriteRequest(driver, url, method, headers, rawBody))) {
					state.killAtRequest = null;
					state.generation++;
					state.abort.abort();
					throw Object.assign(new Error('page killed mid-sync'), {name: 'AbortError', code: 'interrupted'});
				}
			}
			const writeReq = isWriteRequest(driver, url, method, headers, rawBody);
			if (writeReq && state.dropBeforeWrite) {
				state.dropBeforeWrite = false;
				throw new TypeError('Failed to fetch');
			}
			if (!writeReq && driver === 'github' && state.dropBeforeWrite) {
				state.dropBeforeWrite = false;
				throw new TypeError('Failed to fetch');
			}
			if (state.slowHook) {
				const hook = state.slowHook;
				if (hook.match({url, method, writeReq})) {
					state.slowHook = null;
					await hook.onPause({url, method, writeReq});
					if (gen !== state.generation || state.offline) throw new TypeError('Failed to fetch');
				}
			}
			const response = await backend.baseFetch(input, init);
			if (gen !== state.generation) throw Object.assign(new Error('page closed'), {name: 'AbortError', code: 'interrupted'});
			if (writeReq && state.dropAfterWrite && response.status >= 200 && response.status < 300) {
				state.dropAfterWrite = false;
				if (state.dropAfterWriteGoOffline) {
					state.dropAfterWriteGoOffline = false;
					state.offline = true;
				}
				throw new TypeError('Network lost after server mutation');
			}
			return response;
		};

		const openGeneration = async ({connectIfNeeded = true} = {}) => {
			const gen = ++state.generation;
			state.storeAdmitted = false;
			state.abort = new AbortController();
			const checkGen = (op, key) => {
				if (gen !== state.generation) throw Object.assign(new Error('crash'), {code: 'crash'});
				if (op === 'put' && String(key).includes('/journal/') && state.killAtDiskPut !== null && ++state.diskPutsSinceArm >= state.killAtDiskPut) {
					state.killAtDiskPut = null;
					state.generation++;
					state.abort.abort();
					throw Object.assign(new Error('crash'), {code: 'crash'});
				}
			};
			const replicaDisk = replicaStore.makeDisk(checkGen);
			const providerDisk = providerStore.makeDisk(() => {
				if (gen !== state.generation) throw Object.assign(new Error('interrupted'), {code: 'interrupted'});
			});
			const operations = {
				async get(k) { if (gen !== state.generation) throw Object.assign(new Error('interrupted'), {code: 'interrupted'}); return clone(driveOpsMap.get(k) ?? null); },
				async put(k, v) { if (gen !== state.generation) throw Object.assign(new Error('interrupted'), {code: 'interrupted'}); driveOpsMap.set(k, clone(v)); },
				async delete(k) { if (gen !== state.generation) throw Object.assign(new Error('interrupted'), {code: 'interrupted'}); return driveOpsMap.delete(k); },
			};
			const store = backend.openStore({
				fetch: makeFetch(gen),
				token,
				providerDisk,
				operations,
				saved: state.saved,
				clock: () => new Date(now()),
				signal: state.abort.signal,
			});
			if (connectIfNeeded && !state.offline) {
				const savedDropBefore = state.dropBeforeWrite, savedDropAfter = state.dropAfterWrite, savedKillReq = state.killAtRequest, savedKillDisk = state.killAtDiskPut, savedSlow = state.slowHook;
				state.dropBeforeWrite = false; state.dropAfterWrite = false; state.killAtRequest = null; state.killAtDiskPut = null; state.slowHook = null;
				try {
					const info = await store.destinationIdentity({create: !state.saved});
					await store.connect();
					state.saved = {
						storePlace: info.storePlace ?? store.place,
						binding: driver === 'drive' ? {id: info.id, marker: info.marker} : driver === 'github' ? info : undefined,
					};
					state.connected = true;
					state.storeAdmitted = true;
				} finally {
					state.dropBeforeWrite = savedDropBefore; state.dropAfterWrite = savedDropAfter; state.killAtRequest = savedKillReq; state.killAtDiskPut = savedKillDisk; state.slowHook = savedSlow;
				}
			}
			const r = await replica({
				disk: replicaDisk,
				store: state.connected && state.storeAdmitted ? store : null,
				now,
				device: id,
				guard: () => { if (gen !== state.generation) throw Object.assign(new Error('crash'), {code: 'crash'}); },
				canRestore: async name => /\.md$/i.test(name) && state.trashed.has(name),
				canRepublish: async (name, _agreed, hash) => {
					if (!/\.md$/i.test(name)) return false;
					const current = state.replica?.snapshot().files[name];
					return current === hash;
				},
			});
			state.store = store;
			state.replica = r;
			return r;
		};

		await openGeneration({connectIfNeeded: createMarker});

		devices.push({
			id,
			state,
			now,
			get replica() { return state.replica; },
			get store() { return state.store; },
			async connectAndOpen() { return openGeneration({connectIfNeeded: true}); },
			async reopenPage() {
				state.killAtRequest = null;
				state.killAtDiskPut = null;
				state.abort.abort();
				return openGeneration({connectIfNeeded: true});
			},
			async saveText(name, text) {
				state.trashed.delete(name);
				await state.replica.save(name, enc(text));
			},
			async saveBytes(name, bytes) {
				state.trashed.delete(name);
				await state.replica.save(name, bytes);
			},
			async attachFile(note, file, bytes) {
				await state.replica.attach(note, file, bytes);
			},
			async renameNote(from, to) {
				state.trashed.delete(to);
				await state.replica.rename(from, to);
			},
			async removeNote(name) {
				const prev = state.replica.snapshot().files[name];
				if (prev) state.trashed.set(name, prev);
				await state.replica.remove(name);
			},
			async sync() {
				if ((!state.connected || !state.storeAdmitted) && !state.offline) {
					await openGeneration({connectIfNeeded: true});
				}
				try {
					return await state.replica.sync();
				} catch (error) {
					if (error?.code === 'crash' || error?.code === 'interrupted' || error?.code === 'cancelled' || error?.name === 'AbortError') {
						return {state: 'crashed', error: error.code || error.name};
					}
					throw error;
				}
			},
		});
	}

	return {
		driver,
		backend,
		devices,
		advanceTime,
		get worldTime() { return worldTime; },
		set worldTime(v) { worldTime = v; },
		readStoreFiles: () => backend.readStoreFiles(),
		close: () => backend.close(),
	};
}

export async function runKnownWebDAVCase(driver = 'webdav') {
	const results = [];
	for (const order of ['a-writes-conflict-at-38', 'b-created-conflict-a-wrote-at-38']) {
		const cluster = await createCluster(driver, {
			baseTime: Date.parse('2026-12-02T03:10:00Z'),
			clockOffsetsMs: [0, 0, 0],
		});
		try {
			const [A, B] = cluster.devices;
			await A.saveText('Note.md', '# Shared\n\nBase paragraph.\n');
			await A.sync();
			await B.sync();

			if (order === 'a-writes-conflict-at-38') {
				await B.saveText('Note.md', '# Shared\n\nDevice B early paragraph.\n');
				cluster.worldTime = Date.parse('2026-12-02T03:10:30Z');
				await B.sync();

				await A.saveText('Note.md', '# Shared\n\nDevice A conflicting paragraph.\n');
				cluster.worldTime = Date.parse('2026-12-02T03:10:38Z');
				await A.sync();

				cluster.worldTime = Date.parse('2026-12-02T03:10:40Z');
				await B.sync();
			} else {
				await A.saveText('Note.md', '# Shared\n\nDevice A paragraph at 38.\n');
				cluster.worldTime = Date.parse('2026-12-02T03:10:38Z');
				await A.sync();

				await B.saveText('Note.md', '# Shared\n\nDevice B colliding paragraph.\n');
				cluster.worldTime = Date.parse('2026-12-02T03:10:40Z');
				await B.sync();
				await A.sync();
			}

			const bText = dec((await B.replica.files())['Note.md']);
			const conflicts = inspectTextConflicts(bText);
			assert.equal(conflicts.length, 1, 'expected one conflict block before B resolves');
			const resolved = resolveKeepingBoth(bText, conflicts[0], 'Resolved paragraph keeping A and B.');
			await B.saveText('Note.md', resolved);
			cluster.worldTime = Date.parse('2026-12-02T03:10:42Z');
			await B.sync();

			const edited = resolved.trimEnd() + '\n\nFollow-up edit by B at 48.\n';
			await B.saveText('Note.md', edited);
			cluster.worldTime = Date.parse('2026-12-02T03:10:48Z');
			await B.sync();

			cluster.worldTime = Date.parse('2026-12-02T03:10:55Z');
			await A.sync();

			const aFinal = dec((await A.replica.files())['Note.md']);
			const bFinal = dec((await B.replica.files())['Note.md']);
			const storeFinal = dec((await cluster.readStoreFiles())['Note.md']);
			const aStatus = A.replica.status();
			const reproduced = inspectTextConflicts(aFinal).length > 0 || aStatus.state === 'attention';
			results.push({
				driver,
				order,
				reproduced,
				settled: aFinal === edited && bFinal === edited && storeFinal === edited && aStatus.state === 'synced',
				aStatus,
			});
		} finally {
			await cluster.close();
		}
	}
	return {
		driver,
		reproduced: results.some(r => r.reproduced),
		allSettled: results.every(r => r.settled),
		cases: results,
	};
}

function makePictureBytes(tag) {
	const suffix = enc('::pic:' + tag);
	const out = new Uint8Array(SAMPLE_PNG.length + suffix.length);
	out.set(SAMPLE_PNG);
	out.set(suffix, SAMPLE_PNG.length);
	return out;
}

function makeAudioBytes(tag) {
	const suffix = enc('::aud:' + tag);
	const out = new Uint8Array(SAMPLE_WEBM.length + suffix.length);
	out.set(SAMPLE_WEBM);
	out.set(suffix, SAMPLE_WEBM.length);
	return out;
}

export async function settleAndCheck(cluster, tracker, {maxPasses = 8, resolveRemainingConflicts = true} = {}) {
	const {devices} = cluster;
	for (const d of devices) {
		d.state.offline = false;
		d.state.dropBeforeWrite = false;
		d.state.dropAfterWrite = false;
		d.state.dropAfterWriteGoOffline = false;
		d.state.slowHook = null;
		d.state.killAtRequest = null;
		d.state.killAtDiskPut = null;
		if (!d.state.replica || !d.state.connected || !d.state.storeAdmitted) await d.reopenPage();
	}

	async function syncUntilQuiet(limit) {
		let passes = 0;
		for (; passes < limit; passes++) {
			const before = devices.map(d => ({
				seq: d.replica.snapshot().seq,
				status: d.replica.status(),
			}));
			for (const d of devices) {
				cluster.advanceTime(1000);
				await d.sync();
			}
			const after = devices.map(d => ({
				seq: d.replica.snapshot().seq,
				status: d.replica.status(),
			}));
			const changed = after.some((row, idx) => row.seq !== before[idx].seq || JSON.stringify(row.status) !== JSON.stringify(before[idx].status));
			const allSynced = after.every(row => row.status.state === 'synced');
			if (!changed && allSynced) return {quiet: true, passes: passes + 1};
			if (!changed) return {quiet: true, passes: passes + 1, notSynced: after.map((r, i) => ({device: devices[i].id, status: r.status}))};
		}
		return {quiet: false, passes};
	}

	let firstSettle = await syncUntilQuiet(maxPasses);

	const checkResolvedNeverReturned = async stage => {
		if (!tracker.resolvedMarkers.size) return;
		for (const d of devices) {
			const files = await d.replica.files();
			for (const [name, bytes] of Object.entries(files)) {
				if (!/\.md$/i.test(name)) continue;
				const text = dec(bytes);
				const found = inspectTextConflicts(text, {nested: stage !== 'pre-final-resolve'});
				for (const c of found) {
					for (const marker of tracker.resolvedMarkers) {
						if (marker.note !== name || marker.variantSnippets.length < 2 || (stage === 'pre-final-resolve' && marker.published === false)) continue;
						const unresolvedMatches = new Set();
						let matchedVariants = 0;
						for (const v of c.variants) {
							if (v.text.includes(marker.resolutionToken)) continue;
							let hit = false;
							for (let idx = 0; idx < marker.variantSnippets.length; idx++) {
								if (v.text.includes(marker.variantSnippets[idx])) { unresolvedMatches.add(idx); hit = true; }
							}
							if (hit) matchedVariants++;
						}
						if (matchedVariants >= 2 && unresolvedMatches.size >= 2) {
							throw new Error(`[${stage}] resolved conflict block reappeared on ${d.id} in ${name}: marker=${marker.resolutionToken}`);
						}
					}
				}
			}
		}
	};

	await checkResolvedNeverReturned('pre-final-resolve');

	if (resolveRemainingConflicts) {
		for (let round = 0; round < 4; round++) {
			let resolvedAny = false;
			let idx = 0;
			for (const resolver of devices) {
				const files = await resolver.replica.files();
				let devChanged = false;
				for (const [name, bytes] of Object.entries(files)) {
					if (!/\.md$/i.test(name)) continue;
					let text = dec(bytes);
					let conflicts = inspectTextConflicts(text);
					let fileChanged = false;
					while (conflicts.length) {
						const c = conflicts[0];
						const resTok = `resolved_final_${round}_${++idx}`;
						tracker.resolvedMarkers.add({
							note: name,
							resolutionToken: resTok,
							variantSnippets: c.variants.map(v => v.text.trim()).filter(Boolean),
						});
						text = resolveKeepingBoth(text, c, resTok);
						conflicts = inspectTextConflicts(text);
						fileChanged = true;
						devChanged = true;
						resolvedAny = true;
					}
					if (fileChanged) await resolver.saveText(name, text);
				}
				if (devChanged) firstSettle = await syncUntilQuiet(maxPasses);
			}
			if (!resolvedAny) break;
		}
	}

	if (!firstSettle.quiet) {
		throw new Error(`Did not reach quiet within ${maxPasses} passes`);
	}

	for (const d of devices) {
		const st = d.replica.status();
		if (st.state !== 'synced' || st.attention.length > 0) {
			throw new Error(`Device ${d.id} stuck in ${st.state}: ${JSON.stringify(st.attention)}`);
		}
	}

	const storeFiles = await cluster.readStoreFiles();
	const deviceFiles = await Promise.all(devices.map(d => d.replica.files()));
	const storeKeys = Object.keys(storeFiles).sort();
	for (let i = 0; i < devices.length; i++) {
		const dKeys = Object.keys(deviceFiles[i]).sort();
		if (JSON.stringify(dKeys) !== JSON.stringify(storeKeys)) {
			throw new Error(`File list mismatch between ${devices[i].id} (${JSON.stringify(dKeys)}) and store (${JSON.stringify(storeKeys)})`);
		}
		for (const key of storeKeys) {
			if (!sameBytes(deviceFiles[i][key], storeFiles[key])) {
				throw new Error(`Byte mismatch on ${key} between ${devices[i].id} and store`);
			}
		}
	}

	await checkResolvedNeverReturned('post-settle');
	if (resolveRemainingConflicts) {
		for (const [name, bytes] of Object.entries(storeFiles)) {
			if (!/\.md$/i.test(name)) continue;
			const text = dec(bytes);
			if (inspectTextConflicts(text).length > 0 || text.includes('<!-- note-conflict:') || text.includes('<!-- /note-conflict:')) {
				throw new Error(`Conflict block or torn conflict marker remains in ${name} after resolution`);
			}
		}
	}

	const allText = Object.entries(storeFiles)
		.filter(([k]) => /\.(?:md|txt|js)$/i.test(k))
		.map(([, b]) => dec(b))
		.join('\n');
	for (const [token, info] of tracker.savedWords) {
		if (info.deletedByAuthorOrConsumer) continue;
		if (!allText.includes(token)) {
			throw new Error(`Lost saved word ${token} (saved on ${info.device} in ${info.note})`);
		}
	}

	const conflictCopies = storeKeys.filter(k => / \(conflict \d{4}-\d{2}-\d{2}/.test(k));
	for (const copyName of conflictCopies) {
		if (/\.md$/i.test(copyName) && !tracker.allowKeepBesideMdCopy) {
			throw new Error(`Needless Markdown conflict copy created: ${copyName}`);
		}
		const baseName = copyName.replace(/ \(conflict [^)]+\)(\.[^./]+)?$/, '$1');
		if (storeFiles[baseName] && sameBytes(storeFiles[baseName], storeFiles[copyName])) {
			throw new Error(`Needless duplicate-bytes conflict copy: ${copyName} is byte-identical to ${baseName}`);
		}
	}

	return {passes: firstSettle.passes, fileCount: storeKeys.length};
}

export async function runScenario({
	driver = 'webdav',
	seed = 1,
	steps = 18,
} = {}) {
	const rng = createRng(seed);
	const trace = [];
	const log = entry => trace.push(entry);

	const pageSize = rng.pick([undefined, 2, 3, 5]);
	const firstTimeEmptyJoin = rng.chance(0.45);
	const clockOffsetsMs = [
		rng.range(-25, -3) * 60_000,
		rng.range(-2, 2) * 60_000,
		rng.range(4, 30) * 60_000,
	];
	const baseTime = rng.chance(0.5)
		? Date.parse('2026-06-15T23:54:00Z')
		: Date.parse('2026-06-15T14:20:00Z');

	const cluster = await createCluster(driver, {
		pageSize,
		createMarker: !firstTimeEmptyJoin,
		baseTime,
		clockOffsetsMs,
	});

	if (!cluster.backend.supported) {
		await cluster.close();
		return {driver, seed, supported: false, refused: cluster.backend.refused};
	}

	const tracker = {
		savedWords: new Map(),
		resolvedMarkers: new Set(),
		allowKeepBesideMdCopy: false,
	};

	let wordSeq = 0;
	let noteSeq = 0;
	let mediaSeq = 0;
	const nextWord = (dev, note) => {
		const w = `w_${seed}_${++wordSeq}`;
		tracker.savedWords.set(w, {device: dev.id, note, deletedByAuthorOrConsumer: false});
		return w;
	};

	try {
		const [A, B, C] = cluster.devices;

		if (firstTimeEmptyJoin) {
			const sharedName = 'Joining.md';
			const wA1 = nextWord(A, sharedName), wA2 = nextWord(A, 'OnlyA.md');
			const wB1 = nextWord(B, sharedName), wB2 = nextWord(B, 'OnlyB.md');
			await A.saveText(sharedName, `# Joining\n\nParagraph one: ${wA1}\n\nParagraph two: shared seed.\n`);
			await A.saveText('OnlyA.md', `# Only A\n\n${wA2}\n`);
			await B.saveText(sharedName, `# Joining\n\nParagraph one: base.\n\nParagraph two: ${wB1}\n`);
			await B.saveText('OnlyB.md', `# Only B\n\n${wB2}\n`);
			if (rng.chance(0.4)) {
				const wCodeA = nextWord(A, 'snippet.js'), wCodeB = nextWord(B, 'snippet.js');
				await A.saveText('snippet.js', `export const a = "${wCodeA}";\n`);
				await B.saveText('snippet.js', `export const b = "${wCodeB}";\n`);
			}
			log({step: 0, op: 'first-time-join-seed', pageSize, clockOffsetsMs});
			await A.connectAndOpen();
			await A.sync();
			await B.connectAndOpen();
			await B.sync();
			await C.connectAndOpen();
			await C.sync();
		} else {
			const w1 = nextWord(A, 'Alpha.md'), w2 = nextWord(A, 'Beta.md');
			await A.saveText('Alpha.md', `# Alpha\n\nSection 1: ${w1}\n\nSection 2: baseline.\n`);
			await A.saveText('Beta.md', `# Beta\n\nBody: ${w2}\n`);
			log({step: 0, op: 'bootstrap', pageSize, clockOffsetsMs});
			await A.sync();
			await B.sync();
			await C.sync();
		}

		for (let step = 1; step <= steps; step++) {
			cluster.advanceTime(rng.range(1_000, 45_000));
			const dev = rng.pick(cluster.devices);
			const other = rng.pick(cluster.devices.filter(d => d !== dev));
			const files = await dev.replica.files();
			const mdNotes = Object.keys(files).filter(k => /\.md$/i.test(k) && !k.includes(' (conflict '));

			const action = rng.pick([
				'edit', 'edit', 'fast-typing', 'rename', 'case-rename', 'delete',
				'picture-and-recording', 'resolve-conflict', 'offline-stretch',
				'slow-response', 'dropped-response', 'kill-mid-sync', 'sync',
			]);

			if (action === 'edit') {
				const target = mdNotes.length && rng.chance(0.75) ? rng.pick(mdNotes) : `Note-${++noteSeq}.md`;
				const w = nextWord(dev, target);
				const prev = files[target] ? dec(files[target]) : `# ${target}\n\nSection 1: init.\n\nSection 2: init.\n`;
				const lines = prev.split('\n');
				if (!prev.includes('<!-- note-conflict:v1') && rng.chance(0.5) && lines.length > 2) {
					const idx = rng.range(1, lines.length - 1);
					lines[idx] = (lines[idx] ? lines[idx] + ' ' : '') + w;
				} else {
					lines.push(`Added ${w}`);
				}
				await dev.saveText(target, lines.join('\n').replace(/\n*$/, '\n'));
				log({step, dev: dev.id, op: 'edit', target, word: w});
				if (rng.chance(0.6)) await dev.sync();
			} else if (action === 'fast-typing') {
				const target = mdNotes.length ? rng.pick(mdNotes) : `Fast-${++noteSeq}.md`;
				let text = files[target] ? dec(files[target]) : `# ${target}\n\nFast typing start.\n`;
				const w1 = nextWord(dev, target), w2 = nextWord(dev, target), w3 = nextWord(dev, target);
				text = text.trimEnd() + `\nBurst1 ${w1}\n`;
				await dev.saveText(target, text);
				let typedMidFlight = false;
				if (!dev.state.offline && driver !== 'github') {
					dev.state.slowHook = {
						match: () => true,
						onPause: async () => {
							typedMidFlight = true;
							const cur = (await dev.replica.files())[target];
							const base = cur ? dec(cur) : text;
							await dev.saveText(target, base.trimEnd() + `\nBurst2 ${w2}\nBurst3 ${w3}\n`);
						},
					};
					await dev.sync();
					dev.state.slowHook = null;
				}
				if (!typedMidFlight) {
					text = text.trimEnd() + `\nBurst2 ${w2}\nBurst3 ${w3}\n`;
					await dev.saveText(target, text);
					await dev.sync();
				}
				log({step, dev: dev.id, op: 'fast-typing', target, typedMidFlight, words: [w1, w2, w3]});
			} else if (action === 'rename' && mdNotes.length) {
				const from = rng.pick(mdNotes);
				const to = `Renamed-${++noteSeq}.md`;
				if (!files[to]) {
					await dev.renameNote(from, to);
					for (const info of tracker.savedWords.values()) if (info.note === from) info.note = to;
					for (const m of tracker.resolvedMarkers) if (m.note === from) m.note = to;
					log({step, dev: dev.id, op: 'rename', from, to});
					if (rng.chance(0.6)) await dev.sync();
				}
			} else if (action === 'case-rename' && mdNotes.length) {
				const from = rng.pick(mdNotes);
				const stem = from.slice(0, -3);
				const flipped = stem[0] === stem[0].toLowerCase() ? stem[0].toUpperCase() + stem.slice(1) : stem[0].toLowerCase() + stem.slice(1);
				const to = flipped + '.md';
				const peerHasTo = cluster.devices.some(p => p !== dev && (p.replica.snapshot().files[to] || p.replica.snapshot().moves.some(m => m.to.toLowerCase() === to.toLowerCase()))); if (to !== from && !files[to] && !peerHasTo) {
					await dev.renameNote(from, to);
					for (const info of tracker.savedWords.values()) if (info.note === from) info.note = to;
					for (const m of tracker.resolvedMarkers) if (m.note === from) m.note = to;
					log({step, dev: dev.id, op: 'case-rename', from, to});
					await dev.sync();
				}
			} else if (action === 'delete' && mdNotes.length > 1) {
				const target = rng.pick(mdNotes);
				const deletedText = dec(files[target]);
				for (const [tok, info] of tracker.savedWords) {
					if (deletedText.includes(tok)) info.deletedByAuthorOrConsumer = true;
				}
				await dev.removeNote(target);
				tracker.allowKeepBesideMdCopy = true;
				log({step, dev: dev.id, op: 'delete', target});
				if (rng.chance(0.7)) await dev.sync();
			} else if (action === 'picture-and-recording') {
				const id = ++mediaSeq;
				const picFile = `pic-${id}.png`, audFile = `rec-${id}.webm`;
				const target = mdNotes.length && rng.chance(0.5) ? rng.pick(mdNotes) : `Media-${++noteSeq}.md`;
				const w = nextWord(dev, target);
				const prev = files[target] ? dec(files[target]) : `# ${target}\n`;
				const updated = prev.trimEnd() + `\n\nMedia note ${w}\n![Photo](attachments/${picFile})\n[Recording](audio/${audFile})\n`;
				await dev.saveText(target, updated);
				await dev.attachFile(target, picFile, makePictureBytes(`${seed}-${id}`));
				await dev.saveBytes('audio/' + audFile, makeAudioBytes(`${seed}-${id}`));
				log({step, dev: dev.id, op: 'picture-and-recording', target, picFile, audFile, word: w});
				if (rng.chance(0.7)) await dev.sync();
			} else if (action === 'resolve-conflict') {
				let resolvedOne = false;
				for (const d of cluster.devices) {
					const df = await d.replica.files();
					for (const [name, b] of Object.entries(df)) {
						if (!/\.md$/i.test(name)) continue;
						const text = dec(b);
						const conflicts = inspectTextConflicts(text);
						if (!conflicts.length) continue;
						const c = conflicts[0];
						const resTok = nextWord(d, name);
						const mObj = {
							note: name,
							resolutionToken: resTok,
							variantSnippets: c.variants.map(v => v.text.trim()).filter(Boolean),
							published: false,
						};
						tracker.resolvedMarkers.add(mObj);
						let nextText = resolveKeepingBoth(text, c, `Resolved ${resTok}`);
						if (rng.chance(0.5)) {
							const follow = nextWord(d, name);
							nextText = nextText.trimEnd() + `\nFollow-up ${follow}\n`;
						}
						await d.saveText(name, nextText);
						log({step, dev: d.id, op: 'resolve-conflict', name, resTok});
						if (rng.chance(0.7)) {
							await d.sync();
							if (d.replica.status().state === 'synced') mObj.published = true;
						}
						resolvedOne = true;
						break;
					}
					if (resolvedOne) break;
				}
				if (!resolvedOne && mdNotes.length) {
					const target = rng.pick(mdNotes);
					const otherFiles = await other.replica.files();
					if (otherFiles[target]) {
						const w1 = nextWord(dev, target), w2 = nextWord(other, target);
						await dev.saveText(target, dec(files[target]).trimEnd() + `\nCollideA ${w1}\n`);
						await other.saveText(target, dec(otherFiles[target]).trimEnd() + `\nCollideB ${w2}\n`);
						await dev.sync();
						await other.sync();
						const afterOther = dec((await other.replica.files())[target] || new Uint8Array());
						const cs = inspectTextConflicts(afterOther);
						if (cs.length) {
							const c = cs[0];
							const resTok = nextWord(other, target);
							const mObj = {
								note: target,
								resolutionToken: resTok,
								variantSnippets: c.variants.map(v => v.text.trim()).filter(Boolean),
								published: false,
							};
							tracker.resolvedMarkers.add(mObj);
							await other.saveText(target, resolveKeepingBoth(afterOther, c, `Resolved ${resTok}`));
							log({step, dev: other.id, op: 'induced-and-resolved-conflict', target, resTok});
							if (rng.chance(0.7)) {
								await other.sync();
								if (other.replica.status().state === 'synced') mObj.published = true;
							}
						} else {
							log({step, dev: dev.id, op: 'induced-clean-merge', target, words: [w1, w2]});
						}
					}
				}
			} else if (action === 'offline-stretch') {
				dev.state.offline = true;
				const target = mdNotes.length ? rng.pick(mdNotes) : `Offline-${++noteSeq}.md`;
				const w = nextWord(dev, target);
				const prev = files[target] ? dec(files[target]) : `# ${target}\n`;
				await dev.saveText(target, prev.trimEnd() + `\nOffline edit ${w}\n`);
				await dev.sync();
				if (!other.state.offline) {
					const of = await other.replica.files();
					if (of[target] && rng.chance(0.5)) {
						const wOther = nextWord(other, target);
						await other.saveText(target, dec(of[target]).trimEnd() + `\nOnline peer ${wOther}\n`);
						await other.sync();
					}
				}
				if (rng.chance(0.65)) dev.state.offline = false;
				log({step, dev: dev.id, op: 'offline-stretch', target, word: w, stayedOffline: dev.state.offline});
			} else if (action === 'slow-response' && driver !== 'github' && !dev.state.offline && !other.state.offline) {
				const target = mdNotes.length ? rng.pick(mdNotes) : `Slow-${++noteSeq}.md`;
				const w1 = nextWord(dev, target);
				const prev = files[target] ? dec(files[target]) : `# ${target}\n`;
				await dev.saveText(target, prev.trimEnd() + `\nSlow writer ${w1}\n`);
				dev.state.slowHook = {
					match: ({writeReq}) => writeReq,
					onPause: async () => {
						const of = await other.replica.files();
						const w2 = nextWord(other, target);
						const base = of[target] ? dec(of[target]) : `# ${target}\n`;
						await other.saveText(target, base.trimEnd() + `\nFast peer ${w2}\n`);
						await other.sync();
					},
				};
				await dev.sync();
				dev.state.slowHook = null;
				log({step, dev: dev.id, other: other.id, op: 'slow-response', target, words: [w1]});
			} else if (action === 'dropped-response') {
				const target = mdNotes.length ? rng.pick(mdNotes) : `Drop-${++noteSeq}.md`;
				const w = nextWord(dev, target);
				const prev = files[target] ? dec(files[target]) : `# ${target}\n`;
				await dev.saveText(target, prev.trimEnd() + `\nDrop write ${w}\n`);
				const after = driver === 'github' ? rng.chance(0.7) : rng.chance(0.5);
				if (after) {
					dev.state.dropAfterWrite = true;
					dev.state.dropAfterWriteGoOffline = driver === 'drive' && rng.chance(0.5);
				} else {
					dev.state.dropBeforeWrite = true;
				}
				await dev.sync();
				dev.state.dropAfterWrite = false;
				dev.state.dropAfterWriteGoOffline = false;
				dev.state.dropBeforeWrite = false;
				log({step, dev: dev.id, op: 'dropped-response', phase: after ? 'after-write' : 'before-write', target, word: w});
			} else if (action === 'kill-mid-sync') {
				const target = mdNotes.length ? rng.pick(mdNotes) : `Kill-${++noteSeq}.md`;
				const w = nextWord(dev, target);
				const prev = files[target] ? dec(files[target]) : `# ${target}\n`;
				await dev.saveText(target, prev.trimEnd() + `\nBefore kill ${w}\n`);
				dev.state.requestsSinceArm = 0;
				dev.state.diskPutsSinceArm = 0;
				if (driver === 'github') dev.state.killAtRequest = 1;
					else if (rng.chance(0.6)) dev.state.killAtRequest = rng.range(1, 2);
				else dev.state.killAtDiskPut = 1;
				await dev.sync();
				await dev.reopenPage();
				log({step, dev: dev.id, op: 'kill-mid-sync-and-reopen', target, word: w});
			} else {
				await dev.sync();
				log({step, dev: dev.id, op: 'sync'});
			}
		}

		const settlement = await settleAndCheck(cluster, tracker, {maxPasses: 10, resolveRemainingConflicts: true});
		return {driver, seed, supported: true, ok: true, trace, settlement};
	} catch (error) {
		error.seed = seed;
		error.driver = driver;
		error.trace = trace;
		throw error;
	} finally {
		await cluster.close();
	}
}

async function cli() {
	const args = process.argv.slice(2);
	const getArg = (flag, fallback) => {
		const idx = args.indexOf(flag);
		return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : fallback;
	};
	if (args.includes('--reproduce-webdav')) {
		const webdav = await runKnownWebDAVCase('webdav');
		const s3 = await runKnownWebDAVCase('s3');
		console.log(JSON.stringify({webdav, s3}, null, 2));
		return;
	}
	const driverArg = getArg('--driver', 'all');
	const seedStart = Number(getArg('--seed', '1'));
	const runs = Number(getArg('--runs', '5'));
	const steps = Number(getArg('--steps', '18'));
	const targets = driverArg === 'all' ? DRIVERS : [driverArg];

	const summary = [];
	for (const driver of targets) {
		if (driver === 'folder') {
			const res = await runScenario({driver, seed: seedStart, steps: 1});
			summary.push({driver, supported: false, code: res.refused?.code, message: res.refused?.message});
			continue;
		}
		let passed = 0;
		const failures = [];
		for (let i = 0; i < runs; i++) {
			const seed = seedStart + i;
			try {
				await runScenario({driver, seed, steps});
				passed++;
			} catch (error) {
				failures.push({seed, message: error.message, trace: error.trace});
			}
		}
		summary.push({driver, runs, passed, failed: failures.length, failures});
	}
	console.log(JSON.stringify(summary, null, 2));
	if (summary.some(s => s.failed > 0)) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
	await cli();
}
