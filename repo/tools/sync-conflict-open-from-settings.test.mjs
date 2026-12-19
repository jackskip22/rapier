// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {functionSource, SOURCE_ROOT} from './witnesses/_export-source-lib.mjs';

test('opening a conflict note from Sync over Notes settings closes the Notes settings modal so the editor is not left inert', () => {
	const openModals = new Set();
	const editorContainer = {inert: false};
	const syncIsolation = () => { editorContainer.inert = openModals.size > 0; };

	const settingsEl = {
		classList: {
			contains: name => name === 'open' && openModals.has(settingsEl),
		},
		querySelector: () => ({replaceChildren() {}, append() {}}),
	};
	const jumpEl = {
		classList: {
			contains: name => name === 'open' && openModals.has(jumpEl),
		},
	};
	const menuBtn = {
		attrs: {},
		setAttribute(k, v) { this.attrs[k] = v; },
	};
	const surface = {
		hidden: false,
		classList: {add() {}, remove() {}},
		style: {setProperty() {}, removeProperty() {}},
		querySelector: sel => sel === '[data-notes-act="menu"]' ? menuBtn : null,
	};

	const ctx = vm.createContext({
		_rapierNotes: {
			open: true,
			mode: true,
			surface,
			settingsEl,
			jumpEl,
			reorder: false,
			captureToken: null,
			androidRestoreSessions: [],
			remindTimer: 0,
			remindQueue: [],
			opened: new Set(),
		},
		_rapierNotesBorrowed: {nodes: null, marks: null},
		_rapierNotesPopup() {},
		_rapierNotesSnackHide() {},
		_rapierNotesSettingsPaint() {},
		_rapierNotesStorageAnswer: async () => {},
		_rapierNotesJumpOpen(on) { if (!on) { openModals.delete(jumpEl); syncIsolation(); } },
		_rapierNotesMode() {},
		_rapierNotesReorderOn() {},
		_rapierNotesAddsToggle() {},
		_rapierNotesCloseSheet() {},
		_rapierNotesStill: () => true,
		_rapierNotesHeadPaint() {},
		_rapierNotesFence() {},
		_rapierNotesHistory() {},
		_rapierNotesRemindSync() {},
		openDialog(overlay) { openModals.add(overlay); syncIsolation(); },
		closeDialog(overlay) { openModals.delete(overlay); syncIsolation(); },
		document: {
			body: {classList: {remove() {}}},
			getElementById: () => null,
		},
		setTimeout: () => 0,
		clearInterval() {},
		JSON,
	});
	ctx.globalThis = ctx;

	const code = [
		functionSource(SOURCE_ROOT, 'notes/notes.js', '_rapierNotesSettingsGiveBack'),
		functionSource(SOURCE_ROOT, 'notes/notes.js', '_rapierNotesSettingsOpen'),
		functionSource(SOURCE_ROOT, 'notes/notes.js', '_rapierNotesSettingsIsOpen'),
		functionSource(SOURCE_ROOT, 'notes/notes.js', '_rapierNotesClose'),
	].join('\n');
	vm.runInContext(code, ctx, {filename: 'notes/notes.js'});

	ctx._rapierNotesSettingsOpen(true);
	assert.equal(ctx._rapierNotesSettingsIsOpen(), true);
	assert.equal(editorContainer.inert, true);

	ctx._rapierNotesClose(false, true);
	assert.equal(surface.hidden, true);
	assert.equal(ctx._rapierNotesSettingsIsOpen(), false, 'Notes settings dialog must close when transitioning into a note');
	assert.equal(editorContainer.inert, false, 'editor container and conflict buttons must not remain inert after opening a note');
});
