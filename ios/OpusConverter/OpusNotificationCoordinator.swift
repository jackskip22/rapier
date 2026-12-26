import Foundation
import Synchronization
import UserNotifications

struct OpusDeliveredNotificationRecord: Equatable, Sendable {
    let identifier: String
    let title: String
    let body: String
}

protocol OpusNotificationCenterClient: Sendable {
    func isAuthorizedForAlerts() async -> Bool
    func requestAlertAuthorization() async -> Bool
    func postNotification(identifier: String, title: String, body: String) async
    func removeNotification(identifier: String)
}

struct OpusSystemNotificationCenterClient: OpusNotificationCenterClient {
    static let queue = DispatchQueue(label: "app.opusconverter.notifications", qos: .utility)

    func isAuthorizedForAlerts() async -> Bool {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        switch settings.authorizationStatus {
        case .authorized, .provisional, .ephemeral:
            return true
        case .notDetermined, .denied:
            return false
        @unknown default:
            return false
        }
    }

    func requestAlertAuthorization() async -> Bool {
        do {
            return try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
        } catch {
            Log.ui.dropped("request notification permission", error)
            return false
        }
    }

    func postNotification(identifier: String, title: String, body: String) async {
        await withCheckedContinuation { (removed: CheckedContinuation<Void, Never>) in
            Self.queue.async { removed.resume() }
        }
        guard !Task.isCancelled else { return }
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        let request = UNNotificationRequest(identifier: identifier, content: content, trigger: nil)
        do {
            try await UNUserNotificationCenter.current().add(request)
        } catch {
            Log.ui.dropped("post notification", error)
        }
    }

    func removeNotification(identifier: String) {
        Self.queue.async {
            let center = UNUserNotificationCenter.current()
            center.removePendingNotificationRequests(withIdentifiers: [identifier])
            center.removeDeliveredNotifications(withIdentifiers: [identifier])
        }
    }
}

private struct OpusNotificationPromptState: Codable, Equatable, Sendable {
    var prompted: Bool
}

final class OpusNotificationPromptStore: Sendable {
    let storageURL: URL
    private let state = Mutex<OpusNotificationPromptState?>(nil)

    init(storageURL: URL = OpusNotificationPromptStore.defaultStorageURL()) {
        self.storageURL = storageURL
    }

    static func defaultStorageURL() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base
            .appendingPathComponent("OpusConverter", isDirectory: true)
            .appendingPathComponent("notification-state.json", isDirectory: false)
    }

    var hasPrompted: Bool {
        state.withLock { cached in
            if let cached {
                return cached.prompted
            }
            guard FileManager.default.fileExists(atPath: storageURL.path),
                  let data = Log.io.catching("read notification prompt state", { try Data(contentsOf: storageURL) }),
                  let decoded = Log.io.catching("decode notification prompt state", { try JSONDecoder().decode(OpusNotificationPromptState.self, from: data) }) else {
                return false
            }
            cached = decoded
            return decoded.prompted
        }
    }

    func markPrompted() {
        state.withLock { cached in
            let next = OpusNotificationPromptState(prompted: true)
            cached = next
            let parent = storageURL.deletingLastPathComponent()
            if !FileManager.default.fileExists(atPath: parent.path) {
                try? FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
                OpusSharedContainer.applyBackgroundProtection(at: parent)
                var parentResource = parent
                var parentValues = URLResourceValues()
                parentValues.isExcludedFromBackup = true
                Log.io.catching("exclude notification state directory from backup", { try parentResource.setResourceValues(parentValues) })
            }
            if let encoded = Log.io.catching("encode notification prompt state", { try JSONEncoder().encode(next) }) {
                Log.io.catching("write notification prompt state", { try encoded.write(to: storageURL, options: [.atomic]) })
                OpusSharedContainer.applyBackgroundProtection(at: storageURL)
                var fileResource = storageURL
                var fileValues = URLResourceValues()
                fileValues.isExcludedFromBackup = true
                Log.io.catching("exclude notification state from backup", { try fileResource.setResourceValues(fileValues) })
            }
        }
    }
}

@MainActor
final class OpusNotificationCoordinator {
    static let completionIdentifier = "app.opusconverter.completion"

    let client: any OpusNotificationCenterClient
    let promptStore: OpusNotificationPromptStore
    let allowsSystemPrompt: Bool

    private(set) var isSceneInForeground: Bool = true
    private var promptTask: Task<Void, Never>?
    private var postTask: Task<Void, Never>?

    init(
        client: any OpusNotificationCenterClient = OpusSystemNotificationCenterClient(),
        promptStore: OpusNotificationPromptStore = OpusNotificationPromptStore(),
        allowsSystemPrompt: Bool = ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] == nil
    ) {
        self.client = client
        self.promptStore = promptStore
        self.allowsSystemPrompt = allowsSystemPrompt
    }

    func tearDown() {
        promptTask?.cancel()
        promptTask = nil
        postTask?.cancel()
        postTask = nil
    }

    func clearCompletionNotification() {
        postTask?.cancel()
        postTask = nil
        client.removeNotification(identifier: Self.completionIdentifier)
    }

    func noteSceneForegroundChanged(isForeground: Bool, isConverting: Bool) {
        isSceneInForeground = isForeground
        if isForeground {
            clearCompletionNotification()
        } else if isConverting {
            requestAuthorizationOnceIfNeeded()
        }
    }

    func noteConversionStarted() {
        clearCompletionNotification()
        if !isSceneInForeground {
            requestAuthorizationOnceIfNeeded()
        }
    }

    func notifyCompletionIfBackgrounded(outputName: String, folderName: String?) {
        guard !isSceneInForeground else { return }
        let cleanName = Self.cleanText(outputName, limit: 120)
        let cleanFolder = folderName.map { Self.cleanText($0, limit: 80) } ?? ""
        let body: String
        if !cleanName.isEmpty && !cleanFolder.isEmpty {
            body = "\(cleanName) · \(cleanFolder)"
        } else if !cleanName.isEmpty {
            body = cleanName
        } else if !cleanFolder.isEmpty {
            body = cleanFolder
        } else {
            body = "Ready to save."
        }
        enqueuePost(title: cleanFolder.isEmpty ? "Audio Ready" : "Audio Saved", body: body)
    }

    func notifyFailureIfBackgrounded(body: String) {
        guard !isSceneInForeground else { return }
        let cleanBody = Self.cleanText(body, limit: 180)
        let resolvedBody = cleanBody.isEmpty ? "Tap to retry or choose another output folder." : cleanBody
        enqueuePost(title: "Audio Not Saved", body: resolvedBody)
    }

    func waitForPendingTasks() async {
        await promptTask?.value
        await postTask?.value
    }

    private func requestAuthorizationOnceIfNeeded() {
        guard allowsSystemPrompt, !promptStore.hasPrompted, promptTask == nil else { return }
        promptStore.markPrompted()
        let activeClient = client
        promptTask = Task { @MainActor [weak self] in
            defer { self?.promptTask = nil }
            let alreadyAuthorized = await activeClient.isAuthorizedForAlerts()
            guard !alreadyAuthorized, !Task.isCancelled else { return }
            _ = await activeClient.requestAlertAuthorization()
        }
    }

    private func enqueuePost(title: String, body: String) {
        let activeClient = client
        let pendingPrompt = promptTask
        postTask?.cancel()
        postTask = Task { @MainActor [weak self] in
            await pendingPrompt?.value
            guard let self, !Task.isCancelled, !self.isSceneInForeground else { return }
            guard await activeClient.isAuthorizedForAlerts() else { return }
            guard !Task.isCancelled, !self.isSceneInForeground else { return }
            await activeClient.postNotification(
                identifier: Self.completionIdentifier,
                title: title,
                body: body
            )
        }
    }

    private static func cleanText(_ raw: String, limit: Int) -> String {
        let scalars = raw.unicodeScalars.filter { !OpusSharedContainer.unseenCharacters.contains($0) }
        let filtered = String(String.UnicodeScalarView(scalars)).trimmingCharacters(in: .whitespacesAndNewlines)
        return String(filtered.prefix(limit))
    }
}
