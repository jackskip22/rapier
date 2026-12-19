// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {owned, edit} from './witnesses/_notes-rig.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import * as SyncDevice from '../notes/sync-device.mjs';

const td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const error = code => Object.assign(new Error(code), {code});

function remote(place = 'labels:store') {
	const data = new Map();
	let serial = 0;
	const replace = (path, value) => { const rev = String(++serial); data.set(path, {bytes: value.slice(), rev}); return {rev}; };
	const view = prefix => ({
		place,
		area: name => view(prefix + name + '/'),
		list: async () => [...data].filter(([name]) => name.startsWith(prefix) && !name.slice(prefix.length).includes('/')).map(([name, row]) => ({name: name.slice(prefix.length), rev: row.rev, size: row.bytes.length})),
		get: async name => { const row = data.get(prefix + name); return row ? {...row, bytes: row.bytes.slice()} : null; },
		put: async (name, value, condition = {}) => {
			const old = data.get(prefix + name);
			if (condition.ifAbsent ? old : !old || old.rev !== condition.ifRev) throw error('conflict');
			return replace(prefix + name, value);
		},
		remove: async (name, condition = {}) => {
			const old = data.get(prefix + name);
			if (old && old.rev !== condition.ifRev) throw error('conflict');
			return data.delete(prefix + name);
		},
	});
	return {store: view(''), data, replace};
}

class DomNode {
	constructor(tag, text = '') {
		this.tagName = tag.toUpperCase();
		this.children = [];
		this.text = text;
		this.dataset = {};
		this.style = {};
		this.attributes = {};
		this.listeners = [];
		this.disabled = false;
		this.isConnected = true;
		this.className = '';
	}
	get textContent() { return this.text + this.children.map(c => c.textContent).join(''); }
	set textContent(v) { this.text = String(v); this.children = []; }
	append(...nodes) { this.children.push(...nodes); }
	setAttribute(k, v) { this.attributes[k] = String(v); }
	addEventListener(_t, fn) { this.listeners.push(fn); }
	remove() { this.isConnected = false; }
	querySelectorAll(sel) {
		const tag = sel.toUpperCase();
		return this.children.flatMap(c => [...(c.tagName === tag ? [c] : []), ...c.querySelectorAll(sel)]);
	}
}

test('deviceLabel emits only coarse platform and browser names without model numbers, versions or identifiers', () => {
	assert.equal(typeof SyncDevice.deviceLabel, 'function');
	assert.equal(
		SyncDevice.deviceLabel({android: true, userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 8 Pro Build/AP31.240617.009) AppleWebKit/537.36 Mobile'}),
		'Android phone',
	);
	assert.equal(
		SyncDevice.deviceLabel({userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-S928B) AppleWebKit/537.36 Chrome/131.0.6778.81 Mobile Safari/537.36'}),
		'Android phone',
	);
	assert.equal(
		SyncDevice.deviceLabel({userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel Tablet) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'}),
		'Android tablet',
	);
	assert.equal(
		SyncDevice.deviceLabel({userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.70'}),
		'Windows, Edge',
	);
	assert.equal(
		SyncDevice.deviceLabel({native: true, platform: 'Win32', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/131.0'}),
		'Windows',
	);
	assert.equal(
		SyncDevice.deviceLabel({userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7_1) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15'}),
		'Mac, Safari',
	);
	assert.equal(
		SyncDevice.deviceLabel({userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0'}),
		'Linux, Firefox',
	);
});

test('conflicting note edits display coarse device labels and local clock times instead of raw device IDs or files', async t => {
	const baseDay = new Date(2026, 11, 7, 14, 0, 0, 0).getTime();
	const phoneTime = new Date(2026, 11, 7, 14, 22, 0, 0).getTime();
	const deskTime = new Date(2026, 11, 7, 14, 19, 0, 0).getTime();
	const viewNow = new Date(2026, 11, 7, 15, 0, 0, 0).getTime();

	const cloud = remote();
	const phone = owned('lbl-phone', {clock: () => phoneTime});
	const desk = owned('lbl-desk', {clock: () => deskTime});
	t.after(async () => { await phone.folder.close(); await desk.folder.close(); });

	const phoneId = 'dev-9f81a2c4b001';
	const deskId = 'dev-3b77e019c882';

	await phone.folder.create('# Packing\n\nBring rain jacket.\n', 'Packing.md');
	let tickPhone = baseDay;
	let tickDesk = baseDay + 500;
	const sPhone = createPlainSession({
		folder: phone.folder, store: cloud.store, provider: 'webdav', place: 'Notes',
		device: phoneId, deviceLabel: 'Android phone', now: () => (tickPhone += 1000),
	});
	const sDesk = createPlainSession({
		folder: desk.folder, store: cloud.store, provider: 'webdav', place: 'Notes',
		device: deskId, deviceLabel: 'Windows, Edge', now: () => (tickDesk += 1000),
	});
	await sPhone.connect();
	await sDesk.connect();

	await sPhone.syncNow();
	const cardsRevAfterPhone = cloud.data.get('.rapier-cards.json').rev;
	await sDesk.syncNow();
	assert.equal(
		cloud.data.get('.rapier-cards.json').rev,
		cardsRevAfterPhone,
		'a read-only pull by a second device must not spuriously rewrite .rapier-cards.json just to register its device label',
	);

	tickPhone = phoneTime;
	await edit(phone, '# Packing\n\nBring light poncho.\n', 'Packing.md');
	await sPhone.syncNow();

	tickDesk = deskTime;
	await edit(desk, '# Packing\n\nBring heavy coat.\n', 'Packing.md');
	await sDesk.syncNow();
	await sPhone.syncNow();

	const cards = JSON.parse(td.decode(cloud.data.get('.rapier-cards.json').bytes));
	assert.equal(cards.devices[phoneId].label, 'Android phone');
	assert.equal(cards.devices[deskId].label, 'Windows, Edge');

	const found = await sDesk.conflicts();
	assert.equal(found.length, 1);

	const notesSrc = readFileSync(new URL('../notes/notes.js', import.meta.url), 'utf8');
	const slice = name => {
		const start = notesSrc.indexOf('function ' + name + '(');
		return notesSrc.slice(start, notesSrc.indexOf('\nfunction ', start + 1));
	};
	const inserted = [];
	const blocks = new DomNode('div');
	blocks.parentNode = {insertBefore: node => inserted.push(node)};
	const deskIdx = (await desk.folder.read()).index;
	const ctx = vm.createContext({
		_rapierNotes: {mode: true, current: 'Packing.md', open: false, index: deskIdx},
		_rapierNotesEl: (tag, cls, txt) => { const n = new DomNode(tag, txt ?? ''); n.className = cls || ''; return n; },
		_rapierNotesSyncUi: {
			noteConflicts: async () => found,
			conflictFrom: (variant, file) => SyncDevice.formatConflictSource(variant.device, {
				file, cards, ownDevice: deskId, ownLabel: 'Windows, Edge', now: viewNow,
			}),
			keepVersion: async () => {},
		},
		showToast: () => {},
		document: {getElementById: id => id === 'editor-blocks' ? blocks : null, createTextNode: txt => new DomNode('#text', txt)},
		Uint32Array, String, Math, Array, Object,
	});
	vm.runInContext(slice('_rapierNotesConflictWords') + '\n' + slice('_rapierNotesConflictPaint'), ctx);
	ctx._rapierNotesConflictPaint();
	await new Promise(setImmediate);

	assert.equal(inserted.length, 1);
	const rendered = inserted[0].textContent;
	assert.match(rendered, /version from Android phone, today 14:22/);
	assert.match(rendered, /version from Windows, Edge, today 14:19/);
	assert.equal(rendered.includes(phoneId), false);
	assert.equal(rendered.includes(deskId), false);
	assert.equal(rendered.includes('version from files'), false);

	assert.equal(SyncDevice.formatConflictSource('files', {file: 'Packing.md', cards, ownDevice: deskId, now: viewNow}), 'another device');
	assert.equal(SyncDevice.formatConflictSource('dev-unknown-999', {file: 'Packing.md', cards, ownDevice: deskId, now: viewNow}), 'another device');
});

test('media conflict choices resolve coarse device provenance and time for both copies', async t => {
	const phoneTime = new Date(2026, 11, 7, 14, 22, 0, 0).getTime();
	const deskTime = new Date(2026, 11, 7, 14, 19, 0, 0).getTime();
	const cloud = remote();
	const phone = owned('media-lbl-phone', {clock: () => phoneTime});
	const desk = owned('media-lbl-desk', {clock: () => deskTime});
	t.after(async () => { await phone.folder.close(); await desk.folder.close(); });

	const sPhone = createPlainSession({
		folder: phone.folder, store: cloud.store, provider: 'webdav', place: 'Notes',
		device: 'dev-phone-1', deviceLabel: 'Android phone', now: () => phoneTime,
	});
	const sDesk = createPlainSession({
		folder: desk.folder, store: cloud.store, provider: 'webdav', place: 'Notes',
		device: 'dev-desk-1', deviceLabel: 'Windows, Edge', now: () => deskTime,
	});
	await sPhone.connect();
	await sDesk.connect();

	await phone.folder.createAttachment('map.png', Uint8Array.of(1, 2, 3, 4), {exact: true});
	await phone.folder.create('# Map\n\n![Map](attachments/map.png)\n', 'Map.md');
	await desk.folder.createAttachment('map.png', Uint8Array.of(9, 8, 7, 6, 5), {exact: true});
	await desk.folder.create('# Map\n\n![Map](attachments/map.png)\n', 'Map.md');

	await sPhone.syncNow();
	await sDesk.syncNow();

	const deskIdx = (await desk.folder.read()).index;
	const choice = await sDesk.mediaChoice({file: 'Map.md', id: deskIdx.notes['Map.md'].id, path: 'attachments/map.png'});
	assert.equal(choice.localFrom, 'Windows, Edge');
	assert.equal(choice.remoteFrom, 'Android phone');
	assert.equal(choice.localAt, deskTime);
	assert.equal(choice.remoteAt, phoneTime);
});
