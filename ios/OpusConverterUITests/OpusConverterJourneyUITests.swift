import Photos
import Synchronization
import UIKit
import UniformTypeIdentifiers
import XCTest

@MainActor
final class OpusConverterJourneyUITests: XCTestCase, OpusUITestHelpers {
    struct JourneyStopped: Error {}

    private let app = XCUIApplication()
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    private var stepNumber = 0

    override func setUpWithError() throws {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        app.launchEnvironment["OS_ACTIVITY_DT_MODE"] = "NO"
    }

    private final class Answer<Value: Sendable>: Sendable {
        nonisolated private let stored = Mutex<Value?>(nil)
        nonisolated var value: Value? { stored.withLock { $0 } }
        nonisolated func set(_ next: Value) { stored.withLock { $0 = next } }
    }

    private func seedDeviceVideo() throws {
        let bundle = Bundle(for: Self.self)
        let url = bundle.url(forResource: "journey-clip", withExtension: "mp4", subdirectory: "DeviceFixtures")
        try require(url != nil, "the UI test bundle has no DeviceFixtures clip")
        guard let url else { return }
        let status = Answer<PHAuthorizationStatus>()
        PHPhotoLibrary.requestAuthorization(for: .addOnly) { @Sendable result in status.set(result) }
        try runUntil(30, "seeding: Photos access for the test runner") {
            self.tapSpringboardAllow()
            return status.value != nil
        }
        try require(status.value == .authorized || status.value == .limited,
                    "seeding: Photos access refused (\(status.value?.rawValue ?? -1))")
        let added = Answer<String>()
        PHPhotoLibrary.shared().performChanges({ @Sendable in
            let options = PHAssetResourceCreationOptions()
            options.uniformTypeIdentifier = UTType.mpeg4Movie.identifier
            options.originalFilename = "journey-clip.mp4"
            PHAssetCreationRequest.forAsset().addResource(with: .video, fileURL: url, options: options)
        }, completionHandler: { @Sendable success, error in
            added.set(success ? "" : error.map { String(describing: $0) } ?? "refused")
        })
        try runUntil(60, "seeding: Photos did not take the clip") { added.value != nil }
        try require(added.value == "", "seeding: \(added.value ?? "")")
    }

    private func tapSpringboardAllow() {
        let allow = springboard.alerts.buttons.matching(
            NSPredicate(format: "label CONTAINS[c] 'Allow' AND NOT (label CONTAINS[c] 'Don')")
        ).firstMatch
        if allow.exists { allow.tap() }
    }

    private func runUntil(_ timeout: TimeInterval, _ message: String, _ condition: () -> Bool) throws {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition() && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.3)) }
        try require(condition(), message)
    }

    private func terminateApp() {
        if app.state != .notRunning {
            app.terminate()
            _ = app.wait(for: .notRunning, timeout: 15)
            usleep(250_000)
        }
    }

    private func launchCleanly() {
        terminateApp()
        app.launch()
        if !app.wait(for: .runningForeground, timeout: 25) {
            terminateApp()
            app.launch()
            _ = app.wait(for: .runningForeground, timeout: 25)
        }
    }

    private var takesPhotos: Bool {
        #if targetEnvironment(simulator)
        if #available(iOS 27, *) { return false }
        #endif
        return true
    }

    func testRealSystemJourney() throws {
        #if !targetEnvironment(simulator)
        try seedDeviceVideo()
        #endif
        launchCleanly()
        XCUIDevice.shared.orientation = .portrait
        try require(element("opus.emptyState").waitForExistence(timeout: 120), "the empty screen did not show")
        step("cold-launch")

        if takesPhotos {
            try openFromPhotos()
            try trim()
            try convertAsSet(label: "video-to-opus", expecting: ".opus")
            try saveToFiles(label: "video-to-opus")
            return
        }

        try openFromFiles("journey-tone")
        try trim()
        try convert(to: "opus", label: "wav-to-opus")
        try saveToFiles(label: "wav-to-opus")

        try newFile()
        try openFromFiles("journey-voice")
        try convert(to: "wav", label: "opus-to-wav")
        try saveToFiles(label: "opus-to-wav")

        for (format, label) in [("m4a", "opus-to-m4a"), ("flac", "opus-to-flac"), ("mp3", "opus-to-mp3")] {
            try convert(to: format, label: label)
            try saveToFiles(label: label)
        }

        launchCleanly()
        try require(element("opus.emptyState").waitForExistence(timeout: 120) || waitForFile(timeout: 5),
                    "the app did not come back after a relaunch")
        let open = app.buttons["control.input.open"]
        if !open.waitForExistence(timeout: 10) {
            try newFile()
        }
        try require(open.waitForExistence(timeout: 30), "Choose Audio is missing after a relaunch")
        open.tap()
        try browseToLocalFiles(finding: "journey-tone")
        let saved = app.cells.matching(NSPredicate(format: "identifier BEGINSWITH %@", "journey-")).count
        step("saved-files")
        try require(saved >= 7, "Files shows \(saved) journey files, expected the 2 sources and 5 results")
    }


    private func openFromFiles(_ stem: String) throws {
        let open = app.buttons["control.input.open"]
        try require(open.waitForExistence(timeout: 30), "Choose Audio is missing")
        open.tap()
        try browseToLocalFiles(finding: stem)
        let file = app.cells.matching(NSPredicate(format: "identifier BEGINSWITH %@", stem + ",")).firstMatch
        try require(file.waitForExistence(timeout: 10), "\(stem) has no cell in Files")
        step("files-\(stem)")
        file.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).tap()
        let openButton = app.buttons["Open"].firstMatch
        if openButton.waitForExistence(timeout: 3) && openButton.isHittable { openButton.tap() }
        try require(waitForFile(timeout: 90), "\(stem) did not open")
        let convertButton = app.buttons["control.convert"]
        try require(waitUntil(90) { convertButton.exists && convertButton.isEnabled && !self.element("opus.inspectingRow").exists },
                    "\(stem) did not finish loading")
        step("opened-\(stem)")
    }

    private func openFromPhotos() throws {
        let photos = app.buttons["control.input.photos"]
        try require(photos.waitForExistence(timeout: 30), "Video from Photos is missing")
        photos.tap()
        let cells = app.images.matching(identifier: "PXGGridLayout-Info")
        let tryAgain = app.buttons["Try Again"].firstMatch
        if !cells.firstMatch.waitForExistence(timeout: 30), tryAgain.exists {
            step("photos-picker-unable-to-load")
            press(tryAgain)
        }
        try require(cells.firstMatch.waitForExistence(timeout: 60), "Photos picker: no video shown")
        step("photos-picker")
        let add = app.buttons.matching(NSPredicate(format: "label == %@ OR label == %@", "Add", "Done")).firstMatch
        for _ in 0..<3 {
            cells.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25)).tap()
            if add.waitForExistence(timeout: 3) { press(add) }
            if cells.firstMatch.waitForNonExistence(timeout: 10) { break }
            step("photos-picker-still-open")
        }
        try require(waitForFile(timeout: 120), "the clip from Photos did not open")
        let convertButton = app.buttons["control.convert"]
        try require(waitUntil(120) { convertButton.exists && convertButton.isEnabled && !self.element("opus.inspectingRow").exists },
                    "the clip from Photos did not finish loading")
        step("opened-from-photos")
    }

    private func press(_ element: XCUIElement) {
        if element.isHittable { element.tap() } else { element.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap() }
    }

    private func browseToLocalFiles(finding stem: String) throws {
        let file = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", stem)).firstMatch
        let local = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@ OR label == %@", "On My iPhone", "On My iPad")).firstMatch
        let browse = app.buttons["Browse"].firstMatch
        for _ in 0..<6 {
            if file.waitForExistence(timeout: 5) { return }
            if local.exists && local.isHittable {
                local.tap()
            } else if browse.exists && browse.isHittable {
                browse.tap()
            }
        }
        try require(file.waitForExistence(timeout: 10), "\(stem) is not in Files")
    }

    private func lookAtTheLight() throws {
        holdAtFivePlaces(app)
        let bar = element("control.trim.start"), rail = element("opus.trimRail"), camera = OpusCamera(self)
        func pull(to x: CGFloat, _ speed: CGFloat) {
            bar.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(
                forDuration: 0.6, thenDragTo: rail.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.5)),
                withVelocity: XCUIGestureVelocity(speed), thenHoldForDuration: 0.6)
        }
        camera.roll()
        pull(to: 0.16, 30)
        pull(to: 0.7, 120)
        pull(to: 0.3, 700)
        camera.cut()
        let cancel = app.buttons["opus.trimCancel"]
        cancel.tap()
        try require(waitUntil(10) { !cancel.exists }, "Cancel did not close the trim sheet")
        try require(!element("opus.trimmedRange").exists, "Cancel kept the trim")
    }

    private func trim() throws {
        let scissors = app.buttons["opus.trimLink"]
        let rail = element("opus.trimRail"), seek = element("opus.seekRail")
        func openSheet() throws {
            try require(waitUntil(30) { scissors.exists && scissors.isEnabled && scissors.isHittable }, "the scissors are missing")
            scissors.tap()
            try require(rail.waitForExistence(timeout: 10), "the trim sheet did not open")
            usleep(800_000)
        }
        try openSheet()
        step("trim")
        try lookAtTheLight()
        try openSheet()
        let start = app.textFields["control.trim.start.input"], end = app.textFields["control.trim.end.input"]
        func shows(_ field: XCUIElement, _ time: String) -> Bool { waitUntil(5) { (field.value as? String) == time } }
        func tapOnce(_ button: String, _ field: XCUIElement, from old: String, to new: String) throws {
            for _ in 0..<3 {
                app.buttons[button].tap()
                if shows(field, new) { return }
                print("JOURNEY | \(button) gave \(field.value ?? "")")
                field.tap()
                field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 12) + old + "\n")
                _ = shows(field, old)
            }
            try require(false, "\(button) never moved one second: \(field.value ?? "")")
        }
        try tapOnce("control.trim.start.plus", start, from: "0:00.000", to: "0:01.000")
        try tapOnce("control.trim.end.minus", end, from: "0:08.000", to: "0:07.000")
        app.buttons["control.trim.start.plus"].press(forDuration: 1)
        func at(_ line: XCUIElement, _ x: CGFloat) -> XCUICoordinate { line.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.5)) }
        let endBar = element("control.trim.end"), startBar = element("control.trim.start")
        at(endBar, 0.5).press(forDuration: 0.4, thenDragTo: at(rail, 0.72), withVelocity: 160, thenHoldForDuration: 0.4)
        at(startBar, 0.5).press(forDuration: 0.4, thenDragTo: at(rail, 0.24), withVelocity: 160, thenHoldForDuration: 0.4)
        step("trim-dragged")
        at(element("control.trim.position"), 0.5).press(forDuration: 0.4, thenDragTo: at(seek, 0.6), withVelocity: 160, thenHoldForDuration: 0.4)
        app.buttons["control.trim.rewind"].press(forDuration: 1)
        let play = app.buttons["control.trim.play"]
        play.tap()
        try require(waitUntil(5) { play.label == "Pause" }, "play did not start")
        usleep(1_500_000)
        step("trim-playing")
        play.tap()
        let kept = "\(start.value ?? "") to \(end.value ?? "")"
        app.buttons["opus.trimDone"].tap()
        let range = element("opus.trimmedRange")
        try require(range.waitForExistence(timeout: 10), "the kept part does not show on the file's screen")
        try require(range.label == kept, "the file's screen says \(range.label), the trimmer said \(kept)")
        step("trimmed")
    }

    private func convert(to format: String, label: String) throws {
        let link = app.buttons["opus.settingsLink"].firstMatch
        if !link.exists {
            let back = app.buttons["opus.back"]
            try require(back.waitForExistence(timeout: 10), "the result has no way back")
            back.tap()
        }
        try require(link.waitForExistence(timeout: 10), "the file's screen has no Settings")
        link.tap()
        let picker = element("control.format")
        try require(picker.waitForExistence(timeout: 10), "Format is missing")
        picker.tap()
        let names = ["opus": "Opus", "wav": "WAV", "m4a": "AAC / M4A", "flac": "FLAC", "mp3": "MP3"]
        let choice = app.buttons.matching(NSPredicate(format: "identifier == %@ OR label == %@", "option.format.\(format)", names[format] ?? format)).firstMatch
        try require(choice.waitForExistence(timeout: 10), "the Format menu has no \(format)")
        choice.tap()
        let done = app.buttons["opus.settingsDone"]
        try require(waitUntil(10) { done.exists && done.isHittable }, "Settings has no Done")
        step("\(label)-settings")
        done.tap()
        try convertAsSet(label: label, expecting: ".\(format)")
    }

    private func convertAsSet(label: String, expecting suffix: String) throws {
        let convertButton = app.buttons["control.convert"]
        try require(waitUntil(30) { convertButton.exists && convertButton.isEnabled }, "\(label): Convert is not ready")
        if !waitUntil(3, condition: { convertButton.isHittable }) { scrollIntoView(convertButton) }
        convertButton.tap()
        let result = element("opus.resultRow")
        try require(result.waitForExistence(timeout: 240), "\(label): no result")
        try require(!element("opus.statusError").exists, "\(label): an error shows")
        let name = element("opus.outputName").label
        try require(name.hasSuffix(suffix), "\(label): \(name) is not a \(suffix) file")
        step(label)
    }

    private func saveToFiles(label: String) throws {
        let save = app.buttons["control.save"]
        try require(save.waitForExistence(timeout: 15), "\(label): Save is missing")
        scrollIntoView(save)
        save.tap()
        let confirm = app.buttons.matching(NSPredicate(format: "(label == %@ OR label == %@) AND identifier != %@", "Move", "Save", "control.save")).firstMatch
        try require(confirm.waitForExistence(timeout: 180), "\(label): the Save to Files sheet did not open")
        try browseToSaveLocation()
        step("\(label)-save-sheet")
        press(confirm)
        let replace = app.buttons.matching(NSPredicate(format: "label == %@ OR label == %@", "Replace", "Keep Both")).firstMatch
        if replace.waitForExistence(timeout: 3) { replace.tap() }
        try require(waitUntil(90) { !confirm.exists && save.exists && save.isHittable }, "\(label): the Save to Files sheet did not close")
        step("\(label)-saved")
    }

    private func browseToSaveLocation() throws {
        let local = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@ OR label == %@", "On My iPhone", "On My iPad")).firstMatch
        if local.waitForExistence(timeout: 5) && local.isHittable { local.tap() }
    }

    private func newFile() throws {
        let another = app.buttons["opus.convertAnother"]
        try require(another.waitForExistence(timeout: 15), "the lower button is missing")
        another.tap()
        try require(app.buttons["control.input.open"].waitForExistence(timeout: 30), "the start screen did not come back")
    }


    private func element(_ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier == %@", id)).firstMatch
    }

    private func waitForFile(timeout: TimeInterval) -> Bool {
        element("opus.sourceTitle").waitForExistence(timeout: timeout)
    }

    private func scrollIntoView(_ target: XCUIElement) {
        for _ in 0..<4 where !target.isHittable { app.swipeUp() }
        for _ in 0..<4 where !target.isHittable { app.swipeDown() }
    }

    private func step(_ name: String) {
        stepNumber += 1
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = String(format: "journey-%02d-%@", stepNumber, name)
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func require(_ ok: Bool, _ message: String) throws {
        guard !ok else { return }
        step("stopped")
        for (name, root) in [("app", app), ("springboard", springboard)] {
            let tree = XCTAttachment(string: root.debugDescription)
            tree.name = "journey-stopped-\(name)-tree"
            tree.lifetime = .keepAlways
            add(tree)
        }
        XCTFail(message)
        throw JourneyStopped()
    }
}
