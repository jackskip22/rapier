import Foundation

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
                options: [.minimalBookmark],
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

/// Persists a single security-scoped file bookmark and its active trim, format, quality, and metadata settings
/// inside the app container (`Library/Application Support/OpusConverter/open-file-session.json`) so an open-in-place
/// file survives background termination and restores silently on launch.
final class OpusOpenFileStore: @unchecked Sendable {
    let storageURL: URL
    let operations: OpusBookmarkOperations
    private let lock = NSLock()
    private var cachedRecord: OpusPersistedOpenFile?

    init(
        storageURL: URL = OpusOpenFileStore.defaultStorageURL(),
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
            .appendingPathComponent("open-file-session.json", isDirectory: false)
    }

    var hasSavedRecord: Bool {
        lock.lock()
        defer { lock.unlock() }
        return FileManager.default.fileExists(atPath: storageURL.path)
    }

    func load() -> OpusPersistedOpenFile? {
        lock.lock()
        defer { lock.unlock() }
        return readFromDiskLocked()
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
        if let primary = try? operations.makeBookmark(scopeURL) {
            bookmark = primary
        } else if readableURL != scopeURL, let fallback = try? operations.makeBookmark(readableURL) {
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

        lock.lock()
        defer { lock.unlock() }
        return writeRecordLocked(record)
    }

    func updateSettings(_ settings: OpusOpenFileSettings) {
        lock.lock()
        defer { lock.unlock() }
        guard var current = cachedRecord ?? readFromDiskLocked() else { return }
        guard current.settings != settings else { return }
        current.settings = settings
        _ = writeRecordLocked(current)
    }

    func updateRefreshedBookmark(_ refreshedData: Data, preferredName: String) {
        lock.lock()
        defer { lock.unlock() }
        guard var current = cachedRecord ?? readFromDiskLocked() else { return }
        current.bookmarkData = refreshedData
        if !preferredName.isEmpty {
            current.preferredName = OpusSharedContainer.sanitizeFileName(preferredName)
        }
        _ = writeRecordLocked(current)
    }

    func clear() {
        lock.lock()
        cachedRecord = nil
        try? FileManager.default.removeItem(at: storageURL)
        lock.unlock()
    }

    func resolveForLaunch() -> OpusBookmarkResolvedTarget? {
        guard let record = load() else { return nil }
        guard let resolvedPair = try? operations.resolveBookmark(record.bookmarkData) else {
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
            refreshedBookmarkData = (try? operations.makeBookmark(resolvedURL))
                ?? (readableURL != resolvedURL ? (try? operations.makeBookmark(readableURL)) : nil)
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

    private func readFromDiskLocked() -> OpusPersistedOpenFile? {
        guard FileManager.default.fileExists(atPath: storageURL.path) else {
            cachedRecord = nil
            return nil
        }
        guard let data = try? Data(contentsOf: storageURL),
              let decoded = try? JSONDecoder().decode(OpusPersistedOpenFile.self, from: data) else {
            cachedRecord = nil
            try? FileManager.default.removeItem(at: storageURL)
            return nil
        }
        cachedRecord = decoded
        return decoded
    }

    private func writeRecordLocked(_ record: OpusPersistedOpenFile) -> Bool {
        let parent = storageURL.deletingLastPathComponent()
        do {
            try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
            let encoded = try JSONEncoder().encode(record)
            try encoded.write(to: storageURL, options: [.atomic])
            var resourceURL = storageURL
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try? resourceURL.setResourceValues(values)
            cachedRecord = record
            return true
        } catch {
            return false
        }
    }
}
