// SPDX-License-Identifier: MIT
import CoreGraphics
import Foundation
import Photos
import Synchronization
import UIKit

public enum JXLThumbnailScrollDirection: Equatable, Sendable {
    case forward
    case backward
}

public struct JXLThumbnailCellMetrics: Equatable, Sendable {
    public let columns: Int
    public let targetPixelSize: CGSize

    public init(columns: Int, targetPixelSize: CGSize) {
        self.columns = max(1, columns)
        self.targetPixelSize = CGSize(
            width: max(1, ceil(targetPixelSize.width)),
            height: max(1, ceil(targetPixelSize.height))
        )
    }

    public var maxPixelSide: CGFloat {
        max(targetPixelSize.width, targetPixelSize.height)
    }

    public static func adaptiveGrid(
        containerWidth: CGFloat,
        horizontalPadding: CGFloat,
        minimumColumnWidth: CGFloat,
        spacing: CGFloat,
        displayScale: CGFloat
    ) -> JXLThumbnailCellMetrics {
        let scale = max(1.0, displayScale)
        let minCol = max(1.0, minimumColumnWidth)
        let available = max(minCol, containerWidth - horizontalPadding)
        let columns = max(1, Int(floor((available + spacing) / (minCol + spacing))))
        let totalSpacing = CGFloat(max(0, columns - 1)) * spacing
        let cellPoints = max(1.0, floor((available - totalSpacing) / CGFloat(columns)))
        let sidePx = max(1.0, ceil(cellPoints * scale))
        return JXLThumbnailCellMetrics(
            columns: columns,
            targetPixelSize: CGSize(width: sidePx, height: sidePx)
        )
    }

    public static func fixedColumnGrid(
        containerWidth: CGFloat,
        horizontalPadding: CGFloat,
        columns: Int,
        spacing: CGFloat,
        heightToWidthRatio: CGFloat = 1.0,
        displayScale: CGFloat
    ) -> JXLThumbnailCellMetrics {
        let safeCols = max(1, columns)
        let scale = max(1.0, displayScale)
        let available = max(CGFloat(safeCols), containerWidth - horizontalPadding)
        let totalSpacing = CGFloat(max(0, safeCols - 1)) * spacing
        let widthPoints = max(1.0, floor((available - totalSpacing) / CGFloat(safeCols)))
        let heightPoints = max(1.0, floor(widthPoints * max(0.1, heightToWidthRatio)))
        return JXLThumbnailCellMetrics(
            columns: safeCols,
            targetPixelSize: CGSize(
                width: max(1.0, ceil(widthPoints * scale)),
                height: max(1.0, ceil(heightPoints * scale))
            )
        )
    }

    public static func fixedPointSize(
        width: CGFloat,
        height: CGFloat,
        displayScale: CGFloat
    ) -> JXLThumbnailCellMetrics {
        let scale = max(1.0, displayScale)
        return JXLThumbnailCellMetrics(
            columns: 1,
            targetPixelSize: CGSize(
                width: max(1.0, ceil(max(1.0, width) * scale)),
                height: max(1.0, ceil(max(1.0, height) * scale))
            )
        )
    }
}

public struct JXLThumbnailRowWindow: Equatable, Sendable {
    public let direction: JXLThumbnailScrollDirection
    public let anchorRow: Int
    public let visibleRange: Range<Int>
    public let windowRange: Range<Int>
    public let orderedPrefetchIndices: [Int]

    public static func compute(
        visibleIndices: Set<Int>,
        totalCount: Int,
        columns: Int,
        previousAnchorRow: Int?,
        previousDirection: JXLThumbnailScrollDirection = .forward,
        aheadRows: Int = 6,
        behindRows: Int = 3
    ) -> JXLThumbnailRowWindow? {
        guard totalCount > 0 else { return nil }
        let safeCols = max(1, columns)
        let clampedVisible = visibleIndices.filter { $0 >= 0 && $0 < totalCount }
        guard let minIndex = clampedVisible.min(),
              let maxIndex = clampedVisible.max() else {
            return nil
        }

        let firstVisibleRow = minIndex / safeCols
        let lastVisibleRow = maxIndex / safeCols
        let midRow = (firstVisibleRow + lastVisibleRow) / 2
        let totalRows = (totalCount + safeCols - 1) / safeCols

        let direction: JXLThumbnailScrollDirection
        if let prev = previousAnchorRow {
            if midRow > prev {
                direction = .forward
            } else if midRow < prev {
                direction = .backward
            } else {
                direction = previousDirection
            }
        } else {
            direction = previousDirection
        }

        let safeAhead = max(0, aheadRows)
        let safeBehind = max(0, behindRows)
        let startRow: Int
        let endRowExclusive: Int
        if direction == .forward {
            startRow = max(0, firstVisibleRow - safeBehind)
            endRowExclusive = min(totalRows, lastVisibleRow + 1 + safeAhead)
        } else {
            startRow = max(0, firstVisibleRow - safeAhead)
            endRowExclusive = min(totalRows, lastVisibleRow + 1 + safeBehind)
        }

        let visStart = firstVisibleRow * safeCols
        let visEnd = min(totalCount, (lastVisibleRow + 1) * safeCols)
        let winStart = startRow * safeCols
        let winEnd = min(totalCount, endRowExclusive * safeCols)
        guard winStart < winEnd else { return nil }

        var prefetch: [Int] = []
        prefetch.reserveCapacity(max(0, (winEnd - winStart) - (visEnd - visStart)))

        if direction == .forward {
            if visEnd < winEnd {
                for idx in visEnd..<winEnd where !clampedVisible.contains(idx) {
                    prefetch.append(idx)
                }
            }
            if winStart < visStart {
                for idx in stride(from: visStart - 1, through: winStart, by: -1) where !clampedVisible.contains(idx) {
                    prefetch.append(idx)
                }
            }
        } else {
            if winStart < visStart {
                for idx in stride(from: visStart - 1, through: winStart, by: -1) where !clampedVisible.contains(idx) {
                    prefetch.append(idx)
                }
            }
            if visEnd < winEnd {
                for idx in visEnd..<winEnd where !clampedVisible.contains(idx) {
                    prefetch.append(idx)
                }
            }
        }

        return JXLThumbnailRowWindow(
            direction: direction,
            anchorRow: midRow,
            visibleRange: visStart..<max(visStart, visEnd),
            windowRange: winStart..<winEnd,
            orderedPrefetchIndices: prefetch
        )
    }
}

public protocol JXLPhotoImageCaching: Sendable {
    func isAuthorizedForReadWrite() -> Bool
    func resolveAvailableIdentifiers(_ identifiers: [String]) -> [String]
    func startCaching(assetIdentifiers: [String], targetSize: CGSize)
    func stopCaching(assetIdentifiers: [String], targetSize: CGSize)
    func stopCachingAll()
    func invalidateCachedAssets(identifiers: Set<String>)
    @discardableResult
    func requestThumbnail(
        assetIdentifier: String,
        targetSize: CGSize,
        resultHandler: @escaping @Sendable (UIImage?, Bool) -> Void
    ) -> Int32
    func cancelRequest(_ requestID: Int32)
}

private struct JXLPhotoObjectBox<Value>: @unchecked Sendable {
    let value: Value
}

public final class JXLLivePhotoCachingBackend: JXLPhotoImageCaching, Sendable {
    private struct State: Sendable {
        var imageManager: JXLPhotoObjectBox<PHCachingImageManager>?
        var assetsByID: [String: JXLPhotoObjectBox<PHAsset>] = [:]
        var missingIDs: Set<String> = []
    }

    private let state = Mutex(State())

    public init() {}

    public func isAuthorizedForReadWrite() -> Bool {
        let status = PHPhotoLibrary.authorizationStatus(for: .readWrite)
        return status == .authorized || status == .limited
    }

    private static func makeRequestOptions() -> PHImageRequestOptions {
        let options = PHImageRequestOptions()
        options.deliveryMode = .opportunistic
        options.resizeMode = .fast
        options.isNetworkAccessAllowed = true
        options.isSynchronous = false
        return options
    }

    private func managerIfAuthorized() -> PHCachingImageManager? {
        guard isAuthorizedForReadWrite() else { return nil }
        let boxed = state.withLock { current -> JXLPhotoObjectBox<PHCachingImageManager> in
            if let existing = current.imageManager {
                return existing
            }
            let created = JXLPhotoObjectBox(value: PHCachingImageManager())
            current.imageManager = created
            return created
        }
        return boxed.value
    }

    private func resolveAssets(_ identifiers: [String]) -> [PHAsset] {
        guard isAuthorizedForReadWrite(), !identifiers.isEmpty else { return [] }
        var seen = Set<String>()
        var uniqueOrdered: [String] = []
        uniqueOrdered.reserveCapacity(identifiers.count)
        for id in identifiers where !id.isEmpty && seen.insert(id).inserted {
            uniqueOrdered.append(id)
        }
        guard !uniqueOrdered.isEmpty else { return [] }

        let unknown = state.withLock { current in
            uniqueOrdered.filter { current.assetsByID[$0] == nil && !current.missingIDs.contains($0) }
        }

        if !unknown.isEmpty {
            let fetched = PHAsset.fetchAssets(withLocalIdentifiers: unknown, options: nil)
            var newlyFound: [String: JXLPhotoObjectBox<PHAsset>] = [:]
            fetched.enumerateObjects { asset, _, _ in
                newlyFound[asset.localIdentifier] = JXLPhotoObjectBox(value: asset)
            }
            state.withLock { current in
                for id in unknown {
                    if let boxedAsset = newlyFound[id] {
                        current.assetsByID[id] = boxedAsset
                        current.missingIDs.remove(id)
                    } else {
                        current.missingIDs.insert(id)
                    }
                }
            }
        }

        let orderedBoxes = state.withLock { current in
            uniqueOrdered.compactMap { current.assetsByID[$0] }
        }
        return orderedBoxes.map(\.value)
    }

    public func resolveAvailableIdentifiers(_ identifiers: [String]) -> [String] {
        resolveAssets(identifiers).map(\.localIdentifier)
    }

    public func startCaching(assetIdentifiers: [String], targetSize: CGSize) {
        guard targetSize.width > 0, targetSize.height > 0,
              let manager = managerIfAuthorized() else { return }
        let assets = resolveAssets(assetIdentifiers)
        guard !assets.isEmpty else { return }
        manager.startCachingImages(
            for: assets,
            targetSize: targetSize,
            contentMode: .aspectFill,
            options: Self.makeRequestOptions()
        )
    }

    public func stopCaching(assetIdentifiers: [String], targetSize: CGSize) {
        guard targetSize.width > 0, targetSize.height > 0,
              let manager = managerIfAuthorized() else { return }
        let assets = resolveAssets(assetIdentifiers)
        guard !assets.isEmpty else { return }
        manager.stopCachingImages(
            for: assets,
            targetSize: targetSize,
            contentMode: .aspectFill,
            options: Self.makeRequestOptions()
        )
    }

    public func stopCachingAll() {
        let manager = state.withLock { $0.imageManager }?.value
        manager?.stopCachingImagesForAllAssets()
    }

    public func invalidateCachedAssets(identifiers: Set<String>) {
        state.withLock { current in
            if identifiers.isEmpty {
                current.assetsByID.removeAll()
                current.missingIDs.removeAll()
            } else {
                for id in identifiers {
                    current.assetsByID.removeValue(forKey: id)
                    current.missingIDs.remove(id)
                }
            }
        }
    }

    @discardableResult
    public func requestThumbnail(
        assetIdentifier: String,
        targetSize: CGSize,
        resultHandler: @escaping @Sendable (UIImage?, Bool) -> Void
    ) -> Int32 {
        guard targetSize.width > 0, targetSize.height > 0,
              let manager = managerIfAuthorized(),
              let asset = resolveAssets([assetIdentifier]).first else {
            resultHandler(nil, false)
            return PHInvalidImageRequestID
        }
        let reqID = manager.requestImage(
            for: asset,
            targetSize: targetSize,
            contentMode: .aspectFill,
            options: Self.makeRequestOptions()
        ) { image, info in
            let cancelled = (info?[PHImageCancelledKey] as? Bool) ?? false
            if cancelled {
                resultHandler(nil, false)
                return
            }
            let isDegraded = (info?[PHImageResultIsDegradedKey] as? Bool) ?? false
            if info?[PHImageErrorKey] != nil && image == nil {
                resultHandler(nil, false)
                return
            }
            if !isDegraded, let img = image, let cg = img.cgImage {
                let normalized = JXLThumbnails.normalizeThumbnailForContrast(cg)
                if normalized !== cg {
                    resultHandler(UIImage(cgImage: normalized, scale: img.scale, orientation: img.imageOrientation), false)
                    return
                }
            }
            resultHandler(image, isDegraded)
        }
        return reqID
    }

    public func cancelRequest(_ requestID: Int32) {
        guard requestID != PHInvalidImageRequestID else { return }
        let manager = state.withLock { $0.imageManager }?.value
        manager?.cancelImageRequest(PHImageRequestID(requestID))
    }
}

private final class JXLImageGateBox: Sendable {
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

@MainActor
public final class JXLPhotoThumbnailCache {
    public static let shared = JXLPhotoThumbnailCache()

    private struct SurfaceState {
        var targetSize: CGSize = .zero
        var cachedIDs: Set<String> = []
        var anchorRow: Int?
        var direction: JXLThumbnailScrollDirection = .forward
    }

    private let backend: JXLPhotoImageCaching
    private var surfaces: [String: SurfaceState] = [:]
    private var memoryCache: JXLImageMemoryCache<String>
    private var memoryWarningToken: JXLNotificationToken?

    public init(
        backend: JXLPhotoImageCaching = JXLLivePhotoCachingBackend(),
        maxMemoryEntries: Int = 96,
        maxMemoryBytes: Int = 16 * 1_048_576
    ) {
        self.backend = backend
        self.memoryCache = JXLImageMemoryCache(maxCount: maxMemoryEntries, maxCostBytes: maxMemoryBytes)
        let observer = NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.clearMemoryCache()
            }
        }
        self.memoryWarningToken = JXLNotificationToken(observer: observer)
    }

    public var canAccessPhotoLibrary: Bool {
        backend.isAuthorizedForReadWrite()
    }

    public func cachedAssetIdentifiers(forSurface surfaceID: String) -> Set<String> {
        surfaces[surfaceID]?.cachedIDs ?? []
    }

    public func cachedTargetSize(forSurface surfaceID: String) -> CGSize {
        surfaces[surfaceID]?.targetSize ?? .zero
    }

    private static func memoryKey(assetIdentifier: String, targetSize: CGSize) -> String {
        "\(assetIdentifier)#\(Int(ceil(targetSize.width)))x\(Int(ceil(targetSize.height)))"
    }

    public func cachedImage(assetIdentifier: String?, targetSize: CGSize) -> UIImage? {
        guard let assetIdentifier, !assetIdentifier.isEmpty,
              targetSize.width > 0, targetSize.height > 0 else {
            return nil
        }
        let key = Self.memoryKey(assetIdentifier: assetIdentifier, targetSize: targetSize)
        return memoryCache.value(forKey: key)
    }

    private func storeMemoryImage(_ image: UIImage, assetIdentifier: String, targetSize: CGSize) {
        let key = Self.memoryKey(assetIdentifier: assetIdentifier, targetSize: targetSize)
        memoryCache.insert(image, forKey: key)
    }

    public func clearMemoryCache() {
        memoryCache.removeAll()
    }

    @discardableResult
    public func updateWindow(
        surfaceID: String,
        visibleIndices: Set<Int>,
        assetIdentifiers: [String?],
        columns: Int,
        targetPixelSize: CGSize,
        aheadRows: Int = 6,
        behindRows: Int = 3
    ) -> JXLThumbnailRowWindow? {
        updateWindow(
            surfaceID: surfaceID,
            visibleIndices: visibleIndices,
            itemCount: assetIdentifiers.count,
            columns: columns,
            targetPixelSize: targetPixelSize,
            aheadRows: aheadRows,
            behindRows: behindRows,
            assetIdentifierAt: { idx in
                (idx >= 0 && idx < assetIdentifiers.count) ? assetIdentifiers[idx] : nil
            }
        )
    }

    @discardableResult
    public func updateWindow(
        surfaceID: String,
        visibleIndices: Set<Int>,
        itemCount: Int,
        columns: Int,
        targetPixelSize: CGSize,
        aheadRows: Int = 6,
        behindRows: Int = 3,
        assetIdentifierAt: (Int) -> String?
    ) -> JXLThumbnailRowWindow? {
        let normalizedSize = CGSize(
            width: max(1, ceil(targetPixelSize.width)),
            height: max(1, ceil(targetPixelSize.height))
        )
        var state = surfaces[surfaceID] ?? SurfaceState()

        guard let window = JXLThumbnailRowWindow.compute(
            visibleIndices: visibleIndices,
            totalCount: itemCount,
            columns: columns,
            previousAnchorRow: state.anchorRow,
            previousDirection: state.direction,
            aheadRows: aheadRows,
            behindRows: behindRows
        ) else {
            if visibleIndices.isEmpty {
                stopSurface(surfaceID)
            }
            return nil
        }

        state.anchorRow = window.anchorRow
        state.direction = window.direction

        guard backend.isAuthorizedForReadWrite() else {
            surfaces[surfaceID] = state
            return window
        }

        if state.targetSize != .zero && state.targetSize != normalizedSize && !state.cachedIDs.isEmpty {
            backend.stopCaching(assetIdentifiers: Array(state.cachedIDs), targetSize: state.targetSize)
            state.cachedIDs.removeAll()
        }
        state.targetSize = normalizedSize

        var orderedCandidates: [String] = []
        var seen = Set<String>()
        for idx in window.visibleRange where idx < itemCount {
            if let id = assetIdentifierAt(idx), !id.isEmpty, seen.insert(id).inserted {
                orderedCandidates.append(id)
            }
        }
        for idx in window.orderedPrefetchIndices where idx < itemCount {
            if let id = assetIdentifierAt(idx), !id.isEmpty, seen.insert(id).inserted {
                orderedCandidates.append(id)
            }
        }

        let resolvedOrdered = backend.resolveAvailableIdentifiers(orderedCandidates)
        let desiredSet = Set(resolvedOrdered)

        let added = resolvedOrdered.filter { !state.cachedIDs.contains($0) }
        let removed = Array(state.cachedIDs.subtracting(desiredSet))

        if !added.isEmpty {
            backend.startCaching(assetIdentifiers: added, targetSize: normalizedSize)
        }
        if !removed.isEmpty {
            backend.stopCaching(assetIdentifiers: removed, targetSize: normalizedSize)
        }

        state.cachedIDs = desiredSet
        surfaces[surfaceID] = state
        return window
    }

    public func stopSurface(_ surfaceID: String) {
        guard let existing = surfaces.removeValue(forKey: surfaceID) else { return }
        if !existing.cachedIDs.isEmpty && existing.targetSize != .zero && backend.isAuthorizedForReadWrite() {
            backend.stopCaching(assetIdentifiers: Array(existing.cachedIDs), targetSize: existing.targetSize)
        }
    }

    public func resetAll() {
        surfaces.removeAll()
        clearMemoryCache()
        backend.stopCachingAll()
    }

    public func invalidateAssets(identifiers: Set<String>) {
        backend.invalidateCachedAssets(identifiers: identifiers)
        if identifiers.isEmpty {
            clearMemoryCache()
        } else {
            let prefixes = identifiers.map { "\($0)#" }
            memoryCache.removeKeys { key in
                prefixes.contains(where: { key.hasPrefix($0) })
            }
        }
    }

    public func loadThumbnail(
        assetIdentifier: String,
        targetSize: CGSize,
        onIntermediate: (@MainActor @Sendable (UIImage) -> Void)? = nil
    ) async -> UIImage? {
        guard !assetIdentifier.isEmpty,
              targetSize.width > 0, targetSize.height > 0,
              backend.isAuthorizedForReadWrite() else {
            return nil
        }
        let normalizedSize = CGSize(
            width: max(1, ceil(targetSize.width)),
            height: max(1, ceil(targetSize.height))
        )
        if let hit = cachedImage(assetIdentifier: assetIdentifier, targetSize: normalizedSize) {
            return hit
        }

        let backendRef = self.backend
        let cancelSlot = JXLCancelHandleSlot<Int32> { reqID in
            backendRef.cancelRequest(reqID)
        }
        let gateBox = JXLImageGateBox()

        let loaded: UIImage? = await withTaskCancellationHandler {
            await withCheckedContinuation { (cont: CheckedContinuation<UIImage?, Never>) in
                let gate = JXLContinuationGate(cont, onAbandoned: { $0.resume(returning: nil) })
                gateBox.install(gate)

                if Task.isCancelled {
                    gateBox.finish(nil)
                    return
                }

                let reqID = backendRef.requestThumbnail(
                    assetIdentifier: assetIdentifier,
                    targetSize: normalizedSize
                ) { image, isDegraded in
                    if isDegraded {
                        if let image, let onIntermediate {
                            Task { @MainActor in
                                onIntermediate(image)
                            }
                        }
                        return
                    }
                    gateBox.finish(image)
                }
                if reqID != PHInvalidImageRequestID {
                    cancelSlot.install(reqID)
                }
            }
        } onCancel: {
            cancelSlot.cancel()
            gateBox.finish(nil)
        }

        if let loaded, !Task.isCancelled {
            storeMemoryImage(loaded, assetIdentifier: assetIdentifier, targetSize: normalizedSize)
        }
        return loaded
    }
    public func applyCoalescedPhotoChange(_ change: JXLCoalescedPhotoChange) {
        let affected = change.changedAssetIDs.union(change.deletedAssetIDs)
        if !affected.isEmpty {
            invalidateAssets(identifiers: affected)
        } else if change.hasStructuralChanges && change.insertedAssetIDs.isEmpty {
            invalidateAssets(identifiers: [])
        }
        if !change.deletedAssetIDs.isEmpty {
            for (surfaceID, var state) in surfaces {
                let removed = state.cachedIDs.intersection(change.deletedAssetIDs)
                if !removed.isEmpty {
                    state.cachedIDs.subtract(removed)
                    surfaces[surfaceID] = state
                }
            }
        }
    }

    public func isAssetAvailableInLibrary(_ assetIdentifier: String) -> Bool {
        guard !assetIdentifier.isEmpty, backend.isAuthorizedForReadWrite() else { return false }
        return !backend.resolveAvailableIdentifiers([assetIdentifier]).isEmpty
    }
}

public struct JXLThumbnailItemDescriptor: Equatable, Sendable {
    public let photoAssetIdentifier: String?
    public let sourceFilePath: String?
    public let fallbackOutputPath: String?
    public let crop: JXLCropSpec?

    public init(
        photoAssetIdentifier: String? = nil,
        sourceFilePath: String? = nil,
        fallbackOutputPath: String? = nil,
        crop: JXLCropSpec? = nil
    ) {
        self.photoAssetIdentifier = photoAssetIdentifier
        self.sourceFilePath = sourceFilePath
        self.fallbackOutputPath = fallbackOutputPath
        self.crop = crop
    }
}

@MainActor
public final class JXLThumbnailWindowPrefetcher {
    private let surfaceID: String
    private let photoCache: JXLPhotoThumbnailCache
    private let fileCache: JXLThumbnails
    private var visibleIndices: Set<Int> = []
    private var filePrefetchTasks: [Int: Task<Void, Never>] = [:]
    private var lastMetrics: JXLThumbnailCellMetrics?

    init(
        surfaceID: String,
        photoCache: JXLPhotoThumbnailCache = .shared,
        fileCache: JXLThumbnails = .shared
    ) {
        self.surfaceID = surfaceID
        self.photoCache = photoCache
        self.fileCache = fileCache
    }

    public var currentVisibleIndices: Set<Int> {
        visibleIndices
    }

    public var activeFilePrefetchIndices: Set<Int> {
        Set(filePrefetchTasks.keys)
    }

    public func cellDidAppear(
        index: Int,
        itemCount: Int,
        metrics: JXLThumbnailCellMetrics,
        aheadRows: Int = 8,
        behindRows: Int = 3,
        itemAt: (Int) -> JXLThumbnailItemDescriptor
    ) {
        guard index >= 0, index < itemCount else { return }
        if let existingTask = filePrefetchTasks.removeValue(forKey: index) {
            existingTask.cancel()
        }
        visibleIndices.insert(index)
        lastMetrics = metrics
        syncWindow(
            itemCount: itemCount,
            metrics: metrics,
            aheadRows: aheadRows,
            behindRows: behindRows,
            itemAt: itemAt
        )
    }

    public func cellDidDisappear(
        index: Int,
        itemCount: Int,
        metrics: JXLThumbnailCellMetrics,
        aheadRows: Int = 8,
        behindRows: Int = 3,
        itemAt: (Int) -> JXLThumbnailItemDescriptor
    ) {
        visibleIndices.remove(index)
        lastMetrics = metrics
        if visibleIndices.isEmpty {
            cancelAllFilePrefetches()
            photoCache.stopSurface(surfaceID)
        } else {
            syncWindow(
                itemCount: itemCount,
                metrics: metrics,
                aheadRows: aheadRows,
                behindRows: behindRows,
                itemAt: itemAt
            )
        }
    }

    public func updateMetrics(
        _ metrics: JXLThumbnailCellMetrics,
        itemCount: Int,
        aheadRows: Int = 8,
        behindRows: Int = 3,
        itemAt: (Int) -> JXLThumbnailItemDescriptor
    ) {
        guard !visibleIndices.isEmpty, metrics != lastMetrics else {
            lastMetrics = metrics
            return
        }
        lastMetrics = metrics
        cancelAllFilePrefetches()
        syncWindow(
            itemCount: itemCount,
            metrics: metrics,
            aheadRows: aheadRows,
            behindRows: behindRows,
            itemAt: itemAt
        )
    }

    public func stop() {
        visibleIndices.removeAll()
        cancelAllFilePrefetches()
        photoCache.stopSurface(surfaceID)
    }

    private func cancelAllFilePrefetches() {
        for (_, task) in filePrefetchTasks {
            task.cancel()
        }
        filePrefetchTasks.removeAll()
    }

    private func syncWindow(
        itemCount: Int,
        metrics: JXLThumbnailCellMetrics,
        aheadRows: Int,
        behindRows: Int,
        itemAt: (Int) -> JXLThumbnailItemDescriptor
    ) {
        let clamped = visibleIndices.filter { $0 >= 0 && $0 < itemCount }
        if clamped.count != visibleIndices.count {
            visibleIndices = clamped
        }
        guard !visibleIndices.isEmpty else {
            cancelAllFilePrefetches()
            photoCache.stopSurface(surfaceID)
            return
        }

        let window = photoCache.updateWindow(
            surfaceID: surfaceID,
            visibleIndices: visibleIndices,
            itemCount: itemCount,
            columns: metrics.columns,
            targetPixelSize: metrics.targetPixelSize,
            aheadRows: aheadRows,
            behindRows: behindRows,
            assetIdentifierAt: { idx in itemAt(idx).photoAssetIdentifier }
        )

        guard let window else {
            cancelAllFilePrefetches()
            return
        }

        let desiredPrefetchSet = Set(window.orderedPrefetchIndices)
        let obsoleteIndices = filePrefetchTasks.keys.filter { !desiredPrefetchSet.contains($0) }
        for obsolete in obsoleteIndices {
            filePrefetchTasks.removeValue(forKey: obsolete)?.cancel()
        }

        let maxSide = metrics.maxPixelSide
        for idx in window.orderedPrefetchIndices where idx < itemCount {
            if filePrefetchTasks[idx] != nil { continue }
            let descriptor = itemAt(idx)
            if let assetID = descriptor.photoAssetIdentifier,
               !assetID.isEmpty,
               photoCache.isAssetAvailableInLibrary(assetID) {
                continue
            }
            let srcPath = descriptor.sourceFilePath ?? ""
            let outPath = descriptor.fallbackOutputPath
            guard !srcPath.isEmpty || (outPath?.isEmpty == false) else { continue }
            if fileCache.cachedImage(
                atPath: srcPath,
                fallbackOutputPath: outPath,
                maxPixel: maxSide,
                crop: descriptor.crop
            ) != nil {
                continue
            }
            let cacheRef = self.fileCache
            let cropSpec = descriptor.crop
            filePrefetchTasks[idx] = Task { [weak self] in
                _ = await cacheRef.prefetch(
                    sourcePath: srcPath,
                    fallbackOutputPath: outPath,
                    maxPixel: maxSide,
                    crop: cropSpec
                )
                if !Task.isCancelled {
                    self?.filePrefetchTasks.removeValue(forKey: idx)
                }
            }
        }
    }
}

@MainActor
final class JXLMakerStripPrefetcher {
    private var cache: JXLImageMemoryCache<UUID>
    private var visibleIndices: Set<Int> = []
    private var anchorRow: Int?
    private var direction: JXLThumbnailScrollDirection = .forward
    private let tasksState = Mutex<[UUID: Task<Void, Never>]>([:])
    private var memoryWarningToken: JXLNotificationToken?

    init(maxEntries: Int = 96, maxBytes: Int = 12 * 1_048_576) {
        self.cache = JXLImageMemoryCache(maxCount: maxEntries, maxCostBytes: maxBytes)
        let observer = NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.clearCache()
            }
        }
        self.memoryWarningToken = JXLNotificationToken(observer: observer)
    }

    deinit {
        let active = tasksState.withLock { map -> [Task<Void, Never>] in
            let list = Array(map.values)
            map.removeAll()
            return list
        }
        for task in active {
            task.cancel()
        }
    }

    func preparedImage(for pictureID: UUID) -> UIImage? {
        cache.value(forKey: pictureID)
    }

    func clearCache() {
        cache.removeAll()
    }

    func stop() {
        visibleIndices.removeAll()
        let active = tasksState.withLock { map -> [Task<Void, Never>] in
            let list = Array(map.values)
            map.removeAll()
            return list
        }
        for task in active {
            task.cancel()
        }
    }

    func cellDidAppear(index: Int, frames: [JXLMakerFrame], displayScale: CGFloat) {
        guard index >= 0, index < frames.count else { return }
        visibleIndices.insert(index)
        syncWindow(frames: frames, displayScale: displayScale)
    }

    func cellDidDisappear(index: Int, frames: [JXLMakerFrame], displayScale: CGFloat) {
        visibleIndices.remove(index)
        if visibleIndices.isEmpty {
            let active = tasksState.withLock { map -> [Task<Void, Never>] in
                let list = Array(map.values)
                map.removeAll()
                return list
            }
            for task in active { task.cancel() }
        } else {
            syncWindow(frames: frames, displayScale: displayScale)
        }
    }

    private func store(_ image: UIImage, for pictureID: UUID) {
        cache.insert(image, forKey: pictureID)
    }

    private func syncWindow(frames: [JXLMakerFrame], displayScale: CGFloat) {
        visibleIndices = visibleIndices.filter { $0 >= 0 && $0 < frames.count }
        guard let window = JXLThumbnailRowWindow.compute(
            visibleIndices: visibleIndices,
            totalCount: frames.count,
            columns: 1,
            previousAnchorRow: anchorRow,
            previousDirection: direction,
            aheadRows: 12,
            behindRows: 4
        ) else {
            return
        }
        anchorRow = window.anchorRow
        direction = window.direction

        var desiredIDs = Set<UUID>()
        var candidates: [(UUID, UIImage)] = []
        let activeIDs = tasksState.withLock { Set($0.keys) }
        for idx in window.visibleRange where idx < frames.count {
            let pic = frames[idx].picture
            desiredIDs.insert(pic.id)
            if !cache.contains(pic.id) && !activeIDs.contains(pic.id) {
                candidates.append((pic.id, pic.thumbnail))
            }
        }
        for idx in window.orderedPrefetchIndices where idx < frames.count {
            let pic = frames[idx].picture
            desiredIDs.insert(pic.id)
            if !cache.contains(pic.id) && !activeIDs.contains(pic.id) {
                candidates.append((pic.id, pic.thumbnail))
            }
        }

        let desiredSnapshot = desiredIDs
        let toCancel = tasksState.withLock { map -> [Task<Void, Never>] in
            let dropped = map.keys.filter { !desiredSnapshot.contains($0) }
            return dropped.compactMap { map.removeValue(forKey: $0) }
        }
        for task in toCancel {
            task.cancel()
        }

        let targetH = max(1.0, ceil(74.0 * max(1.0, displayScale)))
        let targetMaxW = max(1.0, ceil(148.0 * max(1.0, displayScale)))
        for (picID, sourceThumb) in candidates {
            let task = Task { [weak self] in
                let prepared: UIImage? = await Task.detached(priority: .utility) {
                    if Task.isCancelled { return nil }
                    let srcSize = sourceThumb.size
                    guard srcSize.width > 0, srcSize.height > 0 else { return nil }
                    let ratio = srcSize.width / srcSize.height
                    let dstH = targetH
                    let dstW = min(targetMaxW, max(ceil(54.0 * dstH / 74.0), ceil(dstH * ratio)))
                    let fmt = UIGraphicsImageRendererFormat()
                    fmt.scale = 1
                    fmt.opaque = false
                    let scaled = UIGraphicsImageRenderer(size: CGSize(width: dstW, height: dstH), format: fmt).image { _ in
                        sourceThumb.draw(in: CGRect(x: 0, y: 0, width: dstW, height: dstH))
                    }
                    if Task.isCancelled { return nil }
                    return scaled.preparingForDisplay() ?? scaled
                }.value
                guard let self, !Task.isCancelled else { return }
                self.tasksState.withLock { _ = $0.removeValue(forKey: picID) }
                if let prepared {
                    self.store(prepared, for: picID)
                }
            }
            tasksState.withLock { $0[picID] = task }
        }
    }
}


public struct JXLCoalescedPhotoChange: Equatable, Sendable {
    public var insertedAssetIDs: Set<String>
    public var changedAssetIDs: Set<String>
    public var deletedAssetIDs: Set<String>
    public var hasStructuralChanges: Bool
    public var rawEventCount: Int

    public init(
        insertedAssetIDs: Set<String> = [],
        changedAssetIDs: Set<String> = [],
        deletedAssetIDs: Set<String> = [],
        hasStructuralChanges: Bool = false,
        rawEventCount: Int = 0
    ) {
        self.insertedAssetIDs = insertedAssetIDs
        self.changedAssetIDs = changedAssetIDs
        self.deletedAssetIDs = deletedAssetIDs
        self.hasStructuralChanges = hasStructuralChanges
        self.rawEventCount = rawEventCount
    }
}

@MainActor
public final class JXLPhotosChangeCoalescer: NSObject, PHPhotoLibraryChangeObserver {
    private let structuralDebounce: Duration
    private let contentThrottle: Duration
    private let authorizationProvider: @Sendable () -> PHAuthorizationStatus
    public var onCoalescedChange: (@MainActor (JXLCoalescedPhotoChange) -> Void)?

    private var pendingChange: JXLCoalescedPhotoChange?
    private let flushTaskSlot = JXLTaskSlot()
    private let registeredState = Mutex(false)
    private var trackedIdentifiers: Set<String> = []
    private let trackedFetchResult = Mutex<JXLPhotoObjectBox<PHFetchResult<PHAsset>>?>(nil)

    public init(
        structuralDebounce: Duration = .milliseconds(500),
        contentThrottle: Duration = .milliseconds(1_500),
        authorizationProvider: (@Sendable () -> PHAuthorizationStatus)? = nil,
        onCoalescedChange: (@MainActor (JXLCoalescedPhotoChange) -> Void)? = nil
    ) {
        self.structuralDebounce = structuralDebounce
        self.contentThrottle = contentThrottle
        let defaultAuthorizationProvider: @Sendable () -> PHAuthorizationStatus = {
            PHPhotoLibrary.authorizationStatus(for: .readWrite)
        }
        self.authorizationProvider = authorizationProvider ?? defaultAuthorizationProvider
        self.onCoalescedChange = onCoalescedChange
        super.init()
    }

    deinit {
        flushTaskSlot.cancel()
        if registeredState.withLock({ $0 }) {
            PHPhotoLibrary.shared().unregisterChangeObserver(self)
        }
    }

    public var isObservingPhotoLibrary: Bool {
        registeredState.withLock { $0 }
    }

    private var isAuthorized: Bool {
        let status = authorizationProvider()
        return status == .authorized || status == .limited
    }

    public func startObservingIfAuthorized(trackedAssetIdentifiers: Set<String> = []) {
        trackedIdentifiers = trackedAssetIdentifiers.filter { !$0.isEmpty }
        guard isAuthorized else { return }
        refreshTrackedFetchResultIfAuthorized()
        if !registeredState.withLock({ $0 }) {
            PHPhotoLibrary.shared().register(self)
            registeredState.withLock { $0 = true }
        }
    }

    public func updateTrackedAssetIdentifiers(_ identifiers: Set<String>) {
        let cleaned = identifiers.filter { !$0.isEmpty }
        guard cleaned != trackedIdentifiers else { return }
        trackedIdentifiers = cleaned
        if registeredState.withLock({ $0 }) && isAuthorized {
            refreshTrackedFetchResultIfAuthorized()
        }
    }

    public func stopObserving() {
        flushTaskSlot.cancel()
        pendingChange = nil
        if registeredState.withLock({ $0 }) {
            PHPhotoLibrary.shared().unregisterChangeObserver(self)
            registeredState.withLock { $0 = false }
        }
        trackedFetchResult.withLock { $0 = nil }
    }

    private func refreshTrackedFetchResultIfAuthorized() {
        guard isAuthorized else { return }
        let ids = Array(trackedIdentifiers)
        let fetched: PHFetchResult<PHAsset>
        if ids.isEmpty {
            let opts = PHFetchOptions()
            opts.predicate = NSPredicate(format: "mediaType = %d", PHAssetMediaType.image.rawValue)
            fetched = PHAsset.fetchAssets(with: opts)
        } else {
            fetched = PHAsset.fetchAssets(withLocalIdentifiers: ids, options: nil)
        }
        let boxed = JXLPhotoObjectBox(value: fetched)
        trackedFetchResult.withLock { $0 = boxed }
    }

    nonisolated public func photoLibraryDidChange(_ changeInstance: PHChange) {
        let baseFetch = trackedFetchResult.withLock { $0 }?.value

        guard let baseFetch,
              let details = changeInstance.changeDetails(for: baseFetch) else {
            return
        }

        let updatedBox = JXLPhotoObjectBox(value: details.fetchResultAfterChanges)
        trackedFetchResult.withLock { $0 = updatedBox }

        let inserted: Set<String>
        let removed: Set<String>
        let changed: Set<String>
        let isStructural: Bool

        if details.hasIncrementalChanges {
            inserted = Set(details.insertedObjects.map(\.localIdentifier))
            removed = Set(details.removedObjects.map(\.localIdentifier))
            changed = Set(details.changedObjects.map(\.localIdentifier))
            isStructural = !inserted.isEmpty || !removed.isEmpty || details.hasMoves
        } else {
            inserted = []
            removed = []
            changed = []
            isStructural = true
        }

        Task { @MainActor [weak self] in
            self?.recordChange(
                insertedAssetIDs: inserted,
                changedAssetIDs: changed,
                deletedAssetIDs: removed,
                isStructural: isStructural
            )
        }
    }

    public func recordChange(
        insertedAssetIDs: Set<String> = [],
        changedAssetIDs: Set<String> = [],
        deletedAssetIDs: Set<String> = [],
        isStructural: Bool
    ) {
        var acc = pendingChange ?? JXLCoalescedPhotoChange()
        acc.insertedAssetIDs.formUnion(insertedAssetIDs)
        acc.insertedAssetIDs.subtract(deletedAssetIDs)
        acc.changedAssetIDs.formUnion(changedAssetIDs)
        acc.changedAssetIDs.subtract(deletedAssetIDs)
        acc.deletedAssetIDs.formUnion(deletedAssetIDs)
        acc.hasStructuralChanges = acc.hasStructuralChanges || isStructural
        acc.rawEventCount += 1
        pendingChange = acc

        if isStructural {
            flushTaskSlot.cancel()
            scheduleFlush(after: structuralDebounce)
        } else if !flushTaskSlot.hasTask {
            scheduleFlush(after: contentThrottle)
        }
    }

    public func flushImmediately() {
        flushTaskSlot.cancel()
        guard let ready = pendingChange else { return }
        pendingChange = nil
        onCoalescedChange?(ready)
    }

    private func scheduleFlush(after delay: Duration) {
        flushTaskSlot.set(Task { @MainActor [weak self] in
            try? await Task.sleep(for: delay)
            guard let self, !Task.isCancelled else { return }
            self.flushTaskSlot.clearWithoutCanceling()
            guard let ready = self.pendingChange else { return }
            self.pendingChange = nil
            self.onCoalescedChange?(ready)
        })
    }
}

#if DEBUG
@MainActor
public final class JXLThumbnailScrollTelemetry {
    public static let shared = JXLThumbnailScrollTelemetry()

    private var visibleBySurface: [String: Set<String>] = [:]
    private var renderedBySurface: [String: Set<String>] = [:]
    public private(set) var maxVisibleIndexSeen: Int = -1
    public private(set) var totalAppearances: Int = 0
    public private(set) var immediateHitAppearances: Int = 0

    private init() {}

    public func reset() {
        visibleBySurface.removeAll()
        renderedBySurface.removeAll()
        maxVisibleIndexSeen = -1
        totalAppearances = 0
        immediateHitAppearances = 0
    }

    public func cellDidAppear(surface: String, itemID: String, index: Int, hasImageNow: Bool) {
        visibleBySurface[surface, default: []].insert(itemID)
        if hasImageNow {
            renderedBySurface[surface, default: []].insert(itemID)
            immediateHitAppearances += 1
        }
        totalAppearances += 1
        if index > maxVisibleIndexSeen {
            maxVisibleIndexSeen = index
        }
    }

    public func cellDidRenderImage(surface: String, itemID: String) {
        if visibleBySurface[surface]?.contains(itemID) == true {
            renderedBySurface[surface, default: []].insert(itemID)
        }
    }

    public func cellDidDisappear(surface: String, itemID: String) {
        visibleBySurface[surface]?.remove(itemID)
        renderedBySurface[surface]?.remove(itemID)
    }

    public var visibleCellCount: Int {
        visibleBySurface.values.reduce(0) { $0 + $1.count }
    }

    public var visibleBlankCellCount: Int {
        var blanks = 0
        for (surface, vis) in visibleBySurface {
            let rendered = renderedBySurface[surface] ?? []
            blanks += vis.subtracting(rendered).count
        }
        return blanks
    }
}
#endif
