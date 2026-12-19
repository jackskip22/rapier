// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const drawSrc = readFileSync(new URL('./draw.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../editor/styles/rapier-draw.css', import.meta.url), 'utf8');

function extractFunction(source, name) {
	const start = source.indexOf('function ' + name + '(');
	assert.notEqual(start, -1, 'missing function ' + name);
	let depth = 0;
	for (let i = start; i < source.length; i++) {
		if (source[i] === '{') depth++;
		else if (source[i] === '}') {
			depth--;
			if (depth === 0) return source.slice(start, i + 1);
		}
	}
	throw new Error('unclosed ' + name);
}

test('_rapierWatercolorProOffer presents title, short bulleted feature list without semicolons, Close button, and untouched Store actions', () => {
	const fn = extractFunction(drawSrc, '_rapierWatercolorProOffer');
	assert.match(fn, /setAttribute\('aria-label',\s*'Watercolor Pro'\)/);
	assert.match(fn, /class="link-dialog rapier-draw-save rapier-wc-pro-offer"/);
	assert.match(fn, /class="rapier-wc-pro-title">Watercolor Pro</);
	assert.match(fn, /data-act="wc-close"/);
	assert.match(fn, /<p class="rapier-wc-pro-copy">The lifetime Pro purchase is paid once and helps to support development of the app\. It adds:<\/p>/);
	assert.match(fn, /<ul class="rapier-wc-pro-copy rapier-wc-pro-list">/);
	const bullets = [...fn.matchAll(/<li>([^<]+)<\/li>/g)].map(m => m[1]);
	assert.deepEqual(bullets, [
		'All colors',
		'All brushes',
		'All tools',
		'Every save format',
		'Saved palettes',
		'Time-lapse video',
	]);
	for (const item of bullets) {
		assert.equal(item.includes(';'), false, 'no semicolons in Pro offer bullets');
		assert.doesNotMatch(item, /\b(?:colour|colours|grey)\b/i, 'American spelling in Pro offer bullets');
		const wordCount = item.trim().split(/\s+/).length;
		assert.ok(wordCount >= 2 && wordCount <= 3, `expected 2-3 words per bullet, got "${item}"`);
	}
	assert.match(drawSrc, /const RAPIER_WATERCOLOR_PRO_CHOICES = '<button type="button" class="settings-action-btn" data-act="wc-buy">Get Watercolor Pro<\/button>'/);
	assert.match(drawSrc, /<button type="button" class="settings-action-btn" data-act="wc-restore">Restore purchase<\/button>/);
	assert.match(fn, /button\[data-act="wc-close"\]/);
	assert.match(css, /\.rapier-wc-pro-head\{/);
	assert.match(css, /\.rapier-wc-pro-list\{/);
	assert.match(css, /\.rapier-draw-save\s+\[data-act="wc-buy"\]/);
});
