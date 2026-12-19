#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {PARTS, PART_IDS, inlineParts, partElement} from './parts.mjs';
import {carry} from '../skills/rapier-html/wrap.mjs';
import {inspect} from './size-ledger.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Row 3 manifest: PARTS registers navigator without fetched so Share, wrap.mjs, inlineParts and Android carry and stage it', () => {
	assert.ok(PART_IDS.includes('navigator'), 'navigator is in PART_IDS');
	const part = PARTS.find(row => row.id === 'navigator');
	assert.ok(part, 'tools/parts.mjs declares navigator part');
	assert.equal(part.label, 'Navigation');
	assert.equal(part.fetched, undefined, 'navigator part is carried in saved copies');
	assert.deepEqual(part.scripts, ['editor/navigator.js']);
	assert.deepEqual(part.styles, []);
	assert.deepEqual(part.globals, {});

	const scriptsJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'editor/scripts.json'), 'utf8'));
	assert.ok(scriptsJson.includes('editor/navigator.js'), 'editor/scripts.json includes editor/navigator.js');

	const shareJs = fs.readFileSync(path.join(ROOT, 'editor/share.js'), 'utf8');
	assert.ok(shareJs.includes("'navigator'"), 'editor/share.js portable parts loop carries navigator');

	const wrapMjs = fs.readFileSync(path.join(ROOT, 'skills/rapier-html/wrap.mjs'), 'utf8');
	assert.ok(wrapMjs.includes("'rapier-part-navigator'"), 'wrap.mjs carry() carries rapier-part-navigator');

	const gradle = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle.kts'), 'utf8');
	assert.ok(gradle.includes('"rapier-navigator-*.txt"'), 'Android build.gradle.kts stages rapier-navigator-*.txt');

	const baseHtml = '<!doctype html><html><head><meta charset="utf-8"></head><body><script type="application/rapier-runtime" id="rapier-editor-runtime">core</script>\n</body></html>';
	const dummyParts = PART_IDS.map(id => ({id, body: id + '_body', element: partElement(id, id + '_body')}));
	const inlined = inlineParts(baseHtml, dummyParts);
	assert.ok(inlined.includes('id="rapier-part-navigator"'), 'inlineParts includes rapier-part-navigator');
	const cut = carry(inlined, []);
	assert.ok(cut.includes('id="rapier-part-navigator"'), 'wrap.mjs carry() retains rapier-part-navigator in base portable copies');

	const navPartPath = path.join(ROOT, 'editor/navigator.js');
	assert.ok(fs.existsSync(navPartPath), 'editor/navigator.js exists');
});

test('Row 3 built artifact: rapier.html drops #navigator-overlay, command palette, outline navigator and check sheet UI from core and sheets', () => {
	const partsDir = path.join(ROOT, 'parts');
	assert.ok(fs.existsSync(partsDir), 'parts/ directory exists');
	const files = fs.readdirSync(partsDir).filter(f => f.startsWith('rapier-navigator-') && f.endsWith('.txt'));
	assert.equal(files.length, 1, 'parts/rapier-navigator-*.txt exists');

	const pageHtml = fs.readFileSync(path.join(ROOT, 'rapier.html'), 'utf8');
	assert.deepEqual(pageHtml.match(/id="rapier-part-[a-z0-9-]*"/g) || [], [], 'rapier.html has no inline part elements');

	const artifact = inspect(pageHtml);
	const coreUi = artifact.text('rapier-ui.html');
	const coreEditor = artifact.text('rapier-editor.js');

	assert.equal(coreUi.includes('id="navigator-overlay"'), false, '#navigator-overlay is out of rapier-ui.html');
	assert.equal(coreEditor.includes('search commands, notes and documents'), false, 'command palette markup is out of core rapier-editor.js');
	assert.equal(coreEditor.includes('no headings in this document'), false, 'heading outline renderer is out of core rapier-editor.js');
	assert.equal(coreEditor.includes('Insert a closing line: '), false, 'document check action sheet is out of core rapier-editor.js');

	const sheetsFiles = fs.readdirSync(partsDir).filter(f => f.startsWith('rapier-sheets-') && f.endsWith('.txt'));
	assert.equal(sheetsFiles.length, 1);
	const portablePath = path.join(ROOT, 'dist/chatgpt/rapier.html');
	if (fs.existsSync(portablePath)) {
		const portableHtml = fs.readFileSync(portablePath, 'utf8');
		assert.ok(portableHtml.includes('id="rapier-part-navigator"'), 'dist/chatgpt/rapier.html carries id="rapier-part-navigator"');
	}
});

test('Row 3 VM door & lazy mount: Ctrl+K holds typed query while navigator loads, mounts #navigator-overlay lazily, and opens check sheet', async () => {
	const partsDoorSrc = fs.readFileSync(path.join(ROOT, 'editor/parts.js'), 'utf8');
	const engineSrc = fs.readFileSync(path.join(ROOT, 'editor/engine.js'), 'utf8');
	const navPartPath = path.join(ROOT, 'editor/navigator.js');
	assert.ok(fs.existsSync(navPartPath), 'editor/navigator.js exists');
	const navPartSrc = fs.readFileSync(navPartPath, 'utf8');

	const elements = new Map();
	const winListeners = new Map();
	const docListeners = new Map();
	const makeEl = (tag, id = '') => {
		const listeners = new Map();
		const classes = new Set();
		const el = {
			tagName: String(tag || 'DIV').toUpperCase(),
			id,
			hidden: false,
			disabled: false,
			inert: false,
			value: '',
			textContent: '',
			dataset: {},
			style: {setProperty() {}},
			children: [],
			parentElement: null,
			parentNode: null,
			isConnected: true,
			classList: {
				add: (...n) => n.forEach(x => classes.add(x)),
				remove: (...n) => n.forEach(x => classes.delete(x)),
				contains: x => classes.has(x),
				toggle: (n, f) => { const on = f === undefined ? !classes.has(n) : Boolean(f); if (on) classes.add(n); else classes.delete(n); return on; },
			},
			setAttribute(k, v) {
				this['attr:' + k] = String(v);
				if (k === 'id' && v) elements.set(String(v), el);
			},
			getAttribute(k) { return this['attr:' + k] ?? null; },
			hasAttribute(k) { return Object.hasOwn(this, 'attr:' + k); },
			removeAttribute(k) { delete this['attr:' + k]; },
			addEventListener(type, fn) {
				if (!listeners.has(type)) listeners.set(type, []);
				listeners.get(type).push(fn);
			},
			removeEventListener(type, fn) {
				const list = listeners.get(type);
				if (list) { const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); }
			},
			append(...nodes) { for (const n of nodes) this.appendChild(n); },
			appendChild(node) {
				if (!node) return node;
				if (node.tagName === 'DOCUMENTFRAGMENT') {
					for (const child of [...node.children]) this.appendChild(child);
					node.children.length = 0;
					return node;
				}
				node.parentElement = this;
				node.parentNode = this;
				if (node.id) elements.set(node.id, node);
				this.children.push(node);
				return node;
			},
			after(...nodes) {
				if (!this.parentElement) return;
				const idx = this.parentElement.children.indexOf(this);
				let pos = idx >= 0 ? idx + 1 : this.parentElement.children.length;
				for (const n of nodes) {
					n.parentElement = this.parentElement;
					n.parentNode = this.parentElement;
					if (n.id) elements.set(n.id, n);
					this.parentElement.children.splice(pos++, 0, n);
				}
			},
			insertAdjacentElement(where, node) {
				if (where === 'afterend') this.after(node);
				return node;
			},
			remove() {
				if (this.id && elements.get(this.id) === this) elements.delete(this.id);
				if (this.parentElement) {
					const idx = this.parentElement.children.indexOf(this);
					if (idx >= 0) this.parentElement.children.splice(idx, 1);
				}
				this.parentElement = null;
				this.parentNode = null;
			},
			contains(other) {
				for (let cur = other; cur; cur = cur.parentElement) if (cur === this) return true;
				return false;
			},
			focus() { sandbox.document.activeElement = this; },
			blur() {},
			select() {},
			scrollIntoView() {},
			getBoundingClientRect: () => ({top: 0, left: 0, width: 100, height: 40, bottom: 40, right: 100}),
			querySelector(sel) {
				if (sel === '.command-palette') return palettePanel;
				if (sel === '.command-palette__input') return paletteInput;
				if (sel === '.command-palette__list') return paletteList;
				if (sel === '.command-palette__close') return paletteClose;
				if (sel === '.command-palette__status') return paletteStatus;
				if (sel === '.navigator-panel') return elements.get('navigator-overlay')?.children[0] || null;
				if (sel === '.navigator-title-row') return elements.get('navigator-title')?.parentElement || null;
				if (sel === '.navigator-panel .settings-panel__body') return elements.get('navigator-title')?.parentElement?.parentElement || null;
				if (sel === '#document-comments') return elements.get('document-comments') || null;
				return null;
			},
			querySelectorAll(sel) {
				if (sel === '[data-outline-fold-tools]') return elements.has('navigator-fold') ? [elements.get('navigator-fold')] : [];
				if (sel === '.navigator-outline__item') return this.children.filter(c => c.className === 'navigator-outline__item');
				return [];
			},
		};
		let palettePanel = null, paletteInput = null, paletteList = null, paletteClose = null, paletteStatus = null;
		Object.defineProperty(el, 'innerHTML', {
			get() { return this._html || ''; },
			set(v) {
				this._html = String(v);
				if (String(v).includes('class="command-palette"')) {
					palettePanel = makeEl('section');
					paletteInput = makeEl('input');
					paletteList = makeEl('div', 'command-palette-list');
					paletteClose = makeEl('button');
					paletteStatus = makeEl('span');
					palettePanel.append(paletteInput, paletteList, paletteClose, paletteStatus);
					this.appendChild(palettePanel);
				}
			},
		});
		if (id) elements.set(id, el);
		return el;
	};

	const body = makeEl('body');
	const editorBlocks = makeEl('div', 'editor-blocks');
	editorBlocks.scrollTop = 0;
	const sourceTextarea = makeEl('textarea', 'source-textarea');
	const restoreOverlay = makeEl('dialog', 'restore-modal-overlay');
	const scrollFab = makeEl('button', 'scroll-fab');
	body.append(editorBlocks, sourceTextarea, restoreOverlay, scrollFab);

	let navLoaded = false;
	let needCalls = 0;
	let releaseNav = null;

	const sandbox = {
		console, Object, Array, String, Number, Boolean, Map, Set, Promise, RegExp, Math, Date, Error, AbortController,
		setTimeout, clearTimeout, queueMicrotask,
		requestAnimationFrame: fn => { fn(); return 1; },
		cancelAnimationFrame() {},
		matchMedia: () => ({matches: true}),
		getSelection: () => ({removeAllRanges() {}}),
		RapierPreferences: {read: () => false},
		RAPIER_COMMAND_FAMILIES: {heading: {label: 'Heading', icon: 'heading'}},
		_RAPIER_COMMAND_ICONS: {'chevron-down': '<svg></svg>', heading: '<svg></svg>'},
		_rapierCommandIconMarkup: k => sandbox._RAPIER_COMMAND_ICONS[k] || '',
		_rapierBootFactsPublished: {then: () => ({then() {}})},
		_rapierProgressOpen: () => ({set() {}, end() {}}),
		_rapierErrorWords: (_e, f) => f,
		_rapierMutationBarrierActive: () => false,
		_rapierMutationStamp: () => ({epoch: 1}),
		_rapierMutationStampIsCurrent: () => true,
		_rapierCaptureCommandPaletteTarget: () => ({origin: editorBlocks}),
		_rapierRestoreCommandPaletteTarget: () => true,
		hideFormatToolbar() {},
		_rapierModalOpen: overlay => ({overlay}),
		_rapierModalClose() {},
		_rapierBeginEngineDialog: overlay => { body.appendChild(overlay); return {overlay, close: () => { overlay.remove(); return true; }}; },
		openDialog: overlay => { overlay.classList.add('open'); overlay.inert = false; overlay.setAttribute('aria-hidden', 'false'); },
		closeDialog: overlay => { if (overlay) { overlay.classList.remove('open'); overlay.inert = true; overlay.setAttribute('aria-hidden', 'true'); } },
		_rapierUiCircleGrowth() {},
		_rapierFocusAfterNavigatorClose() {},
		_rapierAfterNavigatorClose: fn => fn(),
		_rapierAgentConnectionsRender() {},
		_rapierAgentAccessClicked() {},
		_rapierNow: () => 100,
		_rapierTravelTicketCurrent: () => false,
		_rapierTravelBegin: () => ({id: 1}),
		_rapierTravelCommit() {},
		_rapierTravelDestination: (k, o) => ({k, o}),
		_rapierStructureDocKind: () => '',
		_rapierStructurePlan: () => ({structural: false}),
		_rapierOutlineFromBlocks: () => [{level: 1, label: 'Intro', blockIndex: 0}, {level: 2, label: 'Details', blockIndex: 1}],
		_rapierWysiwygLedger: {entries: new Map()},
		_rapierBlockOffsetTop: () => 0,
		_rapierGripIcon: () => makeEl('svg'),
		_rapierRevealSectionForWrapper() {},
		_rapierJumpToRenderedHeading() {},
		_rapierChordOf: e => (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' ? 'Mod+K' : '',
		_rapierChordText: () => '',
		_rapierCommandUnavailableMessage: () => '',
		_rapierCommandAvailable: () => true,
		_rapierNotesOwnTheDocument: () => false,
		_rapierCommandList: () => [
			{id: 'document.save', label: 'Save', group: 'document', glyph: '↓', keywords: ['save', 'write'], run() {}},
			{id: 'format.bold', label: 'Bold', group: 'format', glyph: 'B', keywords: ['strong'], run() {}},
		],
		_rapierCurrentDocumentIssue: id => id === 'issue-1' ? ({
			source: '# Intro\n\n```js\nconst x = 1;',
			issue: {id: 'issue-1', kind: 'unclosed-fence', action: 'close-fence', message: 'Code block has no closing fence.', location: 'line 3', sourceEnd: 27, evidence: {closingMarker: '```'}},
		}) : null,
		_rapierReadOnlyBlocked: () => false,
		_rapierSourceText: () => '# Intro\n\n```js\nconst x = 1;',
		rapierRunCommand() {},
		srAnnounce() {},
		showToast() {},
		_rapierDialogRuntime: {active: null, open: new Map()},
		_rapierCommandRuntime: {palette: null},
		_rapierNavigatorRuntime: {open: false, generation: 0, serial: 0, returnFocus: null, travelTicket: null},
		_rapierSemanticRuntime: {emphasis: null},
		_rapierHeavyRuntime: {window: null},
		_rapierUiNavigator: {kind: 'outline', sense: 'headings', structural: false, collapsed: false, totalLines: 0, filter: '', status: '', busy: false, clearLine: false},
		_rapierUi: {refs: {scrollFab, editorBlocks, sourceTextarea, restoreModalOverlay: restoreOverlay}},
		rapier: {
			document: {docKind: 'markdown', filename: 'welcome.md', blocks: [{id: 1}, {id: 2}], source: {length: 27, readSlice: () => ''}},
			identity: {authority: 'auth-1'},
			view: {mode: 'edit', restoreToken: 1},
			access: {readOnly: false},
			composition: {block: null, source: null},
			find: {open: false},
			semantic: {
				checkState: 'current',
				issues: [{id: 'issue-1', message: 'Code block has no closing fence.', location: 'line 3'}],
				facts: [],
			},
		},
		addEventListener(type, fn) {
			if (!winListeners.has(type)) winListeners.set(type, []);
			winListeners.get(type).push(fn);
		},
		removeEventListener(type, fn) {
			const list = winListeners.get(type);
			if (list) { const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); }
		},
		document: {
			readyState: 'complete',
			documentElement: makeEl('html'),
			body,
			activeElement: editorBlocks,
			getElementById: id => elements.get(id) || null,
			querySelector: sel => {
				if (sel === '.navigator-panel .settings-panel__body') return elements.get('navigator-title')?.parentElement?.parentElement || null;
				return null;
			},
			querySelectorAll: sel => body.querySelectorAll(sel),
			createElement: tag => makeEl(tag),
			createElementNS: (_ns, tag) => makeEl(tag),
			createDocumentFragment: () => makeEl('DocumentFragment'),
			addEventListener(type, fn) {
				if (!docListeners.has(type)) docListeners.set(type, []);
				docListeners.get(type).push(fn);
			},
			removeEventListener() {},
		},
		RapierParts: {
			has: id => id === 'navigator',
			ready: id => id === 'navigator' && navLoaded,
			sealed: () => false,
			status: () => ({status: navLoaded ? 'ready' : 'absent'}),
			pin: () => ({label: 'Navigation'}),
			check: async () => {},
			warm() {},
			need: id => {
				assert.equal(id, 'navigator');
				needCalls++;
				if (navLoaded) return Promise.resolve();
				return new Promise(resolve => {
					releaseNav = () => {
						navLoaded = true;
						vm.runInContext(navPartSrc, ctx);
						resolve();
					};
				});
			},
		},
	};
	sandbox.window = sandbox;
	sandbox.globalThis = sandbox;
	sandbox.self = sandbox;

	const ctx = vm.createContext(sandbox);
	vm.runInContext(partsDoorSrc.split('const _RAPIER_WEBMCP_TOOLS')[0], ctx);
	for (const fnName of ['rapierOpenCommandPalette', '_rapierCloseCommandPalette', '_rapierOpenDocumentNavigator', 'rapierCloseDocumentNavigator', '_rapierOpenCheckSheet']) {
		const m = engineSrc.match(new RegExp('(?:async\\s+)?function\\s+' + fnName + '\\([^)]*\\)\\s*\\{[^\\n]*\\}|(?:async\\s+)?function\\s+' + fnName + '\\([^)]*\\)\\s*\\{[\\s\\S]*?\\n\\}'));
		assert.ok(m, fnName + ' exists in editor/engine.js');
		vm.runInContext(m[0], ctx);
	}

	assert.equal(needCalls, 0);
	assert.equal(elements.has('navigator-overlay'), false);

	const openPalettePromise = vm.runInContext('rapierOpenCommandPalette()', ctx);
	await new Promise(r => setImmediate(r));
	assert.equal(needCalls, 1, 'Ctrl+K requests navigator part');
	assert.equal(navLoaded, false);
	for (const ch of ['s', 'a', 'v']) {
		for (const fn of [...(winListeners.get('keydown') || [])]) {
			fn({key: ch, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, preventDefault() {}, stopPropagation() {}});
		}
	}
	await new Promise(r => setTimeout(r, 10));
	releaseNav();
	await openPalettePromise;

	assert.ok(sandbox._rapierCommandRuntime.palette, 'command palette opened');
	assert.equal(sandbox._rapierCommandRuntime.palette.input.value, 'sav', 'keystrokes typed while navigator loaded were preserved');
	assert.equal(sandbox._rapierCommandRuntime.palette.results[0]?.command?.id, 'document.save', 'fuzzy command search matched Save');
	vm.runInContext('_rapierCloseCommandPalette(true)', ctx);
	assert.equal(sandbox._rapierCommandRuntime.palette, null);

	await vm.runInContext("_rapierOpenDocumentNavigator('outline')", ctx);
	assert.equal(elements.has('navigator-overlay'), true, '#navigator-overlay mounted lazily');
	assert.equal(elements.get('navigator-overlay').classList.contains('open'), true);
	assert.equal(elements.has('rapier-navigator-checks'), true, 'document checks rendered inside navigator');
	assert.equal(elements.get('navigator-outline').children.length, 2, '2 heading rows rendered');
	vm.runInContext('rapierCloseDocumentNavigator(true)', ctx);

	const checkOpened = await vm.runInContext("_rapierOpenCheckSheet('issue-1')", ctx);
	assert.equal(checkOpened, true);
	assert.equal(elements.has('rapier-check-dialog'), true, '#rapier-check-dialog mounted');
});
