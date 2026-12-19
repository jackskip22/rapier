import UIKit
import XCTest

@MainActor
final class WatercolorJourneyUITests: XCTestCase {
    struct JourneyStopped: Error {}

    private let app = XCUIApplication()
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    private var stepNumber = 0

    override func setUpWithError() throws {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        app.launchEnvironment["OS_ACTIVITY_DT_MODE"] = "NO"
    }

    func testRealSystemJourney() throws {
        app.launch()
        try waitForStudio("cold launch")
        step("cold-launch")

        let undo = app.buttons["wc-undo"].firstMatch
        try paintStroke()
        #if targetEnvironment(simulator)
        if !waitUntil(15, condition: { undo.exists && undo.isEnabled }) { step("no-webgpu-nothing-painted") }
        #else
        try require(waitUntil(30) { undo.exists && undo.isEnabled }, "stroke: Undo did not become available")
        #endif
        step("painted")

        try documentMenu("Save")
        let layers = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@ AND identifier != %@", "Layers (", "wc-layers")).firstMatch
        if layers.waitForExistence(timeout: 5) { press(layers) }
        let filesSave = filesConfirm()
        try require(filesSave.waitForExistence(timeout: 30), "Save: the Files sheet did not open")
        let nameField = app.textFields.firstMatch
        let offered = nameField.exists ? ((nameField.value as? String) ?? "") : ""
        let savedName = offered.isEmpty ? "Painting" : (offered.components(separatedBy: ".").first ?? "Painting")
        try browseToLocalFiles()
        step("save-sheet")
        press(filesSave)
        let saveReplace = app.buttons.matching(NSPredicate(format: "label == 'Replace'")).firstMatch
        if saveReplace.waitForExistence(timeout: 3) { press(saveReplace) }
        if !waitUntil(20, condition: { !filesSave.exists }) && filesSave.exists {
            press(filesSave)
            if saveReplace.waitForExistence(timeout: 3) { press(saveReplace) }
        }
        try require(waitUntil(70) { !filesSave.exists }, "Save: the Files sheet did not close")
        step("saved")

        try documentMenu("Share")
        let saveToFiles = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Save to Files'")).firstMatch
        let viewMore = app.cells.matching(NSPredicate(format: "label == 'View More'")).firstMatch
        let shareSheet = app.otherElements["ActivityListView"].firstMatch
        if !shareSheet.waitForExistence(timeout: 20) && !saveToFiles.exists {
            step("share-png-showed-nothing")
            try documentSubmenu("Share format", item: "SVG")
            if !shareSheet.waitForExistence(timeout: 20) && !saveToFiles.exists { step("share-svg-showed-nothing") }
        }
        if !saveToFiles.waitForExistence(timeout: 15), viewMore.exists { press(viewMore) }
        try require(saveToFiles.waitForExistence(timeout: 30), "Share: the share sheet has no Save to Files")
        step("share-sheet")
        let actions = app.collectionViews["activityCollectionView"].firstMatch
        for _ in 0..<6 where !saveToFiles.isHittable && actions.exists { actions.swipeUp() }
        press(saveToFiles)
        let shareSave = filesConfirm()
        try require(shareSave.waitForExistence(timeout: 30), "Share: the Files sheet did not open")
        try browseToLocalFiles()
        press(shareSave)
        let replace = app.buttons.matching(NSPredicate(format: "label == 'Replace' OR label == 'Keep Both'")).firstMatch
        if replace.waitForExistence(timeout: 3) { press(replace) }
        try require(waitUntil(90) { !shareSave.exists }, "Share: the Files sheet did not close")
        step("shared-to-files")
        if !waitUntil(30, condition: { !shareSheet.exists }) {
            step("share-popover-still-open")
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5)).tap()
        }
        try require(waitUntil(15) { !shareSheet.exists }, "Share: the share sheet did not close")

        try documentMenu("New")
        try require(waitUntil(30) { undo.exists && !undo.isEnabled }, "New: Undo still available on a new painting")
        try verifyPaintingScreen("New")
        step("new-painting")

        try documentMenu("Open")
        let saved = app.cells.matching(
            NSPredicate(format: "(identifier BEGINSWITH %@ AND identifier CONTAINS[c] 'ora') OR identifier BEGINSWITH[c] %@ OR label ==[c] %@",
                        savedName + ",", savedName + ".ora", savedName + ".ora")
        ).firstMatch
        try browseToLocalFiles(finding: saved)
        step("open-sheet")
        saved.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).tap()
        let openButton = app.buttons["Open"].firstMatch
        if openButton.waitForExistence(timeout: 3) { press(openButton) }
        try require(waitUntil(60) { !saved.exists }, "Open: the Files picker did not close")
        try waitForStudio("open")
        try verifyPaintingScreen("Open")
        try require(!noticeSaysError(),
                    "Open: \(noticeText())")
        step("opened-saved")

        app.terminate()
        app.launch()
        try waitForStudio("relaunch")
        try verifyPaintingScreen("Relaunch")
        step("relaunched")
    }


    private func waitForStudio(_ context: String) throws {
        try require(app.buttons["wc-color"].firstMatch.waitForExistence(timeout: 120), "\(context): the studio did not show")
    }

    private func verifyPaintingScreen(_ context: String) throws {
        let webView = app.webViews.firstMatch
        try require(webView.waitForExistence(timeout: 30), "\(context): no web view")
        let canvas = webView.descendants(matching: .any)
            .matching(NSPredicate(format: "label BEGINSWITH 'Draw canvas' OR label == 'Draw'"))
            .firstMatch
        try require(waitUntil(30) { canvas.exists && canvas.frame.width > 50 && canvas.frame.height > 50 },
                    "\(context): the paper is not showing")
        let editorToolbar = webView.descendants(matching: .any)
            .matching(NSPredicate(format: "label ==[c] 'text formatting'"))
            .firstMatch
        let editorButtons = webView.buttons
            .matching(NSPredicate(format: "label ==[c] 'bold' OR label ==[c] 'italic' OR label ==[c] 'underline'"))
            .firstMatch
        try require(!editorToolbar.exists && !editorButtons.exists,
                    "\(context): editor formatting toolbar is showing")
        let editorTextArea = webView.descendants(matching: .any)
            .matching(NSPredicate(format: "label ==[c] 'document editor' OR label ==[c] 'document source'"))
            .firstMatch
        try require(!webView.textViews.firstMatch.exists && !editorTextArea.exists,
                    "\(context): editor text area is showing")
        let notice = noticeText()
        let webNotice = webView.staticTexts
            .matching(NSPredicate(format: "label CONTAINS[c] 'not a painting'"))
            .firstMatch
        try require(!notice.lowercased().contains("not a painting") && !webNotice.exists,
                    "\(context): notice says Not a painting (\(notice))")
    }

    private func paintStroke() throws {
        let paper = app.webViews.firstMatch
        try require(paper.waitForExistence(timeout: 30), "stroke: no paper")
        let start = paper.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.45))
        let end = paper.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.55))
        start.press(forDuration: 0.1, thenDragTo: end)
    }

    private func documentMenu(_ item: String) throws {
        let menu = app.buttons["wc-document"].firstMatch
        try require(menu.waitForExistence(timeout: 30), "the document menu is missing")
        menu.tap()
        let entry = app.buttons.matching(NSPredicate(format: "label == %@ AND identifier != %@", item, "wc-document")).firstMatch
        try require(entry.waitForExistence(timeout: 10), "the document menu has no \(item)")
        entry.tap()
    }

    private func documentSubmenu(_ submenu: String, item: String) throws {
        let menu = app.buttons["wc-document"].firstMatch
        try require(menu.waitForExistence(timeout: 30), "the document menu is missing")
        menu.tap()
        let group = app.buttons.matching(NSPredicate(format: "label == %@ AND identifier != %@", submenu, "wc-document")).firstMatch
        if !group.waitForExistence(timeout: 2) {
            let advanced = app.buttons.matching(NSPredicate(format: "label == %@", "Advanced")).firstMatch
            if advanced.waitForExistence(timeout: 5) {
                advanced.tap()
            }
        }
        try require(group.waitForExistence(timeout: 10), "the document menu has no \(submenu)")
        group.tap()
        let entry = app.buttons.matching(NSPredicate(format: "label == %@", item)).firstMatch
        try require(entry.waitForExistence(timeout: 10), "\(submenu) has no \(item)")
        entry.tap()
    }

    private func filesConfirm() -> XCUIElement {
        app.navigationBars.buttons.matching(NSPredicate(format: "label == 'Save' OR label == 'Move'")).firstMatch
    }

    private func browseToLocalFiles(finding target: XCUIElement? = nil) throws {
        let local = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@ OR label == %@", "On My iPhone", "On My iPad")).firstMatch
        let browse = app.buttons["Browse"].firstMatch
        guard let target else {
            guard local.waitForExistence(timeout: 5) else { return }
            press(local)
            let title = app.navigationBars.staticTexts.matching(
                NSPredicate(format: "label == %@ OR label == %@", "On My iPhone", "On My iPad")).firstMatch
            _ = title.waitForExistence(timeout: 10)
            usleep(800_000)
            return
        }
        for _ in 0..<6 {
            if target.waitForExistence(timeout: 5) { return }
            if local.exists { press(local) } else if browse.exists { press(browse) }
        }
        try require(target.waitForExistence(timeout: 10), "Open: the saved painting is not in Files")
    }

    private func noticeText() -> String {
        (try? app.descendants(matching: .any)["wc-notice-message"].snapshot().label) ?? ""
    }

    private func noticeSaysError() -> Bool {
        let text = noticeText().lowercased()
        return text.contains("couldn") || text.contains("error") || text.contains("failed") || text.contains("can't") || text.contains("not a painting")
    }


    private func press(_ element: XCUIElement) {
        if element.isHittable {
            element.tap()
        } else {
            element.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        }
    }

    private func waitUntil(_ timeout: TimeInterval, condition: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if condition() { return true }
            usleep(250_000)
        }
        return condition()
    }

    private func step(_ name: String) {
        stepNumber += 1
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = String(format: "journey-%02d-%@", stepNumber, name)
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func require(_ ok: Bool, _ message: String) throws {
        guard !ok else { return }
        step("stopped")
        for (name, root) in [("app", app), ("springboard", springboard)] {
            let tree = XCTAttachment(string: root.debugDescription)
            tree.name = "journey-stopped-\(name)-tree"
            tree.lifetime = .keepAlways
            add(tree)
        }
        XCTFail(message)
        throw JourneyStopped()
    }
}
