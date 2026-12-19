// SPDX-License-Identifier: AGPL-3.0-only
import Foundation
import XCTest
@testable import Watercolor

@MainActor
final class WatercolorFeedbackTests: XCTestCase {
    private let fixedID = UUID(uuid: (0x12, 0x34, 0x56, 0x78, 0x12, 0x34, 0x42, 0x34,
                                    0x92, 0x34, 0x12, 0x34, 0x56, 0x78, 0x90, 0xAB))

    private struct Fixtures: Decodable {
        let schemaVersion: Int
        let valid: [Fixture]
    }

    private struct Fixture: Decodable {
        struct Input: Decodable {
            let message: String
            let version: String
            let id: String
        }
        let name: String
        let input: Input
        let expectedPayload: [String: String]
        let expectedURL: String
    }

    private func decode(_ url: URL) throws -> (data: Data, payload: [String: String]) {
        XCTAssertEqual(url.scheme, "https")
        XCTAssertEqual(url.host, "rapier.website")
        XCTAssertEqual(url.path, "/feedback")
        XCTAssertNil(url.query)
        XCTAssertNil(url.user)
        XCTAssertNil(url.password)
        XCTAssertNil(url.port)
        let fragment = try XCTUnwrap(url.fragment)
        XCTAssertTrue(fragment.hasPrefix("r="))
        let encoded = String(fragment.dropFirst(2))
        XCTAssertNotNil(encoded.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression))
        XCTAssertFalse(encoded.contains("="))
        let base64 = encoded.replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/") + String(repeating: "=", count: (4 - encoded.count % 4) % 4)
        let data = try XCTUnwrap(Data(base64Encoded: base64))
        XCTAssertLessThanOrEqual(data.count, 3800)
        let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: String])
        XCTAssertEqual(Set(payload.keys), Set(["kind", "message", "version", "source", "id"]))
        XCTAssertEqual(payload["kind"], "bug")
        XCTAssertEqual(payload["source"], "watercolor-ios")
        return (data, payload)
    }

    func testSharedServerFixturesMatchTheActualBuiltURLs() throws {
        let url = try XCTUnwrap(Bundle(for: WatercolorFeedbackTests.self)
            .url(forResource: "FeedbackURLFixtures", withExtension: "json"))
        let fixtures = try JSONDecoder().decode(Fixtures.self, from: Data(contentsOf: url))
        XCTAssertEqual(fixtures.schemaVersion, 1)
        XCTAssertFalse(fixtures.valid.isEmpty)
        for fixture in fixtures.valid {
            let id = try XCTUnwrap(UUID(uuidString: fixture.input.id))
            let actual = try WatercolorFeedback.reportURL(message: fixture.input.message, version: fixture.input.version, id: id)
            XCTAssertEqual(actual.absoluteString, fixture.expectedURL, fixture.name)
            XCTAssertEqual(try decode(actual).payload, fixture.expectedPayload, fixture.name)
        }
    }

    func testDefaultVersionComesFromTheAppAndEachReportGetsAFreshV4ID() throws {
        let version = try XCTUnwrap(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String)
        XCTAssertEqual(WatercolorFeedback.appVersion, version)
        XCTAssertFalse(version.isEmpty)
        var ids = Set<String>()
        for _ in 0..<16 {
            let payload = try decode(WatercolorFeedback.reportURL(message: "The brush stopped responding.")).payload
            XCTAssertEqual(payload["version"], version)
            let id = try XCTUnwrap(payload["id"])
            XCTAssertNotNil(id.range(of: "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
                                     options: .regularExpression))
            XCTAssertTrue(ids.insert(id).inserted, "A new report reused another report's ID")
        }
    }

    func testTrimmingMatchesJavaScriptAndPreservesUnicodeAndEscaping() throws {
        for empty in ["", " \t\r\n", "\u{00A0}\u{FEFF}", "\u{1680}\u{2000}\u{200A}\u{2028}\u{2029}\u{202F}\u{205F}\u{3000}"] {
            XCTAssertFalse(WatercolorFeedback.isValidMessage(empty))
            XCTAssertThrowsError(try WatercolorFeedback.reportURL(message: empty, version: "1", id: fixedID)) {
                XCTAssertEqual($0 as? WatercolorFeedback.ValidationError, .emptyMessage)
            }
        }
        let message = "Café 水 🎨\n\"quoted\" / path \\ end\u{0085}\u{200B}"
        let input = "\u{FEFF}\u{00A0}\t" + message + "\r\n\u{3000}"
        let payload = try decode(WatercolorFeedback.reportURL(message: input, version: "1.2.3-beta", id: fixedID)).payload
        XCTAssertEqual(payload["message"], message)
        for nonWhitespace in ["\u{0085}", "\u{200B}"] {
            let value = try decode(WatercolorFeedback.reportURL(message: nonWhitespace, version: "1", id: fixedID)).payload
            XCTAssertEqual(value["message"], nonWhitespace)
        }
    }

    func testMessageLimitsUseUTF16UnitsAndUTF8BytesWithoutTruncation() throws {
        let utf16Limit = String(repeating: "🎨", count: 600) + String(repeating: "a", count: 400)
        XCTAssertEqual(utf16Limit.utf16.count, 1600)
        XCTAssertEqual(utf16Limit.utf8.count, 2800)
        let utf8Limit = String(repeating: "水", count: 1000)
        XCTAssertEqual(utf8Limit.utf8.count, 3000)
        for accepted in [String(repeating: "a", count: 1600), utf16Limit, utf8Limit] {
            XCTAssertTrue(WatercolorFeedback.isValidMessage(accepted))
            let payload = try decode(WatercolorFeedback.reportURL(message: " \n" + accepted + "\t ", version: "1", id: fixedID)).payload
            XCTAssertEqual(payload["message"], accepted)
        }
        for rejected in [String(repeating: "a", count: 1601), utf16Limit + "a", utf8Limit + "a"] {
            XCTAssertFalse(WatercolorFeedback.isValidMessage(rejected))
            XCTAssertThrowsError(try WatercolorFeedback.reportURL(message: rejected, version: "1", id: fixedID)) {
                XCTAssertEqual($0 as? WatercolorFeedback.ValidationError, .messageTooLong)
            }
        }
    }

    func testVersionAndSuppliedIDMustMeetTheServerRules() throws {
        for version in [".", "-", "1.2.3-beta.4", String(repeating: "V", count: 40)] {
            XCTAssertEqual(try decode(WatercolorFeedback.reportURL(message: "Report", version: version, id: fixedID)).payload["version"], version)
        }
        for version in ["", "1 2", "1/2", "1_2", "1+2", "1\n", "é", "١", String(repeating: "V", count: 41)] {
            XCTAssertThrowsError(try WatercolorFeedback.reportURL(message: "Report", version: version, id: fixedID)) {
                XCTAssertEqual($0 as? WatercolorFeedback.ValidationError, .invalidVersion)
            }
        }
        for value in ["12345678-1234-1234-9234-1234567890ab", "12345678-1234-5234-9234-1234567890ab",
                      "12345678-1234-4234-7234-1234567890ab", "12345678-1234-4234-c234-1234567890ab"] {
            let id = try XCTUnwrap(UUID(uuidString: value))
            XCTAssertThrowsError(try WatercolorFeedback.reportURL(message: "Report", version: "1", id: id)) {
                XCTAssertEqual($0 as? WatercolorFeedback.ValidationError, .invalidID)
            }
        }
    }

    func testJSONEscapingBudgetAccepts3800BytesAndRejects3801() throws {
        let version = WatercolorFeedback.appVersion
        let baseline = try decode(WatercolorFeedback.reportURL(message: "x", version: version, id: fixedID)).data
        let escapedBudget = 3800 - (baseline.count - 1)
        let message = String(repeating: "\u{0000}", count: escapedBudget / 6) + String(repeating: "x", count: escapedBudget % 6)
        XCTAssertLessThan(message.utf16.count, 1600)
        XCTAssertLessThan(message.utf8.count, 3000)
        let accepted = try decode(WatercolorFeedback.reportURL(message: message, version: version, id: fixedID))
        XCTAssertEqual(accepted.data.count, 3800)
        XCTAssertEqual(accepted.payload["message"], message)
        XCTAssertTrue(WatercolorFeedback.isValidMessage(message))
        XCTAssertFalse(WatercolorFeedback.isValidMessage(message + "x"))
        XCTAssertThrowsError(try WatercolorFeedback.reportURL(message: message + "x", version: version, id: fixedID)) {
            XCTAssertEqual($0 as? WatercolorFeedback.ValidationError, .reportTooLarge)
        }
    }

    func testDraftPreservesReportIDAcrossRetriesAndRotatesOnEdit() throws {
        var draft = WatercolorFeedbackDraft()
        draft.message = "Brush lag after rotating iPad."
        let firstID = draft.reportID
        let firstURL = try draft.reportURL(version: "1.2.82")
        let secondURL = try draft.reportURL(version: "1.2.82")
        XCTAssertEqual(firstURL, secondURL)
        let firstPayload = try decode(firstURL).payload
        XCTAssertEqual(firstPayload["id"], firstID.uuidString.lowercased())

        draft.message = "Brush lag after rotating iPad."
        XCTAssertEqual(draft.reportID, firstID)

        draft.message = "Brush lag after rotating iPad in Split View."
        XCTAssertNotEqual(draft.reportID, firstID)
        let editedURL = try draft.reportURL(version: "1.2.82")
        let editedPayload = try decode(editedURL).payload
        XCTAssertEqual(editedPayload["id"], draft.reportID.uuidString.lowercased())
        XCTAssertNotEqual(editedPayload["id"], firstPayload["id"])
    }

    func testFeedbackNoteMatchesSharedWordsAndLinksGitHub() {
        XCTAssertEqual(WatercolorFeedbackSheet.note, "All feedback is received and actioned, but I cannot reply to these anonymous reports. If you would like a response, or if you have a more serious bug or feature request, please open an issue or discussion on GitHub instead: github.com/jackskip22")
        XCTAssertEqual(WatercolorFeedbackSheet.githubAddress, "https://github.com/jackskip22")
        XCTAssertEqual(String(WatercolorFeedbackSheet.attributedNote.characters), WatercolorFeedbackSheet.note)
    }

    func testValidationErrorClassifiesEmptyTooLongAndInvalidVersion() {
        XCTAssertEqual(WatercolorFeedback.validationError(for: "   \n ", version: "1.2.82"), .emptyMessage)
        XCTAssertNil(WatercolorFeedback.validationError(for: "Brush lag on iPad.", version: "1.2.82"))
        XCTAssertEqual(WatercolorFeedback.validationError(for: String(repeating: "a", count: 1601), version: "1.2.82"), .messageTooLong)
        XCTAssertEqual(WatercolorFeedback.validationError(for: "Brush lag.", version: "1.2/bad"), .invalidVersion)
    }
}
