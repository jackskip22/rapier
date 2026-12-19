// SPDX-License-Identifier: AGPL-3.0-only
import UIKit

@MainActor
final class BackgroundTaskGuard {
    private let name: String
    private(set) var didExpire = false
    private var taskID: UIBackgroundTaskIdentifier = .invalid
    private var onExpire: (@MainActor () -> Void)?

    var isActive: Bool {
        taskID != .invalid
    }

    init(name: String) {
        self.name = name
    }

    func beginIfNeeded(onExpire: (@MainActor () -> Void)? = nil) {
        self.onExpire = onExpire
        guard taskID == .invalid else { return }
        didExpire = false
        taskID = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.didExpire = true
                let expire = self.onExpire
                self.onExpire = nil
                expire?()
                self.endIfNeeded()
            }
        }
    }

    func endIfNeeded() {
        onExpire = nil
        guard taskID != .invalid else { return }
        let current = taskID
        taskID = .invalid
        UIApplication.shared.endBackgroundTask(current)
    }
}
