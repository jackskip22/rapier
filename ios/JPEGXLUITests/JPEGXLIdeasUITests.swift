// SPDX-License-Identifier: MIT
import Foundation
import XCTest

final class JPEGXLIdeasUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    override func tearDownWithError() throws {
        MainActor.assumeIsolated {
            XCUIDevice.shared.orientation = .portrait
        }
    }

    @MainActor
    func testLargePhotoSheetAnsweredBothWaysOn12MPPhoto() throws {
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        XCUIDevice.shared.orientation = .portrait

        let app = XCUIApplication()
        app.configureJXLTest(["-JXLResetPreferences", "-JXLSampleLargePhoto", "-JXLSampleEffort", "3"])
        app.launch()

        let convertButton = app.buttons["jxl-convert"]
        XCTAssertTrue(convertButton.waitForExistence(timeout: 30), "Convert sheet did not appear for 12 MP photo")
        XCTAssertTrue(app.staticTexts["Convert 1 photo"].waitForExistence(timeout: 5))
        convertButton.tap()

        let largeSheet = app.descendants(matching: .any)["jxl-large-photo-sheet"]
        let continueButton = app.buttons["jxl-large-photo-continue"]
        XCTAssertTrue(
            largeSheet.waitForExistence(timeout: 15) || continueButton.waitForExistence(timeout: 5),
            "Large image sheet did not appear for 12 MP photo"
        )
        XCTAssertTrue(app.staticTexts["Large image"].exists)
        XCTAssertTrue(app.staticTexts["Image size: 3,024 \u{00D7} 4,032 px"].exists)
        XCTAssertTrue(app.staticTexts["Recommended size: 1,536 \u{00D7} 2,048 px"].exists)
        XCTAssertFalse(app.staticTexts["jxl-large-photo-slow-note"].exists)

        sleep(1)
        captureCleanScreenshot(in: app, named: "\(kind)-jxl-large-photo-sheet-on")

        continueButton.tap()

        let brief = jxlConversionEnd(app)
        XCTAssertTrue(brief.waitForExistence(timeout: 180), "Downsized 12 MP photo did not finish converting")

        let firstPhoto = app.buttons.matching(identifier: "jxl-photo").firstMatch
        XCTAssertTrue(firstPhoto.waitForExistence(timeout: 10))
        firstPhoto.tap()

        let infoButton = app.buttons["jxl-info"]
        XCTAssertTrue(infoButton.waitForExistence(timeout: 10), "infoButton is missing")
        do {
            infoButton.tap()
            sleep(1)
            XCTAssertEqual(
                infoDimensions(in: app), "1536 \u{00D7} 2048",
                "Expected 12 MP photo downsized to 1536 × 2048"
            )
            captureCleanScreenshot(in: app, named: "\(kind)-jxl-large-photo-downsized-info")
            if app.buttons["jxl-info-done"].exists { app.buttons["jxl-info-done"].tap() }
        }
        app.terminate()

        let appOff = XCUIApplication()
        appOff.configureJXLTest(["-JXLResetPreferences", "-JXLSampleLargePhoto", "-JXLSampleEffort", "2"])
        appOff.launch()

        let convertBtn2 = appOff.buttons["jxl-convert"]
        XCTAssertTrue(convertBtn2.waitForExistence(timeout: 30))
        convertBtn2.tap()

        let toggle = appOff.switches["jxl-large-photo-toggle"]
        XCTAssertTrue(toggle.waitForExistence(timeout: 15))
        setSwitch(toggle, to: false)

        XCTAssertFalse(appOff.staticTexts["jxl-large-photo-slow-note"].exists, "No control-explaining slow note under Downsize toggle")

        sleep(1)
        captureCleanScreenshot(in: appOff, named: "\(kind)-jxl-large-photo-sheet-off")

        appOff.buttons["jxl-large-photo-continue"].tap()
        XCTAssertTrue(jxlConversionEnd(appOff).waitForExistence(timeout: 240))

        let fullItem = appOff.buttons.matching(identifier: "jxl-photo").firstMatch
        XCTAssertTrue(fullItem.waitForExistence(timeout: 10))
        fullItem.tap()
        XCTAssertTrue(appOff.buttons["jxl-info"].waitForExistence(timeout: 10), "jxl-info is missing")
        do {
            appOff.buttons["jxl-info"].tap()
            sleep(1)
            XCTAssertEqual(
                infoDimensions(in: appOff), "3024 \u{00D7} 4032",
                "Expected full 3024 × 4032 dimensions when Downsize is Off"
            )
            if appOff.buttons["jxl-info-done"].exists { appOff.buttons["jxl-info-done"].tap() }
        }
        appOff.terminate()

        let cleanup = XCUIApplication()
        cleanup.configureJXLTest(["-JXLResetPreferences", "-UITestMode"])
        cleanup.launch()
        cleanup.terminate()
    }

    @MainActor
    func testThumbnailsRemoveRenameAndWordlessCropAndStraighten() throws {
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        XCUIDevice.shared.orientation = .portrait

        let app = XCUIApplication()
        app.configureJXLTest(["-JXLResetPreferences", "-JXLSampleLibrary", "-JXLSampleCount", "2", "-JXLSampleEffort", "3"])
        app.launch()

        let brief = jxlConversionEnd(app)
        XCTAssertTrue(brief.waitForExistence(timeout: 180), "Sample library did not finish initial conversion")
        XCTAssertEqual(app.buttons.matching(identifier: "jxl-photo").count, 2)
        sleep(1)
        captureCleanScreenshot(in: app, named: "\(kind)-jxl-thumbnails-three-icons")

        let removeButtons = app.buttons.matching(identifier: "jxl-thumb-remove")
        XCTAssertGreaterThanOrEqual(removeButtons.count, 2, "Each thumbnail must expose an X remove button")
        removeButtons.element(boundBy: 1).tap()
        sleep(1)
        XCTAssertEqual(app.buttons.matching(identifier: "jxl-photo").count, 1, "Tapping X must remove the file from the queue")
        captureCleanScreenshot(in: app, named: "\(kind)-jxl-thumbnails-after-remove")

        let editButton = app.buttons.matching(identifier: "jxl-thumb-edit").firstMatch
        XCTAssertTrue(editButton.waitForExistence(timeout: 5), "Pencil details button missing on thumbnail")
        editButton.tap()

        let nameField = app.textFields["jxl-details-filename"]
        XCTAssertTrue(nameField.waitForExistence(timeout: 10), "Image details sheet did not open")
        sleep(1)
        captureCleanScreenshot(in: app, named: "\(kind)-jxl-image-details-sheet")

        nameField.tap()
        if let currentVal = nameField.value as? String, !currentVal.isEmpty {
            let deletes = String(repeating: XCUIKeyboardKey.delete.rawValue, count: currentVal.count + 4)
            nameField.typeText(deletes)
        }
        nameField.typeText("CoastalSunset.jxl")
        app.buttons["jxl-details-save"].tap()
        sleep(1)
        let renamedTile = app.buttons.matching(identifier: "jxl-photo")
            .matching(NSPredicate(format: "label BEGINSWITH %@", "CoastalSunset")).firstMatch
        XCTAssertTrue(renamedTile.waitForExistence(timeout: 5), "Thumbnail did not show renamed filename")

        let cropButton = app.buttons.matching(identifier: "jxl-thumb-crop").firstMatch
        XCTAssertTrue(cropButton.waitForExistence(timeout: 5), "Crop button missing on thumbnail")
        cropButton.tap()

        let ruler = app.descendants(matching: .any)["jxl-crop-ruler"]
        let applyButton = app.buttons["jxl-crop-apply"]
        let cancelButton = app.buttons["jxl-crop-cancel"]
        XCTAssertTrue(ruler.waitForExistence(timeout: 10), "Crop sheet straighten ruler did not appear")
        XCTAssertTrue(cancelButton.exists)
        XCTAssertTrue(applyButton.exists)
        XCTAssertFalse(applyButton.isEnabled, "Apply checkmark must stay dim/disabled until something changed")

        sleep(1)
        captureCleanScreenshot(in: app, named: "\(kind)-jxl-crop-sheet-initial")

        let rulerStart = ruler.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let rulerEnd = ruler.coordinate(withNormalizedOffset: CGVector(dx: 0.36, dy: 0.5))
        rulerStart.press(forDuration: 0.1, thenDragTo: rulerEnd)

        let seCorner = app.descendants(matching: .any)["jxl-crop-corner-se"]
        if seCorner.exists {
            let cStart = seCorner.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            let cEnd = cStart.withOffset(CGVector(dx: -42, dy: -32))
            cStart.press(forDuration: 0.1, thenDragTo: cEnd)
        }

        XCTAssertTrue(applyButton.isEnabled, "Apply checkmark must enable once crop or angle changed")
        sleep(1)
        captureCleanScreenshot(in: app, named: "\(kind)-jxl-crop-sheet-adjusted")

        applyButton.tap()
        XCTAssertTrue(brief.waitForExistence(timeout: 180), "Cropped photo did not finish re-encoding")
        sleep(1)
        captureCleanScreenshot(in: app, named: "\(kind)-jxl-thumbnails-after-crop")
    }

    @MainActor
    private func setSwitch(_ toggle: XCUIElement, to desiredOn: Bool) {
        let target = desiredOn ? "1" : "0"
        if (toggle.value as? String) == target { return }
        let inner = toggle.switches.firstMatch
        if inner.exists && inner.isHittable {
            inner.tap()
        } else {
            toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.5)).tap()
        }
        if (toggle.value as? String) != target {
            toggle.tap()
        }
        XCTAssertEqual(toggle.value as? String, target)
    }

    @MainActor
    private func infoDimensions(in app: XCUIApplication) -> String {
        let row = app.staticTexts["jxl-info-dimensions"]
        guard row.waitForExistence(timeout: 5) else { return "" }
        return row.label.replacingOccurrences(of: ",", with: "").replacingOccurrences(of: "\u{202F}", with: "")
    }

    @MainActor
    private func captureCleanScreenshot(in app: XCUIApplication, named name: String) {
        if app.keyboards.firstMatch.exists {
            jxlDismissAppleKeyboardTipIfPresent()
        }
        let shot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
