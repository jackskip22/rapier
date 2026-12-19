// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {DENSITIES, MAIN_RES, SYNC_RES, ORANGE, orangeFor, readRgba} from './sync-icon.mjs';

test('Rapier Sync Android launcher icon uses Cloudflare orange #FC7C1E with Rapier glyph geometry across all densities', async () => {
	assert.deepEqual([...ORANGE], [0xFC, 0x7C, 0x1E]);
	assert.deepEqual(orangeFor([0, 0, 0, 255]), [0xFC, 0x7C, 0x1E, 255]);
	assert.deepEqual(orangeFor([255, 255, 255, 255]), [255, 255, 255, 255]);

	for (const density of DENSITIES) {
		const fgPath = join(SYNC_RES, 'mipmap-' + density, 'ic_launcher_foreground.png');
		const glyphPath = join(SYNC_RES, 'mipmap-' + density, 'ic_launcher_glyph.png');
		assert.ok(existsSync(fgPath) && existsSync(glyphPath), density);
		const fg = await readRgba(fgPath), glyph = await readRgba(glyphPath);
		assert.deepEqual([fg.width, fg.height], [glyph.width, glyph.height]);
		let sawOrange = 0, sawWhite = 0;
		for (let i = 0; i < fg.data.length; i += 4) {
			const [r, g, b, a] = fg.data.subarray(i, i + 4);
			if (a === 255 && r === 0xFC && g === 0x7C && b === 0x1E) sawOrange++;
			if (a === 255 && r === 255 && g === 255 && b === 255) sawWhite++;
			if (a === 255) {
				const t = (b - 0x1E) / (255 - 0x1E);
				assert.ok(t >= -0.02 && t <= 1.02);
				assert.ok(Math.abs(r - Math.round(0xFC + t * (255 - 0xFC))) <= 2);
				assert.ok(Math.abs(g - Math.round(0x7C + t * (255 - 0x7C))) <= 2);
			}
		}
		assert.ok(sawOrange > 100 && sawWhite > 50);
		const mainFg = join(MAIN_RES, 'mipmap-' + density, 'ic_launcher_foreground.png');
		if (existsSync(mainFg)) {
			const main = await readRgba(mainFg);
			for (let i = 0; i < main.data.length; i += 4) assert.deepEqual([...fg.data.subarray(i, i + 4)], orangeFor(main.data.subarray(i, i + 4)));
		}
	}
	assert.match(readFileSync(join(SYNC_RES, 'values/launcher_icon_colours.xml'), 'utf8'), /#FC7C1E/);
	assert.match(readFileSync(new URL('../android-sync/src/main/AndroidManifest.xml', import.meta.url), 'utf8'), /android:icon="@mipmap\/ic_launcher"/);
});
