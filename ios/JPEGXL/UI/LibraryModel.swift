// SPDX-License-Identifier: MIT
import CoreGraphics
import Foundation
import ImageIO
import SwiftUI
import Synchronization
import UIKit
import UniformTypeIdentifiers

enum JXLConvertMode: String, CaseIterable, Identifiable, Sendable {
    case exact
    case smaller

    var id: Self { self }

    var title: String {
        switch self {
        case .exact: return String(localized: "Exact")
        case .smaller: return String(localized: "Smaller")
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
        case .exact: return String(localized: "Lossless, no pixels changed. JPEG files restore exactly.")
        case .smaller: return String(localized: "Looks the same and takes less space.")
        }
    }
}

extension JXLConvertViewModel {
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

    static func change(from source: Int, to output: Int) -> String {
        guard source > 0 else { return "" }
        let percent = Int((Double(output - source) / Double(source) * 100).rounded())
        if percent < 0 { return "\u{2212}\(-percent)%" }
        return percent > 0 ? "+\(percent)%" : "0%"
    }

    static func name(_ filename: String) -> String {
        let base = (filename as NSString).deletingPathExtension
        return base.isEmpty ? filename : base
    }

    static func kind(_ filename: String) -> String {
        switch (filename as NSString).pathExtension.lowercased() {
        case "jpg", "jpeg": return "JPEG"
        case "png": return "PNG"
        case "heic", "heif": return "HEIC"
        case "avif": return "AVIF"
        case "svg": return "SVG"
        case "bmp": return "BMP"
        case "ico": return "ICO"
        case "dng": return "DNG"
        case "gif": return "GIF"
        case "tif", "tiff": return "TIFF"
        case "webp": return "WebP"
        case "exr": return "OpenEXR"
        case "hdr": return "Radiance HDR"
        case "mp4": return "MP4"
        case "mov": return "QuickTime"
        case "m4v": return "M4V"
        case "webm": return "WebM"
        case "mkv": return "Matroska"
        case "ogv", "ogg": return "Ogg"
        case "ts", "mts", "m2ts": return "MPEG-TS"
        case "jxl": return "JPEG XL"
        default: return (filename as NSString).pathExtension.uppercased()
        }
    }

    static func photos(_ count: Int) -> String {
        String(localized: "\(count) photos")
    }

    static func qualityPresetName(for number: Int) -> String? {
        switch number {
        case 90: return String(localized: "High")
        case 95: return String(localized: "Very high")
        case 100: return String(localized: "Lossless")
        default: return nil
        }
    }
}

struct JXLTotals: Equatable {
    var converted = 0
    var waiting = 0
    var currentProgress = 0.0

    init(items: [JXLQueueItem]) {
        for item in items {
            switch item.state {
            case .completed:
                converted += 1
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
}

final class JXLThumbnails: Sendable {
    static let defaultMaxCount = 160
    static let defaultMaxCostBytes = 32 * 1_048_576
    static let defaultMaxConcurrentDecodes = 4

    static let shared = JXLThumbnails()

    private struct QueuedJob: Sendable {
        let key: String
        let sourcePath: String
        let fallbackOutputPath: String?
        let bucketPixel: Int
        let crop: JXLCropSpec?
        var isVisiblePriority: Bool
        var sequence: UInt64
    }

    private final class WaiterBox: Sendable {
        private let gate = Mutex<JXLContinuationGate<UIImage?, Never>?>(nil)

        func install(_ newGate: JXLContinuationGate<UIImage?, Never>) {
            gate.withLock { $0 = newGate }
        }

        func finish(_ image: UIImage?) {
            let current = gate.withLock { slot -> JXLContinuationGate<UIImage?, Never>? in
                let previous = slot
                slot = nil
                return previous
            }
            _ = current?.resume(returning: image)
        }
    }

    private struct State: Sendable {
        var cache: JXLImageMemoryCache<String>
        var pendingJobs: [QueuedJob] = []
        var waitersByKey: [String: [UUID: WaiterBox]] = [:]
        var inFlightKeys: Set<String> = []
        var activeWorkers: Int = 0
        var nextSequence: UInt64 = 0
        var startedDecodes: Int = 0
        var completedDecodes: Int = 0
        var cancelledQueuedDecodes: Int = 0
        var memoryWarningToken: JXLNotificationToken?

        mutating func dequeueNextJob() -> QueuedJob? {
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
                    if candidate.sequence > best.sequence {
                        best = candidate
                        bestIndex = idx
                    }
                } else {
                    if candidate.sequence < best.sequence {
                        best = candidate
                        bestIndex = idx
                    }
                }
            }
            return pendingJobs.remove(at: bestIndex)
        }
    }

    let maxCount: Int
    let maxCostBytes: Int
    let maxConcurrentDecodes: Int
    private let decodeHook: (@Sendable (String, CGFloat, JXLCropSpec?) -> UIImage?)?
    private let afterDecodeHook: (@Sendable () -> Void)?
    private let lock: Mutex<State>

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
        self.lock = Mutex(State(cache: JXLImageMemoryCache(maxCount: maxCount, maxCostBytes: maxCostBytes)))
        let observer = NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil,
            queue: nil
        ) { [weak self] _ in
            self?.removeAll()
        }
        let token = JXLNotificationToken(observer: observer)
        self.lock.withLock { $0.memoryWarningToken = token }
    }

    var cachedCount: Int {
        lock.withLock { $0.cache.count }
    }

    var cachedCostBytes: Int {
        lock.withLock { $0.cache.totalCostBytes }
    }

    var metricsSnapshot: (started: Int, completed: Int, cancelledBeforeDecode: Int) {
        lock.withLock { ($0.startedDecodes, $0.completedDecodes, $0.cancelledQueuedDecodes) }
    }

    func removeAll() {
        lock.withLock { $0.cache.removeAll() }
    }

    func clearCache() {
        removeAll()
    }

    func cachedImageForTesting(atPath path: String, maxPixel: CGFloat, crop: JXLCropSpec? = nil) -> UIImage? {
        cachedImage(atPath: path, fallbackOutputPath: nil, maxPixel: maxPixel, crop: crop)
    }

    static func normalizedPixelBucket(_ maxPixel: CGFloat) -> Int {
        max(1, Int(ceil(maxPixel)))
    }

    static func cacheKey(path: String, bucketPixel: Int, crop: JXLCropSpec?) -> String {
        let cropPart = crop?.cacheKey ?? "full"
        return "\(path)#\(bucketPixel)#\(cropPart)"
    }

    static func bitmapCostBytes(for image: UIImage) -> Int {
        JXLImageMemoryCache<String>.bitmapCostBytes(for: image)
    }

    func cachedImage(
        atPath path: String,
        fallbackOutputPath: String? = nil,
        maxPixel: CGFloat,
        crop: JXLCropSpec? = nil
    ) -> UIImage? {
        let bucket = Self.normalizedPixelBucket(maxPixel)
        return lock.withLock { state in
            if !path.isEmpty {
                let primaryKey = Self.cacheKey(path: path, bucketPixel: bucket, crop: crop)
                if let hit = state.cache.value(forKey: primaryKey) {
                    return hit
                }
            }
            if let out = fallbackOutputPath, !out.isEmpty {
                let outKey = Self.cacheKey(path: out, bucketPixel: bucket, crop: nil)
                if let hit = state.cache.value(forKey: outKey) {
                    return hit
                }
            }
            return nil
        }
    }

    func image(atPath path: String, maxPixel: CGFloat, crop: JXLCropSpec? = nil) -> UIImage? {
        let bucket = Self.normalizedPixelBucket(maxPixel)
        let key = Self.cacheKey(path: path, bucketPixel: bucket, crop: crop)
        if let hit = lock.withLock({ $0.cache.value(forKey: key) }) {
            return hit
        }

        guard let decoded = decodeThumbnailOffMain(
            sourcePath: path,
            fallbackOutputPath: nil,
            bucketPixel: bucket,
            crop: crop,
            isCancelled: { false }
        ) else {
            return nil
        }

        lock.withLock { state in
            state.cache.insert(decoded.image, forKey: key)
            if decoded.resolvedKey != key {
                state.cache.insert(decoded.image, forKey: decoded.resolvedKey)
            }
        }
        return decoded.image
    }

    func load(path: String, maxPixel: CGFloat, crop: JXLCropSpec? = nil) async -> UIImage? {
        await load(
            sourcePath: path,
            fallbackOutputPath: nil,
            maxPixel: maxPixel,
            crop: crop
        )
    }

    func load(
        sourcePath: String,
        fallbackOutputPath: String?,
        maxPixel: CGFloat,
        crop: JXLCropSpec? = nil
    ) async -> UIImage? {
        if let direct = await enqueueLoad(
            sourcePath: sourcePath,
            fallbackOutputPath: fallbackOutputPath,
            maxPixel: maxPixel,
            crop: crop,
            isVisiblePriority: true
        ) {
            return direct
        }
        guard decodeHook == nil, !Task.isCancelled else { return nil }
        return await loadViewerFallback(
            sourcePath: sourcePath,
            fallbackOutputPath: fallbackOutputPath,
            maxPixel: maxPixel,
            crop: crop
        )
    }

    private func loadViewerFallback(
        sourcePath: String,
        fallbackOutputPath: String?,
        maxPixel: CGFloat,
        crop: JXLCropSpec?
    ) async -> UIImage? {
        let resolvedPath: String
        let effectiveCrop: JXLCropSpec?
        if !sourcePath.isEmpty && FileManager.default.fileExists(atPath: sourcePath) {
            resolvedPath = sourcePath
            effectiveCrop = crop
        } else if let out = fallbackOutputPath, !out.isEmpty, FileManager.default.fileExists(atPath: out) {
            resolvedPath = out
            effectiveCrop = nil
        } else {
            return nil
        }
        let resolvedURL = URL(fileURLWithPath: resolvedPath)
        let ext = resolvedURL.pathExtension.lowercased()
        let baseViewerImage: UIImage?
        if let videoRoute = JXLVideoContainerRouter.classify(fileAt: resolvedURL) {
            if let out = fallbackOutputPath, !out.isEmpty, FileManager.default.fileExists(atPath: out),
               let outMedia = await JXLMediaViewerLoader.load(atPath: out) {
                baseViewerImage = outMedia.primaryImage
            } else {
                baseViewerImage = await Log.engine.catchingAsync("inspect viewer video poster", { try await JXLMakerMediaReader.inspectVideoCandidate(
                    at: resolvedURL,
                    fileSize: 0,
                    route: videoRoute
                ) })?.posterImage
            }
        } else {
            guard ["jxl", "hdr", "exr", "dng"].contains(ext) else { return nil }
            baseViewerImage = await JXLMediaViewerLoader.load(atPath: resolvedPath)?.primaryImage
        }
        guard let primaryViewerImage = baseViewerImage,
              !Task.isCancelled else {
            return nil
        }
        let bucket = Self.normalizedPixelBucket(maxPixel)
        let primaryPath = !sourcePath.isEmpty ? sourcePath : (fallbackOutputPath ?? "")
        let primaryCrop = !sourcePath.isEmpty ? crop : nil
        let primaryKey = Self.cacheKey(path: primaryPath, bucketPixel: bucket, crop: primaryCrop)
        let resolvedKey = Self.cacheKey(path: resolvedPath, bucketPixel: bucket, crop: effectiveCrop)
        let thumb = await Task.detached(priority: .utility) {
            Self.downsampleViewerImage(primaryViewerImage, bucketPixel: bucket, crop: effectiveCrop)
        }.value
        guard let thumb, !Task.isCancelled else { return nil }
        lock.withLock { state in
            state.cache.insert(thumb, forKey: primaryKey)
            if resolvedKey != primaryKey {
                state.cache.insert(thumb, forKey: resolvedKey)
            }
            state.completedDecodes += 1
        }
        return thumb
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

                let enqueueOutcome = lock.withLock { state -> (hit: UIImage?, cancelled: Bool, spawn: Bool) in
                    if let hit = state.cache.value(forKey: key) {
                        return (hit, false, false)
                    }
                    if let out = fallbackOutputPath, !out.isEmpty,
                       let outHit = state.cache.value(forKey: Self.cacheKey(path: out, bucketPixel: bucket, crop: nil)) {
                        return (outHit, false, false)
                    }
                    if Task.isCancelled {
                        return (nil, true, false)
                    }
                    state.waitersByKey[key, default: [:]][waiterID] = waiterBox
                    var shouldSpawn = false
                    if !state.inFlightKeys.contains(key) {
                        state.nextSequence &+= 1
                        let seq = state.nextSequence
                        if let existingIdx = state.pendingJobs.firstIndex(where: { $0.key == key }) {
                            if isVisiblePriority && !state.pendingJobs[existingIdx].isVisiblePriority {
                                state.pendingJobs[existingIdx].isVisiblePriority = true
                                state.pendingJobs[existingIdx].sequence = seq
                            } else if isVisiblePriority {
                                state.pendingJobs[existingIdx].sequence = seq
                            }
                        } else {
                            state.pendingJobs.append(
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
                        if state.activeWorkers < maxConcurrentDecodes {
                            state.activeWorkers += 1
                            shouldSpawn = true
                        }
                    }
                    return (nil, false, shouldSpawn)
                }

                if let immediateHit = enqueueOutcome.hit {
                    waiterBox.finish(immediateHit)
                    return
                }
                if enqueueOutcome.cancelled {
                    waiterBox.finish(nil)
                    return
                }
                if enqueueOutcome.spawn {
                    Task.detached(priority: .utility) { [self] in
                        self.workerLoop()
                    }
                }
            }
        } onCancel: {
            lock.withLock { state in
                if var map = state.waitersByKey[key] {
                    map.removeValue(forKey: waiterID)
                    if map.isEmpty {
                        state.waitersByKey.removeValue(forKey: key)
                        if let pendingIdx = state.pendingJobs.firstIndex(where: { $0.key == key }) {
                            state.pendingJobs.remove(at: pendingIdx)
                            state.cancelledQueuedDecodes += 1
                        }
                    } else {
                        state.waitersByKey[key] = map
                    }
                }
            }
            waiterBox.finish(nil)
        }
    }

    private func hasActiveWaiters(forKey key: String) -> Bool {
        lock.withLock { !($0.waitersByKey[key]?.isEmpty ?? true) }
    }

    private func workerLoop() {
        while true {
            let job: QueuedJob? = lock.withLock { state in
                while let candidate = state.dequeueNextJob() {
                    if !(state.waitersByKey[candidate.key]?.isEmpty ?? true) {
                        state.inFlightKeys.insert(candidate.key)
                        state.startedDecodes += 1
                        return candidate
                    } else {
                        state.cancelledQueuedDecodes += 1
                    }
                }
                state.activeWorkers = max(0, state.activeWorkers - 1)
                return nil
            }
            guard let job else {
                return
            }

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

            let finishOutcome = lock.withLock { state -> (retry: Bool, waiters: [UUID: WaiterBox]) in
                state.inFlightKeys.remove(job.key)
                if decoded == nil, abandoned, !(state.waitersByKey[job.key]?.isEmpty ?? true) {
                    state.nextSequence &+= 1
                    state.pendingJobs.append(
                        QueuedJob(
                            key: job.key,
                            sourcePath: job.sourcePath,
                            fallbackOutputPath: job.fallbackOutputPath,
                            bucketPixel: job.bucketPixel,
                            crop: job.crop,
                            isVisiblePriority: true,
                            sequence: state.nextSequence
                        )
                    )
                    return (true, [:])
                }
                let waiters = state.waitersByKey.removeValue(forKey: job.key) ?? [:]
                if let decoded, !waiters.isEmpty {
                    state.cache.insert(decoded.image, forKey: job.key)
                    if decoded.resolvedKey != job.key {
                        state.cache.insert(decoded.image, forKey: decoded.resolvedKey)
                    }
                    state.completedDecodes += 1
                }
                return (false, waiters)
            }
            if finishOutcome.retry {
                continue
            }

            let finalImage = finishOutcome.waiters.isEmpty ? nil : decoded?.image
            for (_, waiter) in finishOutcome.waiters {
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
        func openAdmittedSource(atPath path: String) -> (source: CGImageSource, primaryIndex: Int)? {
            let url = URL(fileURLWithPath: path)
            guard Log.io.catching("inspect picture header budget", { try JXLImageAdmission.inspectPNGHeaderBudgetIfPresent(at: url) }) != nil,
                  let src = CGImageSourceCreateWithURL(url as CFURL, sourceOpts as CFDictionary),
                  CGImageSourceGetCount(src) > 0 else {
                return nil
            }
            let primary = CGImageSourceGetPrimaryImageIndex(src)
            guard Log.io.catching("admit thumbnail picture", { try JXLImageAdmission.validateSourceForThumbnailDecode(
                at: url,
                source: src,
                imageIndex: primary
            ) }) != nil else {
                return nil
            }
            return (src, primary)
        }

        var activePath = resolvedPath
        var activeCrop = effectiveCrop
        var admitted = openAdmittedSource(atPath: activePath)
        if admitted == nil,
           let out = fallbackOutputPath,
           !out.isEmpty,
           out != activePath,
           FileManager.default.fileExists(atPath: out) {
            activePath = out
            activeCrop = nil
            admitted = openAdmittedSource(atPath: out)
        }
        guard let (source, primaryIndex) = admitted else {
            return nil
        }

        let maxPixel = CGFloat(bucketPixel)
        let decodeMax = activeCrop != nil ? max(maxPixel, min(960, maxPixel * 2)) : maxPixel
        let thumbOpts: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: max(1, Int(ceil(decodeMax))),
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceShouldCache: false,
        ]
        guard let cgImage = CGImageSourceCreateThumbnailAtIndex(
            source,
            primaryIndex,
            thumbOpts as CFDictionary
        ) else {
            return nil
        }
        guard !isCancelled() else { return nil }

        let rawImage: UIImage
        if let activeCrop {
            rawImage = Self.renderCroppedPreview(cgImage: cgImage, crop: activeCrop, maxPixel: maxPixel)
                ?? UIImage(cgImage: Self.normalizeThumbnailForContrast(cgImage))
        } else {
            rawImage = UIImage(cgImage: Self.normalizeThumbnailForContrast(cgImage))
        }
        guard !isCancelled() else { return nil }
        let readyImage = rawImage.preparingForDisplay() ?? rawImage
        let resolvedKey = Self.cacheKey(path: activePath, bucketPixel: bucketPixel, crop: activeCrop)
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
        ctx.translateBy(x: 0, y: CGFloat(outH))
        ctx.scaleBy(x: 1, y: -1)
        ctx.scaleBy(x: CGFloat(Double(outW) / (box.hw * 2.0)), y: CGFloat(Double(outH) / (box.hh * 2.0)))
        ctx.translateBy(x: CGFloat(box.hw - box.cx), y: CGFloat(box.hh - box.cy))
        ctx.rotate(by: CGFloat(Double(box.angle) * .pi / 180.0))
        ctx.translateBy(x: CGFloat(-imgW * 0.5), y: CGFloat(imgH * 0.5))
        ctx.scaleBy(x: 1, y: -1)
        ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: imgW, height: imgH))
        guard let outCG = ctx.makeImage() else { return nil }
        return UIImage(cgImage: normalizeThumbnailForContrast(outCG))
    }

    static func borderColor(increasedContrast: Bool) -> Color {
        Color(UIColor { traits in
            if traits.userInterfaceStyle == .dark {
                return UIColor.white.withAlphaComponent(increasedContrast ? 0.42 : 0.18)
            }
            return UIColor.black.withAlphaComponent(increasedContrast ? 0.35 : 0.08)
        })
    }

    static func placeholderFillColor() -> Color {
        Color(UIColor { traits in
            if traits.userInterfaceStyle == .dark {
                return UIColor(white: 0.16, alpha: 1.0)
            }
            return UIColor.secondarySystemFill
        })
    }

    static func hasAlphaChannel(_ alphaInfo: CGImageAlphaInfo) -> Bool {
        switch alphaInfo {
        case .first, .last, .premultipliedFirst, .premultipliedLast, .alphaOnly:
            return true
        case .none, .noneSkipFirst, .noneSkipLast:
            return false
        @unknown default:
            return false
        }
    }

    static func normalizeThumbnailForContrast(_ cgImage: CGImage) -> CGImage {
        guard hasAlphaChannel(cgImage.alphaInfo) else { return cgImage }
        let width = cgImage.width
        let height = cgImage.height
        guard width > 0, height > 0 else { return cgImage }

        let sampleW = min(64, width)
        let sampleH = min(64, height)
        let space = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let probeInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue).union(.byteOrder32Big)
        var probeBytes = [UInt8](repeating: 0, count: sampleW * sampleH * 4)
        let sampledOk = probeBytes.withUnsafeMutableBytes { raw -> Bool in
            guard let base = raw.baseAddress,
                  let ctx = CGContext(
                      data: base,
                      width: sampleW,
                      height: sampleH,
                      bitsPerComponent: 8,
                      bytesPerRow: sampleW * 4,
                      space: space,
                      bitmapInfo: probeInfo.rawValue
                  ) else { return false }
            ctx.interpolationQuality = .medium
            ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: sampleW, height: sampleH))
            return true
        }
        guard sampledOk else { return cgImage }

        var transparentCount = 0
        var visibleWeight = 0.0
        var weightedLuminance = 0.0
        let pixelCount = sampleW * sampleH
        for idx in 0..<pixelCount {
            let offset = idx * 4
            let a = probeBytes[offset + 3]
            if a < 245 {
                transparentCount += 1
            }
            if a >= 16 {
                let invA = 255.0 / Double(a)
                let r = min(255.0, Double(probeBytes[offset]) * invA)
                let g = min(255.0, Double(probeBytes[offset + 1]) * invA)
                let b = min(255.0, Double(probeBytes[offset + 2]) * invA)
                let lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255.0
                let weight = Double(a) / 255.0
                visibleWeight += weight
                weightedLuminance += lum * weight
            }
        }

        guard transparentCount > 0,
              visibleWeight > 0,
              (weightedLuminance / visibleWeight) < 0.28 else {
            return cgImage
        }

        let outInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue).union(.byteOrder32Big)
        guard let outCtx = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: space,
            bitmapInfo: outInfo.rawValue
        ), let fill = CGColor(colorSpace: space, components: [242.0 / 255.0, 242.0 / 255.0, 247.0 / 255.0, 1.0]) else {
            return cgImage
        }
        let rect = CGRect(x: 0, y: 0, width: width, height: height)
        outCtx.setFillColor(fill)
        outCtx.fill(rect)
        outCtx.interpolationQuality = .high
        outCtx.draw(cgImage, in: rect)
        return outCtx.makeImage() ?? cgImage
    }

    static func downsampleViewerImage(_ image: UIImage, bucketPixel: Int, crop: JXLCropSpec?) -> UIImage? {
        let maxSide = max(1, bucketPixel)
        let cg: CGImage
        if let direct = image.cgImage {
            cg = direct
        } else {
            let fmt = UIGraphicsImageRendererFormat()
            fmt.scale = 1
            let w = max(1, image.size.width * image.scale)
            let h = max(1, image.size.height * image.scale)
            let s = min(1.0, CGFloat(maxSide) / max(w, h))
            let target = CGSize(width: max(1, floor(w * s)), height: max(1, floor(h * s)))
            let rendered = UIGraphicsImageRenderer(size: target, format: fmt).image { _ in
                image.draw(in: CGRect(origin: .zero, size: target))
            }
            guard let rCG = rendered.cgImage else { return rendered }
            cg = rCG
        }
        if let crop, let cropped = renderCroppedPreview(cgImage: cg, crop: crop, maxPixel: CGFloat(maxSide)) {
            return cropped.preparingForDisplay() ?? cropped
        }
        let srcW = Double(cg.width)
        let srcH = Double(cg.height)
        guard srcW > 0, srcH > 0 else { return nil }
        let scale = min(1.0, Double(maxSide) / max(srcW, srcH))
        let outCG: CGImage
        if scale < 0.999 {
            let outW = max(1, Int((srcW * scale).rounded()))
            let outH = max(1, Int((srcH * scale).rounded()))
            let space = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
            let bmp = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue).union(.byteOrder32Big)
            if let ctx = CGContext(
                data: nil,
                width: outW,
                height: outH,
                bitsPerComponent: 8,
                bytesPerRow: outW * 4,
                space: space,
                bitmapInfo: bmp.rawValue
            ) {
                ctx.interpolationQuality = .high
                ctx.draw(cg, in: CGRect(x: 0, y: 0, width: outW, height: outH))
                outCG = ctx.makeImage() ?? cg
            } else {
                outCG = cg
            }
        } else {
            outCG = cg
        }
        let normalized = normalizeThumbnailForContrast(outCG)
        let ui = UIImage(cgImage: normalized)
        return ui.preparingForDisplay() ?? ui
    }
}
