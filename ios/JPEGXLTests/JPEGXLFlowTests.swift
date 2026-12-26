// SPDX-License-Identifier: MIT
import CoreGraphics
import Foundation
import ImageIO
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import XCTest
@testable import JPEGXL

private actor FlowMockEngine: JXLEngineProtocol {
    nonisolated let cannedJXL = Data([0xFF, 0x0A, 0x10, 0x20, 0x30, 0x40, 0x50, 0x60])
    private(set) var recordedByFilename: [String: JXLEncodeOptions] = [:]
    private var pausedFilenames: Set<String> = []
    private var enteredFilenames: Set<String> = []
    private var continuations: [String: CheckedContinuation<Void, Never>] = [:]

    func optionsUsed(for filename: String) -> JXLEncodeOptions? {
        recordedByFilename[filename]
    }

    func pauseFile(named filename: String) {
        pausedFilenames.insert(filename)
    }

    func hasEntered(filename: String) -> Bool {
        enteredFilenames.contains(where: { $0 == filename || $0.hasSuffix("-\(filename)") })
    }

    func resumeFile(named filename: String) {
        let matching = pausedFilenames.filter { $0 == filename || $0.hasSuffix("-\(filename)") }
        for key in matching {
            pausedFilenames.remove(key)
        }
        let contKeys = continuations.keys.filter { $0 == filename || $0.hasSuffix("-\(filename)") }
        for key in contKeys {
            continuations.removeValue(forKey: key)?.resume()
        }
    }

    func encode(
        _ data: Data,
        fileName: String?,
        options: JXLEncodeOptions,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput {
        if let fileName {
            recordedByFilename[fileName] = options
        }
        return JXLEncodeOutput(
            bytes: cannedJXL,
            width: options.longerSide ?? 64,
            height: options.longerSide ?? 48,
            kept: options.fidelity == .exact ? .pixels : .lossy,
            meetsTarget: true,
            sha256: JXLDigest.sha256Hex(cannedJXL),
            originalBytes: data.count,
            usedWebGPU: false
        )
    }

    func encodeFile(
        at url: URL,
        options: JXLEncodeOptions,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput {
        let name = url.lastPathComponent
        recordedByFilename[name] = options
        enteredFilenames.insert(name)
        if let pauseKey = pausedFilenames.first(where: { name == $0 || name.hasSuffix("-\($0)") }) {
            await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
                if pausedFilenames.contains(pauseKey) {
                    continuations[name] = cont
                } else {
                    cont.resume()
                }
            }
        }
        try Task.checkCancellation()
        let srcBytes = (try? Data(contentsOf: url).count) ?? 0
        return JXLEncodeOutput(
            bytes: cannedJXL,
            width: options.longerSide ?? 64,
            height: options.longerSide ?? 48,
            kept: options.fidelity == .exact ? .pixels : .lossy,
            meetsTarget: true,
            sha256: JXLDigest.sha256Hex(cannedJXL),
            originalBytes: srcBytes,
            usedWebGPU: false
        )
    }

    func recompressJPEG(
        _ jpegData: Data,
        effort: Int,
        gainMap: Bool,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput {
        JXLEncodeOutput(
            bytes: cannedJXL,
            width: 64,
            height: 48,
            kept: .jpegBytes,
            meetsTarget: true,
            sha256: JXLDigest.sha256Hex(cannedJXL),
            originalBytes: jpegData.count,
            usedWebGPU: false
        )
    }

    func restoreJPEG(_ jxlData: Data) async throws -> Data { Data() }

    func decode(_ jxlData: Data) async throws -> JXLDecodedImage {
        JXLDecodedImage(rgbaBytes: Data(repeating: 200, count: 16 * 16 * 4), width: 16, height: 16, bitDepth: 8)
    }

    func inspect(_ jxlData: Data) async throws -> JXLHeaderInfo {
        JXLHeaderInfo(
            width: 64,
            height: 48,
            bitDepth: 8,
            hasAlpha: false,
            isAnimated: false,
            hasJPEGReconstruction: false,
            hasExif: false,
            hasXMP: false
        )
    }

    func verifyArchiveCandidate(originalData: Data, encodedJXL: Data) async throws -> Bool { true }
}

private actor ControlledICloudDownloadGate {
    private var continuations: [Int: CheckedContinuation<Void, Never>] = [:]
    private var released: Set<Int> = []
    private var arrivedOnLoader: Set<Int> = []

    func waitForRelease(index: Int) async {
        arrivedOnLoader.insert(index)
        if released.contains(index) {
            return
        }
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            if released.contains(index) {
                cont.resume()
            } else {
                continuations[index] = cont
            }
        }
    }

    func hasEnteredLoader(index: Int) -> Bool {
        arrivedOnLoader.contains(index)
    }

    func release(index: Int) {
        released.insert(index)
        if let cont = continuations.removeValue(forKey: index) {
            cont.resume()
        }
    }
}

private struct BackgroundTaskTracker: Sendable {
    var nextRaw: Int = 100
    var begunIDs: [UIBackgroundTaskIdentifier] = []
    var endedIDs: [UIBackgroundTaskIdentifier] = []
    var expireCallbacks: [UIBackgroundTaskIdentifier: @Sendable () -> Void] = [:]
}

final class JPEGXLFlowTests: XCTestCase {
    private var tempDir: URL!
    private var suiteName: String!
    private var defaults: UserDefaults!

    override func setUpWithError() throws {
        tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("app.jpegxl.flow-tests-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        suiteName = "app.jpegxl.flow.defaults.\(UUID().uuidString.lowercased())"
        defaults = UserDefaults(suiteName: suiteName)
        JXLTestEnvironment.update { $0.photosBackgroundTaskHooks = nil }
    }

    override func tearDownWithError() throws {
        JXLTestEnvironment.update { $0.photosBackgroundTaskHooks = nil }
        if let suiteName {
            defaults?.removePersistentDomain(forName: suiteName)
        }
        if let tempDir {
            try? FileManager.default.removeItem(at: tempDir)
        }
    }

    private static func writeTestPNG(to url: URL, width: Int = 64, height: Int = 48) throws -> JXLPickedPhoto {
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        fmt.opaque = true
        let img = UIGraphicsImageRenderer(size: CGSize(width: width, height: height), format: fmt).image { ctx in
            UIColor(red: 0.25, green: 0.55, blue: 0.85, alpha: 1.0).setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        }
        guard let data = img.pngData() else {
            throw JXLError(code: "JXL_INPUT", message: "Could not synthesize test PNG.")
        }
        try data.write(to: url, options: .atomic)
        let sha = JXLDigest.sha256Hex(data)
        return JXLPickedPhoto(
            stagedFileURL: url,
            byteCount: data.count,
            sha256: sha,
            metadata: JXLAssetMetadata(originalFilename: url.lastPathComponent, uniformTypeIdentifier: UTType.png.identifier)
        )
    }

    @MainActor
    func testControlsStayLiveWhileICloudPhotosCopyInAndApplyToArrivingPhotos() async throws {
        let engine = FlowMockEngine()
        let queue = JXLConversionQueue(engine: engine, storageDirectory: tempDir.appendingPathComponent("q-live-icloud"))
        let vm = JXLConvertViewModel(engine: engine, queue: queue, userDefaults: defaults, autoConverter: nil)

        XCTAssertEqual(vm.mode, .smaller)
        XCTAssertEqual(vm.qualityNumber, 90)
        XCTAssertEqual(vm.longerSide, .original)

        let stagingDir = tempDir.appendingPathComponent("app.jpegxl.picker-stream", isDirectory: true)
        try FileManager.default.createDirectory(at: stagingDir, withIntermediateDirectories: true)

        var stagedByIndex: [JXLPickedPhoto] = []
        for idx in 0..<4 {
            let url = stagingDir.appendingPathComponent("iCloud-\(idx + 1).png")
            stagedByIndex.append(try Self.writeTestPNG(to: url))
        }

        let gate = ControlledICloudDownloadGate()
        let importTask = vm.startPickedPhotoImport(
            Array(0..<4),
            stagingDirectory: stagingDir,
            autoStart: false
        ) { [stagedByIndex] index, _ in
            await gate.waitForRelease(index: index)
            return stagedByIndex[index]
        }

        XCTAssertEqual(vm.readingCount, 4)

        await gate.release(index: 0)
        while queue.items.count < 1 {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(vm.readingCount, 3)
        XCTAssertEqual(queue.items[0].options.fidelity, .lossy(quality: 90))
        XCTAssertNil(queue.items[0].options.longerSide)
        XCTAssertNil(queue.items[0].options.maxBytes)

        vm.setQualityChoice(.veryHigh)
        vm.setLongerSide(.px1280)
        vm.setSizeLimitEnabled(true)
        vm.setSizeLimitChoice(.kb250)
        vm.setRemoveLocation(true)

        await gate.release(index: 1)
        await gate.release(index: 2)
        while queue.items.count < 3 {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(vm.readingCount, 1)
        for idx in 1...2 {
            XCTAssertEqual(queue.items[idx].options.fidelity, .lossy(quality: 95))
            XCTAssertEqual(queue.items[idx].options.longerSide, 1280)
            XCTAssertEqual(queue.items[idx].options.maxBytes, 250_000)
            XCTAssertTrue(queue.items[idx].options.removeLocation)
        }

        vm.selectMode(.exact)
        await gate.release(index: 3)
        let report = await importTask.value
        XCTAssertEqual(report.loaded.count, 4)
        XCTAssertEqual(vm.readingCount, 0)
        XCTAssertEqual(queue.items.count, 4)
        XCTAssertEqual(queue.items[3].options.fidelity, .exact)
        XCTAssertNil(queue.items[3].options.longerSide)
        XCTAssertNil(queue.items[3].options.maxBytes)
        XCTAssertTrue(queue.items[3].options.removeLocation)
    }

    @MainActor
    func testSlowICloudPickerDownloadHoldsBackgroundTaskAcrossBackgroundingAndEndsCleanly() async throws {
        let tracker = JXLMutexBox(BackgroundTaskTracker())

        JXLTestEnvironment.update { $0.photosBackgroundTaskHooks = JXLPhotosBackgroundTaskHooks(
            beginTask: { _, onExpire in
                tracker.withLock { state in
                    state.nextRaw += 1
                    let id = UIBackgroundTaskIdentifier(rawValue: state.nextRaw)
                    state.begunIDs.append(id)
                    state.expireCallbacks[id] = onExpire
                    return id
                }
            },
            endTask: { id in
                tracker.withLock { state in
                    state.endedIDs.append(id)
                }
            }
        ) }

        let engine = FlowMockEngine()
        let queue = JXLConversionQueue(engine: engine, storageDirectory: tempDir.appendingPathComponent("q-bg-icloud"))
        let vm = JXLConvertViewModel(engine: engine, queue: queue, userDefaults: defaults, autoConverter: nil)

        let stagingDir = tempDir.appendingPathComponent("app.jpegxl.picker-bg", isDirectory: true)
        try FileManager.default.createDirectory(at: stagingDir, withIntermediateDirectories: true)
        let picked1 = try Self.writeTestPNG(to: stagingDir.appendingPathComponent("Slow1.png"))
        let picked2 = try Self.writeTestPNG(to: stagingDir.appendingPathComponent("Slow2.png"))

        let gate = ControlledICloudDownloadGate()
        let task = vm.startPickedPhotoImport([0, 1], stagingDirectory: stagingDir, autoStart: false) { idx, _ in
            await gate.waitForRelease(index: idx)
            return idx == 0 ? picked1 : picked2
        }

        let initialSnapshot = tracker.withLock { ($0.begunIDs, $0.endedIDs) }
        XCTAssertEqual(initialSnapshot.0.count, 1)
        XCTAssertTrue(initialSnapshot.1.isEmpty)

        queue.onAppDidEnterBackground()
        await gate.release(index: 0)
        while queue.items.count < 1 {
            try await Task.sleep(for: .milliseconds(10))
        }
        let midSnapshot = tracker.withLock { ($0.begunIDs, $0.endedIDs) }
        XCTAssertTrue(midSnapshot.1.isEmpty)

        await gate.release(index: 1)
        _ = await task.value

        let finalSnapshot = tracker.withLock { ($0.begunIDs, $0.endedIDs) }
        XCTAssertEqual(finalSnapshot.0, finalSnapshot.1)

        let lease = JXLBackgroundDownloadLease.acquire(name: "app.jpegxl.test-expire")
        XCTAssertTrue(lease.isActive)
        let expireCallback = tracker.withLock { state -> (@Sendable () -> Void)? in
            guard let lastID = state.begunIDs.last else { return nil }
            return state.expireCallbacks[lastID]
        }
        expireCallback?()
        XCTAssertFalse(lease.isActive)
        lease.end()
        let postExpire = tracker.withLock { ($0.begunIDs.count, $0.endedIDs.count) }
        XCTAssertEqual(postExpire.0, 2)
        XCTAssertEqual(postExpire.1, 2)
    }
    @MainActor
    func testKeepScreenAwakeDefaultsOffPersistsAndReleasesMomentWorkEnds() async throws {
        let idleTransitions = JXLMutexBox([Bool]())
        let engine = FlowMockEngine()
        let queue = JXLConversionQueue(engine: engine, storageDirectory: tempDir.appendingPathComponent("q-awake"))
        let vm = JXLConvertViewModel(
            engine: engine,
            queue: queue,
            userDefaults: defaults,
            autoConverter: nil,
            idleTimerSetter: { disabled in
                idleTransitions.withLock { $0.append(disabled) }
            }
        )

        XCTAssertFalse(vm.keepScreenAwake, "Keep screen awake must default to off")
        XCTAssertFalse(vm.isKeepingScreenAwake)

        let srcDir = tempDir.appendingPathComponent("awake-inputs", isDirectory: true)
        try FileManager.default.createDirectory(at: srcDir, withIntermediateDirectories: true)
        var pickedBatch: [JXLPickedPhoto] = []
        for idx in 0..<6 {
            pickedBatch.append(try Self.writeTestPNG(to: srcDir.appendingPathComponent("Batch-\(idx + 1).png")))
        }

        await engine.pauseFile(named: "Batch-1.png")
        let firstImported = try JXLFilesService.importSecurityScopedURLs([pickedBatch[0].stagedFileURL])
        _ = queue.enqueueFiles(firstImported, options: JXLEncodeOptions(fidelity: .lossy(quality: 90), effort: 9), autoStart: true)
        XCTAssertFalse(vm.isKeepingScreenAwake)
        await engine.resumeFile(named: "Batch-1.png")
        await queue.waitUntilIdle()
        queue.clearFinished()
        XCTAssertTrue(idleTransitions.withLock { $0.isEmpty })

        vm.setKeepScreenAwake(true)
        XCTAssertTrue(vm.keepScreenAwake)
        XCTAssertFalse(vm.isKeepingScreenAwake)

        let reloaded = JXLConvertViewModel(engine: engine, queue: queue, userDefaults: defaults, autoConverter: nil)
        XCTAssertTrue(reloaded.keepScreenAwake)

        await engine.pauseFile(named: "Batch-2.png")
        let lowEffortSingle = try JXLFilesService.importSecurityScopedURLs([pickedBatch[1].stagedFileURL])
        _ = queue.enqueueFiles(lowEffortSingle, options: JXLEncodeOptions(fidelity: .lossy(quality: 90), effort: 3), autoStart: true)
        XCTAssertFalse(vm.isKeepingScreenAwake)
        await engine.resumeFile(named: "Batch-2.png")
        await queue.waitUntilIdle()
        queue.clearFinished()

        let importGate = ControlledICloudDownloadGate()
        let largeImportTask = vm.startPickedPhotoImport(
            Array(0..<6),
            stagingDirectory: srcDir,
            autoStart: false
        ) { [pickedBatch] idx, _ in
            await importGate.waitForRelease(index: idx)
            return pickedBatch[idx]
        }
        XCTAssertTrue(vm.isKeepingScreenAwake)
        XCTAssertEqual(idleTransitions.withLock { $0.last }, true)

        for idx in 0..<6 {
            await importGate.release(index: idx)
        }
        _ = await largeImportTask.value
        XCTAssertEqual(vm.readingCount, 0)
        XCTAssertFalse(vm.isKeepingScreenAwake)
        XCTAssertEqual(idleTransitions.withLock { $0.last }, false)
        queue.stop()

        await engine.pauseFile(named: "Batch-3.png")
        let highEffortFiles = try JXLFilesService.importSecurityScopedURLs([
            pickedBatch[2].stagedFileURL,
            pickedBatch[3].stagedFileURL,
        ])
        _ = queue.enqueueFiles(highEffortFiles, options: JXLEncodeOptions(fidelity: .lossy(quality: 90), effort: 8), autoStart: true)
        XCTAssertTrue(vm.isKeepingScreenAwake)

        vm.handleScenePhaseChanged(.background)
        XCTAssertFalse(vm.isKeepingScreenAwake)
        vm.handleScenePhaseChanged(.active)
        XCTAssertTrue(vm.isKeepingScreenAwake)

        await engine.resumeFile(named: "Batch-3.png")
        await queue.waitUntilIdle()
        XCTAssertFalse(vm.isKeepingScreenAwake)
        XCTAssertEqual(idleTransitions.withLock { $0.last }, false)

        await engine.pauseFile(named: "Batch-5.png")
        let midToggleFiles = try JXLFilesService.importSecurityScopedURLs([pickedBatch[4].stagedFileURL])
        _ = queue.enqueueFiles(midToggleFiles, options: JXLEncodeOptions(fidelity: .exact, effort: 9), autoStart: true)
        XCTAssertTrue(vm.isKeepingScreenAwake)
        vm.setKeepScreenAwake(false)
        XCTAssertFalse(vm.isKeepingScreenAwake)
        await engine.resumeFile(named: "Batch-5.png")
        await queue.waitUntilIdle()
    }
    @MainActor
    func testAskBeforeClearingUnsavedResultsCountsOnlyUnsavedAndClearsSavedWithoutAsking() async throws {
        let engine = FlowMockEngine()
        let storageDir = tempDir.appendingPathComponent("q-unsaved-clear", isDirectory: true)
        let queue = JXLConversionQueue(engine: engine, storageDirectory: storageDir)
        let vm = JXLConvertViewModel(engine: engine, queue: queue, userDefaults: defaults, autoConverter: nil)

        let srcDir = tempDir.appendingPathComponent("unsaved-inputs", isDirectory: true)
        try FileManager.default.createDirectory(at: srcDir, withIntermediateDirectories: true)
        let p1 = try Self.writeTestPNG(to: srcDir.appendingPathComponent("Unsaved-1.png"))
        let p2 = try Self.writeTestPNG(to: srcDir.appendingPathComponent("Unsaved-2.png"))
        let p3 = try Self.writeTestPNG(to: srcDir.appendingPathComponent("Unsaved-3.png"))

        let imported = try JXLFilesService.importSecurityScopedURLs([p1.stagedFileURL, p2.stagedFileURL, p3.stagedFileURL])
        _ = queue.enqueueFiles(imported, options: JXLEncodeOptions(fidelity: .lossy(quality: 90), effort: 3), autoStart: true)
        await queue.waitUntilIdle()
        XCTAssertEqual(queue.items.filter { $0.state == .completed }.count, 3)
        XCTAssertEqual(queue.unsavedCompletedCount, 3)

        let clearedImmediatelyWhenAllUnsaved = vm.requestClearFinished()
        XCTAssertFalse(clearedImmediatelyWhenAllUnsaved)
        XCTAssertEqual(vm.pendingUnsavedClearCount, 3)
        XCTAssertEqual(
            JXLConversionQueue.unsavedClearWarningMessage(forCount: 3),
            "3 photos haven\u{2019}t been saved to Photos or Files."
        )
        XCTAssertEqual(queue.items.count, 3)

        vm.cancelClearFinished()
        XCTAssertNil(vm.pendingUnsavedClearCount)
        XCTAssertEqual(queue.items.count, 3)

        let firstID = queue.items[0].id
        let secondItem = queue.items[1]
        let thirdID = queue.items[2].id
        queue.markSavedToPhotos(id: firstID, assetIdentifier: "asset-local-id-1")
        XCTAssertEqual(queue.unsavedCompletedCount, 2)
        XCTAssertFalse(vm.requestClearFinished())
        XCTAssertEqual(vm.pendingUnsavedClearCount, 2)
        vm.cancelClearFinished()

        vm.prepareFilesExport(for: secondItem)
        vm.completeFilesExport(succeeded: false)
        XCTAssertEqual(queue.unsavedCompletedCount, 2)

        vm.prepareFilesExport(for: secondItem)
        vm.completeFilesExport(succeeded: true)
        XCTAssertTrue(queue.items[1].exportedToFiles)
        XCTAssertTrue(queue.items[1].isSavedOrExported)
        XCTAssertEqual(queue.unsavedCompletedCount, 1)

        let reloadedQueue = JXLConversionQueue(engine: engine, storageDirectory: storageDir)
        XCTAssertEqual(reloadedQueue.unsavedCompletedCount, 1)

        XCTAssertFalse(vm.requestClearFinished())
        XCTAssertEqual(vm.pendingUnsavedClearCount, 1)
        XCTAssertEqual(
            JXLConversionQueue.unsavedClearWarningMessage(forCount: 1),
            "1 photo hasn\u{2019}t been saved to Photos or Files."
        )

        vm.cancelClearFinished()
        await vm.prepareAllFilesZipExportAsync()
        vm.completeFilesExport(succeeded: true)
        XCTAssertTrue(queue.items.first(where: { $0.id == thirdID })?.exportedToFiles == true)
        XCTAssertEqual(queue.unsavedCompletedCount, 0)

        queue.reconvert(ids: [thirdID], options: JXLEncodeOptions(fidelity: .lossy(quality: 82), effort: 3))
        await queue.waitUntilIdle()
        let reconvertedThird = try XCTUnwrap(queue.items.first(where: { $0.id == thirdID }))
        XCTAssertFalse(reconvertedThird.exportedToFiles)
        XCTAssertNil(reconvertedThird.savedToPhotosAssetIdentifier)
        XCTAssertEqual(queue.unsavedCompletedCount, 1)

        queue.markSavedToPhotos(id: thirdID, assetIdentifier: "asset-local-id-3")
        XCTAssertEqual(queue.unsavedCompletedCount, 0)
        let clearedWithoutAsking = vm.requestClearFinished()
        XCTAssertTrue(clearedWithoutAsking)
        XCTAssertNil(vm.pendingUnsavedClearCount)
        XCTAssertTrue(queue.items.isEmpty)

        let p4 = try Self.writeTestPNG(to: srcDir.appendingPathComponent("Unsaved-4.png"))
        let imported4 = try JXLFilesService.importSecurityScopedURLs([p4.stagedFileURL])
        _ = queue.enqueueFiles(imported4, options: JXLEncodeOptions(fidelity: .lossy(quality: 88), effort: 3), autoStart: true)
        await queue.waitUntilIdle()
        let fourthOutputPath = try XCTUnwrap(queue.items.first?.outputFilePath)
        XCTAssertTrue(FileManager.default.fileExists(atPath: fourthOutputPath))

        XCTAssertFalse(vm.requestClearFinished())
        XCTAssertEqual(vm.pendingUnsavedClearCount, 1)
        vm.confirmClearFinished()
        XCTAssertNil(vm.pendingUnsavedClearCount)
        XCTAssertTrue(queue.items.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: fourthOutputPath))
    }
    @MainActor
    func testHoldToStopThresholdAtTwentyPhotosDistinguishesSmallAndLargeBatches() async throws {
        XCTAssertEqual(JXLConversionQueue.holdToStopThreshold, 20)
        XCTAssertFalse(JXLHoldToStopPolicy.requiresHold(batchPhotoCount: 0))
        XCTAssertFalse(JXLHoldToStopPolicy.requiresHold(batchPhotoCount: 1))
        XCTAssertFalse(JXLHoldToStopPolicy.requiresHold(batchPhotoCount: 20))
        XCTAssertTrue(JXLHoldToStopPolicy.requiresHold(batchPhotoCount: 21))
        XCTAssertTrue(JXLHoldToStopPolicy.requiresHold(batchPhotoCount: 40))

        XCTAssertEqual(JXLHoldToStopPolicy.progress(forElapsed: 0), 0.0, accuracy: 0.0001)
        XCTAssertFalse(JXLHoldToStopPolicy.isComplete(forElapsed: 0))
        let midElapsed = JXLHoldToStopPolicy.holdDuration * 0.5
        XCTAssertEqual(JXLHoldToStopPolicy.progress(forElapsed: midElapsed), 0.5, accuracy: 0.0001)
        XCTAssertFalse(JXLHoldToStopPolicy.isComplete(forElapsed: midElapsed))
        XCTAssertEqual(JXLHoldToStopPolicy.progress(forElapsed: JXLHoldToStopPolicy.holdDuration), 1.0, accuracy: 0.0001)
        XCTAssertTrue(JXLHoldToStopPolicy.isComplete(forElapsed: JXLHoldToStopPolicy.holdDuration))

        let engine = FlowMockEngine()
        let queue = JXLConversionQueue(engine: engine, storageDirectory: tempDir.appendingPathComponent("q-hold-stop"))
        let vm = JXLConvertViewModel(engine: engine, queue: queue, userDefaults: defaults, autoConverter: nil)

        let srcDir = tempDir.appendingPathComponent("hold-stop-inputs", isDirectory: true)
        try FileManager.default.createDirectory(at: srcDir, withIntermediateDirectories: true)
        var pool: [JXLPickedPhoto] = []
        for idx in 1...26 {
            pool.append(try Self.writeTestPNG(to: srcDir.appendingPathComponent("BatchItem-\(idx).png")))
        }

        await engine.pauseFile(named: "BatchItem-1.png")
        let batch20 = try JXLFilesService.importSecurityScopedURLs(pool.prefix(20).map(\.stagedFileURL))
        _ = queue.enqueueFiles(batch20, options: JXLEncodeOptions(fidelity: .lossy(quality: 90), effort: 3), autoStart: true)
        XCTAssertEqual(queue.activeBatchPhotoCount, 20)
        XCTAssertFalse(queue.requiresHoldToStop)
        XCTAssertTrue(queue.stopFromTap())
        await engine.resumeFile(named: "BatchItem-1.png")
        await queue.waitUntilIdle()
        XCTAssertEqual(queue.pendingCount, 0)
        XCTAssertEqual(queue.activeBatchPhotoCount, 0)

        await engine.pauseFile(named: "BatchItem-9.png")
        let batch21 = try JXLFilesService.importSecurityScopedURLs(pool.prefix(21).map(\.stagedFileURL))
        _ = queue.enqueueFiles(batch21, options: JXLEncodeOptions(fidelity: .lossy(quality: 90), effort: 3), autoStart: true)
        while true {
            let reachedNinth = await engine.hasEntered(filename: "BatchItem-9.png")
            if reachedNinth { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(queue.items.filter { $0.state == .completed }.count, 8)
        XCTAssertEqual(queue.pendingCount, 13)
        XCTAssertEqual(queue.activeBatchPhotoCount, 21)
        XCTAssertTrue(queue.requiresHoldToStop)

        let stoppedByTap = queue.stopFromTap()
        XCTAssertFalse(stoppedByTap)
        XCTAssertTrue(queue.showingHoldToStopHint)
        XCTAssertEqual(queue.pendingCount, 13)

        queue.stopFromCompletedHold()
        XCTAssertFalse(queue.showingHoldToStopHint)
        await engine.resumeFile(named: "BatchItem-9.png")
        await queue.waitUntilIdle()
        XCTAssertEqual(queue.pendingCount, 0)
        XCTAssertEqual(queue.items.count, 8)
        queue.clearFinished()

        let finished23 = try JXLFilesService.importSecurityScopedURLs(pool.prefix(23).map(\.stagedFileURL))
        _ = queue.enqueueFiles(finished23, options: JXLEncodeOptions(fidelity: .lossy(quality: 90), effort: 3), autoStart: true)
        await queue.waitUntilIdle()
        XCTAssertEqual(queue.items.filter { $0.state == .completed }.count, 23)
        XCTAssertEqual(queue.activeBatchPhotoCount, 0)
        XCTAssertFalse(queue.requiresHoldToStop)

        await engine.pauseFile(named: "BatchItem-24.png")
        let smallFollowUp = try JXLFilesService.importSecurityScopedURLs(pool[23..<26].map(\.stagedFileURL))
        _ = queue.enqueueFiles(smallFollowUp, options: JXLEncodeOptions(fidelity: .lossy(quality: 90), effort: 3), autoStart: true)
        XCTAssertEqual(queue.activeBatchPhotoCount, 3)
        XCTAssertFalse(queue.requiresHoldToStop)
        XCTAssertTrue(queue.stopFromTap())
        await engine.resumeFile(named: "BatchItem-24.png")
        await queue.waitUntilIdle()
        XCTAssertEqual(queue.items.count, 23)
        queue.clearFinished()

        await engine.pauseFile(named: "BatchItem-1.png")
        let gate = ControlledICloudDownloadGate()
        let streamTask = vm.startPickedPhotoImport(
            Array(0..<22),
            stagingDirectory: srcDir,
            autoStart: true
        ) { [pool] idx, _ in
            await gate.waitForRelease(index: idx)
            return pool[idx]
        }

        await gate.release(index: 0)
        while queue.pendingCount < 1 {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(queue.activeBatchPhotoCount, 22)
        XCTAssertTrue(queue.requiresHoldToStop)
        XCTAssertFalse(queue.stopFromTap())

        queue.stopFromCompletedHold()
        await engine.resumeFile(named: "BatchItem-1.png")
        for idx in 1..<22 {
            await gate.release(index: idx)
        }
        _ = await streamTask.value
        await queue.waitUntilIdle()
        XCTAssertTrue(queue.items.isEmpty)
    }

    @MainActor
    func testCancelActiveImportsResetsReadingCountImmediatelyAndSuppressesFalseFailureAlert() async throws {
        let engine = FlowMockEngine()
        let queue = JXLConversionQueue(engine: engine, storageDirectory: tempDir.appendingPathComponent("q-cancel-reading"))
        let vm = JXLConvertViewModel(engine: engine, queue: queue, userDefaults: defaults, autoConverter: nil)

        let stagingDir = tempDir.appendingPathComponent("app.jpegxl.picker-cancel", isDirectory: true)
        try FileManager.default.createDirectory(at: stagingDir, withIntermediateDirectories: true)
        let picked1 = try Self.writeTestPNG(to: stagingDir.appendingPathComponent("Cancel-1.png"))
        let picked2 = try Self.writeTestPNG(to: stagingDir.appendingPathComponent("Cancel-2.png"))

        let gate = ControlledICloudDownloadGate()
        let importTask = vm.startPickedPhotoImport(
            [0, 1],
            stagingDirectory: stagingDir,
            autoStart: true
        ) { idx, _ in
            await gate.waitForRelease(index: idx)
            return idx == 0 ? picked1 : picked2
        }

        XCTAssertEqual(vm.readingCount, 2)
        XCTAssertNil(vm.problem)

        vm.cancelActiveImports()
        XCTAssertEqual(vm.readingCount, 0, "Stop on Reading banner must clear readingCount immediately")
        XCTAssertEqual(vm.statusMessage, "Canceled.")
        XCTAssertNil(vm.problem)

        await gate.release(index: 0)
        await gate.release(index: 1)
        _ = await importTask.value
        await queue.waitUntilIdle()

        XCTAssertEqual(vm.readingCount, 0)
        XCTAssertNil(vm.problem, "Canceling an in-flight read before any item loads must not show a false error alert")
        XCTAssertTrue(queue.items.isEmpty)
    }

    @MainActor
    func testStopEndsAFileImportToo() async throws {
        let queue = JXLConversionQueue(engine: FlowMockEngine(), storageDirectory: tempDir.appendingPathComponent("q-stop-files"))
        let vm = JXLConvertViewModel(engine: FlowMockEngine(), queue: queue, userDefaults: defaults, autoConverter: nil)
        let folder = tempDir.appendingPathComponent("stop-files", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let files = try (1...8).map { try Self.writeTestPNG(to: folder.appendingPathComponent("File-\($0).png")).stagedFileURL }
        let reading = Task { await vm.handleImportedURLsAsync(files) }
        for _ in 0..<1_000 where vm.readingCount == 0 { await Task.yield() }
        XCTAssertEqual(vm.readingCount, files.count)
        queue.stop()
        XCTAssertEqual(vm.readingCount, 0)
        await reading.value
        await queue.waitUntilIdle()
        XCTAssertTrue(queue.items.isEmpty)
        XCTAssertNil(vm.problem)
    }

    @MainActor
    func testItemAccessibilityHintPreservesFailedErrorMessageAlongsideOpenHint() {
        var item = JXLQueueItem(
            id: "failed-1",
            filename: "broken.png",
            sourceFilePath: "/tmp/broken.png",
            sourceBytes: 1024,
            options: JXLEncodeOptions(),
            state: .failed,
            errorMessage: "Corrupted PNG chunk."
        )
        XCTAssertEqual(
            JXLLibraryScreen.itemAccessibilityHint(for: item, defaultHint: "Opens this photo."),
            "Corrupted PNG chunk. Opens this photo."
        )
        item.state = .completed
        XCTAssertEqual(
            JXLLibraryScreen.itemAccessibilityHint(for: item, defaultHint: "Opens this photo."),
            "Opens this photo."
        )
    }
}
