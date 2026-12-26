// SPDX-License-Identifier: MIT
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

    func testPlaybackPolicyResetsFinishedFinalFrameToStartAndPreservesMidPauseFrame() {
        XCTAssertEqual(JXLPlaybackPolicy.indexWhenStartingPlayback(currentIndex: 3, frameCount: 4), 0)
        XCTAssertEqual(JXLPlaybackPolicy.indexWhenStartingPlayback(currentIndex: 1, frameCount: 4), 1)
        XCTAssertEqual(JXLPlaybackPolicy.indexWhenStartingPlayback(currentIndex: 0, frameCount: 4), 0)
        XCTAssertEqual(JXLPlaybackPolicy.indexWhenStartingPlayback(currentIndex: 0, frameCount: 1), 0)
    }

    @MainActor
    func testViewerRestoreDefersFileExporterUntilSheetDismisses() async throws {
        let engine = JXLEngine()
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-viewer-dismiss-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        fmt.opaque = true
        let uiImage = UIGraphicsImageRenderer(size: CGSize(width: 24, height: 24), format: fmt).image { ctx in
            UIColor.systemTeal.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 24, height: 24))
        }
        let pngData = try XCTUnwrap(uiImage.pngData())
        let encoded = try await engine.encode(
            pngData,
            fileName: "Sample.png",
            options: JXLEncodeOptions(fidelity: .exact, effort: 3, preserveMetadata: false)
        )

        let queue = JXLConversionQueue(engine: engine, storageDirectory: tempDir.appendingPathComponent("q"))
        let vm = JXLConvertViewModel(engine: engine, queue: queue, autoConverter: nil)
        vm.openJPEGXLViewer(data: encoded.bytes, filename: "Sample.jxl")

        var waitLoops = 0
        while vm.decodedPreviewImage == nil && waitLoops < 200 {
            try await Task.sleep(for: .milliseconds(20))
            waitLoops += 1
        }
        XCTAssertNotNil(vm.decodedPreviewImage)

        vm.restoreFromOpenedJXL()
        waitLoops = 0
        while vm.exportDocument == nil && waitLoops < 200 {
            try await Task.sleep(for: .milliseconds(20))
            waitLoops += 1
        }
        XCTAssertNotNil(vm.exportDocument)
        XCTAssertNil(vm.decodedPreviewImage)
        XCTAssertFalse(vm.isPresentingFileExporter, "File exporter must wait until viewer sheet onDismiss fires")

        vm.flushPendingExporterAfterViewerDismiss()
        XCTAssertTrue(vm.isPresentingFileExporter)
        XCTAssertEqual(vm.exportFilename, "Sample.png")
    }
}
