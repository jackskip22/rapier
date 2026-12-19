import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { declarations } from './check-satellite-support.mjs';
import { frontmatterEngine } from './witnesses/_frontmatter-engine.mjs';
import { _rapierPasteContent, _rapierPlainPasteLineKind } from '../editor/plain-paste.mjs';
import { _rapierEmptyTaskSpace, _rapierKeepSourceTildes } from '../editor/typed-blocks.mjs';
import * as RapierMarkdownLayout from '../layout/markdown.mjs';
import * as RapierImageAssets from '../images/assets.mjs';
import * as RapierRenderSanitizer from '../kit/render-sanitize.mjs';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');

const engineSource = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
const tablesSource = readFileSync(new URL('../editor/tables.js', import.meta.url), 'utf8');
const pasteSource = readFileSync(new URL('../editor/paste.js', import.meta.url), 'utf8');
const turndownVendor = readFileSync(new URL('../shell/vendor/turndown-7.2.4.es2024.min.js', import.meta.url), 'utf8');

const ENGINE_NAMES = [
	'_tableLf', '_tableSplitRow', '_tableIsSeparator', '_tableInfo', '_isTableBlock',
	'_rapierBlankLineRaw', '_rapierRawIsBlank', '_rapierEmptyParagraphRaw',
	'_rapierFormatCantGoHere', '_rapierHeadingShape', '_rapierSimpleBlockBody',
	'_rapierListItemSpans', '_rapierListItemOutdentLines', '_rapierReindentListLine', '_rapierRenderListItem',
	'RAPIER_EXACT_MARKS', 'RAPIER_HTML_MARK_TAG', 'RAPIER_PORTABLE_HIGHLIGHT_HEX',
	'_rapierApplyCrossBlockStyle', '_rapierApplyCrossBlockList', '_rapierApplyCrossBlockTable',
	'_rapierApplyCrossBlockInline', '_rapierRestoreCrossBlockInlineSelection',
	'RAPIER_STRIP_INLINE_SAFE_TYPES', '_rapierStripInlineMarks', '_rapierApplyCrossBlockClear',
	'_rapierTurnEmptyListItem', '_rapierApplyExactBlock', '_rapierApplyExactBlockListItem', '_rapierPlanListLeafBlock',
	'_rapierInlineFormatSafe', '_rapierLiveRawForWrapper', '_rapierApplyExactBlockClear',
	'_rapierBlockCarriesMarks', '_rapierWrappersCanTakeMark', '_rapierFormatCanTake',
	'_rapierSelectionContext', '_rapierSelectionWrapperActionable', '_rapierSelectionActionable', '_rapierSelectionActionableForFormat',
	'_rapierTransactionRuntime', '_rapierFormatSnapshot', '_rapierFormatSelectionState', '_rapierSingleBlockFormatState',
	'_rapierFromLfProjection', '_rapierNormalizeSourceNewlines',
	'_rapierCommitBlockRange', '_rapierCommitBlockRangeReceipt', '_rapierJournalBlockRangeSplice',
	'_rapierJournalRowsText', '_rapierJournalWindowOffset', '_rapierCanonicalOffsetOfBody',
	'_rapierHistoryBlock', '_rapierInstallBlockRange', '_rapierBlockIdCeiling', '_nextBlockId',
	'_reassignOrderForRange', '_rapierBlockSeparator', '_rapierSyncMarkdownSourceFromBlocks',
	'_rapierApplyRawRange', '_rapierReplaceSelectedBlocks', 'rapierFmt',
	'_rangeSelectedWrappers', '_blockSurfaceEl', '_cloneRangeTo', '_cloneRangeFrom', '_markdownWithVisibleEdgeWhitespace',
	'createTurndown', '_markdownFromEditHTML', '_textWithBrLineBreaks', '_plainMarkdownDomOnly',
	'_rapierWillPlateTrustedSource', '_rapierSourceTokenValue', '_rapierDelimiterNeighbour', '_rapierDelimiterSurvives',
	'_rapierMarkHtml', '_rapierTypingStyle', '_rapierImageAltSourceParts', '_rapierImageAltText', '_rapierEscapeImageAlt',
	'_isRawInlineSafe', '_RAPIER_HEADING_MARKER_RE', '_rapierHeadingMergeSuffix', '_joinInlineMarkdownParts',
	'_rapierEndsInWords', '_rapierEmptyBlockFillGap', '_rapierWholeBlock', '_rapierPictureOnlyBlock', '_rapierLoneControlBlock',
	'_rapierMergeableSurface', '_rapierReconcileMarkdownEditRaw', '_rapierInkStrays', '_rapierInkSourceMarkers',
	'_rapierFinishSanitizedBlock', '_rapierJoinIntoContainer', '_rapierJoinFromContainer',
];

const TABLE_NAMES = [
	'_rapierTableMax', '_rapierTableCellsOf', '_tableSeparator', '_tableEscapeCell', '_tableBuildRow', '_rapierTableSource',
	'_rapierTableDelimitedGrid',
];

const PASTE_NAMES = [
	'_rapierMarkdownRowsFitDocument', '_rapierBuildPastePlan', '_rapierPasteIsWordHtml', '_rapierPasteCellsText',
];

const program = declarations(engineSource + '\n' + tablesSource + '\n' + pasteSource, [
	...ENGINE_NAMES,
	...TABLE_NAMES,
	...PASTE_NAMES,
]);

function makeEditor(markdown) {
	const dom = new JSDOM('<!doctype html><html><body><div id="editor-blocks"></div></body></html>');
	const { window } = dom;
	const { document } = window;
	const host = document.getElementById('editor-blocks');
	const base = frontmatterEngine();
	base.open(markdown);
	const { rapier } = base;
	rapier.view.mode = 'edit';
	rapier.document.docKind = 'markdown';
	rapier.semantic = { references: new Map(), referenceRevision: 0, referenceDelta: null };
	rapier.document.blocks.forEach((block, index) => {
		block.id = index + 1;
		block.order = (index + 1) * 1024;
	});
	rapier.identity.nextBlockId = rapier.document.blocks.length + 1;

	const toasts = [];
	const bound = new WeakMap();
	const renderBlock = raw => base.context.md.render(String(raw || ''), {});

	const context = Object.assign(base.context, {
		window,
		document,
		Node: window.Node,
		Element: window.Element,
		Range: window.Range,
		NodeFilter: window.NodeFilter,
		DOMParser: window.DOMParser,
		TextEncoder,
		RapierMarkdownLayout,
		RapierImageAssets,
		RapierRenderSanitizer,
		_rapierDirtyMarkOwner: { withEdgeVisit: (_mark, run) => run(), refresh() {}, acknowledge() {}, restore() {}, capture: () => ({}), isDirty: () => false },
		_rapierEmbed: { active: false },
		requestAnimationFrame: fn => { fn(); return 1; },
		showToast: (msg, kind) => toasts.push({ msg, kind }),
		hideFormatToolbar() {},
		refreshFormatToolbar() {},
		_rapierCrossBlockRange: () => null,
		_rapierNotesOwnTheDocument: () => false,
		_rapierUserMutationBlocked: () => false,
		_rapierCaptureEditorViewport: () => null,
		_rapierRestoreEditorViewport() {},
		_rapierRestoreToolbarSelection() {},
		_rapierRememberToolbarSelection() {},
		_rapierActiveEditDiv: () => host.querySelector('.block-wrapper--editing > .block-edit'),
		_activeBlockEditContext: () => null,
		_rapierCheckpointEdit: () => true,
		_rapierPlanTableCells: () => null,
		_rapierRangeInsideCode: () => false,
		_rapierFormatRefusal: () => '',
		_rapierApplyExactMark: () => null,
		_rapierApplySegmentedMark: () => null,
		_rapierMarkdownEnvironment: () => ({}),
		_rapierBoundBlock: wrapper => bound.get(wrapper) || null,
		_rapierAdjacentBlockWrapper: () => null,
		_blockUsesRawEditor: () => false,
		_editorHostEl: () => host,
		_blockWrapperChildren: root => Array.from(root.querySelectorAll(':scope > .block-wrapper')),
		_blockWrapperOf: node => (node?.nodeType === 1 ? node : node?.parentElement)?.closest?.('.block-wrapper') || null,
		_rangeBoundaryWrapper: (range, atEnd) => {
			const node = atEnd ? range.endContainer : range.startContainer;
			return (node?.nodeType === 1 ? node : node?.parentElement)?.closest?.('.block-wrapper') || null;
		},
		_rangeIntersectsEditor: range => host.contains(range.commonAncestorContainer),
		_rangeIntersectedWrappers: () => [],
		_nodeAsElement: node => (node?.nodeType === 1 ? node : node?.parentElement) || null,
		_nodeInside: (root, node) => !!(root && node && root.contains(node)),
		_expandRangeToFormattingAncestors: range => range,
		_liveBlockEl: wrapper => wrapper?.querySelector(wrapper.classList.contains('block-wrapper--editing') ? ':scope > .block-edit' : ':scope > .block-read') || null,
		_rapierSelectionBookmark: () => null,
		_rapierRestoreSelectionBookmark: () => true,
		_rapierSelectionIsBackward: () => false,
		_clearActiveBlock() {},
		_rapierSyncDocumentEditHost() {},
		_rapierClearVirtualDocumentKind() {},
		_rapierMarkSemanticFactsStale() {},
		_rapierApplyDocumentSettings() {},
		rebuildReferenceIndex: () => false,
		_rapierBuildReferenceIndex: () => new Map(),
		_rapierReferenceNeutralRows: () => true,
		assignHeadingSlugs() {},
		_notifyHistoryState() {},
		_rapierArmAutosave() {},
		updateStats() {},
		_scheduleStatsUpdate() {},
		_bumpDocGeneration() { rapier.revision.generation++; },
		renderBlock,
		_rapierEmptyTaskSpace,
		_rapierKeepSourceTildes,
		_rapierSourceCharEscaped: base.context.RapierMarkdownSpec.sourceCharEscaped,
		_rapierParsePasteCssColor: base.context.RapierMarkdownSpec.parseCssColor,
		RAPIER_HIGHLIGHT_COLORS: base.context.RapierMarkdownSpec.RAPIER_HIGHLIGHT_COLORS,
		_rapierHighlightColor: value => value || '',
		_rapierIsRuleBlock: block => block?.type === 'hr',
		_rapierPlainPasteLineKind,
		_rapierPasteContent,
		_rapierRenderedMarkProbe: raw => ({ text: String(raw || '').replace(/^[ \t>]*[-*+]\s+/gm, '') }),
		_rapierCommitMergedPair: () => true,
		_rapierMergeBoundaryPair: () => true,
		_rapierOutermostListItemIndexForRange: () => 0,
		_writeBlockDOM: (wrapper, block) => {
			wrapper.classList.toggle('block-wrapper--table', context._isTableBlock(block.raw));
			const read = wrapper.querySelector(':scope > .block-read');
			read.innerHTML = renderBlock(block.raw);
		},
	});
	context.globalThis = context;
	vm.runInContext(turndownVendor, context);
	vm.runInContext(program, context);
	context.turndown = context.createTurndown();

	function syncDom() {
		host.innerHTML = '';
		rapier.document.blocks.forEach(block => {
			const wrapper = document.createElement('div');
			wrapper.className = 'block-wrapper' + (context._isTableBlock(block.raw) ? ' block-wrapper--table' : '');
			wrapper.dataset.blockId = String(block.id);
			const read = document.createElement('div');
			read.className = 'block-read';
			read.innerHTML = renderBlock(block.raw);
			const edit = document.createElement('div');
			edit.className = 'block-edit';
			wrapper.append(read, edit);
			bound.set(wrapper, block);
			host.append(wrapper);
		});
	}
	syncDom();

	context._spliceBlockDOM = () => syncDom();

	function selectBlocks(fromIndex, toIndex) {
		const wrappers = Array.from(host.querySelectorAll(':scope > .block-wrapper'));
		const firstRead = wrappers[fromIndex].querySelector('.block-read');
		const lastRead = wrappers[toIndex].querySelector('.block-read');
		const firstWalker = document.createTreeWalker(firstRead, window.NodeFilter.SHOW_TEXT);
		const lastWalker = document.createTreeWalker(lastRead, window.NodeFilter.SHOW_TEXT);
		const startNode = firstWalker.nextNode() || firstRead;
		let endNode = lastRead, cur;
		while ((cur = lastWalker.nextNode())) endNode = cur;
		const range = document.createRange();
		range.setStart(startNode, 0);
		range.setEnd(endNode, endNode.nodeType === 3 ? endNode.data.length : endNode.childNodes.length);
		const sel = window.getSelection();
		sel.removeAllRanges();
		sel.addRange(range);
		return sel;
	}

	return { base, rapier, context, window, document, host, toasts, bound, selectBlocks, syncDom };
}

test('Heading 1 over a selection from a paragraph through a pipe-less table to another paragraph turns paragraphs into headings and leaves the table unchanged', async () => {
	const table = 'Alpha | Beta\n--- | ---\n1 | ';
	const source = 'First paragraph\n\n' + table + '\n\nSecond paragraph\n';
	const ed = makeEditor(source);
	ed.selectBlocks(0, 2);

	assert.equal(ed.context.rapierFmt('h1'), true);
	assert.deepEqual(
		ed.rapier.document.blocks.map(b => b.raw),
		['# First paragraph', table, '# Second paragraph']
	);
	assert.equal(
		ed.base.saveProjection(),
		'# First paragraph\n\n' + table + '\n\n# Second paragraph\n'
	);

	ed.selectBlocks(0, 2);
	assert.equal(ed.context.rapierFmt('h1'), true);
	assert.equal(ed.base.saveProjection(), source);

	assert.equal(await ed.context.rapierUndo(), true);
	assert.equal(
		ed.base.saveProjection(),
		'# First paragraph\n\n' + table + '\n\n# Second paragraph\n'
	);
	assert.equal(await ed.context.rapierUndo(), true);
	assert.equal(ed.base.saveProjection(), source);
});

test('_rapierSimpleBlockBody uses the same table check as _isTableBlock', () => {
	const ed = makeEditor('plain\n');
	for (const table of [
		'a | b\n--- | ---\n1 | 2',
		'Alpha | Beta\n:--- | ---:',
		'a \\| x | b\r\n--- | ---\r\n1 | ',
		'| a | b |\n| --- | --- |\n| 1 | 2 |',
	]) {
		assert.equal(ed.context._isTableBlock(table), true);
		assert.equal(ed.context._rapierSimpleBlockBody(table), null);
	}
	for (const prose of ['either | or', 'a | b\nc | d', 'plain words']) {
		assert.equal(ed.context._isTableBlock(prose), false);
		assert.equal(ed.context._rapierSimpleBlockBody(prose), prose);
	}
});

test('other cross-block styles (Paragraph, Quote, Heading 2..6) preserve a middle pipe-less table and refuse a selection ending on a pipe-less table', () => {
	const table = 'Alpha | Beta\n--- | ---\n1 | ';
	const ed = makeEditor('# First\n\n' + table + '\n\n## Second\n');

	ed.selectBlocks(0, 2);
	assert.equal(ed.context.rapierFmt('p'), true);
	assert.deepEqual(ed.rapier.document.blocks.map(b => b.raw), ['First', table, 'Second']);

	ed.selectBlocks(0, 2);
	assert.equal(ed.context.rapierFmt('quote'), true);
	assert.deepEqual(ed.rapier.document.blocks.map(b => b.raw), ['> First', table, '> Second']);

	ed.selectBlocks(0, 2);
	assert.equal(ed.context.rapierFmt('quote'), true);
	assert.deepEqual(ed.rapier.document.blocks.map(b => b.raw), ['First', table, 'Second']);

	ed.selectBlocks(0, 1);
	assert.equal(ed.context.rapierFmt('h1'), false);
	assert.deepEqual(ed.rapier.document.blocks.map(b => b.raw), ['First', table, 'Second']);
});

test('cross-block bullet list, numbered list, checklist, and table creation refuse to flatten a pipe-less table', () => {
	const table = 'Alpha | Beta\n--- | ---\n1 | 2';
	const source = 'First\n\n' + table + '\n\nSecond\n';
	const ed = makeEditor(source);

	for (const cmd of ['ul', 'ol']) {
		ed.toasts.length = 0;
		ed.selectBlocks(0, 2);
		ed.context.rapierFmt(cmd);
		assert.equal(ed.base.saveProjection(), source);
		assert.equal(ed.toasts.at(-1)?.msg, 'Format one block at a time.');
	}

	ed.toasts.length = 0;
	ed.selectBlocks(0, 2);
	ed.context._rapierApplyCrossBlockList('checklist', ed.context._rapierFormatSelectionState());
	assert.equal(ed.base.saveProjection(), source);
	assert.equal(ed.toasts.at(-1)?.msg, 'Format one block at a time.');

	ed.toasts.length = 0;
	ed.selectBlocks(0, 2);
	ed.context._rapierApplyCrossBlockTable(ed.context._rapierFormatSelectionState());
	assert.equal(ed.base.saveProjection(), source);
	assert.equal(ed.toasts.at(-1)?.msg, 'Format one block at a time.');
});

test('cross-block inline mark and clear fallbacks refuse to wrap or escape a pipe-less table', () => {
	const table = 'Alpha | Beta\n--- | ---\n1 | 2';
	const source = 'First\n\n' + table + '\n\nSecond\n';
	const ed = makeEditor(source);

	ed.toasts.length = 0;
	ed.selectBlocks(0, 2);
	ed.context._rapierApplyCrossBlockInline('bold', ed.context._rapierFormatSelectionState({ marks: true }));
	assert.equal(ed.base.saveProjection(), source);
	assert.equal(ed.toasts.at(-1)?.msg, 'Format one block at a time.');

	ed.toasts.length = 0;
	ed.selectBlocks(0, 2);
	ed.context._rapierApplyCrossBlockClear(ed.context._rapierFormatSelectionState({ marks: true }));
	assert.equal(ed.base.saveProjection(), source);
	assert.equal(ed.toasts.at(-1)?.msg, 'Format one block at a time.');
});

test('single-block exact planner refuses headings and lists on a pipe-less table while allowing whole-block quote', () => {
	const table = 'Alpha | Beta\n--- | ---\n1 | 2';
	const ed = makeEditor(table + '\n');
	const wrapper = {
		classList: { contains: () => false },
		querySelector: () => null,
	};
	ed.bound.set(wrapper, ed.rapier.document.blocks[0]);
	const state = {
		wrappers: [wrapper],
		blocksBefore: [{ id: 1, raw: table }],
		range: {},
	};
	assert.equal(ed.context._rapierApplyExactBlock('h1', state, { projectSource: true }), null);
	assert.equal(ed.context._rapierApplyExactBlock('ul', state), null);
	assert.equal(ed.context._rapierApplyExactBlock('ol', state), null);
});

test('_isRawInlineSafe and _rapierBuildPastePlan keep a pasted pipe-less table as a separate block instead of splicing it inline', () => {
	const table = 'Alpha | Beta\n--- | ---\n1 | 2';
	const ed = makeEditor('Hello world\n');
	assert.equal(ed.context._isRawInlineSafe(table), false);

	const startBlock = ed.rapier.document.blocks[0];
	const plan = ed.context._rapierBuildPastePlan({
		startIndex: 0,
		replaceCount: 1,
		startBlock,
		endBlock: startBlock,
		prefixRaw: 'Hello ',
		suffixRaw: 'world',
		suffixWhole: false,
		blocksBefore: [{ id: startBlock.id, raw: startBlock.raw }],
	}, [{ raw: table, type: 'table', leading: null }]);

	assert.ok(plan);
	assert.deepEqual(Array.from(plan.blocks, b => b.raw), ['Hello ', table, 'world']);
});

test('_rapierPasteCellsText attaches plain delimited text for a pipe-less Markdown table payload', () => {
	const table = 'Alpha | Beta\n--- | ---\n1 | 2';
	const ed = makeEditor('plain\n');
	const content = { kind: 'markdown', markdown: table, plainText: false, html: '' };
	const result = ed.context._rapierPasteCellsText(content, { plain: 'Alpha\tBeta\n1\t2', html: '' });
	assert.equal(result.text?.markdown, 'Alpha\tBeta\n1\t2');
});

test('_rapierJoinFromContainer and _rapierJoinIntoContainer leave a quoted pipe-less table intact', () => {
	const quotedTable = '> Alpha | Beta\n> --- | ---\n> 1 | 2';
	const ed = makeEditor('Lead\n\n' + quotedTable + '\n\nTail\n');
	const [lead, quote, tail] = ed.rapier.document.blocks;
	const wrappers = Array.from(ed.host.querySelectorAll(':scope > .block-wrapper'));

	assert.equal(ed.context._rapierJoinFromContainer(lead, wrappers[0], null, quote, null), false);
	assert.equal(ed.context._rapierJoinIntoContainer(quote, tail, wrappers[2], null, null), false);
});
