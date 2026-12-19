// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as DocSettings from '../spec/document-settings.mjs';
import * as MarkdownSpec from '../agent/markdown-spec.mjs';
import * as Model from '../notes/model.mjs';

const notesSource = readFileSync(new URL('../notes/notes.js', import.meta.url), 'utf8');

function extractFn(name) {
	const marker = 'function ' + name + '(';
	const start = notesSource.indexOf(marker);
	assert.ok(start >= 0, 'expected function ' + name + ' in notes/notes.js');
	let depth = 0, i = notesSource.indexOf('{', start);
	for (; i < notesSource.length; i++) {
		if (notesSource[i] === '{') depth++;
		else if (notesSource[i] === '}' && --depth === 0) return notesSource.slice(start, i + 1);
	}
	throw new Error('unclosed function ' + name);
}

test('document card spec uses exact page dimensions for page-mode documents and A4 for plain Markdown', () => {
	const ctx = vm.createContext({RapierMarkdownSpec: DocSettings, String, Number, Math, Boolean, RegExp, Object, Array});
	vm.runInContext(extractFn('_rapierNotesDocSpec'), ctx);

	const plain = ctx._rapierNotesDocSpec('# Plain note\n\nJust paragraphs.\n');
	assert.equal(plain.pageMode, false);
	assert.equal(plain.width, 11906);
	assert.equal(plain.height, 16838);

	const letterPage = ctx._rapierNotesDocSpec('---\ntemplate: page\n---\n\n# Page mode default\n');
	assert.equal(letterPage.pageMode, true);
	assert.equal(letterPage.width, 12240);
	assert.equal(letterPage.height, 15840);

	const a5Page = ctx._rapierNotesDocSpec('---\ntemplate: page\npapersize: a5\n---\n\n# Booklet\n');
	assert.equal(a5Page.pageMode, true);
	assert.equal(a5Page.width, 8391);
	assert.equal(a5Page.height, 11906);

	const borderPage = ctx._rapierNotesDocSpec('![border](image-1)\n<!-- rapier:image wrap=behind x=0 y=0 w=1 h=1 lock=on -->\n\n# Framed\n');
	assert.equal(borderPage.pageMode, true);
	assert.equal(borderPage.width, 12240);
	assert.equal(borderPage.height, 15840);

	const builtCtx = vm.createContext({RapierMarkdownSpec: MarkdownSpec, String, Number, Math, Boolean, RegExp, Object, Array});
	vm.runInContext(extractFn('_rapierNotesDocSpec'), builtCtx);
	const builtA5 = builtCtx._rapierNotesDocSpec('---\ntemplate: page\npapersize: a5\n---\n\n# Booklet\n');
	assert.equal(builtA5.pageMode, true);
	assert.equal(builtA5.width, 8391);
	assert.equal(builtA5.height, 11906);
});

test('document card DOM renders DOCUMENT strip, exact aspect-ratio, and hits in-memory per-theme thumbnail cache without recapture on scroll', async () => {
	let light = false, invert = true, readThumbCalls = 0;
	class El {
		constructor(tag, cls = '', txt = '') {
			this.tagName = tag.toUpperCase(); this.className = cls; this.text = txt;
			this.children = []; this.dataset = {}; this.style = {}; this.attributes = {}; this.hidden = false;
			this.classList = {add: c => { this.className = (this.className + ' ' + c).trim(); }};
		}
		get textContent() { return this.text + this.children.map(c => c.textContent).join(''); }
		appendChild(c) { this.children.push(c); return c; }
		append(...cs) { this.children.push(...cs); }
		setAttribute(k, v) { this.attributes[k] = String(v); }
		getAttribute(k) { return this.attributes[k] ?? null; }
		addEventListener() {}
	}
	const text = '---\ntemplate: page\npapersize: a5\n---\n\n# Field Manual\n';
	const thumbs = new Map();
	const ctx = vm.createContext({
		_rapierNotes: {
			index: {notes: {'Manual.md': {id: 'd1', kind: 'document'}}},
			texts: new Map([['Manual.md', text]]),
			thumbs,
			selected: new Set(),
			locked: new Set(),
			unreadable: new Map(),
			surface: {querySelectorAll: () => []},
		},
		_rapierNotesEl: (t, c, x) => new El(t, c || '', x || ''),
		_rapierNotesModel: () => Model,
		_rapierNotesIsApp: () => false,
		_rapierNotesOpenCard: () => {},
		_rapierNotesTexts: async () => new Map(),
		_rapierNotesRender: () => {},
		_rapierNotesStore: {readThumb: async () => { readThumbCalls++; return null; }, writeThumb: async () => {}},
		RapierMarkdownSpec: DocSettings,
		RapierPreferences: {get: k => k === 'invertImageAlpha' ? invert : undefined, subscribe: () => () => {}},
		document: {body: {classList: {contains: c => c === 'light' && light}}},
		requestAnimationFrame: () => 0,
		String, Number, Math, Boolean, RegExp, Object, Array, Map, Set, Promise,
	});
	vm.runInContext([
		'let _rapierNotesDocThemeBound = false; const _rapierNotesDocThumbInflight = new Map();',
		extractFn('_rapierNotesThumbKey'),
		extractFn('_rapierNotesDocSpec'),
		extractFn('_rapierNotesDocThumbVariant'),
		extractFn('_rapierNotesDocThumbCacheKey'),
		extractFn('_rapierNotesDocThumbEnsure'),
		extractFn('_rapierNotesRefreshDocThumbs'),
		extractFn('_rapierNotesBindDocThemeWatchers'),
		extractFn('_rapierNotesDocumentCard'),
	].join('\n'), ctx);
	const darkKey = ctx._rapierNotesDocThumbCacheKey(text);
	thumbs.set(darkKey, 'blob:dark-cached');
	const cardDark = ctx._rapierNotesDocumentCard('Manual.md', {kind: 'document'});
	assert.match(cardDark.className, /rapier-notes-card--document/);
	assert.equal(cardDark.children[0].textContent, 'DOCUMENT');
	assert.equal(cardDark.children[0].children[0].children.length, 8);
	assert.equal(cardDark.children[1].style.aspectRatio, '8391 / 11906');
	assert.equal(cardDark.children[1].children[0].src, 'blob:dark-cached');
	assert.equal(readThumbCalls, 0);
	light = true;
	assert.notEqual(ctx._rapierNotesDocThumbCacheKey(text), darkKey);

	const img = cardDark.children[1].children[0];
	assert.equal(img.dataset.thumbVariant, 'dark-inv');
	let releaseThumb;
	ctx._rapierNotesDocThumbMake = () => new Promise(resolve => { releaseThumb = resolve; });
	ctx._rapierNotes.surface = {querySelectorAll: () => [img]};
	ctx.URL = {createObjectURL: () => 'blob:light-fresh'};
	ctx.Uint8Array = Uint8Array;
	ctx._rapierNotesDocThumbEnsure('Manual.md', text, img);
	assert.equal(img.src, 'blob:dark-cached');
	assert.equal(img.dataset.thumbVariant, 'dark-inv');
	await new Promise(r => setTimeout(r, 10));
	assert.equal(img.dataset.thumbVariant, 'dark-inv');
	releaseThumb({arrayBuffer: async () => new ArrayBuffer(4)});
	await new Promise(r => setTimeout(r, 10));
	assert.equal(img.src, 'blob:light-fresh');
	assert.equal(img.dataset.thumbVariant, 'light');
});
