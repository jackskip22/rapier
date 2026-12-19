// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import test from 'node:test';
import {PARTS} from './parts.mjs';

test('Sync and Live collaboration code ride in the notes deferred part rather than the core page', () => {
	const notesPart = PARTS.find(p => p.id === 'notes');
	assert.ok(notesPart);
	for (const script of ['editor/live.js', 'notes/notes.js', 'notes/sync-ui.js']) {
		assert.ok(notesPart.scripts.includes(script), script);
	}
	assert.equal(notesPart.globals.RapierNotesSyncSession, 'notes/sync-api.mjs');
	assert.ok(notesPart.styles.includes('rapier-notes-style'));
	assert.ok(notesPart.styles.includes('rapier-live-style'));
	for (const other of PARTS.filter(p => p.id !== 'notes')) {
		for (const script of ['editor/live.js', 'notes/sync-ui.js']) {
			assert.ok(!other.scripts?.includes(script), other.id);
		}
	}
	const rapierHtml = new URL('../rapier.html', import.meta.url);
	if (existsSync(rapierHtml)) {
		assert.doesNotMatch(readFileSync(rapierHtml, 'utf8'), /id="rapier-part-notes"/);
	}
});
