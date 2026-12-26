// SPDX-License-Identifier: MIT
import CoreGraphics
import CoreMotion
import Foundation
import ImageIO
import Observation
import PhotosUI
import Synchronization
import UIKit

enum JXLSceneExportKind: String, Equatable, Sendable {
    case panorama = "panorama"
    case littlePlanet = "little-planet"

    var label: String {
        switch self {
        case .panorama: return String(localized: "Panorama")
        case .littlePlanet: return String(localized: "Little Planet")
        }
    }
}

struct JXLSceneSavedRow: Identifiable, Equatable, Sendable {
    let id: UUID
    var filename: String
    var note: String
    var exportKind: JXLSceneExportKind
    var width: Int
    var height: Int
    var projection: JXLPanoramaProjection?
    var isSaving: Bool
    var jxlBytes: Data?
    var fileURL: URL?

    init(
        id: UUID = UUID(),
        filename: String,
        note: String,
        exportKind: JXLSceneExportKind,
        width: Int,
        height: Int,
        projection: JXLPanoramaProjection? = nil,
        isSaving: Bool = true,
        jxlBytes: Data? = nil,
        fileURL: URL? = nil
    ) {
        self.id = id
        self.filename = filename
        self.note = note
        self.exportKind = exportKind
        self.width = width
        self.height = height
        self.projection = projection
        self.isSaving = isSaving
        self.jxlBytes = jxlBytes
        self.fileURL = fileURL
    }
}

enum JXLSceneMetrics {
    static func reopenedSummary(decodedRGBA: Data, renderedRGBA: Data) -> String {
        guard !renderedRGBA.isEmpty, decodedRGBA.count == renderedRGBA.count else {
            return String(localized: "not opened again")
        }
        let maxDiff = decodedRGBA.withUnsafeBytes { decRaw -> Int in
            renderedRGBA.withUnsafeBytes { srcRaw -> Int in
                guard let dec = decRaw.baseAddress?.assumingMemoryBound(to: UInt8.self),
                      let src = srcRaw.baseAddress?.assumingMemoryBound(to: UInt8.self) else {
                    return -1
                }
                var peak = 0
                let count = renderedRGBA.count
                var i = 0
                while i + 3 < count {
                    let dr = abs(Int(dec[i]) - Int(src[i]))
                    let dg = abs(Int(dec[i + 1]) - Int(src[i + 1]))
                    let db = abs(Int(dec[i + 2]) - Int(src[i + 2]))
                    if dr > peak { peak = dr }
                    if dg > peak { peak = dg }
                    if db > peak { peak = db }
                    i += 4
                }
                return peak
            }
        }
        if maxDiff < 0 { return String(localized: "not opened again") }
        return maxDiff == 0
            ? String(localized: "identical")
            : String(localized: "max change \(maxDiff) of 255")
    }
}

enum JXLCameraBearing {
    static func of(_ rotation: CMRotationMatrix) -> (heading: Double, elevation: Double) {
        (atan2(-rotation.m32, -rotation.m31), asin(max(-1, min(1, -rotation.m33))))
    }

    static func turn(from: Double, to: Double) -> Double {
        (to - from).remainder(dividingBy: 2 * .pi)
    }
}

private final class JXLDeviceMotionBox: @unchecked Sendable {
    let manager = CMMotionManager()
    deinit {
        manager.stopDeviceMotionUpdates()
    }
}

@MainActor
@Observable
final class JXLDeviceMotionLookController {
    var isActive = false
    private let motionBox = JXLDeviceMotionBox()
    @ObservationIgnored private var lastHeading: Double?
    @ObservationIgnored private var firstElevation: Double = 0
    @ObservationIgnored private var turned: Double = 0
    @ObservationIgnored private var reduceMotionToken: JXLNotificationToken?

    var isAvailable: Bool {
        motionBox.manager.isDeviceMotionAvailable
    }

    func start(onDelta: @escaping @MainActor (Float, Float) -> Void) {
        guard motionBox.manager.isDeviceMotionAvailable else { return }
        lastHeading = nil
        turned = 0
        motionBox.manager.deviceMotionUpdateInterval = 1.0 / 60.0
        motionBox.manager.startDeviceMotionUpdates(using: .xArbitraryZVertical, to: .main) { [weak self] motion, _ in
            guard let motion else { return }
            let bearing = JXLCameraBearing.of(motion.attitude.rotationMatrix)
            Task { @MainActor [weak self] in
                guard let self else { return }
                guard let last = self.lastHeading else {
                    self.lastHeading = bearing.heading
                    self.firstElevation = bearing.elevation
                    return
                }
                self.turned += JXLCameraBearing.turn(from: last, to: bearing.heading)
                self.lastHeading = bearing.heading
                onDelta(Float(-self.turned), Float(bearing.elevation - self.firstElevation))
            }
        }
        reduceMotionToken?.invalidate()
        reduceMotionToken = JXLReduceMotion.observeChanges { [weak self] enabled in
            if enabled {
                self?.stop()
            }
        }
        isActive = true
    }

    func stop() {
        reduceMotionToken?.invalidate()
        reduceMotionToken = nil
        motionBox.manager.stopDeviceMotionUpdates()
        lastHeading = nil
        isActive = false
    }
}

struct JXLSceneOpenedPreview: Identifiable, Sendable {
    let id = UUID()
    let title: String
    let image: UIImage
    let info: JXLHeaderInfo?
    let media: JXLViewedMedia?
}

struct JXLSceneLookAroundItem: Identifiable, Sendable {
    let id = UUID()
    let title: String
    let rgbaBytes: Data
    let width: Int
    let height: Int
    let projection: JXLPanoramaProjection
}

struct JXLSceneLittlePlanetItem: Identifiable, Sendable {
    let id = UUID()
    let titleStem: String
    let rgbaBytes: Data
    let width: Int
    let height: Int
    let projection: JXLPanoramaProjection
}

@MainActor
@Observable
final class JXLSceneViewModel {
    var sourceFrames: [JXLPanoramaSourceFrame] = [] {
        didSet {
            let urls = sourceFrames.map(\.fileURL)
            sourceFrameFileURLsState.withLock { $0 = urls }
        }
    }
    private let sourceFrameFileURLsState = Mutex<[URL]>([])
    var panorama: JXLStitchedPanorama?
    var isStitching: Bool = false
    var stitchStatusText: String = ""

    var stitchOptions = JXLPanoramaStitchOptions()
    var qualityChoice: JXLPanoramaQualityChoice = .high
    var progressive: Bool = true

    var isSaving: Bool = false
    var savedRows: [JXLSceneSavedRow] = []
    var showingSourceSheet: Bool = false
    var problemText: String?

    var openedPreview: JXLSceneOpenedPreview?
    var lookAroundItem: JXLSceneLookAroundItem?
    var littlePlanetItem: JXLSceneLittlePlanetItem?

    private let engine: JXLEngineProtocol
    nonisolated let stagingDirectory: URL
    private let sessionProtectionID = UUID()
    private let stitchTaskSlot = JXLTaskSlot()

    init(engine: JXLEngineProtocol = JXLEngine.shared) {
        self.engine = engine
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("app.jpegxl.scene-\(UUID().uuidString.lowercased())", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        self.stagingDirectory = dir
        JXLActiveSessionProtector.setProtectedPaths([dir.path], forOwner: sessionProtectionID)
    }

    deinit {
        JXLActiveSessionProtector.clearOwner(sessionProtectionID)
        stitchTaskSlot.cancel()
        for url in sourceFrameFileURLsState.withLock({ $0 }) {
            Self.removeSceneFrameStagingFile(url)
        }
        try? FileManager.default.removeItem(at: stagingDirectory)
    }

    nonisolated private static func removeSceneFrameStagingFile(_ url: URL) {
        let resolved = url.resolvingSymlinksInPath().standardizedFileURL
        let parent = resolved.deletingLastPathComponent()
        let allowedRoots: Set<String> = [
            FileManager.default.temporaryDirectory.resolvingSymlinksInPath().standardizedFileURL.path,
            JXLFilesService.durableStagingRootDirectory().resolvingSymlinksInPath().standardizedFileURL.path,
        ]
        guard allowedRoots.contains(parent.deletingLastPathComponent().path) else { return }
        let parentName = parent.lastPathComponent
        guard parentName.hasPrefix("app.jpegxl.scene-")
            || parentName.hasPrefix("app.jpegxl.picker-")
            || parentName.hasPrefix("app.jpegxl.pano-capture-") else { return }
        try? FileManager.default.removeItem(at: resolved)
        if (parentName.hasPrefix("app.jpegxl.picker-") || parentName.hasPrefix("app.jpegxl.pano-capture-")),
           let remaining = Log.io.catching("list scene output directory", { try FileManager.default.contentsOfDirectory(atPath: parent.path) }),
           remaining.isEmpty {
            try? FileManager.default.removeItem(at: parent)
        }
    }

    var hasContent: Bool {
        !sourceFrames.isEmpty || panorama != nil || isStitching
    }

    var advancedSummary: String {
        var parts: [String] = [qualityChoice.title]
        if stitchOptions.layout != .auto {
            parts.append(stitchOptions.layout.title)
        }
        if stitchOptions.size != .full {
            parts.append(stitchOptions.size.title)
        }
        return parts.joined(separator: " \u{00B7} ")
    }


    func importPickedPhotos(_ results: [PHPickerResult], append: Bool = false) {
        guard !results.isEmpty else { return }
        stitchTaskSlot.cancel()
        isStitching = true
        stitchStatusText = String(localized: "Loading \(results.count) photos")

        let eng = self.engine
        let existing = append ? sourceFrames : []

        stitchTaskSlot.set(Task { [weak self] in
            guard let self else { return }
            var stagedPickedURLs: [URL] = []
            var adoptedPaths = Set<String>()
            defer {
                for url in stagedPickedURLs where !adoptedPaths.contains(url.standardizedFileURL.path) {
                    Self.removeSceneFrameStagingFile(url)
                }
            }
            do {
                let picked = try await JXLPhotosService.loadFullQualityResults(results)
                stagedPickedURLs = picked.map(\.stagedFileURL)
                var loaded: [JXLPanoramaSourceFrame] = existing
                for item in picked {
                    try Task.checkCancellation()
                    let frame = try await JXLPanoramaStitcher.loadSourceFrame(
                        from: item.stagedFileURL,
                        preferredFilename: item.metadata.originalFilename,
                        engine: eng,
                        assetLocalIdentifier: item.metadata.localIdentifier
                    )
                    loaded.append(frame)
                }
                let keptPaths = Set(loaded.map { $0.fileURL.standardizedFileURL.path })
                adoptedPaths = keptPaths
                if !append {
                    for old in self.sourceFrames where !keptPaths.contains(old.fileURL.standardizedFileURL.path) {
                        Self.removeSceneFrameStagingFile(old.fileURL)
                    }
                }
                self.sourceFrames = loaded
                if !append {
                    self.clearSavedRows()
                }
                await self.runStitch(frames: loaded)
            } catch is CancellationError {
                self.stitchDidStop()
            } catch {
                self.isStitching = false
                self.stitchStatusText = ""
                if !JXLUserErrorFormatter.isUserCanceled(error) {
                    self.problemText = JXLUserErrorFormatter.plainMessage(for: error)
                }
            }
        })
    }

    func pasteFromClipboard(append: Bool = false) {
        guard UIPasteboard.general.hasImages else {
            problemText = String(localized: "No image found on the clipboard.")
            return
        }
        Task {
            let staged = await JXLDropStager.stagePasteboard(allowVideo: false)
            guard !staged.urls.isEmpty else {
                problemText = JXLDropStager.emptyReason(String(localized: "This picture cannot be read."))
                return
            }
            importFileURLs(staged.urls, append: append, autoStitch: true, cleanupDirectory: staged.stagingDirectory)
        }
    }

    func importFileURLs(
        _ urls: [URL],
        append: Bool = false,
        autoStitch: Bool = true,
        cleanupDirectory: URL? = nil,
        cleanupSourceDirectoriesAfterCopy: [URL] = []
    ) {
        let extraDirs = ([cleanupDirectory].compactMap { $0 }) + cleanupSourceDirectoriesAfterCopy
        guard !urls.isEmpty else {
            for dir in extraDirs {
                Self.removeOwnedTemporaryImportDirectory(dir)
            }
            return
        }
        let outerLease = JXLSecurityScopeGate.acquire(urls)
        stitchTaskSlot.cancel()
        isStitching = autoStitch
        stitchStatusText = String(localized: "Loading photos")

        let eng = self.engine
        let stageDir = self.stagingDirectory
        let existing = append ? sourceFrames : []

        stitchTaskSlot.set(Task { [weak self] in
            defer {
                outerLease.release()
                for dir in extraDirs {
                    Self.removeOwnedTemporaryImportDirectory(dir)
                }
            }
            guard let self else { return }
            do {
                let stagedCopies = try await Task.detached(priority: .userInitiated) { () -> [(localURL: URL, originalName: String)] in
                    try JXLSecurityScopeGate.withAccess(to: urls) {
                        let expanded = Self.expandImageURLs(urls)
                        guard !expanded.isEmpty else { return [] }
                        var copies: [(localURL: URL, originalName: String)] = []
                        do {
                            for (index, url) in expanded.enumerated() {
                                try Task.checkCancellation()
                                let childLease = JXLSecurityScopeGate.acquire([url])
                                defer { childLease.release() }
                                let logicalName = JXLScopedFileAccess.unwrapICloudPlaceholderURL(url).logicalURL.lastPathComponent
                                let copyPair = try JXLFilesService.coordinateReading(at: url) { coordinatedURL -> (URL, String) in
                                    let sourceSize = Int64(Log.io.catching("read scene input size", { try coordinatedURL.resourceValues(forKeys: [.fileSizeKey]) })?.fileSize ?? 0)
                                    try JXLDiskSpace.ensureAvailable(requiredBytes: sourceSize, at: stageDir)
                                    let localCopy = stageDir.appendingPathComponent("src-\(UUID().uuidString.prefix(8))-\(index)-\(logicalName)")
                                    do {
                                        try FileManager.default.copyItem(at: coordinatedURL, to: localCopy)
                                        JXLScopedFileAccess.normalizeStagedFile(localCopy)
                                        return (localCopy, logicalName)
                                    } catch {
                                        try? FileManager.default.removeItem(at: localCopy)
                                        throw JXLDiskSpace.normalizeWriteError(error)
                                    }
                                }
                                copies.append((localURL: copyPair.0, originalName: copyPair.1))
                            }
                            return copies
                        } catch {
                            for partial in copies {
                                Self.removeSceneFrameStagingFile(partial.localURL)
                            }
                            throw error
                        }
                    }
                }.value
                guard !stagedCopies.isEmpty else {
                    self.isStitching = false
                    self.problemText = String(localized: "No readable photos were found.")
                    return
                }
                var adoptedPaths = Set<String>()
                defer {
                    for copy in stagedCopies where !adoptedPaths.contains(copy.localURL.standardizedFileURL.path) {
                        Self.removeSceneFrameStagingFile(copy.localURL)
                    }
                }
                var loaded: [JXLPanoramaSourceFrame] = existing
                for item in stagedCopies {
                    try Task.checkCancellation()
                    let frame = try await JXLPanoramaStitcher.loadSourceFrame(
                        from: item.localURL,
                        preferredFilename: item.originalName,
                        engine: eng
                    )
                    loaded.append(frame)
                }
                let keptPaths = Set(loaded.map { $0.fileURL.standardizedFileURL.path })
                adoptedPaths = keptPaths
                if !append {
                    for old in self.sourceFrames where !keptPaths.contains(old.fileURL.standardizedFileURL.path) {
                        Self.removeSceneFrameStagingFile(old.fileURL)
                    }
                }
                self.sourceFrames = loaded
                if !append {
                    self.clearSavedRows()
                }
                if autoStitch {
                    await self.runStitch(frames: loaded)
                } else {
                    self.isStitching = false
                    self.stitchStatusText = ""
                }
            } catch is CancellationError {
                self.stitchDidStop()
            } catch {
                self.isStitching = false
                self.stitchStatusText = ""
                if !JXLUserErrorFormatter.isUserCanceled(error) {
                    self.problemText = JXLUserErrorFormatter.plainMessage(for: error)
                }
            }
        })
    }

    nonisolated private static func removeOwnedTemporaryImportDirectory(_ dir: URL) {
        let std = dir.resolvingSymlinksInPath().standardizedFileURL
        let tempRootPath = FileManager.default.temporaryDirectory.resolvingSymlinksInPath().standardizedFileURL.path
        let name = std.lastPathComponent
        guard std.deletingLastPathComponent().path == tempRootPath,
              (name.hasPrefix("app.jpegxl.drop-") || name.hasPrefix("app.jpegxl.paste-") || name.hasPrefix("app.jpegxl.pano-capture-")) else {
            return
        }
        try? FileManager.default.removeItem(at: std)
    }

    private func removeUnreferencedStagedFrameFiles(candidates: [URL]) {
        let activePaths = Set(sourceFrames.map { $0.fileURL.resolvingSymlinksInPath().standardizedFileURL.path })
        for url in candidates {
            let canonical = url.resolvingSymlinksInPath().standardizedFileURL.path
            guard !activePaths.contains(canonical) else { continue }
            Self.removeSceneFrameStagingFile(url)
        }
    }

    func importCapturedCameraURLs(_ urls: [URL]) {
        let captureParents = Array(Set(urls.map { $0.deletingLastPathComponent() }))
        importFileURLs(urls, append: false, autoStitch: true, cleanupSourceDirectoriesAfterCopy: captureParents)
    }

    func removeSourceFrame(id: UUID) {
        let removed = sourceFrames.filter { $0.id == id }
        sourceFrames.removeAll { $0.id == id }
        removeUnreferencedStagedFrameFiles(candidates: removed.map(\.fileURL))
        if sourceFrames.isEmpty {
            panorama = nil
            clearSavedRows()
        } else {
            restitchCurrentFrames()
        }
    }

    func moveSourceFrames(from offsets: IndexSet, to destination: Int) {
        sourceFrames.move(fromOffsets: offsets, toOffset: destination)
    }

    func restitchCurrentFrames() {
        guard !sourceFrames.isEmpty else { return }
        let frames = sourceFrames
        stitchTaskSlot.set(Task { [weak self] in
            await self?.runStitch(frames: frames)
        })
    }

    func cancelStitching() {
        stitchTaskSlot.cancel()
        isStitching = false
        stitchStatusText = ""
    }

    func startOver() {
        stitchTaskSlot.cancel()
        let oldURLs = sourceFrames.map(\.fileURL)
        sourceFrames = []
        removeUnreferencedStagedFrameFiles(candidates: oldURLs)
        panorama = nil
        isStitching = false
        stitchStatusText = ""
        clearSavedRows()
    }

    private func stitchDidStop() {
        guard !Task.isCancelled else { return }
        isStitching = false
        stitchStatusText = ""
    }

    private func runStitch(frames: [JXLPanoramaSourceFrame]) async {
        guard !frames.isEmpty else {
            isStitching = false
            stitchStatusText = ""
            return
        }
        isStitching = true
        stitchStatusText = frames.count == 1 ? String(localized: "Opening panorama") : String(localized: "Stitching \(frames.count) photos")
        let opts = stitchOptions
        let eng = self.engine

        do {
            let work = Task.detached(priority: .userInitiated) { [weak self] in
                try await JXLPanoramaStitcher.stitch(
                    frames: frames,
                    options: opts,
                    engine: eng,
                    onProgress: { [weak self] msg in
                        Task { @MainActor [weak self] in
                            self?.stitchStatusText = msg
                        }
                    }
                )
            }
            let stitched = try await withTaskCancellationHandler { try await work.value } onCancel: { work.cancel() }
            guard !Task.isCancelled else { return }

            let lookup = Dictionary(uniqueKeysWithValues: frames.map { ($0.id, $0) })
            let reordered = stitched.orderedFrameIDs.compactMap { lookup[$0] }
            if reordered.count == frames.count {
                self.sourceFrames = reordered
            }

            self.panorama = stitched
            self.isStitching = false
            self.stitchStatusText = ""
        } catch is CancellationError {
            stitchDidStop()
        } catch {
            guard !Task.isCancelled else { return }
            self.isStitching = false
            self.stitchStatusText = ""
            self.problemText = JXLUserErrorFormatter.plainMessage(for: error)
        }
    }


    func openLookAround() {
        guard let pano = panorama else { return }
        lookAroundItem = JXLSceneLookAroundItem(
            title: pano.dimensionsText,
            rgbaBytes: pano.rgbaBytes,
            width: pano.width,
            height: pano.height,
            projection: pano.projection
        )
    }

    func openLittlePlanet() {
        guard let pano = panorama else { return }
        littlePlanetItem = JXLSceneLittlePlanetItem(
            titleStem: pano.titleStem,
            rgbaBytes: pano.rgbaBytes,
            width: pano.width,
            height: pano.height,
            projection: pano.projection
        )
    }


    func saveCurrentPanorama() {
        guard !isSaving, let pano = panorama else { return }
        isSaving = true

        let encodeOpts = qualityChoice.encodeOptions(progressive: progressive)
        let filename = "\(pano.titleStem).jxl"
        let rowID = UUID()
        let initialRow = JXLSceneSavedRow(
            id: rowID,
            filename: filename,
            note: String(localized: "Encoding JPEG XL"),
            exportKind: .panorama,
            width: pano.width,
            height: pano.height,
            projection: pano.projection,
            isSaving: true
        )
        savedRows.insert(initialRow, at: 0)

        let pixels = pano.rgbaBytes
        let w = pano.width
        let h = pano.height

        Task { [weak self] in
            guard let self else { return }
            defer { self.isSaving = false }
            _ = await self.encodeAndPersistRow(
                rowID: rowID,
                filename: filename,
                rgbaBytes: pixels,
                width: w,
                height: h,
                options: encodeOpts
            )
        }
    }

    func saveLittlePlanet(
        from item: JXLSceneLittlePlanetItem,
        spin: Float,
        zoom: Float,
        tilt: Float,
        inverted: Bool
    ) async -> JXLSceneSavedRow? {
        guard !isSaving else { return nil }
        isSaving = true
        defer { isSaving = false }

        let targetSide = min(2048, max(1024, min(item.width, item.height * 2)))
        let encodeOpts = qualityChoice.encodeOptions(progressive: progressive)
        let suffix = inverted ? "sky-tunnel" : "little-planet"
        let filename = "\(item.titleStem)-\(suffix).jxl"
        let rowID = UUID()

        let initialRow = JXLSceneSavedRow(
            id: rowID,
            filename: filename,
            note: String(localized: "Rendering little planet"),
            exportKind: .littlePlanet,
            width: targetSide,
            height: targetSide,
            projection: nil,
            isSaving: true
        )
        savedRows.insert(initialRow, at: 0)

        guard let planetRGBA = await JXLSceneGPU.shared.renderLittlePlanetRGBA8(
            sourceRGBA: item.rgbaBytes,
            sourceWidth: item.width,
            sourceHeight: item.height,
            projection: item.projection,
            outputSide: targetSide,
            spin: spin,
            zoom: zoom,
            tilt: tilt,
            inverted: inverted
        ) else {
            markRowFailed(id: rowID, reason: String(localized: "Could not render little planet."))
            return nil
        }

        return await encodeAndPersistRow(
            rowID: rowID,
            filename: filename,
            rgbaBytes: planetRGBA,
            width: targetSide,
            height: targetSide,
            options: encodeOpts
        )
    }

    private func encodeAndPersistRow(
        rowID: UUID,
        filename: String,
        rgbaBytes: Data,
        width: Int,
        height: Int,
        options: JXLEncodeOptions
    ) async -> JXLSceneSavedRow? {
        do {
            let encoded = try await engine.encodeRGBA8(
                rgbaBytes,
                width: width,
                height: height,
                options: options,
                onProgress: { [weak self] value in
                    let pct = max(0, min(100, Int((value * 100.0).rounded())))
                    Task { @MainActor [weak self] in
                        self?.updateRowNote(id: rowID, note: String(localized: "Encoding \u{00B7} \(pct)%"))
                    }
                }
            )
            try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(encoded.bytes.count), at: stagingDirectory)
            let outURL = stagingDirectory.appendingPathComponent("\(rowID.uuidString.prefix(8))-\(filename)", isDirectory: false)
            do {
                try encoded.bytes.write(to: outURL, options: .atomic)
            } catch {
                try? FileManager.default.removeItem(at: outURL)
                throw JXLDiskSpace.normalizeWriteError(error)
            }
            let eng = self.engine
            let jxlSnapshot = encoded.bytes
            let verifyWords: String
            if let nativeDec = await Task.detached(priority: .userInitiated, operation: {
                Self.decodeJPEGXLWithImageIO(jxlSnapshot)
            }).value, nativeDec.width == width, nativeDec.height == height {
                verifyWords = JXLSceneMetrics.reopenedSummary(decodedRGBA: nativeDec.rgba, renderedRGBA: rgbaBytes)
            } else if let engineDec = await Log.engine.catchingAsync("decode saved scene jxl", { try await eng.decode(jxlSnapshot) }),
                      engineDec.width == width,
                      engineDec.height == height {
                verifyWords = JXLSceneMetrics.reopenedSummary(decodedRGBA: engineDec.rgbaBytes, renderedRGBA: rgbaBytes)
            } else {
                verifyWords = String(localized: "not opened again")
            }
            let summary = "\(JXLWords.bytes(encoded.bytes.count)) \u{00B7} \(width.formatted()) \u{00D7} \(height.formatted()) \u{00B7} \(verifyWords)"
            completeRow(id: rowID, note: summary, jxlBytes: encoded.bytes, fileURL: outURL)
            return savedRows.first { $0.id == rowID }
        } catch {
            markRowFailed(id: rowID, reason: JXLUserErrorFormatter.plainMessage(for: error))
            return nil
        }
    }

    func openSavedRow(_ row: JXLSceneSavedRow) {
        guard let bytes = row.jxlBytes else { return }
        let eng = self.engine
        Task { [weak self] in
            guard let self else { return }
            if let media = await JXLMediaViewerLoader.loadJPEGXLData(bytes, fileURL: row.fileURL, engine: eng) {
                let info = await Log.engine.catchingAsync("inspect scene panorama jxl", { try await eng.inspect(bytes) })
                self.openedPreview = JXLSceneOpenedPreview(
                    title: row.filename,
                    image: media.primaryImage,
                    info: info,
                    media: media
                )
                return
            }
            if let decoded = await Log.engine.catchingAsync("decode scene fallback jxl", { try await eng.decode(bytes) }), let ui = decoded.makeUIImage() {
                let info = await Log.engine.catchingAsync("inspect scene fallback jxl", { try await eng.inspect(bytes) })
                self.openedPreview = JXLSceneOpenedPreview(
                    title: row.filename,
                    image: ui,
                    info: info,
                    media: nil
                )
            } else {
                self.problemText = String(localized: "Could not open \(row.filename).")
            }
        }
    }

    func openLookAround(for row: JXLSceneSavedRow) {
        guard let bytes = row.jxlBytes else { return }
        let eng = self.engine
        let savedProj = row.projection
        Task { [weak self] in
            guard let self else { return }
            if let native = await Task.detached(priority: .userInitiated, operation: {
                Self.decodeJPEGXLWithImageIO(bytes)
            }).value {
                let proj = savedProj ?? JXLPanoramaProjection.detect(
                    width: native.width,
                    height: native.height,
                    isEquirectangularHint: false,
                    rgbaBytes: native.rgba
                )
                self.lookAroundItem = JXLSceneLookAroundItem(
                    title: row.filename,
                    rgbaBytes: native.rgba,
                    width: native.width,
                    height: native.height,
                    projection: proj
                )
                return
            }
            do {
                let decoded = try await eng.decode(bytes)
                let proj = savedProj ?? JXLPanoramaProjection.detect(
                    width: decoded.width,
                    height: decoded.height,
                    isEquirectangularHint: false,
                    rgbaBytes: decoded.rgbaBytes
                )
                self.lookAroundItem = JXLSceneLookAroundItem(
                    title: row.filename,
                    rgbaBytes: decoded.rgbaBytes,
                    width: decoded.width,
                    height: decoded.height,
                    projection: proj
                )
            } catch {
                self.problemText = String(localized: "Could not open panorama: \(JXLUserErrorFormatter.plainMessage(for: error))")
            }
        }
    }

    func saveRowToPhotos(_ row: JXLSceneSavedRow) async -> Bool {
        guard let fileURL = row.fileURL else { return false }
        do {
            _ = try await JXLPhotosService.saveJPEGXLFileToPhotoLibrary(
                fileURL: fileURL,
                preferredFilename: row.filename
            )
            return true
        } catch {
            if JXLUserErrorFormatter.isUserCanceled(error) { return false }
            problemText = JXLUserErrorFormatter.plainMessage(for: error)
            return false
        }
    }

    func clearSavedRows() {
        for row in savedRows {
            if let url = row.fileURL {
                try? FileManager.default.removeItem(at: url)
            }
        }
        savedRows.removeAll()
    }




    nonisolated private static func decodeJPEGXLWithImageIO(_ bytes: Data) -> (rgba: Data, width: Int, height: Int)? {
        let opts: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let src = CGImageSourceCreateWithData(bytes as CFData, opts as CFDictionary),
              let cg = CGImageSourceCreateImageAtIndex(src, 0, opts as CFDictionary),
              cg.width > 0, cg.height > 0 else {
            return nil
        }
        let rgba = JXLMakerMediaReader.renderCGImageToStraightRGBA8(
            cg,
            targetWidth: cg.width,
            targetHeight: cg.height,
            orientation: 1
        )
        return (rgba, cg.width, cg.height)
    }

    nonisolated private static func expandImageURLs(_ urls: [URL]) -> [URL] {
        let allowed: Set<String> = ["jpg", "jpeg", "png", "heic", "heif", "avif", "bmp", "ico", "tif", "tiff", "webp", "dng", "jxl"]
        var out: [URL] = []
        for url in urls {
            let scopeLease = JXLSecurityScopeGate.acquire([url])
            defer { scopeLease.release() }
            let unwrappedTop = JXLScopedFileAccess.unwrapICloudPlaceholderURL(url)
            if unwrappedTop.placeholderURL != nil {
                if allowed.contains(unwrappedTop.logicalURL.pathExtension.lowercased()) {
                    out.append(url)
                }
                continue
            }
            let found: [URL] = Log.io.catching("expand scene input folder", { try JXLFilesService.coordinateReading(at: url, forMetadataOnly: true) { coordinatedURL in
                var isDir: ObjCBool = false
                if FileManager.default.fileExists(atPath: coordinatedURL.path, isDirectory: &isDir), isDir.boolValue {
                    if let children = JXLScopedFileAccess.visibleFiles(in: coordinatedURL, recursive: false) {
                        return children
                            .filter {
                                let ext = JXLScopedFileAccess.unwrapICloudPlaceholderURL($0).logicalURL.pathExtension.lowercased()
                                return allowed.contains(ext)
                            }
                            .sorted {
                                let lhs = JXLScopedFileAccess.unwrapICloudPlaceholderURL($0).logicalURL.lastPathComponent
                                let rhs = JXLScopedFileAccess.unwrapICloudPlaceholderURL($1).logicalURL.lastPathComponent
                                return lhs < rhs
                            }
                    }
                    return []
                }
                return [coordinatedURL]
            } }) ?? []
            out.append(contentsOf: found)
        }
        return out
    }

    private func updateRowNote(id: UUID, note: String) {
        guard let idx = savedRows.firstIndex(where: { $0.id == id }) else { return }
        savedRows[idx].note = note
    }

    private func completeRow(id: UUID, note: String, jxlBytes: Data, fileURL: URL) {
        guard let idx = savedRows.firstIndex(where: { $0.id == id }) else { return }
        savedRows[idx].note = note
        savedRows[idx].isSaving = false
        savedRows[idx].jxlBytes = jxlBytes
        savedRows[idx].fileURL = fileURL
    }

    private func markRowFailed(id: UUID, reason: String) {
        guard let idx = savedRows.firstIndex(where: { $0.id == id }) else { return }
        savedRows[idx].filename = String(localized: "Not saved")
        savedRows[idx].note = reason
        savedRows[idx].isSaving = false
    }
}
