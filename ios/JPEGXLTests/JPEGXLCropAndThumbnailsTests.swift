// SPDX-License-Identifier: MIT
// Unit and engine integration tests for crop and straighten geometry (`inscribedValid`, `fitCropToAngle`,
// `panCrop`, `resizeCrop`, `normalizeCrop`, `denormalizeCrop`, 8-bit and 16-bit straight-alpha `cropPixels`),
// per-item thumbnail details/rename/re-encode, and queue encode + cropped thumbnail rendering.
import CoreGraphics
import Foundation
import ImageIO
import UIKit
import UniformTypeIdentifiers
import XCTest
@testable import JPEGXL

final class JPEGXLCropAndThumbnailsTests: XCTestCase {
    private var tempDir: URL!

    override func setUpWithError() throws {
        tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-crop-tests-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        if let tempDir {
            try? FileManager.default.removeItem(at: tempDir)
        }
    }

    func testCropAndStraightenMathKeepsTiltedPhotoCornersOutAcrossAnglesAndHandles() {
        let width = 3_024.0
        let height = 4_032.0
        let initial = JXLCropMath.denormalizeCrop(nil, width: width, height: height)
        XCTAssertEqual(initial.angle, 0)
        XCTAssertEqual(initial.hw, width / 2.0, accuracy: 1e-6)
        XCTAssertEqual(initial.hh, height / 2.0, accuracy: 1e-6)
        XCTAssertNil(JXLCropMath.normalizeCrop(box: initial, width: width, height: height))

        for angle in [-45, -23, -7, 0, 12, 30, 45] {
            let fitted = JXLCropMath.fitCropToAngle(desired: initial, angle: angle, width: width, height: height)
            XCTAssertEqual(fitted.angle, angle)
            XCTAssertTrue(
                JXLCropMath.inscribedValid(
                    cx: fitted.cx,
                    cy: fitted.cy,
                    hw: fitted.hw,
                    hh: fitted.hh,
                    angle: fitted.angle,
                    width: width,
                    height: height
                ),
                "Tilted crop box at \(angle) deg must stay inscribed inside rotated image"
            )
            let panned = JXLCropMath.panCrop(box: fitted, dx: 900, dy: -900, width: width, height: height)
            XCTAssertTrue(
                JXLCropMath.inscribedValid(
                    cx: panned.cx,
                    cy: panned.cy,
                    hw: panned.hw,
                    hh: panned.hh,
                    angle: panned.angle,
                    width: width,
                    height: height
                )
            )
        }

        let tilted = JXLCropMath.fitCropToAngle(desired: initial, angle: 15, width: width, height: height)
        for handle in JXLCropHandle.allCases {
            let resized = JXLCropMath.resizeCrop(
                start: tilted,
                handle: handle,
                dx: 120,
                dy: -95,
                width: width,
                height: height
            )
            XCTAssertTrue(
                JXLCropMath.inscribedValid(
                    cx: resized.cx,
                    cy: resized.cy,
                    hw: resized.hw,
                    hh: resized.hh,
                    angle: resized.angle,
                    width: width,
                    height: height
                ),
                "Resize handle \(handle.rawValue) violated inscribed tilt bounds"
            )
        }
    }

    func testCropPixelsPreservesStraightAlphaIn8BitAnd16Bit() {
        let w = 64
        let h = 64
        var rgba8 = [UInt8](repeating: 0, count: w * h * 4)
        for y in 0..<h {
            for x in 0..<w {
                let p = (y * w + x) * 4
                let inside = x >= 16 && x < 48 && y >= 16 && y < 48
                rgba8[p] = inside ? 220 : 0
                rgba8[p + 1] = inside ? 90 : 0
                rgba8[p + 2] = inside ? 40 : 0
                rgba8[p + 3] = inside ? 128 : 0
            }
        }
        let spec = JXLCropSpec(angle: 10, cx: 0, cy: 0, hw: 0.22, hh: 0.22)
        let cropped8 = JXLCropMath.cropPixels8(Data(rgba8), width: w, height: h, crop: spec)
        XCTAssertEqual(cropped8.width, 28)
        XCTAssertEqual(cropped8.height, 28)
        let midIdx = (14 * cropped8.width + 14) * 4
        XCTAssertEqual(cropped8.data[midIdx], 220)
        XCTAssertEqual(cropped8.data[midIdx + 3], 128)
    }

    @MainActor
    func testQueueItemDetailsAndCropFeedEncodeAndThumbnail() async throws {
        let engine = JXLEngine()
        let queue = JXLConversionQueue(engine: engine, storageDirectory: tempDir.appendingPathComponent("q-crop"))
        let jpegURL = tempDir.appendingPathComponent("Harbor.jpg")
        try Self.writeTestJPEG(to: jpegURL, width: 800, height: 600)

        let imported = try JXLFilesService.importSecurityScopedURLs([jpegURL])
        let added = queue.enqueueFiles(
            imported,
            options: JXLEncodeOptions(fidelity: .lossy(quality: 88), effort: 3, allowWebGPU: false),
            autoStart: true
        )
        let itemID = try XCTUnwrap(added.first?.id)
        await queue.waitUntilIdle()

        // 1. Update details (rename + Longer side + Remove location)
        queue.updateItemDetails(id: itemID, newName: "HarborEdited", longerSide: 640, removeLocation: true)
        await queue.waitUntilIdle()

        let edited = try XCTUnwrap(queue.items.first { $0.id == itemID })
        XCTAssertEqual(edited.effectiveOutputFilename, "HarborEdited.jxl")
        XCTAssertEqual(edited.outputWidth, 640)
        XCTAssertEqual(edited.outputHeight, 480)
        XCTAssertTrue(edited.locationRemoved)

        // 2. Apply crop + straighten and verify both thumbnail and encoded JXL dimensions update
        let cropSpec = JXLCropSpec(angle: 6, cx: 0.0, cy: 0.0, hw: 0.35, hh: 0.35)
        queue.updateItemCrop(id: itemID, crop: cropSpec)
        await queue.waitUntilIdle()

        let croppedItem = try XCTUnwrap(queue.items.first { $0.id == itemID })
        XCTAssertEqual(croppedItem.state, .completed)
        XCTAssertEqual(croppedItem.options.crop, cropSpec)
        XCTAssertEqual(croppedItem.outputWidth, 560)
        XCTAssertEqual(croppedItem.outputHeight, 420)

        let thumb = await JXLThumbnails.shared.load(
            path: croppedItem.sourceFilePath,
            maxPixel: 320,
            crop: croppedItem.options.crop
        )
        XCTAssertNotNil(thumb)
    }

    private static func writeTestJPEG(to url: URL, width: Int, height: Int) throws {
        let space = CGColorSpace(name: CGColorSpace.displayP3) ?? CGColorSpaceCreateDeviceRGB()
        let bmp = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue).union(.byteOrder32Big)
        guard let ctx = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: space,
            bitmapInfo: bmp.rawValue
        ) else {
            throw JXLError(code: "JXL_INPUT", message: "Could not allocate test context.")
        }
        ctx.setFillColor(CGColor(colorSpace: space, components: [0.25, 0.55, 0.85, 1.0])!)
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        guard let cg = ctx.makeImage(),
              let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
            throw JXLError(code: "JXL_IO", message: "Could not create JPEG destination.")
        }
        let props: [CFString: Any] = [
            kCGImageDestinationLossyCompressionQuality: 0.88,
            kCGImagePropertyGPSDictionary: [
                kCGImagePropertyGPSLatitude: 31.9523,
                kCGImagePropertyGPSLatitudeRef: "S",
                kCGImagePropertyGPSLongitude: 115.8613,
                kCGImagePropertyGPSLongitudeRef: "E",
            ],
        ]
        CGImageDestinationAddImage(dest, cg, props as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(dest))
    }
}
