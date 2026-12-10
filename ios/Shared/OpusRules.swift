import Foundation

// MARK: - Media Intake & Error Mapping Rules

enum OpusIntakeSelection: Equatable, Sendable {
    case accepted(index: Int, typeIdentifier: String, ignoredCount: Int)
    case protected(fileName: String?)
    case unsupported(fileName: String?)
}

enum OpusIntakeRules {
    /// Selects the first supported attachment from a Share Extension or Drag-and-Drop batch,
    /// prioritizing a DRM-protected notice over a generic unsupported-file notice when none are supported.
    static func selectAttachment(_ dispositions: [OpusShareAttachmentDisposition]) -> OpusIntakeSelection {
        guard !dispositions.isEmpty else {
            return .unsupported(fileName: nil)
        }
        var firstProtectedName: String?
        var sawProtected = false
        var firstUnsupportedName: String?

        for (index, disposition) in dispositions.enumerated() {
            switch disposition {
            case .supported(let matchedType):
                return .accepted(
                    index: index,
                    typeIdentifier: matchedType,
                    ignoredCount: max(0, dispositions.count - 1)
                )
            case .protected(let protectedName):
                if !sawProtected {
                    sawProtected = true
                    firstProtectedName = protectedName
                }
            case .unsupported(let rejectedName):
                if firstUnsupportedName == nil {
                    firstUnsupportedName = rejectedName
                }
            }
        }
        if sawProtected {
            return .protected(fileName: firstProtectedName)
        }
        return .unsupported(fileName: firstUnsupportedName)
    }

    /// Index of the item to stage from a multi-item drop: first supported item, or index 0 so intake surfaces its rejection notice.
    static func preferredDropItemIndex(_ dispositions: [OpusShareAttachmentDisposition]) -> Int? {
        guard !dispositions.isEmpty else { return nil }
        if case .accepted(let index, _, _) = selectAttachment(dispositions) {
            return index
        }
        return 0
    }

    static func isCancellation(_ error: Error) -> Bool {
        if error is CancellationError { return true }
        let nsError = error as NSError
        return nsError.domain == NSCocoaErrorDomain && nsError.code == NSUserCancelledError
    }

    static func protectedMediaMessage(fileName: String?) -> String {
        OpusSharedContainerError.protectedMedia(fileName).localizedDescription
    }

    static func unsupportedFileMessage(fileName: String?) -> String {
        OpusSharedContainerError.unsupportedFile(fileName).localizedDescription
    }

    /// Maps a file, drop, or Share Extension intake error to its user-facing line, or `nil` when the user canceled.
    static func intakeErrorMessage(for error: Error) -> String? {
        guard !isCancellation(error) else { return nil }
        if let containerErr = error as? OpusSharedContainerError, let desc = containerErr.errorDescription {
            return desc
        }
        if OpusSharedContainer.isOutOfSpaceError(error),
           let desc = OpusSharedContainerError.streamWriteFailed.errorDescription {
            return desc
        }
        return error.localizedDescription
    }

    /// Maps a Photos video import error to a plain user-facing message, preserving DRM, empty-file, and storage errors.
    static func photosVideoErrorMessage(for error: Error? = nil) -> String {
        if let error {
            if let containerErr = error as? OpusSharedContainerError, let desc = containerErr.errorDescription {
                return desc
            }
            if OpusSharedContainer.isOutOfSpaceError(error),
               let desc = OpusSharedContainerError.streamWriteFailed.errorDescription {
                return desc
            }
        }
        return "Opus Converter could not read that video from Photos."
    }

    static func artworkErrorMessage(fromPhotos: Bool) -> String {
        fromPhotos
            ? "Opus Converter could not read that image from Photos."
            : "Opus Converter could not read that artwork image."
    }

    static func resolvedArtworkFileName(suggestedName: String?, preparedFileName: String) -> String {
        guard let suggested = suggestedName, !suggested.isEmpty else {
            return preparedFileName
        }
        let ext = URL(fileURLWithPath: preparedFileName).pathExtension
        if ext.isEmpty || suggested.lowercased().hasSuffix(".\(ext.lowercased())") {
            return suggested
        }
        return "\(suggested).\(ext)"
    }

    static func shareHostSavedNotice(fileName: String) -> String {
        "Saved to Opus Converter. Open Opus Converter to convert \(fileName)."
    }

    static func resetsCompletedOutputBeforeExplicitOpen(isPageReady: Bool, phase: String, isBusy: Bool) -> Bool {
        isPageReady && phase == "done" && !isBusy
    }

    static func queuesWaveformBehindActiveMedia(
        isPageReady: Bool,
        phase: String,
        isBusy: Bool,
        fromSharedInbox: Bool
    ) -> Bool {
        guard isPageReady else { return false }
        if fromSharedInbox {
            return OpusPhaseRules.hasLoadedMedia(phase: phase)
        }
        return isBusy || phase == "done"
    }
}

// MARK: - Phase & Presentation Gating Rules

struct OpusSavingsBadge: Equatable, Sendable {
    let text: String
    let isSmaller: Bool
}

enum OpusStatusBanner: Equatable, Sendable {
    case error(String)
    case notice(String)
}

enum OpusPhaseRules {
    static func isInspecting(phase: String) -> Bool {
        phase == "inspecting"
    }

    static func isConverting(phase: String) -> Bool {
        phase == "converting"
    }

    static func hasLoadedMedia(phase: String) -> Bool {
        switch phase {
        case "inspecting", "ready", "converting", "done":
            return true
        default:
            return false
        }
    }

    static func isBusy(phase: String, busy: Bool) -> Bool {
        busy || phase == "converting" || phase == "inspecting"
    }

    static func hasCompletedOutput(phase: String, canSave: Bool?, canShare: Bool?) -> Bool {
        phase == "done" && (canSave == true || canShare == true)
    }

    static func isConvertEnabled(phase: String, convertToggle: Bool) -> Bool {
        !hasLoadedMedia(phase: phase) || convertToggle
    }

    static func clearsNativeStatusOverride(fromPhase: String = "", onNextPhase nextPhase: String) -> Bool {
        if nextPhase == "done" {
            return true
        }
        if nextPhase == "converting" || nextPhase == "inspecting" {
            return fromPhase != nextPhase
        }
        return false
    }

    static func dismissesOutputSettingsSheet(fromPhase: String, toPhase: String) -> Bool {
        fromPhase == "empty" && toPhase != "empty"
    }

    static func promotesQueuedFile(previouslyHadQueued: Bool, nextHasQueued: Bool?, nextPhase: String) -> Bool {
        previouslyHadQueued && nextHasQueued != true && (nextPhase == "inspecting" || nextPhase == "ready")
    }

    static func inspectingMessage(statusText: String?, isError: Bool) -> String {
        if !isError, let text = statusText, !text.isEmpty {
            return text
        }
        return "Reading audio track…"
    }

    static func convertingHeading(isConvertEnabled: Bool, activeFormatLabel: String?) -> String {
        guard isConvertEnabled else { return "Saving" }
        return activeFormatLabel.map { "Converting to \($0)" } ?? "Converting"
    }

    static func convertingTelemetry(progressText: String?) -> String? {
        let raw = (progressText ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if raw.isEmpty || raw == "Converting locally" {
            return nil
        }
        return raw
    }

    static func clampedProgress(_ rawProgress: Double?) -> (fraction: Double, percent: Int) {
        let raw = rawProgress ?? 0
        let fraction = raw.isFinite ? min(max(raw, 0), 1) : 0
        let percent = Int((fraction * 100).rounded(.down))
        return (fraction, percent)
    }

    static func savingsBadge(inputBytes: Int64?, outputBytes: Int64?) -> OpusSavingsBadge? {
        guard let before = inputBytes, let after = outputBytes, before > 0, after > 0 else { return nil }
        let ratio = Double(after) / Double(before)
        guard ratio.isFinite else { return nil }
        if ratio < 0.995 {
            return OpusSavingsBadge(text: "\(Int(min(100.0, ((1 - ratio) * 100).rounded())))% smaller", isSmaller: true)
        }
        if ratio > 1.005 {
            return OpusSavingsBadge(text: "\(Int(min(9999.0, ((ratio - 1) * 100).rounded())))% larger", isSmaller: false)
        }
        return OpusSavingsBadge(text: "Same size", isSmaller: false)
    }

    static func statusBanner(
        statusText: String?,
        isError: Bool,
        isInspecting: Bool,
        hasCompletedOutput: Bool,
        saveStatus: String?
    ) -> OpusStatusBanner? {
        guard let text = statusText, !text.isEmpty else { return nil }
        if isError {
            return .error(text)
        }
        if !isInspecting, !(hasCompletedOutput && text == saveStatus) {
            return .notice(text)
        }
        return nil
    }

    static func showsBackgroundFooter(
        isError: Bool,
        hasCompletedOutput: Bool,
        backgroundExpired: Bool?,
        backgroundNotice: String
    ) -> Bool {
        !isError && !hasCompletedOutput && backgroundExpired == true && !backgroundNotice.isEmpty
    }
}

// MARK: - Action Bar, Control & Keyboard Command Gating Rules

struct OpusPrimaryBarAction: Equatable, Sendable {
    let controlId: String
    let title: String
    let isProminent: Bool
    let isEnabled: Bool
    let accessibilityHint: String
}

struct OpusSecondaryBarAction: Equatable, Sendable {
    let controlId: String
    let title: String
    let systemImage: String
    let accessibilityLabel: String
    let accessibilityHint: String
}

enum OpusConvertBarState: Equatable, Sendable {
    case hidden
    case canceling(OpusPrimaryBarAction)
    case ready(OpusPrimaryBarAction)
    case completed(primary: OpusPrimaryBarAction, secondary: OpusSecondaryBarAction?)
}

enum OpusKeyInput: Equatable, Sendable {
    case character(String)
    case escape
}

enum OpusKeyCommandAction: Equatable, Sendable {
    case openFile
    case convert
    case cancelConversion
    case cancelInspect
    case dismissSheet
    case togglePreview
}

struct OpusKeyCommandSpec: Equatable, Sendable {
    let action: OpusKeyCommandAction
    let title: String
    let input: OpusKeyInput
    let requiresCommandModifier: Bool
}

struct OpusKeyCommandContext: Equatable, Sendable {
    let hasLoadedMedia: Bool
    let isBusy: Bool
    let isConverting: Bool
    let isInspecting: Bool
    let isConvertEnabled: Bool
    let isPlaying: Bool
    let hasPresentedModal: Bool
    let hasActiveSheet: Bool
    let isEditingText: Bool
    let canOpen: Bool
    let canConvert: Bool
    let canCancel: Bool
    let canReset: Bool
    let canTogglePlay: Bool
}

enum OpusButtonRules {
    static func convertBarState(
        isConverting: Bool,
        hasLoadedMedia: Bool,
        isBusy: Bool,
        hasCompletedOutput: Bool,
        isConvertEnabled: Bool,
        settingsChanged: Bool,
        hasQueuedFile: Bool,
        activeFormatLabel: String?,
        convertControl: (id: String, isEnabled: Bool)?,
        cancelControl: (id: String, isEnabled: Bool)?,
        resetControl: (id: String, isEnabled: Bool)?
    ) -> OpusConvertBarState {
        if isConverting, let cancel = cancelControl {
            return .canceling(OpusPrimaryBarAction(
                controlId: cancel.id,
                title: "Cancel",
                isProminent: false,
                isEnabled: cancel.isEnabled,
                accessibilityHint: "Stops the active conversion."
            ))
        }
        guard let convert = convertControl, hasLoadedMedia, !isBusy else {
            return .hidden
        }
        let copying = !isConvertEnabled
        guard hasCompletedOutput else {
            return .ready(OpusPrimaryBarAction(
                controlId: convert.id,
                title: copying ? "Save" : "Convert",
                isProminent: true,
                isEnabled: convert.isEnabled,
                accessibilityHint: copying
                    ? "Saves the trimmed or retagged audio in its original codec without re-encoding."
                    : "Converts the audio with the current output, trim, and tag settings."
            ))
        }

        let primary: OpusPrimaryBarAction
        if settingsChanged {
            primary = OpusPrimaryBarAction(
                controlId: convert.id,
                title: copying ? "Save Again" : (activeFormatLabel.map { "Convert to \($0)" } ?? "Convert Again"),
                isProminent: true,
                isEnabled: convert.isEnabled,
                accessibilityHint: copying
                    ? "Saves the audio again with the updated trim and tags."
                    : "Converts the audio with the updated settings."
            )
        } else {
            primary = OpusPrimaryBarAction(
                controlId: convert.id,
                title: copying ? "Save Again" : "Convert Again",
                isProminent: false,
                isEnabled: convert.isEnabled,
                accessibilityHint: copying
                    ? "Saves the audio again without re-encoding."
                    : "Converts the audio again with the current settings."
            )
        }

        let secondary: OpusSecondaryBarAction?
        if let reset = resetControl, reset.isEnabled {
            secondary = OpusSecondaryBarAction(
                controlId: reset.id,
                title: hasQueuedFile ? "Shared File" : "New File",
                systemImage: hasQueuedFile ? "square.and.arrow.down.on.square" : "plus",
                accessibilityLabel: hasQueuedFile ? "Convert Shared File" : "Convert Another",
                accessibilityHint: hasQueuedFile
                    ? "Opens the queued shared file to convert next."
                    : "Closes this file so you can choose another."
            )
        } else {
            secondary = nil
        }

        return .completed(primary: primary, secondary: secondary)
    }

    static func showsInlinePlay(requested: Bool, playControlEnabled: Bool, isBusy: Bool) -> Bool {
        requested && playControlEnabled && !isBusy
    }

    static func inlinePlayAccessibility(isPlaying: Bool) -> (label: String, hint: String) {
        isPlaying
            ? ("Pause audio", "Pauses audio preview.")
            : ("Play audio", "Plays a preview of the trimmed audio.")
    }

    static func showsMiniWaveform(requested: Bool, hasPeaks: Bool, isInspecting: Bool, duration: Double) -> Bool {
        requested && hasPeaks && !isInspecting && duration > 0
    }

    static func isConvertToggleDisabled(controlEnabled: Bool, isBusy: Bool) -> Bool {
        !controlEnabled || isBusy
    }

    static func allowsDrop(nativeMode: Bool, isBusy: Bool) -> Bool {
        nativeMode && !isBusy
    }

    static func canOpenFileCommand(_ ctx: OpusKeyCommandContext) -> Bool {
        !ctx.isBusy && !ctx.hasPresentedModal && !ctx.hasActiveSheet && ctx.canOpen
    }

    static func canConvertCommand(_ ctx: OpusKeyCommandContext) -> Bool {
        ctx.hasLoadedMedia && !ctx.isBusy && !ctx.hasPresentedModal && !ctx.hasActiveSheet && ctx.canConvert
    }

    static func canTogglePreviewCommand(_ ctx: OpusKeyCommandContext) -> Bool {
        ctx.hasLoadedMedia && !ctx.isBusy && !ctx.hasPresentedModal && !ctx.hasActiveSheet
            && !ctx.isEditingText && ctx.canTogglePlay
    }

    static func cancelOrDismissAction(_ ctx: OpusKeyCommandContext) -> OpusKeyCommandAction? {
        if ctx.isConverting, ctx.canCancel {
            return .cancelConversion
        }
        if ctx.isInspecting, ctx.canReset {
            return .cancelInspect
        }
        if ctx.hasActiveSheet {
            return .dismissSheet
        }
        return nil
    }

    static func availableKeyCommands(_ ctx: OpusKeyCommandContext) -> [OpusKeyCommandSpec] {
        var commands: [OpusKeyCommandSpec] = []
        if canOpenFileCommand(ctx) {
            commands.append(OpusKeyCommandSpec(
                action: .openFile,
                title: "Choose Audio",
                input: .character("o"),
                requiresCommandModifier: true
            ))
        }
        if canConvertCommand(ctx) {
            commands.append(OpusKeyCommandSpec(
                action: .convert,
                title: ctx.isConvertEnabled ? "Convert" : "Save",
                input: .character("\r"),
                requiresCommandModifier: true
            ))
        }
        if ctx.isConverting, ctx.canCancel {
            commands.append(OpusKeyCommandSpec(
                action: .cancelConversion,
                title: "Cancel",
                input: .character("."),
                requiresCommandModifier: true
            ))
            commands.append(OpusKeyCommandSpec(
                action: .cancelConversion,
                title: "Cancel",
                input: .escape,
                requiresCommandModifier: false
            ))
        } else if ctx.isInspecting, ctx.canReset {
            commands.append(OpusKeyCommandSpec(
                action: .cancelInspect,
                title: "Cancel",
                input: .escape,
                requiresCommandModifier: false
            ))
        } else if ctx.hasActiveSheet, !ctx.isEditingText {
            commands.append(OpusKeyCommandSpec(
                action: .dismissSheet,
                title: "Done",
                input: .escape,
                requiresCommandModifier: false
            ))
        }
        if canTogglePreviewCommand(ctx) {
            commands.append(OpusKeyCommandSpec(
                action: .togglePreview,
                title: ctx.isPlaying ? "Pause Audio" : "Play Audio",
                input: .character(" "),
                requiresCommandModifier: false
            ))
        }
        return commands
    }
}
