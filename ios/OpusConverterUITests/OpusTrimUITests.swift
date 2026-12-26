import UIKit
import XCTest

@MainActor
final class OpusTrimUITests: XCTestCase, OpusUITestHelpers {
    override func setUpWithError() throws {
        continueAfterFailure = true
        XCUIDevice.shared.orientation = .portrait
    }

    func testFilmOfEveryHandle() {
        executionTimeAllowance = 300
        let app = launch(seconds: "213")
        guard waitForFile(app) else { XCTFail("no file"); return }
        openTrim(app)
        usleep(500_000)
        let bars = element(app, "opus.trimRail"), line = element(app, "opus.seekRail")
        func drag(_ rail: XCUIElement, _ from: CGFloat, _ to: CGFloat, fast: Bool = false) {
            let start = rail.coordinate(withNormalizedOffset: CGVector(dx: from, dy: 0.5))
            let end = rail.coordinate(withNormalizedOffset: CGVector(dx: to, dy: 0.5))
            if fast {
                start.press(forDuration: 0.6, thenDragTo: end, withVelocity: 1100, thenHoldForDuration: 0.7)
            } else {
                start.press(forDuration: 0.8, thenDragTo: end, withVelocity: 140, thenHoldForDuration: 0.6)
            }
            usleep(900_000)
        }
        let edge = 34 / bars.frame.width
        drag(bars, edge, 0.34)
        drag(bars, 0.34, 0.8, fast: true)
        drag(bars, 0.8, edge, fast: true)
        drag(bars, edge, 0.3)
        drag(bars, 1 - edge, 0.62)
        drag(line, 0.4, 0.55, fast: true)
        app.buttons["control.trim.start.plus"].press(forDuration: 0.8)
        usleep(400_000)
        app.buttons["control.trim.play"].tap()
        usleep(1_500_000)
        app.buttons["control.trim.play"].tap()
        XCTAssertNotEqual(app.textFields["control.trim.start.input"].value as? String, "0:00.000")
        shoot("trim")
        app.buttons["opus.trimDone"].tap()
        XCTAssertTrue(element(app, "opus.trimmedRange").waitForExistence(timeout: 5))
        usleep(600_000)
        shoot("file-trimmed")
        terminateApp(app)
    }

    func testHeldAtFivePlaces() {
        executionTimeAllowance = 300
        let app = launch(seconds: "213")
        guard waitForFile(app) else { XCTFail("no file"); return }
        openTrim(app)
        holdAtFivePlaces(app)
        terminateApp(app)
    }

    func testPicturesOfEdges() {
        executionTimeAllowance = 600
        for (name, seconds) in [("nine-hours", "32400"), ("three-seconds", "3")] {
            let app = launch(seconds: seconds)
            guard waitForFile(app, timeout: 120) else { XCTFail(name); continue }
            openTrim(app)
            shoot(name)
            if name == "nine-hours" { terminateApp(app); continue }
            app.textFields["control.trim.start.input"].tap()
            dismissKeyboardTipIfNeeded(app)
            usleep(500_000)
            shoot("\(name)-typing")
            app.textFields["control.trim.start.input"].typeText("9:99\n")
            usleep(900_000)
            shoot("\(name)-refused")
            XCUIDevice.shared.orientation = .landscapeLeft
            usleep(1_200_000)
            shoot("landscape")
            XCUIDevice.shared.orientation = .portrait
            terminateApp(app)
        }
        let long = String(repeating: "A long evening walk by the river ", count: 6) + "end.wav"
        let app = launch(seconds: "213", name: long)
        XCTAssertTrue(waitForFile(app), "A name of \(long.count) letters")
        shoot("long-name-file")
        openTrim(app)
        shoot("long-name-trim")
        terminateApp(app)
        for size in ["UICTContentSizeCategoryAccessibilityXXXL", "UICTContentSizeCategoryXS"] {
            let app = launch(seconds: "213", extra: ["-UIPreferredContentSizeCategoryName", size])
            guard waitForFile(app) else { XCTFail(size); continue }
            shoot("text-\(size.suffix(4))-file")
            openTrim(app)
            shoot("text-\(size.suffix(4))-trim")
            terminateApp(app)
        }
    }

    func testNarrowWindowOnIPad() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "An iPhone has no windows")
        executionTimeAllowance = 600
        let settings = openSystemSettings(["Multitasking & Gestures"])
        let windowed = settings.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Windowed Apps")).firstMatch
        XCTAssertTrue(windowed.waitForExistence(timeout: 5), "Settings has no Windowed Apps")
        windowed.tap()
        usleep(900_000)
        settings.terminate()

        let app = launch(seconds: "213")
        guard waitForFile(app) else { XCTFail("no file"); return }
        let window = app.windows.firstMatch
        for corner in [0.995, 0.985] where window.frame.width > 500 {
            let from = window.coordinate(withNormalizedOffset: CGVector(dx: corner, dy: corner))
            from.press(forDuration: 0.4, thenDragTo: window.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.8)),
                       withVelocity: 400, thenHoldForDuration: 0.4)
            usleep(1_500_000)
            shoot("narrow-window-after-pull")
        }
        XCTAssertLessThan(window.frame.width, 500, "The window did not become narrow")
        waitUntilReady(app)
        shoot("narrow-window-file")
        openSettings(app)
        shoot("narrow-window-settings")
        closeSheet(app, "opus.settings")
        openTrim(app)
        shoot("narrow-window-trim")
        app.buttons["control.trim.start.plus"].tap()
        XCTAssertTrue(waitUntil { app.textFields["control.trim.start.input"].value as? String == "0:01.000" })
        closeSheet(app, "opus.trim")
        app.buttons["control.convert"].tap()
        XCTAssertTrue(element(app, "opus.resultRow").waitForExistence(timeout: 60))
        shoot("narrow-window-done")
        terminateApp(app)
    }

    private func launch(seconds: String, name: String = "Evening Walk.wav", extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        terminateApp(app)
        app.launchEnvironment = [
            "OPUS_FRESH_WEB_STATE": "1", "OPUS_NATIVE_CHROME": "1", "OPUS_PAUSE_AMBIENT_MOTION": "1",
            "OPUS_SAMPLE_AUDIO": "1", "OPUS_SAMPLE_SECONDS": seconds, "OPUS_SAMPLE_NAME": name,
        ]
        app.launchArguments = extra
        app.launch()
        _ = app.wait(for: .runningForeground, timeout: 25)
        return app
    }

    private func shoot(_ name: String) { OpusCamera(self).shoot(name) }
}
