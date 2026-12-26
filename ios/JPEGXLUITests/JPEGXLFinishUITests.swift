import UIKit
import XCTest

final class JPEGXLFinishUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    @MainActor
    private var isPad: Bool {
        UIDevice.current.userInterfaceIdiom == .pad
    }

    @MainActor
    private func makeApp(arguments: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["OS_ACTIVITY_DT_MODE"] = "NO"
        app.configureJXLTest(arguments)
        return app
    }

    @MainActor
    private func findElement(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    @MainActor
    func testHomeAdvancedPositionRemainsAnchoredInLightAndDark() throws {
        XCUIDevice.shared.orientation = .portrait
        for themeArg in ["-JXLColorSchemeLight", "-JXLColorSchemeDark"] {
            let app = makeApp(arguments: ["-UITestMode", "-JXLResetPreferences", themeArg])
            app.launch()
            defer { app.terminate() }

            let exactTile = app.buttons["jxl-home-mode-exact"].firstMatch
            let advancedRow = app.buttons["jxl-home-advanced"].firstMatch
            XCTAssertTrue(exactTile.waitForExistence(timeout: 20))
            XCTAssertTrue(advancedRow.waitForExistence(timeout: 10))
            XCTAssertEqual(advancedRow.value as? String, "Collapsed")

            let windowFrame = app.windows.firstMatch.frame
            let collapsedMinY = advancedRow.frame.minY
            if isPad {
                XCTAssertLessThan(collapsedMinY, windowFrame.height * 0.62)
                XCTAssertGreaterThan(exactTile.frame.minY, 80)
            }

            let choosePhotos = app.buttons["Choose Photos"].firstMatch
            XCTAssertTrue(choosePhotos.exists)
            XCTAssertGreaterThan(choosePhotos.frame.width, choosePhotos.frame.height)
            XCTAssertFalse(choosePhotos.label.contains("-"))

            advancedRow.tap()
            XCTAssertEqual(advancedRow.value as? String, "Expanded")
            let qualityPicker = app.segmentedControls["jxl-home-quality-picker"].firstMatch
            XCTAssertTrue(qualityPicker.waitForExistence(timeout: 5))

            if isPad {
                XCTAssertLessThanOrEqual(abs(advancedRow.frame.minY - collapsedMinY), 2.0)
            }

            advancedRow.tap()
            XCTAssertEqual(advancedRow.value as? String, "Collapsed")
            if isPad {
                XCTAssertLessThanOrEqual(abs(advancedRow.frame.minY - collapsedMinY), 2.0)
            }
        }
    }

    @MainActor
    func testUnifiedActionBarsSheetsAndThumbnailsInLightAndDark() throws {
        let sampleDir = try XCTUnwrap(
            Bundle(for: Self.self).url(forResource: "PanoramaSample", withExtension: nil),
            "PanoramaSample must be present in JPEGXLUITests bundle"
        )
        XCUIDevice.shared.orientation = .portrait
        for themeArg in ["-JXLColorSchemeLight", "-JXLColorSchemeDark"] {
            do {
                let app = makeApp(arguments: ["-UITestMode", "-JXLSampleConvertSheet", "-JXLSampleCount", "2", themeArg])
                app.launch()
                defer { app.terminate() }

                let convertSheet = findElement(app, "jxl-convert-sheet")
                let convertBtn = app.buttons["jxl-convert"].firstMatch
                XCTAssertTrue(convertSheet.waitForExistence(timeout: 25))
                XCTAssertTrue(convertBtn.waitForExistence(timeout: 10))
                XCTAssertTrue(convertBtn.isHittable)

                let aboutBtn = app.buttons["jxl-convert-about"].firstMatch
                XCTAssertTrue(aboutBtn.waitForExistence(timeout: 5))
                aboutBtn.tap()
                let aboutSheet = findElement(app, "jxl-convert-about-sheet")
                XCTAssertTrue(aboutSheet.waitForExistence(timeout: 10))

                let licensesBtn = app.buttons["jxl-about-licenses"].firstMatch
                if !licensesBtn.isHittable {
                    app.swipeUp()
                }
                XCTAssertTrue(licensesBtn.waitForExistence(timeout: 5), "licensesBtn is missing")
                do {
                    licensesBtn.tap()
                    XCTAssertTrue(findElement(app, "jxl-licenses-sheet").waitForExistence(timeout: 10))
                    let licensesDone = app.buttons["jxl-licenses-done"].firstMatch
                    if licensesDone.waitForExistence(timeout: 5) {
                        licensesDone.tap()
                    }
                }
                let aboutDone = app.buttons["jxl-convert-about-done"].firstMatch
                if aboutDone.waitForExistence(timeout: 5) {
                    aboutDone.tap()
                }
            }

            do {
                let app = makeApp(arguments: ["-UITestMode", "-JXLSampleLibrary", "-JXLSampleCount", "2", themeArg])
                app.launch()
                defer { app.terminate() }

                let firstPhoto = app.buttons["jxl-photo"].firstMatch
                XCTAssertTrue(firstPhoto.waitForExistence(timeout: 30))
                XCTAssertGreaterThan(firstPhoto.frame.width, 60)
                XCTAssertGreaterThan(firstPhoto.frame.height, 60)

                let feedbackBtn = app.buttons["jxl-feedback"].firstMatch
                XCTAssertTrue(feedbackBtn.waitForExistence(timeout: 8), "feedbackBtn is missing")
                do {
                    feedbackBtn.tap()
                    let reportBtn = app.buttons["jxl-feedback-report"].firstMatch
                    let messageField = app.textFields["jxl-feedback-message"].firstMatch.exists
                        ? app.textFields["jxl-feedback-message"].firstMatch
                        : findElement(app, "jxl-feedback-message")
                    XCTAssertTrue(reportBtn.waitForExistence(timeout: 10))
                    XCTAssertTrue(messageField.waitForExistence(timeout: 10))
                    let keyboardRaiseY = reportBtn.frame.maxY
                    let kbDone = app.buttons["jxl-feedback-keyboard-done"].firstMatch
                    if kbDone.waitForExistence(timeout: 3), kbDone.isHittable {
                        kbDone.tap()
                        usleep(350_000)
                        XCTAssertGreaterThanOrEqual(reportBtn.frame.maxY, keyboardRaiseY)
                    }
                    let closeFeedback = app.buttons["jxl-feedback-close"].firstMatch
                    if closeFeedback.waitForExistence(timeout: 5) {
                        closeFeedback.tap()
                    }
                }
            }

            do {
                let app = makeApp(arguments: ["-UITestMode", "-JXLSampleMaker", themeArg])
                app.launch()
                defer { app.terminate() }

                let makeBtn = app.buttons["jxl-maker-make"].firstMatch
                XCTAssertTrue(makeBtn.waitForExistence(timeout: 30))
                XCTAssertTrue(makeBtn.isHittable)
                let win = app.windows.firstMatch.frame
                if !isPad {
                    XCTAssertEqual(makeBtn.frame.minX, 20, accuracy: 2.0)
                    XCTAssertEqual(win.maxX - makeBtn.frame.maxX, 20, accuracy: 2.0)
                }
            }

            do {
                let app = makeApp(arguments: ["-UITestMode", "-JXLSampleSceneDir", sampleDir.path, themeArg])
                app.launch()
                defer { app.terminate() }

                let saveScene = app.buttons["jxl-scene-save"].firstMatch
                XCTAssertTrue(saveScene.waitForExistence(timeout: 45))
                XCTAssertTrue(saveScene.isHittable)
                let win = app.windows.firstMatch.frame
                if !isPad {
                    XCTAssertEqual(saveScene.frame.minX, 20, accuracy: 2.0)
                    XCTAssertEqual(win.maxX - saveScene.frame.maxX, 20, accuracy: 2.0)
                }

                let openPlanet = app.buttons["jxl-scene-little-planet"].firstMatch
                XCTAssertTrue(openPlanet.waitForExistence(timeout: 10), "openPlanet is missing")
                do {
                    if !openPlanet.isHittable {
                        app.swipeUp()
                    }
                    openPlanet.tap()
                    let savePlanet = app.buttons["jxl-scene-planet-save"].firstMatch
                    XCTAssertTrue(savePlanet.waitForExistence(timeout: 15))
                    savePlanet.tap()

                    let photosBtn = app.buttons["jxl-scene-planet-photos"].firstMatch
                    XCTAssertTrue(photosBtn.waitForExistence(timeout: 35), "photosBtn is missing")
                    do {
                        XCTAssertEqual(photosBtn.label, "Photos")
                        XCTAssertFalse(photosBtn.label.contains("-"))
                        XCTAssertGreaterThan(photosBtn.frame.width, photosBtn.frame.height)
                        XCTAssertLessThanOrEqual(photosBtn.frame.height, 50)
                    }
                }
            }

            do {
                let app = makeApp(arguments: ["-UITestMode", "-JXLSampleGlitch", themeArg])
                app.launch()
                defer { app.terminate() }

                let openCapture = app.buttons["jxl-glitch-open-capture"].firstMatch
                XCTAssertTrue(openCapture.waitForExistence(timeout: 30))
                XCTAssertTrue(openCapture.isHittable)
                let win = app.windows.firstMatch.frame
                if !isPad {
                    let picBtn = app.buttons["jxl-glitch-picture-btn"].firstMatch
                    if picBtn.exists && abs(picBtn.frame.midY - openCapture.frame.midY) < 10 {
                        XCTAssertEqual(picBtn.frame.minX, 20, accuracy: 2.0)
                        XCTAssertEqual(win.maxX - openCapture.frame.maxX, 20, accuracy: 2.0)
                    }
                }
            }
        }
    }
}
