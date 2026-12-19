// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import * as rapierModule from '../images/jxl/v7/rapier.mjs';
import * as maxModule from '../images/jxl/v7/max.mjs';
import {APP_SETS} from './app-sets.mjs';
import {PARTS} from './parts.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function auditRapierThinBlade({parts, html, browserJs, converterSet}) {
	const problems = [];
	const byId = new Map(parts.map(p => [p.id, p]));
	if (!byId.has('jxl')) problems.push('JPEG XL converter part (jxl) missing from PARTS');
	if (!byId.has('jxlcomplete')) problems.push('JPEG XL Complete part (jxlcomplete) missing from PARTS');
	if (!byId.has('jxlmax')) problems.push('Max part (jxlmax) missing from PARTS');

	for (const inlineId of ['rapier-part-jxl', 'rapier-part-jxlcomplete', 'rapier-part-jxlmax']) {
		if (html.includes(`id="${inlineId}"`)) problems.push(`rapier.html must not inline ${inlineId}`);
	}
	if (!converterSet?.parts?.includes('jxlcomplete') || !converterSet?.parts?.includes('jxlmax')) {
		problems.push('converter app set must carry jxlcomplete and jxlmax');
	}
	if (!/'rapier-jxl\/max':\s*\{client:\s*'max\.browser\.mjs',\s*file:\s*'max\.mjs',\s*part:\s*'jxlmax'\}/.test(browserJs)) {
		problems.push('images/browser.js must wire rapier-jxl/max to the on-demand jxlmax part');
	}
	return problems;
}

test('rapier module carries only what editor and draw mode run, converter leaves rapier.html, and converter/Complete uses Max for extra features', async () => {
	const [html, browserJs, imagetoolsJs, drawJs, paintToolJs, stageAndroidJs] = await Promise.all([
		readFile(resolve(repoRoot, 'rapier.html'), 'utf8'),
		readFile(resolve(repoRoot, 'images/browser.js'), 'utf8'),
		readFile(resolve(repoRoot, 'editor/imagetools.js'), 'utf8'),
		readFile(resolve(repoRoot, 'draw/draw.js'), 'utf8'),
		readFile(resolve(repoRoot, 'draw/paint-tool.js'), 'utf8'),
		readFile(resolve(repoRoot, 'tools/stage-android-page.mjs'), 'utf8'),
	]);

	assert.deepEqual(
		auditRapierThinBlade({
			parts: PARTS,
			html,
			browserJs,
			converterSet: APP_SETS.converter,
		}),
		[]
	);

	assert.match(imagetoolsJs, /fidelity:\s*mime\s*===\s*'image\/png'\s*\?\s*'exact'\s*:\s*\{\s*quality:\s*90\s*\},\s*effort:\s*7/);
	assert.match(drawJs, /fidelity:\s*'exact',\s*effort:\s*2/);
	assert.match(paintToolJs, /fidelity:\s*'exact',\s*effort:\s*(?:2|options\.fast\s*\?\s*1\s*:\s*2)/);
	assert.match(paintToolJs, /effort:\s*2/);

	const rgba = new Uint8Array(24 * 16 * 4).fill(200);
	for (const opts of [
		{fidelity: {quality: 90}, effort: 7},
		{fidelity: 'exact', effort: 7},
		{fidelity: 'exact', effort: 2},
		{fidelity: {quality: 90}},
	]) {
		const res = await rapierModule.encode({width: 24, height: 16, data: rgba.slice()}, opts);
		assert.ok(res.bytes instanceof Uint8Array && res.bytes.length > 0);
	}

	for (const fn of [
		() => rapierModule.fit({width: 24, height: 16, data: rgba.slice()}, {maxBytes: 10000}),
		() => rapierModule.variants({width: 24, height: 16, data: rgba.slice()}, {outputs: [{width: 12}]}),
		() => rapierModule.encode({width: 24, height: 16, data: rgba.slice()}, {fidelity: {quality: 85}, effort: 3}),
		() => rapierModule.encode({width: 24, height: 16, data: rgba.slice()}, {fidelity: 'exact', effort: 1}),
		() => rapierModule.encode({width: 24, height: 16, data: rgba.slice()}, {fidelity: 'exact', effort: 10}),
	]) {
		await assert.rejects(fn, err => /^JXL_(?:UNSUPPORTED|OPTIONS)$/.test(err?.code || ''));
	}

	assert.ok((await maxModule.fit({width: 24, height: 16, data: rgba.slice()}, {maxBytes: 10000})).bytes.length > 0);
	assert.equal((await maxModule.variants({width: 24, height: 16, data: rgba.slice()}, {outputs: [{width: 12}]})).length, 1);
	assert.ok((await maxModule.encode({width: 24, height: 16, data: rgba.slice()}, {fidelity: {quality: 85}, effort: 3})).bytes.length > 0);
	assert.ok((await maxModule.encode({width: 24, height: 16, data: rgba.slice()}, {fidelity: 'exact', effort: 1})).bytes.length > 0);

	assert.match(stageAndroidJs, /rapier-jxlmax\.txt/);
	assert.match(stageAndroidJs, /id:"jxlcomplete"/);
});

test('negative control: auditRapierThinBlade fails if jxl converter or jxlmax inlines into rapier.html', () => {
	assert.ok(
		auditRapierThinBlade({
			parts: PARTS,
			html: '<script id="rapier-part-jxl"></script>',
			browserJs: "'rapier-jxl/max': {client: 'max.browser.mjs', file: 'max.mjs', part: 'jxlmax'}",
			converterSet: APP_SETS.converter,
		}).some(p => p.includes('rapier-part-jxl'))
	);
});
