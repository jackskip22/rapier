// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

function extractFn(source, name) {
	for (const marker of ['async function ' + name + '(', 'function ' + name + '(']) {
		const start = source.indexOf(marker);
		if (start < 0) continue;
		let depth = 0, i = source.indexOf('{', start);
		for (; i < source.length; i++) {
			if (source[i] === '{') depth++;
			else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
		}
	}
	throw new Error('function not found: ' + name);
}

test('platform.js, engine.js and notes.js wire noteDocument binding, copy-only Save as, accent Save note and Back to Notes', () => {
	const platform = readFileSync(new URL('../shell/platform.js', import.meta.url), 'utf8');
	const engine = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
	const notes = readFileSync(new URL('../notes/notes.js', import.meta.url), 'utf8');
	assert.match(platform, /noteDocument:\s*kept\.noteDocument === true/);
	assert.match(platform, /get noteDocument\(\)/);
	assert.match(notes, /function _rapierIsNoteDocument\(/);
	assert.match(notes, /settings-action-btn--note-save/);
	assert.match(engine, /noteDocSettings/);
	assert.match(engine, /copy-saved/);
});

test('tapping a document card via pointerup opens the full note-document editor instead of plain notes mode', async () => {
	const notes = readFileSync(new URL('../notes/notes.js', import.meta.url), 'utf8');
	const opened = [];
	const state = {
		drag: {id: 7, file: 'Field Handbook.md', card: {}, held: false, cancelled: false},
		selected: new Set(),
		index: {notes: {'Field Handbook.md': {id: 'doc-1', kind: 'document'}}},
		renderAfterDrag: false,
		query: '',
		swallowClick: 0,
	};
	const ctx = vm.createContext({
		_rapierNotes: state,
		_rapierNotesDropDrag: () => { state.drag = null; },
		_rapierNotesRender: () => {},
		_rapierNotesAddsToggle: () => {},
		_rapierNotesSearchToggle: () => {},
		_rapierNotesSelect: () => {},
		_rapierNotesLiftSnapshot: () => ({}),
		_rapierNotesOpenNote: async f => { opened.push(['note', f]); },
		_rapierNotesOpenDocument: async f => { opened.push(['document', f]); },
		performance: {now: () => 42},
	});
	vm.runInContext(extractFn(notes, '_rapierNotesPointerUp'), ctx);
	await ctx._rapierNotesPointerUp({pointerId: 7}, false);
	assert.deepEqual(opened, [['document', 'Field Handbook.md']]);
});
