import UIKit
import XCTest

@MainActor
final class OpusAccessibilityUITests: XCTestCase, OpusUITestHelpers {
    override func setUpWithError() throws {
        continueAfterFailure = true
        XCUIDevice.shared.orientation = .portrait
    }

    func testAuditOfEveryScreenAndSheet() throws {
        executionTimeAllowance = 600
        let app = launch()
        XCTAssertTrue(app.buttons["control.input.open"].waitForExistence(timeout: 30))
        try audit(app, "start")
        openAbout(app)
        try audit(app, "about")
        closeSheet(app, "opus.about")
        try audit(app, "settings before a file")
        terminateApp(app)

        app.launchEnvironment["OPUS_SAMPLE_AUDIO"] = "1"
        app.launch()
        waitUntilReady(app)
        try audit(app, "file")
        openSettings(app)
        try audit(app, "settings")
        closeSheet(app, "opus.settings")
        openTrim(app)
        try audit(app, "trim")
        closeSheet(app, "opus.trim")
        app.buttons["opus.detailsLink"].tap()
        XCTAssertTrue(app.textFields["control.meta.title"].waitForExistence(timeout: 10))
        usleep(500_000)
        try audit(app, "metadata")
        closeSheet(app, "opus.details")
        app.buttons["control.convert"].tap()
        XCTAssertTrue(element(app, "opus.resultRow").waitForExistence(timeout: 60))
        usleep(500_000)
        try audit(app, "done")
        terminateApp(app)
    }

    func testTheTrimSheetWithReduceTransparency() {
        executionTimeAllowance = 600
        reduceTransparency(true)
        let app = launch()
        XCTAssertTrue(app.buttons["control.input.open"].waitForExistence(timeout: 30))
        usleep(600_000)
        shoot("reduced-transparency-start")
        terminateApp(app)
        app.launchEnvironment["OPUS_SAMPLE_AUDIO"] = "1"
        app.launch()
        waitUntilReady(app)
        shoot("reduced-transparency-file")
        openTrim(app)
        shoot("reduced-transparency-trim")
        app.buttons["control.trim.start.plus"].tap()
        XCTAssertTrue(waitUntil { app.textFields["control.trim.start.input"].value as? String == "0:01.000" })
        terminateApp(app)
        reduceTransparency(false)
    }

    private func audit(_ app: XCUIApplication, _ screen: String) throws {
        var found: [String] = []
        try app.performAccessibilityAudit(for: .all) { issue in
            let place = issue.element.map { "\($0.identifier) \"\($0.label)\" \($0.frame)" } ?? "no element"
            found.append("\(screen): \(issue.compactDescription) | \(place)")
            let counts = issue.auditType.isSubset(of: [.hitRegion, .sufficientElementDescription, .trait])
            return !counts
        }
        let note = XCTAttachment(string: found.isEmpty ? "\(screen): nothing" : found.joined(separator: "\n"))
        note.name = "audit-\(screen.replacingOccurrences(of: " ", with: "-"))"
        note.lifetime = .keepAlways
        add(note)
        print("AUDIT " + (found.isEmpty ? "\(screen): nothing" : found.joined(separator: "\nAUDIT ")))
    }

    private func reduceTransparency(_ on: Bool) {
        let settings = openSystemSettings(["Accessibility", "Display & Text Size"])
        let toggle = settings.switches["Reduce Transparency"].firstMatch
        for _ in 0..<6 where !(toggle.exists && toggle.isHittable) { settings.swipeUp() }
        XCTAssertTrue(toggle.exists, "Settings has no Reduce Transparency")
        setSwitch(toggle, to: on)
        XCTAssertEqual(isSwitchOn(toggle), on, "Reduce Transparency did not turn \(on ? "on" : "off")")
        settings.terminate()
    }

    private func launch() -> XCUIApplication {
        let app = XCUIApplication()
        terminateApp(app)
        app.launchEnvironment = ["OPUS_FRESH_WEB_STATE": "1", "OPUS_NATIVE_CHROME": "1", "OPUS_PAUSE_AMBIENT_MOTION": "1"]
        app.launch()
        _ = app.wait(for: .runningForeground, timeout: 25)
        return app
    }

    private func shoot(_ name: String) {
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = name
        picture.lifetime = .keepAlways
        add(picture)
    }
}
