// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('rapier-documents-live-in-notes-as-document-cards-notes-stays-the', () => {
	const notesJs = readFileSync(resolve(repo, 'notes/notes.js'), 'utf8');
	const notesCss = readFileSync(resolve(repo, 'editor/styles/rapier-notes.css'), 'utf8');
	const engineJs = readFileSync(resolve(repo, 'editor/engine.js'), 'utf8');

	assert.match(notesJs, /DOCUMENT/, 'Document cards render DOCUMENT top strip');
	assert.match(notesCss, /210\s*\/\s*297|rapier-notes-card--document/, 'Document cards shape to page / A4 ratio with dedicated document card frame');
	assert.match(notesCss, /body\.rapier-note-document\b[\s\S]*?--color-accent/, 'Note document editor uses accent color');
	assert.match(notesJs, /function _rapierNoteDocSettings\b[\s\S]*?s1\.textContent = 'Save'[\s\S]*?s2\.textContent = 'note'/, 'Save reads Save note with stacked spans');
	assert.match(notesJs, /if \(noteDoc && saveAsBtn\) \{\s*saveAsBtn\.hidden = false;\s*\}/, 'Save as is unhidden whenever a Note document is open on web and Android alike');
	assert.match(engineJs, /mode === 'saveas' && platform\?\.files\?\.noteDocument\?\.\(saveAuthority\)/, 'Save as exports standalone copy while keeping Note document bound to Notes and Sync');
});
