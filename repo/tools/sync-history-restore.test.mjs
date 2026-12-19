// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import {Miniflare} from './sync-journey-tail.mjs';
import {otherWorld, REGISTRATIONS, S3_FIXTURE, WEBDAV_FIXTURE} from './witnesses/_other-storage-fakes.mjs';
import {gitServer} from './witnesses/_sync-plain-github-server.mjs';
import {filesHarness} from './witnesses/workspace-storage.mjs';
import {FREE_SYNC} from '../family/products.mjs';
import {createFolder} from '../notes/folder.mjs';
import {emptyManifest, parseManifest, recordVersion, serializeManifest, versionsOf} from '../notes/history.mjs';
import {sha256} from '../notes/integrity.mjs';
import {emptyIndex, serializeIndex} from '../notes/model.mjs';
import {createCloudflarePlainStore} from '../notes/plain-cloudflare.mjs';
import {createCompanionPlainStore} from '../notes/plain-companion.mjs';
import {createGitHubPlainStore} from '../notes/plain-github.mjs';
import {createICloudPlainStore} from '../notes/plain-icloud.mjs';
import {createOneDrivePlainStore} from '../notes/plain-onedrive.mjs';
import {beginProviderSignIn, providerOAuth} from '../notes/sync-providers.mjs';
import {createICloudFake, ICLOUD_FIXTURE_REGISTRATION} from './witnesses/_icloud-cloudkit-fake.mjs';
import {createS3PlainStore} from '../notes/plain-s3.mjs';
import {createWebDAVPlainStore} from '../notes/plain-webdav.mjs';
import {createWorkspacePlainStore} from '../notes/plain-workspace.mjs';
import {
	COARSE_DEVICES,
	HISTORY_CAPS,
	HISTORY_PROVIDERS,
	coalesceVersions,
	coarseDeviceLabel,
	formatHistorySnapshot,
	formatRemovedSnapshot,
	mediaLeafName,
	parseHistorySnapshot,
	parseMediaLeaf,
	parseRemovedSnapshot,
	parseSnapshotLeaf,
	selectNoteVersions,
	snapshotLeafName,
} from '../notes/sync-history.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {readSyncState, updateSyncState} from '../notes/sync-state.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const te = new TextEncoder();
const td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const DAY = 86_400_000;

function makeLocalNotes(id, {clock = () => Date.now()} = {}) {
	const data = new Map([['notes.json', te.encode(serializeIndex(emptyIndex()))]]);
	const store = {
		read: async key => data.get(key)?.slice() ?? null,
		list: async (prefix = '') => [...data.keys()]
			.filter(n => prefix ? n.startsWith(prefix + '/') && !n.slice(prefix.length + 1).includes('/') : !n.includes('/'))
			.map(n => prefix ? n.slice(prefix.length + 1) : n),
		write: async (key, value) => { data.set(key, Uint8Array.from(value)); },
		remove: async key => { data.delete(key); },
		stat: async key => data.has(key) ? {size: data.get(key).byteLength} : null,
		removeThumbnails: async () => {},
	};
	const folder = createFolder({store, shared: false, namespace: () => id, clock});
	return {
		folder,
		data,
		store,
		text: file => data.has(file) ? td.decode(data.get(file)) : null,
	};
}

async function editNote(local, file, text) {
	const {index} = await local.folder.read();
	const current = local.text(file);
	return local.folder.save({
		file,
		id: index.notes[file].id,
		expectedDigest: await sha256(te.encode(current)),
		text,
	});
}

async function settleSync(session) {
	for (let i = 0; i < 4; i++) {
		await session.syncNow();
		if (session.status().state === 'synced') return;
	}
	assert.equal(session.status().state, 'synced');
}

test('plain .rapier/history and .rapier/removed format preserves exact UTF-8 bytes, bounds leaf names, and round-trips history.mjs device labels', async () => {
	assert.deepEqual([...HISTORY_PROVIDERS].sort(), [...new Set([...FREE_SYNC, 'folder', 'dropbox', 'onedrive', 'drive'])].sort());

	const trickyText = '\uFEFF---\r\ntitle: "Arrow --> test"\r\n---\r\n# Arrow --> Heading\r\n\r\nExact bytes without final newline';
	const exactBytes = te.encode(trickyText);
	const digest = await sha256(exactBytes);
	const longFile = 'A--very--long--note--title--with--unicode--cafe--' + 'x'.repeat(120) + '.md';
	const at = Date.UTC(2026, 11, 7, 8, 15, 30, 456);

	const leaf = await snapshotLeafName(longFile, at, digest);
	assert.ok(te.encode(leaf).byteLength <= 139, `leaf byte length ${te.encode(leaf).byteLength} must be <= 139`);
	const parsedLeaf = parseSnapshotLeaf(leaf);
	assert.ok(parsedLeaf);
	assert.equal(parsedLeaf.at, at);
	assert.equal(parsedLeaf.fileHash12, (await sha256(longFile)).slice(0, 12));
	assert.equal(parsedLeaf.contentHash12, digest.slice(0, 12));

	const mediaHash = await sha256(Uint8Array.of(137, 80, 78, 71));
	const mLeaf = mediaLeafName(mediaHash, 'diagram--v1--' + 'z'.repeat(180) + '.png');
	assert.ok(te.encode(mLeaf).byteLength <= 200);
	assert.deepEqual(parseMediaLeaf(mLeaf)?.sha256, mediaHash);

	const histBytes = await formatHistorySnapshot({
		file: 'Arrow --> Note.md',
		at,
		device: 'Android phone',
		reason: 'save',
		bytes: exactBytes,
		media: [{path: 'attachments/diagram.png', sha256: mediaHash, bytes: 4}],
	});
	const rawText = td.decode(histBytes);
	assert.ok(rawText.startsWith('<!-- rapier-history '), 'starts with human-readable Markdown HTML comment');
	assert.ok(rawText.includes('# Arrow --> Heading'), 'note body remains plain readable Markdown');

	const parsedHist = await parseHistorySnapshot(histBytes);
	assert.equal(parsedHist.file, 'Arrow --> Note.md');
	assert.equal(parsedHist.at, at);
	assert.equal(parsedHist.device, 'Android phone');
	assert.equal(parsedHist.reason, 'save');
	assert.equal(parsedHist.sha256, digest);
	assert.deepEqual(parsedHist.bytes, exactBytes);
	assert.equal(parsedHist.text, trickyText);
	assert.deepEqual(parsedHist.media, [{path: 'attachments/diagram.png', sha256: mediaHash, bytes: 4}]);

	const tampered = histBytes.slice();
	tampered[tampered.length - 1] ^= 0x01;
	await assert.rejects(() => parseHistorySnapshot(tampered));

	const remBytes = await formatRemovedSnapshot({
		file: 'Arrow --> Note.md',
		title: 'Arrow --> Heading',
		at,
		device: 'Windows',
		bytes: exactBytes,
		media: [],
	});
	const parsedRem = await parseRemovedSnapshot(remBytes);
	assert.equal(parsedRem.file, 'Arrow --> Note.md');
	assert.equal(parsedRem.title, 'Arrow --> Heading');
	assert.equal(parsedRem.device, 'Windows');
	assert.deepEqual(parsedRem.bytes, exactBytes);

	const m0 = emptyManifest('dev1:1');
	const rec1 = await recordVersion(m0, {
		file: 'Trip.md',
		text: '# Trip\n\nBoots\n',
		entry: {id: 'dev1:1'},
		reason: 'save',
		now: at,
		device: 'Mac',
	});
	const reparsed = parseManifest(serializeManifest(rec1.manifest), {noteId: 'dev1:1', now: at});
	const listed = versionsOf(reparsed, 'Trip.md');
	assert.equal(listed.length, 1);
	assert.equal(listed[0].device, 'Mac');
});

test('coarseDeviceLabel emits only OS/form-factor labels with zero browser brands, UUIDs, or semicolons', () => {
	const cases = [
		[{platformId: 'android', userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/134.0 Mobile Safari/537.36'}, 'Android phone'],
		[{platformId: 'android', userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel Tablet) AppleWebKit/537.36 Chrome/134.0 Safari/537.36'}, 'Android tablet'],
		[{platform: 'iPhone', userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) Version/18.2 Mobile/15E148 Safari/604.1'}, 'iPhone'],
		[{platform: 'MacIntel', maxTouchPoints: 5, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15'}, 'iPad'],
		[{platform: 'MacIntel', maxTouchPoints: 0, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) Firefox/135.0'}, 'Mac'],
		[{platformId: 'windows', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/134.0'}, 'Windows'],
		[{userAgent: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) Chrome/134.0'}, 'Chromebook'],
		[{platform: 'Linux x86_64', userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Firefox/135.0'}, 'Linux'],
		[{platform: '', userAgent: ''}, 'Web'],
	];
	for (const [env, expected] of cases) {
		const label = coarseDeviceLabel(env);
		assert.equal(label, expected);
		assert.ok(COARSE_DEVICES.includes(label));
		assert.doesNotMatch(label, /\bChrome\b|Safari|Firefox|Edge|on this device|;/i);
	}
});

test('60 s coalescing and 7-day / 30-day / 20-version / 2-MiB caps thin history deterministically', () => {
	assert.equal(HISTORY_CAPS.coalesceMs, 60_000);
	assert.equal(HISTORY_CAPS.noteAllDays, 7);
	assert.equal(HISTORY_CAPS.noteRecentMax, 16);
	assert.equal(HISTORY_CAPS.noteDailyDays, 30);
	assert.equal(HISTORY_CAPS.noteMaxVersions, 20);
	assert.equal(HISTORY_CAPS.noteMaxBytes, 2 * 1024 * 1024);
	assert.equal(HISTORY_CAPS.totalMaxFiles, 512);
	assert.equal(HISTORY_CAPS.totalMaxBytes, 32 * 1024 * 1024);
	assert.equal(HISTORY_CAPS.removedDays, 30);
	assert.equal(HISTORY_CAPS.removedMaxNotes, 64);
	assert.equal(HISTORY_CAPS.removedMaxBytes, 16 * 1024 * 1024);

	const base = Date.UTC(2026, 11, 7, 12, 0, 0);
	const burst = Array.from({length: 8}, (_, i) => ({
		id: i + 1,
		time: base + i * 5_000,
		reason: 'save',
		device: 'Mac',
		hash: String(i + 1).padStart(64, 'a'),
		size: 100,
	}));
	const coalesced = coalesceVersions(burst);
	assert.equal(coalesced.length, 2, 'initial baseline and burst head survive while 6 intermediate rapid saves coalesce');
	assert.equal(coalesced[0].id, 1);
	assert.equal(coalesced[1].id, 8);

	const withMerge = [
		{id: 1, time: base, reason: 'save', device: 'Mac', hash: '1'.repeat(64), size: 100},
		{id: 2, time: base + 10_000, reason: 'merge', device: 'Mac', hash: '2'.repeat(64), size: 110},
		{id: 3, time: base + 20_000, reason: 'save', device: 'Mac', hash: '3'.repeat(64), size: 120},
	];
	assert.deepEqual(coalesceVersions(withMerge).map(v => v.id), [1, 2, 3]);

	const multiWeek = [];
	let vid = 1;
	for (let d = 35; d >= 33; d--) {
		multiWeek.push({id: vid, time: base - d * DAY, reason: 'save', device: 'Mac', hash: String(vid++).padStart(64, 'b'), size: 200});
	}
	for (let d = 17; d >= 8; d--) {
		for (let h = 1; h <= 3; h++) {
			multiWeek.push({id: vid, time: base - d * DAY + h * 3_600_000, reason: 'save', device: 'Mac', hash: String(vid++).padStart(64, 'c'), size: 200});
		}
	}
	for (let k = 18; k >= 1; k--) {
		multiWeek.push({id: vid, time: base - k * 2 * 3_600_000, reason: 'save', device: 'Mac', hash: String(vid++).padStart(64, 'd'), size: 200});
	}
	const selected = selectNoteVersions(multiWeek, base);
	assert.equal(selected.length, 20, 'per-note selection enforces hard cap of 20 versions');
	assert.ok(selected.every(v => v.time >= base - 30 * DAY), 'versions older than 30 days are pruned');
	const recentCount = selected.filter(v => v.time >= base - 7 * DAY).length;
	assert.equal(recentCount, 16, 'recent 7-day versions cap at 16');
	const olderDays = selected.filter(v => v.time < base - 7 * DAY).map(v => new Date(v.time).toISOString().slice(0, 10));
	assert.equal(new Set(olderDays).size, olderDays.length, '7-to-30-day window keeps at most 1 checkpoint per UTC day');
});

test('cross-device note history, history-bound media, removed-note restore, locked-note privacy, and lazy preemption hold across all FREE_SYNC stores', async t => {
	const dir = await mkdtemp(join(tmpdir(), 'cf-hist-restore-'));
	const account = 'b'.repeat(32);
	const cfEndpoint = 'https://rapier-sync.hist.workers.dev';
	const workerSource = await readFile(join(repoRoot, 'workspace/sync-sqlite-worker.mjs'), 'utf8');
	const mf = new Miniflare({
		resourcePersistencePath: dir,
		workers: [{
			config: {
				manifest: {modules: {'sync-sqlite-worker.mjs': {contents: workerSource}}},
				env: {RAPIER_ACCOUNT_ID: {type: 'text', value: account}, RAPIER_SYNC_WORKER_VERSION: {type: 'text', value: '5'}},
			},
			dev: {
				outboundService: {
					handler: async req => {
						const url = new URL(req.url);
						if (req.headers.get('authorization') !== 'Bearer cf-tok') return Response.json({success: false}, {status: 401});
						if (url.pathname.endsWith('/settings')) {
							return Response.json({
								success: true,
								result: {
									bindings: [
										{type: 'durable_object_namespace', name: 'FILES', class_name: 'CloudflareSyncFiles'},
										{type: 'durable_object_namespace', name: 'SHARDS', class_name: 'CloudflareSyncShard'},
										{type: 'plain_text', name: 'RAPIER_ACCOUNT_ID', text: account},
										{type: 'plain_text', name: 'RAPIER_SYNC_WORKER_VERSION', text: '5'},
									],
								},
							});
						}
						if (url.pathname.endsWith('/subdomain')) return Response.json({success: true, result: {enabled: true}});
						return Response.json({success: false}, {status: 404});
					},
				},
			},
		}],
	});
	const ghSrv = await gitServer();
	const icloudSrv = createICloudFake();
	const icloudToken = icloudSrv.mintSession();
	t.after(async () => {
		ghSrv.close();
		await mf.dispose();
		await rm(dir, {recursive: true, force: true});
	});

	const cfFetch = (url, init = {}) => {
		const headers = new Headers(init.headers);
		if (!headers.has('origin')) headers.set('Origin', 'https://rapier.website');
		return mf.dispatchFetch(String(url), {...init, headers});
	};
	const workspaceId = (await (await cfFetch(cfEndpoint + '/health', {headers: {Authorization: 'Bearer cf-tok'}})).json()).workspaceId;
	const world = otherWorld();
	const odBegan = await beginProviderSignIn('onedrive', REGISTRATIONS.onedrive);
	const odCode = new URL(world.consent(odBegan.url)).searchParams.get('code');
	const oneDriveToken = await providerOAuth('onedrive', {fetch: world.fetch, ...REGISTRATIONS.onedrive}).exchange({code: odCode, verifier: odBegan.verifier});
	const wsOrigin = 'https://rapier-ws.example.workers.dev';
	const wsHarness = filesHarness();
	const wsFetch = async (url, init = {}) => {
		const target = new URL(url), headers = new Headers(init.headers);
		if (target.origin !== wsOrigin || target.pathname !== '/workspace/files') return new Response(null, {status: 404});
		headers.delete('authorization');
		headers.set('X-Rapier-Access', JSON.stringify({kind: 'agent', principalId: 'plain-sync', expiresAt: Date.now() + 3_600_000}));
		return wsHarness.fetch(new Request('https://workspace.internal/files' + target.search, {method: init.method || 'GET', headers, body: init.body}));
	};
	const compAreas = new Map([['notes', new Map()], ['attachments', new Map()], ['audio', new Map()], ['.rapier/history', new Map()], ['.rapier/removed', new Map()]]);
	const compTransfers = new Map();
	let compRev = 0;
	const makeCompStore = () => createCompanionPlainStore({
		destination: '3'.repeat(32),
		marker: '4'.repeat(32),
		service: 'cloudflare',
		call: async (op, args) => {
			if (op === 'resume') return {verifiedObjects: 0, keptObjects: 0};
			if (op === 'pause' || op === 'cancel' || op === 'plain.get.end') return {};
			const map = compAreas.get(args.area);
			if (op === 'plain.list') return {files: [...map.entries()].map(([name, r]) => ({name, rev: r.rev, size: r.bytes.length}))};
			if (op === 'plain.get.begin') {
				const r = map.get(args.name);
				if (!r) return {missing: true};
				const id = (await sha256(String(++compRev))).slice(0, 32);
				compTransfers.set(id, {bytes: r.bytes});
				return {transfer: id, size: r.bytes.length, rev: r.rev, sha256: await sha256(r.bytes)};
			}
			if (op === 'plain.get.chunk') {
				const tObj = compTransfers.get(args.transfer);
				return {offset: args.offset, bytes: tObj.bytes.subarray(args.offset, args.offset + args.size)};
			}
			if (op === 'plain.put.begin') {
				const cur = map.get(args.name);
				if (args.ifAbsent ? !!cur : !cur || cur.rev !== args.ifRev) throw Object.assign(new Error('conflict (CONFLICT)'), {refused: 'CONFLICT'});
				const id = (await sha256(String(++compRev))).slice(0, 32);
				compTransfers.set(id, {area: args.area, name: args.name, bytes: new Uint8Array(args.size)});
				return {transfer: id};
			}
			if (op === 'plain.put.chunk') {
				const tObj = compTransfers.get(args.transfer);
				tObj.bytes.set(args.bytes, args.offset);
				return {offset: args.offset + args.bytes.length};
			}
			if (op === 'plain.put.end') {
				const tObj = compTransfers.get(args.transfer);
				const rev = `"c-${++compRev}"`;
				compAreas.get(tObj.area).set(tObj.name, {bytes: tObj.bytes, rev});
				return {rev, size: tObj.bytes.length, sha256: await sha256(tObj.bytes)};
			}
			if (op === 'plain.remove') {
				const cur = map.get(args.name);
				if (!cur) return {removed: false};
				if (cur.rev !== args.ifRev) throw Object.assign(new Error('conflict (CONFLICT)'), {refused: 'CONFLICT'});
				map.delete(args.name);
				return {removed: true};
			}
			throw new Error('unexpected op ' + op);
		},
	});

	const providers = [
		{
			provider: 'cloudflare',
			place: 'Rapier Notes',
			cards: true,
			makeStore: async ({create = false} = {}) => {
				const s = createCloudflarePlainStore({fetch: cfFetch, token: 'cf-tok', accountId: account, scriptName: 'rapier-sync', workspaceId, endpoint: cfEndpoint, folder: 'Rapier Notes'});
				await s.destinationIdentity({create});
				await s.connect();
				return s;
			},
		},
		{
			provider: 'github',
			place: 'owner/notes/Rapier Notes',
			cards: true,
			makeStore: async ({create = false} = {}) => {
				const s = createGitHubPlainStore({fetch: ghSrv.fetch, token: {provider: 'github', tokenType: 'Bearer', accessToken: 'ghu_fixture'}, place: 'owner/notes/Rapier Notes', branch: 'main'});
				await s.destinationIdentity({create});
				await s.connect();
				return s;
			},
		},
		{
			provider: 'icloud',
			place: 'Rapier Notes',
			cards: true,
			makeStore: async ({create = false} = {}) => {
				const s = createICloudPlainStore({
					fetch: icloudSrv.fetch,
					containerId: ICLOUD_FIXTURE_REGISTRATION.containerId,
					apiToken: ICLOUD_FIXTURE_REGISTRATION.apiToken,
					environment: ICLOUD_FIXTURE_REGISTRATION.environment,
					token: {provider: 'icloud', tokenType: 'Bearer', accessToken: icloudToken},
					folder: 'Rapier Notes',
				});
				await s.destinationIdentity({create});
				await s.connect();
				return s;
			},
		},
		{
			provider: 'onedrive',
			place: 'Rapier Notes',
			cards: true,
			makeStore: async ({create = false} = {}) => {
				const s = createOneDrivePlainStore({fetch: world.fetch, token: oneDriveToken, folder: 'Rapier Notes'});
				await s.destinationIdentity({create});
				await s.connect();
				return s;
			},
		},
		{
			provider: 'companion',
			place: '3'.repeat(32),
			cards: true,
			makeStore: async () => makeCompStore(),
		},
		{
			provider: 'webdav',
			place: WEBDAV_FIXTURE.endpoint + 'HistNotes/',
			cards: true,
			makeStore: async ({create = false} = {}) => {
				const s = createWebDAVPlainStore({fetch: world.fetch, ...WEBDAV_FIXTURE, endpoint: WEBDAV_FIXTURE.endpoint + 'HistNotes/', authorizeEndpoint: async () => true});
				await s.destinationIdentity({create});
				await s.connect();
				return s;
			},
		},
		{
			provider: 's3',
			place: 'HistNotes',
			cards: true,
			makeStore: async ({create = false} = {}) => {
				const s = createS3PlainStore({fetch: world.fetch, ...S3_FIXTURE, addressingStyle: 'path', folder: 'HistNotes'});
				await s.destinationIdentity({create});
				await s.connect();
				return s;
			},
		},
		{
			provider: 'workspace',
			place: wsOrigin,
			cards: false,
			makeStore: async () => {
				const s = createWorkspacePlainStore({fetch: wsFetch, token: 'ws-tok', endpoint: wsOrigin});
				await s.connect();
				return s;
			},
		},
	];

	assert.deepEqual(providers.map(p => p.provider).sort(), [...FREE_SYNC].sort());

	for (const cfg of providers) {
		let clockMs = Date.UTC(2026, 11, 7, 9, 0, 0);
		const phone = makeLocalNotes(`phone-${cfg.provider}`, {clock: () => clockMs});
		const laptop = makeLocalNotes(`laptop-${cfg.provider}`, {clock: () => clockMs});
		t.after(() => {
			phone.folder.close();
			laptop.folder.close();
		});

		const phoneStore = await cfg.makeStore({create: true});
		const phoneSession = createPlainSession({
			folder: phone.folder,
			store: phoneStore,
			provider: cfg.provider,
			place: cfg.place,
			device: 'phoneA',
			cards: cfg.cards,
			now: () => clockMs,
		});
		await phoneSession.connect();

		const oldDiagram = Uint8Array.of(10, 20, 30, 40, 50);
		const newDiagram = Uint8Array.of(99, 98, 97, 96);
		await phone.folder.createAttachment('diagram.bin', oldDiagram, {exact: true});
		const v1Text = '# Field Notes\n\nFirst draft with ![diagram](attachments/diagram.bin)\n';
		await phone.folder.create(v1Text, 'Field.md');
		await phone.folder.create('# Secret\n\nDevice-only words\n', 'Secret.md');
		const secretHash = await sha256('Secret.md');
		await updateSyncState(phone.folder, s => ({...s, lockedFiles: [...(s.lockedFiles || []), secretHash]}));
		await phone.folder.create('# Old Idea\n\nBring me back across devices\n', 'Old Idea.md');

		await settleSync(phoneSession);
		await phoneStore.beginPoll?.();
		assert.deepEqual(await phoneStore.area('.rapier/history').list(), [], `${cfg.provider}: foreground syncNow writes 0 .rapier/history files`);
		assert.deepEqual(await phoneStore.area('.rapier/removed').list(), [], `${cfg.provider}: foreground syncNow writes 0 .rapier/removed files`);
		phoneStore.endPoll?.();

		clockMs += 120_000;
		const revAtt = await phone.folder.reviewAttachmentDeletion('diagram.bin');
		await phone.folder.deleteAttachment(revAtt, {confirmed: true});
		await phone.folder.createAttachment('diagram.bin', newDiagram, {exact: true});
		const v2Text = '# Field Notes\n\nSecond draft with ![diagram](attachments/diagram.bin)\n';
		await editNote(phone, 'Field.md', v2Text);
		await phone.folder.mark(['Old Idea.md']);

		await settleSync(phoneSession);

		const syncHistRes = await phoneSession.syncHistory({deviceLabel: 'Android phone'});
		assert.equal(syncHistRes.supported, true, `${cfg.provider}: syncHistory supported`);
		assert.ok(syncHistRes.uploadedVersions >= 2, `${cfg.provider}: uploaded v1 and v2 to .rapier/history`);
		assert.equal(syncHistRes.uploadedRemoved, 1, `${cfg.provider}: uploaded Old Idea.md to .rapier/removed`);

		await phoneStore.beginPoll?.();
		const remoteHistFiles = await phoneStore.area('.rapier/history').list();
		const remoteRemFiles = await phoneStore.area('.rapier/removed').list();
		phoneStore.endPoll?.();
		assert.equal(remoteHistFiles.some(r => r.name.toLowerCase().includes('secret')), false, `${cfg.provider}: locked note never in .rapier/history`);
		assert.equal(remoteRemFiles.some(r => r.name.toLowerCase().includes('secret')), false, `${cfg.provider}: locked note never in .rapier/removed`);
		const oldDiagramHash = await sha256(oldDiagram);
		assert.equal(remoteHistFiles.some(r => r.name.startsWith('media--' + oldDiagramHash.slice(0, 16))), true, `${cfg.provider}: replaced v1 media pinned in .rapier/history`);

		const laptopStore = await cfg.makeStore({create: false});
		const laptopSession = createPlainSession({
			folder: laptop.folder,
			store: laptopStore,
			provider: cfg.provider,
			place: cfg.place,
			device: 'laptopB',
			cards: cfg.cards,
			now: () => clockMs,
		});
		await laptopSession.connect();
		await settleSync(laptopSession);

		assert.equal(laptop.text('Field.md'), v2Text);
		assert.equal(laptop.text('Old Idea.md'), null);

		const remoteVersions = await laptopSession.readNoteHistory({file: 'Field.md'});
		assert.ok(remoteVersions.length >= 2, `${cfg.provider}: Laptop reads Field.md cross-device versions`);
		const v1Remote = remoteVersions.find(v => v.text === v1Text);
		assert.ok(v1Remote, `${cfg.provider}: Laptop finds v1 text in .rapier/history`);
		assert.equal(v1Remote.device, 'Android phone');

		const mediaRestored = await laptopSession.restoreNoteHistoryMedia({
			text: v1Remote.text,
			media: v1Remote.media,
		});
		assert.deepEqual(await laptop.store.read('attachments/diagram.bin'), newDiagram, `${cfg.provider}: live attachment not overwritten`);
		assert.notEqual(mediaRestored.text, v1Remote.text, `${cfg.provider}: restored text links non-colliding historical sibling`);
		assert.equal(mediaRestored.restoredMedia.length, 1);
		assert.deepEqual(await laptop.store.read(mediaRestored.restoredMedia[0].path), oldDiagram, `${cfg.provider}: historical media bytes verified`);

		const removedList = await laptopSession.removedNotes();
		const oldRemoved = removedList.find(r => r.file === 'Old Idea.md');
		assert.ok(oldRemoved, `${cfg.provider}: Laptop sees Old Idea.md in removedNotes()`);
		assert.equal(oldRemoved.title, 'Old Idea');
		assert.equal(oldRemoved.device, 'Android phone');

		const restored = await laptopSession.restoreRemovedNote(oldRemoved);
		assert.equal(restored.file, 'Old Idea.md');
		assert.equal(laptop.text('Old Idea.md'), '# Old Idea\n\nBring me back across devices\n');

		clockMs += 60_000;
		await settleSync(laptopSession);
		await settleSync(phoneSession);
		assert.equal(phone.text('Old Idea.md'), '# Old Idea\n\nBring me back across devices\n');

		if (cfg.provider === 'cloudflare') {
			const putExt = await laptopStore.put('ExternalGone.md', te.encode('# External Gone\n\nSaved by Worker\n'), {ifAbsent: true});
			await laptopStore.remove('ExternalGone.md', {ifRev: putExt.rev});
			await laptop.folder.create('# Different Occupant\n\nKeep me safe\n', 'ExternalGone.md');

			const cfRemoved = await laptopSession.removedNotes();
			const extRow = cfRemoved.find(r => r.file === 'ExternalGone.md');
			assert.ok(extRow, 'Cloudflare removedNotes merges server-retained root .rapier/removed/ note');
			const extRestored = await laptopSession.restoreRemovedNote(extRow);
			assert.equal(extRestored.file, 'ExternalGone (restored).md', 'never overwrites different live occupant');
			assert.equal(laptop.text('ExternalGone.md'), '# Different Occupant\n\nKeep me safe\n');
			assert.equal(laptop.text('ExternalGone (restored).md'), '# External Gone\n\nSaved by Worker\n');

			const plainBefore = structuredClone((await readSyncState(laptop.folder)).plain);
			const bgHist = laptopSession.syncHistory({deviceLabel: 'Mac'});
			const fgSync = await laptopSession.syncNow();
			await bgHist.catch(() => {});
			assert.ok(fgSync && Array.isArray(fgSync.attention), 'foreground syncNow succeeds cleanly while lazy syncHistory was in flight');
			assert.equal((await readSyncState(laptop.folder)).plain.connectionId, plainBefore.connectionId);
		}
	}
});
