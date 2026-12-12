// SPDX-License-Identifier: MIT
// End-to-end XCUITest suite run on iPad and iPhone simulators in GitHub Actions:
// launches the placeholder UI offline, runs the engine self-check (PNG encode + lossless JPEG
// recompression + exact JPEG restoration), and captures simulator screenshots.
import Foundation
import XCTest

@MainActor
final class JPEGXLUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    override func tearDownWithError() throws {
        XCUIDevice.shared.orientation = .portrait
    }

    func testPlaceholderLaunchAndEngineSelfCheck() throws {
        let deviceKind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"

        let app = XCUIApplication()
        app.launchArguments = ["-UITestMode", "-UITestAutoSelfCheck"]
        app.launch()

        let statusElement = app.staticTexts["jxl-uitest-status"]
        XCTAssertTrue(statusElement.waitForExistence(timeout: 25), "Placeholder UI did not mount")

        saveScreenshot(named: "\(deviceKind)-jxl-01-placeholder-open")

        // The self-check starts by itself (-UITestAutoSelfCheck): a tap on the harness lands under the glass bars.
        let checkStatus = try waitForStatus(in: statusElement, timeout: 90) { dict in
            dict["selfCheckPassed"] != nil
        }

        XCTAssertEqual(checkStatus["selfCheckPassed"] as? Bool, true, "Engine self-check failed: \(checkStatus)")
        XCTAssertEqual(checkStatus["wasmSIMD"] as? Bool, true)
        XCTAssertEqual(checkStatus["isSecureContext"] as? Bool, true)
        saveScreenshot(named: "\(deviceKind)-jxl-02-after-selfcheck")
    }

    /// The start screen of an empty library in light and dark, as a person sees it (no test harness on screen).
    func testEmptyLibraryStartScreenInLightAndDark() throws {
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        XCUIDevice.shared.orientation = .portrait

        for scheme in ["light", "dark"] {
            let app = XCUIApplication()
            app.launchArguments = ["-JXLResetPreferences", scheme == "dark" ? "-JXLColorSchemeDark" : "-JXLColorSchemeLight"]
            app.launch()

            // The start screen is the icon and the two buttons (his words 10 Dec 12:11 and 12:12 AWST removed the title and
            // the caption). VoiceOver still names the screen by its title and each button by its action.
            let choosePhotos = app.buttons["Choose Photos"].firstMatch
            let openFiles = app.buttons["Open Files"].firstMatch
            XCTAssertTrue(choosePhotos.waitForExistence(timeout: 20), "The empty library did not show its start screen")
            XCTAssertTrue(openFiles.waitForExistence(timeout: 5), "Open Files missing on the start screen")
            XCTAssertTrue(app.navigationBars["JPEG XL"].firstMatch.exists, "The start screen lost its title for VoiceOver")
            XCTAssertFalse(app.staticTexts["Smaller photos"].exists, "The removed title is back")
            XCTAssertFalse(choosePhotos.label.isEmpty || openFiles.label.isEmpty)
            // Each button is wider than tall, so its label can be read.
            XCTAssertGreaterThan(choosePhotos.frame.width, choosePhotos.frame.height, "Choose Photos is squeezed: \(choosePhotos.frame)")
            XCTAssertGreaterThan(openFiles.frame.width, openFiles.frame.height, "Open Files is squeezed: \(openFiles.frame)")
            saveScreenshot(named: "\(kind)-jxl-start-empty-\(scheme)")
            app.terminate()
        }
    }

    /// The screens as a person sees them, with six sample photos converted for real (Debug builds carry the samples).
    func testScreensWithSampleLibrary() throws {
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        XCUIDevice.shared.orientation = .portrait

        let app = XCUIApplication()
        app.launchArguments = ["-JXLSampleLibrary", "-JXLSampleCount", "6"]
        app.launch()

        let firstPhoto = app.buttons.matching(identifier: "jxl-photo").firstMatch
        XCTAssertTrue(firstPhoto.waitForExistence(timeout: 30), "The library did not show the sample photos")
        saveScreenshot(named: "\(kind)-jxl-10-library-converting")

        let brief = app.descendants(matching: .any)["jxl-brief"]
        if !brief.waitForExistence(timeout: 600) {
            XCTFail("The sample photos did not finish converting")
        }
        saveScreenshot(named: "\(kind)-jxl-11-library")

        firstPhoto.tap()
        let fullPhoto = app.images["jxl-photo-full"]
        XCTAssertTrue(fullPhoto.waitForExistence(timeout: 15), "The photo did not open")
        sleep(1)
        saveScreenshot(named: "\(kind)-jxl-12-photo")

        let loupe = app.buttons["jxl-loupe"]
        if loupe.waitForExistence(timeout: 5) {
            loupe.tap()
            let start = fullPhoto.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            let end = fullPhoto.coordinate(withNormalizedOffset: CGVector(dx: 0.62, dy: 0.42))
            start.press(forDuration: 0.2, thenDragTo: end)
            sleep(1)
            saveScreenshot(named: "\(kind)-jxl-13-loupe")
            loupe.tap()
        }

        let info = app.buttons["jxl-info"]
        if info.waitForExistence(timeout: 5) {
            info.tap()
            sleep(1)
            saveScreenshot(named: "\(kind)-jxl-14-info")
            let done = app.buttons["jxl-info-done"]
            if done.waitForExistence(timeout: 5) { done.tap() }
        }

        if kind == "ipad" {
            // Wide, the library and the photo share the screen: choosing another photo changes the pane, no Back.
            let secondPhoto = app.buttons.matching(identifier: "jxl-photo").element(boundBy: 1)
            if secondPhoto.waitForExistence(timeout: 5) {
                secondPhoto.tap()
                sleep(2)
                saveScreenshot(named: "ipad-jxl-12b-second-photo")
            }
        } else {
            app.navigationBars.buttons.element(boundBy: 0).tap()
        }
        sleep(1)
        let archiveTab = app.buttons["Archive"].firstMatch
        if archiveTab.waitForExistence(timeout: 5) {
            archiveTab.tap()
            sleep(2)
            saveScreenshot(named: "\(kind)-jxl-16-archive")
        }

        if kind == "ipad" {
            // Prove the tab bar stays reachable on iPad when the library holds photos.
            let animatedTab = app.buttons["Animated"].firstMatch
            XCTAssertTrue(animatedTab.waitForExistence(timeout: 5), "Animated tab must stay reachable on iPad when the library holds photos")
            animatedTab.tap()
            XCTAssertTrue(app.buttons["jxl-maker-choose-photos"].waitForExistence(timeout: 10), "Animated tab did not open")
            let libraryTab = app.buttons["Library"].firstMatch
            XCTAssertTrue(libraryTab.waitForExistence(timeout: 5), "Library tab missing after switching to Animated")
            libraryTab.tap()
            sleep(1)
            XCUIDevice.shared.orientation = .landscapeLeft
            sleep(2)
            saveScreenshot(named: "ipad-jxl-17-library-landscape")
            XCUIDevice.shared.orientation = .portrait
        }

        app.terminate()
        let sheetApp = XCUIApplication()
        sheetApp.launchArguments = ["-JXLSampleConvertSheet"]
        sheetApp.launch()
        // The sheet's own identifier can stand in for its button's, so either the sheet or its Convert button counts.
        let sheet = sheetApp.descendants(matching: .any)["jxl-convert-sheet"]
        let button = sheetApp.buttons["Convert"]
        let appeared = sheet.waitForExistence(timeout: 30) || button.waitForExistence(timeout: 5)
        if appeared {
            sleep(1)
            saveScreenshot(named: "\(kind)-jxl-15-convert")
            // The sheet counts what it will convert: the 24 samples, never 0 (tree c read "Convert 0 photos" on iPhone).
            XCTAssertTrue(sheetApp.staticTexts["Convert 24 photos"].waitForExistence(timeout: 5), "The Convert sheet lost its count")
        } else {
            saveScreenshot(named: "\(kind)-jxl-15-convert-missing")
            XCTFail("The Convert sheet did not open")
        }
    }

    func testVoiceOverControlsExposeLabelsWithoutChangingConvertSheetQueries() throws {
        let app = XCUIApplication()
        app.launchArguments = ["-JXLSampleConvertSheet"]
        app.launch()

        let convertButton = app.buttons["jxl-convert"]
        XCTAssertTrue(convertButton.waitForExistence(timeout: 30), "Convert button missing")
        XCTAssertFalse(convertButton.label.isEmpty)

        for id in ["jxl-convert-about", "jxl-mode-exact", "jxl-mode-smaller", "jxl-advanced"] {
            let control = app.buttons[id]
            XCTAssertTrue(control.exists, "Expected accessible control \(id)")
            XCTAssertFalse(control.label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, "Control \(id) must have a VoiceOver label")
        }

        app.buttons["jxl-advanced"].tap()
        for sliderID in ["jxl-quality-slider", "jxl-effort-slider"] {
            let slider = app.sliders[sliderID]
            XCTAssertTrue(slider.waitForExistence(timeout: 5), "Expected accessible slider \(sliderID)")
            XCTAssertFalse(slider.label.isEmpty)
        }
    }

    private func waitForStatus(
        in element: XCUIElement,
        timeout: TimeInterval,
        predicate: ([String: Any]) -> Bool
    ) throws -> [String: Any] {
        let deadline = Date().addingTimeInterval(timeout)
        var lastDict: [String: Any] = [:]
        while Date() < deadline {
            let candidates = [element.value as? String, element.label]
            for raw in candidates.compactMap({ $0 }) {
                if let data = raw.data(using: .utf8),
                   let dict = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                    lastDict = dict
                    if predicate(dict) {
                        return dict
                    }
                }
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        XCTFail("Timed out waiting for JPEGXL UI test state; last state: \(lastDict)")
        return lastDict
    }

    private func saveScreenshot(named name: String) {
        jxlDismissAppleKeyboardTipIfPresent()
        let shot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
