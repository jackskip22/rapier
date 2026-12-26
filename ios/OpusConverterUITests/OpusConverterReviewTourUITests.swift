// SPDX-License-Identifier: MIT
import UIKit
import XCTest

@MainActor
final class OpusConverterReviewTourUITests: XCTestCase, OpusUITestHelpers {
    private var stepIndex = 0
    private var mode = "light"

    override func setUpWithError() throws {
        continueAfterFailure = false
        stepIndex = 0
        XCUIDevice.shared.orientation = .portrait
    }

    func testReviewTourLight() throws { tour(.light) }

    func testReviewTourDark() throws { tour(.dark) }

    private func tour(_ appearance: XCUIDevice.Appearance) {
        executionTimeAllowance = 600
        defer { XCUIDevice.shared.appearance = .light }
        mode = appearance == .dark ? "dark" : "light"
        XCUIDevice.shared.appearance = appearance
        startScreen()
        errors()
        openFile()
        doneScreen()
        let video = launch(["OPUS_SAMPLE_VIDEO": "1"])
        waitUntilReady(video)
        capture(video, "loaded-video")
        terminateApp(video)
    }

    private func startScreen() {
        let app = launch()
        XCTAssertTrue(element(app, "opus.emptyState").waitForExistence(timeout: 60))
        XCTAssertTrue(waitUntil(30) { app.buttons["control.input.open"].isEnabled })
        capture(app, "empty-start")
        openSettings(app)
        capture(app, "empty-settings")
        assertWhole(app, "opus.settingsSheet", lastRow: "opus.about")
        closeSheet(app, "opus.settings")
        openAbout(app)
        capture(app, "about")
        assertWhole(app, "opus.aboutSheet", lastRow: "opus.shareDiagnostics")
        app.buttons["opus.licenses"].tap()
        XCTAssertTrue(element(app, "opus.licenseText").waitForExistence(timeout: 6))
        capture(app, "licenses")
        closeSheet(app, "opus.licenses")
        app.buttons["opus-feedback"].tap()
        let message = element(app, "opus-feedback-message")
        XCTAssertTrue(message.waitForExistence(timeout: 6))
        dismissKeyboardTipIfNeeded(app)
        capture(app, "report")
        message.tap()
        message.typeText("The end time jumps back when I let go.")
        capture(app, "report-filled")
        closeSheet(app, "opus-feedback")
        closeSheet(app, "opus.about")
        terminateApp(app)
    }

    private func errors() {
        for (sample, screen) in [("OPUS_SAMPLE_ERROR", "error-unsupported-file"), ("OPUS_SAMPLE_PROTECTED", "error-protected-file")] {
            let app = launch([sample: "1"])
            XCTAssertTrue(element(app, "opus.statusError").waitForExistence(timeout: 20), "\(screen) said nothing")
            capture(app, screen)
            terminateApp(app)
        }
    }

    private func openFile() {
        let app = launch(["OPUS_SAMPLE_AUDIO": "1", "OPUS_SAMPLE_SECONDS": "240", "OPUS_SIMULATE_QUEUED_SHARE": "1"])
        waitUntilReady(app)
        _ = waitUntil(15) { app.buttons["opus.convertAnother"].label == "Open Shared File" }
        capture(app, "loaded-with-queued-share")

        openSettings(app)
        capture(app, "settings")
        assertWhole(app, "opus.settingsSheet", lastRow: "opus.about")
        for (control, choice) in [("bitrate", "192 kb/s"), ("format", "MP3")] {
            element(app, "control.\(control)").tap()
            XCTAssertTrue(app.buttons[choice].firstMatch.waitForExistence(timeout: 5))
            capture(app, "\(control)-menu")
            app.buttons[choice].firstMatch.tap()
            usleep(400_000)
        }
        let convert = app.switches["control.output.convert"].firstMatch
        setSwitch(convert, to: false)
        capture(app, "convert-off")
        setSwitch(convert, to: true)
        app.buttons["Advanced"].firstMatch.tap()
        XCTAssertTrue(element(app, "control.location.keep").waitForExistence(timeout: 5))
        capture(app, "settings-advanced")
        closeSheet(app, "opus.settings")

        app.buttons["opus.detailsLink"].tap()
        let title = app.textFields["control.meta.title"]
        XCTAssertTrue(title.waitForExistence(timeout: 10))
        capture(app, "metadata")
        element(app, "control.artwork.pick").tap()
        XCTAssertTrue(app.buttons["Photos"].firstMatch.waitForExistence(timeout: 5))
        capture(app, "artwork-menu")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.97)).tap()
        XCTAssertTrue(waitUntil { !app.buttons["Photos"].firstMatch.exists })
        title.tap()
        dismissKeyboardTipIfNeeded(app)
        title.typeText(" live\n")
        capture(app, "metadata-edited")
        let reset = app.buttons["control.metadata.reset"]
        XCTAssertTrue(waitUntil { reset.isEnabled && reset.isHittable })
        reset.tap()
        let confirm = app.buttons.matching(NSPredicate(format: "label == %@ AND identifier != %@", "Reset", "control.metadata.reset")).firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        capture(app, "metadata-reset")
        confirm.tap()
        closeSheet(app, "opus.details")

        openTrim(app)
        capture(app, "trim")
        let step = app.buttons["control.trim.step"]
        step.tap()
        step.tap()
        app.buttons["control.trim.start.plus"].tap()
        app.buttons["control.trim.end.minus"].tap()
        capture(app, "trim-active")
        app.textFields["control.trim.start.input"].tap()
        dismissKeyboardTipIfNeeded(app)
        capture(app, "trim-typing")
        app.textFields["control.trim.start.input"].typeText("99:99\n")
        XCTAssertTrue(element(app, "opus.trimStatus").waitForExistence(timeout: 5))
        capture(app, "trim-refused")
        closeSheet(app, "opus.trim")
        capture(app, "loaded-trimmed")

        app.buttons["control.convert"].tap()
        XCTAssertTrue(app.buttons["control.cancel"].waitForExistence(timeout: 10))
        capture(app, "converting")
        terminateApp(app)
    }

    private func doneScreen() {
        let app = launch(["OPUS_SAMPLE_AUDIO": "1", "OPUS_SAMPLE_SECONDS": "4"])
        waitUntilReady(app)
        app.buttons["control.convert"].tap()
        XCTAssertTrue(element(app, "opus.resultRow").waitForExistence(timeout: 60))
        capture(app, "done")
        let share = app.buttons["control.share"], save = app.buttons["control.save"]
        share.tap()
        _ = app.otherElements["ActivityListView"].firstMatch.waitForExistence(timeout: 12)
        capture(app, "done-share")
        dismissShareSheet(app: app, springboard: XCUIApplication(bundleIdentifier: "com.apple.springboard"), saveButton: save)
        XCTAssertTrue(waitUntil(15) { save.exists && save.isHittable })
        save.tap()
        let cancel = app.buttons.matching(NSPredicate(format: "label == %@", "Cancel")).firstMatch
        XCTAssertTrue(cancel.waitForExistence(timeout: 60))
        capture(app, "done-save")
        terminateApp(app)
    }

    private func launch(_ extra: [String: String] = [:]) -> XCUIApplication {
        let app = XCUIApplication()
        terminateApp(app)
        app.launchEnvironment = [
            "OPUS_FRESH_WEB_STATE": "1", "OS_ACTIVITY_MODE": "disable", "OS_ACTIVITY_DT_MODE": "NO",
            "OPUS_NATIVE_CHROME": "1", "OPUS_PAUSE_AMBIENT_MOTION": "1",
        ].merging(extra) { $1 }
        app.launch()
        if !app.wait(for: .runningForeground, timeout: 25) {
            terminateApp(app)
            app.launch()
            _ = app.wait(for: .runningForeground, timeout: 25)
        }
        return app
    }

    private func capture(_ app: XCUIApplication, _ screen: String) {
        usleep(700_000)
        stepIndex += 1
        let name = String(format: "%02d-%@-%@", stepIndex, mode, screen)
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot()), tree = XCTAttachment(string: app.debugDescription)
        picture.name = name
        tree.name = "\(name)-tree.txt"
        for attachment in [picture, tree] {
            attachment.lifetime = .keepAlways
            add(attachment)
        }
    }
}
