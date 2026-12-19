// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {owned, edit, contentHash} from './witnesses/_notes-rig.mjs';
import {otherWorld, REGISTRATIONS, S3_FIXTURE, WEBDAV_FIXTURE} from './witnesses/_other-storage-fakes.mjs';
import {gitServer} from './witnesses/_sync-plain-github-server.mjs';
import {beginProviderSignIn, providerOAuth} from '../notes/sync-providers.mjs';
import {authorizeUrl} from '../notes/drive-oauth.mjs';
import {createDropboxPlainStore} from '../notes/plain-dropbox.mjs';
import {createOneDrivePlainStore} from '../notes/plain-onedrive.mjs';
import {createDrivePlainStore} from '../notes/plain-drive.mjs';
import {createWebDAVPlainStore} from '../notes/plain-webdav.mjs';
import {createS3PlainStore} from '../notes/plain-s3.mjs';
import {createGitHubPlainStore} from '../notes/plain-github.mjs';
import {createWorkspacePlainStore} from '../notes/plain-workspace.mjs';
import {createCompanionPlainStore, companionGitHubPlace} from '../notes/plain-companion.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {createPlainCompanionSession} from '../notes/sync-plain-companion.mjs';

const te = new TextEncoder(), td = new TextDecoder();
const PNG = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64'));

function memoryDisk() {
	const map = new Map();
	return {
		async get(key) { return map.get(key)?.slice() ?? null; },
		async put(key, value) { map.set(key, value.slice()); },
		async delete(key) { map.delete(key); },
		async keys() { return [...map.keys()]; },
	};
}

async function openDropbox() {
	const world = otherWorld(), reg = REGISTRATIONS.dropbox, disk = memoryDisk();
	const began = await beginProviderSignIn('dropbox', {clientId: reg.clientId, redirectUri: reg.redirectUri});
	const back = new URL(world.consent(began.url));
	const token = await providerOAuth('dropbox', {fetch: world.fetch, ...reg}).exchange({code: back.searchParams.get('code'), verifier: began.verifier});
	const store = createDropboxPlainStore({fetch: world.fetch, token, folder: '/Notes', disk});
	const binding = await store.destinationIdentity({create: true});
	let seq = 0;
	const rows = world.stores.dropbox;
	return {
		world, store, binding,
		reopen: () => createDropboxPlainStore({fetch: world.fetch, token, folder: '/Notes', disk, place: binding.storePlace}),
		putRaw(relPath, content) {
			const parts = ('/Notes/' + relPath).split('/').filter(Boolean);
			for (let i = 1; i < parts.length; i++) {
				const dir = '/' + parts.slice(0, i).join('/').toLowerCase();
				if (!rows.has(dir)) rows.set(dir, {id: 'id:dir' + (++seq), name: parts[i - 1], path: dir, folder: true});
			}
			const path = '/' + parts.join('/').toLowerCase();
			const bytes = content instanceof Uint8Array ? content : te.encode(content);
			rows.set(path, {id: rows.get(path)?.id || ('id:ext' + (++seq)), name: parts.at(-1), path, bytes, rev: 'b' + (++seq).toString(16).padStart(8, '0')});
		},
		readRaw(relPath) {
			const row = rows.get(('/notes/' + relPath).toLowerCase());
			return row?.bytes ? td.decode(row.bytes) : null;
		},
	};
}

test('a person opens a local folder where Windows wrote desktop.ini and macOS wrote ._Meeting.md and syncs to Dropbox without turning system files into notes or uploading them in .rapier-cards.json', async t => {
	const local = owned('sys-local-dropbox');
	t.after(() => local.folder.close());
	await local.folder.create('# Meeting\n\nAgenda items.\n', 'Meeting.md');

	const desktopIni = te.encode('[.ShellClassInfo]\r\nIconResource=C:\\Windows\\System32\\SHELL32.dll,4\r\n');
	const appleDouble = Uint8Array.of(0x00, 0x05, 0x16, 0x07, 0x00, 0x02, 0x00, 0x00);
	const thumbsDb = Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1);
	await local.folder.store.write('desktop.ini', desktopIni);
	await local.folder.store.write('._Meeting.md', appleDouble);
	await local.folder.store.write('attachments/.DS_Store', Uint8Array.of(0, 0, 0, 1));
	await local.folder.store.write('attachments/Thumbs.db', thumbsDb);
	await local.folder.store.write('audio/Desktop.INI', desktopIni);

	const snap = await local.folder.read();
	assert.deepEqual(Object.keys(snap.index.notes), ['Meeting.md'], 'system files must not appear as notes in the local index');

	const dbx = await openDropbox();
	const session = createPlainSession({folder: local.folder, store: dbx.store, provider: 'dropbox', place: '/Notes', device: 'laptop', binding: dbx.binding});
	await session.connect();
	const synced = await session.syncNow();
	assert.equal(synced.state, 'synced');

	const cards = JSON.parse(dbx.readRaw('.rapier-cards.json'));
	assert.deepEqual(Object.keys(cards.notes), ['Meeting.md'], '.rapier-cards.json must not upload desktop.ini or ._Meeting.md');
	assert.equal(dbx.readRaw('desktop.ini'), null);
	assert.equal(dbx.readRaw('._Meeting.md'), null);
	assert.deepEqual(local.data.get('desktop.ini'), desktopIni, 'Windows desktop.ini stays untouched on disk');
	assert.deepEqual(local.data.get('._Meeting.md'), appleDouble, 'macOS AppleDouble file stays untouched on disk');

	const blobs = await local.folder.store.list('history/blobs');
	assert.equal(blobs.length, 2, 'only Meeting.md and .rapier-cards.json are banked in history/blobs, not OS junk');
});

test('a person syncs on Android over WebDAV and GitHub after Finder and Explorer left .DS_Store, ._Draft.md, Thumbs.db, desktop.ini and a refused file in the folder', async t => {
	const phoneA = owned('companion-webdav-junk');
	t.after(() => phoneA.folder.close());
	const destination = '2'.repeat(32), marker = 'a'.repeat(32);
	const remoteFiles = new Map([
		['Keep.md', {rev: '"r1"', bytes: te.encode('# Keep\n\nPhone words.\n')}],
		['.DS_Store', {rev: '"r2"', bytes: Uint8Array.of(0, 1, 2)}],
		['._Draft.md', {rev: '"r3"', bytes: Uint8Array.of(0, 5, 22, 7)}],
		['Thumbs.db', {rev: '"r4"', bytes: Uint8Array.of(208, 207)}],
		['desktop.ini', {rev: '"r5"', bytes: te.encode('[.ShellClassInfo]\r\n')}],
		['CON.md', {rev: '"r6"', bytes: te.encode('# Windows reserved\n')}],
	]);
	const transfers = new Map();
	let tx = 0;
	const callWebdav = async (method, args = {}) => {
		if (method === 'plain.status') return {offered: true, outbox: false, destinations: [{id: destination, service: 'webdav', marker}]};
		if (method === 'pause') return {};
		if (method === 'resume') return {verifiedObjects: 0, keptObjects: 0};
		if (method === 'plain.list') {
			if (args.area !== 'notes') return {files: []};
			return {files: [...remoteFiles].map(([name, row]) => ({name, rev: row.rev, size: row.bytes.length}))};
		}
		if (method === 'plain.get.begin') {
			const row = remoteFiles.get(args.name);
			if (!row) return {missing: true};
			const transfer = String(++tx).padStart(32, '0');
			transfers.set(transfer, {bytes: row.bytes});
			return {transfer, size: row.bytes.length, rev: row.rev, sha256: await contentHash(td.decode(row.bytes))};
		}
		if (method === 'plain.get.chunk') {
			const bytes = transfers.get(args.transfer).bytes;
			return {offset: args.offset, bytes: bytes.slice(args.offset, args.offset + args.size)};
		}
		if (method === 'plain.get.end') { transfers.delete(args.transfer); return {}; }
		if (method === 'plain.put.begin') {
			const transfer = String(++tx).padStart(32, '0');
			transfers.set(transfer, {name: args.name, sha256: args.sha256, size: args.size, parts: [], received: 0});
			return {transfer};
		}
		if (method === 'plain.put.chunk') {
			const cur = transfers.get(args.transfer);
			cur.parts.push(args.bytes.slice()); cur.received += args.bytes.length;
			return {offset: cur.received};
		}
		if (method === 'plain.put.end') {
			const cur = transfers.get(args.transfer);
			transfers.delete(args.transfer);
			const rev = '"rc' + (++tx) + '"';
			remoteFiles.set(cur.name, {rev, bytes: new Uint8Array(Buffer.concat(cur.parts))});
			return {rev, sha256: cur.sha256, size: cur.size};
		}
		throw new Error('Unexpected companion call: ' + method);
	};
	const compSession = createPlainCompanionSession({folder: phoneA.folder, call: callWebdav});
	await compSession.connect(destination);
	const resWebdav = await compSession.syncNow();
	assert.deepEqual(Object.keys((await phoneA.folder.read()).index.notes), ['Keep.md']);
	assert.equal(phoneA.text('Keep.md'), '# Keep\n\nPhone words.\n');
	assert.deepEqual(resWebdav.held, [{name: 'CON.md', why: 'authority'}]);

	const ghPlace = JSON.stringify(['companion', destination, marker, ['github', '42', 'main', 'notes', marker], 'notes']);
	const head = 'a'.repeat(40);
	const ghStore = createCompanionPlainStore({
		destination,
		marker,
		outbox: true,
		place: ghPlace,
		call: async (op) => {
			if (op === 'resume') return {verifiedObjects: 0, keptObjects: 0};
			if (op === 'plain.github.census') return {
				place: ghPlace,
				expectedHead: head,
				areas: {
					notes: [
						{name: 'Keep.md', rev: 'b'.repeat(40), size: 7},
						{name: '.DS_Store', rev: 'c'.repeat(40), size: 4},
						{name: '._Keep.md', rev: 'd'.repeat(40), size: 4},
						{name: 'Thumbs.db', rev: 'e'.repeat(40), size: 4},
						{name: 'desktop.ini', rev: 'f'.repeat(40), size: 4},
						{name: '.hidden', rev: '1'.repeat(40)},
					],
					attachments: [{name: '.DS_Store', rev: '2'.repeat(40), size: 4}],
					audio: [{name: 'Desktop.INI', rev: '3'.repeat(40), size: 4}],
				},
			};
			throw new Error('Unexpected GitHub companion call: ' + op);
		},
	});
	await ghStore.beginPoll();
	try {
		assert.deepEqual((await ghStore.list()).map(row => row.name), ['Keep.md', '.hidden']);
		assert.deepEqual(await ghStore.area('attachments').list(), []);
		assert.deepEqual(await ghStore.area('audio').list(), []);
	} finally { ghStore.endPoll(); }
});

test('a person syncs a Cloudflare Workspace folder that also holds .DS_Store, .obsidian/workspace.json and CON.md beside their notes', async t => {
	const local = owned('workspace-coexist');
	t.after(() => local.folder.close());
	const origin = 'https://rapier-ws.example.workers.dev';
	const objects = new Map([
		['notes/Note.md', {bytes: te.encode('# Workspace Note\n'), etag: 'e1'}],
		['notes/.DS_Store', {bytes: Uint8Array.of(1, 2), etag: 'e2'}],
		['notes/._Note.md', {bytes: Uint8Array.of(3, 4), etag: 'e3'}],
		['notes/attachments/Thumbs.db', {bytes: Uint8Array.of(5, 6), etag: 'e4'}],
		['notes/.obsidian/workspace.json', {bytes: te.encode('{"main":{}}'), etag: 'e5'}],
		['notes/CON.md', {bytes: te.encode('# Reserved\n'), etag: 'e6'}],
	]);
	let rev = 10;
	const store = createWorkspacePlainStore({
		endpoint: origin,
		token: 'token-ok',
		fetch: async (url, init = {}) => {
			const u = new URL(url), method = init.method || 'GET';
			if (u.searchParams.has('prefix')) {
				const prefix = u.searchParams.get('prefix');
				const files = [...objects].filter(([path]) => path.startsWith(prefix))
					.map(([path, v]) => ({path, etag: v.etag, bytes: v.bytes.length}));
				return Response.json({files, complete: true});
			}
			const path = u.searchParams.get('path'), held = objects.get(path);
			if (method === 'PUT') {
				const etag = 'e' + (++rev);
				objects.set(path, {bytes: new Uint8Array(init.body), etag});
				return new Response(null, {status: 200, headers: {ETag: '"' + etag + '"'}});
			}
			if (!held) return new Response(null, {status: 404});
			return new Response(held.bytes.slice(), {status: 200, headers: {ETag: '"' + held.etag + '"'}});
		},
	});
	const session = createPlainSession({folder: local.folder, store, provider: 'workspace', place: 'notes', device: 'web'});
	await session.connect();
	const res = await session.syncNow();
	assert.deepEqual(Object.keys((await local.folder.read()).index.notes), ['Note.md']);
	assert.equal(local.text('Note.md'), '# Workspace Note\n');
	assert.deepEqual(res.held, [{name: 'CON.md', why: 'authority'}]);
	assert.equal(objects.has('notes/.obsidian/workspace.json'), true, 'Obsidian workspace.json stays untouched');
});

test('a person saves two empty plain text files in iA Writer and a plain text conflict copy beside todo.txt and Rapier imports all of them without false conflict holds', async t => {
	const local = owned('iawriter-plain-txt');
	t.after(() => local.folder.close());
	const world = otherWorld();
	const disk = memoryDisk();
	const store = createWebDAVPlainStore({
		fetch: world.fetch,
		endpoint: WEBDAV_FIXTURE.endpoint + 'Notes/',
		username: WEBDAV_FIXTURE.username,
		password: WEBDAV_FIXTURE.password,
		authorizeEndpoint: async () => true,
		disk,
	});
	const binding = await store.destinationIdentity({create: true});
	let n = 0;
	const putDav = (name, text) => world.stores.webdav.set('/dav/Notes/' + encodeURIComponent(name), {
		bytes: te.encode(text),
		etag: '"dav-' + (++n) + '"',
	});
	putDav('Untitled.txt', '');
	putDav('Untitled 2.txt', '');
	putDav('todo.txt', 'buy milk\ncall mom\n');
	putDav('todo.sync-conflict-20261203-091500-ABCD123.txt', 'buy milk\ncall mom\n');
	putDav("todo (Jane's conflicted copy 2026-12-03).txt", 'buy milk\ncall mom\n');
	putDav('todo-DESKTOP-7K2A.txt', 'buy milk\ncall mom\n');

	const session = createPlainSession({folder: local.folder, store, provider: 'webdav', place: 'Notes', device: 'mac', binding});
	await session.connect();
	let res = await session.syncNow();
	if (res.state === 'waiting') res = await session.syncNow();
	assert.equal(res.state, 'synced');
	assert.deepEqual(res.held, []);
	const notes = Object.keys((await local.folder.read()).index.notes).sort();
	assert.deepEqual(notes, [
		'Untitled 2.txt',
		'Untitled.txt',
		"todo (Jane's conflicted copy 2026-12-03).txt",
		'todo-DESKTOP-7K2A.txt',
		'todo.sync-conflict-20261203-091500-ABCD123.txt',
		'todo.txt',
	]);
});

test('a person syncs a folder where Syncthing, Dropbox or OneDrive wrote an identical-byte conflict copy or where the person duplicated a note in iA Writer and Rapier imports them and says synced', async t => {
	const local = owned('twins-and-conflict-copies');
	t.after(() => local.folder.close());
	const dbx = await openDropbox();
	dbx.putRaw('Plan.md', '# Plan\n\nShip 1.3.0.\n');

	const session = createPlainSession({folder: local.folder, store: dbx.store, provider: 'dropbox', place: '/Notes', device: 'phone', binding: dbx.binding});
	await session.connect();
	await session.syncNow();
	assert.equal((await session.syncNow()).state, 'synced');

	dbx.putRaw('Plan.sync-conflict-20261203-110000-ABCDEFG.md', '# Plan\n\nShip 1.3.0.\n');
	dbx.putRaw("Plan (Jane (Team)'s conflicted copy 2026-12-03).md", '# Plan\n\nShip 1.3.0.\n');
	dbx.putRaw('Plan-DESKTOP-9AB12CD.md', '# Plan\n\nShip 1.3.0.\n');
	dbx.putRaw('Plan Copy.md', '# Plan\n\nShip 1.3.0.\n');

	await session.syncNow();
	const afterFirst = Object.keys((await local.folder.read()).index.notes).sort();
	assert.ok(afterFirst.includes('Plan.sync-conflict-20261203-110000-ABCDEFG.md'), 'Syncthing conflict copy imports on first pass');
	assert.ok(afterFirst.includes("Plan (Jane (Team)'s conflicted copy 2026-12-03).md"), 'Dropbox team conflicted copy imports on first pass');
	assert.ok(afterFirst.includes('Plan-DESKTOP-9AB12CD.md'), 'OneDrive -DESKTOP- copy imports on first pass');

	let status = await session.syncNow();
	if (status.state === 'waiting') status = await session.syncNow();
	assert.equal(status.state, 'synced');
	assert.deepEqual(status.held, []);
	assert.deepEqual(Object.keys((await local.folder.read()).index.notes).sort(), [
		"Plan (Jane (Team)'s conflicted copy 2026-12-03).md",
		'Plan Copy.md',
		'Plan-DESKTOP-9AB12CD.md',
		'Plan.md',
		'Plan.sync-conflict-20261203-110000-ABCDEFG.md',
	]);
});

test('a person points Rapier at an Obsidian vault on Google Drive and GitHub while workspace.json changes every minute and deletes or renames notes in Obsidian', async t => {
	{
		const world = otherWorld();
		const back = new URLSearchParams(new URL(world.consent(authorizeUrl({...REGISTRATIONS.drive, state: 'a'.repeat(32)}))).hash.slice(1));
		const token = {provider: 'drive', tokenType: 'Bearer', accessToken: back.get('access_token')};
		const disk = memoryDisk(), opMap = new Map();
		const operations = {async get(k) { return structuredClone(opMap.get(k) ?? null); }, async put(k, v) { opMap.set(k, structuredClone(v)); }};
		const store = createDrivePlainStore({fetch: world.fetch, token, folder: 'Notes', disk, operations, wait: async () => {}});
		const binding = await store.destinationIdentity({create: true});
		const rows = world.stores.drive;

		rows.set('obs-dir', {id: 'obs-dir', name: '.obsidian', parents: [binding.id], folder: true});
		rows.set('obs-ws', {id: 'obs-ws', name: 'workspace.json', parents: ['obs-dir'], bytes: te.encode('{"ts":1}\n'), rev: 'ws1'});
		rows.set('trash-dir', {id: 'trash-dir', name: '.trash', parents: [binding.id], folder: true});
		rows.set('trash-old', {id: 'trash-old', name: 'Discarded.md', parents: ['trash-dir'], bytes: te.encode('# Discarded\n'), rev: 'tr1'});
		rows.set('n-welcome', {id: 'n-welcome', name: 'Welcome.md', parents: [binding.id], bytes: te.encode('# Welcome\n\nVault intro.\n'), rev: 'nw1'});
		rows.set('n-idea', {id: 'n-idea', name: 'Idea.md', parents: [binding.id], bytes: te.encode('# Idea\n\nKeep identity.\n'), rev: 'ni1'});

		const local = owned('obsidian-drive');
		t.after(() => local.folder.close());
		const session = createPlainSession({folder: local.folder, store, provider: 'drive', place: 'Notes', device: 'phone', binding});
		await session.connect();
		await session.syncNow();
		assert.equal((await session.syncNow()).state, 'synced');
		const ideaId = (await local.folder.read()).index.notes['Idea.md'].id;

		rows.get('obs-ws').bytes = te.encode('{"ts":2}\n');
		rows.get('obs-ws').rev = 'ws2';
		rows.get('n-welcome').parents = ['trash-dir'];
		rows.get('n-idea').name = 'Roadmap.md';

		let after = await session.syncNow();
		if (after.state === 'waiting') after = await session.syncNow();
		assert.equal(after.state, 'synced');
		assert.deepEqual(after.held, []);
		const snap = (await local.folder.read()).index.notes;
		assert.equal(snap['Welcome.md']?.trashed, true, 'note moved to .trash in Obsidian moves to Rapier Trash');
		assert.equal(snap['Discarded.md'], undefined, 'files inside .trash are never imported as notes');
		assert.equal(snap['Roadmap.md']?.id, ideaId, 'renamed note keeps its Rapier note identity');
		assert.equal(snap['Idea.md'], undefined);
		assert.equal(td.decode(rows.get('obs-ws').bytes), '{"ts":2}\n', 'Obsidian workspace.json stays untouched');
	}

	{
		const gh = await gitServer();
		t.after(() => gh.close());
		await gh.change('README.md', te.encode('# Root Repo\n'));
		await gh.change('LICENSE', te.encode('MIT License\n'));
		await gh.change('notes/README.md', te.encode('# Vault Readme\n'));
		await gh.change('notes/LICENSE', te.encode('CC-BY-4.0\n'));
		await gh.change('notes/Daily.md', te.encode('# Daily\n\nMorning entry.\n'));
		await gh.change('notes/.obsidian/workspace.json', te.encode('{"minute":1}\n'));
		await gh.change('notes/.obsidian/snippets/theme.css', te.encode('../../shared.css'), {mode: '120000'});
		await gh.change('notes/.trash/Old.md', te.encode('# Old\n'));
		await gh.change('notes/.github/workflows/publish.yml', te.encode('name: Publish\n'));

		const disk = memoryDisk();
		const store = createGitHubPlainStore({
			fetch: gh.fetch,
			token: {provider: 'github', tokenType: 'Bearer', accessToken: 'ghu_obs'},
			repository: 'owner/notes',
			branch: 'main',
			folder: 'notes',
			disk,
			wait: async () => {},
		});
		await store.destinationIdentity({create: true});
		await store.connect();

		const local = owned('obsidian-github');
		t.after(() => local.folder.close());
		const session = createPlainSession({folder: local.folder, store, provider: 'github', place: 'owner/notes/notes', device: 'laptop', binding: store.binding});
		await session.connect();
		let res = await session.syncNow();
		if (res.state === 'waiting') res = await session.syncNow();
		assert.equal(res.state, 'synced');
		assert.deepEqual(Object.keys((await local.folder.read()).index.notes).sort(), ['Daily.md', 'README.md']);

		await gh.change('notes/.obsidian/workspace.json', te.encode('{"minute":2}\n'));
		await gh.change('notes/Daily.md', null);
		await local.folder.create('# From Rapier\n', 'FromRapier.md');

		res = await session.syncNow();
		if (res.state === 'waiting') res = await session.syncNow();
		assert.equal(res.state, 'synced');
		const snap = (await local.folder.read()).index.notes;
		assert.equal(snap['Daily.md']?.trashed, true);
		assert.equal(snap['FromRapier.md']?.trashed, false);
		assert.equal(td.decode(gh.read('notes/LICENSE')), 'CC-BY-4.0\n', 'LICENSE inside synced folder is never changed or deleted');
		assert.equal(td.decode(gh.read('LICENSE')), 'MIT License\n', 'repo root LICENSE is never changed or deleted');
		assert.equal(td.decode(gh.read('notes/.obsidian/workspace.json')), '{"minute":2}\n');
		assert.equal(td.decode(gh.read('notes/.github/workflows/publish.yml')), 'name: Publish\n');
	}
});

test('a person syncs a folder shared with Syncthing, Dropbox and OneDrive containing .stfolder, .syncthing temp files, .git and .rapier-cards conflict copies', async t => {
	const local = owned('syncthing-coexist');
	t.after(() => local.folder.close());
	const dbx = await openDropbox();
	dbx.putRaw('Journal.md', '# Journal\n\nEntry one.\n');
	dbx.putRaw('Keep.md', '# Keep\n\nStay live.\n');
	dbx.putRaw('.stfolder', '');
	dbx.putRaw('.stignore', '*.bak\n');
	dbx.putRaw('.git', 'gitdir: ../.git/modules/notes\n');
	dbx.putRaw('.syncthing.Journal.md.tmp', 'in-flight bytes');
	dbx.putRaw(".rapier-cards (Jane's conflicted copy 2026-12-03).json", '{"version":1,"notes":{},"sections":{"at":1,"list":[]}}');
	dbx.putRaw('.rapier-cards.sync-conflict-20261203-120000-ABCDEFG.json', '{"version":1,"notes":{},"sections":{"at":1,"list":[]}}');
	dbx.putRaw('.rapier-cards-DESKTOP-7788.json', '{"version":1,"notes":{},"sections":{"at":1,"list":[]}}');

	const session = createPlainSession({folder: local.folder, store: dbx.store, provider: 'dropbox', place: '/Notes', device: 'desktop', binding: dbx.binding});
	await session.connect();
	let res = await session.syncNow();
	if (res.state === 'waiting') res = await session.syncNow();
	assert.equal(res.state, 'synced');
	assert.deepEqual(res.held, []);
	assert.deepEqual(Object.keys((await local.folder.read()).index.notes).sort(), ['Journal.md', 'Keep.md']);

	dbx.world.stores.dropbox.delete('/notes/journal.md');
	res = await session.syncNow();
	if (res.state === 'waiting') res = await session.syncNow();
	assert.equal(res.state, 'synced');
	assert.equal((await local.folder.read()).index.notes['Journal.md']?.trashed, true);
	assert.equal(dbx.readRaw('.stfolder'), '');
	assert.equal(dbx.readRaw('.git'), 'gitdir: ../.git/modules/notes\n');
	assert.ok(dbx.readRaw(".rapier-cards (Jane's conflicted copy 2026-12-03).json"));
});
