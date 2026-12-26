// SPDX-License-Identifier: MIT
import BackgroundTasks
import Foundation
import UIKit

@MainActor
public final class JXLBackgroundTask {
    public let operation: String
    public let bundlePrefix: String

    private var continuedTask: BGContinuedProcessingTask?
    private var activeIdentifier: String?
    private var fallbackTaskID: UIBackgroundTaskIdentifier = .invalid
    private var launchWatchTask: Task<Void, Never>?
    private var onExpire: (@MainActor () -> Void)?

    public init(operation: String, bundlePrefix: String = Bundle.main.bundleIdentifier ?? "app.jpegxl") {
        self.operation = operation
        self.bundlePrefix = bundlePrefix
    }

    public var isActive: Bool {
        continuedTask != nil || fallbackTaskID != .invalid || activeIdentifier != nil
    }

    public func makeRequest(token: String, title: String, subtitle: String) -> BGContinuedProcessingTaskRequest {
        let request = BGContinuedProcessingTaskRequest(
            identifier: "\(bundlePrefix).\(operation).\(token)",
            title: title,
            subtitle: subtitle
        )
        request.strategy = .fail
        return request
    }

    public func start(
        token: String = UUID().uuidString.lowercased(),
        title: String,
        subtitle: String,
        submitContinuedTask: Bool = true,
        onExpire: @escaping @MainActor () -> Void
    ) {
        finish(success: false)
        self.onExpire = onExpire
        fallbackTaskID = UIApplication.shared.beginBackgroundTask(withName: "\(bundlePrefix).\(operation)") { [weak self] in
            MainActor.assumeIsolated { self?.expire() }
        }
        guard submitContinuedTask, UIApplication.shared.applicationState == .active else { return }
        let request = makeRequest(token: token, title: title, subtitle: subtitle)
        let reqID = request.identifier
        activeIdentifier = reqID

        let registered = BGTaskScheduler.shared.register(forTaskWithIdentifier: reqID, using: .main) { [weak self] launched in
            guard let continued = launched as? BGContinuedProcessingTask else {
                launched.setTaskCompleted(success: false)
                return
            }
            MainActor.assumeIsolated {
                guard let self, self.activeIdentifier == reqID else {
                    continued.setTaskCompleted(success: false)
                    return
                }
                self.launchWatchTask?.cancel()
                self.launchWatchTask = nil
                self.continuedTask = continued
                let taskIdentity = ObjectIdentifier(continued)
                continued.progress.totalUnitCount = 1000
                continued.expirationHandler = { [weak self] in
                    Task { @MainActor [weak self] in
                        guard let self,
                              let current = self.continuedTask,
                              ObjectIdentifier(current) == taskIdentity else { return }
                        self.expire()
                    }
                }
                self.endFallbackTask()
            }
        }
        guard registered else {
            cancelPendingSubmission()
            return
        }
        do {
            try BGTaskScheduler.shared.submit(request)
            launchWatchTask = Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(3))
                guard let self, self.activeIdentifier == reqID, self.continuedTask == nil else { return }
                self.cancelPendingSubmission()
            }
        } catch {
            cancelPendingSubmission()
        }
    }

    public func update(fraction: Double, title: String? = nil, subtitle: String) {
        guard let continuedTask, fraction.isFinite else { return }
        continuedTask.progress.completedUnitCount = Int64(min(999, max(0, (fraction * 1000.0).rounded())))
        continuedTask.updateTitle(title ?? continuedTask.title, subtitle: subtitle)
    }

    private func expire() {
        let handler = onExpire
        onExpire = nil
        handler?()
        finish(success: false)
    }

    public func finish(success: Bool) {
        onExpire = nil
        cancelPendingSubmission()
        if let task = continuedTask {
            continuedTask = nil
            task.expirationHandler = nil
            if success { task.progress.completedUnitCount = task.progress.totalUnitCount }
            task.setTaskCompleted(success: success)
        }
        endFallbackTask()
    }

    private func cancelPendingSubmission() {
        launchWatchTask?.cancel()
        launchWatchTask = nil
        if let id = activeIdentifier {
            activeIdentifier = nil
            if continuedTask == nil { BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: id) }
        }
    }

    private func endFallbackTask() {
        if fallbackTaskID != .invalid {
            UIApplication.shared.endBackgroundTask(fallbackTaskID)
            fallbackTaskID = .invalid
        }
    }
}
