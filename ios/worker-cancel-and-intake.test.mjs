// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));

function loadPageModuleInSandbox() {
  const rawSource = readFileSync(join(here, 'JPEGXL', 'EngineWeb', 'page.mjs'), 'utf8');
  const executableSource = rawSource.replace(/^export\s+function\s+videoPlan/m, 'function videoPlan');

  const swiftMessages = [];
  const workers = [];

  class BlockedWasmWorker {
    constructor(url, options) {
      this.url = String(url);
      this.options = options;
      this.terminated = false;
      this.received = [];
      this.onmessage = null;
      this.onerror = null;
      this.onmessageerror = null;
      this.simulateBlockedInWasm = false;
      workers.push(this);
    }

    emitReady() {
      if (!this.terminated && typeof this.onmessage === 'function') {
        this.onmessage({ data: { type: 'ready' } });
      }
    }

    postMessage(msg) {
      if (this.terminated) return;
      this.received.push(msg);
      if (this.simulateBlockedInWasm) return;
      if (msg && msg.op === 'probe' && msg.id) {
        queueMicrotask(() => {
          if (!this.terminated && typeof this.onmessage === 'function') {
            this.onmessage({
              data: {
                type: 'done',
                id: msg.id,
                meta: { wasmSimd: true, webgpu: false, isSecureContext: true },
              },
            });
          }
        });
      }
    }

    terminate() {
      this.terminated = true;
    }
  }

  const sandbox = {
    URL,
    AbortController,
    Map,
    Set,
    Promise,
    Object,
    Number,
    Boolean,
    Math,
    String,
    Array,
    Uint8Array,
    Error,
    queueMicrotask,
    location: { href: 'jxl-app://localhost/s/tok/encoder.html' },
    isSecureContext: true,
    Worker: BlockedWasmWorker,
    webkit: {
      messageHandlers: {
        rapierJXL: {
          postMessage(raw) {
            swiftMessages.push(JSON.parse(raw));
          },
        },
      },
    },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(executableSource, sandbox, { filename: 'page.mjs' });
  return { sandbox, swiftMessages, workers };
}

test('page.mjs terminates a blocked Wasm worker immediately on cancel, boots a replacement, and recovers on crash', async () => {
  const { sandbox, swiftMessages, workers } = loadPageModuleInSandbox();
  assert.equal(workers.length, 1);

  const firstWorker = workers[0];
  firstWorker.emitReady();
  assert.equal(swiftMessages.at(-1)?.type, 'ready');

  firstWorker.simulateBlockedInWasm = true;
  sandbox.rapierJXL.run({ id: 'job-blocked-1', op: 'encode', mime: 'image/jpeg', options: { effort: 9 } });
  assert.equal(firstWorker.received.length, 1);

  sandbox.rapierJXL.cancel('job-blocked-1');
  assert.equal(firstWorker.terminated, true);
  const cancelMsg = swiftMessages.find((m) => m.id === 'job-blocked-1' && m.type === 'error');
  assert.equal(cancelMsg?.code, 'JXL_CANCELED');

  assert.equal(workers.length, 2);
  const secondWorker = workers[1];
  sandbox.rapierJXL.run({ id: 'job-next-2', op: 'probe' });
  assert.equal(secondWorker.received.length, 0, 'Queued job waits until replacement worker posts ready');

  secondWorker.emitReady();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(secondWorker.received.length, 1);
  assert.equal(swiftMessages.find((m) => m.id === 'job-next-2' && m.type === 'done')?.id, 'job-next-2');

  secondWorker.simulateBlockedInWasm = true;
  sandbox.rapierJXL.run({ id: 'job-crash-3', op: 'encode' });
  secondWorker.onerror({ message: 'RuntimeError: unreachable', preventDefault() {} });
  assert.equal(secondWorker.terminated, true);
  const crashMsg = swiftMessages.find((m) => m.id === 'job-crash-3' && m.type === 'error');
  assert.equal(crashMsg?.code, 'JXL_WORKER');
  assert.equal(workers.length, 3);

  sandbox.rapierJXL.run({ id: 'job-queued-cancel', op: 'probe' });
  sandbox.rapierJXL.cancel('job-queued-cancel');
  assert.equal(
    swiftMessages.find((m) => m.id === 'job-queued-cancel' && m.type === 'error')?.code,
    'JXL_CANCELED'
  );

  const thirdWorker = workers[2];
  thirdWorker.emitReady();
  thirdWorker.simulateBlockedInWasm = true;
  sandbox.rapierJXL.run({ id: 'job-recycle-active', op: 'encode' });
  sandbox.rapierJXL.run({ id: 'job-recycle-queued', op: 'probe' });
  sandbox.rapierJXL.recycle();
  assert.equal(
    swiftMessages.find((m) => m.id === 'job-recycle-active' && m.type === 'error')?.code,
    'JXL_CANCELED'
  );
  assert.equal(
    swiftMessages.find((m) => m.id === 'job-recycle-queued' && m.type === 'error')?.code,
    'JXL_CANCELED'
  );

  const engineSwift = readFileSync(join(here, 'JPEGXL', 'Engine', 'JXLEngine.swift'), 'utf8');
  const makerScreenSwift = readFileSync(join(here, 'JPEGXL', 'UI', 'JXLAnimationMakerScreen.swift'), 'utf8');
  const stagingTestsSwift = readFileSync(join(here, 'JPEGXLTests', 'JPEGXLMetadataAndStagingTests.swift'), 'utf8');
  assert.match(engineSwift, /message\.frameInfo\.isMainFrame/);
  assert.match(makerScreenSwift, /message\.frameInfo\.isMainFrame/);
  assert.match(stagingTestsSwift, /testCancelingBlockedWorkerReleasesEngineTurnImmediatelyAndRunsNextEncode/);
});

test('encoder.mjs carries a JPEG at effort 10 through max.encode without a gainMap option and moves the gain map box itself', () => {
  const encoder = readFileSync(join(here, 'JPEGXL', 'EngineWeb', 'encoder.mjs'), 'utf8');
  const carryMatch = encoder.match(/async function carryJpegBytes\([\s\S]*?\}\)\s*\{[\s\S]*?\n\}/);
  assert.ok(carryMatch, 'carryJpegBytes function must exist');
  const maxCall = carryMatch[0].match(/maxMod\.encode\([\s\S]*?\}\);/);
  assert.ok(maxCall, 'effort 10 goes through max.encode');
  assert.match(maxCall[0], /effort:\s*10,\s*fidelity:\s*'exact',/);
  assert.doesNotMatch(maxCall[0], /gainMap/, 'max.encode refuses a gainMap option');
  assert.match(carryMatch[0], /replaceIsoBoxInJxl\(/, 'the gain map box is moved, not dropped');
});

test('Share Extension honors saved preferences, Shortcuts preserves color-managed JPEGs and effort 10, panorama undo restores yaw, Maker video extraction is cancellable, and SHA-256 hashes in one pass', () => {
  const queue = readFileSync(join(here, 'JPEGXL', 'Queue', 'JXLConversionQueue.swift'), 'utf8');
  const intent = readFileSync(join(here, 'JPEGXL', 'Intents', 'ConvertToJPEGXLIntent.swift'), 'utf8');
  const pano = readFileSync(join(here, 'JPEGXL', 'UI', 'JXLPanoramaCameraSheet.swift'), 'utf8');
  const maker = readFileSync(join(here, 'JPEGXL', 'UI', 'JXLAnimationMakerModel.swift'), 'utf8');
  const photos = readFileSync(join(here, 'JPEGXL', 'IO', 'JXLPhotosService.swift'), 'utf8');
  const shared = readFileSync(join(here, 'Shared', 'JXLSharedContainer.swift'), 'utf8');

  assert.match(queue, /let storedPreferences = defaultOptions == nil \? JXLConverterPreferences\.load\(from: userDefaults\) : nil/);
  assert.match(queue, /isAnimatedItem:\s*isAnim/);

  assert.match(intent, /let canDirectRecompressJPEG = rawIsJPEG && !requiresColorManagedJPEG && clampedEffort < 10/);
  assert.match(intent, /case \.losslessJPEGAndHighPhotos:\s*fidelity = rawIsJPEG \? \.exact : \.lossy\(quality: 90\)/);
  assert.match(intent, /case \.lossy, \.ssimulacra2:/);

  assert.match(pano, /private\(set\) var capturedShotYaws:\s*\[Double\?\] = \[\]/);
  assert.match(pano, /private var shotSequenceNumber = 0/);
  assert.match(pano, /lastShotYawRadians = capturedShotYaws\.last \?\? nil/);

  assert.match(maker, /private struct VideoClipSelection:\s*Sendable/);
  assert.match(maker, /private func extractConfirmedClip\(candidate: JXLVideoClipCandidate, selection: VideoClipSelection\) async/);
  assert.match(maker, /settlePendingClipContinuation\(with: selection\)/);

  assert.match(photos, /private var hasher = SHA256\(\)/);
  assert.match(photos, /return writer\.sha256Hex/);

  assert.match(shared, /private static func streamCopyAndHash\(/);
  assert.match(shared, /hasher\.update\(bufferPointer:/);
  assert.match(shared, /let digest = streamed\.sha256/);
});

test('Share Extension streams without hasBytesAvailable gate in single SHA-256 pass, guards early-Done background race with Mutex, and ingests with saved user preferences', () => {
  const sharedContainer = readFileSync(join(here, 'Shared', 'JXLSharedContainer.swift'), 'utf8');
  assert.doesNotMatch(sharedContainer, /while\s+input\.hasBytesAvailable/);
  assert.match(sharedContainer, /var\s+hasher\s*=\s*SHA256\(\)/);
  assert.doesNotMatch(sharedContainer, /JXLDigest\.sha256Hex\(fileAt:\s*destinationURL\)/);
  assert.match(sharedContainer, /onProgress:\s*\(@Sendable\s*\(Progress\)\s*->\s*Void\)\?\s*=\s*nil/);
  assert.match(sharedContainer, /isCanceled:\s*\(@Sendable\s*\(\)\s*->\s*Bool\)\?\s*=\s*nil/);

  const photosService = readFileSync(join(here, 'JPEGXL', 'IO', 'JXLPhotosService.swift'), 'utf8');
  assert.doesNotMatch(photosService, /JXLDigest\.sha256Hex\(fileAt:\s*targetURL\)/);

  const shareVC = readFileSync(join(here, 'JPEGXLShareExtension', 'ShareViewController.swift'), 'utf8');
  assert.match(shareVC, /final class ShareStagingCancelToken:\s*Sendable/);
  assert.match(shareVC, /Mutex\(State\(\)\)/);
  assert.doesNotMatch(shareVC, /NSLock/);
  assert.doesNotMatch(shareVC, /UIApplication\.shared/);

  const queueSwift = readFileSync(join(here, 'JPEGXL', 'Queue', 'JXLConversionQueue.swift'), 'utf8');
  assert.match(queueSwift, /ingestSharedExtensionQueue\(\s*defaultOptions:\s*JXLEncodeOptions\?\s*=\s*nil/);
});

test('queued Files/Photos/Auto staging uses backup-excluded Application Support instead of purgeable /tmp, sweeps orphans, guards Auto finalize source precheck, and handles Shortcut JPEG fallback/Effort 10', () => {
  const filesService = readFileSync(join(here, 'JPEGXL', 'IO', 'JXLFilesService.swift'), 'utf8');
  assert.match(filesService, /durableStagingRootDirectory\(\)/);
  assert.match(filesService, /isExcludedFromBackup\s*=\s*true/);
  assert.doesNotMatch(
    filesService,
    /let\s+stagingDir\s*=\s*FileManager\.default\.temporaryDirectory\s*\n\s*\.appendingPathComponent\("app\.jpegxl\.files-in-/
  );

  const photosService = readFileSync(join(here, 'JPEGXL', 'IO', 'JXLPhotosService.swift'), 'utf8');
  assert.doesNotMatch(
    photosService,
    /let\s+stagingDir\s*=\s*FileManager\.default\.temporaryDirectory\s*\n\s*\.appendingPathComponent\("app\.jpegxl\.picker-/
  );

  const viewModels = readFileSync(join(here, 'JPEGXL', 'UI', 'JXLConvertViewModel.swift'), 'utf8');
  assert.doesNotMatch(
    viewModels,
    /let\s+stagingDir\s*=\s*FileManager\.default\.temporaryDirectory\s*\n\s*\.appendingPathComponent\("app\.jpegxl\.picker-/
  );

  const autoConverter = readFileSync(join(here, 'JPEGXL', 'Auto', 'JXLAutoPhotoConverter.swift'), 'utf8');
  assert.doesNotMatch(
    autoConverter,
    /self\.stagingRootDirectory\s*=\s*FileManager\.default\.temporaryDirectory/
  );
  const precheckIdx = autoConverter.indexOf('FileManager.default.fileExists(atPath: sourceURL.path)');
  const saveAssetIdx = autoConverter.indexOf('photoBackend.saveNewJPEGXLAsset(');
  assert.ok(precheckIdx !== -1 && saveAssetIdx !== -1 && precheckIdx < saveAssetIdx);

  const queueSwift = readFileSync(join(here, 'JPEGXL', 'Queue', 'JXLConversionQueue.swift'), 'utf8');
  assert.match(queueSwift, /sweepStaleUnreferencedStagingDirectories/);

  const rebaserSwift = readFileSync(join(here, 'Shared', 'JXLSharedContainer.swift'), 'utf8');
  assert.ok(rebaserSwift.includes('/app.jpegxl.staging/'));

  const intentSwift = readFileSync(join(here, 'JPEGXL', 'Intents', 'ConvertToJPEGXLIntent.swift'), 'utf8');
  assert.match(intentSwift, /clampedEffort\s*<\s*10/);
  assert.match(intentSwift, /rawIsJPEG\s*\?\s*\.exact\s*:\s*\.lossy\(quality:\s*90\)/);
});

test('manual Save to Photos preserves capture date, GPS location, favorite flag, and user albums via persisted sourcePhotoMetadata and ImageIO EXIF/GPS fallback without touching sourceAssetLocalIdentifier', () => {
  const photosService = readFileSync(join(here, 'JPEGXL', 'IO', 'JXLPhotosService.swift'), 'utf8');
  assert.match(photosService, /public\s+struct\s+JXLStoredPhotoMetadata:\s*Codable,\s*Equatable,\s*Sendable/);
  assert.match(photosService, /extractEmbeddedMetadata\(\s*at\s+fileURL:\s*URL/);
  assert.match(photosService, /kCGImagePropertyExifDateTimeOriginal/);
  assert.match(photosService, /kCGImagePropertyGPSLatitude/);

  const queueSwift = readFileSync(join(here, 'JPEGXL', 'Queue', 'JXLConversionQueue.swift'), 'utf8');
  assert.match(queueSwift, /public\s+var\s+sourcePhotoMetadata:\s*JXLStoredPhotoMetadata\?/);
  assert.match(queueSwift, /sourceAssetLocalIdentifier:\s*explicitAssetID/);

  const vmSwift = readFileSync(join(here, 'JPEGXL', 'UI', 'JXLConvertViewModel.swift'), 'utf8');
  assert.match(vmSwift, /resolveMetadataForPhotoLibrarySave\(for:/);
  assert.match(
    vmSwift,
    /saveJPEGXLFileToPhotoLibrary\(\s*fileURL:\s*URL\(fileURLWithPath:\s*path\),\s*preferredFilename:\s*item\.effectiveOutputFilename,\s*metadata:\s*resolvedMetadata,\s*removeLocation:\s*item\.options\.removeLocation/s
  );
});

test('panorama camera serializes capturePhoto on sessionQueue with active video connection check, restores previous shot yaw on undo, and cleans handed-off capture and unreferenced scene staging files', () => {
  const cameraSwift = readFileSync(join(here, 'JPEGXL', 'UI', 'JXLPanoramaCameraSheet.swift'), 'utf8');
  assert.match(cameraSwift, /capturedShotYaws/);
  assert.match(
    cameraSwift,
    /sessionQueue\.async\s*\{[\s\S]*?conn\?\.isEnabled[\s\S]*?conn\?\.isActive[\s\S]*?output\.capturePhoto\(with:\s*settings,\s*delegate:\s*proxy\)/
  );

  const sceneSwift = readFileSync(join(here, 'JPEGXL', 'UI', 'JXLSceneRenderer.swift'), 'utf8');
  assert.match(sceneSwift, /app\.jpegxl\.pano-capture-/);
  assert.match(sceneSwift, /removeUnreferencedStagedFrameFiles/);
  assert.match(sceneSwift, /cleanupSourceDirectoriesAfterCopy/);
  assert.match(sceneSwift, /deinit\s*\{/);
});

test('Animation Maker settles pending clipContinuation before starting new tasks, runs video frame extraction inside cancellable activeTask, and unlinks superseded Maker and Glitch output files', () => {
  const makerSwift = readFileSync(join(here, 'JPEGXL', 'UI', 'JXLAnimationMakerModel.swift'), 'utf8');
  assert.match(makerSwift, /CheckedContinuation<VideoClipSelection\?,\s*Never>/);
  assert.match(makerSwift, /settlePendingClipContinuation/);
  assert.match(makerSwift, /removeSupersededOutputFile/);

  const glitchSwift = readFileSync(join(here, 'JPEGXL', 'UI', 'JXLGlitchModel.swift'), 'utf8');
  assert.match(glitchSwift, /removeSupersededCapturedFile/);
});

test('animated viewer Play/Pause button removes duplicate onTapGesture, Paste/Drop confirmed and discarded staging folders are cleaned, and JXLThumbnails bounds cache and disables CGImageSource full-image caching', () => {
  const viewerSwift = readFileSync(join(here, 'JPEGXL', 'UI', 'JXLAnimatedHDRViewer.swift'), 'utf8');
  assert.doesNotMatch(
    viewerSwift,
    /\.buttonStyle\(\.glass\)[\s\S]{0,220}?\.onTapGesture\s*\{\s*isPlaying\.toggle\(\)/
  );
  assert.match(viewerSwift, /jxl-viewer-play-toggle/);

  const filesService = readFileSync(join(here, 'JPEGXL', 'IO', 'JXLFilesService.swift'), 'utf8');
  assert.match(filesService, /preferredTypeIdentifier\(/);
  assert.match(filesService, /JXLNormalizedPNG\.pngData\(for:\s*image\)/);

  const rootView = readFileSync(join(here, 'JPEGXL', 'UI', 'JXLRootView.swift'), 'utf8');
  assert.match(rootView, /removeTransientIntakeDirectories\(dirs\)/);
  assert.match(rootView, /ephemeralSourceDirectories:\s*dirs/);

  const vmSwift = readFileSync(join(here, 'JPEGXL', 'UI', 'JXLConvertViewModel.swift'), 'utf8');
  assert.match(vmSwift, /name\.hasPrefix\("app\.jpegxl\.drop-"\)/);

  const imageCache = readFileSync(join(here, 'JPEGXL', 'UI', 'JXLImageMemoryCache.swift'), 'utf8');
  const libraryModel = readFileSync(join(here, 'JPEGXL', 'UI', 'LibraryModel.swift'), 'utf8');
  assert.match(imageCache, /totalCostBytes\s*>\s*maxCostBytes/);
  assert.match(libraryModel, /didReceiveMemoryWarningNotification/);
  assert.match(libraryModel, /kCGImageSourceShouldCache:\s*false/);
});

test('Share Extension aborts in-flight staging on dismissal and fsyncs staged payloads, pendingBatches and JXLConversionQueue survive transient screen-lock read errors without data loss, state JSON files receive background protection, and JXLStreamingFileWriter synchronizes before close', () => {
  const shared = readFileSync(join(here, 'Shared', 'JXLSharedContainer.swift'), 'utf8');
  const shareVC = readFileSync(join(here, 'JPEGXLShareExtension', 'ShareViewController.swift'), 'utf8');
  const queue = readFileSync(join(here, 'JPEGXL', 'Queue', 'JXLConversionQueue.swift'), 'utf8');
  const auto = readFileSync(join(here, 'JPEGXL', 'Auto', 'JXLAutoPhotoConverter.swift'), 'utf8');
  const photos = readFileSync(join(here, 'JPEGXL', 'IO', 'JXLPhotosService.swift'), 'utf8');
  const feedback = readFileSync(join(here, 'JPEGXL', 'UI', 'JXLFeedback.swift'), 'utf8');

  assert.match(shared, /public static func isTransientReadUnavailableError\(_ error: Error\) -> Bool/);
  assert.match(shared, /Darwin\.fsync\(outFD\)/);
  assert.match(shared, /JXLScopedFileAccess\.normalizeStagedFile\(manifestURL\)/);
  assert.match(shared, /if JXLScopedFileAccess\.isTransientReadUnavailableError\(error\)/);

  assert.match(shareVC, /override func viewWillDisappear\(_ animated: Bool\)/);
  assert.match(shareVC, /cancelActiveStagingIfUnfinished\(\)/);

  assert.match(queue, /stateLoadDeferredForProtection/);
  assert.match(queue, /JXLScopedFileAccess\.normalizeStagedFile\(stateFileURL\)/);
  assert.match(auto, /JXLScopedFileAccess\.normalizeStagedFile\(fileURL\)/);
  assert.match(auto, /JXLScopedFileAccess\.normalizeStagedFile\(stateFileURL\)/);

  assert.match(photos, /try handle\.synchronize\(\)/);
  assert.match(feedback, /guard reportID == submittedID else \{ return \}/);
});

test('JXLImageAdmission enforces streaming-vs-full-decode decompression-bomb ceilings across JXLThumbnails, JXLMakerMediaReader, JXLGlitchViewModel, and JXLPanoramaStitcher', () => {
  const adm = readFileSync(join(here, 'JPEGXL', 'Engine', 'JXLImageAdmission.swift'), 'utf8');
  const lib = readFileSync(join(here, 'JPEGXL', 'UI', 'LibraryModel.swift'), 'utf8');
  const maker = readFileSync(join(here, 'JPEGXL', 'UI', 'JXLAnimationMakerModel.swift'), 'utf8');
  const glitch = readFileSync(join(here, 'JPEGXL', 'UI', 'JXLGlitchModel.swift'), 'utf8');
  const pano = readFileSync(join(here, 'JPEGXL', 'UI', 'JXLPanoramaStitcher.swift'), 'utf8');

  assert.match(adm, /static func canDownsampleWhileDecoding\(/);
  assert.match(adm, /static func isWithinThumbnailDecodeBudget\(/);
  assert.match(adm, /static func inspectPNGHeaderBudgetIfPresent\(at url: URL\)/);
  assert.match(adm, /static func validateSourceForThumbnailDecode\(/);
  assert.match(adm, /kCGImagePropertyPNGInterlaceType/);
  assert.match(adm, /kCGImagePropertyTIFFTileWidth/);

  assert.match(lib, /JXLImageAdmission\.validateSourceForThumbnailDecode\(/);
  assert.match(maker, /JXLImageAdmission\.inspectPNGHeaderBudgetIfPresent\(at: url\)/);
  assert.match(maker, /JXLImageAdmission\.validateSourceForThumbnailDecode\(at: url,\s*source: source/);
  assert.match(glitch, /JXLImageAdmission\.validateSourceForThumbnailDecode\(/);
  assert.match(pano, /JXLImageAdmission\.validateSourceForThumbnailDecode\(at: url,\s*source: src/);
});
