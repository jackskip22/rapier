// SPDX-License-Identifier: MIT
import CoreGraphics
import Darwin
import Foundation
import ImageIO
import Photos
import SwiftUI
import Synchronization
import UIKit
import UniformTypeIdentifiers
import XCTest
@testable import JPEGXL

private actor AuditRetryMockEngine: JXLEngineProtocol {
    nonisolated let cannedJXL = Data([0xFF, 0x0A, 0x10, 0x20, 0x30, 0x40, 0x50, 0x60])
    private(set) var attemptsByName: [String: Int] = [:]

    func attemptCount(for filename: String) -> Int {
        attemptsByName[filename] ?? 0
    }

    func encode(
        _ data: Data,
        fileName: String?,
        options: JXLEncodeOptions,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput {
        let key = fileName ?? "data"
        let count = (attemptsByName[key] ?? 0) + 1
        attemptsByName[key] = count
        if key.contains("transient") && count == 1 {
            throw JXLError(code: "JXL_WORKER", message: "WebContent process terminated mid-encode.")
        }
        if key.contains("malformed") {
            throw JXLError(code: "JXL_BRIDGE", message: "Engine output payload missing or malformed.")
        }
        return JXLEncodeOutput(
            bytes: cannedJXL,
            width: 32,
            height: 24,
            kept: .pixels,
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
        let count = (attemptsByName[name] ?? 0) + 1
        attemptsByName[name] = count
        if name.contains("transient") && count == 1 {
            throw JXLError(code: "JXL_WORKER", message: "WebContent process terminated mid-encode.")
        }
        if name.contains("malformed") {
            throw JXLError(code: "JXL_BRIDGE", message: "Engine output payload missing or malformed.")
        }
        let srcBytes = (try? Data(contentsOf: url).count) ?? 0
        return JXLEncodeOutput(
            bytes: cannedJXL,
            width: 32,
            height: 24,
            kept: .pixels,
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
        try await encode(jpegData, fileName: "recompress.jpg", options: JXLEncodeOptions(fidelity: .exact, effort: effort), onProgress: onProgress)
    }

    func restoreJPEG(_ jxlData: Data) async throws -> Data { Data() }

    func decode(_ jxlData: Data) async throws -> JXLDecodedImage {
        JXLDecodedImage(rgbaBytes: Data(repeating: 200, count: 16 * 16 * 4), width: 16, height: 16, bitDepth: 8)
    }

    func inspect(_ jxlData: Data) async throws -> JXLHeaderInfo {
        JXLHeaderInfo(
            width: 32,
            height: 24,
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

private actor AuditAutoVerifyMockEngine: JXLEngineProtocol {
    nonisolated let cannedJXL = Data([0xFF, 0x0A, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77])
    private var cancelNextVerify = false
    private(set) var verifyCalls = 0

    func setCancelNextVerify(_ flag: Bool) {
        cancelNextVerify = flag
    }

    func encode(
        _ data: Data,
        fileName: String?,
        options: JXLEncodeOptions,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput {
        JXLEncodeOutput(
            bytes: cannedJXL,
            width: 32,
            height: 24,
            kept: .jpegBytes,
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
        let size = (try? Data(contentsOf: url).count) ?? 0
        return JXLEncodeOutput(
            bytes: cannedJXL,
            width: 32,
            height: 24,
            kept: .jpegBytes,
            meetsTarget: true,
            sha256: JXLDigest.sha256Hex(cannedJXL),
            originalBytes: size,
            usedWebGPU: false
        )
    }

    func recompressJPEG(
        _ jpegData: Data,
        effort: Int,
        gainMap: Bool,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput {
        try await encode(jpegData, fileName: "auto.jpg", options: JXLEncodeOptions(fidelity: .exact, effort: effort), onProgress: onProgress)
    }

    func restoreJPEG(_ jxlData: Data) async throws -> Data { Data() }

    func decode(_ jxlData: Data) async throws -> JXLDecodedImage {
        JXLDecodedImage(rgbaBytes: Data(repeating: 180, count: 16 * 16 * 4), width: 16, height: 16, bitDepth: 8)
    }

    func inspect(_ jxlData: Data) async throws -> JXLHeaderInfo {
        JXLHeaderInfo(
            width: 32,
            height: 24,
            bitDepth: 8,
            hasAlpha: false,
            isAnimated: false,
            hasJPEGReconstruction: true,
            hasExif: false,
            hasXMP: false
        )
    }

    func verifyArchiveCandidate(originalData: Data, encodedJXL: Data) async throws -> Bool { true }

    func verifyConvertedOutput(
        sourceURL: URL,
        encodedBytes: Data,
        options: JXLEncodeOptions,
        keptKind: JXLKeptKind?,
        achievedQuality: Double?,
        measured: String?
    ) async throws -> JXLConvertedPicture {
        verifyCalls += 1
        if cancelNextVerify {
            cancelNextVerify = false
            throw CancellationError()
        }
        return encodedBytes == cannedJXL ? .asAsked : .different
    }
}

private final class AuditMockAutoPhotoBackend: JXLAutoPhotoLibraryBackend, Sendable {
    private struct State: Sendable {
        var currentToken = Data("tok-1".utf8)
        var tokenCounter = 1
        var pendingBatches: [JXLAutoPersistentChangeBatch] = []
        var seeded: [String: (data: Data, filename: String, custody: JXLArchiveAssetCustody, metadata: JXLAssetMetadata)] = [:]
        var savedByID: [String: Data] = [:]
        var saveCallCount = 0
        var cancelsNextReadBack = false
    }

    private let state = Mutex(State())

    var saveCallCount: Int {
        state.withLock { $0.saveCallCount }
    }

    func cancelNextReadBack() {
        state.withLock { $0.cancelsNextReadBack = true }
    }

    func seedJPEG(id: String, data: Data, filename: String) {
        let sha = JXLDigest.sha256Hex(data)
        let date = Date(timeIntervalSince1970: 1_733_500_000)
        let identity = JXLArchiveResourceIdentity(
            assetLocalIdentifier: id,
            kind: .photo,
            uniformTypeIdentifier: UTType.jpeg.identifier,
            originalFilename: filename,
            pixelWidth: 32,
            pixelHeight: 24,
            byteCount: data.count,
            sha256: sha
        )
        let custody = JXLArchiveAssetCustody(
            mediaTypeIsImage: true,
            resources: [.photo],
            isLivePhoto: false,
            hasAdjustments: false,
            adjustmentFormatIdentifier: nil,
            modificationDate: date,
            checkedResource: identity
        )
        let metadata = JXLAssetMetadata(
            localIdentifier: id,
            originalFilename: filename,
            uniformTypeIdentifier: UTType.jpeg.identifier,
            creationDate: date,
            location: nil,
            isFavorite: false,
            albumLocalIdentifiers: []
        )
        state.withLock { s in
            s.seeded[id] = (data, filename, custody, metadata)
            s.tokenCounter += 1
            let next = Data("tok-\(s.tokenCounter)".utf8)
            s.currentToken = next
            s.pendingBatches.append(
                JXLAutoPersistentChangeBatch(
                    insertedAssetIdentifiers: [id],
                    deletedAssetIdentifiers: [],
                    newTokenData: next
                )
            )
        }
    }

    func authorizationStatus() -> PHAuthorizationStatus { .authorized }
    func requestReadWriteAuthorization() async -> PHAuthorizationStatus { .authorized }
    func currentChangeTokenData() -> Data? {
        state.withLock { $0.currentToken }
    }

    func fetchChanges(since tokenData: Data) throws -> JXLAutoPersistentChangeBatch {
        state.withLock { s in
            guard !s.pendingBatches.isEmpty else {
                return JXLAutoPersistentChangeBatch(insertedAssetIdentifiers: [], deletedAssetIdentifiers: [], newTokenData: s.currentToken)
            }
            var inserted: [String] = []
            var latest = tokenData
            for batch in s.pendingBatches {
                inserted.append(contentsOf: batch.insertedAssetIdentifiers)
                latest = batch.newTokenData
            }
            s.pendingBatches.removeAll()
            return JXLAutoPersistentChangeBatch(insertedAssetIdentifiers: inserted, deletedAssetIdentifiers: [], newTokenData: latest)
        }
    }

    func inspectInsertedAsset(localIdentifier: String, into stagingDirectory: URL) async throws -> JXLAutoInspectedAsset? {
        let item = state.withLock { $0.seeded[localIdentifier] }
        guard let item else { return nil }
        try FileManager.default.createDirectory(at: stagingDirectory, withIntermediateDirectories: true)
        let dst = stagingDirectory.appendingPathComponent("\(UUID().uuidString.prefix(8))-\(item.filename)")
        try item.data.write(to: dst, options: .atomic)
        let picked = JXLPickedPhoto(
            stagedFileURL: dst,
            byteCount: item.data.count,
            sha256: JXLDigest.sha256Hex(item.data),
            metadata: item.metadata
        )
        return .loaded(picked: picked, custody: item.custody, mediaSubtypesRaw: 0)
    }

    func assetExists(localIdentifier: String) async -> Bool {
        state.withLock { $0.seeded[localIdentifier] != nil || $0.savedByID[localIdentifier] != nil }
    }

    func currentCustody(localIdentifier: String) async throws -> JXLArchiveAssetCustody {
        try state.withLock { s in
            guard let item = s.seeded[localIdentifier] else {
                throw JXLError(code: "JXL_INPUT", message: "Missing asset \(localIdentifier)")
            }
            return item.custody
        }
    }

    func saveNewJPEGXLAsset(
        fileURL: URL,
        preferredFilename: String,
        metadata: JXLAssetMetadata,
        removeLocation: Bool,
        movie: URL?
    ) async throws -> String {
        let jxlData = try Data(contentsOf: fileURL)
        return state.withLock { s in
            s.saveCallCount += 1
            let savedID = "audit-saved-\(s.saveCallCount)"
            s.savedByID[savedID] = jxlData
            return savedID
        }
    }

    func ownPicture(localIdentifier: String) async -> UIImage? { nil }
    func movie(of localIdentifier: String, into directory: URL) async throws -> (file: URL, sha256: String)? { nil }
    func readStoredAssetBytes(localIdentifier: String) async throws -> Data {
        try state.withLock { s in
            if s.cancelsNextReadBack {
                s.cancelsNextReadBack = false
                throw CancellationError()
            }
            guard let bytes = s.savedByID[localIdentifier] else {
                throw JXLError(code: "JXL_IO", message: "Missing saved bytes for \(localIdentifier)")
            }
            return bytes
        }
    }

    func carryLibraryChanges(_ pairs: [(original: String, replacement: String)], withPlace: Bool) async throws {}
    func deleteOriginalAssets(_ pairs: [(original: String, replacement: String, changed: Date?)]) async throws {
        state.withLock { s in
            for pair in pairs {
                s.seeded.removeValue(forKey: pair.original)
            }
        }
    }
}

final class JPEGXLRecoveryAndContainerTests: XCTestCase {
    private var tempDir: URL!

    override func setUpWithError() throws {
        tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("app.jpegxl.solid-audit-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        JXLTestEnvironment.update { $0.availableCapacityProvider = nil; $0.safetyReserveBytes = nil }
        JXLTestEnvironment.update { $0.maxAttachmentBytes = nil }
        if let tempDir {
            try? FileManager.default.removeItem(at: tempDir)
        }
    }

    private static func makeSamplePNG(width: Int = 24, height: Int = 18) throws -> Data {
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        fmt.opaque = true
        let image = UIGraphicsImageRenderer(size: CGSize(width: width, height: height), format: fmt).image { ctx in
            UIColor(red: 0.18, green: 0.52, blue: 0.84, alpha: 1.0).setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        }
        guard let png = image.pngData() else {
            throw JXLError(code: "JXL_INPUT", message: "Could not synthesize sample PNG.")
        }
        return png
    }

    private static func makeSampleJPEG(width: Int = 32, height: Int = 24) throws -> Data {
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        fmt.opaque = true
        let image = UIGraphicsImageRenderer(size: CGSize(width: width, height: height), format: fmt).image { ctx in
            UIColor(red: 0.78, green: 0.34, blue: 0.22, alpha: 1.0).setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        }
        guard let jpg = image.jpegData(compressionQuality: 0.9) else {
            throw JXLError(code: "JXL_INPUT", message: "Could not synthesize sample JPEG.")
        }
        return jpg
    }

    @MainActor
    func testSchemeHandlerPurgesGainMapSiblingInputsOnClearAndCancel() async throws {
        let handler = try JXLSchemeHandler()
        defer { handler.stop() }

        handler.beginJob(id: "job-hdr-gm", expectedOutputs: ["result"])
        handler.registerInput(key: "job-hdr-gm", source: .data(Data([1, 2, 3, 4])))
        handler.registerInput(key: "job-hdr-gm.gmjpeg", source: .data(Data([5, 6, 7, 8])))
        XCTAssertEqual(handler.heldPayloadCount, 2)
        handler.clearJobBuffers(jobId: "job-hdr-gm")
        XCTAssertEqual(handler.heldPayloadCount, 0, "clearJobBuffers must remove <jobId>.gmjpeg sibling payloads")

        handler.beginJob(id: "job-cancel-gm", expectedOutputs: ["result"])
        handler.registerInput(key: "job-cancel-gm", source: .data(Data([9, 10])))
        handler.registerInput(key: "job-cancel-gm.gmjpeg", source: .data(Data([11, 12])))
        XCTAssertEqual(handler.heldPayloadCount, 2)
        handler.cancelJob(id: "job-cancel-gm")
        XCTAssertEqual(handler.heldPayloadCount, 0, "cancelJob must remove <jobId>.gmjpeg sibling payloads")

        let (htmlData, http) = try await JXLMockURLSchemeTask.performGet(on: handler, url: handler.pageURL)
        XCTAssertEqual(http.statusCode, 200)
        XCTAssertFalse(htmlData.isEmpty)
    }

    func testEngineSurvivesBackgroundResumeAndWebContentCrashWithoutPayloadLeak() async throws {
        let engine = JXLEngine()
        let png = try Self.makeSamplePNG()
        let jpg = try Self.makeSampleJPEG()

        let firstOut = try await engine.encode(
            png,
            fileName: "first.png",
            options: JXLEncodeOptions(fidelity: .exact, effort: 3),
            onProgress: nil
        )
        XCTAssertTrue(JXLSignature.isValidJPEGXL(firstOut.bytes))

        let handlerBefore = await engine.schemeHandlerForTesting
        XCTAssertNotNil(handlerBefore)
        await engine.simulateBackgroundResumeForTesting()

        let recompressed = try await engine.recompressJPEG(jpg, effort: 3, gainMap: true, onProgress: nil)
        let handlerAfter = await engine.schemeHandlerForTesting
        XCTAssertTrue(handlerBefore === handlerAfter, "Custom scheme handler persists across background resume without rebind")
        let restored = try await engine.restoreJPEG(recompressed.bytes)
        XCTAssertEqual(restored, jpg)

        await engine.simulateProcessCrashForTesting()
        let postCrash = try await engine.encode(
            png,
            fileName: "after-crash.png",
            options: JXLEncodeOptions(fidelity: .exact, effort: 3),
            onProgress: nil
        )
        XCTAssertTrue(JXLSignature.isValidJPEGXL(postCrash.bytes))
        let counters = await engine.webHostCountersForTesting()
        XCTAssertGreaterThanOrEqual(counters.reloads, 1)
        let held = await engine.heldServerPayloadsForTesting
        XCTAssertEqual(held, 0)
    }

    func testSharedContainerAtomicBatchPublishHidesHalfBatchesAndSelfHealsCorruptBatches() throws {
        let queueRoot = tempDir.appendingPathComponent("SharedQueue", isDirectory: true)
        let corruptBatchDir = queueRoot.appendingPathComponent("batch-corrupt-1", isDirectory: true)
        try FileManager.default.createDirectory(at: corruptBatchDir, withIntermediateDirectories: true)
        try Data("{corrupt-json-payload".utf8).write(
            to: corruptBatchDir.appendingPathComponent("manifest.json"),
            options: .atomic
        )

        let container = JXLSharedContainer(overrideRootDirectory: queueRoot)
        XCTAssertEqual(container.pendingItems(), [], "Corrupt published batch folder must self-heal and be removed")
        XCTAssertFalse(FileManager.default.fileExists(atPath: corruptBatchDir.path))

        let sampleA = tempDir.appendingPathComponent("shared-a.png")
        let sampleB = tempDir.appendingPathComponent("shared-b.png")
        let png = try Self.makeSamplePNG()
        try png.write(to: sampleA, options: .atomic)
        try png.write(to: sampleB, options: .atomic)

        let inFlight = container.beginBatch()
        let itemA = try inFlight.addFile(from: sampleA, preferredFilename: "shared-a.png")
        XCTAssertTrue(container.pendingItems().isEmpty, "Unpublished .batch-<uuid> folder must never expose a half batch")
        let itemB = try inFlight.addFile(from: sampleB, preferredFilename: "shared-b.png")
        XCTAssertTrue(container.pendingItems().isEmpty, "Items remain hidden until atomic moveItem publish")

        _ = try inFlight.publish()
        XCTAssertEqual(container.pendingItems().map(\.id), [itemA.id, itemB.id])

        let canceledBatch = container.beginBatch()
        _ = try canceledBatch.addFile(from: sampleA, preferredFilename: "canceled.png")
        canceledBatch.discard()
        XCTAssertEqual(container.pendingItems().map(\.id), [itemA.id, itemB.id])
    }

    func testCropPixels8And16RejectTruncatedAndInvalidBuffersWithoutCrashing() {
        let spec = JXLCropSpec(angle: 10, cx: 0.02, cy: -0.02, hw: 0.35, hh: 0.35)
        let straightSpec = JXLCropSpec(angle: 0, cx: 0, cy: 0, hw: 0.4, hh: 0.4)

        let truncated8 = JXLCropMath.cropPixels8(Data(repeating: 255, count: 16), width: 16, height: 16, crop: spec)
        XCTAssertEqual(truncated8.width, 0)
        XCTAssertEqual(truncated8.height, 0)
        XCTAssertTrue(truncated8.data.isEmpty)

        let zeroDim8 = JXLCropMath.cropPixels8(Data(repeating: 255, count: 64), width: 0, height: 8, crop: straightSpec)
        XCTAssertTrue(zeroDim8.data.isEmpty)

        let overflow16 = JXLCropMath.cropPixels16(Data(repeating: 128, count: 64), width: Int.max / 2, height: 8, crop: spec)
        XCTAssertTrue(overflow16.data.isEmpty)

        let truncated16 = JXLCropMath.cropPixels16(Data(repeating: 128, count: 32), width: 8, height: 8, crop: straightSpec)
        XCTAssertTrue(truncated16.data.isEmpty)

        let valid8 = JXLCropMath.cropPixels8(Data(repeating: 200, count: 8 * 8 * 4), width: 8, height: 8, crop: straightSpec)
        XCTAssertGreaterThan(valid8.width, 0)
        XCTAssertEqual(valid8.data.count, valid8.width * valid8.height * 4)

        let valid16 = JXLCropMath.cropPixels16(Data(repeating: 200, count: 8 * 8 * 8), width: 8, height: 8, crop: spec)
        XCTAssertGreaterThan(valid16.width, 0)
        XCTAssertEqual(valid16.data.count, valid16.width * valid16.height * 8)
    }

    @MainActor
    func testContainerPathRebaserRelocatesStaleQueueAndSharedContainerPathsAcrossAppUpgrade() async throws {
        let newQueueRoot = tempDir.appendingPathComponent("app.jpegxl.queue", isDirectory: true)
        let newOutputs = newQueueRoot.appendingPathComponent("outputs", isDirectory: true)
        let newSharedRoot = tempDir.appendingPathComponent("SharedQueue", isDirectory: true)
        let newSharedFiles = newSharedRoot.appendingPathComponent("files", isDirectory: true)
        try FileManager.default.createDirectory(at: newOutputs, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: newSharedFiles, withIntermediateDirectories: true)

        let sourceFile = newSharedFiles.appendingPathComponent("shared-1-Photo.png")
        let outputFile = newOutputs.appendingPathComponent("Photo.jxl")
        let png = try Self.makeSamplePNG()
        try png.write(to: sourceFile, options: .atomic)
        try Data([0xFF, 0x0A, 0x11, 0x22]).write(to: outputFile, options: .atomic)

        let staleSource = "/var/mobile/Containers/Data/Application/OLD-UUID-1111/SharedQueue/files/shared-1-Photo.png"
        let staleOutput = "/var/mobile/Containers/Data/Application/OLD-UUID-2222/Library/Application Support/app.jpegxl.queue/outputs/Photo.jxl"

        XCTAssertEqual(
            JXLContainerPathRebaser.rebasePath(staleSource, storageDirectory: newQueueRoot, sharedContainerRoot: newSharedRoot),
            sourceFile.path
        )
        XCTAssertEqual(
            JXLContainerPathRebaser.rebasePath(staleOutput, storageDirectory: newQueueRoot, sharedContainerRoot: newSharedRoot),
            outputFile.path
        )

        let staleItem = JXLQueueItem(
            filename: "Photo.png",
            sourceFilePath: staleSource,
            sourceBytes: png.count,
            options: JXLEncodeOptions(fidelity: .exact, effort: 3),
            state: .completed,
            progress: 1.0,
            outputFilePath: staleOutput,
            outputBytes: 4,
            outputSha256: JXLDigest.sha256Hex(Data([0xFF, 0x0A, 0x11, 0x22]))
        )
        let encodedState = try JSONEncoder().encode([staleItem])
        try encodedState.write(to: newQueueRoot.appendingPathComponent("queue-state.json"), options: .atomic)

        let sharedContainer = JXLSharedContainer(overrideRootDirectory: newSharedRoot)
        let mockEngine = AuditRetryMockEngine()
        let queue = JXLConversionQueue(engine: mockEngine, storageDirectory: newQueueRoot, sharedContainer: sharedContainer)
        let loaded = try XCTUnwrap(queue.items.first)
        XCTAssertEqual(loaded.sourceFilePath, sourceFile.path)
        XCTAssertEqual(loaded.outputFilePath, outputFile.path)
    }

    @MainActor
    func testQueueRetriesTransientWorkerCrashOnceWithoutRetryingPermanentBridgeRefusal() async throws {
        let engine = AuditRetryMockEngine()
        let queueDir = tempDir.appendingPathComponent("q-retry", isDirectory: true)
        let queue = JXLConversionQueue(engine: engine, storageDirectory: queueDir)

        let png = try Self.makeSamplePNG()
        let transientURL = tempDir.appendingPathComponent("transient.png")
        let malformedURL = tempDir.appendingPathComponent("malformed.png")
        try png.write(to: transientURL, options: .atomic)
        try png.write(to: malformedURL, options: .atomic)

        let sha = JXLDigest.sha256Hex(png)
        let files = [
            JXLImportedFile(originalFilename: "transient.png", stagedURL: transientURL, byteCount: png.count, sha256: sha),
            JXLImportedFile(originalFilename: "malformed.png", stagedURL: malformedURL, byteCount: png.count, sha256: sha),
        ]
        _ = queue.enqueueFiles(files, options: JXLEncodeOptions(fidelity: .exact, effort: 3), autoStart: true)

        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline {
            let doneCount = queue.items.filter { $0.state == .completed || $0.state == .failed }.count
            if doneCount == 2 { break }
            try await Task.sleep(for: .milliseconds(30))
        }
        queue.stop()

        let transientItem = try XCTUnwrap(queue.items.first { $0.filename == "transient.png" })
        let malformedItem = try XCTUnwrap(queue.items.first { $0.filename == "malformed.png" })

        XCTAssertEqual(transientItem.state, .completed, "Transient JXL_WORKER termination must recover on single automatic retry")
        let transientAttempts = await engine.attemptCount(for: "transient.png")
        XCTAssertEqual(transientAttempts, 2)

        XCTAssertEqual(malformedItem.state, .failed, "Permanent JXL_BRIDGE refusal must not double-retry")
        let malformedAttempts = await engine.attemptCount(for: "malformed.png")
        XCTAssertEqual(malformedAttempts, 1)
        XCTAssertEqual(malformedItem.errorMessage, "The converter stopped. Try again.")
    }

    @MainActor
    func testAutoConverterPreservesInflightOnCancellationAndReusesSavedAssetIdentifier() async throws {
        let suiteName = "app.jpegxl.solid-audit.defaults.\(UUID().uuidString.lowercased())"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let engine = AuditAutoVerifyMockEngine()
        let backend = AuditMockAutoPhotoBackend()
        let registry = JXLAutoAppSavedRegistry(storageURL: tempDir.appendingPathComponent("auto-reg.json"))
        let queue = JXLConversionQueue(engine: engine, storageDirectory: tempDir.appendingPathComponent("q-auto"))
        let converter = JXLAutoPhotoConverter(
            queue: queue,
            engine: engine,
            photoBackend: backend,
            userDefaults: defaults,
            storageDirectory: tempDir.appendingPathComponent("auto-state"),
            appSavedRegistry: registry,
            requireNativeImageIODecode: false
        )

        var prefs = JXLConverterPreferences.load(from: defaults)
        prefs.convertNewPictures = true
        prefs.deleteVerifiedOriginals = true
        prefs.save(to: defaults)
        await converter.handleConvertNewPicturesChanged(isEnabled: true)

        let jpg = try Self.makeSampleJPEG()
        backend.seedJPEG(id: "orig-cancel-resume", data: jpg, filename: "SavedWeb.jpg")

        await engine.setCancelNextVerify(true)
        await converter.runBackgroundPass()
        XCTAssertEqual(backend.saveCallCount, 0, "A file whose check was cut off must not be in Photos")
        XCTAssertEqual(converter.summary.convertedCount, 0)

        backend.cancelNextReadBack()
        await converter.finalizeCompletedAutoItems()
        XCTAssertEqual(backend.saveCallCount, 1, "First pass should have saved the replacement asset once")
        XCTAssertEqual(converter.summary.convertedCount, 0, "Interrupted verification must not prematurely mark asset converted")
        XCTAssertTrue(converter.pendingDeletionIdentifiers.isEmpty)
        XCTAssertNil(converter.failureReason(forOriginalIdentifier: "orig-cancel-resume"))

        await converter.finalizeCompletedAutoItems()
        XCTAssertEqual(backend.saveCallCount, 1, "Finalization after cancellation must reuse existing savedToPhotosAssetIdentifier")
        XCTAssertEqual(converter.summary.convertedCount, 1)
        XCTAssertEqual(converter.pendingDeletionIdentifiers, ["orig-cancel-resume"])
        queue.stop()
    }

    @MainActor
    func testFilesCoordinatorStreamingDocumentAndConvertViewModelAsyncStagingAndZipCleanup() async throws {
        let png = try Self.makeSamplePNG(width: 20, height: 12)
        let srcURL = tempDir.appendingPathComponent("coord.png")
        try png.write(to: srcURL, options: .atomic)
        let readBack = try JXLFilesService.coordinateReading(at: srcURL) { url in
            try Data(contentsOf: url)
        }
        XCTAssertEqual(readBack, png)

        let doc = JXLFileDocument(fileURL: srcURL)
        XCTAssertEqual(doc.sourceFileURL, srcURL)
        XCTAssertTrue(doc.data.isEmpty)
        XCTAssertEqual(try doc.contents(), png)
        let gone = JXLFileDocument(fileURL: tempDir.appendingPathComponent("gone.jxl"))
        XCTAssertThrowsError(try gone.contents(), "A file that is gone must not be saved as an empty one")

        let baseCG = try XCTUnwrap(UIImage(data: png)?.cgImage)
        let rotatedImage = UIImage(cgImage: baseCG, scale: 1.0, orientation: .right)
        let uprightPNG = try XCTUnwrap(JXLNormalizedPNG.pngData(for: rotatedImage))
        let uprightDecoded = try XCTUnwrap(UIImage(data: uprightPNG))
        XCTAssertEqual(Int(uprightDecoded.size.width), 12)
        XCTAssertEqual(Int(uprightDecoded.size.height), 20)

        let engine = AuditRetryMockEngine()
        let queue = JXLConversionQueue(engine: engine, storageDirectory: tempDir.appendingPathComponent("q-vm"))
        let vm = JXLConvertViewModel(engine: engine, queue: queue, userDefaults: nil, autoConverter: nil)

        let stagedURLs = await JXLDropStager.stageProviders([NSItemProvider(object: rotatedImage)]).urls
        XCTAssertEqual(stagedURLs.count, 1)
        defer {
            if let first = stagedURLs.first {
                try? FileManager.default.removeItem(at: first.deletingLastPathComponent())
            }
        }

        let imported = try JXLFilesService.importSecurityScopedURLs(stagedURLs)
        _ = await vm.submitImportedFilesAsync(
            imported,
            ephemeralDirectories: [stagedURLs[0].deletingLastPathComponent()],
            options: JXLEncodeOptions(fidelity: .exact, effort: 3),
            autoStart: true
        )

        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline {
            if queue.items.first?.state == .completed { break }
            try await Task.sleep(for: .milliseconds(30))
        }
        queue.stop()
        XCTAssertEqual(queue.items.first?.state, .completed)

        await vm.prepareAllFilesZipExportAsync()
        XCTAssertTrue(vm.hasTemporaryExportZipForTesting)
        XCTAssertEqual(vm.exportFilename, "rapier-jxl.zip")
        XCTAssertTrue(vm.exportDocument?.data.isEmpty ?? false, "Zip export document must reference disk URL rather than heap Data")

        vm.cleanupTemporaryExportZip()
        XCTAssertFalse(vm.hasTemporaryExportZipForTesting, "cleanupTemporaryExportZip must unlink temporary archive from disk")
    }

    @MainActor
    func testMemoryWarningPurgesMakerAndGlitchUndoStacksAndPlainErrorFormatterStripsNSErrorDomains() async throws {
        let maker = JXLAnimationMakerViewModel(engine: AuditRetryMockEngine())
        let frame1URL = tempDir.appendingPathComponent("f1.png")
        let frame2URL = tempDir.appendingPathComponent("f2.png")
        try Self.makeSamplePNG(width: 16, height: 16).write(to: frame1URL, options: .atomic)
        try Self.makeSamplePNG(width: 16, height: 16).write(to: frame2URL, options: .atomic)
        maker.importFileURLs([frame1URL, frame2URL])

        let deadline = Date().addingTimeInterval(5)
        while Date() < deadline {
            if maker.frames.count == 2 && !maker.isWorking { break }
            try await Task.sleep(for: .milliseconds(25))
        }
        XCTAssertEqual(maker.frames.count, 2)

        maker.toggleSelectAll()
        maker.performAction("copy")
        XCTAssertEqual(maker.frames.count, 4)
        XCTAssertTrue(maker.canUndo)
        maker.undo()
        XCTAssertEqual(maker.frames.count, 2)
        XCTAssertTrue(maker.canRedo)

        maker.handleMemoryWarning()
        XCTAssertFalse(maker.canUndo)
        XCTAssertFalse(maker.canRedo)
        XCTAssertEqual(maker.frames.count, 2, "Active timeline frames must survive memory warning")

        let glitch = JXLGlitchViewModel(engine: AuditRetryMockEngine())
        let png = try Self.makeSamplePNG(width: 32, height: 16)
        let cg = try XCTUnwrap(UIImage(data: png)?.cgImage)
        let rotated = UIImage(cgImage: cg, scale: 1.0, orientation: .right)
        glitch.applyPastedUIImage(rotated, stem: "upright")
        XCTAssertTrue(glitch.hasPicture)
        XCTAssertLessThan(glitch.workingWidth, glitch.workingHeight, "Rotated .right paste must preserve portrait aspect ratio")

        glitch.recordUndoSnapshot()
        glitch.setStrength(0.45, for: "dc_quant")
        XCTAssertTrue(glitch.canUndo)
        glitch.handleMemoryWarning()
        XCTAssertFalse(glitch.canUndo)
        XCTAssertTrue(glitch.hasPicture)

        let localizedCocoa = NSError(domain: NSCocoaErrorDomain, code: NSFileWriteUnknownError, userInfo: nil)
        XCTAssertEqual(
            JXLUserErrorFormatter.plainMessage(for: localizedCocoa, fallback: "Could not save file."),
            "The file couldn\u{2019}t be saved."
        )
        let rawCocoa = NSError(domain: "NSCocoaErrorDomain", code: 999_999, userInfo: nil)
        XCTAssertEqual(JXLUserErrorFormatter.plainMessage(for: rawCocoa, fallback: "Could not save file."), "Could not save file.")
        let rawDottedDomain = NSError(domain: "com.apple.Photos", code: -1, userInfo: nil)
        XCTAssertEqual(JXLUserErrorFormatter.plainMessage(for: rawDottedDomain, fallback: "Could not save file."), "Could not save file.")

        let memoryErr = JXLError(code: "JXL_MEMORY", message: "Jetsam budget exceeded")
        let memoryMsg = JXLUserErrorFormatter.plainMessage(for: memoryErr)
        XCTAssertFalse(memoryMsg.contains("JXL_MEMORY"))
        XCTAssertFalse(memoryMsg.contains(";"))

        let cancelCocoa = NSError(domain: NSCocoaErrorDomain, code: NSUserCancelledError, userInfo: nil)
        XCTAssertTrue(JXLUserErrorFormatter.isUserCanceled(cancelCocoa))
        XCTAssertTrue(JXLUserErrorFormatter.isUserCanceled(CancellationError()))
    }
}
