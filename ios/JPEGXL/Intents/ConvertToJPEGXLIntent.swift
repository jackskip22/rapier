// SPDX-License-Identifier: MIT
// App Intents for Shortcuts, Siri, and Spotlight ("Convert to JPEG XL" and "Restore JPEG from JPEG XL").
// Runs inside the main app process (`openAppWhenRun = false`) so Shortcuts gets the full WKWebView
// WebAssembly SIMD engine and host memory budget without 24 MB SiriKit extension limits.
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

public struct ConvertToJPEGXLIntent: AppIntent {
    public static var title: LocalizedStringResource = "Convert to JPEG XL"
    public static var description = IntentDescription(
        "Converts one or more images to JPEG XL (.jxl) offline with rapier-jxl. Camera JPEG files restore exactly by default.",
        categoryName: "Images"
    )
    public static var openAppWhenRun: Bool = false

    @Parameter(
        title: "Images",
        description: "Images to convert to JPEG XL.",
        supportedContentTypes: [.image]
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

    public init() {}

    public init(
        images: [IntentFile],
        preset: JXLShortcutQualityPreset = .losslessJPEGAndHighPhotos,
        effort: Int = 7
    ) {
        self.images = images
        self.preset = preset
        self.effort = effort
    }

    public func perform() async throws -> some IntentResult & ReturnsValue<[IntentFile]> & ProvidesDialog {
        guard !images.isEmpty else {
            throw JXLError(code: "JXL_INPUT", message: "Provide at least one image to convert.")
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

        for (index, inputFile) in images.enumerated() {
            try Task.checkCancellation()
            let stagedURL = try Self.stageIntentInput(inputFile, index: index, into: scratchDir)
            defer { try? FileManager.default.removeItem(at: stagedURL) }
            let inSize = (try? stagedURL.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
            totalIn += inSize
            let isJPEG = JXLSignature.isJPEG(at: stagedURL)
                && !JXLImageAdmission.requiresColorManagedJPEGDecode(at: stagedURL)

            let encoded: JXLEncodeOutput
            if isJPEG && (preset == .losslessJPEGAndHighPhotos || preset == .exactLossless) {
                let rawData = try Data(contentsOf: stagedURL, options: .mappedIfSafe)
                encoded = try await JXLEngine.shared.recompressJPEG(
                    rawData,
                    effort: min(9, clampedEffort),
                    gainMap: true,
                    onProgress: nil
                )
            } else {
                let fidelity: JXLFidelity
                switch preset {
                case .losslessJPEGAndHighPhotos, .high90:
                    fidelity = .lossy(quality: 90)
                case .veryHigh95:
                    fidelity = .lossy(quality: 95)
                case .exactLossless:
                    fidelity = .exact
                }
                let options = JXLEncodeOptions(
                    fidelity: fidelity,
                    effort: clampedEffort,
                    jpegMode: preset == .high90 || preset == .veryHigh95 ? .reencodePixels : .preserveExactBytes,
                    preserveMetadata: true
                )
                encoded = try await JXLEngine.shared.encodeFile(
                    at: stagedURL,
                    options: options,
                    onProgress: nil
                )
            }

            totalOut += encoded.bytes.count
            let isJXLDNG = JXLDNGConverter.isJXLEncodedDNG(encoded.bytes)
            let outName = JXLFilesService.outputFilename(for: inputFile.filename, isProRAWDNG: isJXLDNG)
            let outType = isJXLDNG ? JXLUTType.dng : JXLUTType.jpegXL
            let intentOut = IntentFile(data: encoded.bytes, filename: outName, type: outType)
            outputs.append(intentOut)
        }

        let savedPercent = totalIn > 0 ? max(0, Int(((Double(totalIn - totalOut) / Double(totalIn)) * 100.0).rounded())) : 0
        let summary = outputs.count == 1
            ? "Converted 1 image to JPEG XL (\(savedPercent)% smaller)."
            : "Converted \(outputs.count) images to JPEG XL (\(savedPercent)% smaller)."

        return .result(value: outputs, dialog: IntentDialog(stringLiteral: summary))
    }

    fileprivate static func stageIntentInput(_ inputFile: IntentFile, index: Int, into directory: URL) throws -> URL {
        let cleanName = JXLSharedContainer.sanitizeFilename(
            inputFile.filename.isEmpty ? "Shortcut-\(index + 1).jpg" : inputFile.filename
        )
        let targetURL = directory.appendingPathComponent("\(index)-\(cleanName)", isDirectory: false)
        if let sourceURL = inputFile.fileURL {
            let scoped = sourceURL.startAccessingSecurityScopedResource()
            defer { if scoped { sourceURL.stopAccessingSecurityScopedResource() } }
            try JXLFilesService.coordinateReading(at: sourceURL) { coordinatedURL in
                let size = Int64((try? coordinatedURL.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
                try JXLDiskSpace.ensureAvailable(requiredBytes: size, at: directory)
                try FileManager.default.copyItem(at: coordinatedURL, to: targetURL)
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
    public static var title: LocalizedStringResource = "Restore Original JPEG from JPEG XL"
    public static var description = IntentDescription(
        "Rebuilds the exact original JPEG bytes from a losslessly recompressed JPEG XL (.jxl) file.",
        categoryName: "Images"
    )
    public static var openAppWhenRun: Bool = false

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
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            jxlBytes = try JXLFilesService.coordinateReading(at: url) { coordinated in
                try Data(contentsOf: coordinated, options: .mappedIfSafe)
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
    public static var title: LocalizedStringResource = "Convert new pictures"
    public static var description = IntentDescription(
        "Converts newly saved pictures, screenshots, and included camera photos to JPEG XL without opening the app.",
        categoryName: "Images"
    )
    public static var openAppWhenRun: Bool = false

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
                ? "Converted \(JXLWords.photos(outcome.converted)) to JPEG XL (\(JXLWords.bytes(outcome.savedBytes)) saved)."
                : "Converted \(JXLWords.photos(outcome.converted)) to JPEG XL."
            return .result(value: outcome.converted, dialog: IntentDialog(stringLiteral: text))
        }
        if outcome.skipped > 0 {
            return .result(
                value: 0,
                dialog: IntentDialog(stringLiteral: "No new pictures converted. \(JXLWords.photos(outcome.skipped)) left as is.")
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
