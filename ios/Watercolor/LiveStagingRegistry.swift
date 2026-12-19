// SPDX-License-Identifier: AGPL-3.0-only
import Foundation
import Synchronization

enum WatercolorDocumentError: LocalizedError, CustomNSError, Equatable, Sendable {
    case message(String)

    static var errorDomain: String { "WatercolorDocuments" }

    var errorCode: Int { 1 }

    var errorDescription: String? {
        switch self {
        case .message(let text):
            return text
        }
    }

    var errorUserInfo: [String: Any] {
        [NSLocalizedDescriptionKey: errorDescription ?? ""]
    }
}

final class LiveStagingRegistry: Sendable {
    private struct State: Sendable {
        var pathsByOwner: [UUID: Set<String>] = [:]
        var namesByOwner: [UUID: Set<String>] = [:]
    }

    static let shared = LiveStagingRegistry()

    private let state = Mutex<State>(State())

    static func canonicalPath(for url: URL) -> String {
        url.resolvingSymlinksInPath().standardizedFileURL.path
    }

    func register(_ url: URL, owner: UUID) {
        let path = Self.canonicalPath(for: url)
        let name = url.lastPathComponent
        state.withLock { state in
            state.pathsByOwner[owner, default: []].insert(path)
            if !name.isEmpty {
                state.namesByOwner[owner, default: []].insert(name)
            }
        }
    }

    func unregister(_ url: URL, owner: UUID) {
        let path = Self.canonicalPath(for: url)
        let name = url.lastPathComponent
        state.withLock { state in
            state.pathsByOwner[owner]?.remove(path)
            if state.pathsByOwner[owner]?.isEmpty == true {
                state.pathsByOwner.removeValue(forKey: owner)
            }
            state.namesByOwner[owner]?.remove(name)
            if state.namesByOwner[owner]?.isEmpty == true {
                state.namesByOwner.removeValue(forKey: owner)
            }
        }
    }

    func unregisterAll(owner: UUID) -> [String] {
        state.withLock { state in
            let remaining = Array(state.pathsByOwner.removeValue(forKey: owner) ?? [])
            state.namesByOwner.removeValue(forKey: owner)
            return remaining
        }
    }

    func isProtected(_ url: URL) -> Bool {
        let path = Self.canonicalPath(for: url)
        let name = url.lastPathComponent
        return state.withLock { state in
            for paths in state.pathsByOwner.values where paths.contains(path) {
                return true
            }
            if !name.isEmpty {
                for names in state.namesByOwner.values where names.contains(name) {
                    return true
                }
            }
            return false
        }
    }
}
