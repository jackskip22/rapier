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
	constructor(tag, className = '') {
		this.tagName = tag.toUpperCase(); this.className = className; this.children = []; this.attributes = {};
		this.dataset = {}; this.style = {}; this.disabled = false; this.hidden = true; this.own = '';
		this.classList = {add() {}, remove() {}, toggle() {}};
	}
	setAttribute(k, v) { this.attributes[k] = String(v); }
	getAttribute(k) { return this.attributes[k] ?? null; }
	appendChild(n) { this.children.push(n); return n; }
	replaceChildren(...n) { this.children = n; }
}

test('Rapier for Android greys out all four Sync buttons (Cloudflare, Apple, Microsoft and other sync options) and ignores presses', () => {
	const runEnv = android => {
		const buttons = {
			'notes-sync-btn': new El('button', 'rapier-notes-sync rapier-cloudflare'),
			'notes-sync-apple-btn': new El('button', 'rapier-apple'),
			'notes-sync-microsoft-btn': new El('button', 'rapier-microsoft'),
			'notes-sync-other-btn': new El('button', 'rapier-notes-sync-other'),
		};
		const els = {...buttons, 'settings-notes-section': new El('div'), 'notes-sync-beta': new El('p')};
		let sheetOpened = 0;
		const ctx = vm.createContext({
			location: {href: 'https://rapier.website/notes', hash: '', pathname: '/notes', search: ''},
			history: {state: null, replaceState() {}},
			navigator: {},
			document: {
				documentElement: {classList: {toggle() {}}},
				getElementById: id => els[id] || null,
				querySelectorAll: () => Object.values(buttons),
				createElement: t => new El(t),
				addEventListener() {},
			},
			addEventListener() {},
			_rapierPartAvailable: () => true,
			_rapierNotesPart: null,
			_rapierNotesIsApp: () => android,
			_rapierNotesIsLocked: () => false,
			_rapierNotesSyncShown: () => true,
			_rapierNotesEl: (t, c) => new El(t, c),
			_rapierNotes: {syncState: null},
			_rapierUi: {refs: {}},
			_rapierCfToggle: () => { sheetOpened++; },
			_rapierNotesSyncUi: {open: () => { sheetOpened++; }, signIn: () => { sheetOpened++; }},
			RapierParts: {need: async () => {}},
			RapierPlatform: {environment: {id: android ? 'android' : 'web', android, native: android, network: !android}},
		});
		ctx.globalThis = ctx;
		ctx.window = ctx; ctx.top = ctx;
		vm.runInContext(doorSrc.slice(0, doorSrc.indexOf('\nconst _rapierNotesDoor =')), ctx);
		ctx._rapierNotesSyncKeptOnWeb = () => null;
		ctx._rapierNotesShowDoors();

		const pressStart = notesSrc.indexOf('function _rapierNotesSyncPress(');
		const pressEnd = notesSrc.indexOf('\nfunction ', pressStart + 1);
		vm.runInContext(notesSrc.slice(pressStart, pressEnd), ctx);
		ctx._rapierNotesSyncPress({});
		return {buttons, sheetOpened};
	};

	const androidRes = runEnv(true);
	for (const [id, btn] of Object.entries(androidRes.buttons)) {
		assert.equal(btn.hidden, false, id + ' remains visible in Settings on Android');
		assert.equal(btn.disabled, true, id + ' must be disabled on Android');
		assert.equal(btn.getAttribute('aria-disabled'), 'true', id + ' must set aria-disabled=true on Android');
		assert.equal(btn.style.opacity, '.45', id + ' must wear .45 opacity on Android');
	}
	assert.equal(androidRes.sheetOpened, 0, 'pressing Sync on Android does nothing');

	const webRes = runEnv(false);
	for (const id of ['notes-sync-apple-btn', 'notes-sync-microsoft-btn', 'notes-sync-other-btn']) {
		assert.equal(webRes.buttons[id].disabled, false, id + ' stays enabled on website');
		assert.equal(webRes.buttons[id].getAttribute('aria-disabled'), null);
	}
	assert.equal(webRes.sheetOpened, 1, 'website Sync press opens Sync');
});
