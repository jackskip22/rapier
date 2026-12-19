// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {WATER_BRUSHES, WATER_PIGMENTS, WATER_SPECIALTY_PIGMENTS, WATER_STRENGTHS} from '../draw/water-data.mjs';
import {WATERCOLOR_CARRIED, WATERCOLOR_FREE, watercolorOrdered, watercolorBrushesOrdered} from '../draw/watercolor-order.mjs';
import {IOS_OMITTED_DRAW_TOOLS, carriedSets, carriedSource} from '../tools/carried-palette.mjs';
import {stripExternalPurchaseMarkup} from './stage-web.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readRepo = rel => readFileSync(join(repoRoot, rel), 'utf8');

function walkSwift(dir, out = []) {
	if (!existsSync(dir)) return out;
	for (const entry of readdirSync(dir, {withFileTypes: true})) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) walkSwift(full, out);
		else if (entry.name.endsWith('.swift')) out.push(full);
	}
	return out;
}

function stripSwiftComments(code) {
	return code
		.replace(/\/\*[\s\S]*?\*\//g, '')
		.replace(/\/\/[^\n]*/g, '');
}

test('iPhone and iPad show all 18 colors and 14 brushes, unlock 12 and 6 matching website free, and thin the rest to empty shells', () => {
	assert.equal(WATER_PIGMENTS.length, 18);
	assert.equal(WATER_SPECIALTY_PIGMENTS.length, 6);
	assert.equal(WATER_BRUSHES.length, 14);

	assert.deepEqual(WATERCOLOR_CARRIED.ios, {colors: 12, brushes: 6});
	assert.deepEqual(WATERCOLOR_FREE.ios, {colors: 12, brushes: 6});
	assert.deepEqual(WATERCOLOR_FREE.web, {colors: 12, brushes: 6});

	const iosSets = carriedSets('ios');
	const orderedPigments = watercolorOrdered(WATER_PIGMENTS);
	const orderedBrushes = watercolorBrushesOrdered(WATER_BRUSHES);
	assert.deepEqual([...iosSets.colors], orderedPigments.slice(0, 12).map(p => p.id));
	assert.deepEqual([...iosSets.brushes], orderedBrushes.slice(0, 6).map(b => b.id));

	const origPigments = readRepo('draw/water-pigments.mjs');
	const thinnedPigments = carriedSource('draw/water-pigments.mjs', origPigments, 'ios');
	const origPigmentLines = new Map([...origPigments.matchAll(/^ \{id:"([^"]+)",[^\n]+/gm)].map(([line, id]) => [id, line]));
	const pigmentRowMatches = [...thinnedPigments.matchAll(/^ \{id:"([^"]+)",[^\n]+/gm)];
	assert.equal(pigmentRowMatches.length, 18, 'all 18 pigment rows remain visible as shells or full pigments');
	for (const [line, id] of pigmentRowMatches) {
		if (iosSets.colors.has(id)) {
			assert.equal(line, origPigmentLines.get(id), `carried pigment ${id} keeps full spectral K/S data byte-for-byte`);
		} else {
			assert.match(line, /coefficients:\[0(?:,0)+\]/, `locked pigment ${id} zeroes spectral K/S data`);
			assert.match(line, /granulation:0\b/, `locked pigment ${id} zeroes granulation`);
			assert.match(line, /staining:0\b/, `locked pigment ${id} zeroes staining`);
		}
	}

	for (const matFile of ['draw/water-materials.mjs', 'draw/water-materials-k.mjs']) {
		const origMat = readRepo(matFile);
		const origBrushMap = new Map([...origMat.matchAll(/^ \['([a-z]+)','([^']*)',(\{.*\})\],?$/gm)].map(([, id, , body]) => [id, body]));
		const thinnedMat = carriedSource(matFile, origMat, 'ios');
		const brushRows = [...thinnedMat.matchAll(/^ \['([a-z]+)','([^']*)',(\{.*\})\],?$/gm)];
		assert.equal(brushRows.length, 14, `${matFile} keeps all 14 brush rows`);
		for (const [, shortId, , body] of brushRows) {
			if (iosSets.brushes.has('water/' + shortId)) {
				assert.equal(body, origBrushMap.get(shortId), `carried brush water/${shortId} keeps its bristle parameters unchanged`);
			} else {
				assert.notEqual(origBrushMap.get(shortId), '{}', `locked brush water/${shortId} had real parameters before thinning`);
				assert.equal(body, '{}', `locked brush water/${shortId} is thinned to an empty shell {}`);
			}
		}
	}

	const thinnedSpecialty = carriedSource('draw/water-specialty.mjs', readRepo('draw/water-specialty.mjs'), 'ios');
	const specRows = [...thinnedSpecialty.matchAll(/^ \['([a-z-]+)',[^\n]+/gm)];
	assert.equal(specRows.length, 6);
	for (const [line, id] of specRows) {
		assert.match(line, /,0,0,0,\[0,0,0\],0,'[a-z]+'\]/, `specialty pigment ${id} is thinned on iOS`);
	}
});

test('iOS greyed tap says only "Rapier exclusive" with no link, no lock icon, no payment, and zero Android mentions', () => {
	const controlStoreSwift = readRepo('ios/Watercolor/Native/ControlStore.swift');
	assert.match(controlStoreSwift, /static let moreInRapierMessage = "Rapier exclusive"/);

	const studioSwift = readRepo('ios/Watercolor/Native/WatercolorStudio.swift');
	const moreViewIdx = studioSwift.indexOf('struct WatercolorMoreInRapier: View');
	assert.ok(moreViewIdx >= 0, 'WatercolorMoreInRapier notice view exists');
	const moreViewSlice = studioSwift.slice(moreViewIdx, moreViewIdx + 700);
	assert.match(moreViewSlice, /Text\(ControlStore\.moreInRapierMessage\)/);
	assert.doesNotMatch(moreViewSlice, /Link\(|openURL|https?:\/\/|lock\.fill|StoreKit|Product/i);

	const waterProJs = readRepo('draw/water-pro.js');
	assert.match(waterProJs, /const RAPIER_WATER_MORE_IN_RAPIER = 'Rapier exclusive';/);
	assert.match(waterProJs, /showToast\(RAPIER_WATER_MORE_IN_RAPIER,\s*'info'\)/);

	const swiftFiles = walkSwift(join(repoRoot, 'ios/Watercolor'));
	assert.ok(swiftFiles.length > 0);
	for (const file of swiftFiles) {
		const code = stripSwiftComments(readFileSync(file, 'utf8'));
		assert.doesNotMatch(code, /\bimport\s+StoreKit\b/, `${file} must not import StoreKit`);
		assert.doesNotMatch(code, /"(?:[^"\\]|\\.)*\b(?:Android|Google Play)\b(?:[^"\\]|\\.)*"/i, `${file} must never name Android or Google Play in user-facing strings`);
		assert.doesNotMatch(code, /systemName:\s*"lock(?:\.fill|\.circle)?"/, `${file} must show no lock icon`);
	}

	const sampleHtml = '<!-- RAPIER_COMMERCIAL_BEGIN --><div id="pro">Buy</div><!-- RAPIER_COMMERCIAL_END -->' +
		'<a id="licenses-commercial" href="https://rapier.website/commercial">Commercial</a>' +
		'Google Play handles purchases, reviews and optional plugin downloads under its policy.' +
		'<div id="licenses-android-ui">Android UI</div><div id="licenses-android-billing">Google Play Billing</div>';
	const cleaned = stripExternalPurchaseMarkup(sampleHtml);
	assert.doesNotMatch(cleaned, /Google Play|https:\/\/rapier\.website\/commercial|Android UI/);
});

test('iOS removes Oil and Acrylic from the carried build (not hidden), while Web, Android, and Windows keep them', () => {
	assert.deepEqual(IOS_OMITTED_DRAW_TOOLS, ['oil', 'acrylic']);
	const rawControls = readRepo('agent/controls.mjs');
	assert.match(rawControls, /id:\s*'oil',\s*label:\s*'Oil \(Beta\)'/, 'non-iOS source keeps Oil (Beta)');
	assert.match(rawControls, /id:\s*'acrylic',\s*label:\s*'Acrylic \(Beta\)'/, 'non-iOS source keeps Acrylic (Beta)');
	assert.equal(carriedSource('agent/controls.mjs', rawControls, ''), rawControls, 'Web/Android/Windows keep Oil and Acrylic');

	const iosControls = carriedSource('agent/controls.mjs', rawControls, 'ios');
	assert.doesNotMatch(iosControls, /id:\s*'oil'/);
	assert.doesNotMatch(iosControls, /id:\s*'acrylic'/);

	const blockMatch = iosControls.match(/DRAW_TOOLS\s*=\s*Object\.freeze\(\[([\s\S]*?)\]\);/);
	assert.ok(blockMatch, 'DRAW_TOOLS array exists in carried agent/controls.mjs');
	const toolIds = [...blockMatch[1].matchAll(/id:\s*'([^']+)'/g)].map(m => m[1]);
	assert.equal(toolIds.includes('oil'), false);
	assert.equal(toolIds.includes('acrylic'), false);
	for (const kept of ['water', 'paint', 'brush', 'shape', 'text', 'select', 'erase', 'image', 'effects']) {
		assert.equal(toolIds.includes(kept), true, `iOS Watercolor keeps ${kept}`);
	}
});

test('iOS Watercolor keeps website delight parity: follow dial, Tea/Milk/Cream/Butter presets, auto-collapsed Advanced, native alerts, title tool menu, pinch zoom, select, and layers', () => {
	assert.deepEqual(WATER_STRENGTHS.map(s => s.name), ['Tea', 'Milk', 'Cream', 'Butter']);

	const dialSwift = readRepo('ios/Watercolor/Native/WatercolorAngleDial.swift');
	assert.match(dialSwift, /struct WatercolorAngleDial:\s*View/);
	assert.match(dialSwift, /static func snappedAngle\(_ degrees: Double\) -> Int/);

	const advSwift = readRepo('ios/Watercolor/Native/WatercolorAdvancedControls.swift');
	assert.match(advSwift, /struct WatercolorAdvancedSection:\s*View/);
	assert.match(advSwift, /Text\("Advanced"\)/);
	assert.match(advSwift, /isExpanded = ProcessInfo\.processInfo\.arguments\.contains\("-WatercolorExpandAdvanced"\)/);

	const studioSwift = readRepo('ios/Watercolor/Native/WatercolorStudio.swift');
	assert.match(studioSwift, /\.alert\(\s*store\.pendingConfirm\?\.title \?\? ""/);

	const drawChromeSwift = readRepo('ios/Watercolor/Native/WatercolorDrawChrome.swift');
	assert.match(drawChromeSwift, /struct WatercolorToolMenu:\s*View/);
	assert.match(drawChromeSwift, /activeOption\.map\(Self\.shownLabel\) \?\? "Watercolor"/);
	assert.match(drawChromeSwift, /struct WatercolorZoomFitPill:\s*View/);
	assert.match(drawChromeSwift, /struct WatercolorSelectionBar:\s*View/);

	const vcSwift = readRepo('ios/Watercolor/WatercolorViewController.swift');
	assert.match(vcSwift, /pinch/i);
	const layersSwift = readRepo('ios/Watercolor/Native/WatercolorLayersAndTools.swift');
	assert.match(layersSwift, /struct WatercolorLayersButton:\s*View/);
	assert.match(layersSwift, /struct WatercolorLayersSheet:\s*View/);
	assert.match(layersSwift, /Label\("Add Layer",\s*systemImage:\s*"plus"\)/);
});
