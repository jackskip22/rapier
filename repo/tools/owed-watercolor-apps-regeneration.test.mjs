// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {measure} from './watercolor-link.mjs';
import {
	ENFORCED,
	HUBS_CEILING,
	STRICT_HUBS_CEILING,
	WATERCOLOR_APP_SCRIPTS,
	carriedParts,
	rootScripts,
	strictMarkup,
	strictScriptsList,
} from './watercolor-profile.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readRepo = rel => readFileSync(join(repoRoot, rel), 'utf8');

function walkFiles(dir, pred = () => true, out = []) {
	if (!existsSync(dir)) return out;
	for (const entry of readdirSync(dir, {withFileTypes: true})) {
		if (entry.name === 'build' || entry.name === 'WebBundle' || entry.name === 'vendor' || entry.name === 'DerivedData') continue;
		const full = join(dir, entry.name);
		if (entry.isDirectory()) walkFiles(full, pred, out);
		else if (pred(full, entry.name)) out.push(full);
	}
	return out;
}

const strictReport = measure({strict: true});
const appReport = measure({strict: false});

test('iOS watercolor-strict carries no unused code, no editor families, no app shell, and no grown-ups gate', () => {
	assert.equal(STRICT_HUBS_CEILING, 0);
	assert.deepEqual(strictReport.hubs, [], 'iOS strict reaches zero >=100 KB editor hubs');
	for (const family of ENFORCED) {
		assert.equal(strictReport.families[family].reached, 0, `iOS strict must carry 0 units of ${family}`);
	}

	const iosScripts = strictScriptsList({app: false});
	for (const extra of WATERCOLOR_APP_SCRIPTS) {
		assert.equal(iosScripts.includes(extra), false, `iOS strict must not include ${extra}`);
	}
	const iosRoot = rootScripts({strict: true});
	assert.equal(iosRoot.parts.includes('sheets'), false, 'iOS strict drops the Sheets part');
	assert.equal(carriedParts().includes('sheets'), false, 'carriedParts() never carries Sheets');
	assert.equal(carriedParts().includes('notes'), false, 'carriedParts() never carries Notes');

	for (const scriptRel of iosRoot.scripts) {
		const text = readRepo(scriptRel);
		assert.doesNotMatch(text, /\bRapierAdultGate\b|\b_rapierAdultGate\b/, `${scriptRel} on iOS must not wire a grown-ups gate`);
	}
	const iosSwiftFiles = walkFiles(join(repoRoot, 'ios/Watercolor'), (_, name) => name.endsWith('.swift'));
	assert.ok(iosSwiftFiles.length > 0);
	for (const swiftFile of iosSwiftFiles) {
		const text = readFileSync(swiftFile, 'utf8');
		assert.doesNotMatch(text, /AdultGate|grown[-\s]?up/i, `${swiftFile} must carry no grown-ups check`);
	}

	const uiHtml = readRepo('editor/ui.html');
	const iosMarkup = strictMarkup(uiHtml);
	for (const forbiddenId of [
		'id="editor-blocks"',
		'id="settings-overlay"',
		'id="privacy-overlay"',
		'id="licenses-overlay"',
		'id="confirm-overlay"',
		'id="pro-sheet-overlay"',
	]) {
		assert.equal(iosMarkup.includes(forbiddenId), false, `iOS strict markup must exclude ${forbiddenId}`);
	}

	const buildSrc = readRepo('tools/build.mjs');
	assert.match(buildSrc, /const WATERCOLOR_APP = WATERCOLOR && !STRICT && RAPIER_CARRIED !== 'ios';/);
	assert.match(buildSrc, /const wcKeep = new Set\(\);/);
	assert.match(buildSrc, /!codecPaths\.has\(path\) && wcKeep\.has\(path\)/);
});

test('Windows and Android watercolor profile stays far below a megabyte, opens on painting, and hides the editor', () => {
	assert.equal(HUBS_CEILING, 0);
	assert.deepEqual(appReport.hubs, [], 'Windows/Android watercolor reaches zero >=100 KB editor hubs');
	for (const family of ENFORCED) {
		assert.equal(appReport.families[family].reached, 0, `Windows/Android watercolor must carry 0 units of ${family}`);
	}

	const deltaBytes = appReport.keptBytes - strictReport.keptBytes;
	assert.ok(deltaBytes >= 0 && deltaBytes < 64 * 1024, `Windows/Android overhead over iOS must stay under 64 KB, got ${deltaBytes} B`);
	assert.ok(appReport.keptBytes < 256 * 1024, `Windows/Android total kept editor pool must stay far under 1 MB (< 256 KB), got ${appReport.keptBytes} B`);

	const startSrc = readRepo('draw/watercolor-start.js');
	assert.match(startSrc, /RapierParts\.need\('drawing'\)/);
	assert.match(readRepo('draw/draw.js'), /function _rapierWatercolorHoldOpen\(/);
	const appMarkup = strictMarkup(readRepo('editor/ui.html'), {app: true});
	assert.equal(appMarkup.includes('id="editor-blocks"'), false, 'Watercolor app markup omits the Markdown editor surface');
	assert.equal(appMarkup.includes('data-action="welcome"'), false, 'Watercolor app markup omits the editor user guide');
});

test('all three Watercolor apps regenerate from Draw and Watercolor in one build step with zero hand-copied engine files', () => {
	const handCopiedName = /^(?:draw|water|watercolor-(?:page|shell|start|app|port|codec|order)|paint-tool|engine)\.(?:js|mjs)$/;
	for (const appDir of ['ios', 'android', 'windows']) {
		const copies = walkFiles(join(repoRoot, appDir), (_, name) => handCopiedName.test(name));
		assert.deepEqual(copies, [], `${appDir}/ must not hold hand-copied Draw/Watercolor engine scripts`);
	}

	const iosGitignore = readRepo('ios/.gitignore');
	assert.match(iosGitignore, /WebBundle/);
	const stageWebSrc = readRepo('ios/stage-web.mjs');
	assert.match(stageWebSrc, /join\(repoDir,\s*'dist',\s*'watercolor-strict'\)/);
	assert.match(stageWebSrc, /receipt\.profile !== 'watercolor-strict'/);

	const gradleSrc = readRepo('android/app/build.gradle.kts');
	assert.match(gradleSrc, /dist\/watercolor\/rapier\.html/);
	assert.match(gradleSrc, /dist\/watercolor\/parts/);
	assert.match(gradleSrc, /if \(app\.get\(\) == "watercolor"\) checkCmd\.add\("--no-welcome"\)/);

	const winBuildSh = readRepo('windows/open-build/build.sh');
	assert.match(winBuildSh, /\[ "\$app_set" != watercolor \] \|\| page=dist\/watercolor\/rapier\.html/);
	const stageWinSrc = readRepo('tools/stage-windows-resources.mjs');
	assert.match(stageWinSrc, /app === 'watercolor' \? 'dist\/watercolor' : ''/);
	assert.match(stageWinSrc, /dist\/watercolor\/BUILD\.json/);
});
