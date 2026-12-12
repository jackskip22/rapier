// SPDX-License-Identifier: MIT
// Integration tests verifying animated JPEG XL multi-frame decode (`decodeAnimation`) and
// Extended Dynamic Range float16 / Radiance HDR decode (`decodeHDR` + `JXLMediaViewerLoader`).
import Foundation
import UIKit
import XCTest
@testable import JPEGXL

final class JPEGXLViewerTests: XCTestCase {
    func testAnimatedJPEGXLRoundTripsFramesDurationsAndLoopsInViewerLoader() async throws {
        let engine = JXLEngine()
        let w = 32
        let h = 24
        let colors: [(UInt8, UInt8, UInt8)] = [(230, 50, 50), (50, 210, 80), (60, 110, 235)]
        let durations = [90, 140, 210]
        var inputs: [JXLAnimationFrameInput] = []
        for (idx, c) in colors.enumerated() {
            var px = [UInt8](repeating: 255, count: w * h * 4)
            for p in stride(from: 0, to: px.count, by: 4) {
                px[p] = c.0
                px[p + 1] = c.1
                px[p + 2] = c.2
            }
            inputs.append(JXLAnimationFrameInput(rgbaBytes: Data(px), durationMs: durations[idx]))
        }

        let encoded = try await engine.encodeAnimation(
            width: w,
            height: h,
            loops: 2,
            frames: inputs,
            options: JXLEncodeOptions(fidelity: .exact, effort: 3, preserveMetadata: false)
        )
        XCTAssertTrue(JXLSignature.isValidJPEGXL(encoded.bytes))

        let viewed = await JXLMediaViewerLoader.loadJPEGXLData(encoded.bytes, engine: engine)
        let media = try XCTUnwrap(viewed)
        XCTAssertTrue(media.isAnimated)
        XCTAssertEqual(media.frameCount, 3)
        XCTAssertEqual(media.loops, 2)
        XCTAssertEqual(media.pixelWidth, w)
        XCTAssertEqual(media.pixelHeight, h)
        XCTAssertEqual(media.frames.map(\.durationMs), durations)
    }

    func testRadianceHDREncodesAndLoadsWithEDRHeadroom() async throws {
        let engine = JXLEngine()
        let hdrData = JXLMediaViewerLoader.makeSyntheticRadianceHDR(width: 48, height: 32)
        let encoded = try await engine.encode(
            hdrData,
            fileName: "Sun.hdr",
            options: JXLEncodeOptions(fidelity: .lossy(quality: 95), effort: 3, preserveMetadata: false)
        )
        XCTAssertTrue(JXLSignature.isValidJPEGXL(encoded.bytes))

        let hdrDecoded = try await engine.decodeHDR(encoded.bytes)
        XCTAssertEqual(hdrDecoded.width, 48)
        XCTAssertEqual(hdrDecoded.height, 32)
        XCTAssertGreaterThan(hdrDecoded.peakLuminanceRatio, 1.5, "Radiance sun highlight must retain > 1.0 EDR headroom")
        XCTAssertNotNil(hdrDecoded.makeEDRUIImage())

        let viewed = await JXLMediaViewerLoader.loadJPEGXLData(encoded.bytes, engine: engine)
        let media = try XCTUnwrap(viewed)
        XCTAssertTrue(media.isHDR)
    }
}
