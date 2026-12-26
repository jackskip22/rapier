import Foundation
import Synchronization

struct OpusOpenFileSettings: Codable, Equatable, Sendable {
    let outputConvert: Bool?
    let format: String?
    let bitrate: String?
    let channels: String?
    let inputTrack: String?
    let trimStart: Double?
    let trimEnd: Double?
    let trimStep: String?
    let editedMetadata: [String: String]

    static func capture(
        from state: ControlStateSnapshot,
        initialMetadataBaseline: [String: String]
    ) -> OpusOpenFileSettings {
        let outputConvert = state.values["output.convert"]?.boolValue
        let format = state.values["format"]?.stringValue
        let bitrate = state.values["bitrate"]?.stringValue
        let channels = state.values["channels"]?.stringValue
        let inputTrack = state.values["input.track"]?.stringValue
        let rawStart = state.values["trim.start"]?.doubleValue
        let trimStart = (rawStart?.isFinite == true) ? rawStart : nil
        let rawEnd = state.values["trim.end"]?.doubleValue
        let trimEnd = (rawEnd?.isFinite == true) ? rawEnd : nil
        let trimStep = state.values["trim.step"]?.stringValue

        var edited: [String: String] = [:]
        for (key, controlValue) in state.values where key.hasPrefix("meta.") {
            let current = controlValue.stringValue ?? ""
            let baseline = initialMetadataBaseline[key] ?? ""
            if current != baseline {
                edited[key] = current
            }
        }

        return OpusOpenFileSettings(
            outputConvert: outputConvert,
            format: format,
            bitrate: bitrate,
            channels: channels,
            inputTrack: inputTrack,
            trimStart: trimStart,
            trimEnd: trimEnd,
            trimStep: trimStep,
            editedMetadata: edited
        )
    }
}

struct OpusPersistedOpenFile: Codable, Equatable, Sendable {
    var bookmarkData: Data
    var preferredName: String
    var securityScoped: Bool
    var settings: OpusOpenFileSettings?
}

struct OpusBookmarkResolvedTarget: Sendable {
    let scopeURL: URL
    let readableURL: URL
    let fileDescriptor: Int32
    let preferredName: String
    let securityScoped: Bool
    let settings: OpusOpenFileSettings?
    let refreshedBookmarkData: Data?
}

struct OpusBookmarkOperations: Sendable {
    let makeBookmark: @Sendable (URL) throws -> Data
    let resolveBookmark: @Sendable (Data) throws -> (url: URL, isStale: Bool)
    let startAccess: @Sendable (URL) -> Bool
    let stopAccess: @Sendable (URL) -> Void

    static let live = OpusBookmarkOperations(
        makeBookmark: { url in
            #if os(macOS)
            return try url.bookmarkData(
                options: [.withSecurityScope],
                includingResourceValuesForKeys: nil,
                relativeTo: nil
            )
            #else
            return try url.bookmarkData(
                options: [],
                includingResourceValuesForKeys: nil,
                relativeTo: nil
            )
            #endif
        },
        resolveBookmark: { data in
            var isStale = false
            #if os(macOS)
            let resolved = try URL(
                resolvingBookmarkData: data,
                options: [.withSecurityScope, .withoutUI],
                relativeTo: nil,
                bookmarkDataIsStale: &isStale
            )
            #else
            let resolved = try URL(
                resolvingBookmarkData: data,
                options: [.withoutUI],
                relativeTo: nil,
                bookmarkDataIsStale: &isStale
            )
            #endif
            return (resolved, isStale)
        },
        startAccess: { url in
            url.startAccessingSecurityScopedResource()
        },
        stopAccess: { url in
            url.stopAccessingSecurityScopedResource()
        }
    )
}

final class OpusOpenFileStore: Sendable {
    private struct StoreState: Sendable {
        var cachedRecord: OpusPersistedOpenFile?
        var directoryPrepared: Bool = false
    }

    let storageURL: URL
    let operations: OpusBookmarkOperations
    let dataReader: @Sendable (URL) throws -> Data
    private let state = Mutex(StoreState())

    init(
        storageURL: URL = OpusOpenFileStore.defaultStorageURL(),
        operations: OpusBookmarkOperations = .live,
        dataReader: @escaping @Sendable (URL) throws -> Data = { try Data(contentsOf: $0) }
    ) {
        self.storageURL = storageURL
        self.operations = operations
        self.dataReader = dataReader
    }

    static func defaultStorageURL() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base
            .appendingPathComponent("OpusConverter", isDirectory: true)
            .appendingPathComponent("open-file-session.json", isDirectory: false)
    }

    var hasSavedRecord: Bool {
        state.withLock { _ in
            FileManager.default.fileExists(atPath: storageURL.path)
        }
    }

    func load() -> OpusPersistedOpenFile? {
        state.withLock { current in
            readFromDiskLocked(&current)
        }
    }

    @discardableResult
    func saveOpening(
        scopeURL: URL,
        readableURL: URL,
        preferredName: String,
        securityScoped: Bool,
        settings: OpusOpenFileSettings? = nil
    ) -> Bool {
        let bookmark: Data
        if let primary = Log.io.catching("create scope bookmark", { try operations.makeBookmark(scopeURL) }) {
            bookmark = primary
        } else if readableURL != scopeURL, let fallback = Log.io.catching("create fallback bookmark", { try operations.makeBookmark(readableURL) }) {
            bookmark = fallback
        } else {
            return false
        }

        let cleanName = OpusSharedContainer.sanitizeFileName(
            preferredName.isEmpty ? readableURL.lastPathComponent : preferredName
        )
        let record = OpusPersistedOpenFile(
            bookmarkData: bookmark,
            preferredName: cleanName,
            securityScoped: securityScoped,
            settings: settings
        )

        return state.withLock { current in
            writeRecordLocked(record, into: &current)
        }
    }

    func updateSettings(_ settings: OpusOpenFileSettings) {
        state.withLock { current in
            guard var existing = current.cachedRecord ?? readFromDiskLocked(&current) else { return }
            guard existing.settings != settings else { return }
            existing.settings = settings
            _ = writeRecordLocked(existing, into: &current)
        }
    }

    func updateRefreshedBookmark(_ refreshedData: Data, preferredName: String) {
        state.withLock { current in
            guard var existing = current.cachedRecord ?? readFromDiskLocked(&current) else { return }
            existing.bookmarkData = refreshedData
            if !preferredName.isEmpty {
                existing.preferredName = OpusSharedContainer.sanitizeFileName(preferredName)
            }
            _ = writeRecordLocked(existing, into: &current)
        }
    }

    func clear() {
        state.withLock { current in
            current.cachedRecord = nil
            current.directoryPrepared = false
            try? FileManager.default.removeItem(at: storageURL)
        }
    }

    func resolveForLaunch() -> OpusBookmarkResolvedTarget? {
        guard let record = load() else { return nil }
        guard let resolvedPair = Log.io.catching("resolve persisted bookmark", { try operations.resolveBookmark(record.bookmarkData) }) else {
            return nil
        }
        let resolvedURL = resolvedPair.url
        let isStale = resolvedPair.isStale

        let scoped = operations.startAccess(resolvedURL)
        if record.securityScoped && !scoped {
            return nil
        }

        let logicalURL = OpusSharedContainer.resolvedCloudPlaceholderURL(resolvedURL)
        let candidateName = logicalURL.lastPathComponent.trimmingCharacters(in: .whitespacesAndNewlines)
        let rawPreferred = candidateName.isEmpty ? record.preferredName : candidateName
        let cleanPreferred = OpusSharedContainer.sanitizeFileName(rawPreferred)

        let openedMedia: OpusSharedContainer.CoordinatedOpenMedia
        do {
            openedMedia = try OpusSharedContainer.openCoordinatedReadableMedia(
                resolvedURL,
                preferredName: cleanPreferred,
                typeIdentifier: nil
            )
        } catch {
            if scoped {
                operations.stopAccess(resolvedURL)
            }
            return nil
        }
        let readableURL = openedMedia.readableURL

        let refreshedBookmarkData: Data?
        if isStale {
            refreshedBookmarkData = Log.io.catching("refresh scope bookmark", { try operations.makeBookmark(resolvedURL) })
                ?? (readableURL != resolvedURL ? Log.io.catching("refresh fallback bookmark", { try operations.makeBookmark(readableURL) }) : nil)
        } else {
            refreshedBookmarkData = nil
        }

        return OpusBookmarkResolvedTarget(
            scopeURL: resolvedURL,
            readableURL: readableURL,
            fileDescriptor: openedMedia.fileDescriptor,
            preferredName: cleanPreferred,
            securityScoped: scoped,
            settings: record.settings,
            refreshedBookmarkData: refreshedBookmarkData
        )
    }

    private func readFromDiskLocked(_ current: inout StoreState) -> OpusPersistedOpenFile? {
        if let cached = current.cachedRecord {
            return cached
        }
        guard FileManager.default.fileExists(atPath: storageURL.path) else {
            return nil
        }
        let data: Data
        do {
            data = try dataReader(storageURL)
        } catch {
            Log.io.dropped("read persisted open file", error)
            if OpusSharedContainer.isTransientReadUnavailableError(error) {
                return nil
            }
            try? FileManager.default.removeItem(at: storageURL)
            return nil
        }
        guard let decoded = Log.io.catching("decode persisted open file", { try JSONDecoder().decode(OpusPersistedOpenFile.self, from: data) }) else {
            try? FileManager.default.removeItem(at: storageURL)
            return nil
        }
        current.cachedRecord = decoded
        return decoded
    }

    private func writeRecordLocked(_ record: OpusPersistedOpenFile, into current: inout StoreState) -> Bool {
        let parent = storageURL.deletingLastPathComponent()
        do {
            if !current.directoryPrepared || !FileManager.default.fileExists(atPath: parent.path) {
                try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
                var parentResourceURL = parent
                var parentValues = URLResourceValues()
                parentValues.isExcludedFromBackup = true
                Log.io.catching("exclude open directory from backup", { try parentResourceURL.setResourceValues(parentValues) })
                OpusSharedContainer.applyBackgroundProtection(at: parent)
                current.directoryPrepared = true
            }
            let encoded = try JSONEncoder().encode(record)
            try encoded.write(to: storageURL, options: [.atomic])
            var resourceURL = storageURL
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            Log.io.catching("exclude open record from backup", { try resourceURL.setResourceValues(values) })
            OpusSharedContainer.applyBackgroundProtection(at: storageURL)
            current.cachedRecord = record
            return true
        } catch {
            return false
        }
    }
}
