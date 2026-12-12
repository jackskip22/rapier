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

        JXLScopedFileAccess.normalizeDirectoryProtection(stagingDir)
        var imported: [JXLImportedFile] = []
        var firstCloudError: JXLError?
        do {
            for url in urls {
                let scopeLease = JXLSecurityScopeGate.acquire([url])
                defer {
                    scopeLease.release()
                }

                let unwrappedTop = JXLScopedFileAccess.unwrapICloudPlaceholderURL(url)
                if unwrappedTop.placeholderURL != nil {
                    guard isSupportedImageFile(unwrappedTop.logicalURL) else { continue }
                    let item = try coordinateReading(at: url) { coordinatedURL in
                        try stageSingleFile(coordinatedURL, logicalFilename: unwrappedTop.logicalURL.lastPathComponent, into: stagingDir)
                    }
                    imported.append(item)
                    continue
                }

                try coordinateReading(at: url) { coordinatedURL in
                    var isDir: ObjCBool = false
                    guard FileManager.default.fileExists(atPath: coordinatedURL.path, isDirectory: &isDir) else {
                        return
                    }

                    if isDir.boolValue {
                        if let children = JXLScopedFileAccess.visibleFiles(in: coordinatedURL, recursive: true) {
                            for childURL in children where isSupportedImageFile(childURL) {
                                let logicalName = JXLScopedFileAccess.unwrapICloudPlaceholderURL(childURL).logicalURL.lastPathComponent
                                do {
                                    let item = try coordinateReading(at: childURL) { materializedChild in
                                        try stageSingleFile(materializedChild, logicalFilename: logicalName, into: stagingDir)
                                    }
                                    imported.append(item)
                                } catch where JXLDiskSpace.isOutOfSpaceError(error) {
                                    throw JXLDiskSpace.normalizeWriteError(error)
                                } catch let jxlErr as JXLError where jxlErr.code == "JXL_ICLOUD" {
                                    if firstCloudError == nil { firstCloudError = jxlErr }
                                    continue
                                } catch {
                                    continue
                                }
                            }
                        }
                    } else if isSupportedImageFile(coordinatedURL) {
                        let item = try stageSingleFile(coordinatedURL, logicalFilename: unwrappedTop.logicalURL.lastPathComponent, into: stagingDir)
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
            if let firstCloudError {
                throw firstCloudError
            }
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
            JXLScopedFileAccess.normalizeDirectoryProtection(targetDir)
            try jxlData.write(to: outURL, options: .atomic)
            JXLScopedFileAccess.normalizeStagedFile(outURL)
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
            JXLScopedFileAccess.normalizeDirectoryProtection(directory)
            try data.write(to: outURL, options: .atomic)
            JXLScopedFileAccess.normalizeStagedFile(outURL)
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
            let scopeLease = JXLSecurityScopeGate.acquire([url])
            defer {
                scopeLease.release()
            }
            let unwrapped = JXLScopedFileAccess.unwrapICloudPlaceholderURL(url)
            if let placeholder = unwrapped.placeholderURL, FileManager.default.fileExists(atPath: placeholder.path) {
                total += isSupportedImageFile(unwrapped.logicalURL) ? 1 : 0
                continue
            }
            let counted: Int? = try? coordinateReading(at: url, forMetadataOnly: true) { coordinatedURL in
                var isDir: ObjCBool = false
                guard FileManager.default.fileExists(atPath: coordinatedURL.path, isDirectory: &isDir) else { return nil }
                if isDir.boolValue {
                    guard let children = JXLScopedFileAccess.visibleFiles(in: coordinatedURL, recursive: true) else {
                        return nil
                    }
                    return children.reduce(0) { acc, child in
                        acc + (isSupportedImageFile(child) ? 1 : 0)
                    }
                }
                return 1
            }
            guard let counted else { return nil }
            total += counted
        }
        return total
    }

    /// Coordinates reading external iCloud Drive / File Provider URLs via `NSFileCoordinator`,
    /// triggering ubiquitous download when needed and unwrapping `.icloud` placeholder filenames.
    public static func coordinateReading<T>(
        at url: URL,
        forMetadataOnly: Bool = false,
        accessor: (URL) throws -> T
    ) throws -> T {
        try JXLScopedFileAccess.coordinateReading(at: url, forMetadataOnly: forMetadataOnly, accessor: accessor)
    }

    /// Removes transient Open-In copies placed inside `Documents/Inbox/` after local staging finishes,
    /// without touching external in-place security-scoped files.
    public static func removeInboxCopyIfOwned(_ url: URL, documentsDirectoryOverride: URL? = nil) {
        guard url.isFileURL else { return }
        let docsRoot = documentsDirectoryOverride
            ?? FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first
        guard let docsRoot else { return }
        let inboxPath = docsRoot.appendingPathComponent("Inbox", isDirectory: true)
            .resolvingSymlinksInPath().standardizedFileURL.path
        let resolvedFile = url.resolvingSymlinksInPath().standardizedFileURL
        guard resolvedFile.deletingLastPathComponent().path == inboxPath else { return }
        try? FileManager.default.removeItem(at: resolvedFile)
    }

    public static func isSupportedImageFile(_ url: URL) -> Bool {
        let logical = JXLScopedFileAccess.unwrapICloudPlaceholderURL(url).logicalURL
        let ext = logical.pathExtension.lowercased()
        if supportedExtensions.contains(ext) { return true }
        if let type = UTType(filenameExtension: ext), type.conforms(to: .image) {
            return true
        }
        return false
    }

    private static func stageSingleFile(_ url: URL, logicalFilename: String? = nil, into stagingDir: URL) throws -> JXLImportedFile {
        let rawName = logicalFilename ?? JXLScopedFileAccess.unwrapICloudPlaceholderURL(url).logicalURL.lastPathComponent
        let cleanName = JXLSharedContainer.sanitizeFilename(rawName)
        if url.lastPathComponent.lowercased().hasSuffix(".icloud") || JXLScopedFileAccess.isBinaryPlistPlaceholder(at: url) {
            throw JXLScopedFileAccess.icloudUnavailableError(filename: cleanName)
        }
        let sourceSize = Int64((try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
        try JXLDiskSpace.ensureAvailable(requiredBytes: sourceSize, at: stagingDir)
        let dst = stagingDir.appendingPathComponent("\(UUID().uuidString.prefix(8))-\(cleanName)", isDirectory: false)
        do {
            try FileManager.default.copyItem(at: url, to: dst)
            JXLScopedFileAccess.normalizeStagedFile(dst)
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

public enum JXLDropStager {
    /// Stages iPad Split View / Slide Over `NSItemProvider` drops from Photos.app, Files.app (files, folders, `.icloud`),
    /// Safari, and Notes into an owned temporary `app.jpegxl.drop-<uuid>` folder with upright orientation and normalized permissions.
    public static func stageProviders(
        _ providers: [NSItemProvider],
        allowVideo: Bool = false
    ) async -> (urls: [URL], stagingDirectory: URL?) {
        guard !providers.isEmpty else { return ([], nil) }
        let stagingDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("app.jpegxl.drop-\(UUID().uuidString.lowercased())", isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: stagingDir, withIntermediateDirectories: true)
            JXLScopedFileAccess.normalizeDirectoryProtection(stagingDir)
        } catch {
            return ([], nil)
        }

        var collected: [URL] = []
        for (index, provider) in providers.enumerated() {
            let staged = await stageSingleProvider(provider, index: index, allowVideo: allowVideo, into: stagingDir)
            collected.append(contentsOf: staged)
        }

        if collected.isEmpty {
            try? FileManager.default.removeItem(at: stagingDir)
            return ([], nil)
        }
        return (collected, stagingDir)
    }

    private static func stageSingleProvider(
        _ provider: NSItemProvider,
        index: Int,
        allowVideo: Bool,
        into directory: URL
    ) async -> [URL] {
        let reg = provider.registeredTypeIdentifiers
        let hasMediaType = provider.hasItemConformingToTypeIdentifier(JXLUTType.jpegXL.identifier)
            || provider.hasItemConformingToTypeIdentifier(UTType.image.identifier)
            || (allowVideo && (
                provider.hasItemConformingToTypeIdentifier(UTType.movie.identifier)
                || provider.hasItemConformingToTypeIdentifier(UTType.audiovisualContent.identifier)
            ))

        // 1. If the provider represents a Files.app folder (or file-URL without direct image representation),
        // coordinate and copy its security-scoped contents immediately before the drop session expires.
        if provider.hasItemConformingToTypeIdentifier(UTType.folder.identifier)
            || (!hasMediaType && provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)) {
            if let fromURL = await stageDroppedFileURLIfPresent(from: provider, index: index, allowVideo: allowVideo, into: directory),
               !fromURL.isEmpty {
                return fromURL
            }
        }

        // 2. Concrete image / Live Photo still / video representation via `JXLItemProviderClassifier`.
        if hasMediaType {
            let chosenType = provider.hasItemConformingToTypeIdentifier(JXLUTType.jpegXL.identifier)
                ? JXLUTType.jpegXL.identifier
                : JXLItemProviderClassifier.preferredTypeIdentifier(
                    registeredTypeIdentifiers: reg,
                    allowVideo: allowVideo
                )
            if let copied = await stageFileRepresentation(
                provider,
                typeIdentifier: chosenType,
                index: index,
                into: directory
            ) {
                return [copied]
            }
        }

        // 3. Fallback to `public.file-url` if `loadFileRepresentation` returned nil (e.g. `.icloud` or custom extension).
        if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
            if let fromURL = await stageDroppedFileURLIfPresent(from: provider, index: index, allowVideo: allowVideo, into: directory),
               !fromURL.isEmpty {
                return fromURL
            }
        }

        // 4. Fallback to upright `UIImage` object (e.g. Safari / Notes / Photos in-memory drag item).
        if provider.canLoadObject(ofClass: UIImage.self) {
            if let uiImageCopy = await stageUIImageObject(provider, index: index, into: directory) {
                return [uiImageCopy]
            }
        }

        return []
    }

    private static func stageDroppedFileURLIfPresent(
        from provider: NSItemProvider,
        index: Int,
        allowVideo: Bool,
        into directory: URL
    ) async -> [URL]? {
        guard let droppedURL = try? await JXLShareAttachmentStager.loadSharedFileURL(from: provider) else {
            return nil
        }
        return JXLSecurityScopeGate.withAccess(to: droppedURL) {
            var staged: [URL] = []
            let unwrappedTop = JXLScopedFileAccess.unwrapICloudPlaceholderURL(droppedURL)
            if unwrappedTop.placeholderURL != nil {
                if isAdmittedDropFile(unwrappedTop.logicalURL, allowVideo: allowVideo),
                   let single = try? JXLFilesService.coordinateReading(at: droppedURL, accessor: { materialized in
                       try copyIntoDropDirectory(materialized, preferredName: unwrappedTop.logicalURL.lastPathComponent, index: index, directory: directory)
                   }) {
                    staged.append(single)
                }
                return staged
            }

            _ = try? JXLFilesService.coordinateReading(at: droppedURL) { coordinated in
                var isDir: ObjCBool = false
                guard FileManager.default.fileExists(atPath: coordinated.path, isDirectory: &isDir) else { return }
                if isDir.boolValue {
                    if let children = JXLScopedFileAccess.visibleFiles(in: coordinated, recursive: true) {
                        for child in children where isAdmittedDropFile(child, allowVideo: allowVideo) {
                            let logicalName = JXLScopedFileAccess.unwrapICloudPlaceholderURL(child).logicalURL.lastPathComponent
                            if let copied = try? JXLFilesService.coordinateReading(at: child, accessor: { matChild in
                                try copyIntoDropDirectory(matChild, preferredName: logicalName, index: staged.count, directory: directory)
                            }) {
                                staged.append(copied)
                            }
                        }
                    }
                } else if isAdmittedDropFile(coordinated, allowVideo: allowVideo) {
                    if let copied = try? copyIntoDropDirectory(
                        coordinated,
                        preferredName: unwrappedTop.logicalURL.lastPathComponent,
                        index: index,
                        directory: directory
                    ) {
                        staged.append(copied)
                    }
                }
            }
            return staged
        }
    }

    private static func isAdmittedDropFile(_ url: URL, allowVideo: Bool) -> Bool {
        if JXLFilesService.isSupportedImageFile(url) { return true }
        guard allowVideo else { return false }
        let logical = JXLScopedFileAccess.unwrapICloudPlaceholderURL(url).logicalURL
        let ext = logical.pathExtension.lowercased()
        if ["mp4", "mov", "m4v", "webm", "mkv", "ogv", "ogg", "ts", "mts", "m2ts"].contains(ext) {
            return true
        }
        if let ut = UTType(filenameExtension: ext), ut.conforms(to: .movie) || ut.conforms(to: .audiovisualContent) {
            return true
        }
        return false
    }

    private static func copyIntoDropDirectory(_ src: URL, preferredName: String, index: Int, directory: URL) throws -> URL {
        let size = Int64((try? src.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
        try JXLDiskSpace.ensureAvailable(requiredBytes: size, at: directory)
        let ext = (preferredName as NSString).pathExtension
        let rawStem = (preferredName as NSString).deletingPathExtension
        let stem = JXLSharedContainer.sanitizeFilename(rawStem.isEmpty ? "Dropped-\(index + 1)" : rawStem)
        let cleanExt = JXLSharedContainer.sanitizeFilename(ext.isEmpty ? "jpg" : ext)
        let dst = uniqueDropURL(in: directory, stem: stem, ext: cleanExt)
        try FileManager.default.copyItem(at: src, to: dst)
        JXLScopedFileAccess.normalizeStagedFile(dst)
        let copiedSize = (try? dst.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        guard copiedSize > 0 else {
            try? FileManager.default.removeItem(at: dst)
            throw JXLError(code: "JXL_INPUT", message: "Dropped file is empty.")
        }
        return dst
    }

    private static func stageFileRepresentation(
        _ provider: NSItemProvider,
        typeIdentifier: String,
        index: Int,
        into directory: URL
    ) async -> URL? {
        let suggested = provider.suggestedName ?? "Dropped-\(index + 1)"
        let progressBox = JXLCancelHandleSlot<Progress> { $0.cancel() }
        return await withTaskCancellationHandler {
            await withCheckedContinuation { cont in
                let gate = JXLContinuationGate(cont, onAbandoned: { $0.resume(returning: nil) })
                let progress = provider.loadFileRepresentation(forTypeIdentifier: typeIdentifier) { tempURL, _ in
                    guard let tempURL else {
                        gate.resume(returning: nil)
                        return
                    }
                    let ext = tempURL.pathExtension.isEmpty
                        ? (UTType(typeIdentifier)?.preferredFilenameExtension ?? "png")
                        : tempURL.pathExtension
                    let stem = (suggested as NSString).deletingPathExtension
                    let preferred = "\(stem.isEmpty ? "Dropped-\(index + 1)" : stem).\(ext)"
                    let copied = try? copyIntoDropDirectory(tempURL, preferredName: preferred, index: index, directory: directory)
                    gate.resume(returning: copied)
                }
                progressBox.install(progress)
            }
        } onCancel: {
            progressBox.cancel()
        }
    }

    private static func stageUIImageObject(
        _ provider: NSItemProvider,
        index: Int,
        into directory: URL
    ) async -> URL? {
        let suggested = provider.suggestedName
        let progressBox = JXLCancelHandleSlot<Progress> { $0.cancel() }
        return await withTaskCancellationHandler {
            await withCheckedContinuation { cont in
                let gate = JXLContinuationGate(cont, onAbandoned: { $0.resume(returning: nil) })
                let progress = provider.loadObject(ofClass: UIImage.self) { obj, _ in
                    guard let image = obj as? UIImage,
                          let png = JXLNormalizedPNG.pngData(for: image),
                          (try? JXLDiskSpace.ensureAvailable(requiredBytes: Int64(png.count), at: directory)) != nil else {
                        gate.resume(returning: nil)
                        return
                    }
                    let rawStem = ((suggested ?? "") as NSString).deletingPathExtension
                    let stem = JXLSharedContainer.sanitizeFilename(rawStem.isEmpty ? "Dropped-\(index + 1)" : rawStem)
                    let dst = uniqueDropURL(in: directory, stem: stem, ext: "png")
                    if (try? png.write(to: dst, options: .atomic)) != nil {
                        JXLScopedFileAccess.normalizeStagedFile(dst)
                        gate.resume(returning: dst)
                    } else {
                        gate.resume(returning: nil)
                    }
                }
                progressBox.install(progress)
            }
        } onCancel: {
            progressBox.cancel()
        }
    }

    private static func uniqueDropURL(in directory: URL, stem: String, ext: String) -> URL {
        var candidate = directory.appendingPathComponent("\(stem).\(ext)", isDirectory: false)
        var counter = 2
        while FileManager.default.fileExists(atPath: candidate.path) {
            candidate = directory.appendingPathComponent("\(stem)-\(counter).\(ext)", isDirectory: false)
            counter += 1
        }
        return candidate
    }
}
