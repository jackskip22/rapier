// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => readFileSync(resolve(repoRoot, rel), 'utf8');

test('SIGN IN WITH CLOUDFLARE stays words only with no Cloudflare logo across Settings, Notes, Sync sheet, Signature, and Android', () => {
	const uiHtml = read('editor/ui.html');
	const cfBtn = /<button[^>]*id="notes-sync-btn"[^>]*>([\s\S]*?)<\/button>/.exec(uiHtml);
	assert.ok(cfBtn, 'found #notes-sync-btn');
	assert.equal(cfBtn[1].trim(), 'SIGN IN WITH CLOUDFLARE');
	assert.equal(/<svg|<img/i.test(cfBtn[1]), false, 'SIGN IN WITH CLOUDFLARE button carries no SVG or image logo');

	const appleBtn = /<button[^>]*id="notes-sync-apple-btn"[^>]*>([\s\S]*?)<\/button>/.exec(uiHtml);
	const msBtn = /<button[^>]*id="notes-sync-microsoft-btn"[^>]*>([\s\S]*?)<\/button>/.exec(uiHtml);
	assert.ok(appleBtn && /<svg/i.test(appleBtn[1]));
	assert.ok(msBtn && /<svg/i.test(msBtn[1]));

	for (const rel of ['notes/notes.js', 'notes/sync-ui.js', 'signature/view.js', 'editor/styles/rapier-source.css']) {
		const src = read(rel);
		assert.equal(/rapier-cloudflare__logo|cloudflareLogo|cloudflare-logo/i.test(src), false, `${rel} must not inject a Cloudflare logo`);
	}

	const screenKt = read('android-sync/src/main/java/app/rapier/sync/PlainSetupScreen.kt');
	assert.equal(/ic_cloudflare|cloudflareLogo|cloudflare_logo/i.test(screenKt), false, 'Android PlainSetupScreen carries no Cloudflare logo');
});
