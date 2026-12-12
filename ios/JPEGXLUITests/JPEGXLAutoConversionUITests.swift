// SPDX-License-Identifier: MIT
// XCUITests on iPhone and iPad simulators for automatic Photos library conversion (`IOS-JPEGXL-AUTO`):
//   1. Verifies the three switches default OFF on a fresh install, nested camera-photo visibility and state
//      restoration, and persistence across launches in both Settings and the Convert sheet.
//   2. Inserts external saved images from the separate XCUITest runner bundle (`app.jpegxl.uitests` != `app.jpegxl`)
//      so PhotoKit treats them as non-app-owned assets and presents iOS's native `PHAssetChangeRequest.deleteAssets`
//      confirmation immediately on app open with no custom dialog beforehand, honors decline when no new originals
//      arrive, and asks again when a new verified original arrives.
import CoreGraphics
import Foundation
import ImageIO
import Photos
import UIKit
import UniformTypeIdentifiers
import XCTest

@MainActor
final class JPEGXLAutoConversionUITests: XCTestCase {
    private struct SpringBoardPromptTarget {
        let container: XCUIElement
        let isRootSpringBoard: Bool
    }

    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    private var completedCleanly = false

    override func setUpWithError() throws {
        continueAfterFailure = false
        completedCleanly = false
    }

    override func tearDownWithError() throws {
        XCUIDevice.shared.orientation = .portrait
        dismissAnyLingeringSpringBoardPrompts()
        if !completedCleanly {
            let running = XCUIApplication()
            if running.state != .notRunning {
                running.terminate()
            }
            let cleanup = XCUIApplication()
            cleanup.launchArguments = ["-JXLResetPreferences", "-UITestMode"]
            cleanup.launch()
            cleanup.terminate()
        }
    }

    func testThreeSwitchesNestingAndImmediateNativeDeletionOfferFlow() throws {
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        XCUIDevice.shared.orientation = .portrait

        // 1. Fresh install: reset Photos TCC for app.jpegxl, open Settings, and verify all three switches start OFF.
        let app = XCUIApplication()
        app.resetAuthorizationStatus(for: .photos)
        app.launchArguments = ["-JXLResetPreferences", "-UITestMode"]
        app.launch()

        let moreMenu = app.buttons["jxl-library-menu"]
        XCTAssertTrue(moreMenu.waitForExistence(timeout: 25), "Library More menu did not appear")
        moreMenu.tap()

        let openSettings = app.buttons["jxl-open-settings"]
        XCTAssertTrue(openSettings.waitForExistence(timeout: 5), "Settings menu item missing")
        openSettings.tap()

        let settingsSheet = app.descendants(matching: .any)["jxl-settings-sheet"]
        let settingsDone = app.buttons["jxl-settings-done"]
        XCTAssertTrue(
            settingsSheet.waitForExistence(timeout: 10) || settingsDone.waitForExistence(timeout: 5),
            "Settings sheet did not open"
        )

        let settingsScroll = settingsSheet.scrollViews.firstMatch.exists
            ? settingsSheet.scrollViews.firstMatch
            : app.scrollViews.firstMatch

        let autoConvertToggle = app.switches["jxl-auto-convert-toggle"]
        let cameraToggle = app.switches["jxl-auto-camera-toggle"]
        let deleteOriginalsToggle = app.switches["jxl-auto-delete-originals-toggle"]

        scrollIntoViewIfNeeded(autoConvertToggle, in: settingsScroll, above: nil)
        XCTAssertTrue(autoConvertToggle.waitForExistence(timeout: 5), "Convert new pictures switch missing")
        XCTAssertEqual(autoConvertToggle.value as? String, "0", "Convert new pictures must default OFF")
        XCTAssertFalse(cameraToggle.exists, "Include camera photos must stay hidden while parent switch is OFF")

        scrollIntoViewIfNeeded(deleteOriginalsToggle, in: settingsScroll, above: nil)
        XCTAssertTrue(deleteOriginalsToggle.waitForExistence(timeout: 5), "Delete originals switch missing")
        XCTAssertEqual(deleteOriginalsToggle.value as? String, "0", "Delete originals must default OFF")
        saveScreenshot(named: "\(kind)-jxl-auto-01-settings-default-off")

        // 2. Turning parent switch ON requests Photos full access and never turns Include camera photos ON.
        scrollIntoViewIfNeeded(autoConvertToggle, in: settingsScroll, above: nil)
        setToggle(autoConvertToggle, enabled: true)
        // The prompt can take 20 seconds to appear on a busy simulator (run 48400871641: it came after a
        // 10-second wait, and XCTest's default interruption handler then tapped Don't Allow).
        XCTAssertTrue(acceptPhotosPermissionPrompt(timeout: 45), "Turning Convert new pictures ON must ask for Photos access")

        scrollIntoViewIfNeeded(cameraToggle, in: settingsScroll, above: nil)
        XCTAssertTrue(cameraToggle.waitForExistence(timeout: 5), "Include camera photos must appear when parent is ON")
        XCTAssertEqual(cameraToggle.value as? String, "0", "Turning parent ON must never turn camera photos ON")

        // 3. Turning camera ON, turning parent OFF, then turning parent back ON restores camera's last setting.
        setToggle(cameraToggle, enabled: true)
        setToggle(autoConvertToggle, enabled: false)
        XCTAssertFalse(cameraToggle.exists, "Include camera photos must hide when parent is turned OFF")

        setToggle(autoConvertToggle, enabled: true)
        acceptPhotosPermissionPrompt(timeout: 1.5)
        XCTAssertTrue(cameraToggle.waitForExistence(timeout: 5))
        XCTAssertEqual(
            cameraToggle.value as? String,
            "1",
            "Turning parent back ON must restore Include camera photos to its last setting"
        )

        // Configure for saved-image auto-conversion + verified original deletion.
        setToggle(cameraToggle, enabled: false)
        scrollIntoViewIfNeeded(deleteOriginalsToggle, in: settingsScroll, above: nil)
        setToggle(deleteOriginalsToggle, enabled: true)
        saveScreenshot(named: "\(kind)-jxl-auto-02-settings-configured")

        if settingsDone.exists {
            settingsDone.tap()
        }

        // Confirm Photos authorization and baseline PHPersistentChangeToken are persisted before closing.
        let initialStatusEl = app.staticTexts["jxl-uitest-status"]
        XCTAssertTrue(initialStatusEl.waitForExistence(timeout: 10))
        _ = try waitForStatus(in: initialStatusEl, timeout: 15) { dict in
            let auth = dict["photoAuthStatus"] as? Int ?? 0
            let hasToken = dict["autoHasChangeToken"] as? Bool ?? false
            return (auth == PHAuthorizationStatus.authorized.rawValue || auth == PHAuthorizationStatus.limited.rawValue)
                && hasToken
        }
        app.terminate()

        // 4. Verify the Convert sheet's Advanced section shares and persists the exact same switches.
        let sheetApp = XCUIApplication()
        sheetApp.launchArguments = ["-JXLSampleConvertSheet", "-JXLSampleCount", "1"]
        sheetApp.launch()

        let convertButton = sheetApp.buttons["jxl-convert"]
        XCTAssertTrue(convertButton.waitForExistence(timeout: 30))
        let advancedButton = sheetApp.buttons["jxl-advanced"]
        XCTAssertTrue(advancedButton.waitForExistence(timeout: 5))
        advancedButton.tap()

        let convertScroll = sheetApp.scrollViews.firstMatch
        let sheetAutoToggle = sheetApp.switches["jxl-auto-convert-toggle"]
        let sheetDeleteToggle = sheetApp.switches["jxl-auto-delete-originals-toggle"]
        scrollIntoViewIfNeeded(sheetDeleteToggle, in: convertScroll, above: convertButton)
        XCTAssertTrue(sheetAutoToggle.waitForExistence(timeout: 5))
        XCTAssertEqual(sheetAutoToggle.value as? String, "1")
        XCTAssertEqual(sheetDeleteToggle.value as? String, "1")
        sheetApp.terminate()

        // 5. Insert an external saved JPEG from the XCUITest runner bundle (`app.jpegxl.uitests` != `app.jpegxl`)
        //    so PhotoKit requires user confirmation when `app.jpegxl` calls `PHAssetChangeRequest.deleteAssets`.
        try insertExternalSavedJPEGFromTestRunner(index: 1)

        let offerApp = XCUIApplication()
        offerApp.launchArguments = ["-UITestMode", "-UITestAutoSimulateBackgroundArrival"]
        offerApp.launch()

        let firstDeletePrompt = waitForSpringBoardDeletePrompt(timeout: 90)
        if firstDeletePrompt == nil {
            let statusSnapshot = (offerApp.staticTexts["jxl-uitest-status"].value as? String)
                ?? offerApp.staticTexts["jxl-uitest-status"].label
            XCTFail(
                "Expected iOS native PHAssetChangeRequest.deleteAssets confirmation immediately on app open (status=\(statusSnapshot))"
            )
            return
        }
        XCTAssertEqual(offerApp.alerts.count, 0, "No extra app dialog may appear before iOS's native deletion popup")
        XCTAssertEqual(offerApp.sheets.count, 0, "No extra app sheet may appear before iOS's native deletion popup")
        saveScreenshot(named: "\(kind)-jxl-auto-03-native-delete-offer")

        // Decline iOS's deletion confirmation.
        if let firstDeletePrompt {
            tapDeclineOnSpringBoardPrompt(firstDeletePrompt)
        }

        let statusEl = offerApp.staticTexts["jxl-uitest-status"]
        XCTAssertTrue(statusEl.waitForExistence(timeout: 15))
        let declinedState = try waitForStatus(in: statusEl, timeout: 25) { dict in
            (dict["autoDeleteOfferCount"] as? Int ?? 0) >= 1 && (dict["autoLastDeleteDeclined"] as? Bool) == true
        }
        XCTAssertEqual(declinedState["autoConvertedCount"] as? Int, 1)
        XCTAssertEqual(declinedState["autoPendingDeletionCount"] as? Int, 1)
        XCTAssertTrue(offerApp.descendants(matching: .any)["jxl-brief"].waitForExistence(timeout: 10))
        saveScreenshot(named: "\(kind)-jxl-auto-04-library-brief-after-decline")
        offerApp.terminate()

        // 6. Relaunch with NO new originals waiting: must NOT ask again.
        let quietApp = XCUIApplication()
        quietApp.launchArguments = ["-UITestMode"]
        quietApp.launch()

        let quietStatusEl = quietApp.staticTexts["jxl-uitest-status"]
        XCTAssertTrue(quietStatusEl.waitForExistence(timeout: 25))
        sleep(3)
        XCTAssertFalse(
            hasSpringBoardDeletePrompt(),
            "Must not re-prompt for deletion when person declined and no new originals arrived"
        )
        let quietState = try waitForStatus(in: quietStatusEl, timeout: 10) { dict in
            dict["ready"] as? Bool == true
        }
        XCTAssertEqual(quietState["autoDeleteOfferCount"] as? Int, 0)
        XCTAssertEqual(quietState["autoPendingDeletionCount"] as? Int, 1)
        quietApp.terminate()

        // 7. Insert a second external saved JPEG from the runner, relaunch: iOS asks again and accepting deletes both.
        try insertExternalSavedJPEGFromTestRunner(index: 2)

        let confirmApp = XCUIApplication()
        confirmApp.launchArguments = ["-UITestMode", "-UITestAutoSimulateBackgroundArrival"]
        confirmApp.launch()

        let secondDeletePrompt = waitForSpringBoardDeletePrompt(timeout: 90)
        if secondDeletePrompt == nil {
            let statusSnapshot = (confirmApp.staticTexts["jxl-uitest-status"].value as? String)
                ?? confirmApp.staticTexts["jxl-uitest-status"].label
            XCTFail(
                "Expected native iOS deletion popup to ask again once a new verified original is waiting (status=\(statusSnapshot))"
            )
            return
        }
        XCTAssertEqual(confirmApp.alerts.count, 0)
        XCTAssertEqual(confirmApp.sheets.count, 0)
        if let secondDeletePrompt {
            tapDeleteOnSpringBoardPrompt(secondDeletePrompt)
        }

        let confirmStatusEl = confirmApp.staticTexts["jxl-uitest-status"]
        XCTAssertTrue(confirmStatusEl.waitForExistence(timeout: 15))
        let clearedState = try waitForStatus(in: confirmStatusEl, timeout: 25) { dict in
            (dict["autoDeleteOfferCount"] as? Int ?? 0) >= 1 && (dict["autoPendingDeletionCount"] as? Int) == 0
        }
        XCTAssertEqual(clearedState["autoLastDeleteDeclined"] as? Bool, false)
        confirmApp.terminate()

        // Leave simulator preferences and queue clean for subsequent UI test suites.
        let cleanup = XCUIApplication()
        cleanup.launchArguments = ["-JXLResetPreferences", "-UITestMode"]
        cleanup.launch()
        cleanup.terminate()
        completedCleanly = true
    }

    /// The JPEG XL album switch sits in Settings, starts off, asks for full Photos access when turned on,
    /// and then files a saved JPEG XL into a "JPEG XL" album.
    func testJPEGXLAlbumSwitchOffByDefaultFilesSavedJPEGXL() throws {
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication()
        app.resetAuthorizationStatus(for: .photos)
        app.launchArguments = ["-JXLResetPreferences", "-UITestMode"]
        app.launch()

        let moreMenu = app.buttons["jxl-library-menu"]
        XCTAssertTrue(moreMenu.waitForExistence(timeout: 25), "Library More menu did not appear")
        moreMenu.tap()
        let openSettings = app.buttons["jxl-open-settings"]
        XCTAssertTrue(openSettings.waitForExistence(timeout: 5), "Settings menu item missing")
        openSettings.tap()

        let settingsSheet = app.descendants(matching: .any)["jxl-settings-sheet"]
        let settingsDone = app.buttons["jxl-settings-done"]
        XCTAssertTrue(
            settingsSheet.waitForExistence(timeout: 10) || settingsDone.waitForExistence(timeout: 5),
            "Settings sheet did not open"
        )
        let settingsScroll = settingsSheet.scrollViews.firstMatch.exists
            ? settingsSheet.scrollViews.firstMatch
            : app.scrollViews.firstMatch

        let albumToggle = app.switches["jxl-album-toggle"]
        scrollIntoViewIfNeeded(albumToggle, in: settingsScroll, above: nil)
        XCTAssertTrue(albumToggle.waitForExistence(timeout: 5), "JPEG XL album switch missing from Settings")
        XCTAssertEqual(albumToggle.value as? String, "0", "JPEG XL album must default off")
        saveScreenshot(named: "\(kind)-jxl-album-01-off")

        setToggle(albumToggle, enabled: true)
        XCTAssertTrue(acceptPhotosPermissionPrompt(timeout: 45), "Turning the JPEG XL album on must ask for Photos access")
        XCTAssertTrue(waitForValue(albumToggle, "1", timeout: 10), "JPEG XL album must stay on once full access is given")
        saveScreenshot(named: "\(kind)-jxl-album-02-on")

        let autoConvertToggle = app.switches["jxl-auto-convert-toggle"]
        scrollIntoViewIfNeeded(autoConvertToggle, in: settingsScroll, above: nil)
        setToggle(autoConvertToggle, enabled: true)
        acceptPhotosPermissionPrompt(timeout: 3)
        XCTAssertEqual(autoConvertToggle.value as? String, "1")
        if settingsDone.exists {
            settingsDone.tap()
        }
        let statusEl = app.staticTexts["jxl-uitest-status"]
        XCTAssertTrue(statusEl.waitForExistence(timeout: 10))
        _ = try waitForStatus(in: statusEl, timeout: 15) { dict in
            (dict["autoHasChangeToken"] as? Bool) == true
        }
        app.terminate()

        // A JPEG saved by another app is converted, and the JPEG XL lands in the album.
        try insertExternalSavedJPEGFromTestRunner(index: 3)
        let convertApp = XCUIApplication()
        convertApp.launchArguments = ["-UITestMode", "-UITestAutoSimulateBackgroundArrival"]
        convertApp.launch()
        let convertStatus = convertApp.staticTexts["jxl-uitest-status"]
        XCTAssertTrue(convertStatus.waitForExistence(timeout: 15))
        _ = try waitForStatus(in: convertStatus, timeout: 90) { dict in
            (dict["autoConvertedCount"] as? Int ?? 0) >= 1
        }

        try ensureRunnerPhotoReadAuthorization()
        let deadline = Date().addingTimeInterval(30)
        var filed = 0
        while filed == 0 && Date() < deadline {
            filed = jpegXLAlbumAssetCount()
            if filed == 0 { RunLoop.current.run(until: Date().addingTimeInterval(1)) }
        }
        XCTAssertGreaterThanOrEqual(filed, 1, "The saved JPEG XL was not filed into the JPEG XL album")
        convertApp.terminate()

        let cleanup = XCUIApplication()
        cleanup.launchArguments = ["-JXLResetPreferences", "-UITestMode"]
        cleanup.launch()
        cleanup.terminate()
        completedCleanly = true
    }

    private func waitForValue(_ element: XCUIElement, _ value: String, timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if element.value as? String == value { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        return false
    }

    private func jpegXLAlbumAssetCount() -> Int {
        let options = PHFetchOptions()
        options.predicate = NSPredicate(format: "localizedTitle == %@", "JPEG XL")
        let albums = PHAssetCollection.fetchAssetCollections(with: .album, subtype: .albumRegular, options: options)
        var count = 0
        albums.enumerateObjects { album, _, _ in
            count += PHAsset.fetchAssets(in: album, options: nil).count
        }
        return count
    }

    private func ensureRunnerPhotoReadAuthorization() throws {
        if PHPhotoLibrary.authorizationStatus(for: .readWrite) == .authorized { return }
        var resolved: PHAuthorizationStatus?
        PHPhotoLibrary.requestAuthorization(for: .readWrite) { status in
            DispatchQueue.main.async { resolved = status }
        }
        let deadline = Date().addingTimeInterval(15)
        while resolved == nil && Date() < deadline {
            _ = tapPhotosPermissionAllowIfPresent()
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        waitForPhotosPermissionPromptDismissal(timeout: 4)
        let status = resolved ?? PHPhotoLibrary.authorizationStatus(for: .readWrite)
        XCTAssertEqual(status, .authorized, "UI test runner needs full Photos access to read the JPEG XL album")
    }

    // MARK: - External Photo Seeding (XCUITest Runner Bundle != app.jpegxl)

    private func insertExternalSavedJPEGFromTestRunner(index: Int) throws {
        try ensureRunnerPhotoAddAuthorization()
        let sampleURL = try makeRunnerExternalSavedJPEG(index: index)
        defer { try? FileManager.default.removeItem(at: sampleURL) }

        var finished = false
        var saveError: Error?
        PHPhotoLibrary.shared().performChanges({
            let creation = PHAssetCreationRequest.forAsset()
            let resOptions = PHAssetResourceCreationOptions()
            resOptions.uniformTypeIdentifier = UTType.jpeg.identifier
            resOptions.originalFilename = sampleURL.lastPathComponent
            resOptions.shouldMoveFile = false
            creation.addResource(with: .photo, fileURL: sampleURL, options: resOptions)
        }, completionHandler: { success, error in
            DispatchQueue.main.async {
                if !success && error == nil {
                    saveError = NSError(
                        domain: "JPEGXLAutoConversionUITests",
                        code: 1,
                        userInfo: [NSLocalizedDescriptionKey: "PhotoKit performChanges returned false"]
                    )
                } else {
                    saveError = error
                }
                finished = true
            }
        })

        let deadline = Date().addingTimeInterval(20)
        while !finished && Date() < deadline {
            _ = tapPhotosPermissionAllowIfPresent()
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        XCTAssertTrue(finished, "Timed out inserting external saved JPEG from UI test runner")
        if let saveError {
            throw saveError
        }
        waitForPhotosPermissionPromptDismissal(timeout: 4)
        // Allow assetsd a brief moment to commit the persistent change transaction.
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))
    }

    private func ensureRunnerPhotoAddAuthorization() throws {
        let current = PHPhotoLibrary.authorizationStatus(for: .addOnly)
        if current == .authorized || current == .limited {
            return
        }
        var resolved: PHAuthorizationStatus?
        PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
            DispatchQueue.main.async {
                resolved = status
            }
        }
        let deadline = Date().addingTimeInterval(15)
        while resolved == nil && Date() < deadline {
            _ = tapPhotosPermissionAllowIfPresent()
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        waitForPhotosPermissionPromptDismissal(timeout: 4)
        let finalStatus = resolved ?? PHPhotoLibrary.authorizationStatus(for: .addOnly)
        XCTAssertTrue(
            finalStatus == .authorized || finalStatus == .limited,
            "UI test runner could not obtain Photos add-only authorization (status=\(finalStatus.rawValue))"
        )
    }

    private func makeRunnerExternalSavedJPEG(index: Int) throws -> URL {
        let width = 96
        let height = 72
        let space = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue).union(.byteOrder32Big)
        guard let ctx = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: space,
            bitmapInfo: bitmapInfo.rawValue
        ) else {
            throw NSError(domain: "JPEGXLAutoConversionUITests", code: 2, userInfo: nil)
        }
        ctx.setFillColor(red: 0.16, green: 0.48, blue: 0.82, alpha: 1.0)
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        ctx.setFillColor(red: 0.94, green: CGFloat(0.45 + 0.12 * Double(index)), blue: 0.24, alpha: 1.0)
        ctx.fillEllipse(in: CGRect(x: 18 + index * 6, y: 16, width: 40, height: 40))

        guard let cgImage = ctx.makeImage() else {
            throw NSError(domain: "JPEGXLAutoConversionUITests", code: 3, userInfo: nil)
        }
        let outURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("ExternalSaved-\(index)-\(UUID().uuidString.prefix(8)).jpg", isDirectory: false)
        guard let dest = CGImageDestinationCreateWithURL(
            outURL as CFURL,
            UTType.jpeg.identifier as CFString,
            1,
            nil
        ) else {
            throw NSError(domain: "JPEGXLAutoConversionUITests", code: 4, userInfo: nil)
        }
        let props: [CFString: Any] = [
            kCGImageDestinationLossyCompressionQuality: 0.9,
        ]
        CGImageDestinationAddImage(dest, cgImage, props as CFDictionary)
        guard CGImageDestinationFinalize(dest) else {
            throw NSError(domain: "JPEGXLAutoConversionUITests", code: 5, userInfo: nil)
        }
        return outURL
    }

    // MARK: - SpringBoard & UI Helpers

    private static let fullAccessPredicate = NSPredicate(
        format: "(label CONTAINS[c] 'Full Access' OR label CONTAINS[c] 'All Photos') AND NOT (label CONTAINS[c] 'Don')"
    )
    private static let dontAllowPredicate = NSPredicate(
        format: "label CONTAINS[c] 'Don' AND label CONTAINS[c] 'Allow'"
    )
    private static let limitOrSelectPredicate = NSPredicate(
        format: "label CONTAINS[c] 'Limit Access' OR label CONTAINS[c] 'Select Photos'"
    )
    private static let deletePredicate = NSPredicate(
        format: "label CONTAINS[c] 'Delete'"
    )
    private static let declineDeletePredicate = NSPredicate(
        format: "(label CONTAINS[c] 'Don' AND label CONTAINS[c] 'Allow') OR label CONTAINS[c] 'Cancel'"
    )

    private func tapElement(_ element: XCUIElement) {
        if element.isHittable {
            element.tap()
        } else {
            element.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        }
    }

    private func firstMatchingButton(
        in query: XCUIElementQuery,
        requireHittable: Bool
    ) -> XCUIElement? {
        if !requireHittable {
            let first = query.firstMatch
            return first.exists ? first : nil
        }
        for element in query.allElementsBoundByIndex where element.exists && element.isHittable {
            return element
        }
        return nil
    }

    /// Finds the Allow / Full Access button inside a genuine Photos TCC prompt without ever matching
    /// offscreen iPhone SpringBoard keypad controls (`"OK"`, `"Cancel"`, `"Delete"`) or deletion prompts.
    private func findPhotosPermissionAllowButton(
        in container: XCUIElement,
        isRootSpringBoard: Bool
    ) -> XCUIElement? {
        // 1. Explicit Full Access labels only ever appear on the Photos read-write TCC prompt.
        let fullAccessLabels = [
            "Allow Full Access",
            "Allow Access to All Photos",
        ]
        for label in fullAccessLabels {
            let btn = container.buttons[label].firstMatch
            if btn.exists {
                return btn
            }
        }
        let fullAccessMatch = container.buttons.matching(Self.fullAccessPredicate).firstMatch
        if fullAccessMatch.exists {
            return fullAccessMatch
        }

        // 2. Two-button add-only TCC prompts have "Allow" / "OK" alongside "Don't Allow",
        //    no "Limit Access" / "Select Photos" button, and no active "Delete" button.
        if firstMatchingButton(
            in: container.buttons.matching(Self.deletePredicate),
            requireHittable: isRootSpringBoard
        ) != nil {
            return nil
        }
        let hasDontAllow = container.buttons.matching(Self.dontAllowPredicate).firstMatch.exists
        let hasLimitChoice = container.buttons.matching(Self.limitOrSelectPredicate).firstMatch.exists
        guard hasDontAllow && !hasLimitChoice else {
            return nil
        }

        for label in ["Allow", "OK"] {
            let btn = container.buttons[label].firstMatch
            if btn.exists && (!isRootSpringBoard || label == "Allow" || btn.isHittable) {
                return btn
            }
        }
        return nil
    }

    private func currentPhotosPermissionAllowButton() -> XCUIElement? {
        for alert in springboard.alerts.allElementsBoundByIndex where alert.exists {
            if let btn = findPhotosPermissionAllowButton(in: alert, isRootSpringBoard: false) {
                return btn
            }
        }
        for sheet in springboard.sheets.allElementsBoundByIndex where sheet.exists {
            if let btn = findPhotosPermissionAllowButton(in: sheet, isRootSpringBoard: false) {
                return btn
            }
        }
        return findPhotosPermissionAllowButton(in: springboard, isRootSpringBoard: true)
    }

    private func hasSpringBoardPhotosPermissionPrompt() -> Bool {
        currentPhotosPermissionAllowButton() != nil
    }

    @discardableResult
    private func tapPhotosPermissionAllowIfPresent() -> Bool {
        guard currentPhotosPermissionAllowButton() != nil else {
            return false
        }
        // Let SpringBoard finish its presentation animation so the tap is never swallowed.
        RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        guard let settledButton = currentPhotosPermissionAllowButton() else {
            return true
        }
        tapElement(settledButton)
        return true
    }

    private func waitForPhotosPermissionPromptDismissal(timeout: TimeInterval) {
        let deadline = Date().addingTimeInterval(timeout)
        var lastRetry = Date()
        while hasSpringBoardPhotosPermissionPrompt() && Date() < deadline {
            if Date().timeIntervalSince(lastRetry) >= 0.8,
               let retryButton = currentPhotosPermissionAllowButton() {
                tapElement(retryButton)
                lastRetry = Date()
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
    }

    /// Waits for a genuine Photos TCC prompt to appear, taps Allow Full Access, and waits until the
    /// SpringBoard overlay completely disappears before returning control to the test.
    @discardableResult
    private func acceptPhotosPermissionPrompt(timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if tapPhotosPermissionAllowIfPresent() {
                waitForPhotosPermissionPromptDismissal(timeout: 6)
                RunLoop.current.run(until: Date().addingTimeInterval(0.25))
                return true
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        return false
    }

    /// Waits for SpringBoard's native `PHAssetChangeRequest.deleteAssets` confirmation across
    /// `.alerts`, `.sheets`, and direct iOS Liquid Glass `springboard.buttons` containers.
    private func waitForSpringBoardDeletePrompt(timeout: TimeInterval) -> SpringBoardPromptTarget? {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if tapPhotosPermissionAllowIfPresent() {
                waitForPhotosPermissionPromptDismissal(timeout: 4)
                continue
            }
            if let target = currentSpringBoardDeleteContainer() {
                RunLoop.current.run(until: Date().addingTimeInterval(0.25))
                return currentSpringBoardDeleteContainer() ?? target
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        return nil
    }

    private func hasSpringBoardDeletePrompt() -> Bool {
        currentSpringBoardDeleteContainer() != nil
    }

    private func currentSpringBoardDeleteContainer() -> SpringBoardPromptTarget? {
        for alert in springboard.alerts.allElementsBoundByIndex where alert.exists {
            if alert.buttons.matching(Self.deletePredicate).firstMatch.exists {
                return SpringBoardPromptTarget(container: alert, isRootSpringBoard: false)
            }
        }
        for sheet in springboard.sheets.allElementsBoundByIndex where sheet.exists {
            if sheet.buttons.matching(Self.deletePredicate).firstMatch.exists {
                return SpringBoardPromptTarget(container: sheet, isRootSpringBoard: false)
            }
        }
        let hasHittableDeleteAndDecline = firstMatchingButton(
            in: springboard.buttons.matching(Self.deletePredicate),
            requireHittable: true
        ) != nil && firstMatchingButton(
            in: springboard.buttons.matching(Self.declineDeletePredicate),
            requireHittable: true
        ) != nil
        let hasDeleteWithDontAllow = springboard.buttons.matching(Self.deletePredicate).firstMatch.exists
            && springboard.buttons.matching(Self.dontAllowPredicate).firstMatch.exists
        if hasHittableDeleteAndDecline || hasDeleteWithDontAllow {
            return SpringBoardPromptTarget(container: springboard, isRootSpringBoard: true)
        }
        return nil
    }

    private func dismissAnyLingeringSpringBoardPrompts() {
        for _ in 0..<3 {
            if tapPhotosPermissionAllowIfPresent() {
                waitForPhotosPermissionPromptDismissal(timeout: 3)
                continue
            }
            if let prompt = currentSpringBoardDeleteContainer() {
                tapDeclineOnSpringBoardPrompt(prompt)
                continue
            }
            break
        }
    }

    private func tapDeclineOnSpringBoardPrompt(_ prompt: SpringBoardPromptTarget) {
        let candidates = [
            "Don\u{2019}t Allow",
            "Don't Allow",
            "Cancel",
        ]
        var tapped = false
        for label in candidates {
            let btn = prompt.container.buttons[label].firstMatch
            if btn.exists && (!prompt.isRootSpringBoard || btn.isHittable || label != "Cancel") {
                tapElement(btn)
                tapped = true
                break
            }
        }
        if !tapped {
            if let match = firstMatchingButton(
                in: prompt.container.buttons.matching(Self.declineDeletePredicate),
                requireHittable: prompt.isRootSpringBoard
            ) {
                tapElement(match)
            } else if !prompt.isRootSpringBoard {
                tapElement(prompt.container.buttons.element(boundBy: 0))
            }
        }
        waitForDeletePromptDismissal(retryingDecline: true, timeout: 5)
    }

    private func tapDeleteOnSpringBoardPrompt(_ prompt: SpringBoardPromptTarget) {
        let confirmedNonPasscode = !prompt.isRootSpringBoard
            || prompt.container.buttons.matching(Self.dontAllowPredicate).firstMatch.exists
        if let hittableDelete = firstMatchingButton(
            in: prompt.container.buttons.matching(Self.deletePredicate),
            requireHittable: true
        ) {
            tapElement(hittableDelete)
        } else if confirmedNonPasscode {
            let exact = prompt.container.buttons["Delete"].firstMatch
            if exact.exists {
                tapElement(exact)
            } else if let match = firstMatchingButton(
                in: prompt.container.buttons.matching(Self.deletePredicate),
                requireHittable: false
            ) {
                tapElement(match)
            } else if !prompt.isRootSpringBoard {
                tapElement(prompt.container.buttons.element(boundBy: 1))
            }
        }
        waitForDeletePromptDismissal(retryingDecline: false, timeout: 5)
    }

    private func waitForDeletePromptDismissal(retryingDecline: Bool, timeout: TimeInterval) {
        let deadline = Date().addingTimeInterval(timeout)
        var lastRetry = Date()
        while hasSpringBoardDeletePrompt() && Date() < deadline {
            if Date().timeIntervalSince(lastRetry) >= 0.8,
               let activePrompt = currentSpringBoardDeleteContainer() {
                let hasDontAllow = activePrompt.container.buttons.matching(Self.dontAllowPredicate).firstMatch.exists
                let requireHittable = activePrompt.isRootSpringBoard && !hasDontAllow
                let pred = retryingDecline ? Self.declineDeletePredicate : Self.deletePredicate
                if let btn = firstMatchingButton(
                    in: activePrompt.container.buttons.matching(pred),
                    requireHittable: requireHittable
                ) {
                    tapElement(btn)
                }
                lastRetry = Date()
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
    }

    private func scrollIntoViewIfNeeded(_ element: XCUIElement, in scrollView: XCUIElement, above bottomBar: XCUIElement?) {
        var attempts = 0
        while (!element.exists || !element.isHittable || (bottomBar?.exists == true && element.frame.maxY > bottomBar!.frame.minY)) && attempts < 5 {
            if scrollView.exists {
                if element.exists && element.frame.maxY < scrollView.frame.minY + 44 {
                    scrollView.swipeDown()
                } else {
                    scrollView.swipeUp()
                }
            }
            attempts += 1
        }
    }

    private func setToggle(_ toggle: XCUIElement, enabled: Bool) {
        let target = enabled ? "1" : "0"
        XCTAssertTrue(toggle.waitForExistence(timeout: 5))
        if (toggle.value as? String) == target { return }

        let hittableDeadline = Date().addingTimeInterval(3)
        while !toggle.isHittable && Date() < hittableDeadline {
            RunLoop.current.run(until: Date().addingTimeInterval(0.15))
        }

        let innerSwitch = toggle.switches.firstMatch
        if innerSwitch.exists && innerSwitch.isHittable {
            innerSwitch.tap()
        } else {
            toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.5)).tap()
        }
        if (toggle.value as? String) != target && !hasSpringBoardPhotosPermissionPrompt() {
            toggle.tap()
        }
        XCTAssertEqual(toggle.value as? String, target, "Toggle \(toggle.identifier) did not reach \(target)")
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
        XCTFail("Timed out waiting for JPEGXL UI test state: \(lastDict)")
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
