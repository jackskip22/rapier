// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const doorSrc = readFileSync(resolve(repoRoot, 'notes/door.js'), 'utf8');
const notesSrc = readFileSync(resolve(repoRoot, 'notes/notes.js'), 'utf8');

class El {
	constructor(tag = 'button', className = '') {
		this.tagName = tag.toUpperCase(); this.className = className; this.hidden = false; this.disabled = false;
		this.style = {}; this.dataset = {}; this.attributes = {}; this.children = [];
		this.classList = {add() {}, remove() {}, toggle() {}};
	}
	setAttribute(k, v) { this.attributes[k] = String(v); }
	removeAttribute(k) { delete this.attributes[k]; }
	appendChild(n) { this.children.push(n); return n; }
	replaceChildren(...n) { this.children = n; }
	closest() { return null; }
}

test('OTHER SYNC OPTIONS shows while nothing is connected and hides immediately once any Sync storage is connected (both door.js boot and notes.js runtime)', () => {
	const runDoor = kept => {
		const els = {
			'settings-notes-section': new El('div'), 'notes-sync-beta': new El('p'),
			'notes-sync-btn': new El(), 'notes-sync-apple-btn': new El(),
			'notes-sync-microsoft-btn': new El(), 'notes-sync-other-btn': new El(),
		};
		const ctx = vm.createContext({
			location: {hash: '', pathname: '/notes', search: ''},
			history: {state: null, replaceState() {}},
			navigator: {},
			document: {
				documentElement: {classList: {toggle() {}}},
				getElementById: id => els[id] || null,
				createElement: t => new El(t),
				addEventListener() {},
			},
			addEventListener() {},
			_rapierPartAvailable: () => true,
			_rapierNotesPart: null,
			RapierParts: {need: async () => {}},
			RapierPlatform: {environment: {id: 'web', android: false, native: false, network: true}},
		});
		ctx.globalThis = ctx;
		vm.runInContext(doorSrc.slice(0, doorSrc.indexOf('\nconst _rapierNotesDoor =')), ctx);
		ctx._rapierNotesSyncKeptOnWeb = () => kept;
		ctx._rapierNotesShowDoors();
		return els['notes-sync-other-btn'].hidden;
	};

	assert.equal(runDoor(null), false, 'door.js shows OTHER SYNC OPTIONS when unconnected');
	assert.equal(runDoor({plain: {provider: 'github', place: 'notes'}}), true, 'door.js hides OTHER SYNC OPTIONS when GitHub is connected');
	assert.equal(runDoor(undefined), true, 'door.js hides OTHER SYNC OPTIONS while sidecar state is still unknown');

	const factsStart = notesSrc.indexOf('function _rapierNotesSyncFacts()');
	const wearStart = notesSrc.indexOf('function _rapierNotesSyncBoxWear(b)');
	const wearEnd = notesSrc.indexOf('\nfunction ', wearStart + 1);
	const runNotesWear = syncState => {
		const other = new El('button', 'rapier-notes-sync-other');
		const ctx = vm.createContext({
			location: {href: 'https://rapier.website/notes'},
			window: {},
			_rapierNotesIsApp: () => false,
			_rapierNotes: {syncState, loadRequest: null},
			globalThis: {
				RapierPlatform: {environment: {native: false}},
				RapierNotesSyncSession: {PROVIDERS: {github: {label: 'GitHub'}}, KEY_PLAIN_LABELS: {webdav: 'WebDAV'}},
			},
			_rapierNotesEl: (t, c) => new El(t, c),
			_rapierNotesSyncShown: () => true,
			_rapierNotesBackupWhen: () => 'just now',
			_rapierNotesModel: () => ({clockWords: () => '9:00'}),
			document: {querySelectorAll: sel => sel.includes('.rapier-notes-sync-other') ? [other] : []},
		});
		ctx.window.top = ctx.window;
		vm.runInContext(notesSrc.slice(factsStart, wearEnd), ctx);
		ctx._rapierNotesSyncBoxWear(new El('button'));
		return other.hidden;
	};

	assert.equal(runNotesWear({}), false, 'notes.js shows OTHER SYNC OPTIONS while nothing is connected');
	for (const provider of ['cloudflare', 'github', 'icloud', 'onedrive', 'folder', 'webdav', 's3']) {
		assert.equal(runNotesWear({plain: {provider, place: 'Notes'}}), true, `notes.js hides OTHER SYNC OPTIONS while ${provider} is connected`);
	}
});
