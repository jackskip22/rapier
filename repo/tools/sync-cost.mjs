// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {otherWorld, REGISTRATIONS, S3_FIXTURE, WEBDAV_FIXTURE} from './witnesses/_other-storage-fakes.mjs';
import {beginProviderSignIn, providerOAuth} from '../notes/sync-providers.mjs';
import {createDropboxPlainStore} from '../notes/plain-dropbox.mjs';
import {createDrivePlainStore} from '../notes/plain-drive.mjs';
import {createOneDrivePlainStore} from '../notes/plain-onedrive.mjs';
import {createWebDAVPlainStore} from '../notes/plain-webdav.mjs';
import {createS3PlainStore} from '../notes/plain-s3.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {createFolder} from '../notes/folder.mjs';
import {emptyIndex, serializeIndex, orderAfter} from '../notes/model.mjs';
import {freshCanonical, emptyManifest, appendCanonical, recordVersion} from '../notes/history.mjs';

export const STORES = Object.freeze(['dropbox', 'drive', 'onedrive', 'webdav', 's3', 'r2']);
export const DEFAULT_SIZES = Object.freeze([1, 100, 1000, 5000]);
export const SCENARIOS = Object.freeze([
	'first sync',
	'quiet pass',
	'one note edited',
	'one picture added',
	'one note renamed',
	'one note deleted',
]);

const R2_ACCOUNT = '0123456789abcdef0123456789abcdef';
const R2_FIXTURE = Object.freeze({
	...S3_FIXTURE,
	endpoint: `https://${R2_ACCOUNT}.r2.cloudflarestorage.com`,
	region: 'auto',
});
const PNG_BYTES = new Uint8Array(Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jJFoAAAAASUVORK5CYII=',
	'base64',
));

const te = new TextEncoder();
const td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const sha256Hex = bytes => createHash('sha256').update(bytes).digest('hex');

const SYNC_BUFFER = Symbol('sync-checkpoint-buffer');
let checkpointCacheInstalled = false;
function installCheckpointParseCache() {
	if (checkpointCacheInstalled) return;
	checkpointCacheInstalled = true;
	const decoded = new WeakMap();
	const parsed = new Map();
	const origDecode = TextDecoder.prototype.decode;
	const origParse = JSON.parse;
	const deepFreeze = value => {
		if (value && typeof value === 'object' && !Object.isFrozen(value)) {
			Object.freeze(value);
			for (const child of Object.values(value)) deepFreeze(child);
		}
		return value;
	};
	TextDecoder.prototype.decode = function (input, options) {
		if (input && typeof input === 'object' && input[SYNC_BUFFER]) {
			let text = decoded.get(input);
			if (text === undefined) {
				text = origDecode.call(this, input, options);
				decoded.set(input, text);
			}
			return text;
		}
		return origDecode.call(this, input, options);
	};
	JSON.parse = function (text, reviver) {
		if (!reviver && typeof text === 'string' && parsed.has(text)) return parsed.get(text);
		const value = origParse(text, reviver);
		if (!reviver && typeof text === 'string' && text.length > 512 && value && value.v === 1 && value.plain) {
			if (parsed.size > 4) parsed.clear();
			parsed.set(text, deepFreeze(value));
		}
		return value;
	};
}

export function classifyProviderRequest(provider, url, method) {
	const p = url.pathname;
	if (provider === 'dropbox') {
		if (p.endsWith('/list_folder') || p.endsWith('/list_folder/continue') || p.endsWith('/list_folder/longpoll') || p.endsWith('/get_metadata')) return 'list';
		if (p.endsWith('/download')) return 'get';
		if (p.endsWith('/upload') || p.endsWith('/create_folder_v2')) return 'put';
		if (p.endsWith('/delete_v2')) return 'remove';
	} else if (provider === 'drive') {
		if (p.startsWith('/drive/v3/changes') || (p === '/drive/v3/files' && method === 'GET')) return 'list';
		if (p === '/drive/v3/files/generateIds' || (p === '/drive/v3/files' && method === 'POST') || p.startsWith('/upload/drive/')) return 'put';
		if ((p.startsWith('/drive/v2/files/') && method === 'PUT') || (p.startsWith('/drive/v3/files/') && method === 'PATCH')) return 'remove';
		if ((p.startsWith('/drive/v3/files/') || p.startsWith('/drive/v2/files/')) && method === 'GET') return 'get';
	} else if (provider === 'onedrive') {
		if (p.endsWith('/delta') || (p.endsWith('/children') && method === 'GET')) return 'list';
		if (method === 'POST' || method === 'PUT') return 'put';
		if (method === 'DELETE') return 'remove';
		if (method === 'GET') return 'get';
	} else if (provider === 'webdav') {
		if (method === 'REPORT' || method === 'PROPFIND') return 'list';
		if (method === 'GET' || method === 'HEAD') return 'get';
		if (method === 'PUT' || method === 'MKCOL') return 'put';
		if (method === 'DELETE') return 'remove';
	} else if (provider === 's3' || provider === 'r2') {
		if (method === 'GET' && (url.searchParams.has('list-type') || url.searchParams.has('prefix'))) return 'list';
		if (method === 'GET' || method === 'HEAD') return 'get';
		if (method === 'PUT') return 'put';
		if (method === 'DELETE') return 'remove';
	}
	throw new Error(`Unclassified ${provider} request: ${method} ${url.href}`);
}

export function createRequestCounter() {
	let state = {list: 0, get: 0, put: 0, remove: 0, bytesOut: 0, bytesIn: 0};
	return {
		record(kind, bytesOut, bytesIn) {
			state[kind]++;
			state.bytesOut += bytesOut;
			state.bytesIn += bytesIn;
		},
		reset() {
			state = {list: 0, get: 0, put: 0, remove: 0, bytesOut: 0, bytesIn: 0};
		},
		snapshot() {
			const total = state.list + state.get + state.put + state.remove;
			return {...state, total};
		},
	};
}

export function wrapStoreFetch(provider, baseFetch, counter = createRequestCounter()) {
	const fetch = async (input, init = {}) => {
		const url = new URL(input);
		const method = (init.method || 'GET').toUpperCase();
		const bytesOut = typeof init.body === 'string'
			? te.encode(init.body).byteLength
			: init.body ? init.body.byteLength : 0;
		const response = await baseFetch(input, init);
		const bytesIn = (await response.clone().arrayBuffer()).byteLength;
		counter.record(classifyProviderRequest(provider, url, method), bytesOut, bytesIn);
		return response;
	};
	return {fetch, counter};
}

export async function createCountedProviderStore(provider) {
	const world = otherWorld(provider === 'r2' ? {s3: R2_FIXTURE} : {});
	const {fetch, counter} = wrapStoreFetch(provider, async (input, init) => { const r = await world.fetch(input, init); world.requests.length = 0; return r; });
	let store, place = 'Notes';
	if (provider === 'dropbox') {
		const reg = REGISTRATIONS.dropbox;
		const began = await beginProviderSignIn('dropbox', reg);
		const back = new URL(world.consent(began.url));
		const token = await providerOAuth('dropbox', {fetch: world.fetch, ...reg}).exchange({
			code: back.searchParams.get('code'),
			verifier: began.verifier,
		});
		place = '/Notes';
		store = createDropboxPlainStore({fetch, token, folder: place});
	} else if (provider === 'drive') {
		const reg = REGISTRATIONS.drive;
		const began = await beginProviderSignIn('drive', reg);
		const back = new URLSearchParams(new URL(world.consent(began.url)).hash.slice(1));
		const token = {provider: 'drive', tokenType: 'Bearer', accessToken: back.get('access_token')};
		store = createDrivePlainStore({fetch, token, folder: place});
	} else if (provider === 'onedrive') {
		const reg = REGISTRATIONS.onedrive;
		const began = await beginProviderSignIn('onedrive', reg);
		const back = new URL(world.consent(began.url));
		const token = await providerOAuth('onedrive', {fetch: world.fetch, ...reg}).exchange({
			code: back.searchParams.get('code'),
			verifier: began.verifier,
		});
		store = createOneDrivePlainStore({fetch, token, folder: place});
	} else if (provider === 'webdav') {
		store = createWebDAVPlainStore({
			fetch,
			...WEBDAV_FIXTURE,
			endpoint: WEBDAV_FIXTURE.endpoint + 'Notes/',
			authorizeEndpoint: async () => true,
		});
	} else if (provider === 's3') {
		store = createS3PlainStore({fetch, ...S3_FIXTURE, addressingStyle: 'path', folder: place});
	} else if (provider === 'r2') {
		store = createS3PlainStore({fetch, ...R2_FIXTURE, addressingStyle: 'path', folder: place});
	} else {
		throw new Error('Unknown store: ' + provider);
	}
	counter.reset();
	return {store, place, counter, world};
}

async function createSeededLocalFolder(noteCount, prefix, cacheCheckpoint) {
	let now = 1700000000000;
	const data = new Map();
	const index = emptyIndex();
	index.folderDeviceId = prefix + '-device';
	const pictureCount = Math.floor(noteCount * 0.1);
	for (let i = 1; i <= pictureCount; i++) {
		data.set(`attachments/pic-${String(i).padStart(4, '0')}.png`, PNG_BYTES.slice());
	}
	let order = '';
	for (let i = 1; i <= noteCount; i++) {
		const file = `Note-${String(i).padStart(4, '0')}.md`;
		const picLink = i <= pictureCount ? `\n\n![pic](attachments/pic-${String(i).padStart(4, '0')}.png)` : '';
		const body = `# Note ${i}\n\nPlain words for note ${i}.${picLink}\n`;
		const bytes = te.encode(body);
		const digest = sha256Hex(bytes);
		data.set(file, bytes);
		order = orderAfter(order);
		const id = `${prefix}:${i}`;
		const entry = {
			id,
			created: now,
			modified: now,
			order,
			pinned: false,
			colour: '',
			archived: false,
			revision: 'sha256:' + digest,
		};
		if (i <= 2) {
			const fresh = freshCanonical(emptyManifest(id), {filename: file, docKind: 'markdown'});
			const source = appendCanonical(fresh, {text: body, author: {kind: 'human', id: 'bench'}, now});
			entry.canonicalHistory = source.ledger.sha256;
			const past = await recordVersion(source.manifest, {file, text: body, entry, reason: 'save', now});
			for (const row of past.writes) data.set('history/' + row.name, row.bytes);
		}
		index.notes[file] = entry;
	}
	data.set('notes.json', te.encode(serializeIndex(index)));

	let localStats = {bodyReads: 0, checkpointReads: 0, checkpointBytes: 0};
	const resetLocal = () => {
		localStats = {bodyReads: 0, checkpointReads: 0, checkpointBytes: 0};
	};
	const store = {
		async read(key) {
			const value = data.get(key) ?? null;
			if (value) {
				if (key === '.rapier-sync.json') {
					localStats.checkpointReads++;
					localStats.checkpointBytes += value.byteLength;
				} else if (key.endsWith('.md')) {
					localStats.bodyReads++;
				}
			}
			return value;
		},
		async list(dir = '') {
			const out = [];
			const sub = dir ? dir + '/' : '';
			for (const key of data.keys()) {
				if (!dir) {
					if (!key.includes('/')) out.push(key);
				} else if (key.startsWith(sub)) {
					const rest = key.slice(sub.length);
					if (rest && !rest.includes('/')) out.push(rest);
				}
			}
			return out;
		},
		async write(key, value) {
			const copy = value.slice();
			if (cacheCheckpoint && key === '.rapier-sync.json') copy[SYNC_BUFFER] = true;
			data.set(key, copy);
		},
		async remove(key) {
			data.delete(key);
		},
	};
	const folder = createFolder({store, shared: false, namespace: () => prefix, clock: () => (now += 1000)});
	return {
		folder,
		data,
		pictureCount,
		clock: () => now,
		resetLocal,
		localSnapshot: () => ({...localStats}),
	};
}

export async function measureStoreSize(provider, noteCount, {cacheCheckpoint = true} = {}) {
	if (cacheCheckpoint) installCheckpointParseCache();
	const local = await createSeededLocalFolder(noteCount, `cost-${provider}-${noteCount}`, cacheCheckpoint);
	const remote = await createCountedProviderStore(provider);
	const session = createPlainSession({
		folder: local.folder,
		store: remote.store,
		provider,
		place: remote.place,
		device: 'phone',
		now: local.clock,
	});
	const rows = [];
	const capture = scenario => ({
		store: provider,
		notes: noteCount,
		pictures: local.pictureCount,
		scenario,
		...remote.counter.snapshot(),
		local: local.localSnapshot(),
	});

	try {
		remote.counter.reset();
		local.resetLocal();
		await session.connect();
		await session.syncNow();
		rows.push(capture('first sync'));

		remote.counter.reset();
		local.resetLocal();
		await session.syncNow();
		const postFirstEcho = remote.counter.snapshot();

		remote.counter.reset();
		local.resetLocal();
		await session.syncNow();
		const quietRow = capture('quiet pass');
		quietRow.postFirstEchoBytesIn = postFirstEcho.bytesIn;
		quietRow.postFirstEchoList = postFirstEcho.list;
		rows.push(quietRow);

		const target = 'Note-0001.md';
		const beforeEdit = td.decode(local.data.get(target));
		const id = (await local.folder.read()).index.notes[target].id;
		const editedText = beforeEdit + '\nAdded one plain sentence.\n';
		await local.folder.save({
			file: target,
			id,
			expectedDigest: sha256Hex(te.encode(beforeEdit)),
			text: editedText,
		});
		remote.counter.reset();
		local.resetLocal();
		await session.syncNow();
		rows.push(capture('one note edited'));

		await local.folder.createAttachment('added-photo.png', PNG_BYTES, {exact: true});
		const withPhotoText = editedText + '\n![added](attachments/added-photo.png)\n';
		await local.folder.save({
			file: target,
			id,
			expectedDigest: sha256Hex(te.encode(editedText)),
			text: withPhotoText,
		});
		remote.counter.reset();
		local.resetLocal();
		await session.syncNow();
		rows.push(capture('one picture added'));

		const renamed = 'Renamed-0001.md';
		await local.folder.rename({
			file: target,
			id,
			expectedDigest: sha256Hex(te.encode(withPhotoText)),
			wanted: renamed,
			linking: [],
		});
		remote.counter.reset();
		local.resetLocal();
		await session.syncNow();
		rows.push(capture('one note renamed'));

		await local.folder.mark([renamed]);
		remote.counter.reset();
		local.resetLocal();
		await session.syncNow();
		rows.push(capture('one note deleted'));

		return rows;
	} finally {
		await session.pause();
		await local.folder.close();
	}
}

export async function runCostHarness({stores = STORES, sizes = DEFAULT_SIZES, cacheCheckpoint = true} = {}) {
	const results = [];
	for (const size of sizes) {
		for (const store of stores) {
			const rows = await measureStoreSize(store, size, {cacheCheckpoint});
			results.push(...rows);
		}
	}
	return results;
}

export function formatMarkdownTable(rows) {
	const lines = [
		'| Store | Scenario | Notes (Pics) | List | Get | Put | Remove | Total | Bytes Out | Bytes In |',
		'| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
	];
	for (const r of rows) {
		lines.push(
			`| ${r.store} | ${r.scenario} | ${r.notes} (${r.pictures}) | ${r.list} | ${r.get} | ${r.put} | ${r.remove} | ${r.total} | ${r.bytesOut} | ${r.bytesIn} |`,
		);
	}
	return lines.join('\n');
}

function parseArgs(argv) {
	let stores = [...STORES];
	let sizes = [...DEFAULT_SIZES];
	let json = false;
	let cacheCheckpoint = true;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--json') json = true;
		else if (arg === '--no-checkpoint-cache') cacheCheckpoint = false;
		else if (arg === '--stores') stores = argv[++i].split(',').map(s => s.trim()).filter(Boolean);
		else if (arg.startsWith('--stores=')) stores = arg.slice(9).split(',').map(s => s.trim()).filter(Boolean);
		else if (arg === '--sizes') sizes = argv[++i].split(',').map(Number);
		else if (arg.startsWith('--sizes=')) sizes = arg.slice(8).split(',').map(Number);
		else throw new Error('Unknown argument: ' + arg);
	}
	return {stores, sizes, json, cacheCheckpoint};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const opts = parseArgs(process.argv.slice(2));
	const rows = await runCostHarness(opts);
	if (opts.json) console.log(JSON.stringify(rows, null, 2));
	else console.log(formatMarkdownTable(rows));
}
