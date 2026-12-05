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

        for inputFile in images {
            try Task.checkCancellation()
            let rawData = inputFile.data
            totalIn += rawData.count
            let isJPEG = JXLSignature.isJPEG(rawData) && !JXLImageAdmission.requiresColorManagedJPEGDecode(data: rawData)

            let encoded: JXLEncodeOutput
            if isJPEG && (preset == .losslessJPEGAndHighPhotos || preset == .exactLossless) {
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
                encoded = try await JXLEngine.shared.encode(
                    rawData,
                    fileName: inputFile.filename,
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
        let restored = try await JXLEngine.shared.restoreJPEG(file.data)
        let outName = JXLFilesService.outputFilename(for: file.filename, isRestoredJPEG: true)
        let outFile = IntentFile(data: restored, filename: outName, type: .jpeg)
        return .result(value: outFile, dialog: "Restored the original JPEG (\(JXLWords.bytes(restored.count))).")
    }
}

public struct JPEGXLShortcutsProvider: AppShortcutsProvider {
    public static var appShortcuts: [AppShortcut] {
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
