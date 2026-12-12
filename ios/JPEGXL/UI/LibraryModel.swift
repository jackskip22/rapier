// SPDX-License-Identifier: MIT
// What the screens read from the conversion queue: sizes in plain words, each photo's kind, the totals, thumbnails
// made by ImageIO, and the sample library that Debug builds open for simulator screenshots.
import CoreGraphics
import Foundation
import ImageIO
import SwiftUI
import UIKit
import UniformTypeIdentifiers

enum JXLConvertMode: String, CaseIterable, Identifiable, Sendable {
    case exact
    case smaller

    var id: Self { self }

    var title: String {
        switch self {
        case .exact: return "Exact"
        case .smaller: return "Smaller"
        }
    }

    var symbol: String {
        switch self {
        case .exact: return "checkmark.seal"
        case .smaller: return "arrow.down.forward.and.arrow.up.backward"
        }
    }

    var detail: String {
        switch self {
        case .exact: return "Lossless, no pixels changed. JPEG files restore exactly."
        case .smaller: return "Looks the same and takes less space."
        }
    }
}

extension PlaceholderConvertViewModel {
    var mode: JXLConvertMode {
        exactLossless ? .exact : .smaller
    }

    func apply(_ mode: JXLConvertMode) {
        selectMode(mode, persist: false)
    }
}

enum JXLWords {
    static func bytes(_ count: Int) -> String {
        ByteCountFormatter.string(fromByteCount: Int64(count), countStyle: .file)
    }

    /// "−24%" for a smaller file, "+3%" for a larger one.
    static func change(from source: Int, to output: Int) -> String {
        guard source > 0 else { return "" }
        let percent = Int((Double(output - source) / Double(source) * 100).rounded())
        if percent < 0 { return "\u{2212}\(-percent)%" }
        return "+\(percent)%"
    }

    /// The name a person gave the photo, without its extension: IMG_4632 stays IMG_4632.
    static func name(_ filename: String) -> String {
        let base = (filename as NSString).deletingPathExtension
        return base.isEmpty ? filename : base
    }

    static func kind(_ filename: String) -> String {
        switch (filename as NSString).pathExtension.lowercased() {
        case "jpg", "jpeg": return "JPEG"
        case "png": return "PNG"
        case "heic", "heif": return "HEIC"
        case "dng": return "DNG"
        case "gif": return "GIF"
        case "tif", "tiff": return "TIFF"
        case "webp": return "WebP"
        case "exr": return "OpenEXR"
        case "hdr": return "Radiance HDR"
        case "jxl": return "JPEG XL"
        default: return (filename as NSString).pathExtension.uppercased()
        }
    }

    static func photos(_ count: Int) -> String {
        count == 1 ? "1 photo" : "\(count) photos"
    }

    static func qualityPresetName(for number: Int) -> String? {
        switch number {
        case 90: return "High"
        case 95: return "Very high"
        case 100: return "Lossless"
        default: return nil
        }
    }
}

struct JXLTotals: Equatable {
    var converted = 0
    var waiting = 0
    var sourceBytes = 0
    var outputBytes = 0
    var currentProgress = 0.0
    var allExact = true

    init(items: [JXLQueueItem]) {
        for item in items {
            switch item.state {
            case .completed:
                converted += 1
                sourceBytes += item.sourceBytes
                outputBytes += item.outputBytes ?? item.sourceBytes
                if item.options.fidelity != .exact { allExact = false }
            case .pending:
                waiting += 1
            case .running:
                waiting += 1
                currentProgress = item.progress
            case .failed, .canceled:
                break
            }
        }
    }

    var savedBytes: Int { max(0, sourceBytes - outputBytes) }
}

/// Thumbnails come from staged inputs or JPEG XL outputs through ImageIO off the main thread,
/// held in a bounded LRU memory cache with cancellation for scrolled-away cells.
final class JXLThumbnails: @unchecked Sendable {
    static let defaultMaxCount = 160
    static let defaultMaxCostBytes = 32 * 1_048_576
    static let defaultMaxConcurrentDecodes = 4

    static let shared = JXLThumbnails()

    private struct CacheEntry {
        let image: UIImage
        let cost: Int
    }

    private struct QueuedJob {
        let key: String
        let sourcePath: String
        let fallbackOutputPath: String?
        let bucketPixel: Int
        let crop: JXLCropSpec?
        var isVisiblePriority: Bool
        var sequence: UInt64
    }

    private final class WaiterBox: @unchecked Sendable {
        private let lock = NSLock()
        private var gate: JXLContinuationGate<UIImage?, Never>?

        func install(_ newGate: JXLContinuationGate<UIImage?, Never>) {
            lock.lock()
            gate = newGate
            lock.unlock()
        }

        func finish(_ image: UIImage?) {
            lock.lock()
            let current = gate
            gate = nil
            lock.unlock()
            _ = current?.resume(returning: image)
        }
    }

    let maxCount: Int
    let maxCostBytes: Int
    let maxConcurrentDecodes: Int
    private let decodeHook: (@Sendable (String, CGFloat, JXLCropSpec?) -> UIImage?)?
    private let afterDecodeHook: (@Sendable () -> Void)?

    private let lock = NSLock()
    private var entries: [String: CacheEntry] = [:]
    private var lruOrder: [String] = []
    private var totalCostBytes: Int = 0
    private var pendingJobs: [QueuedJob] = []
    private var waitersByKey: [String: [UUID: WaiterBox]] = [:]
    private var inFlightKeys: Set<String> = []
    private var activeWorkers: Int = 0
    private var nextSequence: UInt64 = 0
    private var startedDecodes: Int = 0
    private var completedDecodes: Int = 0
    private var cancelledQueuedDecodes: Int = 0
    private var memoryWarningObserver: NSObjectProtocol?

    init(
        maxCount: Int = JXLThumbnails.defaultMaxCount,
        maxCostBytes: Int = JXLThumbnails.defaultMaxCostBytes,
        maxConcurrentDecodes: Int = JXLThumbnails.defaultMaxConcurrentDecodes,
        decodeHook: (@Sendable (String, CGFloat, JXLCropSpec?) -> UIImage?)? = nil,
        afterDecodeHook: (@Sendable () -> Void)? = nil
    ) {
        self.afterDecodeHook = afterDecodeHook
        self.maxCount = max(1, maxCount)
        self.maxCostBytes = max(4_096, maxCostBytes)
        self.maxConcurrentDecodes = max(1, maxConcurrentDecodes)
        self.decodeHook = decodeHook
        self.memoryWarningObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil,
            queue: nil
        ) { [weak self] _ in
            self?.removeAll()
        }
    }

    deinit {
        if let token = memoryWarningObserver {
            NotificationCenter.default.removeObserver(token)
        }
    }

    var cachedCount: Int {
        lock.lock()
        defer { lock.unlock() }
        return entries.count
    }

    var cachedCostBytes: Int {
        lock.lock()
        defer { lock.unlock() }
        return totalCostBytes
    }

    var metricsSnapshot: (started: Int, completed: Int, cancelledBeforeDecode: Int) {
        lock.lock()
        defer { lock.unlock() }
        return (startedDecodes, completedDecodes, cancelledQueuedDecodes)
    }

    func removeAll() {
        lock.lock()
        entries.removeAll()
        lruOrder.removeAll()
        totalCostBytes = 0
        lock.unlock()
    }

    static func normalizedPixelBucket(_ maxPixel: CGFloat) -> Int {
        max(1, Int(ceil(maxPixel)))
    }

    static func cacheKey(path: String, bucketPixel: Int, crop: JXLCropSpec?) -> String {
        let cropPart = crop?.cacheKey ?? "full"
        return "\(path)#\(bucketPixel)#\(cropPart)"
    }

    static func bitmapCostBytes(for image: UIImage) -> Int {
        if let cg = image.cgImage {
            return max(1, cg.bytesPerRow * cg.height)
        }
        let w = Int(ceil(image.size.width * image.scale))
        let h = Int(ceil(image.size.height * image.scale))
        return max(1, w * h * 4)
    }

    func cachedImage(
        atPath path: String,
        fallbackOutputPath: String? = nil,
        maxPixel: CGFloat,
        crop: JXLCropSpec? = nil
    ) -> UIImage? {
        let bucket = Self.normalizedPixelBucket(maxPixel)
        lock.lock()
        defer { lock.unlock() }
        if !path.isEmpty {
            let primaryKey = Self.cacheKey(path: path, bucketPixel: bucket, crop: crop)
            if let hit = lookupLocked(key: primaryKey) {
                return hit
            }
        }
        if let out = fallbackOutputPath, !out.isEmpty {
            let outKey = Self.cacheKey(path: out, bucketPixel: bucket, crop: nil)
            if let hit = lookupLocked(key: outKey) {
                return hit
            }
        }
        return nil
    }

    private func lookupLocked(key: String) -> UIImage? {
        guard let entry = entries[key] else { return nil }
        if lruOrder.last != key {
            lruOrder.removeAll { $0 == key }
            lruOrder.append(key)
        }
        return entry.image
    }

    private func insertLocked(image: UIImage, forKey key: String) {
        let cost = Self.bitmapCostBytes(for: image)
        guard cost <= maxCostBytes else { return }

        if let old = entries.removeValue(forKey: key) {
            totalCostBytes = max(0, totalCostBytes - old.cost)
            lruOrder.removeAll { $0 == key }
        }
        entries[key] = CacheEntry(image: image, cost: cost)
        lruOrder.append(key)
        totalCostBytes += cost

        while entries.count > maxCount || totalCostBytes > maxCostBytes {
            guard !lruOrder.isEmpty else { break }
            let victim = lruOrder.removeFirst()
            if let removed = entries.removeValue(forKey: victim) {
                totalCostBytes = max(0, totalCostBytes - removed.cost)
            }
        }
    }

    func image(atPath path: String, maxPixel: CGFloat, crop: JXLCropSpec? = nil) -> UIImage? {
        let bucket = Self.normalizedPixelBucket(maxPixel)
        let key = Self.cacheKey(path: path, bucketPixel: bucket, crop: crop)
        lock.lock()
        if let hit = lookupLocked(key: key) {
            lock.unlock()
            return hit
        }
        lock.unlock()

        guard let decoded = decodeThumbnailOffMain(
            sourcePath: path,
            fallbackOutputPath: nil,
            bucketPixel: bucket,
            crop: crop,
            isCancelled: { false }
        ) else {
            return nil
        }

        lock.lock()
        insertLocked(image: decoded.image, forKey: key)
        if decoded.resolvedKey != key {
            insertLocked(image: decoded.image, forKey: decoded.resolvedKey)
        }
        lock.unlock()
        return decoded.image
    }

    func load(path: String, maxPixel: CGFloat, crop: JXLCropSpec? = nil) async -> UIImage? {
        await enqueueLoad(
            sourcePath: path,
            fallbackOutputPath: nil,
            maxPixel: maxPixel,
            crop: crop,
            isVisiblePriority: true
        )
    }

    func load(
        sourcePath: String,
        fallbackOutputPath: String?,
        maxPixel: CGFloat,
        crop: JXLCropSpec? = nil
    ) async -> UIImage? {
        await enqueueLoad(
            sourcePath: sourcePath,
            fallbackOutputPath: fallbackOutputPath,
            maxPixel: maxPixel,
            crop: crop,
            isVisiblePriority: true
        )
    }

    func prefetch(
        sourcePath: String,
        fallbackOutputPath: String? = nil,
        maxPixel: CGFloat,
        crop: JXLCropSpec? = nil
    ) async -> UIImage? {
        await enqueueLoad(
            sourcePath: sourcePath,
            fallbackOutputPath: fallbackOutputPath,
            maxPixel: maxPixel,
            crop: crop,
            isVisiblePriority: false
        )
    }

    private func enqueueLoad(
        sourcePath: String,
        fallbackOutputPath: String?,
        maxPixel: CGFloat,
        crop: JXLCropSpec?,
        isVisiblePriority: Bool
    ) async -> UIImage? {
        let bucket = Self.normalizedPixelBucket(maxPixel)
        let primaryPath = !sourcePath.isEmpty ? sourcePath : (fallbackOutputPath ?? "")
        guard !primaryPath.isEmpty else { return nil }
        let effectiveCrop = !sourcePath.isEmpty ? crop : nil
        let key = Self.cacheKey(path: primaryPath, bucketPixel: bucket, crop: effectiveCrop)

        if let hit = cachedImage(
            atPath: sourcePath,
            fallbackOutputPath: fallbackOutputPath,
            maxPixel: CGFloat(bucket),
            crop: crop
        ) {
            return hit
        }
        if Task.isCancelled {
            return nil
        }

        let waiterID = UUID()
        let waiterBox = WaiterBox()

        return await withTaskCancellationHandler {
            await withCheckedContinuation { (cont: CheckedContinuation<UIImage?, Never>) in
                let gate = JXLContinuationGate(cont, onAbandoned: { $0.resume(returning: nil) })
                waiterBox.install(gate)

                var immediateHit: UIImage?
                var immediateCancelled = false
                var shouldSpawnWorker = false

                lock.lock()
                if let hit = lookupLocked(key: key) {
                    immediateHit = hit
                } else if let out = fallbackOutputPath, !out.isEmpty,
                          let outHit = lookupLocked(key: Self.cacheKey(path: out, bucketPixel: bucket, crop: nil)) {
                    immediateHit = outHit
                } else if Task.isCancelled {
                    immediateCancelled = true
                } else {
                    waitersByKey[key, default: [:]][waiterID] = waiterBox
                    if !inFlightKeys.contains(key) {
                        nextSequence &+= 1
                        let seq = nextSequence
                        if let existingIdx = pendingJobs.firstIndex(where: { $0.key == key }) {
                            if isVisiblePriority && !pendingJobs[existingIdx].isVisiblePriority {
                                pendingJobs[existingIdx].isVisiblePriority = true
                                pendingJobs[existingIdx].sequence = seq
                            } else if isVisiblePriority {
                                pendingJobs[existingIdx].sequence = seq
                            }
                        } else {
                            pendingJobs.append(
                                QueuedJob(
                                    key: key,
                                    sourcePath: sourcePath,
                                    fallbackOutputPath: fallbackOutputPath,
                                    bucketPixel: bucket,
                                    crop: crop,
                                    isVisiblePriority: isVisiblePriority,
                                    sequence: seq
                                )
                            )
                        }
                        if activeWorkers < maxConcurrentDecodes {
                            activeWorkers += 1
                            shouldSpawnWorker = true
                        }
                    }
                }
                lock.unlock()

                if let immediateHit {
                    waiterBox.finish(immediateHit)
                    return
                }
                if immediateCancelled {
                    waiterBox.finish(nil)
                    return
                }
                if shouldSpawnWorker {
                    Task.detached(priority: .utility) { [self] in
                        self.workerLoop()
                    }
                }
            }
        } onCancel: {
            lock.lock()
            if var map = waitersByKey[key] {
                map.removeValue(forKey: waiterID)
                if map.isEmpty {
                    waitersByKey.removeValue(forKey: key)
                    if let pendingIdx = pendingJobs.firstIndex(where: { $0.key == key }) {
                        pendingJobs.remove(at: pendingIdx)
                        cancelledQueuedDecodes += 1
                    }
                } else {
                    waitersByKey[key] = map
                }
            }
            lock.unlock()
            waiterBox.finish(nil)
        }
    }

    private func dequeueNextJobLocked() -> QueuedJob? {
        guard !pendingJobs.isEmpty else { return nil }
        var bestIndex = 0
        var best = pendingJobs[0]
        for idx in 1..<pendingJobs.count {
            let candidate = pendingJobs[idx]
            if candidate.isVisiblePriority != best.isVisiblePriority {
                if candidate.isVisiblePriority {
                    best = candidate
                    bestIndex = idx
                }
            } else if candidate.isVisiblePriority {
                // Visible cells prefer newest scroll position (LIFO).
                if candidate.sequence > best.sequence {
                    best = candidate
                    bestIndex = idx
                }
            } else {
                // Prefetch window enqueues nearest row ahead first (FIFO).
                if candidate.sequence < best.sequence {
                    best = candidate
                    bestIndex = idx
                }
            }
        }
        return pendingJobs.remove(at: bestIndex)
    }

    private func hasActiveWaiters(forKey key: String) -> Bool {
        lock.lock()
        let active = !(waitersByKey[key]?.isEmpty ?? true)
        lock.unlock()
        return active
    }

    private func workerLoop() {
        while true {
            lock.lock()
            var nextJob: QueuedJob?
            while let candidate = dequeueNextJobLocked() {
                if !(waitersByKey[candidate.key]?.isEmpty ?? true) {
                    nextJob = candidate
                    inFlightKeys.insert(candidate.key)
                    startedDecodes += 1
                    break
                } else {
                    cancelledQueuedDecodes += 1
                }
            }
            guard let job = nextJob else {
                activeWorkers = max(0, activeWorkers - 1)
                lock.unlock()
                return
            }
            lock.unlock()

            var abandoned = false
            let decoded = decodeThumbnailOffMain(
                sourcePath: job.sourcePath,
                fallbackOutputPath: job.fallbackOutputPath,
                bucketPixel: job.bucketPixel,
                crop: job.crop,
                isCancelled: { [self] in
                    let gone = !self.hasActiveWaiters(forKey: job.key)
                    if gone { abandoned = true }
                    return gone
                }
            )
            afterDecodeHook?()

            lock.lock()
            inFlightKeys.remove(job.key)
            // A cell that joined after the last waiter cancelled would otherwise be handed nil with no retry. Queue
            // the job again for it. A decode that fails for any other reason still finishes nil.
            if decoded == nil, abandoned, !(waitersByKey[job.key]?.isEmpty ?? true) {
                nextSequence &+= 1
                pendingJobs.append(
                    QueuedJob(
                        key: job.key,
                        sourcePath: job.sourcePath,
                        fallbackOutputPath: job.fallbackOutputPath,
                        bucketPixel: job.bucketPixel,
                        crop: job.crop,
                        isVisiblePriority: true,
                        sequence: nextSequence
                    )
                )
                lock.unlock()
                continue
            }
            let waiters = waitersByKey.removeValue(forKey: job.key) ?? [:]
            if let decoded, !waiters.isEmpty {
                insertLocked(image: decoded.image, forKey: job.key)
                if decoded.resolvedKey != job.key {
                    insertLocked(image: decoded.image, forKey: decoded.resolvedKey)
                }
                completedDecodes += 1
            }
            lock.unlock()

            let finalImage = waiters.isEmpty ? nil : decoded?.image
            for (_, waiter) in waiters {
                waiter.finish(finalImage)
            }
        }
    }

    private func decodeThumbnailOffMain(
        sourcePath: String,
        fallbackOutputPath: String?,
        bucketPixel: Int,
        crop: JXLCropSpec?,
        isCancelled: () -> Bool
    ) -> (image: UIImage, resolvedKey: String)? {
        guard !isCancelled() else { return nil }

        let resolvedPath: String
        let effectiveCrop: JXLCropSpec?
        if let decodeHook {
            let hookPath = !sourcePath.isEmpty ? sourcePath : (fallbackOutputPath ?? "")
            guard !hookPath.isEmpty else { return nil }
            let hookCrop = !sourcePath.isEmpty ? crop : nil
            guard let img = decodeHook(hookPath, CGFloat(bucketPixel), hookCrop), !isCancelled() else {
                return nil
            }
            let rKey = Self.cacheKey(path: hookPath, bucketPixel: bucketPixel, crop: hookCrop)
            return (img, rKey)
        }

        if !sourcePath.isEmpty && FileManager.default.fileExists(atPath: sourcePath) {
            resolvedPath = sourcePath
            effectiveCrop = crop
        } else if let out = fallbackOutputPath, !out.isEmpty, FileManager.default.fileExists(atPath: out) {
            resolvedPath = out
            effectiveCrop = nil
        } else {
            return nil
        }

        guard !isCancelled() else { return nil }
        let sourceOpts: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let source = CGImageSourceCreateWithURL(
            URL(fileURLWithPath: resolvedPath) as CFURL,
            sourceOpts as CFDictionary
        ) else {
            return nil
        }

        let maxPixel = CGFloat(bucketPixel)
        let decodeMax = effectiveCrop != nil ? max(maxPixel, min(960, maxPixel * 2)) : maxPixel
        let thumbOpts: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: max(1, Int(ceil(decodeMax))),
            kCGImageSourceShouldCacheImmediately: true,
        ]
        guard let cgImage = CGImageSourceCreateThumbnailAtIndex(
            source,
            CGImageSourceGetPrimaryImageIndex(source),
            thumbOpts as CFDictionary
        ) else {
            return nil
        }
        guard !isCancelled() else { return nil }

        let rawImage: UIImage
        if let effectiveCrop {
            rawImage = Self.renderCroppedPreview(cgImage: cgImage, crop: effectiveCrop, maxPixel: maxPixel)
                ?? UIImage(cgImage: cgImage)
        } else {
            rawImage = UIImage(cgImage: cgImage)
        }
        guard !isCancelled() else { return nil }
        let readyImage = rawImage.preparingForDisplay() ?? rawImage
        let resolvedKey = Self.cacheKey(path: resolvedPath, bucketPixel: bucketPixel, crop: effectiveCrop)
        return (readyImage, resolvedKey)
    }

    static func renderCroppedPreview(cgImage: CGImage, crop: JXLCropSpec, maxPixel: CGFloat) -> UIImage? {
        let imgW = Double(cgImage.width)
        let imgH = Double(cgImage.height)
        guard imgW > 0, imgH > 0 else { return nil }
        let box = JXLCropMath.denormalizeCrop(crop, width: imgW, height: imgH)
        let rawW = max(1.0, (box.hw * 2.0).rounded())
        let rawH = max(1.0, (box.hh * 2.0).rounded())
        let scale = min(1.0, Double(maxPixel) / max(rawW, rawH))
        let outW = max(1, Int((rawW * scale).rounded()))
        let outH = max(1, Int((rawH * scale).rounded()))
        let space = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let bmp = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue).union(.byteOrder32Big)
        guard let ctx = CGContext(
            data: nil,
            width: outW,
            height: outH,
            bitsPerComponent: 8,
            bytesPerRow: outW * 4,
            space: space,
            bitmapInfo: bmp.rawValue
        ) else { return nil }
        ctx.interpolationQuality = .high
        // Convert top-down crop math into CoreGraphics bottom-up coordinates
        ctx.translateBy(x: 0, y: CGFloat(outH))
        ctx.scaleBy(x: 1, y: -1)
        ctx.scaleBy(x: CGFloat(Double(outW) / (box.hw * 2.0)), y: CGFloat(Double(outH) / (box.hh * 2.0)))
        ctx.translateBy(x: CGFloat(box.hw - box.cx), y: CGFloat(box.hh - box.cy))
        ctx.rotate(by: CGFloat(Double(box.angle) * .pi / 180.0))
        ctx.translateBy(x: CGFloat(-imgW * 0.5), y: CGFloat(imgH * 0.5))
        ctx.scaleBy(x: 1, y: -1)
        ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: imgW, height: imgH))
        guard let outCG = ctx.makeImage() else { return nil }
        return UIImage(cgImage: outCG)
    }
}

/// The sample library: 24 Kodak photos carried only by Debug builds, converted for real so every size on screen is
/// measured. Release builds leave the folder out (EXCLUDED_SOURCE_FILE_NAMES in project.yml).
enum JXLSampleLibrary {
    static var isRequested: Bool {
        ProcessInfo.processInfo.arguments.contains("-JXLSampleLibrary")
    }

    static var showsConvertSheet: Bool {
        ProcessInfo.processInfo.arguments.contains("-JXLSampleConvertSheet")
    }

    static var showsLargePhotoConvertSheet: Bool {
        ProcessInfo.processInfo.arguments.contains("-JXLSampleLargePhoto")
    }

    /// All 24 by default. `-JXLSampleCount <n>` takes the first n, so a simulator run converts few enough to finish.
    static var sampleCount: Int {
        let arguments = ProcessInfo.processInfo.arguments
        if let at = arguments.firstIndex(of: "-JXLSampleCount"), at + 1 < arguments.count, let count = Int(arguments[at + 1]), count > 0 {
            return min(count, 24)
        }
        return 24
    }

    static var completedStressCount: Int? {
        let arguments = ProcessInfo.processInfo.arguments
        if let at = arguments.firstIndex(of: "-JXLSampleCompletedCount"),
           at + 1 < arguments.count,
           let count = Int(arguments[at + 1]),
           count > 0 {
            return min(count, 5_000)
        }
        return nil
    }

    #if DEBUG
    @MainActor private static var didSeedCompletedStress = false
    #endif

    @MainActor
    static func openIfRequested(into convertVM: PlaceholderConvertViewModel) {
        #if DEBUG
        if let stressCount = completedStressCount {
            guard !didSeedCompletedStress else { return }
            didSeedCompletedStress = true
            seedCompletedStressItems(count: stressCount, into: convertVM)
            return
        }
        guard isRequested else { return }
        convertVM.resetToDefaults(persist: false)
        convertVM.apply(.exact)
        enqueueSamples(count: sampleCount, into: convertVM)
        #endif
    }

    #if DEBUG
    @MainActor
    static func seedCompletedStressItems(count: Int, into convertVM: PlaceholderConvertViewModel) {
        JXLThumbnails.shared.removeAll()
        JXLPhotoThumbnailCache.shared.resetAll()
        JXLThumbnailScrollTelemetry.shared.reset()

        let stageDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("app.jpegxl.thumb-stress-\(UUID().uuidString.lowercased())", isDirectory: true)
        try? FileManager.default.createDirectory(at: stageDir, withIntermediateDirectories: true)

        var baseFiles: [URL] = []
        if let folder = Bundle.main.url(forResource: "DemoLibrary", withExtension: nil),
           let contents = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.fileSizeKey]) {
            baseFiles = contents
                .filter { $0.pathExtension.uppercased() == "JPG" }
                .sorted { $0.lastPathComponent < $1.lastPathComponent }
        }
        if baseFiles.isEmpty, let fallback = makeFallbackStressJPEG(in: stageDir) {
            baseFiles = [fallback]
        }
        guard !baseFiles.isEmpty else { return }

        let baseSizes: [Int] = baseFiles.map { url in
            ((try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 120_000)
        }

        var seeded: [JXLQueueItem] = []
        seeded.reserveCapacity(count)
        let fm = FileManager.default
        let opts = JXLEncodeOptions(fidelity: .lossy(quality: 90), effort: 7)

        for idx in 0..<count {
            let baseIdx = idx % baseFiles.count
            let srcURL = baseFiles[baseIdx]
            let srcBytes = baseSizes[baseIdx]
            let filename = String(format: "IMG_%04d.JPG", idx + 1)
            let uniqueURL = stageDir.appendingPathComponent(filename, isDirectory: false)
            if !fm.fileExists(atPath: uniqueURL.path) {
                if (try? fm.linkItem(at: srcURL, to: uniqueURL)) == nil {
                    try? fm.copyItem(at: srcURL, to: uniqueURL)
                }
            }
            let outBytes = max(1_024, Int(Double(srcBytes) * 0.62))
            seeded.append(
                JXLQueueItem(
                    id: String(format: "stress-item-%04d", idx + 1),
                    filename: filename,
                    sourceFilePath: uniqueURL.path,
                    sourceBytes: srcBytes,
                    options: opts,
                    state: .completed,
                    progress: 1.0,
                    outputFilePath: uniqueURL.path,
                    outputBytes: outBytes,
                    outputWidth: 768,
                    outputHeight: 512,
                    keptKind: .lossy,
                    meetsTarget: true
                )
            )
        }

        convertVM.queue.replaceCompletedItemsForTesting(seeded)
    }

    private static func makeFallbackStressJPEG(in dir: URL) -> URL? {
        let dst = dir.appendingPathComponent("BaseFallback.jpg", isDirectory: false)
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        let img = UIGraphicsImageRenderer(size: CGSize(width: 320, height: 240), format: fmt).image { ctx in
            UIColor(red: 0.22, green: 0.48, blue: 0.78, alpha: 1.0).setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 320, height: 240))
        }
        guard let jpg = img.jpegData(compressionQuality: 0.85) else { return nil }
        try? jpg.write(to: dst, options: .atomic)
        return dst
    }
    #endif

    @MainActor
    static func enqueueSamples(count: Int, into convertVM: PlaceholderConvertViewModel) {
        #if DEBUG
        guard let folder = Bundle.main.url(forResource: "DemoLibrary", withExtension: nil),
              let contents = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
        else { return }
        let already = Set(convertVM.queue.items.map(\.filename))
        let fresh = contents
            .filter { $0.pathExtension.uppercased() == "JPG" && !already.contains($0.lastPathComponent) }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
            .prefix(max(1, min(count, 24)))
        guard !fresh.isEmpty, let imported = try? JXLFilesService.importSecurityScopedURLs(Array(fresh)) else { return }
        _ = convertVM.queue.enqueueFiles(imported, options: convertVM.currentOptions(), autoStart: true)
        #endif
    }

    #if DEBUG
    /// Builds a deterministic 12 MP (4,032 × 3,024 raw with EXIF Orientation 6 -> 3,024 × 4,032 oriented)
    /// Display P3 camera JPEG with EXIF date, camera model, and GPS tags for simulator UI tests.
    static func makeSampleLargePhotoURL() -> URL? {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("app.jpegxl.sample-large-12mp", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let dst = dir.appendingPathComponent("IMG_4032.JPG", isDirectory: false)
        if FileManager.default.fileExists(atPath: dst.path),
           ((try? dst.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) > 10_000 {
            return dst
        }

        let rawW = 4_032
        let rawH = 3_024
        let colorSpace = CGColorSpace(name: CGColorSpace.displayP3)
            ?? CGColorSpace(name: CGColorSpace.sRGB)
            ?? CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
            .union(.byteOrder32Big)
        guard let ctx = CGContext(
            data: nil,
            width: rawW,
            height: rawH,
            bitsPerComponent: 8,
            bytesPerRow: rawW * 4,
            space: colorSpace,
            bitmapInfo: bitmapInfo.rawValue
        ) else {
            return nil
        }

        guard let c0 = CGColor(colorSpace: colorSpace, components: [0.12, 0.34, 0.68, 1.0]),
              let c1 = CGColor(colorSpace: colorSpace, components: [0.92, 0.56, 0.28, 1.0]),
              let c2 = CGColor(colorSpace: colorSpace, components: [0.18, 0.22, 0.36, 1.0]),
              let sunColor = CGColor(colorSpace: colorSpace, components: [0.98, 0.86, 0.42, 1.0]),
              let ridgeColor = CGColor(colorSpace: colorSpace, components: [0.10, 0.14, 0.20, 1.0]) else {
            return nil
        }
        let colors = [c0, c1, c2] as CFArray
        let locations: [CGFloat] = [0.0, 0.58, 1.0]
        if let grad = CGGradient(colorsSpace: colorSpace, colors: colors, locations: locations) {
            ctx.drawLinearGradient(
                grad,
                start: CGPoint(x: 0, y: CGFloat(rawH)),
                end: CGPoint(x: CGFloat(rawW), y: 0),
                options: []
            )
        }
        ctx.setFillColor(sunColor)
        ctx.fillEllipse(in: CGRect(x: 2_560, y: 1_820, width: 620, height: 620))
        ctx.setFillColor(ridgeColor)
        ctx.fill(CGRect(x: 0, y: 0, width: rawW, height: 760))

        guard let cgImage = ctx.makeImage(),
              let dest = CGImageDestinationCreateWithURL(dst as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
            return nil
        }
        let props: [CFString: Any] = [
            kCGImageDestinationLossyCompressionQuality: 0.86,
            kCGImagePropertyOrientation: 6,
            kCGImagePropertyTIFFDictionary: [
                kCGImagePropertyTIFFOrientation: 6,
                kCGImagePropertyTIFFMake: "Apple",
                kCGImagePropertyTIFFModel: "iPhone 16",
                kCGImagePropertyTIFFDateTime: "2026:12:04 19:34:00",
            ],
            kCGImagePropertyExifDictionary: [
                kCGImagePropertyExifDateTimeOriginal: "2026:12:04 19:34:00",
            ],
            kCGImagePropertyGPSDictionary: [
                kCGImagePropertyGPSLatitude: 31.9523,
                kCGImagePropertyGPSLatitudeRef: "S",
                kCGImagePropertyGPSLongitude: 115.8613,
                kCGImagePropertyGPSLongitudeRef: "E",
            ],
        ]
        CGImageDestinationAddImage(dest, cgImage, props as CFDictionary)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return dst
    }
    #endif
}
