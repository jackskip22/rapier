// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {otherWorld, REGISTRATIONS, S3_FIXTURE, WEBDAV_FIXTURE} from './witnesses/_other-storage-fakes.mjs';
import {beginProviderSignIn, providerOAuth} from '../notes/sync-providers.mjs';
import {createDropboxPlainStore} from '../notes/plain-dropbox.mjs';
import {createOneDrivePlainStore} from '../notes/plain-onedrive.mjs';
import {createDrivePlainStore} from '../notes/plain-drive.mjs';
import {createWebDAVPlainStore} from '../notes/plain-webdav.mjs';
import {createS3PlainStore} from '../notes/plain-s3.mjs';

const replicaUrl = process.env.RAPIER_SYNC_REPLICA
	? pathToFileURL(resolve(process.env.RAPIER_SYNC_REPLICA))
	: new URL('../notes/sync-replica.mjs', import.meta.url);
const {replica} = await import(replicaUrl);

const te = new TextEncoder();
const td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const b = text => te.encode(text);
const t = bytes => td.decode(bytes);
const clone = value => value === undefined ? undefined : structuredClone(value);

function memoryDisk() {
	const state = new Map();
	return {
		async get(key) { return clone(state.get(key)); },
		async put(key, value) { state.set(key, clone(value)); },
		async delete(key) { return state.delete(key); },
		async keys(prefix = '') { return [...state.keys()].filter(key => String(key).startsWith(prefix)); },
	};
}

function wrapPlace(raw, place) {
	return {
		...raw,
		place,
		area: typeof raw.area === 'function' ? name => wrapPlace(raw.area(name), place + '/' + name) : undefined,
	};
}

async function makeDropbox() {
	const world = otherWorld(), reg = REGISTRATIONS.dropbox;
	const began = await beginProviderSignIn('dropbox', reg);
	const back = new URL(world.consent(began.url));
	const token = await providerOAuth('dropbox', {fetch: world.fetch, ...reg}).exchange({code: back.searchParams.get('code'), verifier: began.verifier});
	const raw = createDropboxPlainStore({fetch: world.fetch, token, folder: '/Notes'});
	await raw.destinationIdentity({create: true});
	const rows = world.stores.dropbox;
	let seq = 0;
	const nextRev = () => '025' + (++seq).toString(16).padStart(12, '0');
	const ensureFolders = relPath => {
		const parts = relPath.split('/');
		parts.pop();
		let cur = '/notes';
		for (const part of parts) {
			const lower = cur + '/' + part.toLowerCase();
			if (!rows.has(lower)) rows.set(lower, {id: 'id:extf' + (++seq), name: part, path: lower, folder: true});
			cur = lower;
		}
	};
	const app = {
		writeBytes(relPath, bytes) {
			ensureFolders(relPath);
			const lower = '/notes/' + relPath.toLowerCase();
			const leaf = relPath.split('/').pop();
			rows.set(lower, {...(rows.get(lower) || {id: 'id:ext' + (++seq)}), name: leaf, path: lower, bytes: bytes.slice(), rev: nextRev()});
		},
		writeText(relPath, text) { this.writeBytes(relPath, b(text)); },
		readBytes(relPath) { const row = rows.get('/notes/' + relPath.toLowerCase()); return row?.bytes ? row.bytes.slice() : null; },
		readText(relPath) { const bytes = this.readBytes(relPath); return bytes ? t(bytes) : null; },
		rename(from, to) {
			const oldKey = '/notes/' + from.toLowerCase(), row = rows.get(oldKey);
			assert.ok(row, 'dropbox rename source exists: ' + from);
			rows.delete(oldKey);
			ensureFolders(to);
			const newKey = '/notes/' + to.toLowerCase();
			rows.set(newKey, {...row, name: to.split('/').pop(), path: newKey, rev: nextRev()});
		},
		remove(relPath) { rows.delete('/notes/' + relPath.toLowerCase()); },
		rawPaths() {
			return [...rows.values()].filter(row => row.bytes && row.path.startsWith('/notes/'))
				.map(row => {
					const sub = row.path.slice('/notes/'.length).split('/');
					sub[sub.length - 1] = row.name;
					return sub.join('/');
				}).sort();
		},
	};
	return {label: 'dropbox', store: wrapPlace(raw, 'dropbox:acct:/Notes'), app, world};
}

async function makeOneDrive({caseInsensitiveLookup = false} = {}) {
	const world = otherWorld(), reg = REGISTRATIONS.onedrive;
	const rows = world.stores.onedrive;
	const fetchFn = async (input, init = {}) => {
		if (caseInsensitiveLookup) {
			const url = new URL(input);
			const m = /^(\/v1\.0\/me\/drive\/items\/([^/:]+):\/)([^:/]+)(:\/content)?$/.exec(url.pathname);
			if (m) {
				const parent = decodeURIComponent(m[2]), wanted = decodeURIComponent(m[3]);
				const actual = [...rows.values()].find(row => row.parent === parent && row.name.toLowerCase() === wanted.toLowerCase());
				if (actual && actual.name !== wanted) {
					url.pathname = m[1] + encodeURIComponent(actual.name) + (m[4] || '');
					return world.fetch(url.href, init);
				}
			}
		}
		return world.fetch(input, init);
	};
	const began = await beginProviderSignIn('onedrive', reg);
	const back = new URL(world.consent(began.url));
	const token = await providerOAuth('onedrive', {fetch: fetchFn, ...reg}).exchange({code: back.searchParams.get('code'), verifier: began.verifier});
	const raw = createOneDrivePlainStore({fetch: fetchFn, token, folder: 'Notes'});
	await raw.destinationIdentity({create: true});
	let seq = 0;
	const rootFolder = () => [...rows.values()].find(row => row.folder && row.name === 'Notes' && row.parent === 'app-root-fixture');
	const ensureFolder = parts => {
		let parent = rootFolder().id;
		for (const part of parts) {
			let found = [...rows.values()].find(row => row.folder && row.parent === parent && row.name.toLowerCase() === part.toLowerCase());
			if (!found) {
				found = {id: 'od-extf-' + (++seq), name: part, folder: true, parent};
				rows.set(found.id, found);
			}
			parent = found.id;
		}
		return parent;
	};
	const locate = relPath => {
		const parts = relPath.split('/'), leaf = parts.pop();
		let parent = rootFolder()?.id;
		for (const part of parts) {
			const next = [...rows.values()].find(row => row.folder && row.parent === parent && row.name.toLowerCase() === part.toLowerCase());
			if (!next) return null;
			parent = next.id;
		}
		return [...rows.values()].find(row => !row.folder && row.parent === parent && row.name.toLowerCase() === leaf.toLowerCase()) || null;
	};
	const app = {
		writeBytes(relPath, bytes) {
			const existing = locate(relPath);
			const leaf = relPath.split('/').pop();
			if (existing) { existing.name = leaf; existing.bytes = bytes.slice(); existing.tag = 'ext-' + (++seq); }
			else {
				const parts = relPath.split('/'); parts.pop();
				const parent = ensureFolder(parts), id = 'od-ext-' + (++seq);
				rows.set(id, {id, name: leaf, parent, bytes: bytes.slice(), tag: 'ext-' + seq});
			}
		},
		writeText(relPath, text) { this.writeBytes(relPath, b(text)); },
		readBytes(relPath) { const row = locate(relPath); return row?.bytes ? row.bytes.slice() : null; },
		readText(relPath) { const bytes = this.readBytes(relPath); return bytes ? t(bytes) : null; },
		rename(from, to) {
			const row = locate(from);
			assert.ok(row, 'onedrive rename source exists: ' + from);
			const parts = to.split('/'), leaf = parts.pop();
			row.parent = ensureFolder(parts);
			row.name = leaf;
			row.tag = 'ext-' + (++seq);
		},
		remove(relPath) { const row = locate(relPath); if (row) rows.delete(row.id); },
		rawPaths() {
			const root = rootFolder()?.id, out = [];
			const walk = (parentId, prefix) => {
				for (const row of rows.values()) {
					if (row.parent !== parentId) continue;
					if (row.folder) walk(row.id, prefix + row.name + '/');
					else if (row.bytes) out.push(prefix + row.name);
				}
			};
			if (root) walk(root, '');
			return out.sort();
		},
	};
	return {label: 'onedrive', store: wrapPlace(raw, 'onedrive:acct:Notes'), app, world};
}

async function makeDrive() {
	const world = otherWorld(), reg = REGISTRATIONS.drive;
	const began = await beginProviderSignIn('drive', reg);
	const back = new URLSearchParams(new URL(world.consent(began.url)).hash.slice(1));
	const token = {provider: 'drive', tokenType: 'Bearer', accessToken: back.get('access_token')};
	const raw = createDrivePlainStore({fetch: world.fetch, token, folder: 'Rapier Notes', operations: memoryDisk()});
	await raw.destinationIdentity({create: true});
	const rows = world.stores.drive;
	let seq = 0;
	const rootFolder = () => [...rows.values()].find(row => row.folder && !row.trashed && row.name === 'Rapier Notes' && row.appProperties?.rapierPlain === '1');
	const ensureFolder = parts => {
		let parent = rootFolder().id;
		for (const part of parts) {
			let found = [...rows.values()].find(row => row.folder && !row.trashed && row.parents?.includes(parent) && row.name === part);
			if (!found) {
				const appProperties = ['attachments', 'audio'].includes(part) ? {rapierPlain: '1'} : undefined;
				found = {id: 'drv-extf-' + (++seq), name: part, folder: true, parents: [parent], ...(appProperties ? {appProperties} : {})};
				rows.set(found.id, found);
			}
			parent = found.id;
		}
		return parent;
	};
	const locate = relPath => {
		const parts = relPath.split('/'), leaf = parts.pop();
		let parent = rootFolder()?.id;
		for (const part of parts) {
			const next = [...rows.values()].find(row => row.folder && !row.trashed && row.parents?.includes(parent) && row.name === part);
			if (!next) return null;
			parent = next.id;
		}
		return [...rows.values()].find(row => !row.folder && !row.trashed && row.parents?.includes(parent) && row.name === leaf) || null;
	};
	const app = {
		writeBytes(relPath, bytes, {foreign = false} = {}) {
			const existing = locate(relPath), leaf = relPath.split('/').pop();
			if (existing) { existing.bytes = bytes.slice(); existing.rev = 'hext' + (++seq); }
			else {
				const parts = relPath.split('/'); parts.pop();
				const parent = ensureFolder(parts), id = 'drv-ext-' + (++seq);
				rows.set(id, {id, name: leaf, parents: [parent], bytes: bytes.slice(), mimeType: 'text/markdown', rev: 'hext' + seq, ...(foreign ? {foreign: true} : {})});
			}
		},
		writeText(relPath, text, opts) { this.writeBytes(relPath, b(text), opts); },
		readBytes(relPath) { const row = locate(relPath); return row?.bytes ? row.bytes.slice() : null; },
		readText(relPath) { const bytes = this.readBytes(relPath); return bytes ? t(bytes) : null; },
		rename(from, to) {
			const row = locate(from);
			assert.ok(row, 'drive rename source exists: ' + from);
			const parts = to.split('/'), leaf = parts.pop();
			row.parents = [ensureFolder(parts)];
			row.name = leaf;
		},
		remove(relPath) { const row = locate(relPath); if (row) row.trashed = true; },
		rawPaths() {
			const root = rootFolder()?.id, out = [];
			const walk = (parentId, prefix) => {
				for (const row of rows.values()) {
					if (row.trashed || !row.parents?.includes(parentId)) continue;
					if (row.folder) walk(row.id, prefix + row.name + '/');
					else if (row.bytes && !row.name.startsWith('.rapier-plain-check')) out.push(prefix + row.name);
				}
			};
			if (root) walk(root, '');
			return out.sort();
		},
	};
	return {label: 'drive', store: wrapPlace(raw, 'drive:acct:Rapier Notes'), app, world};
}

async function makeWebDAV() {
	const world = otherWorld(), rows = world.stores.webdav;
	const raw = createWebDAVPlainStore({
		fetch: world.fetch,
		endpoint: WEBDAV_FIXTURE.endpoint + 'Notes/',
		username: WEBDAV_FIXTURE.username,
		password: WEBDAV_FIXTURE.password,
		authorizeEndpoint: async () => true,
	});
	await raw.destinationIdentity({create: true});
	await raw.connect();
	let seq = 0;
	const encodePath = relPath => '/dav/Notes/' + relPath.split('/').map(encodeURIComponent).join('/');
	const app = {
		writeBytes(relPath, bytes) { rows.set(encodePath(relPath), {bytes: bytes.slice(), etag: '"ext-dav-' + (++seq) + '"'}); },
		writeText(relPath, text) { this.writeBytes(relPath, b(text)); },
		readBytes(relPath) { const row = rows.get(encodePath(relPath)); return row?.bytes ? row.bytes.slice() : null; },
		readText(relPath) { const bytes = this.readBytes(relPath); return bytes ? t(bytes) : null; },
		rename(from, to) {
			const oldKey = encodePath(from), row = rows.get(oldKey);
			assert.ok(row, 'webdav rename source exists: ' + from);
			rows.delete(oldKey);
			rows.set(encodePath(to), {bytes: row.bytes.slice(), etag: '"ext-dav-' + (++seq) + '"'});
		},
		remove(relPath) { rows.delete(encodePath(relPath)); },
		rawPaths() {
			return [...rows.keys()].filter(k => k.startsWith('/dav/Notes/'))
				.map(k => k.slice('/dav/Notes/'.length).split('/').map(decodeURIComponent).join('/'))
				.filter(p => !p.split('/').pop().startsWith('.rapier-plain-check'))
				.sort();
		},
	};
	return {label: 'webdav', store: wrapPlace(raw, 'webdav:dav.fixture.example:Notes'), app, world};
}

function makeBucket(label, fixture) {
	return async () => {
		const world = otherWorld({s3: fixture}), rows = world.stores.s3;
		const raw = createS3PlainStore({fetch: world.fetch, ...fixture, addressingStyle: 'path', folder: 'Notes'});
		await raw.destinationIdentity({create: true});
		await raw.connect();
		const app = {
			writeBytes(relPath, bytes) { rows.set('Notes/' + relPath, bytes.slice()); },
			writeText(relPath, text) { this.writeBytes(relPath, b(text)); },
			readBytes(relPath) { const row = rows.get('Notes/' + relPath); return row ? row.slice() : null; },
			readText(relPath) { const bytes = this.readBytes(relPath); return bytes ? t(bytes) : null; },
			rename(from, to) {
				const old = rows.get('Notes/' + from);
				assert.ok(old, label + ' rename source exists: ' + from);
				rows.delete('Notes/' + from);
				rows.set('Notes/' + to, old.slice());
			},
			remove(relPath) { rows.delete('Notes/' + relPath); },
			rawPaths() {
				return [...rows.keys()].filter(k => k.startsWith('Notes/'))
					.map(k => k.slice('Notes/'.length))
					.filter(p => !p.split('/').pop().startsWith('.rapier-plain-check'))
					.sort();
			},
		};
		return {label, store: wrapPlace(raw, label + ':bucket:Notes'), app, world};
	};
}

const PROVIDERS = [
	['dropbox', makeDropbox],
	['onedrive', () => makeOneDrive()],
	['drive', makeDrive],
	['webdav', makeWebDAV],
	['s3', makeBucket('s3', S3_FIXTURE)],
	['r2', makeBucket('r2', {...S3_FIXTURE, endpoint: 'https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com', region: 'auto'})],
];

let clock = Date.UTC(2026, 11, 2, 14, 0, 0);
const now = () => clock++;

function recordWrites(store, writes, prefix = '') {
	return {...store,
		async put(name, ...args) { writes.push(prefix + name); return store.put(name, ...args); },
		async remove(name, ...args) { writes.push(prefix + name); return store.remove(name, ...args); },
		area: typeof store.area === 'function' ? name => recordWrites(store.area(name), writes, prefix + name + '/') : undefined,
	};
}
async function boot(factory, writes = null) {
	const env = await factory();
	const disk = memoryDisk();
	const r = await replica({disk, store: writes ? recordWrites(env.store, writes) : env.store, now});
	return {...env, disk, r};
}

for (const [providerName, factory] of PROVIDERS) {
	test(`${providerName}: external formatting, front matter, wikilinks and renames round-trip when edited alone`, async () => {
		const {r, app} = await boot(factory);
		await r.save('Note.md', b('---\ntitle: Plan\ndate: 2026-12-02\ntags: [sync, notes]\n---\n\n# Plan\n\nFirst line.\n'));
		await r.save('.rapier-cards.json', b(JSON.stringify({
			version: 1,
			notes: {'Note.md': {at: 100, pinned: true, colour: 'blue', category: '', archived: false, order: 'V'}},
			sections: {at: 100, list: []},
		})));
		await r.sync();
		assert.equal(r.status().state, 'synced');

		const crlfBom = '\uFEFF---\r\ntitle: Plan\r\ndate: 2026-12-02\r\ntags: [sync, notes]\r\n---\r\n\r\n# Plan\r\n\r\nFirst line.\r\n';
		app.writeText('Note.md', crlfBom);
		await r.sync();
		assert.equal(r.status().state, 'synced');
		assert.equal(t((await r.files())['Note.md']), crlfBom);

		const reorderedNoEof = '---\ntags: [sync, notes]\ndate: 2026-12-02\ntitle: Plan\n---\n\n# Plan\n\nSee [[Other Note]].';
		app.writeText('Note.md', reorderedNoEof);
		await r.sync();
		assert.equal(r.status().state, 'synced');
		assert.equal(t((await r.files())['Note.md']), reorderedNoEof);

		app.rename('Note.md', 'Renamed.md');
		await r.sync();
		assert.equal(r.status().state, 'synced');
		const local = await r.files();
		assert.equal(local['Note.md'], undefined);
		assert.equal(t(local['Renamed.md']), reorderedNoEof);
		const cards = JSON.parse(t(local['.rapier-cards.json']));
		assert.equal(cards.notes['Note.md'], undefined);
		assert.equal(cards.notes['Renamed.md']?.pinned, true);
		assert.equal(cards.notes['Renamed.md']?.colour, 'blue');
	});

	test(`${providerName}: foreign conflict copies and temporary files sync or stay intact without merging into notes or deleting, and Syncthing's own in-flight staging file stays silent like .DS_Store`, async () => {
		const writes = [], {r, app} = await boot(factory, writes);
		await r.save('Note.md', b('# Note\n\nOriginal paragraph.\n\nSecond paragraph.\n'));
		await r.save('Held removal.md', b('Keep pending removal\n'));
		await r.save('Held rename.md', b('Keep pending rename\n'));
		await r.sync();
		assert.equal(r.status().state, 'synced');

		const copies = [
			['Note (conflicted copy 2026-12-02).md', '# Note\n\nDropbox copy.\n'],
			['Note-DESKTOP-1234.md', '# Note\n\nOneDrive copy.\n'],
			['Note.sync-conflict-20261202-120000-ABC1234.md', '# Note\n\nSyncthing copy.\n'],
		];
		const ignoredTemps = [
			['.DS_Store', '\x00\x01finder'],
			['.Note.md.swp', 'vim swap'],
			['Note.md~', 'backup~'],
			['.syncthing.Note.md.tmp', 'syncthing staging'],
			['.obsidian/workspace.json', '{"main":{}}'],
			['assets/diagram.png', 'PNGDATA'],
		];

		for (const [name, content] of copies) app.writeText(name, content);
		for (const [name, content] of ignoredTemps) app.writeText(name, content);
		app.writeText('~$Note.md', 'transient note lock\n');
		app.remove('Held removal.md');
		app.rename('Held rename.md', 'Outside renamed.md');
		writes.length = 0;

		await r.save('Note.md', b('# Note\n\nOriginal paragraph.\n\nSecond paragraph from Rapier.\n'));
		app.writeText('Note.md', '# Note\n\nOriginal paragraph from editor.\n\nSecond paragraph.\n');

		await r.sync();
		assert.equal(r.status().state, 'attention');
		const unsafe = ['~$Note.md', '.Note.md.swp'];
		for (const name of unsafe) assert.ok(r.status().attention.some(row => row.name === name && row.reason === 'authority'), providerName + ' names the held file ' + name);
		for (const name of ['.DS_Store', '.syncthing.Note.md.tmp']) assert.equal(r.status().attention.some(row => row.name === name), false, name + ' remains silent');
		assert.ok(writes.every(name => ![...unsafe, '.syncthing.Note.md.tmp'].includes(name)), 'unsafe files and Syncthing staging are never written or removed');
		assert.equal(app.readText('.syncthing.Note.md.tmp'), 'syncthing staging');
		assert.ok(writes.every(name => !['Held removal.md', 'Held rename.md'].includes(name)), 'an incomplete area grants no inferred deletion or rename');
		const local = await r.files();
		assert.equal(t(local['Held removal.md']), 'Keep pending removal\n');
		assert.equal(t(local['Held rename.md']), 'Keep pending rename\n');
		assert.equal(app.readText('Held removal.md'), null);
		assert.equal(app.readText('Held rename.md'), null);
		assert.equal(app.readText('Outside renamed.md'), 'Keep pending rename\n');
		const mergedNote = t(local['Note.md']);
		assert.equal(app.readText('Note.md'), mergedNote, 'ordinary notes still publish in a held area');
		assert.ok(mergedNote.includes('Original paragraph from editor.'));
		assert.ok(mergedNote.includes('Second paragraph from Rapier.'));
		assert.ok(!mergedNote.includes('Dropbox copy.'));
		assert.ok(!mergedNote.includes('OneDrive copy.'));
		assert.ok(!mergedNote.includes('Syncthing copy.'));

		for (const [name, content] of copies) {
			assert.equal(t(local[name]), content, 'conflict copy synced as ordinary file: ' + name);
			assert.equal(app.readText(name), content, 'conflict copy preserved remotely: ' + name);
		}
		assert.equal(local['~$Note.md'], undefined);
		assert.equal(app.readText('~$Note.md'), 'transient note lock\n');
		for (const [name, content] of ignoredTemps) {
			assert.equal(local[name], undefined, 'non-note temp/config file not imported as note: ' + name);
			assert.equal(app.readText(name), content, 'foreign temp/config file never deleted: ' + name);
		}

		app.remove('~$Note.md');
		app.remove('.syncthing.Note.md.tmp');
		await r.sync();
		assert.equal(r.status().state, 'attention', 'other unsafe outside names still hold their area');
		assert.equal(r.status().attention.some(row => row.name === '~$Note.md'), false);
		const afterVanish = await r.files();
		assert.equal(afterVanish['~$Note.md'], undefined);
		for (const [name, content] of copies) assert.equal(t(afterVanish[name]), content);

		if (providerName === 'drive') {
			app.writeText('Ungranted (conflicted copy).md', 'foreign drive copy\n', {foreign: true});
			await r.sync();
			assert.equal(r.status().state, 'attention', 'an ungranted file never clears another named hold');
			assert.equal((await r.files())['Ungranted (conflicted copy).md'], undefined);
			assert.ok(app.rawPaths().includes('Ungranted (conflicted copy).md'));
		}
	});

	test(`${providerName}: nothing reports synced while any note, card file or attachment is held`, async () => {
		{
			const {r, app} = await boot(factory);
			await r.save('Note.md', b('Meet at 5pm.\n'));
			await r.sync();
			await r.save('Note.md', b('Meet at 6pm.\n'));
			app.writeText('Note.md', 'Meet at 7pm.\n');
			await r.sync();
			assert.equal(r.status().state, 'attention');
			const merged = t((await r.files())['Note.md']);
			assert.ok(merged.includes('6pm') && merged.includes('7pm'));
		}
		{
			const {r, app} = await boot(factory);
			app.writeText('Broken.md', '# Broken\n\n![Missing](attachments/missing.png)\n');
			await r.sync();
			assert.equal(r.status().state, 'attention');
		}
		{
			const {r, app} = await boot(factory);
			await r.save('Note.md', b('# Clean\n'));
			await r.sync();
			app.writeBytes('.rapier-cards.json', b('{broken json'));
			await r.sync();
			assert.equal(r.status().state, 'attention');
		}
	});
}

test('interop merge: BOM, line-ending and trailing-newline changes do not conflict with concurrent edits', async () => {
	const {mergeText, resolveTextConflict} = await import('../kit/ledger/text-merge.mjs');
	const a = {oursId: 'phone', theirsId: 'files'}, swapped = {oursId: 'files', theirsId: 'phone'};
	const checkClean = (base, ours, theirs, expectedWords, label) => {
		const r1 = mergeText(base, ours, theirs, a), r2 = mergeText(base, theirs, ours, swapped);
		assert.equal(r1.clean, true, label + ' must merge cleanly');
		assert.equal(r2.clean, true, label + ' symmetry must merge cleanly');
		assert.equal(r1.text, r2.text, label + ' must be symmetric');
		for (const word of expectedWords) assert.ok(r1.text.includes(word), label + ' keeps ' + word);
		return r1.text;
	};

	const bomOut = checkClean('Buy milk today\n', 'Sell milk today\n', '\uFEFFBuy milk today\n', ['Sell milk today'], 'BOM added + first word edit');
	assert.ok(bomOut.startsWith('\uFEFF'));

	const fnOut = checkClean(
		'Hello[^1].\n\n[^1]: first line\nsecond line\n',
		'Hello world[^1].\n\n[^1]: first line\nsecond line\n',
		'Hello[^1].\r\n\r\n[^1]: first line\r\nsecond line\r\n',
		['Hello world[^1].', 'second line'],
		'LF->CRLF with multiline footnote',
	);
	assert.ok(!/(?<!\r)\n/.test(fnOut), 'CRLF preserved uniformly');

	checkClean(
		'- one\n- two\n',
		'- one\n- two\n- three\n',
		'- one\r\n- two\r\n- four\r\n',
		['- three', '- four'],
		'LF->CRLF with concurrent list additions',
	);

	checkClean(
		'Alpha one.\n\nBeta two.\n\nGamma three.\n',
		'Beta two.\n\nAlpha one.\n\nGamma three.\n',
		'Alpha one.\r\n\r\nBeta two.\r\n\r\nGamma three.\r\n',
		['Beta two.\r\n\r\nAlpha one.'],
		'LF->CRLF with paragraph move',
	);

	checkClean(
		'# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n',
		'# Plan\n\nFirst paragraph.\n\nSecond paragraph edited.\n',
		'# Plan\r\rFirst paragraph.\r\rSecond paragraph.\r',
		['Second paragraph edited.'],
		'LF->CR conversion',
	);

	const stripped = checkClean(
		'# Plan\n\nFinish the task\n',
		'# Plan\n\nFinish the report\n',
		'# Plan\n\nFinish the task',
		['Finish the report'],
		'trailing newline stripped + last word edited',
	);
	assert.equal(stripped.endsWith('\n'), false);

	const added = checkClean(
		'# Plan\n\nFirst line.\n\nFinish the task',
		'# Plan\n\nFirst line.\n\nFinish the report',
		'# Plan\n\nFirst line edited.\n\nFinish the task\n',
		['First line edited.', 'Finish the report'],
		'trailing newline added + remote edit + last word edited',
	);
	assert.equal(added.endsWith('\n'), true);

	const c = mergeText('# Title\n\nMeet at 5pm\n', '# Title\n\nMeet at 6pm\n', '\uFEFF# Title\r\n\r\nMeet at 7pm\r\n', a);
	assert.equal(c.clean, false);
	assert.equal(c.conflicts.length, 1);
	const resolved = resolveTextConflict(c.text, c.conflicts[0], 'phone');
	assert.ok(resolved.includes('6pm') && !resolved.includes('note-conflict:v1'));

	for (const [providerName, factory] of PROVIDERS) {
		const {r, app} = await boot(factory);
		await r.save('Note.md', b('Hello[^1].\n\n[^1]: first\nsecond\n\nFinish task\n'));
		await r.sync();
		await r.save('Note.md', b('Hello world[^1].\n\n[^1]: first\nsecond\n\nFinish report\n'));
		app.writeText('Note.md', '\uFEFFHello[^1].\r\n\r\n[^1]: first\r\nsecond\r\n\r\nFinish task');
		await r.sync();
		assert.equal(r.status().state, 'synced', providerName + ' must settle synced without conflict');
		const finalText = t((await r.files())['Note.md']);
		assert.ok(finalText.includes('Hello world[^1].') && finalText.includes('Finish report'));
		assert.equal(app.readText('Note.md'), finalText);
	}
});

test('interop merge: reordered YAML front matter and multi-line front-matter lists merge cleanly', async () => {
	const {mergeText, inspectTextConflicts} = await import('../kit/ledger/text-merge.mjs');
	const a = {oursId: 'phone', theirsId: 'files'}, swapped = {oursId: 'files', theirsId: 'phone'};

	{
		const base = '---\ntitle: Plan\ndate: 2026-12-02\ntags: [a, b]\n---\n\nBody text.\n';
		const ours = '---\ntitle: Better Plan\ndate: 2026-12-02\ntags: [a, b]\n---\n\nBody text.\n';
		const theirs = '---\ntags: [a, b]\ndate: 2026-12-03\ntitle: Plan\n---\n\nBody text.\n';
		const r1 = mergeText(base, ours, theirs, a), r2 = mergeText(base, theirs, ours, swapped);
		assert.equal(r1.clean, true);
		assert.equal(r1.text, r2.text);
		assert.equal(r1.text, '---\ntags: [a, b]\ndate: 2026-12-03\ntitle: Better Plan\n---\n\nBody text.\n');
	}

	{
		const base = '---\ntitle: Plan\ntags:\n  - sync\n  - notes\ndate: 2026-12-02\n---\n\nBody text.\n';
		const ours = '---\ntitle: Better Plan\ntags:\n  - sync\n  - notes\n  - mobile\ndate: 2026-12-02\n---\n\nBody text.\n';
		const theirs = '---\ndate: 2026-12-03\ntags:\n  - sync\n  - notes\ntitle: Plan\n---\n\nBody text.\n';
		const r1 = mergeText(base, ours, theirs, a), r2 = mergeText(base, theirs, ours, swapped);
		assert.equal(r1.clean, true);
		assert.equal(r1.text, r2.text);
		assert.ok(r1.text.includes('title: Better Plan') && r1.text.includes('date: 2026-12-03') && r1.text.includes('  - mobile'));
	}

	{
		const base = 'Buy milk today\n';
		const ours = 'Sell milk today\n';
		const theirs = '---\ntags: [errands]\n---\n\nBuy milk today\n';
		const r1 = mergeText(base, ours, theirs, a), r2 = mergeText(base, theirs, ours, swapped);
		assert.equal(r1.clean, true);
		assert.equal(r1.text, r2.text);
		assert.equal(r1.text, '---\ntags: [errands]\n---\n\nSell milk today\n');
	}

	{
		const base = '---\ntitle: Plan\ndate: 2026-12-02\n---\n\nBody.\n';
		const ours = '---\ntitle: Alpha\ndate: 2026-12-02\n---\n\nBody local.\n';
		const theirs = '---\ndate: 2026-12-02\ntitle: Beta\n---\n\nBody.\n';
		const r1 = mergeText(base, ours, theirs, a);
		assert.equal(r1.clean, false);
		assert.equal(inspectTextConflicts(r1.text).length, 1);
		assert.ok(r1.text.includes('Body local.'));
	}

	for (const [providerName, factory] of PROVIDERS) {
		const {r, app} = await boot(factory);
		await r.save('Note.md', b('---\ntitle: Plan\ntags:\n  - sync\n  - notes\ndate: 2026-12-02\n---\n\n# Plan\n\nParagraph one.\n'));
		await r.sync();
		await r.save('Note.md', b('---\ntitle: Updated Plan\ntags:\n  - sync\n  - notes\n  - android\ndate: 2026-12-02\n---\n\n# Plan\n\nParagraph one from Rapier.\n'));
		app.writeText('Note.md', '---\ndate: 2026-12-03\ntags:\n  - sync\n  - notes\ntitle: Plan\n---\n\n# Plan\n\nParagraph one.\n');
		await r.sync();
		assert.equal(r.status().state, 'synced', providerName + ' front-matter reorder merges cleanly');
		const merged = t((await r.files())['Note.md']);
		assert.ok(merged.includes('title: Updated Plan') && merged.includes('date: 2026-12-03') && merged.includes('  - android') && merged.includes('Paragraph one from Rapier.'));
	}
});

test('interop rename: an edited note keeps its words under its own name while another app renames it, and no conflict copy is claimed', async () => {
	for (const [providerName, factory] of PROVIDERS) {
		const {r, app} = await boot(factory);
		const original = '# Field\n\nOriginal words.\n', edited = '# Field\n\nOriginal words.\n\nAdded on phone.\n';
		await r.save('Field.md', b(original));
		await r.save('.rapier-cards.json', b(JSON.stringify({
			version: 1,
			notes: {'Field.md': {at: 100, pinned: true, colour: 'teal', category: '', archived: false, order: 'V'}},
			sections: {at: 100, list: []},
		})));
		await r.sync();
		assert.equal(r.status().state, 'synced');

		await r.save('Field.md', b(edited));
		app.rename('Field.md', 'Moved.md');
		await r.sync();

		const status = r.status();
		assert.notEqual(status.state, 'synced', providerName + ' holds rather than claiming synced');
		assert.ok(status.attention.some(row => row.name === 'Field.md'), providerName + ' names the held note');
		const local = await r.files();
		assert.equal(t(local['Field.md']), edited, providerName + ' the edited note keeps its words under its own name');
		assert.equal(app.readText('Moved.md'), original, providerName + ' the other app\'s note keeps its own words');
		assert.ok(local['Moved.md'] === undefined || t(local['Moved.md']) === original, providerName + ' the edit never lands in another name');

		for (const copyName of ['Moved (conflicted copy 2026-12-02).md', 'Moved-DESKTOP-1234.md', 'Moved.sync-conflict-20261202-120000-ABC.md']) {
			const env2 = await boot(factory);
			await env2.r.save('Moved.md', b(original));
			await env2.r.sync();
			await env2.r.save('Moved.md', b(edited));
			env2.app.remove('Moved.md');
			env2.app.writeText(copyName, original);
			await env2.r.sync();
			assert.equal(env2.r.status().state, 'attention', providerName + ' holds deleted note when locally edited');
			assert.equal(env2.app.readText(copyName), original, providerName + ' never merges local edit into ' + copyName);
			assert.equal(t((await env2.r.files())[copyName]), original, providerName + ' syncs ' + copyName + ' as ordinary file');
			assert.equal(t((await env2.r.files())['Moved.md']), edited, providerName + ' retains local edit on Moved.md');
		}
	}
});

test('interop links: note embeds and another app attachment folders or wiki pictures sync alone and under concurrent edits', async () => {
	for (const [providerName, factory] of PROVIDERS) {
		const {r, app} = await boot(factory);
		await r.save('Note.md', b('# Vault Note\n\nOpening paragraph.\n\nClosing paragraph.\n'));
		await r.sync();
		assert.equal(r.status().state, 'synced');

		app.writeBytes('assets/diagram.png', Uint8Array.of(137, 80, 78, 71));
		app.writeBytes('Pasted image 20261202.png', Uint8Array.of(137, 80, 78, 71));
		const externalRich = '# Vault Note\n\nOpening paragraph.\n\n![[Summary]]\n\n![Diagram](assets/diagram.png)\n\n![[Pasted image 20261202.png]]\n\nClosing paragraph.\n';
		app.writeText('Note.md', externalRich);
		await r.sync();
		assert.equal(r.status().state, 'synced', providerName + ' pulls note with foreign embeds and attachment folder');
		assert.equal(t((await r.files())['Note.md']), externalRich);

		await r.save('Note.md', b(externalRich.replace('Closing paragraph.', 'Closing paragraph from Rapier.')));
		app.writeBytes('assets/chart.svg', b('<svg/>'));
		app.writeText('Note.md', externalRich.replace('Opening paragraph.', 'Opening paragraph from Obsidian.\n\n![Chart](assets/chart.svg)'));
		await r.sync();
		assert.equal(r.status().state, 'synced', providerName + ' merges concurrent edits preserving foreign asset links');
		const merged = t((await r.files())['Note.md']);
		assert.ok(merged.includes('Opening paragraph from Obsidian.'));
		assert.ok(merged.includes('Closing paragraph from Rapier.'));
		assert.ok(merged.includes('![Diagram](assets/diagram.png)'));
		assert.ok(merged.includes('![Chart](assets/chart.svg)'));
		assert.ok(merged.includes('![[Pasted image 20261202.png]]'));
		assert.ok(merged.includes('![[Summary]]'));
		assert.deepEqual(app.readBytes('assets/diagram.png'), Uint8Array.of(137, 80, 78, 71));
	}
});

test('interop transient files: files vanishing between list and get do not abort sync, and unlinked temp media can vanish', async () => {
	const temporary = 'Temporary.md';
	for (const [providerName, factory] of PROVIDERS) {
		const env = await factory();
		let vanishOnGet = true;
		const flakyStore = {
			...env.store,
			async get(file, op) {
				if (vanishOnGet && file === temporary) {
					vanishOnGet = false;
					env.app.remove(temporary);
					return null;
				}
				return env.store.get(file, op);
			},
		};
		const r = await replica({disk: memoryDisk(), store: flakyStore, now});
		env.app.writeText('Note.md', '# Real Note\n\nFrom editor.\n');
		env.app.writeText(temporary, 'transient lock');
		await r.sync();
		assert.equal(r.status().state, 'synced', providerName + ' syncs Note.md even when the portable temporary file vanishes mid-scan');
		const local = await r.files();
		assert.equal(t(local['Note.md']), '# Real Note\n\nFrom editor.\n');
		assert.equal(local[temporary], undefined);

		env.app.writeBytes('attachments/temp-stage.png', Uint8Array.of(1, 2, 3, 4));
		await r.sync();
		assert.equal(r.status().state, 'synced');
		assert.deepEqual((await r.files())['attachments/temp-stage.png'], Uint8Array.of(1, 2, 3, 4));

		env.app.remove('attachments/temp-stage.png');
		await r.sync();
		assert.equal(r.status().state, 'synced', providerName + ' removes vanished unlinked attachment locally');
		assert.equal((await r.files())['attachments/temp-stage.png'], undefined);
		assert.equal(env.app.readBytes('attachments/temp-stage.png'), null, providerName + ' does not resurrect vanished unlinked attachment');
	}
});

test('interop case-only rename: Dropbox and case-insensitive OneDrive follow Note.md -> note.md without ghost duplicates', async () => {
	for (const [label, factory] of [
		['dropbox', makeDropbox],
		['onedrive-case-insensitive', () => makeOneDrive({caseInsensitiveLookup: true})],
	]) {
		{
			const {r, app} = await boot(factory);
			await r.save('Note.md', b('# Case Test\n\nOriginal.\n'));
			await r.sync();
			assert.equal(r.status().state, 'synced');

			app.rename('Note.md', 'note.md');
			await r.sync();
			assert.equal(r.status().state, 'synced', label + ' settles case-only rename');
			const local = await r.files();
			assert.deepEqual(Object.keys(local), ['note.md'], label + ' must not keep both Note.md and note.md');
			assert.equal(t(local['note.md']), '# Case Test\n\nOriginal.\n');
		}

		{
			const {r, app} = await boot(factory);
			await r.save('Note.md', b('# Case Test\n\nOriginal.\n'));
			await r.sync();
			await r.save('Note.md', b('# Case Test\n\nOriginal.\n\nEdited on phone.\n'));
			app.rename('Note.md', 'note.md');
			await r.sync();
			assert.equal(r.status().state, 'synced', label + ' settles case-only rename with local edit');
			const local = await r.files();
			assert.deepEqual(Object.keys(local), ['note.md'], label + ' must publish local edit to note.md without duplicate');
			assert.equal(t(local['note.md']), '# Case Test\n\nOriginal.\n\nEdited on phone.\n');
			assert.equal(app.readText('note.md'), '# Case Test\n\nOriginal.\n\nEdited on phone.\n');
		}
	}
});

function racedStore(store, method, name, write) {
	let done = false;
	return {...store, async [method](file, ...args) { if (!done && file === name) done = write() === true; return store[method](file, ...args); }};
}
async function raceBoot(factory, method, name, write) {
	const env = await factory();
	const r = await replica({disk: memoryDisk(), store: racedStore(env.store, method, name, () => write(env.app)), now});
	return {...env, r};
}
for (const [providerName, factory] of PROVIDERS) {
	test(`${providerName}: an edit raced by another app's edit between the census and the conditional put keeps both versions`, async () => {
		let armed = false;
		const {r, app} = await raceBoot(factory, 'put', 'Race.md', app => { if (!armed) return false; app.writeText('Race.md', '# Race\n\nFirst line.\n\nSecond line from the other app.\n'); return true; });
		await r.save('Race.md', b('# Race\n\nFirst line.\n\nSecond line.\n')); await r.sync();
		assert.equal(r.status().state, 'synced');
		armed = true;
		await r.save('Race.md', b('# Race\n\nFirst line from Rapier.\n\nSecond line.\n'));
		await r.sync(); await r.sync();
		const here = t((await r.files())['Race.md']);
		assert.ok(here.includes('First line from Rapier.') && here.includes('Second line from the other app.'), providerName + ': ' + here);
		assert.equal(app.readText('Race.md'), here);
		assert.equal(r.status().state, 'synced');
	});
	test(`${providerName}: a delete raced by another app's edit between the census and the conditional remove never erases the edit`, async () => {
		let armed = false;
		const {r, app} = await raceBoot(factory, 'remove', 'Race.md', app => { if (!armed) return false; app.writeText('Race.md', '# Race\n\nWords another app added.\n'); return true; });
		await r.save('Race.md', b('# Race\n\nOld words.\n')); await r.sync();
		armed = true;
		await r.remove('Race.md');
		await r.sync(); await r.sync();
		assert.equal(app.readText('Race.md'), '# Race\n\nWords another app added.\n', providerName + ' keeps the other app\'s edit in storage');
		const here = (await r.files())['Race.md'];
		assert.ok(here === undefined || t(here) === '# Race\n\nWords another app added.\n');
	});
}

const LARGE_FILLER = 'x'.repeat(9 * 1024 * 1024);
const largeNote = (first, second) => b('# Race\n\n' + first + '\n\n' + LARGE_FILLER + '\n\n' + second + '\n');
const LARGE_PATH = {
	dropbox: request => request.url.includes('/files/upload_session/'),
	onedrive: request => request.url.includes(':/createUploadSession') || request.url.startsWith('https://fixture.files.1drv.com/upload/'),
	drive: request => request.url.includes('uploadType=resumable'),
	s3: request => /[?&](uploads|uploadId)=?/.test(request.url),
	r2: request => /[?&](uploads|uploadId)=?/.test(request.url),
};
const ONE_REQUEST_REPLACE = new Set(['onedrive', 'drive']);
for (const [providerName, factory] of PROVIDERS.filter(([name]) => LARGE_PATH[name])) {
	const sameWords = (here, other) => here.includes('First line from Rapier.') && here.includes('Second line from the other app.') && here.includes(LARGE_FILLER) && here === other;
	test(`${providerName}: a large edit raced by another app's edit between the census and the conditional write keeps both versions`, async () => {
		let armed = false;
		const {r, app, world} = await raceBoot(factory, 'put', 'Race.md', app => { if (!armed) return false; app.writeBytes('Race.md', largeNote('First line.', 'Second line from the other app.')); return true; });
		await r.save('Race.md', largeNote('First line.', 'Second line.')); await r.sync();
		assert.equal(r.status().state, 'synced');
		assert.ok(world.requests.some(LARGE_PATH[providerName]), providerName + ' made the large note through its large path');
		const before = world.requests.length;
		armed = true;
		await r.save('Race.md', largeNote('First line from Rapier.', 'Second line.'));
		await r.sync(); await r.sync();
		const here = t((await r.files())['Race.md']);
		assert.ok(sameWords(here, app.readText('Race.md')), providerName + ' keeps both edits');
		assert.equal(r.status().state, 'synced');
		assert.equal(world.requests.slice(before).some(LARGE_PATH[providerName]), !ONE_REQUEST_REPLACE.has(providerName), providerName + ' replaced the note through the path it should');
	});
	if (ONE_REQUEST_REPLACE.has(providerName)) test(`${providerName}: a large replace is one conditional request, with no session between its condition and its commit`, async () => {
		const {r, world} = await raceBoot(factory, 'put', 'Race.md', () => false);
		await r.save('Race.md', largeNote('First line.', 'Second line.')); await r.sync();
		const before = world.requests.length;
		await r.save('Race.md', largeNote('First line from Rapier.', 'Second line.')); await r.sync();
		const sent = world.requests.slice(before).filter(request => request.body?.length > LARGE_FILLER.length);
		assert.equal(sent.length, 1);
		assert.ok(sent[0].headers['if-match'] && !LARGE_PATH[providerName](sent[0]));
	});
	else test(`${providerName}: a large edit raced by another app's edit while it uploads keeps both versions`, async () => {
		const {r, app, world} = await raceBoot(factory, 'put', 'Race.md', () => false);
		await r.save('Race.md', largeNote('First line.', 'Second line.')); await r.sync();
		assert.equal(r.status().state, 'synced');
		let raced = false;
		world.beforeLargeCommit(() => { raced = true; app.writeBytes('Race.md', largeNote('First line.', 'Second line from the other app.')); });
		await r.save('Race.md', largeNote('First line from Rapier.', 'Second line.'));
		await r.sync(); await r.sync();
		assert.ok(raced, providerName + ' committed through its large path');
		const here = t((await r.files())['Race.md']);
		assert.ok(sameWords(here, app.readText('Race.md')), providerName + ' keeps both edits');
		assert.equal(r.status().state, 'synced');
	});
	if (providerName !== 'drive') test(`${providerName}: a new large note raced by another app making the same name while it uploads keeps both`, async () => {
		const {r, app, world} = await raceBoot(factory, 'put', 'Race.md', () => false);
		let raced = false;
		world.beforeLargeCommit(() => { raced = true; app.writeBytes('Race.md', largeNote('First line.', 'Second line from the other app.')); });
		await r.save('Race.md', largeNote('First line from Rapier.', 'Second line.'));
		await r.sync(); await r.sync();
		assert.ok(raced, providerName + ' committed through its large path');
		const here = t((await r.files())['Race.md']);
		assert.ok(here.includes('Second line from the other app.') && here.includes(LARGE_FILLER) && here === app.readText('Race.md'), providerName + ' keeps the other app\'s note');
		const kept = Object.values(await r.files()).map(bytes => t(bytes));
		assert.ok(kept.some(text => text.includes('First line from Rapier.')), providerName + ' keeps Rapier\'s note');
		assert.equal(r.status().state, 'attention');
		assert.deepEqual(r.status().attention, [{name: 'Race.md', reason: 'conflict'}]);
	});
}

test('s3: a bucket that skips If-Match on multipart completion gets no large write', async () => {
	const world = otherWorld({multipartIfMatch: false});
	const store = createS3PlainStore({fetch: world.fetch, ...S3_FIXTURE, addressingStyle: 'path', folder: 'Notes'});
	await store.destinationIdentity({create: true}); await store.connect();
	const big = new Uint8Array(9 * 1024 * 1024).fill(7);
	await assert.rejects(store.put('Big.bin', big, {ifAbsent: true}), error => error?.code === 'conditional');
	assert.equal(world.stores.s3.has('Notes/Big.bin'), false);
});

async function oneDriveStore(world) {
	const reg = REGISTRATIONS.onedrive, began = await beginProviderSignIn('onedrive', reg);
	const back = new URL(world.consent(began.url));
	const token = await providerOAuth('onedrive', {fetch: world.fetch, ...reg}).exchange({code: back.searchParams.get('code'), verifier: began.verifier});
	return createOneDrivePlainStore({fetch: world.fetch, token, folder: 'Notes'});
}
test('onedrive: an account whose PUT /content ignores a stale If-Match gets no replace', async () => {
	const world = otherWorld({contentIfMatch: false}), store = await oneDriveStore(world);
	await assert.rejects(store.destinationIdentity({create: true}), error => error?.code === 'conditional');
	assert.ok(![...world.stores.onedrive.values()].some(row => row.bytes && !row.name.startsWith('.rapier')), 'no note reached the account');
});
test('onedrive: a replace over 250 MB is held as too large before any request', async () => {
	const world = otherWorld(), store = await oneDriveStore(world);
	await store.destinationIdentity({create: true}); await store.connect();
	const made = await store.put('Big.bin', Uint8Array.of(1), {ifAbsent: true});
	const before = world.requests.length;
	await assert.rejects(store.put('Big.bin', new Uint8Array(250000001), {ifRev: made.rev}), error => error?.code === 'too_large');
	assert.deepEqual(world.requests.slice(before).map(request => request.method + ' ' + request.url), []);
	assert.deepEqual([...world.stores.onedrive.values()].find(row => row.name === 'Big.bin').bytes, Uint8Array.of(1));
});
