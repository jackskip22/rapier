// SPDX-License-Identifier: MIT
import Foundation
import XCTest
@testable import OpusConverter

final class OpusFeedbackTests: XCTestCase {
    private let fixedID = "3f2b8c1e-6d4a-4b7e-9a10-5c2d8e7f1a42"

    private func decode(_ url: URL) throws -> [String: String] {
        let text = url.absoluteString
        XCTAssertTrue(text.hasPrefix("https://rapier.website/feedback#r="))
        var fragment = String(text.dropFirst("https://rapier.website/feedback#r=".count))
        XCTAssertFalse(fragment.contains("="), "no padding")
        XCTAssertFalse(fragment.contains("+") || fragment.contains("/"), "base64url alphabet")
        fragment = fragment.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while fragment.count % 4 != 0 { fragment += "=" }
        let data = try XCTUnwrap(Data(base64Encoded: fragment))
        return try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: String])
    }

    func testURLDecodesToTheReportJSON() throws {
        let report = OpusFeedbackReport(kind: .idea, message: "  Add a dark icon.  ", version: "8.5.0", id: fixedID)
        let body = try decode(try report.url())
        XCTAssertEqual(body, ["kind": "idea", "message": "Add a dark icon.", "version": "8.5.0", "source": "opus-ios", "id": fixedID])
    }

    func testPassesTheServersChecks() throws {
        let messages = ["It stops at 40 percent.", String(repeating: "a", count: 1600), "Caf\u{00E9} \u{1F4F7} \u{65E5}\u{672C}\u{8A9E}"]
        for kind in OpusFeedbackKind.allCases {
            for message in messages {
                let report = OpusFeedbackReport(kind: kind, message: message, id: OpusFeedbackReport.newID())
                let url = try report.url()
                let body = try decode(url)
                XCTAssertTrue(["bug", "idea", "other"].contains(body["kind"]))
                let text = try XCTUnwrap(body["message"])
                XCTAssertEqual(text, text.trimmingCharacters(in: .whitespacesAndNewlines))
                XCTAssertFalse(text.isEmpty)
                XCTAssertLessThanOrEqual(text.utf16.count, 1600)
                XCTAssertLessThanOrEqual(text.utf8.count, 3000)
                let version = try XCTUnwrap(body["version"])
                XCTAssertTrue(version.range(of: "^[0-9a-zA-Z.\\-]+$", options: .regularExpression) != nil)
                XCTAssertLessThanOrEqual(version.count, 40)
                let source = try XCTUnwrap(body["source"])
                XCTAssertTrue(source.range(of: "^[a-zA-Z0-9-]+$", options: .regularExpression) != nil)
                XCTAssertLessThanOrEqual(source.count, 32)
                let id = try XCTUnwrap(body["id"])
                XCTAssertTrue(id.range(of: "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
                                       options: [.regularExpression, .caseInsensitive]) != nil)
                XCTAssertLessThan(try report.json().count, 3800)
            }
        }
    }

    func testLimitsMatchTheServer() throws {
        XCTAssertNoThrow(try OpusFeedbackReport(kind: .bug, message: String(repeating: "a", count: 1600)).url())
        XCTAssertThrowsError(try OpusFeedbackReport(kind: .bug, message: String(repeating: "a", count: 1601)).url()) {
            XCTAssertEqual($0 as? OpusFeedbackError, .tooLong)
        }
        XCTAssertThrowsError(try OpusFeedbackReport(kind: .bug, message: String(repeating: "\u{65E5}", count: 1001)).url()) {
            XCTAssertEqual($0 as? OpusFeedbackError, .tooLong)
        }
        XCTAssertThrowsError(try OpusFeedbackReport(kind: .bug, message: " \n ").url()) {
            XCTAssertEqual($0 as? OpusFeedbackError, .empty)
        }
        XCTAssertTrue(OpusFeedbackReport.isAcceptable("Works."))
        XCTAssertFalse(OpusFeedbackReport.isAcceptable("   "))
        XCTAssertFalse(OpusFeedbackReport.isAcceptable(String(repeating: "a", count: 1601)))
    }

    func testVersionIsCleanedAndNeverEmpty() {
        XCTAssertEqual(OpusFeedbackReport.cleanVersion("8.5.0"), "8.5.0")
        XCTAssertEqual(OpusFeedbackReport.cleanVersion("8.5.0 (3)"), "8.5.03")
        XCTAssertEqual(OpusFeedbackReport.cleanVersion(""), "0")
        XCTAssertEqual(OpusFeedbackReport.cleanVersion(String(repeating: "1", count: 60)).count, 40)
    }

    func testEachDraftGetsItsOwnIDAndARetryKeepsIt() throws {
        XCTAssertNotEqual(OpusFeedbackReport.newID(), OpusFeedbackReport.newID())
        let first = OpusFeedbackReport(kind: .bug, message: "Same draft", version: "8.5.0", id: fixedID)
        let again = OpusFeedbackReport(kind: .bug, message: "Same draft", version: "8.5.0", id: fixedID)
        XCTAssertEqual(try first.url(), try again.url())
    }

    func testTheAppSendsItsOwnSourceAndTheBundlesVersion() throws {
        let report = OpusFeedbackReport(kind: .other, message: "Hello")
        let body = try decode(try report.url())
        XCTAssertEqual(body["source"], "opus-ios")
        XCTAssertEqual(body["version"], OpusFeedbackReport.cleanVersion(OpusFeedbackReport.appVersion))
    }

    func testFeedbackNoteMatchesSharedWordsAndLinksGitHub() {
        XCTAssertEqual(OpusFeedbackReport.note, "All feedback is received and actioned, but I cannot reply to these anonymous reports. If you would like a response, or if you have a more serious bug or feature request, please open an issue or discussion on GitHub instead: github.com/jackskip22")
        XCTAssertEqual(OpusFeedbackReport.githubAddress, "https://github.com/jackskip22")
        XCTAssertEqual(String(OpusFeedbackReport.attributedNote.characters), OpusFeedbackReport.note)
    }
}
