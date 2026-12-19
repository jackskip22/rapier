// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => readFileSync(resolve(repoRoot, rel), 'utf8');

function walkFiles(dir, suffix) {
	const out = [];
	for (const entry of readdirSync(dir, {withFileTypes: true})) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) out.push(...walkFiles(full, suffix));
		else if (entry.isFile() && entry.name.endsWith(suffix)) out.push(full);
	}
	return out;
}

test('Website Sync UI uses Rapier joined ON/OFF switches, switchers and choice rows, never browser-default checkboxes, selects or radios', () => {
	const syncUi = read('notes/sync-ui.js').replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
	const uiHtml = read('editor/ui.html');

	assert.match(syncUi, /theme-switcher/);
	assert.match(syncUi, /theme-switcher__btn/);
	assert.match(syncUi, /export-choice/);
	assert.match(syncUi, /'role',\s*'switch'/);
	assert.match(syncUi, /'role',\s*'radiogroup'/);
	assert.match(syncUi, /'role',\s*'radio'/);

	assert.doesNotMatch(syncUi, /createElement\(\s*['"]select['"]\s*\)/i);
	assert.doesNotMatch(syncUi, /type\s*=\s*['"](?:checkbox|radio)['"]/i);

	const notesStart = uiHtml.indexOf('id="settings-notes-section"');
	const notesEnd = uiHtml.indexOf('</div>', notesStart);
	assert.ok(notesStart > 0 && notesEnd > notesStart);
	const syncHtml = uiHtml.slice(notesStart, notesEnd);
	assert.doesNotMatch(syncHtml, /<select\b|type=["'](?:checkbox|radio)["']/i);
});

test('Android Sync app uses CompanionLook Rapier controls and never native CheckBox, RadioButton, RadioGroup, Spinner, Switch or ToggleButton', () => {
	const ktFiles = walkFiles(resolve(repoRoot, 'android-sync/src/main/java'), '.kt');
	assert.ok(ktFiles.length >= 15);
	const companionLook = read('android-sync/src/main/java/app/rapier/sync/CompanionLook.kt');
	assert.match(companionLook, /fun\s+(?:<[^>]+>\s+)?choice\(/);
	assert.match(companionLook, /fun\s+(?:<[^>]+>\s+)?field\(/);

	const bannedWidgets = /\b(?:android\.widget\.)?(?:CheckBox|RadioButton|RadioGroup|Spinner|Switch|SwitchCompat|ToggleButton)\b/;
	for (const file of ktFiles) {
		const code = readFileSync(file, 'utf8').replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
		assert.doesNotMatch(code, bannedWidgets, file);
	}
	const resDir = resolve(repoRoot, 'android-sync/src/main/res');
	for (const xmlFile of walkFiles(resDir, '.xml')) {
		const xml = readFileSync(xmlFile, 'utf8');
		assert.doesNotMatch(xml, /<(?:CheckBox|RadioButton|RadioGroup|Spinner|Switch|ToggleButton)\b/);
	}
});
