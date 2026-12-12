// SPDX-License-Identifier: AGPL-3.0-only
// tools/watercolor-link.mjs reads it. The profile is a third RAPIER_PROFILE beside full and reader, linked by tools/reader-slice.mjs.
import {PARTS} from './parts.mjs';

export const WATERCOLOR_ROOT_PARTS = Object.freeze(['drawing']);
export const EDITOR_ONLY_SCRIPTS = Object.freeze(['draw/flowchart-editor.js', 'draw/flowchart-touch.js', 'editor/sheets-plugins.js', 'editor/sheets-document.js', 'draw/draw-document.js']);
export function stripNotes(text) {
	return String(text).replace(/\/\*@notes\*\/[\s\S]*?(?:\/\*@else:([\s\S]*?)\*\/)?\/\*@end\*\//g, (_, other) => other || '');
}
export const STRICT_REFUSED = Object.freeze(/_rapierNotes|RAPIER_NOTES|rapier-notes|rapier:notes|(?:state|opts)\.notes|\bnotes\.(?:closed|fresh|ready|label)|notes: null/);
export const STRICT_SHELL = 'draw/watercolor-shell.js', STRICT_PORT = 'draw/watercolor-port.js';
export function rootScripts({strict = false} = {}) {
	const ids = new Set(), add = id => { if (ids.has(id)) return; if (strict && id === 'sheets') return; ids.add(id); for (const need of PARTS.find(part => part.id === id).needs || []) add(need); };
	WATERCOLOR_ROOT_PARTS.forEach(add);
	const scripts = PARTS.filter(part => ids.has(part.id)).flatMap(part => part.scripts).filter(script => !EDITOR_ONLY_SCRIPTS.includes(script));
	return {parts: [...ids], scripts: strict ? [...scripts, STRICT_SHELL, STRICT_PORT] : scripts};
}

export const FORBIDDEN = Object.freeze({
	sync: /sync/i,
	compare: /compare|diff/i,
	exportDocuments: /docx|pdf|export/i,
	commandPalette: /palette/i,
	notes: /notes/i,
	welcome: /welcome/i,
	plugins: /plugin/i,
	agent: /agent/i,
	markdownEditing: /markdown|prose|fence|heading|frontmatter/i,
	tables: /table/i,
});

export const ENFORCED = Object.freeze([]);

export const HUBS_CEILING = 17;
export const STRICT_HUBS_CEILING = 0;
export const CUT_HUBS = Object.freeze(['_rapierCommandList', '_rapierOfferAndroidApp',
	'renderBlock', '_writeBlockDOM', '_rapierFillDiagram', '_leaveAllEditingBlocks', '_rapierCaptureEditorViewport', '_rapierRestoreEditorViewport',
	'_rapierCommitBlockEdit', 'rapierDirty', '_notifyHistoryState', '_scheduleStatsUpdate',
	'_rapierUiMath', '_rapierUiDiagram', 'rerenderMathBlocks', 'rerenderDiagramBlocks', 'renderSettings',
	'rapierUndo', 'rapierRedo',
	'_rapierApplyCanonicalSplices', '_rapierAwaitExternalDocumentBytes', '_rapierLive', '_rapierReadOnlyBlocked',
	'_rapierUiBeginOpenDocument', 'rapierNewDocument', 'rapierSave', 'rapierFlushDirty', '_rapierDocumentMetadata', '_rapierCommitSplices', '_rapierBackHold',
	'_rapierUserMutationBlocked', '_rapierMutationStamp', '_rapierMutationStampIsCurrent', '_rapierMutationStampSharesDocument', '_rapierSourceText',
	'_rapierNotesOwnTheDocument', '_rapierImageInsertionTarget', '_rapierExcerptCanonicalBlockSpans', '_insertBlockAfter', 'enterBlockEdit', 'rapierSetMode',
	'_rapierImageRecord', '_rapierCloseImageTools', '_rapierPlainLayout', '_rapierCommitSourceProjection', '_rapierScheduleRenderWindow',
	'_rapierBoundBlock', '_rapierDrawLiquidResume']);

export const WATERCOLOR_FEATURE_PARTS = Object.freeze({archive: 'Layers save and zipped fonts', jxlcomplete: 'opening a JPEG XL picture'});
export function carriedParts({strict = false} = {}) { return [...new Set([...rootScripts({strict}).parts, ...Object.keys(WATERCOLOR_FEATURE_PARTS)])]; }
export const STRICT_START = 'draw/watercolor-start.js';
export const STRICT_MARKUP = Object.freeze({
	copied: Object.freeze(['id="btn-undo"', 'id="btn-redo"']),
	shown: Object.freeze(['id="letters-plugin-overlay"']),
});
export const STRICT_ABSENT_IDS = Object.freeze(['editor-blocks', 'btn-overflow', 'toast-root', 'settings-panel', 'switch-theme', 'settings-about-section']);
export function strictMarkup(markup, {copied, shown} = STRICT_MARKUP) {
	const take = attribute => {
		const open = new RegExp('<([a-z][a-z0-9-]*)\\b[^>]*\\b' + attribute.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[^>]*>').exec(markup);
		if (!open) throw new Error('The interface has no element with ' + attribute + ' for the strict Watercolor page');
		const tag = open[1], tags = new RegExp('<(/?)' + tag + '\\b[^>]*>', 'g');
		tags.lastIndex = open.index + open[0].length;
		for (let depth = 1, match; (match = tags.exec(markup));) if ((depth += match[1] ? -1 : 1) === 0) return markup.slice(open.index, match.index + match[0].length);
		throw new Error('The element with ' + attribute + ' does not close');
	};
	return ['<div hidden data-rapier-strict-copies>' + copied.map(take).join('\n') + '</div>', ...shown.map(take)].join('\n');
}

export const effectKey = text => text.replace(/\s+/g, ' ').slice(0, 80);
export const WATERCOLOR_DROPPED_EFFECTS = Object.freeze([
	{key: "_rapierBindDocumentPaste();", why: "the document's paste: pastes into the Markdown editor, which Watercolor has not"},
	{key: "(function _wireFlatSourceListener() { const ta = document.getElementById('source", why: "the source view's text area, the editor's own"},
	{key: "document.addEventListener('keydown', _rapierGuardEditingKey, true);", why: "keys while a document block is edited"},
	{key: "document.addEventListener('beforeinput', _rapierCrossBlockBeforeInput, true);", why: "typing across the document's blocks"},
	{key: "document.addEventListener('beforeinput', _rapierGuardBeforeInput, true);", why: "input guard of the document's blocks"},
	{key: "document.addEventListener('beforeinput', _rapierPasteTypedLines, true);", why: "typed lines pasted into the document"},
	{key: "document.addEventListener('keydown', e => { if (e.isComposing || rapier.composit", why: "the document's composition keys"},
	{key: "document.addEventListener('keydown', _rapierTabKey, true);", why: "Tab inside the document's text"},
	{key: "document.addEventListener('cut', function _rapierCutDocumentSelection(e) { if (!", why: "cut from the document's selection"},
	{key: "document.addEventListener('copy', function _rapierCopyDocumentSelection(e) { if ", why: "copy from the document's selection"},
	{key: "document.addEventListener('selectionchange', function _rapierProjectDocumentSele", why: "the document's selection projection"},
	{key: "_rapierFormatToolbarListen();", why: "the editor's format toolbar"},
	{key: "_rapierFormatToolbarStack?.addEventListener('keydown', _rapierHandleFormatToolba", why: "the editor's format toolbar keys"},
	{key: "queueMicrotask(() => { const label = document.getElementById('linenum-label'); i", why: "the source view's line numbers"},
	{key: "(function () { if (globalThis.RapierChanges && globalThis.RapierCommentsUI) retu", why: "the editor's review door (changes and comments)"},
	{key: "(() => { function currentMode() { if (typeof _rapierSignaturePart === 'object' &", why: "Rapier's mode selector; Watercolor opens on the painting"},
	{key: "(() => { const host = document.getElementById('editor-blocks'); if (!host) retur", why: "typography of the editor's blocks"},
	{key: "(function () { 'use strict'; if (typeof RapierParts === 'undefined' || !RapierPa", why: "the document zoom part's door; Watercolor does not carry the zoom part"},
	{key: "if (_rapierPartAvailable('presets')) _rapierGalleryRowsBuild();", why: "the Gallery's rows; Watercolor does not carry the presets part"},
	{key: "if (_rapierPartAvailable('jxlcomplete')) { const model = document.getElementById", why: "JPEG XL Complete's settings row; Watercolor does not carry that part"},
	{key: "if (_rapierPartAvailable('fonts')) { const model = document.getElementById('note", why: "the font library's settings row; Watercolor does not carry the fonts part"},
	{key: "globalThis.RapierNotesBeside = Object.freeze({ leave: () => typeof _rapierNotesE", why: "Notes beside a document; Watercolor carries no Notes"},
	{key: "document.addEventListener('click', event => { if (_rapierOcr.impl) return; const", why: "reading text from a document's picture (OCR), the editor's"},
	{key: "if (typeof _rapierBootFactsPublished === 'object' && typeof _rapierBootFactsPubl", why: "document import formats (interchange) and OCR publishing to the editor's boot facts"},
	{key: "(() => { const blocks = globalThis.RapierRenderMarkdown; blocks.mountHtmlBlocks(", why: "HTML blocks in a Markdown document"},
	{key: "_rapierEmbedListen();", why: "Rapier embedded in another page (rapier-embed); Watercolor is never embedded"},
	{key: "document.addEventListener('selectionchange', function _rapierRememberEditSelecti", why: "the edited block's selection"},
	{key: "document.addEventListener('selectionchange', function _rapierRememberDocumentSel", why: "the document's selection, kept for recovery"},
	{key: "document.addEventListener('beforeinput', _rapierBoundaryDeleteInput, true);", why: "deleting across the document's block boundaries"},
	{key: "window.addEventListener('keydown', _rapierPasteJobKey, true);", why: "keys while a paste into the document runs"},
	{key: "if (_rapierFormatToolbarMedia) { const capabilityChanged = () => { if (!_rapierF", why: "the editor's format toolbar"},
	{key: "_rapierFormatToolbarFadeSurface?.addEventListener('pointermove', event => { cons", why: "the editor's format toolbar fading"},
	{key: "_rapierFormatToolbarFadeSurface?.addEventListener('pointerdown', event => { if (", why: "the editor's format toolbar fading"},
].map(Object.freeze));
