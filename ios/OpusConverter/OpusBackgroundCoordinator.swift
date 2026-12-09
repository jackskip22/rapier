import BackgroundTasks
import Foundation
import UIKit

struct OpusBackgroundStatusSnapshot: Codable, Equatable, Sendable {
    var supported: Bool
    var active: Bool
    var restricted: Bool
    var expired: Bool
    var message: String

    static let idle = OpusBackgroundStatusSnapshot(
        supported: true,
        active: false,
        restricted: false,
        expired: false,
        message: ""
    )
}

/// Coordinates foreground-to-background continuation for long audio conversions using both
/// `UIApplication.beginBackgroundTask` and iOS 26 `BGContinuedProcessingTaskRequest`.
/// Reports plain-English status when iOS restricts or stops background execution.
@MainActor
final class OpusBackgroundCoordinator {
    static let continuedTaskIdentifier = "app.opusconverter.convert.continued"
    static let shared = OpusBackgroundCoordinator()
    private static let defaultOwnerId = UUID()

    private var didRegisterScheduler = false
    private var uiBackgroundTask: UIBackgroundTaskIdentifier = .invalid
    private var continuedTask: BGContinuedProcessingTask?
    private var activeOwners: Set<UUID> = []
    private var expirationCallbacks: [UUID: @MainActor () -> Void] = [:]
    private var statusObservers: [UUID: (OpusBackgroundStatusSnapshot) -> Void] = [:]
    private(set) var status: OpusBackgroundStatusSnapshot = .idle
    var onStatusChange: ((OpusBackgroundStatusSnapshot) -> Void)?

    init() {}

    var hasActiveConversions: Bool {
        !activeOwners.isEmpty
    }

    @discardableResult
    func addStatusObserver(_ handler: @escaping (OpusBackgroundStatusSnapshot) -> Void) -> UUID {
        let id = UUID()
        statusObservers[id] = handler
        return id
    }

    func removeStatusObserver(_ id: UUID) {
        statusObservers.removeValue(forKey: id)
    }

    func registerSystemHandlerIfNeeded() {
        guard !didRegisterScheduler else { return }
        didRegisterScheduler = true

        _ = BGTaskScheduler.shared.register(
            forTaskWithIdentifier: Self.continuedTaskIdentifier,
            using: nil
        ) { [weak self] rawTask in
            guard let continued = rawTask as? BGContinuedProcessingTask else {
                rawTask.setTaskCompleted(success: false)
                return
            }
            Task { @MainActor [weak self] in
                self?.adoptContinuedTask(continued)
            }
        }
    }

    func beginConversion(
        fileName: String?,
        refreshStatusOverride: UIBackgroundRefreshStatus? = nil,
        submitOverride: ((BGTaskRequest) throws -> Void)? = nil,
        ownerId: UUID = OpusBackgroundCoordinator.defaultOwnerId,
        onExpire: @escaping @MainActor () -> Void
    ) -> OpusBackgroundStatusSnapshot {
        let hadOtherActiveOwners = !activeOwners.subtracting([ownerId]).isEmpty
        activeOwners.insert(ownerId)
        expirationCallbacks[ownerId] = onExpire

        if hadOtherActiveOwners, uiBackgroundTask != .invalid || continuedTask != nil {
            return status
        }

        endUIAssertionIfNeeded()

        uiBackgroundTask = UIApplication.shared.beginBackgroundTask(withName: "OpusAudioConversion") { [weak self] in
            Task { @MainActor [weak self] in
                self?.handleSystemExpiration()
            }
        }

        let refreshStatus = refreshStatusOverride ?? UIApplication.shared.backgroundRefreshStatus
        switch refreshStatus {
        case .denied:
            updateStatus(OpusBackgroundStatusSnapshot(
                supported: false,
                active: uiBackgroundTask != .invalid,
                restricted: true,
                expired: false,
                message: "Background App Refresh is turned off in Settings, so keep Opus Converter open until this conversion finishes."
            ))
            return status

        case .restricted:
            updateStatus(OpusBackgroundStatusSnapshot(
                supported: false,
                active: uiBackgroundTask != .invalid,
                restricted: true,
                expired: false,
                message: "Background work is off for Opus Converter, so keep it open until this conversion finishes."
            ))
            return status

        case .available:
            break

        @unknown default:
            break
        }

        let subtitle = (fileName?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
            ?? "Converting"
        let request = BGContinuedProcessingTaskRequest(
            identifier: Self.continuedTaskIdentifier,
            title: "Converting Audio",
            subtitle: subtitle
        )

        do {
            if let submitOverride {
                try submitOverride(request)
            } else {
                try BGTaskScheduler.shared.submit(request)
            }
            updateStatus(OpusBackgroundStatusSnapshot(
                supported: true,
                active: true,
                restricted: false,
                expired: false,
                message: ""
            ))
        } catch {
            // On Simulator or when Low Power Mode / system limits decline continued processing,
            // conversion still runs in foreground and under the short UIApplication background assertion.
            updateStatus(OpusBackgroundStatusSnapshot(
                supported: false,
                active: uiBackgroundTask != .invalid,
                restricted: true,
                expired: false,
                message: "Keep Opus Converter open until this finishes."
            ))
        }

        return status
    }

    func updateProgress(fraction: Double, fileName: String?) {
        let safe = fraction.isFinite ? fraction : 0.0
        let clamped = min(max(safe, 0.0), 1.0)
        if let continuedTask {
            continuedTask.progress.totalUnitCount = 1000
            continuedTask.progress.completedUnitCount = Int64((clamped * 1000.0).rounded())
            if let fileName, !fileName.isEmpty {
                continuedTask.updateTitle("Converting Audio", subtitle: fileName)
            }
        }
    }

    func finishConversion(
        completed: Bool,
        ownerId: UUID = OpusBackgroundCoordinator.defaultOwnerId
    ) -> OpusBackgroundStatusSnapshot {
        activeOwners.remove(ownerId)
        expirationCallbacks.removeValue(forKey: ownerId)
        guard activeOwners.isEmpty else {
            return status
        }

        if let task = continuedTask {
            continuedTask = nil
            task.setTaskCompleted(success: completed)
        }
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: Self.continuedTaskIdentifier)
        endUIAssertionIfNeeded()

        // Nothing is running now, so nothing is restricted and the next conversion asks iOS afresh.
        // Only the note that iOS stopped the last one stays, until Convert is tapped again.
        updateStatus(OpusBackgroundStatusSnapshot(
            supported: status.supported,
            active: false,
            restricted: false,
            expired: status.expired,
            message: status.expired ? status.message : ""
        ))
        return status
    }

    func simulateExpirationForTesting() {
        handleSystemExpiration()
    }

    private func adoptContinuedTask(_ task: BGContinuedProcessingTask) {
        continuedTask = task
        task.progress.totalUnitCount = 1000
        task.progress.completedUnitCount = 0
        task.expirationHandler = { [weak self] in
            Task { @MainActor [weak self] in
                self?.handleSystemExpiration()
            }
        }
    }

    private func handleSystemExpiration() {
        let callbacks = Array(expirationCallbacks.values)
        expirationCallbacks.removeAll()
        activeOwners.removeAll()
        if let task = continuedTask {
            continuedTask = nil
            task.setTaskCompleted(success: false)
        }
        endUIAssertionIfNeeded()
        updateStatus(OpusBackgroundStatusSnapshot(
            supported: status.supported,
            active: false,
            restricted: true,
            expired: true,
            message: "iOS stopped the conversion in the background. Tap Convert to try again."
        ))
        for callback in callbacks {
            callback()
        }
    }

    private func endUIAssertionIfNeeded() {
        if uiBackgroundTask != .invalid {
            UIApplication.shared.endBackgroundTask(uiBackgroundTask)
            uiBackgroundTask = .invalid
        }
    }

    private func updateStatus(_ next: OpusBackgroundStatusSnapshot) {
        guard status != next else { return }
        status = next
        onStatusChange?(next)
        for observer in statusObservers.values {
            observer(next)
        }
    }
}
