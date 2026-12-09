import AppIntents
import Foundation
import UIKit
import UniformTypeIdentifiers

enum OpusIntentError: LocalizedError, Sendable {
    case missingInputFile
    case conversionFailed(String)

    var errorDescription: String? {
        switch self {
        case .missingInputFile:
            return "Choose an audio or video file to convert."
        case .conversionFailed(let detail):
            return detail.isEmpty ? "Opus Converter could not convert this file." : detail
        }
    }
}

/// Executes Shortcut and Siri App Intents (`ConvertToOpusIntent` and `ConvertTo<Format>Intent`)
/// against an isolated headless `Opus.html` conversion engine without mutating any visible app window
/// and serializes concurrent Shortcut invocations cleanly.
@MainActor
final class OpusIntentDispatcher {
    static let shared = OpusIntentDispatcher()

    weak var activeSession: OpusSessionController?
    private var headlessSession: OpusSessionController?
    private var isRunningShortcut = false
    private var turnWaiters: [CheckedContinuation<Void, Never>] = []
    private let sessionFactory: @MainActor () throws -> OpusSessionController

    init(sessionFactory: (@MainActor () throws -> OpusSessionController)? = nil) {
        self.sessionFactory = sessionFactory ?? {
            try OpusSessionController(port: 0, nativeMode: true)
        }
    }

    var hasHeadlessSession: Bool {
        headlessSession != nil
    }

    var isBusy: Bool {
        isRunningShortcut
    }

    func convertFile(
        _ inputFile: IntentFile,
        format: String,
        speech: Bool,
        channels: String?
    ) async throws -> IntentFile {
        let normalizedFormat = format.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return try await runSerialized { [self] in
            let session = try self.obtainHeadlessSession()
            return try await session.runShortcutConversion(
                inputFile: inputFile,
                format: normalizedFormat,
                speech: speech,
                channels: channels
            )
        }
    }

    func runSerialized<T>(_ work: @MainActor () async throws -> T) async rethrows -> T {
        await acquireTurn()
        defer { releaseTurn() }
        return try await work()
    }

    func obtainHeadlessSession() throws -> OpusSessionController {
        if let headlessSession {
            return headlessSession
        }
        let created = try sessionFactory()
        headlessSession = created
        return created
    }

    func releaseIdleHeadlessSession() {
        guard !isRunningShortcut, turnWaiters.isEmpty, let session = headlessSession else { return }
        headlessSession = nil
        session.tearDown()
    }

    private func acquireTurn() async {
        if !isRunningShortcut {
            isRunningShortcut = true
            return
        }
        await withCheckedContinuation { continuation in
            turnWaiters.append(continuation)
        }
    }

    private func releaseTurn() {
        if !turnWaiters.isEmpty {
            let next = turnWaiters.removeFirst()
            next.resume()
        } else {
            isRunningShortcut = false
        }
    }
}
