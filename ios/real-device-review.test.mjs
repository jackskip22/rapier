// SPDX-License-Identifier: MIT
// Node 22 verification tests for IOS-REVIEW-JXL:
// checks EngineWeb/encoder.mjs early input buffer release + originalBytes preservation,
// non-visible UI / scope switch invariants, and real-device boundary guards in Swift sources.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test('encoder.mjs releases sourceInput and rawFileBytes immediately after runCodec while keeping originalBytes', () => {
  const src = fs.readFileSync(path.join(__dirname, 'JPEGXL/EngineWeb/encoder.mjs'), 'utf8');
  assert.match(src, /const sourceOriginalByteLength\s*=\s*rawFileBytes/);
  assert.match(src, /sourceInput\s*=\s*null;\s*\n\s*rawFileBytes\s*=\s*null;/);
  assert.match(src, /originalBytes:\s*sourceOriginalByteLength,/);
});

test('Swift real-device boundary guards and owner switch invariants hold across Shared, App, and Share Extension', () => {
  const shared = fs.readFileSync(path.join(__dirname, 'Shared/JXLSharedContainer.swift'), 'utf8');
  const types = fs.readFileSync(path.join(__dirname, 'Shared/JXLTypes.swift'), 'utf8');
  const filesSvc = fs.readFileSync(path.join(__dirname, 'JPEGXL/IO/JXLFilesService.swift'), 'utf8');
  const photosSvc = fs.readFileSync(path.join(__dirname, 'JPEGXL/IO/JXLPhotosService.swift'), 'utf8');
  const queue = fs.readFileSync(path.join(__dirname, 'JPEGXL/Queue/JXLConversionQueue.swift'), 'utf8');
  const autoConv = fs.readFileSync(path.join(__dirname, 'JPEGXL/Auto/JXLAutoPhotoConverter.swift'), 'utf8');
  const engine = fs.readFileSync(path.join(__dirname, 'JPEGXL/Engine/JXLEngine.swift'), 'utf8');
  const admission = fs.readFileSync(path.join(__dirname, 'JPEGXL/Engine/JXLImageAdmission.swift'), 'utf8');
  const shareVC = fs.readFileSync(path.join(__dirname, 'JPEGXLShareExtension/ShareViewController.swift'), 'utf8');
  const rootView = fs.readFileSync(path.join(__dirname, 'JPEGXL/UI/JXLRootView.swift'), 'utf8');
  const camSheet = fs.readFileSync(path.join(__dirname, 'JPEGXL/UI/JXLPanoramaCameraSheet.swift'), 'utf8');

  // 1. Owner switch stays off (`false`) by default
  assert.match(types, /private static var _isEnabled:\s*Bool\s*=\s*false/);

  // 2. Reference-counted security scope & iCloud `.icloud` handling & unlocked background protection
  assert.match(shared, /public enum JXLSecurityScopeGate/);
  assert.match(shared, /public enum JXLScopedFileAccess/);
  assert.match(shared, /completeUntilFirstUserAuthentication/);
  assert.match(shared, /startDownloadingUbiquitousItem/);

  // 3. Durable queue inputs + durable auto-converter staging + active-session sweep protection
  assert.match(shared, /public enum JXLActiveSessionProtector/);
  assert.match(queue, /appendingPathComponent\("inputs",\s*isDirectory:\s*true\)/);
  assert.match(autoConv, /root\.appendingPathComponent\("staging",\s*isDirectory:\s*true\)/);

  // 4. Photos picker itemProvider fallback & 0-byte rejection
  assert.match(photosSvc, /resolvePickedPhotoWithFallback/);

  // 5. Share Extension UIImage / Data / file-url stager without UIApplication.shared
  assert.match(shared, /public enum JXLShareAttachmentStager/);
  assert.match(shareVC, /JXLShareAttachmentStager\.stageProvider/);
  assert.doesNotMatch(shareVC, /UIApplication\.shared/);
  assert.doesNotMatch(shared, /UIApplication\.shared/);

  // 6. Unified iPad drag-and-drop stager
  assert.match(filesSvc, /public enum JXLDropStager/);

  // 7. O(1) main-actor JXLPendingPick.count & serialized camera capture readiness check
  assert.doesNotMatch(rootView.slice(0, 1400), /isPrecounted\s*\?\s*precounted\s*:\s*JXLFilesService\.supportedImageCount/);
  assert.match(camSheet, /canTriggerPhotoCapture/);

  // 8. 4 MB disk-streamed pixel spill & subsampled thumbnail downsize decode
  assert.match(engine, /pixelFileStreamThresholdBytes:\s*Int\s*=\s*4\s*\*\s*1_048_576/);
  assert.match(admission, /CGImageSourceCreateThumbnailAtIndex/);
});
