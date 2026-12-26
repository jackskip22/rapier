// SPDX-License-Identifier: MIT
import BackgroundTasks
import CoreLocation
import Foundation
import Observation
import Synchronization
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
    public var measured: String?
    public var sourceAssetLocalIdentifier: String?
    public var sourceCreationDate: Date?
    public var sourceLatitude: Double?
    public var sourceLongitude: Double?
    public var sourceAltitude: Double?
    public var sourceIsFavorite: Bool
    public var sourceAlbumIdentifiers: [String]
    public var sourcePhotoMetadata: JXLStoredPhotoMetadata?
    public var savedToPhotosAssetIdentifier: String?
    public var exportedToFiles: Bool
    public var isAnimatedItem: Bool
    public var isVideoSource: Bool = false
    public var mediaFrameCount: Int? = nil
    public var mediaTotalFrameCount: Int? = nil
    public var mediaDurationSeconds: Double? = nil
    public var mediaScaled: Bool = false
    public var mediaCut: Bool = false
    public var mediaAudioDropped: Bool = false
    public var interruptedRuns: Int = 0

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
        measured: String? = nil,
        sourceAssetLocalIdentifier: String? = nil,
        sourceCreationDate: Date? = nil,
        sourceLatitude: Double? = nil,
        sourceLongitude: Double? = nil,
        sourceAltitude: Double? = nil,
        sourceIsFavorite: Bool = false,
        sourceAlbumIdentifiers: [String] = [],
        sourcePhotoMetadata: JXLStoredPhotoMetadata? = nil,
        savedToPhotosAssetIdentifier: String? = nil,
        exportedToFiles: Bool = false,
        isAnimatedItem: Bool = false,
        isVideoSource: Bool = false,
        mediaFrameCount: Int? = nil,
        mediaTotalFrameCount: Int? = nil,
        mediaDurationSeconds: Double? = nil,
        mediaScaled: Bool = false,
        mediaCut: Bool = false,
        mediaAudioDropped: Bool = false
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
        self.measured = measured
        self.sourceAssetLocalIdentifier = sourceAssetLocalIdentifier
        self.sourceCreationDate = sourceCreationDate
        self.sourceLatitude = sourceLatitude
        self.sourceLongitude = sourceLongitude
        self.sourceAltitude = sourceAltitude
        self.sourceIsFavorite = sourceIsFavorite
        self.sourceAlbumIdentifiers = sourceAlbumIdentifiers
        self.sourcePhotoMetadata = sourcePhotoMetadata
        self.savedToPhotosAssetIdentifier = savedToPhotosAssetIdentifier
        self.exportedToFiles = exportedToFiles
        self.isAnimatedItem = isAnimatedItem
        self.isVideoSource = isVideoSource
        self.mediaFrameCount = mediaFrameCount
        self.mediaTotalFrameCount = mediaTotalFrameCount
        self.mediaDurationSeconds = mediaDurationSeconds
        self.mediaScaled = mediaScaled
        self.mediaCut = mediaCut
        self.mediaAudioDropped = mediaAudioDropped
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
        case measured
        case sourceAssetLocalIdentifier
        case sourceCreationDate
        case sourceLatitude
        case sourceLongitude
        case sourceAltitude
        case sourceIsFavorite
        case sourceAlbumIdentifiers
        case sourcePhotoMetadata
        case savedToPhotosAssetIdentifier
        case exportedToFiles
        case isAnimatedItem
        case isVideoSource
        case mediaFrameCount
        case mediaTotalFrameCount
        case mediaDurationSeconds
        case mediaScaled
        case mediaCut
        case mediaAudioDropped
        case interruptedRuns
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
        self.measured = try c.decodeIfPresent(String.self, forKey: .measured)
        self.sourceAssetLocalIdentifier = try c.decodeIfPresent(String.self, forKey: .sourceAssetLocalIdentifier)
        self.sourceCreationDate = try c.decodeIfPresent(Date.self, forKey: .sourceCreationDate)
        self.sourceLatitude = try c.decodeIfPresent(Double.self, forKey: .sourceLatitude)
        self.sourceLongitude = try c.decodeIfPresent(Double.self, forKey: .sourceLongitude)
        self.sourceAltitude = try c.decodeIfPresent(Double.self, forKey: .sourceAltitude)
        self.sourceIsFavorite = try c.decodeIfPresent(Bool.self, forKey: .sourceIsFavorite) ?? false
        self.sourceAlbumIdentifiers = try c.decodeIfPresent([String].self, forKey: .sourceAlbumIdentifiers) ?? []
        self.sourcePhotoMetadata = try c.decodeIfPresent(JXLStoredPhotoMetadata.self, forKey: .sourcePhotoMetadata)
        self.savedToPhotosAssetIdentifier = try c.decodeIfPresent(String.self, forKey: .savedToPhotosAssetIdentifier)
        self.exportedToFiles = try c.decodeIfPresent(Bool.self, forKey: .exportedToFiles) ?? false
        self.isAnimatedItem = try c.decodeIfPresent(Bool.self, forKey: .isAnimatedItem) ?? false
        self.isVideoSource = try c.decodeIfPresent(Bool.self, forKey: .isVideoSource) ?? false
        self.mediaFrameCount = try c.decodeIfPresent(Int.self, forKey: .mediaFrameCount)
        self.mediaTotalFrameCount = try c.decodeIfPresent(Int.self, forKey: .mediaTotalFrameCount)
        self.mediaDurationSeconds = try c.decodeIfPresent(Double.self, forKey: .mediaDurationSeconds)
        self.mediaScaled = try c.decodeIfPresent(Bool.self, forKey: .mediaScaled) ?? false
        self.mediaCut = try c.decodeIfPresent(Bool.self, forKey: .mediaCut) ?? false
        self.mediaAudioDropped = try c.decodeIfPresent(Bool.self, forKey: .mediaAudioDropped) ?? false
        self.interruptedRuns = try c.decodeIfPresent(Int.self, forKey: .interruptedRuns) ?? 0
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
        let storedMeta = sourcePhotoMetadata?.toAssetMetadata(fallbackFilename: effectiveOutputFilename)
        var loc: CLLocation? = storedMeta?.location
        if loc == nil, let lat = sourceLatitude, let lon = sourceLongitude, lat.isFinite, lon.isFinite {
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
        var creation = storedMeta?.creationDate ?? sourceCreationDate
        if (creation == nil || loc == nil), FileManager.default.fileExists(atPath: sourceFilePath) {
            let fallback = JXLPhotosService.extractImageHeaderMetadata(at: URL(fileURLWithPath: sourceFilePath))
            if creation == nil { creation = fallback.creationDate }
            if loc == nil { loc = fallback.location }
        }
        let favorite = (storedMeta?.isFavorite == true) || sourceIsFavorite
        let albums = !(storedMeta?.albumLocalIdentifiers.isEmpty ?? true)
            ? (storedMeta?.albumLocalIdentifiers ?? [])
            : sourceAlbumIdentifiers
        return JXLAssetMetadata(
            localIdentifier: sourceAssetLocalIdentifier ?? sourcePhotoMetadata?.localIdentifier,
            originalFilename: effectiveOutputFilename,
            creationDate: creation,
            location: loc,
            isFavorite: favorite,
            albumLocalIdentifiers: albums
        )
    }

    public var preferredPhotoAssetIdentifier: String? {
        if options.crop != nil { return nil }
        if let src = sourceAssetLocalIdentifier, !src.isEmpty { return src }
        if let picked = sourcePhotoMetadata?.localIdentifier, !picked.isEmpty { return picked }
        if let saved = savedToPhotosAssetIdentifier, !saved.isEmpty { return saved }
        return nil
    }

    public var isOpened: Bool {
        state == .completed && convertedBackExtension == nil && (filename as NSString).pathExtension.lowercased() == "jxl"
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
    public static let largeBatchThreshold: Int = 20
    public static let holdDuration: TimeInterval = 0.85
    public static let shortTapCoalesceWindow: TimeInterval = 0.2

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

    public static func shouldNotifyShortTap(now: TimeInterval, lastNotified: TimeInterval?) -> Bool {
        guard let lastNotified else { return true }
        return (now - lastNotified) >= shortTapCoalesceWindow
    }
}

private final class JXLBGProcessingTaskHandle: @unchecked Sendable {
    private let task: BGProcessingTask
    private let once = JXLOnce()

    init(_ task: BGProcessingTask) {
        self.task = task
    }

    func setExpirationHandler(_ handler: (@Sendable () -> Void)?) {
        task.expirationHandler = handler
    }

    func complete(success: Bool) {
        guard once.claim() else { return }
        task.expirationHandler = nil
        task.setTaskCompleted(success: success)
    }
}

private final class JXLOnce: Sendable {
    private let state = Mutex(false)
    func claim() -> Bool {
        state.withLock { done in
            if done { return false }
            done = true
            return true
        }
    }
}

@MainActor
@Observable
public final class JXLConversionQueue {
    nonisolated public static let processingTaskIdentifier = "app.jpegxl.library-processing"

    public static let shared = JXLConversionQueue()

    public private(set) var items: [JXLQueueItem] = [] {
        didSet {
            onStateDidChange?()
            onItemsDidChangeForTesting?()
        }
    }
    public private(set) var isRunning = false {
        didSet {
            onStateDidChange?()
        }
    }
    public private(set) var isPausedForDiskFull = false
    public private(set) var showingHoldToStopHint = false
    public var backgroundStopNotice: String? {
        didSet {
            if let notice = backgroundStopNotice {
                onBackgroundStopNotice?(notice)
            }
        }
    }

    private let engine: JXLEngineProtocol
    private let outputDirectory: URL
    private let inputsDirectory: URL
    private let stateFileURL: URL
    private let sharedContainer: JXLSharedContainer
    private let backgroundTask = JXLBackgroundTask(operation: "convert")
    nonisolated public static let holdToStopThreshold: Int = JXLHoldToStopPolicy.largeBatchThreshold

    nonisolated public static func canDirectLosslesslyRecompressJPEG(
        at url: URL,
        options: JXLEncodeOptions
    ) -> Bool {
        JXLSignature.isJPEG(at: url)
            && !JXLImageAdmission.requiresColorManagedJPEGDecode(at: url)
            && options.jpegMode == .preserveExactBytes
            && options.fidelity == .exact
            && options.effort < 10
            && options.maxBytes == nil
            && options.longerSide == nil
            && options.crop == nil
            && !options.removeLocation
    }

    @ObservationIgnored private var workerTask: Task<Void, Never>?
    @ObservationIgnored private var workerID: UUID?
    @ObservationIgnored private var holdToStopHintTask: Task<Void, Never>?
    private static var didRegisterBGTasks = false
    private var currentBatchTotal: Int = 0
    private var streamedExpectedRemaining: Int = 0
    @ObservationIgnored private var pausedByBackgroundExpiry = false
    @ObservationIgnored var isAppActiveForTesting: (() -> Bool)?
    private var isAppActive: Bool {
        isAppActiveForTesting?() ?? (UIApplication.shared.applicationState == .active)
    }
    @ObservationIgnored public var onDidStop: (@MainActor () -> Void)?
    @ObservationIgnored public var onStateDidChange: (@MainActor () -> Void)?
    @ObservationIgnored public var onBackgroundStopNotice: (@MainActor (String) -> Void)?
    @ObservationIgnored var onItemsDidChangeForTesting: (@MainActor () -> Void)?

    public var storageDirectoryURL: URL { stateFileURL.deletingLastPathComponent() }

    @ObservationIgnored var stateWriteOverrideForTesting: ((Data, URL) throws -> Void)?
    @ObservationIgnored var stateReadOverrideForTesting: ((URL) throws -> Data)?
    @ObservationIgnored private var stateLoadDeferredForProtection = false
    var isStateLoadDeferredForTesting: Bool { stateLoadDeferredForProtection }
    @ObservationIgnored var beforeRegisterSharedItemsHookForTesting: (() throws -> Void)?
    var hasActiveWorkerForTesting: Bool { workerTask != nil }

    public init(
        engine: JXLEngineProtocol = JXLEngine.shared,
        storageDirectory: URL? = nil,
        sharedContainer: JXLSharedContainer = .shared,
        stateReadOverride: ((URL) throws -> Data)? = nil
    ) {
        self.engine = engine
        self.sharedContainer = sharedContainer
        self.stateReadOverrideForTesting = stateReadOverride

        let root: URL
        if let storageDirectory {
            root = storageDirectory
        } else {
            #if DEBUG
            if JXLTestEnvironment.current.launch.isSampleQueueLaunch {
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
        var excludedRoot = root
        var rootValues = URLResourceValues()
        rootValues.isExcludedFromBackup = true
        Log.io.catching("exclude staging from backup", { try excludedRoot.setResourceValues(rootValues) })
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


    public static func registerSystemBackgroundTasks() {
        guard !didRegisterBGTasks else { return }
        didRegisterBGTasks = true

        _ = BGTaskScheduler.shared.register(forTaskWithIdentifier: processingTaskIdentifier, using: nil) { task in
            guard let processingTask = task as? BGProcessingTask else {
                task.setTaskCompleted(success: false)
                return
            }
            let handle = JXLBGProcessingTaskHandle(processingTask)
            Task { @MainActor in
                await JXLConversionQueue.shared.handleBGProcessingTask(handle)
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
                title: String(localized: "Converting to JPEG XL"),
                subtitle: String(localized: "\(pendingCount) remaining"),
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
            title: String(localized: "Converting to JPEG XL"),
            subtitle: String(localized: "\(pendingCount) remaining")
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
        Log.engine.catching("schedule overnight processing task", { try BGTaskScheduler.shared.submit(overnight) })
    }

    public func onAppDidEnterBackground() {
        guard isRunning else { return }
        scheduleBackgroundProcessingIfNeeded()
    }

    public func reloadDeferredPersistedStateIfNeeded() {
        guard stateLoadDeferredForProtection else { return }
        loadPersistedState()
    }

    public func onAppDidBecomeActive() {
        pausedByBackgroundExpiry = false
        reloadDeferredPersistedStateIfNeeded()
        promoteMissingSourcePathsIfBacked()
        _ = ingestSharedExtensionQueue(autoStart: true)
        if !isPausedForDiskFull && items.contains(where: { $0.state == .pending }) && workerTask == nil {
            backgroundStopNotice = nil
            start()
        }
    }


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

    public func keepOpened(_ data: Data, filename: String, header: JXLHeaderInfo) throws {
        let digest = JXLDigest.sha256Hex(data)
        let isHere = items.contains { item in
            item.outputSha256 == digest && item.outputFilePath.map(FileManager.default.fileExists(atPath:)) == true
        }
        guard !isHere else { return }
        try FileManager.default.createDirectory(at: outputDirectory, withIntermediateDirectories: true)
        let kept = try JXLFilesService.writeOutputFile(
            jxlData: data,
            preferredStem: (filename as NSString).deletingPathExtension,
            in: outputDirectory,
            header: header
        )
        items.append(JXLQueueItem(
            filename: filename,
            sourceFilePath: kept.path,
            sourceBytes: data.count,
            options: JXLEncodeOptions(),
            state: .completed,
            progress: 1,
            outputFilePath: kept.path,
            outputBytes: data.count,
            outputSha256: digest,
            outputWidth: header.width,
            outputHeight: header.height,
            keptKind: header.hasJPEGReconstruction ? .jpegBytes : nil,
            isAnimatedItem: header.isAnimated
        ))
        persistState()
    }

    @discardableResult
    public func enqueueFiles(
        _ importedFiles: [JXLImportedFile],
        options: JXLEncodeOptions = JXLEncodeOptions(),
        perFileLongerSide: [String: Int?] = [:],
        sourceAssetIdentifiers: [String: String] = [:],
        sourcePhotoMetadata: [String: JXLStoredPhotoMetadata] = [:],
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
            if Self.canDirectLosslesslyRecompressJPEG(at: file.stagedURL, options: itemOptions)
                && !itemOptions.progressive {
                var exactOpts = JXLEncodeOptions.exactJPEGArchive
                exactOpts.effort = itemOptions.effort
                exactOpts.allowWebGPU = itemOptions.allowWebGPU
                exactOpts.preserveProRAWDNG = itemOptions.preserveProRAWDNG
                exactOpts.gainMapInContainer = itemOptions.gainMapInContainer
                itemOptions = exactOpts
            }
            let explicitAssetID = sourceAssetIdentifiers[file.id] ?? sourceAssetIdentifiers[file.stagedURL.path]
            let explicitStored = sourcePhotoMetadata[file.id] ?? sourcePhotoMetadata[file.stagedURL.path]
            let resolvedMeta = explicitStored?.toAssetMetadata(fallbackFilename: file.originalFilename)
                ?? file.sourceMetadata
                ?? JXLPhotosService.fallbackAssetMetadata(
                    at: file.stagedURL,
                    originalFilename: file.originalFilename,
                    localIdentifier: explicitAssetID
                )
            let storedPhotoMeta = explicitStored ?? JXLStoredPhotoMetadata(resolvedMeta)
            let hasAltitude = (resolvedMeta.location?.verticalAccuracy ?? -1) >= 0
            let isVideo = JXLVideoContainerRouter.classify(fileAt: file.stagedURL) != nil
            let isAnim = isVideo || JXLMakerMediaReader.isMultiFrameAnimatedImage(at: file.stagedURL)
            let item = JXLQueueItem(
                filename: file.originalFilename,
                sourceFilePath: file.stagedURL.path,
                sourceBytes: file.byteCount,
                options: itemOptions,
                sourceAssetLocalIdentifier: explicitAssetID,
                sourceCreationDate: resolvedMeta.creationDate,
                sourceLatitude: resolvedMeta.location?.coordinate.latitude,
                sourceLongitude: resolvedMeta.location?.coordinate.longitude,
                sourceAltitude: hasAltitude ? resolvedMeta.location?.altitude : nil,
                sourceIsFavorite: resolvedMeta.isFavorite,
                sourceAlbumIdentifiers: resolvedMeta.albumLocalIdentifiers,
                sourcePhotoMetadata: storedPhotoMeta,
                isAnimatedItem: isAnim,
                isVideoSource: isVideo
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

    public func updateItemCrop(id: String, crop: JXLCropSpec?) {
        guard let idx = items.firstIndex(where: { $0.id == id }), items[idx].isStillConverterItem else { return }
        guard items[idx].options.crop != crop else { return }
        var updated = items[idx].options
        updated.crop = crop
        reconvert(ids: [id], options: updated)
    }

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
            if let moved = Log.io.catching("rename converted output", { try JXLFilesService.renameOutputFile(
                at: currentURL,
                toStem: items[idx].displayStem,
                in: outputDirectory
            ) }) {
                items[idx].outputFilePath = moved.path
            }
        }
        persistState()
    }

    public func reconvertableIDs(from ids: [String]) -> [String] {
        guard !ids.isEmpty else { return [] }
        promoteMissingSourcePathsIfBacked()
        let idSet = Set(ids)
        return items.compactMap { item in
            guard idSet.contains(item.id), !item.isOpened,
                  FileManager.default.fileExists(atPath: item.sourceFilePath) else {
                return nil
            }
            return item.id
        }
    }

    @discardableResult
    public func reconvert(
        ids: [String]? = nil,
        options: JXLEncodeOptions,
        perItemLongerSide: [String: Int?] = [:]
    ) -> Int {
        let previousWaiting = pendingCount
        let targetSet = ids.map(Set.init)
        var shouldCancelRunning = false
        var queuedAny = false
        var totalTargeted = 0
        var newlyAddedToWaiting = 0

        promoteMissingSourcePathsIfBacked()
        for idx in items.indices {
            if let targetSet, !targetSet.contains(items[idx].id) { continue }
            guard !items[idx].isOpened, FileManager.default.fileExists(atPath: items[idx].sourceFilePath) else { continue }
            totalTargeted += 1
            if items[idx].state != .pending && items[idx].state != .running {
                newlyAddedToWaiting += 1
            }
            if items[idx].state == .running {
                shouldCancelRunning = true
            }
            removeOutputFile(of: items[idx])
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
            items[idx].measured = nil
            items[idx].savedToPhotosAssetIdentifier = nil
            items[idx].exportedToFiles = false
            items[idx].mediaFrameCount = nil
            items[idx].mediaTotalFrameCount = nil
            items[idx].mediaDurationSeconds = nil
            items[idx].mediaScaled = false
            items[idx].mediaCut = false
            items[idx].mediaAudioDropped = false
            items[idx].errorCode = nil
            items[idx].errorMessage = nil
            items[idx].interruptedRuns = 0
            queuedAny = true
        }

        guard queuedAny else { return 0 }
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
        return totalTargeted
    }

    @discardableResult
    public func ingestSharedExtensionQueue(
        defaultOptions: JXLEncodeOptions? = nil,
        userDefaults: UserDefaults = .standard,
        autoStart: Bool = true
    ) -> Int {
        if stateLoadDeferredForProtection {
            reloadDeferredPersistedStateIfNeeded()
            if stateLoadDeferredForProtection {
                return 0
            }
        }
        let batches = sharedContainer.pendingBatches()
        guard !batches.isEmpty else { return 0 }
        if let hook = beforeRegisterSharedItemsHookForTesting {
            do {
                try hook()
            } catch {
                return 0
            }
        }

        let storedPreferences = defaultOptions == nil ? JXLConverterPreferences.load(from: userDefaults) : nil
        let baseOptions = defaultOptions ?? storedPreferences?.makeEncodeOptions() ?? JXLEncodeOptions()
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
                guard let url = Log.io.catching("adopt shared batch file", { try sharedContainer.adoptFile(for: shared) }),
                      FileManager.default.fileExists(atPath: url.path) else {
                    batchComplete = false
                    continue
                }
                newlyAdoptedURLs.append(url)
                let isVideo = JXLVideoContainerRouter.classify(fileAt: url) != nil
                let isAnim = isVideo || JXLMakerMediaReader.isMultiFrameAnimatedImage(at: url)
                var opts = baseOptions
                if let prefs = storedPreferences,
                   !isAnim,
                   opts.fidelity != .exact,
                   opts.longerSide == nil,
                   prefs.downsizeLargeImages,
                   JXLLargePhotoRule.inspectLargePhoto(at: url) != nil {
                    opts.longerSide = JXLLargePhotoRule.recommendedLongerSide
                }
                if Self.canDirectLosslesslyRecompressJPEG(at: url, options: opts)
                    && !opts.progressive {
                    var exactOpts = JXLEncodeOptions.exactJPEGArchive
                    exactOpts.effort = opts.effort
                    exactOpts.allowWebGPU = opts.allowWebGPU
                    exactOpts.preserveProRAWDNG = opts.preserveProRAWDNG
                    exactOpts.gainMapInContainer = opts.gainMapInContainer
                    opts = exactOpts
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
                    sourceAltitude: hasAltitude ? headerMeta.location?.altitude : nil,
                    sourcePhotoMetadata: JXLStoredPhotoMetadata(headerMeta),
                    isAnimatedItem: isAnim,
                    isVideoSource: isVideo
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

    public func clearBackgroundExpiryPause() {
        pausedByBackgroundExpiry = false
    }

    public func start() {
        if pausedByBackgroundExpiry {
            guard isAppActive else { return }
            pausedByBackgroundExpiry = false
        }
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
        clearHoldToStopHint()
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
            Log.io.catching("copy queue input", { try FileManager.default.copyItem(at: sourceURL, to: dst) })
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
        let allowedStagingRoots: Set<String> = [
            Self.canonicalPath(FileManager.default.temporaryDirectory),
            Self.canonicalPath(JXLFilesService.durableStagingRootDirectory()),
        ]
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
            let isEphemeralTemp = (allowedStagingRoots.contains(parentURL.deletingLastPathComponent().path) || parentName.hasPrefix("app.jpegxl.auto-stage-"))
                && ephemeralPrefixes.contains(where: { parentName.hasPrefix($0) })
            let isSharedStaged = parentURL.path == sharedFilesPath
            let isDurableInput = parentURL.path == inputsPath
            guard isEphemeralTemp || isSharedStaged || isDurableInput else { continue }

            try? FileManager.default.removeItem(at: srcURL)
            if isEphemeralTemp,
               let remaining = Log.io.catching("list output parent directory", { try FileManager.default.contentsOfDirectory(atPath: parentURL.path) }),
               remaining.isEmpty {
                try? FileManager.default.removeItem(at: parentURL)
            }
        }
    }

    @discardableResult
    public func sweepStaleUnreferencedStagingDirectories(
        in roots: [URL]? = nil,
        additionalProtectedPaths: Set<String> = [],
        minimumAge: TimeInterval = 600,
        now: Date = Date()
    ) -> Int {
        sweepAbandonedEphemeralFiles(
            in: roots,
            additionalProtectedPaths: additionalProtectedPaths,
            olderThan: minimumAge,
            now: now,
            includeSharedContainer: roots == nil
        )
    }

    @discardableResult
    public func sweepAbandonedEphemeralFiles(
        in customRoots: [URL]? = nil,
        additionalProtectedPaths: Set<String> = [],
        olderThan ageSeconds: TimeInterval = 3600,
        now: Date = Date(),
        includeSharedContainer: Bool = true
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

        var removed = includeSharedContainer
            ? sharedContainer.pruneOrphanedFiles(
                referencedPaths: protectedFiles,
                olderThan: ageSeconds,
                now: now
            )
            : 0

        let candidateRoots = customRoots ?? [
            FileManager.default.temporaryDirectory,
            JXLFilesService.durableStagingRootDirectory(),
        ]
        var seenRoots = Set<String>()
        var topEntries: [URL] = []
        for rootURL in candidateRoots {
            let canonicalRoot = Self.canonicalPath(rootURL)
            guard seenRoots.insert(canonicalRoot).inserted, FileManager.default.fileExists(atPath: canonicalRoot) else { continue }
            if let entries = Log.io.catching("list staging directory", { try FileManager.default.contentsOfDirectory(
                at: rootURL,
                includingPropertiesForKeys: [.isDirectoryKey, .contentModificationDateKey, .creationDateKey],
                options: [.skipsHiddenFiles]
            ) }) {
                topEntries.append(contentsOf: entries)
            }
        }

        for entry in topEntries {
            let canonicalEntry = Self.canonicalPath(entry)
            if protectedFiles.contains(canonicalEntry) || protectedDirs.contains(canonicalEntry) {
                continue
            }
            let name = entry.lastPathComponent
            let values = Log.io.catching("read temporary entry attributes", { try entry.resourceValues(forKeys: [.isDirectoryKey, .contentModificationDateKey, .creationDateKey]) })
            let isDir = values?.isDirectory == true

            if isDir {
                let matchesDir = exactDirNames.contains(name) || dirPrefixes.contains(where: { name.hasPrefix($0) })
                guard matchesDir else { continue }

                if let children = Log.io.catching("list temporary subdirectory", { try FileManager.default.contentsOfDirectory(
                    at: entry,
                    includingPropertiesForKeys: [.isDirectoryKey, .contentModificationDateKey, .creationDateKey],
                    options: [.skipsHiddenFiles]
                ) }) {
                    var keptAnyChild = false
                    for child in children {
                        let canonicalChild = Self.canonicalPath(child)
                        if protectedFiles.contains(canonicalChild) || protectedDirs.contains(canonicalChild) {
                            keptAnyChild = true
                            continue
                        }
                        let cVals = Log.io.catching("read temporary child attributes", { try child.resourceValues(forKeys: [.contentModificationDateKey, .creationDateKey]) })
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
                        if dStamp.map({ now.timeIntervalSince($0) >= ageSeconds }) ?? true {
                            let hadRemovedChild = !children.isEmpty
                            if (try? FileManager.default.removeItem(at: entry)) != nil, !hadRemovedChild {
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
        for item in removing { removeOutputFile(of: item) }
        items.removeAll { $0.state == .completed || $0.state == .failed || $0.state == .canceled }
        removeOwnedEphemeralStagingFiles(for: removing)
        persistState()
    }

    public func stop() {
        clearHoldToStopHint()
        streamedExpectedRemaining = 0
        currentBatchTotal = 0
        cancelAll()
        let canceledItems = items.filter { $0.state == .canceled }
        items.removeAll { $0.state == .canceled }
        removeOwnedEphemeralStagingFiles(for: canceledItems)
        persistState()
        onDidStop?()
    }

    public func flashHoldToStopHint(durationNanoseconds: UInt64 = 3_500_000_000) {
        guard requiresHoldToStop else { return }
        holdToStopHintTask?.cancel()
        showingHoldToStopHint = true
        holdToStopHintTask = Task { @MainActor [weak self] in
            do {
                try await Task.sleep(nanoseconds: durationNanoseconds)
            } catch {
                return
            }
            guard !Task.isCancelled else { return }
            self?.showingHoldToStopHint = false
            self?.holdToStopHintTask = nil
        }
    }

    public func clearHoldToStopHint() {
        holdToStopHintTask?.cancel()
        holdToStopHintTask = nil
        if showingHoldToStopHint {
            showingHoldToStopHint = false
        }
    }

    @discardableResult
    public func stopFromTap() -> Bool {
        if requiresHoldToStop {
            flashHoldToStopHint()
            return false
        }
        stop()
        return true
    }

    public func stopFromCompletedHold() {
        stop()
    }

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
        removeOutputFile(of: item)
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
        String(localized: "\(count) photos haven\u{2019}t been saved to Photos or Files.")
    }

    public func markCheckFailed(id: String) {
        guard let idx = items.firstIndex(where: { $0.id == id }), items[idx].state == .completed else { return }
        removeOutputFile(of: items[idx])
        items[idx].outputFilePath = nil
        items[idx].outputBytes = nil
        items[idx].savedToPhotosAssetIdentifier = nil
        items[idx].state = .failed
        items[idx].errorCode = JXLErrorCode.verification.rawValue
        persistState()
    }

    private func removeOutputFile(of item: JXLQueueItem) {
        guard let path = item.outputFilePath else { return }
        let url = URL(fileURLWithPath: path).standardizedFileURL
        guard url.deletingLastPathComponent().path == outputDirectory.standardizedFileURL.path else { return }
        try? FileManager.default.removeItem(at: url)
        JXLSpotlightIndexer.removeIndexedFile(at: url)
    }

    public func markSavedToPhotos(id: String, assetIdentifier: String) {
        markSavedToPhotosBatch([(id: id, assetIdentifier: assetIdentifier)])
    }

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
            if let metaID = updated[idx].sourcePhotoMetadata?.localIdentifier,
               deletedAssetIDs.contains(metaID) {
                updated[idx].sourcePhotoMetadata?.localIdentifier = nil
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

    @ObservationIgnored public var onQueueDidDrain: (@MainActor () async -> Void)?
    @ObservationIgnored private var drainHookTask: Task<Void, Never>?
    @ObservationIgnored private var drainHookID: UUID?

    public func waitUntilIdle() async {
        while workerTask != nil || drainHookTask != nil {
            if let task = workerTask {
                await task.value
            } else if let hookTask = drainHookTask {
                await hookTask.value
            }
        }
    }


    private func drainQueue(ownerID: UUID) async {
        defer {
            if workerID == ownerID {
                workerTask = nil
                workerID = nil
                if !isPausedForDiskFull && !pausedByBackgroundExpiry && items.contains(where: { $0.state == .pending }) {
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
                    var backLocRemoved = false
                    var restoredJPEG: (bytes: Data, locationRemoved: Bool)?
                    if header.hasJPEGReconstruction {
                        do {
                            restoredJPEG = try await engine.restoreJPEG(jxlData, removeLocation: item.options.removeLocation)
                        } catch is CancellationError {
                            throw CancellationError()
                        } catch let error as JXLError where error.isNonFallbackEncodeFailure {
                            throw error
                        } catch {
                            Log.engine.dropped("restore lossless jpeg", error)
                        }
                    }
                    if let restored = restoredJPEG {
                        outData = restored.bytes
                        outExt = "jpg"
                        outW = header.width
                        outH = header.height
                        backLocRemoved = restored.locationRemoved
                    } else {
                        let decoded = try await engine.decode(jxlData, removeLocation: item.options.removeLocation)
                        outData = try await Task.detached(priority: .userInitiated) {
                            try JXLZipArchive.encodePNGData(from: decoded)
                        }.value
                        outExt = "png"
                        outW = decoded.width
                        outH = decoded.height
                        backLocRemoved = decoded.locationRemoved
                    }

                    let (publishIdx, savedURL, digest) = try await writeOutput(of: itemID) { name, directory in
                        let url = try JXLFilesService.writeConvertedBackFile(
                            data: outData,
                            preferredStem: name,
                            ext: outExt,
                            in: directory
                        )
                        return (url, JXLDigest.sha256Hex(outData))
                    }
                    items[publishIdx].state = .completed
                    items[publishIdx].progress = 1.0
                    items[publishIdx].interruptedRuns = 0
                    items[publishIdx].outputFilePath = savedURL.path
                    items[publishIdx].outputBytes = outData.count
                    items[publishIdx].outputSha256 = digest
                    items[publishIdx].outputWidth = outW
                    items[publishIdx].outputHeight = outH
                    items[publishIdx].convertedBackExtension = outExt
                    items[publishIdx].locationRemoved = backLocRemoved
                    persistState()
                    break itemRetryLoop
                }

                if let videoRoute = JXLVideoContainerRouter.classify(fileAt: sourceURL) {
                    let side = item.options.fidelity == .exact ? nil : item.options.longerSide
                    let videoSeq = try await JXLMakerMediaReader.readVideoForQueue(
                        at: sourceURL,
                        fileSize: item.sourceBytes,
                        route: videoRoute,
                        longerSide: side,
                        engine: engine
                    ) { [weak self] frac in
                        Task { @MainActor [weak self] in
                            self?.updateItemProgress(id: itemID, fraction: frac * 0.45)
                        }
                    }
                    let fitted = try await encodeAnimationFittingBudget(
                        width: videoSeq.width,
                        height: videoSeq.height,
                        loops: 0,
                        frames: videoSeq.frames,
                        options: item.options,
                        itemID: itemID,
                        progressBase: 0.45
                    )
                    let animOut = fitted.output
                    try Task.checkCancellation()
                    guard let runningIdx = items.firstIndex(where: { $0.id == itemID }),
                          items[runningIdx].state == .running else {
                        throw CancellationError()
                    }
                    let header = await Log.engine.catchingAsync("inspect encoded animation", { try await engine.inspect(animOut.bytes) })
                    let (publishIdx, savedURL, _) = try await writeOutput(of: itemID) { name, directory in
                        (try JXLFilesService.writeOutputFile(jxlData: animOut.bytes, preferredStem: name, in: directory, header: header), "")
                    }
                    items[publishIdx].state = .completed
                    items[publishIdx].progress = 1.0
                    items[publishIdx].interruptedRuns = 0
                    items[publishIdx].outputFilePath = savedURL.path
                    items[publishIdx].outputBytes = animOut.bytes.count
                    items[publishIdx].outputSha256 = animOut.sha256
                    items[publishIdx].outputWidth = header?.width ?? animOut.width
                    items[publishIdx].outputHeight = header?.height ?? animOut.height
                    items[publishIdx].keptKind = animOut.kept
                    items[publishIdx].meetsTarget = animOut.meetsTarget
                    items[publishIdx].achievedQuality = fitted.achievedQuality
                    items[publishIdx].isAnimatedItem = true
                    items[publishIdx].isVideoSource = true
                    items[publishIdx].mediaFrameCount = videoSeq.frames.count
                    items[publishIdx].mediaTotalFrameCount = videoSeq.frames.count
                    items[publishIdx].mediaDurationSeconds = videoSeq.durationSeconds
                    items[publishIdx].mediaScaled = videoSeq.scaled
                    items[publishIdx].mediaCut = videoSeq.cut
                    items[publishIdx].mediaAudioDropped = videoSeq.hasAudio
                    persistState()
                    break itemRetryLoop
                }

                try await engine.refuseBroken(at: sourceURL)

                if JXLMakerMediaReader.isMultiFrameAnimatedImage(at: sourceURL) {
                    let side = item.options.fidelity == .exact ? nil : item.options.longerSide
                    let animSeq = try await Task.detached(priority: .userInitiated) {
                        try JXLMakerMediaReader.readFullAnimationFrames(
                            at: sourceURL,
                            longerSide: side,
                            allowBudgetTrim: true
                        )
                    }.value
                    var animOptions = item.options
                    if animSeq.isAPNG && (animOptions.maxBytes ?? 0) <= 0 {
                        animOptions.fidelity = .exact
                    }
                    let fitted = try await encodeAnimationFittingBudget(
                        width: animSeq.width,
                        height: animSeq.height,
                        loops: animSeq.loops,
                        frames: animSeq.frames,
                        colorSpace: animSeq.colorSpace,
                        iccProfile: animSeq.iccProfile,
                        exifBytes: animSeq.exifBytes,
                        xmpBytes: animSeq.xmpBytes,
                        options: animOptions,
                        itemID: itemID,
                        progressBase: 0.0
                    )
                    let animOut = fitted.output

                    try Task.checkCancellation()
                    guard let runningIdx = items.firstIndex(where: { $0.id == itemID }),
                          items[runningIdx].state == .running else {
                        throw CancellationError()
                    }
                    let header = await Log.engine.catchingAsync("inspect encoded animation", { try await engine.inspect(animOut.bytes) })
                    let (publishIdx, savedURL, _) = try await writeOutput(of: itemID) { name, directory in
                        (try JXLFilesService.writeOutputFile(jxlData: animOut.bytes, preferredStem: name, in: directory, header: header), "")
                    }
                    items[publishIdx].state = .completed
                    items[publishIdx].progress = 1.0
                    items[publishIdx].interruptedRuns = 0
                    items[publishIdx].outputFilePath = savedURL.path
                    items[publishIdx].outputBytes = animOut.bytes.count
                    items[publishIdx].outputSha256 = animOut.sha256
                    items[publishIdx].outputWidth = header?.width ?? animOut.width
                    items[publishIdx].outputHeight = header?.height ?? animOut.height
                    items[publishIdx].keptKind = animOut.kept
                    items[publishIdx].meetsTarget = animOut.meetsTarget
                    items[publishIdx].achievedQuality = fitted.achievedQuality
                    items[publishIdx].isAnimatedItem = true
                    items[publishIdx].isVideoSource = false
                    items[publishIdx].mediaFrameCount = animSeq.frames.count
                    items[publishIdx].mediaTotalFrameCount = animSeq.totalSourceFrames
                    items[publishIdx].mediaDurationSeconds = animSeq.durationSeconds
                    items[publishIdx].mediaScaled = animSeq.scaled
                    items[publishIdx].mediaCut = animSeq.cut
                    items[publishIdx].mediaAudioDropped = false
                    items[publishIdx].locationRemoved = animOut.locationRemoved
                    persistState()
                    break itemRetryLoop
                }

                let isDirectLosslessJPEG = Self.canDirectLosslesslyRecompressJPEG(at: sourceURL, options: item.options)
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
                    } catch let fatalErr as JXLError where fatalErr.isNonFallbackEncodeFailure {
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

                let (publishIdx, savedURL, _) = try await writeOutput(of: itemID) { name, directory in
                    (try JXLFilesService.writeOutputFile(jxlData: encoded.bytes, preferredStem: name, in: directory, header: header), "")
                }
                items[publishIdx].state = .completed
                items[publishIdx].progress = 1.0
                items[publishIdx].interruptedRuns = 0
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
                items[publishIdx].measured = encoded.measured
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
                if attempt == 0, jxlErr.isTransientWorkerFailure, !Task.isCancelled,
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
                    items[idx].errorCode = JXLErrorCode.io.rawValue
                    items[idx].errorMessage = JXLUserErrorFormatter.plainMessage(for: error)
                }
                break itemRetryLoop
            }
            }
            updateBackgroundTaskProgress()
            persistState()
        }
    }

    private func writeOutput(
        of itemID: String,
        _ write: @escaping @Sendable (_ name: String, _ directory: URL) throws -> (URL, String)
    ) async throws -> (index: Int, url: URL, digest: String) {
        func running() throws -> Int {
            try Task.checkCancellation()
            guard let index = items.firstIndex(where: { $0.id == itemID }), items[index].state == .running else {
                throw CancellationError()
            }
            return index
        }
        let before = items[try running()]
        let name = before.customStem != nil
            ? "\(before.displayStem).\((before.filename as NSString).pathExtension)"
            : before.filename
        let directory = outputDirectory
        var (url, digest) = try await Task.detached(priority: .userInitiated) { try write(name, directory) }.value
        do {
            let index = try running()
            if items[index].customStem != before.customStem {
                url = try JXLFilesService.renameOutputFile(at: url, toStem: items[index].displayStem, in: directory)
            }
            return (index, url, digest)
        } catch {
            try? FileManager.default.removeItem(at: url)
            JXLSpotlightIndexer.removeIndexedFile(at: url)
            throw error
        }
    }

    private func updateItemProgress(id: String, fraction: Double) {
        guard let idx = items.firstIndex(where: { $0.id == id }), items[idx].state == .running else { return }
        let next = max(items[idx].progress, min(1.0, fraction))
        guard next >= 1.0 || next - items[idx].progress >= 0.01 else { return }
        items[idx].progress = next
        updateBackgroundTaskProgress()
    }


    private func handleBGProcessingTask(_ handle: JXLBGProcessingTaskHandle) async {
        pausedByBackgroundExpiry = false
        handle.setExpirationHandler { [weak self] in
            Task { @MainActor [weak self] in
                self?.handleBackgroundTimeExpired()
                handle.complete(success: false)
            }
        }
        _ = ingestSharedExtensionQueue(autoStart: false)
        if !pausedByBackgroundExpiry { await JXLAutoPhotoConverter.shared.runBackgroundPass() }
        if !pausedByBackgroundExpiry {
            start()
            await waitUntilIdle()
        }
        if !pausedByBackgroundExpiry { await JXLAutoPhotoConverter.shared.finalizeCompletedAutoItems() }
        let finishedAll = !pausedByBackgroundExpiry && !items.contains(where: { $0.state == .pending })
        if !finishedAll { scheduleOvernightProcessingRequest() }
        handle.complete(success: finishedAll)
    }

    func handleBackgroundTimeExpired() {
        if !isAppActive { pausedByBackgroundExpiry = true }
        var stoppedActiveWork = false
        for idx in items.indices where items[idx].state == .running {
            items[idx].state = .pending
            items[idx].progress = 0
            stoppedActiveWork = true
        }
        if stoppedActiveWork || items.contains(where: { $0.state == .pending }) {
            backgroundStopNotice = String(localized: "Conversion paused in the background. Open JPEG XL to continue.")
        }
        isRunning = false
        workerTask?.cancel()
        backgroundTask.finish(success: false)
        scheduleOvernightProcessingRequest()
        persistState()
    }


    private func loadPersistedState() {
        guard FileManager.default.fileExists(atPath: stateFileURL.path) else {
            stateLoadDeferredForProtection = false
            return
        }
        let data: Data
        do {
            if let reader = stateReadOverrideForTesting {
                data = try reader(stateFileURL)
            } else {
                data = try Data(contentsOf: stateFileURL)
            }
        } catch {
            Log.io.dropped("read queue state", error)
            if JXLScopedFileAccess.isTransientReadUnavailableError(error) {
                stateLoadDeferredForProtection = true
            }
            return
        }
        stateLoadDeferredForProtection = false
        guard let decoded = Log.io.catching("decode queue state", { try JSONDecoder().decode([JXLQueueItem].self, from: data) }) else {
            return
        }
        let storageRoot = stateFileURL.deletingLastPathComponent()
        let sharedRoot = sharedContainer.queueDirectory
        var didMutateOnLoad = false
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
                measured: item.measured,
                sourceAssetLocalIdentifier: item.sourceAssetLocalIdentifier,
                sourceCreationDate: item.sourceCreationDate,
                sourceLatitude: item.sourceLatitude,
                sourceLongitude: item.sourceLongitude,
                sourceAltitude: item.sourceAltitude,
                sourceIsFavorite: item.sourceIsFavorite,
                sourceAlbumIdentifiers: item.sourceAlbumIdentifiers,
                sourcePhotoMetadata: item.sourcePhotoMetadata,
                savedToPhotosAssetIdentifier: item.savedToPhotosAssetIdentifier,
                exportedToFiles: item.exportedToFiles,
                isAnimatedItem: item.isAnimatedItem,
                isVideoSource: item.isVideoSource,
                mediaFrameCount: item.mediaFrameCount,
                mediaTotalFrameCount: item.mediaTotalFrameCount,
                mediaDurationSeconds: item.mediaDurationSeconds,
                mediaScaled: item.mediaScaled,
                mediaCut: item.mediaCut,
                mediaAudioDropped: item.mediaAudioDropped
            )
            copy.interruptedRuns = item.interruptedRuns
            if copy.state == .running {
                copy.interruptedRuns += 1
                if copy.interruptedRuns >= 3 {
                    copy.state = .failed
                    copy.errorCode = JXLErrorCode.interrupted.rawValue
                    copy.errorMessage = String(localized: "The app closed three times while converting this photo. Use Convert Again to retry.")
                } else {
                    copy.state = .pending
                }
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
        guard !stateLoadDeferredForProtection else { return }
        let dir = stateFileURL.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        JXLScopedFileAccess.normalizeDirectoryProtection(dir)
        let encoded = try JSONEncoder().encode(items)
        do {
            if let customWriter = stateWriteOverrideForTesting {
                try customWriter(encoded, stateFileURL)
            } else {
                try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(encoded.count), at: dir)
                try encoded.write(to: stateFileURL, options: .atomic)
                JXLScopedFileAccess.normalizeStagedFile(stateFileURL)
            }
        } catch {
            throw JXLDiskSpace.normalizeWriteError(error)
        }
    }

    private func persistState() {
        Log.io.catching("persist queue state", { try persistStateDurably() })
    }

    #if DEBUG
    public func insertCompletedSample(_ item: JXLQueueItem) {
        items.insert(item, at: 0)
    }
    #endif

    private func encodeAnimationFittingBudget(
        width: Int,
        height: Int,
        loops: Int,
        frames: [JXLAnimationFrameInput],
        colorSpace: String = "srgb",
        iccProfile: Data? = nil,
        exifBytes: Data? = nil,
        xmpBytes: Data? = nil,
        options: JXLEncodeOptions,
        itemID: String,
        progressBase: Double
    ) async throws -> (output: JXLAnimationEncodeOutput, achievedQuality: Double?) {
        let progressSpan = max(0.05, 1.0 - progressBase)
        return try await Self.encodeAnimationFittingBudget(
            engine: engine,
            width: width,
            height: height,
            loops: loops,
            frames: frames,
            colorSpace: colorSpace,
            iccProfile: iccProfile,
            exifBytes: exifBytes,
            xmpBytes: xmpBytes,
            options: options
        ) { [weak self] frac in
            let mapped = progressBase + frac * progressSpan
            Task { @MainActor [weak self] in
                self?.updateItemProgress(id: itemID, fraction: mapped)
            }
        }
    }

    nonisolated public static func encodeAnimationFittingBudget(
        engine: JXLEngineProtocol,
        width: Int,
        height: Int,
        loops: Int,
        frames: [JXLAnimationFrameInput],
        colorSpace: String = "srgb",
        iccProfile: Data? = nil,
        exifBytes: Data? = nil,
        xmpBytes: Data? = nil,
        options: JXLEncodeOptions,
        onProgress: (@Sendable (Double) -> Void)? = nil
    ) async throws -> (output: JXLAnimationEncodeOutput, achievedQuality: Double?) {
        var baseOptions = options
        baseOptions.effort = min(9, max(1, options.effort))
        let firstOut = try await engine.encodeAnimation(
            width: width,
            height: height,
            loops: loops,
            frames: frames,
            colorSpace: colorSpace,
            iccProfile: iccProfile,
            exifBytes: exifBytes,
            xmpBytes: xmpBytes,
            options: baseOptions,
            onProgress: onProgress
        )

        guard let maxBytes = options.maxBytes,
              maxBytes > 0,
              baseOptions.fidelity != .exact,
              firstOut.bytes.count > maxBytes else {
            let initialQuality: Double?
            if case .lossy(let q) = baseOptions.fidelity {
                initialQuality = q
            } else {
                initialQuality = 100
            }
            return (firstOut, initialQuality)
        }

        let startHigh: Int
        if case .lossy(let q) = baseOptions.fidelity {
            startHigh = min(99, max(1, Int(q.rounded())))
        } else {
            startHigh = 90
        }
        var low = 0
        var high = startHigh
        var best: JXLAnimationEncodeOutput?
        while high - low > 1 {
            try Task.checkCancellation()
            let middle = (low + high) / 2
            var tryOptions = baseOptions
            tryOptions.fidelity = .lossy(quality: Double(middle))
            let tried = try await engine.encodeAnimation(
                width: width,
                height: height,
                loops: loops,
                frames: frames,
                colorSpace: colorSpace,
                iccProfile: iccProfile,
                exifBytes: exifBytes,
                xmpBytes: xmpBytes,
                options: tryOptions,
                onProgress: nil
            )
            if tried.bytes.count <= maxBytes {
                low = middle
                best = tried
            } else {
                high = middle
            }
        }

        guard let fitted = best else {
            throw JXLError(
                code: "JXL_TARGET",
                plain: "Cannot fit under \(JXLByteLimitParser.format(maxBytes))."
            )
        }
        return (fitted, Double(low))
    }
}
