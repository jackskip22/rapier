import CryptoKit
import Foundation
import Observation
import SwiftUI
import UIKit

enum OpusDetailSheet: String, Identifiable, Sendable {
    case about
    case outputSettings

    var id: String { rawValue }
}

/// Observable store driving the native Liquid Glass SwiftUI interface from `Opus.html`'s control registry.
@MainActor
@Observable
final class ControlStore {
    private(set) var registry: ControlRegistry?
    private(set) var state: ControlStateSnapshot = .empty
    private(set) var isPageReady: Bool = false
    private var expectsFreshPageState: Bool = false

    var activeSheet: OpusDetailSheet?
    private(set) var nativeStatusOverride: (text: String, isError: Bool)?
    private(set) var waveformPeaks: [Float] = []
    private(set) var completedSettingsFingerprint: String?
    private(set) var exportSuccessCounter: Int = 0
    private var importedMimeByName: [String: String] = [:]
    @ObservationIgnored weak var shareAnchorView: UIView?
    @ObservationIgnored var onQueuedFilePromoted: (() -> Void)?
    @ObservationIgnored private(set) var lastVoiceOverAnnouncement: String?
    @ObservationIgnored private var lastAnnouncedMilestoneBucket: Int = 0
    var isDropTargeted: Bool = false

    var sendInvokeToPage: ((_ id: String, _ value: ControlValue?) async -> ControlInvokeReply)?
    var pickArtworkFromPhotos: (() -> Void)?

    init() {}

    static func containsExternalPurchaseOrLink(_ text: String) -> Bool {
        let lower = text.lowercased()
        let forbiddenTokens = [
            "http://", "https://", "stripe", "paypal", "play.google.com",
            "unlock pro", "buy pro", "purchase outside", "rapier.website",
        ]
        return forbiddenTokens.contains { lower.contains($0) }
    }

    static func sanitizeRegistryForAppStore(_ input: ControlRegistry) -> ControlRegistry {
        let safeControls = input.controls.filter { ctrl in
            let id = ctrl.id.lowercased()
            if id.contains("purchase") || id.contains("billing") || id.contains("checkout") {
                return false
            }
            return !containsExternalPurchaseOrLink(ctrl.label)
        }
        let safePricing: ControlPricingState?
        if let pricing = input.pricing, containsExternalPurchaseOrLink(pricing.notice) {
            safePricing = ControlPricingState(mode: pricing.mode, allFormatsFree: pricing.allFormatsFree, notice: "")
        } else {
            safePricing = input.pricing
        }
        return ControlRegistry(
            version: input.version,
            app: input.app,
            hash: input.hash,
            pricing: safePricing,
            groups: input.groups,
            controls: safeControls,
            options: input.options
        )
    }

    /// Mirrors `Opus.html`'s polite live-region announcements into iOS VoiceOver when the headless `WKWebView`
    /// has `accessibilityElementsHidden = true`.
    static func voiceOverAnnouncement(
        from previous: ControlStateSnapshot,
        to next: ControlStateSnapshot,
        previousMilestoneBucket: inout Int
    ) -> String? {
        if previous.phase != next.phase {
            previousMilestoneBucket = 0
            let copying = (next.values["output.convert"]?.boolValue ?? true) == false
            switch next.phase {
            case "inspecting":
                return "Reading file."
            case "converting":
                return copying ? "Saving file." : "Conversion started."
            case "ready":
                if previous.phase == "inspecting" {
                    return "File ready to convert."
                }
            case "done":
                return copying ? "Ready to save." : "Conversion complete. Ready to save."
            default:
                break
            }
        }

        if next.statusKind == "error" {
            let trimmed = (next.statusText ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty, previous.statusKind != "error" || previous.statusText != next.statusText {
                return trimmed
            }
        }

        if next.phase == "converting", let fraction = next.progress, fraction.isFinite {
            let percent = Int((max(0.0, min(1.0, fraction)) * 100.0).rounded(.down))
            let bucket = (percent / 10) * 10
            if bucket >= 10, bucket < 100, bucket > previousMilestoneBucket {
                previousMilestoneBucket = bucket
                return "\(bucket)% converted."
            }
        }

        return nil
    }

    private func postVoiceOverAnnouncement(_ text: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        lastVoiceOverAnnouncement = trimmed
        if UIAccessibility.isVoiceOverRunning {
            UIAccessibility.post(notification: .announcement, argument: trimmed)
        }
    }

    func applyRegistry(_ next: ControlRegistry) {
        let sanitized = Self.sanitizeRegistryForAppStore(next)
        if registry != sanitized {
            registry = sanitized
        }
        if let tap = tapBeforeReady {
            tapBeforeReady = nil
            trigger(tap.id, value: tap.value)
        }
    }

    func applyState(_ next: ControlStateSnapshot) {
        if expectsFreshPageState || next.revision >= state.revision || next.revision == 0 {
            let previousState = state
            let previouslyHadQueuedFile = state.hasQueuedFile == true
            let previousOutputToken = state.document.outputToken ?? ""
            let wasDone = hasCompletedOutput
            expectsFreshPageState = false
            if OpusPhaseRules.clearsNativeStatusOverride(fromPhase: previousState.phase, onNextPhase: next.phase) {
                nativeStatusOverride = nil
            }
            if OpusPhaseRules.dismissesOutputSettingsSheet(fromPhase: previousState.phase, toPhase: next.phase),
               activeSheet == .outputSettings {
                activeSheet = nil
            }
            state = next
            if !hasLoadedMedia {
                waveformPeaks = []
                completedSettingsFingerprint = nil
            } else if hasCompletedOutput {
                let currentToken = next.document.outputToken ?? ""
                if !wasDone || currentToken != previousOutputToken {
                    completedSettingsFingerprint = currentConversionFingerprint
                }
            } else if isConverting || isInspecting {
                completedSettingsFingerprint = nil
            }

            if let announcement = Self.voiceOverAnnouncement(
                from: previousState,
                to: next,
                previousMilestoneBucket: &lastAnnouncedMilestoneBucket
            ) {
                postVoiceOverAnnouncement(announcement)
            }

            if OpusPhaseRules.promotesQueuedFile(
                previouslyHadQueued: previouslyHadQueuedFile,
                nextHasQueued: next.hasQueuedFile,
                nextPhase: next.phase
            ) {
                onQueuedFilePromoted?()
            }
        }
    }

    func setWaveformPeaks(_ peaks: [Float]) {
        waveformPeaks = peaks
    }

    func clearWaveformPeaks() {
        waveformPeaks = []
    }

    func recordExportSuccess() {
        exportSuccessCounter += 1
    }

    static let primaryMetadataIds: Set<String> = [
        "meta.filename", "meta.title", "meta.artist", "meta.album",
    ]

    var hasArtwork: Bool {
        !(state.artworkDataUrl ?? "").isEmpty
    }

    var hasEditableDetails: Bool {
        if hasArtwork { return true }
        return controls(inGroup: "metadata").contains { ctrl in
            ctrl.kind == .text
                && ctrl.id != "meta.filename"
                && !stringValue(for: ctrl.id).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
    }

    var filledSecondaryTagCount: Int {
        controls(inGroup: "metadata").filter { ctrl in
            ctrl.kind == .text
                && !Self.primaryMetadataIds.contains(ctrl.id)
                && !stringValue(for: ctrl.id).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }.count
    }

    var activeFormatLabel: String? {
        let selectedId = stringValue(for: "format")
        guard let descriptor = control("format"),
              let match = options(for: descriptor).first(where: { $0.id == selectedId }),
              !match.label.isEmpty else {
            return nil
        }
        return match.label
    }

    var currentConversionFingerprint: String {
        let trackedIds = [
            "format", "bitrate", "channels", "input.track", "trim.start", "trim.end",
            "meta.filename", "meta.title", "meta.artist", "meta.album", "meta.albumArtist",
            "meta.genre", "meta.date", "meta.trackNumber", "meta.tracksTotal",
            "meta.discNumber", "meta.discsTotal", "meta.description", "meta.comment", "meta.lyrics",
        ]
        var parts = trackedIds.map { "\($0)=\(stringValue(for: $0))" }
        parts.append("output.convert=\(boolValue(for: "output.convert"))")
        let art = state.artworkDataUrl ?? ""
        let artDigest: String
        if art.isEmpty {
            artDigest = "none"
        } else {
            artDigest = SHA256.hash(data: Data(art.utf8))
                .prefix(8)
                .map { String(format: "%02x", $0) }
                .joined()
        }
        parts.append("art=\(art.count)-\(artDigest)")
        return parts.joined(separator: "|")
    }

    var hasSettingsChangedSinceCompletion: Bool {
        guard hasCompletedOutput, let completedSettingsFingerprint else { return false }
        return completedSettingsFingerprint != currentConversionFingerprint
    }

    func publishNativeStatus(_ message: String, isError: Bool = true) {
        let trimmed = message.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        nativeStatusOverride = (trimmed, isError)
        if isError {
            postVoiceOverAnnouncement(trimmed)
        }
    }

    func clearNativeStatus() {
        nativeStatusOverride = nil
    }

    var effectiveStatusText: String? {
        if let override = nativeStatusOverride, !override.text.isEmpty {
            return override.text
        }
        return state.statusText
    }

    var effectiveStatusIsError: Bool {
        if let override = nativeStatusOverride {
            return override.isError
        }
        return state.statusKind == "error"
    }

    func markPageReady() {
        isPageReady = true
    }

    /// The engine page is gone (its web process ended or is reloading) until it reports ready again.
    func markPageNotReady() {
        isPageReady = false
        expectsFreshPageState = true
        waveformPeaks = []
        completedSettingsFingerprint = nil
    }

    /// Resets transient conversion/file UI state immediately if iOS terminates the WebContent process in the background.
    func resetAfterEngineCrash() {
        markPageNotReady()
        activeSheet = nil
        isDropTargeted = false
        tapBeforeReady = nil
        lastAnnouncedMilestoneBucket = 0
        importedMimeByName.removeAll()
        shareAnchorView = nil
        state = .empty
    }

    func recordImportedFiles(_ items: [OpusImportedFileDescriptor]) {
        for item in items where !item.name.isEmpty && !item.mime.isEmpty {
            importedMimeByName[item.name] = item.mime
            importedMimeByName[item.name.lowercased()] = item.mime
        }
    }

    var isInspecting: Bool {
        OpusPhaseRules.isInspecting(phase: state.phase)
    }

    var hasLoadedMedia: Bool {
        OpusPhaseRules.hasLoadedMedia(phase: state.phase)
    }

    /// True only when a media file is open and that source file is a video rather than audio-only media.
    var isLoadedMediaVideo: Bool {
        guard hasLoadedMedia else { return false }
        if let explicit = state.document.hasVideo ?? state.document.isVideo ?? state.document.video
            ?? state.hasVideo ?? state.isVideo ?? state.video {
            return explicit
        }
        let sourceCandidate = (state.document.sourceName ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let candidateName = sourceCandidate.isEmpty ? state.document.name : sourceCandidate
        let knownMime = state.document.mime
            ?? importedMimeByName[candidateName]
            ?? importedMimeByName[candidateName.lowercased()]
        return OpusSharedContainer.isVideoMedia(fileName: candidateName, mimeType: knownMime)
    }

    /// True when the Convert switch is on (re-encoding to the selected output format),
    /// or before a file is picked so the home-screen format controls stay active.
    var isConvertEnabled: Bool {
        OpusPhaseRules.isConvertEnabled(phase: state.phase, convertToggle: boolValue(for: "output.convert"))
    }

    var isConverting: Bool {
        OpusPhaseRules.isConverting(phase: state.phase)
    }

    var isBusy: Bool {
        OpusPhaseRules.isBusy(phase: state.phase, busy: state.busy)
    }

    var hasCompletedOutput: Bool {
        OpusPhaseRules.hasCompletedOutput(phase: state.phase, canSave: state.canSave, canShare: state.canShare)
    }

    var backgroundNotice: String {
        guard let msg = state.background?.message, !msg.isEmpty else { return "" }
        return msg
    }

    func control(_ id: String) -> ControlDescriptor? {
        registry?.control(id: id)
    }

    func controls(inGroup groupId: String, includeDestructive: Bool = false) -> [ControlDescriptor] {
        registry?.controls(inGroup: groupId, includeDestructive: includeDestructive) ?? []
    }

    func destructiveControls() -> [ControlDescriptor] {
        registry?.destructiveControls() ?? []
    }

    func options(for descriptor: ControlDescriptor) -> [ControlOption] {
        registry?.options(for: descriptor) ?? []
    }

    func stringValue(for controlId: String) -> String {
        if let val = state.values[controlId]?.stringValue {
            return val
        }
        return registry?.control(id: controlId)?.default?.stringValue ?? ""
    }

    func boolValue(for controlId: String) -> Bool {
        if let val = state.values[controlId]?.boolValue {
            return val
        }
        if let fallback = registry?.control(id: controlId)?.default?.boolValue {
            return fallback
        }
        return controlId == "output.convert"
    }

    func doubleValue(for controlId: String) -> Double {
        if let val = state.values[controlId]?.doubleValue {
            return val
        }
        return registry?.control(id: controlId)?.default?.doubleValue ?? 0
    }

    @discardableResult
    func invoke(_ controlId: String, value: ControlValue? = nil) async -> ControlInvokeReply {
        guard let sender = sendInvokeToPage else {
            return ControlInvokeReply(requestId: "", ok: false, value: nil, reason: "disconnected")
        }
        return await sender(controlId, value)
    }

    /// The first tap made before the page described its controls. It runs once the controls arrive.
    private var tapBeforeReady: (id: String, value: ControlValue?)?

    func trigger(_ controlId: String, value: ControlValue? = nil) {
        guard registry != nil else {
            tapBeforeReady = (controlId, value)
            return
        }
        Task { @MainActor in
            _ = await invoke(controlId, value: value)
        }
    }
}
