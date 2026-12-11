// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

test('R2 storage guard limit switch is on by default and requires notice + confirmation before turning off on web, Android, and Worker', () => {
	const worker = readFileSync(new URL('../workspace/sync-sqlite-worker.mjs', import.meta.url), 'utf8');
	assert.match(worker, /guard_on INTEGER NOT NULL DEFAULT 1/);
	assert.match(worker, /r2GuardOn:\s*guard\.guard_on === 1/);
	assert.match(worker, /r2_free_limit_reached/);
	const webUi = readFileSync(new URL('./sync-ui.js', import.meta.url), 'utf8');
	assert.match(webUi, /choice\('r2 limit on',\s*'keeps r2 inside its free tier'/);
	assert.match(webUi, /r2LimitConfirm\s*=\s*true/);
	assert.match(webUi, /Without the limit R2 can pass its free tier and Cloudflare can charge your card\./);
	assert.match(webUi, /choice\('turn limit off'/);
	assert.match(webUi, /choice\('keep limit on'/);
	const androidUi = readFileSync(new URL('../android-sync/src/main/java/app/rapier/sync/PlainSetupScreen.kt', import.meta.url), 'utf8');
	assert.match(androidUi, /choice\("R2 limit on"/);
	assert.match(androidUi, /r2LimitConfirm\s*=\s*true/);
	assert.match(androidUi, /Without the limit R2 can pass its free tier and Cloudflare can charge your card\./);
	assert.match(androidUi, /choice\("Turn limit off"/);
});
