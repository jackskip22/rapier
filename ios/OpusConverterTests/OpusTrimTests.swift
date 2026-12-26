import Metal
import SwiftUI
import XCTest
@testable import OpusConverter

@MainActor
final class OpusTrimTests: XCTestCase {
    func testATimeShowsOnlyThePartsTheFileReaches() {
        XCTAssertEqual(OpusFormat.trimTime(2, of: 3), "0:02.000")
        XCTAssertEqual(OpusFormat.trimTime(200, of: 213.029), "3:20.000")
        XCTAssertEqual(OpusFormat.trimTime(754.5, of: 900), "12:34.500")
        XCTAssertEqual(OpusFormat.trimTime(2, of: 32_400), "0:00:02.000")
        XCTAssertEqual(OpusFormat.trimTime(32_399.999, of: 32_400), "8:59:59.999")
        XCTAssertEqual(OpusFormat.trimTime(36_000, of: 36_000), "10:00:00.000")
        XCTAssertGreaterThan(OpusFormat.trimTimeWidth(of: 32_400), OpusFormat.trimTimeWidth(of: 213))
    }

    func testTheLongestTimeFitsItsHalfOfTheSheet() {
        for duration in [3, 213, 32_400, 360_000.0] {
            for half in [120, 151, 171, 190.0] as [CGFloat] {
                let size = (half / OpusFormat.trimTimeWidth(of: duration)).rounded(.down)
                XCTAssertGreaterThanOrEqual(size, 12)
                for weight in [UIFont.Weight.thin, .regular] {
                    let font = UIFont.monospacedDigitSystemFont(ofSize: size, weight: weight)
                    let width = (OpusFormat.trimTime(duration, of: duration) as NSString).size(withAttributes: [.font: font]).width
                    XCTAssertLessThanOrEqual(width.rounded(.up), half, "\(duration) s at \(size) points")
                }
            }
        }
    }

    func testAHandleIsPickedUpAndPutDownOnceAndNeverSprings() {
        for isStill in [false, true] {
            let motion = OpusHandleMotion(), start = Date.now
            var seen: [OpusHandleMotion.Pose] = []
            for frame in 0...60 {
                let poses = motion.poses(at: start + Double(frame) / 120, held: frame < 30 ? .some(.start) : nil, isStill: isStill)
                XCTAssertEqual(poses[.end], .init(), "Only the held handle moves and is lit")
                seen.append(poses[.start] ?? .init())
            }
            XCTAssertEqual(seen[0].light, 0)
            XCTAssertEqual(seen[7], .init(grown: 1, light: 1), "All there after 50 ms")
            XCTAssertEqual(seen[41].grown, 0, "Put down after 90 ms")
            XCTAssertGreaterThan(seen[41].light, 0)
            XCTAssertEqual(seen[46], .init(), "Dark after 130 ms")
            for (a, b) in zip(seen[0..<30], seen[1..<30]) { XCTAssertTrue(a.grown <= b.grown && a.light <= b.light && b.grown <= 1) }
            for (a, b) in zip(seen[30..<60], seen[31...60]) { XCTAssertTrue(a.grown >= b.grown && a.light >= b.light && b.grown >= 0) }
            if isStill { XCTAssertEqual(seen[0].grown, 1, "With Reduce Motion it has its size at once") }
        }
    }

    private func picture(at x: CGFloat, _ size: CGSize, on: Double, kept: ClosedRange<CGFloat>) throws -> (x: Int, y: Int, at: (Int, Int) -> [Int]) {
        let lamp = try XCTUnwrap(OpusLamp.shared)
        var scene = OpusHandleLight.Scene.around(CGPoint(x: x, y: 28), size, on: on, rail: 44...352, kept: kept, sheet: 396).scene
        scene.pixel = 1
        let shape = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .bgra8Unorm, width: 240, height: 240, mipmapped: false)
        shape.usage = .renderTarget
        shape.storageMode = .shared
        let target = try XCTUnwrap(lamp.device.makeTexture(descriptor: shape)), work = try XCTUnwrap(lamp.draw(scene, into: target))
        work.commit()
        work.waitUntilCompleted()
        XCTAssertNil(work.error)
        var bytes = [UInt8](repeating: 0, count: 240 * 240 * 4)
        target.getBytes(&bytes, bytesPerRow: 960, from: MTLRegionMake2D(0, 0, 240, 240), mipmapLevel: 0)
        return (Int(scene.glass.x.rounded()), Int(scene.glass.y.rounded()), { x, y in [2, 1, 0, 3].map { Int(bytes[(y * 240 + x) * 4 + $0]) } })
    }

    func testTheLampShinesThroughTheGlassToTheFarSide() throws {
        func light(at x: CGFloat, on: Double) throws -> [[Int]] {
            let seen = try picture(at: x, CGSize(width: 23, height: 49), on: on, kept: 44...352)
            var left = [0, 0, 0], right = [0, 0, 0]
            for y in 0..<240 {
                for x in 0..<240 where abs(x - seen.x) > 15 {
                    let pixel = seen.at(x, y)
                    for k in 0..<3 { if x < seen.x { left[k] += pixel[k] } else { right[k] += pixel[k] } }
                    XCTAssertEqual(pixel[3], 0, "Beside the glass it only adds light")
                }
            }
            return [left, right]
        }
        let near = try light(at: 70, on: 1), far = try light(at: 326, on: 1)
        XCTAssertGreaterThan(near[0][1], 20 * max(1, near[1][1]), "Left of the lamp it falls to the left")
        XCTAssertGreaterThan(far[1][1], 20 * max(1, far[0][1]), "Right of it, to the right")
        XCTAssertEqual(Double(near[0][1]), Double(far[1][1]), accuracy: Double(near[0][1]) / 20, "The same on both sides")
        XCTAssertGreaterThan(near[0][1], 4 * near[0][0], "It is teal")
        XCTAssertEqual(try light(at: 70, on: 1), near)
        XCTAssertEqual(try light(at: 70, on: 0), [[0, 0, 0], [0, 0, 0]])
    }

    func testTheGlassIsThereAtRestAsOnThePage() throws {
        let bar = try picture(at: 342, CGSize(width: 20, height: 46), on: 0, kept: 44...332)
        let across = (-10..<10).map { bar.at(bar.x + $0, bar.y - 8) }
        XCTAssertTrue(across.allSatisfy { $0[3] == 255 && $0[0] == $0[1] && $0[1] == $0[2] }, "Solid and without color: \(across)")
        XCTAssertTrue((55...68).contains(across[10][0]), "Its middle is 62 on the page: \(across[10][0])")
        XCTAssertTrue((40...52).contains(across[4][0]), "Darker beside it, 45 on the page: \(across[4][0])")
        XCTAssertGreaterThan(max(across[0][0], across[1][0]), 85, "The bright edge: \(across)")
        XCTAssertGreaterThan(bar.at(bar.x - 11, bar.y - 8)[3], 40, "The dark line outside")

        let ball = try picture(at: 198, CGSize(width: 28, height: 28), on: 0, kept: 100...300)
        XCTAssertGreaterThan(ball.at(ball.x, ball.y)[0], 220, "The line shows in the playhead")
        XCTAssertGreaterThan((-14 ... -11).map { ball.at(ball.x, ball.y + $0)[0] }.max() ?? 0, 180, "Its ring is white")
        XCTAssertLessThan(ball.at(ball.x, ball.y - 6)[0], 110, "Between them it is dark")
    }

    func testATouchTakesTheNearerBarAndNeverMovesOnePastTheOther() {
        let line = OpusTrimLine(duration: 100, width: 390)
        XCTAssertEqual(line.x(0), OpusTrimLine.inset)
        XCTAssertEqual(line.x(100), 390 - OpusTrimLine.inset)
        XCTAssertEqual(line.time(line.x(37.5)), 37.5, accuracy: 0.001)
        XCTAssertLessThan(line.time(20), 0, "A finger on the outer side of the first handle moves it from the first point")

        XCTAssertEqual(line.middle(.start, 20) + OpusTrimLine.handle / 2, line.x(20), "The inner edge is the cut")
        XCTAssertEqual(line.middle(.end, 80) - OpusTrimLine.handle / 2, line.x(80))
        XCTAssertEqual(line.edge(at: line.x(20) + 10, start: 20, end: 80), .start)
        XCTAssertEqual(line.edge(at: line.x(20) - 30, start: 20, end: 80), .start)
        XCTAssertEqual(line.edge(at: line.x(80) - 10, start: 20, end: 80), .end)
        XCTAssertNil(line.edge(at: line.x(50), start: 20, end: 80), "Between the bars nothing is taken")
        XCTAssertEqual(line.edge(at: line.x(50) - 10, start: 50, end: 50.5), .start)
        XCTAssertEqual(line.edge(at: line.x(50) + 12, start: 50, end: 50.5), .end)
        let apart = line.reach(.end, start: 50, end: 50.5) - line.reach(.start, start: 50, end: 50.5)
        XCTAssertGreaterThanOrEqual(apart, 44, "VoiceOver finds two targets, never one over the other")
        XCTAssertEqual(line.reach(.start, start: 20, end: 80), line.middle(.start, 20))

        XCTAssertEqual(line.limited(90, .start, start: 20, end: 80), 79.98, accuracy: 0.0001)
        XCTAssertEqual(line.limited(-4, .start, start: 20, end: 80), 0)
        XCTAssertEqual(line.limited(10, .end, start: 20, end: 80), 20.02, accuracy: 0.0001)
        XCTAssertEqual(line.limited(400, .end, start: 20, end: 80), 100)
    }

    func testAFileOfNoLengthHasALineAndNoTimes() {
        let line = OpusTrimLine(duration: 0, width: 390)
        XCTAssertEqual(line.x(5), OpusTrimLine.inset)
        XCTAssertEqual(line.time(200), 0)
        XCTAssertEqual(line.limited(5, .end, start: 0, end: 0), 0)
    }

    func testTheSheetFitsTheNarrowestWindowAndTheWidest() {
        let store = ControlStore()
        for width in [280.0, 320, 390, 440, 560] {
            let host = UIHostingController(rootView: OpusTrimSheet(store: store))
            host.view.frame = CGRect(x: 0, y: 0, width: width, height: 700)
            host.view.layoutIfNeeded()
            XCTAssertLessThanOrEqual(host.sizeThatFits(in: CGSize(width: width, height: 700)).width, width)
        }
    }

    func testTheConvertedFileStartsAndEndsExactlyWhereTheBarsWereLeft() async throws {
        let rate = 48_000, frames = rate * 3
        func sample(_ frame: Int) -> Int { (frame * 7) % 60_000 - 30_000 }
        var wav = Data()
        func put<T: FixedWidthInteger>(_ value: T) { withUnsafeBytes(of: value.littleEndian) { wav.append(contentsOf: $0) } }
        wav.append(Data("RIFF".utf8)); put(UInt32(36 + frames * 2)); wav.append(Data("WAVEfmt ".utf8))
        put(UInt32(16)); put(UInt16(1)); put(UInt16(1)); put(UInt32(rate)); put(UInt32(rate * 2)); put(UInt16(2)); put(UInt16(16))
        wav.append(Data("data".utf8)); put(UInt32(frames * 2))
        for frame in 0..<frames { put(Int16(sample(frame))) }

        let session = try OpusSessionController(nativeMode: true)
        defer { session.tearDown() }
        let store = session.controlStore
        func wait(_ what: String, _ seconds: Double = 20, until ready: () -> Bool) async throws {
            for _ in 0..<Int(seconds * 40) where !ready() { try await Task.sleep(for: .milliseconds(25)) }
            XCTAssertTrue(ready(), "\(what): \(store.state.phase) \(store.state.statusText ?? "")")
        }
        try await session.waitUntilEngineReady()
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("frames-\(UUID().uuidString).wav")
        try wav.write(to: url)
        try session.importExternalFileURL(url, preferredName: "Frames.wav", securityScoped: false, deleteWhenReleased: true)
        try await wait("The file did not open") { store.state.phase == "ready" && !store.isBusy }
        _ = await store.invoke("format", value: .string("wav"))

        for (control, from, to) in [("trim.start", 0.0, 0.513), ("trim.end", 3.0, 2.247)] {
            for command in ["dragStart:\(from)", "dragMove:\((from + to) / 2)", "dragMove:\(to)", "dragEnd:\(to)"] {
                let reply = await store.invoke(control, value: .string(command))
                XCTAssertTrue(reply.ok, "\(control) \(command): \(reply.reason ?? "")")
            }
            try await wait("\(control) did not take \(to)", 5) { abs(store.doubleValue(for: control) - to) < 0.000_5 }
        }
        for convert in [true, false] {
            _ = await store.invoke("output.convert", value: .bool(convert))
            try await wait("Convert did not turn \(convert)", 5) { store.isConvertEnabled == convert && store.state.phase == "ready" }
            let reply = await store.invoke("convert")
            XCTAssertTrue(reply.ok, reply.reason ?? "")
            try await wait("It did not finish", 60) { store.state.phase == "done" && !store.isBusy }
            let made = [UInt8](try session.fileStore.sealedOutputData(token: XCTUnwrap(store.state.document.outputToken)).data)
            func number(_ at: Int, _ count: Int) -> Int { (0..<count).reduce(0) { $0 | Int(made[at + $1]) << ($1 * 8) } }
            var at = 12, channels = 0, bits = 0, data = 0..<0
            while at + 8 <= made.count, data.isEmpty {
                let id = String(decoding: made[at..<at + 4], as: UTF8.self), size = number(at + 4, 4)
                if id == "fmt " { channels = number(at + 10, 2); bits = number(at + 22, 2) }
                if id == "data" { data = (at + 8)..<min(made.count, at + 8 + size) }
                at += 8 + size + size % 2
            }
            XCTAssertEqual(bits, 16)
            let width = max(1, channels) * 2
            func heard(_ frame: Int) -> Int { Int(Int16(truncatingIfNeeded: number(data.lowerBound + frame * width, 2))) }
            let first = 24_624, last = 107_856
            XCTAssertEqual(data.count / width, last - first, "The length, with convert \(convert)")
            guard data.count >= width else { continue }
            XCTAssertEqual(Double(heard(0)), Double(sample(first)), accuracy: 1, "The first frame, with convert \(convert)")
            XCTAssertEqual(Double(heard(data.count / width - 1)), Double(sample(last - 1)), accuracy: 1, "The last frame, with convert \(convert)")
        }
    }
}
