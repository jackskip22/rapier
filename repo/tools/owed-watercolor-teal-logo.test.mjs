// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {decodePng} from './water-look.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readBytes = rel => readFileSync(resolve(repoRoot, rel));

function inspectTealLogo(img, label) {
	let painted = 0;
	let tealFamily = 0;
	let deepTeal = 0;
	let mintLight = 0;
	for (let i = 0; i < img.width * img.height; i++) {
		const r = img.data[i * 4];
		const g = img.data[i * 4 + 1];
		const b = img.data[i * 4 + 2];
		const a = img.data[i * 4 + 3];
		if (a < 32) continue;
		if (r > 230 && g > 215 && b > 185) continue;
		painted++;
		if (g > r + 15 && b > r + 15) {
			tealFamily++;
			if (g < 145) deepTeal++;
			if (g >= 155) mintLight++;
		}
	}
	assert.ok(painted > 100, `${label}: expected painted glyph pixels, got ${painted}`);
	const share = tealFamily / painted;
	assert.ok(share >= 0.85, `${label}: expected >=85% teal-to-mint painted pixels, got ${(share * 100).toFixed(1)}%`);
	assert.ok(deepTeal > 0, `${label}: expected deep teal shadow pixels`);
	assert.ok(mintLight > 0, `${label}: expected mint highlight pixels`);
}

test('approved deep-teal-to-mint Watercolor logo ships across iOS, Windows (.ico + MSIX), and Android mipmaps', () => {
	const iosIcon = decodePng(readBytes('ios/AppIcon-1024.png'));
	assert.equal(iosIcon.width, 1024);
	assert.equal(iosIcon.height, 1024);
	inspectTealLogo(iosIcon, 'ios/AppIcon-1024.png');

	const winPng = decodePng(readBytes('windows/msix/watercolor/icon-512.png'));
	assert.equal(winPng.width, 512);
	assert.equal(winPng.height, 512);
	inspectTealLogo(winPng, 'windows/msix/watercolor/icon-512.png');
	const msixSh = readFileSync(resolve(repoRoot, 'windows/open-build/msix.sh'), 'utf8');
	assert.match(msixSh, /watercolor\)\s*manifest=windows\/msix\/watercolor\/AppxManifest\.xml;\s*stem=Watercolor;\s*icon=windows\/msix\/watercolor\/icon-512\.png/);

	const rcText = readFileSync(resolve(repoRoot, 'windows/rapier.rc'), 'utf8');
	assert.match(rcText, /RAPIER_ICON\s+ICON\s+"watercolor\.ico"/);
	const ico = readBytes('windows/watercolor.ico');
	assert.equal(ico.readUInt16LE(0), 0);
	assert.equal(ico.readUInt16LE(2), 1);
	const entryCount = ico.readUInt16LE(4);
	assert.ok(entryCount >= 6, `windows/watercolor.ico carries multi-size frames (${entryCount})`);
	let checked256 = false;
	for (let i = 0; i < entryCount; i++) {
		const off = 6 + i * 16;
		const w = ico[off] || 256;
		const size = ico.readUInt32LE(off + 8);
		const dataOff = ico.readUInt32LE(off + 12);
		const slice = ico.subarray(dataOff, dataOff + size);
		assert.equal(slice[0], 0x89, `watercolor.ico frame ${w}px is PNG`);
		if (w >= 64) {
			inspectTealLogo(decodePng(slice), `windows/watercolor.ico@${w}px`);
			if (w === 256) checked256 = true;
		}
	}
	assert.equal(checked256, true, 'windows/watercolor.ico includes 256x256 frame');

	const bgXml = readFileSync(resolve(repoRoot, 'android/app/src/watercolor/res/values/ic_launcher_background.xml'), 'utf8');
	assert.match(bgXml, /#FDECD3/i);
	for (const density of ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']) {
		const rel = `android/app/src/watercolor/res/mipmap-${density}/ic_launcher_foreground.png`;
		inspectTealLogo(decodePng(readBytes(rel)), rel);
	}
});
