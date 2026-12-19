// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const docsPath = resolve(fileURLToPath(new URL('..', import.meta.url)), 'android/app/src/main/java/app/rapier/RapierDocuments.kt');

test('RapierDocuments.shareStagedFile uses Os.link zero-copy hardlink with synced copy fallback', () => {
	const kt = readFileSync(docsPath, 'utf8');
	const start = kt.indexOf('private fun shareStagedFile(');
	const end = kt.indexOf('private fun launchShareChooser(', start);
	assert(start >= 0 && end > start);
	const body = kt.slice(start, end);
	assert.match(body, /Os\.link\(\s*payload\.stagedFile\.path\s*,\s*file\.path\s*\)/);
	assert.match(body, /output\.fd\.sync\(\)/);
});

test('RapierDocuments.queueUriIntake skips Notes PDF-to-Markdown extraction inside Watercolor', () => {
	const kt = readFileSync(docsPath, 'utf8');
	const start = kt.indexOf('private fun preparePdfIntake(');
	const intakeSlice = kt.slice(start - 2600, start);
	assert.match(intakeSlice, /!activity\.isWatercolorApp\s*&&\s*isPdfUri\(/);
});
