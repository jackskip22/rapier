// SPDX-License-Identifier: MIT
// Unit tests for the native Panorama Creator: CC0 test-bundle isolation, Vision + Accelerate
// overlapping photo stitching, automatic reordering, projection detection & clamping,
// Metal/CPU Little Planet rendering, and JPEG XL round-trip encoding.
import Foundation
import simd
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
        // Never ship the panorama test fixtures inside the main app bundle.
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

        // 2:1 equirectangular 360° sphere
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

        // 4:1 iPhone Camera Pano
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

        // 1. Stitch in natural order
        let stitched = try await JXLPanoramaStitcher.stitch(
            frames: frames,
            options: JXLPanoramaStitchOptions(layout: .auto, size: .full, straightenHorizon: true, matchExposure: true, cropEdges: true)
        )
        XCTAssertEqual(stitched.frameCount, 5)
        XCTAssertGreaterThan(stitched.width, stitched.height * 2, "Stitched panorama should be wide")
        XCTAssertGreaterThanOrEqual(stitched.width, 1400)
        XCTAssertGreaterThanOrEqual(stitched.height, 300)
        XCTAssertEqual(stitched.rgbaBytes.count, stitched.width * stitched.height * 4)

        // Verify all four corners have valid non-black photo pixels (clean auto-crop)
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

        // 2. Stitch shuffled frames and verify automatic ordering recovers exact scenic chain
        let shuffled = [frames[2], frames[0], frames[4], frames[1], frames[3]]
        let reordered = try await JXLPanoramaStitcher.stitch(
            frames: shuffled,
            options: JXLPanoramaStitchOptions(layout: .wide, size: .w2048, straightenHorizon: true, matchExposure: true, cropEdges: true)
        )
        let expectedIDs = frames.map(\.id)
        XCTAssertEqual(reordered.orderedFrameIDs, expectedIDs, "Stitcher should recover geographic left-to-right order from shuffled photos")

        // 3. Encode stitched panorama to JPEG XL and decode back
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

        // Outer corner should be bluish daylight sky; center should be distinct warmer ground/deck.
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
}
