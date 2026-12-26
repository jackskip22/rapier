// SPDX-License-Identifier: MIT
import CoreGraphics
import Foundation
import ImageIO
import Observation
import Photos
import Synchronization
import UIKit
import UniformTypeIdentifiers
import XCTest
@testable import JPEGXL

private final class MockPhotoCachingBackend: JXLPhotoImageCaching, Sendable {
    struct CacheCall: Equatable, Sendable {
        let identifiers: [String]
        let targetSize: CGSize
    }

    private struct State: Sendable {
        var authorized: Bool
        var availableIDs: Set<String>
        var startedCalls: [CacheCall] = []
        var stoppedCalls: [CacheCall] = []
        var stopAllCallCount: Int = 0
        var invalidatedBatches: [Set<String>] = []
        var cancelledRequestIDs: [Int32] = []
        var requestedIdentifiers: [(String, CGSize)] = []
        var deferCompletion: Bool = false
        var nextReqID: Int32 = 100
        var pendingHandlers: [Int32: @Sendable (UIImage?, Bool) -> Void] = [:]
    }

    private let state: Mutex<State>
    private let sampleImage: UIImage

    var startedCalls: [CacheCall] { state.withLock { $0.startedCalls } }
    var stoppedCalls: [CacheCall] { state.withLock { $0.stoppedCalls } }
    var stopAllCallCount: Int { state.withLock { $0.stopAllCallCount } }
    var invalidatedBatches: [Set<String>] { state.withLock { $0.invalidatedBatches } }
    var cancelledRequestIDs: [Int32] { state.withLock { $0.cancelledRequestIDs } }
    var requestedIdentifiers: [(String, CGSize)] { state.withLock { $0.requestedIdentifiers } }
    var deferCompletion: Bool {
        get { state.withLock { $0.deferCompletion } }
        set { state.withLock { $0.deferCompletion = newValue } }
    }

    init(authorized: Bool = true, availableIDs: Set<String> = []) {
        self.state = Mutex(State(authorized: authorized, availableIDs: availableIDs))
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        self.sampleImage = UIGraphicsImageRenderer(size: CGSize(width: 64, height: 64), format: fmt).image { ctx in
            UIColor(red: 0.2, green: 0.55, blue: 0.85, alpha: 1.0).setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 64, height: 64))
        }
    }

    func isAuthorizedForReadWrite() -> Bool {
        state.withLock { $0.authorized }
    }

    func resolveAvailableIdentifiers(_ identifiers: [String]) -> [String] {
        state.withLock { s in
            guard s.authorized else { return [] }
            var seen = Set<String>()
            var out: [String] = []
            for id in identifiers where s.availableIDs.contains(id) && seen.insert(id).inserted {
                out.append(id)
            }
            return out
        }
    }

    func startCaching(assetIdentifiers: [String], targetSize: CGSize) {
        state.withLock { s in
            s.startedCalls.append(CacheCall(identifiers: assetIdentifiers, targetSize: targetSize))
        }
    }

    func stopCaching(assetIdentifiers: [String], targetSize: CGSize) {
        state.withLock { s in
            s.stoppedCalls.append(CacheCall(identifiers: assetIdentifiers, targetSize: targetSize))
        }
    }

    func stopCachingAll() {
        state.withLock { $0.stopAllCallCount += 1 }
    }

    func invalidateCachedAssets(identifiers: Set<String>) {
        state.withLock { $0.invalidatedBatches.append(identifiers) }
    }

    func requestThumbnail(
        assetIdentifier: String,
        targetSize: CGSize,
        resultHandler: @escaping @Sendable (UIImage?, Bool) -> Void
    ) -> Int32 {
        let img = sampleImage
        let outcome: (reqID: Int32, immediateImage: UIImage?)? = state.withLock { s in
            guard s.authorized, s.availableIDs.contains(assetIdentifier) else {
                return nil
            }
            s.nextReqID += 1
            let reqID = s.nextReqID
            s.requestedIdentifiers.append((assetIdentifier, targetSize))
            if s.deferCompletion {
                s.pendingHandlers[reqID] = resultHandler
                return (reqID, nil)
            }
            return (reqID, img)
        }
        guard let outcome else {
            resultHandler(nil, false)
            return PHInvalidImageRequestID
        }
        if let immediate = outcome.immediateImage {
            resultHandler(immediate, false)
        }
        return outcome.reqID
    }

    func cancelRequest(_ requestID: Int32) {
        let handler: (@Sendable (UIImage?, Bool) -> Void)? = state.withLock { s in
            s.cancelledRequestIDs.append(requestID)
            return s.pendingHandlers.removeValue(forKey: requestID)
        }
        handler?(nil, false)
    }
}

private actor ThumbsMockEngine: JXLEngineProtocol {
    private let cannedJXL = Data([0xFF, 0x0A, 0x00, 0x10, 0x40, 0x00, 0x80, 0x00])

    func encode(
        _ data: Data,
        fileName: String?,
        options: JXLEncodeOptions,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput {
        JXLEncodeOutput(
            bytes: cannedJXL,
            width: 64,
            height: 64,
            kept: .lossy,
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
        let count = ((try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
        return JXLEncodeOutput(
            bytes: cannedJXL,
            width: 64,
            height: 64,
            kept: .lossy,
            meetsTarget: true,
            sha256: JXLDigest.sha256Hex(cannedJXL),
            originalBytes: count,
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
            height: 64,
            kept: .jpegBytes,
            meetsTarget: true,
            sha256: JXLDigest.sha256Hex(cannedJXL),
            originalBytes: jpegData.count,
            usedWebGPU: false
        )
    }

    func restoreJPEG(_ jxlData: Data) async throws -> Data {
        Data()
    }

    func decode(_ jxlData: Data) async throws -> JXLDecodedImage {
        JXLDecodedImage(rgbaBytes: Data(repeating: 200, count: 16 * 16 * 4), width: 16, height: 16, bitDepth: 8)
    }

    func inspect(_ jxlData: Data) async throws -> JXLHeaderInfo {
        JXLHeaderInfo(
            width: 64,
            height: 64,
            bitDepth: 8,
            hasAlpha: false,
            isAnimated: false,
            hasJPEGReconstruction: false,
            hasExif: false,
            hasXMP: false
        )
    }

    func verifyArchiveCandidate(originalData: Data, encodedJXL: Data) async throws -> Bool {
        true
    }
}

final class JPEGXLThumbnailPrefetchTests: XCTestCase {
    private var tempDir: URL!

    override func setUpWithError() throws {
        tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-thumbs-tests-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        JXLTestEnvironment.update { $0.photosSaveHooks = nil }
        if let tempDir {
            try? FileManager.default.removeItem(at: tempDir)
        }
        tempDir = nil
    }

    private static func writeSolidJPEG(to url: URL, width: Int, height: Int, hue: CGFloat) throws {
        let space = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let bmp = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue).union(.byteOrder32Big)
        guard let ctx = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: space,
            bitmapInfo: bmp.rawValue
        ) else {
            throw JXLError(code: "JXL_TEST", message: "Could not create CGContext.")
        }
        let color = UIColor(hue: hue, saturation: 0.7, brightness: 0.85, alpha: 1.0)
        ctx.setFillColor(color.cgColor)
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        guard let cg = ctx.makeImage(),
              let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
            throw JXLError(code: "JXL_TEST", message: "Could not create JPEG destination.")
        }
        let props: [CFString: Any] = [kCGImageDestinationLossyCompressionQuality: 0.86]
        CGImageDestinationAddImage(dest, cg, props as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(dest))
    }

    func testFileThumbnailCacheEnforcesCountAndByteCapsEvictsLRUAndPurgesOnMemoryWarning() async throws {
        var urls: [URL] = []
        for idx in 0..<20 {
            let url = tempDir.appendingPathComponent(String(format: "Photo_%02d.jpg", idx))
            try Self.writeSolidJPEG(to: url, width: 640, height: 480, hue: CGFloat(idx) / 20.0)
            urls.append(url)
        }

        let countCapped = JXLThumbnails(maxCount: 6, maxCostBytes: 16 * 1_048_576, maxConcurrentDecodes: 2)
        for idx in 0..<6 {
            let loaded = await countCapped.load(path: urls[idx].path, maxPixel: 180)
            XCTAssertNotNil(loaded)
        }
        XCTAssertEqual(countCapped.cachedCount, 6)

        XCTAssertNotNil(countCapped.cachedImage(atPath: urls[0].path, maxPixel: 180))

        for idx in 6..<10 {
            let loaded = await countCapped.load(path: urls[idx].path, maxPixel: 180)
            XCTAssertNotNil(loaded)
            XCTAssertLessThanOrEqual(countCapped.cachedCount, 6)
        }
        XCTAssertNil(countCapped.cachedImage(atPath: urls[1].path, maxPixel: 180))
        XCTAssertNotNil(countCapped.cachedImage(atPath: urls[0].path, maxPixel: 180))
        XCTAssertNotNil(countCapped.cachedImage(atPath: urls[9].path, maxPixel: 180))

        let byteCap = 380 * 1_024
        let byteCapped = JXLThumbnails(maxCount: 100, maxCostBytes: byteCap, maxConcurrentDecodes: 2)
        for url in urls {
            let loaded = await byteCapped.load(path: url.path, maxPixel: 200)
            XCTAssertNotNil(loaded)
            XCTAssertLessThanOrEqual(byteCapped.cachedCostBytes, byteCap)
        }
        XCTAssertLessThanOrEqual(byteCapped.cachedCount, 4)
        XCTAssertGreaterThan(byteCapped.cachedCount, 0)

        NotificationCenter.default.post(
            name: UIApplication.didReceiveMemoryWarningNotification,
            object: nil
        )
        XCTAssertEqual(byteCapped.cachedCount, 0)
        XCTAssertEqual(byteCapped.cachedCostBytes, 0)

        let missingSource = tempDir.appendingPathComponent("PurgedStagedInput.jpg").path
        let fallbackImg = await countCapped.load(
            sourcePath: missingSource,
            fallbackOutputPath: urls[12].path,
            maxPixel: 160,
            crop: nil
        )
        let resolvedFallback = try XCTUnwrap(fallbackImg)
        let maxDecodedSide = max(resolvedFallback.size.width * resolvedFallback.scale, resolvedFallback.size.height * resolvedFallback.scale)
        XCTAssertLessThanOrEqual(maxDecodedSide, 161)
        XCTAssertNotNil(
            countCapped.cachedImage(atPath: missingSource, fallbackOutputPath: urls[12].path, maxPixel: 160)
        )
    }

    func testWaiterJoiningAfterCancelledDecodeGetsAnImageNotNil() async throws {
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        let sampleThumb = UIGraphicsImageRenderer(size: CGSize(width: 96, height: 96), format: fmt).image { ctx in
            UIColor.systemTeal.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 96, height: 96))
        }
        final class CallCounter: Sendable {
            private let count = Mutex(0)
            func next() -> Int {
                count.withLock { value in
                    value += 1
                    return value
                }
            }
        }
        let afterDecodeCalls = CallCounter()
        let cache = JXLThumbnails(
            maxCount: 8,
            maxCostBytes: 16 * 1_048_576,
            maxConcurrentDecodes: 1,
            decodeHook: { _, _, _ in
                Thread.sleep(forTimeInterval: 0.08)
                return sampleThumb
            },
            afterDecodeHook: {
                let isFirst = afterDecodeCalls.next() == 1
                if isFirst { Thread.sleep(forTimeInterval: 0.25) }
            }
        )

        let path = "/virtual/rejoin-item.jpg"
        let first = Task { await cache.load(path: path, maxPixel: 240) }
        try await Task.sleep(for: .milliseconds(30))
        first.cancel()
        try await Task.sleep(for: .milliseconds(100))
        let second = Task { await cache.load(path: path, maxPixel: 240) }

        let image = await second.value
        XCTAssertNotNil(image, "A cell that joined after the cancel must still get its thumbnail")
        XCTAssertNotNil(cache.cachedImage(atPath: path, fallbackOutputPath: nil, maxPixel: 240))
    }

    func testFileThumbnailCancellationDropsScrolledAwayWorkBeforeDecode() async throws {
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        let sampleThumb = UIGraphicsImageRenderer(size: CGSize(width: 96, height: 96), format: fmt).image { ctx in
            UIColor.systemTeal.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 96, height: 96))
        }

        let cache = JXLThumbnails(
            maxCount: 64,
            maxCostBytes: 16 * 1_048_576,
            maxConcurrentDecodes: 2,
            decodeHook: { _, _, _ in
                Thread.sleep(forTimeInterval: 0.045)
                return sampleThumb
            }
        )

        var handles: [Task<UIImage?, Never>] = []
        handles.reserveCapacity(40)
        for idx in 0..<40 {
            let fakePath = "/virtual/scroll-item-\(idx).jpg"
            let handle = Task {
                await cache.load(path: fakePath, maxPixel: 240)
            }
            handles.append(handle)
        }

        try await Task.sleep(for: .milliseconds(12))
        for idx in 0..<34 {
            handles[idx].cancel()
        }

        var visibleLoadedCount = 0
        for idx in 34..<40 {
            let img = await handles[idx].value
            if img != nil {
                visibleLoadedCount += 1
            }
        }

        XCTAssertEqual(visibleLoadedCount, 6, "All 6 still-visible cells must finish loading cleanly")
        let stats = cache.metricsSnapshot
        XCTAssertGreaterThanOrEqual(
            stats.cancelledBeforeDecode,
            24,
            "Queued off-screen cells must be cancelled before touching ImageIO (stats=\(stats))"
        )
        XCTAssertLessThanOrEqual(
            stats.started,
            16,
            "Scrolled-away cells must not run full decodes (stats=\(stats))"
        )
    }

    @MainActor
    func testPhotoThumbnailCachePreheatsAndStopsRowsAheadAndBehindAtCellPixelSize() async throws {
        let allIDs = (0..<300).map { String(format: "asset-%04d", $0) }
        let backend = MockPhotoCachingBackend(authorized: true, availableIDs: Set(allIDs))
        let photoCache = JXLPhotoThumbnailCache(backend: backend)
        let metrics = JXLThumbnailCellMetrics(columns: 3, targetPixelSize: CGSize(width: 354, height: 354))
        let prefetcher = JXLThumbnailWindowPrefetcher(
            surfaceID: "test-library-grid",
            photoCache: photoCache,
            fileCache: JXLThumbnails(maxCount: 16, maxCostBytes: 4 * 1_048_576)
        )

        let descriptorAt: (Int) -> JXLThumbnailItemDescriptor = { idx in
            JXLThumbnailItemDescriptor(photoAssetIdentifier: allIDs[idx], sourceFilePath: nil)
        }

        for idx in 30...35 {
            prefetcher.cellDidAppear(
                index: idx,
                itemCount: allIDs.count,
                metrics: metrics,
                aheadRows: 6,
                behindRows: 3,
                itemAt: descriptorAt
            )
        }

        let initialCached = photoCache.cachedAssetIdentifiers(forSurface: "test-library-grid")
        XCTAssertEqual(initialCached.count, 33)
        XCTAssertTrue(initialCached.contains("asset-0021"))
        XCTAssertTrue(initialCached.contains("asset-0053"))
        XCTAssertFalse(initialCached.contains("asset-0020"))
        XCTAssertFalse(initialCached.contains("asset-0054"))
        XCTAssertEqual(photoCache.cachedTargetSize(forSurface: "test-library-grid"), CGSize(width: 354, height: 354))
        XCTAssertEqual(backend.startedCalls.last?.targetSize, CGSize(width: 354, height: 354))

        for idx in 42...47 {
            prefetcher.cellDidAppear(
                index: idx,
                itemCount: allIDs.count,
                metrics: metrics,
                aheadRows: 6,
                behindRows: 3,
                itemAt: descriptorAt
            )
        }
        for idx in 30...35 {
            prefetcher.cellDidDisappear(
                index: idx,
                itemCount: allIDs.count,
                metrics: metrics,
                aheadRows: 6,
                behindRows: 3,
                itemAt: descriptorAt
            )
        }

        let scrolledCached = photoCache.cachedAssetIdentifiers(forSurface: "test-library-grid")
        XCTAssertTrue(scrolledCached.contains("asset-0033"))
        XCTAssertTrue(scrolledCached.contains("asset-0065"))
        XCTAssertFalse(scrolledCached.contains("asset-0021"))
        XCTAssertFalse(scrolledCached.contains("asset-0032"))
        let allStopped = Set(backend.stoppedCalls.flatMap(\.identifiers))
        XCTAssertTrue(allStopped.isSuperset(of: (21...32).map { String(format: "asset-%04d", $0) }))

        backend.deferCompletion = true
        let loadTask = Task { @MainActor in
            await photoCache.loadThumbnail(
                assetIdentifier: "asset-0044",
                targetSize: CGSize(width: 354, height: 354)
            )
        }
        try await Task.sleep(for: .milliseconds(20))
        loadTask.cancel()
        let cancelledResult = await loadTask.value
        XCTAssertNil(cancelledResult)
        XCTAssertEqual(backend.cancelledRequestIDs.count, 1)

        let unauthBackend = MockPhotoCachingBackend(authorized: false, availableIDs: Set(allIDs))
        let unauthCache = JXLPhotoThumbnailCache(backend: unauthBackend)
        _ = unauthCache.updateWindow(
            surfaceID: "unauth-grid",
            visibleIndices: [0, 1, 2],
            assetIdentifiers: allIDs.map { Optional($0) },
            columns: 3,
            targetPixelSize: CGSize(width: 300, height: 300)
        )
        XCTAssertTrue(unauthBackend.startedCalls.isEmpty)
        let unauthLoaded = await unauthCache.loadThumbnail(
            assetIdentifier: "asset-0001",
            targetSize: CGSize(width: 300, height: 300)
        )
        XCTAssertNil(unauthLoaded)
    }

    @MainActor
    func testPhotosChangeCoalescerAndBatchSaveUpdateGridOnceForHundredsOfChanges() async throws {
        var delivered: [JXLCoalescedPhotoChange] = []
        let coalescer = JXLPhotosChangeCoalescer(
            structuralDebounce: .milliseconds(70),
            contentThrottle: .milliseconds(120),
            authorizationProvider: { .denied }
        ) { change in
            delivered.append(change)
        }

        for idx in 0..<300 {
            coalescer.recordChange(
                insertedAssetIDs: ["inserted-\(idx)"],
                deletedAssetIDs: idx % 10 == 0 ? ["deleted-\(idx)"] : [],
                isStructural: true
            )
        }
        XCTAssertEqual(delivered.count, 0, "Structural burst must wait for trailing quiet window")
        try await Task.sleep(for: .milliseconds(160))

        XCTAssertEqual(delivered.count, 1, "300 structural Photos changes must coalesce into 1 grid update")
        let firstBatch = try XCTUnwrap(delivered.first)
        XCTAssertEqual(firstBatch.rawEventCount, 300)
        XCTAssertTrue(firstBatch.hasStructuralChanges)
        XCTAssertEqual(firstBatch.insertedAssetIDs.count, 300)
        XCTAssertEqual(firstBatch.deletedAssetIDs.count, 30)

        delivered.removeAll()
        for idx in 0..<400 {
            coalescer.recordChange(
                changedAssetIDs: ["icloud-asset-\(idx)"],
                isStructural: false
            )
        }
        XCTAssertEqual(delivered.count, 0)
        try await Task.sleep(for: .milliseconds(220))

        XCTAssertEqual(delivered.count, 1, "400 iCloud property notifications must coalesce into 1 grid update")
        let secondBatch = try XCTUnwrap(delivered.first)
        XCTAssertEqual(secondBatch.rawEventCount, 400)
        XCTAssertFalse(secondBatch.hasStructuralChanges)
        XCTAssertEqual(secondBatch.changedAssetIDs.count, 400)

        let minimalJXL = Data([0xFF, 0x0A, 0x00, 0x10, 0x40, 0x00, 0x80, 0x00])
        let outURL = tempDir.appendingPathComponent("BatchOut.jxl")
        try minimalJXL.write(to: outURL, options: .atomic)

        let createdCounter = JXLMutexBox(0)
        JXLTestEnvironment.update { $0.photosSaveHooks = JXLPhotosSaveHooks(
            authorizationStatus: { _ in .authorized },
            requestAuthorization: { _ in .authorized },
            performCreation: { _, _, _, _, _, _ in
                let next = createdCounter.withLock { count -> Int in
                    count += 1
                    return count
                }
                return "batch-saved-\(next)"
            }
        ) }

        let engine = ThumbsMockEngine()
        let queue = JXLConversionQueue(engine: engine, storageDirectory: tempDir.appendingPathComponent("BatchQueue"))
        let seeded: [JXLQueueItem] = (0..<120).map { idx in
            JXLQueueItem(
                id: "item-\(idx)",
                filename: "IMG_\(idx).JPG",
                sourceFilePath: outURL.path,
                sourceBytes: 1_024,
                state: .completed,
                progress: 1.0,
                outputFilePath: outURL.path,
                outputBytes: minimalJXL.count
            )
        }
        queue.replaceCompletedItemsForTesting(seeded)

        let convertVM = JXLConvertViewModel(engine: engine, queue: queue)
        var queuePublishCount = 0
        queue.onItemsDidChangeForTesting = {
            queuePublishCount += 1
        }
        defer { queue.onItemsDidChangeForTesting = nil }

        let observedSave = JXLMutexBox(false)
        withObservationTracking {
            _ = queue.items
        } onChange: {
            observedSave.withLock { $0 = true }
        }

        let savedTotal = await convertVM.saveAllCompletedToPhotos()
        XCTAssertEqual(savedTotal, 120)
        XCTAssertTrue(observedSave.withLock { $0 })
        XCTAssertEqual(queuePublishCount, 1, "Saving 120 items must update queue.items once, not 120 times")
        XCTAssertTrue(queue.items.allSatisfy { $0.savedToPhotosAssetIdentifier != nil })

        queuePublishCount = 0
        let observedReconcile = JXLMutexBox(false)
        withObservationTracking {
            _ = queue.items
        } onChange: {
            observedReconcile.withLock { $0 = true }
        }
        let deletedSet = Set((1...40).map { "batch-saved-\($0)" })
        let reconciled = queue.reconcileDeletedPhotoAssets(deletedSet)
        XCTAssertEqual(reconciled, 40)
        XCTAssertTrue(observedReconcile.withLock { $0 })
        XCTAssertEqual(queuePublishCount, 1)
    }

    @MainActor
    func testSaveAllGoesPastARefusedPictureAndNeverSavesTwice() async throws {
        let jxl = Data([0x00, 0x00, 0x00, 0x0C, 0x4A, 0x58, 0x4C, 0x20, 0x0D, 0x0A, 0x87, 0x0A]) + Data(repeating: 0, count: 64)
        let good = tempDir.appendingPathComponent("good.jxl")
        try jxl.write(to: good)
        let created = JXLMutexBox<[String]>([])
        JXLTestEnvironment.update { $0.photosSaveHooks = JXLPhotosSaveHooks(
            authorizationStatus: { _ in .authorized },
            requestAuthorization: { _ in .authorized },
            performCreation: { _, _, name, _, _, _ in
                try await Task.sleep(for: .milliseconds(20))
                return created.withLock { $0.append(name); return "saved-\($0.count)" }
            }
        ) }
        defer { JXLTestEnvironment.update { $0.photosSaveHooks = nil } }

        let engine = ThumbsMockEngine()
        let queue = JXLConversionQueue(engine: engine, storageDirectory: tempDir.appendingPathComponent("SaveQueue"))
        queue.replaceCompletedItemsForTesting((0..<5).map { index in
            let path = index == 1 ? tempDir.appendingPathComponent("gone.jxl").path : good.path
            return JXLQueueItem(
                id: "item-\(index)", filename: "IMG_\(index).JPG", sourceFilePath: path, sourceBytes: 1_024,
                state: .completed, progress: 1, outputFilePath: path, outputBytes: jxl.count
            )
        })
        let convertVM = JXLConvertViewModel(engine: engine, queue: queue)

        let last = queue.items[4]
        async let single = convertVM.saveToPhotos(last)
        async let twice = convertVM.saveToPhotos(last)
        async let all = convertVM.saveAllCompletedToPhotos()
        _ = await (single, twice, all)
        _ = await convertVM.saveToPhotos(last)

        XCTAssertEqual(created.withLock { $0.count }, 4)
        XCTAssertEqual(Set(created.withLock { $0 }).count, 4)
        XCTAssertEqual(queue.items.filter { $0.savedToPhotosAssetIdentifier != nil }.map(\.id), ["item-0", "item-2", "item-3", "item-4"])
        XCTAssertNotNil(convertVM.problem, "the picture that could not be saved is told once")
        XCTAssertFalse(convertVM.isSavingAll)
    }
}
