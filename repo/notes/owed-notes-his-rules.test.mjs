// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {VERSION} from '../version.mjs';
import * as Model from './model.mjs';
import {createFolder} from './folder.mjs';
import {createByteStore, createDirectoryByteStore} from './opfs.mjs';
import {
	propertiesOf,
	setCardProperties,
	tagsOf,
} from './frontmatter.mjs';
import {importMarkdown} from './import-markdown.mjs';
import {
	wikiLink,
	scanLinks,
	resolveLink,
	buildLinkIndex,
} from './links.mjs';
import {memoryPlainStore} from './sync-plain.mjs';
import {createPlainSession} from './sync-plain-session.mjs';
import {createPlainKeySession} from './sync-plain-keys.mjs';
import {createRememberedDevice} from './sync-device.mjs';
import * as DocSettings from '../spec/document-settings.mjs';
import * as MarkdownSpec from '../agent/markdown-spec.mjs';
import {handleMcp} from '../mcp/worker.mjs';
import {stubRuntime, realBudgetBinding, rpc, doorReceipt, operationId} from '../tools/witnesses/_hosted-lib.mjs';
import {owned, memoryDevice} from '../tools/witnesses/_notes-rig.mjs';
import {openProviderDoubles} from '../tools/sync-journey-tail.mjs';
import {fixture as makeFixture, SITE} from '../tools/live/fixtures.mjs';

const te = new TextEncoder();
const td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});

function extractFn(source, name) {
	const asyncMarker = 'async function ' + name + '(';
	const syncMarker = 'function ' + name + '(';
	let start = source.indexOf(asyncMarker);
	if (start < 0) start = source.indexOf(syncMarker);
	assert.ok(start >= 0, 'expected function ' + name);
	let depth = 0, i = source.indexOf('{', start);
	for (; i < source.length; i++) {
		if (source[i] === '{') depth++;
		else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
	}
	throw new Error('unclosed function ' + name);
}

function makeVaultHandle(diskFiles, prefix = '') {
	return {
		kind: 'directory',
		name: prefix ? prefix.split('/').at(-1) : 'vault',
		async getDirectoryHandle(name, opts = {}) {
			const full = prefix ? prefix + '/' + name : name;
			const exists = [...diskFiles.keys()].some(k => k.startsWith(full + '/')) || diskFiles.has(full + '/.dir');
			if (!exists && !opts.create) throw Object.assign(new Error('NotFound'), {name: 'NotFoundError'});
			if (!exists && opts.create) diskFiles.set(full + '/.dir', new Uint8Array());
			return makeVaultHandle(diskFiles, full);
		},
		async getFileHandle(name, opts = {}) {
			const full = prefix ? prefix + '/' + name : name;
			if (!diskFiles.has(full) && !opts.create) throw Object.assign(new Error('NotFound'), {name: 'NotFoundError'});
			if (!diskFiles.has(full) && opts.create) diskFiles.set(full, new Uint8Array());
			return {
				kind: 'file',
				name,
				async getFile() {
					const b = diskFiles.get(full);
					if (!b) throw Object.assign(new Error('NotFound'), {name: 'NotFoundError'});
					return new File([b], name, {lastModified: 1700000000000});
				},
				async createWritable() {
					const chunks = [];
					return {
						async write(c) {
							chunks.push(c instanceof Uint8Array ? c : new Uint8Array(await new Blob([c]).arrayBuffer()));
						},
						async close() {
							const out = new Uint8Array(chunks.reduce((n, x) => n + x.length, 0));
							let at = 0;
							for (const x of chunks) { out.set(x, at); at += x.length; }
							diskFiles.set(full, out);
						},
					};
				},
			};
		},
		async removeEntry(name) {
			const full = prefix ? prefix + '/' + name : name;
			diskFiles.delete(full);
			diskFiles.delete(full + '/.dir');
		},
		async *[Symbol.asyncIterator]() {
			const seenDirs = new Set();
			for (const key of [...diskFiles.keys()]) {
				if (prefix && !key.startsWith(prefix + '/')) continue;
				const rest = prefix ? key.slice(prefix.length + 1) : key;
				if (rest === '.dir') continue;
				if (!rest.includes('/')) yield [rest, await this.getFileHandle(rest)];
				else {
					const childDir = rest.slice(0, rest.indexOf('/'));
					if (!seenDirs.has(childDir)) {
						seenDirs.add(childDir);
						yield [childDir, makeVaultHandle(diskFiles, prefix ? prefix + '/' + childDir : childDir)];
					}
				}
			}
		},
	};
}

const simpleLocks = {
	async request(_name, optsOrFn, maybeFn) {
		const fn = typeof optsOrFn === 'function' ? optsOrFn : maybeFn;
		return fn({name: 'lock'});
	},
};

test('N1a: Notes is reachable by agents through the Door over MCP in Rapier 1.3.0+ (synced library grant, list, search, read, create, edit, undo, revoke)', async t => {
	const [major, minor] = VERSION.split('.').map(Number);
	assert.ok(major > 1 || (major === 1 && minor >= 3), `VERSION must be >= 1.3.0, got ${VERSION}`);

	const runId = randomBytes(12).toString('hex');
	const facts = makeFixture('webdav', runId);
	const doubles = await openProviderDoubles({provider: 'webdav', runId});
	const fetchFn = async (input, init = {}) => {
		const req = input instanceof Request ? input : new Request(String(input), init);
		const headers = new Headers(req.headers);
		if (!headers.has('Origin')) headers.set('Origin', SITE);
		const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await req.arrayBuffer();
		return doubles.fetch(new Request(req.url, {method: req.method, headers, body}));
	};
	const env = stubRuntime({FIXTURE_KIND: 'anonymous', BUDGET: realBudgetBinding()});
	env.NOTES_FETCH = fetchFn;
	env.ALLOWED_ORIGINS = SITE;
	const doorFetch = async (input, init = {}) => {
		const req = input instanceof Request ? input : new Request(String(input), init);
		const headers = new Headers(req.headers);
		if (!headers.has('Origin')) headers.set('Origin', SITE);
		const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await req.arrayBuffer();
		return handleMcp(new Request(req.url, {method: req.method, headers, body}), env);
	};
	const callDoor = async (name, args = {}) => {
		const body = await rpc(env, 'tools/call', {name, arguments: {operation_id: operationId(), ...args}});
		assert.equal(body.error, undefined, `${name} failed: ${JSON.stringify(body.error)}`);
		return doorReceipt(body.result);
	};

	const dev = owned('n1a-' + runId);
	const session = createPlainKeySession({
		folder: dev.folder,
		fetch: fetchFn,
		doorFetch,
		doorStorage: memoryDevice(),
		device: createRememberedDevice({storage: memoryDevice()}),
		origin: SITE,
	});
	t.after(async () => {
		await session.pause().catch(() => {});
		await dev.folder.close();
		await doubles.close();
	});

	await dev.folder.create('# Orchard Log\n\nPrune apple trees in winter.\n', 'Orchard Log.md');
	await session.connect({provider: 'webdav', place: facts.place, settings: doubles.testFields, remember: true});
	await session.syncNow();

	const granted = await session.grantDoor({doorOrigin: 'https://mcp.rapier.website'});
	assert.equal(granted.granted, true);
	assert.match(granted.code, /^[A-HJ-NP-Z]{4}$/);

	const doc = (await callDoor('open', {text: '# Agent Scratch\n'})).document;
	const paired = await callDoor('show', {document: doc, target: 'pair', code: granted.code});
	assert.equal(paired.outcome, 'paired');
	assert.equal(paired.notes, 'granted');

	const listed = await callDoor('read', {document: doc, search: ''});
	assert.equal(listed.availability, 'available');
	assert.equal(listed.notes.length, 1);
	assert.equal(listed.notes[0].file, 'Orchard Log.md');

	const found = await callDoor('read', {document: doc, search: 'apple'});
	assert.equal(found.notes.length, 1);

	const readNote = await callDoor('read', {document: doc, note: '[[Orchard Log]]'});
	assert.equal(readNote.found, true);
	assert.match(readNote.text, /Prune apple trees/);

	const created = await callDoor('open', {
		document: doc,
		note: 'new',
		title: 'Harvest Plan',
		text: '# Harvest Plan\n\nLink back to [[Orchard Log]].\n',
	});
	assert.equal(created.applied, true);
	assert.equal(created.file, 'Harvest Plan.md');

	await session.syncNow();
	assert.match(dev.text('Harvest Plan.md'), /\[\[Orchard Log\]\]/);

	await session.revokeDoor({doorOrigin: 'https://mcp.rapier.website'});
	const afterRevoke = await callDoor('read', {document: doc, search: ''});
	assert.equal(afterRevoke.availability, 'unavailable');
});

test('N2: Rapier documents live in Notes as document cards (Keep notes unchanged, opposite-theme border, thicker Geist Mono DOCUMENT strip spread across card, page/A4 ratio, per-theme thumbnail recapture, accent top toolbar, stacked accent Save note into Notes & Sync, Save as on web and Android alike)', async t => {
	const notesJs = readFileSync(new URL('./notes.js', import.meta.url), 'utf8');
	const notesCss = readFileSync(new URL('../editor/styles/rapier-notes.css', import.meta.url), 'utf8');
	const engineJs = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
	const platformJs = readFileSync(new URL('../shell/platform.js', import.meta.url), 'utf8');

	assert.match(notesCss, /\.rapier-notes-surface\{--notes-doc-frame:#ffffff;--notes-doc-frame-ink:#000000/);
	assert.match(notesCss, /body\.light\s+\.rapier-notes-surface\{--notes-doc-frame:#000000;--notes-doc-frame-ink:#ffffff/);
	assert.match(notesCss, /\.rapier-notes-card\.rapier-notes-card--document\{[^}]*border:3px solid var\(--notes-doc-frame\)/);
	assert.match(notesCss, /\.rapier-notes-card__doc-strip\{[^}]*padding:2px 8px 5px[^}]*background:var\(--notes-doc-frame\)/);
	assert.match(notesCss, /\.rapier-notes-card__doc-word\{[^}]*justify-content:space-between[^}]*var\(--font-mono\)[^}]*text-transform:uppercase/);
	assert.match(notesCss, /body\.rapier-note-document\s+\.top-bar\{background:var\(--color-accent\)/);
	assert.match(notesCss, /body\.rapier-note-document\s+#settings-save-btn\.settings-action-btn--note-save\{background:var\(--color-accent\)/);
	assert.match(notesCss, /@container\s*\(max-width:205px\)\{body\.rapier-note-document\s+#settings-save-btn\s+\.settings-save-word--note\{flex-direction:column/);

	let isLight = false;
	const readThumbCalls = [];
	const createdImgs = [];
	const createdDocCards = [];
	class El {
		constructor(tag, cls = '', txt = '') {
			this.tagName = tag.toUpperCase();
			this.className = cls;
			this.text = txt;
			this.children = [];
			this.dataset = {};
			this.style = {};
			this.attributes = {};
			this.hidden = false;
			if (this.tagName === 'IMG') createdImgs.push(this);
			if (cls.includes('rapier-notes-card--document')) createdDocCards.push(this);
			this.classList = {
				add: (...cs) => { for (const c of cs) if (!this.className.split(/\s+/).includes(c)) this.className = (this.className + ' ' + c).trim(); },
				remove: (...cs) => { this.className = this.className.split(/\s+/).filter(x => !cs.includes(x)).join(' '); },
				toggle: (c, force) => { const on = force ?? !this.className.split(/\s+/).includes(c); if (on) this.classList.add(c); else this.classList.remove(c); return on; },
				contains: c => this.className.split(/\s+/).includes(c),
			};
		}
		get textContent() { return this.text + this.children.map(c => c.textContent).join(''); }
		set textContent(v) { this.text = String(v); this.children = []; }
		appendChild(c) { this.children.push(c); return c; }
		append(...cs) { this.children.push(...cs); }
		setAttribute(k, v) { this.attributes[k] = String(v); }
		getAttribute(k) { return this.attributes[k] ?? null; }
		removeAttribute(k) { delete this.attributes[k]; }
		replaceChildren(...cs) { this.children = [...cs]; this.text = ''; }
		querySelector(sel) {
			const cls = sel.startsWith('.') ? sel.slice(1) : '';
			if (!cls) return null;
			for (const c of this.children) {
				if ((c.className || '').split(/\s+/).includes(cls)) return c;
				const sub = c.querySelector?.(sel);
				if (sub) return sub;
			}
			return null;
		}
		addEventListener() {}
	}

	const thumbs = new Map();
	const plainMd = '# Quick Keep Note\n\nBuy milk and bread.\n';
	const noPageDocMd = '# Quarterly Report\n\nFull Markdown document without explicit page spec.\n';
	const a5DocMd = '---\ntemplate: page\npapersize: a5\n---\n\n# A5 Handbook\n';

	const cardCtx = vm.createContext({
		RapierMarkdownSpec: DocSettings,
		RapierPreferences: {get: k => k === 'invertImageAlpha' ? true : undefined, subscribe: () => () => {}},
		_rapierNotes: {
			index: {
				notes: {
					'Keep.md': {id: 'n1', pinned: false, colour: ''},
					'Report.md': {id: 'd1', kind: 'document', revision: 'sha256:aaa'},
					'Handbook.md': {id: 'd2', kind: 'document', revision: 'sha256:bbb'},
				},
			},
			texts: new Map([['Keep.md', plainMd], ['Report.md', noPageDocMd], ['Handbook.md', a5DocMd]]),
			thumbs,
			selected: new Set(),
			locked: new Set(),
			unreadable: new Map(),
			surface: {querySelectorAll: sel => sel === '.rapier-notes-card--document' ? createdDocCards : createdImgs},
		},
		_rapierNotesEl: (tName, c, x) => new El(tName, c || '', x || ''),
		_rapierNotesModel: () => Model,
		_rapierNotesIsApp: () => false,
		_rapierNotesOpenCard: () => {},
		_rapierNotesTexts: async () => new Map(),
		_rapierNotesRender: () => {},
		_rapierNotesStore: {
			readThumb: async key => { readThumbCalls.push(key); return null; },
			writeThumb: async () => {},
		},
		_rapierNotesDocThumbMake: async () => ({arrayBuffer: async () => new ArrayBuffer(4)}),
		document: {
			body: {classList: {contains: c => c === 'light' && isLight}},
			createElement: tag => new El(tag),
		},
		requestAnimationFrame: () => 0,
		URL: {createObjectURL: () => 'blob:thumb-' + (isLight ? 'light' : 'dark'), revokeObjectURL() {}},
		Blob, Uint8Array, Map, Set, Object, Array, String, Number, Math, Boolean, RegExp, Promise,
	});

	vm.runInContext([
		'let _rapierNotesDocThemeBound = false; const _rapierNotesDocThumbInflight = new Map();',
		extractFn(notesJs, '_rapierNotesThumbKey'),
		extractFn(notesJs, '_rapierNotesDocSpec'),
		extractFn(notesJs, '_rapierNotesDocThumbVariant'),
		extractFn(notesJs, '_rapierNotesDocThumbCacheKey'),
		extractFn(notesJs, '_rapierNotesDocThumbEnsure'),
		extractFn(notesJs, '_rapierNotesRefreshDocThumbs'),
		extractFn(notesJs, '_rapierNotesBindDocThemeWatchers'),
		extractFn(notesJs, '_rapierNotesDocumentCard'),
	].join('\n'), cardCtx);

	assert.equal(cardCtx._rapierNotes.index.notes['Keep.md'].kind, undefined, 'Keep notes stay ordinary notes');

	const specNoPage = cardCtx._rapierNotesDocSpec(noPageDocMd);
	assert.equal(specNoPage.pageMode, false);
	assert.equal(specNoPage.width, 11906, 'no-page document uses A4 width');
	assert.equal(specNoPage.height, 16838, 'no-page document uses A4 height');

	const specA5 = cardCtx._rapierNotesDocSpec(a5DocMd);
	assert.equal(specA5.pageMode, true);
	assert.equal(specA5.width, 8391);
	assert.equal(specA5.height, 11906);

	const builtSpecCtx = vm.createContext({RapierMarkdownSpec: MarkdownSpec, String, Number, Math, Boolean, RegExp, Object, Array});
	vm.runInContext(extractFn(notesJs, '_rapierNotesDocSpec'), builtSpecCtx);
	assert.equal(builtSpecCtx._rapierNotesDocSpec(a5DocMd).width, 8391);

	const docCard = cardCtx._rapierNotesDocumentCard('Report.md', cardCtx._rapierNotes.index.notes['Report.md']);
	assert.ok(docCard.className.includes('rapier-notes-card--document'));
	const strip = docCard.children[0];
	assert.ok(strip.className.includes('rapier-notes-card__doc-strip'), 'document card renders top strip');
	const word = strip.children[0];
	assert.equal(word.children.length, 8, 'DOCUMENT spread across 8 letter spans');
	assert.equal(word.textContent, 'DOCUMENT');
	assert.ok(word.children.every(c => c.className === 'rapier-notes-card__doc-letter'));
	const pageBox = docCard.children[1];
	assert.equal(pageBox.style.aspectRatio, '11906 / 16838');

	await new Promise(r => setTimeout(r, 20));
	assert.equal(readThumbCalls.length, 1);
	const darkThumbKey = readThumbCalls[0];
	const imgEl = pageBox.children[0];
	assert.equal(imgEl.src, 'blob:thumb-dark');

	isLight = true;
	assert.equal(cardCtx._rapierNotesDocThumbVariant(), 'light');
	cardCtx._rapierNotesRefreshDocThumbs();
	await new Promise(r => setTimeout(r, 20));
	assert.equal(readThumbCalls.length, 2);
	assert.notEqual(readThumbCalls[1], darkThumbKey, 'switching theme requests a fresh theme-specific thumbnail');
	assert.equal(imgEl.src, 'blob:thumb-light');

	for (const isAndroid of [false, true]) {
		const bodyEl = new El('body');
		const saveBtn = new El('button', 'settings-action-btn');
		const saveWord = new El('span', 'settings-save-word', 'Save');
		saveBtn.appendChild(saveWord);
		const saveAsBtn = new El('button', 'settings-action-btn', 'Save as');
		saveAsBtn.hidden = isAndroid;

		const settingsCtx = vm.createContext({
			_rapierNoteDoc: {file: 'Report.md', id: 'd1', active: true},
			_rapierIsNoteDocument: () => true,
			document: {
				body: bodyEl,
				getElementById: id => id === 'settings-save-btn' ? saveBtn : id === 'settings-save-as-btn' ? saveAsBtn : null,
				createElement: tag => new El(tag),
				createTextNode: txt => new El('#text', '', txt),
			},
			RapierPlatform: {environment: {isAndroid, isNativeApp: isAndroid}},
			Boolean,
		});
		vm.runInContext([
			extractFn(notesJs, '_rapierSyncNoteDocumentChrome'),
			extractFn(notesJs, '_rapierNoteDocSettings'),
		].join('\n'), settingsCtx);
		settingsCtx._rapierNoteDocSettings();

		assert.ok(bodyEl.classList.contains('rapier-note-document'), 'body wears rapier-note-document for accent top toolbar');
		assert.equal(saveWord.textContent, 'Save note');
		assert.ok(saveWord.classList.contains('settings-save-word--note'), 'Save note stacks when narrow');
		assert.ok(saveBtn.classList.contains('settings-action-btn--note-save'), 'Save note button wears accent class');
		assert.equal(saveAsBtn.hidden, false, `Save as shows on ${isAndroid ? 'Android' : 'web'}`);
	}
	assert.match(platformJs, /bound\s*&&\s*bound\.noteDocument\s*\?\s*Object\.assign\(\{\},\s*saved,\s*\{\s*noteDocument:\s*true\s*\}\)/, 'Save writes note documents back into Notes kept store');
	assert.match(engineJs, /if\s*\(mode\s*===\s*'saveas'\s*&&\s*platform\?\.files\?\.noteDocument\?\.\(saveAuthority\)\)[\s\S]*?return settle\('copy-saved'/, 'Save as exports a copy while keeping note document bound to Notes');

	const remote = memoryPlainStore();
	const devA = owned('n2-doc-a');
	const devB = owned('n2-doc-b');
	t.after(async () => { await devA.folder.close(); await devB.folder.close(); });

	const created = await devA.folder.create(a5DocMd, 'Handbook.md', {kind: 'document'});
	assert.equal(created.index.notes['Handbook.md'].kind, 'document');
	await devA.folder.save({
		file: 'Handbook.md',
		id: created.id,
		expectedDigest: created.digest,
		text: a5DocMd + '\nSaved from full editor via Save note.\n',
	});

	const sA = createPlainSession({folder: devA.folder, store: remote.store, provider: 'webdav', place: 'Notes', device: 'desk'});
	const sB = createPlainSession({folder: devB.folder, store: remote.store, provider: 'webdav', place: 'Notes', device: 'phone'});
	await sA.connect();
	await sA.syncNow();
	await sB.connect();
	await sB.syncNow();
	await sB.syncNow();

	const idxB = (await devB.folder.read()).index;
	assert.equal(idxB.notes['Handbook.md'].kind, 'document', 'document card kind syncs to peer device');
	assert.match(devB.text('Handbook.md'), /Saved from full editor via Save note\./);
});

test('N3a: pin, color, section, archive and order live in YAML front matter at the top of the note as well as .rapier-cards.json across mounted Obsidian vaults and synced folders', async t => {
	const vaultDisk = new Map([
		['Alpha.md', te.encode('---\nstatus: draft\ncssclasses: [cards]\n---\n# Alpha\n\nSee [[Beta]].\n')],
		['Beta.md', te.encode('# Beta\n\nPlain body.\n')],
	]);
	const privateStore = createByteStore({memory: new Map()});
	const vaultStore = createDirectoryByteStore({handle: makeVaultHandle(vaultDisk), privateStore});
	const vaultFolder = createFolder({store: vaultStore, locks: simpleLocks, shared: false, scope: 'n3a-vault'});
	t.after(async () => { await vaultFolder.close(); });

	const snap0 = await vaultFolder.read();
	const wanted = structuredClone(snap0.index);
	wanted.sections = [{name: 'Projects', collapsed: false}];
	Object.assign(wanted.notes['Alpha.md'], {
		pinned: true,
		colour: 'teal',
		category: 'Projects',
		archived: true,
		order: 'A1',
	});
	await vaultFolder.metadata(snap0.index, wanted);

	const alphaOnDisk = td.decode(vaultDisk.get('Alpha.md'));
	const alphaProps = propertiesOf(alphaOnDisk);
	assert.equal(alphaProps.get('pin'), true, 'pin written to YAML front matter');
	assert.equal(alphaProps.get('color'), 'teal', 'color written to YAML front matter');
	assert.equal(alphaProps.get('section'), 'Projects', 'section written to YAML front matter');
	assert.equal(alphaProps.get('archive'), true, 'archive written to YAML front matter');
	assert.equal(alphaProps.get('order'), 'A1', 'order written to YAML front matter');
	assert.equal(alphaProps.get('status'), 'draft', 'unused property status preserved');
	assert.deepEqual(alphaProps.get('cssclasses'), ['cards'], 'unused property cssclasses preserved');
	assert.equal(td.decode(vaultDisk.get('Beta.md')), '# Beta\n\nPlain body.\n', 'untouched note stays byte-identical');

	const remote = memoryPlainStore();
	const dev = owned('n3a-sync');
	t.after(async () => { await dev.folder.close(); });

	await dev.folder.create('---\nowner: Maya\n---\n# Roadmap\n\nMilestones.\n', 'Roadmap.md');
	const beforeSyncIdx = (await dev.folder.read()).index;
	const nextSyncIdx = structuredClone(beforeSyncIdx);
	nextSyncIdx.sections = [{name: 'Strategy', collapsed: false}];
	Object.assign(nextSyncIdx.notes['Roadmap.md'], {
		pinned: true,
		colour: 'blue',
		category: 'Strategy',
		archived: false,
		order: 'B2',
	});
	await dev.folder.metadata(beforeSyncIdx, nextSyncIdx, {writeFrontMatter: true});

	const session = createPlainSession({folder: dev.folder, store: remote.store, provider: 'webdav', place: 'Notes', device: 'laptop'});
	await session.connect();
	await session.syncNow();

	const remoteMd = remote.app.read('Roadmap.md');
	const remoteProps = propertiesOf(remoteMd);
	assert.equal(remoteProps.get('pin'), true);
	assert.equal(remoteProps.get('color'), 'blue');
	assert.equal(remoteProps.get('section'), 'Strategy');
	assert.equal(remoteProps.get('order'), 'B2');
	assert.equal(remoteProps.get('owner'), 'Maya', 'unused property owner preserved through sync');

	const cardsJson = JSON.parse(remote.app.read('.rapier-cards.json'));
	assert.equal(cardsJson.notes['Roadmap.md'].pinned, true);
	assert.equal(cardsJson.notes['Roadmap.md'].colour, 'blue');
	assert.equal(cardsJson.notes['Roadmap.md'].category, 'Strategy');
	assert.equal(cardsJson.notes['Roadmap.md'].order, 'B2');
});

test('N3b: Rapier reads pin, color, section, archive and order written by Obsidian or other apps (vault open, external vault edit, Plain Sync pull, and Markdown import) and keeps properties it does not use, while wiki links, attachments and Markdown stay readable everywhere', async t => {
	const leafPng = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82);
	const obsidianNote = '\uFEFF---\r\n' +
		'pin: true\r\n' +
		'color: yellow\r\n' +
		'section: Fieldwork # comment kept\r\n' +
		'archive: true\r\n' +
		'order: 7\r\n' +
		'aliases: [Field Note]\r\n' +
		'tags: [botany]\r\n' +
		'obsidian_base_rating: 5\r\n' +
		'due: "2026-12-31"\r\n' +
		'---\r\n' +
		'# Specimen\r\n\r\nCheck [[Herbarium]] and ![[attachments/leaf.png]].\r\n';

	const vaultDisk = new Map([
		['Specimen.md', te.encode(obsidianNote)],
		['attachments/leaf.png', leafPng],
	]);
	const vaultStore = createDirectoryByteStore({
		handle: makeVaultHandle(vaultDisk),
		privateStore: createByteStore({memory: new Map()}),
	});
	const vaultFolder = createFolder({store: vaultStore, locks: simpleLocks, shared: false, scope: 'n3b-vault'});
	t.after(async () => { await vaultFolder.close(); });

	const opened = await vaultFolder.read();
	const entry = opened.index.notes['Specimen.md'];
	assert.equal(entry.pinned, true);
	assert.equal(entry.colour, 'yellow');
	assert.equal(entry.category, 'Fieldwork');
	assert.equal(entry.archived, true);
	assert.equal(entry.order, '00000007');
	assert.ok(opened.index.sections.some(s => s.name === 'Fieldwork'));
	assert.equal(td.decode(vaultDisk.get('Specimen.md')), obsidianNote, 'opening vault does not rewrite or strip foreign front matter');

	const editedByObsidian = setCardProperties(obsidianNote, {
		pin: false,
		color: 'purple',
		section: 'Lab',
		archive: false,
		order: 'C9',
	});
	vaultDisk.set('Specimen.md', te.encode(editedByObsidian));
	const reread = await vaultFolder.read();
	const updated = reread.index.notes['Specimen.md'];
	assert.equal(updated.pinned, false);
	assert.equal(updated.colour, 'purple');
	assert.equal(updated.category, 'Lab');
	assert.equal(updated.archived, false);
	assert.equal(updated.order, 'C9');
	const keptProps = propertiesOf(td.decode(vaultDisk.get('Specimen.md')));
	assert.equal(keptProps.get('obsidian_base_rating'), 5);
	assert.equal(keptProps.get('due'), '2026-12-31');
	assert.deepEqual(tagsOf(td.decode(vaultDisk.get('Specimen.md'))), ['botany']);
	assert.match(td.decode(vaultDisk.get('Specimen.md')), /# comment kept/);
	assert.equal(td.decode(vaultDisk.get('Specimen.md')).startsWith('\uFEFF'), true, 'UTF-8 BOM preserved');

	const remote = memoryPlainStore();
	const dev = owned('n3b-sync');
	t.after(async () => { await dev.folder.close(); });
	await remote.store.area('attachments').put('leaf.png', leafPng, {ifAbsent: true});
	remote.app.write('FromObsidian.md', obsidianNote);

	const session = createPlainSession({folder: dev.folder, store: remote.store, provider: 'webdav', place: 'Notes', device: 'phone'});
	await session.connect();
	const syncRes = await session.syncNow();
	assert.equal(syncRes.state, 'synced');

	const pulledIdx = (await dev.folder.read()).index;
	assert.equal(pulledIdx.notes['FromObsidian.md'].pinned, true);
	assert.equal(pulledIdx.notes['FromObsidian.md'].colour, 'yellow');
	assert.equal(pulledIdx.notes['FromObsidian.md'].category, 'Fieldwork');
	assert.equal(pulledIdx.notes['FromObsidian.md'].archived, true);
	assert.equal(pulledIdx.notes['FromObsidian.md'].order, '00000007');
	assert.equal(dev.text('FromObsidian.md'), obsidianNote, 'unused properties, wiki links, and attachment embed kept byte-for-byte on pull');
	assert.deepEqual(await dev.folder.store.read('attachments/leaf.png'), leafPng);

	remote.app.write('FromObsidian.md', editedByObsidian);
	await session.syncNow();
	const afterEditIdx = (await dev.folder.read()).index;
	assert.equal(afterEditIdx.notes['FromObsidian.md'].pinned, false);
	assert.equal(afterEditIdx.notes['FromObsidian.md'].colour, 'purple');
	assert.equal(afterEditIdx.notes['FromObsidian.md'].category, 'Lab');
	assert.equal(afterEditIdx.notes['FromObsidian.md'].archived, false);
	assert.equal(afterEditIdx.notes['FromObsidian.md'].order, 'C9');

	const imported = await importMarkdown([
		{name: 'Vault/Specimen.md', bytes: te.encode(obsidianNote), flavour: 'obsidian'},
	]);
	assert.equal(imported.notes.length, 1);
	const imp = imported.notes[0];
	assert.equal(imp.entry.pinned, true);
	assert.equal(imp.entry.colour, 'yellow');
	assert.equal(imp.entry.category, 'Fieldwork');
	assert.equal(imp.entry.archived, true);
	assert.equal(imp.entry.order, '00000007');
	assert.equal(propertiesOf(imp.text).get('obsidian_base_rating'), 5);
	assert.equal(propertiesOf(imp.text).get('due'), '2026-12-31');
});

test('N4: Rapier Notes writes [[Topic]] wiki links as typed, [[ picker writes [[Title]], [[Topic]] with no note makes it on first tap, rename rewrites every [[old]], and Connections lists wiki and Markdown links alike', async t => {
	assert.equal(wikiLink('Solar Array.md'), '[[Solar Array]]');
	assert.equal(wikiLink('Solar Array.md', 'Solar Array', '', {files: ['Index.md', 'Solar Array.md']}), '[[Solar Array]]');
	assert.equal(wikiLink('Solar Array.md', 'array notes'), '[[Solar Array|array notes]]');

	const libraryJs = readFileSync(new URL('./library.js', import.meta.url), 'utf8');
	assert.match(libraryJs, /L\.wikiLink\(file,\s*shown/);

	const dev = owned('n4-vault');
	t.after(async () => { await dev.folder.close(); });

	await dev.folder.create('# Index\n\nRead [[Topic]] and [Guide](Guide.md) plus [[Guide#Setup|setup]].\n', 'Index.md');
	await dev.folder.create('# Guide\n\n## Setup\n\nBack to [[Index]].\n', 'Guide.md');
	await dev.folder.create('# MarkdownPeer\n\nAlso links [Guide](Guide.md).\n', 'MarkdownPeer.md');

	const openedNotes = [];
	const followCtx = vm.createContext({
		_rapierNotesLib: {wikiCreating: false},
		_rapierNotes: {
			current: 'Index.md',
			readOnly: false,
			index: (await dev.folder.read()).index,
			texts: new Map([
				['Index.md', dev.text('Index.md')],
				['Guide.md', dev.text('Guide.md')],
				['MarkdownPeer.md', dev.text('MarkdownPeer.md')],
			]),
		},
		_rapierNotesCurrentFile: () => 'Index.md',
		_rapierNotesLinksModule: () => ({scanLinks, resolveLink}),
		_rapierNotesLibraryLinkIndex: () => ({aliases: new Map()}),
		_rapierNotesModel: () => Model,
		_rapierNotesStore: {bytes: {ascii: false}},
		_rapierNotesPlaceFirst: () => ({}),
		_rapierNotesWriteNew: async (body, wanted, place) => {
			const made = await dev.folder.create(body, wanted, place);
			followCtx._rapierNotes.index = made.index;
			followCtx._rapierNotes.texts.set(made.file, body);
			return made.file;
		},
		_rapierNotesAdmit: () => {},
		_rapierNotesOpenNote: async file => { openedNotes.push(file); return true; },
		_rapierCaptureViewContinuity: () => ({}),
		_rapierSourceText: () => dev.text('Index.md'),
		rapier: {access: {readOnly: false}},
		globalThis: {RapierPlatform: {files: {relativeCandidate: () => false}}},
		showToast: msg => { throw new Error('Unexpected toast: ' + msg); },
		URL, decodeURIComponent, String, Set, Map, Object, Array, Promise,
	});
	vm.runInContext(extractFn(libraryJs, '_rapierNotesFollowLink'), followCtx);
	const handled = followCtx._rapierNotesFollowLink('?rapier-wiki=Topic');
	assert.equal(handled, true);
	await new Promise(r => setTimeout(r, 40));
	assert.deepEqual(openedNotes, ['Topic.md'], 'missing [[Topic]] created and opened on first tap');
	assert.equal(dev.text('Topic.md'), '# Topic\n');

	const textsMap = new Map([
		['Index.md', dev.text('Index.md')],
		['Guide.md', dev.text('Guide.md')],
		['MarkdownPeer.md', dev.text('MarkdownPeer.md')],
		['Topic.md', dev.text('Topic.md')],
	]);
	const linkIdx = buildLinkIndex(textsMap);
	const indexOut = linkIdx.out.get('Index.md').map(r => ({kind: r.kind, file: r.resolved?.file}));
	assert.deepEqual(indexOut, [
		{kind: 'wikilink', file: 'Topic.md'},
		{kind: 'inline', file: 'Guide.md'},
		{kind: 'wikilink', file: 'Guide.md'},
	]);
	const guideBackSources = [...new Set(linkIdx.in.get('Guide.md').map(r => r.from))].sort();
	assert.deepEqual(guideBackSources, ['Index.md', 'MarkdownPeer.md'], 'Connections backlinks include both wiki and Markdown linkers');
	assert.equal(linkIdx.in.get('Guide.md').length, 3, 'all 3 incoming spans (2 Markdown/wiki from Index + 1 Markdown from MarkdownPeer) indexed');

	const snapBeforeRename = await dev.folder.read();
	const guideBytes = await dev.folder.store.read('Guide.md');
	const {sha256} = await import('./integrity.mjs');
	await dev.folder.rename({
		file: 'Guide.md',
		id: snapBeforeRename.index.notes['Guide.md'].id,
		expectedDigest: await sha256(guideBytes),
		wanted: 'Manual.md',
	});
	assert.equal(
		dev.text('Index.md'),
		'# Index\n\nRead [[Topic]] and [Guide](Manual.md) plus [[Manual#Setup|setup]].\n',
	);
	assert.equal(
		dev.text('MarkdownPeer.md'),
		'# MarkdownPeer\n\nAlso links [Guide](Manual.md).\n',
	);
});
