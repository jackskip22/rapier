// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {SITE_PAGES} from '../door-worker.js';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('the-paint-heading-fix-paint-search-return-dc6e97f77994-paint-onl', () => {
	assert.equal(SITE_PAGES['/paint']?.h1, 'Paint online for free', '/paint door carries Paint online for free heading');
	const drawJs = readFileSync(resolve(repo, 'draw/draw.js'), 'utf8');
	assert.match(drawJs, /Paint online for free/, 'Draw surface renders Paint online for free heading on empty /paint paper');
	assert.ok(drawJs.includes('rapier-draw-hint-title') && drawJs.includes('_rapierDrawCanvasBlank'), 'Draw shows the /paint heading on empty canvas and hides it once marked');

	const sigCss = readFileSync(resolve(repo, 'editor/styles/rapier-signature.css'), 'utf8');
	assert.match(sigCss, /@media \(max-width: 440px\)[\s\S]*?\.rapier-signature-topbar/, 'Phone-first signing layout fits 390px phone screens');
});
