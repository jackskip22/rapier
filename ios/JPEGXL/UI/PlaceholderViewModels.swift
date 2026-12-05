// SPDX-License-Identifier: MIT
// Clean SwiftUI view models decoupling the engine, batch queue, PhotoKit/Files I/O, and Archive
// pipeline from UI layout so the app lead can replace the placeholder views without touching engine code.
import Combine
import Foundation
import Photos
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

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
    @Published public var downsizeLargeImages: Bool = true
    @Published public private(set) var smallerQuality: Int = 90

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
    @Published public var pendingLargePhotoPrompt: JXLLargePhotoPrompt?

    public let queue: JXLConversionQueue
    private let engine: JXLEngineProtocol
    private let preferencesDefaults: UserDefaults?
    private var suppressPersistence = false
    private var pendingLargePhotoAutoStart = true
    private var cancellables = Set<AnyCancellable>()

    public init(
        engine: JXLEngineProtocol = JXLEngine.shared,
        queue: JXLConversionQueue = .shared,
        userDefaults: UserDefaults? = nil
    ) {
        self.engine = engine
        self.queue = queue

        let args = ProcessInfo.processInfo.arguments
        let isUnitTest = NSClassFromString("XCTestCase") != nil
            && !args.contains("-UITestMode")
            && !args.contains("-JXLSampleConvertSheet")
            && !args.contains("-JXLSampleLibrary")
            && !args.contains("-JXLSampleLargePhoto")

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
            }
            let stored = JXLConverterPreferences.load(from: defaults)
            applyLoadedPreferences(stored)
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
            downsizeLargeImages: downsizeLargeImages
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
    }

    public func currentOptions() -> JXLEncodeOptions {
        let isExact = exactLossless || quality >= 100
        return JXLEncodeOptions(
            fidelity: isExact ? .exact : .lossy(quality: quality),
            effort: effort,
            progressive: progressive,
            jpegMode: isExact && keepJPEGExactBytes ? .preserveExactBytes : .reencodePixels,
            gainMapInContainer: true,
            maxBytes: sizeLimitEnabled ? sizeLimitChoice.rawValue : nil,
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
        if case .importedFiles(let imported, let ephemeralDirectories) = prompt.batch {
            Self.cleanupEphemeralStaging(imported: imported, extraDirectories: ephemeralDirectories, activeItems: queue.items)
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

    public func handlePickedPhotos(_ results: [PHPickerResult]) {
        guard !results.isEmpty else { return }
        statusMessage = "Reading \(results.count) picked photo(s) at original quality..."
        readingCount += results.count
        let opts = currentOptions()
        let checkLargeBatch = shouldAskLargePhotoPrompt(for: opts)

        Task {
            var remainingToDecrement = results.count
            defer {
                if remainingToDecrement > 0 {
                    readingCount = max(0, readingCount - remainingToDecrement)
                }
            }
            do {
                var batchImported: [JXLImportedFile] = []
                let report = try await JXLPhotosService.loadFullQualityResultsReport(results) { [weak self] picked in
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
                            sha256: picked.sha256
                        )
                        if checkLargeBatch {
                            batchImported.append(single)
                        } else {
                            _ = self.queue.enqueueFiles([single], options: opts, autoStart: true)
                        }
                    }
                }
                if report.loaded.isEmpty {
                    let reason = report.firstFailureMessage ?? "Could not read selected photos."
                    statusMessage = "Photo import failed: \(reason)"
                    problem = statusMessage
                } else {
                    if checkLargeBatch {
                        let dirs = Array(Set(batchImported.map { $0.stagedURL.deletingLastPathComponent() }))
                        let prompted = submitImportedFiles(
                            batchImported,
                            ephemeralDirectories: dirs,
                            options: opts,
                            autoStart: true
                        )
                        if !prompted {
                            statusMessage = "Queued \(report.loaded.count) photo(s)."
                        }
                    } else {
                        statusMessage = "Queued \(report.loaded.count) photo(s)."
                    }
                    if report.failedCount > 0, let reason = report.firstFailureMessage {
                        statusMessage = "Queued \(JXLWords.photos(report.loaded.count)). \(JXLWords.photos(report.failedCount)) skipped."
                        problem = "\(JXLWords.photos(report.failedCount)) could not be read: \(reason)"
                    }
                }
            } catch is CancellationError {
                statusMessage = "Canceled."
            } catch {
                let reason = JXLPhotosService.describePhotoLoadError(error)
                statusMessage = "Photo import failed: \(reason)"
                problem = statusMessage
            }
        }
    }

    public func handleImportedURLs(_ urls: [URL]) {
        guard !urls.isEmpty else { return }
        do {
            // If a single `.jxl` file was opened directly, preview and inspect it via `JXLEngine`.
            if urls.count == 1, urls[0].pathExtension.lowercased() == "jxl" {
                let url = urls[0]
                let scoped = url.startAccessingSecurityScopedResource()
                let data = try Data(contentsOf: url)
                if scoped { url.stopAccessingSecurityScopedResource() }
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
            let normalized = JXLDiskSpace.normalizeWriteError(error)
            statusMessage = JXLDiskSpace.isOutOfSpaceError(normalized)
                ? JXLDiskSpace.outOfSpaceMessage
                : "File import failed: \(normalized.localizedDescription)"
            problem = statusMessage
        }
    }

    public func stagePasteboardImages() -> [URL] {
        guard let images = UIPasteboard.general.images, !images.isEmpty else { return [] }
        return stageUIImages(images, prefix: "Pasted")
    }

    public func stageUIImages(_ images: [UIImage], prefix: String = "Image") -> [URL] {
        guard !images.isEmpty else { return [] }
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("app.jpegxl.paste-\(UUID().uuidString.lowercased())", isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        } catch {
            let normalized = JXLDiskSpace.normalizeWriteError(error)
            statusMessage = normalized.localizedDescription
            problem = statusMessage
            return []
        }
        var urls: [URL] = []
        for (idx, img) in images.enumerated() {
            guard let png = img.pngData() else { continue }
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
                    : normalized.localizedDescription
                problem = statusMessage
                return []
            }
        }
        if urls.isEmpty {
            try? FileManager.default.removeItem(at: dir)
        }
        return urls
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
                statusMessage = "Decode failed: \(error.localizedDescription)"
                problem = statusMessage
            }
        }
    }

    public func dismissJPEGXLViewer() {
        decodedPreviewImage = nil
        decodedHeaderInfo = nil
        openedJXLData = nil
    }

    public func restoreFromOpenedJXL() {
        guard let jxlData = openedJXLData else { return }
        let stem = JXLWords.name(openedJXLFilename)
        let hasJPEG = decodedHeaderInfo?.hasJPEGReconstruction == true
        Task {
            do {
                if hasJPEG {
                    let restored = try await engine.restoreJPEG(jxlData)
                    dismissJPEGXLViewer()
                    exportDocument = JXLFileDocument(data: restored)
                    exportFilename = "\(JXLSharedContainer.sanitizeFilename(stem)).jpg"
                    exportContentType = .jpeg
                    isPresentingFileExporter = true
                } else {
                    let decoded = try await engine.decode(jxlData)
                    let png = try JXLZipArchive.encodePNGData(from: decoded)
                    dismissJPEGXLViewer()
                    exportDocument = JXLFileDocument(data: png)
                    exportFilename = "\(JXLSharedContainer.sanitizeFilename(stem)).png"
                    exportContentType = .png
                    isPresentingFileExporter = true
                }
            } catch {
                problem = "Could not restore \(openedJXLFilename): \(error.localizedDescription)"
            }
        }
    }

    public func saveCompletedItemToPhotos(_ item: JXLQueueItem) {
        Task { _ = await saveToPhotos(item) }
    }

    /// The same save, awaited: true once the file is in Photos, so a screen confirms only what happened.
    @discardableResult
    public func saveToPhotos(_ item: JXLQueueItem) async -> Bool {
        guard let path = item.outputFilePath else { return false }
        do {
            let data = try Data(contentsOf: URL(fileURLWithPath: path))
            _ = try await JXLPhotosService.saveJPEGXLToPhotoLibrary(
                jxlData: data,
                preferredFilename: item.effectiveOutputFilename,
                removeLocation: item.options.removeLocation
            )
            statusMessage = "Saved \(item.effectiveOutputFilename) to Photos."
            return true
        } catch {
            statusMessage = "Save to Photos failed: \(error.localizedDescription)"
            problem = statusMessage
            return false
        }
    }

    @discardableResult
    public func saveAllCompletedToPhotos() async -> Int {
        let ready = queue.items.filter { $0.state == .completed && $0.outputFilePath != nil }
        guard !ready.isEmpty, !isSavingAll else { return 0 }
        isSavingAll = true
        defer { isSavingAll = false }

        var savedCount = 0
        for item in ready {
            if await saveToPhotos(item) {
                savedCount += 1
            } else {
                break
            }
        }
        if savedCount > 0 {
            statusMessage = "Saved \(JXLWords.photos(savedCount)) to Photos."
        }
        return savedCount
    }

    public func prepareFilesExport(for item: JXLQueueItem) {
        guard let path = item.outputFilePath,
              let data = try? Data(contentsOf: URL(fileURLWithPath: path)) else {
            return
        }
        exportDocument = JXLFileDocument(data: data)
        exportFilename = item.effectiveOutputFilename
        exportContentType = JXLFilesService.contentType(forExtension: item.outputExtension)
        isPresentingFileExporter = true
    }

    private var temporaryExportZipURL: URL?

    public func prepareAllFilesZipExport() {
        let ready = queue.items.filter { $0.state == .completed && $0.outputFilePath != nil }
        guard !ready.isEmpty else { return }
        do {
            if let oldZip = temporaryExportZipURL {
                try? FileManager.default.removeItem(at: oldZip)
                temporaryExportZipURL = nil
            }
            let fileEntries: [JXLZipArchive.FileEntry] = ready.compactMap { item in
                guard let path = item.outputFilePath else { return nil }
                let url = URL(fileURLWithPath: path)
                guard FileManager.default.fileExists(atPath: url.path) else { return nil }
                return JXLZipArchive.FileEntry(name: item.effectiveOutputFilename, fileURL: url)
            }
            let zipURL = FileManager.default.temporaryDirectory
                .appendingPathComponent("app.jpegxl.export-\(UUID().uuidString.lowercased()).zip", isDirectory: false)
            try JXLZipArchive.writeZipFile(fileEntries: fileEntries, to: zipURL)
            temporaryExportZipURL = zipURL
            exportDocument = JXLFileDocument(fileURL: zipURL)
            exportFilename = "rapier-jxl.zip"
            exportContentType = .zip
            isPresentingFileExporter = true
        } catch {
            problem = "Could not create archive: \(error.localizedDescription)"
        }
    }

    public func restoreOriginalJPEG(for item: JXLQueueItem) {
        guard let path = item.outputFilePath else { return }
        let stem = item.displayStem
        Task {
            do {
                let jxlData = try Data(contentsOf: URL(fileURLWithPath: path))
                let restored = try await engine.restoreJPEG(jxlData)
                exportDocument = JXLFileDocument(data: restored)
                exportFilename = "\(JXLSharedContainer.sanitizeFilename(stem)).jpg"
                exportContentType = .jpeg
                isPresentingFileExporter = true
            } catch {
                problem = "Could not restore original JPEG: \(error.localizedDescription)"
            }
        }
    }
}
