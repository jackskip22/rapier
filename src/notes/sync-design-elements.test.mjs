// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('every-sync-control-on-the-website-and-android-uses-rapiers-own-d', () => {
	const syncUi = readFileSync(resolve(repo, 'notes/sync-ui.js'), 'utf8');
	assert.doesNotMatch(syncUi, /type\s*=\s*['"](?:checkbox|radio)['"]|<select\b/i, 'website Sync UI creates zero browser checkboxes, radios, or selects');
	assert.match(syncUi, /export-choice|theme-switcher|settings-action-btn/, 'website Sync UI uses Rapier choice boxes and joined switchers');

	const uiHtml = readFileSync(resolve(repo, 'editor/ui.html'), 'utf8');
	const notesSecStart = uiHtml.indexOf('id="settings-notes-section"');
	assert.ok(notesSecStart > 0);
	const notesSec = uiHtml.slice(notesSecStart, notesSecStart + 2500);
	assert.doesNotMatch(notesSec, /type="(?:checkbox|radio)"|<select\b/i, 'Settings Sync section uses zero browser checkboxes, radios, or selects');

	const ktDir = resolve(repo, 'android-sync/src/main/java/app/rapier/sync');
	for (const file of readdirSync(ktDir).filter(f => f.endsWith('.kt'))) {
		const kt = readFileSync(join(ktDir, file), 'utf8');
		assert.doesNotMatch(kt, /\b(?:CheckBox|RadioButton|Spinner|SwitchCompat|ToggleButton)\b/, file + ' uses CompanionLook design elements, never default Android checkboxes/switches/spinners');
	}
	const look = readFileSync(join(ktDir, 'CompanionLook.kt'), 'utf8');
	assert.match(look, /elevation\s*=\s*0f/, 'CompanionLook keeps flat 0-elevation square choice boxes');
});
