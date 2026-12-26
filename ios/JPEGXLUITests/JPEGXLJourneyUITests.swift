// SPDX-License-Identifier: MIT
import Foundation
import Photos
import Synchronization
import UniformTypeIdentifiers
import XCTest

struct JourneyStopped: Error, Sendable {
    let step: String
}

final class JPEGXLJourneyUITests: XCTestCase {
    @MainActor private var springboard: XCUIApplication {
        XCUIApplication(bundleIdentifier: "com.apple.springboard")
    }
    private let stepNumberState = Mutex(0)

    override func setUpWithError() throws {
        continueAfterFailure = false
        stepNumberState.withLock { $0 = 0 }
    }

    @MainActor
    private func seedDevicePhotos(app: XCUIApplication) throws {
        let bundle = Bundle(for: Self.self)
        let urls = (1...3).compactMap { bundle.url(forResource: "pano-0\($0)", withExtension: "jpg", subdirectory: "PanoramaSample") }
        try require(urls.count == 3, "the UI test bundle has no PanoramaSample photos", app: app)
        let statusBox = JXLUITestMutexBox<PHAuthorizationStatus?>(nil)
        PHPhotoLibrary.requestAuthorization(for: .addOnly) { @Sendable result in
            statusBox.withLock { $0 = result }
        }
        try runUntil(30, "seeding: Photos access for the test runner", app: app) {
            self.tapSpringboardAllow()
            return statusBox.withLock { $0 != nil }
        }
        let status = statusBox.withLock { $0 }
        try require(status == .authorized || status == .limited, "seeding: Photos access refused (\(status?.rawValue ?? -1))", app: app)
        let outcomeBox = JXLUITestMutexBox<(done: Bool, failure: (any Error)?)>((false, nil))
        PHPhotoLibrary.shared().performChanges({ @Sendable () in
            for url in urls {
                let options = PHAssetResourceCreationOptions()
                options.uniformTypeIdentifier = UTType.jpeg.identifier
                options.originalFilename = url.lastPathComponent
                PHAssetCreationRequest.forAsset().addResource(with: .photo, fileURL: url, options: options)
            }
        }, completionHandler: { @Sendable success, error in
            outcomeBox.withLock { state in
                state.failure = success ? nil : (error ?? JourneyStopped(step: "seeding"))
                state.done = true
            }
        })
        try runUntil(60, "seeding: Photos did not take the three photos", app: app) { outcomeBox.withLock { $0.done } }
        let failure = outcomeBox.withLock { $0.failure }
        try require(failure == nil, "seeding: \(failure.map { String(describing: $0) } ?? "")", app: app)
    }

    @MainActor
    private func tapSpringboardAllow() {
        let allow = springboard.alerts.buttons.matching(
            NSPredicate(format: "label CONTAINS[c] 'Allow' AND NOT (label CONTAINS[c] 'Don')")
        ).firstMatch
        if allow.exists { allow.tap() }
    }

    @MainActor
    private func press(_ element: XCUIElement) {
        if element.isHittable {
            element.tap()
        } else {
            element.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        }
    }

    @MainActor
    private func runUntil(_ timeout: TimeInterval, _ message: String, app: XCUIApplication, _ condition: () -> Bool) throws {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition() && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.3)) }
        try require(condition(), message, app: app)
    }

    @MainActor
    func testRealJourneyThroughTheSystem() throws {
        let app = XCUIApplication()
        app.launchEnvironment["OS_ACTIVITY_DT_MODE"] = "NO"
        #if !targetEnvironment(simulator)
        try seedDevicePhotos(app: app)
        #endif
        app.launch()
        let choosePhotos = app.buttons["Choose Photos"].firstMatch
        try require(choosePhotos.waitForExistence(timeout: 60), "cold launch: Choose Photos never appeared", app: app)
        try require(!app.buttons["jxl-uitest-run-selfcheck"].exists, "Release build must not contain test-only SC button", app: app)
        try require(!app.staticTexts["jxl-uitest-status"].exists, "Release build must not contain test-only status harness", app: app)
        step("cold-launch")

        choosePhotos.tap()
        try pickPhotos(at: [0, 1], in: app)
        try convertPick(in: app)
        let brief = jxlConversionEnd(app)
        try require(brief.waitForExistence(timeout: 240), "two photos did not finish converting in the foreground", app: app)
        try requireAllConverted(count: 2, timeout: 60, "after converting in the foreground", in: app)
        step("converted-in-foreground")

        let addButton = app.buttons["jxl-add"].firstMatch
        let addFrame = XCTAttachment(string: "jxl-add frame before the first tap: \(addButton.frame)")
        addFrame.name = "journey-add-frame"
        addFrame.lifetime = .keepAlways
        add(addFrame)
        step("before-add-tap")
        addButton.tap()
        let menuChoose = app.buttons["Choose Photos"].firstMatch
        if !menuChoose.waitForExistence(timeout: 8) {
            step("add-menu-did-not-open")
            let after = XCTAttachment(string: "jxl-add frame after the lost tap: \(addButton.frame)")
            after.name = "journey-add-frame-after"
            after.lifetime = .keepAlways
            add(after)
            addButton.tap()
        }
        try require(menuChoose.waitForExistence(timeout: 10), "Add menu: Choose Photos missing after a second tap", app: app)
        menuChoose.tap()
        try pickPhotos(at: [2], in: app)
        try convertPick(in: app)
        XCUIDevice.shared.press(.home)
        sleep(4)
        app.activate()
        try require(app.wait(for: .runningForeground, timeout: 20), "the app did not come back from the background", app: app)
        step("back-from-background")
        try requireAllConverted(count: 3, timeout: 240, "after a trip to the background mid-conversion", in: app)
        let photos = app.buttons.matching(identifier: "jxl-photo")
        step("converted")

        let saveToPhotos = app.buttons["jxl-save-all-photos"].firstMatch
        try require(saveToPhotos.waitForExistence(timeout: 10), "Save All to Photos missing", app: app)
        saveToPhotos.tap()
        try allowSystemPrompt("Save to Photos", app: app)
        try require(waitForDisappearance(of: saveToPhotos, timeout: 60), "Save All to Photos still offered after saving", app: app)
        step("saved-to-photos")

        let saveZip = app.buttons["jxl-save-all-zip"].firstMatch
        try require(saveZip.waitForExistence(timeout: 10), "Save All as ZIP missing", app: app)
        saveZip.tap()
        let filesSave = app.buttons.matching(NSPredicate(format: "label IN {'Save', 'Move'}")).firstMatch
        try require(filesSave.waitForExistence(timeout: 180), "Files save dialog never appeared for the ZIP", app: app)
        step("files-save-dialog")
        press(filesSave)
        try require(waitForDisappearance(of: filesSave, timeout: 30), "Files save dialog did not close after Save", app: app)
        try require(saveZip.waitForExistence(timeout: 10) && waitUntilHittable(saveZip, timeout: 180),
                    "Files save dialog still on screen after the ZIP was written", app: app)
        step("saved-zip")

        photos.firstMatch.tap()
        let share = app.buttons["Share"].firstMatch
        try require(share.waitForExistence(timeout: 30), "photo screen: Share missing", app: app)
        share.tap()
        let saveToFiles = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label == 'Save to Files'")).firstMatch
        let viewMore = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'View More'")).firstMatch
        let shareDeadline = Date().addingTimeInterval(40)
        while !saveToFiles.exists, Date() < shareDeadline {
            if viewMore.exists, viewMore.isHittable { press(viewMore) }
            _ = saveToFiles.waitForExistence(timeout: 3)
        }
        try require(saveToFiles.exists, "share sheet: Save to Files missing", app: app)
        step("share-sheet")
        press(saveToFiles)
        let shareSave = app.buttons.matching(NSPredicate(format: "label IN {'Save', 'Move'}")).firstMatch
        try require(shareSave.waitForExistence(timeout: 30), "share sheet: Files save dialog never appeared", app: app)
        press(shareSave)
        try require(waitForDisappearance(of: shareSave, timeout: 30), "share sheet: Files dialog did not close", app: app)
        step("shared-to-files")

        app.terminate()
        app.launch()
        let relaunchedPhotos = app.buttons.matching(identifier: "jxl-photo")
        try require(relaunchedPhotos.firstMatch.waitForExistence(timeout: 60), "after relaunch the library is empty", app: app)
        try require(relaunchedPhotos.count >= 3, "after relaunch the library shows \(relaunchedPhotos.count) of 3 photos", app: app)
        step("relaunched")
        sleep(15)
        step("relaunched-after-15-s")
    }


    @MainActor
    private func step(_ name: String) {
        let currentStep = stepNumberState.withLock { number in
            number += 1
            return number
        }
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = String(format: "journey-%02d-%@", currentStep, name)
        shot.lifetime = .keepAlways
        add(shot)
    }

    @MainActor
    private func require(_ condition: Bool, _ message: String, app: XCUIApplication) throws {
        guard !condition else { return }
        step("failed")
        for (name, target) in [("app", app), ("springboard", springboard)] {
            let tree = XCTAttachment(string: target.debugDescription)
            tree.name = "journey-tree-\(name)"
            tree.lifetime = .keepAlways
            add(tree)
        }
        let appTree = app.debugDescription
        XCTFail("\(message)\n-- app tree (first 3000 characters):\n\(appTree.prefix(3000))")
        throw JourneyStopped(step: message)
    }

    @MainActor
    private func allowSystemPrompt(_ context: String, app: XCUIApplication) throws {
        let alert = springboard.alerts.firstMatch
        guard alert.waitForExistence(timeout: 20) else {
            try require(false, "\(context): no system permission prompt appeared", app: app)
            return
        }
        step("system-prompt")
        let allow = alert.buttons.matching(
            NSPredicate(format: "label CONTAINS[c] 'Allow' AND NOT (label CONTAINS[c] 'Don')")
        ).firstMatch
        try require(allow.exists, "\(context): the prompt has no Allow choice", app: app)
        allow.tap()
        _ = waitForDisappearance(of: alert, timeout: 10)
    }

    @MainActor
    private func pickPhotos(at positions: [Int], in app: XCUIApplication) throws {
        let cells = app.images.matching(identifier: "PXGGridLayout-Info")
        let tryAgain = app.buttons["Try Again"].firstMatch
        if !cells.firstMatch.waitForExistence(timeout: 30), tryAgain.exists {
            step("photos-picker-unable-to-load")
            press(tryAgain)
        }
        try require(cells.firstMatch.waitForExistence(timeout: 60), "Photos picker: no photo shown", app: app)
        try require(cells.count > positions.max() ?? 0, "Photos picker: \(cells.count) photos shown, 3 seeded", app: app)
        step("photos-picker")
        for position in positions {
            cells.element(boundBy: position).coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        }
        let done = app.navigationBars["Photos"].buttons["Done"].firstMatch
        try require(done.waitForExistence(timeout: 10), "Photos picker: no Done button", app: app)
        try require(waitFor(done, "isEnabled == true", timeout: 10), "Photos picker: Done stayed disabled after choosing", app: app)
        step("photos-picked")
        press(done)
        _ = done.waitForNonExistence(timeout: 60)
    }

    @MainActor
    private func convertPick(in app: XCUIApplication) throws {
        let convert = app.buttons["jxl-convert"].firstMatch
        try require(convert.waitForExistence(timeout: 30), "convert sheet never appeared after the pick", app: app)
        step("convert-sheet")
        convert.tap()
        if app.switches["jxl-large-photo-toggle"].firstMatch.waitForExistence(timeout: 10) {
            step("large-image-sheet")
            app.buttons["Continue"].firstMatch.tap()
        }
    }

    @MainActor
    private func requireAllConverted(count: Int, timeout: TimeInterval, _ context: String, in app: XCUIApplication) throws {
        let photos = app.buttons.matching(identifier: "jxl-photo")
        let deadline = Date().addingTimeInterval(timeout)
        var states: [String] = []
        repeat {
            states = (0..<photos.count).map { "\(photos.element(boundBy: $0).value as? String ?? "?")" }
            let busy = states.contains { $0.contains("Converting") || $0.contains("Waiting") }
            if states.count >= count && !busy { return }
            sleep(2)
        } while Date() < deadline
        try require(false, "\(context): photo states after \(Int(timeout)) s: \(states)", app: app)
    }

    @MainActor
    private func waitFor(_ element: XCUIElement, _ predicate: String, timeout: TimeInterval) -> Bool {
        let met = XCTNSPredicateExpectation(predicate: NSPredicate(format: predicate), object: element)
        return XCTWaiter.wait(for: [met], timeout: timeout) == .completed
    }

    @MainActor
    private func waitUntilHittable(_ element: XCUIElement, timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if element.exists && element.isHittable { return true }
            usleep(300_000)
        }
        return element.exists && element.isHittable
    }

    @MainActor
    private func waitForDisappearance(of element: XCUIElement, timeout: TimeInterval) -> Bool {
        let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: element)
        return XCTWaiter.wait(for: [gone], timeout: timeout) == .completed
    }
}
