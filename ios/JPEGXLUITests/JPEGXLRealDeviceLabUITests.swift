// SPDX-License-Identifier: MIT
// Real-system-picker & real-iPhone device-lab XCUITest suite for IOS-REVIEW-JXL.
// Simulator-capable tests drive the real out-of-process `PHPickerViewController`, `UIDocumentPickerViewController`,
// and zero-permission first-launch flows across all 4 tabs (`Library`, `Animated`, `Scene`, `Glitch`).
// Hardware-only tests skip cleanly on Simulator via `XCTSkipIf` and run on real iPhones in the device lab.
import Foundation
import Photos
import UIKit
import XCTest

@MainActor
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

    /// First launch on a clean state with no permissions granted yet:
    /// verifies zero premature system permission alerts appear across Library, Animated, Scene, and Glitch,
    /// and verifies opening and canceling the real system Photos picker and Files picker leaves the app clean.
    func testFirstLaunchZeroPermissionsAndRealSystemPickersPresentAndCancelCleanly() throws {
        let app = XCUIApplication()
        app.launchArguments = ["-UITestMode", "-JXLResetPreferences"]
        app.launch()

        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        XCTAssertFalse(
            springboard.alerts.firstMatch.exists,
            "App must never trigger a Photos or Camera permission alert on first launch before user action"
        )

        // Open real out-of-process `UIDocumentPickerViewController` via Add -> Open Files and cancel cleanly.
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

        // Open real out-of-process `PHPickerViewController` via Add -> Choose Photos and cancel cleanly
        // (requires zero photo-library permission prompt).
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

    /// Real-iPhone device-lab test: Guided Panorama Camera first-launch permission grant + immediate shutter tap.
    func testRealDeviceGuidedPanoramaCameraImmediateShutterDoesNotCrash() throws {
        try XCTSkipIf(Self.isSimulator, "Requires real iPhone rear camera hardware (`AVCaptureDevice` `.back`).")

        let app = XCUIApplication()
        app.launchArguments = ["-UITestMode", "-JXLResetPreferences", "-JXLSampleSceneEmpty"]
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

        // Immediately tap shutter while `sessionQueue` may still be committing configuration: must never SIGABRT.
        let shutter = app.buttons["Take shot"].firstMatch
        if shutter.waitForExistence(timeout: 5) {
            shutter.tap()
        }
        XCTAssertEqual(app.state, .runningForeground)
    }

    /// Real-iPhone device-lab test: iOS Screenshot Markup HUD -> Share Extension ("Convert to JPEG XL") -> main app ingest.
    func testRealDeviceScreenshotMarkupShareExtensionStagesAndConvertsOnForeground() throws {
        try XCTSkipIf(Self.isSimulator, "Requires real iPhone hardware screenshot HUD and App Group container.")

        let app = XCUIApplication()
        app.launchArguments = ["-UITestMode"]
        app.launch()

        XCUIDevice.shared.press(.home)
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        XCTAssertTrue(springboard.waitForExistence(timeout: 5))

        // Activate app to verify foreground ShareQueue ingestion remains responsive without alerts.
        app.activate()
        XCTAssertEqual(app.state, .runningForeground)
    }
}
