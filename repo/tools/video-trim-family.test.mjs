// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  VIDEO_RESOLUTIONS,
  VIDEO_TRIM_STEPS,
  defaultVideoResolution,
  videoDimensions,
  formatTrimTimeMs,
  parseTrimTime,
  VIDEO_TRIM_HOST_CSS,
  openVideoTrim,
} from '../family/video-trim.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE_ROOT = path.resolve(HERE, '../..');

test('only repo/family/video-trim.mjs owns the video trim sheet and resolution bar markup', () => {
  const forbiddenMarkers = [
    'id="trim-overlay"',
    'id="trim-start-handle"',
    'id="trim-end-handle"',
    'id="trim-playhead"',
  ];

  const vsSrcDir = path.join(SOURCE_ROOT, 'apps/video-shrinker/src');
  for (const name of fs.readdirSync(vsSrcDir)) {
    const full = path.join(vsSrcDir, name);
    if (!fs.statSync(full).isFile()) continue;
    const text = fs.readFileSync(full, 'utf8');
    for (const marker of forbiddenMarkers) {
      assert(!text.includes(marker), `apps/video-shrinker/src/${name} must not carry its own copy of ${marker}`);
    }
    assert(!text.includes('id="resolution-bar"'), `apps/video-shrinker/src/${name} must not carry its own copy of #resolution-bar`);
  }

  const jxlDir = path.join(SOURCE_ROOT, 'repo/jxl');
  for (const name of fs.readdirSync(jxlDir)) {
    const full = path.join(jxlDir, name);
    if (!fs.statSync(full).isFile()) continue;
    const text = fs.readFileSync(full, 'utf8');
    for (const marker of forbiddenMarkers) {
      assert(!text.includes(marker), `repo/jxl/${name} must not carry its own copy of ${marker}`);
    }
  }

  const iosDir = path.join(SOURCE_ROOT, 'repo/ios-jpegxl');
  const skipDirs = new Set([
    'vendor',
    'jpegxl',
    'DemoLibrary',
    'Fixtures',
    'TestFixtures',
    'build',
    'DerivedData',
    'JPEGXL.xcodeproj',
    'JPEGXL.xcworkspace',
  ]);
  const walkIos = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skipDirs.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walkIos(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!['.swift', '.html', '.mjs', '.js', '.css', '.json', '.yml'].includes(ext)) continue;
      const rel = path.relative(SOURCE_ROOT, full);
      const text = fs.readFileSync(full, 'utf8');
      for (const marker of forbiddenMarkers) {
        assert(!text.includes(marker), `${rel} must not carry its own copy of ${marker}`);
      }
      assert(!text.includes('id="resolution-bar"'), `${rel} must not carry its own copy of #resolution-bar`);
    }
  };
  walkIos(iosDir);

  const stagedIosModule = path.join(iosDir, 'JPEGXL/EngineWeb/vendor/video-trim.mjs');
  if (fs.existsSync(stagedIosModule)) {
    const canonical = fs.readFileSync(path.join(SOURCE_ROOT, 'repo/family/video-trim.mjs'));
    const staged = fs.readFileSync(stagedIosModule);
    assert(canonical.equals(staged), 'staged iOS vendor/video-trim.mjs must match repo/family/video-trim.mjs byte-for-byte');
  }
});

test('openVideoTrim accepts both a Mediabunny Input and a File and returns trimmed span and output size', async () => {
  assert.deepEqual([...VIDEO_RESOLUTIONS], [360, 480, 720, 1080, 0]);
  assert.deepEqual([...VIDEO_TRIM_STEPS], [0.25, 0.5, 1, 5, 15]);
  assert.equal(defaultVideoResolution({ width: 1920, height: 1080 }), 720);
  assert.equal(defaultVideoResolution({ width: 640, height: 480 }), 0);
  assert.deepEqual(videoDimensions({ width: 1920, height: 1080 }, 480), { width: 854, height: 480 });
  assert.equal(formatTrimTimeMs(3.25), '00:00:03.250');
  assert.equal(parseTrimTime('00:00:03.250'), 3.25);

  const fakeMediabunnyInput = {
    async getPrimaryVideoTrack() {
      return {
        displayWidth: 1920,
        displayHeight: 1080,
        async computeDuration() {
          return 20;
        },
      };
    },
  };
  const fromInput = await openVideoTrim(fakeMediabunnyInput, {
    choice: { start: 2, end: 5, resolution: 480 },
  });
  assert.deepEqual(fromInput, {
    start: 2,
    end: 5,
    resolution: 480,
    width: 854,
    height: 480,
    duration: 20,
    sourceWidth: 1920,
    sourceHeight: 1080,
  });

  let disposed = 0;
  const mockM = {
    ALL_FORMATS: [],
    BlobSource: class { constructor(b) { this.blob = b; } },
    Input: class {
      async getPrimaryVideoTrack() {
        return {
          displayWidth: 1080,
          displayHeight: 1920,
          async computeDuration() { return 20; },
        };
      }
      dispose() { disposed++; }
    },
  };
  const file = new File([new Uint8Array(64)], 'vertical.mp4', { type: 'video/mp4' });
  const fromFile = await openVideoTrim(file, {
    mediabunny: mockM,
    choice: { start: 1.5, end: 4.5, resolution: 480 },
  });
  assert.equal(disposed, 1, 'temporary Mediabunny Input is disposed');
  assert.deepEqual(fromFile, {
    start: 1.5,
    end: 4.5,
    resolution: 480,
    width: 480,
    height: 854,
    duration: 20,
    sourceWidth: 1080,
    sourceHeight: 1920,
  });
});

test('website animation maker, Obsidian JXL plugin and iOS JPEG XL app use repo/family/video-trim.mjs with shrinker.video credit and carry no second trim sheet', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const makerJs = fs.readFileSync(path.join(repoRoot, 'jxl/maker.js'), 'utf8');
  assert.ok(!makerJs.includes('id="trim-overlay"'), 'maker.js must not carry #trim-overlay markup');
  assert.ok(!makerJs.includes('rapier-jxl-maker__clip'), 'maker.js must not carry bespoke clip trim box');
  assert.ok(makerJs.includes('openVideoTrim'), 'maker.js must invoke shared openVideoTrim');
  assert.ok(makerJs.includes('https://shrinker.video') && makerJs.includes('shrinker.video'), 'maker.js must credit shrinker.video');

  const partsMjs = fs.readFileSync(path.join(repoRoot, 'tools/parts.mjs'), 'utf8');
  assert.ok(partsMjs.includes("RapierVideoTrim: 'family/video-trim.mjs'"), 'jxlcomplete part must export RapierVideoTrim from family/video-trim.mjs');

  const obsMain = fs.readFileSync(path.join(repoRoot, 'jxl-obsidian/src/main.ts'), 'utf8');
  assert.ok(!obsMain.includes('id="trim-overlay"'), 'jxl-obsidian must not carry a second trim sheet');
  assert.ok(obsMain.includes("from '../../family/video-trim.mjs'"), 'jxl-obsidian must import shared family/video-trim.mjs');
  assert.ok(obsMain.includes('https://shrinker.video') && obsMain.includes('shrinker.video'), 'jxl-obsidian must credit shrinker.video');

  const iosStage = fs.readFileSync(path.join(repoRoot, 'ios-jpegxl/stage-jxl.mjs'), 'utf8');
  assert.ok(iosStage.includes("'family', 'video-trim.mjs'"), 'ios-jpegxl/stage-jxl.mjs must stage shared family/video-trim.mjs');
  assert.ok(iosStage.includes("'vendor/video-trim.mjs'"), 'ios-jpegxl/stage-jxl.mjs must pin vendor/video-trim.mjs in manifest.json');

  const iosTrimJs = fs.readFileSync(path.join(repoRoot, 'ios-jpegxl/JPEGXL/EngineWeb/trim.mjs'), 'utf8');
  assert.ok(iosTrimJs.includes("from './vendor/video-trim.mjs'"), 'ios-jpegxl EngineWeb/trim.mjs must import staged vendor/video-trim.mjs');
  assert.ok(iosTrimJs.includes('openVideoTrim'), 'ios-jpegxl EngineWeb/trim.mjs must invoke shared openVideoTrim');
  assert.ok(
    iosTrimJs.includes('powered by ') && iosTrimJs.includes('shrinker.video') && iosTrimJs.includes('https://shrinker.video'),
    'ios-jpegxl EngineWeb/trim.mjs must credit powered by shrinker.video',
  );

  const iosScreen = fs.readFileSync(path.join(repoRoot, 'ios-jpegxl/JPEGXL/UI/JXLAnimationMakerScreen.swift'), 'utf8');
  assert.ok(!iosScreen.includes('struct JXLVideoClipSheet'), 'ios-jpegxl must not carry bespoke JXLVideoClipSheet');
  assert.ok(!iosScreen.includes('jxl-clip-add-frames'), 'ios-jpegxl must not carry bespoke clip sheet controls');
  assert.ok(iosScreen.includes('JXLVideoTrimSheet'), 'ios-jpegxl must open shared JXLVideoTrimSheet');
});

test('VIDEO_TRIM_HOST_CSS scopes every rule under .video-trim-host and keeps Video Shrinker button and input typography', () => {
  const plain = VIDEO_TRIM_HOST_CSS.replace(/@media[^{]+\{([\s\S]*?)\}\s*$/, '$1');
  const selectors = [...plain.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap(m => m[1].split(',').map(s => s.trim())).filter(Boolean);
  for (const sel of selectors) {
    assert.ok(sel.includes('.video-trim-host'), `host CSS selector must be scoped to .video-trim-host: ${sel}`);
  }
  const resetIdx = VIDEO_TRIM_HOST_CSS.indexOf('font:inherit');
  const timeIdx = VIDEO_TRIM_HOST_CSS.indexOf('.video-trim-host .time-input');
  const stepIdx = VIDEO_TRIM_HOST_CSS.indexOf('.video-trim-host .step-button');
  const nudgeIdx = VIDEO_TRIM_HOST_CSS.indexOf('.video-trim-host .nudge');
  assert.ok(resetIdx >= 0 && timeIdx > resetIdx && stepIdx > resetIdx && nudgeIdx > resetIdx,
    'scoped .time-input, .step-button, and .nudge must come after base font reset with higher specificity');
});
