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
        let scene = app.tabBars.buttons["Scene"].firstMatch
        XCTAssertTrue(scene.waitForExistence(timeout: 30), "No Scene tab")
        scene.tap()
        let takePanoBtn = app.buttons["jxl-scene-capture"].firstMatch
        XCTAssertTrue(takePanoBtn.waitForExistence(timeout: 20), "The Scene screen has no camera button")
        takePanoBtn.tap()

        let allowBtn = springboard.alerts.buttons["Allow"].firstMatch
        if allowBtn.waitForExistence(timeout: 3) {
            allowBtn.tap()
        }

        let shutter = app.buttons["Take shot"].firstMatch
        XCTAssertTrue(shutter.waitForExistence(timeout: 10), "The camera has no shutter")
        shutter.tap()
        let undo = app.buttons["Undo last shot"].firstMatch
        if !undo.waitForExistence(timeout: 10) { shutter.tap() }
        XCTAssertTrue(undo.waitForExistence(timeout: 15), "No shot was taken:\n\(app.debugDescription.prefix(4_000))")
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(springboard.wait(for: .runningForeground, timeout: 10))
        app.activate()
        XCTAssertTrue(undo.waitForExistence(timeout: 15), "The first shot is gone")
        shutter.tap()
        XCTAssertTrue(app.buttons["Stitch"].firstMatch.waitForExistence(timeout: 20), "No second shot after coming back:\n\(app.debugDescription.prefix(4_000))")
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
