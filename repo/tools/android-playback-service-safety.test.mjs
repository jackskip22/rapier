// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const servicePath = resolve(fileURLToPath(new URL('..', import.meta.url)), 'android/app/src/main/java/app/rapier/RapierPlaybackService.kt');

test('RapierPlaybackService.pause() calls stopForeground(STOP_FOREGROUND_DETACH) before publish() and keeps shown=true', () => {
	const kt = readFileSync(servicePath, 'utf8');
	const pauseStart = kt.indexOf('private fun pause(');
	const failStart = kt.indexOf('private fun fail(', pauseStart);
	assert(pauseStart >= 0 && failStart > pauseStart);
	const pauseBody = kt.slice(pauseStart, failStart);

	const detachIdx = pauseBody.indexOf('stopForeground(STOP_FOREGROUND_DETACH)');
	const publishIdx = pauseBody.indexOf('publish()');
	assert(detachIdx >= 0 && publishIdx >= 0 && detachIdx < publishIdx);
	assert.doesNotMatch(pauseBody, /shown\s*=\s*false/);
});

test('RapierPlaybackService preserves prior speed when PlaybackParams throws and guards MediaSession callbacks', () => {
	const kt = readFileSync(servicePath, 'utf8');
	const applyStart = kt.indexOf('private fun applySpeed(');
	const seekStart = kt.indexOf('private fun seek(', applyStart);
	assert(applyStart >= 0 && seekStart > applyStart);
	const applyBody = kt.slice(applyStart, seekStart);
	assert(applyBody.indexOf('playbackParams =') >= 0 && applyBody.indexOf('speed =') > applyBody.indexOf('playbackParams ='));

	const sessionStart = kt.indexOf('setCallback(object : MediaSession.Callback()');
	const sessionEnd = kt.indexOf('}, handler)', sessionStart);
	assert.match(kt.slice(sessionStart, sessionEnd), /onSetPlaybackSpeed[\s\S]*?runCatching/);
});
