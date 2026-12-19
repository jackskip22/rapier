// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import * as RapierPro from '../family/pro-state.mjs';
import {pageProducts} from '../family/products.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => readFileSync(resolve(repoRoot, rel), 'utf8');

class El {
	constructor(tag, className = '') {
		this.tagName = tag.toUpperCase(); this.className = className; this.children = []; this.listeners = {};
		this.attributes = {}; this.dataset = {}; this.style = {}; this.disabled = false; this.hidden = false; this.own = '';
		this.classList = {toggle: () => {}};
	}
	set textContent(v) { this.own = String(v ?? ''); this.children = []; }
	get textContent() { return this.own + this.children.map(c => c.textContent).join(''); }
	append(...n) { this.children.push(...n); }
	appendChild(n) { this.children.push(n); return n; }
	replaceChildren(...n) { this.own = ''; this.children = n; }
	setAttribute(k, v) { this.attributes[k] = String(v); }
	getAttribute(k) { return this.attributes[k] ?? null; }
	toggleAttribute(k, f) { const on = f === undefined ? !(k in this.attributes) : !!f; if (on) this.attributes[k] = ''; else delete this.attributes[k]; return on; }
	addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); }
	focus() {}
	matches(sel) {
		return sel.split(',').some(part => {
			const m = /^([a-z]*)(?:\.([\w-]+))?$/i.exec(part.trim());
			return !!m && (!m[1] || this.tagName === m[1].toUpperCase()) && (!m[2] || this.className.split(/\s+/).includes(m[2]));
		});
	}
	querySelectorAll(sel) { const out = []; const walk = el => { for (const c of el.children) { if (c.matches(sel)) out.push(c); walk(c); } }; walk(this); return out; }
	querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

test('Website Settings Sync caption and Sync sheet headings read BETA on the website and hide the BETA caption on Android', async () => {
	const uiHtml = read('editor/ui.html');
	assert.match(uiHtml, /<p\s+class="settings-sync-beta"\s+id="notes-sync-beta">sync beta<\/p>/);

	const doorSrc = read('notes/door.js');
	const runDoors = ({id, android}) => {
		const els = {
			'settings-notes-section': new El('div'),
			'notes-sync-beta': new El('p', 'settings-sync-beta'),
			'notes-sync-btn': new El('button'),
			'notes-sync-apple-btn': new El('button'),
			'notes-sync-microsoft-btn': new El('button'),
			'notes-sync-other-btn': new El('button'),
		};
		els['notes-sync-beta'].textContent = 'sync beta';
		const ctx = vm.createContext({
			location: {hash: '', pathname: '/', search: ''},
			history: {state: null, replaceState() {}},
			navigator: {},
			document: {
				documentElement: {classList: {toggle() {}}},
				getElementById: k => els[k] || null,
				createElement: t => new El(t),
				addEventListener() {},
			},
			addEventListener() {},
			_rapierPartAvailable: () => true,
			_rapierNotesPart: null,
			RapierParts: {need: async () => {}},
			RapierPlatform: {environment: {id, android, native: android, network: !android}},
		});
		ctx.globalThis = ctx;
		vm.runInContext(doorSrc.slice(0, doorSrc.indexOf('\nconst _rapierNotesDoor =')), ctx);
		ctx._rapierNotesShowDoors();
		return els['notes-sync-beta'];
	};

	const webBeta = runDoors({id: 'web', android: false});
	assert.equal(webBeta.hidden, false);
	assert.equal(webBeta.textContent, 'sync beta');

	const androidBeta = runDoors({id: 'android', android: true});
	assert.equal(androidBeta.hidden, true);

	const syncUiSrc = read('notes/sync-ui.js');
	const engineSrc = read('editor/engine.js');
	const gateSrc = engineSrc.slice(engineSrc.indexOf('function _rapierProFeatures()'), engineSrc.indexOf('function _rapierAnnouncementTarget()'));
	const overlay = new El('div'), body = new El('div', 'notes-sync-body'), close = new El('button', 'notes-sync-close'), heading = new El('h2', 'settings-section__title');
	overlay.append(heading, body, close);
	const ctx = vm.createContext({
		URL, URLSearchParams, DOMException, console, RapierProducts: pageProducts(), RapierPro,
		RapierNotesSyncSession: {
			WEB_SYNC_PRO: false, PROVIDERS: {github: {label: 'GitHub'}}, OTHER_PROVIDERS: ['github'],
			KEY_PLAIN_PROVIDERS: [], KEY_PLAIN_LABELS: {}, PLAIN_DETAIL: '',
			providerUsesSignIn: () => true, syncAvailability: () => ({ready: false, reason: 'soon'}),
			providerGate: () => ({ready: true, soon: false, reason: ''}), workspaceSignInAvailability: () => ({ready: false, reason: ''}),
			readSyncState: async () => ({}), createDeviceStorage: () => ({}), createRememberedDevice: () => ({}),
		},
		RapierStorage: {scope: ''},
		RapierPlatform: {environment: {id: 'web', ready: async () => {}}, pro: {supported: false, state: () => ({unlocked: false})}},
		location: {href: 'https://rapier.website/notes', hash: '', origin: 'https://rapier.website', protocol: 'https:', assign() {}},
		history: {replaceState() {}}, _rapierBootPathAndQuery: () => '/notes',
		navigator: {onLine: true, storage: {getDirectory: async () => ({})}},
		fetch: () => { throw new Error('unexpected'); },
		sessionStorage: {getItem: () => null, setItem() {}, removeItem() {}},
		document: {hidden: false, createElement: t => new El(t), querySelector: () => null, getElementById: id => id === 'notes-sync-overlay' ? overlay : null, addEventListener() {}},
		addEventListener() {}, setTimeout: () => 1, clearTimeout() {},
		_rapierNotesIsLocked: () => false, _rapierNotesReady: async () => {},
		_rapierNotesStore: {kind: async () => 'persistent', attach() {}, folder: {}},
		_rapierNotesFlush: async () => ({}), _rapierMutationStampIsCurrent: () => true, _rapierNotesStorageKind: async () => 'persistent',
		_rapierIsDirty: () => false, _rapierNotes: {current: 'Note.md', index: {notes: {}}},
		rapier: {document: {filename: 'Note.md'}}, _rapierNotesFolderChanged: async () => {},
		openDialog() {}, closeDialog() {}, renderSettings() {}, showToast() {},
		_rapierProgressOver: () => ({open: () => ({end() {}}), release() {}}),
	});
	ctx.window = ctx; ctx.top = ctx;
	vm.runInContext(gateSrc + '\n' + syncUiSrc + '\nglobalThis.ui = _rapierNotesSyncUi;', ctx);

	ctx.ui.open({others: false});
	for (let i = 0; i < 10; i++) await new Promise(setImmediate);
	assert.equal(heading.textContent, 'cloudflare beta');

	ctx.ui.open({others: true});
	for (let i = 0; i < 10; i++) await new Promise(setImmediate);
	assert.equal(heading.textContent, 'sync beta');
});
