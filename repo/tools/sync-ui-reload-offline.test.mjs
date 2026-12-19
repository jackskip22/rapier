// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

import {declarations} from './check-satellite-support.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');

test('_rapierNotesFolderChanged queues a follow-up reload when called while an earlier reload is still awaiting _rapierNotesLoad', async () => {
	const notesSrc = readFileSync(join(repoRoot, 'notes/notes.js'), 'utf8');
	const code = declarations(notesSrc, ['_rapierNotesFolderChanged']);
	let diskVersion = 1, loadsStarted = 0, releaseFirstLoad = null;
	const firstLoadGate = new Promise(r => { releaseFirstLoad = r; });
	let conflictPainted = 0;

	const context = vm.createContext({
		console,
		_rapierNotes: {
			reloading: null,
			currentProof: null,
			savedReceipt: null,
			seenVersion: 0,
			index: {notes: {}},
			open: false,
		},
		async _rapierNotesLoad() {
			const callNum = ++loadsStarted;
			const snap = diskVersion;
			if (callNum === 1) await firstLoadGate;
			context._rapierNotes.seenVersion = snap;
		},
		async _rapierNotesAdoptStored() {},
		_rapierNotesRender() {},
		_rapierNotesConflictPaint() { conflictPainted++; },
		_rapierNotesIndexingBegin() {},
	});

	const fn = vm.runInContext(code + '\n;_rapierNotesFolderChanged;', context);
	const p1 = fn();
	diskVersion = 2;
	const p2 = fn();
	releaseFirstLoad();
	await Promise.all([p1, p2]);

	assert.equal(context._rapierNotes.seenVersion, 2, 'concurrent invalidation runs a follow-up load instead of dropping version 2');
	assert.equal(loadsStarted, 2);
	assert.equal(conflictPainted, 1);
});

test('offline Sync press opens sheet when Sync is connected or local folder picker is available, and offline mark skips local folder provider', () => {
	const notesSrc = readFileSync(join(repoRoot, 'notes/notes.js'), 'utf8');
	const code = declarations(notesSrc, ['_rapierNotesSyncPress', '_rapierNotesSyncMark']);

	const toasts = [], opened = [];
	const context = vm.createContext({
		JSON, Object, Set,
		navigator: {onLine: false},
		window: {},
		_rapierNotes: {
			syncState: {},
			index: {conflicts: []},
		},
		_rapierNotesIsLocked: () => false,
		_rapierNotesIsApp: () => false,
		_rapierUi: {refs: {settingsOverlay: null}},
		closeDialog() {},
		showToast(msg) { toasts.push(msg); },
		_rapierCfToggle(opts) { opened.push(opts || {}); },
	});
	context.window = context;

	const {press, mark} = vm.runInContext(code + '\n;({press: _rapierNotesSyncPress, mark: _rapierNotesSyncMark});', context);

	press({});
	assert.equal(toasts.length, 1);
	assert.equal(opened.length, 0);

	context._rapierNotes.syncState = {
		plain: {
			provider: 'webdav',
			replica: {text: JSON.stringify({pending: {'Note.md': {id: '1'}}, holds: {}})},
		},
	};
	press({});
	assert.equal(opened.length, 1, 'connected Sync opens sheet even while offline');
	assert.equal(mark(), 'offline, saved here');

	context._rapierNotes.syncState = {
		plain: {
			provider: 'folder',
			replica: {text: JSON.stringify({pending: {'Note.md': {id: '1'}}, holds: {}})},
		},
	};
	assert.equal(mark(), '', 'local folder provider does not show offline network mark');

	context._rapierNotes.syncState = {};
	context.showDirectoryPicker = async () => ({});
	press({others: true});
	assert.equal(opened.length, 2, 'other storage opens offline when showDirectoryPicker is available');
});
