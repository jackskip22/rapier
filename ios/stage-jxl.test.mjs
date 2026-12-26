// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
	CARRIED_JXL_MODULES,
	MEDIABUNNY_SHA256,
	MEDIABUNNY_VERSION,
	PINNED_FIXTURE_VECTORS_850,
	PINNED_FIXTURE_VECTORS_860,
	stageAppIconCatalog,
	selectSimulators,
	stageJpegxlApp,
} from './stage-jxl.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('stages rapier-jxl modules, Mediabunny 1.66.5 + MPL-2.0, verifies SHA-256 manifest pins, and stages fixtures', async (t) => {
	const scratch = mkdtempSync(join(tmpdir(), 'ios-jpegxl-stage-test-'));
	try {
		const fakeRepo = join(scratch, 'repo');
		const fakeIos = join(fakeRepo, 'ios-jpegxl');
		cpSync(join(here, 'JPEGXL', 'EngineWeb'), join(fakeIos, 'JPEGXL', 'EngineWeb'), { recursive: true });

		const packetRoot = resolve(here, '..', '..', '..');
		const vendorJxlDir = resolve(here, '..', 'images', 'vendor', 'rapier-jxl');
		const hasCompleteVendor =
			existsSync(join(vendorJxlDir, 'PIN.json')) &&
			CARRIED_JXL_MODULES.every((m) => existsSync(join(vendorJxlDir, `${m}.mjs`)));
		const pkgTgzCandidates = [
			process.env.JXL_PACKAGE_TGZ && resolve(process.env.JXL_PACKAGE_TGZ),
			join(packetRoot, 'context', 'jxl9', 'jpegxl-9.0.0-candidate.tgz'),
			join(packetRoot, 'context', 'rapier-jxl', 'PACKAGE.tgz'),
			join(packetRoot, 'context', 'package', 'jpegxl-9.0.0.tgz'),
		].filter(Boolean);
		const pkgTgz = pkgTgzCandidates.find((p) => existsSync(p)) || null;
		if (!hasCompleteVendor && !pkgTgz && !process.env.JXL_PACKAGE) {
			return t.skip('no complete rapier-jxl package: vendor all carried modules or set JXL_PACKAGE / JXL_PACKAGE_TGZ');
		}
		const fixturesDir = process.env.JXL_FIXTURES
			? resolve(process.env.JXL_FIXTURES)
			: join(packetRoot, 'context', 'fixtures');

		const hasKodimFixtures =
			existsSync(join(fixturesDir, 'kodim03.png')) && existsSync(join(fixturesDir, 'kodim23.png'));

		const summary = await stageJpegxlApp({
			repoDir: fakeRepo,
			iosDir: fakeIos,
			packageTgz: pkgTgz,
			fixturesDir: hasKodimFixtures ? fixturesDir : null,
			buildNumber: '42',
		});

		assert.equal(summary.app, 'jpegxl');
		assert.equal(summary.bundleId, 'app.jpegxl');
		const [pkgMajor, pkgMinor, pkgPatch] = summary.packageVersion.split('.').map(Number);
		const packageIsNewer = pkgMajor > 9 || (pkgMajor === 9 && (pkgMinor > 0 || pkgPatch > 0));
		const expectedMarketingVersion = packageIsNewer ? summary.packageVersion : '9.0.0';
		assert.equal(summary.marketingVersion, expectedMarketingVersion);
		assert.equal(summary.buildNumber, 42);
		assert.deepEqual(summary.carriedModules, CARRIED_JXL_MODULES);

		const xcconfigText = readFileSync(join(fakeIos, 'build-version.xcconfig'), 'utf8');
		assert.ok(xcconfigText.includes(`RAPIER_MARKETING_VERSION = ${expectedMarketingVersion}\n`));

		const manifest = JSON.parse(readFileSync(join(fakeIos, 'JPEGXL', 'EngineWeb', 'manifest.json'), 'utf8'));
		assert.equal(manifest.modules.length, CARRIED_JXL_MODULES.length);
		for (const mod of manifest.modules) {
			const diskBytes = readFileSync(join(fakeIos, 'JPEGXL', 'EngineWeb', mod.path));
			assert.equal(diskBytes.length, mod.bytes);
			assert.equal(sha256Hex(diskBytes), mod.sha256);
		}
		for (const host of manifest.hostFiles) {
			const diskBytes = readFileSync(join(fakeIos, 'JPEGXL', 'EngineWeb', host.path));
			assert.equal(diskBytes.length, host.bytes);
			assert.equal(sha256Hex(diskBytes), host.sha256);
		}
		for (const notice of manifest.notices) {
			const diskBytes = readFileSync(join(fakeIos, 'JPEGXL', 'EngineWeb', notice.path));
			assert.equal(diskBytes.length, notice.bytes);
			assert.equal(sha256Hex(diskBytes), notice.sha256);
		}

		const mediabunnyPin = manifest.hostFiles.find((h) => h.path === `vendor/mediabunny-${MEDIABUNNY_VERSION}.min.js`);
		assert.ok(mediabunnyPin, 'manifest.hostFiles must pin Mediabunny vendor script');
		assert.equal(mediabunnyPin.sha256, MEDIABUNNY_SHA256);

		const readerPin = manifest.hostFiles.find((h) => h.path === 'vendor/mediabunny-reader.mjs');
		assert.ok(readerPin, 'manifest.hostFiles must pin mediabunny-reader.mjs');
		const sourceReader = readFileSync(resolve(here, '..', 'jxl', 'mediabunny-reader.mjs'));
		assert.equal(readerPin.sha256, sha256Hex(sourceReader));

		const trimHtmlPin = manifest.hostFiles.find((h) => h.path === 'trim.html');
		const trimJsPin = manifest.hostFiles.find((h) => h.path === 'trim.mjs');
		const videoTrimPin = manifest.hostFiles.find((h) => h.path === 'vendor/video-trim.mjs');
		assert.ok(trimHtmlPin, 'manifest.hostFiles must pin trim.html');
		assert.ok(trimJsPin, 'manifest.hostFiles must pin trim.mjs');
		assert.ok(videoTrimPin, 'manifest.hostFiles must pin vendor/video-trim.mjs');
		const sourceVideoTrim = readFileSync(resolve(here, '..', 'family', 'video-trim.mjs'));
		assert.equal(videoTrimPin.sha256, sha256Hex(sourceVideoTrim));

		const mplNotice = manifest.notices.find((n) => n.path === 'vendor/MPL-2.0.txt');
		assert.ok(mplNotice, 'manifest.notices must carry MPL-2.0.txt for Mediabunny');
		const mplText = readFileSync(join(fakeIos, 'JPEGXL', 'EngineWeb', mplNotice.path), 'utf8');
		assert.match(mplText, /Mozilla Public License\s+Version 2\.0/);

		if (hasKodimFixtures) {
			assert.equal(summary.fixturesStaged, true);
			const vectors = JSON.parse(readFileSync(join(fakeIos, 'JPEGXLTests', 'Fixtures', 'expected-vectors.json'), 'utf8'));
			const pinned = summary.packageVersion === PINNED_FIXTURE_VECTORS_860.packageVersion
				? PINNED_FIXTURE_VECTORS_860
				: summary.packageVersion === PINNED_FIXTURE_VECTORS_850.packageVersion
					? PINNED_FIXTURE_VECTORS_850
					: null;
			for (const [name, meta] of Object.entries(PINNED_FIXTURE_VECTORS_850.fixtures)) {
				const stagedPath = join(fakeIos, 'JPEGXLTests', 'Fixtures', name);
				if (!existsSync(stagedPath)) continue;
				const stagedRaw = readFileSync(stagedPath);
				assert.equal(stagedRaw.length, meta.sourceBytes);
				assert.equal(sha256Hex(stagedRaw), meta.sourceSha256);
				assert.ok(vectors.fixtures[name]);
				for (const [caseKey, liveCase] of Object.entries(vectors.fixtures[name].cases)) {
					assert.ok(liveCase.bytes > 0);
					if (liveCase.nodeFile) {
						const nodeBytes = readFileSync(join(fakeIos, 'JPEGXLTests', 'Fixtures', liveCase.nodeFile));
						assert.equal(nodeBytes.length, liveCase.bytes);
						assert.equal(sha256Hex(nodeBytes), liveCase.sha256);
					}
					if (pinned?.fixtures[name]?.cases[caseKey]) {
						assert.equal(liveCase.bytes, pinned.fixtures[name].cases[caseKey].bytes);
						assert.equal(liveCase.sha256, pinned.fixtures[name].cases[caseKey].sha256);
					}
				}
			}
		}
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
});

test('selectSimulators chooses matching SDK runtime iPad and iPhone devices', () => {
	const selected = selectSimulators('26.5', {
		devices: {
			'com.apple.CoreSimulator.SimRuntime.iOS-18-2': [
				{ name: 'iPad Pro 11-inch', udid: 'OLD-IPAD', isAvailable: true },
				{ name: 'iPhone 16', udid: 'OLD-IPHONE', isAvailable: true },
			],
			'com.apple.CoreSimulator.SimRuntime.iOS-26-5': [
				{ name: 'iPad Air', udid: 'PAD-AIR', isAvailable: true },
				{ name: 'iPad Pro 13-inch (M5)', udid: 'PAD-PRO-M5', isAvailable: true },
				{ name: 'iPhone 17 Pro', udid: 'PHONE-17-PRO', isAvailable: true },
			],
		},
	});
	assert.equal(selected.SIM_RUNTIME, 'com.apple.CoreSimulator.SimRuntime.iOS-26-5');
	assert.equal(selected.IPAD_UDID, 'PAD-PRO-M5');
	assert.equal(selected.IPHONE_UDID, 'PHONE-17-PRO');
});

test('stageAppIconCatalog takes his Icon Composer bundle, removes the old catalog, and a release refuses without it', () => {
	const root = mkdtempSync(join(tmpdir(), 'jxl-icon-'));
	try {
		cpSync(join(here, 'JPEGXL', 'JPEGXLAppIcon.icon'), join(root, 'JPEGXL', 'JPEGXLAppIcon.icon'), { recursive: true });
		cpSync(join(here, 'JPEGXL', 'JPEGXLAppIcon.icon'), join(root, 'JPEGXL', 'Assets.xcassets', 'AppIcon.appiconset'), { recursive: true });
		assert.equal(stageAppIconCatalog(root, { required: true }), true);
		assert.equal(existsSync(join(root, 'JPEGXL', 'Assets.xcassets')), false);
		rmSync(join(root, 'JPEGXL', 'JPEGXLAppIcon.icon'), { recursive: true, force: true });
		assert.equal(stageAppIconCatalog(root), false);
		assert.throws(() => stageAppIconCatalog(root, { required: true }), /JPEGXLAppIcon\.icon/);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test('stageJpegxlApp defaults marketing version to 9.0.0 when package omits version or carries an older pre-tag version', async () => {
	const scratch = mkdtempSync(join(tmpdir(), 'jxl-ver-'));
	try {
		const fakeRepo = join(scratch, 'repo');
		const fakeIos = join(fakeRepo, 'ios-jpegxl');
		const fakePkg = join(scratch, 'pkg');
		cpSync(join(here, 'JPEGXL', 'EngineWeb'), join(fakeIos, 'JPEGXL', 'EngineWeb'), { recursive: true });
		cpSync(join(here, 'JPEGXL', 'JPEGXLAppIcon.icon'), join(fakeIos, 'JPEGXL', 'JPEGXLAppIcon.icon'), { recursive: true });
		const { mkdirSync, writeFileSync } = await import('node:fs');
		mkdirSync(join(fakePkg, 'dist'), { recursive: true });
		writeFileSync(join(fakePkg, 'package.json'), JSON.stringify({ name: 'rapier-jxl', version: '8.5.0' }));
		for (const mod of CARRIED_JXL_MODULES) {
			writeFileSync(join(fakePkg, 'dist', `${mod}.mjs`), 'export default {};\n');
		}
		const summary = await stageJpegxlApp({
			repoDir: fakeRepo,
			iosDir: fakeIos,
			packageDir: fakePkg,
			buildNumber: '1',
			skipNodeVectors: true,
		});
		assert.equal(summary.packageName, 'rapier-jxl');
		assert.equal(summary.packageVersion, '8.5.0');
		assert.equal(summary.marketingVersion, '9.0.0');
		const manifest = JSON.parse(readFileSync(join(fakeIos, 'JPEGXL', 'EngineWeb', 'manifest.json'), 'utf8'));
		for (const reqPath of ['trim.html', 'trim.mjs', 'vendor/video-trim.mjs', 'vendor/whole-picture.mjs', 'vendor/place.mjs']) {
			const pin = manifest.hostFiles.find((h) => h.path === reqPath);
			assert.ok(pin, `manifest.hostFiles must pin ${reqPath}`);
			const diskBytes = readFileSync(join(fakeIos, 'JPEGXL', 'EngineWeb', reqPath));
			assert.equal(diskBytes.length, pin.bytes);
			assert.equal(sha256Hex(diskBytes), pin.sha256);
		}
		const sourceVideoTrim = readFileSync(resolve(here, '..', 'family', 'video-trim.mjs'));
		assert.equal(
			manifest.hostFiles.find((h) => h.path === 'vendor/video-trim.mjs').sha256,
			sha256Hex(sourceVideoTrim),
		);
		const xcconfigText = readFileSync(join(fakeIos, 'build-version.xcconfig'), 'utf8');
		assert.match(xcconfigText, /RAPIER_MARKETING_VERSION = 9\.0\.0/);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
});
