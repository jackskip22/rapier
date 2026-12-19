// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const TOOLS = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(TOOLS, '..');
const read = rel => readFileSync(join(REPO, rel), 'utf8');

test('native modal <dialog> elements carry accessible names directly and omit duplicate inner role="dialog"', () => {
	const ui = read('editor/ui.html');
	assert.match(ui, /<dialog[^>]*id="settings-overlay"[^>]*role="dialog"[^>]*aria-labelledby="settings-panel-title"/);
	assert.doesNotMatch(ui, /id="settings-panel"[^>]*role="dialog"/);
	assert.match(ui, /<dialog[^>]*id="pro-sheet-overlay"[^>]*role="dialog"[^>]*aria-labelledby="pro-sheet-title"/);
	assert.doesNotMatch(ui, /class="pro-sheet"[^>]*role="dialog"/);
	assert.match(ui, /<dialog[^>]*id="icon-colour-overlay"[^>]*role="dialog"[^>]*aria-label="App icon color"/);
	assert.match(ui, /<dialog[^>]*id="info-overlay"[^>]*role="dialog"[^>]*aria-label="Information"/);
	assert.doesNotMatch(ui, /class="info-action-sheet"[^>]*role="dialog"/);

	const sheets = read('editor/sheets.js') + read('editor/field-dialog.js');
	assert.match(sheets, /overlay\.id = 'rapier-field-dialog';[\s\S]{0,220}overlay\.setAttribute\?\.\('role', 'dialog'\)/);
	assert.match(sheets, /overlay\.id = 'rapier-link-dialog';[\s\S]{0,220}overlay\.setAttribute\?\.\('aria-labelledby', titleId\)/);
	assert.doesNotMatch(sheets, /<div class="link-dialog" role="dialog"/);

	const composer = read('editor/composer.js');
	assert.match(composer, /overlay\.id = 'rapier-composer';[\s\S]{0,160}overlay\.setAttribute\('aria-label', title\)/);
	assert.doesNotMatch(composer, /panel\.setAttribute\('role', 'dialog'\)/);

	const fonts = read('editor/fonts.js');
	assert.match(fonts, /overlay\.setAttribute\('role', 'dialog'\);\s*overlay\.setAttribute\('aria-labelledby', 'rapier-font-title'\)/);
	assert.doesNotMatch(fonts, /panel\.setAttribute\('role', 'dialog'\)/);

	const nav = read('editor/navigator.js');
	assert.match(nav, /overlay\.id = 'rapier-command-palette';[\s\S]{0,200}overlay\.setAttribute\('aria-labelledby', 'command-palette-title'\)/);
	assert.doesNotMatch(nav, /<section class="command-palette" role="dialog"/);
	assert.match(nav, /overlay\.setAttribute\('aria-labelledby', 'rapier-check-dialog-title'\)/);
	assert.match(nav, /overlay\.setAttribute\('aria-labelledby', 'rapier-check-heading-title'\)/);

	const will = read('editor/will-popover.js');
	assert.match(will, /overlay\.id = 'rapier-will-dialog';[\s\S]{0,200}overlay\.setAttribute\('aria-labelledby', 'rapier-will-title'\)/);
	assert.doesNotMatch(will, /will-controls" role="dialog"/);

	const notes = read('notes/notes.js');
	assert.match(notes, /overlay\.id = 'rapier-notes-settings-overlay';[\s\S]{0,180}overlay\.setAttribute\('aria-label', 'notes settings'\)/);
	assert.match(notes, /overlay\.id = 'rapier-notes-bin-overlay';[\s\S]{0,180}overlay\.setAttribute\('aria-label', 'recycle bin'\)/);

	const recorder = read('notes/recorder.js');
	assert.match(recorder, /rapier-recording-live'\);\s*d\.setAttribute\('role', 'dialog'\);\s*d\.setAttribute\('aria-label', 'Voice recording'\)/);

	const draw = read('draw/draw.js');
	assert.match(draw, /overlay\.setAttribute\('aria-label', 'Done painting'\)/);
	assert.match(draw, /overlay\.setAttribute\('aria-label', 'Watercolor Pro'\)/);

	const jxlView = read('jxl/view.js');
	assert.match(jxlView, /titleId = 'rapier-jxl-row-details-title';[\s\S]{0,160}overlay\.setAttribute\('aria-labelledby', titleId\)/);

	const largePhoto = read('jxl/large-photo.js');
	assert.match(largePhoto, /overlay\.setAttribute\('role', 'dialog'\);\s*overlay\.setAttribute\('aria-labelledby', titleId\)/);
});

test('Settings and interchange sheets wire Escape dismissal and preserve restored opener focus', () => {
	const engine = read('editor/engine.js');
	assert.match(engine, /openDialog\(refs\.settingsOverlay,\s*\{\s*panel:\s*'#settings-panel',\s*onEscape:/);
	assert.match(engine, /if \(active && active !== document\.body && active\.isConnected && !_rapierUi\.refs\.settingsOverlay\?\.contains\(active\)\) return;/);

	const uiOpen = read('editor/ui-open.js');
	assert.match(uiOpen, /openDialog\(overlay,\s*\{panel:\s*'\.info-action-sheet',\s*noautofocus:\s*true,\s*onEscape:\s*\(\)\s*=>\s*closeDialog\(overlay\)\}\)/);
	assert.match(uiOpen, /openDialog\(overlay,\s*\{\s*panel:\s*'\.settings-panel',\s*onEscape:\s*onEscape \|\| \(\(\)\s*=>\s*closeDialog\(overlay\)\)\s*\}\)/);
});

test('Sync sheet retains keyboard focus across step repaints and announces sync completion', () => {
	const syncUi = read('notes/sync-ui.js');
	assert.match(syncUi, /const hadFocus = !document\.activeElement \|\| document\.activeElement === document\.body \|\| overlay\?\.contains\?\.\(document\.activeElement\);/);
	assert.match(syncUi, /overlay\.querySelector\?\.\('\.notes-sync-close'\);\s*next\?\.focus\?\.\(\{preventScroll:\s*true\}\);/);
	assert.match(syncUi, /srAnnounce\('Notes synced'\)/);
});

test('Signing mode supports keyboard pad signing, modal focus trap, Escape close, live announcements, and reduced motion', () => {
	const sig = read('signature/view.js');
	assert.match(sig, /padSheet\.setAttribute\('role', 'dialog'\)/);
	assert.match(sig, /padSheet\.setAttribute\('aria-modal', 'true'\)/);
	assert.match(sig, /tabindex:\s*'0',\s*role:\s*'application'/);
	assert.match(sig, /view\.head\.inert = true;\s*view\.stage\.inert = true;\s*view\.doneWrap\.inert = true;/);
	assert.match(sig, /event\.key === 'Tab' && state\.pad/);
	assert.match(sig, /event\.key === 'Escape' && state\.pad\)\s*\{\s*event\.preventDefault\(\);\s*closePad\(\);[\s\S]*?event\.key === 'Escape' && state\.activeTextId\)\s*\{[\s\S]*?setActiveTextBox\(''\);[\s\S]*?event\.key === 'Escape' && state\.mode === 'empty'\)\s*\{\s*event\.preventDefault\(\);\s*closeView\(\);/);
	assert.match(sig, /event\.key === 'ArrowLeft' \|\| event\.key === 'ArrowRight' \|\| event\.key === 'ArrowUp' \|\| event\.key === 'ArrowDown'/);
	assert.match(sig, /announce\('Signature placed'\)/);
	assert.match(sig, /announce\('Document signed'\)/);
	assert.match(sig, /prefers-reduced-motion: reduce/);

	const sigCss = read('editor/styles/rapier-signature.css');
	assert.match(sigCss, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.rapier-signature-sheet\s*\{\s*animation:\s*none;/);
});

test('JPEG XL modes announce conversions, set XR scene roles and roving tabIndex, fence Crop focus, and honor reduced motion', () => {
	const maker = read('jxl/maker.js');
	assert.match(maker, /'Converted ' \+ \(self\.afterNote\.textContent \|\| 'animated JPEG XL'\)/);

	const scene = read('jxl/scene.js');
	assert.match(scene, /canvas\.setAttribute\('role', 'img'\)/);
	assert.match(scene, /button\.tabIndex = at \? -1 : 0/);
	assert.match(scene, /each\.tabIndex = on \? 0 : -1/);
	assert.match(scene, /button\.setAttribute\('aria-label', label \+ ' ' \+ name\)/);
	assert.match(scene, /prefers-reduced-motion: reduce/);

	const crop = read('jxl/crop.js');
	assert.match(crop, /const stops = \[ruler, cancelBtn, applyBtn\]/);
	assert.match(crop, /for \(const child of fenced\) child\.inert = false;/);

	assert.match(read('editor/styles/rapier-jxl.css'), /prefers-reduced-motion: reduce/);
	assert.match(read('editor/styles/rapier-jxl-maker.css'), /prefers-reduced-motion: reduce/);
});

test('interior focus indicators and WCAG text contrast rules obey check-focus-rings law', () => {
	assert.doesNotMatch(read('editor/styles/rapier-signature.css'), /:focus(?:-visible|-within)?\s*\{[^}]*(?:outline|box-shadow)\s*:\s*(?!\s)(?!none\b)(?!0\s*[;}!])/);
	assert.match(read('editor/styles/rapier-jxl-maker.css'), /\.rapier-jxl-tabs__tab\{[^}]*opacity:\.35;/);
	assert.match(read('editor/styles/rapier-jxl-maker.css'), /\.rapier-jxl-maker__cell\[data-active\]:focus-visible/);
	assert.match(read('editor/styles/rapier-app.css'), /\.rapier-draw-seek:has\(input:focus-visible\) \.rapier-draw-seek-head\{stroke-width:3\}/);
	assert.match(read('editor/styles/rapier-app.css'), /select\.link-dialog__input:focus-visible/);
	assert.match(read('editor/styles/rapier-app.css'), /\.link-dialog__toggle:has\(input:focus-visible\) span/);
	assert.match(read('editor/styles/rapier-editor.css'), /\.ink-seek:has\(input:focus-visible\) \.ink-seek__head \{ stroke-width: 3; \}/);

	const out = execFileSync(process.execPath, [join(TOOLS, 'check-focus-rings.mjs')], {encoding: 'utf8'});
	assert.match(out, /focus rings: none/);
});
