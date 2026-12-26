// SPDX-License-Identifier: MIT
import CoreMotion
import Foundation
import simd
import SwiftUI
import UIKit
import XCTest
@testable import JPEGXL

final class JPEGXLSceneTests: XCTestCase {
    private func samplePanoramaDirectory() throws -> URL {
        let testBundle = Bundle(for: Self.self)
        let dir = try XCTUnwrap(
            testBundle.url(forResource: "PanoramaSample", withExtension: nil),
            "PanoramaSample folder must be bundled in JPEGXLTests"
        )
        return dir
    }

    private func sampleFrameURLs() throws -> [URL] {
        let dir = try samplePanoramaDirectory()
        let entries = try FileManager.default.contentsOfDirectory(
            at: dir,
            includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles]
        )
        return entries
            .filter { $0.pathExtension.lowercased() == "jpg" }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
    }

    func testSampleFramesLiveOnlyInTestBundleWithAttribution() throws {
        XCTAssertNil(
            Bundle.main.url(forResource: "PanoramaSample", withExtension: nil),
            "PanoramaSample must never be shipped in the JPEGXL app bundle"
        )

        let dir = try samplePanoramaDirectory()
        let attributionURL = dir.appendingPathComponent("ATTRIBUTION.txt")
        let attribution = try String(contentsOf: attributionURL, encoding: .utf8)
        XCTAssertTrue(attribution.contains("CC0"), "Attribution must document CC0 license")
        XCTAssertTrue(attribution.contains("Cayley Lookout"), "Attribution must credit source panorama")

        let urls = try sampleFrameURLs()
        XCTAssertEqual(urls.count, 5, "Expected 5 overlapping sample frames")
    }

    func testQualityPresetsAndReopenedSummary() {
        let high = JXLPanoramaQualityChoice.high.encodeOptions(progressive: true)
        XCTAssertEqual(high.fidelity, .lossy(quality: 90))
        XCTAssertEqual(high.effort, 7)
        XCTAssertEqual(high.progressive, true)

        let veryHigh = JXLPanoramaQualityChoice.veryHigh.encodeOptions(progressive: false)
        XCTAssertEqual(veryHigh.fidelity, .lossy(quality: 95))
        XCTAssertEqual(veryHigh.progressive, false)

        let lossless = JXLPanoramaQualityChoice.lossless.encodeOptions(progressive: true)
        XCTAssertEqual(lossless.fidelity, .exact)

        let rendered = Data([10, 20, 30, 255, 100, 150, 200, 255])
        let identicalDiffAlpha = Data([10, 20, 30, 0, 100, 150, 200, 128])
        XCTAssertEqual(
            JXLSceneMetrics.reopenedSummary(decodedRGBA: identicalDiffAlpha, renderedRGBA: rendered),
            "identical"
        )
        let lossy = Data([12, 20, 25, 255, 100, 163, 200, 255])
        XCTAssertEqual(
            JXLSceneMetrics.reopenedSummary(decodedRGBA: lossy, renderedRGBA: rendered),
            "max change 13 of 255"
        )
    }

    func testProjectionDetectionFor360SphereAndWideCameraPano() {
        let flat = Data(repeating: 180, count: 64 * 32 * 4)

        let sphere = JXLPanoramaProjection.detect(
            width: 4096,
            height: 2048,
            isEquirectangularHint: true,
            rgbaBytes: flat
        )
        XCTAssertTrue(sphere.isFull360)
        XCTAssertTrue(sphere.wrapsHorizontally)
        XCTAssertEqual(sphere.horizontalSpanDegrees, 360)
        let sphereClamped = sphere.clampedLookAngles(yaw: 4.5, pitch: 0.2, fovDegrees: 75, aspect: 0.6)
        XCTAssertEqual(sphereClamped.yaw, 4.5, accuracy: 1e-4, "360° spheres should spin freely")

        let widePano = JXLPanoramaProjection.detect(
            width: 4096,
            height: 1024,
            isEquirectangularHint: false,
            rgbaBytes: flat
        )
        XCTAssertFalse(widePano.isFull360)
        XCTAssertFalse(widePano.wrapsHorizontally)
        let wideClamped = widePano.clampedLookAngles(yaw: 5.0, pitch: 1.2, fovDegrees: 50, aspect: 0.6)
        XCTAssertLessThan(abs(wideClamped.yaw), 2.5, "Wide panorama Look Around should clamp yaw within photo bounds")
        XCTAssertLessThan(abs(wideClamped.pitch), 0.7, "Wide panorama Look Around should clamp pitch within photo bounds")
    }

    func testStitchesOverlappingCC0FramesAutoOrdersAndEncodesJPEGXL() async throws {
        let urls = try sampleFrameURLs()
        var frames: [JXLPanoramaSourceFrame] = []
        for url in urls {
            let f = try await JXLPanoramaStitcher.loadSourceFrame(from: url)
            frames.append(f)
        }
        XCTAssertEqual(frames.count, 5)

        let stitched = try await JXLPanoramaStitcher.stitch(
            frames: frames,
            options: JXLPanoramaStitchOptions(layout: .auto, size: .full, straightenHorizon: true, matchExposure: true, cropEdges: true)
        )
        XCTAssertEqual(stitched.frameCount, 5)
        XCTAssertGreaterThan(stitched.width, stitched.height * 2, "Stitched panorama should be wide")
        XCTAssertGreaterThanOrEqual(stitched.width, 1400)
        XCTAssertGreaterThanOrEqual(stitched.height, 300)
        XCTAssertEqual(stitched.rgbaBytes.count, stitched.width * stitched.height * 4)

        let w = stitched.width
        let h = stitched.height
        let corners = [0, w - 1, (h - 1) * w, (h - 1) * w + (w - 1)]
        for idx in corners {
            let off = idx * 4
            let a = stitched.rgbaBytes[off + 3]
            let sum = Int(stitched.rgbaBytes[off]) + Int(stitched.rgbaBytes[off + 1]) + Int(stitched.rgbaBytes[off + 2])
            XCTAssertEqual(a, 255, "Corner pixel should be opaque")
            XCTAssertGreaterThan(sum, 15, "Clean auto-crop should leave no black curved corners")
        }

        let shuffled = [frames[2], frames[0], frames[4], frames[1], frames[3]]
        let reordered = try await JXLPanoramaStitcher.stitch(
            frames: shuffled,
            options: JXLPanoramaStitchOptions(layout: .wide, size: .w2048, straightenHorizon: true, matchExposure: true, cropEdges: true)
        )
        let expectedIDs = frames.map(\.id)
        XCTAssertEqual(reordered.orderedFrameIDs, expectedIDs, "Stitcher should recover geographic left-to-right order from shuffled photos")

        let encoded = try await JXLEngine.shared.encodeRGBA8(
            reordered.rgbaBytes,
            width: reordered.width,
            height: reordered.height,
            options: JXLPanoramaQualityChoice.high.encodeOptions(progressive: true)
        )
        XCTAssertTrue(JXLSignature.isValidJPEGXL(encoded.bytes))
        let decoded = try await JXLEngine.shared.decode(encoded.bytes)
        XCTAssertEqual(decoded.width, reordered.width)
        XCTAssertEqual(decoded.height, reordered.height)
    }

    func testLittlePlanetRendersAndEncodesJPEGXL() async throws {
        let urls = try sampleFrameURLs()
        let firstThree = try await withThrowingTaskGroup(of: (Int, JXLPanoramaSourceFrame).self) { group in
            for (idx, url) in urls.prefix(3).enumerated() {
                group.addTask {
                    let frame = try await JXLPanoramaStitcher.loadSourceFrame(from: url)
                    return (idx, frame)
                }
            }
            var pairs: [(Int, JXLPanoramaSourceFrame)] = []
            for try await pair in group {
                pairs.append(pair)
            }
            return pairs.sorted { $0.0 < $1.0 }.map(\.1)
        }

        let stitched = try await JXLPanoramaStitcher.stitch(
            frames: firstThree,
            options: JXLPanoramaStitchOptions(layout: .wide, size: .w2048)
        )

        let planet = await JXLSceneGPU.shared.renderLittlePlanetRGBA8(
            sourceRGBA: stitched.rgbaBytes,
            sourceWidth: stitched.width,
            sourceHeight: stitched.height,
            projection: stitched.projection,
            outputSide: 384,
            spin: 0.35,
            zoom: 0.54,
            tilt: 0.0,
            inverted: false
        )
        let planetRGBA = try XCTUnwrap(planet)
        XCTAssertEqual(planetRGBA.count, 384 * 384 * 4)

        let cornerR = Int(planetRGBA[0])
        let cornerB = Int(planetRGBA[2])
        XCTAssertGreaterThan(cornerB, cornerR, "Little Planet outer sky corner should be bluish")

        let centerOff = (192 * 384 + 192) * 4
        let centerB = Int(planetRGBA[centerOff + 2])
        XCTAssertNotEqual(centerB, cornerB, "Little Planet core and sky rim must be distinct")

        let encoded = try await JXLEngine.shared.encodeRGBA8(
            planetRGBA,
            width: 384,
            height: 384,
            options: JXLPanoramaQualityChoice.high.encodeOptions(progressive: false)
        )
        XCTAssertTrue(JXLSignature.isValidJPEGXL(encoded.bytes))
    }

    @MainActor
    func testCameraRotationAnglesSnapAcrossOrientationsAndCanceledSessionCleansScratchDir() throws {
        XCTAssertEqual(JXLPanoramaCameraAvailability.clampedRotationAngle(0, supportedBy: nil), 0)
        XCTAssertEqual(JXLPanoramaCameraAvailability.clampedRotationAngle(90, supportedBy: nil), 90)
        XCTAssertEqual(JXLPanoramaCameraAvailability.clampedRotationAngle(180, supportedBy: nil), 180)
        XCTAssertEqual(JXLPanoramaCameraAvailability.clampedRotationAngle(270, supportedBy: nil), 270)
        XCTAssertEqual(JXLPanoramaCameraAvailability.clampedRotationAngle(-90, supportedBy: nil), 270)
        XCTAssertEqual(JXLPanoramaCameraAvailability.clampedRotationAngle(360, supportedBy: nil), 0)

        let controller = JXLPanoramaCameraController()
        let scratchShot = controller.captureDir.appendingPathComponent("shot-01.jpg")
        try Data([0xFF, 0xD8, 0xFF, 0xD9]).write(to: scratchShot)
        controller.capturedURLs = [scratchShot]
        XCTAssertTrue(FileManager.default.fileExists(atPath: scratchShot.path))

        controller.stop(discardCaptures: true)
        XCTAssertTrue(controller.capturedURLs.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: controller.captureDir.path))
    }

    func testTwentyThousandPixelPanoramaClampsMetalTextureAndSubsamplesWithoutCrash() async throws {
        let wideW = 20_000
        let wideH = 512
        let raw20k = Data(repeating: 140, count: wideW * wideH * 4)
        let clamped = try XCTUnwrap(JXLSceneGPU.clampedTextureRGBA8(rgbaBytes: raw20k, width: wideW, height: wideH))
        XCTAssertEqual(clamped.width, JXLSceneGPU.maxMetalTextureDimension)
        XCTAssertLessThanOrEqual(clamped.height, 512)
        XCTAssertEqual(clamped.data.count, clamped.width * clamped.height * 4)

        let clamped16k = try XCTUnwrap(JXLSceneGPU.clampedTextureRGBA8(rgbaBytes: raw20k, width: wideW, height: wideH, maxDimension: 16_384))
        XCTAssertEqual(clamped16k.width, 16_384)
        XCTAssertEqual(clamped16k.data.count, clamped16k.width * clamped16k.height * 4)

        if JXLSceneGPU.shared.isAvailable {
            let tex = JXLSceneGPU.shared.makePanoramaTexture(rgbaBytes: raw20k, width: wideW, height: wideH)
            XCTAssertNotNil(tex, "20,000 px panorama must produce a valid clamped MTLTexture")
            XCTAssertLessThanOrEqual(tex?.width ?? 0, JXLSceneGPU.maxMetalTextureDimension)
        }

        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-pano-20k-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let panoURL = tempDir.appendingPathComponent("Horizon20k.jpg")
        do {
            let srgb = CGColorSpace(name: CGColorSpace.sRGB)!
            let stripH = 400
            var pixels = [UInt8](repeating: 255, count: wideW * stripH * 4)
            for x in 0..<wideW {
                let r = UInt8((x * 255) / (wideW - 1))
                for y in 0..<stripH {
                    let off = (y * wideW + x) * 4
                    pixels[off] = r
                    pixels[off + 1] = 120
                    pixels[off + 2] = 200
                }
            }
            let prov = try XCTUnwrap(CGDataProvider(data: Data(pixels) as CFData))
            let cg = try XCTUnwrap(CGImage(
                width: wideW,
                height: stripH,
                bitsPerComponent: 8,
                bitsPerPixel: 32,
                bytesPerRow: wideW * 4,
                space: srgb,
                bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
                provider: prov,
                decode: nil,
                shouldInterpolate: false,
                intent: .defaultIntent
            ))
            let dest = try XCTUnwrap(CGImageDestinationCreateWithURL(panoURL as CFURL, "public.jpeg" as CFString, 1, nil))
            CGImageDestinationAddImage(dest, cg, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
            XCTAssertTrue(CGImageDestinationFinalize(dest))
        }

        let frame = try await JXLPanoramaStitcher.loadSourceFrame(from: panoURL)
        XCTAssertEqual(frame.pixelWidth, 20_000)
        XCTAssertEqual(frame.pixelHeight, 400)

        let opened = try await JXLPanoramaStitcher.stitch(
            frames: [frame],
            options: JXLPanoramaStitchOptions(layout: .wide, size: .w4096)
        )
        XCTAssertLessThanOrEqual(opened.width, 4096)
        XCTAssertGreaterThan(opened.width, 1000)

        let viewed = await JXLMediaViewerLoader.load(atPath: panoURL.path)
        XCTAssertEqual(viewed?.pixelWidth, 20_000)
        XCTAssertLessThanOrEqual(Int((viewed?.primaryImage.size.width ?? 0) * (viewed?.primaryImage.scale ?? 1)), 8192)
    }

    @MainActor
    func testOwedRuleSectionOrderAndIPhoneScenePanoramaCreatorWorkflow() async throws {
        let orderedSections: [JXLSection] = [.library, .animated, .scene, .glitch]
        XCTAssertEqual(orderedSections.map(\.rawValue), ["library", "animated", "scene", "glitch"])

        let tempRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-owed-rule3-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let queue = JXLConversionQueue(storageDirectory: tempRoot.appendingPathComponent("queue"))
        let rootVM = JXLConvertViewModel(queue: queue, userDefaults: nil, autoConverter: nil)
        let rootHost = UIHostingController(rootView: JXLRootView(convertVM: rootVM))
        rootHost.view.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        rootHost.view.setNeedsLayout()
        rootHost.view.layoutIfNeeded()
        XCTAssertEqual(rootHost.view.bounds.size, CGSize(width: 393, height: 852))

        let sceneVM = JXLSceneViewModel(engine: JXLEngine.shared)
        sceneVM.stitchOptions = JXLPanoramaStitchOptions(
            layout: .wide,
            size: .w2048,
            straightenHorizon: true,
            matchExposure: true,
            cropEdges: true
        )
        let sceneHost = UIHostingController(rootView: JXLSceneScreen(sceneVM: sceneVM))
        sceneHost.view.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        sceneHost.view.setNeedsLayout()
        sceneHost.view.layoutIfNeeded()
        XCTAssertFalse(sceneVM.hasContent)

        let urls = try sampleFrameURLs()
        let unordered = [urls[2], urls[0], urls[1]]
        sceneVM.importFileURLs(unordered, append: false, autoStitch: true)

        let stitchDeadline = Date().addingTimeInterval(60)
        while (sceneVM.isStitching || sceneVM.panorama == nil) && Date() < stitchDeadline {
            if let problem = sceneVM.problemText {
                XCTFail("Scene stitch failed: \(problem)")
                return
            }
            try await Task.sleep(nanoseconds: 50_000_000)
        }

        let stitched = try XCTUnwrap(sceneVM.panorama, "Expected stitched panorama in JXLSceneViewModel")
        XCTAssertTrue(sceneVM.hasContent)
        XCTAssertEqual(sceneVM.sourceFrames.count, 3)
        XCTAssertGreaterThan(stitched.width, stitched.height * 2)
        sceneHost.view.setNeedsLayout()
        sceneHost.view.layoutIfNeeded()

        sceneVM.openLookAround()
        let lookAround = try XCTUnwrap(sceneVM.lookAroundItem)
        XCTAssertEqual(lookAround.width, stitched.width)
        XCTAssertEqual(lookAround.height, stitched.height)

        sceneVM.openLittlePlanet()
        let planetItem = try XCTUnwrap(sceneVM.littlePlanetItem)
        XCTAssertEqual(planetItem.width, stitched.width)
        XCTAssertEqual(planetItem.height, stitched.height)

        sceneVM.saveCurrentPanorama()
        let saveDeadline = Date().addingTimeInterval(60)
        while sceneVM.isSaving && Date() < saveDeadline {
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        XCTAssertFalse(sceneVM.isSaving)
        let savedRow = try XCTUnwrap(sceneVM.savedRows.first)
        let savedBytes = try XCTUnwrap(savedRow.jxlBytes)
        XCTAssertTrue(JXLSignature.isValidJPEGXL(savedBytes))
    }

    @MainActor
    func testCancelStitchingStopsActiveStitchWhileKeepingSelectedSourceFrames() async throws {
        let sceneVM = JXLSceneViewModel(engine: JXLEngine.shared)
        let urls = try sampleFrameURLs()
        sceneVM.importFileURLs([urls[0], urls[1]], append: false, autoStitch: false)

        var waitFrames = 0
        while sceneVM.sourceFrames.count < 2 && waitFrames < 200 {
            try await Task.sleep(nanoseconds: 25_000_000)
            waitFrames += 1
        }
        XCTAssertEqual(sceneVM.sourceFrames.count, 2)

        sceneVM.restitchCurrentFrames()
        sceneVM.cancelStitching()
        XCTAssertFalse(sceneVM.isStitching)
        XCTAssertEqual(sceneVM.stitchStatusText, "")
        XCTAssertEqual(sceneVM.sourceFrames.count, 2, "Canceling stitch must preserve selected source photos")
        sceneVM.startOver()
    }

    @MainActor
    func testPanoramaCameraUndoLastShotUpdatesStatusCountCleanly() throws {
        let controller = JXLPanoramaCameraController()
        defer { controller.stop(discardCaptures: true) }

        for idx in 1...3 {
            let shotURL = controller.captureDir.appendingPathComponent("shot-0\(idx).jpg")
            try Data([0xFF, 0xD8, 0xFF, 0xD9]).write(to: shotURL)
            controller.capturedURLs.append(shotURL)
        }
        controller.statusText = "3 shots ready \u{00B7} add more or tap Stitch"

        controller.undoLastShot()
        XCTAssertEqual(controller.capturedURLs.count, 2)
        XCTAssertEqual(controller.statusText, "2 shots ready \u{00B7} add more or tap Stitch")

        controller.undoLastShot()
        XCTAssertEqual(controller.capturedURLs.count, 1)
        XCTAssertEqual(controller.statusText, "Turn slowly to align the next shot")

        controller.undoLastShot()
        XCTAssertTrue(controller.capturedURLs.isEmpty)
        XCTAssertEqual(controller.statusText, "Tap shutter for your first shot")
    }

    func testCameraBearingIsSteadyHoweverThePhoneIsHeld() {
        func held(heading: Double, elevation: Double, roll: Double) -> CMRotationMatrix {
            let camera = SIMD3(cos(elevation) * cos(heading), cos(elevation) * sin(heading), sin(elevation))
            let level = SIMD3(sin(heading), -cos(heading), 0.0)
            let up = SIMD3(-sin(elevation) * cos(heading), -sin(elevation) * sin(heading), cos(elevation))
            let x = level * cos(roll) + up * sin(roll)
            let y = up * cos(roll) - level * sin(roll)
            return CMRotationMatrix(m11: x.x, m12: x.y, m13: x.z, m21: y.x, m22: y.y, m23: y.z, m31: -camera.x, m32: -camera.y, m33: -camera.z)
        }
        for heading in stride(from: -3.0, through: 3.0, by: 0.5) {
            for elevation in [-1.2, -0.3, 0, 0.001, 0.8] {
                for roll in [0, 0.4, Double.pi / 2] {
                    let bearing = JXLCameraBearing.of(held(heading: heading, elevation: elevation, roll: roll))
                    XCTAssertEqual(bearing.heading, heading, accuracy: 1e-9)
                    XCTAssertEqual(bearing.elevation, elevation, accuracy: 1e-9)
                }
            }
        }
        XCTAssertEqual(JXLCameraBearing.turn(from: 3.1, to: -3.1), 2 * .pi - 6.2, accuracy: 1e-9)
        XCTAssertEqual(JXLCameraBearing.turn(from: -3.1, to: 3.1), 6.2 - 2 * .pi, accuracy: 1e-9)
    }
}
