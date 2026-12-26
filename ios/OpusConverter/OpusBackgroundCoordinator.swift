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

@MainActor
final class OpusBackgroundCoordinator {
    static let continuedTaskIdentifier = "app.opusconverter.convert.continued"
    static let shared = OpusBackgroundCoordinator()
    private static let defaultOwnerId = UUID()

    private var didRegisterScheduler = false
    private var uiBackgroundTask: UIBackgroundTaskIdentifier = .invalid
    private var continuedTask: BGContinuedProcessingTask?
    private var activeOwners: Set<UUID> = []
    private var holds: Set<UUID> = []
    private var expirationCallbacks: [UUID: @MainActor () -> Void] = [:]
    private var statusObservers: [UUID: (OpusBackgroundStatusSnapshot) -> Void] = [:]
    private(set) var latestCompletedUnitCount: Int64 = 0
    private var latestFileName: String?
    private(set) var status: OpusBackgroundStatusSnapshot = .idle
    var onWillEndUIAssertion: (() -> Void)?

    init() {}

    var hasActiveConversions: Bool {
        !activeOwners.isEmpty
    }

    static var systemSettingsURL: URL? {
        URL(string: UIApplication.openSettingsURLString)
    }

    static func currentSettingSummary(
        refreshStatus: UIBackgroundRefreshStatus = UIApplication.shared.backgroundRefreshStatus,
        isLowPowerModeEnabled: Bool = ProcessInfo.processInfo.isLowPowerModeEnabled
    ) -> (label: String, isRestricted: Bool) {
        if refreshStatus != .available || isLowPowerModeEnabled {
            return ("Restricted", true)
        }
        return ("Unrestricted", false)
    }

    @discardableResult
    static func openSystemSettings(
        openURL: (URL) -> Void = { url in
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
        }
    ) -> Bool {
        guard let url = systemSettingsURL else { return false }
        openURL(url)
        return true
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
            using: .main
        ) { [weak self] rawTask in
            guard let continued = rawTask as? BGContinuedProcessingTask else {
                rawTask.setTaskCompleted(success: false)
                return
            }
            MainActor.assumeIsolated {
                guard let self else {
                    continued.setTaskCompleted(success: true)
                    return
                }
                self.adoptContinuedTask(continued)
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
        latestCompletedUnitCount = 0
        latestFileName = (fileName?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }

        uiBackgroundTask = UIApplication.shared.beginBackgroundTask(withName: "OpusAudioConversion") { [weak self] in
            MainActor.assumeIsolated { self?.handleShortTimeExpiration() }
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
            updateStatus(OpusBackgroundStatusSnapshot(
                supported: false,
                active: uiBackgroundTask != .invalid,
                restricted: true,
                expired: false,
                message: ""
            ))
        }

        return status
    }

    func updateProgress(fraction: Double, fileName: String?) {
        let safe = fraction.isFinite ? fraction : 0.0
        let clamped = min(max(safe, 0.0), 1.0)
        let units = Int64((clamped * 1000.0).rounded())
        latestCompletedUnitCount = units
        if let fileName, !fileName.isEmpty {
            latestFileName = fileName
        }
        if let continuedTask {
            continuedTask.progress.totalUnitCount = 1000
            continuedTask.progress.completedUnitCount = units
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

        latestCompletedUnitCount = 0
        latestFileName = nil
        if holds.isEmpty {
            giveBackBackgroundTime(completed: completed)
        }

        updateStatus(OpusBackgroundStatusSnapshot(
            supported: status.supported,
            active: false,
            restricted: false,
            expired: status.expired,
            message: status.expired ? status.message : ""
        ))
        return status
    }

    var holdsBackgroundTime: Bool { !holds.isEmpty }

    func holdBackgroundTime() -> UUID {
        let id = UUID()
        holds.insert(id)
        return id
    }

    func releaseBackgroundTime(_ id: UUID) {
        guard holds.remove(id) != nil, holds.isEmpty, activeOwners.isEmpty else { return }
        giveBackBackgroundTime(completed: true)
    }

    private func giveBackBackgroundTime(completed: Bool) {
        if let task = continuedTask {
            continuedTask = nil
            task.setTaskCompleted(success: completed)
        }
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: Self.continuedTaskIdentifier)
        endUIAssertionIfNeeded()
    }

    func simulateExpirationForTesting() {
        handleSystemExpiration()
    }

    @discardableResult
    func completeLateContinuedTaskIfIdle(_ completeIdleTask: () -> Void) -> Bool {
        guard activeOwners.isEmpty else { return false }
        completeIdleTask()
        return true
    }

    private func adoptContinuedTask(_ task: BGContinuedProcessingTask) {
        guard !activeOwners.isEmpty else {
            task.setTaskCompleted(success: true)
            return
        }
        if let previous = continuedTask, previous !== task {
            continuedTask = nil
            previous.setTaskCompleted(success: true)
        }
        continuedTask = task
        task.progress.totalUnitCount = 1000
        task.progress.completedUnitCount = latestCompletedUnitCount
        if let latestFileName, !latestFileName.isEmpty {
            task.updateTitle("Converting Audio", subtitle: latestFileName)
        }
        task.expirationHandler = { [weak self] in
            Task { @MainActor [weak self] in
                self?.handleSystemExpiration()
            }
        }
    }

    private func handleShortTimeExpiration() {
        if continuedTask != nil {
            endUIAssertionIfNeeded()
        } else {
            handleSystemExpiration()
        }
    }

    private func handleSystemExpiration() {
        guard !activeOwners.isEmpty else {
            if let task = continuedTask {
                continuedTask = nil
                task.setTaskCompleted(success: true)
            }
            endUIAssertionIfNeeded()
            return
        }
        let callbacks = Array(expirationCallbacks.values)
        expirationCallbacks.removeAll()
        activeOwners.removeAll()
        latestCompletedUnitCount = 0
        latestFileName = nil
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
        if let task = continuedTask {
            continuedTask = nil
            task.setTaskCompleted(success: false)
        }
        endUIAssertionIfNeeded()
    }

    private func endUIAssertionIfNeeded() {
        if uiBackgroundTask != .invalid {
            onWillEndUIAssertion?()
            UIApplication.shared.endBackgroundTask(uiBackgroundTask)
            uiBackgroundTask = .invalid
        }
    }

    private func updateStatus(_ next: OpusBackgroundStatusSnapshot) {
        guard status != next else { return }
        status = next
        for observer in statusObservers.values {
            observer(next)
        }
    }
}
