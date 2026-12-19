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

class Node {
	constructor(tag, text = '') { this.tagName = tag.toUpperCase(); this.children = []; this.text = text; this.dataset = {}; this.style = {}; this.attributes = {}; this.listeners = []; this.disabled = false; this.isConnected = true; this.className = ''; }
	get textContent() { return this.text + this.children.map(child => child.textContent).join(''); }
	set textContent(value) { this.text = String(value); this.children = []; }
	append(...nodes) { this.children.push(...nodes); }
	setAttribute(name, value) { this.attributes[name] = String(value); }
	addEventListener(type, fn) { this.listeners.push(fn); }
	remove() { this.isConnected = false; }
	querySelectorAll(selector) { const tag = selector.toUpperCase(); return this.children.flatMap(child => [...(child.tagName === tag ? [child] : []), ...child.querySelectorAll(selector)]); }
	async click() { for (const fn of this.listeners) await fn(); }
}

function world({conflicts, rows}) {
	const inserted = [], kept = [], toasts = [];
	const blocks = new Node('div'); blocks.parentNode = {insertBefore: node => inserted.push(node)};
	const context = vm.createContext({
		_rapierNotes: {mode: true, current: 'Trip.md', open: false, index: {notes: {'Trip.md': {id: 'n-trip'}}, conflicts: rows}},
		_rapierNotesEl: (tag, className, text) => { const node = new Node(tag, text ?? ''); node.className = className || ''; return node; },
		_rapierNotesSyncUi: {noteConflicts: async () => conflicts, keepVersion: async (row, index) => { kept.push([row, index]); }},
		showToast: (words, kind) => toasts.push([words, kind]),
		document: {getElementById: id => id === 'editor-blocks' ? blocks : null, createTextNode: text => new Node('#text', text)},
		Uint32Array, String, Math, Array, Object});
	vm.runInContext(slice('_rapierNotesConflictWords') + '\n' + slice('_rapierNotesConflictPaint'), context);
	return {context, inserted, kept, toasts};
}
const settle = () => new Promise(setImmediate);
const TRIP = {file: 'Trip.md', id: 'n-trip', conflict: {variants: [{device: 'phone', text: 'the quick brown fox'}, {device: 'laptop', text: 'the slow brown fox'}]}};
const ROW = {path: ['notes', 'n-trip', 'text'], blockHash: 'h1'};

test('the words that differ are marked, the rest is plain', () => {
	const {context} = world({conflicts: [], rows: []});
	assert.deepEqual(JSON.parse(JSON.stringify(context._rapierNotesConflictWords('the quick brown fox', 'the slow brown fox'))),
		[['the ', false], ['quick', true], [' brown fox', false]]);
	assert.deepEqual(JSON.parse(JSON.stringify(context._rapierNotesConflictWords('same words', 'same words'))), [['same words', false]]);
});

test('an open note with a conflict shows one card that names each version and keeps the one tapped', async () => {
	const w = world({conflicts: [TRIP], rows: [ROW]});
	w.context._rapierNotesConflictPaint(); await settle();
	assert.equal(w.inserted.length, 1, "one card, before the note's words");
	const card = w.inserted[0];
	assert.match(card.textContent, /version from phone/); assert.match(card.textContent, /version from laptop/);
	assert.deepEqual(card.querySelectorAll('mark').map(mark => mark.textContent), ['quick', 'slow']);
	w.context._rapierNotesConflictPaint(); await settle();
	assert.equal(w.inserted.length, 1, 'a repaint keeps the same card');
	const buttons = card.querySelectorAll('button');
	assert.equal(buttons.length, 2);
	await buttons[1].click();
	assert.deepEqual(w.kept.map(([row, index]) => [row.file, index]), [['Trip.md', 1]]);
	assert.equal(card.isConnected, false, 'the card goes once a version is kept');
});

test('a note without a conflict, or a resolved one, shows no card', async () => {
	for (const rows of [[], [{...ROW, resolvedBy: 'act-1'}], [{...ROW, path: ['notes', 'other', 'text']}]]) {
		const w = world({conflicts: [TRIP], rows});
		w.context._rapierNotesConflictPaint(); await settle();
		assert.equal(w.inserted.length, 0, JSON.stringify(rows));
	}
});
