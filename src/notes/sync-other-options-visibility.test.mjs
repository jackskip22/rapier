// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const notes = readFileSync(new URL('./notes.js', import.meta.url), 'utf8');
const start = notes.indexOf('function _rapierNotesSyncFacts()');
const wear = notes.indexOf('function _rapierNotesSyncBoxWear(b)');
const end = notes.indexOf('\nfunction ', wear + 1);
assert.ok(start > 0 && wear > start && end > wear);

function evalOtherHidden({app = false, native = app, syncState, loadRequest = null, inNotesPanel = true, syncShown = true}) {
	const other = {
		hidden: false,
		closest: sel => (inNotesPanel && sel === '#rapier-notes-settings-panel') ? {} : null,
	};
	const el = (tag, className, text = '') => ({
		tag, className, textContent: text, children: [], dataset: {}, style: {}, hidden: false,
		classList: {add() {}}, appendChild(c) { this.children.push(c); }, replaceChildren(...c) { this.children = c; },
	});
	const ctx = vm.createContext({
		location: {href: 'https://rapier.website/notes'},
		window: {top: null},
		_rapierNotesIsApp: () => app,
		_rapierNotes: {syncState, loadRequest},
		globalThis: {
			RapierPlatform: {environment: {native}},
			RapierNotesSyncSession: {PROVIDERS: {github: {label: 'GitHub'}}, KEY_PLAIN_LABELS: {webdav: 'WebDAV'}},
		},
		_rapierNotesEl: el,
		_rapierNotesSyncShown: () => syncShown,
		_rapierNotesBackupWhen: () => 'just now',
		_rapierNotesModel: () => ({clockWords: () => '9:00'}),
		document: {querySelectorAll: sel => sel.includes('.rapier-notes-sync-other') ? [other] : []},
	});
	ctx.window.top = ctx.window;
	vm.runInContext(notes.slice(start, end), ctx);
	ctx._rapierNotesSyncBoxWear(el('button', 'settings-action-btn'));
	return other.hidden;
}

test('OTHER SYNC OPTIONS shows while nothing is connected on web and Android, and hides before Notes state loads, while connected, or on non-Android native hosts', () => {
	const ui = readFileSync(new URL('../editor/ui.html', import.meta.url), 'utf8');
	assert.match(ui, /class="[^"]*rapier-notes-sync-other[^"]*"[^>]*hidden/);
	assert.equal(evalOtherHidden({app: false, syncState: undefined, inNotesPanel: true}), true);
	assert.equal(evalOtherHidden({app: false, syncState: undefined, inNotesPanel: false, loadRequest: null}), false);
	assert.equal(evalOtherHidden({app: false, syncState: {}}), false);
	assert.equal(evalOtherHidden({app: false, syncState: {plain: {provider: 'cloudflare', place: 'Rapier Notes'}}}), true);
	assert.equal(evalOtherHidden({app: false, syncState: {plain: {provider: 'webdav', place: 'Notes'}}}), true);
	assert.equal(evalOtherHidden({app: true, syncState: {}}), false);
	assert.equal(evalOtherHidden({app: false, native: true, syncState: {}}), true);
});
