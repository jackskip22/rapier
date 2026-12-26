// SPDX-License-Identifier: MIT
import CoreGraphics
import Foundation
import ImageIO
import Observation
import PhotosUI
import Synchronization
import UIKit

@MainActor
@Observable
public final class JXLGlitchViewModel {
    public struct HistoryEntry: Equatable, Sendable {
        public let strengths: [String: Double]
        public let seed: UInt32
    }

    public struct CapturedGlitch: Equatable, Sendable {
        public let jxlBytes: Data
        public let pngBytes: Data
        public let jxlFileURL: URL
        public let originalJXLSize: Int?
    }

    public private(set) var workingWidth: Int = 0
    public private(set) var workingHeight: Int = 0
    public private(set) var sourceRGBA: Data = Data()
    public private(set) var currentGlitchedRGBA: Data = Data()
    public private(set) var displayedImage: UIImage?
    public var sourceStem: String = "picture"

    public var chosenSegmentID: String = JXLGlitchPipeline.outerSegments[0].id
    public internal(set) var strengths: [String: Double] = [:]
    public internal(set) var seed: UInt32 = 1
    public private(set) var history: [HistoryEntry] = []

    public var qualityChoice: JXLMakerQualityChoice = .high {
        didSet { invalidateCapture() }
    }
    public var effort: Int = 7 {
        didSet { invalidateCapture() }
    }

    public var statusText: String = ""
    public var captureStatusText: String = ""
    public var problemText: String?
    public private(set) var isLoadingPicture = false
    public private(set) var isCapturing = false
    public private(set) var captureProgress: Double = 0
    public private(set) var captured: CapturedGlitch? {
        didSet {
            let url = captured?.jxlFileURL
            capturedFileURLState.withLock { $0 = url }
            if let url {
                JXLActiveSessionProtector.setProtectedPaths([url.path], forOwner: sessionProtectionID)
            } else {
                JXLActiveSessionProtector.clearOwner(sessionProtectionID)
            }
        }
    }
    private let capturedFileURLState = Mutex<URL?>(nil)
    private let sessionProtectionID = UUID()
    public var savedToPhotos = false

    private let engine: JXLEngineProtocol
    @ObservationIgnored private var renderBusy = false
    @ObservationIgnored private var renderWanted = false
    private let captureTaskSlot = JXLTaskSlot()
    private let loadTaskSlot = JXLTaskSlot()
    @ObservationIgnored private var loadGeneration: UInt64 = 0
    @ObservationIgnored private var memoryWarningToken: JXLNotificationToken?

    public init(engine: JXLEngineProtocol = JXLEngine.shared) {
        self.engine = engine
        let observer = NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.handleMemoryWarning()
            }
        }
        self.memoryWarningToken = JXLNotificationToken(observer: observer)
    }

    deinit {
        captureTaskSlot.cancel()
        loadTaskSlot.cancel()
        JXLActiveSessionProtector.clearOwner(sessionProtectionID)
        Self.removeGlitchOutputFileIfTemporary(capturedFileURLState.withLock { $0 })
    }

    nonisolated private static func removeGlitchOutputFileIfTemporary(_ url: URL?) {
        guard let url else { return }
        let resolved = url.resolvingSymlinksInPath().standardizedFileURL
        let outDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-glitch-out", isDirectory: true)
            .resolvingSymlinksInPath()
            .standardizedFileURL
        let parent = resolved.deletingLastPathComponent()
        if parent.path == outDir.path {
            try? FileManager.default.removeItem(at: resolved)
        } else if parent.deletingLastPathComponent().path == outDir.path {
            try? FileManager.default.removeItem(at: resolved)
            if let subRemaining = Log.io.catching("list glitch output folder", { try FileManager.default.contentsOfDirectory(atPath: parent.path) }), subRemaining.isEmpty {
                try? FileManager.default.removeItem(at: parent)
            }
        } else {
            return
        }
        if let remaining = Log.io.catching("list glitch output directory", { try FileManager.default.contentsOfDirectory(atPath: outDir.path) }), remaining.isEmpty {
            try? FileManager.default.removeItem(at: outDir)
        }
    }

    private func removeSupersededCapturedFile(_ url: URL?) {
        Self.removeGlitchOutputFileIfTemporary(url)
    }

    public func handleMemoryWarning() {
        if !history.isEmpty {
            history.removeAll()
        }
    }

    public var hasPicture: Bool { displayedImage != nil && workingWidth > 0 && workingHeight > 0 }
    public var canUndo: Bool { !history.isEmpty }
    public var canResetChosen: Bool { strength(for: chosenSegmentID) > 0.001 }
    public var canClearAll: Bool { strengths.values.contains { $0 > 0.001 } }

    public var chosenSegment: JXLGlitchSegment {
        JXLGlitchPipeline.allSegments.first { $0.id == chosenSegmentID } ?? JXLGlitchPipeline.outerSegments[0]
    }

    public func strength(for id: String) -> Double {
        strengths[id] ?? 0.0
    }

    public func recordUndoSnapshot() {
        history.append(HistoryEntry(strengths: strengths, seed: seed))
        if history.count > 200 {
            history.removeFirst()
        }
    }

    public func setStrength(_ value: Double, for id: String) {
        let clamped = max(0.0, min(1.0, value))
        if abs(clamped - strength(for: id)) > 1e-5 {
            strengths[id] = clamped
            invalidateCapture()
            scheduleRender()
        }
    }

    public func undo() {
        guard let prev = history.popLast() else { return }
        strengths = prev.strengths
        seed = prev.seed
        invalidateCapture()
        scheduleRender()
    }

    public func resetChosen() {
        guard canResetChosen else { return }
        recordUndoSnapshot()
        strengths[chosenSegmentID] = 0
        invalidateCapture()
        scheduleRender()
    }

    public func clearAll() {
        guard canClearAll else { return }
        recordUndoSnapshot()
        strengths.removeAll()
        invalidateCapture()
        scheduleRender()
    }

    public func surprise() {
        recordUndoSnapshot()
        seed = UInt32.random(in: 1...2_147_483_646)
        var next: [String: Double] = [:]
        for seg in JXLGlitchPipeline.allSegments {
            if Double.random(in: 0..<1) < 0.28 {
                next[seg.id] = 0.2 + 0.75 * Double.random(in: 0..<1)
            }
        }
        if next.isEmpty {
            next["dc_quant"] = 0.45
            next["xyb_b"] = 0.55
            next["band_tear"] = 0.35
        }
        strengths = next
        invalidateCapture()
        scheduleRender()
    }

    public func stepChosenByKeyboard(delta: Double) {
        recordUndoSnapshot()
        let stepped = ((strength(for: chosenSegmentID) + delta) * 20.0).rounded() / 20.0
        setStrength(stepped, for: chosenSegmentID)
    }

    public func cycleChosenSegment(step: Int) {
        let all = JXLGlitchPipeline.allSegments
        let idx = all.firstIndex { $0.id == chosenSegmentID } ?? 0
        let nextIdx = (idx + step + all.count) % all.count
        chosenSegmentID = all[nextIdx].id
    }


    public func loadPickedPhoto(_ result: PHPickerResult) {
        loadGeneration &+= 1
        let gen = loadGeneration
        isLoadingPicture = true
        loadTaskSlot.set(Task {
            defer {
                if loadGeneration == gen {
                    isLoadingPicture = false
                }
            }
            do {
                let picked = try await JXLPhotosService.loadFullQualityResults([result])
                guard !Task.isCancelled, loadGeneration == gen else { return }
                if let first = picked.first {
                    defer {
                        try? FileManager.default.removeItem(at: first.stagedFileURL.deletingLastPathComponent())
                    }
                    await loadFile(at: first.stagedFileURL, displayName: first.metadata.originalFilename)
                }
            } catch {
                guard !Task.isCancelled, loadGeneration == gen, !JXLUserErrorFormatter.isUserCanceled(error) else { return }
                problemText = String(localized: "Photo could not be read: \(JXLUserErrorFormatter.plainMessage(for: error))")
            }
        })
    }

    public func loadFileURL(_ url: URL, cleanupDirectory: URL? = nil) {
        loadGeneration &+= 1
        let gen = loadGeneration
        let outerLease = JXLSecurityScopeGate.acquire([url])
        isLoadingPicture = true
        loadTaskSlot.set(Task {
            defer {
                outerLease.release()
                if loadGeneration == gen {
                    isLoadingPicture = false
                }
                if let cleanupDirectory {
                    JXLRootView.removeEphemeralStagingDirectories([cleanupDirectory])
                }
            }
            let displayName = JXLScopedFileAccess.unwrapICloudPlaceholderURL(url).logicalURL.lastPathComponent
            let tempURL = FileManager.default.temporaryDirectory
                .appendingPathComponent("jxl-glitch-in-\(UUID().uuidString.prefix(8))-\(displayName)")
            let copyResult = await Task.detached(priority: .userInitiated) { () -> Result<Void, Error> in
                Result {
                    try JXLFilesService.coordinateReading(at: url) { coordinatedURL in
                        try FileManager.default.copyItem(at: coordinatedURL, to: tempURL)
                        JXLScopedFileAccess.normalizeStagedFile(tempURL)
                    }
                }
            }.value
            defer { try? FileManager.default.removeItem(at: tempURL) }
            guard !Task.isCancelled, loadGeneration == gen else { return }
            switch copyResult {
            case .success:
                await loadFile(at: tempURL, displayName: displayName)
            case .failure(let error):
                guard !JXLUserErrorFormatter.isUserCanceled(error) else { return }
                problemText = JXLUserErrorFormatter.plainMessage(for: error)
            }
        })
    }

    public func pasteFromClipboard() {
        guard let image = UIPasteboard.general.image else {
            problemText = String(localized: "No image found on the clipboard.")
            return
        }
        applyPastedUIImage(image, stem: "pasted")
    }

    public func applyPastedUIImage(_ image: UIImage, stem: String = "pasted") {
        if image.imageOrientation == .up, let cg = image.cgImage {
            applyCGImage(cg, orientation: 1, stem: stem)
            return
        }
        let rawW = max(1, image.size.width * image.scale)
        let rawH = max(1, image.size.height * image.scale)
        let maxSide = max(rawW, rawH)
        let clampScale = maxSide > CGFloat(JXLGlitchPipeline.longMax) ? CGFloat(JXLGlitchPipeline.longMax) / maxSide : 1.0
        let targetSize = CGSize(
            width: max(8, (rawW * clampScale).rounded()),
            height: max(8, (rawH * clampScale).rounded())
        )
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        fmt.opaque = false
        let upright = UIGraphicsImageRenderer(size: targetSize, format: fmt).image { _ in
            image.draw(in: CGRect(origin: .zero, size: targetSize))
        }
        guard let cg = upright.cgImage else {
            problemText = String(localized: "This picture cannot be read.")
            return
        }
        applyCGImage(cg, orientation: 1, stem: stem)
    }

    func loadFile(at url: URL, displayName: String) async {
        let stem = (displayName as NSString).deletingPathExtension
        let cleanStem = stem.isEmpty ? "picture" : stem
        if JXLSignature.isValidJPEGXL(at: url),
           let data = Log.io.catching("read glitch jxl source", { try Data(contentsOf: url, options: .mappedIfSafe) }),
           let decoded = await Log.engine.catchingAsync("decode glitch jxl source", { try await engine.decode(data) }),
           let cg = decoded.makeCGImage() {
            let working = await Task.detached(priority: .userInitiated) { JXLGlitchPipeline.prepareWorkingImage(from: cg) }.value
            show(working, stem: cleanStem)
            return
        }
        if JXLSignature.isSVG(at: url),
           let rasterized = await Log.engine.catchingAsync("rasterize glitch svg source", { try await engine.rasterizeSVG(at: url, longerSide: JXLGlitchPipeline.longMax) }),
           let cg = JXLImageGraphics.makePremultipliedCGImage(
               fromStraightRGBA: rasterized.rgbaBytes,
               width: rasterized.width,
               height: rasterized.height
           ) {
            let working = await Task.detached(priority: .userInitiated) { JXLGlitchPipeline.prepareWorkingImage(from: cg) }.value
            show(working, stem: cleanStem)
            return
        }
        let lowerExt = url.pathExtension.lowercased()
        if (lowerExt == "exr" || lowerExt == "hdr"),
           let hdrMapped = await Log.engine.catchingAsync("decode glitch hdr source", { try await engine.decodeHDRFileToSRGB(
               at: url,
               maxPixels: 24_000_000
           ) }),
           let cg = JXLImageGraphics.makePremultipliedCGImage(
               fromStraightRGBA: hdrMapped.rgbaBytes,
               width: hdrMapped.width,
               height: hdrMapped.height
           ) {
            let working = await Task.detached(priority: .userInitiated) { JXLGlitchPipeline.prepareWorkingImage(from: cg) }.value
            show(working, stem: cleanStem)
            return
        }
        let prepared = await Task.detached(priority: .userInitiated) { () -> (width: Int, height: Int, rgba: Data)? in
            guard Log.io.catching("inspect picture header budget", { try JXLImageAdmission.inspectPNGHeaderBudgetIfPresent(at: url) }) != nil else { return nil }
            let opts: [CFString: Any] = [kCGImageSourceShouldCache: false]
            guard let src = CGImageSourceCreateWithURL(url as CFURL, opts as CFDictionary) else { return nil }
            let primaryIndex = CGImageSourceGetPrimaryImageIndex(src)
            guard let validated = Log.io.catching("admit glitch picture", { try JXLImageAdmission.validateSourceForThumbnailDecode(
                at: url,
                source: src,
                imageIndex: primaryIndex
            ) }) else {
                return nil
            }
            let props = validated.properties
            let rawW = validated.width
            let rawH = validated.height
            if max(rawW, rawH) > JXLGlitchPipeline.longMax {
                let thumbOpts: [CFString: Any] = [
                    kCGImageSourceCreateThumbnailFromImageAlways: true,
                    kCGImageSourceCreateThumbnailWithTransform: true,
                    kCGImageSourceThumbnailMaxPixelSize: JXLGlitchPipeline.longMax,
                    kCGImageSourceShouldCache: false,
                ]
                if let thumbCG = CGImageSourceCreateThumbnailAtIndex(src, primaryIndex, thumbOpts as CFDictionary) {
                    return JXLGlitchPipeline.prepareWorkingImage(from: thumbCG, orientation: 1)
                }
            }
            guard Int64(rawW) * Int64(rawH) <= JXLImageAdmission.maxFullDecodePixels else { return nil }
            guard let cg = CGImageSourceCreateImageAtIndex(src, primaryIndex, opts as CFDictionary) else { return nil }
            let orient = (props[kCGImagePropertyOrientation] as? UInt32) ?? 1
            return JXLGlitchPipeline.prepareWorkingImage(from: cg, orientation: orient)
        }.value

        show(prepared, stem: cleanStem)
    }

    private func applyCGImage(_ cg: CGImage, orientation: UInt32, stem: String) {
        show(JXLGlitchPipeline.prepareWorkingImage(from: cg, orientation: orientation), stem: stem)
    }

    private func show(_ prepared: (width: Int, height: Int, rgba: Data)?, stem: String) {
        guard !Task.isCancelled else { return }
        guard let prepared else {
            problemText = String(localized: "This picture cannot be read.")
            return
        }
        workingWidth = prepared.width
        workingHeight = prepared.height
        sourceRGBA = prepared.rgba
        currentGlitchedRGBA = prepared.rgba
        sourceStem = JXLSharedContainer.sanitizeFilename(stem)
        displayedImage = JXLGlitchPipeline.makeUIImage(fromStraightRGBA: prepared.rgba, width: prepared.width, height: prepared.height)
        invalidateCapture()
        scheduleRender()
    }


    func scheduleRender() {
        guard !sourceRGBA.isEmpty else { return }
        renderWanted = true
        guard !renderBusy else { return }
        Task { await pumpRenderLoop() }
    }

    private func pumpRenderLoop() async {
        renderBusy = true
        defer { renderBusy = false }

        while renderWanted && !sourceRGBA.isEmpty {
            renderWanted = false
            let snapRGBA = sourceRGBA
            let w = workingWidth
            let h = workingHeight
            let snapStrengths = strengths
            let snapSeed = seed

            let rendered = await Task.detached(priority: .userInitiated) {
                let glitched = JXLGlitchPipeline.renderGlitchedRGBA(
                    sourceRGBA: snapRGBA,
                    width: w,
                    height: h,
                    strengths: snapStrengths,
                    seed: snapSeed
                )
                let img = JXLGlitchPipeline.makeUIImage(fromStraightRGBA: glitched, width: w, height: h)
                return (glitched, img)
            }.value

            currentGlitchedRGBA = rendered.0
            if let uiImg = rendered.1 {
                displayedImage = uiImg
            }
        }
    }


    private func invalidateCapture() {
        if isCapturing {
            captureTaskSlot.cancel()
            isCapturing = false
        }
        let oldURL = captured?.jxlFileURL
        captured = nil
        removeSupersededCapturedFile(oldURL)
        captureStatusText = ""
        savedToPhotos = false
    }

    public func cancelCapture() {
        captureTaskSlot.cancel()
        isCapturing = false
        captureStatusText = String(localized: "Canceled")
    }

    public func captureGlitch() {
        guard hasPicture, !isCapturing, let currentImage = displayedImage else {
            return
        }
        let snapSourceRGBA = sourceRGBA
        let snapW = workingWidth
        let snapH = workingHeight
        let opts = JXLEncodeOptions(
            fidelity: qualityChoice.fidelity,
            effort: min(9, max(1, effort)),
            preserveMetadata: false
        )
        let stem = sourceStem

        isCapturing = true
        captureProgress = 0
        captureStatusText = String(localized: "Making the file")

        captureTaskSlot.set(Task {
            defer {
                if !Task.isCancelled {
                    isCapturing = false
                    captureProgress = 0
                }
            }
            do {
                let preparedPNGs = await Task.detached(priority: .userInitiated) { () -> (glitchPNG: Data?, origPNG: Data?) in
                    let gPNG = currentImage.pngData()
                    let oPNG = JXLGlitchPipeline.makeUIImage(fromStraightRGBA: snapSourceRGBA, width: snapW, height: snapH)?.pngData()
                    return (gPNG, oPNG)
                }.value
                guard let pngData = preparedPNGs.glitchPNG else {
                    throw JXLError(code: "JXL_INPUT", plain: "This picture cannot be read.")
                }
                let origPNG = preparedPNGs.origPNG
                let made = try await engine.encode(pngData, fileName: "\(stem)-glitch.png", options: opts) { [weak self] frac in
                    Task { @MainActor [weak self] in
                        self?.captureProgress = frac
                    }
                }
                try Task.checkCancellation()
                let slotDir = FileManager.default.temporaryDirectory
                    .appendingPathComponent("jxl-glitch-out", isDirectory: true)
                    .appendingPathComponent(UUID().uuidString.lowercased(), isDirectory: true)
                try FileManager.default.createDirectory(at: slotDir, withIntermediateDirectories: true)
                try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(made.bytes.count), at: slotDir)
                let jxlURL = slotDir.appendingPathComponent("\(stem)-glitch.jxl", isDirectory: false)
                do {
                    try made.bytes.write(to: jxlURL, options: .atomic)
                } catch {
                    try? FileManager.default.removeItem(at: slotDir)
                    throw JXLDiskSpace.normalizeWriteError(error)
                }

                var origSize: Int? = nil
                captureStatusText = String(localized: "Glitch \(JXLWords.bytes(made.bytes.count))")
                if let origPNG {
                    captureProgress = 0
                    if let origOut = await Log.engine.catchingAsync("encode glitch seed image", { try await engine.encode(origPNG, fileName: "\(stem).png", options: opts, onProgress: nil) }) {
                        origSize = origOut.bytes.count
                        captureStatusText = String(localized: "Glitch \(JXLWords.bytes(made.bytes.count)) \u{00B7} original \(JXLWords.bytes(origOut.bytes.count))")
                    }
                }
                guard !Task.isCancelled else {
                    try? FileManager.default.removeItem(at: slotDir)
                    return
                }
                if let previousURL = captured?.jxlFileURL,
                   previousURL.resolvingSymlinksInPath().standardizedFileURL.path != jxlURL.resolvingSymlinksInPath().standardizedFileURL.path {
                    removeSupersededCapturedFile(previousURL)
                }
                captured = CapturedGlitch(
                    jxlBytes: made.bytes,
                    pngBytes: pngData,
                    jxlFileURL: jxlURL,
                    originalJXLSize: origSize
                )
                savedToPhotos = false
            } catch {
                guard !Task.isCancelled else { return }
                captureStatusText = JXLUserErrorFormatter.plainMessage(for: error)
            }
        })
    }

    public func saveCapturedJXLToPhotos() async -> Bool {
        guard let captured else { return false }
        do {
            _ = try await JXLPhotosService.saveJPEGXLFileToPhotoLibrary(
                fileURL: captured.jxlFileURL,
                preferredFilename: "\(sourceStem)-glitch.jxl"
            )
            savedToPhotos = true
            return true
        } catch {
            if JXLUserErrorFormatter.isUserCanceled(error) { return false }
            problemText = String(localized: "Save to Photos failed: \(JXLUserErrorFormatter.plainMessage(for: error))")
            return false
        }
    }

}
