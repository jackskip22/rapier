#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {MessageChannel} from 'node:worker_threads';
import {fileURLToPath} from 'node:url';
import {PARTS, PART_IDS, inlineParts, partElement} from './parts.mjs';
import {carry} from '../skills/rapier-html/wrap.mjs';
import {scanSinksAST} from './check-sinks-ast.mjs';
import {inspect} from './size-ledger.mjs';
import * as RapierEmbedContract from '../packages/rapier-embed/contract.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Row 2 manifest: PARTS registers embed without fetched so Share, wrap.mjs, inlineParts and Android carry and stage it', () => {
	assert.ok(PART_IDS.includes('embed'), 'embed is in PART_IDS');
	const part = PARTS.find(row => row.id === 'embed');
	assert.ok(part, 'tools/parts.mjs declares embed part');
	assert.equal(part.label, 'Embed');
	assert.equal(part.fetched, undefined, 'embed part is carried in saved copies');
	assert.deepEqual(part.scripts, ['editor/embed-part.js']);
	assert.deepEqual(part.styles, []);
	assert.deepEqual(part.globals, {RapierEmbedContract: 'packages/rapier-embed/contract.mjs'});

	const scriptsJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'editor/scripts.json'), 'utf8'));
	assert.ok(scriptsJson.includes('editor/embed-part.js'), 'editor/scripts.json includes editor/embed-part.js');

	const shareJs = fs.readFileSync(path.join(ROOT, 'editor/share.js'), 'utf8');
	assert.ok(shareJs.includes("'embed'"), 'editor/share.js portable parts loop carries embed');

	const wrapMjs = fs.readFileSync(path.join(ROOT, 'skills/rapier-html/wrap.mjs'), 'utf8');
	assert.ok(wrapMjs.includes("'rapier-part-embed'"), 'wrap.mjs carry() carries rapier-part-embed');

	const gradle = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle.kts'), 'utf8');
	assert.ok(gradle.includes('"rapier-embed-*.txt"'), 'Android build.gradle.kts stages rapier-embed-*.txt');

	const baseHtml = '<!doctype html><html><head><meta charset="utf-8"></head><body><script type="application/rapier-runtime" id="rapier-editor-runtime">core</script>\n</body></html>';
	const dummyParts = PART_IDS.map(id => ({id, body: id + '_body', element: partElement(id, id + '_body')}));
	const inlined = inlineParts(baseHtml, dummyParts);
	assert.ok(inlined.includes('id="rapier-part-embed"'), 'inlineParts includes rapier-part-embed');
	const cut = carry(inlined, []);
	assert.ok(cut.includes('id="rapier-part-embed"'), 'wrap.mjs carry() retains rapier-part-embed in base portable copies');

	const embedPartPath = path.join(ROOT, 'editor/embed-part.js');
	assert.ok(fs.existsSync(embedPartPath), 'editor/embed-part.js exists');
	const scan = scanSinksAST(fs.readFileSync(embedPartPath, 'utf8'), 'script');
	assert.deepEqual(scan.sinks, [], 'editor/embed-part.js introduces zero HTML sinks');
	const engineCore = fs.readFileSync(path.join(ROOT, 'editor/engine.js'), 'utf8');
	assert.equal(/\brenderEmbedChrome\s*\(/.test(engineCore), false, 'engine.js delegates renderChrome via _rapierEmbedPart');
	assert.equal(/\b_rapierEmbedPictureLimit\s*\(/.test(engineCore), false, 'engine.js delegates pictureLimit via _rapierEmbedPart');
	assert.equal(/\b_rapierEmbedPost\s*\(/.test(engineCore), false, 'engine.js delegates post via _rapierEmbedPart');
});

test('Row 2 built artifact: rapier.html drops embed protocol, RapierEmbedContract, #embed-status, #embed-refused and #embed-failure-overlay from core', () => {
	const partsDir = path.join(ROOT, 'parts');
	assert.ok(fs.existsSync(partsDir), 'parts/ directory exists');
	const files = fs.readdirSync(partsDir).filter(f => f.startsWith('rapier-embed-') && f.endsWith('.txt'));
	assert.equal(files.length, 1, 'parts/rapier-embed-*.txt exists');

	const pageHtml = fs.readFileSync(path.join(ROOT, 'rapier.html'), 'utf8');
	assert.deepEqual(pageHtml.match(/id="rapier-part-[a-z0-9-]*"/g) || [], [], 'rapier.html has no inline part elements');

	const artifact = inspect(pageHtml);
	const firstScreen = artifact.text('rapier-first-screen.html');
	const coreUi = artifact.text('rapier-ui.html');
	const coreShared = artifact.text('rapier-shared.js');
	const coreEditor = artifact.text('rapier-editor.js');

	assert.equal(firstScreen.includes('id="embed-status"'), false, '#embed-status is out of rapier-first-screen.html');
	assert.equal(firstScreen.includes('id="embed-refused"'), false, '#embed-refused is out of rapier-first-screen.html');
	assert.equal(coreUi.includes('id="embed-failure-overlay"'), false, '#embed-failure-overlay is out of rapier-ui.html');
	assert.equal(coreShared.includes('RapierEmbedContract'), false, 'RapierEmbedContract is out of core rapier-shared.js');
	assert.equal(coreEditor.includes('save-ack does not match a pending save'), false, 'embed protocol handler is out of core rapier-editor.js');
	assert.equal(coreEditor.includes('Another site put Rapier in its page without asking.'), false, 'embed refusal copy is out of core rapier-editor.js');

	const portablePath = path.join(ROOT, 'dist/chatgpt/rapier.html');
	if (fs.existsSync(portablePath)) {
		const portableHtml = fs.readFileSync(portablePath, 'utf8');
		assert.ok(portableHtml.includes('id="rapier-part-embed"'), 'dist/chatgpt/rapier.html carries id="rapier-part-embed"');
	}
});

test('Row 2 VM handshake: plain open stays silent; framed ?embed=1 and window.name="rapier-embed" hold early connect while embed loads; uninvited frame mounts #embed-refused', async t => {
	const engineSrc = fs.readFileSync(path.join(ROOT, 'editor/engine.js'), 'utf8');
	const partsDoorSrc = fs.readFileSync(path.join(ROOT, 'editor/parts.js'), 'utf8');
	const embedPartPath = path.join(ROOT, 'editor/embed-part.js');
	assert.ok(fs.existsSync(embedPartPath), 'editor/embed-part.js exists');
	const embedPartSrc = fs.readFileSync(embedPartPath, 'utf8');

	const coreSliceMatch = engineSrc.match(/function _rapierAdmitParentOrigin\([\s\S]*?function _rapierFrameAuthoritySideEffectsAllowed\([\s\S]*?\n\}/);
	assert.ok(coreSliceMatch, 'core frame authority slice found in editor/engine.js');
	const consumeMatch = engineSrc.match(/async function _rapierConsumeEmbedInitial\(context\) \{[\s\S]*?\n\}/);
	assert.ok(consumeMatch, '_rapierConsumeEmbedInitial found in editor/engine.js');

	const activeTimers = new Set();
	t.after(() => { for (const id of activeTimers) clearTimeout(id); activeTimers.clear(); });

	function createRealm({framed, search = '', winName = '', sameOrigin = false}) {
		const elements = new Map();
		const winListeners = new Map();
		const storageMap = new Map();
		const makeEl = (tag, id = '') => {
			const listeners = new Map();
			const classes = new Set();
			const el = {
				tagName: String(tag || 'DIV').toUpperCase(),
				id,
				hidden: false,
				disabled: false,
				inert: false,
				textContent: '',
				dataset: {},
				style: {},
				children: [],
				parentElement: null,
				isConnected: true,
				classList: {
					add: (...n) => n.forEach(x => classes.add(x)),
					remove: (...n) => n.forEach(x => classes.delete(x)),
					contains: x => classes.has(x),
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
					node.parentElement = this;
					if (node.id) elements.set(node.id, node);
					this.children.push(node);
					return node;
				},
				before(...nodes) {
					if (!this.parentElement) return;
					const idx = this.parentElement.children.indexOf(this);
					for (const n of nodes) {
						n.parentElement = this.parentElement;
						if (n.id) elements.set(n.id, n);
						this.parentElement.children.splice(idx >= 0 ? idx : this.parentElement.children.length, 0, n);
					}
				},
				remove() {
					if (this.id && elements.get(this.id) === this) elements.delete(this.id);
				},
				querySelector(sel) {
					if (sel === 'meta[name="rapier-version"]') return {content: '1.9.0'};
					if (sel === '.top-bar') return topBar;
					return null;
				},
				querySelectorAll() { return []; },
			};
			if (id) elements.set(id, el);
			return el;
		};

		const body = makeEl('body');
		body.classList.add('rapier-first-ready');
		const edgeSwipe = makeEl('div', 'settings-edge-swipe');
		const topBar = makeEl('header');
		const embedSave = makeEl('button', 'btn-embed-save');
		const embedClose = makeEl('button', 'btn-embed-close');
		body.append(edgeSwipe, topBar, embedSave, embedClose);

		const parentWin = framed ? {
			location: sameOrigin ? {origin: 'https://rapier.website'} : { get origin() { throw new Error('cross-origin'); } },
			postMessage() {},
		} : null;

		let needCalls = 0;
		let embedLoaded = false;
		let releaseNeed = null;

		const sandbox = {
			console, URL, URLSearchParams, Blob, TextEncoder, TextDecoder, Map, Set, Object, Array, String, Number, Boolean, Promise, Error, RegExp, Symbol, Math, Date, DOMException, AbortController, MutationObserver: class { observe() {} disconnect() {} },
			crypto: {randomUUID: () => 'req-uuid-1'},
			setTimeout: (fn, ms) => { const id = setTimeout(() => { activeTimers.delete(id); fn(); }, ms); activeTimers.add(id); return id; },
			clearTimeout: id => { activeTimers.delete(id); clearTimeout(id); },
			queueMicrotask,
			requestAnimationFrame: fn => { fn(); return 1; },
			cancelAnimationFrame() {},
			name: winName,
			location: {search, origin: 'https://rapier.website', pathname: '/rapier.html', protocol: 'https:'},
			sessionStorage: {
				getItem: k => storageMap.has(k) ? storageMap.get(k) : null,
				setItem: (k, v) => storageMap.set(k, String(v)),
				removeItem: k => storageMap.delete(k),
			},
			RapierPlatform: {environment: {allowsEmbed: true}},
			RapierEarlyConnects: {take: () => []},
			RapierPreferences: {read: () => false, hold() {}, held: () => ''},
			RapierStorage: {embedDraftPrefix: 'rapier:embed:'},
			RapierTextCodec: {maxDocumentBytes: 26214400, normalizeProtocol: s => String(s).replace(/\r\n?/g, '\n')},
			RapierImageAssets: {PICTURE_BYTES: 16777216},
			RapierSourceStore: {contentIdOf: s => 'cid:' + s.length},
			RapierLedger: {agentActorId: () => 'agent:test'},
			RapierRecoveryWorker: {prepareRecoveryCapture: async () => null, preparedLedger: () => true},
			RAPIER_ACCENT_PRESETS: [{name: 'Teal', accent: '#12A594'}],
			_rapierTextIntegrity: s => 'int:' + s.length,
			_rapierIntegrityMatches: (i, s) => i === 'int:' + s.length,
			_rapierBootFactsPublished: {then: () => ({then() {}})},
			_rapierCarriedDocument: () => false,
			_rapierBrowserPrintPrepare() {},
			_rapierDrawOffered: () => true,
			_rapierPartAvailable: id => id === 'embed' || id === 'notes',
			_rapierNotesPart: null,
			_rapierEmbedPart: null,
			_rapierDialogRuntime: {open: new Map()},
			_rapierUi: {
				embedFailure: {open: false, message: '', purpose: 'save'},
				refs: {embedSave, embedClose},
			},
			rapier: {
				document: {filename: 'document.md', docKind: 'markdown', source: {length: 0}},
				identity: {authority: 'auth-1', epoch: 1, loadToken: 1},
				revision: {generation: 0, settled: 0},
				access: {readOnly: false},
				speech: {active: false},
				composition: {block: null, source: null},
			},
			_rapierCreateSourceStore: s => ({rootId: 'root-0', contentId: 'cid:' + s.length}),
			rapierLoad: async (text, filename) => {
				sandbox.rapier.document.filename = filename;
				sandbox._loadedText = text;
				return {epoch: 1, authority: 'auth-1', documentRevision: 0};
			},
			_rapierLoadReceiptIsCurrent: () => true,
			_markSavedGeneration: async () => true,
			_rapierWithSettledExternalDocument: async fn => ({settled: true, value: fn()}),
			_rapierCaptureSettledExternalDocument: async () => ({
				canonical: sandbox._loadedText || '',
				generation: 1,
				sourceRootId: 'root-1',
				sourceContentId: 'cid:' + (sandbox._loadedText || '').length,
				documentRevision: 1,
				stamp: {documentEpoch: 1},
				metadata: {filename: sandbox.rapier.document.filename, docKind: 'markdown', codeLang: '', documentAuthority: 'auth-1', bom: false},
			}),
			_rapierMutationStamp: () => ({documentEpoch: 1, documentAuthority: 'auth-1', loadToken: 1}),
			_rapierMutationStampSharesDocument: () => true,
			_rapierMutationStampIsCurrent: () => true,
			_rapierMutationBarrierActive: () => false,
			_rapierDocumentFonts: {prepare: async () => true, isPrepared: () => true},
			_rapierSourceText: () => sandbox._loadedText || '',
			_rapierDocumentNameIsAdmissible: name => Boolean(name && !name.includes('/')),
			_classifyDocKind: () => 'markdown',
			_rapierSameDocumentMetadata: () => true,
			_rapierDirtyMarkOwner: {differs: () => false, acknowledge() {}},
			_rapierIsDirty: () => Boolean(sandbox._dirty),
			_rapierSettleInput() {},
			_rapierCommitOpenComposition() {},
			rapierHolds: () => false,
			rapierHold() {},
			rapierSetReadOnly() {},
			rapierSetMode() {},
			renderFilename() {},
			renderReadAloud() {},
			renderVisibleSurfaces() {},
			renderSettings() {},
			_rapierWebMcpSync() {},
			_rapierUiRaise() {},
			openDialog() {},
			closeDialog() {},
			showToast() {},
			srAnnounce() {},
			applyAccent() {},
			applyTheme() {},
			addEventListener(type, fn) {
				if (!winListeners.has(type)) winListeners.set(type, []);
				winListeners.get(type).push(fn);
			},
			removeEventListener(type, fn) {
				const list = winListeners.get(type);
				if (list) { const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); }
			},
			dispatchMessage(ev) {
				for (const fn of [...(winListeners.get('message') || [])]) fn(ev);
			},
			document: {
				readyState: 'complete',
				documentElement: makeEl('html'),
				body,
				activeElement: body,
				getElementById: id => elements.get(id) || null,
				querySelector: sel => body.querySelector(sel),
				querySelectorAll: () => [],
				createElement: tag => makeEl(tag),
				createElementNS: (_ns, tag) => makeEl(tag),
				addEventListener() {},
				removeEventListener() {},
			},
			RapierParts: {
				has: id => id === 'embed',
				ready: id => id === 'embed' && embedLoaded,
				sealed: () => false,
				status: () => ({status: embedLoaded ? 'ready' : 'absent'}),
				pin: () => ({label: 'Embed'}),
				check: async () => {},
				warm() {},
				need: id => {
					assert.equal(id, 'embed');
					needCalls++;
					if (embedLoaded) return Promise.resolve();
					return new Promise(resolve => {
						releaseNeed = () => {
							embedLoaded = true;
							sandbox.RapierEmbedContract = RapierEmbedContract;
							vm.runInContext(embedPartSrc, ctx);
							resolve();
						};
					});
				},
			},
		};
		sandbox.window = sandbox;
		sandbox.globalThis = sandbox;
		sandbox.self = sandbox;
		sandbox.top = framed ? parentWin : sandbox;
		sandbox.parent = framed ? parentWin : sandbox;

		const ctx = vm.createContext(sandbox);
		vm.runInContext(partsDoorSrc.split('const _RAPIER_WEBMCP_TOOLS')[0], ctx);
		vm.runInContext(coreSliceMatch[0] + '\n' + consumeMatch[0], ctx);
		return {
			ctx, sandbox, elements, parentWin,
			get needCalls() { return needCalls; },
			get embedLoaded() { return embedLoaded; },
			finishPartLoad() { if (releaseNeed) { const fn = releaseNeed; releaseNeed = null; fn(); } },
		};
	}

	{
		const plain = createRealm({framed: false});
		const bootCtx = {documentConsumed: false};
		await vm.runInContext('_rapierConsumeEmbedInitial', plain.ctx)(bootCtx);
		assert.equal(plain.needCalls, 0, 'plain first open never loads embed part');
		assert.equal(plain.elements.has('embed-status'), false);
		assert.equal(plain.elements.has('embed-refused'), false);
		assert.equal(plain.elements.has('embed-failure-overlay'), false);
	}

	for (const mode of [{search: '?embed=1', winName: ''}, {search: '', winName: 'rapier-embed'}]) {
		const host = createRealm({framed: true, ...mode});
		const bootCtx = {documentConsumed: false};
		const consumePromise = vm.runInContext('_rapierConsumeEmbedInitial', host.ctx)(bootCtx);
		assert.equal(host.needCalls, 1, 'framed embed open requests embed part');
		assert.equal(host.embedLoaded, false, 'part is still fetching');

		const channel = new MessageChannel();
		t.after(() => { channel.port1.close(); channel.port2.close(); });
		const hostMessages = [];
		channel.port1.on('message', msg => hostMessages.push(msg));
		host.sandbox.dispatchMessage({
			source: host.parentWin,
			origin: 'https://host.example',
			data: {
				type: 'rapier-connect',
				sessionId: 'sess-1',
				documentId: 'doc-1',
				capabilities: ['open', 'read', 'changes', 'close'],
			},
			ports: [channel.port2],
		});

		await new Promise(r => setTimeout(r, 15));
		host.finishPartLoad();
		await consumePromise;
		for (let i = 0; i < 100 && !hostMessages.some(m => m.type === 'connected'); i++) await new Promise(r => setTimeout(r, 10));

		assert.equal(bootCtx.documentConsumed, true);
		assert.equal(host.elements.has('embed-status'), true, '#embed-status mounted lazily');
		assert.equal(host.elements.has('embed-failure-overlay'), true, '#embed-failure-overlay mounted lazily');
		assert.equal(hostMessages.some(m => m.type === 'connected' && m.sessionId === 'sess-1'), true, 'early rapier-connect answered with connected after part loaded');

		channel.port1.postMessage({
			sessionId: 'sess-1',
			documentId: 'doc-1',
			requestId: 'load-1',
			baseRevision: 1,
			type: 'load',
			payload: {content: '# Hello Embed\n\nBody.', filename: 'hello.md', revision: 1},
		});
		for (let i = 0; i < 100 && !hostMessages.some(m => m.type === 'load-ack'); i++) await new Promise(r => setTimeout(r, 10));
		assert.equal(hostMessages.some(m => m.type === 'load-ack' && m.requestId === 'load-1'), true, 'host load acknowledged');

		host.sandbox._dirty = true;
		await vm.runInContext('_rapierEmbedPart.save()', host.ctx);
		for (let i = 0; i < 100 && !hostMessages.some(m => m.type === 'save-request'); i++) await new Promise(r => setTimeout(r, 10));
		const saveReq = hostMessages.find(m => m.type === 'save-request');
		assert.ok(saveReq, 'rapierEmbedSave posts save-request to host');
		assert.equal(saveReq.payload.content, '# Hello Embed\n\nBody.');

		channel.port1.close();
		channel.port2.close();
	}

	{
		const refused = createRealm({framed: true, search: '', winName: '', sameOrigin: false});
		const bootCtx = {documentConsumed: false};
		const consumePromise = vm.runInContext('_rapierConsumeEmbedInitial', refused.ctx)(bootCtx);
		assert.equal(refused.needCalls, 1);
		refused.finishPartLoad();
		await consumePromise;
		assert.equal(bootCtx.documentConsumed, true);
		assert.equal(refused.elements.has('embed-refused'), true, '#embed-refused mounted lazily');
		assert.equal(refused.elements.get('embed-refused').hidden, false);
		assert.ok(refused.elements.get('embed-refused-message').textContent.includes('Another site put Rapier in its page without asking.'));
	}
});
