// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import {PARTS} from './parts.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function checkSyncAndLiveInNotesPart({parts, html, notesDoorJs}) {
	const notesPart = parts.find(p => p.id === 'notes');
	if (!notesPart) return 'notes part missing';
	if (!notesPart.scripts.includes('editor/live.js')) return 'editor/live.js missing from notes part';
	if (!notesPart.scripts.includes('notes/sync-ui.js')) return 'notes/sync-ui.js missing from notes part';
	if (!notesPart.styles.includes('rapier-live-style')) return 'rapier-live-style missing from notes part';
	if (notesPart.globals?.RapierNotesSyncSession !== 'notes/sync-api.mjs') return 'RapierNotesSyncSession missing from notes part';

	if (/id="rapier-part-notes"/.test(html)) return 'rapier.html must not inline rapier-part-notes';
	if (/id="rapier-live-style"/.test(html)) return 'rapier.html must not inline rapier-live-style';
	if (/_rapierNotesSyncUi\b/.test(html)) return 'rapier.html must not carry Sync UI runtime code';
	if (!/(?:_rapierPartReady|RapierParts\.need)\(\s*['"]notes['"]/.test(notesDoorJs)) {
		return 'notes/door.js must fetch the notes part on demand';
	}
	return null;
}

test('Sync and Live code ride in the Notes part fetched on use and rapier.html carries none of it', async () => {
	const [html, notesDoorJs, editorPartsJs] = await Promise.all([
		readFile(resolve(repoRoot, 'rapier.html'), 'utf8'),
		readFile(resolve(repoRoot, 'notes/door.js'), 'utf8'),
		readFile(resolve(repoRoot, 'editor/parts.js'), 'utf8'),
	]);
	assert.equal(
		checkSyncAndLiveInNotesPart({parts: PARTS, html, notesDoorJs: notesDoorJs + '\n' + editorPartsJs}),
		null
	);
});

test('negative control: checkSyncAndLiveInNotesPart fails if Sync or Live leaks into rapier.html', () => {
	assert.match(
		checkSyncAndLiveInNotesPart({
			parts: PARTS,
			html: '<script>const x = _rapierNotesSyncUi;</script>',
			notesDoorJs: "_rapierPartReady('notes')",
		}) || '',
		/must not carry Sync UI/
	);
});
