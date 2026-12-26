import Foundation
import Synchronization
import XCTest
@testable import OpusConverter

@MainActor
final class OpusKeepLocationTests: XCTestCase {
    private static let trace = "35\\.68|139\\.76|LOCATION|location|\u{A9}xyz|loci"
    private static let place = "\\+35\\.6812\\+139\\.7671(?:\\+0\\.0000)?/"
    private static let kept = [
        "m4a": "(?s)udta.*\u{A9}xyz\u{0}.\u{55}\u{C4}" + place,
        "opus": "LOCATION=" + place,
        "flac": "LOCATION=" + place,
        "mp3": "(?s)TXXX.{1,10}LOCATION\u{0}" + place,
        "wav": "(?s)TXXX.{1,10}LOCATION\u{0}" + place,
    ]

    func testPlaceStaysOnlyWhenAskedInEveryFormatAndInACopy() async throws {
        executionTimeAllowance = 600
        let listURL = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "places", withExtension: "json"))
        let files = try JSONDecoder().decode([String: String].self, from: Data(contentsOf: listURL))
        let session = try OpusSessionController(nativeMode: true)
        defer {
            session.schemeHandler.stop()
            session.fileStore.releaseAll()
        }
        try await session.waitUntilEngineReady()
        let readBack = Mutex<Set<String>>([])
        session.fileStore.setPauseHookForTesting { point, token in
            if point == .outputReadBack { readBack.withLock { _ = $0.insert(token) } }
        }
        XCTAssertFalse(session.controlStore.boolValue(for: "location.keep"), "Keep location is off until someone turns it on")

        var finished = 0
        for keep in [false, true] {
            let reply = await session.controlStore.invoke("location.keep", value: .bool(keep))
            XCTAssertTrue(reply.ok, reply.reason ?? "")
            for name in ["xyz.m4a", "p.opus", "p.flac", "p.mp3", "sound.mp4", "sound.mov"] {
                let source = try XCTUnwrap(files[name].flatMap { Data(base64Encoded: $0) })
                XCTAssertNotNil(Self.find(Self.trace, in: source), "\(name) tells before")
                for format in ["opus", "mp3", "m4a", "flac", "wav", nil] {
                    let label = "\(name) \(format.map { "to " + $0 } ?? "copied"), keep location \(keep ? "on" : "off")"
                    let output = try await finish(session, source: source, name: name, format: format, label: label)
                    finished += 1
                    XCTAssertEqual(readBack.withLock { $0.count }, finished, "\(label): done was said before the new file was read")
                    XCTAssertEqual(session.controlStore.boolValue(for: "location.keep"), keep, label)
                    if keep {
                        let kind = format ?? (name.hasPrefix("sound") ? "m4a" : String(name.split(separator: ".").last ?? ""))
                        XCTAssertNotNil(Self.find(try XCTUnwrap(Self.kept[kind]), in: output), "\(label): the place is missing")
                    } else {
                        XCTAssertNil(Self.find(Self.trace, in: output), "\(label): the file still tells")
                    }
                }
            }
        }
    }

    private func finish(
        _ session: OpusSessionController, source: Data, name: String, format: String?, label: String
    ) async throws -> Data {
        let store = session.controlStore
        let named = "\(UUID().uuidString.prefix(8))-\(name)"
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(named)
        try source.write(to: url, options: .atomic)
        try session.importExternalFileURL(url, preferredName: named, securityScoped: false, deleteWhenReleased: true)
        try await wait(store, label: label) { store.state.phase == "ready" && !store.state.busy && store.state.document.name == named }
        let choice = await format == nil
            ? store.invoke("output.convert", value: .bool(false))
            : store.invoke("format", value: .string(format ?? ""))
        XCTAssertTrue(choice.ok, "\(label): \(choice.reason ?? "")")
        let started = await store.invoke("convert")
        XCTAssertTrue(started.ok, "\(label): \(started.reason ?? "")")
        try await wait(store, label: label) { store.state.phase == "done" && !store.state.busy }
        let token = try XCTUnwrap(store.state.document.outputToken, label)
        let output = try session.fileStore.sealedOutputData(token: token).data
        let closed = await store.invoke("input.reset")
        XCTAssertTrue(closed.ok, "\(label): \(closed.reason ?? "")")
        try await wait(store, label: label) { store.state.phase == "empty" && !store.state.busy }
        return output
    }

    private func wait(_ store: ControlStore, label: String, until ready: () -> Bool) async throws {
        for _ in 0..<1_200 {
            if ready() { return }
            try await Task.sleep(nanoseconds: 25_000_000)
        }
        XCTFail("\(label): still \(store.state.phase), \(store.state.statusText ?? "")")
    }

    private static func find(_ pattern: String, in data: Data) -> Range<String.Index>? {
        String(data: data, encoding: .isoLatin1)?.range(of: pattern, options: .regularExpression)
    }
}
