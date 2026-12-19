// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const notes = readFileSync(new URL('../notes/notes.js', import.meta.url), 'utf8');
const slice = name => {
	const start = notes.indexOf('function ' + name + '(');
	assert.ok(start > 0, name + ' is in Notes');
	return notes.slice(start, notes.indexOf('\nfunction ', start + 1));
};
function mark({plain = null, conflicts = [], online = true}) {
	const button = {hidden: true, textContent: '', attributes: {}, setAttribute(name, value) { this.attributes[name] = value; }};
	const context = vm.createContext({JSON, Object, Set,
		_rapierNotes: {syncState: plain ? {plain} : {}, index: {conflicts}, surface: {querySelector: selector => selector === '[data-notes-act="sync-mark"]' ? button : null}},
		navigator: {onLine: online}});
	vm.runInContext(slice('_rapierNotesSyncMark') + '\n' + slice('_rapierNotesSyncMarkWear'), context);
	context._rapierNotesSyncMarkWear();
	return button.hidden ? '' : button.textContent;
}
const replica = value => ({provider: 'webdav', replica: {text: JSON.stringify({pending: {}, holds: {}, ...value})}});

test('settled sync, or no sync, shows nothing', () => {
	assert.equal(mark({}), '');
	assert.equal(mark({plain: replica({})}), '');
	assert.equal(mark({plain: replica({pending: {'A.md': {kind: 'put'}}})}), '', 'a change on its way while online is not news');
});

test('the mark says the one thing that needs the person', () => {
	assert.equal(mark({plain: replica({holds: {'A.md': 'auth'}})}), 'sign in to sync');
	const row = id => ({path: ['notes', id, 'text'], blockHash: id});
	assert.equal(mark({plain: replica({}), conflicts: [row('a')]}), '1 conflict');
	assert.equal(mark({plain: replica({}), conflicts: [row('a'), row('a'), row('b'), {...row('c'), resolvedBy: 'x'}]}), '2 conflicts');
	assert.equal(mark({plain: replica({pending: {'A.md': {kind: 'put'}}}), online: false}), 'offline, saved here');
	assert.equal(mark({plain: replica({holds: {'A.md': 'auth'}}), conflicts: [row('a')]}), 'sign in to sync', 'sign-in comes first');
});

test('the Notes head carries the mark and a tap opens the Sync sheet', () => {
	assert.match(notes, /dataset\.notesAct = 'sync-mark'/);
	assert.match(notes, /act === 'sync-mark'\) \{[^}]*_rapierNotesSyncUi[^}]*open\(/);
});
