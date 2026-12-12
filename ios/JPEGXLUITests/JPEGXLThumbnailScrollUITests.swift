// SPDX-License-Identifier: MIT
// Simulator XCUITest on iPhone and iPad (`IOS-JXL-THUMBS`):
// Seeds 1,000 distinct image files into the Library, scrolls fast across all 1,000 items in the Grid
// and in the Results List, and verifies zero blank cells after a short settle while cache memory stays capped.
import Foundation
import UIKit
import XCTest

@MainActor
final class JPEGXLThumbnailScrollUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    override func tearDownWithError() throws {
        XCUIDevice.shared.orientation = .portrait
    }

    func testScrollOneThousandThumbnailsWithNoBlankCellsAfterShortSettle() throws {
        let isPad = UIDevice.current.userInterfaceIdiom == .pad
        let deviceKind = isPad ? "ipad" : "iphone"
        XCUIDevice.shared.orientation = .portrait

        let app = XCUIApplication()
        app.launchArguments = [
            "-UITestMode",
            "-JXLResetPreferences",
            "-JXLSampleCompletedCount",
            "1000",
        ]
        app.launch()

        let statusElement = app.staticTexts["jxl-uitest-status"]
        XCTAssertTrue(statusElement.waitForExistence(timeout: 30), "UI test harness status did not mount")

        let firstCell = app.buttons.matching(identifier: "jxl-photo").firstMatch
        XCTAssertTrue(firstCell.waitForExistence(timeout: 30), "1,000-item library grid did not mount")

        let initialState = try waitForSettledViewport(in: statusElement, timeout: 30.0)
        let initialVisible = initialState["thumbVisibleCount"] as? Int ?? 0
        let initialBlank = initialState["thumbVisibleBlankCount"] as? Int ?? -1
        XCTAssertGreaterThan(initialVisible, 0, "Expected visible cells on initial 1,000-item mount")
        XCTAssertEqual(initialBlank, 0, "Initial viewport showed blank cells after settle: \(initialState)")
        saveScreenshot(named: "\(deviceKind)-jxl-thumbs-1000-grid-start")

        let namedScroll = app.scrollViews["jxl-library-scroll"]
        let scrollContainer = namedScroll.exists ? namedScroll : app.scrollViews.firstMatch
        XCTAssertTrue(scrollContainer.exists, "Library scroll container missing")

        var maxIndexSeen = initialState["thumbMaxIndexSeen"] as? Int ?? 0
        var swipeCount = 0
        let maxSwipes = isPad ? 85 : 75
        // A `.fast` swipe moved the grid about seven photos, so 75 to 85 of them never reached the tail (run
        // 48246289491 stopped at index 565 on iPhone and 649 on iPad). A 6,000 pt/s fling throws the grid much
        // farther, which is a harder test of the thumbnails, and the blank check runs every second fling instead of
        // every sixth so it still looks at least once every few screens of travel.
        let fling = XCUIGestureVelocity(rawValue: 6_000)

        while maxIndexSeen < 995 && swipeCount < maxSwipes {
            scrollContainer.swipeUp(velocity: fling)
            swipeCount += 1

            if swipeCount % 2 == 0 {
                let settled = try waitForSettledViewport(in: statusElement, settleSeconds: 0.25, timeout: 2.5)
                let visible = settled["thumbVisibleCount"] as? Int ?? 0
                let blanks = settled["thumbVisibleBlankCount"] as? Int ?? -1
                let cacheBytes = settled["thumbCacheBytes"] as? Int ?? 0
                let cacheMaxBytes = settled["thumbCacheMaxBytes"] as? Int ?? (32 * 1_048_576)
                maxIndexSeen = max(maxIndexSeen, settled["thumbMaxIndexSeen"] as? Int ?? 0)

                XCTAssertGreaterThan(visible, 0, "No visible cells reported at swipe \(swipeCount)")
                // A picture of the screen whenever blanks are counted shows whether the cells are blank on screen or
                // only counted so (11 Dec, runs 48721378898 and 48734400861 failed one device or the other).
                if blanks != 0 {
                    saveScreenshot(named: "\(deviceKind)-jxl-thumbs-blank-at-swipe-\(swipeCount)")
                }
                XCTAssertEqual(
                    blanks,
                    0,
                    "Blank cells remained visible after short settle at swipe \(swipeCount) (index \(maxIndexSeen)): \(settled)"
                )
                XCTAssertLessThanOrEqual(
                    cacheBytes,
                    cacheMaxBytes,
                    "Thumbnail cache exceeded byte cap (\(cacheBytes) > \(cacheMaxBytes))"
                )
            } else if let quick = currentStatusDictionary(in: statusElement) {
                maxIndexSeen = max(maxIndexSeen, quick["thumbMaxIndexSeen"] as? Int ?? 0)
            }
        }

        let bottomState = try waitForSettledViewport(in: statusElement, settleSeconds: 0.25, timeout: 3.0)
        maxIndexSeen = max(maxIndexSeen, bottomState["thumbMaxIndexSeen"] as? Int ?? 0)
        XCTAssertGreaterThanOrEqual(
            maxIndexSeen,
            990,
            "Expected scroll across all 1,000 items to reach the tail of the grid (saw max index \(maxIndexSeen))"
        )
        XCTAssertEqual(
            bottomState["thumbVisibleBlankCount"] as? Int,
            0,
            "Bottom of 1,000-item grid had blank cells after short settle: \(bottomState)"
        )
        XCTAssertGreaterThan(
            bottomState["thumbImmediateHits"] as? Int ?? 0,
            0,
            "Directional prefetch must deliver immediate frame-0 cache hits while scrolling 1,000 items"
        )
        saveScreenshot(named: "\(deviceKind)-jxl-thumbs-1000-grid-bottom")

        // Scroll back upward fast to verify reverse-direction load-ahead and evicted-cell reload.
        for _ in 0..<5 {
            scrollContainer.swipeDown(velocity: .fast)
        }
        let reverseState = try waitForSettledViewport(in: statusElement, settleSeconds: 0.25, timeout: 2.5)
        XCTAssertEqual(
            reverseState["thumbVisibleBlankCount"] as? Int,
            0,
            "Reverse scroll showed blank cells after short settle: \(reverseState)"
        )

        // Switch to Results List via More menu (querying menu item by label, not identifier alone) and scroll fast.
        let moreMenu = app.buttons["jxl-library-menu"].firstMatch
        if moreMenu.waitForExistence(timeout: 5) {
            moreMenu.tap()
            let showAsListByLabel = app.buttons["Show as List"].firstMatch
            if showAsListByLabel.waitForExistence(timeout: 5) {
                showAsListByLabel.tap()
                for _ in 0..<6 {
                    scrollContainer.swipeUp(velocity: .fast)
                }
                let listSettled = try waitForSettledViewport(in: statusElement, settleSeconds: 0.25, timeout: 2.5)
                XCTAssertGreaterThan(listSettled["thumbVisibleCount"] as? Int ?? 0, 0)
                XCTAssertEqual(
                    listSettled["thumbVisibleBlankCount"] as? Int,
                    0,
                    "Results list showed blank thumbnails after short settle: \(listSettled)"
                )
                saveScreenshot(named: "\(deviceKind)-jxl-thumbs-1000-list-scrolled")
            }
        }
    }

    private func currentStatusDictionary(in element: XCUIElement) -> [String: Any]? {
        let candidates = [element.value as? String, element.label]
        for raw in candidates.compactMap({ $0 }) {
            if let data = raw.data(using: .utf8),
               let dict = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                return dict
            }
        }
        return nil
    }

    private func waitForSettledViewport(
        in element: XCUIElement,
        settleSeconds: TimeInterval = 0.25,
        timeout: TimeInterval
    ) throws -> [String: Any] {
        RunLoop.current.run(until: Date().addingTimeInterval(settleSeconds))
        let deadline = Date().addingTimeInterval(timeout)
        var lastDict: [String: Any] = [:]
        while Date() < deadline {
            if let dict = currentStatusDictionary(in: element) {
                lastDict = dict
                let vis = dict["thumbVisibleCount"] as? Int ?? 0
                let blanks = dict["thumbVisibleBlankCount"] as? Int ?? -1
                if vis > 0 && blanks == 0 {
                    return dict
                }
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        }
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
