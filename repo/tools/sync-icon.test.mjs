// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {DENSITIES, MAIN_RES, SYNC_RES, ORANGE, orangeFor, readRgba} from './sync-icon.mjs';

test('the mapping takes black to Cloudflare orange, keeps white and blends the grays between', () => {
  assert.deepEqual(orangeFor([0, 0, 0, 255]), [0xFC, 0x7C, 0x1E, 255]);
  assert.deepEqual(orangeFor([255, 255, 255, 255]), [255, 255, 255, 255]);
  assert.deepEqual(orangeFor([0, 0, 0, 0]), [0, 0, 0, 0]);
  assert.deepEqual(orangeFor([128, 128, 128, 255]), ORANGE.map(c => Math.round(128 / 255 * 255 + (1 - 128 / 255) * c)).concat(255));
});

test('every foreground pixel is Rapier\'s with black mapped to orange, at every density', async () => {
  for (const density of DENSITIES) {
    const main = await readRgba(join(MAIN_RES, 'mipmap-' + density, 'ic_launcher_foreground.png'));
    const file = join(SYNC_RES, 'mipmap-' + density, 'ic_launcher_foreground.png');
    assert.ok(existsSync(file), 'Rapier Sync has no ' + density + ' foreground');
    const sync = await readRgba(file);
    assert.deepEqual([sync.width, sync.height], [main.width, main.height], density + ' size');
    let differing = 0;
    for (let i = 0; i < main.data.length; i += 4) {
      const want = orangeFor(main.data.subarray(i, i + 4));
      if (want.some((v, k) => v !== sync.data[i + k])) differing++;
    }
    assert.equal(differing, 0, density + ': pixels that are not Rapier\'s with black mapped to orange');
  }
});

test('the monochrome glyph is Rapier\'s own, byte for byte', () => {
  for (const density of DENSITIES)
    assert.deepEqual(readFileSync(join(SYNC_RES, 'mipmap-' + density, 'ic_launcher_glyph.png')),
      readFileSync(join(MAIN_RES, 'mipmap-' + density, 'ic_launcher_glyph.png')), density);
});

test('the adaptive icon is Rapier\'s layers on an orange background, and Rapier Sync uses it', () => {
  const main = readFileSync(join(MAIN_RES, 'mipmap-anydpi-v26/ic_launcher.xml'), 'utf8');
  assert.match(main, /<background android:drawable="@android:color\/black" \/>/);
  const adaptive = readFileSync(join(SYNC_RES, 'mipmap-anydpi-v26/ic_launcher.xml'), 'utf8');
  assert.match(adaptive, /<background android:drawable="@color\/rapier_sync_launcher_orange" \/>/);
  assert.match(adaptive, /<foreground android:drawable="@mipmap\/ic_launcher_foreground" \/>/);
  assert.match(adaptive, /<monochrome android:drawable="@mipmap\/ic_launcher_glyph" \/>/);
  assert.match(readFileSync(join(SYNC_RES, 'values/launcher_icon_colours.xml'), 'utf8'), /<color name="rapier_sync_launcher_orange">#FC7C1E<\/color>/);
  const manifest = readFileSync(new URL('../android-sync/src/main/AndroidManifest.xml', import.meta.url), 'utf8');
  assert.match(manifest, /<application[^>]*android:icon="@mipmap\/ic_launcher"/);
  assert.match(manifest, /<application[^>]*android:roundIcon="@mipmap\/ic_launcher"/);
});
