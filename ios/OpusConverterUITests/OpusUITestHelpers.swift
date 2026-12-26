import UIKit
import XCTest

@MainActor
protocol OpusUITestHelpers: AnyObject {}

@MainActor
final class OpusCamera: NSObject {
    private let test: XCTestCase
    private var rolling: Timer?
    private var began = Date.now
    private var name = "film"

    init(_ test: XCTestCase) { self.test = test }

    func shoot(_ name: String) { keep(name, .original) }

    func roll(_ name: String = "film", every pause: TimeInterval = 0.02) {
        self.name = name
        began = .now
        let timer = Timer(timeInterval: pause, target: self, selector: #selector(frame), userInfo: nil, repeats: true)
        RunLoop.main.add(timer, forMode: .common)
        rolling = timer
    }

    func cut() { rolling?.invalidate() }

    @objc private func frame() {
        keep(name + String(format: "-%06d", Int(Date.now.timeIntervalSince(began) * 1000)), name == "film" ? .medium : .original)
    }

    private func keep(_ name: String, _ quality: XCTAttachment.ImageQuality) {
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot(), quality: quality)
        picture.name = name
        picture.lifetime = .keepAlways
        test.add(picture)
    }
}

@MainActor
extension OpusUITestHelpers where Self: XCTestCase {
    func terminateApp(_ app: XCUIApplication) {
        if app.state != .notRunning {
            XCUIDevice.shared.press(.home)
            _ = app.wait(for: .runningBackground, timeout: 5)
            app.terminate()
            _ = app.wait(for: .notRunning, timeout: 15)
            usleep(250_000)
        }
    }

    func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier == %@", id))
            .firstMatch
    }

    func waitForFile(_ app: XCUIApplication, timeout: TimeInterval = 60) -> Bool {
        element(app, "opus.sourceTitle").waitForExistence(timeout: timeout)
    }

    func openTrim(_ app: XCUIApplication) {
        let scissors = app.buttons["opus.trimLink"].firstMatch
        XCTAssertTrue(scissors.waitForExistence(timeout: 10), "The scissors did not appear")
        XCTAssertTrue(waitUntil(30) { scissors.isEnabled && scissors.isHittable }, "The file did not finish loading")
        scissors.tap()
        XCTAssertTrue(element(app, "opus.trimRail").waitForExistence(timeout: 10), "The trim sheet did not open")
        usleep(600_000)
        assertWhole(app, "opus.trimSheet", lastRow: "control.trim.play")
    }

    func assertWhole(_ app: XCUIApplication, _ sheet: String, lastRow: String) {
        let room = element(app, sheet).frame.maxY - element(app, lastRow).frame.maxY
        XCTAssertGreaterThanOrEqual(room, 16, "\(sheet) ends \(room) points below \(lastRow)")
    }

    func holdAtFivePlaces(_ app: XCUIApplication) {
        let camera = OpusCamera(self)
        let bars = element(app, "opus.trimRail"), line = element(app, "opus.seekRail"), wide = bars.frame.width
        let scale = bars.frame.height / 56, inset = 44 * scale, grip = 10 * scale / wide
        func place(_ part: CGFloat) -> CGFloat { (inset + (wide - 2 * inset) * part) / wide }
        func hold(_ rail: XCUIElement, _ from: CGFloat, _ to: CGFloat, _ name: String) {
            camera.roll("held-\(name)", every: 0.7)
            rail.coordinate(withNormalizedOffset: CGVector(dx: from, dy: 0.5)).press(
                forDuration: 0.3, thenDragTo: rail.coordinate(withNormalizedOffset: CGVector(dx: to, dy: 0.5)), withVelocity: 400, thenHoldForDuration: 3)
            camera.cut()
            usleep(500_000)
        }
        var last: CGFloat = 0
        for (index, part) in [0.1234, 0.2857, 0.5325, 0.8377].enumerated() {
            hold(bars, place(last) - grip, place(part) - grip, "\(index + 1)")
            last = part
        }
        hold(line, place(0.9155), place(0.9026), "5")
    }

    func waitUntilReady(_ app: XCUIApplication, timeout: TimeInterval = 60) {
        XCTAssertTrue(waitForFile(app, timeout: timeout), "The file did not open")
        let convert = app.buttons["control.convert"]
        XCTAssertTrue(convert.waitForExistence(timeout: timeout), "Convert did not appear")
        XCTAssertTrue(waitUntil(60) { convert.isEnabled && !self.element(app, "opus.inspectingRow").exists }, "The file did not finish loading")
    }

    func openSettings(_ app: XCUIApplication) {
        let sliders = app.buttons["opus.settingsLink"].firstMatch
        XCTAssertTrue(waitUntil(15) { sliders.exists && sliders.isEnabled && sliders.isHittable }, "The sliders are missing")
        sliders.tap()
        XCTAssertTrue(element(app, "control.format").waitForExistence(timeout: 15), "Settings did not open")
        usleep(500_000)
    }

    func openAbout(_ app: XCUIApplication) {
        openSettings(app)
        let about = app.buttons["opus.about"].firstMatch
        scrollIntoView(about, in: element(app, "opus.settingsSheet"))
        about.tap()
        XCTAssertTrue(app.buttons["opus.licenses"].firstMatch.waitForExistence(timeout: 10), "About did not open")
        usleep(500_000)
    }

    func goBack(_ app: XCUIApplication) {
        let back = app.buttons["opus.back"].firstMatch
        XCTAssertTrue(waitUntil(10) { back.exists && back.isHittable }, "The result has no way back")
        back.tap()
        XCTAssertTrue(waitForFile(app, timeout: 10), "Back did not bring the file")
    }

    func choose(_ app: XCUIApplication, _ control: String, _ label: String) {
        let menu = element(app, "control.\(control)")
        XCTAssertTrue(menu.waitForExistence(timeout: 5), "\(control) is missing")
        menu.tap()
        let choice = app.buttons[label].firstMatch
        XCTAssertTrue(choice.waitForExistence(timeout: 5), "\(label) is missing from \(control)")
        usleep(300_000)
        choice.tap()
        XCTAssertTrue(waitUntil { (menu.value as? String) == label }, "\(control) did not become \(label)")
    }

    func closeSheet(_ app: XCUIApplication, _ id: String) {
        let done = app.buttons["\(id)Done"].firstMatch
        XCTAssertTrue(waitUntil { done.exists && done.isHittable }, "\(id) has no Done")
        done.tap()
        XCTAssertTrue(waitUntil(5) { !done.exists }, "\(id) did not close")
        usleep(300_000)
    }

    func waitUntil(_ timeout: TimeInterval = 5, condition: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if condition() { return true }
            usleep(100_000)
        }
        return condition()
    }

    func openSystemSettings(_ rows: [String]) -> XCUIApplication {
        let settings = XCUIApplication(bundleIdentifier: "com.apple.Preferences")
        settings.terminate()
        settings.launch()
        for name in rows {
            let row = settings.descendants(matching: .any).matching(NSPredicate(format: "label == %@", name)).firstMatch
            for _ in 0..<8 where !(row.exists && row.isHittable) { settings.swipeUp() }
            XCTAssertTrue(row.exists, "Settings has no \(name)")
            row.tap()
            usleep(900_000)
        }
        return settings
    }

    func isSwitchOn(_ element: XCUIElement) -> Bool {
        let raw = String(describing: element.value ?? "").lowercased()
        return raw == "1" || raw == "true" || raw == "on"
    }

    func setSwitch(_ element: XCUIElement, to wantOn: Bool) {
        if isSwitchOn(element) == wantOn { return }
        if element.switches.firstMatch.exists {
            element.switches.firstMatch.tap()
        } else {
            element.tap()
        }
        if waitUntil(1.5, condition: { isSwitchOn(element) == wantOn }) { return }
        element.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.5)).tap()
    }

    func scrollIntoView(_ element: XCUIElement, in container: XCUIElement) {
        for _ in 0..<4 where !element.isHittable { container.swipeUp() }
        for _ in 0..<4 where !element.isHittable { container.swipeDown() }
    }

    @discardableResult
    func dismissKeyboardTipIfNeeded(_ app: XCUIApplication, timeout: TimeInterval = 2.5) -> Bool {
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let deadline = Date().addingTimeInterval(timeout)
        var dismissedAny = false

        while Date() < deadline {
            var tapped = false
            for root in [app, springboard] {
                let tipText = root.staticTexts.containing(
                    NSPredicate(format: "label CONTAINS[c] %@ OR label CONTAINS[c] %@", "Speed up your typing", "QuickPath")
                ).firstMatch
                let continueButton = root.buttons["Continue"].firstMatch
                let notNowButton = root.buttons["Not Now"].firstMatch

                if continueButton.exists && continueButton.isHittable {
                    continueButton.tap()
                    tapped = true
                    dismissedAny = true
                    _ = waitUntil(1.0) { !continueButton.exists }
                    break
                }
                if tipText.exists && notNowButton.exists && notNowButton.isHittable {
                    notNowButton.tap()
                    tapped = true
                    dismissedAny = true
                    _ = waitUntil(1.0) { !notNowButton.exists }
                    break
                }
            }
            if !tapped {
                if dismissedAny { break }
                if app.keyboards.keys.firstMatch.exists && app.keyboards.keys.firstMatch.isHittable {
                    break
                }
                usleep(150_000)
            }
        }
        return dismissedAny
    }

    func dismissShareSheet(
        app: XCUIApplication,
        springboard: XCUIApplication,
        saveButton: XCUIElement
    ) {
        let activityList = app.otherElements["ActivityListView"].firstMatch
        let popoverDismiss = app.otherElements["PopoverDismissRegion"].firstMatch
        let isShareDismissed: () -> Bool = {
            !activityList.exists
                && !popoverDismiss.exists
                && saveButton.exists
                && saveButton.isHittable
        }
        let outsideOffsets: [CGVector] = [
            CGVector(dx: 0.94, dy: 0.14),
            CGVector(dx: 0.05, dy: 0.14),
            CGVector(dx: 0.94, dy: 0.88),
            CGVector(dx: 0.05, dy: 0.88),
        ]

        func tapOutsidePopover(skipping usedIndex: Int?) -> Int {
            let appFrame = app.frame
            let blockedRect = activityList.exists ? activityList.frame.insetBy(dx: -24, dy: -24) : .null
            for (index, offset) in outsideOffsets.enumerated() where index != usedIndex {
                let point = CGPoint(
                    x: appFrame.minX + appFrame.width * offset.dx,
                    y: appFrame.minY + appFrame.height * offset.dy
                )
                if blockedRect.isNull || !blockedRect.contains(point) {
                    app.coordinate(withNormalizedOffset: offset).tap()
                    return index
                }
            }
            let fallbackIndex = usedIndex == 0 ? 1 : 0
            app.coordinate(withNormalizedOffset: outsideOffsets[fallbackIndex]).tap()
            return fallbackIndex
        }

        var usedOutsideIndex: Int?
        if app.buttons["Close"].firstMatch.exists && app.buttons["Close"].firstMatch.isHittable {
            app.buttons["Close"].firstMatch.tap()
        } else if springboard.buttons["Close"].firstMatch.exists && springboard.buttons["Close"].firstMatch.isHittable {
            springboard.buttons["Close"].firstMatch.tap()
        } else if popoverDismiss.exists {
            usedOutsideIndex = tapOutsidePopover(skipping: nil)
        } else if app.buttons["Cancel"].firstMatch.exists && app.buttons["Cancel"].firstMatch.isHittable {
            app.buttons["Cancel"].firstMatch.tap()
        } else {
            usedOutsideIndex = tapOutsidePopover(skipping: nil)
        }

        if !waitUntil(6, condition: isShareDismissed) {
            if app.buttons["Close"].firstMatch.exists && app.buttons["Close"].firstMatch.isHittable {
                app.buttons["Close"].firstMatch.tap()
            } else if springboard.buttons["Close"].firstMatch.exists && springboard.buttons["Close"].firstMatch.isHittable {
                springboard.buttons["Close"].firstMatch.tap()
            } else if popoverDismiss.exists {
                _ = tapOutsidePopover(skipping: usedOutsideIndex)
            } else {
                let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.35))
                let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95))
                start.press(forDuration: 0.05, thenDragTo: end)
            }
        }
    }
}
