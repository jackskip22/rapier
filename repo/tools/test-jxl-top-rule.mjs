// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('jpeg-xl-mode-changes-only-above-its-tabs-still-animated-and-the', async () => {
	const Convert = await import('../jxl/convert.mjs');
	const jxlJs = readFileSync(resolve(repo, 'jxl/view.js'), 'utf8');
	const jxlCss = readFileSync(resolve(repo, 'editor/styles/rapier-tool-view.css'), 'utf8');

	assert.ok(!Convert.LOCAL_NOTE.join(' ').toLowerCase().includes('press x'), 'converter note no longer tells people to press X');
	assert.ok(!jxlJs.includes('rapier-jxl-view__close'), 'X close button is gone from JPEG XL mode top');
	assert.ok(jxlJs.includes('_rapierCreateModeSelector'), 'JPEG XL mode top embeds the shared mode selector, behind the kebab');
	assert.ok(jxlJs.includes("getElementById('btn-overflow')"), 'the kebab is the editor\'s own glyph');
	assert.ok(!jxlJs.includes('rapier-jxl-view__theme') && !jxlJs.includes("getElementById('switch-theme')"), 'no theme switch: the page is dark (the owner, 17 Dec)');
	assert.ok(jxlJs.includes("'still'") && jxlJs.includes('animated'), 'still and animated converter tabs stay intact below');
	assert.ok(jxlCss.includes('.rapier-jxl-view__strip') && jxlCss.includes('.rapier-jxl-view{color-scheme:dark}'), 'JPEG XL strip layout rule exists and the view is dark');
});
