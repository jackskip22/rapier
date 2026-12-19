// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const notes = readFileSync(new URL('../notes/notes.js', import.meta.url), 'utf8');
const start = notes.indexOf('function _rapierNotesSyncFacts()'), wear = notes.indexOf('function _rapierNotesSyncBoxWear(b)');
const end = notes.indexOf('\nfunction ', wear + 1);
assert.ok(start > 0 && wear > start && end > wear, 'the sync box functions are where Notes keeps them');

function box({app, plain = null}) {
	const el = (tag, className, text = '') => ({tag, className, textContent: text, children: [], dataset: {}, style: {}, hidden: false,
		classList: {add(name) { this[name] = true; }, remove(name) { this[name] = false; }}, appendChild(child) { this.children.push(child); }, replaceChildren(...children) { this.children = children; }});
	const context = vm.createContext({
		_rapierNotesIsApp: () => app, _rapierNotes: {syncState: plain ? {plain} : {}}, globalThis: {RapierNotesSyncSession: {PROVIDERS: {github: {label: 'GitHub'}}, KEY_PLAIN_LABELS: {webdav: 'WebDAV'}}},
		_rapierNotesEl: el, _rapierNotesSyncShown: () => true, _rapierNotesBackupWhen: () => 'a time',
		_rapierNotesModel: () => ({clockWords: () => '9:00'}), document: {querySelectorAll: () => []}});
	vm.runInContext(notes.slice(start, end), context);
	const button = el('button', 'settings-action-btn');
	context._rapierNotesSyncBoxWear(button);
	box.last = button.classList;
	return button.children.map((child, index) => index ? child.textContent === 'not synced yet' ? 'not synced yet' : /^✓ synced \S/.test(child.textContent) ? 'a tick and a time' : child.textContent : child.textContent);
}

const wears = facts => { box(facts); return box.last; };

test('the app shows Sign in with Cloudflare before connecting and names Rapier Sync once connected', () => {
	assert.deepEqual(box({app: true}), ['sign in with cloudflare']);
	assert.deepEqual(box({app: true, plain: {provider: 'companion', syncedAt: 1764838800000}}), ['Rapier Sync', 'a tick and a time']);
	assert.deepEqual(box({app: true, plain: {provider: 'companion'}}), ['Rapier Sync', 'not synced yet']);
});

test('the website box names the service itself, with a tick and the time once synced (12 Dec 23:02, "It\'s just GitHub")', () => {
	assert.deepEqual(box({app: false}), ['sign in with cloudflare']);
	assert.deepEqual(box({app: false, plain: {provider: 'cloudflare', syncedAt: 1764838800000}}), ['Cloudflare', 'a tick and a time']);
	assert.deepEqual(box({app: false, plain: {provider: 'workspace', syncedAt: 1764838800000}}), ['your workspace', 'a tick and a time']);
	assert.deepEqual(box({app: false, plain: {provider: 'folder', syncedAt: 1764838800000}}), ['a folder', 'a tick and a time']);
	assert.deepEqual(box({app: false, plain: {provider: 'github', syncedAt: 1764838800000}}), ['GitHub', 'a tick and a time']);
	assert.deepEqual(box({app: false, plain: {provider: 'icloud', syncedAt: 1764838800000}}), ['Apple', 'a tick and a time']);
	assert.deepEqual(box({app: false, plain: {provider: 'onedrive'}}), ['Microsoft', 'not synced yet']);
	assert.deepEqual(box({app: false, plain: {provider: 'webdav', syncedAt: 1764838800000}}), ['WebDAV', 'a tick and a time']);
});

test('Cloudflare orange is for the Cloudflare route only: synced anywhere else, the box wears the accent color', () => {
	assert.equal(wears({app: false})['rapier-cloudflare'], true, 'sign in with cloudflare stays orange');
	assert.equal(wears({app: false, plain: {provider: 'cloudflare', syncedAt: 1}})['rapier-cloudflare'], true);
	for (const provider of ['github', 'icloud', 'onedrive', 'webdav', 'folder']) {
		const classes = wears({app: false, plain: {provider, syncedAt: 1}});
		assert.equal(classes['rapier-cloudflare'], false, provider + ' never wears the Cloudflare orange');
		assert.equal(classes['rapier-notes-sync--accent'], true, provider + ' wears the accent color');
	}
});
