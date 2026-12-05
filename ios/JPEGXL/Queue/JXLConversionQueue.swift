// SPDX-License-Identifier: MIT
// Durable multi-file conversion queue with disk persistence, Share Extension intake, editable output names,
// `.jxl` convert-back (restoring original JPEG or lossless PNG), foreground-to-background `beginBackgroundTask`
// grace handling, `BGProcessingTaskRequest` (iOS 18+), and `BGContinuedProcessingTaskRequest` (iOS 26+).
import BackgroundTasks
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
    public let sourceFilePath: String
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
        convertedBackExtension: String? = nil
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

    public var isStillConverterItem: Bool {
        guard convertedBackExtension == nil else { return false }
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

@MainActor
public final class JXLConversionQueue: ObservableObject {
    public static let processingTaskIdentifier = "app.jpegxl.library-processing"
    public static let continuedTaskIdentifier = "app.jpegxl.continued-processing"

    public static let shared = JXLConversionQueue()

    @Published public private(set) var items: [JXLQueueItem] = []
    @Published public private(set) var isRunning = false
    @Published public private(set) var isPausedForDiskFull = false

    private let engine: JXLEngineProtocol
    private let outputDirectory: URL
    private let stateFileURL: URL
    private let sharedContainer: JXLSharedContainer
    private let claimOwnerID = UUID().uuidString.lowercased()
    private var workerTask: Task<Void, Never>?
    private var workerID: UUID?
    private var backgroundTaskID: UIBackgroundTaskIdentifier = .invalid
    private static var didRegisterBGTasks = false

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
        try? FileManager.default.createDirectory(at: outputDirectory, withIntermediateDirectories: true)
        self.stateFileURL = root.appendingPathComponent("queue-state.json", isDirectory: false)

        loadPersistedState()
    }

    // MARK: - BackgroundTasks Registration

    public func registerBackgroundTasksIfNeeded() {
        guard !Self.didRegisterBGTasks else { return }
        Self.didRegisterBGTasks = true

        _ = BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.processingTaskIdentifier, using: nil) { [weak self] task in
            guard let processingTask = task as? BGProcessingTask else {
                task.setTaskCompleted(success: false)
                return
            }
            Task { @MainActor [weak self] in
                await self?.handleBGProcessingTask(processingTask)
            }
        }

        if #available(iOS 26.0, *) {
            _ = BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.continuedTaskIdentifier, using: nil) { [weak self] task in
                guard let continuedTask = task as? BGContinuedProcessingTask else {
                    task.setTaskCompleted(success: false)
                    return
                }
                Task { @MainActor [weak self] in
                    await self?.handleBGContinuedTask(continuedTask)
                }
            }
        }
    }

    public func scheduleBackgroundProcessingIfNeeded() {
        guard !isPausedForDiskFull else { return }
        guard items.contains(where: { $0.state == .pending || $0.state == .running }) else { return }

        if #available(iOS 26.0, *) {
            let continued = BGContinuedProcessingTaskRequest(
                identifier: Self.continuedTaskIdentifier,
                title: "Converting to JPEG XL",
                subtitle: "\(pendingCount) remaining"
            )
            try? BGTaskScheduler.shared.submit(continued)
        }

        let overnight = BGProcessingTaskRequest(identifier: Self.processingTaskIdentifier)
        overnight.requiresNetworkConnectivity = false
        overnight.requiresExternalPower = true
        try? BGTaskScheduler.shared.submit(overnight)
    }

    public func onAppDidEnterBackground() {
        guard isRunning else { return }
        beginTransientBackgroundAssertion()
        scheduleBackgroundProcessingIfNeeded()
    }

    // MARK: - Queue Operations

    public var pendingCount: Int {
        items.filter { $0.state == .pending || $0.state == .running }.count
    }

    @discardableResult
    public func enqueueFiles(
        _ importedFiles: [JXLImportedFile],
        options: JXLEncodeOptions = JXLEncodeOptions(),
        perFileLongerSide: [String: Int?] = [:],
        autoStart: Bool = true
    ) -> [JXLQueueItem] {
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
                itemOptions = exactOpts
            }
            let item = JXLQueueItem(
                filename: file.originalFilename,
                sourceFilePath: file.stagedURL.path,
                sourceBytes: file.byteCount,
                options: itemOptions
            )
            items.append(item)
            added.append(item)
        }
        if !added.isEmpty {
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
        let targetSet = ids.map(Set.init)
        var shouldCancelRunning = false
        var queuedAny = false

        for idx in items.indices {
            if let targetSet, !targetSet.contains(items[idx].id) { continue }
            guard FileManager.default.fileExists(atPath: items[idx].sourceFilePath) else { continue }
            if items[idx].state == .running {
                shouldCancelRunning = true
            }
            if let oldOut = items[idx].outputFilePath {
                let url = URL(fileURLWithPath: oldOut).standardizedFileURL
                if url.deletingLastPathComponent().path == outputDirectory.standardizedFileURL.path {
                    try? FileManager.default.removeItem(at: url)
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
            items[idx].errorCode = nil
            items[idx].errorMessage = nil
            queuedAny = true
        }

        guard queuedAny else { return }
        isPausedForDiskFull = false
        persistState()
        if shouldCancelRunning {
            workerTask?.cancel()
        } else {
            start()
        }
    }

    /// Claims any attachments staged by `JPEGXLShareExtension`, durably writes queue state,
    /// and acknowledges claimed entries only after persistence succeeds.
    @discardableResult
    public func ingestSharedExtensionQueue(defaultOptions: JXLEncodeOptions = JXLEncodeOptions(), autoStart: Bool = true) -> Int {
        guard let sharedItems = try? sharedContainer.claimPendingItems(owner: claimOwnerID), !sharedItems.isEmpty else {
            return 0
        }
        let claimedIDs = Set(sharedItems.map(\.id))
        if let hook = beforeRegisterSharedItemsHookForTesting {
            do {
                try hook()
            } catch {
                return 0
            }
        }

        let snapshot = items
        var count = 0
        var acknowledgableIDs = Set<String>()

        for shared in sharedItems {
            let url = sharedContainer.resolvedURL(for: shared)
            if items.contains(where: { $0.id == shared.id || $0.sourceFilePath == url.path }) {
                acknowledgableIDs.insert(shared.id)
                continue
            }
            guard FileManager.default.fileExists(atPath: url.path) else {
                continue
            }
            var opts = defaultOptions
            if JXLSignature.isJPEG(at: url) && defaultOptions.jpegMode == .preserveExactBytes {
                opts.fidelity = .exact
            }
            let queueItem = JXLQueueItem(
                id: shared.id,
                filename: shared.originalFilename,
                sourceFilePath: url.path,
                sourceBytes: shared.byteCount,
                options: opts
            )
            items.append(queueItem)
            acknowledgableIDs.insert(shared.id)
            count += 1
        }

        guard !acknowledgableIDs.isEmpty else {
            sharedContainer.releaseClaimedItems(ids: claimedIDs, owner: claimOwnerID)
            return 0
        }

        do {
            try persistStateDurably()
        } catch {
            items = snapshot
            sharedContainer.releaseClaimedItems(ids: claimedIDs, owner: claimOwnerID)
            return 0
        }

        try? sharedContainer.acknowledgeClaimedItems(ids: acknowledgableIDs, owner: claimOwnerID)
        let remainingClaimed = claimedIDs.subtracting(acknowledgableIDs)
        if !remainingClaimed.isEmpty {
            sharedContainer.releaseClaimedItems(ids: remainingClaimed, owner: claimOwnerID)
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
        persistState()
        if previousState == .running {
            workerTask?.cancel()
        }
    }

    public func cancelAll() {
        for idx in items.indices where items[idx].state == .pending || items[idx].state == .running {
            items[idx].state = .canceled
        }
        workerTask?.cancel()
        if workerTask == nil {
            isRunning = false
            endTransientBackgroundAssertion()
        }
        persistState()
    }

    private func removeOwnedEphemeralStagingFiles(for removedItems: [JXLQueueItem]) {
        guard !removedItems.isEmpty else { return }
        let stillReferenced = Set(items.map { URL(fileURLWithPath: $0.sourceFilePath).standardizedFileURL.path })
        let tempRootPath = FileManager.default.temporaryDirectory.standardizedFileURL.path
        let sharedFilesPath = sharedContainer.filesDirectory.standardizedFileURL.path
        let ephemeralPrefixes = ["app.jpegxl.picker-", "app.jpegxl.files-in-", "app.jpegxl.paste-"]

        for item in removedItems {
            let srcURL = URL(fileURLWithPath: item.sourceFilePath).standardizedFileURL
            guard !stillReferenced.contains(srcURL.path) else { continue }
            let parentURL = srcURL.deletingLastPathComponent()
            let parentName = parentURL.lastPathComponent
            let isEphemeralTemp = parentURL.deletingLastPathComponent().path == tempRootPath
                && ephemeralPrefixes.contains(where: { parentName.hasPrefix($0) })
            let isSharedStaged = parentURL.path == sharedFilesPath
            guard isEphemeralTemp || isSharedStaged else { continue }

            try? FileManager.default.removeItem(at: srcURL)
            if isEphemeralTemp,
               let remaining = try? FileManager.default.contentsOfDirectory(atPath: parentURL.path),
               remaining.isEmpty {
                try? FileManager.default.removeItem(at: parentURL)
            }
        }
    }

    public func clearFinished() {
        let removing = items.filter { $0.state == .completed || $0.state == .failed || $0.state == .canceled }
        for item in removing {
            if let path = item.outputFilePath {
                let url = URL(fileURLWithPath: path).standardizedFileURL
                if url.deletingLastPathComponent().path == outputDirectory.standardizedFileURL.path {
                    try? FileManager.default.removeItem(at: url)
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
        cancelAll()
        let canceledItems = items.filter { $0.state == .canceled }
        items.removeAll { $0.state == .canceled }
        removeOwnedEphemeralStagingFiles(for: canceledItems)
        persistState()
    }

    /// Takes one photo out of the library. Its JPEG XL file goes too, but only when it sits directly in this queue's
    /// own outputs folder. External user files are never touched; ephemeral picker/import temp copies are cleaned up.
    public func remove(id: String) {
        guard let index = items.firstIndex(where: { $0.id == id }) else { return }
        let item = items.remove(at: index)
        if item.state == .running {
            workerTask?.cancel()
        }
        if let path = item.outputFilePath {
            let url = URL(fileURLWithPath: path).standardizedFileURL
            if url.deletingLastPathComponent().path == outputDirectory.standardizedFileURL.path {
                try? FileManager.default.removeItem(at: url)
            }
        }
        removeOwnedEphemeralStagingFiles(for: [item])
        persistState()
    }

    /// Awaits current queue drain completion (including replacement workers queued during `cancelAll` teardown).
    public func waitUntilIdle() async {
        while let task = workerTask {
            await task.value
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
                    endTransientBackgroundAssertion()
                }
                persistState()
            }
        }

        while let nextIndex = items.firstIndex(where: { $0.state == .pending }) {
            guard !Task.isCancelled else { break }
            let item = items[nextIndex]
            let itemID = item.id
            items[nextIndex].state = .running
            items[nextIndex].progress = 0.01
            persistState()

            let sourceURL = URL(fileURLWithPath: item.sourceFilePath)
            do {
                if JXLSignature.isValidJPEGXL(at: sourceURL) {
                    let jxlData = try Data(contentsOf: sourceURL)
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
                        outData = try JXLZipArchive.encodePNGData(from: decoded)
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
                    continue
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
                    let data = try Data(contentsOf: sourceURL)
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
                    } catch let fatalErr as JXLError where ["JXL_MEMORY", "JXL_INPUT", "JXL_DIMENSIONS"].contains(fatalErr.code) {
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
            } catch is CancellationError {
                if let idx = items.firstIndex(where: { $0.id == itemID }) {
                    if items[idx].state != .canceled {
                        items[idx].state = .pending
                        items[idx].progress = 0
                    }
                }
                if items.contains(where: { $0.state == .pending }) && !Task.isCancelled {
                    continue
                }
                break
            } catch where JXLDiskSpace.isOutOfSpaceError(error) {
                if let idx = items.firstIndex(where: { $0.id == itemID }), items[idx].state != .canceled {
                    items[idx].state = .failed
                    items[idx].errorCode = JXLDiskSpace.outOfSpaceCode
                    items[idx].errorMessage = JXLDiskSpace.outOfSpaceMessage
                }
                isPausedForDiskFull = true
                persistState()
                break
            } catch let jxlErr as JXLError {
                if let idx = items.firstIndex(where: { $0.id == itemID }), items[idx].state != .canceled {
                    items[idx].state = .failed
                    items[idx].errorCode = jxlErr.code
                    items[idx].errorMessage = jxlErr.message
                }
            } catch {
                if let idx = items.firstIndex(where: { $0.id == itemID }), items[idx].state != .canceled {
                    items[idx].state = .failed
                    items[idx].errorCode = "JXL_IO"
                    items[idx].errorMessage = error.localizedDescription
                }
            }
            persistState()
        }
    }

    private func updateItemProgress(id: String, fraction: Double) {
        guard let idx = items.firstIndex(where: { $0.id == id }), items[idx].state == .running else { return }
        items[idx].progress = max(items[idx].progress, min(1.0, fraction))
    }

    // MARK: - Background Task Handlers

    private func handleBGProcessingTask(_ task: BGProcessingTask) async {
        task.expirationHandler = { [weak self] in
            Task { @MainActor [weak self] in
                self?.workerTask?.cancel()
            }
        }
        _ = ingestSharedExtensionQueue(autoStart: false)
        start()
        await waitUntilIdle()
        let finishedAll = !items.contains(where: { $0.state == .pending })
        if !finishedAll {
            scheduleBackgroundProcessingIfNeeded()
        }
        task.setTaskCompleted(success: finishedAll)
    }

    @available(iOS 26.0, *)
    private func handleBGContinuedTask(_ task: BGContinuedProcessingTask) async {
        task.expirationHandler = { [weak self] in
            Task { @MainActor [weak self] in
                self?.workerTask?.cancel()
            }
        }
        task.progress.totalUnitCount = Int64(max(1, items.count))
        start()
        while isRunning {
            let doneCount = items.filter { $0.state == .completed || $0.state == .failed || $0.state == .canceled }.count
            task.progress.completedUnitCount = Int64(doneCount)
            task.updateTitle("Converting to JPEG XL", subtitle: "\(pendingCount) remaining")
            try? await Task.sleep(nanoseconds: 400_000_000)
        }
        let finishedAll = !items.contains(where: { $0.state == .pending })
        task.setTaskCompleted(success: finishedAll)
    }

    private func beginTransientBackgroundAssertion() {
        guard backgroundTaskID == .invalid else { return }
        backgroundTaskID = UIApplication.shared.beginBackgroundTask(withName: "app.jpegxl.finish-current") { [weak self] in
            Task { @MainActor [weak self] in
                self?.workerTask?.cancel()
                self?.endTransientBackgroundAssertion()
            }
        }
    }

    private func endTransientBackgroundAssertion() {
        if backgroundTaskID != .invalid {
            UIApplication.shared.endBackgroundTask(backgroundTaskID)
            backgroundTaskID = .invalid
        }
    }

    // MARK: - Persistence

    private func loadPersistedState() {
        guard FileManager.default.fileExists(atPath: stateFileURL.path),
              let data = try? Data(contentsOf: stateFileURL),
              let decoded = try? JSONDecoder().decode([JXLQueueItem].self, from: data) else {
            return
        }
        // Any item left `.running` when the process previously exited returns to `.pending`.
        self.items = decoded.map { item in
            var copy = item
            if copy.state == .running {
                copy.state = .pending
                copy.progress = 0
            }
            return copy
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
