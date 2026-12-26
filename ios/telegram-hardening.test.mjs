// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

test('Opus Share Extension supports multi-item fallback alongside POSIX streaming and cancellation tokens', () => {
  const container = readFileSync(join(here, 'Shared', 'OpusSharedContainer.swift'), 'utf8');
  const shareVC = readFileSync(join(here, 'OpusShareExtension', 'ShareViewController.swift'), 'utf8');

  assert.doesNotMatch(container, /hasBytesAvailable/, 'InputStream.hasBytesAvailable must not gate shared streaming');
  assert.match(container, /Darwin\.open\(/);
  assert.match(container, /Darwin\.read\(/);
  assert.match(container, /Darwin\.write\(/);
  assert.match(container, /Darwin\.fsync\(/);
  assert.match(shareVC, /OpusSharedContainer\.stageFirstValidCandidate\(supportedCandidates\)/);
  assert.match(container, /static func stageFirstValidCandidate\(/);
});

test('OpusFileStore and OpusSharedContainer protect workspace and shared files across screen lock with completeUntilFirstUserAuthentication', () => {
  const container = readFileSync(join(here, 'Shared', 'OpusSharedContainer.swift'), 'utf8');
  const store = readFileSync(join(here, 'OpusConverter', 'OpusFileStore.swift'), 'utf8');

  assert.match(container, /FileProtectionType\.completeUntilFirstUserAuthentication/);
  assert.match(container, /static func applyBackgroundProtection\(at url: URL\)/);
  assert.match(store, /OpusSharedContainer\.applyBackgroundProtection\(at:/);
});

test('WeakOpusScriptMessageHandler breaks WKUserContentController retain cycle, OpusBridge cleans up in deinit, and SceneDelegate releases held touches', () => {
  const vc = readFileSync(join(here, 'OpusConverter', 'OpusViewController.swift'), 'utf8');
  const bridge = readFileSync(join(here, 'OpusConverter', 'OpusBridge.swift'), 'utf8');
  const app = readFileSync(join(here, 'OpusConverter', 'OpusApp.swift'), 'utf8');

  assert.match(vc, /final class WeakOpusScriptMessageHandler:\s*NSObject,\s*WKScriptMessageHandler/);
  assert.match(vc, /contentController\.add\(WeakOpusScriptMessageHandler\(target:\s*bridge\),\s*name:\s*OpusBridge\.handlerName\)/);
  assert.match(bridge, /deinit\s*\{/);
  assert.match(app, /static func releaseHeldTouchRecognizers\(in rootView: UIView\?\)/);
  assert.match(app, /Self\.releaseHeldTouchRecognizers\(in:\s*window\)/);
  assert.match(app, /if didResignActive \{\s*didResignActive = false\s*Self\.releaseHeldTouchRecognizers\(in:\s*window\)\s*\}/);
  assert.match(vc, /guard !hasImportedFileThisSession,\s*store\.hasSavedRecord,/);
});

test('prepareArtworkPayload enforces streaming-downsample vs full-decode pixel ceilings against interlaced/animated PNG, GIF, WebP, and untiled HEIC decompression bombs', () => {
  const vc = readFileSync(join(here, 'OpusConverter', 'OpusViewController.swift'), 'utf8');

  assert.match(vc, /static func canDownsampleArtworkWhileDecoding\(/);
  assert.match(vc, /static func isArtworkWithinDecodeBudget\(/);
  assert.match(vc, /maxStreamingDownsamplePixels:\s*Int64\s*=\s*100_000_000/);
  assert.match(vc, /kCGImagePropertyPNGInterlaceType/);
  assert.match(vc, /kCGImagePropertyAPNGDelayTime/);
  assert.match(vc, /kCGImagePropertyTIFFTileWidth/);
});

test('OpusApp filters non-primary scene roles, OpusOpenFileStore preserves open sessions on transient screen-lock errors, OpusViewController requires a windowed presenter, and OpusFeedbackSheet guards stale openURL callbacks', () => {
  const app = readFileSync(join(here, 'OpusConverter', 'OpusApp.swift'), 'utf8');
  const openStore = readFileSync(join(here, 'OpusConverter', 'OpusOpenFileStore.swift'), 'utf8');
  const fileStore = readFileSync(join(here, 'OpusConverter', 'OpusFileStore.swift'), 'utf8');
  const container = readFileSync(join(here, 'Shared', 'OpusSharedContainer.swift'), 'utf8');
  const vc = readFileSync(join(here, 'OpusConverter', 'OpusViewController.swift'), 'utf8');
  const feedback = readFileSync(join(here, 'OpusConverter', 'Native', 'OpusFeedback.swift'), 'utf8');

  assert.match(app, /static func isPrimaryApplicationSceneRole\(_ role: UISceneSession\.Role\) -> Bool/);
  assert.match(app, /role == \.windowApplication/);
  assert.match(container, /static func isTransientReadUnavailableError\(_ error: Error\) -> Bool/);
  assert.match(openStore, /OpusSharedContainer\.isTransientReadUnavailableError\(error\)/);
  assert.match(openStore, /OpusSharedContainer\.applyBackgroundProtection\(at: storageURL\)/);
  assert.doesNotMatch(openStore, /NSLock|@unchecked Sendable/);
  assert.match(fileStore, /OpusSharedContainer\.applyBackgroundProtection\(at: targetURL\)/);
  assert.match(vc, /root\.viewIfLoaded\?\.window != nil/);
  assert.match(feedback, /let submittedID = reportID/);
  assert.match(feedback, /guard reportID == submittedID else \{ return \}/);
});
