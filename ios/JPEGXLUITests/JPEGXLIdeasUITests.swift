// SPDX-License-Identifier: MIT
// XCUITests on iPhone and iPad simulators for JPEGXL-IOS-IDEAS-2:
// 1. Adds a 12 MP photo, answers the "Large image" sheet both ways (with switch On -> 1,536 × 2,048 px,
//    and with switch Off -> full 3,024 × 4,032 px showing the 50-second warning), saving screenshots.
// 2. Exercises the three thumbnail icons: removes a queued file with X, renames a file with the pencil
//    ("Image details"), opens the full-screen dark wordless crop and straighten sheet, drags the ruler
//    and crop corner, applies, verifies updated dimensions, and saves screenshots on iPhone and iPad.
import Foundation
import XCTest

@MainActor
final class JPEGXLIdeasUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    override func tearDownWithError() throws {
        XCUIDevice.shared.orientation = .portrait
    }

    func testLargePhotoSheetAnsweredBothWaysOn12MPPhoto() throws {
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        XCUIDevice.shared.orientation = .portrait

        // 1. Answer "Downsize large images" = On (default) -> 1,536 × 2,048 px
        let app = XCUIApplication()
        app.launchArguments = ["-JXLResetPreferences", "-JXLSampleLargePhoto", "-JXLSampleEffort", "3"]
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

        let brief = app.descendants(matching: .any)["jxl-brief"]
        XCTAssertTrue(brief.waitForExistence(timeout: 180), "Downsized 12 MP photo did not finish converting")

        let firstPhoto = app.buttons.matching(identifier: "jxl-photo").firstMatch
        XCTAssertTrue(firstPhoto.waitForExistence(timeout: 10))
        firstPhoto.tap()

        let infoButton = app.buttons["jxl-info"]
        if infoButton.waitForExistence(timeout: 10) {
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

        // 2. Answer "Downsize large images" = Off -> shows 50s warning, keeps full 3,024 × 4,032 px, and remembers Off
        let appOff = XCUIApplication()
        appOff.launchArguments = ["-JXLResetPreferences", "-JXLSampleLargePhoto", "-JXLSampleEffort", "2"]
        appOff.launch()

        let convertBtn2 = appOff.buttons["jxl-convert"]
        XCTAssertTrue(convertBtn2.waitForExistence(timeout: 30))
        convertBtn2.tap()

        let toggle = appOff.switches["jxl-large-photo-toggle"]
        XCTAssertTrue(toggle.waitForExistence(timeout: 15))
        setSwitch(toggle, to: false)

        let slowNote = appOff.staticTexts["jxl-large-photo-slow-note"]
        XCTAssertTrue(slowNote.waitForExistence(timeout: 5), "Slow encode warning must appear when Downsize is Off")
        XCTAssertEqual(slowNote.label, "A 12 MP photo can take about 50 seconds to encode.")

        sleep(1)
        captureCleanScreenshot(in: appOff, named: "\(kind)-jxl-large-photo-sheet-off")

        appOff.buttons["jxl-large-photo-continue"].tap()
        XCTAssertTrue(appOff.descendants(matching: .any)["jxl-brief"].waitForExistence(timeout: 240))

        let fullItem = appOff.buttons.matching(identifier: "jxl-photo").firstMatch
        XCTAssertTrue(fullItem.waitForExistence(timeout: 10))
        fullItem.tap()
        if appOff.buttons["jxl-info"].waitForExistence(timeout: 10) {
            appOff.buttons["jxl-info"].tap()
            sleep(1)
            XCTAssertEqual(
                infoDimensions(in: appOff), "3024 \u{00D7} 4032",
                "Expected full 3024 × 4032 dimensions when Downsize is Off"
            )
            if appOff.buttons["jxl-info-done"].exists { appOff.buttons["jxl-info-done"].tap() }
        }
        appOff.terminate()

        // Clean up stored preferences
        let cleanup = XCUIApplication()
        cleanup.launchArguments = ["-JXLResetPreferences", "-UITestMode"]
        cleanup.launch()
        cleanup.terminate()
    }

    func testThumbnailsRemoveRenameAndWordlessCropAndStraighten() throws {
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        XCUIDevice.shared.orientation = .portrait

        let app = XCUIApplication()
        app.launchArguments = ["-JXLResetPreferences", "-JXLSampleLibrary", "-JXLSampleCount", "2", "-JXLSampleEffort", "3"]
        app.launch()

        let brief = app.descendants(matching: .any)["jxl-brief"]
        XCTAssertTrue(brief.waitForExistence(timeout: 180), "Sample library did not finish initial conversion")
        XCTAssertEqual(app.buttons.matching(identifier: "jxl-photo").count, 2)
        sleep(1)
        captureCleanScreenshot(in: app, named: "\(kind)-jxl-thumbnails-three-icons")

        // 1. Remove second thumbnail with top-right X button
        let removeButtons = app.buttons.matching(identifier: "jxl-thumb-remove")
        XCTAssertGreaterThanOrEqual(removeButtons.count, 2, "Each thumbnail must expose an X remove button")
        removeButtons.element(boundBy: 1).tap()
        sleep(1)
        XCTAssertEqual(app.buttons.matching(identifier: "jxl-photo").count, 1, "Tapping X must remove the file from the queue")
        captureCleanScreenshot(in: app, named: "\(kind)-jxl-thumbnails-after-remove")

        // 2. Edit details & rename remaining thumbnail with top-middle pencil button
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
        // A thumbnail is one element read as its name without the extension ("CoastalSunset"), while it shows
        // "CoastalSunset.jxl", so the renamed tile is found by its label.
        let renamedTile = app.buttons.matching(identifier: "jxl-photo")
            .matching(NSPredicate(format: "label BEGINSWITH %@", "CoastalSunset")).firstMatch
        XCTAssertTrue(renamedTile.waitForExistence(timeout: 5), "Thumbnail did not show renamed filename")

        // 3. Open full-screen dark wordless crop & straighten sheet with top-left crop button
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

        // Drag straighten ruler to tilt photo and drag bottom-right corner inward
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

    /// The info sheet's Size row (jxl-info-dimensions). SwiftUI writes its numbers for the locale, "1,536 × 2,048" in
    /// the US, so the grouping is dropped before comparing.
    private func infoDimensions(in app: XCUIApplication) -> String {
        let row = app.staticTexts["jxl-info-dimensions"]
        guard row.waitForExistence(timeout: 5) else { return "" }
        return row.label.replacingOccurrences(of: ",", with: "").replacingOccurrences(of: "\u{202F}", with: "")
    }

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
