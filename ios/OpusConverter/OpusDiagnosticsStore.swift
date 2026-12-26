import Foundation
import Synchronization
import UIKit

struct OpusDiagnosticsPayload: Codable, Equatable, Sendable {
    var action: String
    var events: [String]
}

final class OpusDiagnosticsStore: Sendable {
    static let shared = OpusDiagnosticsStore()
    static let maxEvents: Int = 20
    static let maxDetailLength: Int = 512

    let storageURL: URL

    private struct State: Sendable {
        var loaded: Bool = false
        var action: String = "startup"
        var repeated: String = ""
        var repeatedAtMs: Int64 = 0
        var events: [String] = []
    }

    private let state = Mutex(State())

    init(storageURL: URL = OpusDiagnosticsStore.defaultStorageURL()) {
        self.storageURL = storageURL
    }

    static func defaultStorageURL() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base
            .appendingPathComponent("OpusConverter", isDirectory: true)
            .appendingPathComponent("diagnostics.json", isDirectory: false)
    }

    static func isValidToken(_ raw: String) -> Bool {
        let scalars = Array(raw.unicodeScalars)
        guard let first = scalars.first, scalars.count <= 64 else { return false }
        guard first.value >= 97 && first.value <= 122 else { return false }
        for scalar in scalars.dropFirst() {
            let v = scalar.value
            let isLower = v >= 97 && v <= 122
            let isDigit = v >= 48 && v <= 57
            let isDotOrHyphen = v == 46 || v == 45
            if !isLower && !isDigit && !isDotOrHyphen {
                return false
            }
        }
        return true
    }

    static func scrub(_ raw: String) -> String {
        let capped = String(raw.prefix(maxDetailLength))
        let pattern = "(?:opus-app|opusconverter|content|file|https?):[/][/][^\\s)\\]\"']+"
        let withoutURIs: String
        if let regex = Log.io.catching("compile diagnostics address pattern", { try NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) }) {
            let range = NSRange(capped.startIndex..<capped.endIndex, in: capped)
            withoutURIs = regex.stringByReplacingMatches(in: capped, options: [], range: range, withTemplate: "[URI]")
        } else {
            withoutURIs = capped
        }
        let cleanScalars = withoutURIs.unicodeScalars.filter { scalar in
            if scalar == "\n" || scalar == "\t" {
                return true
            }
            return !CharacterSet.controlCharacters.contains(scalar)
        }
        return String(String.UnicodeScalarView(cleanScalars)).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func formatTimestamp(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        return formatter.string(from: date)
    }

    private func ensureLoaded(_ current: inout State) {
        guard !current.loaded else { return }
        current.loaded = true
        guard FileManager.default.fileExists(atPath: storageURL.path),
              let data = Log.io.catching("read diagnostics store", { try Data(contentsOf: storageURL) }),
              let decoded = Log.io.catching("decode diagnostics store", { try JSONDecoder().decode(OpusDiagnosticsPayload.self, from: data) }) else {
            return
        }
        if Self.isValidToken(decoded.action) {
            current.action = decoded.action
        }
        let tail = decoded.events.suffix(Self.maxEvents).map { Self.scrub($0) }.filter { !$0.isEmpty }
        current.events = Array(tail)
    }

    private func persist(_ current: State) {
        let payload = OpusDiagnosticsPayload(action: current.action, events: current.events)
        let parent = storageURL.deletingLastPathComponent()
        if !FileManager.default.fileExists(atPath: parent.path) {
            try? FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
            OpusSharedContainer.applyBackgroundProtection(at: parent)
            var parentResource = parent
            var parentValues = URLResourceValues()
            parentValues.isExcludedFromBackup = true
            Log.io.catching("exclude diagnostics directory from backup", { try parentResource.setResourceValues(parentValues) })
        }
        if let encoded = Log.io.catching("encode diagnostics store", { try JSONEncoder().encode(payload) }) {
            Log.io.catching("write diagnostics store", { try encoded.write(to: storageURL, options: [.atomic]) })
            OpusSharedContainer.applyBackgroundProtection(at: storageURL)
            var fileResource = storageURL
            var fileValues = URLResourceValues()
            fileValues.isExcludedFromBackup = true
            Log.io.catching("exclude diagnostics store from backup", { try fileResource.setResourceValues(fileValues) })
        }
    }

    private func appendEntry(_ entry: String, now: Date, current: inout State) -> Bool {
        let nowMs = Int64((now.timeIntervalSince1970 * 1000.0).rounded())
        if current.repeated == entry && nowMs >= current.repeatedAtMs && (nowMs - current.repeatedAtMs) < 1000 {
            return false
        }
        current.repeated = entry
        current.repeatedAtMs = nowMs
        current.events.append("\(Self.formatTimestamp(now)) \(entry)")
        if current.events.count > Self.maxEvents {
            current.events.removeFirst(current.events.count - Self.maxEvents)
        }
        return true
    }

    func mark(_ actionName: String, now: Date = Date()) {
        guard Self.isValidToken(actionName) else { return }
        state.withLock { current in
            ensureLoaded(&current)
            guard current.action != actionName else { return }
            current.action = actionName
            _ = appendEntry("action \(actionName)", now: now, current: &current)
            persist(current)
        }
    }

    func record(kind: String, detail: String = "", now: Date = Date()) {
        guard Self.isValidToken(kind) else { return }
        let cleanDetail = Self.scrub(detail)
        let entry = cleanDetail.isEmpty ? kind : "\(kind) \(cleanDetail)"
        state.withLock { current in
            ensureLoaded(&current)
            if appendEntry(entry, now: now, current: &current) {
                persist(current)
            }
        }
    }

    func clear() {
        state.withLock { current in
            current = State(loaded: true)
            try? FileManager.default.removeItem(at: storageURL)
        }
    }

    func snapshot() -> OpusDiagnosticsPayload {
        state.withLock { current in
            ensureLoaded(&current)
            return OpusDiagnosticsPayload(action: current.action, events: current.events)
        }
    }

    @MainActor
    func reportText(
        appVersion: String,
        systemVersion: String? = nil,
        deviceModel: String? = nil,
        now: Date = Date()
    ) -> String {
        let captured = snapshot()
        let cleanVersion = Self.scrub(appVersion)
        let resolvedVersion = cleanVersion.isEmpty ? "1.0" : cleanVersion
        let resolvedOS = systemVersion ?? UIDevice.current.systemVersion
        let resolvedDevice = deviceModel ?? UIDevice.current.model
        let headerObject: [String: Any] = [
            "action": captured.action,
            "app": "app.opusconverter",
            "device": resolvedDevice,
            "generated": Self.formatTimestamp(now),
            "ios": resolvedOS,
            "lowPowerMode": ProcessInfo.processInfo.isLowPowerModeEnabled,
            "version": resolvedVersion,
        ]
        let headerJSON: String
        if let data = Log.io.catching("encode diagnostics report header", { try JSONSerialization.data(withJSONObject: headerObject, options: [.prettyPrinted, .sortedKeys]) }),
           let text = String(data: data, encoding: .utf8) {
            headerJSON = text
        } else {
            headerJSON = "{}"
        }
        let history = captured.events.isEmpty ? "None recorded" : captured.events.joined(separator: "\n")
        return """
        Opus Converter diagnostics
        This report is stored locally, never uploaded automatically. Review error messages before sharing.

        \(headerJSON)

        Recent actions and errors
        \(history)
        """
    }
}
