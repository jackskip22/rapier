// SPDX-License-Identifier: MIT
import CoreGraphics
import Foundation
import UIKit
import XCTest
@testable import JPEGXL

final class JPEGXLGlitchTests: XCTestCase {
    func testWorkingSizeClampsBetween512And1280AndPipelineMutatesStagesDeterministically() throws {
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        let smallImg = UIGraphicsImageRenderer(size: CGSize(width: 200, height: 150), format: fmt).image { ctx in
            UIColor(red: 0.8, green: 0.3, blue: 0.2, alpha: 1).setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 200, height: 150))
            UIColor(red: 0.1, green: 0.7, blue: 0.9, alpha: 1).setFill()
            ctx.fill(CGRect(x: 40, y: 30, width: 100, height: 80))
        }
        let cg = try XCTUnwrap(smallImg.cgImage)
        let prepared = try XCTUnwrap(JXLGlitchPipeline.prepareWorkingImage(from: cg))
        XCTAssertEqual(max(prepared.width, prepared.height), JXLGlitchPipeline.longMin)

        let untouched = JXLGlitchPipeline.renderGlitchedRGBA(
            sourceRGBA: prepared.rgba,
            width: prepared.width,
            height: prepared.height,
            strengths: [:],
            seed: 7
        )
        XCTAssertEqual(untouched, prepared.rgba)

        let strengths: [String: Double] = [
            "dc_quant": 0.55,
            "ac_drop": 0.40,
            "xyb_b": 0.65,
            "band_tear": 0.35,
        ]
        let outA = JXLGlitchPipeline.renderGlitchedRGBA(
            sourceRGBA: prepared.rgba,
            width: prepared.width,
            height: prepared.height,
            strengths: strengths,
            seed: 99
        )
        let outB = JXLGlitchPipeline.renderGlitchedRGBA(
            sourceRGBA: prepared.rgba,
            width: prepared.width,
            height: prepared.height,
            strengths: strengths,
            seed: 99
        )
        XCTAssertEqual(outA, outB)
        XCTAssertNotEqual(outA, prepared.rgba)
    }

    @MainActor
    func testViewModelUndoResetClearAndSurpriseHistory() {
        let vm = JXLGlitchViewModel()
        XCTAssertFalse(vm.canUndo)
        XCTAssertFalse(vm.canClearAll)

        vm.recordUndoSnapshot()
        vm.setStrength(0.75, for: vm.chosenSegmentID)
        XCTAssertTrue(vm.canUndo)
        XCTAssertTrue(vm.canResetChosen)
        XCTAssertTrue(vm.canClearAll)

        vm.resetChosen()
        XCTAssertFalse(vm.canResetChosen)

        vm.surprise()
        XCTAssertTrue(vm.canClearAll)

        vm.clearAll()
        XCTAssertFalse(vm.canClearAll)

        vm.undo()
        XCTAssertTrue(vm.canClearAll)
    }

    @MainActor
    func testLoadFileURLTracksLoadingStateAndLoadsWorkingImage() async throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-glitch-load-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        fmt.opaque = true
        let img = UIGraphicsImageRenderer(size: CGSize(width: 96, height: 72), format: fmt).image { ctx in
            UIColor.systemGreen.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 96, height: 72))
        }
        let fileURL = tempDir.appendingPathComponent("Emerald.png")
        try XCTUnwrap(img.pngData()).write(to: fileURL)

        let vm = JXLGlitchViewModel()
        vm.loadFileURL(fileURL)
        XCTAssertTrue(vm.isLoadingPicture || vm.hasPicture)

        var loops = 0
        while vm.isLoadingPicture && loops < 200 {
            try await Task.sleep(for: .milliseconds(20))
            loops += 1
        }
        XCTAssertFalse(vm.isLoadingPicture)
        XCTAssertTrue(vm.hasPicture)
        XCTAssertEqual(vm.sourceStem, "Emerald")
    }
}
