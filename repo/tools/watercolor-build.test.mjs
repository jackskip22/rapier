// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {linkWatercolor, checkWatercolorManifest} from './watercolor-build.mjs';
import {carriedParts, effectKey, rootScripts, strictMarkup, STRICT_MARKUP, strictScriptsList} from './watercolor-profile.mjs';

const core = [
	'function paintHelper() { return 1; }',
	'function editorOnly() { return 2; }',
	'function startWatercolor() { return paintHelper(); }',
	'function readByPlatform() { return 3; }',
	'queueMicrotask(startWatercolor);',
	"document.addEventListener('keydown', editorOnly);",
	'/* editor/notes-core.js */',
	'function notesThing() { return 4; }',
].join('\n');

test('every Watercolor profile carries the same four parts (no Sheets) and separates iOS from Windows/Android scripts', () => {
	assert.deepEqual([...carriedParts()].sort(), ['archive', 'drawing', 'jxlcomplete', 'partshared']);
	for (const id of rootScripts().parts) assert.ok(carriedParts().includes(id), 'the page carries ' + id + ', which Drawing needs');
	assert.equal(effectKey('document.addEventListener(\n\t\'keydown\',   f);'), "document.addEventListener( 'keydown', f);");
	assert.deepEqual(strictScriptsList({app: false}), ['draw/watercolor-codec.js', 'draw/watercolor-shell.js', 'draw/watercolor-port.js', 'draw/watercolor-start.js']);
	assert.deepEqual(strictScriptsList({app: true}), ['draw/watercolor-codec.js', 'draw/watercolor-shell.js', 'draw/watercolor-port.js', 'draw/watercolor-app.js', 'editor/feedback.js', 'draw/watercolor-start.js']);
});

test('the manifest check refuses an enforced editor family the page carries', () => {
	const manifest = {families: {notes: {enforced: true, units: 1, names: ['notesThing']}, sync: {enforced: false, units: 3, names: ['syncA']}}};
	assert.throws(() => checkWatercolorManifest(manifest), /carries editor units: notes \(notesThing\)/);
	manifest.families.notes.units = 0;
	assert.equal(checkWatercolorManifest(manifest), manifest);
});

test('the link keeps only what Watercolor roots reach: no start-up statement, no Sheets part, strict scripts last', () => {
	const parts = [['drawing', 'function drawThing() { return paintHelper(); }'], ['sheets', 'function sheetThing() { return editorOnly(); }'], ['notes', 'function notesPart() { return notesThing(); }']];
	const strictScripts = [['draw/watercolor-codec.js', 'globalThis.RapierEmbeddedImages = {};'], ['draw/watercolor-shell.js', 'function showToast() {}'], ['draw/watercolor-port.js', 'globalThis.RapierDocumentPort = {};'],
		['draw/watercolor-start.js', '_rapierPublishBootFacts();']];
	const {text, manifest} = linkWatercolor({source: core, parts, reads: [], strictScripts});
	assert.match(text, /function paintHelper/);
	assert.doesNotMatch(text, /queueMicrotask\(startWatercolor\)/);
	assert.doesNotMatch(text, /function editorOnly/);
	assert.doesNotMatch(text, /sheetThing|notesThing/);
	assert.equal(manifest.files['editor/notes-core.js'].kept, 0);
	assert.ok(text.indexOf('RapierEmbeddedImages') < text.indexOf('function showToast') && text.indexOf('function showToast') < text.indexOf('RapierDocumentPort') && text.indexOf('RapierDocumentPort') < text.indexOf('_rapierPublishBootFacts();'),
		'the codec, shell, port and start come last, in that order');
	assert.deepEqual(manifest.parts.sort(), ['archive', 'drawing', 'jxlcomplete', 'partshared']);
	assert.deepEqual(manifest.strictScripts, ['draw/watercolor-codec.js', 'draw/watercolor-shell.js', 'draw/watercolor-port.js', 'draw/watercolor-start.js']);
});

test('strictMarkup slices only carried elements for iOS and adds trimmed Settings, Privacy, Licenses and Confirm for Windows/Android', () => {
	const ui = '<div id="editor-blocks"><p>doc</p></div>\n' +
		'<svg width="0" height="0"><symbol id="i-close" viewBox="0 0 24 24"><line/></symbol></svg>\n' +
		'<button id="btn-undo"><svg><path/></svg></button><button id="btn-redo"><svg><path/></svg></button><button id="btn-overflow"></button>\n' +
		'<dialog class="o" id="letters-plugin-overlay" inert><div></div></dialog>\n' +
		'<dialog id="settings-overlay"><div class="settings-panel"><div class="settings-panel__header"><div id="settings-panel-title">rapier</div></div><div class="settings-panel__body"><div id="stat-words">0</div><div id="switch-theme"></div><button id="feedback-report-open">report</button><div id="settings-about-section"><div class="settings-action-row"><button data-action="welcome">OPEN USER GUIDE</button></div><button data-action="privacy">PRIVACY</button></div></div></div></dialog>\n' +
		'<dialog id="privacy-overlay"><p>privacy</p></dialog>\n' +
		'<dialog id="licenses-overlay"><p>licenses</p></dialog>\n' +
		'<dialog id="confirm-overlay"><p id="confirm-message"></p></dialog>';
	assert.deepEqual([...STRICT_MARKUP.copied], ['id="btn-undo"', 'id="btn-redo"']);
	const ios = strictMarkup(ui);
	assert.ok(ios.includes('id="btn-undo"'));
	assert.ok(!ios.includes('id="settings-overlay"') && !ios.includes('id="privacy-overlay"') && !ios.includes('id="confirm-overlay"'), 'iOS strict carries no desktop/Android dialogs');
	const app = strictMarkup(ui, {app: true});
	for (const id of ['btn-undo', 'btn-redo', 'btn-overflow', 'i-close', 'settings-overlay', 'settings-panel', 'switch-theme', 'feedback-report-open', 'settings-about-section', 'privacy-overlay', 'licenses-overlay', 'confirm-overlay']) {
		assert.ok(app.includes(`id="${id}"`), 'app markup carries #' + id);
	}
	assert.ok(!app.includes('stat-words') && !app.includes('editor-blocks') && !app.includes('data-action="welcome"'), 'editor-only markup stays out of Watercolor app markup');
	assert.throws(() => strictMarkup(ui, {copied: ['id="missing"'], shown: []}), /missing/);
});
