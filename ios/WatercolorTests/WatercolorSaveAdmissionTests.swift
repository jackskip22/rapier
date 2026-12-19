// SPDX-License-Identifier: AGPL-3.0-only
import Foundation
import XCTest
@testable import Watercolor

@MainActor
final class WatercolorSaveAdmissionTests: XCTestCase {
    private let opening = Data("<svg><desc>opening</desc></svg>".utf8)
    private let earlier = Data("<svg><desc>earlier wash</desc></svg>".utf8)
    private let newer = Data("<svg><desc>newer wash</desc></svg>".utf8)

    private func withPainting(_ test: (WatercolorDocuments, URL) async throws -> Void) async throws {
        let id = UUID().uuidString
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(id, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let suite = "app.watercolor.admission-tests." + id
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let file = directory.appendingPathComponent("Painting.ora")
        try opening.write(to: file)
        let editor = WatercolorDocuments(defaults: defaults)
        editor.markPageReady()
        editor.markIntakeReady()
        try await open(file, in: editor)
        try await test(editor, file)
    }

    private func open(_ file: URL, in editor: WatercolorDocuments) async throws {
        var begin: [String: Any]?
        var endID: Int?
        editor.sendIntakeControl = { event in
            if event["type"] as? String == "begin" { begin = event }
            if event["type"] as? String == "end" { endID = event["id"] as? Int }
        }
        editor.sendIntakeChunkFrame = { [weak editor] id, generation, sequence, _ in
            editor?.handleIntakeChunkAck(requestId: String(id), generation: generation, ok: true, sequence: sequence)
        }
        defer {
            editor.sendIntakeControl = nil
            editor.sendIntakeChunkFrame = nil
        }
        editor.enqueueExternalURL(file)
        await editor.waitForPendingWorkForTesting()
        let event = try XCTUnwrap(begin)
        let id = try XCTUnwrap(event["id"] as? Int)
        XCTAssertEqual(endID, id)
        let authority = try XCTUnwrap(event["documentAuthority"] as? String)
        let generation = try XCTUnwrap(event["fileGeneration"] as? String)
        let accepted = editor.acceptOpened(["intakeId": id, "path": file.path, "documentAuthority": authority,
                                            "nativeDocumentAuthority": authority, "fileGeneration": generation])
        XCTAssertEqual(accepted["bound"] as? Bool, true)
        XCTAssertEqual(editor.boundDocument?.fileGeneration, generation)
    }

    private func stage(_ bytes: Data, in editor: WatercolorDocuments, fileGeneration: String?, revision: Int) throws -> String {
        let request = UUID().uuidString
        var args: [String: Any] = [
            "requestId": request, "purpose": "saveInPlace", "name": "Painting.ora", "mime": "image/svg+xml",
            "documentAuthority": try XCTUnwrap(editor.boundDocument?.authority),
            "documentGeneration": revision, "documentRevision": revision,
            "payloadLength": bytes.count, "payloadDigest": WatercolorDocuments.sha256Hex(bytes),
        ]
        if let fileGeneration { args["fileGeneration"] = fileGeneration }
        let started = try editor.beginTransfer(args)
        let transfer = try XCTUnwrap(started["generation"] as? String)
        _ = try editor.appendTransferChunk(requestId: request, generation: transfer, sequence: 0, bytes: bytes)
        return request
    }

    private func finish(_ request: String, in editor: WatercolorDocuments) throws {
        let end = try editor.finishTransfer(["requestId": request])
        XCTAssertEqual(end["accepted"] as? Bool, true)
    }

    func testOlderSaveKeepsTheNewerConfirmedFile() async throws {
        for omitted in [nil, ""] as [String?] {
            try await withPainting { editor, file in
                var receipts: [[String: Any]] = []
                editor.sendHostEvent = { name, detail in
                    if name == "document.saveResult" { receipts.append(detail) }
                }
                let old = try stage(earlier, in: editor, fileGeneration: omitted, revision: 2)
                let next = try stage(newer, in: editor, fileGeneration: editor.boundDocument?.fileGeneration, revision: 3)
                try finish(next, in: editor)
                XCTAssertEqual(try Data(contentsOf: file), newer)
                XCTAssertThrowsError(try finish(old, in: editor))
                XCTAssertEqual(try Data(contentsOf: file), newer)
                XCTAssertEqual(editor.boundDocument?.fileGeneration, WatercolorDocuments.fileGeneration(for: newer))
                XCTAssertEqual(receipts.compactMap { $0["requestId"] as? String }, [next])
                XCTAssertEqual(receipts.first?["verified"] as? Bool, true)
                XCTAssertEqual(receipts.first?["payloadDigest"] as? String, WatercolorDocuments.sha256Hex(newer))

                let retry = try stage(earlier, in: editor, fileGeneration: nil, revision: 4)
                try finish(retry, in: editor)
                XCTAssertEqual(try Data(contentsOf: file), earlier)
                XCTAssertEqual(receipts.last?["requestId"] as? String, retry)
            }
        }
    }

    func testReopeningTheSamePathKeepsItsCurrentPainting() async throws {
        try await withPainting { editor, file in
            var receipts = 0
            editor.sendHostEvent = { name, _ in if name == "document.saveResult" { receipts += 1 } }
            let authority = try XCTUnwrap(editor.boundDocument?.authority)
            let old = try stage(earlier, in: editor, fileGeneration: nil, revision: 2)
            try newer.write(to: file, options: .atomic)
            try await open(file, in: editor)
            XCTAssertEqual(editor.boundDocument?.authority, authority)
            XCTAssertThrowsError(try finish(old, in: editor))
            XCTAssertEqual(try Data(contentsOf: file), newer)
            XCTAssertEqual(editor.boundDocument?.fileGeneration, WatercolorDocuments.fileGeneration(for: newer))
            XCTAssertEqual(receipts, 0)
        }
    }

    func testReopeningUnchangedBytesRetiresThePendingSave() async throws {
        try await withPainting { editor, file in
            var confirmed = 0
            editor.sendHostEvent = { name, _ in if name == "document.saveResult" { confirmed += 1 } }
            let generation = try XCTUnwrap(editor.boundDocument?.fileGeneration)
            let old = try stage(earlier, in: editor, fileGeneration: generation, revision: 2)
            try await open(file, in: editor)
            XCTAssertEqual(editor.boundDocument?.fileGeneration, generation)
            XCTAssertThrowsError(try finish(old, in: editor))
            XCTAssertEqual(try Data(contentsOf: file), opening)
            XCTAssertEqual(confirmed, 0)
            let next = try stage(newer, in: editor, fileGeneration: generation, revision: 3)
            try finish(next, in: editor)
            XCTAssertEqual(try Data(contentsOf: file), newer)
            XCTAssertEqual(confirmed, 1)
        }
    }

    func testConfirmedWriteOfUnchangedBytesRetiresTheEarlierTransfer() async throws {
        try await withPainting { editor, file in
            var receipts: [String] = []
            editor.sendHostEvent = { name, detail in
                if name == "document.saveResult", let request = detail["requestId"] as? String { receipts.append(request) }
            }
            let generation = try XCTUnwrap(editor.boundDocument?.fileGeneration)
            let old = try stage(earlier, in: editor, fileGeneration: generation, revision: 2)
            let next = try stage(opening, in: editor, fileGeneration: generation, revision: 3)
            try finish(next, in: editor)
            XCTAssertEqual(editor.boundDocument?.fileGeneration, generation)
            XCTAssertThrowsError(try finish(old, in: editor))
            XCTAssertEqual(try Data(contentsOf: file), opening)
            XCTAssertEqual(receipts, [next])
        }
    }
}
