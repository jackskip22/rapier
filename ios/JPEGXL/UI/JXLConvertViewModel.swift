// SPDX-License-Identifier: MIT
import Foundation
import Observation
import Photos
import PhotosUI
import SwiftUI
import Synchronization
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

private final class JXLIdleTimerCleanupSlot: Sendable {
    struct State: Sendable {
        var isDisabled = false
        var setter: (@Sendable (Bool) -> Void)?
    }

    private let lock: Mutex<State>

    init(setter: (@Sendable (Bool) -> Void)?) {
        self.lock = Mutex(State(isDisabled: false, setter: setter))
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
@Observable
public final class JXLConvertViewModel {
    public var quality: Double = 90
    public var effort: Int = 7
    public var exactLossless: Bool = false
    public var keepJPEGExactBytes: Bool = true
    public var progressive: Bool = false
    public var sizeLimitEnabled: Bool = false
    public var sizeLimitChoice: JXLSizeLimitChoice = .defaultChoice
    public var sizeLimitBytes: Int = JXLSizeLimitChoice.defaultChoice.rawValue

    public var sizeLimitLabel: String {
        JXLByteLimitParser.format(sizeLimitBytes)
    }
    public var longerSide: JXLLongerSideChoice = .original
    public var removeLocation: Bool = false
    public private(set) var fileIntoJPEGXLAlbum: Bool = JXLPhotosAlbum.isOn()
    public var downsizeLargeImages: Bool = true
    public private(set) var convertNewPictures: Bool = false
    public private(set) var includeCameraPhotos: Bool = false
    public private(set) var deleteVerifiedOriginals: Bool = false
    public private(set) var keepScreenAwake: Bool = false
    public private(set) var isKeepingScreenAwake: Bool = false
    public var autoSummary: JXLAutoConversionSummary {
        autoConverter?.summary ?? JXLAutoConversionSummary()
    }
    public private(set) var smallerQuality: Int = 90

    public var convertsSavedPicturesAndScreenshots: Bool {
        convertNewPictures
    }

    public var convertsCameraPhotos: Bool {
        convertNewPictures && includeCameraPhotos
    }

    public var statusMessage: String = String(localized: "Ready")
    public var decodedPreviewImage: UIImage?
    public var decodedHeaderInfo: JXLHeaderInfo?
    public var openedJXLData: Data?
    public var openedJXLFilename: String = "Image.jxl"
    public var decodedViewedMedia: JXLViewedMedia?
    public var exportDocument: JXLFileDocument?
    public var exportFilename: String = "Converted.jxl"
    public var exportContentType: UTType = JXLUTType.jpegXL
    public var isPresentingFileExporter: Bool = false
    public private(set) var isSavingAll: Bool = false
    public private(set) var readingCount: Int = 0
    public var problem: String?
    public var pendingLargePhotoPrompt: JXLLargePhotoPrompt?
    @ObservationIgnored private var largePhotoPrompts: [(prompt: JXLLargePhotoPrompt, autoStart: Bool)] = [] { didSet { syncProtectedSessionPaths() } }
    public var pendingUnsavedClearCount: Int?

    public let queue: JXLConversionQueue
    public let autoConverter: JXLAutoPhotoConverter?
    private let engine: JXLEngineProtocol
    private let preferencesDefaults: UserDefaults?
    @ObservationIgnored private var suppressPersistence = false
    private let idleTimerSlot: JXLIdleTimerCleanupSlot
    private let sessionProtectionID = UUID()
    @ObservationIgnored private var isSceneInBackground = false
    @ObservationIgnored private var activeImportBatchSize = 0
    @ObservationIgnored private var activeImportDirectoryDepth = 0
    @ObservationIgnored private var streamingLargePhotoAnswers: [UUID: Bool] = [:]
    @ObservationIgnored private var activeStreamingImportIDs: Set<UUID> = []
    @ObservationIgnored private var activeStreamingImportTasks: [UUID: Task<JXLPhotoBatchLoadReport, Never>] = [:]
    @ObservationIgnored private var activeFileImportTasks: [UUID: Task<JXLFilesService.ImportReport, any Error>] = [:]
    @ObservationIgnored private var remainingReadingByStream: [UUID: Int] = [:]
    @ObservationIgnored private var canceledStreamingImports: Set<UUID> = []
    @ObservationIgnored private var activeFileImportIDs: Set<UUID> = []
    @ObservationIgnored private var remainingReadingByFileImport: [UUID: Int] = [:]
    @ObservationIgnored private var canceledFileImportIDs: Set<UUID> = []
    @ObservationIgnored private var viewerLoadTask: Task<Void, Never>?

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

        #if DEBUG
        let launch = JXLTestEnvironment.current.launch
        let isUnitTest = NSClassFromString("XCTestCase") != nil && !launch.isConfigured
        #else
        let isUnitTest = false
        #endif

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
            #if DEBUG
            if launch.resetPreferences {
                JXLConverterPreferences.reset(in: defaults)
                JXLPhotosAlbum.setOn(false, defaults)
                self.autoConverter?.resetState()
                JXLAutoAppSavedRegistry.shared.reset()
                self.queue.stop()
                self.queue.clearFinished()
            }
            #endif
            let stored = JXLConverterPreferences.load(from: defaults)
            applyLoadedPreferences(stored)
        }

        #if DEBUG
        if let sampleEffort = launch.sampleEffort {
            setEffort(sampleEffort, persist: false)
        }
        #endif

        if let notice = queue.backgroundStopNotice {
            statusMessage = notice
        }
        let previousStateHook = queue.onStateDidChange
        queue.onStateDidChange = { [weak self] in
            previousStateHook?()
            guard let self else { return }
            self.syncScreenAwakeState(queueIsRunning: self.queue.isRunning, queueItems: self.queue.items)
        }
        let previousNoticeHook = queue.onBackgroundStopNotice
        queue.onBackgroundStopNotice = { [weak self] notice in
            previousNoticeHook?(notice)
            self?.statusMessage = notice
        }
        queue.onDidStop = { [weak self] in
            guard let self else { return }
            if !self.activeStreamingImportIDs.isEmpty || !self.activeFileImportIDs.isEmpty { self.cancelActiveImports() }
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
        for (prompt, _) in largePhotoPrompts {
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

    public var qualityChoice: JXLQualityChoice {
        exactLossless ? .lossless : JXLQualityChoice.nearestSmaller(to: Int(quality.rounded()))
    }

    public var qualityNumber: Int {
        qualityChoice.rawValue
    }

    public var advancedSummary: String? {
        var parts: [String] = []
        if !exactLossless && qualityChoice != .high {
            parts.append(qualityChoice.label)
        }
        if effort != 7 {
            parts.append(String(localized: "Effort \(effort)"))
        }
        if !exactLossless && sizeLimitEnabled {
            parts.append(sizeLimitLabel)
        }
        if !exactLossless && longerSide != .original {
            parts.append("\(longerSide.rawValue) px")
        }
        if removeLocation {
            parts.append(String(localized: "No location"))
        }
        if progressive {
            parts.append(String(localized: "Progressive"))
        }
        if convertNewPictures {
            parts.append(String(localized: "Auto"))
        }
        return parts.isEmpty ? nil : parts.joined(separator: " \u{00B7} ")
    }

    func selectMode(_ mode: JXLConvertMode, persist: Bool = true) {
        switch mode {
        case .exact:
            exactLossless = true
            keepJPEGExactBytes = true
            quality = Double(JXLQualityChoice.lossless.rawValue)
        case .smaller:
            let smaller = JXLQualityChoice.nearestSmaller(to: smallerQuality)
            smallerQuality = smaller.rawValue
            exactLossless = false
            keepJPEGExactBytes = false
            quality = Double(smaller.rawValue)
        }
        if persist { persistPreferences() }
    }

    public func setQualityChoice(_ choice: JXLQualityChoice, persist: Bool = true) {
        switch choice {
        case .lossless:
            exactLossless = true
            keepJPEGExactBytes = true
            quality = Double(choice.rawValue)
        case .high, .veryHigh:
            smallerQuality = choice.rawValue
            exactLossless = false
            keepJPEGExactBytes = false
            quality = Double(choice.rawValue)
        }
        if persist { persistPreferences() }
    }

    public func setQualityNumber(_ value: Int, persist: Bool = true) {
        setQualityChoice(JXLQualityChoice.nearest(to: value), persist: persist)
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
        sizeLimitBytes = choice.rawValue
        if persist { persistPreferences() }
    }

    public func setSizeLimitBytes(_ bytes: Int, persist: Bool = true) {
        let clamped = JXLByteLimitParser.clamp(bytes)
        sizeLimitBytes = clamped
        sizeLimitChoice = JXLSizeLimitChoice(rawValue: clamped) ?? JXLSizeLimitChoice.nearest(to: clamped)
        if persist { persistPreferences() }
    }

    @discardableResult
    public func applyTypedSizeLimit(_ words: String, persist: Bool = true) -> Bool {
        guard let parsed = JXLByteLimitParser.parse(words) else {
            return false
        }
        if parsed == 0 {
            sizeLimitEnabled = false
            if persist { persistPreferences() }
            return true
        }
        sizeLimitEnabled = true
        setSizeLimitBytes(parsed, persist: persist)
        return true
    }

    public func setLongerSide(_ choice: JXLLongerSideChoice, persist: Bool = true) {
        longerSide = choice
        if persist { persistPreferences() }
    }

    public func setFileIntoJPEGXLAlbum(_ on: Bool) async {
        guard on else {
            fileIntoJPEGXLAlbum = false
            JXLPhotosAlbum.setOn(false)
            return
        }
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

    public func setConvertNewPictures(_ enabled: Bool, persist: Bool = true) {
        guard convertNewPictures != enabled else { return }
        convertNewPictures = enabled
        if persist { persistPreferences() }
        if let converter = autoConverter {
            Task { @MainActor in
                await converter.handleConvertNewPicturesChanged(isEnabled: enabled)
                if enabled, self.convertNewPictures, !converter.hasPhotoLibraryAccess {
                    self.convertNewPictures = false
                    if persist { self.persistPreferences() }
                    self.problem = String(localized: "Allow full Photos access in Settings to convert new pictures.")
                    await converter.handleConvertNewPicturesChanged(isEnabled: false)
                }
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
        sizeLimitBytes = JXLSizeLimitChoice.defaultChoice.rawValue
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
            keepScreenAwake: keepScreenAwake,
            sizeLimitBytes: sizeLimitBytes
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
        sizeLimitBytes = stored.sizeLimitBytes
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
            maxBytes: sizeLimitEnabled && !isExact ? sizeLimitBytes : nil,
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
                askAboutLargePhotos(prompt, autoStart: autoStart)
                return true
            }
        }
        _ = queue.enqueueFiles(imported, options: opts, autoStart: autoStart)
        statusMessage = String(localized: "Queued \(imported.count) files.")
        return false
    }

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
                askAboutLargePhotos(prompt, autoStart: autoStart)
                return true
            }
        }
        _ = queue.enqueueFiles(imported, options: opts, autoStart: autoStart)
        statusMessage = String(localized: "Queued \(imported.count) files.")
        return false
    }

    public func hasReconvertableSource(for ids: [String]) -> Bool {
        guard !ids.isEmpty else { return false }
        let available = queue.reconvertableIDs(from: ids)
        if available.isEmpty {
            reportMissingReconvertSources(requested: ids.count, queued: 0)
            return false
        }
        return true
    }

    private func reportMissingReconvertSources(requested: Int, queued: Int) {
        guard requested > 0, queued < requested else { return }
        let missing = requested - queued
        let message: String
        if queued == 0 {
            message = requested == 1
                ? String(localized: "The original file is no longer available to convert again.")
                : String(localized: "The original files are no longer available to convert again.")
        } else {
            message = String(localized: "\(missing) photos could not be converted again because the original file is no longer available.")
        }
        statusMessage = message
        problem = message
    }

    @discardableResult
    public func submitReconvert(ids: [String], options: JXLEncodeOptions? = nil) -> Bool {
        guard !ids.isEmpty else { return false }
        let opts = options ?? currentOptions()
        if shouldAskLargePhotoPrompt(for: opts) {
            let idSet = Set(ids)
            var candidates: [JXLLargePhotoCandidate] = []
            for item in queue.items where idSet.contains(item.id) && item.convertedBackExtension == nil && !item.isOpened {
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
                askAboutLargePhotos(prompt)
                return true
            }
        }
        let queued = queue.reconvert(ids: ids, options: opts)
        reportMissingReconvertSources(requested: ids.count, queued: queued)
        return false
    }

    @discardableResult
    public func submitReconvertAsync(ids: [String], options: JXLEncodeOptions? = nil) async -> Bool {
        guard !ids.isEmpty else { return false }
        let opts = options ?? currentOptions()
        if shouldAskLargePhotoPrompt(for: opts) {
            let idSet = Set(ids)
            let pairs: [(id: String, path: String)] = queue.items
                .filter { idSet.contains($0.id) && $0.convertedBackExtension == nil && !$0.isOpened }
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
                askAboutLargePhotos(prompt)
                return true
            }
        }
        let queued = queue.reconvert(ids: ids, options: opts)
        reportMissingReconvertSources(requested: ids.count, queued: queued)
        return false
    }

    private func askAboutLargePhotos(_ prompt: JXLLargePhotoPrompt, autoStart: Bool = true) {
        largePhotoPrompts.append((prompt, autoStart))
        if largePhotoPrompts.count == 1 { pendingLargePhotoPrompt = prompt }
    }

    private func takeLargePhotoPrompt() -> (prompt: JXLLargePhotoPrompt, autoStart: Bool)? {
        guard !largePhotoPrompts.isEmpty else { return nil }
        let answered = largePhotoPrompts.removeFirst()
        pendingLargePhotoPrompt = largePhotoPrompts.first?.prompt
        return answered
    }

    public func confirmPendingLargePhotoPrompt(downsize: Bool) {
        guard let (prompt, autoStart) = takeLargePhotoPrompt() else { return }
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
            statusMessage = String(localized: "Queued \(imported.count) files.")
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
            statusMessage = String(localized: "Queued \(imported.count) files.")
        case .reconvertIDs(let ids):
            let queued = queue.reconvert(
                ids: ids,
                options: prompt.baseOptions,
                perItemLongerSide: overrides
            )
            reportMissingReconvertSources(requested: ids.count, queued: queued)
        }
    }

    public func cancelPendingLargePhotoPrompt() {
        guard let (prompt, _) = takeLargePhotoPrompt() else { return }
        switch prompt.batch {
        case .importedFiles(let imported, let ephemeralDirectories):
            Self.cleanupEphemeralStaging(imported: imported, extraDirectories: ephemeralDirectories, activeItems: queue.items)
        case .streamingPickerFiles(let imported, let streamID, let ephemeralDirectories):
            canceledStreamingImports.insert(streamID)
            Self.cleanupEphemeralStaging(imported: imported, extraDirectories: ephemeralDirectories, activeItems: queue.items)
        case .reconvertIDs:
            break
        }
        statusMessage = String(localized: "Canceled.")
    }

    private static func cleanupEphemeralStaging(
        imported: [JXLImportedFile],
        extraDirectories: [URL],
        activeItems: [JXLQueueItem]
    ) {
        let activePaths = Set(activeItems.map { URL(fileURLWithPath: $0.sourceFilePath).resolvingSymlinksInPath().standardizedFileURL.path })
        let allowedRoots: Set<String> = [
            FileManager.default.temporaryDirectory.resolvingSymlinksInPath().standardizedFileURL.path,
            JXLFilesService.durableStagingRootDirectory().resolvingSymlinksInPath().standardizedFileURL.path,
        ]
        let prefixes = ["app.jpegxl.picker-", "app.jpegxl.files-in-", "app.jpegxl.paste-", "app.jpegxl.drop-"]

        var parentDirs: Set<URL> = Set(extraDirectories.map { $0.resolvingSymlinksInPath().standardizedFileURL })
        for file in imported {
            let fileURL = file.stagedURL.resolvingSymlinksInPath().standardizedFileURL
            guard !activePaths.contains(fileURL.path) else { continue }
            let parent = fileURL.deletingLastPathComponent()
            let parentName = parent.lastPathComponent
            if allowedRoots.contains(parent.deletingLastPathComponent().path),
               prefixes.contains(where: { parentName.hasPrefix($0) }) {
                try? FileManager.default.removeItem(at: fileURL)
                parentDirs.insert(parent)
            }
        }
        for dir in parentDirs {
            let name = dir.lastPathComponent
            guard allowedRoots.contains(dir.deletingLastPathComponent().path),
                  prefixes.contains(where: { name.hasPrefix($0) }) else { continue }
            if let remaining = Log.io.catching("list convert output directory", { try FileManager.default.contentsOfDirectory(atPath: dir.path) }), remaining.isEmpty {
                try? FileManager.default.removeItem(at: dir)
            }
        }
    }

    public func handlePickedPhotos(_ results: [PHPickerResult]) {
        guard !results.isEmpty else { return }
        let stagingDir = JXLFilesService.durableStagingRootDirectory()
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
        let boxed = results.map(JXLSendablePickerResult.init)
        _ = startPickedPhotoImport(boxed, stagingDirectory: stagingDir, autoStart: true) { index, box in
            try await JXLPhotosService.loadSinglePickedResult(
                box,
                index: index,
                canQueryLibrary: canQueryLibrary,
                into: stagingDir
            )
        }
    }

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
        statusMessage = String(localized: "Reading \(inputs.count) picked photos at original quality...")
        let streamID = UUID()
        remainingReadingByStream[streamID] = inputs.count
        readingCount += inputs.count
        activeImportBatchSize = max(activeImportBatchSize, readingCount)
        syncScreenAwakeState(queueIsRunning: queue.isRunning, queueItems: queue.items)
        activeStreamingImportIDs.insert(streamID)
        queue.beginStreamedBatch(expectedCount: inputs.count)
        let bgLease = JXLBackgroundDownloadLease.acquire(name: "app.jpegxl.icloud-import")

        let task = Task { @MainActor [weak self] in
            let directlyEnqueuedCount = JXLMutexBox(0)
            defer {
                bgLease.end()
                if let self {
                    if let left = self.remainingReadingByStream.removeValue(forKey: streamID), left > 0 {
                        self.readingCount = max(0, self.readingCount - left)
                    }
                    self.activeStreamingImportIDs.remove(streamID)
                    self.activeStreamingImportTasks.removeValue(forKey: streamID)
                    self.streamingLargePhotoAnswers.removeValue(forKey: streamID)
                    self.canceledStreamingImports.remove(streamID)
                    let enqueued = directlyEnqueuedCount.withLock { $0 }
                    self.queue.finishStreamedBatch(unenqueuedCount: max(0, inputs.count - enqueued))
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
                        if let left = self.remainingReadingByStream[streamID], left > 0 {
                            self.remainingReadingByStream[streamID] = left - 1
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

                        let liveOpts = self.currentOptions()
                        if let dims = inspectedLarge, self.shouldAskLargePhotoPrompt(for: liveOpts) {
                            if let answeredDownsize = self.streamingLargePhotoAnswers[streamID] {
                                let overrides: [String: Int?] = answeredDownsize
                                    ? [single.id: JXLLargePhotoRule.recommendedLongerSide]
                                    : [:]
                                directlyEnqueuedCount.withLock { $0 += 1 }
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
                            if let at = self.largePhotoPrompts.firstIndex(where: {
                                if case .streamingPickerFiles(_, let waitingID, _) = $0.prompt.batch { waitingID == streamID } else { false }
                            }), case .streamingPickerFiles(let prevFiles, _, let prevDirs) = self.largePhotoPrompts[at].prompt.batch {
                                let existing = self.largePhotoPrompts[at].prompt
                                let combinedFiles = prevFiles + [single]
                                let combinedDirs = Array(Set(prevDirs + [dir]))
                                let combinedCandidates = existing.candidates + [candidate]
                                if let updatedPrompt = JXLLargePhotoPrompt(
                                    id: existing.id,
                                    candidates: combinedCandidates,
                                    batch: .streamingPickerFiles(combinedFiles, streamID: streamID, ephemeralDirectories: combinedDirs),
                                    baseOptions: liveOpts
                                ) {
                                    self.largePhotoPrompts[at].prompt = updatedPrompt
                                    if at == 0 { self.pendingLargePhotoPrompt = updatedPrompt }
                                    return
                                }
                            } else if let prompt = JXLLargePhotoPrompt(
                                          candidates: [candidate],
                                          batch: .streamingPickerFiles([single], streamID: streamID, ephemeralDirectories: [dir]),
                                          baseOptions: liveOpts
                                      ) {
                                self.askAboutLargePhotos(prompt, autoStart: autoStart)
                                return
                            }
                        }

                        directlyEnqueuedCount.withLock { $0 += 1 }
                        _ = self.queue.enqueueFiles([single], options: liveOpts, autoStart: autoStart, fromStreamedImport: true)
                        self.syncScreenAwakeState(queueIsRunning: self.queue.isRunning, queueItems: self.queue.items)
                    }
                }

                guard let self else { return report }
                if self.canceledStreamingImports.contains(streamID) {
                    let loadedFiles = report.loaded.map {
                        JXLImportedFile(
                            originalFilename: $0.metadata.originalFilename,
                            stagedURL: $0.stagedFileURL,
                            byteCount: $0.byteCount,
                            sha256: $0.sha256,
                            sourceMetadata: $0.metadata
                        )
                    }
                    Self.cleanupEphemeralStaging(
                        imported: loadedFiles,
                        extraDirectories: stagingDirectory.map { [$0] } ?? [],
                        activeItems: self.queue.items
                    )
                    self.statusMessage = String(localized: "Canceled.")
                } else if report.loaded.isEmpty {
                    if let stagingDirectory {
                        try? FileManager.default.removeItem(at: stagingDirectory)
                    }
                    let reason = report.firstFailureMessage ?? String(localized: "Could not read selected photos.")
                    self.statusMessage = String(localized: "Photo import failed: \(reason)")
                    self.problem = self.statusMessage
                } else {
                    if self.pendingLargePhotoPrompt == nil {
                        self.statusMessage = String(localized: "Queued \(report.loaded.count) photos.")
                    }
                    if report.failedCount > 0, let reason = report.firstFailureMessage {
                        self.statusMessage = [
                            String(localized: "Queued \(report.loaded.count) photos."),
                            String(localized: "\(report.failedCount) photos skipped."),
                        ].joined(separator: " ")
                        self.problem = String(localized: "\(report.failedCount) photos could not be read: \(reason)")
                    }
                }
                return report
            } catch is CancellationError {
                if let self, let stagingDirectory {
                    Self.cleanupEphemeralStaging(imported: [], extraDirectories: [stagingDirectory], activeItems: self.queue.items)
                }
                self?.statusMessage = String(localized: "Canceled.")
                return JXLPhotoBatchLoadReport(loaded: [], failedCount: inputs.count, firstFailureMessage: nil)
            } catch {
                if self?.canceledStreamingImports.contains(streamID) == true {
                    self?.statusMessage = String(localized: "Canceled.")
                    return JXLPhotoBatchLoadReport(loaded: [], failedCount: inputs.count, firstFailureMessage: nil)
                }
                let reason = JXLPhotosService.describePhotoLoadError(error)
                self?.statusMessage = String(localized: "Photo import failed: \(reason)")
                self?.problem = self?.statusMessage
                return JXLPhotoBatchLoadReport(loaded: [], failedCount: inputs.count, firstFailureMessage: reason)
            }
        }
        activeStreamingImportTasks[streamID] = task
        return task
    }

    public func cancelActiveImports() {
        for (streamID, left) in remainingReadingByStream where left > 0 {
            readingCount = max(0, readingCount - left)
            remainingReadingByStream[streamID] = 0
        }
        for (importID, left) in remainingReadingByFileImport where left > 0 {
            readingCount = max(0, readingCount - left)
            remainingReadingByFileImport[importID] = 0
        }
        canceledStreamingImports.formUnion(activeStreamingImportIDs)
        canceledFileImportIDs.formUnion(activeFileImportIDs)
        let tasks = Array(activeStreamingImportTasks.values)
        for task in tasks {
            task.cancel()
        }
        activeFileImportTasks.values.forEach { $0.cancel() }
        statusMessage = String(localized: "Canceled.")
        syncScreenAwakeState(queueIsRunning: queue.isRunning, queueItems: queue.items)
    }

    nonisolated public static func removeTransientIntakeDirectories(_ directories: [URL]) {
        guard !directories.isEmpty else { return }
        let tempRootPath = FileManager.default.temporaryDirectory.resolvingSymlinksInPath().standardizedFileURL.path
        for dir in directories {
            let std = dir.resolvingSymlinksInPath().standardizedFileURL
            let name = std.lastPathComponent
            if std.deletingLastPathComponent().path == tempRootPath,
               (name.hasPrefix("app.jpegxl.paste-") || name.hasPrefix("app.jpegxl.drop-")) {
                try? FileManager.default.removeItem(at: std)
            }
        }
    }

    private func reportUnreadFiles(_ report: JXLFilesService.ImportReport) {
        guard report.failedCount > 0, let failure = report.firstFailure else { return }
        problem = String(localized: "\(report.failedCount) photos could not be read: \(JXLUserErrorFormatter.plainMessage(for: failure))")
    }

    public func handleImportedURLs(_ urls: [URL], ephemeralSourceDirectories: [URL] = []) {
        defer { Self.removeTransientIntakeDirectories(ephemeralSourceDirectories) }
        guard !urls.isEmpty else { return }
        do {
            if urls.count == 1, urls[0].pathExtension.lowercased() == "jxl" {
                let url = urls[0]
                let data = try JXLSecurityScopeGate.withAccess(to: url) {
                    try JXLFilesService.coordinateReading(at: url) { coordinatedURL in
                        try Data(contentsOf: coordinatedURL)
                    }
                }
                openJPEGXLViewer(data: data, filename: url.lastPathComponent, isKept: true)
                return
            }

            let report = try JXLFilesService.importReport(for: urls)
            let imported = report.files
            if imported.isEmpty {
                if let failure = report.firstFailure { throw failure }
                statusMessage = String(localized: "No supported images found in selection.")
                problem = statusMessage
                return
            }
            let dirs = Array(Set(imported.map { $0.stagedURL.deletingLastPathComponent() }))
            _ = submitImportedFiles(imported, ephemeralDirectories: dirs, options: currentOptions(), autoStart: true)
            reportUnreadFiles(report)
        } catch {
            guard !JXLUserErrorFormatter.isUserCanceled(error) else { return }
            let normalized = JXLDiskSpace.normalizeWriteError(error)
            statusMessage = JXLDiskSpace.isOutOfSpaceError(normalized)
                ? JXLDiskSpace.outOfSpaceMessage
                : String(localized: "File import failed: \(JXLUserErrorFormatter.plainMessage(for: normalized))")
            problem = statusMessage
        }
    }

    public func handleImportedURLsAsync(_ urls: [URL], ephemeralSourceDirectories: [URL] = []) async {
        defer { Self.removeTransientIntakeDirectories(ephemeralSourceDirectories) }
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
                openJPEGXLViewer(data: data, filename: url.lastPathComponent, isKept: true)
            } catch {
                guard !JXLUserErrorFormatter.isUserCanceled(error) else { return }
                let normalized = JXLDiskSpace.normalizeWriteError(error)
                statusMessage = JXLDiskSpace.isOutOfSpaceError(normalized)
                    ? JXLDiskSpace.outOfSpaceMessage
                    : String(localized: "File import failed: \(JXLUserErrorFormatter.plainMessage(for: normalized))")
                problem = statusMessage
            }
            return
        }

        let importID = UUID()
        activeFileImportIDs.insert(importID)
        remainingReadingByFileImport[importID] = urls.count
        let hasDir = urls.contains { t in Log.io.catching("read dropped directory flag", { try t.resourceValues(forKeys: [.isDirectoryKey]) })?.isDirectory == true }
        if hasDir { activeImportDirectoryDepth += 1 }
        readingCount += urls.count
        activeImportBatchSize = max(activeImportBatchSize, readingCount)
        syncScreenAwakeState(queueIsRunning: queue.isRunning, queueItems: queue.items)
        defer {
            if hasDir { activeImportDirectoryDepth = max(0, activeImportDirectoryDepth - 1) }
            if let left = remainingReadingByFileImport.removeValue(forKey: importID), left > 0 {
                readingCount = max(0, readingCount - left)
            }
            activeFileImportIDs.remove(importID)
            canceledFileImportIDs.remove(importID)
            syncScreenAwakeState(queueIsRunning: queue.isRunning, queueItems: queue.items)
        }
        let opts = currentOptions()
        do {
            let reading = Task.detached(priority: .userInitiated) {
                try JXLFilesService.importReport(for: urls)
            }
            activeFileImportTasks[importID] = reading
            defer { activeFileImportTasks.removeValue(forKey: importID) }
            let report = try await reading.value
            let imported = report.files
            if canceledFileImportIDs.contains(importID) {
                let dirs = Array(Set(imported.map { $0.stagedURL.deletingLastPathComponent() }))
                Self.cleanupEphemeralStaging(imported: imported, extraDirectories: dirs, activeItems: queue.items)
                statusMessage = String(localized: "Canceled.")
                return
            }
            if imported.isEmpty {
                if let failure = report.firstFailure { throw failure }
                statusMessage = String(localized: "No supported images found in selection.")
                problem = statusMessage
                return
            }
            let dirs = Array(Set(imported.map { $0.stagedURL.deletingLastPathComponent() }))
            _ = await submitImportedFilesAsync(imported, ephemeralDirectories: dirs, options: opts, autoStart: true)
            reportUnreadFiles(report)
        } catch {
            guard !JXLUserErrorFormatter.isUserCanceled(error) else { return }
            let normalized = JXLDiskSpace.normalizeWriteError(error)
            statusMessage = JXLDiskSpace.isOutOfSpaceError(normalized)
                ? JXLDiskSpace.outOfSpaceMessage
                : String(localized: "File import failed: \(JXLUserErrorFormatter.plainMessage(for: normalized))")
            problem = statusMessage
        }
    }

    public func stagePastedFiles() async -> [URL] {
        let staged = await JXLDropStager.stagePasteboard(allowVideo: true)
        if staged.urls.isEmpty {
            statusMessage = JXLDropStager.emptyReason(String(localized: "No image found on the clipboard."))
            problem = statusMessage
        }
        return staged.urls
    }

    public func openJPEGXLViewer(data: Data, filename: String, isKept: Bool = false) {
        viewerLoadTask?.cancel()
        statusMessage = String(localized: "Decoding \(filename)...")
        openedJXLData = data
        openedJXLFilename = filename
        viewerLoadTask = Task {
            do {
                let hdr = try await engine.inspect(data)
                if isKept { Log.io.catching("keep opened JPEG XL", { try queue.keepOpened(data, filename: filename, header: hdr) }) }
                guard !Task.isCancelled else { return }
                let viewed = await JXLMediaViewerLoader.loadJPEGXLData(data, engine: engine)
                guard !Task.isCancelled else { return }
                decodedHeaderInfo = hdr
                decodedViewedMedia = viewed
                if let viewed {
                    decodedPreviewImage = viewed.primaryImage
                } else {
                    let decoded = try await engine.decode(data)
                    guard !Task.isCancelled else { return }
                    decodedPreviewImage = decoded.makeUIImage() ?? UIImage(data: data)
                }
                statusMessage = String(localized: "Opened \(filename) (\(hdr.width)x\(hdr.height), \(hdr.bitDepth)-bit).")
            } catch {
                guard !Task.isCancelled, !JXLUserErrorFormatter.isUserCanceled(error) else { return }
                statusMessage = String(localized: "Decode failed: \(JXLUserErrorFormatter.plainMessage(for: error))")
                problem = statusMessage
            }
        }
    }

    @ObservationIgnored private var pendingExporterAfterViewerDismiss = false

    public func dismissJPEGXLViewer() {
        viewerLoadTask?.cancel()
        viewerLoadTask = nil
        decodedPreviewImage = nil
        decodedHeaderInfo = nil
        decodedViewedMedia = nil
        openedJXLData = nil
    }

    public func flushPendingExporterAfterViewerDismiss() {
        guard pendingExporterAfterViewerDismiss else { return }
        pendingExporterAfterViewerDismiss = false
        if exportDocument != nil {
            isPresentingFileExporter = true
        }
    }

    @discardableResult
    public func saveOpenedJXLToPhotos() async -> Bool {
        guard let jxlData = openedJXLData, !jxlData.isEmpty else { return false }
        let stem = JXLSharedContainer.sanitizeFilename(JXLWords.name(openedJXLFilename))
        let preferredName = "\(stem.isEmpty ? "Image" : stem).jxl"
        let tempURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("app.jpegxl.viewer-\(UUID().uuidString.lowercased()).jxl", isDirectory: false)
        defer { try? FileManager.default.removeItem(at: tempURL) }
        do {
            try await Task.detached(priority: .userInitiated) {
                try jxlData.write(to: tempURL, options: .atomic)
            }.value
            let createdID = try await JXLPhotosService.saveJPEGXLFileToPhotoLibrary(
                fileURL: tempURL,
                preferredFilename: preferredName,
                metadata: nil,
                removeLocation: false
            )
            JXLAutoAppSavedRegistry.shared.record(createdID)
            statusMessage = String(localized: "Saved \(preferredName) to Photos.")
            return true
        } catch {
            if JXLUserErrorFormatter.isUserCanceled(error) {
                return false
            }
            statusMessage = String(localized: "Save to Photos failed: \(JXLUserErrorFormatter.plainMessage(for: error))")
            problem = statusMessage
            return false
        }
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
                let wasShowingViewer = (decodedPreviewImage != nil)
                pendingFilesExportItemIDs = []
                exportDocument = doc
                exportFilename = outName
                exportContentType = outType
                if wasShowingViewer {
                    pendingExporterAfterViewerDismiss = true
                    dismissJPEGXLViewer()
                } else {
                    isPresentingFileExporter = true
                }
            } catch {
                guard !JXLUserErrorFormatter.isUserCanceled(error) else { return }
                problem = String(localized: "Could not restore \(originalName): \(JXLUserErrorFormatter.plainMessage(for: error))")
            }
        }
    }

    public func saveCompletedItemToPhotos(_ item: JXLQueueItem) {
        Task { _ = await saveToPhotos(item) }
    }

    nonisolated public static func resolveMetadataForPhotoLibrarySave(for item: JXLQueueItem) -> JXLAssetMetadata? {
        let resolved = item.resolvedAssetMetadata
        if resolved.creationDate != nil
            || resolved.location != nil
            || resolved.isFavorite
            || !resolved.albumLocalIdentifiers.isEmpty
            || resolved.localIdentifier != nil {
            return resolved
        }
        let sourceURL = URL(fileURLWithPath: item.sourceFilePath)
        if FileManager.default.fileExists(atPath: sourceURL.path),
           let embedded = JXLPhotosService.extractEmbeddedMetadata(at: sourceURL, fallbackFilename: item.effectiveOutputFilename) {
            return embedded
        }
        return resolved
    }

    @ObservationIgnored private var savingItemIDs: Set<String> = []

    private func addToPhotos(_ item: JXLQueueItem, at path: String) async throws -> String {
        let resolvedMetadata = await Task.detached(priority: .userInitiated) {
            Self.resolveMetadataForPhotoLibrarySave(for: item)
        }.value
        return try await JXLPhotosService.saveJPEGXLFileToPhotoLibrary(
            fileURL: URL(fileURLWithPath: path),
            preferredFilename: item.effectiveOutputFilename,
            metadata: resolvedMetadata,
            removeLocation: item.options.removeLocation
        )
    }

    @discardableResult
    public func saveToPhotos(_ item: JXLQueueItem) async -> Bool {
        let item = queue.items.first { $0.id == item.id } ?? item
        if let existing = item.savedToPhotosAssetIdentifier, !existing.isEmpty {
            statusMessage = String(localized: "Saved \(item.effectiveOutputFilename) to Photos.")
            return true
        }
        guard let path = item.outputFilePath, savingItemIDs.insert(item.id).inserted else { return false }
        defer { savingItemIDs.remove(item.id) }
        let lease = JXLBackgroundDownloadLease.acquire(name: "app.jpegxl.save-to-photos")
        defer { lease.end() }
        do {
            let createdID = try await addToPhotos(item, at: path)
            queue.markSavedToPhotos(id: item.id, assetIdentifier: createdID)
            statusMessage = String(localized: "Saved \(item.effectiveOutputFilename) to Photos.")
            return true
        } catch {
            if JXLUserErrorFormatter.isUserCanceled(error) {
                return false
            }
            statusMessage = String(localized: "Save to Photos failed: \(JXLUserErrorFormatter.plainMessage(for: error))")
            problem = statusMessage
            return false
        }
    }

    @discardableResult
    public func saveAllCompletedToPhotos() async -> Int {
        let ready = queue.items.filter {
            $0.state == .completed && $0.outputFilePath != nil && $0.savedToPhotosAssetIdentifier == nil
                && !savingItemIDs.contains($0.id)
        }
        guard !ready.isEmpty, !isSavingAll else { return 0 }
        isSavingAll = true
        let readyIDs = Set(ready.map(\.id))
        savingItemIDs.formUnion(readyIDs)
        let lease = JXLBackgroundDownloadLease.acquire(name: "app.jpegxl.save-to-photos")
        defer {
            savingItemIDs.subtract(readyIDs)
            isSavingAll = false
            lease.end()
        }

        var unmarked: [(id: String, assetIdentifier: String)] = []
        var lastMark = ContinuousClock.now
        var savedCount = 0
        var firstFailure: String?

        for item in ready {
            guard let path = item.outputFilePath else { continue }
            do {
                let createdID = try await addToPhotos(item, at: path)
                unmarked.append((id: item.id, assetIdentifier: createdID))
                savedCount += 1
                if ContinuousClock.now - lastMark > .seconds(2) {
                    queue.markSavedToPhotosBatch(unmarked)
                    unmarked = []
                    lastMark = .now
                }
            } catch {
                if JXLUserErrorFormatter.isUserCanceled(error) { break }
                if firstFailure == nil {
                    firstFailure = String(localized: "Save to Photos failed: \(JXLUserErrorFormatter.plainMessage(for: error))")
                }
                let code = (error as? JXLError)?.errorCode
                if code == .photosAuth || code == .diskFull { break }
            }
        }

        queue.markSavedToPhotosBatch(unmarked)
        if let firstFailure {
            statusMessage = firstFailure
            problem = firstFailure
        } else if savedCount > 0 {
            statusMessage = String(localized: "Saved \(savedCount) photos to Photos.")
        }
        return savedCount
    }

    @ObservationIgnored private var pendingFilesExportItemIDs: [String] = []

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

    @ObservationIgnored private var temporaryExportZipURL: URL? { didSet { syncProtectedSessionPaths() } }

    @ObservationIgnored private var isPreparingZip = false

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

    public func prepareAllFilesZipExportAsync() async {
        let ready = queue.items.filter { $0.state == .completed && $0.outputFilePath != nil }
        guard !ready.isEmpty, !isPreparingZip else { return }
        isPreparingZip = true
        defer { isPreparingZip = false }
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
            problem = String(localized: "Could not create archive: \(JXLUserErrorFormatter.plainMessage(for: error))")
        }
    }

    public func exportPNGFromOpenedJXL() {
        guard let jxlData = openedJXLData else { return }
        let originalName = openedJXLFilename
        let stem = JXLWords.name(originalName)
        let stripLoc = removeLocation
        Task {
            do {
                let decoded = try await engine.decode(jxlData, removeLocation: stripLoc)
                let png = try await Task.detached(priority: .userInitiated) {
                    try JXLZipArchive.encodePNGData(from: decoded)
                }.value
                let wasShowingViewer = (decodedPreviewImage != nil)
                cleanupTemporaryExportZip()
                pendingFilesExportItemIDs = []
                exportDocument = JXLFileDocument(data: png)
                let cleanStem = JXLSharedContainer.sanitizeFilename(stem)
                exportFilename = "\(cleanStem.isEmpty ? "Image" : cleanStem).png"
                exportContentType = .png
                if wasShowingViewer {
                    pendingExporterAfterViewerDismiss = true
                    dismissJPEGXLViewer()
                } else {
                    isPresentingFileExporter = true
                }
            } catch {
                guard !JXLUserErrorFormatter.isUserCanceled(error) else { return }
                problem = String(localized: "Could not save PNG for \(originalName): \(JXLUserErrorFormatter.plainMessage(for: error))")
            }
        }
    }

    public func exportLosslessPNG(for item: JXLQueueItem) {
        guard item.state == .completed,
              item.convertedBackExtension == nil,
              !item.isAnimatedItem,
              let path = item.outputFilePath else {
            return
        }
        let fileURL = URL(fileURLWithPath: path)
        let stem = JXLSharedContainer.sanitizeFilename(item.displayStem)
        let stripLoc = item.options.removeLocation
        Task {
            do {
                let jxlData = try await Task.detached(priority: .userInitiated) {
                    try Data(contentsOf: fileURL, options: .mappedIfSafe)
                }.value
                guard JXLSignature.isValidJPEGXL(jxlData) else { return }
                let decoded = try await engine.decode(jxlData, removeLocation: stripLoc)
                let png = try await Task.detached(priority: .userInitiated) {
                    try JXLZipArchive.encodePNGData(from: decoded)
                }.value
                cleanupTemporaryExportZip()
                pendingFilesExportItemIDs = []
                exportDocument = JXLFileDocument(data: png)
                exportFilename = "\(stem.isEmpty ? "Image" : stem).png"
                exportContentType = .png
                isPresentingFileExporter = true
            } catch {
                guard !JXLUserErrorFormatter.isUserCanceled(error) else { return }
                problem = String(localized: "Could not save PNG: \(JXLUserErrorFormatter.plainMessage(for: error))")
            }
        }
    }

    public func restoreOriginalJPEG(for item: JXLQueueItem) {
        guard let path = item.outputFilePath else { return }
        let fileURL = URL(fileURLWithPath: path)
        let stem = item.displayStem
        Task {
            do {
                let jxlData = try await Task.detached(priority: .userInitiated) {
                    try Data(contentsOf: fileURL)
                }.value
                let restored = try await engine.restoreJPEG(jxlData)
                cleanupTemporaryExportZip()
                pendingFilesExportItemIDs = []
                exportDocument = JXLFileDocument(data: restored)
                exportFilename = "\(JXLSharedContainer.sanitizeFilename(stem)).jpg"
                exportContentType = .jpeg
                isPresentingFileExporter = true
            } catch {
                guard !JXLUserErrorFormatter.isUserCanceled(error) else { return }
                problem = String(localized: "Could not restore original JPEG: \(JXLUserErrorFormatter.plainMessage(for: error))")
            }
        }
    }
}
