import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import acorn from '../agent/vendor/acorn.mjs';
import * as Diff from '../agent/diff.mjs';
import * as Assets from '../images/assets.mjs';
import * as Docx from '../interchange/docx.mjs';
import * as Journal from '../kit/ledger/journal-records.mjs';
import * as Ledger from '../kit/rapier-ledger.mjs';
import {declarations, withRenderOwners} from '../tools/check-satellite-support.mjs';
import {importOne} from '../tools/probes/docx-roundtrips-lib.mjs';
import {importMarkdown} from '../tools/probes/docx-roundtrip-dom.mjs';
import {WriterNode} from '../tools/witnesses/_writer-dom.mjs';
import {engine as createUndoEngine} from '../tools/witnesses/_undo-engine.mjs';
import {buildDocx, run} from '../tools/witnesses/fixtures/make-docx.mjs';
import * as RenderedEdits from './rendered-edits.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const engineSource = readFileSync(resolve(REPO, 'editor/engine.js'), 'utf8');
const changesSource = readFileSync(resolve(REPO, 'editor/changes.js'), 'utf8');
const rapierSource = declarations(engineSource, ['rapier']);
const rapierDecl = acorn.parse(rapierSource, {ecmaVersion: 'latest'}).body
	.flatMap(n => n.type === 'VariableDeclaration' ? n.declarations : []).find(n => n.id.name === 'rapier');
const undoDecl = rapierDecl.init.properties.find(p => p.key.name === 'undo').value;
const helperProgram = declarations(engineSource, [
	'_rapierNormalizeTransactionContext', '_rapierAdvanceDocumentRevision', '_rapierGetCanonicalText',
	'_rapierSettlePendingDocumentChange', '_rapierApplyCanonicalSplices', '_rapierProjectSourceSurface',
	'_rapierCarriedAssetFold', '_rapierSourceNeedsWindow', '_rapierHeavyRuntime', '_RAPIER_HW_WHOLE_CHARS',
	'_rapierLineCount', '_RAPIER_HEAVY_TYPING_LINES', '_rapierReviewText', '_rapierSeenDigest',
	'_rapierBlockWrapperById', '_rapierWysiwygLedger',
]);

function makeDom() {
	let serial = 0;
	const node = (name, type = 1, value = '') => {
		const out = new WriterNode(name, {}, {type, value});
		Object.defineProperty(out, 'type', {get: () => out.getAttribute('type'), set: v => out.setAttribute('type', v)});
		Object.defineProperty(out, 'isConnected', {get: () => !!out.parentNode});
		out.classList.remove = (...names) => { out.className = out.className.split(/\s+/).filter(n => !names.includes(n)).join(' '); };
		out.append = (...children) => children.forEach(c => out.appendChild(typeof c === 'string' ? node('', 3, c) : c));
		out.replaceChildren = (...children) => { for (const c of [...out.childNodes]) c.remove(); out.append(...children); };
		out.addEventListener = () => {};
		out.contains = target => target === out || out.childNodes.some(c => c === target || c.contains?.(target));
		out.focus = () => {};
		out.scrollIntoView = () => {};
		out.getBoundingClientRect = () => ({left: 0, right: 800, top: 0, bottom: 600, width: 800, height: 600});
		return out;
	};
	const body = node('body'), host = node('div'), source = node('div');
	host.id = 'editor-blocks'; source.id = 'source-mode'; body.append(host, source);
	return {
		document: {
			body, hidden: false, createElement: node, createElementNS: (_, name) => node(name),
			createTextNode: v => node('', 3, v), getElementById: id => body.querySelector('#' + id),
			querySelector: sel => body.querySelector(sel), querySelectorAll: sel => body.querySelectorAll(sel),
			addEventListener() {},
		},
		window: {addEventListener() {}},
		performance: {now: () => 1000},
		setTimeout: () => ++serial,
		clearTimeout() {},
		requestAnimationFrame: cb => { queueMicrotask(() => cb(1000)); return ++serial; },
	};
}

function bootChangesForSource(sourceText) {
	const review = Docx.wordReview(sourceText);
	const paraTexts = review.body.replace(/\n+$/, '').split('\n\n');
	const spans = new Map();
	let cursor = 0;
	const blocks = paraTexts.map((raw, i) => {
		const idx = sourceText.indexOf(raw, cursor);
		assert.ok(idx >= 0);
		cursor = idx + raw.length;
		const id = i + 1;
		spans.set(id, {start: idx, end: idx + raw.length});
		return {id, raw};
	});
	const tailStart = cursor + 2;
	if (tailStart < sourceText.length) {
		const raw = sourceText.slice(tailStart).replace(/\n$/, '');
		const id = blocks.length + 1;
		spans.set(id, {start: tailStart, end: tailStart + raw.length});
		blocks.push({id, raw});
	}
	const app = createUndoEngine(sourceText, '', {metadata: {filename: 'reviewed.md', docKind: 'markdown'}});
	const {context, rapier} = app;
	const dom = makeDom();
	const storage = new Map();
	rapier.identity.authority = 'word-span-doc';
	rapier.view = {mode: 'read'};
	rapier.compare = {active: false};
	rapier.access = {readOnly: false};
	rapier.document.docKind = 'markdown';
	rapier.document.blocks = blocks;
	Object.assign(context, {
		RapierLedger: Ledger,
		RapierImageAssets: Assets,
		RapierDocxImport: {wordReview: Docx.wordReview, decideWordChange: Docx.decideWordChange},
		crypto: webcrypto,
		structuredClone,
		RapierDiff: Diff,
		RapierJournalRecords: Journal,
		RapierRenderedEdits: RenderedEdits,
		queueMicrotask() {},
		_rapierSeenRecordTransaction() {},
		_rapierScheduleSemanticFactRefresh() {},
		_rapierCaptureCommitObservation: () => null,
		_rapierExcerptCanonicalBlockSpans: () => spans,
		_rapierAwaitExternalDocumentBytes: async () => true,
		_rapierMutationBarrierOwner: () => null,
		_rapierCompareTakeWorker: async () => { throw new Error('no Worker'); },
		_rapierCompareGiveWorker() {},
		_rapierDrawShown: () => false,
		document: dom.document,
		window: dom.window,
		performance: dom.performance,
		localStorage: {getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v))},
		setTimeout: dom.setTimeout,
		clearTimeout: dom.clearTimeout,
		requestAnimationFrame: dom.requestAnimationFrame,
		ResizeObserver: class { observe() {} },
		MutationObserver: class { observe() {} },
		CSS: {escape: String},
		showToast() {},
		_rapierAgentBarJump() {},
		_leaveAllEditingBlocks() {},
		_refreshCodeHighlight() {},
		_rapierSyncSourceLayers() {},
		updateStats() {},
	});
	vm.runInContext('rapier.undo = (' + rapierSource.slice(undoDecl.start, undoDecl.end) + ')', context);
	vm.runInContext(helperProgram, context);
	vm.runInContext(withRenderOwners(changesSource), context);
	return {context, review};
}

test('Word tracked changes spanning paragraph breaks preserve full multi-paragraph before and after slices', async () => {
	const seedBody =
		'<w:p>' + run('Alpha ') + '<w:ins w:id="1" w:author="Alice" w:date="2026-10-15T09:05:00Z">' + run('new first.') + '</w:ins></w:p>' +
		'<w:p>' + run('New second omega.') + '</w:p>';
	const {result} = await importOne(buildDocx({body: seedBody}));
	const seeded = Docx.finishDocxMarkdown(importMarkdown(result.html) + '\n', result, {convertHtml: importMarkdown});
	const marker = '<' + '!-- rapier-word:v1\n';
	const at = seeded.lastIndexOf(marker);
	assert.ok(at > 0);
	const bodyText = seeded.slice(0, at);
	const record = {
		review: {
			source: bodyText,
			changes: [{id: '1', author: 'Alice', date: '2026-10-15T09:05:00Z', from: 6, to: 29, before: 'old bridge '}],
		},
	};
	const encoded = JSON.stringify(record).replace(/[<>&-]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
	const source = bodyText + marker + encoded + '\n--' + '>\n';
	const {context, review} = bootChangesForSource(source);
	assert.equal(review.base, 'Alpha old bridge omega.\n');
	const current = await context.RapierChanges.current();
	assert.equal(current.ok, true);
	assert.equal(current.places.length, 1);
	assert.equal(current.places[0].before, 'Alpha old bridge omega.');
	assert.equal(current.places[0].after, 'Alpha new first.\n\nNew second omega.');
});

test('Word tracked inserted paragraph mark spans both paragraphs in before and after slices', async () => {
	const body =
		'<w:p><w:pPr><w:rPr><w:ins w:id="1" w:author="Alice" w:date="2026-10-15T09:10:00Z"/></w:rPr></w:pPr>' + run('First line.') + '</w:p>' +
		'<w:p>' + run('Second line.') + '</w:p>';
	const {result} = await importOne(buildDocx({body}));
	const source = Docx.finishDocxMarkdown(importMarkdown(result.html) + '\n', result, {convertHtml: importMarkdown});
	const {context} = bootChangesForSource(source);
	const current = await context.RapierChanges.current();
	assert.equal(current.ok, true);
	assert.equal(current.places.length, 1);
	assert.equal(current.places[0].before, 'First line.Second line.');
	assert.equal(current.places[0].after, 'First line.\n\nSecond line.');
});
