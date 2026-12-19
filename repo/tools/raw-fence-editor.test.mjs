import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import markdownit from '../agent/vendor/markdownit.mjs';
import {markdownPlugins} from '../agent/markdown-plugins.mjs';
import * as colourMath from '../editor/colour-math.mjs';
import * as RapierMarkdownSpec from '../agent/markdown-spec.mjs';
import * as RapierMarkdownLayout from '../layout/markdown.mjs';
import * as RapierTypography from '../layout/typography.mjs';
import * as RapierRenderMarkdown from '../kit/render-markdown.mjs';
import * as RapierRenderSanitizer from '../kit/render-sanitize.mjs';
import * as RapierAgentWill from '../agent/will.mjs';
import * as sourceFacts from '../editor/source-facts.mjs';
import * as assets from '../images/assets.mjs';
import {_rapierEmptyTaskSpace, _rapierKeepSourceTildes} from '../editor/typed-blocks.mjs';
import {INK_OPEN_PREFIX, INK_CLOSE} from '../spec/md-marks.mjs';
import {declarations} from './check-satellite-support.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readRepo = rel => readFileSync(path.join(REPO_ROOT, rel), 'utf8');

let _cachedCombined = null;
function getCombinedEngineSource() {
	if (!_cachedCombined) {
		_cachedCombined = [
			readRepo('editor/engine.js'),
			readRepo('editor/tables.js'),
			readRepo('editor/fonts.js'),
			readRepo('editor/plan-exact.js'),
		].join('\n');
	}
	return _cachedCombined;
}

let _cachedNodeHarness = null;
function createNodeReasonHarness() {
	if (_cachedNodeHarness) return _cachedNodeHarness;
	const slice = declarations(getCombinedEngineSource(), [
		'_rapierDeriveDarkColor',
		'_rapierEmbedAssetSource',
		'_rapierDiagramFenceToken',
		'_rapierIsDiagramFence',
		'_rapierRawEditorReason',
		'_blockUsesRawEditor',
	]);
	const ctx = vm.createContext({
		...colourMath,
		...sourceFacts,
		_rapierDeriveDarkColorCache: new Map(),
		RAPIER_HIGHLIGHT_COLOR_BY_MARKER: Object.fromEntries(
			Object.entries(RapierMarkdownSpec.RAPIER_HIGHLIGHT_COLORS).map(([color, marker]) => [marker, color])
		),
		window: {markdownit, ...markdownPlugins},
		RAPIER_MARKDOWN_SPEC: RapierMarkdownSpec.RAPIER_MARKDOWN_SPEC,
		RapierMarkdownSpec,
		RapierMarkdownLayout,
		RapierTypography,
		RapierRenderMarkdown,
		RAPIER_HIGHLIGHT_HEX: RapierMarkdownSpec.RAPIER_HIGHLIGHT_HEX,
		highlightOpen: RapierMarkdownSpec.highlightOpen,
		_rapierApplyMarkdownSpec: RapierMarkdownSpec.applyMarkdownSpec,
		_rapierInstallMarkdownMath: RapierMarkdownSpec.installMarkdownMath,
		_rapierSplitOpeningFrontmatter: RapierMarkdownSpec.splitOpeningFrontmatter,
		RapierImageAssets: {
			installMarkdownImages: assets.installMarkdownImages,
			dataImage: assets.dataImage,
			imagePlaceholderDimensions: assets.imagePlaceholderDimensions,
			configureParser(parser) { ctx.md = parser; },
		},
		_rapierEmbed: {active: false},
		_rapierHighlightAdmitted: () => false,
		_rapierImageAltSize: () => null,
		_rapierImageSizeAttributes: () => '',
		_rapierRemoteContent: {allowed: true},
		FOOTNOTE_REF_RE: /(^|[^\\])\[\^([^\]\s]+)\]/,
		_rapierWillMarkerOf: RapierAgentWill.willMarkerOf,
		_rapierMarkdownEnvironment: () => ({linkReferences: Object.create(null)}),
		_rapierRenderModule: name => name === 'render-markdown' ? RapierRenderMarkdown : {},
		rapier: {semantic: {references: {footnoteDefs: new Map(), linkReferences: Object.create(null)}}},
	});
	ctx.globalThis = ctx;
	vm.runInContext(slice, ctx);
	RapierRenderMarkdown.createMarkdownRenderer(ctx).initMarkdownIt();
	if (!ctx.md?.parse) throw new Error('Failed to initialize markdown parser');
	_cachedNodeHarness = {
		md: ctx.md,
		reason: (raw, refs = null) => ctx._rapierRawEditorReason(raw, refs),
		usesRaw: (raw, refs = null) => ctx._blockUsesRawEditor(raw, refs),
	};
	return _cachedNodeHarness;
}

let _cachedBrowserScript = null;
function buildBrowserEngineScript() {
	if (_cachedBrowserScript) return _cachedBrowserScript;
	const names = [
		'_rapierNow', '_blockWrapperChildren', '_rapierShownWrappers', '_blockWrapperOf', '_liveBlockEl', '_blockSurfaceEl',
		'_rapierBoundBlock', '_nodeInside', '_nodeAsElement', '_editorHostEl', '_rapierActiveEditDiv', '_activeBlockEditContext',
		'_blockUsesRawEditor', '_rapierDiagramFenceToken', '_rapierIsDiagramFence', '_rapierRawEditorReason',
		'RAPIER_PORTABLE_HIGHLIGHT_HEX', 'RAPIER_EXACT_MARKS', 'RAPIER_HTML_MARK_TAG', 'RAPIER_ZERO_WIDTH_MARK_TOKENS',
		'RAPIER_CALLOUT_TYPES', '_RAPIER_SPACE_RUN_MARK', '_rapierEditHtmlKeepingSpaceRuns',
		'createTurndown', '_markdownFromEditHTML', '_textWithBrLineBreaks', '_plainMarkdownDomOnly',
		'_rapierWillPlateTrustedSource', '_rapierSourceTokenValue', '_rapierDelimiterNeighbour', '_rapierDelimiterSurvives',
		'_rapierMarkHtml', '_rapierTypingStyle', '_rapierImageAltSourceParts', '_rapierImageAltText', '_rapierEscapeImageAlt',
		'_rapierHighlightColor', '_rapierReconcileMarkdownEditRaw', '_rapierInkStrays', '_rapierInkSourceMarkers',
		'_rapierFinishSanitizedBlock', '_rapierBlankLineRaw', '_rapierRawIsBlank', '_rapierBlankLineSurface',
		'_rapierSimpleBlockBody', '_rapierHeadingShape', '_rapierListItemSpans',
		'_charOffsetForRangePoint', '_rapierTextBefore', '_rapierPointForTextOffset', '_setCursorCharOffset', '_rapierSetSelectionCharOffsets',
		'_rapierStableLiveText', '_rapierStableLiveOffset', '_rapierTextOffsetForStable',
		'_rapierProjectionText', '_rapierProjectionOffset', '_rapierProjectLiveOffset', '_rapierRawForProjectionRoot',
		'_rapierTrimProjectionEdgeWhitespace', '_rapierMarkRuns', '_rapierMarkCovers', '_rapierMarkTouches',
		'_rapierRunsOutsideTarget', '_rapierOutsideRunsPreserved', '_rapierAllIndicesOf',
		'_rapierRenderedMarkProbe', '_rapierHighlightRuns', '_rapierOverlayHighlightRuns', '_rapierRenderedHighlightProbe',
		'_rapierColorRuns', '_rapierRenderedColorProbe', '_rapierOtherSemanticsFingerprint', '_rapierCutSemantics',
		'_rapierCutSourceMap', '_rapierZeroWidthTokenAt', '_rapierRawOffsetsForTextOffset', '_rapierPrefixSuffixDiff',
		'_rapierInlineFormatSafe', '_rapierBlockCarriesMarks', '_rapierWrappersCanTakeMark', '_rapierFormatCanTake',
		'_rapierClearTypographyTouches', '_rapierClearHasWork', '_rapierTypingMarkActive', '_rapierTypingSurface',
		'_rapierPressTypingMark', '_rapierClearTypingMarks', '_rapierMarksLiveAtCaret', '_rapierKeepTypingMarks',
		'_rapierTypedCode', '_rapierApplyTypingMarks', '_rapierPlanTypedMarks',
		'_rapierTypeOutsideCode', '_rapierSettleCaretIntoText', '_rapierSnapEditCaret',
		'_rapierSelectWordAroundCaret', '_rapierRestoreWordCaret',
		'_rapierRangeInsideFence', '_rapierRangeInsideCode', '_rapierFormatRefusal', '_rapierFormatCantGoHere',
		'_rapierLiveEditRaw', '_rapierLiveRawForWrapper',
		'_rapierBreakNewlineLength', '_rapierEditNbspOffsets', '_rapierTidyNestedListLines',
		'_rapierNormalizeSourceNewlines', '_rapierFromLfProjection', '_rapierSharedRuns',
	];
	_cachedBrowserScript = declarations(getCombinedEngineSource(), names) +
		'\nObject.assign(globalThis, {_rapierRawEditorReason, _blockUsesRawEditor, createTurndown, _rapierLiveEditRaw});';
	return _cachedBrowserScript;
}

const MIME = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8'};

const BOOT_MODULE = [
	'import markdownit from "/agent/vendor/markdownit.mjs";',
	'import {markdownPlugins} from "/agent/markdown-plugins.mjs";',
	'import * as colourMath from "/editor/colour-math.mjs";',
	'import * as markdownSpec from "/agent/markdown-spec.mjs";',
	'import * as markdownLayout from "/layout/markdown.mjs";',
	'import * as RapierTypography from "/layout/typography.mjs";',
	'import * as renderMarkdown from "/kit/render-markdown.mjs";',
	'import * as renderSanitize from "/kit/render-sanitize.mjs";',
	'import * as RapierAgentWill from "/agent/will.mjs";',
	'import * as sourceFacts from "/editor/source-facts.mjs";',
	'import * as assets from "/images/assets.mjs";',
	'import {_rapierEmptyTaskSpace, _rapierKeepSourceTildes} from "/editor/typed-blocks.mjs";',
	'window.addEventListener("error", e => { window.__bootError = String(e.error?.stack || e.message); });',
	'try {',
	'const _rapierSanitizeRuntime = {context: null, chromeIds: null, hooksInstalled: false};',
	'Object.assign(window, markdownPlugins, colourMath, sourceFacts, {',
	'  markdownit,',
	'  _rapierSanitizeRuntime,',
	'  _rapierDeriveDarkColorCache: new Map(),',
	'  _rapierDeriveDarkColor: c => c,',
	'  _rapierEmbedAssetSource: () => null,',
	'  RapierMarkdownSpec: markdownSpec,',
	'  RapierMarkdownLayout: markdownLayout,',
	'  RapierTypography,',
	'  RapierRenderMarkdown: renderMarkdown,',
	'  RapierImageAssets: {...assets, configureParser(p) { window.md = p; }},',
	'  RAPIER_MARKDOWN_SPEC: markdownSpec.RAPIER_MARKDOWN_SPEC,',
	'  RAPIER_PAGE_BREAK_MARKER: markdownSpec.RAPIER_PAGE_BREAK_MARKER,',
	'  RAPIER_HIGHLIGHT_COLORS: markdownSpec.RAPIER_HIGHLIGHT_COLORS,',
	'  RAPIER_HIGHLIGHT_HEX: markdownSpec.RAPIER_HIGHLIGHT_HEX,',
	'  RAPIER_HIGHLIGHT_COLOR_BY_MARKER: Object.fromEntries(Object.entries(markdownSpec.RAPIER_HIGHLIGHT_COLORS).map(([c, m]) => [m, c])),',
	'  highlightOpen: markdownSpec.highlightOpen,',
	'  _rapierApplyMarkdownSpec: markdownSpec.applyMarkdownSpec,',
	'  _rapierInstallMarkdownMath: markdownSpec.installMarkdownMath,',
	'  _rapierSplitOpeningFrontmatter: markdownSpec.splitOpeningFrontmatter,',
	'  _rapierSourceCharEscaped: markdownSpec.sourceCharEscaped,',
	'  _rapierParsePasteCssColor: markdownSpec.parseCssColor,',
	'  _rapierEmptyTaskSpace,',
	'  _rapierKeepSourceTildes,',
	'  _rapierWillMarkerOf: RapierAgentWill.willMarkerOf,',
	'  FOOTNOTE_REF_RE: new RegExp("(^|[^\\\\\\\\])\\\\[\\\\^([^\\\\]\\\\s]+)\\\\]"),',
	'  _rapierMarkdownEnvironment: () => ({linkReferences: Object.create(null)}),',
	'  _rapierRemoteContent: {allowed: true},',
	'  _rapierProviders: {math: null, mermaid: null},',
	'  _rapierEmbed: {active: false},',
	'  _rapierHighlightAdmitted: () => false,',
	'  _rapierImageAltSize: () => null,',
	'  _rapierImageSizeAttributes: () => "",',
	'  rapier: {',
	'    identity: {authority: "raw-fence-test", epoch: 1, loadToken: 1, nextBlockId: 10},',
	'    access: {readOnly: false},',
	'    view: {mode: "edit", plainLayout: false, activeBlockId: null, activeWrapper: null, lastActiveBlockId: null, sharedEditDiv: null},',
	'    document: {docKind: "markdown", blocks: [], sourceNewline: "\\n"},',
	'    semantic: {references: {linkReferences: Object.create(null), footnoteDefs: new Map()}},',
	'    composition: {block: false, source: false},',
	'    sourceTransition: {busy: false},',
	'    undo: {applying: false, branch: [], ledger: [], cursor: 0},',
	'  },',
	'});',
	'const sanitizer = renderSanitize.createRenderSanitizer({...window, document: window.document, location: window.location, DOMPurify: window.DOMPurify, URL: window.URL, CSSStyleSheet: window.CSSStyleSheet, _rapierSanitizeRuntime, globalThis: window});',
	'Object.assign(window, sanitizer, {RapierRenderSanitizer: {...renderSanitize, ...sanitizer}});',
	'sanitizer._rapierInstallSanitizeHooks();',
	'window._rapierRenderModule = name => name === "render-sanitize" ? window.RapierRenderSanitizer : renderMarkdown;',
	'renderMarkdown.createMarkdownRenderer({...window, document: window.document, Node: window.Node, window, globalThis: window}).initMarkdownIt();',
	'const s = document.createElement("script");',
	's.src = "/__engine_slice.js";',
	's.onload = () => { try { window.turndown = window.createTurndown(); window.__ready = true; } catch (e) { window.__bootError = String(e?.stack || e); } };',
	's.onerror = () => { window.__bootError = "failed loading __engine_slice.js"; };',
	'document.head.appendChild(s);',
	'} catch (e) { window.__bootError = String(e?.stack || e); }',
].join('\n');

let _sharedChromiumSession = null;

async function startChromiumSession() {
	const engineSlice = Buffer.from(buildBrowserEngineScript(), 'utf8');
	const bootBuf = Buffer.from(BOOT_MODULE, 'utf8');
	const uiHtml = readRepo('editor/ui.html');
	const pageBuf = Buffer.from(
		'<!doctype html><html><head><meta charset="utf-8"></head><body>' + uiHtml +
		'<script src="/shell/vendor/dompurify-3.4.17.es2024.min.js"></script>' +
		'<script src="/shell/vendor/turndown-7.2.4.es2024.min.js"></script>' +
		'<script type="module" src="/__boot.mjs"></script></body></html>',
		'utf8'
	);

	const resolveAsset = urlStr => {
		const urlPath = new URL(urlStr).pathname;
		if (urlPath === '/') return {code: 200, type: MIME['.html'], body: pageBuf};
		if (urlPath === '/__boot.mjs') return {code: 200, type: MIME['.mjs'], body: bootBuf};
		if (urlPath === '/__engine_slice.js') return {code: 200, type: MIME['.js'], body: engineSlice};
		const target = path.resolve(REPO_ROOT, '.' + urlPath);
		if (!target.startsWith(REPO_ROOT)) return {code: 403, type: 'text/plain', body: Buffer.alloc(0)};
		try {
			return {code: 200, type: MIME[path.extname(target)] || 'application/octet-stream', body: readFileSync(target)};
		} catch (_) {
			return {code: 404, type: 'text/plain', body: Buffer.alloc(0)};
		}
	};

	const chromeBin = ['/usr/bin/chromium', '/opt/pw-browsers/chromium'].find(p => existsSync(p)) || '/usr/bin/chromium';
	const profileDir = mkdtempSync(path.join(tmpdir(), 'raw-fence-cdp-'));
	const chrome = spawn(chromeBin, [
		'--headless=new',
		'--no-sandbox',
		'--disable-gpu',
		'--disable-dev-shm-usage',
		'--no-first-run',
		'--no-default-browser-check',
		'--disable-field-trial-config',
		'--remote-debugging-port=0',
		'--user-data-dir=' + profileDir,
		'about:blank',
	], {stdio: ['ignore', 'ignore', 'pipe'], detached: true});

	const closeResources = async ws => {
		try { if (ws) ws.close(); } catch (_) {}
		if (chrome.exitCode === null && chrome.signalCode === null) {
			const exited = new Promise(r => chrome.once('exit', r));
			try { process.kill(-chrome.pid, 'SIGKILL'); } catch (_) { try { chrome.kill('SIGKILL'); } catch (__) {} }
			await exited;
		}
		try { rmSync(profileDir, {recursive: true, force: true, maxRetries: 10, retryDelay: 150}); } catch (_) {}
	};

	let ws = null;
	try {
		const wsPattern = /DevTools listening on (ws:\S+)/;
		let wsUrl = '';
		await new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error('Chromium DevTools endpoint timeout')), 30000);
			let stderr = '';
			chrome.stderr.on('data', chunk => {
				stderr += chunk.toString('utf8');
				const m = wsPattern.exec(stderr);
				if (m) {
					clearTimeout(timer);
					wsUrl = m[1];
					resolve();
				}
			});
			chrome.on('exit', code => {
				clearTimeout(timer);
				if (!wsUrl) reject(new Error('Chromium exited early: ' + code));
			});
		});

		const baseHttp = wsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '');
		let pageTarget = null;
		for (let i = 0; i < 120 && !pageTarget; i++) {
			const targets = await (await fetch(baseHttp + '/json/list')).json();
			pageTarget = targets.find(t => t.type === 'page');
			if (!pageTarget) await new Promise(r => setTimeout(r, 50));
		}
		assert.ok(pageTarget);
		ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
		await new Promise((resolve, reject) => {
			ws.addEventListener('open', resolve, {once: true});
			ws.addEventListener('error', reject, {once: true});
		});

		let seq = 0;
		const pending = new Map();
		const send = (method, params = {}) => new Promise((resolve, reject) => {
			const id = ++seq;
			pending.set(id, {resolve, reject});
			ws.send(JSON.stringify({id, method, params}));
		});
		ws.addEventListener('message', async ev => {
			const msg = JSON.parse(String(ev.data));
			if (msg.id && pending.has(msg.id)) {
				const {resolve, reject} = pending.get(msg.id);
				pending.delete(msg.id);
				if (msg.error) reject(new Error(msg.error.message));
				else resolve(msg.result);
				return;
			}
			if (msg.method === 'Fetch.requestPaused') {
				const {requestId, request} = msg.params;
				try {
					const found = resolveAsset(request.url);
					await send('Fetch.fulfillRequest', {
						requestId,
						responseCode: found.code,
						responseHeaders: [{name: 'content-type', value: found.type}],
						body: found.body.toString('base64'),
					});
				} catch (_) {
					try { await send('Fetch.failRequest', {requestId, errorReason: 'Failed'}); } catch (__) {}
				}
			}
		});
		const evaluate = async expression => {
			const res = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
			if (res.exceptionDetails) {
				throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Eval failed');
			}
			return res.result?.value;
		};
		const callFn = async (fnSource, arg) => evaluate(`(${fnSource})(${JSON.stringify(arg)})`);

		await send('Page.enable');
		await send('Runtime.enable');
		await send('Fetch.enable', {patterns: [{urlPattern: '*rapier.local*'}]});
		await send('Page.navigate', {url: 'https://rapier.local/'});
		for (let tries = 0; tries < 600; tries++) {
			const err = await evaluate('window.__bootError || ""');
			if (err) throw new Error('Browser boot error: ' + err);
			if (await evaluate('Boolean(window.__ready)')) break;
			await new Promise(r => setTimeout(r, 50));
		}
		assert.equal(await evaluate('Boolean(window.__ready)'), true);
		return {evaluate, callFn, close: () => closeResources(ws)};
	} catch (err) {
		await closeResources(ws);
		throw err;
	}
}

async function withChromiumEditor(fn) {
	if (!_sharedChromiumSession) _sharedChromiumSession = startChromiumSession();
	const session = await _sharedChromiumSession;
	return fn(session);
}

test.after(async () => {
	if (_sharedChromiumSession) {
		const pendingSession = _sharedChromiumSession;
		_sharedChromiumSession = null;
		try {
			const session = await pendingSession;
			await session.close();
		} catch (_) {}
	}
});

function browserCheckBlocks(blocks) {
	const run = (list, newline) => {
		window.rapier.document.sourceNewline = newline;
		const host = document.getElementById('editor-blocks');
		host.innerHTML = '';
		const serialized = [];
		for (let i = 0; i < list.length; i++) {
			const raw = list[i];
			const reason = window._rapierRawEditorReason(raw);
			const rawEditor = window._blockUsesRawEditor(raw);
			const rendered = window.md.render(raw, window._rapierMarkdownEnvironment());
			const block = {id: i + 1, type: raw.startsWith('#') ? 'heading' : 'fence', raw, rendered, dirty: false};
			window.rapier.document.blocks = [block];
			const wrapper = document.createElement('div');
			wrapper.className = 'block-wrapper block-wrapper--editing' + (rawEditor ? ' block-wrapper--source-edit' : '');
			wrapper.dataset.blockId = String(block.id);
			wrapper._rapierBlock = block;
			const editDiv = document.createElement('div');
			editDiv.className = 'block-edit md-render';
			if (rawEditor) {
				editDiv.contentEditable = 'plaintext-only';
				editDiv.textContent = raw;
			} else {
				editDiv.contentEditable = 'true';
				editDiv.innerHTML = rendered;
			}
			wrapper.appendChild(editDiv);
			host.innerHTML = '';
			host.appendChild(wrapper);
			const hasPreCode = Boolean(editDiv.querySelector('pre > code'));
			const hasPreviewImg = Boolean(editDiv.querySelector('img[data-rapier-html]'));
			const saved = window._rapierLiveEditRaw(editDiv, wrapper);
			serialized.push({reason, rawEditor, hasPreCode, hasPreviewImg, saved});
		}
		return {
			mode: window.rapier.view.mode,
			serialized,
			joined: serialized.map(r => r.saved).join(newline + newline) + newline,
		};
	};
	const lf = run(blocks, '\n');
	const crlf = run(blocks.map(b => b.replaceAll('\n', '\r\n')), '\r\n');

	let afterEdit = '';
	let afterRestore = '';
	if (blocks[1] && blocks[1].includes('site banner')) {
		window.rapier.document.sourceNewline = '\n';
		const htmlSample = blocks[1];
		const block = {id: 99, type: 'fence', raw: htmlSample, rendered: window.md.render(htmlSample, window._rapierMarkdownEnvironment()), dirty: true};
		window.rapier.document.blocks = [block];
		const wrapper = document.createElement('div');
		wrapper.className = 'block-wrapper block-wrapper--editing';
		wrapper.dataset.blockId = '99';
		wrapper._rapierBlock = block;
		const editDiv = document.createElement('div');
		editDiv.className = 'block-edit md-render';
		editDiv.contentEditable = 'true';
		editDiv.innerHTML = block.rendered;
		wrapper.appendChild(editDiv);
		const host = document.getElementById('editor-blocks');
		host.innerHTML = '';
		host.appendChild(wrapper);
		const codeEl = editDiv.querySelector('pre > code');
		codeEl.textContent = codeEl.textContent.replace('site banner', 'edited banner');
		afterEdit = window._rapierLiveEditRaw(editDiv, wrapper);
		codeEl.textContent = codeEl.textContent.replace('edited banner', 'site banner');
		afterRestore = window._rapierLiveEditRaw(editDiv, wrapper);
	}
	return {lf, crlf, afterEdit, afterRestore};
}

test('fenced html, xml and md blocks holding comments and entities open in normal editor and save back byte for byte', async () => {
	const {reason, usesRaw} = createNodeReasonHarness();
	const blocks = [
		'# Project Guide',
		'```html\n<!-- site banner -->\n<div class="banner">Hello &amp; welcome</div>\n```',
		'```xml\n<!-- configuration note -->\n<config mode="strict"><item>&lt;value&gt;</item></config>\n```',
		'```md\n<!-- hidden markdown note -->\n' + INK_OPEN_PREFIX + 'under red-->marked' + INK_CLOSE + '\n<!--c green-->colored<!--/c-->\nParagraph inside sample.\n```',
		'```\n&lt;tag&gt; &amp; &nbsp; &copy; &#39; &#x3C;\n```',
		'~~~html\n<!-- tilde html comment -->\n~~~',
	];
	const docLf = blocks.join('\n\n') + '\n';
	const docCrlf = docLf.replaceAll('\n', '\r\n');

	assert.equal(reason(docLf), '');
	assert.equal(reason(docCrlf), '');
	for (const b of blocks) {
		assert.equal(reason(b), '');
		assert.equal(usesRaw(b), false);
		assert.equal(reason(b.replaceAll('\n', '\r\n')), '');
	}
	assert.equal(reason('- Item\n\n  ```html\n  <!-- list comment -->\n  <span>&nbsp;</span>\n  ```'), '');
	assert.equal(reason('> ```xml\n> <!-- quote comment -->\n> <x attr="&quot;1&quot;"/>\n> ```'), '');

	await withChromiumEditor(async ({callFn}) => {
		const roundTrip = await callFn(browserCheckBlocks.toString(), blocks);
		assert.notEqual(roundTrip.lf.mode, 'source');
		for (let i = 0; i < blocks.length; i++) {
			const row = roundTrip.lf.serialized[i];
			assert.equal(row.reason, '');
			assert.equal(row.rawEditor, false);
			if (i > 0) {
				assert.equal(row.hasPreCode, true);
				assert.equal(row.hasPreviewImg, false);
			}
			assert.equal(row.saved, blocks[i]);
			assert.equal(roundTrip.crlf.serialized[i].saved, blocks[i].replaceAll('\n', '\r\n'));
		}
		assert.equal(roundTrip.lf.joined, docLf);
		assert.equal(roundTrip.crlf.joined, docCrlf);
		assert.equal(roundTrip.afterEdit, blocks[1].replace('site banner', 'edited banner'));
		assert.equal(roundTrip.afterRestore, blocks[1]);
	});
});

test('real HTML comments outside fences and HTML preview fences keep raw editor behavior', async () => {
	const {md, reason, usesRaw} = createNodeReasonHarness();
	assert.equal(reason('<!-- real comment -->'), 'html-comment');
	assert.equal(usesRaw('<!-- real comment -->'), true);
	assert.equal(reason('Words <!-- inline comment --> after.'), 'html-comment');
	assert.equal(reason('<!-- real comment -->\n\n```html\n<!-- fenced -->\n```'), 'html-comment');
	assert.equal(reason('```html {#card height=4}\n<p>Preview</p>\n```'), 'raw-html');
	assert.equal(reason('```html {#card height=4}\n<!-- preview comment only -->\n```'), 'raw-html');
	assert.equal(reason('```html\n<p>Placed</p>\n```\n<!--md-layout:v1 width=50%-->'), 'raw-html');
	assert.equal(md.render('```html {#card height=4}\n<p>Preview</p>\n```', {}).includes('data-rapier-html'), true);
	assert.equal(md.render('```html\n<!-- sample -->\n```', {}).includes('data-rapier-html'), false);
});

test('fenced abbreviation definitions and backslash line continuations open in normal editor and save back byte for byte', async () => {
	const {reason} = createNodeReasonHarness();
	const samples = [
		'```sh\ncurl -fsSL https://rapier.invalid/install.sh \\\n  --output install.sh\n```',
		'```md\n*[HTML]: HyperText Markup Language\n*[WASM]: WebAssembly\n\nLine one\\\nLine two\n```',
	];
	for (const s of samples) {
		assert.equal(reason(s), '');
		assert.equal(reason(s.replaceAll('\n', '\r\n')), '');
	}
	assert.equal(reason('- Step\n\n  ```c\n  #define M(x) \\\n    ((x) + 1)\n  ```'), '');
	assert.equal(reason('*[HTML]: HyperText Markup Language'), 'abbreviation-definition');
	assert.equal(reason('First line\\\nSecond line'), 'explicit-hard-break');
	assert.equal(reason('First line\\\r\nSecond line'), 'explicit-hard-break');

	await withChromiumEditor(async ({callFn}) => {
		const roundTrip = await callFn(browserCheckBlocks.toString(), ['# Samples', ...samples]);
		for (let i = 0; i < samples.length; i++) {
			const row = roundTrip.lf.serialized[i + 1];
			assert.equal(row.reason, '');
			assert.equal(row.rawEditor, false);
			assert.equal(row.hasPreCode, true);
			assert.equal(row.saved, samples[i]);
			assert.equal(roundTrip.crlf.serialized[i + 1].saved, samples[i].replaceAll('\n', '\r\n'));
		}
	});
});

test('complete _rapierRawEditorReason inventory covers all thirteen non-empty reasons and preserves bytes', async () => {
	const {reason} = createNodeReasonHarness();
	const inventory = [
		['html-comment', '<!-- standalone note -->'],
		['raw-html', '<div class="widget">Custom box</div>'],
		['diagram-fence', '```mermaid\ngraph TD\n  A --> B\n```'],
		['link-definition', '[guide]: https://rapier.invalid/guide "Guide"'],
		['abbreviation-definition', '*[HTML]: HyperText Markup Language'],
		['reference-link', 'Read the [guide][guide] first.'],
		['thematic-break', '* * *'],
		['standalone-image', '![Diagram](https://rapier.invalid/diagram.png)'],
		['indented-code', '    const x = 1;'],
		['will-marker', '<!-- will/1 keep -->'],
		['unresolved-footnote', 'Citation needed.[^missing]'],
		['explicit-hard-break', 'Line one\\\nLine two'],
		['html-entity', 'Copyright &copy; 2026'],
	];
	for (const [expected, sample] of inventory) {
		assert.equal(reason(sample), expected);
	}
	assert.equal(reason('- Item\n\n      const inList = 1;'), '');
	assert.equal(reason('>     const inQuote = 1;'), 'indented-code');
	assert.equal(reason('\tconst tabIndented = 1;'), 'indented-code');
});
