// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

test('every Sync control on the website and Android uses Rapier flat design language with no native checkboxes, radios, selects, or Material switches', () => {
	const syncUi = readFileSync(new URL('./sync-ui.js', import.meta.url), 'utf8');
	assert.match(syncUi, /theme-switcher theme-switcher--joined theme-switcher--onoff/);
	assert.doesNotMatch(syncUi, /createElement\(['"]select['"]\)/i);
	assert.doesNotMatch(syncUi, /type\s*=\s*['"](?:checkbox|radio)['"]/i);

	const companionLook = readFileSync(new URL('../android-sync/src/main/java/app/rapier/sync/CompanionLook.kt', import.meta.url), 'utf8');
	const plainSetup = readFileSync(new URL('../android-sync/src/main/java/app/rapier/sync/PlainSetupScreen.kt', import.meta.url), 'utf8');
	const syncActivity = readFileSync(new URL('../android-sync/src/main/java/app/rapier/sync/SyncActivity.kt', import.meta.url), 'utf8');
	const providerView = readFileSync(new URL('../android-sync/src/main/java/app/rapier/sync/ProviderSetupView.kt', import.meta.url), 'utf8');
	assert.match(companionLook, /fun <T : TextView> choice\(/); assert.match(companionLook, /elevation = 0f/);
	for (const [name, kt] of [['CompanionLook.kt', companionLook], ['PlainSetupScreen.kt', plainSetup], ['SyncActivity.kt', syncActivity], ['ProviderSetupView.kt', providerView]]) {
		assert.doesNotMatch(kt, /\b(?:CheckBox|RadioButton|RadioGroup|SwitchCompat|Spinner|ToggleButton)\b/, name);
		assert.doesNotMatch(kt, /android\.widget\.Switch\b/, name);
	}
});
