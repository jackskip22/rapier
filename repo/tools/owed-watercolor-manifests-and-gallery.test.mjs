// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {familyProduct} from '../family/products.mjs';
import {APP_SETS} from './app-sets.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readRepo = rel => readFileSync(resolve(repoRoot, rel), 'utf8');

test('every Watercolor app manifest names the app plain "Watercolor" while descriptions and /watercolor keep his words', () => {
	for (const id of ['windows-watercolor', 'android-watercolor', 'ios-watercolor', 'web-watercolor']) {
		assert.equal(familyProduct(id).name, 'Watercolor', `${id} catalog name is plain Watercolor`);
	}

	const winManifest = readRepo('windows/msix/watercolor/AppxManifest.xml');
	assert.match(winManifest, /<DisplayName>Watercolor<\/DisplayName>/);
	assert.match(winManifest, /DisplayName="Watercolor"/);
	assert.doesNotMatch(winManifest, /Real Watercolor|Realistic Watercolor/i);

	const gradle = readRepo('android/app/build.gradle.kts');
	assert.match(gradle, /manifestPlaceholders\["appLabel"\]\s*=\s*"Watercolor"/);
	assert.doesNotMatch(gradle, /manifestPlaceholders\["appLabel"\]\s*=\s*"Real/i);

	const iosProject = readRepo('ios/project.yml');
	assert.match(iosProject, /PRODUCT_NAME:\s*Watercolor\b/);
	assert.match(iosProject, /CFBundleDisplayName:\s*Watercolor\b/);
	assert.doesNotMatch(iosProject, /Real Watercolor|Realistic Watercolor/i);

	const questWebManifest = JSON.parse(readRepo('quest/manifest.webmanifest'));
	assert.equal(questWebManifest.name, 'Watercolor');
	assert.equal(questWebManifest.short_name, 'Watercolor');
	const questTwa = JSON.parse(readRepo('quest/twa-manifest.json'));
	assert.equal(questTwa.name, 'Watercolor');
	assert.equal(questTwa.launcherName, 'Watercolor');

	const doorWorker = readRepo('door-worker.js');
	const verbatim = 'Paint real watercolor in your browser with simulated fluid and painting studio. Free, no account, no ads. Use real pigments and watercolor techniques with spectral color mixing. Choose your canvas texture and export paintings with transparent backgrounds in multiple formats.';
	assert.equal(doorWorker.includes(verbatim), true, '/watercolor carries his verbatim description');
});

test('Gallery (Elements 16 MB, borders, letter sets, presets) is excluded from every Watercolor app on Windows, Android, and iOS', () => {
	const wcSet = APP_SETS.watercolor;
	assert.ok(wcSet, 'APP_SETS.watercolor exists');
	for (const forbiddenPart of ['presets', 'elements', 'borders', 'templates', 'lettersets']) {
		assert.equal(wcSet.parts.includes(forbiddenPart), false, `APP_SETS.watercolor.parts excludes ${forbiddenPart}`);
		assert.equal(wcSet.plugins.includes(forbiddenPart), false, `APP_SETS.watercolor.plugins excludes ${forbiddenPart}`);
	}
	assert.deepEqual(wcSet.plugins, ['letters'], 'no unreviewed plugin enters APP_SETS.watercolor without size/fetch declaration');

	const androidWcManifest = readRepo('android/app/src/watercolor/AndroidManifest.xml');
	assert.match(androidWcManifest, /AssetPackExtractionService"\s+tools:node="remove"/);
	const gradle = readRepo('android/app/build.gradle.kts');
	assert.match(gradle, /assetPacks\s*\+=\s*if\s*\(selectedApp\s*==\s*"watercolor"\)\s*listOf\(\)/);

	const iosStage = readRepo('ios/stage-web.mjs');
	assert.match(iosStage, /const WATERCOLOR_PLUGINS = Object\.freeze\(\['letters'\]\)/);
	assert.doesNotMatch(iosStage, /draw\/elements|draw\/templates|letters-partial/);
});
