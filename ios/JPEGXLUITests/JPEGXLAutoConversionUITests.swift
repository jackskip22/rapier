// SPDX-License-Identifier: MIT
import CoreGraphics
import Foundation
import ImageIO
import Photos
import Synchronization
import UIKit
import UniformTypeIdentifiers
import XCTest

final class JPEGXLAutoConversionUITests: XCTestCase {
    private struct SpringBoardPromptTarget {
        let container: XCUIElement
        let isRootSpringBoard: Bool
    }

    @MainActor
    private static var springboard: XCUIApplication {
        XCUIApplication(bundleIdentifier: "com.apple.springboard")
    }
    private let completedCleanlyState = Mutex(false)
    private var completedCleanly: Bool {
        get { completedCleanlyState.withLock { $0 } }
        set { completedCleanlyState.withLock { $0 = newValue } }
    }

    override func setUpWithError() throws {
        continueAfterFailure = false
        completedCleanly = false
    }

    override func tearDownWithError() throws {
        let wasClean = completedCleanly
        MainActor.assumeIsolated {
            XCUIDevice.shared.orientation = .portrait
            Self.dismissAnyLingeringSpringBoardPrompts()
            if !wasClean {
                let running = XCUIApplication()
                if running.state != .notRunning {
                    running.terminate()
                }
                let cleanup = XCUIApplication()
                cleanup.configureJXLTest(["-JXLResetPreferences", "-UITestMode"])
                cleanup.launch()
                cleanup.terminate()
            }
        }
    }

    @MainActor
    func testThreeSwitchesNestingAndImmediateNativeDeletionOfferFlow() throws {
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        XCUIDevice.shared.orientation = .portrait

        let app = XCUIApplication()
        app.resetAuthorizationStatus(for: .photos)
        app.configureJXLTest(["-JXLResetPreferences", "-UITestMode"])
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

        scrollIntoViewIfNeeded(autoConvertToggle, in: settingsScroll, above: nil)
        setToggle(autoConvertToggle, enabled: true)
        XCTAssertTrue(acceptPhotosPermissionPrompt(timeout: 45), "Turning Convert new pictures ON must ask for Photos access")

        scrollIntoViewIfNeeded(cameraToggle, in: settingsScroll, above: nil)
        XCTAssertTrue(cameraToggle.waitForExistence(timeout: 5), "Include camera photos must appear when parent is ON")
        XCTAssertEqual(cameraToggle.value as? String, "0", "Turning parent ON must never turn camera photos ON")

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

        setToggle(cameraToggle, enabled: false)
        scrollIntoViewIfNeeded(deleteOriginalsToggle, in: settingsScroll, above: nil)
        setToggle(deleteOriginalsToggle, enabled: true)
        saveScreenshot(named: "\(kind)-jxl-auto-02-settings-configured")

        if settingsDone.exists {
            settingsDone.tap()
        }

        let initialStatusEl = app.staticTexts["jxl-uitest-status"]
        XCTAssertTrue(initialStatusEl.waitForExistence(timeout: 10))
        _ = try waitForStatus(in: initialStatusEl, timeout: 15) { dict in
            let auth = dict["photoAuthStatus"] as? Int ?? 0
            let hasToken = dict["autoHasChangeToken"] as? Bool ?? false
            return (auth == PHAuthorizationStatus.authorized.rawValue || auth == PHAuthorizationStatus.limited.rawValue)
                && hasToken
        }
        app.terminate()

        let sheetApp = XCUIApplication()
        sheetApp.configureJXLTest(["-JXLSampleConvertSheet", "-JXLSampleCount", "1"])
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

        try insertExternalSavedJPEGFromTestRunner(index: 1)

        let offerApp = XCUIApplication()
        offerApp.configureJXLTest(["-UITestMode", "-UITestAutoSimulateBackgroundArrival"])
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

        if let firstDeletePrompt {
            Self.tapDeclineOnSpringBoardPrompt(firstDeletePrompt)
        }

        let statusEl = offerApp.staticTexts["jxl-uitest-status"]
        XCTAssertTrue(statusEl.waitForExistence(timeout: 15))
        let declinedState = try waitForStatus(in: statusEl, timeout: 25) { dict in
            (dict["autoDeleteOfferCount"] as? Int ?? 0) >= 1 && (dict["autoLastDeleteDeclined"] as? Bool) == true
        }
        XCTAssertEqual(declinedState["autoConvertedCount"] as? Int, 1)
        XCTAssertEqual(declinedState["autoPendingDeletionCount"] as? Int, 1)
        XCTAssertTrue(jxlConversionEnd(offerApp).waitForExistence(timeout: 10))
        saveScreenshot(named: "\(kind)-jxl-auto-04-library-brief-after-decline")
        offerApp.terminate()

        let quietApp = XCUIApplication()
        quietApp.configureJXLTest(["-UITestMode"])
        quietApp.launch()

        let quietStatusEl = quietApp.staticTexts["jxl-uitest-status"]
        XCTAssertTrue(quietStatusEl.waitForExistence(timeout: 25))
        sleep(3)
        XCTAssertFalse(
            Self.hasSpringBoardDeletePrompt(),
            "Must not re-prompt for deletion when person declined and no new originals arrived"
        )
        let quietState = try waitForStatus(in: quietStatusEl, timeout: 10) { dict in
            dict["ready"] as? Bool == true
        }
        XCTAssertEqual(quietState["autoDeleteOfferCount"] as? Int, 0)
        XCTAssertEqual(quietState["autoPendingDeletionCount"] as? Int, 1)
        quietApp.terminate()

        try insertExternalSavedJPEGFromTestRunner(index: 2)

        let confirmApp = XCUIApplication()
        confirmApp.configureJXLTest(["-UITestMode", "-UITestAutoSimulateBackgroundArrival"])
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

        let cleanup = XCUIApplication()
        cleanup.configureJXLTest(["-JXLResetPreferences", "-UITestMode"])
        cleanup.launch()
        cleanup.terminate()
        completedCleanly = true
    }

    @MainActor
    func testRealPhotosAreDeletedOnlyAfterAYesAndOnlyTheOfferedOnes() async throws {
        executionTimeAllowance = 2_400
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        XCUIDevice.shared.orientation = .portrait
        try ensureRunnerPhotoReadAuthorization()

        func app(_ flags: [String]) -> XCUIApplication {
            let app = XCUIApplication()
            app.configureJXLTest(flags)
            app.launchArguments += ["-jxlEffort", "<integer>5</integer>"]
            return app
        }
        let first = app(["-JXLResetPreferences", "-UITestMode"])
        first.launch()
        let menu = first.buttons["jxl-library-menu"]
        XCTAssertTrue(menu.waitForExistence(timeout: 60), "Library More menu did not appear")
        menu.tap()
        let settings = first.buttons["jxl-open-settings"]
        XCTAssertTrue(settings.waitForExistence(timeout: 5), "Settings menu item missing")
        settings.tap()
        let done = first.buttons["jxl-settings-done"]
        XCTAssertTrue(done.waitForExistence(timeout: 15), "Settings sheet did not open")
        let sheet = first.descendants(matching: .any)["jxl-settings-sheet"]
        let scroll = sheet.scrollViews.firstMatch.exists ? sheet.scrollViews.firstMatch : first.scrollViews.firstMatch
        for name in ["jxl-auto-convert-toggle", "jxl-auto-camera-toggle", "jxl-auto-delete-originals-toggle"] {
            let toggle = first.switches[name]
            scrollIntoViewIfNeeded(toggle, in: scroll, above: nil)
            XCTAssertTrue(toggle.waitForExistence(timeout: 5), "\(name) is missing")
            setToggle(toggle, enabled: true)
            acceptPhotosPermissionPrompt(timeout: 3)
            XCTAssertEqual(toggle.value as? String, "1", "\(name) did not stay on")
        }
        saveScreenshot(named: "\(kind)-real-01-settings")
        done.tap()
        let firstStatus = first.staticTexts["jxl-uitest-status"]
        XCTAssertTrue(firstStatus.waitForExistence(timeout: 15))
        _ = try waitForStatus(in: firstStatus, timeout: 20) { ($0["autoHasChangeToken"] as? Bool) == true }
        first.terminate()

        let kinds = try RealPhotoKinds()
        defer { try? FileManager.default.removeItem(at: kinds.scratch) }
        var (photos, notMade) = try await kinds.insertAll()
        XCTAssertEqual(notMade, [], "Kinds the simulator could not hold are not proven")
        let before = recentlyDeletedCount("\(kind)-real-00-deleted-before")

        let asking = app(["-UITestMode", "-UITestAutoSimulateBackgroundArrival"])
        asking.launch()
        guard let question = waitForSpringBoardDeletePrompt(timeout: 1_200) else {
            return XCTFail("iOS never asked: \(asking.staticTexts["jxl-uitest-status"].value ?? "")")
        }
        saveScreenshot(named: "\(kind)-real-02-question")
        Self.tapDeclineOnSpringBoardPrompt(question)
        let askingStatus = asking.staticTexts["jxl-uitest-status"]
        XCTAssertTrue(askingStatus.waitForExistence(timeout: 15))
        let refused = try waitForStatus(in: askingStatus, timeout: 30) { ($0["autoLastDeleteDeclined"] as? Bool) == true }
        XCTAssertEqual(present(photos), Set(photos.map(\.kind)), "A no must delete nothing")
        let waiting = try XCTUnwrap(refused["autoPendingDeletionCount"] as? Int)
        asking.terminate()

        let editedLater = try XCTUnwrap(photos.first { $0.kind == "JPEG with a place" })
        try await kinds.edit(editedLater)

        photos.append(try await kinds.insertAnotherJPEG())
        let again = app(["-UITestMode", "-UITestAutoSimulateBackgroundArrival"])
        again.launch()
        guard let second = waitForSpringBoardDeletePrompt(timeout: 600) else {
            return XCTFail("iOS did not ask again: \(again.staticTexts["jxl-uitest-status"].value ?? "")")
        }
        tapDeleteOnSpringBoardPrompt(second)
        let againStatus = again.staticTexts["jxl-uitest-status"]
        XCTAssertTrue(againStatus.waitForExistence(timeout: 15))
        _ = try waitForStatus(in: againStatus, timeout: 60) { ($0["autoPendingDeletionCount"] as? Int) == 0 }
        saveScreenshot(named: "\(kind)-real-03-after-yes")

        let left = present(photos)
        let gone = photos.filter { !left.contains($0.kind) }
        print("DELETED | \(gone.map(\.kind).joined(separator: ", "))\nKEPT | \(left.sorted().joined(separator: ", "))")
        XCTAssertEqual(gone.count, waiting, "As many went as were offered, the edited one less and the new one more")
        XCTAssertTrue(left.contains(editedLater.kind), "An original edited since its conversion must stay")
        for photo in photos where photo.kind != editedLater.kind {
            XCTAssertEqual(!left.contains(photo.kind), photo.mustOffer, photo.kind)
        }
        again.terminate()
        XCTAssertEqual(recentlyDeletedCount("\(kind)-real-04-deleted-after") - before, gone.count, "Recently Deleted holds what went")

        let cleanup = app(["-JXLResetPreferences", "-UITestMode"])
        cleanup.launch()
        cleanup.terminate()
        completedCleanly = true
    }

    @MainActor
    private func present(_ photos: [RealPhoto]) -> Set<String> {
        var found: Set<String> = []
        PHAsset.fetchAssets(withLocalIdentifiers: photos.map(\.identifier), options: RealPhotoKinds.everyPicture).enumerateObjects { asset, _, _ in
            for photo in photos where photo.identifier == asset.localIdentifier { found.insert(photo.kind) }
        }
        return found
    }

    @MainActor
    func testOnAnIPhoneALivePhotoComesBackWholeAndTheCurvesAndTheCameraAreSeen() async throws {
        executionTimeAllowance = 1_100
        XCUIDevice.shared.orientation = .portrait
        try ensureRunnerPhotoReadAuthorization()
        let kinds = try RealPhotoKinds()
        defer { try? FileManager.default.removeItem(at: kinds.scratch) }

        for name in ["ordinary", "pq", "hlg"] {
            let file = try XCTUnwrap(Bundle(for: Self.self).url(forResource: name, withExtension: "jxl", subdirectory: "HDRCurves"))
            let light = await Self.light(of: try await kinds.insert([(.photo, file)]))
            print("CURVE | \(name) | average light of what Photos hands out: \(light.map { String(format: "%.1f of 255", $0) } ?? "nothing")")
            if name == "ordinary" { XCTAssertGreaterThan(light ?? 0, 20, "Photos shows no JPEG XL at all") }
        }
        let library = XCUIApplication(bundleIdentifier: "com.apple.mobileslideshow")
        library.launch()
        settlePhotos(library)
        let grid = library.images.matching(identifier: "PXGGridLayout-Info")
        XCTAssertTrue(grid.firstMatch.waitForExistence(timeout: 20), "Photos showed no pictures")
        saveScreenshot(named: "phone-01-curves-in-the-grid")
        for (back, name) in [(1, "hlg"), (2, "pq"), (3, "ordinary")] where grid.count >= back {
            touch(grid.element(boundBy: grid.count - back))
            try await Task.sleep(for: .seconds(4))
            saveScreenshot(named: "phone-02-\(name)-opened")
            library.terminate()
            library.launch()
            settlePhotos(library)
        }
        library.terminate()

        let app = launchWithEverySwitchOn()
        saveScreenshot(named: "phone-03-settings")
        app.buttons["jxl-settings-done"].tap()
        try await Task.sleep(for: .seconds(5))
        app.terminate()

        XCUIDevice.shared.orientation = .portrait
        let started = Date()
        let original = try await kinds.insertLivePhoto()
        let whole = try await RealPhotoKinds.parts(of: original.identifier)
        XCTAssertNotNil(whole[PHAssetResourceType.pairedVideo.rawValue])
        app.launch()
        guard let question = waitForSpringBoardDeletePrompt(timeout: 420) else {
            saveScreenshot(named: "phone-04-never-asked")
            return XCTFail("iOS never asked:\n\(app.debugDescription.prefix(4_000))")
        }
        print("PHONE | the Live Photo was converted and offered within \(Int(Date().timeIntervalSince(started))) seconds")
        saveScreenshot(named: "phone-04-question")
        let made = Self.livePhotosInJPEGXL()
        XCTAssertEqual(made.count, 1, "One Live Photo in JPEG XL")
        let new = try XCTUnwrap(made.first)
        let newParts = try await RealPhotoKinds.parts(of: new)
        XCTAssertEqual(newParts[PHAssetResourceType.pairedVideo.rawValue], whole[PHAssetResourceType.pairedVideo.rawValue], "The same moving picture")
        print("PHONE | original \(RealPhotoKinds.libraryLine(original.identifier))\nPHONE | new \(RealPhotoKinds.libraryLine(new))")
        tapDeleteOnSpringBoardPrompt(question)
        try await Task.sleep(for: .seconds(5))
        XCTAssertEqual(present([original]), [], "The original is still in the library after a yes")
        app.terminate()

        library.launch()
        settlePhotos(library)
        touch(grid.element(boundBy: grid.count - 1))
        try await Task.sleep(for: .seconds(3))
        saveScreenshot(named: "phone-05-live-still")
        library.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45)).press(forDuration: 2.5)
        saveScreenshot(named: "phone-06-live-after-playing")
        library.terminate()

        let count = recentlyDeletedCount("phone-07-recently-deleted") { photos, picture in
            self.touch(picture.element(boundBy: picture.count - 1))
            let recover = photos.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Recover'"))
            XCTAssertTrue(recover.firstMatch.waitForExistence(timeout: 10), "No Recover:\n\(photos.debugDescription.prefix(6_000))")
            recover.firstMatch.tap()
            let confirm = photos.buttons.matching(NSPredicate(format: "label IN {'Recover Photo', 'Recover Live Photo', 'Recover Item'}")).firstMatch
            if confirm.waitForExistence(timeout: 5) { confirm.tap() }
            RunLoop.current.run(until: Date().addingTimeInterval(4))
            self.saveScreenshot(named: "phone-08-recovered")
        }
        XCTAssertGreaterThanOrEqual(count, 1, "Recently Deleted holds the original")
        XCTAssertEqual(present([original]), [original.kind], "The original did not come back")
        let back = try await RealPhotoKinds.parts(of: original.identifier)
        XCTAssertEqual(back, whole, "The original came back with other parts")
        print("PHONE | back from Recently Deleted whole: \(back == whole), \(back.count) parts")

        #if !targetEnvironment(simulator)
        app.launch()
        let scene = app.tabBars.buttons["Scene"].firstMatch
        XCTAssertTrue(scene.waitForExistence(timeout: 20), "No Scene tab")
        scene.tap()
        let camera = app.buttons["jxl-scene-capture"].firstMatch
        XCTAssertTrue(camera.waitForExistence(timeout: 15), "No Capture Panorama:\n\(app.debugDescription.prefix(4_000))")
        camera.tap()
        let allow = Self.springboard.alerts.buttons["Allow"].firstMatch
        if allow.waitForExistence(timeout: 8) { allow.tap() }
        try await Task.sleep(for: .seconds(4))
        saveScreenshot(named: "phone-09-camera")
        let shutter = app.buttons["Take shot"].firstMatch
        XCTAssertTrue(shutter.waitForExistence(timeout: 10), "No shutter:\n\(app.debugDescription.prefix(4_000))")
        shutter.tap()
        try await Task.sleep(for: .seconds(4))
        saveScreenshot(named: "phone-10-camera-after-a-shot")
        XCTAssertEqual(app.state, .runningForeground)
        #endif
        completedCleanly = true
    }

    @MainActor
    private func launchWithEverySwitchOn() -> XCUIApplication {
        let app = XCUIApplication()
        app.launch()
        let menu = app.buttons["jxl-library-menu"]
        XCTAssertTrue(menu.waitForExistence(timeout: 60), "Library More menu did not appear")
        menu.tap()
        let settings = app.buttons["jxl-open-settings"]
        XCTAssertTrue(settings.waitForExistence(timeout: 5), "Settings menu item missing")
        settings.tap()
        let done = app.buttons["jxl-settings-done"]
        XCTAssertTrue(done.waitForExistence(timeout: 15), "Settings sheet did not open")
        let sheet = app.descendants(matching: .any)["jxl-settings-sheet"]
        let scroll = sheet.scrollViews.firstMatch.exists ? sheet.scrollViews.firstMatch : app.scrollViews.firstMatch
        for name in ["jxl-auto-convert-toggle", "jxl-auto-camera-toggle", "jxl-auto-delete-originals-toggle"] {
            let toggle = app.switches[name]
            scrollIntoViewIfNeeded(toggle, in: scroll, above: nil)
            XCTAssertTrue(toggle.waitForExistence(timeout: 5), "\(name) is missing")
            setToggle(toggle, enabled: true)
            acceptPhotosPermissionPrompt(timeout: 5)
            XCTAssertEqual(toggle.value as? String, "1", "\(name) did not stay on")
        }
        return app
    }

    @MainActor
    func testOnAnIPhoneLargePhotosAreConverted() async throws {
        continueAfterFailure = true
        executionTimeAllowance = 1_100
        XCUIDevice.shared.orientation = .portrait
        try ensureRunnerPhotoReadAuthorization()
        let kinds = try RealPhotoKinds()
        defer { try? FileManager.default.removeItem(at: kinds.scratch) }
        let app = launchWithEverySwitchOn()
        app.buttons["jxl-settings-done"].tap()
        try await Task.sleep(for: .seconds(5))
        #if targetEnvironment(simulator)
        let (sizes, limit) = ([(4_284, 5_712, 0)], 800.0)
        #else
        let (sizes, limit) = ([(4_284, 5_712, 0), (5_584, 4_723, 600), (6_048, 8_064, 0)], 300.0)
        #endif
        for (width, height, border) in sizes {
            app.terminate()
            let large = try await kinds.insertEnlarged(width: width, height: height, border: border)
            let started = Date()
            app.launch()
            var isMade = false
            while !isMade, Date().timeIntervalSince(started) < limit {
                try await Task.sleep(for: .seconds(2))
                isMade = Self.picturesInJPEGXL().contains("\(width)x\(height)")
            }
            print("LARGE | \(large.kind) | \(isMade ? "converted" : "NOT converted") after \(Int(Date().timeIntervalSince(started))) seconds")
            saveScreenshot(named: "phone-large-\(width)")
            XCTAssertTrue(isMade, "\(large.kind) was not converted")
        }
        completedCleanly = true
    }

    private static func picturesInJPEGXL() -> [String] {
        var found: [String] = []
        PHAsset.fetchAssets(with: .image, options: nil).enumerateObjects { asset, _, _ in
            guard PHAssetResource.assetResources(for: asset).contains(where: { $0.uniformTypeIdentifier == "public.jpeg-xl" }) else { return }
            found.append("\(asset.pixelWidth)x\(asset.pixelHeight)")
        }
        return found
    }

    @MainActor
    private static func light(of identifier: String) async -> Double? {
        guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [identifier], options: nil).firstObject else { return nil }
        let options = PHImageRequestOptions()
        options.deliveryMode = .highQualityFormat
        let picture = await withCheckedContinuation { (done: CheckedContinuation<UIImage?, Never>) in
            PHImageManager.default().requestImage(for: asset, targetSize: CGSize(width: 256, height: 192), contentMode: .aspectFit, options: options) { @Sendable image, _ in
                done.resume(returning: image)
            }
        }
        var gray = [UInt8](repeating: 0, count: 64 * 48)
        let isDrawn = gray.withUnsafeMutableBytes { room -> Bool in
            guard let image = picture?.cgImage, let context = CGContext(
                data: room.baseAddress, width: 64, height: 48, bitsPerComponent: 8, bytesPerRow: 64,
                space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue
            ) else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: 64, height: 48))
            return true
        }
        return isDrawn ? gray.reduce(0) { $0 + Double($1) } / Double(gray.count) : nil
    }

    @MainActor
    private func touch(_ element: XCUIElement) {
        if element.isHittable { element.tap() } else { element.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap() }
    }

    private static func livePhotosInJPEGXL() -> [String] {
        var found: [String] = []
        PHAsset.fetchAssets(with: .image, options: nil).enumerateObjects { asset, _, _ in
            let parts = PHAssetResource.assetResources(for: asset)
            guard parts.contains(where: { $0.type == .pairedVideo }),
                  parts.contains(where: { $0.type == .photo && $0.uniformTypeIdentifier == "public.jpeg-xl" }) else { return }
            found.append(asset.localIdentifier)
        }
        return found
    }

    @MainActor
    private func settlePhotos(_ photos: XCUIApplication) {
        XCUIDevice.shared.orientation = .portrait
        let refuse = Self.springboard.buttons.matching(Self.dontAllowPredicate).firstMatch
        let welcome = photos.buttons["Continue"].firstMatch
        var quiet = 0
        for _ in 0..<20 where quiet < 3 {
            RunLoop.current.run(until: Date().addingTimeInterval(2))
            if refuse.exists { refuse.tap(); quiet = 0 } else if welcome.exists { welcome.tap(); quiet = 0 } else { quiet += 1 }
        }
    }

    @MainActor
    private func recentlyDeletedCount(_ name: String, then act: (XCUIApplication, XCUIElementQuery) -> Void = { _, _ in }) -> Int {
        let photos = XCUIApplication(bundleIdentifier: "com.apple.mobileslideshow")
        photos.launch()
        defer { photos.terminate() }
        let collections = photos.buttons["CollectionsTab"].firstMatch
        func settle() { settlePhotos(photos) }
        settle()
        guard collections.exists else {
            XCTFail("Photos showed no Collections tab:\n\(photos.debugDescription.prefix(6_000))")
            return -1
        }
        collections.tap()
        settle()
        let album = photos.buttons.matching(identifier: "bookmarks").matching(NSPredicate(format: "label == 'Recently Deleted'")).firstMatch
        let row = photos.scrollViews["bookmark-shelf-scrollView"].firstMatch
        guard album.waitForExistence(timeout: 15) else {
            XCTFail("Photos showed no Recently Deleted:\n\(photos.debugDescription.prefix(12_000))")
            return -1
        }
        for _ in 0..<6 where !photos.frame.contains(album.frame) { row.swipeLeft() }
        album.tap()
        settle()
        XCTAssertTrue(photos.staticTexts["Recently Deleted"].firstMatch.waitForExistence(timeout: 10), "Recently Deleted did not open")
        let view = photos.buttons["View Album"].firstMatch
        for _ in 0..<4 where view.waitForExistence(timeout: 5) {
            view.tap()
            let passcode = XCUIApplication(bundleIdentifier: "com.apple.springboard").secureTextFields.firstMatch
            if passcode.waitForExistence(timeout: 10) { passcode.typeText("1\n") }
            _ = view.waitForNonExistence(timeout: 15)
        }
        let picture = photos.images.matching(identifier: "PXGGridLayout-Info")
        _ = picture.firstMatch.waitForExistence(timeout: 10)
        saveScreenshot(named: name)
        if picture.count == 0 { print("RECENTLY DELETED | \(name) | shows:\n\(photos.staticTexts.allElementsBoundByIndex.map(\.label))\n\(photos.images.allElementsBoundByIndex.map { "\($0.identifier) \($0.label)" })") }
        print("RECENTLY DELETED | \(name) | \(picture.allElementsBoundByIndex.map(\.label))")
        let count = picture.count
        if count > 0 { act(photos, picture) }
        return count
    }

    @MainActor
    func testJPEGXLAlbumSwitchOffByDefaultFilesSavedJPEGXL() throws {
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication()
        app.resetAuthorizationStatus(for: .photos)
        app.configureJXLTest(["-JXLResetPreferences", "-UITestMode"])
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

        try insertExternalSavedJPEGFromTestRunner(index: 3)
        let convertApp = XCUIApplication()
        convertApp.configureJXLTest(["-UITestMode", "-UITestAutoSimulateBackgroundArrival"])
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
        cleanup.configureJXLTest(["-JXLResetPreferences", "-UITestMode"])
        cleanup.launch()
        cleanup.terminate()
        completedCleanly = true
    }

    @MainActor
    private func waitForValue(_ element: XCUIElement, _ value: String, timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if element.value as? String == value { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        return false
    }

    @MainActor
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

    @MainActor
    private func ensureRunnerPhotoReadAuthorization() throws {
        if PHPhotoLibrary.authorizationStatus(for: .readWrite) == .authorized { return }
        let resolvedBox = JXLUITestMutexBox<PHAuthorizationStatus?>(nil)
        let deadline = Date().addingTimeInterval(90)
        var next = Date()
        while resolvedBox.withLock({ $0 == nil }) && Date() < deadline {
            if Date() >= next {
                PHPhotoLibrary.requestAuthorization(for: .readWrite) { @Sendable status in
                    resolvedBox.withLock { $0 = status }
                }
                next = Date().addingTimeInterval(20)
            }
            _ = Self.tapPhotosPermissionAllowIfPresent()
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        Self.waitForPhotosPermissionPromptDismissal(timeout: 4)
        let status = resolvedBox.withLock({ $0 }) ?? PHPhotoLibrary.authorizationStatus(for: .readWrite)
        XCTAssertEqual(status, .authorized, "UI test runner needs full Photos access to read the JPEG XL album")
    }

    @MainActor
    func testOwedRuleCameraRemainsParkedInLibraryAndTabs() throws {
        XCUIDevice.shared.orientation = .portrait

        let app = XCUIApplication()
        app.configureJXLTest(["-JXLResetPreferences", "-UITestMode"])
        app.launch()

        let choosePhotos = app.buttons["Choose Photos"].firstMatch
        XCTAssertTrue(choosePhotos.waitForExistence(timeout: 25), "Library Choose Photos button did not appear")
        XCTAssertTrue(app.buttons["Open Files"].firstMatch.waitForExistence(timeout: 5), "Library Open Files button did not appear")

        XCTAssertFalse(app.buttons["Camera"].exists, "JPEG XL camera must stay parked")
        XCTAssertFalse(app.buttons["Take Photo"].exists, "Library must not expose a standalone JPEG XL camera")
        XCTAssertFalse(app.buttons["jxl-camera"].exists, "No standalone jxl-camera control may exist")

        if UIDevice.current.userInterfaceIdiom == .phone {
            let tabBar = app.tabBars.firstMatch
            XCTAssertTrue(tabBar.waitForExistence(timeout: 5))
            XCTAssertEqual(tabBar.buttons.count, 4, "iPhone tab bar must carry only Library, Animated, Scene, and Glitch")
            XCTAssertFalse(tabBar.buttons["Camera"].exists)
        }

        app.terminate()
        completedCleanly = true
    }


    @MainActor
    private func insertExternalSavedJPEGFromTestRunner(index: Int) throws {
        try ensureRunnerPhotoAddAuthorization()
        let sampleURL = try makeRunnerExternalSavedJPEG(index: index)
        defer { try? FileManager.default.removeItem(at: sampleURL) }

        let outcomeBox = JXLUITestMutexBox<(finished: Bool, saveError: (any Error)?)>((false, nil))
        PHPhotoLibrary.shared().performChanges({ @Sendable () in
            let creation = PHAssetCreationRequest.forAsset()
            let resOptions = PHAssetResourceCreationOptions()
            resOptions.uniformTypeIdentifier = UTType.jpeg.identifier
            resOptions.originalFilename = sampleURL.lastPathComponent
            resOptions.shouldMoveFile = false
            creation.addResource(with: .photo, fileURL: sampleURL, options: resOptions)
        }, completionHandler: { @Sendable success, error in
            outcomeBox.withLock { state in
                if !success && error == nil {
                    state.saveError = NSError(
                        domain: "JPEGXLAutoConversionUITests",
                        code: 1,
                        userInfo: [NSLocalizedDescriptionKey: "PhotoKit performChanges returned false"]
                    )
                } else {
                    state.saveError = error
                }
                state.finished = true
            }
        })

        let deadline = Date().addingTimeInterval(20)
        while !outcomeBox.withLock({ $0.finished }) && Date() < deadline {
            _ = Self.tapPhotosPermissionAllowIfPresent()
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        let finished = outcomeBox.withLock { $0.finished }
        let saveError = outcomeBox.withLock { $0.saveError }
        XCTAssertTrue(finished, "Timed out inserting external saved JPEG from UI test runner")
        if let saveError {
            throw saveError
        }
        Self.waitForPhotosPermissionPromptDismissal(timeout: 4)
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))
    }

    @MainActor
    private func ensureRunnerPhotoAddAuthorization() throws {
        let current = PHPhotoLibrary.authorizationStatus(for: .addOnly)
        if current == .authorized || current == .limited {
            return
        }
        let resolvedBox = JXLUITestMutexBox<PHAuthorizationStatus?>(nil)
        PHPhotoLibrary.requestAuthorization(for: .addOnly) { @Sendable status in
            resolvedBox.withLock { $0 = status }
        }
        let deadline = Date().addingTimeInterval(15)
        while resolvedBox.withLock({ $0 == nil }) && Date() < deadline {
            _ = Self.tapPhotosPermissionAllowIfPresent()
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        Self.waitForPhotosPermissionPromptDismissal(timeout: 4)
        let finalStatus = resolvedBox.withLock({ $0 }) ?? PHPhotoLibrary.authorizationStatus(for: .addOnly)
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


    @MainActor
    private static let fullAccessPredicate = NSPredicate(
        format: "(label CONTAINS[c] 'Full Access' OR label CONTAINS[c] 'All Photos') AND NOT (label CONTAINS[c] 'Don')"
    )
    @MainActor
    private static let dontAllowPredicate = NSPredicate(
        format: "label CONTAINS[c] 'Don' AND label CONTAINS[c] 'Allow'"
    )
    @MainActor
    private static let limitOrSelectPredicate = NSPredicate(
        format: "label CONTAINS[c] 'Limit Access' OR label CONTAINS[c] 'Select Photos'"
    )
    @MainActor
    private static let deletePredicate = NSPredicate(
        format: "label CONTAINS[c] 'Delete'"
    )
    @MainActor
    private static let declineDeletePredicate = NSPredicate(
        format: "(label CONTAINS[c] 'Don' AND label CONTAINS[c] 'Allow') OR label CONTAINS[c] 'Cancel'"
    )

    @MainActor
    private static func tapElement(_ element: XCUIElement) {
        if element.isHittable {
            element.tap()
        } else {
            element.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        }
    }

    @MainActor
    private static func firstMatchingButton(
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

    @MainActor
    private static func findPhotosPermissionAllowButton(
        in container: XCUIElement,
        isRootSpringBoard: Bool
    ) -> XCUIElement? {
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

    @MainActor
    private static func currentPhotosPermissionAllowButton() -> XCUIElement? {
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

    @MainActor
    private static func hasSpringBoardPhotosPermissionPrompt() -> Bool {
        currentPhotosPermissionAllowButton() != nil
    }

    @MainActor
    @discardableResult
    private static func tapPhotosPermissionAllowIfPresent() -> Bool {
        guard currentPhotosPermissionAllowButton() != nil else {
            return false
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        guard let settledButton = currentPhotosPermissionAllowButton() else {
            return true
        }
        tapElement(settledButton)
        return true
    }

    @MainActor
    private static func waitForPhotosPermissionPromptDismissal(timeout: TimeInterval) {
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

    @MainActor
    @discardableResult
    private func acceptPhotosPermissionPrompt(timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if Self.tapPhotosPermissionAllowIfPresent() {
                Self.waitForPhotosPermissionPromptDismissal(timeout: 6)
                RunLoop.current.run(until: Date().addingTimeInterval(0.25))
                return true
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        return false
    }

    @MainActor
    private func waitForSpringBoardDeletePrompt(timeout: TimeInterval) -> SpringBoardPromptTarget? {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if Self.tapPhotosPermissionAllowIfPresent() {
                Self.waitForPhotosPermissionPromptDismissal(timeout: 4)
                continue
            }
            if let target = Self.currentSpringBoardDeleteContainer() {
                RunLoop.current.run(until: Date().addingTimeInterval(0.25))
                return Self.currentSpringBoardDeleteContainer() ?? target
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        return nil
    }

    @MainActor
    private static func hasSpringBoardDeletePrompt() -> Bool {
        currentSpringBoardDeleteContainer() != nil
    }

    @MainActor
    private static func currentSpringBoardDeleteContainer() -> SpringBoardPromptTarget? {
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

    @MainActor
    private static func dismissAnyLingeringSpringBoardPrompts() {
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

    @MainActor
    private static func tapDeclineOnSpringBoardPrompt(_ prompt: SpringBoardPromptTarget) {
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

    @MainActor
    private func tapDeleteOnSpringBoardPrompt(_ prompt: SpringBoardPromptTarget) {
        let confirmedNonPasscode = !prompt.isRootSpringBoard
            || prompt.container.buttons.matching(Self.dontAllowPredicate).firstMatch.exists
        if let hittableDelete = Self.firstMatchingButton(
            in: prompt.container.buttons.matching(Self.deletePredicate),
            requireHittable: true
        ) {
            Self.tapElement(hittableDelete)
        } else if confirmedNonPasscode {
            let exact = prompt.container.buttons["Delete"].firstMatch
            if exact.exists {
                Self.tapElement(exact)
            } else if let match = Self.firstMatchingButton(
                in: prompt.container.buttons.matching(Self.deletePredicate),
                requireHittable: false
            ) {
                Self.tapElement(match)
            } else if !prompt.isRootSpringBoard {
                Self.tapElement(prompt.container.buttons.element(boundBy: 1))
            }
        }
        Self.waitForDeletePromptDismissal(retryingDecline: false, timeout: 5)
    }

    @MainActor
    private static func waitForDeletePromptDismissal(retryingDecline: Bool, timeout: TimeInterval) {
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

    @MainActor
    private func scrollIntoViewIfNeeded(_ element: XCUIElement, in scrollView: XCUIElement, above bottomBar: XCUIElement?) {
        var attempts = 0
        while attempts < 5 {
            let blockedByBottomBar = bottomBar.map { $0.exists && element.frame.maxY > $0.frame.minY } ?? false
            guard !element.exists || !element.isHittable || blockedByBottomBar else { break }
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

    @MainActor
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
        func settle() {
            let end = Date().addingTimeInterval(5)
            while (toggle.value as? String) != target && !Self.hasSpringBoardPhotosPermissionPrompt() && Date() < end {
                RunLoop.current.run(until: Date().addingTimeInterval(0.2))
            }
        }
        settle()
        if (toggle.value as? String) != target && !Self.hasSpringBoardPhotosPermissionPrompt() {
            toggle.tap()
            settle()
        }
        XCTAssertEqual(toggle.value as? String, target, "Toggle \(toggle.identifier) did not reach \(target)")
    }

    @MainActor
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

    @MainActor
    private func saveScreenshot(named name: String) {
        jxlDismissAppleKeyboardTipIfPresent()
        let shot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
