import Foundation
import Observation
import SwiftUI
import UIKit

enum OpusDetailSheet: String, Identifiable, Sendable {
    case outputSettings
    case details
    case trim

    var id: String { rawValue }
}

@MainActor
@Observable
final class ControlStore {
    private(set) var registry: ControlRegistry?
    private(set) var state: ControlStateSnapshot = .empty
    private(set) var isPageReady: Bool = false
    private var expectsFreshPageState: Bool = false

    var activeSheet: OpusDetailSheet?
    var convertsAgain = false
    private(set) var nativeStatusOverride: (text: String, isError: Bool)?
    private(set) var nativeArtworkStatusOverride: String?
    private(set) var metadataResetGeneration: Int = 0
    private(set) var isPreparingImport: Bool = false
    private(set) var isCancelingConversion: Bool = false
    @ObservationIgnored private var isSceneActive: Bool = true
    @ObservationIgnored private var pendingForegroundAnnouncement: String?
    private(set) var exportSuccessCounter: Int = 0
    private(set) var outputFolderName: String?
    private(set) var automaticSavedFolderName: String?
    private(set) var automaticSavedFileName: String?
    private(set) var automaticSaveErrorText: String?
    private(set) var backgroundSettingLabel: String = "Unrestricted"
    private(set) var isBackgroundSettingRestricted: Bool = false
    private var importedMimeByName: [String: String] = [:]
    @ObservationIgnored weak var shareAnchorView: UIView?
    @ObservationIgnored var onCancelPreparingImport: (() -> Void)?
    @ObservationIgnored var onChooseOutputFolder: (() -> Void)?
    @ObservationIgnored var onRetryOutputFolderSave: (() -> Void)?
    @ObservationIgnored var onClearOutputFolder: (() -> Void)?
    @ObservationIgnored var onOpenBackgroundSettings: (() -> Void)?
    @ObservationIgnored private(set) var lastVoiceOverAnnouncement: String?
    @ObservationIgnored private var lastAnnouncedMilestoneBucket: Int = 0
    @ObservationIgnored private var controlsById: [String: ControlDescriptor] = [:]
    var isDropTargeted: Bool = false

    var sendInvokeToPage: ((_ id: String, _ value: ControlValue?) async -> ControlInvokeReply)?
    var pickArtworkFromPhotos: (() -> Void)?

    init() {
        refreshBackgroundSettingSummary()
    }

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

        let nextTrimErr = (next.trimStatus ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !nextTrimErr.isEmpty, next.trimStatus != previous.trimStatus {
            return nextTrimErr
        }

        let nextArtworkErr = (next.artworkStatus ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !nextArtworkErr.isEmpty, next.artworkStatus != previous.artworkStatus {
            return nextArtworkErr
        }

        let nextSave = (next.saveStatus ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !nextSave.isEmpty, next.saveStatus != previous.saveStatus {
            return nextSave
        }

        if next.statusKind != "error", next.phase != "inspecting", next.phase != "converting" {
            let notice = (next.statusText ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !notice.isEmpty, notice != nextSave, next.statusText != previous.statusText {
                return notice
            }
        }

        if previous.hasQueuedFile != true && next.hasQueuedFile == true {
            return "Shared audio is ready."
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

    func setPreparingImport(_ active: Bool) {
        guard isPreparingImport != active else { return }
        isPreparingImport = active
        if active {
            clearNativeStatus()
            postVoiceOverAnnouncement("Preparing file.")
        }
    }

    func cancelPreparingImport() {
        guard isPreparingImport else { return }
        onCancelPreparingImport?()
    }

    func noteScenePhaseChanged(isActive: Bool) {
        if isActive {
            refreshBackgroundSettingSummary()
        }
        guard isSceneActive != isActive else { return }
        isSceneActive = isActive
        if isActive, let pending = pendingForegroundAnnouncement {
            pendingForegroundAnnouncement = nil
            postVoiceOverAnnouncement(pending)
        }
    }

    func applyRegistry(_ next: ControlRegistry) {
        let sanitized = Self.sanitizeRegistryForAppStore(next)
        if registry != sanitized {
            registry = sanitized
            var indexed: [String: ControlDescriptor] = [:]
            indexed.reserveCapacity(sanitized.controls.count)
            for descriptor in sanitized.controls {
                if indexed[descriptor.id] == nil {
                    indexed[descriptor.id] = descriptor
                }
            }
            controlsById = indexed
        }
        if let tap = tapBeforeReady {
            tapBeforeReady = nil
            trigger(tap.id, value: tap.value)
        }
    }

    func applyState(_ next: ControlStateSnapshot) {
        if expectsFreshPageState || next.revision >= state.revision || next.revision == 0 {
            let previousState = state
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
            if (activeSheet == .trim || activeSheet == .details) && next.phase != "ready" && next.phase != "done" {
                activeSheet = nil
            }
            let nextArt = next.artworkDataUrl ?? ""
            if !nextArt.isEmpty && nextArt != (previousState.artworkDataUrl ?? "") {
                nativeArtworkStatusOverride = nil
            }
            state = next
            if next.phase != "done" || (next.document.outputToken ?? "") != previousOutputToken { convertsAgain = false }
            if !isConverting {
                isCancelingConversion = false
            }
            if !hasLoadedMedia {
                nativeArtworkStatusOverride = nil
                clearAutomaticSaveReceipt()
            } else if hasCompletedOutput {
                let currentToken = next.document.outputToken ?? ""
                if !wasDone || currentToken != previousOutputToken {
                    clearAutomaticSaveReceipt()
                }
            } else if isConverting || isInspecting {
                clearAutomaticSaveReceipt()
            }

            if !isSceneActive {
                if next.phase == "done" && previousState.phase != "done" {
                    let copying = (next.values["output.convert"]?.boolValue ?? true) == false
                    pendingForegroundAnnouncement = copying ? "Ready to save." : "Conversion complete. Ready to save."
                } else if next.background?.expired == true && previousState.background?.expired != true,
                          let msg = next.background?.message, !msg.isEmpty {
                    pendingForegroundAnnouncement = msg
                }
            }

            if let announcement = Self.voiceOverAnnouncement(
                from: previousState,
                to: next,
                previousMilestoneBucket: &lastAnnouncedMilestoneBucket
            ) {
                postVoiceOverAnnouncement(announcement)
            }

        }
    }

    func recordExportSuccess() {
        exportSuccessCounter += 1
    }

    func setOutputFolderName(_ name: String?) {
        let trimmed = name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        outputFolderName = trimmed.isEmpty ? nil : trimmed
    }

    func recordAutomaticFolderSave(folderName: String, fileName: String) {
        automaticSavedFolderName = folderName
        automaticSavedFileName = fileName
        automaticSaveErrorText = nil
        announceSaveOutcome("In \(folderName).")
    }

    func recordAutomaticFolderSaveFailure(_ message: String) {
        let trimmed = message.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        automaticSavedFolderName = nil
        automaticSavedFileName = nil
        automaticSaveErrorText = trimmed
        announceSaveOutcome(trimmed)
    }

    private func announceSaveOutcome(_ text: String) {
        if !isSceneActive {
            pendingForegroundAnnouncement = text
        }
        postVoiceOverAnnouncement(text)
    }

    func clearAutomaticSaveReceipt() {
        automaticSavedFolderName = nil
        automaticSavedFileName = nil
        automaticSaveErrorText = nil
    }

    func chooseOutputFolder() {
        onChooseOutputFolder?()
    }

    func retryOutputFolderSave() {
        onRetryOutputFolderSave?()
    }

    func clearOutputFolder() {
        onClearOutputFolder?()
    }

    func refreshBackgroundSettingSummary(
        refreshStatus: UIBackgroundRefreshStatus = UIApplication.shared.backgroundRefreshStatus,
        isLowPowerModeEnabled: Bool = ProcessInfo.processInfo.isLowPowerModeEnabled
    ) {
        let summary = OpusBackgroundCoordinator.currentSettingSummary(
            refreshStatus: refreshStatus,
            isLowPowerModeEnabled: isLowPowerModeEnabled
        )
        backgroundSettingLabel = summary.label
        isBackgroundSettingRestricted = summary.isRestricted
    }

    func openBackgroundSettings() {
        if let onOpenBackgroundSettings {
            onOpenBackgroundSettings()
        } else {
            _ = OpusBackgroundCoordinator.openSystemSettings()
        }
    }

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

    func publishNativeStatus(_ message: String, isError: Bool = true) {
        let trimmed = message.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        nativeStatusOverride = (trimmed, isError)
        postVoiceOverAnnouncement(trimmed)
    }

    func clearNativeStatus() {
        nativeStatusOverride = nil
    }

    func publishNativeArtworkStatus(_ message: String) {
        let trimmed = message.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        nativeArtworkStatusOverride = trimmed
        postVoiceOverAnnouncement(trimmed)
    }

    func clearNativeArtworkStatus() {
        nativeArtworkStatusOverride = nil
    }

    var effectiveArtworkStatus: String? {
        if let override = nativeArtworkStatusOverride, !override.isEmpty {
            return override
        }
        guard let status = state.artworkStatus, !status.isEmpty else { return nil }
        return status
    }

    var effectiveStatusText: String? {
        if let override = nativeStatusOverride, !override.text.isEmpty {
            return override.text
        }
        guard let status = state.statusText, !status.isEmpty else { return nil }
        return status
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

    func markPageNotReady() {
        isPageReady = false
        expectsFreshPageState = true
    }

    func resetAfterEngineCrash() {
        markPageNotReady()
        activeSheet = nil
        convertsAgain = false
        nativeArtworkStatusOverride = nil
        isCancelingConversion = false
        pendingForegroundAnnouncement = nil
        isDropTargeted = false
        tapBeforeReady = nil
        lastAnnouncedMilestoneBucket = 0
        importedMimeByName.removeAll()
        clearAutomaticSaveReceipt()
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

    var hasSource: Bool { !(state.document.sourceName ?? "").isEmpty }

    var backgroundNotice: String {
        guard let msg = state.background?.message, !msg.isEmpty else { return "" }
        return msg
    }

    func control(_ id: String) -> ControlDescriptor? {
        _ = registry
        return controlsById[id]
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
        if controlId == "cancel" && isConverting && !isCancelingConversion {
            isCancelingConversion = true
            postVoiceOverAnnouncement("Canceling.")
        }
        let reply = await sender(controlId, value)
        if controlId == "cancel" && (!reply.ok || !isConverting) {
            isCancelingConversion = false
        }
        if reply.ok {
            if controlId == "metadata.reset" {
                metadataResetGeneration &+= 1
                nativeArtworkStatusOverride = nil
            } else if controlId == "artwork.clear" || controlId == "input.reset" {
                nativeArtworkStatusOverride = nil
            }
        }
        return reply
    }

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
