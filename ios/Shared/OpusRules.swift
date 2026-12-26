import Foundation


enum OpusIntakeSelection: Equatable, Sendable {
    case accepted(index: Int, typeIdentifier: String, ignoredCount: Int)
    case protected(fileName: String?)
    case unsupported(fileName: String?)
}

enum OpusIntakeRules {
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

    static func queuesBehindActiveMedia(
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

    static func clampedProgress(_ rawProgress: Double?) -> (fraction: Double, percent: Int) {
        let raw = rawProgress ?? 0
        let fraction = raw.isFinite ? min(max(raw, 0), 1) : 0
        let percent = Int((fraction * 100).rounded(.down))
        return (fraction, percent)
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


enum OpusKeyInput: Equatable, Sendable {
    case character(String)
    case escape
}

enum OpusKeyCommandAction: Equatable, Sendable {
    case openFile
    case convert
    case saveOutput
    case openOutputSettings
    case cancelConversion
    case cancelInspect
    case cancelPreparingImport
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
    let hasCompletedOutput: Bool
    let isBusy: Bool
    let isConverting: Bool
    let isInspecting: Bool
    let isPreparingImport: Bool
    let isConvertEnabled: Bool
    let isPlaying: Bool
    let hasPresentedModal: Bool
    let hasActiveSheet: Bool
    let isEditingText: Bool
    let canOpen: Bool
    let canConvert: Bool
    let canSave: Bool
    let canCancel: Bool
    let canReset: Bool
    let canTogglePlay: Bool
    let canOpenOutputSettings: Bool

    init(
        hasLoadedMedia: Bool,
        hasCompletedOutput: Bool = false,
        isBusy: Bool,
        isConverting: Bool,
        isInspecting: Bool,
        isPreparingImport: Bool = false,
        isConvertEnabled: Bool,
        isPlaying: Bool,
        hasPresentedModal: Bool,
        hasActiveSheet: Bool,
        isEditingText: Bool,
        canOpen: Bool,
        canConvert: Bool,
        canSave: Bool = false,
        canCancel: Bool,
        canReset: Bool,
        canTogglePlay: Bool,
        canOpenOutputSettings: Bool = false
    ) {
        self.hasLoadedMedia = hasLoadedMedia
        self.hasCompletedOutput = hasCompletedOutput
        self.isBusy = isBusy
        self.isConverting = isConverting
        self.isInspecting = isInspecting
        self.isPreparingImport = isPreparingImport
        self.isConvertEnabled = isConvertEnabled
        self.isPlaying = isPlaying
        self.hasPresentedModal = hasPresentedModal
        self.hasActiveSheet = hasActiveSheet
        self.isEditingText = isEditingText
        self.canOpen = canOpen
        self.canConvert = canConvert
        self.canSave = canSave
        self.canCancel = canCancel
        self.canReset = canReset
        self.canTogglePlay = canTogglePlay
        self.canOpenOutputSettings = canOpenOutputSettings
    }
}

enum OpusButtonRules {
    static func allowsDrop(nativeMode: Bool, isBusy: Bool) -> Bool {
        nativeMode && !isBusy
    }

    static func canOpenFileCommand(_ ctx: OpusKeyCommandContext) -> Bool {
        !ctx.isBusy && !ctx.isPreparingImport && !ctx.hasPresentedModal && !ctx.hasActiveSheet && ctx.canOpen
    }

    static func canConvertCommand(_ ctx: OpusKeyCommandContext) -> Bool {
        ctx.hasLoadedMedia && !ctx.isBusy && !ctx.isPreparingImport && !ctx.hasPresentedModal && !ctx.hasActiveSheet && ctx.canConvert
    }

    static func canSaveOutputCommand(_ ctx: OpusKeyCommandContext) -> Bool {
        ctx.hasCompletedOutput && !ctx.isBusy && !ctx.isPreparingImport && !ctx.hasPresentedModal && !ctx.hasActiveSheet && ctx.canSave
    }

    static func canOpenOutputSettingsCommand(_ ctx: OpusKeyCommandContext) -> Bool {
        ctx.canOpenOutputSettings && !ctx.isBusy && !ctx.isPreparingImport && !ctx.hasPresentedModal
    }

    static func canTogglePreviewCommand(_ ctx: OpusKeyCommandContext) -> Bool {
        ctx.hasLoadedMedia && !ctx.isBusy && !ctx.isPreparingImport && !ctx.hasPresentedModal && !ctx.hasActiveSheet
            && !ctx.isEditingText && ctx.canTogglePlay
    }

    static func cancelOrDismissAction(_ ctx: OpusKeyCommandContext) -> OpusKeyCommandAction? {
        if ctx.isPreparingImport {
            return .cancelPreparingImport
        }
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
        if canSaveOutputCommand(ctx) {
            commands.append(OpusKeyCommandSpec(
                action: .saveOutput,
                title: "Save to Files",
                input: .character("s"),
                requiresCommandModifier: true
            ))
        }
        if canOpenOutputSettingsCommand(ctx) {
            commands.append(OpusKeyCommandSpec(
                action: .openOutputSettings,
                title: "Output Settings",
                input: .character(","),
                requiresCommandModifier: true
            ))
        }
        if ctx.isPreparingImport {
            commands.append(OpusKeyCommandSpec(
                action: .cancelPreparingImport,
                title: "Cancel",
                input: .character("."),
                requiresCommandModifier: true
            ))
            commands.append(OpusKeyCommandSpec(
                action: .cancelPreparingImport,
                title: "Cancel",
                input: .escape,
                requiresCommandModifier: false
            ))
        } else if ctx.isConverting, ctx.canCancel {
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
