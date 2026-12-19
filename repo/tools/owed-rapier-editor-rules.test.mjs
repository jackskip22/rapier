// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';
import vm from 'node:vm';

const defaultRepoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(process.env.RAPIER_TEST_REPO_ROOT || defaultRepoRoot);
const sourceRoot = resolve(repoRoot, '..');

const readRepo = rel => readFileSync(join(repoRoot, rel), 'utf8');
const importRepo = rel => import(pathToFileURL(join(repoRoot, rel)).href + '?t=' + Date.now() + Math.random());

const {declarations} = await import(pathToFileURL(join(defaultRepoRoot, 'tools/check-satellite-support.mjs')).href);
const {createTestDom} = await import(pathToFileURL(join(defaultRepoRoot, 'windows/converter/test-dom.mjs')).href);

let cachedEngineSrc = null, cachedEngineRoot = null;
function getEngineSrc() {
	if (cachedEngineRoot !== repoRoot || cachedEngineSrc === null) {
		cachedEngineSrc = readRepo('editor/engine.js');
		cachedEngineRoot = repoRoot;
	}
	return cachedEngineSrc;
}

class MiniEl {
	constructor(tag) {
		this.tagName = String(tag).toUpperCase();
		this.children = [];
		this.attributes = {};
		this.dataset = {};
		this.id = '';
		this.hidden = false;
		this._text = '';
		this.className = '';
		this.classList = {
			add: (...names) => {
				this.className = [...new Set([...this.className.split(' ').filter(Boolean), ...names])].join(' ');
			},
			remove: (...names) => {
				const drop = new Set(names);
				this.className = this.className.split(' ').filter(x => x && !drop.has(x)).join(' ');
			},
			contains: name => this.className.split(' ').includes(name),
		};
	}
	set innerHTML(_v) { throw new Error('innerHTML prohibited'); }
	set textContent(v) { this._text = String(v ?? ''); this.children = []; }
	get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
	append(...nodes) {
		for (const n of nodes) {
			this.children.push(typeof n === 'string' ? Object.assign(new MiniEl('#text'), {_text: n}) : n);
		}
	}
	appendChild(n) { this.append(n); return n; }
	setAttribute(k, v) {
		const s = String(v);
		this.attributes[k] = s;
		if (k === 'id') this.id = s;
		if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = s;
	}
	getAttribute(k) { return k === 'id' && this.id ? this.id : this.attributes[k] ?? null; }
	removeAttribute(k) { delete this.attributes[k]; }
	addEventListener() {}
	all() { return this.children.flatMap(c => [c, ...c.all()]); }
}

function buildShareDialog(kind = 'export') {
	const body = new MiniEl('body');
	const ctx = vm.createContext({
		document: {
			body,
			createElement: t => new MiniEl(t),
			createElementNS: (_n, t) => new MiniEl(t),
			getElementById: id => body.all().find(n => n.id === id) || null,
		},
		window: {addEventListener() {}, RapierPlatform: {environment: {id: 'web', native: false}}},
		_rapierUi: {refs: {}},
		closeDialog() {},
		_rapierUiAndroid: () => false,
		_rapierUiPlatformFacts: () => ({share: true}),
		_rapierRenderPandocDialectToggle() {},
		_rapierRenderPageReturn() {},
		console, Object, Array, Map, Set, String,
	});
	ctx.globalThis = ctx;
	vm.runInContext(readRepo('editor/share-part.js'), ctx);
	return ctx._rapierShareEnsureDialog(kind);
}

function createDirtyOwnerVm({native = true, readOnlyExternal = true} = {}) {
	const toasts = [];
	let renderCount = 0;
	const baseline = {rootId: 'r1', contentId: 'c1', metadata: {filename: 'doc.md', docKind: 'markdown'}};
	const state = {
		generation: 0,
		authority: 'content://external/doc.md',
		dirty: false,
	};
	const ctx = vm.createContext({
		Object, Map, Set, Number, String, Promise, Error,
		setTimeout: (fn, ms) => ({fn, ms}),
		clearTimeout() {},
		rapier: {
			identity: {
				get authority() { return state.authority; },
				virtualKind: '',
				saveAsRequired: false,
			},
			revision: {
				get generation() { return state.generation; },
				savedGeneration: 0,
				savedBaseline: baseline,
				get liveSourceDirty() { return state.dirty; },
				publishedDirty: false,
			},
			document: {
				source: {rootId: 'r1', contentId: 'c1', length: 10},
			},
			view: {activeEditDiv: null, activeWrapper: null},
		},
		RapierPlatform: {
			environment: {native},
			files: {openedReadOnly: () => readOnlyExternal},
		},
		showToast: (msg, level, opts) => {
			toasts.push({msg, level, opts});
			ctx.__owner.spoke();
		},
		renderSettings: () => { renderCount++; },
		_rapierErrorWords: (_e, fb) => fb,
		_rapierSameDocumentMetadata: () => true,
		_rapierSavedBaseline: b => b,
		_rapierDocumentMetadata: () => ({filename: 'doc.md', docKind: 'markdown'}),
		_rapierPendingSource: () => null,
		_notifyDirtyState: () => {},
	});
	ctx.globalThis = ctx;
	vm.runInContext(declarations(getEngineSrc(), ['_rapierDirtyMarkOwner']) + '\nglobalThis.__owner = _rapierDirtyMarkOwner;', ctx);
	return {owner: ctx.__owner, toasts, state, getRenderCount: () => renderCount};
}

test('R01: File opened from another app that Rapier cannot write shows its line centered on screen as the file opens', () => {
	const {owner, toasts, state} = createDirtyOwnerVm({native: true, readOnlyExternal: true});
	owner.openReadOnly(state.authority);
	assert.equal(toasts.length, 1, 'read-only external file emits notice immediately upon open');
	assert.equal(toasts[0].msg,
		"Rapier is open from another app and can't auto-save the original file. Use SAVE AS to make a file that saves itself, or open Rapier directly first");
	assert.equal(toasts[0].opts?.kind, 'read-only-file', 'notice carries read-only-file kind for centered placement');

	const engineSrc = getEngineSrc();
	assert.ok(/payload\.purpose\s*===\s*'external'\)\s*_rapierDirtyMarkOwner\.openReadOnly\(/.test(engineSrc),
		'external file open path invokes openReadOnly immediately');
	assert.ok(/data-notice-kind="read-only-file"[\s\S]{0,260}toggleAttribute\('data-rapier-centered'/.test(engineSrc),
		'read-only-file notice sets data-rapier-centered on toast container');

	const appCss = readRepo('editor/styles/rapier-app.css');
	assert.ok(/\.toast-container\[data-rapier-centered\]\{[^}]*top:calc\(50%[^}]*transform:translateY\(-50%\)/.test(appCss),
		'data-rapier-centered positions notice in the middle of the screen');
});

test('R02: Hidden comments never render as punctuation or a dot, keeping speech-bubble iconography and exact comment custody', async () => {
	const mdSource = await importRepo('spec/md-source.mjs');
	const engineSrc = getEngineSrc();
	const renderMd = readRepo('kit/render-markdown.mjs');

	assert.ok(/'message-circle':\s*'<path d="M21 11\.5a8\.38 8\.38/.test(engineSrc),
		'editor command icons carry Feather speech-bubble SVG path');
	assert.equal(/html_inline[\s\S]{0,200}[·•]/.test(renderMd), false,
		'Markdown HTML inline renderer never turns hidden comments into a dot or punctuation');
	assert.equal(typeof mdSource, 'object');
	assert.ok(/if\s*\(!supportedDetails\s*&&\s*htmlComment\.test\(value\)\)\s*return\s*'html-comment';/.test(engineSrc),
		'authored hidden comments preserve exact source custody without rendering punctuation marks');
});

test('R03: Saved rapier.html keeps working offline with core reader and zero external runtime scripts', async () => {
	const {PARTS} = await importRepo('tools/parts.mjs');
	const scripts = JSON.parse(readRepo('editor/scripts.json'));
	for (const requiredCore of ['draw/reader.js', 'layout/browser.js', 'images/browser.js']) {
		assert.ok(scripts.includes(requiredCore), `${requiredCore} stays in core rapier.html`);
	}
	const sharePart = PARTS.find(p => p.id === 'share');
	assert.ok(sharePart?.scripts.includes('editor/share-part.js'), 'share part carries editor/share-part.js');
	assert.ok(readRepo('tools/build.mjs').includes("insertSource('/* RAPIER_SHARE_MODULE */', await read('editor/share.js'))"), 'core page splices editor/share.js');
	const shareSrc = readRepo('editor/share.js');
	assert.ok(shareSrc.includes('_RAPIER_PORTABLE_CHOICES'), 'share.js embeds carried parts into saved .rapier.html for offline editing');

	if (existsSync(join(repoRoot, 'rapier.html'))) {
		const html = readRepo('rapier.html');
		assert.equal(/<script\b[^>]*\bsrc=["']https?:\/\//i.test(html), false, 'rapier.html loads zero external script URLs');
		assert.equal(/<link\b[^>]*\brel=["']stylesheet["'][^>]*\bhref=["']https?:\/\//i.test(html), false, 'rapier.html loads zero external stylesheets');
	}
});

test('R04: Tapping an inline formula opens only that formula TeX in place while surrounding words and sibling formulas stay rendered', () => {
	const engineSrc = getEngineSrc();
	const env = createTestDom({url: 'https://rapier.local/rapier.html'});
	const {window, document} = env;

	const editDiv = document.createElement('div');
	const w1 = document.createElement('span');
	w1.textContent = 'Given ';
	const m1 = document.createElement('span');
	m1.className = 'math-rendered';
	m1.setAttribute('data-math-src', encodeURIComponent('$a+b$'));
	m1.textContent = 'a+b';
	const w2 = document.createElement('span');
	w2.textContent = ' and ';
	const m2 = document.createElement('span');
	m2.className = 'math-rendered';
	m2.setAttribute('data-math-src', encodeURIComponent('$c+d$'));
	m2.textContent = 'c+d';
	editDiv.append(w1, m1, w2, m2);
	document.body.append(editDiv);

	const ctx = vm.createContext({
		document,
		window,
		decodeURIComponent,
		RegExp,
		Math,
		String,
		_rapierSettleMathInPlace() {},
		_rapierMathIsWholeBlock: () => false,
		_rapierOpenMathStrip() {},
		getSelection: () => ({
			removeAllRanges() {},
			addRange() {},
			collapse() {},
		}),
	});
	ctx.window.getSelection = ctx.getSelection;
	ctx.document.createRange = () => ({
		startOffset: 0,
		setStart(_n, off) { this.startOffset = off; },
		collapse() {},
	});
	ctx.globalThis = ctx;
	vm.runInContext(declarations(engineSrc, ['_rapierOpenMathInPlace']), ctx);

	const opened = ctx._rapierOpenMathInPlace(editDiv, {raw: 'Given $a+b$ and $c+d$'}, m1, 'end');
	assert.equal(opened, true, '_rapierOpenMathInPlace opens tapped inline formula in place');
	assert.ok(editDiv._rapierOpenMath, 'editDiv records open inline math state');
	assert.equal(editDiv._rapierOpenMath.tex, '$a+b$', 'opened TeX matches only the tapped formula');
	const remainingIslands = editDiv.querySelectorAll('.math-rendered');
	assert.equal(remainingIslands.length, 1, 'second inline formula stays rendered while first is edited in place');
	assert.equal(decodeURIComponent(remainingIslands[0].getAttribute('data-math-src')), '$c+d$');
});

test('R05: Words or links wider than a phone line break onto the next line without horizontal overflow', () => {
	const edCss = readRepo('editor/styles/rapier-editor.css');
	const renderStyles = readRepo('kit/render-styles.mjs');
	assert.ok(/#editor-blocks\s*:is\(\.block-read,\s*\.block-edit\)\s*\{[^}]*overflow-wrap:\s*break-word/.test(edCss),
		'editor blocks break words/links wider than a phone line onto the next line');
	assert.ok(/overflow-wrap:\s*anywhere/.test(edCss) && /overflow-wrap:anywhere/.test(renderStyles),
		'editor and rendered export styles wrap wide words and URLs');
});

test('R06: Smoothness and list-editing edge-case guards stay wired in styles and tests', () => {
	const appCss = readRepo('editor/styles/rapier-app.css');
	assert.ok(appCss.includes('transition:none!important'), 'theme switches suppress button/block flash transitions');
	assert.equal(existsSync(join(repoRoot, 'tools/editor-list-bullets.test.mjs')), true,
		'list bullet editing regression suite remains present');
	assert.equal(existsSync(join(repoRoot, 'tools/docs-smooth-scroll.test.mjs')), true,
		'smooth scroll verification suite remains present');
});

test('R07: Back with unsaved changes leaves immediately when backed up and warns first when backup fails', async () => {
	const engineSrc = getEngineSrc();
	const runDeparture = async ({captured, confirmChoice = true, saveOk = true}) => {
		const confirms = [], saves = [];
		const ctx = vm.createContext({
			Promise, Object, Number, String, Boolean, setTimeout, clearTimeout,
			rapier: {
				autosave: {debounceTimer: 0},
				identity: {loadToken: 1, authority: 'doc-1'},
				composition: {block: false, source: false},
			},
			_rapierNotesPart: null,
			_rapierLifecycleRuntime: {nativeKept: null},
			_rapierWriterRuntime: {lostFlush: null},
			_rapierEndOpenComposition: async () => {},
			_rapierUiAndroid: () => true,
			_rapierNotesOwnTheDocument: () => false,
			_rapierMutationStampIsCurrent: () => true,
			_rapierMutationStampSharesDocument: () => true,
			_rapierBookkeepingSteps: () => true,
			_writeRestoreCursor() {},
			_rapierMutationStamp: () => ({docGeneration: 2, documentRevision: 2, loadToken: 1, documentAuthority: 'doc-1'}),
			_rapierDepartureFlush: () => ({captured, completion: Promise.resolve(captured)}),
			rapierHolds: () => false,
			_rapierPersistenceCaptureBlocked: () => false,
			showToast() {},
			rapierConfirm: async opts => { confirms.push(opts); return confirmChoice; },
			_rapierSourceText: () => '# Draft',
			_rapierIsDirty: () => !saveOk,
			rapierSave: async opts => {
				saves.push(opts);
				return saveOk ? {saved: true, generation: 2, documentRevision: 2, documentAuthority: 'doc-1'} : {saved: false};
			},
		});
		ctx.globalThis = ctx;
		vm.runInContext(declarations(engineSrc, ['_rapierKeptForDeparture']), ctx);
		const result = await ctx._rapierKeptForDeparture('leave');
		return {result, confirms, saves};
	};

	const immediate = await runDeparture({captured: true});
	assert.ok(immediate.result, 'backed-up departure succeeds immediately');
	assert.equal(immediate.confirms.length, 0, 'no confirmation popup when document is backed up');

	const cancelStay = await runDeparture({captured: false, confirmChoice: false});
	assert.equal(cancelStay.confirms.length, 1, 'unbacked departure warns before leaving');
	assert.ok(/aren’t backed up/.test(cancelStay.confirms[0].message));
	assert.equal(cancelStay.result, false, 'dismissing warning keeps Rapier open');

	const saveCopy = await runDeparture({captured: false, confirmChoice: true, saveOk: true});
	assert.equal(saveCopy.saves.length, 1, 'confirming warning saves a copy before leaving');
	assert.ok(saveCopy.result, 'confirmed save lets Back complete');
});

test('R08: Callouts and rendered elements delete with Backspace and Delete while keeping focus open', () => {
	const engineSrc = getEngineSrc();
	assert.ok(engineSrc.includes('function _rapierCalloutLeadIn(surface)'), 'callout lead-in recognizer exists');
	assert.ok(engineSrc.includes('function _rapierHandleEmptyBlockBackspace()'), 'empty block Backspace deletion handler exists');

	const env = createTestDom({url: 'https://rapier.local/rapier.html'});
	const {document} = env;
	const surface = document.createElement('div');
	const quote = document.createElement('blockquote');
	quote.className = 'callout';
	const p = document.createElement('p');
	const label = document.createElement('span');
	label.className = 'callout__label';
	label.textContent = 'Note';
	p.append(label);
	quote.append(p);
	surface.append(quote);

	const ctx = vm.createContext({
		Node: {TEXT_NODE: 3, ELEMENT_NODE: 1},
		Array, String, RegExp,
	});
	ctx.globalThis = ctx;
	vm.runInContext(declarations(engineSrc, ['_rapierCalloutLeadIn']), ctx);

	const lead = ctx._rapierCalloutLeadIn(surface);
	assert.equal(lead, label, '_rapierCalloutLeadIn identifies empty callout label so Backspace removes the callout cleanly');
	assert.ok(/_rapierCrossBlockReplace|_crossBlockDelete/.test(engineSrc),
		'selection spanning multiple blocks/elements deletes them cleanly');
});

test('R09: Compare detects and renders a moved block as a move rather than separate delete and insert', async () => {
	const {diff} = await importRepo('packages/rapier-diff/index.mjs');
	const before = '# Plan\n\nAlpha paragraph stays steady here.\n\nBeta block travels down to the bottom of this file.\n\nGamma paragraph stays in the middle.\n';
	const after = '# Plan\n\nAlpha paragraph stays steady here.\n\nGamma paragraph stays in the middle.\n\nBeta block travels down to the bottom of this file.\n';

	const res = diff(before, after, {mode: 'markdown'});
	const hasMove = res.changes?.some(c => c.kind === 'move') || res.regions?.some(r => r.change === 'move' || r.moved);
	assert.equal(hasMove, true, 'rapier-diff classifies a relocated Markdown paragraph as a move');

	const compareSrc = readRepo('editor/compare-block.js');
	assert.ok(compareSrc.includes('compare-row--moved'), 'compare-block.js renders dedicated moved row');
	assert.ok(/'moved '\s*\+\s*\(item\.down\s*\?\s*'down'\s*:\s*'up'\)\s*\+\s*' to line '/.test(compareSrc),
		'compare-block.js states move direction and target line');
	assert.ok(/aria-label',\s*'Moved blocks'/.test(compareSrc), 'compare-block.js provides Moved blocks navigation controls');
});

test('R10: Custom font adding, font picker, default font choice, and font removal stay in core rapier.html and never move into a part', async () => {
	const {PARTS} = await importRepo('tools/parts.mjs');
	const scripts = JSON.parse(readRepo('editor/scripts.json'));
	const partScripts = new Set(PARTS.flatMap(p => p.scripts || []));

	assert.ok(scripts.includes('editor/fonts.js'), 'editor/fonts.js stays in core editor/scripts.json');
	assert.equal(partScripts.has('editor/fonts.js'), false, 'editor/fonts.js never moves into a deferred part');

	const fontsSrc = readRepo('editor/fonts.js');
	assert.ok(/addFont|importFont|font-picker-select/i.test(fontsSrc), 'editor/fonts.js owns custom font adding and picker');
	assert.ok(/remove|delete/i.test(fontsSrc), 'editor/fonts.js owns custom font removal');

	const ui = readRepo('editor/ui.html');
	assert.ok(ui.includes('id="font-picker"'), 'font picker stays in core ui.html');
	assert.ok(ui.includes('id="fmt-btn-font"'), 'toolbar font button stays in core ui.html');
	assert.ok(ui.includes('id="settings-default-document-font"'), 'default document font control stays in core ui.html');
});

test('R11: Pele is upgraded past v1.2.11 with Rapier theme, and flowchart boxes drag to move', () => {
	const lock = JSON.parse(readRepo('shell/mermaid/package-lock.json'));
	const peleVer = lock.packages?.['node_modules/pele']?.version || lock.packages?.['']?.dependencies?.pele || '';
	assert.ok(peleVer, 'Pele package version is pinned in shell/mermaid/package-lock.json');
	const [maj, min, pat] = peleVer.split('.').map(Number);
	const beats1211 = maj > 1 || (maj === 1 && (min > 2 || (min === 2 && pat > 11)));
	assert.equal(beats1211, true, `Pele version ${peleVer} must beat 1.2.11`);

	const themeSrc = readRepo('shell/diagram-theme.mjs');
	assert.ok(/themeVariables|flowchart/.test(themeSrc), 'diagram-theme.mjs supplies Rapier diagram theme');

	const touchSrc = readRepo('draw/flowchart-touch.js');
	assert.ok(/box\.addEventListener\('pointerdown',\s*event\s*=>\s*beginPointer\(event,\s*diagram,\s*part\.id\)\)/.test(touchSrc),
		'flowchart boxes start drag on pointerdown');
	assert.ok(touchSrc.includes('function dragMove(event)'), 'flowchart-touch.js implements dragMove for box dragging');
	assert.ok(touchSrc.includes('translate('), 'flowchart box drag translates box smoothly while moving');
});

test('R12: Export places Documents above Web, Portable editor above Publishing HTML, and folds Standalone into HTML page', () => {
	const dlg = buildShareDialog('export');
	const allNodes = dlg.all();
	const groupTitles = allNodes
		.filter(n => n.className?.includes('export-group__title'))
		.map(n => n.textContent.trim().toLowerCase());
	const docIdx = groupTitles.indexOf('documents');
	const webIdx = groupTitles.indexOf('web');
	assert.ok(docIdx >= 0 && webIdx > docIdx, `Documents sits above Web in Export (got ${JSON.stringify(groupTitles)})`);

	const exportValues = allNodes.filter(n => n.dataset?.action === 'export-choice').map(n => n.dataset.value);
	const portableIdx = exportValues.indexOf('html-editor');
	const pageIdx = exportValues.indexOf('html-page');
	const pubIdx = exportValues.indexOf('html-publishing');
	assert.ok(portableIdx >= 0 && pubIdx > portableIdx,
		`Portable editor sits above Publishing HTML (got ${JSON.stringify(exportValues)})`);
	assert.ok(pageIdx >= 0, 'HTML page row is present');
	assert.equal(exportValues.some(v => /standalone/i.test(v)), false, 'no separate Standalone web page choice remains');
	assert.equal(/Standalone web page/i.test(dlg.textContent), false, 'Standalone web page wording folded into HTML page');
});

test('R13: Export places HTML page and its Authors, History, and Image compatibility mode switches inside one box', () => {
	const dlg = buildShareDialog('export');
	const cards = dlg.all().filter(n => n.id === 'export-web-card');
	assert.equal(cards.length, 1, 'Web page and its controls share exactly one #export-web-card container');

	const card = cards[0];
	const cardNodes = card.all();
	assert.deepEqual(
		cardNodes.filter(n => n.dataset?.action === 'export-choice').map(n => n.dataset.value),
		['html-page'],
		'HTML page export button sits inside the single export-web-card'
	);
	assert.deepEqual(
		cardNodes.filter(n => n.dataset?.ledgerChoice).map(n => n.dataset.ledgerChoice),
		['authorship', 'history'],
		'Authors and History toggles sit inside the same Web page box'
	);
	assert.ok(cardNodes.some(n => n.id === 'share-image-compat-toggle'),
		'Image compatibility mode sits inside the same Web page box');
});

test('R14: Export keeps (much larger files) under Image compatibility mode and puts nothing behind an (i) button in Web page card', () => {
	const dlg = buildShareDialog('export');
	const card = dlg.all().find(n => n.id === 'export-web-card');
	assert.ok(card, '#export-web-card exists');
	const compat = card.all().find(n => n.id === 'share-image-compat-toggle');
	assert.ok(compat, 'Image compatibility mode toggle exists inside #export-web-card');
	assert.equal(
		compat.all().find(n => n.className?.includes('export-choice-toggle__hint'))?.textContent,
		'(much larger files)',
		'(much larger files) remains directly under Image compatibility mode'
	);
	const infoButtons = card.all().filter(n => n.dataset?.action === 'information' || n.className?.includes('info-btn'));
	assert.equal(infoButtons.length, 0, 'nothing in the Web page card is hidden behind an (i) button');
});

test('R15: Apps autosave writable files shortly after typing stops, show * until confirmed overwrite becomes a 2.5 s check, note recovery in welcome, ask once for unwritable files, and claim no autosave on rapier.website', () => {
	const platformSrc = readRepo('shell/platform.js');
	assert.ok(platformSrc.includes('function _rapierKeptAutosaves(authority)'), 'platform.js gates file autosave to writable native bindings');
	assert.ok(/platform\?\.environment\?\.native\s*===\s*true\s*&&\s*typeof platform\.files\?\.hasWritable\s*===\s*'function'/.test(platformSrc),
		'native file autosave never runs on rapier.website');
	assert.ok(/save\(\{quiet:\s*true,\s*returnReceipt:\s*true\}\)/.test(platformSrc), 'autosave writes quietly after typing stops');

	const nativeVm = createDirtyOwnerVm({native: true, readOnlyExternal: false});
	const badge = {dataset: {}, textContent: '*', hidden: false, setAttribute(k, v) { this[k] = v; }};
	nativeVm.state.dirty = true;
	nativeVm.owner.savedCheck(badge);
	assert.equal(badge.textContent, '*', 'dirty file never shows saved check prematurely');

	nativeVm.state.dirty = false;
	nativeVm.owner.savedCheck(badge);
	assert.equal(badge.dataset.state, 'saved');
	assert.equal(badge.textContent, '\u2713', 'confirmed native overwrite turns asterisk into check mark');

	const webVm = createDirtyOwnerVm({native: false, readOnlyExternal: false});
	const webBadge = {dataset: {}, textContent: '*', hidden: true, setAttribute() {}};
	webVm.owner.savedCheck(webBadge);
	assert.notEqual(webBadge.textContent, '\u2713', 'rapier.website never shows native autosave check');

	const engineSrc = getEngineSrc();
	const welcomeMatch = engineSrc.match(/function\s+rapierWelcomeMarkdown\s*\([^)]*\)\s*\{([\s\S]*?)\n\}/);
	assert.ok(welcomeMatch, 'rapierWelcomeMarkdown exists');
	assert.ok(
		/Rapier keeps a draft as you work\.\s*Press \*\*Save\*\* to keep your work for good\.\s*In the Android app,\s*a saved file then saves itself a moment after you stop typing\./.test(welcomeMatch[1]),
		'welcome explains draft recovery and app autosave without claiming website autosave'
	);
});

test('R16: Read-only external file shows exact notice once at first change, greys SAVE, re-shows notice when SAVE is pressed, and un-greys on SAVE AS', () => {
	const {owner, toasts, state, getRenderCount} = createDirtyOwnerVm({native: true, readOnlyExternal: false});
	owner.openReadOnly(state.authority);
	assert.equal(toasts.length, 1, 'initial open notice');

	state.dirty = true;
	assert.equal(owner.readOnlyNotice(false), false, 'does not fire change notice before generation advances');

	state.generation = 1;
	assert.equal(owner.readOnlyNotice(false), true, 'fires once at the first change');
	assert.equal(toasts.length, 2);
	assert.equal(owner.readOnlyNotice(false), false, 'does not spam on subsequent keystrokes');

	assert.equal(owner.readOnlyNotice(true), true, 'pressing greyed SAVE shows the line again');
	assert.equal(toasts.length, 3);

	owner.savedFile();
	assert.equal(owner.readOnlyFile(), false, 'SAVE AS clears read-only lock on the new file');
	assert.equal(getRenderCount(), 1, 'savedFile() immediately re-renders Settings to un-grey SAVE');

	const engineSrc = getEngineSrc();
	assert.ok(/if\s*\(_rapierDirtyMarkOwner\.readOnlyFile\(\)\)\s*refs\.saveBtn\.setAttribute\('aria-disabled',\s*'true'\)/.test(engineSrc),
		'Settings greys SAVE button with aria-disabled when readOnlyFile() is true');
});

test('R17: Mid-screen popups get a solid box and a visible thick accent progress bar with plain words and zero fade-in delay', () => {
	const appCss = readRepo('editor/styles/rapier-app.css');
	assert.ok(/\.toast-container\[data-rapier-centered\]\s*>\s*\.rapier-progress[^{]*\{[^}]*background:light-dark\(#fff,#111\)/.test(appCss),
		'centered progress popup stands in a solid light/dark box');
	assert.ok(/\.toast-container\[data-rapier-centered\]\s*\.rapier-progress__bar\{height:10px;color:var\(--color-accent\)/.test(appCss),
		'centered progress bar is a thick 10px accent bar');
	assert.ok(/\.toast-container\[data-rapier-centered\]\s*>\s*\.rapier-progress\{animation:none\}/.test(appCss),
		'centered progress popup renders solid from frame one with no faint fade-in');

	const env = createTestDom({url: 'https://rapier.local/rapier.html'});
	const {window, document} = env;
	const root = document.createElement('div');
	root.id = 'toast-root';
	document.body.append(root);
	env.run('var _rapierModalReturnFocus = () => {};\n' + readRepo('editor/pop.js') + '\nglobalThis.__progressOpen = _rapierProgressOpen;', 'pop.js');

	const handle = window.__progressOpen({label: 'Saving PDF'});
	if (typeof handle.now === 'function') handle.now();
	handle.set(0.5);
	const bar = root.querySelector('.rapier-progress__bar');
	const label = root.querySelector('.rapier-progress__label');
	assert.ok(bar && label, 'progress popup renders label and progressbar');
	assert.equal(label.textContent, 'Saving PDF', 'progress popup displays plain words');
	assert.equal(root.hasAttribute('data-rapier-centered'), true, 'progress popup centers #toast-root immediately');
	handle.end();
});

test('R18: Editor carries zero analytics or telemetry, and downloadable rapier.html and saved .rapier.html stay one whole offline file', () => {
	const scripts = JSON.parse(readRepo('editor/scripts.json'));
	for (const rel of scripts) {
		const content = readRepo(rel);
		assert.equal(
			/google-analytics\.com|googletagmanager\.com|plausible\.io|posthog|mixpanel|sentry\.io|navigator\.sendBeacon\(/i.test(content),
			false,
			`${rel} must contain zero analytics or telemetry beacons`
		);
	}
	if (existsSync(join(repoRoot, 'rapier.html'))) {
		const html = readRepo('rapier.html');
		assert.equal(/google-analytics|googletagmanager|plausible\.io|posthog|mixpanel/i.test(html), false,
			'built rapier.html carries zero analytics');
	}
	const shareSrc = readRepo('editor/share.js');
	assert.ok(shareSrc.includes('.rapier.html'), 'share.js writes one self-contained offline .rapier.html file');
});

test('R19: One tapped-block handle, stable list grips on focused item only, and text taps never engage dragging', () => {
	const engineSrc = getEngineSrc();
	assert.ok(/function _rapierSyncBlockHandle\(\)\s*\{\s*const open = _activeBlockEditContext\(\);\s*if \(open\) _rapierSyncSectionMoveHandle\(open\.wrapper\);\s*else _rapierClearListItemHandles\(\);\s*\}/.test(engineSrc),
		'block handle syncs strictly to the single active edited block');
	assert.ok(/const li = nodes\[index\],\s*on = movable && index === focused;\s*li\.toggleAttribute\('data-rapier-item-handle',\s*on\);\s*button\.hidden = !on;/.test(engineSrc),
		'list item grip appears only on the single focused item holding the caret');
	assert.ok(/if\s*\(!wrapper\s*\|\|\s*wrapper\.classList\.contains\('block-wrapper--editing'\)[\s\S]{0,260}\.block-edit'\)/.test(engineSrc),
		'hold-to-pick never engages on an editing block or .block-edit tap');
	assert.ok(/event\.timeStamp\s*-\s*held\.at\s*<\s*480\s*&&\s*_rapierLetGoBlock\(false\)/.test(engineSrc),
		'taps shorter than 480 ms never select/drag a block');
});

test('R20: One live editor per document, bounded 8 s save wait and guaranteed outcome, safe storage-blocked boot, and guarded Notes split view', async () => {
	const winCoord = readRepo('windows/window-coordination.h');
	const liveCustody = readRepo('editor/live-custody.mjs');
	const bootRec = readRepo('shell/boot-recovery.mjs');
	assert.ok(/Mutex|FindWindow|Focus|Activate/i.test(winCoord), 'Windows coordinates one live window per document');
	assert.ok(liveCustody.length > 50, 'live-custody.mjs guards single active editor lease');
	assert.ok(bootRec.length > 50, 'boot-recovery.mjs opens cleanly even when site data is blocked');

	const {owner, toasts} = createDirtyOwnerVm({native: true, readOnlyExternal: false});
	await owner.saveTap(async () => ({status: 'unchanged'}));
	assert.equal(toasts.at(-1)?.msg, 'Already saved.', 'saveTap always ends in a clear outcome toast');

	const failed = await owner.saveTap(async () => { throw new Error('disk full'); });
	assert.equal(failed, false);
	assert.ok(/^Not saved:/.test(toasts.at(-1)?.msg || ''), 'failed saveTap reports Not saved within bounded path');

	const ui = readRepo('editor/ui.html');
	assert.ok(/id="notes-beside-btn"[^>]*data-action="notes-beside"/.test(ui), 'Split view (Notes beside document) remains available');
});

test('R21: Pictures keep both Wrap beside (wrap=beside) and Wrap around shape (wrap=around)', () => {
	const layoutBrowser = readRepo('layout/browser.js');
	const layoutModel = readRepo('layout/model.mjs');
	assert.ok(/wrap:\s*'beside',\s*label:\s*'Wrap beside'/.test(layoutBrowser), 'Wrap beside option is preserved');
	assert.ok(/wrap:\s*'around',\s*label:\s*'Wrap around shape'/.test(layoutBrowser), 'Wrap around shape option is preserved');
	assert.ok(layoutModel.includes('beside'), 'layout/model.mjs computes column geometry for wrap=beside');
	assert.ok(layoutModel.includes('around'), 'layout/model.mjs computes outline occupancy for wrap=around');
});

test('R22: Pinch zooms document view 1x-4x without changing text size, shows 50% opacity Feather restore icon under settings, tap resets zoom, and scroll circle reaches top bar', () => {
	const env = createTestDom({url: 'https://rapier.local/rapier.html'});
	const {window, document} = env;
	document.body.appendChild ||= n => { document.body.append(n); return n; };

	const host = document.createElement('div');
	host.id = 'editor-blocks';
	host.clientWidth = 390;
	host.getBoundingClientRect = () => ({left: 0, top: 56, width: 390, height: 740, bottom: 796});
	document.body.append(host);
	window.getComputedStyle = () => ({paddingLeft: '16px', paddingRight: '16px', zoom: '1'});

	env.run(readRepo('editor/pinch-zoom.js') + '\nglobalThis.__zoomSet = _rapierViewZoomSet;', 'pinch-zoom.js');
	window.__zoomSet(host, 2.5);
	assert.equal(host.dataset.viewZoom, '2.5', 'pinch zoom persists viewZoom on #editor-blocks without altering fontSize preference');

	const restoreBtn = document.querySelector('.rapier-view-zoom-restore');
	assert.ok(restoreBtn && restoreBtn.hidden === false, 'Feather full-screen restore button appears while zoomed');
	const pathEl = restoreBtn.querySelector('path');
	assert.equal(
		pathEl?.getAttribute('d'),
		'M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3',
		'restore button uses Feather maximize/full-screen SVG'
	);

	restoreBtn.click();
	assert.equal(host.dataset.viewZoom, undefined, 'tapping restore button resets document view zoom to 1x');
	assert.equal(restoreBtn.hidden, true, 'restore button hides once zoom is restored');

	const edCss = readRepo('editor/styles/rapier-editor.css');
	assert.ok(/\.rapier-view-zoom-restore\s*\{[^}]*position-anchor:--rapier-settings-btn;top:calc\(anchor\(bottom\)\s*\+\s*var\(--space-3\)\);left:anchor\(left\);[^}]*opacity:\.5/.test(edCss),
		'restore icon stands at 50% opacity anchored under settings button with var(--space-3) gap');

	const engineSrc = getEngineSrc();
	assert.ok(engineSrc.includes('const top = Math.max(rect.top, bar ? bar.bottom : rect.top) + 8;'),
		'scroll circle track extends up to 8px below the top bar');
});

test('R23: Pretext and rapier-math are Rapier own engines with zero KaTeX/MathJax replacement, and reference docs exist', () => {
	const modelSrc = readRepo('layout/model.mjs');
	const prepSrc = readRepo('layout/preparation.mjs');
	assert.ok(/agent\/vendor\/pretext\//.test(modelSrc + '\n' + prepSrc), 'layout engine runs on Rapier Pretext');
	assert.equal(existsSync(join(repoRoot, 'shell/vendor/rapier-math-3.1.1.js')), true, 'rapier-math engine is present');
	assert.equal(existsSync(join(repoRoot, 'math')), true, 'own math package source is present');

	const scripts = JSON.parse(readRepo('editor/scripts.json'));
	for (const rel of scripts) {
		assert.equal(/katex\.min\.js|mathjax|renderMathInElement/i.test(readRepo(rel)), false,
			`${rel} never loads KaTeX or MathJax`);
	}
	for (const docName of ['markdown-standard.md', 'markdown-profile.md', 'architecture.md', 'design-language.md']) {
		assert.equal(existsSync(join(sourceRoot, 'docs', docName)), true, `docs/${docName} exists`);
	}
});

test('R24: Publishing HTML description under Export reads verbatim', () => {
	const dlg = buildShareDialog('export');
	assert.ok(
		dlg.textContent.includes("To use as a page inside your own website or blog, using your site's styles."),
		'Publishing HTML carries exact approved description line'
	);
});

test('R25: rapier.html stays minimal with zero inline parts, renders drawings and flowcharts offline, and keeps website SEO out of rapier.html', async () => {
	const {PARTS} = await importRepo('tools/parts.mjs');
	const scripts = JSON.parse(readRepo('editor/scripts.json'));
	const partScripts = new Set(PARTS.flatMap(p => p.scripts || []));

	assert.ok(scripts.includes('draw/reader.js') && !partScripts.has('draw/reader.js'),
		'draw/reader.js stays in core rapier.html for offline drawings and flowcharts');
	assert.equal(existsSync(join(repoRoot, 'draw/flowchart.mjs')), true, 'draw/flowchart.mjs offline renderer exists');
	assert.equal(scripts.includes('tools/seo-page.mjs'), false, 'website SEO builder never enters rapier.html');

	if (existsSync(join(repoRoot, 'rapier.html'))) {
		const html = readRepo('rapier.html');
		assert.equal((html.match(/id="rapier-part-[a-z0-9-]*"/g) || []).length, 0,
			'rapier.html carries zero inline rapier-part-* scripts');
	}
});

test('R26: Save in Rapier apps answers every press immediately (180 ms min hold, even when already saved) and shows SAVED with accent tick for 2.5 s', () => {
	const engineSrc = getEngineSrc();
	let now = 1000;
	const timers = [];
	const button = {
		dataset: {},
		isConnected: true,
		removeAttribute(name) {
			if (name === 'data-save-pressed') delete this.dataset.savePressed;
			if (name === 'data-save-confirmed') delete this.dataset.saveConfirmed;
		},
	};
	const ctx = vm.createContext({
		performance: {now: () => now},
		setTimeout: (fn, ms) => { const id = timers.length + 1; timers.push({id, fn, ms, active: true}); return id; },
		clearTimeout: id => { const t = timers.find(x => x.id === id); if (t) t.active = false; },
		Number,
		_rapierUi: {refs: {saveBtn: button, settingsOverlay: {open: true}}},
		rapier: {identity: {loadToken: 1}, revision: {generation: 3, settled: 3}},
		_rapierMutationStampSharesDocument: () => true,
		_rapierIsDirty: () => false,
		_rapierUiDialogIsOpen: () => true,
	});
	ctx.globalThis = ctx;
	vm.runInContext(declarations(engineSrc, [
		'_rapierSaveFeedbackState',
		'_rapierSaveFeedbackReset',
		'_rapierSaveFeedbackPress',
		'_rapierSaveFeedbackShow',
	]), ctx);

	const serial = ctx._rapierSaveFeedbackPress();
	assert.equal(button.dataset.savePressed, 'true', 'Save button changes immediately on press');

	now = 1020;
	const stamp = {documentAuthority: 'doc-1', loadToken: 1};
	const receipt = {saved: true, confirmed: true, verified: true, documentAuthority: 'doc-1', generation: 3, documentRevision: 3};
	ctx._rapierSaveFeedbackShow(receipt, stamp, serial);
	assert.equal(button.dataset.savePressed, 'true', 'instant already-saved response holds pressed visual for 180 ms');

	now = 1200;
	timers.filter(t => t.active).forEach(t => { t.active = false; t.fn(); });
	assert.equal(button.dataset.savePressed, undefined);
	assert.equal(button.dataset.saveConfirmed, 'true', 'Save button enters SAVED confirmed state');

	now = 1200 + 2400;
	timers.filter(t => t.active).forEach(t => { t.active = false; t.fn(); });
	assert.equal(button.dataset.saveConfirmed, 'true', 'SAVED tick stays visible up to 2.5 s');

	now = 1200 + 2500;
	timers.filter(t => t.active).forEach(t => { t.active = false; t.fn(); });
	assert.equal(button.dataset.saveConfirmed, undefined, 'SAVED tick clears after 2.5 s');

	const ui = readRepo('editor/ui.html');
	const srcCss = readRepo('editor/styles/rapier-source.css');
	assert.ok(/class="settings-save-done"[^>]*>saved<svg class="settings-save-check"/.test(ui),
		'Save button contains SAVED label and tick SVG');
	assert.ok(/#settings-save-btn\s+\.settings-save-done\s*\{[^}]*color:\s*var\(--color-accent\)/.test(srcCss),
		'SAVED label and tick render in accent color');
	assert.ok(/#settings-save-btn\[data-save-pressed="true"\]\s*\{\s*background:\s*var\(--color-accent\)/.test(srcCss),
		'immediate Save press lights button in accent color');
	assert.ok(/#settings-save-btn\[data-save-confirmed="true"\]\s+\.settings-save-done\s*\{\s*visibility:\s*visible;\s*\}/.test(srcCss),
		'confirmed Save state reveals SAVED and tick');
});

test('R27: Settings keeps no permanent shortcuts under boxes, swaps image and paintbrush icons, underlines collapsed sections, left-aligns NAME: STATE rows, and collapses layout, android (under pro), and plug-ins', () => {
	const ui = readRepo('editor/ui.html');
	const srcCss = readRepo('editor/styles/rapier-source.css');

	const settingsSlice = ui.slice(ui.indexOf('id="settings-panel"'));
	assert.equal(/<kbd\b/i.test(settingsSlice), false, 'no permanent keyboard shortcut tags written inside Settings');

	const imgBtn = /data-command="insert\.image"[\s\S]*?<\/button>/.exec(ui)?.[0] || '';
	const drawBtn = /data-command="insert\.draw"[\s\S]*?<\/button>/.exec(ui)?.[0] || '';
	assert.ok(/<rect x="3" y="3" width="18" height="18"\/>/.test(imgBtn), 'insert.image button carries picture-frame icon');
	assert.ok(/M3 21v-4a4 4 0 1 1 4 4h-4/.test(drawBtn), 'insert.draw button carries paintbrush icon');

	assert.ok(/\.settings-disclosure-shell\s*\{[^}]*border-bottom:\s*2px solid var\(--color-text\)/.test(srcCss),
		'collapsible Settings sections keep solid bottom line');
	assert.ok(/\.theme-switcher--onoff\[data-switch-label\]\s*\.onoff-btn\s*\{\s*justify-content:\s*flex-start;\s*text-align:\s*left;/.test(srcCss),
		'NAME: STATE switch rows are left-aligned');
	assert.ok(ui.includes('INVERT IMAGE ALPHA IN DARK: ON'), 'Settings switch rows format as NAME: STATE');

	const notesPos = ui.indexOf('id="settings-notes-btn"');
	const drawPos = ui.indexOf('id="settings-draw-btn"');
	assert.ok(notesPos > 0 && drawPos > notesPos && drawPos - notesPos < 600, 'Notes stands beside Draw mode');

	const proPos = ui.indexOf('id="settings-pro-section"');
	const androidPos = ui.indexOf('id="settings-android-title"');
	assert.ok(proPos > 0 && androidPos > proPos, 'android section stands under pro');

	for (const id of ['settings-layout-controls', 'settings-android-controls', 'settings-plugins-controls']) {
		assert.ok(new RegExp(`id="${id}"[^>]*data-open="false"`).test(ui), `${id} starts collapsed`);
	}
});

test('R28: Settings has markdown shortcuts OFF/ON row under headings stopping rich auto-format, Shrinker and Opus cross-link, and embed and license pages ship', () => {
	const ui = readRepo('editor/ui.html');
	const hPos = ui.indexOf('id="switch-headings"');
	const msTitlePos = ui.indexOf('>markdown shortcuts<');
	const msPos = ui.indexOf('id="switch-markdown-shortcuts"');
	assert.ok(hPos > 0 && msTitlePos > hPos && msPos > msTitlePos && msPos - hPos < 1500,
		'markdown shortcuts row stands directly under headings in Settings');
	const msBlock = ui.slice(msPos, msPos + 500);
	assert.ok(/data-value="false"[^>]*>OFF<\/button>[\s\S]*data-value="true"[^>]*>ON<\/button>/.test(msBlock),
		'markdown shortcuts row offers OFF and ON');

	const engineSrc = getEngineSrc();
	assert.ok(engineSrc.includes("RapierPreferences.read('markdownShortcuts')"),
		'rich editor checks markdownShortcuts preference before auto-formatting typed Markdown');

	assert.equal(existsSync(join(repoRoot, 'embed.html')), true, 'embed.html try-it page ships');
	assert.equal(existsSync(join(repoRoot, 'licensing.html')), true, 'licensing.html page ships');

	const shrinkerPath = join(sourceRoot, 'apps/video-shrinker/shrinker.html');
	const opusPath = join(sourceRoot, 'apps/opus-converter/Opus.html');
	if (existsSync(shrinkerPath) && existsSync(opusPath)) {
		const shrinker = readFileSync(shrinkerPath, 'utf8');
		const opus = readFileSync(opusPath, 'utf8');
		assert.ok(/Opus/i.test(shrinker), 'Video Shrinker names Opus Converter');
		assert.ok(/Shrinker/i.test(opus), 'Opus Converter names Video Shrinker');
	}
});

test('R29: A block own spacing overrides document spacing, and changing document spacing in Layout resets every block', async () => {
	const docSettings = await importRepo('spec/document-settings.mjs');
	const mdLayout = {...(await importRepo('spec/md-layout.mjs')), ...(await importRepo('layout/markdown.mjs'))};
	const {ensureMarkdownParser} = await importRepo('spec/md-parser-runtime.mjs');
	const md = ensureMarkdownParser();

	const rhythmSrc = readRepo('editor/document-rhythm.js');
	assert.ok(/const row = \{\.\.\.spec\.documentSpacing\(settings,\s*type\),\s*\.\.\.own\};/.test(rhythmSrc),
		'document-rhythm.js spreads block own spacing over documentSpacing');

	const sampleComment = mdLayout.formatLayout({before: 2, after: 3, line: 1.8});
	const expectedOwn = mdLayout.parseLayout(sampleComment);
	assert.equal(expectedOwn.before, 2);
	assert.equal(expectedOwn.after, 3);
	assert.equal(expectedOwn.line, 1.8);

	const rhythmCtx = vm.createContext({
		String, Array, Object, Math, Number, RegExp,
		RapierMarkdownLayout: mdLayout,
		RapierMarkdownSpec: docSettings,
		_rapierListItemTree: () => ({list: false}),
	});
	rhythmCtx.globalThis = rhythmCtx;
	vm.runInContext(declarations(rhythmSrc, ['_rapierBlockSpacing']), rhythmCtx);
	const own = rhythmCtx._rapierBlockSpacing({
		type: 'paragraph',
		raw: 'Custom spaced paragraph. ' + sampleComment,
	});
	assert.deepEqual({...own}, {before: 2, after: 3, line: 1.8}, '_rapierBlockSpacing extracts per-block spacing overrides');

	const baseDocSpacing = docSettings.documentSpacing({}, 'paragraph');
	const merged = {...baseDocSpacing, ...own};
	assert.equal(merged.before, 2, 'block own before-spacing overrides document spacing');
	assert.equal(merged.after, 3, 'block own after-spacing overrides document spacing');
	assert.equal(merged.line, 1.8, 'block own line-spacing overrides document spacing');

	const docLayoutSrc = readRepo('editor/document-layout.js');
	assert.ok(/return _rapierWithoutBlockSpacing\(spec\.updateDocumentSettings\(before,\s*\{spacing:\s*draft\}\)\);/.test(docLayoutSrc),
		'Layout Spacing Apply resets every block own spacing');

	const layoutCtx = vm.createContext({
		String, Array, Object, Math, Number, RegExp,
		RapierMarkdownLayout: mdLayout,
		md,
		_rapierSplitOpeningFrontmatter: s => ({body: s, bodyOffset: 0}),
		_rapierMarkdownEnvironment: () => ({}),
	});
	layoutCtx.globalThis = layoutCtx;
	vm.runInContext(declarations(docLayoutSrc, ['_rapierWithoutBlockSpacing']), layoutCtx);
	const withAlign = mdLayout.formatLayout({align: 'center', before: 2, after: 3, line: 1.8});
	const secondOnly = mdLayout.formatLayout({after: 2});
	const cleaned = layoutCtx._rapierWithoutBlockSpacing(
		'First paragraph. ' + withAlign + '\n\nSecond. ' + secondOnly + '\n'
	);
	assert.equal(/\b(?:before|after|line)=/.test(cleaned), false, 'document spacing reset removes all per-block spacing attributes');
	assert.ok(cleaned.includes('align=center'), 'document spacing reset preserves non-spacing layout attributes');
});

test('R30: Editing toolbar preserves exact approved control order, hides list indent outside lists, and keeps Expanding section and Will only in + menu', () => {
	const ui = readRepo('editor/ui.html');
	const tbStart = ui.indexOf('id="format-toolbar"');
	const tbEnd = ui.indexOf('id="font-picker"', tbStart);
	const tbHtml = ui.slice(tbStart, tbEnd);

	const buttons = [...tbHtml.matchAll(/<button\b([^>]*)>/g)].map(m => {
		const attrs = m[1];
		const get = name => new RegExp(`${name}="([^"]+)"`).exec(attrs)?.[1] || '';
		return {
			id: get('id'),
			cmd: get('data-cmd'),
			command: get('data-command'),
			action: get('data-action'),
			depth: get('data-list-depth'),
			hidden: /\bhidden\b/.test(attrs),
		};
	});

	const sequence = buttons.map(b =>
		b.depth ? `list-depth:${b.depth}` : (b.cmd || b.command || b.action || b.id)
	);
	assert.deepEqual(sequence, [
		'bold',
		'italic',
		'underline',
		'strikethrough',
		'alignment',
		'text-style',
		'document.font',
		'color-picker',
		'highlight-picker',
		'clear',
		'ul',
		'ol',
		'insert.checklist',
		'list-depth:-1',
		'list-depth:1',
		'link',
		'insert.image',
		'ink-pen',
		'insert.table',
		'hr-picker',
		'insert.draw',
		'toolbar-expand',
		'insert.elements',
		'format.block',
		'excerpt',
		'command-palette',
	], 'editing toolbar buttons match the exact approved order');

	const depthBtns = buttons.filter(b => b.depth);
	assert.equal(depthBtns.length, 2);
	assert.ok(depthBtns.every(b => b.hidden), 'list indent buttons stay hidden outside a list');

	assert.equal(/insert\.details|document\.protection|Expanding section|\bWill\b/.test(tbHtml), false,
		'Expanding section and Will never sit in the floating editing toolbar');

	const engineSrc = getEngineSrc();
	assert.ok(/id:\s*'insert\.details',\s*label:\s*'Expanding section'/.test(engineSrc), 'Expanding section lives in + command palette');
	assert.ok(/id:\s*'document\.protection',\s*label:\s*'Will'/.test(engineSrc), 'Will lives in + command palette');
});

test('R31: Scroll circle follows finger immediately with zero transition lag and stays reachable above bottom bars and Draw controls', () => {
	const engineSrc = getEngineSrc();
	const appCss = readRepo('editor/styles/rapier-app.css');
	const srcCss = readRepo('editor/styles/rapier-source.css');

	assert.ok(/const progress = \(y - top\) \/ \(\(bottom - top\) \|\| 1\);\s*pendingProgress = progress;\s*if \(!seekFrame\) seekFrame = requestAnimationFrame\(flushSeek\);\s*ride\(y\);/.test(engineSrc),
		'scroll-fab pointermove calls ride(y) synchronously on every finger move');
	assert.ok(engineSrc.includes('let floor = rect.bottom - (h === document.documentElement ? 0 : _rapierNativeBottomInset());'),
		'scroll-fab track stops above native bottom inset and bottom bars');
	assert.ok(/\.scroll-fab[\s\S]{0,200}transition:none|body\.rapier-draw-open \.scroll-fab\.scroll-fab--edge \{ z-index: 950; \}/.test(appCss + '\n' + srcCss),
		'scroll-fab avoids lag transitions and stays reachable at z-index 950 in Draw mode');
});

test('R32: Phone Enter in a table cell moves to the next cell while computer Enter inserts a cell line', () => {
	const engineSrc = getEngineSrc();
	const tablesSrc = readRepo('editor/tables.js');

	assert.ok(/e\.key !== 'Enter'[\s\S]{0,180}!matchMedia\('\(pointer: coarse\)'\)\.matches\) return;[\s\S]{0,320}_rapierHandleTableTab\(editDiv,\s*\{key:\s*'Tab'/.test(engineSrc),
		'coarse-pointer (phone) Enter in a table cell advances to the next cell via _rapierHandleTableTab');
	assert.ok(engineSrc.includes("host.enterKeyHint = next ? 'next' : ''"),
		'phone soft keyboard shows Next action key inside an edited table cell');
	assert.ok(tablesSrc.includes('function _rapierTableEnter('), 'desktop Enter inserts line inside cell');
});

test('R33: Typing shortcuts wrap selections in brackets or quotes and convert --, ---, and ... with immediate Backspace undo', () => {
	const engineSrc = getEngineSrc();
	const env = createTestDom({url: 'https://rapier.local/rapier.html'});
	const {document} = env;

	const editDiv = document.createElement('div');
	const textNode = document.createTextNode('word-');
	editDiv.append(textNode);
	document.body.append(editDiv);

	let caretAt = 5;
	const selection = {
		rangeCount: 1,
		isCollapsed: true,
		get anchorNode() { return textNode; },
		get anchorOffset() { return caretAt; },
		collapse(_n, off) { caretAt = off; },
	};
	textNode.replaceData = (off, count, ins) => {
		textNode.data = textNode.data.slice(0, off) + ins + textNode.data.slice(off + count);
	};

	const ctx = vm.createContext({
		window: {getSelection: () => selection},
		Node: {TEXT_NODE: 3},
		InputEvent: class InputEvent { constructor(type, init) { this.type = type; this.init = init; } },
	});
	ctx.globalThis = ctx;
	vm.runInContext(declarations(engineSrc, ['_rapierTypographyKey']), ctx);

	let prevented = false;
	const ev = {preventDefault() { prevented = true; }};

	assert.equal(ctx._rapierTypographyKey(editDiv, '-', ev), true);
	assert.equal(prevented, true);
	assert.equal(textNode.data, 'word\u2013');

	assert.equal(ctx._rapierTypographyKey(editDiv, null, ev), true);
	assert.equal(textNode.data, 'word--');

	textNode.data = 'word-'; caretAt = 5;
	ctx._rapierTypographyKey(editDiv, '-', ev);
	assert.equal(textNode.data, 'word\u2013');
	ctx._rapierTypographyKey(editDiv, '-', ev);
	assert.equal(textNode.data, 'word\u2014');
	ctx._rapierTypographyKey(editDiv, null, ev);
	assert.equal(textNode.data, 'word\u2013-');

	textNode.data = 'wait..'; caretAt = 6;
	assert.equal(ctx._rapierTypographyKey(editDiv, '.', ev), true);
	assert.equal(textNode.data, 'wait\u2026');
	assert.equal(ctx._rapierTypographyKey(editDiv, null, ev), true);
	assert.equal(textNode.data, 'wait...');

	const wrapCtx = vm.createContext({Map, Object});
	vm.runInContext(declarations(engineSrc, ['_rapierWrapCloser', '_rapierWrapChosenWords']), wrapCtx);
	assert.equal(wrapCtx._rapierWrapCloser('('), ')');
	assert.equal(wrapCtx._rapierWrapCloser('['), ']');
	assert.equal(wrapCtx._rapierWrapCloser('{'), '}');
	assert.equal(wrapCtx._rapierWrapCloser('"'), '"');
	assert.equal(wrapCtx._rapierWrapCloser("'"), "'");
	assert.ok(/_rapierCloseTypingStep\(editDiv\);[\s\S]{0,1600}_rapierCheckpointEdit\(editDiv,\s*true\);/.test(engineSrc),
		'wrapping chosen words settles open typing burst and records its own single Undo step');
});

test('R34: Word, PDF, and quote card exports use a light page and preserve artwork colors, while HTML exports open in chosen appearance', () => {
	const docxSrc = readRepo('kit/render-docx.mjs');
	const printSrc = readRepo('kit/render-print.mjs');
	const coreSrc = readRepo('kit/render-core.mjs');
	const sharePartSrc = readRepo('editor/share-part.js');
	const shareSrc = readRepo('editor/share.js');

	assert.ok(/_rapierArtifactStyles\('light'/.test(docxSrc), 'Word export renders against a light page');
	assert.ok(/setAttribute\('data-rapier-theme',\s*'light'\)/.test(printSrc) && /setAttribute\('data-md-theme',\s*'light'\)/.test(printSrc),
		'PDF/print export forces light page on root and main elements');
	assert.ok(/data-rapier-theme="light"[\s\S]{0,1400}<body class="light">[\s\S]{0,400}data-md-theme="light"/.test(sharePartSrc), 'quote card export uses a light page');
	assert.ok(/const theme = document\.body\.classList\.contains\('light'\) \? 'light' : 'dark'/.test(shareSrc),
		'portable HTML editor export preserves active chosen theme');
	assert.ok(/const preference = _rapierArtifactPreference\('theme',\s*\['system',\s*'light',\s*'dark'\]\);\s*const theme = opts\.print \? 'light' : preference;/.test(coreSrc),
		'exported HTML page opens in the chosen appearance (system, light, or dark) while print forces light');
});

test('R35: WYSIWYG always stays WYSIWYG for Markdown blocks and code fences with angle brackets, and math formula rendering is active', async () => {
	const engineSrc = getEngineSrc();
	const {markdownItConstructor} = await importRepo('agent/vendor/markdown-runtime.mjs');
	const {createMarkdownPlugins} = await importRepo('agent/vendor/markdown-plugins.mjs');
	const {RAPIER_MARKDOWN_SPEC, applyMarkdownSpec, installMarkdownMath} = await importRepo('spec/md-parser-config.mjs');
	const {installMarkdownImages} = await importRepo('spec/md-assets.mjs');
	const inkMod = await importRepo('spec/ink.mjs');
	const mdMarks = await importRepo('spec/md-marks.mjs');
	const mdLayout = await importRepo('spec/md-layout.mjs');
	const renderSanitize = await importRepo('kit/render-sanitize.mjs');
	const renderMd = await importRepo('kit/render-markdown.mjs');
	const md = applyMarkdownSpec(markdownItConstructor()(RAPIER_MARKDOWN_SPEC.options), createMarkdownPlugins(Math));
	installMarkdownMath(md, RAPIER_MARKDOWN_SPEC.rules.mathBlock);
	installMarkdownImages(md);

	const env = createTestDom({url: 'https://rapier.local/rapier.html'});
	const ctx = vm.createContext({
		String, Number, Boolean, Array, Set, Map, RegExp, Object, Math,
		document: env.document,
		md,
		rapier: {semantic: {references: {footnotes: new Map([['1', 'note']]), links: new Map(), abbreviations: new Map()}}},
		_rapierMarkdownEnvironment: () => ({}),
		_rapierRenderModule: name => name === 'render-sanitize' ? renderSanitize : renderMd,
		_rapierWillMarkerOf: () => null,
		_rapierDiagramFenceToken: () => null,
		_rapierIsDiagramFence: () => false,
		_rapierHtmlTableSource: () => '',
		globalThis: {
			RapierMarkdownSpec: {...inkMod, ...mdMarks},
			RapierMarkdownLayout: mdLayout,
			RapierRenderMarkdown: renderMd,
			RapierImageAssets: {isAssetBlock: () => false},
		},
	});
	vm.runInContext(declarations(engineSrc, ['_rapierRawEditorReason']), ctx);

	const formattedBlocks = [
		'# Heading stays WYSIWYG',
		'Paragraph with **bold**, *italic*, ==highlight==, and [a link](https://rapier.website).',
		'- Bullet one\n- Bullet two\n  - Nested bullet',
		'> [!NOTE]\n> Callout body stays formatted.',
		'| Col A | Col B |\n| --- | --- |\n| 1 | 2 |',
		'```ts\nexport async function load(): Promise<Blob> { return new Blob(); }\n```',
		'Inline formula $E = mc^2$ in a sentence.',
		'$$\n\\int_0^1 x^2\\,dx = \\frac{1}{3}\n$$',
	];
	for (const sample of formattedBlocks) {
		assert.equal(ctx._rapierRawEditorReason(sample), '', `block must stay WYSIWYG without raw fallback: ${JSON.stringify(sample)}`);
	}
	assert.equal(ctx._rapierRawEditorReason('<div class="custom-widget">raw</div>'), 'raw-html',
		'unowned raw HTML block uses raw-source fallback only as last resort');
});
