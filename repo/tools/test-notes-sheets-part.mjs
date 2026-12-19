// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {PARTS, PART_IDS} from './parts.mjs';
import {NOTES_IMPORT_CHOICES} from '../notes/import.mjs';
import {seoDoorSections} from './seo-page.mjs';
import * as SyncApi from '../notes/sync-api.mjs';
import {functionSource} from './witnesses/_export-source-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

class El {
	constructor(tag) {
		this.tagName = String(tag).toUpperCase();
		this.children = [];
		this.attributes = {};
		this.dataset = {};
		this.listeners = {};
		this.className = '';
		this.id = '';
		this.type = '';
		this.inert = false;
		this.own = '';
		this.style = {};
		this.value = '';
		this.disabled = false;
	}
	set textContent(value) {
		this.own = String(value ?? '');
		this.children = [];
	}
	get textContent() {
		return this.own + this.children.map(child => typeof child === 'string' ? child : child.textContent).join('');
	}
	append(...nodes) {
		for (const item of nodes) this.children.push(typeof item === 'string' ? {tagName: '#TEXT', textContent: item, children: [], matches: () => false} : item);
	}
	appendChild(item) {
		this.append(item);
		return item;
	}
	replaceChildren(...nodes) {
		this.children = [];
		this.append(...nodes);
	}
	setAttribute(name, value) {
		const text = String(value);
		this.attributes[name] = text;
		if (name === 'id') this.id = text;
		if (name === 'class') this.className = text;
	}
	getAttribute(name) {
		if (name === 'id' && this.id) return this.id;
		if (name === 'class' && this.className) return this.className;
		return this.attributes[name] ?? null;
	}
	focus() {}
	removeAttribute(name) {
		delete this.attributes[name];
	}
	cloneNode(deep = false) {
		const copy = new El(this.tagName);
		copy.className = this.className;
		copy.id = this.id;
		copy.type = this.type;
		copy.inert = this.inert;
		copy.own = this.own;
		copy.attributes = {...this.attributes};
		copy.dataset = {...this.dataset};
		if (deep) copy.children = this.children.map(child => child.cloneNode ? child.cloneNode(true) : {...child});
		return copy;
	}
	addEventListener(type, fn) {
		(this.listeners[type] ||= []).push(fn);
	}
	matches(selector) {
		return selector.split(',').some(part => {
			const trimmed = part.trim();
			if (trimmed.startsWith('#')) return this.id === trimmed.slice(1);
			if (trimmed.startsWith('.')) return this.className.split(/\s+/).includes(trimmed.slice(1));
			return this.tagName === trimmed.toUpperCase();
		});
	}
	querySelectorAll(selector) {
		const out = [];
		const walk = node => {
			for (const child of node.children || []) {
				if (child.matches?.(selector)) out.push(child);
				walk(child);
			}
		};
		walk(this);
		return out;
	}
	querySelector(selector) {
		return this.querySelectorAll(selector)[0] || null;
	}
}

test('editor/ui.html drops Notes import and Sync sheets while keeping note controls', () => {
	const ui = fs.readFileSync(path.join(ROOT, 'editor/ui.html'), 'utf8');
	for (const removed of ['notes-import-overlay', 'notes-sync-overlay', 'notes-import-pick', 'notes-import-close', 'notes-sync-close', 'notes-import-choices']) {
		assert.equal(ui.includes(removed), false, 'editor/ui.html must not carry ' + removed);
	}
	for (const kept of ['btn-notes-back', 'btn-notes-pin', 'btn-notes-remind', 'btn-notes-plus', 'btn-notes-kebab', 'settings-notes-section']) {
		assert.equal(ui.includes(kept), true, 'editor/ui.html keeps ' + kept);
	}
});

test('NOTES_IMPORT_CHOICES lives in the existing notes part and feeds /notes SEO guides', () => {
	assert.equal(PART_IDS.includes('notes'), true);
	const notesPart = PARTS.find(part => part.id === 'notes');
	assert.ok(notesPart);
	assert.equal(notesPart.fetched, undefined);
	assert.equal(notesPart.globals.RapierNotesImport, 'notes/import.mjs');
	assert.equal(notesPart.scripts.includes('notes/notes.js'), true);
	assert.equal(notesPart.scripts.includes('notes/sync-ui.js'), true);

	assert.equal(Object.isFrozen(NOTES_IMPORT_CHOICES), true);
	assert.equal(NOTES_IMPORT_CHOICES.length, 24);
	assert.equal(NOTES_IMPORT_CHOICES[0][0], 'keep');
	assert.equal(NOTES_IMPORT_CHOICES.at(-1)[0], 'any');

	const engine = fs.readFileSync(path.join(ROOT, 'editor/engine.js'), 'utf8');
	const ui = fs.readFileSync(path.join(ROOT, 'editor/ui.html'), 'utf8');
	const sections = seoDoorSections(engine, ui);
	const headings = [...sections['/notes'].matchAll(/<h3>Import from ([^<]+)<\/h3>/g)].map(m => m[1]);
	assert.equal(headings.length, 21);
	assert.equal(headings[0], 'Google Keep');
	assert.equal(headings.at(-1), 'Samsung Notes');
});

test('Notes part constructs identical Import and Sync overlays on first open', async () => {
	const body = new El('body');
	const embedClose = new El('button');
	embedClose.id = 'btn-embed-close';
	const closeSvg = new El('svg');
	closeSvg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
	closeSvg.setAttribute('viewBox', '0 0 24 24');
	closeSvg.setAttribute('fill', 'none');
	closeSvg.setAttribute('stroke', 'currentColor');
	closeSvg.setAttribute('stroke-width', '2');
	closeSvg.setAttribute('stroke-linecap', 'round');
	closeSvg.setAttribute('stroke-linejoin', 'round');
	const lineA = new El('line');
	lineA.setAttribute('x1', '18'); lineA.setAttribute('y1', '6'); lineA.setAttribute('x2', '6'); lineA.setAttribute('y2', '18');
	const lineB = new El('line');
	lineB.setAttribute('x1', '6'); lineB.setAttribute('y1', '6'); lineB.setAttribute('x2', '18'); lineB.setAttribute('y2', '18');
	closeSvg.append(lineA, lineB);
	embedClose.appendChild(closeSvg);
	body.appendChild(embedClose);

	const doc = {
		hidden: false,
		body,
		createElement: tag => new El(tag),
		createElementNS: (_ns, tag) => new El(tag),
		getElementById: id => body.querySelector('#' + id),
		querySelector: sel => body.querySelector(sel),
		addEventListener() {},
	};

	const opened = [];
	const context = vm.createContext({
		console, URL, URLSearchParams, DOMException, crypto: webcrypto,
		document: doc,
		navigator: {onLine: true},
		location: {href: 'https://rapier.website/notes', hash: '', protocol: 'https:', origin: 'https://rapier.website', assign() {}},
		history: {replaceState() {}},
		sessionStorage: {getItem: () => null, setItem() {}, removeItem() {}},
		addEventListener() {},
		removeEventListener() {},
		setTimeout: () => 1,
		clearTimeout() {},
		openDialog: el => { opened.push(el.id); },
		closeDialog() {},
		showToast() {},
		renderSettings() {},
		RapierNotesImport: {NOTES_IMPORT_CHOICES},
		RapierStorage: {scope: ''},
		RapierNotesSyncSession: {...SyncApi, createDeviceStorage: () => ({read: async () => null, write: async () => {}, remove: async () => {}}) },
		RapierPlatform: {environment: {id: 'web'}, host: {}},
		_rapierProgressOver: () => ({open: () => ({set() {}, end() {}}), release() {}}),
		_rapierNotesReady: async () => {},
		_rapierNotesStore: {kind: async () => 'persistent', folder: {read: async () => null, list: async () => [], write: async () => {}, remove: async () => {}}},
		_rapierNotesFlush: async () => ({}),
		_rapierMutationStampIsCurrent: () => true,
		_rapierNotesStorageKind: async () => 'persistent',
		_rapierIsDirty: () => false,
		_rapierNotes: {current: null},
		rapier: {document: {filename: ''}},
		_rapierNotesFolderChanged: async () => {},
		_rapierNotesBackup: async () => {},
		_rapierBootPathAndQuery: () => '/',
		_rapierNotesImportClose() {},
	});
	context.window = context;
	context.window.top = context;
	context.globalThis = context;

	const helperNames = ['_rapierNotesEl', '_rapierNotesGlyph', '_rapierNotesSheetCloseSvg', '_rapierNotesInfoBtn', '_rapierNotesIsLocked', '_rapierNotesImportOverlay', '_rapierNotesImport'];
	const notesSlice = [
		'const RAPIER_NOTES_EDITOR_GLYPHS = {close: "btn-embed-close"};',
		'const RAPIER_NOTES_TABLE_GLYPHS = {};',
		'const RAPIER_NOTES_ICONS = {};',
		'function _rapierNotesIcon() { return document.createElementNS("http://www.w3.org/2000/svg", "svg"); }',
		...helperNames.map(name => functionSource(ROOT, 'notes/notes.js', name)),
		fs.readFileSync(path.join(ROOT, 'notes/sync-ui.js'), 'utf8'),
		'globalThis.__test = {_rapierNotesImport, _rapierNotesSyncUi};',
	].join('\n');

	vm.runInContext(notesSlice, context, {filename: 'notes-sheets-test.js'});
	assert.equal(doc.getElementById('notes-import-overlay'), null);
	assert.equal(doc.getElementById('notes-sync-overlay'), null);

	await context.__test._rapierNotesImport();
	const importOverlay = doc.getElementById('notes-import-overlay');
	assert.ok(importOverlay);
	assert.equal(importOverlay.getAttribute('role'), 'dialog');
	assert.equal(importOverlay.getAttribute('aria-labelledby'), 'notes-import-title');
	const rows = importOverlay.querySelectorAll('.export-choice--compact');
	assert.equal(rows.length, 24);
	assert.equal(rows[0].dataset.action, 'notes-import-pick');
	assert.equal(rows[0].dataset.value, 'keep');
	const importClose = importOverlay.querySelector('.navigator-close');
	assert.equal(importClose.getAttribute('aria-label'), 'close import');
	assert.equal(importClose.querySelector('svg')?.getAttribute('width'), '22');

	context.__test._rapierNotesSyncUi.open();
	const syncOverlay = doc.getElementById('notes-sync-overlay');
	assert.ok(syncOverlay);
	assert.equal(syncOverlay.getAttribute('role'), 'dialog');
	assert.equal(syncOverlay.getAttribute('aria-labelledby'), 'notes-sync-title');
	const infoBtn = syncOverlay.querySelector('.settings-info-btn');
	assert.equal(infoBtn.dataset.action, 'information');
	assert.equal(infoBtn.dataset.value, 'sync');
	assert.equal(infoBtn.getAttribute('aria-label'), 'about sync');
	const syncClose = syncOverlay.querySelector('.notes-sync-close');
	assert.equal(syncClose.getAttribute('aria-label'), 'close sync choices');
	assert.equal(syncClose.querySelector('svg')?.getAttribute('width'), '22');
	assert.deepEqual(opened, ['notes-import-overlay', 'notes-sync-overlay']);
});

test('built rapier.html keeps inline parts empty while saved copies carry rapier-part-notes', () => {
	const page = fs.readFileSync(path.join(ROOT, 'rapier.html'), 'utf8');
	assert.deepEqual(page.match(/id="rapier-part-[a-z0-9-]*"/g) || [], []);
	const savedPath = path.join(ROOT, 'dist/chatgpt/rapier.html');
	if (fs.existsSync(savedPath)) {
		const saved = fs.readFileSync(savedPath, 'utf8');
		assert.equal(saved.includes('id="rapier-part-notes"'), true);
	}
});
