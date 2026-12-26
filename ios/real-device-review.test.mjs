// SPDX-License-Identifier: MIT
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

  assert.match(types, /private static let enabledState = Mutex<Bool>\(true\)/);

  assert.match(shared, /public enum JXLSecurityScopeGate/);
  assert.match(shared, /public enum JXLScopedFileAccess/);
  assert.match(shared, /completeUntilFirstUserAuthentication/);
  assert.match(shared, /startDownloadingUbiquitousItem/);

  assert.match(shared, /public enum JXLActiveSessionProtector/);
  assert.match(queue, /appendingPathComponent\("inputs",\s*isDirectory:\s*true\)/);
  assert.match(autoConv, /root\.appendingPathComponent\("staging",\s*isDirectory:\s*true\)/);

  assert.match(photosSvc, /resolvePickedPhotoWithFallback/);

  assert.match(shared, /public enum JXLShareAttachmentStager/);
  assert.match(shareVC, /JXLShareAttachmentStager\.stageProvider/);
  assert.doesNotMatch(shareVC, /UIApplication\.shared/);
  assert.doesNotMatch(shared, /UIApplication\.shared/);

  assert.match(filesSvc, /public enum JXLDropStager/);

  assert.doesNotMatch(rootView.slice(0, 1400), /isPrecounted\s*\?\s*precounted\s*:\s*JXLFilesService\.supportedImageCount/);
  assert.match(camSheet, /canTriggerPhotoCapture/);

  assert.match(engine, /pixelFileStreamThresholdBytes:\s*Int\s*=\s*4\s*\*\s*1_048_576/);
  assert.match(admission, /CGImageSourceCreateThumbnailAtIndex/);
});
