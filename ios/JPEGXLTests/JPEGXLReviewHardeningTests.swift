// SPDX-License-Identifier: MIT
import Photos
import Synchronization
import UIKit
import XCTest
@testable import JPEGXL

final class GlitchHardeningTests: XCTestCase {
    func testPatchEchoAtFullStrengthDoesNotTrap() {
        let out = JXLGlitchPipeline.renderGlitchedRGBA(
            sourceRGBA: Data(repeating: 128, count: 64 * 64 * 4),
            width: 64,
            height: 64,
            strengths: ["patch_echo": 1.0],
            seed: 1
        )
        XCTAssertEqual(out.count, 64 * 64 * 4)
    }
}

final class SharedContainerHardeningTests: XCTestCase {
    func testMissingAppGroupIsReportedNotHidden() throws {
        XCTAssertFalse(JXLSharedContainer(groupContainer: { _ in nil }).isSharedWithAppGroup)

        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("group-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        XCTAssertTrue(JXLSharedContainer(groupContainer: { _ in dir }).isSharedWithAppGroup)
    }
}

final class EngineHardeningTests: XCTestCase {
    func testEngineThatNeverSaysReadyFailsInsteadOfHanging() async throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("silent-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let page = Data("<!doctype html><title>silent</title>".utf8)
        try page.write(to: dir.appendingPathComponent("encoder.html"))
        let manifest: [String: Any] = [
            "app": "jpegxl", "bundleId": "app.jpegxl", "packageName": "x", "packageVersion": "0.0.0",
            "marketingVersion": "0.0.0", "buildNumber": 1, "carriedModules": [], "modules": [], "notices": [],
            "hostFiles": [["path": "encoder.html", "bytes": page.count, "sha256": JXLDigest.sha256Hex(page)]],
        ]
        try JSONSerialization.data(withJSONObject: manifest).write(to: dir.appendingPathComponent("manifest.json"))

        let engine = JXLEngine(bundleDirectory: dir, readyTimeout: .seconds(2))
        do {
            try await engine.warmUp()
            XCTFail("warmUp returned")
        } catch let error as JXLError {
            XCTAssertEqual(error.code, "JXL_BRIDGE")
        }
    }

    func testEngineThatIgnoresCancelReloadsAndReleasesTurn() async throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("wedged-cancel-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let page = Data("<!doctype html><script type=\"module\" src=\"./page.mjs\"></script>".utf8)
        let script = Data(
            """
            window.rapierJXL = {
                run(job) {
                    window.webkit.messageHandlers.rapierJXL.postMessage({ type: 'started', id: job.id });
                },
                cancel() {}
            };
            window.webkit.messageHandlers.rapierJXL.postMessage({ type: 'ready' });
            """.utf8
        )
        try page.write(to: dir.appendingPathComponent("encoder.html"))
        try script.write(to: dir.appendingPathComponent("page.mjs"))
        let manifest: [String: Any] = [
            "app": "jpegxl", "bundleId": "app.jpegxl", "packageName": "x", "packageVersion": "0.0.0",
            "marketingVersion": "0.0.0", "buildNumber": 1, "carriedModules": [], "modules": [], "notices": [],
            "hostFiles": [
                ["path": "encoder.html", "bytes": page.count, "sha256": JXLDigest.sha256Hex(page)],
                ["path": "page.mjs", "bytes": script.count, "sha256": JXLDigest.sha256Hex(script)],
            ],
        ]
        try JSONSerialization.data(withJSONObject: manifest).write(to: dir.appendingPathComponent("manifest.json"))

        let engine = JXLEngine(bundleDirectory: dir, readyTimeout: .seconds(30), cancelGrace: .milliseconds(300))
        let startedExp = expectation(description: "job started")
        let startedBox = JXLTestExpectationBox(startedExp)
        await engine.setOnJobStarted { _ in
            startedBox.fulfill()
        }
        let jobTask = Task {
            try await engine.probeCapabilities()
        }
        await fulfillment(of: [startedExp], timeout: 30.0)
        jobTask.cancel()
        do {
            _ = try await jobTask.value
            XCTFail("probeCapabilities returned instead of throwing CancellationError")
        } catch is CancellationError {}
        await engine.setOnJobStarted(nil)
        try await engine.warmUp()
    }
}

private final class SleepingEngine: JXLEngineProtocol, Sendable {
    private func never<T>() async throws -> T {
        try await Task.sleep(for: .seconds(3600))
        throw CancellationError()
    }
    func encode(_ data: Data, fileName: String?, options: JXLEncodeOptions, onProgress: (@Sendable (Double) -> Void)?) async throws -> JXLEncodeOutput { try await never() }
    func encodeFile(at url: URL, options: JXLEncodeOptions, onProgress: (@Sendable (Double) -> Void)?) async throws -> JXLEncodeOutput { try await never() }
    func recompressJPEG(_ jpegData: Data, effort: Int, gainMap: Bool, onProgress: (@Sendable (Double) -> Void)?) async throws -> JXLEncodeOutput { try await never() }
    func restoreJPEG(_ jxlData: Data) async throws -> Data { try await never() }
    func decode(_ jxlData: Data) async throws -> JXLDecodedImage { try await never() }
    func inspect(_ jxlData: Data) async throws -> JXLHeaderInfo { try await never() }
    func verifyArchiveCandidate(originalData: Data, encodedJXL: Data) async throws -> Bool { try await never() }
}

@MainActor
final class QueueHardeningTests: XCTestCase {
    private func scratch() throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("q-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private func wait(_ seconds: Double = 3, until done: () -> Bool) async {
        let end = Date().addingTimeInterval(seconds)
        while !done() && Date() < end {
            try? await Task.sleep(for: .milliseconds(20))
        }
    }

    func testBackgroundExpiryPausesInsteadOfRestarting() async throws {
        let dir = try scratch()
        defer { try? FileManager.default.removeItem(at: dir) }
        let png = try XCTUnwrap(
            UIGraphicsImageRenderer(size: CGSize(width: 8, height: 8)).image {
                $0.fill(CGRect(x: 0, y: 0, width: 8, height: 8))
            }.pngData()
        )
        var files: [JXLImportedFile] = []
        for name in ["a.png", "b.png"] {
            let url = dir.appendingPathComponent(name)
            try png.write(to: url)
            files.append(JXLImportedFile(originalFilename: name, stagedURL: url, byteCount: png.count, sha256: ""))
        }
        let queue = JXLConversionQueue(
            engine: SleepingEngine(),
            storageDirectory: dir.appendingPathComponent("queue"),
            sharedContainer: JXLSharedContainer(overrideRootDirectory: dir.appendingPathComponent("shared"))
        )
        queue.isAppActiveForTesting = { false }
        _ = queue.enqueueFiles(files)
        await wait { queue.items.contains { $0.state == .running } }
        queue.handleBackgroundTimeExpired()
        await wait { !queue.hasActiveWorkerForTesting }
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertFalse(queue.hasActiveWorkerForTesting)
        XCTAssertFalse(queue.isRunning)
        XCTAssertTrue(queue.items.allSatisfy { $0.state == .pending })

        queue.onAppDidBecomeActive()
        await wait { queue.items.contains { $0.state == .running } }
        XCTAssertTrue(queue.isRunning)
        queue.cancelAll()
        await queue.waitUntilIdle()
    }

    func testAPhotoThatKeepsKillingTheAppIsSetAsideAfterThreeTries() async throws {
        let dir = try scratch()
        defer { try? FileManager.default.removeItem(at: dir) }
        let shared = JXLSharedContainer(overrideRootDirectory: dir.appendingPathComponent("shared"))
        let stateURL = dir.appendingPathComponent("queue-state.json")
        let sourceURL = dir.appendingPathComponent("a.jpg")
        try Data(repeating: 0x20, count: 10).write(to: sourceURL)
        var item = JXLQueueItem(filename: "a.jpg", sourceFilePath: sourceURL.path, sourceBytes: 10, state: .running)
        try JSONEncoder().encode([item]).write(to: stateURL)

        var lastQueue: JXLConversionQueue?
        for _ in 0..<3 {
            let queue = JXLConversionQueue(engine: SleepingEngine(), storageDirectory: dir, sharedContainer: shared)
            lastQueue = queue
            item = try XCTUnwrap(queue.items.first)
            guard item.state == .pending else { break }
            item.state = .running
            try JSONEncoder().encode([item]).write(to: stateURL)
        }
        XCTAssertEqual(item.state, .failed)
        XCTAssertEqual(item.errorCode, "JXL_INTERRUPTED")
        XCTAssertEqual(item.interruptedRuns, 3)

        let queue = try XCTUnwrap(lastQueue)
        XCTAssertEqual(queue.reconvert(ids: [item.id], options: JXLEncodeOptions()), 1)
        let resetItem = try XCTUnwrap(queue.items.first)
        XCTAssertEqual(resetItem.interruptedRuns, 0)
        queue.cancelAll()
        await queue.waitUntilIdle()
    }

    @MainActor
    func testAnOpenedJPEGXLIsKeptOnceAndNeverConvertedOver() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("q-opened-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let shared = JXLSharedContainer(overrideRootDirectory: dir.appendingPathComponent("shared"))
        let fixture = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "kodim03.exact_e3.node", withExtension: "jxl", subdirectory: "Fixtures"))
        let bytes = try Data(contentsOf: fixture)
        let mail = dir.appendingPathComponent("From Mail.jxl")
        try bytes.write(to: mail)

        let queue = JXLConversionQueue(engine: JXLEngine.shared, storageDirectory: dir, sharedContainer: shared)
        let vm = JXLConvertViewModel(queue: queue, userDefaults: nil, autoConverter: nil)
        for _ in 0..<2 {
            await vm.handleImportedURLsAsync([mail])
            let end = Date().addingTimeInterval(60)
            while vm.decodedPreviewImage == nil && Date() < end { try await Task.sleep(for: .milliseconds(100)) }
            XCTAssertNotNil(vm.decodedPreviewImage)
            vm.dismissJPEGXLViewer()
        }
        try FileManager.default.removeItem(at: mail)

        let tomorrow = JXLConversionQueue(engine: SleepingEngine(), storageDirectory: dir, sharedContainer: shared)
        let item = try XCTUnwrap(tomorrow.items.first)
        XCTAssertEqual(tomorrow.items.count, 1)
        XCTAssertTrue(item.isOpened)
        XCTAssertEqual(item.displayStem, "From Mail")
        XCTAssertEqual(JXLResultNotes.rowLine(for: item), JXLWords.bytes(bytes.count))
        XCTAssertEqual(tomorrow.reconvert(options: JXLEncodeOptions()), 0)
        XCTAssertEqual(tomorrow.reconvertableIDs(from: [item.id]), [])
        XCTAssertEqual(try Data(contentsOf: URL(fileURLWithPath: XCTUnwrap(item.outputFilePath))), bytes)
    }

    @MainActor
    func testConvertAgainOnMissingSourceReportsProblemInsteadOfReturningSilently() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("q-missing-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let shared = JXLSharedContainer(overrideRootDirectory: dir.appendingPathComponent("shared"))
        let stateURL = dir.appendingPathComponent("queue-state.json")
        let missingPath = dir.appendingPathComponent("gone.jpg").path
        let item = JXLQueueItem(filename: "gone.jpg", sourceFilePath: missingPath, sourceBytes: 10, state: .failed)
        try JSONEncoder().encode([item]).write(to: stateURL)

        let queue = JXLConversionQueue(engine: SleepingEngine(), storageDirectory: dir, sharedContainer: shared)
        let vm = JXLConvertViewModel(queue: queue, userDefaults: nil, autoConverter: nil)

        XCTAssertEqual(queue.reconvert(ids: [item.id], options: JXLEncodeOptions()), 0)
        XCTAssertFalse(vm.hasReconvertableSource(for: [item.id]))
        XCTAssertEqual(vm.problem, "The original file is no longer available to convert again.")

        vm.problem = nil
        _ = vm.submitReconvert(ids: [item.id], options: JXLEncodeOptions())
        XCTAssertEqual(vm.problem, "The original file is no longer available to convert again.")
    }
}

private func tinyDNG(_ tags: [(UInt16, UInt16, [UInt32])], chunkTag: UInt16, chunk: Data) -> Data {
    func bytes(_ type: UInt16, _ values: [UInt32]) -> [UInt8] {
        values.flatMap { v -> [UInt8] in
            switch type {
            case 1: return [UInt8(v & 0xFF)]
            case 3: return [UInt8(v & 0xFF), UInt8((v >> 8) & 0xFF)]
            default: return [0, 8, 16, 24].map { UInt8((v >> $0) & 0xFF) }
            }
        }
    }
    let sorted = tags.sorted { $0.0 < $1.0 }
    let tableEnd = 8 + 2 + sorted.count * 12 + 4
    let extraSize = sorted.reduce(0) { sum, tag in
        let n = bytes(tag.1, tag.2).count
        return sum + (n > 4 ? n + (n & 1) : 0)
    }
    var entries: [UInt8] = []
    var extra: [UInt8] = []
    for (code, type, values) in sorted {
        let payload = bytes(type, code == chunkTag ? [UInt32(tableEnd + extraSize)] : values)
        entries += bytes(3, [UInt32(code), UInt32(type)]) + bytes(4, [UInt32(values.count)])
        if payload.count <= 4 {
            entries += payload + [UInt8](repeating: 0, count: 4 - payload.count)
        } else {
            entries += bytes(4, [UInt32(tableEnd + extra.count)])
            extra += payload + (payload.count & 1 == 1 ? [0] : [])
        }
    }
    let head: [UInt8] = [0x49, 0x49, 0x2A, 0x00, 8, 0, 0, 0]
    return Data(head + bytes(3, [UInt32(sorted.count)]) + entries + [0, 0, 0, 0] + extra + [UInt8](chunk))
}

final class DNGHardeningTests: XCTestCase {
    private let noJXL: JXLDNGConverter.RawTileDecoder = { _, _, _, _, _, _ in
        throw JXLError(code: "JXL_DECODE", message: "unused")
    }
    private let version: (UInt16, UInt16, [UInt32]) = (50706, 1, [1, 4, 0, 0])

    func testHugeDimensionsAreRefusedNotTrapped() {
        let dng = tinyDNG(
            [(256, 4, [0xFFFF_FFFF]), (257, 4, [0xFFFF_FFFF]), (258, 3, [16]), (259, 3, [1]), (262, 3, [34892]),
             (277, 3, [1]), (322, 4, [1]), (323, 4, [1]), (324, 4, [0]), (325, 4, [4]), version],
            chunkTag: 324,
            chunk: Data(count: 4)
        )
        XCTAssertThrowsError(try JXLDNGConverter.inspect(data: dng))
    }

    func testNarrowFloatPredictorRowDecodes() async throws {
        let strip = try JXLDNGConverter.compressRFC1950Zlib(Data([1, 2, 3, 4, 5, 6]))
        let dng = tinyDNG(
            [(256, 4, [1]), (257, 4, [1]), (258, 3, [16, 16, 16]), (259, 3, [8]), (262, 3, [34892]),
             (273, 4, [0]), (277, 3, [3]), (278, 4, [1]), (279, 4, [UInt32(strip.count)]),
             (317, 3, [34895]), (339, 3, [3, 3, 3]), version],
            chunkTag: 273,
            chunk: strip
        )
        let decoded = try await JXLDNGConverter.decodeRawImage(dngData: dng, decodeJXLTile: noJXL)
        XCTAssertEqual(decoded.sampleBytes.count, 6)
    }

    func testEightBitJPEGUnderSixteenBitTagsIsRefused() async throws {
        let tile = try JXLLosslessJPEG.encode(sampleBytes: Data([1, 2, 3, 4]), width: 2, height: 2, components: 1, precision: 8)
        let dng = tinyDNG(
            [(256, 4, [2]), (257, 4, [2]), (258, 3, [16]), (259, 3, [7]), (262, 3, [34892]),
             (273, 4, [0]), (277, 3, [1]), (278, 4, [2]), (279, 4, [UInt32(tile.count)]), version],
            chunkTag: 273,
            chunk: tile
        )
        do {
            _ = try await JXLDNGConverter.decodeRawImage(dngData: dng, decodeJXLTile: noJXL)
            XCTFail("decoded past the end of the tile")
        } catch let error as JXLError {
            XCTAssertEqual(error.code, "JXL_INPUT")
        }
    }

    func testShortJXLTileUnderSixteenBitTagsIsRefused() async throws {
        let shortJXL: JXLDNGConverter.RawTileDecoder = { _, _, _, _, _, _ in Data([1, 2, 3, 4]) }
        let dng = tinyDNG(
            [(256, 4, [2]), (257, 4, [2]), (258, 3, [16]), (259, 3, [52546]), (262, 3, [34892]),
             (273, 4, [0]), (277, 3, [1]), (278, 4, [2]), (279, 4, [4]), version],
            chunkTag: 273,
            chunk: Data([0xFF, 0x0A, 0x00, 0x00])
        )
        do {
            _ = try await JXLDNGConverter.decodeRawImage(dngData: dng, decodeJXLTile: shortJXL)
            XCTFail("accepted truncated JXL tile")
        } catch let error as JXLError {
            XCTAssertEqual(error.code, "JXL_INPUT")
        }
    }
}

private final class FakeAutoBackend: JXLAutoPhotoLibraryBackend, Sendable {
    private struct State: Sendable {
        var status: PHAuthorizationStatus = .authorized
        var fetchedOnMain: Bool? = nil
    }
    private let lock = Mutex(State())

    var status: PHAuthorizationStatus {
        get { lock.withLock { $0.status } }
        set { lock.withLock { $0.status = newValue } }
    }

    var fetchedOnMain: Bool? {
        lock.withLock { $0.fetchedOnMain }
    }

    func authorizationStatus() -> PHAuthorizationStatus { status }
    func requestReadWriteAuthorization() async -> PHAuthorizationStatus { status }
    func currentChangeTokenData() -> Data? { Data([1]) }
    func fetchChanges(since tokenData: Data) throws -> JXLAutoPersistentChangeBatch {
        let onMain = Thread.isMainThread
        lock.withLock { $0.fetchedOnMain = onMain }
        return JXLAutoPersistentChangeBatch(insertedAssetIdentifiers: [], deletedAssetIdentifiers: [], newTokenData: tokenData)
    }
    func inspectInsertedAsset(localIdentifier: String, into stagingDirectory: URL) async throws -> JXLAutoInspectedAsset? { nil }
    func assetExists(localIdentifier: String) async -> Bool { false }
    func currentCustody(localIdentifier: String) async throws -> JXLArchiveAssetCustody {
        throw JXLError(code: "JXL_INPUT", message: "none")
    }
    func saveNewJPEGXLAsset(fileURL: URL, preferredFilename: String, metadata: JXLAssetMetadata, removeLocation: Bool, movie: URL?) async throws -> String { "" }
    func movie(of localIdentifier: String, into directory: URL) async throws -> (file: URL, sha256: String)? { nil }
    func ownPicture(localIdentifier: String) async -> UIImage? { nil }
    func readStoredAssetBytes(localIdentifier: String) async throws -> Data { Data() }
    func carryLibraryChanges(_ pairs: [(original: String, replacement: String)], withPlace: Bool) async throws {}
    func deleteOriginalAssets(_ pairs: [(original: String, replacement: String, changed: Date?)]) async throws {}
}

@MainActor
final class AutoConvertHardeningTests: XCTestCase {
    private func make(_ backend: FakeAutoBackend, on: Bool) throws -> (JXLAutoPhotoConverter, JXLConversionQueue, UserDefaults, URL, String) {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("auto-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let suiteName = "auto-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        JXLConverterPreferences(convertNewPictures: on).save(to: defaults)
        let queue = JXLConversionQueue(
            engine: SleepingEngine(),
            storageDirectory: dir.appendingPathComponent("queue"),
            sharedContainer: JXLSharedContainer(overrideRootDirectory: dir.appendingPathComponent("shared"))
        )
        let converter = JXLAutoPhotoConverter(
            queue: queue,
            engine: SleepingEngine(),
            photoBackend: backend,
            userDefaults: defaults,
            storageDirectory: dir.appendingPathComponent("auto"),
            appSavedRegistry: nil
        )
        return (converter, queue, defaults, dir, suiteName)
    }

    func testChangeHistoryIsReadOffTheMainThread() async throws {
        let backend = FakeAutoBackend()
        let (converter, _, defaults, dir, suiteName) = try make(backend, on: true)
        defer {
            defaults.removePersistentDomain(forName: suiteName)
            try? FileManager.default.removeItem(at: dir)
        }
        _ = await converter.enqueueNewPicturesIfEnabled(autoStart: false)
        _ = await converter.enqueueNewPicturesIfEnabled(autoStart: false)
        XCTAssertEqual(backend.fetchedOnMain, false)
    }

    func testSwitchGoesBackOffWhenPhotosAccessIsDenied() async throws {
        let backend = FakeAutoBackend()
        backend.status = .denied
        let (converter, queue, defaults, dir, suiteName) = try make(backend, on: false)
        defer {
            defaults.removePersistentDomain(forName: suiteName)
            try? FileManager.default.removeItem(at: dir)
        }
        let vm = JXLConvertViewModel(
            engine: SleepingEngine(),
            queue: queue,
            userDefaults: defaults,
            autoConverter: converter
        )
        vm.setConvertNewPictures(true)
        let end = Date().addingTimeInterval(3)
        while vm.convertNewPictures && Date() < end {
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertFalse(vm.convertNewPictures)
        XCTAssertFalse(JXLConverterPreferences.load(from: defaults).convertNewPictures)
        XCTAssertNotNil(vm.problem)
    }
}

final class ShortcutsHardeningTests: XCTestCase {
    func testFileConvertingShortcutsOpenAppSoEngineHasAWindow() {
        XCTAssertTrue(ConvertToJPEGXLIntent.openAppWhenRun)
        XCTAssertTrue(RestoreJPEGFromJXLIntent.openAppWhenRun)
        XCTAssertTrue(ConvertNewPicturesIntent.openAppWhenRun)
    }

    @MainActor
    func testClearBackgroundExpiryPauseAllowsExplicitShortcutPassToStart() async throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("q-shortcut-resume-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let png = try XCTUnwrap(
            UIGraphicsImageRenderer(size: CGSize(width: 8, height: 8)).image {
                $0.fill(CGRect(x: 0, y: 0, width: 8, height: 8))
            }.pngData()
        )
        let url = dir.appendingPathComponent("shot.png")
        try png.write(to: url)
        let file = JXLImportedFile(originalFilename: "shot.png", stagedURL: url, byteCount: png.count, sha256: "")

        let queue = JXLConversionQueue(
            engine: SleepingEngine(),
            storageDirectory: dir.appendingPathComponent("queue"),
            sharedContainer: JXLSharedContainer(overrideRootDirectory: dir.appendingPathComponent("shared"))
        )
        queue.isAppActiveForTesting = { false }
        _ = queue.enqueueFiles([file], autoStart: false)
        queue.handleBackgroundTimeExpired()
        queue.start()
        XCTAssertFalse(queue.isRunning, "Regular background start must stay paused after background expiry")

        queue.clearBackgroundExpiryPause()
        queue.start()
        XCTAssertTrue(queue.isRunning, "Explicit Shortcut pass must clear stale background expiry pause")
        queue.cancelAll()
        await queue.waitUntilIdle()
    }
}
