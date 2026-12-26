import AVFAudio
import Foundation
import Synchronization

@MainActor
protocol OpusAudioSessionBackend: AnyObject {
    var isOtherAudioPlaying: Bool { get }
    func setCategory(
        _ category: AVAudioSession.Category,
        mode: AVAudioSession.Mode,
        options: AVAudioSession.CategoryOptions
    ) throws
    func setActive(_ active: Bool, options: AVAudioSession.SetActiveOptions) throws
}

@MainActor
final class SystemOpusAudioSessionBackend: OpusAudioSessionBackend {
    private var cachedSession: AVAudioSession?

    init() {}

    init(session: AVAudioSession) {
        self.cachedSession = session
    }

    private var session: AVAudioSession {
        if let cachedSession {
            return cachedSession
        }
        let resolved = AVAudioSession.sharedInstance()
        cachedSession = resolved
        return resolved
    }

    var isOtherAudioPlaying: Bool {
        session.isOtherAudioPlaying
    }

    func setCategory(
        _ category: AVAudioSession.Category,
        mode: AVAudioSession.Mode,
        options: AVAudioSession.CategoryOptions
    ) throws {
        try session.setCategory(category, mode: mode, options: options)
    }

    func setActive(_ active: Bool, options: AVAudioSession.SetActiveOptions) throws {
        try session.setActive(active, options: options)
    }
}

private struct WeakAudioSessionCoordinator: Sendable {
    weak var value: OpusAudioSessionCoordinator?
}

private final class AudioNotificationRelay: NSObject, Sendable {
    private let center: NotificationCenter
    private let target = Mutex(WeakAudioSessionCoordinator())

    init(center: NotificationCenter) {
        self.center = center
        super.init()
    }

    func attach(to coordinator: OpusAudioSessionCoordinator) {
        target.withLock { $0.value = coordinator }
        center.addObserver(
            self,
            selector: #selector(handleInterruption(_:)),
            name: AVAudioSession.interruptionNotification,
            object: nil
        )
        center.addObserver(
            self,
            selector: #selector(handleRouteChange(_:)),
            name: AVAudioSession.routeChangeNotification,
            object: nil
        )
        center.addObserver(
            self,
            selector: #selector(handleMediaServicesReset(_:)),
            name: AVAudioSession.mediaServicesWereResetNotification,
            object: nil
        )
    }

    func detach() {
        target.withLock { $0.value = nil }
        center.removeObserver(self)
    }

    private func dispatchToMainActor(_ action: @escaping @MainActor @Sendable (OpusAudioSessionCoordinator) -> Void) {
        let coordinator = target.withLock { $0.value }
        guard let coordinator else { return }
        if Thread.isMainThread {
            MainActor.assumeIsolated {
                action(coordinator)
            }
        } else {
            Task { @MainActor in
                action(coordinator)
            }
        }
    }

    @objc private func handleInterruption(_ notification: Notification) {
        let rawType = (notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? NSNumber)?.uintValue
        dispatchToMainActor { $0.handleInterruptionTypeRaw(rawType) }
    }

    @objc private func handleRouteChange(_ notification: Notification) {
        let rawReason = (notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? NSNumber)?.uintValue
        dispatchToMainActor { $0.handleRouteChangeReasonRaw(rawReason) }
    }

    @objc private func handleMediaServicesReset(_ notification: Notification) {
        dispatchToMainActor { $0.handleMediaServicesReset() }
    }

    deinit {
        center.removeObserver(self)
    }
}

@MainActor
final class OpusAudioSessionCoordinator {
    static let shared = OpusAudioSessionCoordinator()
    private static let defaultOwnerId = UUID()

    private let backend: OpusAudioSessionBackend
    private let notificationRelay: AudioNotificationRelay
    private var activeConversionOwners: Set<UUID> = []
    private var previewInterruptionObservers: [UUID: () -> Void] = [:]

    private(set) var isConverting: Bool = false
    private(set) var isPreviewPlaybackActive: Bool = false
    private(set) var didTakeExclusiveAudioSession: Bool = false

    init(
        backend: OpusAudioSessionBackend? = nil,
        notificationCenter: NotificationCenter = .default
    ) {
        self.backend = backend ?? SystemOpusAudioSessionBackend()
        let relay = AudioNotificationRelay(center: notificationCenter)
        self.notificationRelay = relay
        relay.attach(to: self)
    }

    deinit {
        notificationRelay.detach()
    }

    @discardableResult
    func addPreviewInterruptionObserver(_ handler: @escaping () -> Void) -> UUID {
        let id = UUID()
        previewInterruptionObservers[id] = handler
        return id
    }

    func removePreviewInterruptionObserver(_ id: UUID) {
        previewInterruptionObservers.removeValue(forKey: id)
    }

    @discardableResult
    func configureNonInterruptingSession() -> Bool {
        do {
            try backend.setCategory(.ambient, mode: .default, options: [.mixWithOthers])
            didTakeExclusiveAudioSession = false
            return true
        } catch {
            return false
        }
    }

    func beginConversion(ownerId: UUID = OpusAudioSessionCoordinator.defaultOwnerId) {
        activeConversionOwners.insert(ownerId)
        isPreviewPlaybackActive = false
        isConverting = true
        releaseExclusiveSessionIfNeeded()
        _ = configureNonInterruptingSession()
    }

    func configurePreviewPlayback(active: Bool) {
        guard !isConverting else { return }
        if active {
            isPreviewPlaybackActive = true
            do {
                try backend.setCategory(.playback, mode: .default, options: [.mixWithOthers])
                didTakeExclusiveAudioSession = false
            } catch {
                Log.engine.catching("set playback audio category", { try backend.setCategory(.playback, mode: .default, options: []) })
                Log.engine.catching("activate playback audio session", { try backend.setActive(true, options: []) })
                didTakeExclusiveAudioSession = true
            }
        } else {
            isPreviewPlaybackActive = false
            releaseExclusiveSessionIfNeeded()
            _ = configureNonInterruptingSession()
        }
    }

    func finishConversion(ownerId: UUID = OpusAudioSessionCoordinator.defaultOwnerId) {
        activeConversionOwners.remove(ownerId)
        guard activeConversionOwners.isEmpty else { return }
        isConverting = false
        releaseExclusiveSessionIfNeeded()
        _ = configureNonInterruptingSession()
    }

    func handleInterruptionTypeRaw(_ rawType: UInt?) {
        let interruptionType = rawType.flatMap { AVAudioSession.InterruptionType(rawValue: $0) } ?? .began
        guard interruptionType == .began else { return }
        if isPreviewPlaybackActive {
            pausePreviewPlaybackForSystemEvent()
        }
    }

    func handleRouteChangeReasonRaw(_ rawReason: UInt?) {
        guard let rawReason,
              let reason = AVAudioSession.RouteChangeReason(rawValue: rawReason) else {
            return
        }
        if isPreviewPlaybackActive, reason == .oldDeviceUnavailable {
            pausePreviewPlaybackForSystemEvent()
        }
    }

    func handleMediaServicesReset() {
        let wasPreviewing = isPreviewPlaybackActive
        isPreviewPlaybackActive = false
        didTakeExclusiveAudioSession = false
        _ = configureNonInterruptingSession()
        if wasPreviewing {
            notifyPreviewInterruptionObservers()
        }
    }

    private func pausePreviewPlaybackForSystemEvent() {
        isPreviewPlaybackActive = false
        releaseExclusiveSessionIfNeeded()
        _ = configureNonInterruptingSession()
        notifyPreviewInterruptionObservers()
    }

    private func notifyPreviewInterruptionObservers() {
        for observer in previewInterruptionObservers.values {
            observer()
        }
    }

    private func releaseExclusiveSessionIfNeeded() {
        guard didTakeExclusiveAudioSession else { return }
        didTakeExclusiveAudioSession = false
        Log.engine.catching("deactivate audio session", { try backend.setActive(false, options: [.notifyOthersOnDeactivation]) })
    }

}
