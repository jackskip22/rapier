import AVFAudio
import Foundation

enum OpusAudioDisruption: Equatable, Sendable {
    case phoneCall(fileName: String?)
    case routeChanged(reasonRawValue: UInt, fileName: String?)
    case mediaServicesReset(fileName: String?)

    var reasonCode: String {
        switch self {
        case .phoneCall:
            return "audio_interrupted"
        case .routeChanged:
            return "audio_route_changed"
        case .mediaServicesReset:
            return "audio_services_reset"
        }
    }

    var fileName: String? {
        switch self {
        case .phoneCall(let name),
             .routeChanged(_, let name),
             .mediaServicesReset(let name):
            return name
        }
    }

    var userMessage: String {
        let trimmed = fileName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let target: String? = trimmed.isEmpty ? nil : trimmed
        switch self {
        case .phoneCall:
            if let target {
                return "Conversion stopped for \(target) because of a phone call or audio interruption. Your other files and settings were kept."
            }
            return "Conversion stopped because of a phone call or audio interruption. Your file and settings were kept."
        case .routeChanged:
            if let target {
                return "Conversion stopped for \(target) because the audio route changed. Your other files and settings were kept."
            }
            return "Conversion stopped because the audio route changed. Your file and settings were kept."
        case .mediaServicesReset:
            if let target {
                return "Conversion stopped for \(target) because system audio restarted. Your other files and settings were kept."
            }
            return "Conversion stopped because system audio restarted. Your file and settings were kept."
        }
    }
}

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

private final class AudioObserverBag: @unchecked Sendable {
    private let center: NotificationCenter
    private let lock = NSLock()
    private var tokens: [NSObjectProtocol] = []

    init(center: NotificationCenter) {
        self.center = center
    }

    func add(_ token: NSObjectProtocol) {
        lock.lock()
        tokens.append(token)
        lock.unlock()
    }

    func removeAll() {
        lock.lock()
        let current = tokens
        tokens.removeAll()
        lock.unlock()
        for token in current {
            center.removeObserver(token)
        }
    }

    deinit {
        removeAll()
    }
}

/// Manages `AVAudioSession` so silent file conversions mix quietly (`ambient` + `mixWithOthers`)
/// without stopping the user's music unless exclusive playback is required, and observes phone calls
/// and mid-convert audio route changes so only the active file fails cleanly while keeping the rest.
@MainActor
final class OpusAudioSessionCoordinator {
    static let shared = OpusAudioSessionCoordinator()
    private static let defaultOwnerId = UUID()

    private let backend: OpusAudioSessionBackend
    private let observerBag: AudioObserverBag
    private var activeConversionOwners: Set<UUID> = []
    private var activeOwnerFileNames: [UUID: String] = [:]
    private var disruptionObservers: [UUID: (OpusAudioDisruption) -> Void] = [:]
    private var previewInterruptionObservers: [UUID: () -> Void] = [:]

    private(set) var isConverting: Bool = false
    private(set) var isPreviewPlaybackActive: Bool = false
    private(set) var activeFileName: String?
    private(set) var didTakeExclusiveAudioSession: Bool = false
    private(set) var pendingDisruption: OpusAudioDisruption?

    var onMidConvertDisruption: ((OpusAudioDisruption) -> Void)?

    init(
        backend: OpusAudioSessionBackend? = nil,
        notificationCenter: NotificationCenter = .default
    ) {
        self.backend = backend ?? SystemOpusAudioSessionBackend()
        self.observerBag = AudioObserverBag(center: notificationCenter)
        registerObservers(in: notificationCenter)
    }

    deinit {
        observerBag.removeAll()
    }

    var disruptionObserverCount: Int {
        disruptionObservers.count + (onMidConvertDisruption == nil ? 0 : 1)
    }

    @discardableResult
    func addMidConvertDisruptionObserver(_ handler: @escaping (OpusAudioDisruption) -> Void) -> UUID {
        let id = UUID()
        disruptionObservers[id] = handler
        return id
    }

    func removeMidConvertDisruptionObserver(_ id: UUID) {
        disruptionObservers.removeValue(forKey: id)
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

    /// Configures a non-interrupting ambient session at launch so `WKWebView` media initialization
    /// never pauses music playing in another app.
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

    /// Starts conversion audio-session tracking. Uses `.ambient` + `.mixWithOthers` so background music
    /// continues uninterrupted, falling back to exclusive `.playback` only if explicitly required or if
    /// the current audio hardware refuses mixing.
    func beginConversion(
        fileName: String?,
        requiresExclusiveAudio: Bool = false,
        ownerId: UUID = OpusAudioSessionCoordinator.defaultOwnerId
    ) {
        pendingDisruption = nil
        activeConversionOwners.insert(ownerId)
        if let fileName, !fileName.isEmpty {
            activeOwnerFileNames[ownerId] = fileName
        } else {
            activeOwnerFileNames.removeValue(forKey: ownerId)
        }
        isPreviewPlaybackActive = false
        activeFileName = fileName
        isConverting = true

        if !requiresExclusiveAudio {
            do {
                try backend.setCategory(.ambient, mode: .default, options: [.mixWithOthers])
                didTakeExclusiveAudioSession = false
                return
            } catch {
                // Fall through only when the route refuses ambient mixing ("unless it must").
            }
        }

        do {
            try backend.setCategory(.playback, mode: .default, options: [])
            try backend.setActive(true, options: [])
            didTakeExclusiveAudioSession = true
        } catch {
            didTakeExclusiveAudioSession = false
        }
    }

    /// Configures audible Trim preview playback while still mixing with background music whenever possible.
    func configurePreviewPlayback(active: Bool) {
        guard !isConverting else { return }
        if active {
            isPreviewPlaybackActive = true
            do {
                try backend.setCategory(.playback, mode: .default, options: [.mixWithOthers])
                didTakeExclusiveAudioSession = false
            } catch {
                try? backend.setCategory(.playback, mode: .default, options: [])
                try? backend.setActive(true, options: [])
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
        activeOwnerFileNames.removeValue(forKey: ownerId)
        if !activeConversionOwners.isEmpty {
            activeFileName = activeConversionOwners.compactMap { activeOwnerFileNames[$0] }.first
            return
        }
        isConverting = false
        activeFileName = nil
        releaseExclusiveSessionIfNeeded()
        _ = configureNonInterruptingSession()
    }

    func consumePendingDisruption() -> OpusAudioDisruption? {
        let current = pendingDisruption
        pendingDisruption = nil
        return current
    }

    static func isDisruptiveRouteChange(_ reason: AVAudioSession.RouteChangeReason) -> Bool {
        switch reason {
        case .oldDeviceUnavailable,
             .newDeviceAvailable,
             .override,
             .routeConfigurationChange:
            return true
        case .unknown,
             .categoryChange,
             .wakeFromSleep,
             .noSuitableRouteForCategory:
            return false
        @unknown default:
            return false
        }
    }

    func handleInterruptionTypeRaw(_ rawType: UInt?) {
        let interruptionType = rawType.flatMap { AVAudioSession.InterruptionType(rawValue: $0) } ?? .began
        guard interruptionType == .began else { return }
        if isConverting {
            triggerDisruption(.phoneCall(fileName: activeFileName))
        } else if isPreviewPlaybackActive {
            pausePreviewPlaybackForSystemEvent()
        }
    }

    func handleRouteChangeReasonRaw(_ rawReason: UInt?) {
        guard let rawReason,
              let reason = AVAudioSession.RouteChangeReason(rawValue: rawReason) else {
            return
        }
        if isConverting {
            guard Self.isDisruptiveRouteChange(reason) else { return }
            triggerDisruption(.routeChanged(reasonRawValue: rawReason, fileName: activeFileName))
        } else if isPreviewPlaybackActive, reason == .oldDeviceUnavailable {
            pausePreviewPlaybackForSystemEvent()
        }
    }

    func handleMediaServicesReset() {
        if isConverting {
            triggerDisruption(.mediaServicesReset(fileName: activeFileName))
            return
        }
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

    private func triggerDisruption(_ disruption: OpusAudioDisruption) {
        activeConversionOwners.removeAll()
        activeOwnerFileNames.removeAll()
        isConverting = false
        activeFileName = nil
        pendingDisruption = disruption
        releaseExclusiveSessionIfNeeded()
        _ = configureNonInterruptingSession()
        onMidConvertDisruption?(disruption)
        for observer in disruptionObservers.values {
            observer(disruption)
        }
    }

    private func releaseExclusiveSessionIfNeeded() {
        guard didTakeExclusiveAudioSession else { return }
        didTakeExclusiveAudioSession = false
        try? backend.setActive(false, options: [.notifyOthersOnDeactivation])
    }

    private func registerObservers(in center: NotificationCenter) {
        let interruptionToken = center.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: nil,
            queue: nil
        ) { [weak self] notification in
            let rawType = (notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? NSNumber)?.uintValue
            if Thread.isMainThread {
                MainActor.assumeIsolated {
                    self?.handleInterruptionTypeRaw(rawType)
                }
            } else {
                Task { @MainActor [weak self] in
                    self?.handleInterruptionTypeRaw(rawType)
                }
            }
        }
        observerBag.add(interruptionToken)

        let routeToken = center.addObserver(
            forName: AVAudioSession.routeChangeNotification,
            object: nil,
            queue: nil
        ) { [weak self] notification in
            let rawReason = (notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? NSNumber)?.uintValue
            if Thread.isMainThread {
                MainActor.assumeIsolated {
                    self?.handleRouteChangeReasonRaw(rawReason)
                }
            } else {
                Task { @MainActor [weak self] in
                    self?.handleRouteChangeReasonRaw(rawReason)
                }
            }
        }
        observerBag.add(routeToken)

        let resetToken = center.addObserver(
            forName: AVAudioSession.mediaServicesWereResetNotification,
            object: nil,
            queue: nil
        ) { [weak self] _ in
            if Thread.isMainThread {
                MainActor.assumeIsolated {
                    self?.handleMediaServicesReset()
                }
            } else {
                Task { @MainActor [weak self] in
                    self?.handleMediaServicesReset()
                }
            }
        }
        observerBag.add(resetToken)
    }
}
