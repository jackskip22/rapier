// SPDX-License-Identifier: MIT
// Security-scoped Files app intake (single file, multiple files, or recursive folder), atomic `.jxl` / `.dng`
// writing preserving original filenames, `FileDocument` conformance for SwiftUI `.fileExporter`, and native share-sheet URL staging.
import Foundation
import SwiftUI
import UIKit
import UniformTypeIdentifiers

public struct JXLFileDocument: FileDocument {
    public static var readableContentTypes: [UTType] {
        [JXLUTType.jpegXL, JXLUTType.dng, .jpeg, .png, .zip]
    }
    public static var writableContentTypes: [UTType] {
        [JXLUTType.jpegXL, JXLUTType.dng, .jpeg, .png, .zip]
    }

    public var data: Data
    public var sourceFileURL: URL?

    public init(data: Data) {
        self.data = data
        self.sourceFileURL = nil
    }

    public init(fileURL: URL) {
        self.data = Data()
        self.sourceFileURL = fileURL
    }

    public init(configuration: ReadConfiguration) throws {
        guard let bytes = configuration.file.regularFileContents else {
            throw JXLError(code: "JXL_IO", message: "Could not read document contents.")
        }
        self.data = bytes
        self.sourceFileURL = nil
    }

    public func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        if let sourceFileURL, FileManager.default.fileExists(atPath: sourceFileURL.path) {
            let mapped = try Data(contentsOf: sourceFileURL, options: .alwaysMapped)
            return FileWrapper(regularFileWithContents: mapped)
        }
        return FileWrapper(regularFileWithContents: data)
    }
}

public struct JXLImportedFile: Equatable, Sendable, Identifiable {
    public let id: String
    public let originalFilename: String
    public let stagedURL: URL
    public let byteCount: Int
    public let sha256: String
    public let sourceMetadata: JXLAssetMetadata?

    public init(
        id: String = UUID().uuidString.lowercased(),
        originalFilename: String,
        stagedURL: URL,
        byteCount: Int,
        sha256: String,
        sourceMetadata: JXLAssetMetadata? = nil
    ) {
        self.id = id
        self.originalFilename = originalFilename
        self.stagedURL = stagedURL
        self.byteCount = byteCount
        self.sha256 = sha256
        self.sourceMetadata = sourceMetadata
    }
}

public enum JXLFilesService {
    public static let supportedExtensions: Set<String> = [
        "jpg", "jpeg", "png", "heic", "heif", "dng", "webp", "gif", "tif", "tiff", "exr", "hdr", "jxl",
    ]

    /// Copies selected security-scoped file or directory URLs into a local staging folder so background
    /// conversion jobs can read them safely after the Files picker scope closes.
    public static func importSecurityScopedURLs(_ urls: [URL]) throws -> [JXLImportedFile] {
        let stagingDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("app.jpegxl.files-in-\(UUID().uuidString.lowercased())", isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: stagingDir, withIntermediateDirectories: true)
        } catch {
            throw JXLDiskSpace.normalizeWriteError(error)
        }

        var imported: [JXLImportedFile] = []
        do {
            for url in urls {
                let scoped = url.startAccessingSecurityScopedResource()
                defer {
                    if scoped { url.stopAccessingSecurityScopedResource() }
                }

                try coordinateReading(at: url) { coordinatedURL in
                    var isDir: ObjCBool = false
                    guard FileManager.default.fileExists(atPath: coordinatedURL.path, isDirectory: &isDir) else {
                        return
                    }

                    if isDir.boolValue {
                        if let enumerator = FileManager.default.enumerator(
                            at: coordinatedURL,
                            includingPropertiesForKeys: [.isRegularFileKey, .fileSizeKey],
                            options: [.skipsHiddenFiles]
                        ) {
                            for case let childURL as URL in enumerator where isSupportedImageFile(childURL) {
                                do {
                                    let item = try stageSingleFile(childURL, into: stagingDir)
                                    imported.append(item)
                                } catch where JXLDiskSpace.isOutOfSpaceError(error) {
                                    throw JXLDiskSpace.normalizeWriteError(error)
                                } catch {
                                    continue
                                }
                            }
                        }
                    } else if isSupportedImageFile(coordinatedURL) {
                        let item = try stageSingleFile(coordinatedURL, into: stagingDir)
                        imported.append(item)
                    }
                }
            }
        } catch {
            try? FileManager.default.removeItem(at: stagingDir)
            throw JXLDiskSpace.normalizeWriteError(error)
        }
        if imported.isEmpty {
            try? FileManager.default.removeItem(at: stagingDir)
        }
        return imported
    }

    /// Writes verified `.jxl` (or DNG 1.7 with JPEG XL inside when the ProRAW switch is on) data to disk,
    /// keeping the original filename stem (and original `.DNG` / `.dng` extension case for DNG outputs).
    @discardableResult
    public static func writeOutputFile(
        jxlData: Data,
        preferredStem: String,
        in directory: URL? = nil,
        header: JXLHeaderInfo? = nil,
        indexInSpotlight: Bool = true
    ) throws -> URL {
        let isJXL = JXLSignature.isValidJPEGXL(jxlData)
        let isJXLDNG = !isJXL && JXLDNGConverter.isJXLEncodedDNG(jxlData)
        guard isJXL || isJXLDNG else {
            throw JXLError(code: "JXL_DECODE", message: "Refused to write invalid JPEG XL output file.")
        }
        let targetDir: URL
        if let directory {
            targetDir = directory
        } else {
            let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first
                ?? FileManager.default.temporaryDirectory
            targetDir = docs.appendingPathComponent("Converted", isDirectory: true)
        }
        do {
            try FileManager.default.createDirectory(at: targetDir, withIntermediateDirectories: true)
        } catch {
            throw JXLDiskSpace.normalizeWriteError(error)
        }
        try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(jxlData.count), at: targetDir)

        let rawStem = (preferredStem as NSString).deletingPathExtension
        let cleanStem = JXLSharedContainer.sanitizeFilename(rawStem.isEmpty ? preferredStem : rawStem)
        let targetExt = isJXLDNG ? preservedDNGExtension(from: preferredStem) : "jxl"
        let outURL = uniqueFileURL(in: targetDir, stem: cleanStem, ext: targetExt)
        do {
            try jxlData.write(to: outURL, options: .atomic)
        } catch {
            try? FileManager.default.removeItem(at: outURL)
            throw JXLDiskSpace.normalizeWriteError(error)
        }

        if indexInSpotlight && isJXL {
            JXLSpotlightIndexer.indexJPEGXLFile(at: outURL, byteCount: jxlData.count, header: header)
        }
        return outURL
    }

    /// Writes a restored JPEG or decoded PNG produced when converting a `.jxl` file back.
    @discardableResult
    public static func writeConvertedBackFile(
        data: Data,
        preferredStem: String,
        ext: String,
        in directory: URL
    ) throws -> URL {
        guard !data.isEmpty else {
            throw JXLError(code: "JXL_DECODE", message: "Restored output is empty.")
        }
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        } catch {
            throw JXLDiskSpace.normalizeWriteError(error)
        }
        try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(data.count), at: directory)
        let rawStem = (preferredStem as NSString).deletingPathExtension
        let cleanStem = JXLSharedContainer.sanitizeFilename(rawStem.isEmpty ? "Image" : rawStem)
        let cleanExt = ext.trimmingCharacters(in: CharacterSet(charactersIn: ".")).lowercased()
        let outURL = uniqueFileURL(in: directory, stem: cleanStem, ext: cleanExt.isEmpty ? "png" : cleanExt)
        do {
            try data.write(to: outURL, options: .atomic)
        } catch {
            try? FileManager.default.removeItem(at: outURL)
            throw JXLDiskSpace.normalizeWriteError(error)
        }
        return outURL
    }

    /// Renames an existing output file inside `directory` to `newStem`, avoiding collisions.
    public static func renameOutputFile(at currentURL: URL, toStem newStem: String, in directory: URL) throws -> URL {
        let standardizedCurrent = currentURL.standardizedFileURL
        let standardizedDir = directory.standardizedFileURL
        guard standardizedCurrent.deletingLastPathComponent().path == standardizedDir.path,
              FileManager.default.fileExists(atPath: standardizedCurrent.path) else {
            return currentURL
        }
        let ext = standardizedCurrent.pathExtension.isEmpty ? "jxl" : standardizedCurrent.pathExtension
        let cleanStem = JXLSharedContainer.sanitizeFilename(newStem)
        let desired = standardizedDir.appendingPathComponent("\(cleanStem).\(ext)", isDirectory: false)
        if desired.standardizedFileURL.path == standardizedCurrent.path {
            return currentURL
        }
        let dst = uniqueFileURL(in: standardizedDir, stem: cleanStem, ext: ext)
        try FileManager.default.moveItem(at: standardizedCurrent, to: dst)
        JXLSpotlightIndexer.removeIndexedFile(at: standardizedCurrent)
        if dst.pathExtension.lowercased() == "jxl" {
            let size = (try? dst.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
            JXLSpotlightIndexer.indexJPEGXLFile(at: dst, byteCount: size)
        }
        return dst
    }

    public static func outputFilename(
        for sourceFilename: String,
        isRestoredJPEG: Bool = false,
        isProRAWDNG: Bool = false,
        overrideExtension: String? = nil
    ) -> String {
        let stem = (sourceFilename as NSString).deletingPathExtension
        let clean = JXLSharedContainer.sanitizeFilename(stem.isEmpty ? "Image" : stem)
        if let overrideExtension, !overrideExtension.isEmpty {
            let trimmed = overrideExtension.trimmingCharacters(in: CharacterSet(charactersIn: "."))
            return "\(clean).\(trimmed)"
        }
        if isProRAWDNG {
            return "\(clean).\(preservedDNGExtension(from: sourceFilename))"
        }
        return isRestoredJPEG ? "\(clean).jpg" : "\(clean).jxl"
    }

    public static func contentType(forExtension ext: String) -> UTType {
        switch ext.lowercased() {
        case "jpg", "jpeg": return .jpeg
        case "png": return .png
        case "dng": return JXLUTType.dng
        case "zip": return .zip
        default: return JXLUTType.jpegXL
        }
    }

    static func preservedDNGExtension(from sourceFilename: String) -> String {
        let ext = (sourceFilename as NSString).pathExtension
        if ext.lowercased() == "dng" {
            return ext
        }
        return "dng"
    }

    /// How many photos a pick will convert, counted from names only (nothing is copied). A folder counts the images
    /// inside it the way the import does. Nil when a folder cannot be read, so the sheet says plain "Convert".
    public static func supportedImageCount(in urls: [URL]) -> Int? {
        var total = 0
        for url in urls {
            let scoped = url.startAccessingSecurityScopedResource()
            defer {
                if scoped { url.stopAccessingSecurityScopedResource() }
            }
            let counted: Int? = try? coordinateReading(at: url) { coordinatedURL in
                var isDir: ObjCBool = false
                guard FileManager.default.fileExists(atPath: coordinatedURL.path, isDirectory: &isDir) else { return nil }
                if isDir.boolValue {
                    guard let enumerator = FileManager.default.enumerator(
                        at: coordinatedURL,
                        includingPropertiesForKeys: nil,
                        options: [.skipsHiddenFiles]
                    ) else { return nil }
                    var dirCount = 0
                    for case let child as URL in enumerator where isSupportedImageFile(child) {
                        dirCount += 1
                    }
                    return dirCount
                }
                return 1
            }
            guard let counted else { return nil }
            total += counted
        }
        return total
    }

    /// Coordinates reading external iCloud Drive / File Provider URLs via `NSFileCoordinator`,
    /// while fast-pathing URLs already inside the app's own sandbox or bundle directories.
    public static func coordinateReading<T>(at url: URL, accessor: (URL) throws -> T) throws -> T {
        let stdPath = url.standardizedFileURL.path
        let homePath = URL(fileURLWithPath: NSHomeDirectory()).standardizedFileURL.path
        let tempPath = FileManager.default.temporaryDirectory.standardizedFileURL.path
        let bundlePath = Bundle.main.bundleURL.standardizedFileURL.path
        if stdPath.hasPrefix(homePath) || stdPath.hasPrefix(tempPath) || stdPath.hasPrefix(bundlePath) {
            return try accessor(url)
        }
        let coordinator = NSFileCoordinator(filePresenter: nil)
        var coordinatorError: NSError?
        var result: Result<T, Error>?
        coordinator.coordinate(readingItemAt: url, options: .withoutChanges, error: &coordinatorError) { coordinatedURL in
            result = Result { try accessor(coordinatedURL) }
        }
        if let coordinatorError {
            throw coordinatorError
        }
        guard let result else {
            throw JXLError(code: "JXL_IO", message: "Could not read selected file.")
        }
        return try result.get()
    }

    public static func isSupportedImageFile(_ url: URL) -> Bool {
        let ext = url.pathExtension.lowercased()
        if supportedExtensions.contains(ext) { return true }
        if let type = UTType(filenameExtension: ext), type.conforms(to: .image) {
            return true
        }
        return false
    }

    private static func stageSingleFile(_ url: URL, into stagingDir: URL) throws -> JXLImportedFile {
        let sourceSize = Int64((try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
        try JXLDiskSpace.ensureAvailable(requiredBytes: sourceSize, at: stagingDir)
        let cleanName = JXLSharedContainer.sanitizeFilename(url.lastPathComponent)
        let dst = stagingDir.appendingPathComponent("\(UUID().uuidString.prefix(8))-\(cleanName)", isDirectory: false)
        do {
            try FileManager.default.copyItem(at: url, to: dst)
        } catch {
            try? FileManager.default.removeItem(at: dst)
            throw JXLDiskSpace.normalizeWriteError(error)
        }
        let size = (try dst.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        guard size > 0 else {
            try? FileManager.default.removeItem(at: dst)
            throw JXLError(code: "JXL_INPUT", message: "File '\(cleanName)' is empty.")
        }
        let digest = try JXLDigest.sha256Hex(fileAt: dst)
        let headerMeta = JXLPhotosService.fallbackAssetMetadata(at: dst, originalFilename: cleanName)
        return JXLImportedFile(
            originalFilename: cleanName,
            stagedURL: dst,
            byteCount: size,
            sha256: digest,
            sourceMetadata: headerMeta
        )
    }

    private static func uniqueFileURL(in directory: URL, stem: String, ext: String) -> URL {
        var candidate = directory.appendingPathComponent("\(stem).\(ext)", isDirectory: false)
        var counter = 2
        while FileManager.default.fileExists(atPath: candidate.path) {
            candidate = directory.appendingPathComponent("\(stem)-\(counter).\(ext)", isDirectory: false)
            counter += 1
        }
        return candidate
    }
}
