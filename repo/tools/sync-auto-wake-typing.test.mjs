// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

import {declarations} from './check-satellite-support.mjs';
import {pageProducts} from '../family/products.mjs';
import * as RapierPro from '../family/pro-state.mjs';
import {createFolder} from '../notes/folder.mjs';
import * as Model from '../notes/model.mjs';
import * as Api from '../notes/sync-api.mjs';
import {otherWorld, WEBDAV_FIXTURE} from './witnesses/_other-storage-fakes.mjs';
import {memoryDevice} from './witnesses/_notes-rig.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const te = new TextEncoder();

function makeByteStore() {
	const data = new Map([['notes.json', te.encode(Model.serializeIndex(Model.emptyIndex()))]]);
	return {
		data,
		kind: 'opfs',
		ascii: false,
		async prepare() { return true; },
		async read(key) { return data.has(key) ? data.get(key).slice() : null; },
		async write(key, bytes) { data.set(key, bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes)); },
		async remove(key) { data.delete(key); },
		async list(prefix = '') {
			const out = [];
			for (const key of data.keys()) {
				if (!prefix) {
					if (!key.includes('/')) out.push(key);
				} else if (key.startsWith(prefix + '/')) {
					const rest = key.slice(prefix.length + 1);
					if (rest && !rest.includes('/')) out.push(rest);
				}
			}
			return out.sort();
		},
		async removeThumbnails() {},
	};
}

function mountSyncUi({folder, remembered, fetchFn, onTimer}) {
	const syncUiSource = readFileSync(join(repoRoot, 'notes/sync-ui.js'), 'utf8');
	const notesFns = declarations(readFileSync(join(repoRoot, 'notes/notes.js'), 'utf8'), [
		'_rapierNotesIsApp', '_rapierNotesIsLocked',
	]);
	let timerSeq = 0;
	const timers = new Map();
	const context = vm.createContext({
		URL, URLSearchParams, Headers, Request, Response, DOMException, TextEncoder, TextDecoder, Uint8Array, crypto, console,
		RapierProducts: pageProducts(), RapierPro,
		RapierNotesSyncSession: {
			...Api,
			WEB_SYNC_PRO: false,
			createPlainRelay: null,
			createDeviceStorage: () => remembered,
		},
		RapierStorage: {scope: ''},
		RapierPlatform: {environment: {id: 'web', ready: () => Promise.resolve()}, pro: {supported: false, state: () => ({unlocked: false})}},
		location: {href: 'https://rapier.website/notes', hash: '', origin: 'https://rapier.website', protocol: 'https:', assign() {}},
		history: {replaceState() {}}, _rapierBootPathAndQuery: () => '/notes',
		navigator: {onLine: true, clipboard: {writeText: async () => {}}},
		fetch: (...args) => fetchFn(...args),
		sessionStorage: {getItem: () => null, setItem() {}, removeItem() {}},
		document: {
			hidden: false,
			createElement: () => ({style: {}, dataset: {}, append() {}, replaceChildren() {}, setAttribute() {}, addEventListener() {}, querySelectorAll: () => []}),
			querySelector: sel => sel.includes('Content-Security-Policy') ? {content: "connect-src 'self' https:"} : null,
			getElementById: () => null,
			addEventListener() {},
		},
		addEventListener() {},
		setTimeout(fn, delay) {
			const id = ++timerSeq;
			timers.set(id, {fn, delay});
			onTimer?.({id, delay});
			return id;
		},
		clearTimeout(id) { timers.delete(id); },
		_rapierNotes: {current: null, syncState: null, locked: false, index: Model.emptyIndex(), titles: new Map()},
		_rapierNotesReady: async () => {},
		_rapierNotesStore: {folder, kind: async () => true, fileReferences: async () => ({attachments: new Map(), recordings: new Map()})},
		_rapierNotesStorageKind: async () => 'opfs',
		_rapierNotesFlush: async () => ({}),
		_rapierMutationStampIsCurrent: () => true,
		_rapierIsDirty: () => false,
		_rapierNotesFolderChanged: async () => {
			context._rapierNotes.index = (await folder.read()).index;
			context._rapierNotes.syncState = await Api.readSyncState(folder);
		},
		_rapierNotesSyncBoxWear() {},
		_rapierProgressOver: () => ({open: () => ({end() {}}), release() {}}),
		openDialog() {}, closeDialog() {}, renderSettings() {}, showToast() {},
	});
	context.window = context; context.window.top = context; context.globalThis = context;
	const ui = vm.runInContext(notesFns + '\n' + syncUiSource + '\n;_rapierNotesSyncUi;', context);
	return {ui, timers, context};
}

test('a reopened connected tab wakes automatic Sync without opening the Sync sheet and keeps the 1.6s debounce when typing during an in-flight sync', async () => {
	const world = otherWorld();
	const remembered = memoryDevice();
	const folder = createFolder({store: makeByteStore(), shared: false, namespace: () => 'cold-tab'});
	await folder.create('# Initial\n\nFirst words.\n', 'Note.md');

	const keySession = Api.createPlainKeySession({
		folder,
		fetch: world.fetch,
		device: Api.createRememberedDevice({storage: remembered}),
	});
	const connected = await keySession.connect({
		provider: 'webdav',
		place: 'Notes',
		settings: {endpoint: WEBDAV_FIXTURE.endpoint, username: WEBDAV_FIXTURE.username, password: WEBDAV_FIXTURE.password},
	});
	assert.equal(connected.state, 'synced');

	let holdPut = null;
	const scheduledDelays = [];
	const slowFetch = async (url, init) => {
		if (holdPut && init?.method === 'PUT' && String(url).endsWith('/Note.md')) {
			await holdPut.wait;
		}
		return world.fetch(url, init);
	};
	const {ui, timers} = mountSyncUi({
		folder,
		remembered,
		fetchFn: slowFetch,
		onTimer: ({delay}) => scheduledDelays.push(delay),
	});

	assert.equal(typeof ui.wake, 'function', 'sync-ui exposes wake() for _rapierNotesLoad');
	await ui.wake();
	assert.ok([...timers.values()].some(t => t.delay === 1600), 'cold wake schedules 1600ms automatic sync without opening Sync sheet');

	const firstTimer = [...timers.entries()].find(([, t]) => t.delay === 1600);
	timers.delete(firstTimer[0]);

	const snap1 = await folder.read();
	await folder.save({
		file: 'Note.md',
		id: snap1.index.notes['Note.md'].id,
		expectedDigest: snap1.index.notes['Note.md'].revision.slice(7),
		text: '# Initial\n\nTyped before sync started.\n',
	});

	let releasePut;
	holdPut = {wait: new Promise(resolve => { releasePut = resolve; })};
	const inflightTimerRun = firstTimer[1].fn();

	for (let i = 0; i < 30; i++) await new Promise(setImmediate);
	const snap2 = await folder.read();
	await folder.save({
		file: 'Note.md',
		id: snap2.index.notes['Note.md'].id,
		expectedDigest: snap2.index.notes['Note.md'].revision.slice(7),
		text: '# Initial\n\nTyped while sync was in flight.\n',
	});
	ui.changed('saved');
	for (let i = 0; i < 15; i++) await new Promise(setImmediate);

	holdPut = null;
	releasePut();
	await inflightTimerRun;

	const activeDelays = [...timers.values()].map(t => t.delay);
	assert.equal(activeDelays.length, 1);
	assert.ok(activeDelays[0] <= 1600, 'edit saved during in-flight sync schedules a follow-up within 1600ms instead of 60000ms, got ' + activeDelays[0]);

	const followUp = [...timers.entries()][0];
	timers.delete(followUp[0]);
	for (let waited = 0; ui.status().busy && waited < 5000; waited += 25) await new Promise(resolve => setTimeout(resolve, 25));
	await followUp[1].fn();
	assert.equal(
		new TextDecoder().decode(world.stores.webdav.get('/dav/Notes/Note.md').bytes),
		'# Initial\n\nTyped while sync was in flight.\n',
	);
});
