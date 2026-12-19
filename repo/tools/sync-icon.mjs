// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, writeFile, mkdir, copyFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {decodePng, encodePng, pngToRgba} from './jxl-gate/png.mjs';

export const ORANGE = Object.freeze([0xFC, 0x7C, 0x1E]);
export const DENSITIES = Object.freeze(['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']);
const repo = fileURLToPath(new URL('..', import.meta.url));
export const MAIN_RES = join(repo, 'android/app/src/main/res');
export const SYNC_RES = join(repo, 'android-sync/src/main/res');

export function orangeFor([r, g, b, a]) {
  if (a === 0) return [r, g, b, a];
  if (r !== g || g !== b) throw new Error('Rapier\'s icon has a colored pixel (' + [r, g, b] + '): only black, white and the grays between are mapped');
  const t = r / 255;
  return [...ORANGE.map(c => Math.round(t * 255 + (1 - t) * c)), a];
}

export async function readRgba(path) {
  const png = decodePng(await readFile(path));
  if (png.depth !== 8) throw new Error(path + ': only 8-bit icons are mapped');
  return {width: png.width, height: png.height, data: pngToRgba(png)};
}

export const SYNC_ADAPTIVE = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/rapier_sync_launcher_orange" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
    <monochrome android:drawable="@mipmap/ic_launcher_glyph" />
</adaptive-icon>
`;
export const SYNC_COLOURS = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="rapier_sync_launcher_orange">#FC7C1E</color>
</resources>
`;

async function write() {
  for (const density of DENSITIES) {
    const dir = join(SYNC_RES, 'mipmap-' + density); await mkdir(dir, {recursive: true});
    const main = await readRgba(join(MAIN_RES, 'mipmap-' + density, 'ic_launcher_foreground.png'));
    const out = new Uint8Array(main.data.length);
    for (let i = 0; i < out.length; i += 4) out.set(orangeFor(main.data.subarray(i, i + 4)), i);
    await writeFile(join(dir, 'ic_launcher_foreground.png'), encodePng({data: out, width: main.width, height: main.height}));
    await copyFile(join(MAIN_RES, 'mipmap-' + density, 'ic_launcher_glyph.png'), join(dir, 'ic_launcher_glyph.png'));
  }
  await mkdir(join(SYNC_RES, 'mipmap-anydpi-v26'), {recursive: true});
  await writeFile(join(SYNC_RES, 'mipmap-anydpi-v26', 'ic_launcher.xml'), SYNC_ADAPTIVE);
  await mkdir(join(SYNC_RES, 'values'), {recursive: true});
  await writeFile(join(SYNC_RES, 'values', 'launcher_icon_colours.xml'), SYNC_COLOURS);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await write();
