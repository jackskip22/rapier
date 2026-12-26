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

@MainActor
final class OpusIntentDispatcher {
    static let shared = OpusIntentDispatcher()

    weak var activeSession: OpusSessionController?
    private var headlessSession: OpusSessionController?
    private var isRunningShortcut = false
    private var turnWaiters: [(id: UUID, continuation: CheckedContinuation<Void, any Error>)] = []
    private let sessionFactory: @MainActor () throws -> OpusSessionController

    init(sessionFactory: (@MainActor () throws -> OpusSessionController)? = nil) {
        self.sessionFactory = sessionFactory ?? {
            try OpusSessionController(nativeMode: true)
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

    func runSerialized<T>(_ work: @MainActor () async throws -> T) async throws -> T {
        try await acquireTurn()
        defer { releaseTurn() }
        try Task.checkCancellation()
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

    private func acquireTurn() async throws {
        try Task.checkCancellation()
        if !isRunningShortcut {
            isRunningShortcut = true
            return
        }
        let waiterId = UUID()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
                if Task.isCancelled {
                    continuation.resume(throwing: CancellationError())
                    return
                }
                turnWaiters.append((id: waiterId, continuation: continuation))
            }
        } onCancel: {
            Task { @MainActor [weak self] in
                self?.cancelWaiter(id: waiterId)
            }
        }
    }

    private func cancelWaiter(id: UUID) {
        guard let index = turnWaiters.firstIndex(where: { $0.id == id }) else { return }
        let waiter = turnWaiters.remove(at: index)
        waiter.continuation.resume(throwing: CancellationError())
    }

    private func releaseTurn() {
        if !turnWaiters.isEmpty {
            let next = turnWaiters.removeFirst()
            next.continuation.resume()
        } else {
            isRunningShortcut = false
        }
    }
}
