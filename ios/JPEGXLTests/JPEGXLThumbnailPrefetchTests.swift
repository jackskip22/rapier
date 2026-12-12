// SPDX-License-Identifier: MIT
// Unit tests for IOS-JXL-THUMBS:
// - Bounded LRU file thumbnail cache (`maxCount` + `maxCostBytes`, memory warning purge, JPEG XL output fallback)
// - Off-main-thread decode cancellation for scrolled-away cells and directional window prefetching
// - `PHCachingImageManager` row-window preheating (`startCaching` / `stopCaching` at cell pixel size, request cancellation, TCC guard)
// - Photos library change notification coalescing (structural batch saves and iCloud content sync bursts) and batch save coalescing.
import Combine
import CoreGraphics
import Foundation
import ImageIO
import Photos
import UIKit
import UniformTypeIdentifiers
import XCTest
@testable import JPEGXL

private final class MockPhotoCachingBackend: JXLPhotoImageCaching, @unchecked Sendable {
    struct CacheCall: Equatable {
        let identifiers: [String]
        let targetSize: CGSize
    }

    private let lock = NSLock()
    var authorized: Bool
    var availableIDs: Set<String>
    var startedCalls: [CacheCall] = []
    var stoppedCalls: [CacheCall] = []
    var stopAllCallCount: Int = 0
    var invalidatedBatches: [Set<String>] = []
    var cancelledRequestIDs: [Int32] = []
    var requestedIdentifiers: [(String, CGSize)] = []
    var deferCompletion: Bool = false
    private var nextReqID: Int32 = 100
    private var pendingHandlers: [Int32: @Sendable (UIImage?, Bool) -> Void] = [:]
    private let sampleImage: UIImage

    init(authorized: Bool = true, availableIDs: Set<String> = []) {
        self.authorized = authorized
        self.availableIDs = availableIDs
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        self.sampleImage = UIGraphicsImageRenderer(size: CGSize(width: 64, height: 64), format: fmt).image { ctx in
            UIColor(red: 0.2, green: 0.55, blue: 0.85, alpha: 1.0).setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 64, height: 64))
        }
    }

    func isAuthorizedForReadWrite() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return authorized
    }

    func resolveAvailableIdentifiers(_ identifiers: [String]) -> [String] {
        lock.lock()
        defer { lock.unlock() }
        guard authorized else { return [] }
        var seen = Set<String>()
        var out: [String] = []
        for id in identifiers where availableIDs.contains(id) && seen.insert(id).inserted {
            out.append(id)
        }
        return out
    }

    func startCaching(assetIdentifiers: [String], targetSize: CGSize) {
        lock.lock()
        startedCalls.append(CacheCall(identifiers: assetIdentifiers, targetSize: targetSize))
        lock.unlock()
    }

    func stopCaching(assetIdentifiers: [String], targetSize: CGSize) {
        lock.lock()
        stoppedCalls.append(CacheCall(identifiers: assetIdentifiers, targetSize: targetSize))
        lock.unlock()
    }

    func stopCachingAll() {
        lock.lock()
        stopAllCallCount += 1
        lock.unlock()
    }

    func invalidateCachedAssets(identifiers: Set<String>) {
        lock.lock()
        invalidatedBatches.append(identifiers)
        lock.unlock()
    }

    func requestThumbnail(
        assetIdentifier: String,
        targetSize: CGSize,
        resultHandler: @escaping @Sendable (UIImage?, Bool) -> Void
    ) -> Int32 {
        lock.lock()
        guard authorized, availableIDs.contains(assetIdentifier) else {
            lock.unlock()
            resultHandler(nil, false)
            return PHInvalidImageRequestID
        }
        nextReqID += 1
        let reqID = nextReqID
        requestedIdentifiers.append((assetIdentifier, targetSize))
        let shouldDefer = deferCompletion
        if shouldDefer {
            pendingHandlers[reqID] = resultHandler
        }
        let img = sampleImage
        lock.unlock()

        if !shouldDefer {
            resultHandler(img, false)
        }
        return reqID
    }

    func cancelRequest(_ requestID: Int32) {
        lock.lock()
        cancelledRequestIDs.append(requestID)
        let handler = pendingHandlers.removeValue(forKey: requestID)
        lock.unlock()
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
        JXLPhotosService.setSaveHooksForTesting(nil)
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

        // 1. Strict entry-count cap + LRU promotion
        let countCapped = JXLThumbnails(maxCount: 6, maxCostBytes: 16 * 1_048_576, maxConcurrentDecodes: 2)
        for idx in 0..<6 {
            let loaded = await countCapped.load(path: urls[idx].path, maxPixel: 180)
            XCTAssertNotNil(loaded)
        }
        XCTAssertEqual(countCapped.cachedCount, 6)

        // Touch index 0 so index 1 becomes the least-recently-used entry.
        XCTAssertNotNil(countCapped.cachedImage(atPath: urls[0].path, maxPixel: 180))

        for idx in 6..<10 {
            let loaded = await countCapped.load(path: urls[idx].path, maxPixel: 180)
            XCTAssertNotNil(loaded)
            XCTAssertLessThanOrEqual(countCapped.cachedCount, 6)
        }
        // Index 1..4 evicted; index 0 (touched) and 6..9 retained!
        XCTAssertNil(countCapped.cachedImage(atPath: urls[1].path, maxPixel: 180))
        XCTAssertNotNil(countCapped.cachedImage(atPath: urls[0].path, maxPixel: 180))
        XCTAssertNotNil(countCapped.cachedImage(atPath: urls[9].path, maxPixel: 180))

        // 2. Strict byte-cost cap (each 200x150 RGBA bitmap is ~120 KB; cap at 380 KB -> holds at most 3 items)
        let byteCap = 380 * 1_024
        let byteCapped = JXLThumbnails(maxCount: 100, maxCostBytes: byteCap, maxConcurrentDecodes: 2)
        for url in urls {
            let loaded = await byteCapped.load(path: url.path, maxPixel: 200)
            XCTAssertNotNil(loaded)
            XCTAssertLessThanOrEqual(byteCapped.cachedCostBytes, byteCap)
        }
        XCTAssertLessThanOrEqual(byteCapped.cachedCount, 4)
        XCTAssertGreaterThan(byteCapped.cachedCount, 0)

        // 3. Memory warning purges the cache immediately
        NotificationCenter.default.post(
            name: UIApplication.didReceiveMemoryWarningNotification,
            object: nil
        )
        XCTAssertEqual(byteCapped.cachedCount, 0)
        XCTAssertEqual(byteCapped.cachedCostBytes, 0)

        // 4. Fallback output file thumbnailing when staged source file was removed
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

    /// A cell whose task restarts can ask for the key a cancelled cell is still decoding. The decode gives up because
    /// the last waiter cancelled, then the new waiter used to be handed nil with no retry and the cell stayed blank.
    func testWaiterJoiningAfterCancelledDecodeGetsAnImageNotNil() async throws {
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        let sampleThumb = UIGraphicsImageRenderer(size: CGSize(width: 96, height: 96), format: fmt).image { ctx in
            UIColor.systemTeal.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 96, height: 96))
        }
        final class CallCounter: @unchecked Sendable {
            private let lock = NSLock()
            private var count = 0
            func next() -> Int {
                lock.lock()
                defer { lock.unlock() }
                count += 1
                return count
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
                // Hold the first decode after its cancelled check so the second cell joins before the worker settles.
                if isFirst { Thread.sleep(forTimeInterval: 0.25) }
            }
        )

        let path = "/virtual/rejoin-item.jpg"
        let first = Task { await cache.load(path: path, maxPixel: 240) }
        try await Task.sleep(for: .milliseconds(30))
        first.cancel()
        // The first decode ends at about 80 ms and sees no waiter. Join while the worker is held.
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

        // Let the first 2 worker slots engage, then cancel items 0..<34 as if scrolled rapidly off-screen.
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

        // 1. Rows 10..11 visible (items 30..35, 3 columns): forward direction preheats rows 12..17 ahead + rows 7..9 behind.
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
        // Rows 7..17 -> indices 21..<54 (33 items)
        XCTAssertEqual(initialCached.count, 33)
        XCTAssertTrue(initialCached.contains("asset-0021"))
        XCTAssertTrue(initialCached.contains("asset-0053"))
        XCTAssertFalse(initialCached.contains("asset-0020"))
        XCTAssertFalse(initialCached.contains("asset-0054"))
        XCTAssertEqual(photoCache.cachedTargetSize(forSurface: "test-library-grid"), CGSize(width: 354, height: 354))
        XCTAssertEqual(backend.startedCalls.last?.targetSize, CGSize(width: 354, height: 354))

        // 2. Scroll forward to rows 14..15 (items 42..47); rows 10..11 scroll off.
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

        // Active window is now rows 11..21 -> indices 33..<66; rows 7..10 (21..32) must have stopped caching!
        let scrolledCached = photoCache.cachedAssetIdentifiers(forSurface: "test-library-grid")
        XCTAssertTrue(scrolledCached.contains("asset-0033"))
        XCTAssertTrue(scrolledCached.contains("asset-0065"))
        XCTAssertFalse(scrolledCached.contains("asset-0021"))
        XCTAssertFalse(scrolledCached.contains("asset-0032"))
        let allStopped = Set(backend.stoppedCalls.flatMap(\.identifiers))
        XCTAssertTrue(allStopped.isSuperset(of: (21...32).map { String(format: "asset-%04d", $0) }))

        // 3. Cancel an in-flight PhotoKit thumbnail request when a cell scrolls away.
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

        // 4. Unauthorized (.notDetermined) backend never touches PHCachingImageManager.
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

        // 1. Burst of 300 structural notifications (e.g. batch save of 300 photos) -> exactly 1 delivery!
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

        // 2. Burst of 400 non-structural property notifications (e.g. iCloud sync) -> 1 throttled delivery!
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

        // 3. Batch save of 120 completed queue items commits savedToPhotosAssetIdentifier in 1 queue publish!
        let minimalJXL = Data([0xFF, 0x0A, 0x00, 0x10, 0x40, 0x00, 0x80, 0x00])
        let outURL = tempDir.appendingPathComponent("BatchOut.jxl")
        try minimalJXL.write(to: outURL, options: .atomic)

        let counterLock = NSLock()
        var createdCounter = 0
        JXLPhotosService.setSaveHooksForTesting(JXLPhotosSaveHooks(
            authorizationStatus: { _ in .authorized },
            requestAuthorization: { _ in .authorized },
            performCreation: { _, _, _, _, _, _ in
                counterLock.lock()
                createdCounter += 1
                let id = "batch-saved-\(createdCounter)"
                counterLock.unlock()
                return id
            }
        ))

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

        let convertVM = PlaceholderConvertViewModel(engine: engine, queue: queue)
        var queuePublishCount = 0
        let cancellable = queue.objectWillChange.sink { _ in
            queuePublishCount += 1
        }
        defer { cancellable.cancel() }

        let savedTotal = await convertVM.saveAllCompletedToPhotos()
        XCTAssertEqual(savedTotal, 120)
        XCTAssertEqual(queuePublishCount, 1, "Saving 120 items must update queue.items once, not 120 times")
        XCTAssertTrue(queue.items.allSatisfy { $0.savedToPhotosAssetIdentifier != nil })

        // Reconciling 40 deleted Photos assets also mutates queue.items only once.
        queuePublishCount = 0
        let deletedSet = Set((1...40).map { "batch-saved-\($0)" })
        let reconciled = queue.reconcileDeletedPhotoAssets(deletedSet)
        XCTAssertEqual(reconciled, 40)
        XCTAssertEqual(queuePublishCount, 1)
    }
}
