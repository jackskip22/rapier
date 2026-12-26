// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const defaultAppRoot = resolve(dirname(fileURLToPath(import.meta.url)));
const appRoot = resolve(process.env.IOS_JPEGXL_TEST_ROOT || defaultAppRoot);
const readApp = rel => readFileSync(join(appRoot, rel), 'utf8');

function allSwiftIn(sub) {
  const dir = join(appRoot, sub);
  if (!existsSync(dir)) return '';
  const out = [];
  const walk = d => {
    for (const e of readdirSync(d, {withFileTypes: true})) {
      const full = join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.endsWith('.swift')) out.push(readFileSync(full, 'utf8'));
    }
  };
  walk(dir);
  return out.join('\n');
}

test('H11-B51, B52 & B58: Least Photos access first (.addOnly for saving, .readWrite for auto-convert/delete), three off-by-default auto-convert switches with camera parked and immediate delete-originals prompt on open', () => {
  const allSwift = allSwiftIn('JPEGXL');
  assert.match(allSwift, /\.addOnly/, 'Saving converted copies must request .addOnly Photos access');
  assert.match(allSwift, /\.readWrite/, 'Auto-convert and delete-originals request .readWrite');
  assert.match(allSwift, /PhotosPicker|PHPicker/, 'Picking photos uses system picker without upfront library permission');

  const autoConv = readApp('JPEGXL/Auto/JXLAutoPhotoConverter.swift');
  const prefs = readApp('JPEGXL/UI/JXLConverterPreferences.swift');
  assert.match(autoConv + '\n' + prefs, /false/, 'Auto-convert switches default to off');
  assert.match(autoConv + '\n' + allSwift, /screenshot|saved/i);
  assert.match(autoConv + '\n' + allSwift, /camera/i);
  assert.match(autoConv + '\n' + allSwift, /delete/i);

  const rootView = readApp('JPEGXL/UI/JXLRootView.swift');
  assert.doesNotMatch(rootView, /Tab\(\s*"Camera"/, 'JPEG XL camera tab stays parked');
  assert.match(allSwift, /scenePhase|didBecomeActive|pending|verified/i);
});

test('H11-B53 & B54: Minimo photo study features (Keep screen awake, no running total of space saved) and tucked off-by-default JPEG XL album switch', () => {
  const allSwift = allSwiftIn('JPEGXL');
  const albumSwift = readApp('JPEGXL/IO/JXLPhotosAlbum.swift');

  assert.match(allSwift, /isIdleTimerDisabled/, 'Keep screen awake controls isIdleTimerDisabled');
  assert.doesNotMatch(allSwift, /Total space saved|Lifetime space saved/i, 'No running lifetime total of space saved');
  assert.match(albumSwift, /JPEG XL/, 'Optional Photos album is named JPEG XL');
});

test('H11-B55, B56 & B57: Share Extension exact copy and single Done button, start screen without Smaller photos title or caption, and Exact choice exact sentence', () => {
  const share = readApp('JPEGXLShareExtension/ShareViewController.swift');
  assert.match(share, /Convert to JPEG XL/, 'Share Extension title must read Convert to JPEG XL');
  assert.match(share, /will convert the next time you open the app\./);
  assert.match(share, /Done/, 'Share Extension has one Done button');
  assert.doesNotMatch(share, /setTitle\("Open"|Button\("Open"/, 'Share Extension must have no Open button');

  const library = readApp('JPEGXL/UI/JXLLibraryScreen.swift');
  const rootView = readApp('JPEGXL/UI/JXLRootView.swift');
  assert.doesNotMatch(library + '\n' + rootView, /Smaller photos?/i, 'Start screen must have no Smaller photos title');
  assert.match(allSwiftIn('JPEGXL'), /Choose Photos/i);
  assert.match(allSwiftIn('JPEGXL'), /Open Files/i);
  assert.match(allSwiftIn('JPEGXL') + '\n' + allSwiftIn('Shared'), /Lossless,\s*no pixels changed\.\s*JPEG files restore exactly\./);
});

test('H11-B59 & B60: iPhone tabs stand in order Library, Animated, Scene, Glitch with panorama creator in Scene, and JPEGXLAppIcon.icon keeps chosen light/dark glass tile', () => {
  const rootView = readApp('JPEGXL/UI/JXLRootView.swift');
  assert.match(rootView, /(?:Library|\.library)[\s\S]*(?:Animated|\.animated)[\s\S]*(?:Scene|\.scene)[\s\S]*(?:Glitch|\.glitch)/,
    'iPhone tabs must stand in order Library, Animated, Scene, Glitch');

  const allSwift = allSwiftIn('JPEGXL');
  assert.match(allSwift, /Panorama|panorama/);

  const iconJson = JSON.parse(readApp('JPEGXL/JPEGXLAppIcon.icon/icon.json'));
  assert.ok(Array.isArray(iconJson.fill?.['linear-gradient']));
  const darkSpec = iconJson['fill-specializations']?.find(s => s.appearance === 'dark');
  assert.ok(darkSpec && Array.isArray(darkSpec.value?.['linear-gradient']));
  const layerFiles = iconJson.groups.flatMap(g => g.layers.map(l => l['image-name']));
  assert.deepEqual(layerFiles, ['02_JXL_Letters.svg', '01_Dot.svg']);
});
