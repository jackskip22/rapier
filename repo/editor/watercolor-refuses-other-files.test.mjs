// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const engine = readFileSync(new URL('./engine.js', import.meta.url), 'utf8');
const body = (name) => { const at = engine.search(new RegExp('(async )?function ' + name + '\\(')); assert.ok(at > 0, name + ' exists'); return engine.slice(at, engine.indexOf('\n}\n', at)); };

test('Watercolor refuses a handed-over file that is not a painting, in the toast\'s own words', () => {
	const refuses = body('_rapierWatercolorRefusesFile');
	assert.match(refuses, /environment\?\.app !== 'watercolor'/);
	assert.match(refuses, /Number\(payload\?\.nativeIntakeId\) > 0/, 'only a file handed over from outside, never the app\'s own New or its restore');
	assert.match(refuses, /_rapierIsVectorFile\(/, 'its paintings (.svg) still open');
	assert.match(refuses, /_rapierDrawReadSVGRecipe\(typeof payload\.text === 'string' \? payload\.text : await payload\.blob\.text\(\)\)\) return false;/,
		'an SVG passes only when the canvas reads a painting in it: a logo opened in the code editor (train G review, finding 1)');
	assert.match(refuses, /showToast\('Not a painting\.', 'info'\)/);
	assert.match(refuses, /clearIntake/, 'the host lets the file go');
});

test('the refusal comes first, before the external-file door lets the canvas go and before the open begins', () => {
	const gate = "window.RapierPlatform?.environment?.app === 'watercolor' && await _rapierWatercolorRefusesFile(payload)";
	assert.ok(body('rapierOpenPlatformPayload').startsWith('async function rapierOpenPlatformPayload(payload, opts = {}) {\n\tif (' + gate + ') return false;'), 'the open awaits the refusal first');
	const door = engine.slice(engine.indexOf("window.addEventListener('rapier:platform-open'"));
	assert.match(door, /^window\.addEventListener\('rapier:platform-open', async function/, 'the door can await the refusal');
	const refused = door.indexOf('if (' + gate + ') return;'), released = door.indexOf('_rapierReleaseEmptyPaintOverExternalFile()');
	assert.ok(refused > 0 && released > refused, 'refused before the empty canvas is released');
});

test('Watercolor for Android offers to open its paintings only', () => {
	const manifest = readFileSync(new URL('../android/app/src/watercolor/AndroidManifest.xml', import.meta.url), 'utf8');
	const filters = [...manifest.matchAll(/<intent-filter[^>]*>([\s\S]*?)<\/intent-filter>/g)].map(match => match[1]).filter(body => /android\.intent\.action\.VIEW/.test(body));
	assert.equal(filters.length, 1, 'one VIEW filter');
	assert.deepEqual([...filters[0].matchAll(/android:mimeType="([^"]+)"/g)].map(match => match[1]), ['image/*']);
});

test('a Watercolor window started with a file keeps its canvas door: the editor never takes the start', () => {
	const door = readFileSync(new URL('../draw/door.js', import.meta.url), 'utf8');
	const yieldStart = door.slice(door.indexOf('function _rapierYieldStartToExternalFile('), door.indexOf('\n}\n', door.indexOf('function _rapierYieldStartToExternalFile(')));
	assert.match(yieldStart, /^function _rapierYieldStartToExternalFile\(\) \{\n(\t\/\/[^\n]*\n)+\tif \(window\.RapierPlatform\?\.environment\?\.app === 'watercolor'\) return;/);
	assert.match(body('_rapierYieldPaintIfExternalShare'), /environment\?\.app === 'watercolor'\) return;/);
});
