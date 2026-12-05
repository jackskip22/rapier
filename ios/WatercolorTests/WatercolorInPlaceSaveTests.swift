// SPDX-License-Identifier: AGPL-3.0-only
import Foundation
import XCTest
@testable import Watercolor

@MainActor
final class WatercolorInPlaceSaveTests: XCTestCase {
    private func withPainting(_ work: (URL, UserDefaults) throws -> Void) throws {
        let id = UUID().uuidString
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(id, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }

        let suite = "app.watercolor.inplace.tests." + id
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let file = directory.appendingPathComponent("Painting.svg")
        try Data("<svg><desc>original</desc></svg>".utf8).write(to: file)
        try work(file, defaults)
    }

    private func open(_ file: URL, defaults: UserDefaults) throws -> WatercolorDocuments {
        let editor = WatercolorDocuments(defaults: defaults)
        var intake: Int?
        editor.sendIntakeControl = { event in
            if event["type"] as? String == "begin" { intake = event["id"] as? Int }
        }
        editor.markPageReady()
        editor.markIntakeReady()
        editor.enqueueExternalURL(file)
        let id = try XCTUnwrap(intake)
        XCTAssertEqual(editor.acceptOpened(["intakeId": id])["bound"] as? Bool, true)
        return editor
    }

    private func save(_ bytes: Data, in editor: WatercolorDocuments, generation: String? = nil) throws {
        let request = UUID().uuidString
        var args: [String: Any] = [
            "purpose": "saveInPlace",
            "requestId": request,
            "documentAuthority": try XCTUnwrap(editor.boundDocument?.authority),
            "documentGeneration": 1,
            "documentRevision": 2,
            "payloadLength": bytes.count,
            "payloadDigest": WatercolorDocuments.sha256Hex(bytes),
        ]
        if let generation { args["fileGeneration"] = generation }
        let transfer = try editor.beginTransfer(args)
        let id = try XCTUnwrap(transfer["generation"] as? String)
        _ = try editor.appendTransferChunk(requestId: request, generation: id, sequence: 0, bytes: bytes)
        let result = try editor.finishTransfer(["requestId": request])
        XCTAssertEqual(result["accepted"] as? Bool, true)
    }

    func testOlderWindowKeepsTheOtherWindowsPaintingUntilItReopens() throws {
        try withPainting { file, defaults in
            let first = try open(file, defaults: defaults)
            let older = try open(file, defaults: defaults)
            let opening = try XCTUnwrap(older.boundDocument?.fileGeneration)
            let blue = Data("<svg><desc>blue wash</desc></svg>".utf8)
            let red = Data("<svg><desc>red wash</desc></svg>".utf8)
            var receipts: [[String: Any]] = []
            older.sendHostEvent = { name, detail in
                if name == "document.saveResult" { receipts.append(detail) }
            }

            try save(blue, in: first, generation: opening)
            let blueGeneration = WatercolorDocuments.fileGeneration(for: blue)
            XCTAssertEqual(first.boundDocument?.fileGeneration, blueGeneration)
            XCTAssertEqual(try Data(contentsOf: file), blue)

            // A caller may omit the token. The host still has the generation it actually opened.
            XCTAssertThrowsError(try save(red, in: older))
            XCTAssertEqual(try Data(contentsOf: file), blue)
            // A newer token alone does not rebind this window to another editor's revision.
            XCTAssertThrowsError(try save(red, in: older, generation: blueGeneration))
            XCTAssertEqual(try Data(contentsOf: file), blue)
            XCTAssertEqual(older.boundDocument?.fileGeneration, opening)
            XCTAssertTrue(receipts.isEmpty)

            let reopened = try open(file, defaults: defaults)
            reopened.sendHostEvent = { name, detail in
                if name == "document.saveResult" { receipts.append(detail) }
            }
            try save(red, in: reopened)
            XCTAssertEqual(try Data(contentsOf: file), red)
            XCTAssertEqual(reopened.boundDocument?.fileGeneration, WatercolorDocuments.fileGeneration(for: red))
            XCTAssertEqual(receipts.count, 1)
            XCTAssertEqual(receipts.first?["verified"] as? Bool, true)
            XCTAssertEqual(receipts.first?["payloadDigest"] as? String, WatercolorDocuments.sha256Hex(red))
        }
    }

    func testMissingBoundFileIsNotRecreatedOrReportedSaved() throws {
        try withPainting { file, defaults in
            let editor = try open(file, defaults: defaults)
            let opening = try XCTUnwrap(editor.boundDocument?.fileGeneration)
            var receipts = 0
            editor.sendHostEvent = { name, _ in
                if name == "document.saveResult" { receipts += 1 }
            }

            try FileManager.default.removeItem(at: file)
            XCTAssertThrowsError(try save(Data("<svg/>".utf8), in: editor, generation: opening))
            XCTAssertFalse(FileManager.default.fileExists(atPath: file.path))
            XCTAssertEqual(editor.boundDocument?.fileGeneration, opening)
            XCTAssertEqual(receipts, 0)
        }
    }
}
