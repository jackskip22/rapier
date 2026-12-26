// SPDX-License-Identifier: MIT
import AppIntents
import Foundation
import UniformTypeIdentifiers

public enum JXLShortcutQualityPreset: String, AppEnum {
    case losslessJPEGAndHighPhotos
    case high90
    case veryHigh95
    case exactLossless

    public static var typeDisplayRepresentation: TypeDisplayRepresentation {
        "JPEG XL Fidelity"
    }

    public static var caseDisplayRepresentations: [JXLShortcutQualityPreset: DisplayRepresentation] {
        [
            .losslessJPEGAndHighPhotos: DisplayRepresentation(
                title: "Automatic (Exact JPEG, Quality 90 Others)",
                subtitle: "JPEG files restore exactly, and PNG and HEIC convert at quality 90."
            ),
            .high90: DisplayRepresentation(title: "High (Quality 90)"),
            .veryHigh95: DisplayRepresentation(title: "Very High (Quality 95)"),
            .exactLossless: DisplayRepresentation(title: "Exact Lossless"),
        ]
    }
}

extension JXLError: CustomLocalizedStringResourceConvertible {
    public var localizedStringResource: LocalizedStringResource {
        "\(JXLUserErrorFormatter.plainMessage(for: self))"
    }
}

public struct ConvertToJPEGXLIntent: AppIntent {
    public static let title: LocalizedStringResource = "Convert to JPEG XL"
    public static let description = IntentDescription(
        "Converts one or more images to JPEG XL (.jxl) offline with rapier-jxl. Camera JPEG files restore exactly by default.",
        categoryName: "Images"
    )
    public static let openAppWhenRun: Bool = true

    @Parameter(
        title: "Images",
        description: "Images, videos, or JPEG XL files to convert.",
        supportedContentTypes: [.image, .movie]
    )
    public var images: [IntentFile]

    @Parameter(title: "Fidelity", default: .losslessJPEGAndHighPhotos)
    public var preset: JXLShortcutQualityPreset

    @Parameter(
        title: "Effort",
        description: "1 (fastest) to 10 (smallest file). Default 7.",
        default: 7
    )
    public var effort: Int

    @Parameter(
        title: "Size limit (KB)",
        description: "Optional maximum output size in kilobytes (1 to 1000000)."
    )
    public var sizeLimitKB: Int?

    @Parameter(
        title: "Longer side",
        description: "Optional maximum longer edge in pixels."
    )
    public var longerSide: Int?

    @Parameter(
        title: "Remove location",
        default: false
    )
    public var removeLocation: Bool

    public init() {}

    public init(
        images: [IntentFile],
        preset: JXLShortcutQualityPreset = .losslessJPEGAndHighPhotos,
        effort: Int = 7,
        sizeLimitKB: Int? = nil,
        longerSide: Int? = nil,
        removeLocation: Bool = false
    ) {
        self.images = images
        self.preset = preset
        self.effort = effort
        self.sizeLimitKB = sizeLimitKB
        self.longerSide = longerSide
        self.removeLocation = removeLocation
    }

    public func perform() async throws -> some IntentResult & ReturnsValue<[IntentFile]> & ProvidesDialog {
        guard !images.isEmpty else {
            throw JXLError(code: "JXL_INPUT", plain: "Provide at least one image to convert.")
        }
        let clampedEffort = min(10, max(1, effort))
        var outputs: [IntentFile] = []
        outputs.reserveCapacity(images.count)
        var totalIn = 0
        var totalOut = 0
        let scratchDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("app.jpegxl.intent-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: scratchDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: scratchDir) }

        var firstFailure: Error?
        for (index, inputFile) in images.enumerated() {
            try Task.checkCancellation()
            do {
                let made = try await convert(inputFile, index: index, effort: clampedEffort, in: scratchDir)
                totalIn += made.inputBytes
                totalOut += made.outputBytes
                outputs.append(made.file)
            } catch {
                if JXLUserErrorFormatter.isUserCanceled(error) || images.count == 1 { throw error }
                if firstFailure == nil { firstFailure = error }
            }
        }
        if outputs.isEmpty, let firstFailure { throw firstFailure }

        let summary = Self.summary(of: outputs.map(\.filename), from: totalIn, to: totalOut)
        let failed = images.count - outputs.count
        let whole = failed == 0 ? summary : summary + " " + String(localized: "\(failed) photos could not be converted.")
        return .result(value: outputs, dialog: IntentDialog(stringLiteral: whole))
    }

    static func summary(of filenames: [String], from source: Int, to output: Int) -> String {
        var kinds: [String] = []
        for kind in filenames.map(JXLWords.kind) where !kinds.contains(kind) { kinds.append(kind) }
        let percent = source > 0 ? Int((Double(source - output) / Double(source) * 100).rounded()) : 0
        let (count, names) = (filenames.count, kinds.joined(separator: ", "))
        if percent > 0 { return String(localized: "Converted \(count) images to \(names) (\(percent)% smaller).") }
        if percent < 0 { return String(localized: "Converted \(count) images to \(names) (\(-percent)% larger).") }
        return String(localized: "Converted \(count) images to \(names).")
    }

    private func convert(
        _ inputFile: IntentFile,
        index: Int,
        effort clampedEffort: Int,
        in scratchDir: URL
    ) async throws -> (file: IntentFile, inputBytes: Int, outputBytes: Int) {
        let stagedURL = try Self.stageIntentInput(inputFile, index: index, into: scratchDir)
        defer { try? FileManager.default.removeItem(at: stagedURL) }
        let inSize = Log.io.catching("read shortcut input size", { try stagedURL.resourceValues(forKeys: [.fileSizeKey]) })?.fileSize ?? 0
        let resolvedMaxBytes: Int? = {
            guard let kb = sizeLimitKB, kb > 0 else { return nil }
            let (bytes, overflow) = kb.multipliedReportingOverflow(by: 1_000)
            return JXLByteLimitParser.clamp(overflow ? JXLByteLimitParser.maxBytes : bytes)
        }()
        let resolvedLongerSide: Int? = {
            guard let side = longerSide, side > 0 else { return nil }
            return side
        }()

        if JXLSignature.isValidJPEGXL(at: stagedURL) {
            let rawJXL = try Data(contentsOf: stagedURL, options: .mappedIfSafe)
            let header = try await JXLEngine.shared.inspect(rawJXL)
            if header.hasJPEGReconstruction {
                let restored: (bytes: Data, locationRemoved: Bool)
                do {
                    restored = try await JXLEngine.shared.restoreJPEG(rawJXL, removeLocation: removeLocation)
                } catch where !JXLUserErrorFormatter.isUserCanceled(error) {
                    throw JXLError(code: "JXL_RECONSTRUCTION", plain: "Could not restore original JPEG: \(JXLUserErrorFormatter.plainMessage(for: error))")
                }
                let outName = JXLFilesService.outputFilename(for: inputFile.filename, isRestoredJPEG: true)
                return (IntentFile(data: restored.bytes, filename: outName, type: .jpeg), inSize, restored.bytes.count)
            } else {
                let decoded = try await JXLEngine.shared.decode(rawJXL, removeLocation: removeLocation)
                let pngData = try JXLZipArchive.encodePNGData(from: decoded)
                let outName = JXLFilesService.outputFilename(for: inputFile.filename, overrideExtension: "png")
                return (IntentFile(data: pngData, filename: outName, type: .png), inSize, pngData.count)
            }
        }

        let mediaFidelity: JXLFidelity = {
            switch preset {
            case .losslessJPEGAndHighPhotos, .high90:
                return .lossy(quality: 90)
            case .veryHigh95:
                return .lossy(quality: 95)
            case .exactLossless:
                return .exact
            }
        }()

        if let videoRoute = JXLVideoContainerRouter.classify(fileAt: stagedURL) {
            let effectiveSide = mediaFidelity == .exact ? nil : resolvedLongerSide
            let videoSeq = try await JXLMakerMediaReader.readVideoForQueue(
                at: stagedURL,
                fileSize: inSize,
                route: videoRoute,
                longerSide: effectiveSide,
                engine: JXLEngine.shared
            )
            let animOptions = JXLEncodeOptions(
                fidelity: mediaFidelity,
                effort: min(9, clampedEffort),
                maxBytes: mediaFidelity == .exact ? nil : resolvedMaxBytes,
                preserveMetadata: true,
                longerSide: effectiveSide,
                removeLocation: removeLocation
            )
            let fitted = try await JXLConversionQueue.encodeAnimationFittingBudget(
                engine: JXLEngine.shared,
                width: videoSeq.width,
                height: videoSeq.height,
                loops: 0,
                frames: videoSeq.frames,
                options: animOptions
            )
            let outName = JXLFilesService.outputFilename(for: inputFile.filename)
            return (IntentFile(data: fitted.output.bytes, filename: outName, type: JXLUTType.jpegXL), inSize, fitted.output.bytes.count)
        }

        try await JXLEngine.shared.refuseBroken(at: stagedURL)
        if JXLMakerMediaReader.isMultiFrameAnimatedImage(at: stagedURL) {
            let effectiveSide = mediaFidelity == .exact ? nil : resolvedLongerSide
            let animSeq = try JXLMakerMediaReader.readFullAnimationFrames(
                at: stagedURL,
                longerSide: effectiveSide,
                allowBudgetTrim: true
            )
            let effectiveAnimFidelity: JXLFidelity = (animSeq.isAPNG && resolvedMaxBytes == nil) ? .exact : mediaFidelity
            let animOptions = JXLEncodeOptions(
                fidelity: effectiveAnimFidelity,
                effort: min(9, clampedEffort),
                maxBytes: effectiveAnimFidelity == .exact ? nil : resolvedMaxBytes,
                preserveMetadata: true,
                longerSide: effectiveSide,
                removeLocation: removeLocation
            )
            let fitted = try await JXLConversionQueue.encodeAnimationFittingBudget(
                engine: JXLEngine.shared,
                width: animSeq.width,
                height: animSeq.height,
                loops: animSeq.loops,
                frames: animSeq.frames,
                colorSpace: animSeq.colorSpace,
                iccProfile: animSeq.iccProfile,
                exifBytes: animSeq.exifBytes,
                xmpBytes: animSeq.xmpBytes,
                options: animOptions
            )
            let outName = JXLFilesService.outputFilename(for: inputFile.filename)
            return (IntentFile(data: fitted.output.bytes, filename: outName, type: JXLUTType.jpegXL), inSize, fitted.output.bytes.count)
        }

        let rawIsJPEG = JXLSignature.isJPEG(at: stagedURL)
        let requiresColorManagedJPEG = rawIsJPEG && JXLImageAdmission.requiresColorManagedJPEGDecode(at: stagedURL)
        let canDirectRecompressJPEG = rawIsJPEG && !requiresColorManagedJPEG && clampedEffort < 10

        let encoded: JXLEncodeOutput
        if canDirectRecompressJPEG
            && !removeLocation
            && resolvedMaxBytes == nil
            && resolvedLongerSide == nil
            && (preset == .losslessJPEGAndHighPhotos || preset == .exactLossless) {
            do {
                let rawData = try Data(contentsOf: stagedURL, options: .mappedIfSafe)
                func carry() async throws -> JXLEncodeOutput {
                    try await JXLEngine.shared.recompressJPEG(rawData, effort: min(9, clampedEffort), gainMap: true, onProgress: nil)
                }
                do {
                    encoded = try await carry()
                } catch let error as JXLError where error.isTransientWorkerFailure {
                    encoded = try await carry()
                }
            } catch is CancellationError {
                throw CancellationError()
            } catch let fatalErr as JXLError where fatalErr.isNonFallbackEncodeFailure {
                throw fatalErr
            } catch {
                let fallbackOptions = JXLEncodeOptions(
                    fidelity: .exact,
                    effort: clampedEffort,
                    jpegMode: .reencodePixels,
                    preserveMetadata: true,
                    removeLocation: removeLocation
                )
                encoded = try await JXLEngine.shared.encodeFile(
                    at: stagedURL,
                    options: fallbackOptions,
                    onProgress: nil
                )
            }
        } else {
            var fidelity: JXLFidelity
            switch preset {
            case .losslessJPEGAndHighPhotos:
                fidelity = rawIsJPEG ? .exact : .lossy(quality: 90)
            case .high90:
                fidelity = .lossy(quality: 90)
            case .veryHigh95:
                fidelity = .lossy(quality: 95)
            case .exactLossless:
                fidelity = .exact
            }
            if (resolvedMaxBytes != nil || resolvedLongerSide != nil) && preset == .losslessJPEGAndHighPhotos {
                fidelity = .lossy(quality: 90)
            }
            let jpegMode: JXLJPEGMode
            switch fidelity {
            case .lossy, .ssimulacra2:
                jpegMode = .reencodePixels
            case .exact:
                jpegMode = (clampedEffort >= 10 || requiresColorManagedJPEG) ? .reencodePixels : .preserveExactBytes
            }
            let options = JXLEncodeOptions(
                fidelity: fidelity,
                effort: clampedEffort,
                jpegMode: jpegMode,
                maxBytes: fidelity == .exact ? nil : resolvedMaxBytes,
                preserveMetadata: true,
                longerSide: fidelity == .exact ? nil : resolvedLongerSide,
                removeLocation: removeLocation
            )
            encoded = try await JXLEngine.shared.encodeFile(
                at: stagedURL,
                options: options,
                onProgress: nil
            )
        }

        let isJXLDNG = JXLDNGConverter.isJXLEncodedDNG(encoded.bytes)
        let outName = JXLFilesService.outputFilename(for: inputFile.filename, isProRAWDNG: isJXLDNG)
        let outType = isJXLDNG ? JXLUTType.dng : JXLUTType.jpegXL
        return (IntentFile(data: encoded.bytes, filename: outName, type: outType), inSize, encoded.bytes.count)
    }

    fileprivate static func stageIntentInput(_ inputFile: IntentFile, index: Int, into directory: URL) throws -> URL {
        let cleanName = JXLSharedContainer.sanitizeFilename(
            inputFile.filename.isEmpty ? "Shortcut-\(index + 1).jpg" : inputFile.filename
        )
        let targetURL = directory.appendingPathComponent("\(index)-\(cleanName)", isDirectory: false)
        if let sourceURL = inputFile.fileURL {
            try JXLSecurityScopeGate.withAccess(to: sourceURL) {
                try JXLFilesService.coordinateReading(at: sourceURL) { coordinatedURL in
                    let size = Int64(Log.io.catching("read shortcut coordinated size", { try coordinatedURL.resourceValues(forKeys: [.fileSizeKey]) })?.fileSize ?? 0)
                    try JXLDiskSpace.ensureAvailable(requiredBytes: size, at: directory)
                    try FileManager.default.copyItem(at: coordinatedURL, to: targetURL)
                    JXLScopedFileAccess.normalizeStagedFile(targetURL)
                }
            }
            return targetURL
        }
        let raw = inputFile.data
        try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(raw.count), at: directory)
        try raw.write(to: targetURL, options: .atomic)
        return targetURL
    }
}

public struct RestoreJPEGFromJXLIntent: AppIntent {
    public static let title: LocalizedStringResource = "Restore Original JPEG from JPEG XL"
    public static let description = IntentDescription(
        "Rebuilds the exact original JPEG bytes from a losslessly recompressed JPEG XL (.jxl) file.",
        categoryName: "Images"
    )
    public static let openAppWhenRun: Bool = true

    @Parameter(
        title: "JPEG XL File",
        description: "A JPEG XL file containing lossless JPEG reconstruction data."
    )
    public var file: IntentFile

    public init() {}

    public init(file: IntentFile) {
        self.file = file
    }

    public func perform() async throws -> some IntentResult & ReturnsValue<IntentFile> & ProvidesDialog {
        let jxlBytes: Data
        if let url = file.fileURL {
            jxlBytes = try JXLSecurityScopeGate.withAccess(to: url) {
                try JXLFilesService.coordinateReading(at: url) { coordinated in
                    try Data(contentsOf: coordinated)
                }
            }
        } else {
            jxlBytes = file.data
        }
        let restored = try await JXLEngine.shared.restoreJPEG(jxlBytes)
        let outName = JXLFilesService.outputFilename(for: file.filename, isRestoredJPEG: true)
        let outFile = IntentFile(data: restored, filename: outName, type: .jpeg)
        return .result(value: outFile, dialog: "Restored the original JPEG (\(JXLWords.bytes(restored.count))).")
    }
}

public struct ConvertNewPicturesIntent: AppIntent {
    public static let title: LocalizedStringResource = "Convert new pictures"
    public static let description = IntentDescription(
        "Converts newly saved pictures, screenshots, and included camera photos to JPEG XL.",
        categoryName: "Images"
    )
    public static let openAppWhenRun: Bool = true

    public init() {}

    public func perform() async throws -> some IntentResult & ReturnsValue<Int> & ProvidesDialog {
        let outcome = await JXLAutoPhotoConverter.shared.runShortcutPass()
        guard outcome.featureEnabled else {
            return .result(
                value: 0,
                dialog: IntentDialog("Turn on Convert new pictures to JPEG XL in Settings first.")
            )
        }
        if outcome.converted > 0 {
            let text = outcome.savedBytes > 0
                ? String(localized: "Converted \(outcome.converted) photos to JPEG XL (\(JXLWords.bytes(outcome.savedBytes)) saved).")
                : String(localized: "Converted \(outcome.converted) photos to JPEG XL.")
            return .result(value: outcome.converted, dialog: IntentDialog(stringLiteral: text))
        }
        if outcome.skipped > 0 {
            return .result(
                value: 0,
                dialog: IntentDialog(stringLiteral: String(localized: "No new pictures converted. \(outcome.skipped) photos left as is."))
            )
        }
        return .result(value: 0, dialog: IntentDialog("No new pictures to convert."))
    }
}

public struct JPEGXLShortcutsProvider: AppShortcutsProvider {
    public static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: ConvertNewPicturesIntent(),
            phrases: [
                "Convert new pictures in \(.applicationName)",
                "Convert new photos with \(.applicationName)",
            ],
            shortTitle: "Convert new pictures",
            systemImageName: "photo.badge.checkmark"
        )
        AppShortcut(
            intent: ConvertToJPEGXLIntent(),
            phrases: [
                "Convert to JPEG XL in \(.applicationName)",
                "Convert photos to JPEG XL with \(.applicationName)",
                "Compress images with \(.applicationName)",
            ],
            shortTitle: "Convert to JPEG XL",
            systemImageName: "photo.badge.arrow.down"
        )
        AppShortcut(
            intent: RestoreJPEGFromJXLIntent(),
            phrases: [
                "Restore original JPEG in \(.applicationName)",
            ],
            shortTitle: "Restore JPEG",
            systemImageName: "arrow.uturn.backward.square"
        )
    }
}
