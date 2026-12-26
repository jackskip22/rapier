import Darwin
import Foundation
import Synchronization
import UIKit
import UniformTypeIdentifiers

struct OpusPersistedOutputFolder: Codable, Equatable, Sendable {
    var bookmarkData: Data
    var displayName: String
    var securityScoped: Bool
}

struct OpusSavedFolderReceipt: Equatable, Sendable {
    let fileURL: URL
    let fileName: String
    let folderName: String
    let writtenSize: Int64
}

enum OpusOutputFolderError: LocalizedError, Equatable, Sendable {
    case expiredAccess
    case unavailable
    case notDirectory
    case readOnly
    case bookmarkFailed
    case writeFailed

    var errorDescription: String? {
        switch self {
        case .expiredAccess:
            return "Folder access has expired. Choose the output folder again."
        case .unavailable:
            return "The output folder is unavailable. Reconnect its storage or choose another folder."
        case .notDirectory:
            return "Choose an output folder."
        case .readOnly:
            return "This folder is read-only. Choose another output folder."
        case .bookmarkFailed:
            return "The output folder could not be remembered. Try again."
        case .writeFailed:
            return "The audio file could not be saved."
        }
    }
}

final class OpusOutputFolderStore: Sendable {
    private struct StoreState: Sendable {
        var cachedRecord: OpusPersistedOutputFolder?
        var directoryPrepared: Bool = false
    }

    let storageURL: URL
    let operations: OpusBookmarkOperations
    private let state = Mutex(StoreState())

    init(
        storageURL: URL = OpusOutputFolderStore.defaultStorageURL(),
        operations: OpusBookmarkOperations = .live
    ) {
        self.storageURL = storageURL
        self.operations = operations
    }

    static func defaultStorageURL() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base
            .appendingPathComponent("OpusConverter", isDirectory: true)
            .appendingPathComponent("output-folder.json", isDirectory: false)
    }

    var hasSavedFolder: Bool {
        load() != nil
    }

    func currentFolderName() -> String? {
        guard let record = load() else { return nil }
        let trimmed = record.displayName.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? "Selected Folder" : trimmed
    }

    func load() -> OpusPersistedOutputFolder? {
        state.withLock { current in
            current.cachedRecord ?? readFromDiskLocked(&current)
        }
    }

    @discardableResult
    func selectFolder(
        _ folderURL: URL,
        securityScoped: Bool = true,
        alreadySecurityScoped: Bool = false
    ) throws -> String {
        let scoped = alreadySecurityScoped || (securityScoped ? operations.startAccess(folderURL) : false)
        defer {
            if scoped && !alreadySecurityScoped {
                operations.stopAccess(folderURL)
            }
        }
        if securityScoped && !alreadySecurityScoped && !scoped {
            throw OpusOutputFolderError.expiredAccess
        }

        let displayName = try Self.validateWritableDirectory(folderURL)
        guard let bookmark = Log.io.catching("create output folder bookmark", { try operations.makeBookmark(folderURL) }) else {
            throw OpusOutputFolderError.bookmarkFailed
        }
        let record = OpusPersistedOutputFolder(
            bookmarkData: bookmark,
            displayName: displayName,
            securityScoped: securityScoped || alreadySecurityScoped
        )
        let saved = state.withLock { current in
            writeRecordLocked(record, into: &current)
        }
        guard saved else {
            throw OpusOutputFolderError.bookmarkFailed
        }
        return displayName
    }

    func clear() {
        state.withLock { current in
            current.cachedRecord = nil
            current.directoryPrepared = false
            try? FileManager.default.removeItem(at: storageURL)
        }
    }

    static func uniqueDestinationURL(in directoryURL: URL, preferredName: String) -> URL {
        let cleanName = OpusSharedContainer.sanitizeFileName(preferredName)
        func isTaken(_ url: URL) -> Bool {
            FileManager.default.fileExists(atPath: url.path)
                || FileManager.default.fileExists(atPath: directoryURL.appendingPathComponent(".\(url.lastPathComponent).icloud").path)
        }
        let firstCandidate = directoryURL.appendingPathComponent(cleanName, isDirectory: false)
        if !isTaken(firstCandidate) {
            return firstCandidate
        }

        let nsName = cleanName as NSString
        let ext = nsName.pathExtension
        let stem = ext.isEmpty ? cleanName : nsName.deletingPathExtension
        let safeStem = stem.isEmpty ? "audio" : stem

        for index in 1...9_999 {
            let numbered = ext.isEmpty ? "\(safeStem) (\(index))" : "\(safeStem) (\(index)).\(ext)"
            let candidate = directoryURL.appendingPathComponent(numbered, isDirectory: false)
            if !isTaken(candidate) {
                return candidate
            }
        }

        let fallbackTag = String(UUID().uuidString.lowercased().prefix(8))
        let fallbackName = ext.isEmpty ? "\(safeStem)-\(fallbackTag)" : "\(safeStem)-\(fallbackTag).\(ext)"
        return directoryURL.appendingPathComponent(fallbackName, isDirectory: false)
    }

    func saveSealedOutput(
        token: String,
        preferredName: String?,
        expectedSize: Int64?,
        fileStore: OpusFileStore
    ) throws -> OpusSavedFolderReceipt {
        guard let record = load() else {
            throw OpusOutputFolderError.unavailable
        }
        guard let resolved = Log.io.catching("resolve output folder bookmark", { try operations.resolveBookmark(record.bookmarkData) }) else {
            throw OpusOutputFolderError.expiredAccess
        }

        let folderURL = resolved.url
        let scoped = operations.startAccess(folderURL)
        defer {
            if scoped {
                operations.stopAccess(folderURL)
            }
        }
        if record.securityScoped && !scoped {
            throw OpusOutputFolderError.expiredAccess
        }

        let liveFolderName = try Self.validateWritableDirectory(folderURL, fallbackName: record.displayName)
        if resolved.isStale, let refreshed = Log.io.catching("refresh output folder bookmark", { try operations.makeBookmark(folderURL) }) {
            updateBookmark(refreshed, displayName: liveFolderName)
        } else if liveFolderName != record.displayName {
            updateDisplayName(liveFolderName)
        }

        let stagedURL = try fileStore.prepareNamedExportURL(token: token, preferredName: preferredName)
        defer {
            fileStore.cleanUpExportSlot(token: token)
        }

        let desiredName = (preferredName?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
            ?? stagedURL.lastPathComponent
        var destinationURL = Self.uniqueDestinationURL(in: folderURL, preferredName: desiredName)
        var written: Int64 = 0
        for attempt in 1...5 {
            guard OpusSharedContainer.isURLConfined(destinationURL, inside: folderURL) else {
                throw OpusOutputFolderError.writeFailed
            }
            do {
                written = try Self.copyWithoutReplacing(stagedURL, to: destinationURL, expectedSize: expectedSize)
                break
            } catch CocoaError.fileWriteFileExists where attempt < 5 {
                destinationURL = Self.uniqueDestinationURL(in: folderURL, preferredName: desiredName)
            } catch {
                throw OpusSharedContainer.isOutOfSpaceError(error) ? OpusFileStoreError.storageFull : OpusOutputFolderError.writeFailed
            }
        }

        return OpusSavedFolderReceipt(
            fileURL: destinationURL,
            fileName: destinationURL.lastPathComponent,
            folderName: liveFolderName,
            writtenSize: written
        )
    }

    static func copyWithoutReplacing(_ source: URL, to destination: URL, expectedSize: Int64? = nil) throws -> Int64 {
        let part = destination.deletingLastPathComponent().appendingPathComponent(".\(UUID().uuidString).part", isDirectory: false)
        var coordinationError: NSError?
        var result: Result<Int64, Error> = .failure(OpusOutputFolderError.writeFailed)
        NSFileCoordinator(filePresenter: nil).coordinate(writingItemAt: destination, options: [], error: &coordinationError) { url in
            result = Result {
                defer { try? FileManager.default.removeItem(at: part) }
                try FileManager.default.copyItem(at: source, to: part)
                var copied = Darwin.stat()
                guard Darwin.lstat(part.path, &copied) == 0,
                      (copied.st_mode & S_IFMT) == S_IFREG,
                      copied.st_size > 0,
                      expectedSize == nil || expectedSize == 0 || expectedSize == Int64(copied.st_size) else {
                    throw OpusOutputFolderError.writeFailed
                }
                try FileManager.default.moveItem(at: part, to: url)
                return Int64(copied.st_size)
            }
        }
        if let coordinationError { throw coordinationError }
        return try result.get()
    }

    private static func validateWritableDirectory(_ url: URL, fallbackName: String = "Selected Folder") throws -> String {
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir) else {
            throw OpusOutputFolderError.unavailable
        }
        guard isDir.boolValue else {
            throw OpusOutputFolderError.notDirectory
        }
        guard FileManager.default.isWritableFile(atPath: url.path) else {
            throw OpusOutputFolderError.readOnly
        }
        let rawComponent = url.lastPathComponent.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleaned = rawComponent.unicodeScalars.filter { !OpusSharedContainer.unseenCharacters.contains($0) }
        let candidate = String(String.UnicodeScalarView(cleaned)).trimmingCharacters(in: .whitespacesAndNewlines)
        if candidate.isEmpty || candidate == "/" {
            let cleanFallback = fallbackName.trimmingCharacters(in: .whitespacesAndNewlines)
            return cleanFallback.isEmpty ? "Selected Folder" : cleanFallback
        }
        return String(candidate.prefix(120))
    }

    private func updateBookmark(_ refreshedData: Data, displayName: String) {
        state.withLock { current in
            guard var existing = current.cachedRecord ?? readFromDiskLocked(&current) else { return }
            existing.bookmarkData = refreshedData
            existing.displayName = displayName
            _ = writeRecordLocked(existing, into: &current)
        }
    }

    private func updateDisplayName(_ displayName: String) {
        state.withLock { current in
            guard var existing = current.cachedRecord ?? readFromDiskLocked(&current) else { return }
            guard existing.displayName != displayName else { return }
            existing.displayName = displayName
            _ = writeRecordLocked(existing, into: &current)
        }
    }

    private func readFromDiskLocked(_ current: inout StoreState) -> OpusPersistedOutputFolder? {
        guard FileManager.default.fileExists(atPath: storageURL.path) else {
            current.cachedRecord = nil
            return nil
        }
        let data: Data
        do {
            data = try Data(contentsOf: storageURL)
        } catch {
            Log.io.dropped("read output folder record", error)
            if !OpusSharedContainer.isTransientReadUnavailableError(error) {
                try? FileManager.default.removeItem(at: storageURL)
            }
            return nil
        }
        guard let decoded = Log.io.catching("decode output folder record", { try JSONDecoder().decode(OpusPersistedOutputFolder.self, from: data) }) else {
            current.cachedRecord = nil
            try? FileManager.default.removeItem(at: storageURL)
            return nil
        }
        current.cachedRecord = decoded
        return decoded
    }

    private func writeRecordLocked(_ record: OpusPersistedOutputFolder, into current: inout StoreState) -> Bool {
        let parent = storageURL.deletingLastPathComponent()
        do {
            if !current.directoryPrepared || !FileManager.default.fileExists(atPath: parent.path) {
                try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
                OpusSharedContainer.applyBackgroundProtection(at: parent)
                var parentResourceURL = parent
                var parentValues = URLResourceValues()
                parentValues.isExcludedFromBackup = true
                Log.io.catching("exclude output folder record directory from backup", { try parentResourceURL.setResourceValues(parentValues) })
                current.directoryPrepared = true
            }
            let encoded = try JSONEncoder().encode(record)
            try encoded.write(to: storageURL, options: [.atomic])
            OpusSharedContainer.applyBackgroundProtection(at: storageURL)
            var resourceURL = storageURL
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            Log.io.catching("exclude output folder record from backup", { try resourceURL.setResourceValues(values) })
            current.cachedRecord = record
            return true
        } catch {
            return false
        }
    }
}

@MainActor
final class OpusFolderPickerCoordinator: NSObject, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate {
    private var completionHandler: (@MainActor (URL?) -> Void)?

    var isPresenting: Bool {
        completionHandler != nil
    }

    func present(on host: UIViewController, completion: @escaping @MainActor (URL?) -> Void) {
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder])
        picker.allowsMultipleSelection = false
        completionHandler = completion
        picker.delegate = self
        picker.presentationController?.delegate = self
        host.present(picker, animated: true)
    }

    func cancel() {
        guard let handler = completionHandler else { return }
        completionHandler = nil
        handler(nil)
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let handler = completionHandler else { return }
        completionHandler = nil
        handler(urls.first)
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        guard let handler = completionHandler else { return }
        completionHandler = nil
        handler(nil)
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        guard let handler = completionHandler else { return }
        completionHandler = nil
        handler(nil)
    }
}
