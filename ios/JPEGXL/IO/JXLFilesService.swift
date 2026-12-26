// SPDX-License-Identifier: MIT
import Foundation
import SwiftUI
import Synchronization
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
        FileWrapper(regularFileWithContents: try contents())
    }

    func contents() throws -> Data {
        guard let sourceFileURL else { return data }
        return try Data(contentsOf: sourceFileURL, options: .alwaysMapped)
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
        "jpg", "jpeg", "png", "heic", "heif", "avif", "svg", "bmp", "ico", "dng", "webp", "gif", "tif", "tiff", "exr", "hdr", "jxl",
        "mp4", "m4v", "mov", "webm", "ogv", "ogg", "mkv", "ts", "mts", "m2ts",
    ]

    public static func durableStagingRootDirectory() -> URL {
        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        var dir = appSupport.appendingPathComponent("app.jpegxl.staging", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        Log.io.catching("exclude staging from backup", { try dir.setResourceValues(values) })
        JXLScopedFileAccess.normalizeDirectoryProtection(dir)
        return dir
    }

    public struct ImportReport: Sendable {
        public var files: [JXLImportedFile] = []
        public var failedCount = 0
        public var firstFailure: (any Error)?
    }

    public static func importSecurityScopedURLs(_ urls: [URL]) throws -> [JXLImportedFile] {
        let report = try importReport(for: urls)
        if report.files.isEmpty, let failure = report.firstFailure { throw failure }
        return report.files
    }

    public static func importReport(for urls: [URL]) throws -> ImportReport {
        let stagingDir = durableStagingRootDirectory()
            .appendingPathComponent("app.jpegxl.files-in-\(UUID().uuidString.lowercased())", isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: stagingDir, withIntermediateDirectories: true)
        } catch {
            throw JXLDiskSpace.normalizeWriteError(error)
        }

        JXLScopedFileAccess.normalizeDirectoryProtection(stagingDir)
        var report = ImportReport()
        func stage(_ work: () throws -> Void) throws {
            try Task.checkCancellation()
            do {
                try work()
            } catch where error is CancellationError || JXLDiskSpace.isOutOfSpaceError(error) {
                throw error
            } catch {
                report.failedCount += 1
                if report.firstFailure == nil { report.firstFailure = error }
            }
        }
        do {
            for url in urls {
                let scopeLease = JXLSecurityScopeGate.acquire([url])
                defer {
                    scopeLease.release()
                }

                let unwrappedTop = JXLScopedFileAccess.unwrapICloudPlaceholderURL(url)
                if unwrappedTop.placeholderURL != nil {
                    guard isSupportedImageFile(unwrappedTop.logicalURL) else { continue }
                    try stage {
                        report.files.append(try coordinateReading(at: url) { coordinatedURL in
                            try stageSingleFile(coordinatedURL, logicalFilename: unwrappedTop.logicalURL.lastPathComponent, into: stagingDir)
                        })
                    }
                    continue
                }

                try stage { try coordinateReading(at: url) { coordinatedURL in
                    var isDir: ObjCBool = false
                    guard FileManager.default.fileExists(atPath: coordinatedURL.path, isDirectory: &isDir) else {
                        return
                    }

                    if isDir.boolValue {
                        if let children = JXLScopedFileAccess.visibleFiles(in: coordinatedURL, recursive: true) {
                            for childURL in children where isSupportedImageFile(childURL) {
                                let logicalName = JXLScopedFileAccess.unwrapICloudPlaceholderURL(childURL).logicalURL.lastPathComponent
                                try stage {
                                    report.files.append(try coordinateReading(at: childURL) { materializedChild in
                                        try stageSingleFile(materializedChild, logicalFilename: logicalName, into: stagingDir)
                                    })
                                }
                            }
                        }
                    } else if isSupportedImageFile(coordinatedURL) {
                        report.files.append(try stageSingleFile(coordinatedURL, logicalFilename: unwrappedTop.logicalURL.lastPathComponent, into: stagingDir))
                    }
                } }
            }
        } catch {
            try? FileManager.default.removeItem(at: stagingDir)
            throw JXLDiskSpace.normalizeWriteError(error)
        }
        if report.files.isEmpty {
            try? FileManager.default.removeItem(at: stagingDir)
        }
        return report
    }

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
            let size = Log.io.catching("read imported file size", { try dst.resourceValues(forKeys: [.fileSizeKey]) })?.fileSize ?? 0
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
            let counted: Int? = Log.io.catchingOptional("count selected files", { try coordinateReading(at: url, forMetadataOnly: true) { coordinatedURL in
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
                return isSupportedImageFile(coordinatedURL) ? 1 : 0
            } })
            guard let counted else { return nil }
            total += counted
        }
        return total
    }

    public static func coordinateReading<T>(
        at url: URL,
        forMetadataOnly: Bool = false,
        accessor: (URL) throws -> T
    ) throws -> T {
        try JXLScopedFileAccess.coordinateReading(at: url, forMetadataOnly: forMetadataOnly, accessor: accessor)
    }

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
        if let type = UTType(filenameExtension: ext),
           type.conforms(to: .image) || type.conforms(to: .movie) || type.conforms(to: .video) || type.conforms(to: .audiovisualContent) {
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
        let sourceSize = Int64(Log.io.catching("read source file size", { try url.resourceValues(forKeys: [.fileSizeKey]) })?.fileSize ?? 0)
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
            throw JXLError(code: "JXL_INPUT", plain: "File '\(cleanName)' is empty.")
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

    static func uniqueFileURL(in directory: URL, stem: String, ext: String) -> URL {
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
    private static let nameClaim = Mutex(())

    @MainActor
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

        let loads = providers.enumerated().map { index, provider in
            Task.immediate { @MainActor in
                await stageSingleProvider(provider, index: index, allowVideo: allowVideo, into: stagingDir)
            }
        }
        var collected: [URL] = []
        for load in loads {
            collected.append(contentsOf: await load.value)
        }

        if collected.isEmpty {
            try? FileManager.default.removeItem(at: stagingDir)
            return ([], nil)
        }
        return (collected, stagingDir)
    }

    @MainActor
    public static func stagePasteboard(allowVideo: Bool) async -> (urls: [URL], stagingDirectory: URL?) {
        let providers = UIPasteboard.general.itemProviders
        for (index, provider) in providers.enumerated() where provider.suggestedName == nil {
            provider.suggestedName = providers.count == 1 ? "Pasted" : "Pasted-\(index + 1)"
        }
        return await stageProviders(providers, allowVideo: allowVideo)
    }

    public static func emptyReason(_ reason: String) -> String {
        let room = Log.io.catching("check room for a dropped file", {
            try JXLDiskSpace.ensureAvailable(requiredBytes: 1, at: FileManager.default.temporaryDirectory)
        })
        return room == nil ? JXLDiskSpace.outOfSpaceMessage : reason
    }

    private static func stageSingleProvider(
        _ provider: NSItemProvider,
        index: Int,
        allowVideo: Bool,
        into directory: URL,
        isolation: isolated (any Actor)? = #isolation
    ) async -> [URL] {
        let reg = provider.registeredTypeIdentifiers
        let hasMediaType = provider.hasItemConformingToTypeIdentifier(JXLUTType.jpegXL.identifier)
            || provider.hasItemConformingToTypeIdentifier(UTType.image.identifier)
            || (allowVideo && (
                provider.hasItemConformingToTypeIdentifier(UTType.movie.identifier)
                || provider.hasItemConformingToTypeIdentifier(UTType.audiovisualContent.identifier)
            ))

        if provider.hasItemConformingToTypeIdentifier(UTType.folder.identifier)
            || (!hasMediaType && provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)) {
            if let fromURL = await stageDroppedFileURLIfPresent(
                from: provider,
                index: index,
                allowVideo: allowVideo,
                into: directory,
                isolation: isolation
            ), !fromURL.isEmpty {
                return fromURL
            }
        }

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
                into: directory,
                isolation: isolation
            ) {
                return [copied]
            }
        }

        if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
            if let fromURL = await stageDroppedFileURLIfPresent(
                from: provider,
                index: index,
                allowVideo: allowVideo,
                into: directory,
                isolation: isolation
            ), !fromURL.isEmpty {
                return fromURL
            }
        }

        if provider.canLoadObject(ofClass: UIImage.self) {
            if let uiImageCopy = await stageUIImageObject(
                provider,
                index: index,
                into: directory,
                isolation: isolation
            ) {
                return [uiImageCopy]
            }
        }

        return []
    }

    private static func stageDroppedFileURLIfPresent(
        from provider: NSItemProvider,
        index: Int,
        allowVideo: Bool,
        into directory: URL,
        isolation: isolated (any Actor)? = #isolation
    ) async -> [URL]? {
        let droppedURL: URL
        do {
            guard let loaded = try await JXLShareAttachmentStager.loadSharedFileURL(from: provider, isolation: isolation) else {
                return nil
            }
            droppedURL = loaded
        } catch {
            Log.io.dropped("load dropped file", error)
            return nil
        }
        return await Task.detached(priority: .userInitiated) {
            JXLSecurityScopeGate.withAccess(to: droppedURL) {
                var staged: [URL] = []
                let unwrappedTop = JXLScopedFileAccess.unwrapICloudPlaceholderURL(droppedURL)
                if unwrappedTop.placeholderURL != nil {
                    if isAdmittedDropFile(unwrappedTop.logicalURL, allowVideo: allowVideo),
                       let single = Log.io.catching("copy cloud dropped file", { try JXLFilesService.coordinateReading(at: droppedURL, accessor: { materialized in
                           try copyIntoDropDirectory(materialized, preferredName: unwrappedTop.logicalURL.lastPathComponent, index: index, directory: directory)
                       }) }) {
                        staged.append(single)
                    }
                    return staged
                }

                _ = Log.io.catching("coordinate dropped item", { try JXLFilesService.coordinateReading(at: droppedURL) { coordinated in
                    var isDir: ObjCBool = false
                    guard FileManager.default.fileExists(atPath: coordinated.path, isDirectory: &isDir) else { return }
                    if isDir.boolValue {
                        if let children = JXLScopedFileAccess.visibleFiles(in: coordinated, recursive: true) {
                            for child in children where isAdmittedDropFile(child, allowVideo: allowVideo) {
                                let logicalName = JXLScopedFileAccess.unwrapICloudPlaceholderURL(child).logicalURL.lastPathComponent
                                if let copied = Log.io.catching("copy dropped folder child", { try JXLFilesService.coordinateReading(at: child, accessor: { matChild in
                                    try copyIntoDropDirectory(matChild, preferredName: logicalName, index: staged.count, directory: directory)
                                }) }) {
                                    staged.append(copied)
                                }
                            }
                        }
                    } else if isAdmittedDropFile(coordinated, allowVideo: allowVideo) {
                        if let copied = Log.io.catching("copy dropped file", { try copyIntoDropDirectory(
                            coordinated,
                            preferredName: unwrappedTop.logicalURL.lastPathComponent,
                            index: index,
                            directory: directory
                        ) }) {
                            staged.append(copied)
                        }
                    }
                } })
                return staged
            }
        }.value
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
        let size = Int64(Log.io.catching("read drop source size", { try src.resourceValues(forKeys: [.fileSizeKey]) })?.fileSize ?? 0)
        try JXLDiskSpace.ensureAvailable(requiredBytes: size, at: directory)
        let ext = (preferredName as NSString).pathExtension
        let rawStem = (preferredName as NSString).deletingPathExtension
        let stem = JXLSharedContainer.sanitizeFilename(rawStem.isEmpty ? "Dropped-\(index + 1)" : rawStem)
        let cleanExt = JXLSharedContainer.sanitizeFilename(ext.isEmpty ? "jpg" : ext)
        let dst = try nameClaim.withLock { _ in
            let dst = JXLFilesService.uniqueFileURL(in: directory, stem: stem, ext: cleanExt)
            try FileManager.default.copyItem(at: src, to: dst)
            return dst
        }
        JXLScopedFileAccess.normalizeStagedFile(dst)
        let copiedSize = Log.io.catching("read drop destination size", { try dst.resourceValues(forKeys: [.fileSizeKey]) })?.fileSize ?? 0
        guard copiedSize > 0 else {
            try? FileManager.default.removeItem(at: dst)
            throw JXLError(code: "JXL_INPUT", plain: "Dropped file is empty.")
        }
        return dst
    }

    private static func stageFileRepresentation(
        _ provider: NSItemProvider,
        typeIdentifier: String,
        index: Int,
        into directory: URL,
        isolation: isolated (any Actor)? = #isolation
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
                    let copied = Log.io.catching("copy provider file representation", { try copyIntoDropDirectory(tempURL, preferredName: preferred, index: index, directory: directory) })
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
        into directory: URL,
        isolation: isolated (any Actor)? = #isolation
    ) async -> URL? {
        let suggested = provider.suggestedName
        let progressBox = JXLCancelHandleSlot<Progress> { $0.cancel() }
        return await withTaskCancellationHandler {
            await withCheckedContinuation { cont in
                let gate = JXLContinuationGate(cont, onAbandoned: { $0.resume(returning: nil) })
                let progress = provider.loadObject(ofClass: UIImage.self) { obj, _ in
                    guard let image = obj as? UIImage,
                          let png = JXLNormalizedPNG.pngData(for: image),
                          Log.io.catching("check drop png disk space", { try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(png.count), at: directory) }) != nil else {
                        gate.resume(returning: nil)
                        return
                    }
                    let rawStem = ((suggested ?? "") as NSString).deletingPathExtension
                    let stem = JXLSharedContainer.sanitizeFilename(rawStem.isEmpty ? "Dropped-\(index + 1)" : rawStem)
                    let written = nameClaim.withLock { _ in
                        let dst = JXLFilesService.uniqueFileURL(in: directory, stem: stem, ext: "png")
                        return Log.io.catching("write dropped png image", { try png.write(to: dst, options: .atomic) }).map { dst }
                    }
                    if let dst = written {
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
}
