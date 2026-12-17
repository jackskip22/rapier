// SPDX-License-Identifier: AGPL-3.0-only
import {PARTS} from './parts.mjs';

export const WATERCOLOR_ROOT_PARTS = Object.freeze(['drawing']);
export const EDITOR_ONLY_SCRIPTS = Object.freeze(['draw/flowchart-editor.js', 'draw/flowchart-touch.js', 'editor/sheets-plugins.js', 'editor/sheets-document.js', 'draw/draw-document.js']);
export function stripNotes(text) {
	return String(text).replace(/\/\*@notes\*\/[\s\S]*?(?:\/\*@else:([\s\S]*?)\*\/)?\/\*@end\*\//g, (_, other) => other || '');
}
export const STRICT_REFUSED = Object.freeze(/_rapierNotes|RAPIER_NOTES|rapier-notes|rapier:notes|(?:state|opts)\.notes|\bnotes\.(?:closed|fresh|ready|label)|notes: null/);
export const STRICT_CODEC = 'draw/watercolor-codec.js', STRICT_SHELL = 'draw/watercolor-shell.js', STRICT_PORT = 'draw/watercolor-port.js', STRICT_START = 'draw/watercolor-start.js';
export const WATERCOLOR_APP_SCRIPTS = Object.freeze(['draw/watercolor-app.js', 'editor/feedback.js']);
export function strictScriptsList({app = false} = {}) {
	return app ? [STRICT_CODEC, STRICT_SHELL, STRICT_PORT, ...WATERCOLOR_APP_SCRIPTS, STRICT_START] : [STRICT_CODEC, STRICT_SHELL, STRICT_PORT, STRICT_START];
}
export function rootScripts({strict = false, app = !strict} = {}) {
	const ids = new Set(), add = id => { if (ids.has(id)) return; if (id === 'sheets') return; ids.add(id); for (const need of PARTS.find(part => part.id === id).needs || []) add(need); };
	WATERCOLOR_ROOT_PARTS.forEach(add);
	const scripts = PARTS.filter(part => ids.has(part.id)).flatMap(part => part.scripts).filter(script => !EDITOR_ONLY_SCRIPTS.includes(script));
	return {parts: [...ids], scripts: [...scripts, ...strictScriptsList({app})]};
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

export const ENFORCED = Object.freeze(['sync', 'compare', 'commandPalette', 'notes', 'welcome', 'agent', 'markdownEditing']);

export const HUBS_CEILING = 0;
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
export function carriedParts() { return [...new Set([...rootScripts({strict: true}).parts, ...Object.keys(WATERCOLOR_FEATURE_PARTS)])]; }

export const STRICT_MARKUP = Object.freeze({
	copied: Object.freeze(['id="btn-undo"', 'id="btn-redo"']),
	shown: Object.freeze(['id="letters-plugin-overlay"']),
});
export const WATERCOLOR_APP_MARKUP = Object.freeze({
	copied: Object.freeze(['id="btn-undo"', 'id="btn-redo"', 'id="btn-overflow"']),
	shown: Object.freeze(['id="letters-plugin-overlay"', 'id="privacy-overlay"', 'id="licenses-overlay"', 'id="confirm-overlay"']),
});
export const STRICT_ABSENT_IDS = Object.freeze(['editor-blocks', 'btn-overflow', 'toast-root', 'settings-panel', 'switch-theme', 'settings-about-section']);
export const WATERCOLOR_APP_ABSENT_IDS = Object.freeze(['editor-blocks', 'toast-root', 'feedback-overlay', 'feedback-close', 'feedback-message', 'feedback-submit', 'feedback-explain', 'feedback-status', 'feedback-android-support', 'feedback-android-reinstall']);

function takeElement(markup, attribute) {
	const open = new RegExp('<([a-z][a-z0-9-]*)\\b[^>]*\\b' + attribute.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[^>]*>').exec(markup);
	if (!open) throw new Error('The interface has no element with ' + attribute + ' for the strict Watercolor page');
	const tag = open[1], tags = new RegExp('<(/?)' + tag + '\\b[^>]*>', 'g');
	tags.lastIndex = open.index + open[0].length;
	for (let depth = 1, match; (match = tags.exec(markup));) if ((depth += match[1] ? -1 : 1) === 0) return markup.slice(open.index, match.index + match[0].length);
	throw new Error('The element with ' + attribute + ' does not close');
}

export function strictMarkup(markup, options = STRICT_MARKUP) {
	if (options?.app === true) {
		const copied = WATERCOLOR_APP_MARKUP.copied.map(attr => takeElement(markup, attr)).join('\n');
		const shown = WATERCOLOR_APP_MARKUP.shown.map(attr => takeElement(markup, attr));
		const closeSymbol = takeElement(markup, 'id="i-close"');
		const iconSprite = '<svg width="0" height="0" aria-hidden="true" focusable="false" style="position:absolute">' + closeSymbol + '</svg>';
		const header = takeElement(markup, 'class="settings-panel__header"');
		const themeSwitch = takeElement(markup, 'id="switch-theme"');
		const feedbackBtn = takeElement(markup, 'id="feedback-report-open"');
		const aboutSection = takeElement(markup, 'id="settings-about-section"')
			.replace(/<div class="settings-action-row"[^>]*>\s*<button[^>]*data-action="welcome"[\s\S]*?<\/button>\s*<\/div>/g, '');
		const settings = '<dialog class="settings-overlay" id="settings-overlay" inert aria-hidden="true" role="dialog" aria-labelledby="settings-panel-title">\n' +
			'<div class="settings-panel" id="settings-panel" aria-labelledby="settings-panel-title" tabindex="-1">\n' +
			header + '\n<div class="settings-panel__body">\n' +
			themeSwitch + '\n' +
			'<div class="settings-section__title">feedback</div>\n<div class="settings-action-row">' + feedbackBtn + '</div>\n' +
			aboutSection + '\n</div>\n</div>\n</dialog>';
		return [iconSprite, '<div hidden data-rapier-strict-copies>' + copied + '</div>', settings, ...shown].join('\n');
	}
	const {copied, shown} = options;
	return ['<div hidden data-rapier-strict-copies>' + copied.map(attr => takeElement(markup, attr)).join('\n') + '</div>', ...shown.map(attr => takeElement(markup, attr))].join('\n');
}

export const effectKey = text => text.replace(/\s+/g, ' ').slice(0, 80);
export const WATERCOLOR_DROPPED_EFFECTS = Object.freeze([]);
