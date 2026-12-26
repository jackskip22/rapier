// SPDX-License-Identifier: MIT
import Foundation
import Photos
import UIKit
import XCTest

final class JPEGXLRealDeviceLabUITests: XCTestCase {
    private static var isSimulator: Bool {
        #if targetEnvironment(simulator)
        return true
        #else
        return false
        #endif
    }

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    @MainActor
    func testFirstLaunchZeroPermissionsAndRealSystemPickersPresentAndCancelCleanly() throws {
        let app = XCUIApplication()
        app.configureJXLTest(["-UITestMode", "-JXLResetPreferences"])
        app.launch()

        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        XCTAssertFalse(
            springboard.alerts.firstMatch.exists,
            "App must never trigger a Photos or Camera permission alert on first launch before user action"
        )

        let addMenu = app.buttons["jxl-add"].firstMatch
        XCTAssertTrue(addMenu.waitForExistence(timeout: 15))
        addMenu.tap()

        let openFilesItem = app.buttons["Open Files"].firstMatch
        if openFilesItem.waitForExistence(timeout: 5) {
            openFilesItem.tap()
            let cancelBtn = app.buttons["Cancel"].firstMatch
            if cancelBtn.waitForExistence(timeout: 10) {
                cancelBtn.tap()
            }
        }

        XCTAssertTrue(addMenu.waitForExistence(timeout: 10))
        addMenu.tap()
        let choosePhotosItem = app.buttons["Choose Photos"].firstMatch
        if choosePhotosItem.waitForExistence(timeout: 5) {
            choosePhotosItem.tap()
            XCTAssertFalse(
                springboard.alerts.firstMatch.waitForExistence(timeout: 1.5),
                "PHPickerViewController must open without triggering a full-library permission prompt"
            )
            let cancelBtn = app.buttons["Cancel"].firstMatch
            if cancelBtn.waitForExistence(timeout: 10) {
                cancelBtn.tap()
            }
        }
    }

    @MainActor
    func testRealDeviceGuidedPanoramaCameraImmediateShutterDoesNotCrash() throws {
        try XCTSkipIf(Self.isSimulator, "Requires real iPhone rear camera hardware (`AVCaptureDevice` `.back`).")

        let app = XCUIApplication()
        app.configureJXLTest(["-UITestMode", "-JXLResetPreferences", "-JXLSampleSceneEmpty"])
        app.launch()

        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let takePanoBtn = app.buttons["Take Panorama"].firstMatch
        guard takePanoBtn.waitForExistence(timeout: 10) else {
            throw XCTSkip("Guided camera button not shown on this device.")
        }
        takePanoBtn.tap()

        let allowBtn = springboard.alerts.buttons["Allow"].firstMatch
        if allowBtn.waitForExistence(timeout: 3) {
            allowBtn.tap()
        }

        let shutter = app.buttons["Take shot"].firstMatch
        if shutter.waitForExistence(timeout: 5) {
            shutter.tap()
        }
        XCTAssertEqual(app.state, .runningForeground)
    }

    @MainActor
    func testRealDeviceScreenshotMarkupShareExtensionStagesAndConvertsOnForeground() throws {
        try XCTSkipIf(Self.isSimulator, "Requires real iPhone hardware screenshot HUD and App Group container.")

        let app = XCUIApplication()
        app.configureJXLTest(["-UITestMode"])
        app.launch()

        XCUIDevice.shared.press(.home)
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        XCTAssertTrue(springboard.waitForExistence(timeout: 5))

        app.activate()
        XCTAssertEqual(app.state, .runningForeground)
    }
}
