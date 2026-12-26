// SPDX-License-Identifier: MIT
import CoreGraphics
import Foundation
import ImageIO
import UIKit
import UniformTypeIdentifiers
import XCTest
@testable import JPEGXL

final class JPEGXLMemoryTests: XCTestCase {
    func testTwelveMegapixelPhotoEncodesAtEffortSevenWithoutDownsizing() async throws {
        try await encodeSyntheticPhoto(width: 4_032, height: 3_024, name: "twelve-megapixel.jpg")
    }

    func testTwentyFourMegapixelPhotoEncodesAtEffortSevenWithoutDownsizing() async throws {
        try await encodeSyntheticPhoto(width: 6_000, height: 4_000, name: "twenty-four-megapixel.jpg")
    }

    func testFortyEightMegapixelPhotoEncodesAtEffortSevenWithoutDownsizing() async throws {
        try await encodeSyntheticPhoto(width: 8_000, height: 6_000, name: "forty-eight-megapixel.jpg")
    }

    private func encodeSyntheticPhoto(width: Int, height: Int, name: String) async throws {
        var rgba = [UInt8](repeating: 255, count: width * height * 4)
        var seed: UInt32 = 0x1234_5678
        for y in 0..<height {
            let rowBase = y * width * 4
            for x in 0..<width {
                seed = seed &* 1_664_525 &+ 1_013_904_223
                let grain = Int(seed >> 28)
                let p = rowBase + x * 4
                rgba[p] = UInt8(min(255, (x * 200) / width + grain))
                rgba[p + 1] = UInt8(min(255, (y * 180) / height + grain))
                rgba[p + 2] = UInt8(min(255, 90 + ((x ^ y) & 63) + grain))
            }
        }
        let space = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let bitmap = CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue).union(.byteOrder32Big)
        guard let provider = CGDataProvider(data: Data(rgba) as CFData),
              let image = CGImage(
                  width: width,
                  height: height,
                  bitsPerComponent: 8,
                  bitsPerPixel: 32,
                  bytesPerRow: width * 4,
                  space: space,
                  bitmapInfo: bitmap,
                  provider: provider,
                  decode: nil,
                  shouldInterpolate: false,
                  intent: .defaultIntent
              ) else {
            throw JXLError(code: "JXL_INPUT", message: "Could not build the test image.")
        }
        let jpeg = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(jpeg, UTType.jpeg.identifier as CFString, 1, nil) else {
            throw JXLError(code: "JXL_IO", message: "Could not create the JPEG destination.")
        }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(destination))

        let engine = JXLEngine()
        let encoded = try await engine.encode(
            jpeg as Data,
            fileName: name,
            options: JXLEncodeOptions(
                fidelity: .lossy(quality: 90),
                effort: 7,
                preserveMetadata: true,
                allowWebGPU: false,
                longerSide: nil
            ),
            onProgress: nil
        )
        XCTAssertEqual(encoded.width, width)
        XCTAssertEqual(encoded.height, height)
        XCTAssertGreaterThan(encoded.bytes.count, 0)
    }
}
