// SPDX-License-Identifier: MIT
// Durable multi-file conversion queue with disk persistence, Share Extension intake, editable output names,
// `.jxl` convert-back (restoring original JPEG or lossless PNG), foreground-to-background `beginBackgroundTask`
// grace handling, `BGProcessingTaskRequest` (iOS 18+), and `BGContinuedProcessingTaskRequest` (iOS 26+).
import BackgroundTasks
import CoreLocation
import Foundation
import UIKit

public enum JXLQueueItemState: String, Codable, Equatable, Sendable {
    case pending
    case running
    case completed
    case failed
    case canceled
}

public struct JXLQueueItem: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let filename: String
    public internal(set) var sourceFilePath: String
    public let sourceBytes: Int
    public var options: JXLEncodeOptions
    public var state: JXLQueueItemState
    public var progress: Double
    public var outputFilePath: String?
    public var outputBytes: Int?
    public var outputSha256: String?
    public var errorCode: String?
    public var errorMessage: String?
    public var customStem: String?
    public var outputWidth: Int?
    public var outputHeight: Int?
    public var keptKind: JXLKeptKind?
    public var locationRemoved: Bool
    public var exactKept: Bool
    public var losslessFallback: Bool
    public var convertedBackExtension: String?
    public var meetsTarget: Bool
    public var achievedQuality: Double?
    public var sourceAssetLocalIdentifier: String?
    public var sourceCreationDate: Date?
    public var sourceLatitude: Double?
    public var sourceLongitude: Double?
    public var sourceAltitude: Double?
    public var sourceIsFavorite: Bool
    public var sourceAlbumIdentifiers: [String]
    public var savedToPhotosAssetIdentifier: String?
    public var exportedToFiles: Bool
    public var isAnimatedItem: Bool

    public var isSavedOrExported: Bool {
        (savedToPhotosAssetIdentifier?.isEmpty == false) || exportedToFiles
    }

    public init(
        id: String = UUID().uuidString.lowercased(),
        filename: String,
        sourceFilePath: String,
        sourceBytes: Int,
        options: JXLEncodeOptions = JXLEncodeOptions(),
        state: JXLQueueItemState = .pending,
        progress: Double = 0,
        outputFilePath: String? = nil,
        outputBytes: Int? = nil,
        outputSha256: String? = nil,
        errorCode: String? = nil,
        errorMessage: String? = nil,
        customStem: String? = nil,
        outputWidth: Int? = nil,
        outputHeight: Int? = nil,
        keptKind: JXLKeptKind? = nil,
        locationRemoved: Bool = false,
        exactKept: Bool = false,
        losslessFallback: Bool = false,
        convertedBackExtension: String? = nil,
        meetsTarget: Bool = true,
        achievedQuality: Double? = nil,
        sourceAssetLocalIdentifier: String? = nil,
        sourceCreationDate: Date? = nil,
        sourceLatitude: Double? = nil,
        sourceLongitude: Double? = nil,
        sourceAltitude: Double? = nil,
        sourceIsFavorite: Bool = false,
        sourceAlbumIdentifiers: [String] = [],
        savedToPhotosAssetIdentifier: String? = nil,
        exportedToFiles: Bool = false,
        isAnimatedItem: Bool = false
    ) {
        self.id = id
        self.filename = filename
        self.sourceFilePath = sourceFilePath
        self.sourceBytes = sourceBytes
        self.options = options
        self.state = state
        self.progress = progress
        self.outputFilePath = outputFilePath
        self.outputBytes = outputBytes
        self.outputSha256 = outputSha256
        self.errorCode = errorCode
        self.errorMessage = errorMessage
        self.customStem = customStem
        self.outputWidth = outputWidth
        self.outputHeight = outputHeight
        self.keptKind = keptKind
        self.locationRemoved = locationRemoved
        self.exactKept = exactKept
        self.losslessFallback = losslessFallback
        self.convertedBackExtension = convertedBackExtension
        self.meetsTarget = meetsTarget
        self.achievedQuality = achievedQuality
        self.sourceAssetLocalIdentifier = sourceAssetLocalIdentifier
        self.sourceCreationDate = sourceCreationDate
        self.sourceLatitude = sourceLatitude
        self.sourceLongitude = sourceLongitude
        self.sourceAltitude = sourceAltitude
        self.sourceIsFavorite = sourceIsFavorite
        self.sourceAlbumIdentifiers = sourceAlbumIdentifiers
        self.savedToPhotosAssetIdentifier = savedToPhotosAssetIdentifier
        self.exportedToFiles = exportedToFiles
        self.isAnimatedItem = isAnimatedItem
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case filename
        case sourceFilePath
        case sourceBytes
        case options
        case state
        case progress
        case outputFilePath
        case outputBytes
        case outputSha256
        case errorCode
        case errorMessage
        case customStem
        case outputWidth
        case outputHeight
        case keptKind
        case locationRemoved
        case exactKept
        case losslessFallback
        case convertedBackExtension
        case meetsTarget
        case achievedQuality
        case sourceAssetLocalIdentifier
        case sourceCreationDate
        case sourceLatitude
        case sourceLongitude
        case sourceAltitude
        case sourceIsFavorite
        case sourceAlbumIdentifiers
        case savedToPhotosAssetIdentifier
        case exportedToFiles
        case isAnimatedItem
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.filename = try c.decode(String.self, forKey: .filename)
        self.sourceFilePath = try c.decode(String.self, forKey: .sourceFilePath)
        self.sourceBytes = try c.decode(Int.self, forKey: .sourceBytes)
        self.options = try c.decode(JXLEncodeOptions.self, forKey: .options)
        self.state = try c.decode(JXLQueueItemState.self, forKey: .state)
        self.progress = try c.decode(Double.self, forKey: .progress)
        self.outputFilePath = try c.decodeIfPresent(String.self, forKey: .outputFilePath)
        self.outputBytes = try c.decodeIfPresent(Int.self, forKey: .outputBytes)
        self.outputSha256 = try c.decodeIfPresent(String.self, forKey: .outputSha256)
        self.errorCode = try c.decodeIfPresent(String.self, forKey: .errorCode)
        self.errorMessage = try c.decodeIfPresent(String.self, forKey: .errorMessage)
        self.customStem = try c.decodeIfPresent(String.self, forKey: .customStem)
        self.outputWidth = try c.decodeIfPresent(Int.self, forKey: .outputWidth)
        self.outputHeight = try c.decodeIfPresent(Int.self, forKey: .outputHeight)
        self.keptKind = try c.decodeIfPresent(JXLKeptKind.self, forKey: .keptKind)
        self.locationRemoved = try c.decodeIfPresent(Bool.self, forKey: .locationRemoved) ?? false
        self.exactKept = try c.decodeIfPresent(Bool.self, forKey: .exactKept) ?? false
        self.losslessFallback = try c.decodeIfPresent(Bool.self, forKey: .losslessFallback) ?? false
        self.convertedBackExtension = try c.decodeIfPresent(String.self, forKey: .convertedBackExtension)
        self.meetsTarget = try c.decodeIfPresent(Bool.self, forKey: .meetsTarget) ?? true
        self.achievedQuality = try c.decodeIfPresent(Double.self, forKey: .achievedQuality)
        self.sourceAssetLocalIdentifier = try c.decodeIfPresent(String.self, forKey: .sourceAssetLocalIdentifier)
        self.sourceCreationDate = try c.decodeIfPresent(Date.self, forKey: .sourceCreationDate)
        self.sourceLatitude = try c.decodeIfPresent(Double.self, forKey: .sourceLatitude)
        self.sourceLongitude = try c.decodeIfPresent(Double.self, forKey: .sourceLongitude)
        self.sourceAltitude = try c.decodeIfPresent(Double.self, forKey: .sourceAltitude)
        self.sourceIsFavorite = try c.decodeIfPresent(Bool.self, forKey: .sourceIsFavorite) ?? false
        self.sourceAlbumIdentifiers = try c.decodeIfPresent([String].self, forKey: .sourceAlbumIdentifiers) ?? []
        self.savedToPhotosAssetIdentifier = try c.decodeIfPresent(String.self, forKey: .savedToPhotosAssetIdentifier)
        self.exportedToFiles = try c.decodeIfPresent(Bool.self, forKey: .exportedToFiles) ?? false
        self.isAnimatedItem = try c.decodeIfPresent(Bool.self, forKey: .isAnimatedItem) ?? false
    }

    public var displayStem: String {
        if let customStem, !customStem.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return customStem
        }
        let base = (filename as NSString).deletingPathExtension
        return base.isEmpty ? filename : base
    }

    public var outputExtension: String {
        if let backExt = convertedBackExtension, !backExt.isEmpty {
            return backExt
        }
        if let outPath = outputFilePath {
            let ext = (outPath as NSString).pathExtension
            if !ext.isEmpty { return ext }
        }
        return "jxl"
    }

    public var effectiveOutputFilename: String {
        let cleanStem = JXLSharedContainer.sanitizeFilename(displayStem)
        return "\(cleanStem).\(outputExtension)"
    }

    public var resolvedAssetMetadata: JXLAssetMetadata {
        var loc: CLLocation?
        if let lat = sourceLatitude, let lon = sourceLongitude, lat.isFinite, lon.isFinite {
            let coord = CLLocationCoordinate2D(latitude: lat, longitude: lon)
            if CLLocationCoordinate2DIsValid(coord) {
                if let alt = sourceAltitude, alt.isFinite {
                    loc = CLLocation(
                        coordinate: coord,
                        altitude: alt,
                        horizontalAccuracy: 1,
                        verticalAccuracy: 1,
                        timestamp: sourceCreationDate ?? Date()
                    )
                } else {
                    loc = CLLocation(latitude: lat, longitude: lon)
                }
            }
        }
        var creation = sourceCreationDate
        if (creation == nil || loc == nil), FileManager.default.fileExists(atPath: sourceFilePath) {
            let fallback = JXLPhotosService.extractImageHeaderMetadata(at: URL(fileURLWithPath: sourceFilePath))
            if creation == nil { creation = fallback.creationDate }
            if loc == nil { loc = fallback.location }
        }
        return JXLAssetMetadata(
            localIdentifier: sourceAssetLocalIdentifier,
            originalFilename: effectiveOutputFilename,
            creationDate: creation,
            location: loc,
            isFavorite: sourceIsFavorite,
            albumLocalIdentifiers: sourceAlbumIdentifiers
        )
    }

    public var preferredPhotoAssetIdentifier: String? {
        if options.crop != nil { return nil }
        if let src = sourceAssetLocalIdentifier, !src.isEmpty { return src }
        if let saved = savedToPhotosAssetIdentifier, !saved.isEmpty { return saved }
        return nil
    }

    public var isStillConverterItem: Bool {
        guard convertedBackExtension == nil, !isAnimatedItem else { return false }
        let ext = (filename as NSString).pathExtension.lowercased()
        let nonStill: Set<String> = [
            "jxl", "gif", "svg", "mp4", "m4v", "mov", "webm", "ogv", "ogg", "mkv", "avi", "ts", "mts", "m2ts",
        ]
        return !nonStill.contains(ext)
    }

    public var canRestoreJPEG: Bool {
        guard state == .completed, convertedBackExtension == nil, outputFilePath != nil else {
            return false
        }
        if let keptKind {
            return keptKind == .jpegBytes
        }
        let ext = (filename as NSString).pathExtension.lowercased()
        return (ext == "jpg" || ext == "jpeg")
            && options.fidelity == .exact
            && options.jpegMode == .preserveExactBytes
            && options.longerSide == nil
            && options.crop == nil
    }
}

public enum JXLHoldToStopPolicy: Sendable {
    /// Batches above 20 photos (21+) require a press-and-hold to stop; 20 or fewer stop on a tap.
    public static let largeBatchThreshold: Int = 20
    /// Press-and-hold duration in seconds to stop a large running batch.
    public static let holdDuration: TimeInterval = 0.85

    public static func requiresHold(batchPhotoCount: Int) -> Bool {
        batchPhotoCount > largeBatchThreshold
    }

    public static func progress(forElapsed elapsed: TimeInterval) -> Double {
        guard holdDuration > 0 else { return 1.0 }
        return min(1.0, max(0.0, elapsed / holdDuration))
    }

    public static func isComplete(forElapsed elapsed: TimeInterval) -> Bool {
        progress(forElapsed: elapsed) >= 1.0
    }
}

@MainActor
public final class JXLConversionQueue: ObservableObject {
    public static let processingTaskIdentifier = "app.jpegxl.library-processing"

    public static let shared = JXLConversionQueue()

    @Published public private(set) var items: [JXLQueueItem] = []
    @Published public private(set) var isRunning = false
    @Published public private(set) var isPausedForDiskFull = false
    @Published public var backgroundStopNotice: String?

    private let engine: JXLEngineProtocol
    private let outputDirectory: URL
    private let inputsDirectory: URL
    private let stateFileURL: URL
    private let sharedContainer: JXLSharedContainer
    private let backgroundTask = JXLBackgroundTask(operation: "convert")
    public static let holdToStopThreshold: Int = JXLHoldToStopPolicy.largeBatchThreshold

    private var workerTask: Task<Void, Never>?
    private var workerID: UUID?
    private static var didRegisterBGTasks = false
    private var currentBatchTotal: Int = 0
    private var streamedExpectedRemaining: Int = 0
    public var onDidStop: (@MainActor () -> Void)?

    public var storageDirectoryURL: URL { stateFileURL.deletingLastPathComponent() }

    var stateWriteOverrideForTesting: ((Data, URL) throws -> Void)?
    var beforeRegisterSharedItemsHookForTesting: (() throws -> Void)?
    var hasActiveWorkerForTesting: Bool { workerTask != nil }

    public init(
        engine: JXLEngineProtocol = JXLEngine.shared,
        storageDirectory: URL? = nil,
        sharedContainer: JXLSharedContainer = .shared
    ) {
        self.engine = engine
        self.sharedContainer = sharedContainer

        let root: URL
        if let storageDirectory {
            root = storageDirectory
        } else {
            #if DEBUG
            let args = ProcessInfo.processInfo.arguments
            let isSampleLaunch = args.contains("-JXLSampleLibrary")
                || args.contains("-JXLSampleConvertSheet")
                || args.contains("-JXLSampleLargePhoto")
                || args.contains("-JXLSampleViewerAnimated")
                || args.contains("-JXLSampleViewerHDR")
            if isSampleLaunch {
                root = FileManager.default.temporaryDirectory
                    .appendingPathComponent("app.jpegxl.sample-queue-\(UUID().uuidString.lowercased())", isDirectory: true)
            } else {
                let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
                    ?? FileManager.default.temporaryDirectory
                root = appSupport.appendingPathComponent("app.jpegxl.queue", isDirectory: true)
            }
            #else
            let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
                ?? FileManager.default.temporaryDirectory
            root = appSupport.appendingPathComponent("app.jpegxl.queue", isDirectory: true)
            #endif
        }
        try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        self.outputDirectory = root.appendingPathComponent("outputs", isDirectory: true)
        self.inputsDirectory = root.appendingPathComponent("inputs", isDirectory: true)
        try? FileManager.default.createDirectory(at: outputDirectory, withIntermediateDirectories: true)
        try? FileManager.default.createDirectory(at: inputsDirectory, withIntermediateDirectories: true)
        JXLScopedFileAccess.normalizeDirectoryProtection(root)
        JXLScopedFileAccess.normalizeDirectoryProtection(outputDirectory)
        JXLScopedFileAccess.normalizeDirectoryProtection(inputsDirectory)
        self.stateFileURL = root.appendingPathComponent("queue-state.json", isDirectory: false)

        loadPersistedState()
    }

    // MARK: - BackgroundTasks Registration

    public static func registerSystemBackgroundTasks() {
        guard !didRegisterBGTasks else { return }
        didRegisterBGTasks = true

        _ = BGTaskScheduler.shared.register(forTaskWithIdentifier: processingTaskIdentifier, using: nil) { task in
            guard let processingTask = task as? BGProcessingTask else {
                task.setTaskCompleted(success: false)
                return
            }
            Task { @MainActor in
                await JXLConversionQueue.shared.handleBGProcessingTask(processingTask)
            }
        }
    }

    public func registerBackgroundTasksIfNeeded() {
        Self.registerSystemBackgroundTasks()
    }

    private func ensureBackgroundProtection() {
        guard !isPausedForDiskFull,
              items.contains(where: { $0.state == .pending || $0.state == .running }) else { return }
        if !backgroundTask.isActive {
            backgroundTask.start(
                title: "Converting to JPEG XL",
                subtitle: "\(pendingCount) remaining",
                submitContinuedTask: self === Self.shared
            ) { [weak self] in
                self?.handleBackgroundTimeExpired()
            }
        } else {
            updateBackgroundTaskProgress()
        }
    }

    private func updateBackgroundTaskProgress() {
        guard backgroundTask.isActive else { return }
        let total = max(1, items.count)
        let done = items.reduce(0.0) { acc, item in
            switch item.state {
            case .completed, .failed, .canceled: return acc + 1.0
            case .running: return acc + min(0.99, max(0.0, item.progress))
            case .pending: return acc
            }
        }
        backgroundTask.update(
            fraction: done / Double(total),
            title: "Converting to JPEG XL",
            subtitle: "\(pendingCount) remaining"
        )
    }

    public func scheduleBackgroundProcessingIfNeeded() {
        guard !isPausedForDiskFull else { return }
        guard items.contains(where: { $0.state == .pending || $0.state == .running }) else { return }
        ensureBackgroundProtection()
        scheduleOvernightProcessingRequest()
    }

    public func scheduleOvernightProcessingRequest() {
        let overnight = BGProcessingTaskRequest(identifier: Self.processingTaskIdentifier)
        overnight.requiresNetworkConnectivity = false
        overnight.requiresExternalPower = true
        try? BGTaskScheduler.shared.submit(overnight)
    }

    public func onAppDidEnterBackground() {
        guard isRunning else { return }
        scheduleBackgroundProcessingIfNeeded()
    }

    public func onAppDidBecomeActive() {
        promoteMissingSourcePathsIfBacked()
        _ = ingestSharedExtensionQueue(autoStart: true)
        if !isPausedForDiskFull && items.contains(where: { $0.state == .pending }) && workerTask == nil {
            backgroundStopNotice = nil
            start()
        }
    }

    // MARK: - Queue Operations

    public var pendingCount: Int {
        items.filter { $0.state == .pending || $0.state == .running }.count
    }

    public var activeBatchPhotoCount: Int {
        let waiting = pendingCount
        guard waiting > 0 else { return 0 }
        return max(currentBatchTotal, waiting)
    }

    public var requiresHoldToStop: Bool {
        JXLHoldToStopPolicy.requiresHold(batchPhotoCount: activeBatchPhotoCount)
    }

    public func beginStreamedBatch(expectedCount: Int) {
        guard expectedCount > 0 else { return }
        if pendingCount == 0 && streamedExpectedRemaining == 0 {
            currentBatchTotal = 0
        }
        currentBatchTotal += expectedCount
        streamedExpectedRemaining += expectedCount
    }

    public func finishStreamedBatch(unenqueuedCount: Int) {
        if unenqueuedCount > 0 {
            streamedExpectedRemaining = max(0, streamedExpectedRemaining - unenqueuedCount)
            currentBatchTotal = max(0, currentBatchTotal - unenqueuedCount)
        }
        if pendingCount == 0 && streamedExpectedRemaining == 0 {
            currentBatchTotal = 0
        }
    }

    @discardableResult
    public func enqueueFiles(
        _ importedFiles: [JXLImportedFile],
        options: JXLEncodeOptions = JXLEncodeOptions(),
        perFileLongerSide: [String: Int?] = [:],
        sourceAssetIdentifiers: [String: String] = [:],
        autoStart: Bool = true,
        fromStreamedImport: Bool = false
    ) -> [JXLQueueItem] {
        let previousWaiting = pendingCount
        var added: [JXLQueueItem] = []
        for file in importedFiles {
            var itemOptions = options
            if let overrideSide = perFileLongerSide[file.id] {
                itemOptions.longerSide = overrideSide
            } else if let overrideByPath = perFileLongerSide[file.stagedURL.path] {
                itemOptions.longerSide = overrideByPath
            }
            if JXLSignature.isJPEG(at: file.stagedURL)
                && !JXLImageAdmission.requiresColorManagedJPEGDecode(at: file.stagedURL)
                && itemOptions.jpegMode == .preserveExactBytes
                && itemOptions.fidelity == .exact
                && itemOptions.effort < 10
                && itemOptions.maxBytes == nil
                && itemOptions.longerSide == nil
                && itemOptions.crop == nil
                && !itemOptions.removeLocation
                && !itemOptions.progressive {
                var exactOpts = JXLEncodeOptions.exactJPEGArchive
                exactOpts.effort = itemOptions.effort
                exactOpts.allowWebGPU = itemOptions.allowWebGPU
                exactOpts.preserveProRAWDNG = itemOptions.preserveProRAWDNG
                exactOpts.gainMapInContainer = itemOptions.gainMapInContainer
                itemOptions = exactOpts
            }
            let explicitAssetID = sourceAssetIdentifiers[file.id] ?? sourceAssetIdentifiers[file.stagedURL.path]
            let resolvedMeta = file.sourceMetadata ?? JXLPhotosService.fallbackAssetMetadata(
                at: file.stagedURL,
                originalFilename: file.originalFilename,
                localIdentifier: explicitAssetID
            )
            let assetID = explicitAssetID ?? resolvedMeta.localIdentifier
            let hasAltitude = (resolvedMeta.location?.verticalAccuracy ?? -1) >= 0
            let isAnim = JXLMakerMediaReader.isMultiFrameAnimatedImage(at: file.stagedURL)
            let item = JXLQueueItem(
                filename: file.originalFilename,
                sourceFilePath: file.stagedURL.path,
                sourceBytes: file.byteCount,
                options: itemOptions,
                sourceAssetLocalIdentifier: assetID,
                sourceCreationDate: resolvedMeta.creationDate,
                sourceLatitude: resolvedMeta.location?.coordinate.latitude,
                sourceLongitude: resolvedMeta.location?.coordinate.longitude,
                sourceAltitude: hasAltitude ? resolvedMeta.location?.altitude : nil,
                sourceIsFavorite: resolvedMeta.isFavorite,
                sourceAlbumIdentifiers: resolvedMeta.albumLocalIdentifiers,
                isAnimatedItem: isAnim
            )
            persistDurableInputLink(from: file.stagedURL, itemID: item.id, filename: item.filename)
            items.append(item)
            added.append(item)
        }
        if !added.isEmpty {
            if fromStreamedImport {
                let consumed = min(added.count, streamedExpectedRemaining)
                streamedExpectedRemaining -= consumed
                let extra = added.count - consumed
                if extra > 0 {
                    currentBatchTotal += extra
                }
            } else if previousWaiting == 0 && streamedExpectedRemaining == 0 {
                currentBatchTotal = added.count
            } else {
                currentBatchTotal += added.count
            }
            isPausedForDiskFull = false
        }
        persistState()
        if autoStart && !added.isEmpty {
            start()
        }
        return added
    }

    /// Updates an item's crop and straighten spec and re-encodes that item immediately.
    public func updateItemCrop(id: String, crop: JXLCropSpec?) {
        guard let idx = items.firstIndex(where: { $0.id == id }), items[idx].isStillConverterItem else { return }
        guard items[idx].options.crop != crop else { return }
        var updated = items[idx].options
        updated.crop = crop
        reconvert(ids: [id], options: updated)
    }

    /// Updates an item's saved file name, per-item Longer side, and Remove location from Image details,
    /// re-encoding that single item when its encode options changed.
    public func updateItemDetails(id: String, newName: String, longerSide: Int?, removeLocation: Bool) {
        rename(id: id, to: newName)
        guard let idx = items.firstIndex(where: { $0.id == id }), items[idx].isStillConverterItem else { return }
        var updated = items[idx].options
        let optionsChanged = updated.longerSide != longerSide || updated.removeLocation != removeLocation
        guard optionsChanged else { return }
        updated.longerSide = longerSide
        updated.removeLocation = removeLocation
        reconvert(ids: [id], options: updated)
    }

    /// Updates an item's editable filename stem before or after conversion, keeping its staged output file in sync.
    public func rename(id: String, to rawName: String) {
        guard let idx = items.firstIndex(where: { $0.id == id }) else { return }
        let trimmed = rawName.trimmingCharacters(in: .whitespacesAndNewlines)
        let stripped: String
        let lowerExt = (trimmed as NSString).pathExtension.lowercased()
        if ["jxl", "jpg", "jpeg", "png", "dng"].contains(lowerExt) {
            stripped = (trimmed as NSString).deletingPathExtension.trimmingCharacters(in: .whitespacesAndNewlines)
        } else {
            stripped = trimmed
        }

        let originalStem = (items[idx].filename as NSString).deletingPathExtension
        if stripped.isEmpty || stripped == originalStem {
            items[idx].customStem = nil
        } else {
            items[idx].customStem = JXLSharedContainer.sanitizeFilename(stripped)
        }

        if let path = items[idx].outputFilePath {
            let currentURL = URL(fileURLWithPath: path)
            if let moved = try? JXLFilesService.renameOutputFile(
                at: currentURL,
                toStem: items[idx].displayStem,
                in: outputDirectory
            ) {
                items[idx].outputFilePath = moved.path
            }
        }
        persistState()
    }

    /// Re-runs existing items under newly chosen converter options while keeping their source files and custom names.
    public func reconvert(
        ids: [String]? = nil,
        options: JXLEncodeOptions,
        perItemLongerSide: [String: Int?] = [:]
    ) {
        let previousWaiting = pendingCount
        let targetSet = ids.map(Set.init)
        var shouldCancelRunning = false
        var queuedAny = false
        var totalTargeted = 0
        var newlyAddedToWaiting = 0

        promoteMissingSourcePathsIfBacked()
        for idx in items.indices {
            if let targetSet, !targetSet.contains(items[idx].id) { continue }
            guard FileManager.default.fileExists(atPath: items[idx].sourceFilePath) else { continue }
            totalTargeted += 1
            if items[idx].state != .pending && items[idx].state != .running {
                newlyAddedToWaiting += 1
            }
            if items[idx].state == .running {
                shouldCancelRunning = true
            }
            if let oldOut = items[idx].outputFilePath {
                let url = URL(fileURLWithPath: oldOut).standardizedFileURL
                if url.deletingLastPathComponent().path == outputDirectory.standardizedFileURL.path {
                    try? FileManager.default.removeItem(at: url)
                    JXLSpotlightIndexer.removeIndexedFile(at: url)
                }
            }
            var itemOptions = options
            if let overrideSide = perItemLongerSide[items[idx].id] {
                itemOptions.longerSide = overrideSide
            }
            items[idx].options = itemOptions
            items[idx].state = .pending
            items[idx].progress = 0
            items[idx].outputFilePath = nil
            items[idx].outputBytes = nil
            items[idx].outputSha256 = nil
            items[idx].outputWidth = nil
            items[idx].outputHeight = nil
            items[idx].keptKind = nil
            items[idx].locationRemoved = false
            items[idx].exactKept = false
            items[idx].losslessFallback = false
            items[idx].convertedBackExtension = nil
            items[idx].meetsTarget = true
            items[idx].achievedQuality = nil
            items[idx].savedToPhotosAssetIdentifier = nil
            items[idx].exportedToFiles = false
            items[idx].errorCode = nil
            items[idx].errorMessage = nil
            queuedAny = true
        }

        guard queuedAny else { return }
        if previousWaiting == 0 && streamedExpectedRemaining == 0 {
            currentBatchTotal = totalTargeted
        } else {
            currentBatchTotal += newlyAddedToWaiting
        }
        isPausedForDiskFull = false
        persistState()
        if shouldCancelRunning {
            workerTask?.cancel()
        } else {
            start()
        }
    }

    /// Ingests published Share Extension batches, links their files into `SharedQueue/files/`,
    /// durably writes queue state, and removes each batch folder only after persistence succeeds.
    @discardableResult
    public func ingestSharedExtensionQueue(defaultOptions: JXLEncodeOptions = JXLEncodeOptions(), autoStart: Bool = true) -> Int {
        let batches = sharedContainer.pendingBatches()
        guard !batches.isEmpty else { return 0 }
        if let hook = beforeRegisterSharedItemsHookForTesting {
            do {
                try hook()
            } catch {
                return 0
            }
        }

        let previousWaiting = pendingCount
        let snapshot = items
        var newlyAdoptedURLs: [URL] = []
        var completedBatchIDs: [String] = []
        var count = 0

        for batch in batches {
            var batchComplete = true
            for shared in batch.items {
                let targetURL = sharedContainer.adoptedURL(for: shared)
                if items.contains(where: { $0.id == shared.id || $0.sourceFilePath == targetURL.path }) {
                    continue
                }
                guard let url = try? sharedContainer.adoptFile(for: shared),
                      FileManager.default.fileExists(atPath: url.path) else {
                    batchComplete = false
                    continue
                }
                newlyAdoptedURLs.append(url)
                var opts = defaultOptions
                if JXLSignature.isJPEG(at: url) && defaultOptions.jpegMode == .preserveExactBytes {
                    opts.fidelity = .exact
                }
                let headerMeta = JXLPhotosService.fallbackAssetMetadata(at: url, originalFilename: shared.originalFilename)
                let hasAltitude = (headerMeta.location?.verticalAccuracy ?? -1) >= 0
                let queueItem = JXLQueueItem(
                    id: shared.id,
                    filename: shared.originalFilename,
                    sourceFilePath: url.path,
                    sourceBytes: shared.byteCount,
                    options: opts,
                    sourceCreationDate: headerMeta.creationDate,
                    sourceLatitude: headerMeta.location?.coordinate.latitude,
                    sourceLongitude: headerMeta.location?.coordinate.longitude,
                    sourceAltitude: hasAltitude ? headerMeta.location?.altitude : nil
                )
                items.append(queueItem)
                count += 1
            }
            if batchComplete {
                completedBatchIDs.append(batch.id)
            }
        }

        guard count > 0 || !completedBatchIDs.isEmpty else { return 0 }

        if count > 0 {
            do {
                try persistStateDurably()
            } catch {
                items = snapshot
                for url in newlyAdoptedURLs {
                    try? FileManager.default.removeItem(at: url)
                }
                return 0
            }
        }

        for batchID in completedBatchIDs {
            sharedContainer.removeBatch(id: batchID)
        }

        if count > 0 {
            if previousWaiting == 0 && streamedExpectedRemaining == 0 {
                currentBatchTotal = count
            } else {
                currentBatchTotal += count
            }
        }
        if autoStart && items.contains(where: { $0.state == .pending }) {
            start()
        }
        return count
    }

    public func start() {
        guard items.contains(where: { $0.state == .pending }) else { return }
        isPausedForDiskFull = false
        isRunning = true
        ensureBackgroundProtection()
        guard workerTask == nil else { return }
        let ownerID = UUID()
        workerID = ownerID
        workerTask = Task { @MainActor [weak self] in
            guard let self else { return }
            await self.drainQueue(ownerID: ownerID)
        }
    }

    public func cancelItem(id: String) {
        guard let index = items.firstIndex(where: { $0.id == id }) else { return }
        let previousState = items[index].state
        items[index].state = .canceled
        if previousState == .pending || previousState == .running {
            currentBatchTotal = max(0, currentBatchTotal - 1)
            if pendingCount == 0 && streamedExpectedRemaining == 0 {
                currentBatchTotal = 0
            }
        }
        let canceledSnapshot = items[index]
        persistState()
        if previousState == .running {
            workerTask?.cancel()
        } else {
            removeOwnedEphemeralStagingFiles(for: [canceledSnapshot])
        }
    }

    public func cancelAll() {
        var newlyCanceled: [JXLQueueItem] = []
        for idx in items.indices where items[idx].state == .pending || items[idx].state == .running {
            let wasPending = items[idx].state == .pending
            items[idx].state = .canceled
            if wasPending {
                newlyCanceled.append(items[idx])
            }
        }
        workerTask?.cancel()
        if workerTask == nil {
            isRunning = false
            backgroundTask.finish(success: false)
        }
        if streamedExpectedRemaining == 0 {
            currentBatchTotal = 0
        }
        if !newlyCanceled.isEmpty {
            removeOwnedEphemeralStagingFiles(for: newlyCanceled)
        }
        persistState()
    }

    private static func canonicalPath(_ url: URL) -> String {
        url.resolvingSymlinksInPath().standardizedFileURL.path
    }

    private static func durableInputFilename(id: String, filename: String) -> String {
        let clean = JXLSharedContainer.sanitizeFilename(filename.isEmpty ? "Image" : filename)
        return "\(id)-\(clean)"
    }

    private func durableInputURL(forItemID id: String, filename: String) -> URL {
        inputsDirectory.appendingPathComponent(Self.durableInputFilename(id: id, filename: filename), isDirectory: false)
    }

    private func persistDurableInputLink(from sourceURL: URL, itemID: String, filename: String) {
        guard FileManager.default.fileExists(atPath: sourceURL.path) else { return }
        try? FileManager.default.createDirectory(at: inputsDirectory, withIntermediateDirectories: true)
        let dst = durableInputURL(forItemID: itemID, filename: filename)
        guard !FileManager.default.fileExists(atPath: dst.path) else { return }
        if (try? FileManager.default.linkItem(at: sourceURL, to: dst)) == nil {
            try? FileManager.default.copyItem(at: sourceURL, to: dst)
        }
        if FileManager.default.fileExists(atPath: dst.path) {
            JXLScopedFileAccess.normalizeStagedFile(dst)
        }
    }

    private static func resolveSurvivingSourcePath(
        _ storedPath: String,
        itemID: String,
        filename: String,
        storageRoot: URL,
        sharedRoot: URL
    ) -> String {
        let rebased = JXLContainerPathRebaser.rebasePath(
            storedPath,
            storageDirectory: storageRoot,
            sharedContainerRoot: sharedRoot
        )
        if FileManager.default.fileExists(atPath: rebased) {
            return rebased
        }
        let durable = storageRoot
            .appendingPathComponent("inputs", isDirectory: true)
            .appendingPathComponent(durableInputFilename(id: itemID, filename: filename), isDirectory: false)
        if FileManager.default.fileExists(atPath: durable.path) {
            return durable.path
        }
        return rebased
    }

    public func promoteSourceToDurableInputIfNeeded(id: String) {
        guard let idx = items.firstIndex(where: { $0.id == id }) else { return }
        let durable = durableInputURL(forItemID: items[idx].id, filename: items[idx].filename)
        if !FileManager.default.fileExists(atPath: durable.path),
           FileManager.default.fileExists(atPath: items[idx].sourceFilePath) {
            persistDurableInputLink(from: URL(fileURLWithPath: items[idx].sourceFilePath), itemID: items[idx].id, filename: items[idx].filename)
        }
        if FileManager.default.fileExists(atPath: durable.path), items[idx].sourceFilePath != durable.path {
            items[idx].sourceFilePath = durable.path
            persistState()
        }
    }

    private func promoteMissingSourcePathsIfBacked() {
        let storageRoot = storageDirectoryURL
        let sharedRoot = sharedContainer.queueDirectory
        var changed = false
        for idx in items.indices {
            let resolved = Self.resolveSurvivingSourcePath(
                items[idx].sourceFilePath,
                itemID: items[idx].id,
                filename: items[idx].filename,
                storageRoot: storageRoot,
                sharedRoot: sharedRoot
            )
            if resolved != items[idx].sourceFilePath {
                items[idx].sourceFilePath = resolved
                changed = true
            }
        }
        if changed {
            persistState()
        }
    }

    private func removeOwnedEphemeralStagingFiles(for removedItems: [JXLQueueItem]) {
        guard !removedItems.isEmpty else { return }
        let activeItems = items.filter { $0.state != .canceled }
        let stillReferenced = Set(
            activeItems.map { Self.canonicalPath(URL(fileURLWithPath: $0.sourceFilePath)) }
        )
        let activeIDs = Set(activeItems.map(\.id))
        let tempRootPath = Self.canonicalPath(FileManager.default.temporaryDirectory)
        let sharedFilesPath = Self.canonicalPath(sharedContainer.filesDirectory)
        let inputsPath = Self.canonicalPath(inputsDirectory)
        let ephemeralPrefixes = ["app.jpegxl.picker-", "app.jpegxl.files-in-", "app.jpegxl.paste-", "app.jpegxl.drop-", "app.jpegxl.auto-stage-", "app.jpegxl.intent-"]

        for item in removedItems {
            if !activeIDs.contains(item.id) {
                let durable = durableInputURL(forItemID: item.id, filename: item.filename)
                let canonicalDurable = Self.canonicalPath(durable)
                if !stillReferenced.contains(canonicalDurable) {
                    try? FileManager.default.removeItem(at: durable)
                }
            }

            let srcURL = URL(fileURLWithPath: item.sourceFilePath).resolvingSymlinksInPath().standardizedFileURL
            guard !stillReferenced.contains(srcURL.path) else { continue }
            let parentURL = srcURL.deletingLastPathComponent()
            let parentName = parentURL.lastPathComponent
            let isEphemeralTemp = (parentURL.deletingLastPathComponent().path == tempRootPath || parentName.hasPrefix("app.jpegxl.auto-stage-"))
                && ephemeralPrefixes.contains(where: { parentName.hasPrefix($0) })
            let isSharedStaged = parentURL.path == sharedFilesPath
            let isDurableInput = parentURL.path == inputsPath
            guard isEphemeralTemp || isSharedStaged || isDurableInput else { continue }

            try? FileManager.default.removeItem(at: srcURL)
            if isEphemeralTemp,
               let remaining = try? FileManager.default.contentsOfDirectory(atPath: parentURL.path),
               remaining.isEmpty {
                try? FileManager.default.removeItem(at: parentURL)
            }
        }
    }

    /// Sweeps crashed or abandoned ephemeral staging folders and files in `temporaryDirectory` and `SharedQueue/files/`
    /// older than `ageSeconds`, while protecting every active or retained queue item path and `additionalProtectedPaths`.
    @discardableResult
    public func sweepAbandonedEphemeralFiles(
        additionalProtectedPaths: Set<String> = [],
        olderThan ageSeconds: TimeInterval = 3600,
        now: Date = Date()
    ) -> Int {
        var protectedFiles = Set<String>()
        for item in items {
            protectedFiles.insert(Self.canonicalPath(URL(fileURLWithPath: item.sourceFilePath)))
            if let outPath = item.outputFilePath {
                protectedFiles.insert(Self.canonicalPath(URL(fileURLWithPath: outPath)))
            }
        }
        var explicitDirs = Set<String>()
        let allExtra = additionalProtectedPaths.union(JXLActiveSessionProtector.allProtectedPaths())
        for extra in allExtra where !extra.isEmpty {
            let canonical = Self.canonicalPath(URL(fileURLWithPath: extra))
            var isDir: ObjCBool = false
            if FileManager.default.fileExists(atPath: canonical, isDirectory: &isDir), isDir.boolValue {
                explicitDirs.insert(canonical)
            } else {
                protectedFiles.insert(canonical)
            }
        }
        var protectedDirs = Set(
            protectedFiles.map { URL(fileURLWithPath: $0).deletingLastPathComponent().path }
        )
        protectedDirs.formUnion(explicitDirs)
        protectedDirs.insert(Self.canonicalPath(storageDirectoryURL))
        protectedDirs.insert(Self.canonicalPath(outputDirectory))
        protectedDirs.insert(Self.canonicalPath(inputsDirectory))

        let dirPrefixes = [
            "app.jpegxl.picker-",
            "app.jpegxl.files-in-",
            "app.jpegxl.paste-",
            "app.jpegxl.drop-",
            "app.jpegxl.auto-stage-",
            "app.jpegxl.intent-",
            "app.jpegxl.archiver-",
            "app.jpegxl.auto-save-",
            "app.jpegxl.auto-read-",
            "app.jpegxl.photos-save-",
            "app.jpegxl.pano-capture-",
            "app.jpegxl.scene-",
            "jxl-maker-pick-",
            "jxl-maker-files-",
            "jxl-maker-paste-",
        ]
        let exactDirNames: Set<String> = ["jxl-maker-out", "jxl-glitch-out"]
        let singleFilePrefixes = ["app.jpegxl.export-", "jxl-glitch-in-"]

        var removed = sharedContainer.pruneOrphanedFiles(
            referencedPaths: protectedFiles,
            olderThan: ageSeconds,
            now: now
        )

        let tempDir = FileManager.default.temporaryDirectory
        guard let topEntries = try? FileManager.default.contentsOfDirectory(
            at: tempDir,
            includingPropertiesForKeys: [.isDirectoryKey, .contentModificationDateKey, .creationDateKey],
            options: [.skipsHiddenFiles]
        ) else {
            return removed
        }

        for entry in topEntries {
            let canonicalEntry = Self.canonicalPath(entry)
            if protectedFiles.contains(canonicalEntry) || protectedDirs.contains(canonicalEntry) {
                continue
            }
            let name = entry.lastPathComponent
            let values = try? entry.resourceValues(forKeys: [.isDirectoryKey, .contentModificationDateKey, .creationDateKey])
            let isDir = values?.isDirectory == true

            if isDir {
                let matchesDir = exactDirNames.contains(name) || dirPrefixes.contains(where: { name.hasPrefix($0) })
                guard matchesDir else { continue }

                if let children = try? FileManager.default.contentsOfDirectory(
                    at: entry,
                    includingPropertiesForKeys: [.isDirectoryKey, .contentModificationDateKey, .creationDateKey],
                    options: [.skipsHiddenFiles]
                ) {
                    var keptAnyChild = false
                    for child in children {
                        let canonicalChild = Self.canonicalPath(child)
                        if protectedFiles.contains(canonicalChild) || protectedDirs.contains(canonicalChild) {
                            keptAnyChild = true
                            continue
                        }
                        let cVals = try? child.resourceValues(forKeys: [.contentModificationDateKey, .creationDateKey])
                        if let stamp = cVals?.contentModificationDate ?? cVals?.creationDate,
                           now.timeIntervalSince(stamp) < ageSeconds {
                            keptAnyChild = true
                            continue
                        }
                        if (try? FileManager.default.removeItem(at: child)) != nil {
                            removed += 1
                        }
                    }
                    if !keptAnyChild {
                        let dStamp = values?.contentModificationDate ?? values?.creationDate
                        if dStamp == nil || now.timeIntervalSince(dStamp!) >= ageSeconds {
                            if (try? FileManager.default.removeItem(at: entry)) != nil, children.isEmpty {
                                removed += 1
                            }
                        }
                    }
                }
            } else if singleFilePrefixes.contains(where: { name.hasPrefix($0) }) {
                if let stamp = values?.contentModificationDate ?? values?.creationDate,
                   now.timeIntervalSince(stamp) < ageSeconds {
                    continue
                }
                if (try? FileManager.default.removeItem(at: entry)) != nil {
                    removed += 1
                }
            }
        }
        return removed
    }

    public func clearFinished() {
        let removing = items.filter { $0.state == .completed || $0.state == .failed || $0.state == .canceled }
        for item in removing {
            if let path = item.outputFilePath {
                let url = URL(fileURLWithPath: path).standardizedFileURL
                if url.deletingLastPathComponent().path == outputDirectory.standardizedFileURL.path {
                    try? FileManager.default.removeItem(at: url)
                    JXLSpotlightIndexer.removeIndexedFile(at: url)
                }
            }
        }
        items.removeAll { $0.state == .completed || $0.state == .failed || $0.state == .canceled }
        removeOwnedEphemeralStagingFiles(for: removing)
        persistState()
    }

    /// Stop, as a person means it: nothing more is converted, and the photos that were not converted leave the library.
    /// The converted ones stay. `cancelAll()` keeps its meaning for the background handlers and the tests.
    public func stop() {
        streamedExpectedRemaining = 0
        currentBatchTotal = 0
        cancelAll()
        let canceledItems = items.filter { $0.state == .canceled }
        items.removeAll { $0.state == .canceled }
        removeOwnedEphemeralStagingFiles(for: canceledItems)
        persistState()
        onDidStop?()
    }

    @discardableResult
    public func stopFromTap() -> Bool {
        guard !requiresHoldToStop else { return false }
        stop()
        return true
    }

    public func stopFromCompletedHold() {
        stop()
    }

    /// Takes one photo out of the library. Its JPEG XL file goes too, but only when it sits directly in this queue's
    /// own outputs folder. External user files are never touched; ephemeral picker/import temp copies are cleaned up.
    public func remove(id: String) {
        guard let index = items.firstIndex(where: { $0.id == id }) else { return }
        let item = items.remove(at: index)
        if item.state == .pending || item.state == .running {
            currentBatchTotal = max(0, currentBatchTotal - 1)
            if pendingCount == 0 && streamedExpectedRemaining == 0 {
                currentBatchTotal = 0
            }
        }
        if item.state == .running {
            workerTask?.cancel()
        }
        if let path = item.outputFilePath {
            let url = URL(fileURLWithPath: path).standardizedFileURL
            if url.deletingLastPathComponent().path == outputDirectory.standardizedFileURL.path {
                try? FileManager.default.removeItem(at: url)
                JXLSpotlightIndexer.removeIndexedFile(at: url)
            }
        }
        removeOwnedEphemeralStagingFiles(for: [item])
        persistState()
    }

    #if DEBUG
    public func replaceCompletedItemsForTesting(_ seededItems: [JXLQueueItem]) {
        workerTask?.cancel()
        workerTask = nil
        workerID = nil
        isRunning = false
        items = seededItems
    }
    #endif

    public var unsavedCompletedCount: Int {
        items.filter { $0.state == .completed && $0.outputFilePath != nil && !$0.isSavedOrExported }.count
    }

    public static func unsavedClearWarningMessage(forCount count: Int) -> String {
        count == 1
            ? "1 photo hasn\u{2019}t been saved to Photos or Files."
            : "\(count) photos haven\u{2019}t been saved to Photos or Files."
    }

    public func markSavedToPhotos(id: String, assetIdentifier: String) {
        markSavedToPhotosBatch([(id: id, assetIdentifier: assetIdentifier)])
    }

    /// Commits a batch of saved PhotoKit asset identifiers in a single `@Published items` update and disk write.
    public func markSavedToPhotosBatch(_ savedPairs: [(id: String, assetIdentifier: String)]) {
        guard !savedPairs.isEmpty else { return }
        var byID: [String: String] = [:]
        byID.reserveCapacity(savedPairs.count)
        for pair in savedPairs where !pair.assetIdentifier.isEmpty {
            byID[pair.id] = pair.assetIdentifier
        }
        guard !byID.isEmpty else { return }
        var updated = items
        var didMutate = false
        for idx in updated.indices {
            if let newAssetID = byID[updated[idx].id],
               updated[idx].savedToPhotosAssetIdentifier != newAssetID {
                updated[idx].savedToPhotosAssetIdentifier = newAssetID
                didMutate = true
            }
        }
        guard didMutate else { return }
        items = updated
        persistState()
    }

    /// Reconciles deleted PhotoKit asset identifiers across all queue items in a single coalesced publish.
    @discardableResult
    public func reconcileDeletedPhotoAssets(_ deletedAssetIDs: Set<String>) -> Int {
        guard !deletedAssetIDs.isEmpty else { return 0 }
        var updated = items
        var affectedCount = 0
        for idx in updated.indices {
            var itemChanged = false
            if let savedID = updated[idx].savedToPhotosAssetIdentifier,
               deletedAssetIDs.contains(savedID) {
                updated[idx].savedToPhotosAssetIdentifier = nil
                itemChanged = true
            }
            if let srcID = updated[idx].sourceAssetLocalIdentifier,
               deletedAssetIDs.contains(srcID) {
                updated[idx].sourceAssetLocalIdentifier = nil
                itemChanged = true
            }
            if itemChanged {
                affectedCount += 1
            }
        }
        if affectedCount > 0 {
            items = updated
            persistState()
        }
        return affectedCount
    }

    /// Marks exported items in a single `@Published items` update and disk write, like `markSavedToPhotosBatch`.
    public func markExportedToFiles(ids: [String]) {
        guard !ids.isEmpty else { return }
        let idSet = Set(ids)
        var updated = items
        var changed = false
        for idx in updated.indices where idSet.contains(updated[idx].id) {
            if !updated[idx].exportedToFiles {
                updated[idx].exportedToFiles = true
                changed = true
            }
        }
        if changed {
            items = updated
            persistState()
        }
    }

    public var onQueueDidDrain: (@MainActor () async -> Void)?
    private var drainHookTask: Task<Void, Never>?
    private var drainHookID: UUID?

    /// Awaits current queue drain completion (including post-drain hooks and replacement workers).
    public func waitUntilIdle() async {
        while workerTask != nil || drainHookTask != nil {
            if let task = workerTask {
                await task.value
            } else if let hookTask = drainHookTask {
                await hookTask.value
            }
        }
    }

    // MARK: - Worker Loop

    private func drainQueue(ownerID: UUID) async {
        defer {
            if workerID == ownerID {
                workerTask = nil
                workerID = nil
                if !isPausedForDiskFull && items.contains(where: { $0.state == .pending }) {
                    start()
                } else {
                    isRunning = false
                    if streamedExpectedRemaining == 0 {
                        currentBatchTotal = 0
                    }
                    let finishedAll = !isPausedForDiskFull && !items.contains(where: { $0.state == .pending })
                    backgroundTask.finish(success: finishedAll)
                    if let hook = onQueueDidDrain {
                        let prevHookTask = drainHookTask
                        let hookID = UUID()
                        drainHookID = hookID
                        drainHookTask = Task { @MainActor [weak self] in
                            await prevHookTask?.value
                            await hook()
                            if self?.drainHookID == hookID {
                                self?.drainHookTask = nil
                                self?.drainHookID = nil
                            }
                        }
                    }
                }
                persistState()
            }
        }

        while let nextIndex = items.firstIndex(where: { $0.state == .pending }) {
            guard !Task.isCancelled else { break }
            let resolvedSource = Self.resolveSurvivingSourcePath(
                items[nextIndex].sourceFilePath,
                itemID: items[nextIndex].id,
                filename: items[nextIndex].filename,
                storageRoot: storageDirectoryURL,
                sharedRoot: sharedContainer.queueDirectory
            )
            if resolvedSource != items[nextIndex].sourceFilePath {
                items[nextIndex].sourceFilePath = resolvedSource
            }
            let item = items[nextIndex]
            let itemID = item.id
            items[nextIndex].state = .running
            items[nextIndex].progress = 0.01
            persistState()
            jxlEngineLog.notice("queue converting \(itemID, privacy: .public)")

            let sourceURL = URL(fileURLWithPath: item.sourceFilePath)
            itemRetryLoop: for attempt in 0..<2 {
            do {
                if JXLSignature.isValidJPEGXL(at: sourceURL) {
                    let jxlData = try await Task.detached(priority: .userInitiated) {
                        try Data(contentsOf: sourceURL)
                    }.value
                    let header = try await engine.inspect(jxlData)
                    let outData: Data
                    let outExt: String
                    let outW: Int
                    let outH: Int
                    if header.hasJPEGReconstruction, let restored = try? await engine.restoreJPEG(jxlData) {
                        outData = restored
                        outExt = "jpg"
                        outW = header.width
                        outH = header.height
                    } else {
                        let decoded = try await engine.decode(jxlData)
                        outData = try await Task.detached(priority: .userInitiated) {
                            try JXLZipArchive.encodePNGData(from: decoded)
                        }.value
                        outExt = "png"
                        outW = decoded.width
                        outH = decoded.height
                    }

                    try Task.checkCancellation()
                    guard let publishIdx = items.firstIndex(where: { $0.id == itemID }),
                          items[publishIdx].state == .running else {
                        throw CancellationError()
                    }

                    let preferredName = "\(items[publishIdx].displayStem).\(outExt)"
                    let savedURL = try JXLFilesService.writeConvertedBackFile(
                        data: outData,
                        preferredStem: preferredName,
                        ext: outExt,
                        in: outputDirectory
                    )
                    items[publishIdx].state = .completed
                    items[publishIdx].progress = 1.0
                    items[publishIdx].outputFilePath = savedURL.path
                    items[publishIdx].outputBytes = outData.count
                    items[publishIdx].outputSha256 = JXLDigest.sha256Hex(outData)
                    items[publishIdx].outputWidth = outW
                    items[publishIdx].outputHeight = outH
                    items[publishIdx].convertedBackExtension = outExt
                    persistState()
                    break itemRetryLoop
                }

                if JXLMakerMediaReader.isMultiFrameAnimatedImage(at: sourceURL) {
                    let side = item.options.fidelity == .exact ? nil : item.options.longerSide
                    let animSeq = try await Task.detached(priority: .userInitiated) {
                        try JXLMakerMediaReader.readFullAnimationFrames(at: sourceURL, longerSide: side)
                    }.value
                    var animOptions = item.options
                    if animSeq.isAPNG {
                        animOptions.fidelity = .exact
                    }
                    let animOut = try await engine.encodeAnimation(
                        width: animSeq.width,
                        height: animSeq.height,
                        loops: animSeq.loops,
                        frames: animSeq.frames,
                        options: animOptions
                    ) { [weak self] frac in
                        Task { @MainActor [weak self] in
                            self?.updateItemProgress(id: itemID, fraction: frac)
                        }
                    }

                    try Task.checkCancellation()
                    guard let runningIdx = items.firstIndex(where: { $0.id == itemID }),
                          items[runningIdx].state == .running else {
                        throw CancellationError()
                    }
                    let header = try? await engine.inspect(animOut.bytes)
                    try Task.checkCancellation()
                    guard let publishIdx = items.firstIndex(where: { $0.id == itemID }),
                          items[publishIdx].state == .running else {
                        throw CancellationError()
                    }
                    let stemWithOriginalExt = items[publishIdx].customStem != nil
                        ? "\(items[publishIdx].displayStem).\((item.filename as NSString).pathExtension)"
                        : item.filename
                    let savedURL = try JXLFilesService.writeOutputFile(
                        jxlData: animOut.bytes,
                        preferredStem: stemWithOriginalExt,
                        in: outputDirectory,
                        header: header
                    )
                    items[publishIdx].state = .completed
                    items[publishIdx].progress = 1.0
                    items[publishIdx].outputFilePath = savedURL.path
                    items[publishIdx].outputBytes = animOut.bytes.count
                    items[publishIdx].outputSha256 = animOut.sha256
                    items[publishIdx].outputWidth = header?.width ?? animOut.width
                    items[publishIdx].outputHeight = header?.height ?? animOut.height
                    items[publishIdx].keptKind = animOut.kept
                    items[publishIdx].meetsTarget = animOut.meetsTarget
                    items[publishIdx].isAnimatedItem = true
                    persistState()
                    break itemRetryLoop
                }

                let isDirectLosslessJPEG = JXLSignature.isJPEG(at: sourceURL)
                    && !JXLImageAdmission.requiresColorManagedJPEGDecode(at: sourceURL)
                    && item.options.fidelity == .exact
                    && item.options.jpegMode == .preserveExactBytes
                    && item.options.effort < 10
                    && item.options.maxBytes == nil
                    && item.options.longerSide == nil
                    && item.options.crop == nil
                    && !item.options.removeLocation
                    && !item.options.progressive

                let encoded: JXLEncodeOutput
                if isDirectLosslessJPEG {
                    let data = try await Task.detached(priority: .userInitiated) {
                        try Data(contentsOf: sourceURL)
                    }.value
                    do {
                        encoded = try await engine.recompressJPEG(
                            data,
                            effort: min(9, item.options.effort),
                            gainMap: item.options.gainMapInContainer
                        ) { [weak self] frac in
                            Task { @MainActor [weak self] in
                                self?.updateItemProgress(id: itemID, fraction: frac)
                            }
                        }
                    } catch is CancellationError {
                        throw CancellationError()
                    } catch let fatalErr as JXLError where ["JXL_MEMORY", "JXL_INPUT", "JXL_DIMENSIONS", "JXL_OPTIONS"].contains(fatalErr.code) {
                        throw fatalErr
                    } catch {
                        var pixelFallback = item.options
                        pixelFallback.jpegMode = .reencodePixels
                        encoded = try await engine.encodeFile(at: sourceURL, options: pixelFallback) { [weak self] frac in
                            Task { @MainActor [weak self] in
                                self?.updateItemProgress(id: itemID, fraction: frac)
                            }
                        }
                    }
                } else {
                    encoded = try await engine.encodeFile(at: sourceURL, options: item.options) { [weak self] frac in
                        Task { @MainActor [weak self] in
                            self?.updateItemProgress(id: itemID, fraction: frac)
                        }
                    }
                }

                try Task.checkCancellation()
                guard let runningIdx = items.firstIndex(where: { $0.id == itemID }),
                      items[runningIdx].state == .running else {
                    throw CancellationError()
                }

                let header: JXLHeaderInfo?
                do {
                    header = try await engine.inspect(encoded.bytes)
                } catch is CancellationError {
                    throw CancellationError()
                } catch {
                    header = nil
                }

                try Task.checkCancellation()
                guard let publishIdx = items.firstIndex(where: { $0.id == itemID }),
                      items[publishIdx].state == .running else {
                    throw CancellationError()
                }

                let stemWithOriginalExt = items[publishIdx].customStem != nil
                    ? "\(items[publishIdx].displayStem).\((item.filename as NSString).pathExtension)"
                    : item.filename
                let savedURL = try JXLFilesService.writeOutputFile(
                    jxlData: encoded.bytes,
                    preferredStem: stemWithOriginalExt,
                    in: outputDirectory,
                    header: header
                )

                items[publishIdx].state = .completed
                items[publishIdx].progress = 1.0
                items[publishIdx].outputFilePath = savedURL.path
                items[publishIdx].outputBytes = encoded.bytes.count
                items[publishIdx].outputSha256 = encoded.sha256
                items[publishIdx].outputWidth = header?.width ?? (encoded.width > 0 ? encoded.width : nil)
                items[publishIdx].outputHeight = header?.height ?? (encoded.height > 0 ? encoded.height : nil)
                items[publishIdx].keptKind = (header?.hasJPEGReconstruction == true) ? .jpegBytes : encoded.kept
                items[publishIdx].locationRemoved = encoded.locationRemoved
                items[publishIdx].exactKept = encoded.exactKept
                items[publishIdx].losslessFallback = encoded.losslessFallback
                items[publishIdx].meetsTarget = encoded.meetsTarget
                items[publishIdx].achievedQuality = encoded.achievedQuality
                items[publishIdx].isAnimatedItem = header?.isAnimated == true
                break itemRetryLoop
            } catch is CancellationError {
                if let idx = items.firstIndex(where: { $0.id == itemID }) {
                    if items[idx].state == .canceled {
                        removeOwnedEphemeralStagingFiles(for: [items[idx]])
                    } else {
                        items[idx].state = .pending
                        items[idx].progress = 0
                    }
                }
                persistState()
                if items.contains(where: { $0.state == .pending }) && !Task.isCancelled {
                    break itemRetryLoop
                }
                return
            } catch where JXLDiskSpace.isOutOfSpaceError(error) {
                if let idx = items.firstIndex(where: { $0.id == itemID }), items[idx].state != .canceled {
                    items[idx].state = .failed
                    items[idx].errorCode = JXLDiskSpace.outOfSpaceCode
                    items[idx].errorMessage = JXLDiskSpace.outOfSpaceMessage
                }
                isPausedForDiskFull = true
                persistState()
                return
            } catch let jxlErr as JXLError {
                if attempt == 0, Self.isTransientWebContentCrash(jxlErr), !Task.isCancelled,
                   let idx = items.firstIndex(where: { $0.id == itemID }), items[idx].state == .running {
                    items[idx].progress = 0.01
                    continue itemRetryLoop
                }
                if let idx = items.firstIndex(where: { $0.id == itemID }), items[idx].state != .canceled {
                    items[idx].state = .failed
                    items[idx].errorCode = jxlErr.code
                    items[idx].errorMessage = JXLUserErrorFormatter.plainMessage(for: jxlErr)
                }
                break itemRetryLoop
            } catch {
                if let idx = items.firstIndex(where: { $0.id == itemID }), items[idx].state != .canceled {
                    items[idx].state = .failed
                    items[idx].errorCode = "JXL_IO"
                    items[idx].errorMessage = JXLUserErrorFormatter.plainMessage(for: error)
                }
                break itemRetryLoop
            }
            }
            updateBackgroundTaskProgress()
            persistState()
        }
    }

    private static func isTransientWebContentCrash(_ error: JXLError) -> Bool {
        if error.code == "JXL_WORKER" {
            return true
        }
        if error.code == "JXL_BRIDGE" && error.message.localizedCaseInsensitiveContains("restarted") {
            return true
        }
        return false
    }

    private func updateItemProgress(id: String, fraction: Double) {
        guard let idx = items.firstIndex(where: { $0.id == id }), items[idx].state == .running else { return }
        items[idx].progress = max(items[idx].progress, min(1.0, fraction))
        updateBackgroundTaskProgress()
    }

    // MARK: - Background Task Handlers

    private func handleBGProcessingTask(_ task: BGProcessingTask) async {
        task.expirationHandler = { [weak self] in
            Task { @MainActor [weak self] in
                self?.handleBackgroundTimeExpired()
            }
        }
        _ = ingestSharedExtensionQueue(autoStart: false)
        await JXLAutoPhotoConverter.shared.runBackgroundPass()
        start()
        await waitUntilIdle()
        await JXLAutoPhotoConverter.shared.finalizeCompletedAutoItems()
        let finishedAll = !items.contains(where: { $0.state == .pending })
        if !finishedAll {
            scheduleBackgroundProcessingIfNeeded()
        }
        task.expirationHandler = nil
        task.setTaskCompleted(success: finishedAll)
    }

    func handleBackgroundTimeExpired() {
        var stoppedActiveWork = false
        for idx in items.indices where items[idx].state == .running {
            items[idx].state = .pending
            items[idx].progress = 0
            stoppedActiveWork = true
        }
        if stoppedActiveWork || items.contains(where: { $0.state == .pending }) {
            backgroundStopNotice = "Conversion paused in the background. Open JPEG XL to continue."
        }
        isRunning = false
        workerTask?.cancel()
        backgroundTask.finish(success: false)
        scheduleOvernightProcessingRequest()
        persistState()
    }

    // MARK: - Persistence

    private func loadPersistedState() {
        guard FileManager.default.fileExists(atPath: stateFileURL.path),
              let data = try? Data(contentsOf: stateFileURL),
              let decoded = try? JSONDecoder().decode([JXLQueueItem].self, from: data) else {
            return
        }
        let storageRoot = stateFileURL.deletingLastPathComponent()
        let sharedRoot = sharedContainer.queueDirectory
        var didMutateOnLoad = false
        // Any item left `.running` when the process previously exited returns to `.pending`,
        // and persisted sandbox paths are rebased across iOS container-UUID rotations.
        self.items = decoded.map { item in
            let rebasedSource = Self.resolveSurvivingSourcePath(
                item.sourceFilePath,
                itemID: item.id,
                filename: item.filename,
                storageRoot: storageRoot,
                sharedRoot: sharedRoot
            )
            let rebasedOutput = item.outputFilePath.map {
                JXLContainerPathRebaser.rebasePath(
                    $0,
                    storageDirectory: storageRoot,
                    sharedContainerRoot: sharedRoot
                )
            }
            if rebasedSource != item.sourceFilePath || rebasedOutput != item.outputFilePath || item.state == .running {
                didMutateOnLoad = true
            }
            var copy = JXLQueueItem(
                id: item.id,
                filename: item.filename,
                sourceFilePath: rebasedSource,
                sourceBytes: item.sourceBytes,
                options: item.options,
                state: item.state,
                progress: item.progress,
                outputFilePath: rebasedOutput,
                outputBytes: item.outputBytes,
                outputSha256: item.outputSha256,
                errorCode: item.errorCode,
                errorMessage: item.errorMessage,
                customStem: item.customStem,
                outputWidth: item.outputWidth,
                outputHeight: item.outputHeight,
                keptKind: item.keptKind,
                locationRemoved: item.locationRemoved,
                exactKept: item.exactKept,
                losslessFallback: item.losslessFallback,
                convertedBackExtension: item.convertedBackExtension,
                meetsTarget: item.meetsTarget,
                achievedQuality: item.achievedQuality,
                sourceAssetLocalIdentifier: item.sourceAssetLocalIdentifier,
                sourceCreationDate: item.sourceCreationDate,
                sourceLatitude: item.sourceLatitude,
                sourceLongitude: item.sourceLongitude,
                sourceAltitude: item.sourceAltitude,
                sourceIsFavorite: item.sourceIsFavorite,
                sourceAlbumIdentifiers: item.sourceAlbumIdentifiers,
                savedToPhotosAssetIdentifier: item.savedToPhotosAssetIdentifier,
                exportedToFiles: item.exportedToFiles,
                isAnimatedItem: item.isAnimatedItem
            )
            if copy.state == .running {
                copy.state = .pending
                copy.progress = 0
            }
            return copy
        }
        currentBatchTotal = items.filter { $0.state == .pending || $0.state == .running }.count
        if didMutateOnLoad {
            persistState()
        }
    }

    private func persistStateDurably() throws {
        let dir = stateFileURL.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let encoded = try JSONEncoder().encode(items)
        do {
            if let customWriter = stateWriteOverrideForTesting {
                try customWriter(encoded, stateFileURL)
            } else {
                try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(encoded.count), at: dir)
                try encoded.write(to: stateFileURL, options: .atomic)
            }
        } catch {
            throw JXLDiskSpace.normalizeWriteError(error)
        }
    }

    private func persistState() {
        try? persistStateDurably()
    }

    #if DEBUG
    public func insertCompletedSample(_ item: JXLQueueItem) {
        items.insert(item, at: 0)
    }
    #endif
}
