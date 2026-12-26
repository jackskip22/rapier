import Foundation
import Synchronization
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import XCTest
@testable import OpusConverter

@MainActor
final class OpusBestExperienceTests: XCTestCase {
    func testPreparingImportSurfacesProgressAnnouncesVoiceOverAndCancelsCleanly() async throws {
        let session = try OpusSessionController(loadEngineImmediately: false)
        defer {
            session.tearDown()
        }

        let provider = NSItemProvider()
        let cancelledFlag = LockedFlagBox()
        provider.registerFileRepresentation(
            forTypeIdentifier: UTType.movie.identifier,
            fileOptions: [],
            visibility: .all
        ) { completion in
            let progress = Progress(totalUnitCount: 100)
            progress.cancellationHandler = {
                cancelledFlag.setTrue()
                completion(nil, false, NSError(domain: NSCocoaErrorDomain, code: NSUserCancelledError))
            }
            return progress
        }

        session.startPhotosVideoImport(provider)
        XCTAssertTrue(session.isExternalOpenInFlight)
        XCTAssertTrue(session.controlStore.isPreparingImport)
        XCTAssertEqual(session.controlStore.lastVoiceOverAnnouncement, "Preparing file.")

        let prepKeyCtx = OpusKeyCommandContext(
            hasLoadedMedia: false,
            isBusy: false,
            isConverting: false,
            isInspecting: false,
            isPreparingImport: true,
            isConvertEnabled: true,
            isPlaying: false,
            hasPresentedModal: false,
            hasActiveSheet: false,
            isEditingText: false,
            canOpen: true,
            canConvert: false,
            canCancel: false,
            canReset: false,
            canTogglePlay: false
        )
        XCTAssertEqual(OpusButtonRules.cancelOrDismissAction(prepKeyCtx), .cancelPreparingImport)
        XCTAssertFalse(OpusButtonRules.canOpenFileCommand(prepKeyCtx))

        for _ in 0..<100 {
            session.controlStore.cancelPreparingImport()
            if !session.controlStore.isPreparingImport && !session.isExternalOpenInFlight {
                break
            }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        for _ in 0..<100 {
            if cancelledFlag.value { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertFalse(session.isExternalOpenInFlight)
        XCTAssertFalse(session.controlStore.isPreparingImport)
        XCTAssertFalse(session.controlStore.effectiveStatusIsError)
    }

    func testQueuedFileIsAnnouncedInReadyState() {
        let before = ControlStateSnapshot(
            revision: 1,
            phase: "ready",
            busy: false,
            hasQueuedFile: false,
            document: .empty,
            values: ["output.convert": .bool(true)]
        )
        let after = ControlStateSnapshot(
            revision: 2,
            phase: "ready",
            busy: false,
            hasQueuedFile: true,
            document: .empty,
            values: ["output.convert": .bool(true)]
        )
        var bucket = 0
        let announcement = ControlStore.voiceOverAnnouncement(
            from: before,
            to: after,
            previousMilestoneBucket: &bucket
        )
        XCTAssertEqual(announcement, "Shared audio is ready.")
    }

    func testOutputFooterSummaryReflectsCopyModeWhenConvertIsOff() {
        let reencodeSummary = OpusFormat.outputNote(
            fixed: "48 kHz · Opus · VBR",
            config: "WAV · ≈ 288 KB output",
            formatNote: nil,
            isConvertEnabled: true
        )
        XCTAssertEqual(reencodeSummary, "48 kHz · Opus · VBR · ≈ 288 KB")

        let copySummary = OpusFormat.outputNote(
            fixed: "48 kHz · Opus · VBR",
            config: "WAV · ≈ 288 KB output",
            formatNote: nil,
            isConvertEnabled: false
        )
        XCTAssertNil(copySummary)

        let explicitNoteSummary = OpusFormat.outputNote(
            fixed: "48 kHz · Opus · VBR",
            config: "WAV · ≈ 288 KB output",
            formatNote: "Custom format note.",
            isConvertEnabled: false
        )
        XCTAssertEqual(explicitNoteSummary, "Custom format note.")
    }

    func testFocusedTagDraftPreservesLeadingZeroTypingAndClearsOnMetadataResetWhileNativeArtworkErrorsRouteToDetails() async {
        XCTAssertNil(OpusTagField.resolvedDraftOnPageChange(currentDraft: "0", newValue: "", isFocused: true))
        XCTAssertEqual(OpusTagField.resolvedDraftOnPageChange(currentDraft: "0", newValue: "5", isFocused: false), "5")

        let store = ControlStore()
        store.sendInvokeToPage = { id, _ in
            ControlInvokeReply(requestId: "r1", ok: true, value: .string(id), reason: nil)
        }
        XCTAssertEqual(store.metadataResetGeneration, 0)

        store.publishNativeArtworkStatus("Opus Converter could not read that image from Photos.")
        XCTAssertEqual(store.effectiveArtworkStatus, "Opus Converter could not read that image from Photos.")
        XCTAssertEqual(store.effectiveStatusText ?? "", "", "Artwork read error must render under Cover Artwork rather than overwriting global file status")
        XCTAssertEqual(store.lastVoiceOverAnnouncement, "Opus Converter could not read that image from Photos.")

        let resetReply = await store.invoke("metadata.reset")
        XCTAssertTrue(resetReply.ok)
        XCTAssertEqual(store.metadataResetGeneration, 1)
        XCTAssertNil(store.effectiveArtworkStatus, "Clear Details must clear any stale native artwork error")
    }

    func testVoiceOverRangeSpeechSaveConfirmationAndForegroundReturnAnnouncements() async {
        XCTAssertEqual(OpusFormat.spokenRangeText("2.40\u{00A0}MB → 312\u{00A0}KB"), "2.40 MB to 312 KB")
        XCTAssertEqual(OpusFormat.spokenRangeText("00:00:02.000 → 00:00:23.000"), "00:00:02.000 to 00:00:23.000")
        var bucket = 0
        let doneBeforeSave = ControlStateSnapshot(
            revision: 1,
            phase: "done",
            busy: false,
            saveStatus: "",
            document: .empty,
            values: ["output.convert": .bool(true)]
        )
        let doneAfterSave = ControlStateSnapshot(
            revision: 2,
            phase: "done",
            busy: false,
            saveStatus: "Saved to Files.",
            document: .empty,
            values: ["output.convert": .bool(true)]
        )
        XCTAssertEqual(
            ControlStore.voiceOverAnnouncement(from: doneBeforeSave, to: doneAfterSave, previousMilestoneBucket: &bucket),
            "Saved to Files."
        )

        let trimErrSnap = ControlStateSnapshot(
            revision: 3,
            phase: "ready",
            busy: false,
            trimStatus: "Enter a valid time.",
            document: .empty,
            values: ["output.convert": .bool(true)]
        )
        XCTAssertEqual(
            ControlStore.voiceOverAnnouncement(from: doneBeforeSave, to: trimErrSnap, previousMilestoneBucket: &bucket),
            "Enter a valid time."
        )

        let store = ControlStore()
        store.applyState(ControlStateSnapshot(
            revision: 1,
            phase: "converting",
            busy: true,
            document: .empty,
            values: ["output.convert": .bool(true)]
        ))
        store.noteScenePhaseChanged(isActive: false)
        store.applyState(ControlStateSnapshot(
            revision: 2,
            phase: "done",
            busy: false,
            canSave: true,
            document: .empty,
            values: ["output.convert": .bool(true)]
        ))
        store.publishNativeStatus("Temporary check", isError: false)
        XCTAssertEqual(store.lastVoiceOverAnnouncement, "Temporary check")
        store.noteScenePhaseChanged(isActive: true)
        XCTAssertEqual(store.lastVoiceOverAnnouncement, "Conversion complete. Ready to save.")

        store.noteScenePhaseChanged(isActive: false)
        store.applyState(ControlStateSnapshot(
            revision: 3,
            phase: "converting",
            busy: true,
            document: .empty,
            values: ["output.convert": .bool(true)]
        ))
        store.applyState(ControlStateSnapshot(
            revision: 4,
            phase: "done",
            busy: false,
            canSave: true,
            document: .empty,
            values: ["output.convert": .bool(true)]
        ))
        store.recordAutomaticFolderSave(folderName: "Podcasts", fileName: "Episode.opus")
        store.publishNativeStatus("Temporary check", isError: false)
        store.noteScenePhaseChanged(isActive: true)
        XCTAssertEqual(store.lastVoiceOverAnnouncement, "In Podcasts.")
    }

    func testDoneKeyCommandsOfferCmdSSaveSpacePauseReleasesAudioSessionAndShareButtonsMeet44Pt() {
        let doneCtx = OpusKeyCommandContext(
            hasLoadedMedia: true,
            hasCompletedOutput: true,
            isBusy: false,
            isConverting: false,
            isInspecting: false,
            isConvertEnabled: true,
            isPlaying: false,
            hasPresentedModal: false,
            hasActiveSheet: false,
            isEditingText: false,
            canOpen: true,
            canConvert: true,
            canSave: true,
            canCancel: false,
            canReset: true,
            canTogglePlay: true
        )
        let doneCommands = OpusButtonRules.availableKeyCommands(doneCtx)
        XCTAssertTrue(doneCommands.contains(where: { $0.action == .saveOutput && $0.input == .character("s") && $0.requiresCommandModifier }))
        XCTAssertFalse(OpusBridge.mayStartPreviewAudio(id: "trim.play", value: .bool(false)))
        XCTAssertTrue(OpusBridge.mayStartPreviewAudio(id: "trim.play", value: .bool(true)))

        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 375, height: 320))
        let shareVC = ShareViewController()
        window.rootViewController = shareVC
        window.makeKeyAndVisible()
        shareVC.view.frame = window.bounds
        shareVC.view.layoutIfNeeded()

        XCTAssertFalse(shareVC.spinner.isAccessibilityElement)
        XCTAssertGreaterThanOrEqual(shareVC.cancelButton.bounds.height, 44)
        XCTAssertEqual(shareVC.keyCommands?.first?.input, UIKeyCommand.inputEscape)
        XCTAssertEqual(shareVC.keyCommands?.first?.title, "Cancel")

        shareVC.presentNoticeAndWaitForDismissal("Saved to Opus Converter. Open Opus Converter to convert Memo.wav.")
        shareVC.view.layoutIfNeeded()
        XCTAssertGreaterThanOrEqual(shareVC.doneButton.bounds.height, 44)
        XCTAssertEqual(shareVC.keyCommands?.first?.title, "Done")
    }
}

private final class LockedFlagBox: Sendable {
    private let flag = Mutex(false)

    func setTrue() {
        flag.withLock { $0 = true }
    }

    var value: Bool {
        flag.withLock { $0 }
    }
}

private extension ControlStateSnapshot {
    init(
        revision: Int, phase: String, busy: Bool, canSave: Bool? = nil, saveStatus: String? = nil, trimStatus: String? = nil,
        hasQueuedFile: Bool? = nil, document: ControlDocumentSummary, values: [String: ControlValue]
    ) {
        self.init(
            revision: revision, values: values, phase: phase, busy: busy, dirty: false,
            canUndo: false, canRedo: false, canConvert: nil, canSave: canSave, canShare: nil,
            progress: nil, progressText: nil, statusText: nil, statusKind: nil,
            configSummary: nil, fixedSummary: nil, trimmedSummary: nil, outputSummary: nil,
            trimStatus: trimStatus, artworkStatus: nil, formatStatus: nil, saveStatus: saveStatus,
            hasQueuedFile: hasQueuedFile, scanDirection: nil, artworkDataUrl: nil,
            pro: ControlProState(unlocked: true, pending: false),
            pricing: .defaultFree, background: .idle, document: document
        )
    }
}
