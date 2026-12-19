// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {inflateSync} from 'node:zlib';

const defaultRepoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(process.env.RAPIER_TEST_REPO_ROOT || defaultRepoRoot);
const readRepo = rel => readFileSync(join(repoRoot, rel), 'utf8');
const readRepoBytes = rel => readFileSync(join(repoRoot, rel));
const importRepo = rel => import(pathToFileURL(join(repoRoot, rel)).href + '?t=' + Date.now() + Math.random());

function decodePngGlyphRuns(buf) {
	assert.deepEqual([...buf.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], 'valid PNG signature');
	let pos = 8, w = 0, h = 0, ct = 0;
	const idatParts = [];
	while (pos < buf.length) {
		const len = buf.readUInt32BE(pos);
		const type = buf.subarray(pos + 4, pos + 8).toString('ascii');
		const chunk = buf.subarray(pos + 8, pos + 8 + len);
		pos += 12 + len;
		if (type === 'IHDR') {
			w = chunk.readUInt32BE(0);
			h = chunk.readUInt32BE(4);
			const bd = chunk[8];
			ct = chunk[9];
			assert.equal(bd, 8, 'expected 8-bit PNG');
		} else if (type === 'IDAT') {
			idatParts.push(chunk);
		}
	}
	const bpp = ct === 2 ? 3 : ct === 6 ? 4 : 0;
	assert.ok(bpp > 0, `unsupported PNG color type ${ct}`);
	const raw = inflateSync(Buffer.concat(idatParts));
	const stride = 1 + w * bpp;
	const rows = [];
	let prev = new Uint8Array(w * bpp);
	for (let y = 0; y < h; y++) {
		const filter = raw[y * stride];
		const cur = new Uint8Array(raw.subarray(y * stride + 1, (y + 1) * stride));
		if (filter === 1) {
			for (let i = bpp; i < cur.length; i++) cur[i] = (cur[i] + cur[i - bpp]) & 0xff;
		} else if (filter === 2) {
			for (let i = 0; i < cur.length; i++) cur[i] = (cur[i] + prev[i]) & 0xff;
		} else if (filter === 3) {
			for (let i = 0; i < cur.length; i++) {
				const a = i >= bpp ? cur[i - bpp] : 0;
				cur[i] = (cur[i] + ((a + prev[i]) >> 1)) & 0xff;
			}
		} else if (filter === 4) {
			for (let i = 0; i < cur.length; i++) {
				const a = i >= bpp ? cur[i - bpp] : 0;
				const b = prev[i];
				const c = i >= bpp ? prev[i - bpp] : 0;
				const p = a + b - c;
				const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
				const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
				cur[i] = (cur[i] + pr) & 0xff;
			}
		}
		prev = cur;
		rows.push(cur);
	}
	const y0 = Math.floor(h * 0.34), y1 = Math.floor(h * 0.66);
	const xBg = Math.max(2, Math.floor(w * 0.02));
	const xPad = Math.max(2, Math.floor(w * 0.03));
	const fg = new Array(w).fill(false);
	for (let y = y0; y < y1; y++) {
		const row = rows[y];
		const bg = row[xBg * bpp] + row[xBg * bpp + 1] + row[xBg * bpp + 2];
		for (let x = xPad; x < w - xPad; x++) {
			const px = row[x * bpp] + row[x * bpp + 1] + row[x * bpp + 2];
			if (Math.abs(px - bg) > 120) fg[x] = true;
		}
	}
	const runs = [];
	let inRun = false, start = 0;
	for (let x = 0; x < w; x++) {
		if (fg[x] && !inRun) { inRun = true; start = x; }
		else if (!fg[x] && inRun) { inRun = false; runs.push({start, end: x - 1, width: x - start}); }
	}
	if (inRun) runs.push({start, end: w - 1, width: w - start});
	return {width: w, height: h, runs};
}

test('every shipped JPEG XL app logo (iOS Icon Composer SVGs, Windows PNG, Windows ICO, and VS Code extension icon.png) ships final .JXL geometry', () => {
	const dotSvg = readRepo('ios-jpegxl/JPEGXL/JPEGXLAppIcon.icon/Assets/01_Dot.svg');
	const lettersSvg = readRepo('ios-jpegxl/JPEGXL/JPEGXLAppIcon.icon/Assets/02_JXL_Letters.svg');
	const xsOf = d => [...d.matchAll(/[ML]\s*([\d.]+)\s+[\d.]+|A\s*[\d.]+\s+[\d.]+\s+\d+\s+\d+\s+\d+\s+([\d.]+)\s+[\d.]+/g)]
		.map(m => Number(m[1] ?? m[2]));
	const dotXs = xsOf(dotSvg.match(/id="glyph-dot"[^>]*d="([^"]+)"/)[1]);
	const jXs = xsOf(lettersSvg.match(/id="glyph-J"[^>]*d="([^"]+)"/)[1]);
	const xXs = xsOf(lettersSvg.match(/id="glyph-X"[^>]*d="([^"]+)"/)[1]);
	const lXs = xsOf(lettersSvg.match(/id="glyph-L"[^>]*d="([^"]+)"/)[1]);
	assert.ok(Math.max(...dotXs) < Math.min(...jXs));
	assert.ok(Math.abs((Math.min(...xXs) + Math.max(...xXs)) / 2 - 512) < 0.05);
	const lSvgW = Math.max(...lXs) - Math.min(...lXs), xSvgW = Math.max(...xXs) - Math.min(...xXs);
	assert.equal(Math.round(lSvgW), 209);
	assert.ok(lSvgW < xSvgW);

	const winPng = decodePngGlyphRuns(readRepoBytes('windows/converter/icon.png'));
	assert.equal(winPng.width, 1024);
	assert.equal(winPng.runs.length, 4);
	assert.ok(Math.abs((winPng.runs[2].start + winPng.runs[2].end) / 2 - 511.5) <= 1);
	assert.equal(winPng.runs[3].width, 209);
	assert.ok(winPng.runs[3].width < winPng.runs[2].width);

	const ico = readRepoBytes('windows/jpegxl.ico');
	const count = ico.readUInt16LE(4);
	const lastIdx = count - 1;
	const icoSize = ico.readUInt32LE(6 + lastIdx * 16 + 8);
	const icoOff = ico.readUInt32LE(6 + lastIdx * 16 + 12);
	const icoPng = decodePngGlyphRuns(ico.subarray(icoOff, icoOff + icoSize));
	assert.equal(icoPng.width, 256);
	assert.equal(icoPng.runs.length, 4);
	assert.ok(Math.abs((icoPng.runs[2].start + icoPng.runs[2].end) / 2 - 127.5) <= 1);
	assert.ok(icoPng.runs[3].width < icoPng.runs[2].width);

	const vsPng = decodePngGlyphRuns(readRepoBytes('jxl-vscode/icon.png'));
	assert.equal(vsPng.width, 128);
	assert.equal(vsPng.runs.length, 4, `jxl-vscode/icon.png must carry all 4 .JXL glyphs (got ${JSON.stringify(vsPng.runs)})`);
	const [vDot, vJ, vX, vL] = vsPng.runs;
	assert.ok(vDot.end < vJ.start && vJ.end < vX.start && vX.end < vL.start);
	assert.ok(Math.abs((vX.start + vX.end) / 2 - 63.5) <= 1, `VS Code icon X must sit dead centre at 63.5 (got ${(vX.start + vX.end) / 2})`);
	assert.ok(vL.width >= 25 && vL.width < vX.width, `VS Code icon L (${vL.width}) must reflect +31px foot while staying narrower than X (${vX.width})`);
});

test('every JPEG XL picture setting offers High 90, Very high 95, Lossless 100 (never a number slider), and Obsidian places its screenshot sub-toggle directly under Quality', async () => {
	const choices = await importRepo('jxl/choices.mjs');
	assert.deepEqual(choices.QUALITY, {high: 90, veryhigh: 95, lossless: 100});

	const vsPkg = JSON.parse(readRepo('jxl-vscode/package.json'));
	const vsQ = vsPkg.contributes.configuration.properties['jxl.quality'];
	assert.deepEqual(vsQ.enum, [90, 95, 100]);
	assert.deepEqual(vsQ.enumItemLabels, ['High', 'Very high', 'Lossless']);
	assert.equal(vsQ.default, 90);

	const iosPrefs = readRepo('ios-jpegxl/JPEGXL/UI/JXLConverterPreferences.swift');
	const iosSheet = readRepo('ios-jpegxl/JPEGXL/UI/JXLConvertSheet.swift');
	assert.match(iosPrefs, /case high = 90[\s\S]*case veryHigh = 95[\s\S]*case lossless = 100/);
	assert.match(iosSheet, /Picker\([\s\S]*"Quality"/);
	assert.doesNotMatch(iosSheet, /Slider\([^)]*quality/i);

	const obsMain = readRepo('jxl-obsidian/src/main.ts');
	const obsCss = readRepo('jxl-obsidian/styles.css');
	const settingsSlice = obsMain.slice(obsMain.indexOf('class JxlSettingTab'));
	const qPos = settingsSlice.indexOf("name: 'Quality'");
	const subPos = settingsSlice.indexOf('Screenshots and diagrams stay lossless with any quality level selected.');
	const effortPos = settingsSlice.indexOf("name: 'Effort'");
	assert.ok(qPos > 0 && subPos > qPos && effortPos > subPos);
	const qualityBlock = settingsSlice.slice(qPos, effortPos);
	assert.doesNotMatch(qualityBlock, /addSlider|type:\s*['"]slider['"]|type=["']range["']/);
	const optMatch = qualityBlock.match(/control:\s*\{\s*type:\s*'dropdown',\s*key:\s*'quality',\s*options:\s*\{([^}]+)\}\s*\}/);
	assert.ok(optMatch, 'Obsidian Quality uses a dropdown');
	const parsedOpts = Object.fromEntries([...optMatch[1].matchAll(/'(\d+)':\s*'([^']+)'/g)].map(([, k, v]) => [k, v]));
	assert.deepEqual(parsedOpts, {'90': 'High', '95': 'Very high', '100': 'Lossless'});
	assert.match(qualityBlock, /addClass\('jxl-sub-setting'\)/);
	assert.match(obsCss, /\.jxl-sub-setting[\s\S]*padding-inline-start/);
	assert.match(obsCss, /:has\(\+\s*\.jxl-sub-setting\)[\s\S]*border-bottom:\s*(?:0|none)/);

	const drawJs = readRepo('draw/draw.js');
	assert.match(drawJs, /qualityChoice\('lossless',\s*'Lossless'\)\s*\+\s*qualityChoice\('veryhigh',\s*'Very high'\)\s*\+\s*qualityChoice\('high',\s*'High'\)/);
	assert.doesNotMatch(drawJs, /type=["']range["'][^>]*jxlQuality/);
});

test('cross-app JPEG XL parity tests exist per app and the official store badges are in the products table', async () => {
	for (const rel of [
		'jxl/owed-converter-rules.test.mjs',
		'windows/converter/feature-parity.test.mjs',
		'ios-jpegxl/converter-controls.test.mjs',
		'jxl-obsidian/test/owed-decisions.test.mjs',
	]) {
		assert.equal(existsSync(join(repoRoot, rel)), true, `per-app parity suite must exist at repo/${rel}`);
	}

	const products = await importRepo('family/products.mjs');

	for (const store of ['android', 'windows', 'ios']) {
		assert.ok(products.STORE_BADGES[store]?.src.startsWith('data:image/'));
	}
});
