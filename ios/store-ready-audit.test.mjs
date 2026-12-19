// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const appDir = join(here, 'Watercolor');

test('Guidelines 2.2 & 3.1.1: ios-intents.mjs omits uncarried beta Oil/Acrylic tools, matches WatercolorIntents.swift byte-for-byte, and stageWatercolorWeb enforces freshness', async () => {
	const {execFileSync} = await import('node:child_process');
	const {mkdtempSync, mkdirSync, rmSync, writeFileSync} = await import('node:fs');
	const {tmpdir} = await import('node:os');
	const {createHash} = await import('node:crypto');
	const {generateWatercolorIntentsSwift} = await import('../tools/ios-intents.mjs');
	const {IOS_OMITTED_DRAW_TOOLS} = await import('../tools/carried-palette.mjs');
	const {stageWatercolorWeb} = await import('./stage-web.mjs');

	assert.deepEqual(IOS_OMITTED_DRAW_TOOLS, ['oil', 'acrylic']);
	const diskIntents = readFileSync(join(appDir, 'Generated', 'WatercolorIntents.swift'), 'utf8');
	const generatedIntents = generateWatercolorIntentsSwift();
	assert.equal(generatedIntents, diskIntents, 'generateWatercolorIntentsSwift() must match WatercolorIntents.swift byte-for-byte');
	assert.doesNotMatch(generatedIntents, /case oil\b|case acrylic\b/);

	const checkOut = execFileSync(process.execPath, [join(repoRoot, 'tools', 'ios-intents.mjs'), '--check'], {
		cwd: repoRoot,
		encoding: 'utf8',
	});
	assert.match(checkOut, /ios-intents: up to date/);

	const scratch = mkdtempSync(join(tmpdir(), 'wc-intents-stage-'));
	try {
		const pageDir = join(scratch, 'dist', 'watercolor-strict');
		mkdirSync(join(pageDir, 'parts'), {recursive: true});
		const partBytes = Buffer.from('drawing-part', 'utf8');
		const partSha256 = createHash('sha256').update(partBytes).digest('hex');
		const partSri = createHash('sha384').update(partBytes).digest('base64');
		const partFile = `rapier-drawing-${partSha256.slice(0, 16)}.txt`;
		writeFileSync(join(pageDir, 'parts', partFile), partBytes);
		writeFileSync(join(pageDir, 'rapier.html'), '<!doctype html><html><head><meta name="rapier-version" content="1.2.82"></head><body></body></html>\n');
		writeFileSync(join(pageDir, 'BUILD.json'), JSON.stringify({
			profile: 'watercolor-strict',
			page: {parts: [{id: 'drawing', file: partFile, bytes: partBytes.length, sri: partSri}]},
		}));

		const iosScratch = join(scratch, 'ios');
		mkdirSync(join(iosScratch, 'Watercolor', 'Generated'), {recursive: true});
		writeFileSync(join(iosScratch, 'AppIcon-1024.png'), readFileSync(join(here, 'AppIcon-1024.png')));
		writeFileSync(join(iosScratch, 'Watercolor', 'Generated', 'WatercolorIntents.swift'), '// stale\n');

		await assert.rejects(
			() => stageWatercolorWeb({repoDir: scratch, iosDir: iosScratch, buildNumber: '1', release: true}),
			/Stale WatercolorIntents\.swift/,
		);
	} finally {
		rmSync(scratch, {recursive: true, force: true});
	}
});

test('Guideline 2.1: project.yml targets iOS 26.0 on iPhone and iPad only, and CI/witness pipelines build watercolor-strict with RAPIER_CARRIED=ios', () => {
	const projectYml = readFileSync(join(here, 'project.yml'), 'utf8');
	assert.match(projectYml, /^\s*iOS:\s*"26\.0"/m);
	assert.match(projectYml, /^\s*IPHONEOS_DEPLOYMENT_TARGET:\s*"26\.0"/m);
	assert.match(projectYml, /^\s*TARGETED_DEVICE_FAMILY:\s*"1,2"/m);
	assert.match(projectYml, /^\s*SUPPORTS_MACCATALYST:\s*NO\b/m);
	assert.match(projectYml, /^\s*SUPPORTS_MAC_DESIGNED_FOR_IPHONE_IPAD:\s*NO\b/m);
	assert.match(projectYml, /^\s*SUPPORTS_XR_DESIGNED_FOR_IPHONE_IPAD:\s*NO\b/m);

	const workflow = readFileSync(join(repoRoot, '.github', 'workflows', 'watercolor-ios.yml'), 'utf8');
	assert.doesNotMatch(workflow, /RAPIER_PROFILE=watercolor(?:\s|$)/m, 'watercolor-ios.yml must build watercolor-strict for ios/stage-web.mjs');
	const strictBuilds = workflow.match(/RAPIER_NATIVE_APPS=1\s+RAPIER_CARRIED=ios\s+RAPIER_PROFILE=watercolor-strict\s+node\s+tools\/build\.mjs/g) || [];
	assert.equal(strictBuilds.length, 2, 'Both build-and-test and testflight jobs must build RAPIER_CARRIED=ios RAPIER_PROFILE=watercolor-strict');

	const witness = readFileSync(join(repoRoot, 'tools', 'watercolor-witness.mjs'), 'utf8');
	assert.match(witness, /RAPIER_CARRIED:\s*'ios',\s*RAPIER_PROFILE:\s*'watercolor-strict'/);
});
