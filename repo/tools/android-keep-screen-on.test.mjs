// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const rapierJavaDir = resolve(fileURLToPath(new URL('..', import.meta.url)), 'android/app/src/main/java/app/rapier');

test('Rapier Android MainActivity holds FLAG_KEEP_SCREEN_ON on UI thread during voiceCapturing and preserves VoiceStartPolicy', () => {
	const mainKt = readFileSync(join(rapierJavaDir, 'MainActivity.kt'), 'utf8');
	const vcStart = mainKt.indexOf('internal fun voiceCapturing(');
	assert(vcStart >= 0, 'Rapier MainActivity.kt must define voiceCapturing');
	const vcBody = mainKt.slice(vcStart, mainKt.indexOf('private fun releaseWebViewHold', vcStart));

	assert.match(vcBody, /window\.addFlags\(\s*(?:android\.view\.)?WindowManager\.LayoutParams\.FLAG_KEEP_SCREEN_ON\s*\)/);
	assert.match(vcBody, /window\.clearFlags\(\s*(?:android\.view\.)?WindowManager\.LayoutParams\.FLAG_KEEP_SCREEN_ON\s*\)/);
	assert.match(vcBody, /Looper\.getMainLooper\(\)|runOnUiThread/);

	const ktFiles = readdirSync(rapierJavaDir).filter(f => f.endsWith('.kt'));
	const starts = [];
	for (const name of ktFiles) {
		if (name === 'VoiceCaptureService.kt') continue;
		const lines = readFileSync(join(rapierJavaDir, name), 'utf8').split('\n');
		lines.forEach((line, idx) => {
			if (line.includes('VoiceCaptureService.start(') || line.includes('VoiceCaptureService::class')) {
				starts.push(`${name}:${idx + 1}`);
			}
		});
	}
	assert.equal(starts.length, 1, `VoiceStartPolicy requires single start site, found: ${starts.join(', ')}`);
	assert(starts[0].startsWith('RapierBridge.kt:'));
});
