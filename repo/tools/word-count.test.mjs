import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { declarations } = await import(pathToFileURL(join(repoRoot, 'tools/check-satellite-support.mjs')).href);
const { generateDocumentFixture } = await import(pathToFileURL(join(repoRoot, 'bench/fixtures.mjs')).href);

function splitFrontmatter(text) {
	const match = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(text);
	return match ? { frontmatter: match[0], body: text.slice(match[0].length) } : { frontmatter: '', body: text };
}

function createWordCountHarness() {
	const storeSrc = readFileSync(join(repoRoot, 'editor/source-store.js'), 'utf8');
	const engineSrc = readFileSync(join(repoRoot, 'editor/engine.js'), 'utf8');
	const extracted = declarations(engineSrc, [
		'updateStats',
		'_rapierStatsCurrent',
		'_rapierCountStats',
		'_rapierCountWords',
		'_readSegmentWords',
	]);
	const ctx = vm.createContext({
		Intl, Math, Object, Array, Map, Set, String, Number, Boolean, RegExp, Promise, Error,
		Uint8Array, Uint16Array, Uint32Array, TextEncoder, TextDecoder,
		setTimeout, clearTimeout,
		RapierImageAssets: { isAssetBlock: () => false, parseAssets: () => ({ references: {} }) },
		RapierMarkdownLayout: { layoutTargets: () => [] },
		_rapierSplitOpeningFrontmatter: splitFrontmatter,
		_rapierStatsRuntime: { updateTimer: 0, pending: false },
		_rapierBootstrapRuntime: { complete: true },
		_rapierBootFactsPublished: Promise.resolve(),
		_rapierSourceRuntime: { flatDirty: false },
		_notifyDirtyState() {},
		_rapierSyncStartersButton() {},
		_rapierPendingSource: () => null,
		_rapierUi: { refs: { settingsOverlay: null } },
		_rapierUiDialogIsOpen: () => false,
		_notifyHistoryState() {},
		renderStats() {},
		_rapierBlankLineRaw: s => s === '&nbsp;',
		_rapierMarkdownEnvironment: () => ({}),
		md: null,
		rapier: {
			view: { mode: 'formatted' },
			document: {
				docKind: 'markdown',
				projection: { wysiwyg: 'available' },
				source: null,
				frontmatter: '',
				markdownPrefix: '',
				markdownTail: '',
				blocks: [],
			},
			stats: { words: 0, chars: 0, lines: 0, cache: new Map() },
		},
	});
	ctx.globalThis = ctx;
	vm.runInContext(storeSrc, ctx);
	vm.runInContext(extracted, ctx);
	return {
		Store: ctx.RapierSourceStore,
		countMarkdown: text => ctx._rapierCountWords(text),
		countPlainStore: text => ctx.RapierSourceStore.create(text).wordCount,
		countFormattedView(markdownText) {
			const opening = splitFrontmatter(markdownText);
			const store = ctx.RapierSourceStore.create(markdownText);
			const parts = opening.body ? opening.body.split(/\n{2,}/) : [];
			ctx.rapier.view.mode = 'formatted';
			ctx.rapier.document.docKind = 'markdown';
			ctx.rapier.document.projection = { wysiwyg: 'available' };
			ctx.rapier.document.source = store;
			ctx.rapier.document.frontmatter = opening.frontmatter || '';
			ctx.rapier.document.blocks = parts.map((raw, i) => ({ id: 'b' + i, raw, leading: i === 0 ? '' : '\n\n' }));
			ctx.rapier.stats.cache = new Map();
			ctx._rapierSourceRuntime.flatDirty = false;
			ctx.updateStats();
			return ctx._rapierStatsCurrent().words;
		},
		countSourceView(markdownText, { wysiwyg = 'unavailable', flatDirty = true } = {}) {
			const store = ctx.RapierSourceStore.create(markdownText);
			ctx.rapier.view.mode = 'source';
			ctx.rapier.document.docKind = 'markdown';
			ctx.rapier.document.projection = { wysiwyg };
			ctx.rapier.document.source = store;
			ctx.rapier.document.blocks = [];
			ctx.rapier.stats.cache = new Map();
			ctx._rapierSourceRuntime.flatDirty = flatDirty;
			ctx.updateStats();
			return ctx.rapier.stats.words;
		},
		countPlainTextView(plainText) {
			const store = ctx.RapierSourceStore.create(plainText);
			ctx.rapier.view.mode = 'source';
			ctx.rapier.document.docKind = 'text';
			ctx.rapier.document.projection = { wysiwyg: 'unavailable' };
			ctx.rapier.document.source = store;
			ctx._rapierSourceRuntime.flatDirty = false;
			ctx.updateStats();
			return ctx.rapier.stats.words;
		},
	};
}

test('Amharic with Ethiopic wordspace U+1361 counts each word in Markdown and plain text across views', () => {
	const h = createWordCountHarness();
	const amharicPlain = 'ሰላም፡ዓለም፡ዛሬ፡ጥሩ፡ቀን፡ነው';
	const amharicMarkdown = '# ሰላም፡ዓለም\n\nዛሬ፡ጥሩ፡ቀን፡ነው';
	assert.equal(h.countMarkdown(amharicPlain), 6);
	assert.equal(h.countMarkdown(amharicMarkdown), 6);
	assert.equal(h.countFormattedView(amharicMarkdown), 6);
	assert.equal(h.countSourceView(amharicMarkdown, { wysiwyg: 'unavailable' }), 6);
	assert.equal(h.countSourceView(amharicMarkdown, { wysiwyg: 'available', flatDirty: true }), 6);
	assert.equal(h.countPlainStore(amharicPlain), 6);
	assert.equal(h.countPlainTextView(amharicPlain), 6);
	const amharicPunct = 'ሰላም፡ዓለም፣እንዴት፡ነህ፧';
	assert.equal(h.countMarkdown(amharicPunct), 4);
	assert.equal(h.countPlainTextView(amharicPunct), 4);
});

test('Thai, Chinese and Japanese plain text files match the exact count of the same text in Markdown', () => {
	const h = createWordCountHarness();
	const thai = 'สวัสดีชาวโลกวันนี้ท้องฟ้าสดใส';
	const chinese = '今天天气很好我们去公园散步';
	const japanese = '今日は良い天気ですね散歩しましょう';
	assert.equal(h.countMarkdown(thai), 7);
	assert.equal(h.countPlainStore(thai), 7);
	assert.equal(h.countPlainTextView(thai), 7);
	assert.equal(h.countFormattedView(thai), 7);
	assert.equal(h.countSourceView(thai), 7);
	assert.equal(h.countMarkdown(chinese), 7);
	assert.equal(h.countPlainStore(chinese), 7);
	assert.equal(h.countPlainTextView(chinese), 7);
	assert.equal(h.countFormattedView(chinese), 7);
	assert.equal(h.countSourceView(chinese), 7);
	assert.equal(h.countMarkdown(japanese), 9);
	assert.equal(h.countPlainStore(japanese), 9);
	assert.equal(h.countPlainTextView(japanese), 9);
	assert.equal(h.countFormattedView(japanese), 9);
	assert.equal(h.countSourceView(japanese), 9);
});

test('link titles, reference definitions, inline and block math, and shortcodes add only words a person reads', () => {
	const h = createWordCountHarness();
	const linkDoubleTitle = 'Read [this guide](https://rapier.website/docs "hidden title words here") now.';
	const linkSingleTitle = "Read [this guide](https://rapier.website/docs 'hidden title words here') now.";
	const linkParenTitle = 'Read [this guide](https://rapier.website/docs (hidden title words here)) now.';
	assert.equal(h.countMarkdown(linkDoubleTitle), 4);
	assert.equal(h.countMarkdown(linkSingleTitle), 4);
	assert.equal(h.countMarkdown(linkParenTitle), 4);
	assert.equal(h.countFormattedView(linkDoubleTitle), 4);
	assert.equal(h.countSourceView(linkDoubleTitle), 4);
	const refDefDoc = 'Read [this guide][guide] now.\n\n[guide]: https://rapier.website/docs "hidden reference title"\n[unused]: <https://example.com/path> \'another title\'';
	assert.equal(h.countMarkdown(refDefDoc), 4);
	assert.equal(h.countFormattedView(refDefDoc), 4);
	assert.equal(h.countSourceView(refDefDoc), 4);
	const footnoteDoc = 'Read note[^1].\n\n[^1]: Footnote prose still counts.';
	assert.equal(h.countMarkdown(footnoteDoc), 6);
	assert.equal(h.countFormattedView(footnoteDoc), 6);
	const inlineMath = 'Energy is $E = mc^2 + \\alpha + \\beta$ today.';
	assert.equal(h.countMarkdown(inlineMath), 3);
	assert.equal(h.countFormattedView(inlineMath), 3);
	assert.equal(h.countSourceView(inlineMath), 3);
	const currency = 'Tickets cost $5 and $10 today.';
	assert.equal(h.countMarkdown(currency), 6);
	const blockMath = 'Before formula.\n\n$$\n\\int_0^1 x^2 \\, dx = \\frac{1}{3}\n$$\n\nAfter formula.';
	assert.equal(h.countMarkdown(blockMath), 4);
	assert.equal(h.countFormattedView(blockMath), 4);
	assert.equal(h.countSourceView(blockMath), 4);
	const shortcodes = 'Hello :smile: world :+1: :tada: today!';
	assert.equal(h.countMarkdown(shortcodes), 3);
	assert.equal(h.countFormattedView(shortcodes), 3);
	assert.equal(h.countSourceView(shortcodes), 3);
});

test('one counting function is shared by RapierSourceStore and editor views and preserves English fixture counts', () => {
	const h = createWordCountHarness();
	assert.equal(typeof h.Store.countWords, 'function');
	const notes1m = readFileSync(join(repoRoot, 'tools/witnesses/fixtures/parse-worker/notes-1m.md'), 'utf8');
	const prose200k = readFileSync(join(repoRoot, 'tools/witnesses/fixtures/parse-worker/prose-200k.md'), 'utf8');
	const handbook1mb = generateDocumentFixture('handbook-1mb').source;
	assert.equal(h.countMarkdown(notes1m), 168576);
	assert.equal(h.countMarkdown(prose200k), 34744);
	assert.equal(h.countMarkdown(handbook1mb), 156325);
});
