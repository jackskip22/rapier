// SPDX-License-Identifier: MIT
// Clean SwiftUI view models decoupling the engine, batch queue, PhotoKit/Files I/O, and Archive
// pipeline from UI layout so the app lead can replace the placeholder views without touching engine code.
import Combine
import Foundation
import os
import Photos
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

public enum JXLScreenAwakePolicy: Sendable {
    public static let largeImportPhotoThreshold = 5
    public static let highEffortThreshold = 7
    public static let largeBatchPhotoThreshold = 20

    public static func shouldKeepAwake(
        preferenceEnabled: Bool,
        isSceneInBackground: Bool,
        readingCount: Int,
        activeImportBatchSize: Int,
        activeImportIncludesDirectory: Bool,
        queueIsRunning: Bool,
        queueItems: [JXLQueueItem]
    ) -> Bool {
        guard preferenceEnabled, !isSceneInBackground else { return false }

        let isLargeImportActive = readingCount > 0 && (
            activeImportIncludesDirectory
            || max(readingCount, activeImportBatchSize) >= largeImportPhotoThreshold
        )
        if isLargeImportActive {
            return true
        }

        guard queueIsRunning else { return false }
        let activeItems = queueItems.filter { $0.state == .pending || $0.state == .running }
        guard !activeItems.isEmpty else { return false }
        if activeItems.count > largeBatchPhotoThreshold {
            return true
        }
        return activeItems.contains { $0.options.effort >= highEffortThreshold }
    }
}

private final class JXLIdleTimerCleanupSlot: @unchecked Sendable {
    struct State {
        var isDisabled = false
        var setter: (@Sendable (Bool) -> Void)?
    }

    private let lock: OSAllocatedUnfairLock<State>

    init(setter: (@Sendable (Bool) -> Void)?) {
        self.lock = OSAllocatedUnfairLock(initialState: State(isDisabled: false, setter: setter))
    }

    func setSetter(_ setter: (@Sendable (Bool) -> Void)?) {
        lock.withLock { $0.setter = setter }
    }

    @MainActor
    func apply(desiredAwake: Bool) {
        let transition = lock.withLock { state -> (changed: Bool, setter: (@Sendable (Bool) -> Void)?) in
            guard state.isDisabled != desiredAwake else { return (false, nil) }
            state.isDisabled = desiredAwake
            return (true, state.setter)
        }
        guard transition.changed else { return }
        if let custom = transition.setter {
            custom(desiredAwake)
        } else {
            UIApplication.shared.isIdleTimerDisabled = desiredAwake
        }
    }

    nonisolated func releaseOnDeinit() {
        let transition = lock.withLock { state -> (wasDisabled: Bool, setter: (@Sendable (Bool) -> Void)?) in
            let prev = state.isDisabled
            state.isDisabled = false
            return (prev, state.setter)
        }
        guard transition.wasDisabled else { return }
        if let custom = transition.setter {
            custom(false)
        } else {
            Task { @MainActor in
                UIApplication.shared.isIdleTimerDisabled = false
            }
        }
    }
}

@MainActor
public final class PlaceholderConvertViewModel: ObservableObject {
    @Published public var quality: Double = 90
    @Published public var effort: Int = 7
    @Published public var exactLossless: Bool = false
    @Published public var keepJPEGExactBytes: Bool = true
    @Published public var progressive: Bool = false
    @Published public var sizeLimitEnabled: Bool = false
    @Published public var sizeLimitChoice: JXLSizeLimitChoice = .defaultChoice
    @Published public var longerSide: JXLLongerSideChoice = .original
    @Published public var removeLocation: Bool = false
    /// Files every saved JPEG XL into a "JPEG XL" album in Photos; off until the person turns it on (his 9 Dec words).
    @Published public private(set) var fileIntoJPEGXLAlbum: Bool = JXLPhotosAlbum.isOn()
    @Published public var downsizeLargeImages: Bool = true
    @Published public private(set) var convertNewPictures: Bool = false
    @Published public private(set) var includeCameraPhotos: Bool = false
    @Published public private(set) var deleteVerifiedOriginals: Bool = false
    @Published public private(set) var keepScreenAwake: Bool = false
    @Published public private(set) var isKeepingScreenAwake: Bool = false
    @Published public private(set) var autoSummary: JXLAutoConversionSummary = JXLAutoConversionSummary()
    @Published public private(set) var smallerQuality: Int = 90

    public var convertsSavedPicturesAndScreenshots: Bool {
        convertNewPictures
    }

    public var convertsCameraPhotos: Bool {
        convertNewPictures && includeCameraPhotos
    }

    @Published public var statusMessage: String = "Ready"
    @Published public var decodedPreviewImage: UIImage?
    @Published public var decodedHeaderInfo: JXLHeaderInfo?
    @Published public var openedJXLData: Data?
    @Published public var openedJXLFilename: String = "Image.jxl"
    @Published public var decodedViewedMedia: JXLViewedMedia?
    @Published public var exportDocument: JXLFileDocument?
    @Published public var exportFilename: String = "Converted.jxl"
    @Published public var exportContentType: UTType = JXLUTType.jpegXL
    @Published public var isPresentingFileExporter: Bool = false
    @Published public private(set) var isSavingAll: Bool = false
    /// Picked photos still being read out of Photos. The library shows it, so Convert never looks idle.
    @Published public private(set) var readingCount: Int = 0
    /// The last failure, in words a screen can show. The screen sets it back to nil once it has been seen.
    @Published public var problem: String?
    /// Shown once when one or more still photos above 5 MP arrive to convert with Smaller.
    @Published public var pendingLargePhotoPrompt: JXLLargePhotoPrompt? { didSet { syncProtectedSessionPaths() } }
    @Published public var pendingUnsavedClearCount: Int?

    public let queue: JXLConversionQueue
    public let autoConverter: JXLAutoPhotoConverter?
    private let engine: JXLEngineProtocol
    private let preferencesDefaults: UserDefaults?
    private var suppressPersistence = false
    private var pendingLargePhotoAutoStart = true
    private let idleTimerSlot: JXLIdleTimerCleanupSlot
    private let sessionProtectionID = UUID()
    private var isSceneInBackground = false
    private var activeImportBatchSize = 0
    private var activeImportDirectoryDepth = 0
    private var streamingLargePhotoAnswers: [UUID: Bool] = [:]
    private var activeStreamingImportIDs: Set<UUID> = []
    private var canceledStreamingImports: Set<UUID> = []
    private var cancellables = Set<AnyCancellable>()

    public init(
        engine: JXLEngineProtocol = JXLEngine.shared,
        queue: JXLConversionQueue = .shared,
        userDefaults: UserDefaults? = nil,
        autoConverter: JXLAutoPhotoConverter? = nil,
        idleTimerSetter: (@Sendable (Bool) -> Void)? = nil
    ) {
        self.engine = engine
        self.queue = queue
        self.idleTimerSlot = JXLIdleTimerCleanupSlot(setter: idleTimerSetter)

        let args = ProcessInfo.processInfo.arguments
        let isUnitTest = NSClassFromString("XCTestCase") != nil
            && !args.contains("-UITestMode")
            && !args.contains("-JXLSampleConvertSheet")
            && !args.contains("-JXLSampleLibrary")
            && !args.contains("-JXLSampleLargePhoto")
            && !args.contains("-JXLSampleCompletedCount")

        if let autoConverter {
            self.autoConverter = autoConverter
        } else if isUnitTest {
            self.autoConverter = nil
        } else {
            self.autoConverter = .shared
        }

        if let userDefaults {
            self.preferencesDefaults = userDefaults
        } else if isUnitTest {
            self.preferencesDefaults = nil
        } else {
            self.preferencesDefaults = .standard
        }

        if let defaults = self.preferencesDefaults {
            if args.contains("-JXLResetPreferences") {
                JXLConverterPreferences.reset(in: defaults)
                JXLPhotosAlbum.setOn(false, defaults)
                self.autoConverter?.resetState()
                JXLAutoAppSavedRegistry.shared.reset()
                self.queue.stop()
                self.queue.clearFinished()
            }
            let stored = JXLConverterPreferences.load(from: defaults)
            applyLoadedPreferences(stored)
        }

        if let converter = self.autoConverter {
            self.autoSummary = converter.summary
            converter.$summary
                .sink { [weak self] updated in
                    self?.autoSummary = updated
                }
                .store(in: &cancellables)
        }

        #if DEBUG
        if let at = args.firstIndex(of: "-JXLSampleEffort"),
           at + 1 < args.count,
           let sampleEffort = Int(args[at + 1]) {
            setEffort(sampleEffort, persist: false)
        }
        #endif

        queue.objectWillChange
            .sink { [weak self] _ in self?.objectWillChange.send() }
            .store(in: &cancellables)
        Publishers.CombineLatest(queue.$isRunning, queue.$items)
            .sink { [weak self] running, currentItems in
                self?.syncScreenAwakeState(queueIsRunning: running, queueItems: currentItems)
            }
            .store(in: &cancellables)
        queue.$backgroundStopNotice
            .compactMap { $0 }
            .sink { [weak self] notice in
                self?.statusMessage = notice
            }
            .store(in: &cancellables)

        queue.onDidStop = { [weak self] in
            guard let self else { return }
            self.canceledStreamingImports.formUnion(self.activeStreamingImportIDs)
        }
        syncScreenAwakeState(queueIsRunning: queue.isRunning, queueItems: queue.items)
    }

    deinit {
        idleTimerSlot.releaseOnDeinit()
        JXLActiveSessionProtector.clearOwner(sessionProtectionID)
    }

    private func syncProtectedSessionPaths() {
        var paths = Set<String>()
        if let zipURL = temporaryExportZipURL {
            paths.insert(zipURL.path)
        }
        if let prompt = pendingLargePhotoPrompt {
            switch prompt.batch {
            case .importedFiles(let files, let dirs), .streamingPickerFiles(let files, _, let dirs):
                for file in files { paths.insert(file.stagedURL.path) }
                for dir in dirs { paths.insert(dir.path) }
            case .reconvertIDs:
                break
            }
        }
        JXLActiveSessionProtector.setProtectedPaths(paths, forOwner: sessionProtectionID)
    }

    public func setIdleTimerSetterForTesting(_ setter: (@Sendable (Bool) -> Void)?) {
        idleTimerSlot.setSetter(setter)
    }

    public func handleScenePhaseChanged(_ phase: ScenePhase) {
        let nowBackground = (phase == .background)
        guard isSceneInBackground != nowBackground else { return }
        isSceneInBackground = nowBackground
        syncScreenAwakeState(queueIsRunning: queue.isRunning, queueItems: queue.items)
    }

    private func syncScreenAwakeState(queueIsRunning: Bool, queueItems: [JXLQueueItem]) {
        if readingCount == 0 {
            activeImportBatchSize = 0
        }
        let desired = JXLScreenAwakePolicy.shouldKeepAwake(
            preferenceEnabled: keepScreenAwake,
            isSceneInBackground: isSceneInBackground,
            readingCount: readingCount,
            activeImportBatchSize: activeImportBatchSize,
            activeImportIncludesDirectory: activeImportDirectoryDepth > 0,
            queueIsRunning: queueIsRunning,
            queueItems: queueItems
        )
        if isKeepingScreenAwake != desired {
            isKeepingScreenAwake = desired
        }
        idleTimerSlot.apply(desiredAwake: desired)
    }

    public var qualityNumber: Int {
        exactLossless ? 100 : min(99, max(1, Int(quality.rounded())))
    }

    public var advancedSummary: String? {
        var parts: [String] = []
        let q = qualityNumber
        if !exactLossless && q != 90 {
            parts.append("Q\(q)")
        }
        if effort != 7 {
            parts.append("Effort \(effort)")
        }
        if sizeLimitEnabled {
            parts.append(sizeLimitChoice.label)
        }
        if longerSide != .original {
            parts.append("\(longerSide.rawValue) px")
        }
        if removeLocation {
            parts.append("No location")
        }
        if progressive {
            parts.append("Progressive")
        }
        if convertNewPictures {
            parts.append("Auto")
        }
        return parts.isEmpty ? nil : parts.joined(separator: " \u{00B7} ")
    }

    func selectMode(_ mode: JXLConvertMode, persist: Bool = true) {
        switch mode {
        case .exact:
            exactLossless = true
            keepJPEGExactBytes = true
            quality = 100
        case .smaller:
            exactLossless = false
            keepJPEGExactBytes = false
            quality = Double(smallerQuality)
        }
        if persist { persistPreferences() }
    }

    public func setQualityNumber(_ value: Int, persist: Bool = true) {
        let clamped = min(100, max(1, value))
        if clamped == 100 {
            exactLossless = true
            keepJPEGExactBytes = true
            quality = 100
        } else {
            smallerQuality = clamped
            exactLossless = false
            keepJPEGExactBytes = false
            quality = Double(clamped)
        }
        if persist { persistPreferences() }
    }

    public func setEffort(_ value: Int, persist: Bool = true) {
        effort = min(10, max(1, value))
        if persist { persistPreferences() }
    }

    public func setSizeLimitEnabled(_ enabled: Bool, persist: Bool = true) {
        sizeLimitEnabled = enabled
        if persist { persistPreferences() }
    }

    public func setSizeLimitChoice(_ choice: JXLSizeLimitChoice, persist: Bool = true) {
        sizeLimitChoice = choice
        if persist { persistPreferences() }
    }

    public func setLongerSide(_ choice: JXLLongerSideChoice, persist: Bool = true) {
        longerSide = choice
        if persist { persistPreferences() }
    }

    /// Turning the album on asks for full Photos access, which making the album needs; refused, the switch stays off.
    public func setFileIntoJPEGXLAlbum(_ on: Bool) async {
        guard on else {
            fileIntoJPEGXLAlbum = false
            JXLPhotosAlbum.setOn(false)
            return
        }
        // The switch moves at once, like Convert new pictures, and goes back off if access is refused.
        fileIntoJPEGXLAlbum = true
        let status = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
        let granted = status == .authorized
        fileIntoJPEGXLAlbum = granted
        JXLPhotosAlbum.setOn(granted)
    }

    public func setRemoveLocation(_ remove: Bool, persist: Bool = true) {
        removeLocation = remove
        if persist { persistPreferences() }
    }

    public func setProgressive(_ value: Bool, persist: Bool = true) {
        progressive = value
        if persist { persistPreferences() }
    }

    public func setDownsizeLargeImages(_ value: Bool, persist: Bool = true) {
        downsizeLargeImages = value
        if persist { persistPreferences() }
    }

    /// Turns automatic saved-image and screenshot conversion on or off.
    /// Never modifies `includeCameraPhotos`, so turning conversion off disables both modes while
    /// turning it back on restores `includeCameraPhotos` to its last setting.
    public func setConvertNewPictures(_ enabled: Bool, persist: Bool = true) {
        guard convertNewPictures != enabled else { return }
        convertNewPictures = enabled
        if persist { persistPreferences() }
        if let converter = autoConverter {
            Task { @MainActor in
                await converter.handleConvertNewPicturesChanged(isEnabled: enabled)
            }
        }
    }

    public func setIncludeCameraPhotos(_ enabled: Bool, persist: Bool = true) {
        includeCameraPhotos = enabled
        if persist { persistPreferences() }
    }

    public func setDeleteVerifiedOriginals(_ enabled: Bool, persist: Bool = true) {
        guard deleteVerifiedOriginals != enabled else { return }
        deleteVerifiedOriginals = enabled
        if persist { persistPreferences() }
        if let converter = autoConverter {
            Task { @MainActor in
                await converter.handleDeleteVerifiedOriginalsChanged(isEnabled: enabled)
            }
        }
    }

    public func setKeepScreenAwake(_ enabled: Bool, persist: Bool = true) {
        guard keepScreenAwake != enabled else { return }
        keepScreenAwake = enabled
        if persist { persistPreferences() }
        syncScreenAwakeState(queueIsRunning: queue.isRunning, queueItems: queue.items)
    }

    public func resetToDefaults(persist: Bool = true) {
        smallerQuality = 90
        quality = 90
        effort = 7
        exactLossless = false
        keepJPEGExactBytes = true
        progressive = false
        sizeLimitEnabled = false
        sizeLimitChoice = .defaultChoice
        longerSide = .original
        removeLocation = false
        downsizeLargeImages = true
        convertNewPictures = false
        includeCameraPhotos = false
        deleteVerifiedOriginals = false
        keepScreenAwake = false
        syncScreenAwakeState(queueIsRunning: queue.isRunning, queueItems: queue.items)
        if persist, let defaults = preferencesDefaults {
            JXLConverterPreferences.reset(in: defaults)
        }
    }

    public func persistPreferences() {
        guard !suppressPersistence, let defaults = preferencesDefaults else { return }
        let snapshot = JXLConverterPreferences(
            qualityNumber: qualityNumber,
            smallerQuality: smallerQuality,
            effort: effort,
            sizeLimitEnabled: sizeLimitEnabled,
            sizeLimitChoice: sizeLimitChoice,
            longerSide: longerSide,
            removeLocation: removeLocation,
            progressive: progressive,
            downsizeLargeImages: downsizeLargeImages,
            convertNewPictures: convertNewPictures,
            includeCameraPhotos: includeCameraPhotos,
            deleteVerifiedOriginals: deleteVerifiedOriginals,
            keepScreenAwake: keepScreenAwake
        )
        snapshot.save(to: defaults)
    }

    private func applyLoadedPreferences(_ stored: JXLConverterPreferences) {
        suppressPersistence = true
        defer { suppressPersistence = false }
        smallerQuality = stored.smallerQuality
        if stored.qualityNumber == 100 {
            exactLossless = true
            keepJPEGExactBytes = true
            quality = 100
        } else {
            exactLossless = false
            keepJPEGExactBytes = false
            quality = Double(stored.qualityNumber)
        }
        effort = stored.effort
        sizeLimitEnabled = stored.sizeLimitEnabled
        sizeLimitChoice = stored.sizeLimitChoice
        longerSide = stored.longerSide
        removeLocation = stored.removeLocation
        progressive = stored.progressive
        downsizeLargeImages = stored.downsizeLargeImages
        convertNewPictures = stored.convertNewPictures
        includeCameraPhotos = stored.includeCameraPhotos
        deleteVerifiedOriginals = stored.deleteVerifiedOriginals
        keepScreenAwake = stored.keepScreenAwake
        syncScreenAwakeState(queueIsRunning: queue.isRunning, queueItems: queue.items)
    }

    public func currentOptions() -> JXLEncodeOptions {
        let isExact = exactLossless || quality >= 100
        return JXLEncodeOptions(
            fidelity: isExact ? .exact : .lossy(quality: quality),
            effort: effort,
            progressive: progressive,
            jpegMode: isExact && keepJPEGExactBytes ? .preserveExactBytes : .reencodePixels,
            gainMapInContainer: true,
            maxBytes: sizeLimitEnabled && !isExact ? sizeLimitChoice.rawValue : nil,
            preserveMetadata: true,
            longerSide: isExact ? nil : longerSide.pixelLimit,
            removeLocation: removeLocation,
            compareCarriedJPEG: !isExact
        )
    }

    public func shouldAskLargePhotoPrompt(for options: JXLEncodeOptions) -> Bool {
        guard options.fidelity != .exact else { return false }
        if let side = options.longerSide, side > 0, side <= JXLLargePhotoRule.recommendedLongerSide {
            return false
        }
        return true
    }

    /// Evaluates imported files for the > 5 MP rule in Smaller mode: opens one sheet for the batch if needed,
    /// or enqueues immediately when all files are <= 5 MP, Exact is chosen, or Advanced Longer side is already <= 2048.
    @discardableResult
    public func submitImportedFiles(
        _ imported: [JXLImportedFile],
        ephemeralDirectories: [URL] = [],
        options: JXLEncodeOptions? = nil,
        autoStart: Bool = true
    ) -> Bool {
        guard !imported.isEmpty else { return false }
        let opts = options ?? currentOptions()
        if shouldAskLargePhotoPrompt(for: opts) {
            var candidates: [JXLLargePhotoCandidate] = []
            for file in imported {
                if let dims = JXLLargePhotoRule.inspectLargePhoto(at: file.stagedURL) {
                    candidates.append(JXLLargePhotoCandidate(id: file.id, width: dims.width, height: dims.height))
                }
            }
            if !candidates.isEmpty,
               let prompt = JXLLargePhotoPrompt(
                   candidates: candidates,
                   batch: .importedFiles(imported, ephemeralDirectories: ephemeralDirectories),
                   baseOptions: opts
               ) {
                pendingLargePhotoAutoStart = autoStart
                pendingLargePhotoPrompt = prompt
                return true
            }
        }
        _ = queue.enqueueFiles(imported, options: opts, autoStart: autoStart)
        statusMessage = "Queued \(imported.count) file(s)."
        return false
    }

    /// Off-main-actor variant of `submitImportedFiles` so header inspection of large batches never stalls UI scrolling.
    @discardableResult
    public func submitImportedFilesAsync(
        _ imported: [JXLImportedFile],
        ephemeralDirectories: [URL] = [],
        options: JXLEncodeOptions? = nil,
        autoStart: Bool = true
    ) async -> Bool {
        guard !imported.isEmpty else { return false }
        let opts = options ?? currentOptions()
        if shouldAskLargePhotoPrompt(for: opts) {
            let candidates = await Task.detached(priority: .userInitiated) {
                var found: [JXLLargePhotoCandidate] = []
                for file in imported {
                    if let dims = JXLLargePhotoRule.inspectLargePhoto(at: file.stagedURL) {
                        found.append(JXLLargePhotoCandidate(id: file.id, width: dims.width, height: dims.height))
                    }
                }
                return found
            }.value
            if !candidates.isEmpty,
               let prompt = JXLLargePhotoPrompt(
                   candidates: candidates,
                   batch: .importedFiles(imported, ephemeralDirectories: ephemeralDirectories),
                   baseOptions: opts
               ) {
                pendingLargePhotoAutoStart = autoStart
                pendingLargePhotoPrompt = prompt
                return true
            }
        }
        _ = queue.enqueueFiles(imported, options: opts, autoStart: autoStart)
        statusMessage = "Queued \(imported.count) file(s)."
        return false
    }

    @discardableResult
    public func submitReconvert(ids: [String], options: JXLEncodeOptions? = nil) -> Bool {
        guard !ids.isEmpty else { return false }
        let opts = options ?? currentOptions()
        if shouldAskLargePhotoPrompt(for: opts) {
            let idSet = Set(ids)
            var candidates: [JXLLargePhotoCandidate] = []
            for item in queue.items where idSet.contains(item.id) && item.convertedBackExtension == nil {
                let srcURL = URL(fileURLWithPath: item.sourceFilePath)
                if let dims = JXLLargePhotoRule.inspectLargePhoto(at: srcURL) {
                    candidates.append(JXLLargePhotoCandidate(id: item.id, width: dims.width, height: dims.height))
                }
            }
            if !candidates.isEmpty,
               let prompt = JXLLargePhotoPrompt(
                   candidates: candidates,
                   batch: .reconvertIDs(ids),
                   baseOptions: opts
               ) {
                pendingLargePhotoPrompt = prompt
                return true
            }
        }
        queue.reconvert(ids: ids, options: opts)
        return false
    }

    @discardableResult
    public func submitReconvertAsync(ids: [String], options: JXLEncodeOptions? = nil) async -> Bool {
        guard !ids.isEmpty else { return false }
        let opts = options ?? currentOptions()
        if shouldAskLargePhotoPrompt(for: opts) {
            let idSet = Set(ids)
            let pairs: [(id: String, path: String)] = queue.items
                .filter { idSet.contains($0.id) && $0.convertedBackExtension == nil }
                .map { ($0.id, $0.sourceFilePath) }
            let candidates = await Task.detached(priority: .userInitiated) {
                var found: [JXLLargePhotoCandidate] = []
                for pair in pairs {
                    let srcURL = URL(fileURLWithPath: pair.path)
                    if let dims = JXLLargePhotoRule.inspectLargePhoto(at: srcURL) {
                        found.append(JXLLargePhotoCandidate(id: pair.id, width: dims.width, height: dims.height))
                    }
                }
                return found
            }.value
            if !candidates.isEmpty,
               let prompt = JXLLargePhotoPrompt(
                   candidates: candidates,
                   batch: .reconvertIDs(ids),
                   baseOptions: opts
               ) {
                pendingLargePhotoPrompt = prompt
                return true
            }
        }
        queue.reconvert(ids: ids, options: opts)
        return false
    }

    public func confirmPendingLargePhotoPrompt(downsize: Bool) {
        guard let prompt = pendingLargePhotoPrompt else { return }
        let autoStart = pendingLargePhotoAutoStart
        pendingLargePhotoPrompt = nil
        setDownsizeLargeImages(downsize)

        var overrides: [String: Int?] = [:]
        if downsize {
            for candidate in prompt.candidates {
                overrides[candidate.id] = JXLLargePhotoRule.recommendedLongerSide
            }
        }

        switch prompt.batch {
        case .importedFiles(let imported, _):
            _ = queue.enqueueFiles(
                imported,
                options: prompt.baseOptions,
                perFileLongerSide: overrides,
                autoStart: autoStart
            )
            statusMessage = "Queued \(imported.count) file(s)."
        case .streamingPickerFiles(let imported, let streamID, _):
            streamingLargePhotoAnswers[streamID] = downsize
            let liveOpts = currentOptions()
            let appliedOpts = shouldAskLargePhotoPrompt(for: liveOpts) ? liveOpts : prompt.baseOptions
            _ = queue.enqueueFiles(
                imported,
                options: appliedOpts,
                perFileLongerSide: overrides,
                autoStart: autoStart
            )
            statusMessage = "Queued \(imported.count) file(s)."
        case .reconvertIDs(let ids):
            queue.reconvert(
                ids: ids,
                options: prompt.baseOptions,
                perItemLongerSide: overrides
            )
        }
    }

    public func cancelPendingLargePhotoPrompt() {
        guard let prompt = pendingLargePhotoPrompt else { return }
        pendingLargePhotoPrompt = nil
        switch prompt.batch {
        case .importedFiles(let imported, let ephemeralDirectories):
            Self.cleanupEphemeralStaging(imported: imported, extraDirectories: ephemeralDirectories, activeItems: queue.items)
        case .streamingPickerFiles(let imported, let streamID, let ephemeralDirectories):
            canceledStreamingImports.insert(streamID)
            Self.cleanupEphemeralStaging(imported: imported, extraDirectories: ephemeralDirectories, activeItems: queue.items)
        case .reconvertIDs:
            break
        }
        statusMessage = "Canceled."
    }

    private static func cleanupEphemeralStaging(
        imported: [JXLImportedFile],
        extraDirectories: [URL],
        activeItems: [JXLQueueItem]
    ) {
        let activePaths = Set(activeItems.map { URL(fileURLWithPath: $0.sourceFilePath).standardizedFileURL.path })
        let tempRootPath = FileManager.default.temporaryDirectory.standardizedFileURL.path
        let prefixes = ["app.jpegxl.picker-", "app.jpegxl.files-in-", "app.jpegxl.paste-", "app.jpegxl.drop-"]

        var parentDirs: Set<URL> = Set(extraDirectories.map(\.standardizedFileURL))
        for file in imported {
            let fileURL = file.stagedURL.standardizedFileURL
            guard !activePaths.contains(fileURL.path) else { continue }
            let parent = fileURL.deletingLastPathComponent()
            let parentName = parent.lastPathComponent
            if parent.deletingLastPathComponent().path == tempRootPath,
               prefixes.contains(where: { parentName.hasPrefix($0) }) {
                try? FileManager.default.removeItem(at: fileURL)
                parentDirs.insert(parent)
            }
        }
        for dir in parentDirs {
            let name = dir.lastPathComponent
            guard dir.deletingLastPathComponent().path == tempRootPath,
                  prefixes.contains(where: { name.hasPrefix($0) }) else { continue }
            if let remaining = try? FileManager.default.contentsOfDirectory(atPath: dir.path), remaining.isEmpty {
                try? FileManager.default.removeItem(at: dir)
            }
        }
    }

    private struct JXLSendablePickerResultBox: @unchecked Sendable {
        let result: PHPickerResult
    }

    public func handlePickedPhotos(_ results: [PHPickerResult]) {
        guard !results.isEmpty else { return }
        let stagingDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("app.jpegxl.picker-\(UUID().uuidString.lowercased())", isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: stagingDir, withIntermediateDirectories: true)
        } catch {
            let normalized = JXLDiskSpace.normalizeWriteError(error)
            statusMessage = JXLUserErrorFormatter.plainMessage(for: normalized)
            problem = statusMessage
            return
        }
        let authStatus = PHPhotoLibrary.authorizationStatus(for: .readWrite)
        let canQueryLibrary = (authStatus == .authorized || authStatus == .limited)
        let boxed = results.map(JXLSendablePickerResultBox.init)
        _ = startPickedPhotoImport(boxed, stagingDirectory: stagingDir, autoStart: true) { index, box in
            try await JXLPhotosService.loadSinglePickedResult(
                box.result,
                index: index,
                canQueryLibrary: canQueryLibrary,
                into: stagingDir
            )
        }
    }

    /// Streams picked photos into the queue one by one as iCloud downloads complete, reading `currentOptions()`
    /// live on `@MainActor` at the moment each photo arrives and holding a background download task until finished.
    @discardableResult
    public func startPickedPhotoImport<Item: Sendable>(
        _ inputs: [Item],
        stagingDirectory: URL? = nil,
        autoStart: Bool = true,
        loader: @escaping @Sendable (Int, Item) async throws -> JXLPickedPhoto
    ) -> Task<JXLPhotoBatchLoadReport, Never> {
        guard !inputs.isEmpty else {
            return Task { JXLPhotoBatchLoadReport(loaded: [], failedCount: 0, firstFailureMessage: nil) }
        }
        statusMessage = "Reading \(inputs.count) picked photo(s) at original quality..."
        readingCount += inputs.count
        activeImportBatchSize = max(activeImportBatchSize, readingCount)
        syncScreenAwakeState(queueIsRunning: queue.isRunning, queueItems: queue.items)
        let streamID = UUID()
        activeStreamingImportIDs.insert(streamID)
        queue.beginStreamedBatch(expectedCount: inputs.count)
        let bgLease = JXLBackgroundDownloadLease.acquire(name: "app.jpegxl.icloud-import")

        return Task { @MainActor [weak self] in
            var remainingToDecrement = inputs.count
            var directlyEnqueuedCount = 0
            defer {
                bgLease.end()
                if let self {
                    if remainingToDecrement > 0 {
                        self.readingCount = max(0, self.readingCount - remainingToDecrement)
                    }
                    self.activeStreamingImportIDs.remove(streamID)
                    self.streamingLargePhotoAnswers.removeValue(forKey: streamID)
                    self.canceledStreamingImports.remove(streamID)
                    self.queue.finishStreamedBatch(unenqueuedCount: max(0, inputs.count - directlyEnqueuedCount))
                    self.syncScreenAwakeState(queueIsRunning: self.queue.isRunning, queueItems: self.queue.items)
                }
            }
            do {
                let report = try await JXLPhotosService.loadBatchWithResilience(
                    inputs,
                    loader: loader
                ) { [weak self] picked in
                    let inspectedLarge = await Task.detached(priority: .userInitiated) {
                        JXLLargePhotoRule.inspectLargePhoto(at: picked.stagedFileURL)
                    }.value
                    await MainActor.run {
                        guard let self else { return }
                        if remainingToDecrement > 0 {
                            remainingToDecrement -= 1
                            self.readingCount = max(0, self.readingCount - 1)
                        }
                        let single = JXLImportedFile(
                            originalFilename: picked.metadata.originalFilename,
                            stagedURL: picked.stagedFileURL,
                            byteCount: picked.byteCount,
                            sha256: picked.sha256,
                            sourceMetadata: picked.metadata
                        )
                        if self.canceledStreamingImports.contains(streamID) {
                            Self.cleanupEphemeralStaging(
                                imported: [single],
                                extraDirectories: stagingDirectory.map { [$0] } ?? [],
                                activeItems: self.queue.items
                            )
                            return
                        }

                        // Read size and quality choices live at the moment this iCloud photo arrives.
                        let liveOpts = self.currentOptions()
                        if let dims = inspectedLarge, self.shouldAskLargePhotoPrompt(for: liveOpts) {
                            if let answeredDownsize = self.streamingLargePhotoAnswers[streamID] {
                                let overrides: [String: Int?] = answeredDownsize
                                    ? [single.id: JXLLargePhotoRule.recommendedLongerSide]
                                    : [:]
                                directlyEnqueuedCount += 1
                                _ = self.queue.enqueueFiles(
                                    [single],
                                    options: liveOpts,
                                    perFileLongerSide: overrides,
                                    autoStart: autoStart,
                                    fromStreamedImport: true
                                )
                                return
                            }
                            let candidate = JXLLargePhotoCandidate(id: single.id, width: dims.width, height: dims.height)
                            let dir = single.stagedURL.deletingLastPathComponent()
                            if let existing = self.pendingLargePhotoPrompt,
                               case .streamingPickerFiles(let prevFiles, let existingStreamID, let prevDirs) = existing.batch,
                               existingStreamID == streamID {
                                let combinedFiles = prevFiles + [single]
                                let combinedDirs = Array(Set(prevDirs + [dir]))
                                let combinedCandidates = existing.candidates + [candidate]
                                if let updatedPrompt = JXLLargePhotoPrompt(
                                    id: existing.id,
                                    candidates: combinedCandidates,
                                    batch: .streamingPickerFiles(combinedFiles, streamID: streamID, ephemeralDirectories: combinedDirs),
                                    baseOptions: liveOpts
                                ) {
                                    self.pendingLargePhotoPrompt = updatedPrompt
                                    return
                                }
                            } else if self.pendingLargePhotoPrompt == nil,
                                      let prompt = JXLLargePhotoPrompt(
                                          candidates: [candidate],
                                          batch: .streamingPickerFiles([single], streamID: streamID, ephemeralDirectories: [dir]),
                                          baseOptions: liveOpts
                                      ) {
                                self.pendingLargePhotoAutoStart = autoStart
                                self.pendingLargePhotoPrompt = prompt
                                return
                            }
                        }

                        directlyEnqueuedCount += 1
                        _ = self.queue.enqueueFiles([single], options: liveOpts, autoStart: autoStart, fromStreamedImport: true)
                        self.syncScreenAwakeState(queueIsRunning: self.queue.isRunning, queueItems: self.queue.items)
                    }
                }

                guard let self else { return report }
                if report.loaded.isEmpty {
                    if let stagingDirectory {
                        try? FileManager.default.removeItem(at: stagingDirectory)
                    }
                    let reason = report.firstFailureMessage ?? "Could not read selected photos."
                    self.statusMessage = "Photo import failed: \(reason)"
                    self.problem = self.statusMessage
                } else if !self.canceledStreamingImports.contains(streamID) {
                    if self.pendingLargePhotoPrompt == nil {
                        self.statusMessage = "Queued \(report.loaded.count) photo(s)."
                    }
                    if report.failedCount > 0, let reason = report.firstFailureMessage {
                        self.statusMessage = "Queued \(JXLWords.photos(report.loaded.count)). \(JXLWords.photos(report.failedCount)) skipped."
                        self.problem = "\(JXLWords.photos(report.failedCount)) could not be read: \(reason)"
                    }
                }
                return report
            } catch is CancellationError {
                self?.statusMessage = "Canceled."
                return JXLPhotoBatchLoadReport(loaded: [], failedCount: inputs.count, firstFailureMessage: nil)
            } catch {
                let reason = JXLPhotosService.describePhotoLoadError(error)
                self?.statusMessage = "Photo import failed: \(reason)"
                self?.problem = self?.statusMessage
                return JXLPhotoBatchLoadReport(loaded: [], failedCount: inputs.count, firstFailureMessage: reason)
            }
        }
    }

    public func handleImportedURLs(_ urls: [URL]) {
        guard !urls.isEmpty else { return }
        do {
            // If a single `.jxl` file was opened directly, preview and inspect it via `JXLEngine`.
            if urls.count == 1, urls[0].pathExtension.lowercased() == "jxl" {
                let url = urls[0]
                let data = try JXLSecurityScopeGate.withAccess(to: url) {
                    try JXLFilesService.coordinateReading(at: url) { coordinatedURL in
                        try Data(contentsOf: coordinatedURL)
                    }
                }
                openJPEGXLViewer(data: data, filename: url.lastPathComponent)
                return
            }

            let imported = try JXLFilesService.importSecurityScopedURLs(urls)
            if imported.isEmpty {
                statusMessage = "No supported images found in selection."
                problem = statusMessage
                return
            }
            let dirs = Array(Set(imported.map { $0.stagedURL.deletingLastPathComponent() }))
            _ = submitImportedFiles(imported, ephemeralDirectories: dirs, options: currentOptions(), autoStart: true)
        } catch {
            guard !JXLUserErrorFormatter.isUserCanceled(error) else { return }
            let normalized = JXLDiskSpace.normalizeWriteError(error)
            statusMessage = JXLDiskSpace.isOutOfSpaceError(normalized)
                ? JXLDiskSpace.outOfSpaceMessage
                : "File import failed: \(JXLUserErrorFormatter.plainMessage(for: normalized))"
            problem = statusMessage
        }
    }

    /// Off-main-actor Files / URL / drag-and-drop import so folder coordination and disk copies never block UI interaction.
    public func handleImportedURLsAsync(_ urls: [URL]) async {
        guard !urls.isEmpty else { return }
        let outerLease = JXLSecurityScopeGate.acquire(urls)
        defer { outerLease.release() }
        if urls.count == 1, urls[0].pathExtension.lowercased() == "jxl" {
            let url = urls[0]
            do {
                let data = try await Task.detached(priority: .userInitiated) {
                    try JXLSecurityScopeGate.withAccess(to: url) {
                        try JXLFilesService.coordinateReading(at: url) { coordinatedURL in
                            try Data(contentsOf: coordinatedURL)
                        }
                    }
                }.value
                openJPEGXLViewer(data: data, filename: url.lastPathComponent)
            } catch {
                guard !JXLUserErrorFormatter.isUserCanceled(error) else { return }
                let normalized = JXLDiskSpace.normalizeWriteError(error)
                statusMessage = JXLDiskSpace.isOutOfSpaceError(normalized)
                    ? JXLDiskSpace.outOfSpaceMessage
                    : "File import failed: \(JXLUserErrorFormatter.plainMessage(for: normalized))"
                problem = statusMessage
            }
            return
        }

        let hasDir = urls.contains { (try? $0.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true }
        if hasDir { activeImportDirectoryDepth += 1 }
        readingCount += urls.count
        activeImportBatchSize = max(activeImportBatchSize, readingCount)
        syncScreenAwakeState(queueIsRunning: queue.isRunning, queueItems: queue.items)
        defer {
            if hasDir { activeImportDirectoryDepth = max(0, activeImportDirectoryDepth - 1) }
            readingCount = max(0, readingCount - urls.count)
            syncScreenAwakeState(queueIsRunning: queue.isRunning, queueItems: queue.items)
        }
        let opts = currentOptions()
        do {
            let imported = try await Task.detached(priority: .userInitiated) {
                try JXLFilesService.importSecurityScopedURLs(urls)
            }.value
            if imported.isEmpty {
                statusMessage = "No supported images found in selection."
                problem = statusMessage
                return
            }
            let dirs = Array(Set(imported.map { $0.stagedURL.deletingLastPathComponent() }))
            _ = await submitImportedFilesAsync(imported, ephemeralDirectories: dirs, options: opts, autoStart: true)
        } catch {
            guard !JXLUserErrorFormatter.isUserCanceled(error) else { return }
            let normalized = JXLDiskSpace.normalizeWriteError(error)
            statusMessage = JXLDiskSpace.isOutOfSpaceError(normalized)
                ? JXLDiskSpace.outOfSpaceMessage
                : "File import failed: \(JXLUserErrorFormatter.plainMessage(for: normalized))"
            problem = statusMessage
        }
    }

    nonisolated public static func normalizedPNGData(for image: UIImage) -> Data? {
        JXLNormalizedPNG.pngData(for: image)
    }

    public func stagePasteboardImages() -> [URL] {
        guard let images = UIPasteboard.general.images, !images.isEmpty else { return [] }
        return stageUIImages(images, prefix: "Pasted")
    }

    public func stagePasteboardImagesAsync() async -> [URL] {
        guard let images = UIPasteboard.general.images, !images.isEmpty else { return [] }
        return await stageUIImagesAsync(images, prefix: "Pasted")
    }

    public func stageUIImages(_ images: [UIImage], prefix: String = "Image") -> [URL] {
        guard !images.isEmpty else { return [] }
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("app.jpegxl.paste-\(UUID().uuidString.lowercased())", isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        } catch {
            let normalized = JXLDiskSpace.normalizeWriteError(error)
            statusMessage = JXLUserErrorFormatter.plainMessage(for: normalized)
            problem = statusMessage
            return []
        }
        var urls: [URL] = []
        for (idx, img) in images.enumerated() {
            guard let png = Self.normalizedPNGData(for: img) else { continue }
            let name = images.count == 1 ? "\(prefix).png" : "\(prefix)-\(idx + 1).png"
            let dst = dir.appendingPathComponent(name, isDirectory: false)
            do {
                try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(png.count), at: dir)
                try png.write(to: dst, options: .atomic)
                urls.append(dst)
            } catch {
                try? FileManager.default.removeItem(at: dir)
                let normalized = JXLDiskSpace.normalizeWriteError(error)
                statusMessage = JXLDiskSpace.isOutOfSpaceError(normalized)
                    ? JXLDiskSpace.outOfSpaceMessage
                    : JXLUserErrorFormatter.plainMessage(for: normalized)
                problem = statusMessage
                return []
            }
        }
        if urls.isEmpty {
            try? FileManager.default.removeItem(at: dir)
        }
        return urls
    }

    public func stageUIImagesAsync(_ images: [UIImage], prefix: String = "Image") async -> [URL] {
        guard !images.isEmpty else { return [] }
        let outcome = await Task.detached(priority: .userInitiated) { () -> Result<[URL], Error> in
            let dir = FileManager.default.temporaryDirectory
                .appendingPathComponent("app.jpegxl.paste-\(UUID().uuidString.lowercased())", isDirectory: true)
            do {
                try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            } catch {
                return .failure(JXLDiskSpace.normalizeWriteError(error))
            }
            var urls: [URL] = []
            for (idx, img) in images.enumerated() {
                guard let png = Self.normalizedPNGData(for: img) else { continue }
                let name = images.count == 1 ? "\(prefix).png" : "\(prefix)-\(idx + 1).png"
                let dst = dir.appendingPathComponent(name, isDirectory: false)
                do {
                    try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(png.count), at: dir)
                    try png.write(to: dst, options: .atomic)
                    urls.append(dst)
                } catch {
                    try? FileManager.default.removeItem(at: dir)
                    return .failure(JXLDiskSpace.normalizeWriteError(error))
                }
            }
            if urls.isEmpty {
                try? FileManager.default.removeItem(at: dir)
            }
            return .success(urls)
        }.value

        switch outcome {
        case .success(let urls):
            return urls
        case .failure(let error):
            let normalized = JXLDiskSpace.normalizeWriteError(error)
            statusMessage = JXLDiskSpace.isOutOfSpaceError(normalized)
                ? JXLDiskSpace.outOfSpaceMessage
                : JXLUserErrorFormatter.plainMessage(for: normalized)
            problem = statusMessage
            return []
        }
    }

    public func openJPEGXLViewer(data: Data, filename: String) {
        statusMessage = "Decoding \(filename)..."
        openedJXLData = data
        openedJXLFilename = filename
        Task {
            do {
                let hdr = try await engine.inspect(data)
                let viewed = await JXLMediaViewerLoader.loadJPEGXLData(data, engine: engine)
                decodedHeaderInfo = hdr
                decodedViewedMedia = viewed
                if let viewed {
                    decodedPreviewImage = viewed.primaryImage
                } else {
                    let decoded = try await engine.decode(data)
                    decodedPreviewImage = decoded.makeUIImage() ?? UIImage(data: data)
                }
                statusMessage = "Opened \(filename) (\(hdr.width)x\(hdr.height), \(hdr.bitDepth)-bit)."
            } catch {
                guard !JXLUserErrorFormatter.isUserCanceled(error) else { return }
                statusMessage = "Decode failed: \(JXLUserErrorFormatter.plainMessage(for: error))"
                problem = statusMessage
            }
        }
    }

    public func dismissJPEGXLViewer() {
        decodedPreviewImage = nil
        decodedHeaderInfo = nil
        decodedViewedMedia = nil
        openedJXLData = nil
    }

    public func restoreFromOpenedJXL() {
        guard let jxlData = openedJXLData else { return }
        let originalName = openedJXLFilename
        let stem = JXLWords.name(originalName)
        let hasJPEG = decodedHeaderInfo?.hasJPEGReconstruction == true
        Task {
            do {
                let doc: JXLFileDocument
                let outName: String
                let outType: UTType
                if hasJPEG {
                    let restored = try await engine.restoreJPEG(jxlData)
                    doc = JXLFileDocument(data: restored)
                    outName = "\(JXLSharedContainer.sanitizeFilename(stem)).jpg"
                    outType = .jpeg
                } else {
                    let decoded = try await engine.decode(jxlData)
                    let png = try await Task.detached(priority: .userInitiated) {
                        try JXLZipArchive.encodePNGData(from: decoded)
                    }.value
                    doc = JXLFileDocument(data: png)
                    outName = "\(JXLSharedContainer.sanitizeFilename(stem)).png"
                    outType = .png
                }
                dismissJPEGXLViewer()
                pendingFilesExportItemIDs = []
                exportDocument = doc
                exportFilename = outName
                exportContentType = outType
                // Let the viewer sheet finish dismissing so UIKit never drops the `.fileExporter` presentation.
                try? await Task.sleep(for: .milliseconds(220))
                isPresentingFileExporter = true
            } catch {
                guard !JXLUserErrorFormatter.isUserCanceled(error) else { return }
                problem = "Could not restore \(originalName): \(JXLUserErrorFormatter.plainMessage(for: error))"
            }
        }
    }

    public func saveCompletedItemToPhotos(_ item: JXLQueueItem) {
        Task { _ = await saveToPhotos(item) }
    }

    /// The same save, awaited: true once the file is in Photos, so a screen confirms only what happened.
    @discardableResult
    public func saveToPhotos(_ item: JXLQueueItem) async -> Bool {
        if let existing = item.savedToPhotosAssetIdentifier, !existing.isEmpty {
            statusMessage = "Saved \(item.effectiveOutputFilename) to Photos."
            return true
        }
        guard let path = item.outputFilePath else { return false }
        do {
            let fileURL = URL(fileURLWithPath: path)
            let createdID = try await JXLPhotosService.saveJPEGXLFileToPhotoLibrary(
                fileURL: fileURL,
                preferredFilename: item.effectiveOutputFilename,
                metadata: item.resolvedAssetMetadata,
                removeLocation: item.options.removeLocation
            )
            queue.markSavedToPhotos(id: item.id, assetIdentifier: createdID)
            statusMessage = "Saved \(item.effectiveOutputFilename) to Photos."
            return true
        } catch {
            if JXLUserErrorFormatter.isUserCanceled(error) {
                return false
            }
            statusMessage = "Save to Photos failed: \(JXLUserErrorFormatter.plainMessage(for: error))"
            problem = statusMessage
            return false
        }
    }

    @discardableResult
    public func saveAllCompletedToPhotos() async -> Int {
        let ready = queue.items.filter {
            $0.state == .completed && $0.outputFilePath != nil && $0.savedToPhotosAssetIdentifier == nil
        }
        guard !ready.isEmpty, !isSavingAll else { return 0 }
        isSavingAll = true

        var savedPairs: [(id: String, assetIdentifier: String)] = []
        savedPairs.reserveCapacity(ready.count)
        var failureMessage: String?

        for item in ready {
            guard let path = item.outputFilePath else { continue }
            do {
                let fileURL = URL(fileURLWithPath: path)
                let createdID = try await JXLPhotosService.saveJPEGXLFileToPhotoLibrary(
                    fileURL: fileURL,
                    preferredFilename: item.effectiveOutputFilename,
                    metadata: item.resolvedAssetMetadata,
                    removeLocation: item.options.removeLocation
                )
                JXLAutoAppSavedRegistry.shared.record(createdID)
                savedPairs.append((id: item.id, assetIdentifier: createdID))
            } catch {
                if !JXLUserErrorFormatter.isUserCanceled(error) {
                    failureMessage = "Save to Photos failed: \(JXLUserErrorFormatter.plainMessage(for: error))"
                }
                break
            }
        }

        if !savedPairs.isEmpty {
            queue.markSavedToPhotosBatch(savedPairs)
        }
        isSavingAll = false
        if let failureMessage {
            statusMessage = failureMessage
            problem = failureMessage
        } else if !savedPairs.isEmpty {
            statusMessage = "Saved \(JXLWords.photos(savedPairs.count)) to Photos."
        }
        return savedPairs.count
    }

    private var pendingFilesExportItemIDs: [String] = []

    public func prepareFilesExport(for item: JXLQueueItem) {
        guard let path = item.outputFilePath else { return }
        let fileURL = URL(fileURLWithPath: path)
        guard FileManager.default.fileExists(atPath: fileURL.path) else { return }
        cleanupTemporaryExportZip()
        pendingFilesExportItemIDs = [item.id]
        exportDocument = JXLFileDocument(fileURL: fileURL)
        exportFilename = item.effectiveOutputFilename
        exportContentType = JXLFilesService.contentType(forExtension: item.outputExtension)
        isPresentingFileExporter = true
    }

    public func completeFilesExport(succeeded: Bool) {
        let exportedIDs = pendingFilesExportItemIDs
        pendingFilesExportItemIDs = []
        cleanupTemporaryExportZip()
        if succeeded, !exportedIDs.isEmpty {
            queue.markExportedToFiles(ids: exportedIDs)
        }
    }

    @discardableResult
    public func requestClearFinished() -> Bool {
        let unsavedCount = queue.unsavedCompletedCount
        if unsavedCount > 0 {
            pendingUnsavedClearCount = unsavedCount
            return false
        }
        pendingUnsavedClearCount = nil
        queue.clearFinished()
        return true
    }

    public func confirmClearFinished() {
        pendingUnsavedClearCount = nil
        queue.clearFinished()
    }

    public func cancelClearFinished() {
        pendingUnsavedClearCount = nil
    }

    private var temporaryExportZipURL: URL? { didSet { syncProtectedSessionPaths() } }

    public var hasTemporaryExportZipForTesting: Bool {
        guard let url = temporaryExportZipURL else { return false }
        return FileManager.default.fileExists(atPath: url.path)
    }

    public func cleanupTemporaryExportZip() {
        if let oldZip = temporaryExportZipURL {
            try? FileManager.default.removeItem(at: oldZip)
            temporaryExportZipURL = nil
        }
    }

    public func prepareAllFilesZipExport() {
        let ready = queue.items.filter { $0.state == .completed && $0.outputFilePath != nil }
        guard !ready.isEmpty else { return }
        do {
            cleanupTemporaryExportZip()
            var includedIDs: [String] = []
            let fileEntries: [JXLZipArchive.FileEntry] = ready.compactMap { item in
                guard let path = item.outputFilePath else { return nil }
                let url = URL(fileURLWithPath: path)
                guard FileManager.default.fileExists(atPath: url.path) else { return nil }
                includedIDs.append(item.id)
                return JXLZipArchive.FileEntry(name: item.effectiveOutputFilename, fileURL: url)
            }
            guard !fileEntries.isEmpty else { return }
            let zipURL = FileManager.default.temporaryDirectory
                .appendingPathComponent("app.jpegxl.export-\(UUID().uuidString.lowercased()).zip", isDirectory: false)
            try JXLZipArchive.writeZipFile(fileEntries: fileEntries, to: zipURL)
            temporaryExportZipURL = zipURL
            pendingFilesExportItemIDs = includedIDs
            exportDocument = JXLFileDocument(fileURL: zipURL)
            exportFilename = "rapier-jxl.zip"
            exportContentType = .zip
            isPresentingFileExporter = true
        } catch {
            problem = "Could not create archive: \(JXLUserErrorFormatter.plainMessage(for: error))"
        }
    }

    public func prepareAllFilesZipExportAsync() async {
        let ready = queue.items.filter { $0.state == .completed && $0.outputFilePath != nil }
        guard !ready.isEmpty else { return }
        cleanupTemporaryExportZip()
        var includedIDs: [String] = []
        let fileEntries: [JXLZipArchive.FileEntry] = ready.compactMap { item in
            guard let path = item.outputFilePath else { return nil }
            let url = URL(fileURLWithPath: path)
            guard FileManager.default.fileExists(atPath: url.path) else { return nil }
            includedIDs.append(item.id)
            return JXLZipArchive.FileEntry(name: item.effectiveOutputFilename, fileURL: url)
        }
        guard !fileEntries.isEmpty else { return }
        let zipURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("app.jpegxl.export-\(UUID().uuidString.lowercased()).zip", isDirectory: false)
        do {
            try await Task.detached(priority: .userInitiated) {
                try JXLZipArchive.writeZipFile(fileEntries: fileEntries, to: zipURL)
            }.value
            temporaryExportZipURL = zipURL
            pendingFilesExportItemIDs = includedIDs
            exportDocument = JXLFileDocument(fileURL: zipURL)
            exportFilename = "rapier-jxl.zip"
            exportContentType = .zip
            isPresentingFileExporter = true
        } catch {
            try? FileManager.default.removeItem(at: zipURL)
            guard !JXLUserErrorFormatter.isUserCanceled(error) else { return }
            problem = "Could not create archive: \(JXLUserErrorFormatter.plainMessage(for: error))"
        }
    }

    public func restoreOriginalJPEG(for item: JXLQueueItem) {
        guard let path = item.outputFilePath else { return }
        let fileURL = URL(fileURLWithPath: path)
        let stem = item.displayStem
        let itemID = item.id
        Task {
            do {
                let jxlData = try await Task.detached(priority: .userInitiated) {
                    try Data(contentsOf: fileURL)
                }.value
                let restored = try await engine.restoreJPEG(jxlData)
                cleanupTemporaryExportZip()
                pendingFilesExportItemIDs = [itemID]
                exportDocument = JXLFileDocument(data: restored)
                exportFilename = "\(JXLSharedContainer.sanitizeFilename(stem)).jpg"
                exportContentType = .jpeg
                isPresentingFileExporter = true
            } catch {
                guard !JXLUserErrorFormatter.isUserCanceled(error) else { return }
                problem = "Could not restore original JPEG: \(JXLUserErrorFormatter.plainMessage(for: error))"
            }
        }
    }
}
