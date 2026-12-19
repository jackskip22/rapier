// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const ROOT = resolve(process.env.RAPIER_TEST_SOURCE_ROOT || defaultRoot);
const read = rel => readFileSync(join(ROOT, rel), 'utf8');

test('obsidian-his-rules 1: both Obsidian plugins keep fundingUrl https://buymeacoffee.com/rapier in their listing while every feature stays free', () => {
  const jxlManifest = JSON.parse(read('repo/jxl-obsidian/manifest.json'));
  const vsManifest = JSON.parse(read('apps/video-shrinker/obsidian/manifest.json'));
  assert.equal(jxlManifest.fundingUrl, 'https://buymeacoffee.com/rapier');
  assert.equal(vsManifest.fundingUrl, 'https://buymeacoffee.com/rapier');
});

test('obsidian-his-rules 2: in Obsidian everything is free always — Video Shrinker unlocks every Pro feature with nothing to buy and JPEG XL has zero paid gates', () => {
  const vsBridge = read('apps/video-shrinker/obsidian/src/bridge.ts');
  const vsStrip = read('apps/video-shrinker/obsidian/strip.mjs');
  const vsMain = read('apps/video-shrinker/obsidian/src/main.ts');
  const jxlMain = read('repo/jxl-obsidian/src/main.ts');
  assert.match(vsBridge + '\n' + vsStrip, /unlocked|free/i, 'Video Shrinker Obsidian host unlocks all Pro features');
  assert.doesNotMatch(vsMain, /buy\s*pro|unlock\s*pro|checkout|stripe/i);
  assert.doesNotMatch(jxlMain, /buy\s*pro|unlock\s*pro|pro-sheet|checkout|stripe/i);
});

test('obsidian-his-rules 3: JPEG XL for Obsidian is fully Obsidian-native while Video Shrinker for Obsidian keeps Rapier/Opus design language on its app modal', () => {
  const jxlMain = read('repo/jxl-obsidian/src/main.ts');
  const jxlCss = read('repo/jxl-obsidian/styles.css');
  assert.match(jxlMain, /extends\s+PluginSettingTab/);
  assert.match(jxlMain, /getSettingDefinitions\s*\(/);
  assert.match(jxlMain, /new\s+ButtonComponent\s*\(/);
  assert.match(jxlMain, /extends\s+Modal/);
  assert.doesNotMatch(jxlCss, /theme-switcher|onoff-btn|pro-sheet|--rapier-/);

  const vsMain = read('apps/video-shrinker/obsidian/src/main.ts');
  assert.match(vsMain, /rapier-look/, 'Video Shrinker modal carries Rapier/Opus design language');
});

test('obsidian-his-rules 4: JPEG XL Quality applies to every picture including screenshots (text kept exact via jpegxl/max) with attached lossless screenshot sub-toggle right under Quality', () => {
  const jxlMain = read('repo/jxl-obsidian/src/main.ts');
  const jxlCss = read('repo/jxl-obsidian/styles.css');
  const engineTs = read('repo/jxl-obsidian/src/core/engine.ts');
  assert.match(engineTs, /from\s+['"]jpegxl\/max['"]/);
  assert.match(jxlMain, /Text in pictures is always kept exact/);
  assert.match(jxlMain, /Screenshots and diagrams stay lossless with any quality level selected\.?/);
  assert.match(jxlMain, /jxl-sub-setting/);
  assert.match(jxlCss, /\.jxl-sub-setting[^{]*\{[^}]*border-top:\s*none/s);
});

test('obsidian-his-rules 5: Remove originals / Replace original starts off for new installs in both Obsidian plugins', () => {
  const jxlMain = read('repo/jxl-obsidian/src/main.ts');
  const vsNames = read('apps/video-shrinker/obsidian/src/names.ts');
  assert.match(jxlMain, /function\s+normalizeSettings\([\s\S]*?removeOriginals:\s*r\.removeOriginals\s*===\s*true/);
  assert.match(vsNames, /DEFAULT_SETTINGS[^=]*=\s*Object\.freeze\(\{[^}]*replaceOriginal:\s*false/s);
});

test('obsidian-his-rules 6: Video Shrinker page uses Rapier/Opus square switches (no iOS glass or rounded pill switch) while both plugins declare Obsidian-native settings', () => {
  const shrinkerHtml = read('apps/video-shrinker/shrinker.html');
  assert.doesNotMatch(shrinkerHtml, /\.toggle-slider\s*\{[^}]*border-radius:\s*(?:999|99|50%|1\d|2\d)/s, 'No rounded pill toggle-slider');
  assert.doesNotMatch(shrinkerHtml, /liquid-glass/i);
  const jxlMain = read('repo/jxl-obsidian/src/main.ts');
  const vsMain = read('apps/video-shrinker/obsidian/src/main.ts');
  assert.match(jxlMain, /getSettingDefinitions\s*\(/);
  assert.match(vsMain, /getSettingDefinitions\s*\(/);
});

test('obsidian-his-rules 7: both Obsidian plugins link to each other, Video Shrinker everywhere offers animated JXL powered by rapier-jxl, and Opus Converter everywhere shows powered by Video Shrinker on video', () => {
  assert.match(read('repo/jxl-obsidian/README.md'), /https:\/\/obsidian\.md\/plugins\?id=video-shrinker/);
  assert.match(read('apps/video-shrinker/obsidian/README.md'), /https:\/\/obsidian\.md\/plugins\?id=jpeg-xl/);

  const shrinkerHtml = read('apps/video-shrinker/shrinker.html');
  assert.match(shrinkerHtml, /powered by/i);
  assert.match(shrinkerHtml, /rapier-jxl/);
  assert.match(shrinkerHtml, /https:\/\/rapier\.website\/jxl/);

  assert.match(read('apps/opus-converter/Opus.html'), /powered by[\s\S]{0,160}Video Shrinker/i);
});
