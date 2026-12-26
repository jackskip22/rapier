// SPDX-License-Identifier: MIT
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

        var rgba16 = [UInt16](repeating: 0, count: w * h * 4)
        for y in 0..<h {
            for x in 0..<w {
                let p = (y * w + x) * 4
                let inside = x >= 16 && x < 48 && y >= 16 && y < 48
                rgba16[p] = inside ? 56_000 : 0
                rgba16[p + 1] = inside ? 23_000 : 0
                rgba16[p + 2] = inside ? 10_000 : 0
                rgba16[p + 3] = inside ? 32_768 : 0
            }
        }
        let rgba16Data = rgba16.withUnsafeBufferPointer { Data(buffer: $0) }
        let cropped16 = JXLCropMath.cropPixels16(rgba16Data, width: w, height: h, crop: spec)
        XCTAssertEqual(cropped16.width, 28)
        XCTAssertEqual(cropped16.height, 28)
        let samples16 = cropped16.data.withUnsafeBytes { Array($0.bindMemory(to: UInt16.self)) }
        XCTAssertEqual(samples16[midIdx], 56_000)
        XCTAssertEqual(samples16[midIdx + 1], 23_000)
        XCTAssertEqual(samples16[midIdx + 2], 10_000)
        XCTAssertEqual(samples16[midIdx + 3], 32_768)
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

        queue.updateItemDetails(id: itemID, newName: "HarborEdited", longerSide: 640, removeLocation: true)
        await queue.waitUntilIdle()

        let edited = try XCTUnwrap(queue.items.first { $0.id == itemID })
        XCTAssertEqual(edited.effectiveOutputFilename, "HarborEdited.jxl")
        XCTAssertEqual(edited.outputWidth, 640)
        XCTAssertEqual(edited.outputHeight, 480)
        XCTAssertTrue(edited.locationRemoved)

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


    func testDarkTransparentThumbnailGetsContrastMatteAndLayoutMetricsHold() throws {
        XCTAssertEqual(JXLActionBarMetrics.horizontalInset, 20)
        XCTAssertEqual(JXLActionBarMetrics.topInset, 10)
        XCTAssertEqual(JXLActionBarMetrics.bottomInset, 12)
        XCTAssertEqual(JXLHomeLayoutMetrics.regularTopOffset(effectiveAvailableHeight: 1152), 136)
        XCTAssertEqual(JXLHomeLayoutMetrics.regularTopOffset(effectiveAvailableHeight: 630), 81)
        XCTAssertEqual(JXLHomeLayoutMetrics.regularTopOffset(effectiveAvailableHeight: 380), 20)

        let space = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let alphaInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue).union(.byteOrder32Big)
        let darkInkCtx = try XCTUnwrap(CGContext(
            data: nil,
            width: 32,
            height: 32,
            bitsPerComponent: 8,
            bytesPerRow: 32 * 4,
            space: space,
            bitmapInfo: alphaInfo.rawValue
        ))
        darkInkCtx.clear(CGRect(x: 0, y: 0, width: 32, height: 32))
        darkInkCtx.setFillColor(CGColor(colorSpace: space, components: [0.05, 0.05, 0.06, 1.0])!)
        darkInkCtx.fill(CGRect(x: 10, y: 10, width: 12, height: 12))
        let darkInkCG = try XCTUnwrap(darkInkCtx.makeImage())

        let matted = JXLThumbnails.normalizeThumbnailForContrast(darkInkCG)
        XCTAssertFalse(matted === darkInkCG)
        XCTAssertFalse(JXLThumbnails.hasAlphaChannel(matted.alphaInfo))

        let lightInkCtx = try XCTUnwrap(CGContext(
            data: nil,
            width: 32,
            height: 32,
            bitsPerComponent: 8,
            bytesPerRow: 32 * 4,
            space: space,
            bitmapInfo: alphaInfo.rawValue
        ))
        lightInkCtx.clear(CGRect(x: 0, y: 0, width: 32, height: 32))
        lightInkCtx.setFillColor(CGColor(colorSpace: space, components: [0.95, 0.95, 0.97, 1.0])!)
        lightInkCtx.fill(CGRect(x: 10, y: 10, width: 12, height: 12))
        let lightInkCG = try XCTUnwrap(lightInkCtx.makeImage())
        let untouchedLight = JXLThumbnails.normalizeThumbnailForContrast(lightInkCG)
        XCTAssertTrue(untouchedLight === lightInkCG)

        let opaqueInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue).union(.byteOrder32Big)
        let opaqueDarkCtx = try XCTUnwrap(CGContext(
            data: nil,
            width: 32,
            height: 32,
            bitsPerComponent: 8,
            bytesPerRow: 32 * 4,
            space: space,
            bitmapInfo: opaqueInfo.rawValue
        ))
        opaqueDarkCtx.setFillColor(CGColor(colorSpace: space, components: [0.04, 0.04, 0.05, 1.0])!)
        opaqueDarkCtx.fill(CGRect(x: 0, y: 0, width: 32, height: 32))
        let opaqueDarkCG = try XCTUnwrap(opaqueDarkCtx.makeImage())
        let untouchedOpaque = JXLThumbnails.normalizeThumbnailForContrast(opaqueDarkCG)
        XCTAssertTrue(untouchedOpaque === opaqueDarkCG)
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

    func testAPictureiOSDidNotDrawIsRefused() throws {
        let (width, height) = (64, 48)
        var drawn = Data(repeating: 255, count: width * height * 4)
        XCTAssertNoThrow(try JXLCutFile.refuseUndrawn(drawn, width: width, height: height, bytesPerPixel: 4, hasAlpha: false))
        XCTAssertThrowsError(try JXLCutFile.refuseUndrawn(Data(count: drawn.count), width: width, height: height, bytesPerPixel: 4, hasAlpha: true))
        drawn.replaceSubrange(0..<width * 16 * 4, with: Data(count: width * 16 * 4))
        XCTAssertThrowsError(try JXLCutFile.refuseUndrawn(drawn, width: width, height: height, bytesPerPixel: 4, hasAlpha: false))
        XCTAssertNoThrow(try JXLCutFile.refuseUndrawn(drawn, width: width, height: height, bytesPerPixel: 4, hasAlpha: true))
        var line = Data(count: drawn.count)
        line.replaceSubrange((width * 5 + 7) * 4..<(width * 5 + 8) * 4, with: [255, 255, 255, 255])
        XCTAssertNoThrow(try JXLCutFile.refuseUndrawn(line, width: width, height: height, bytesPerPixel: 4, hasAlpha: true), "one pixel of a sticker")
        let black = Data((0..<width * height).flatMap { _ in [0, 0, 0, 255] as [UInt8] })
        XCTAssertNoThrow(try JXLCutFile.refuseUndrawn(black, width: width, height: height, bytesPerPixel: 4, hasAlpha: false))
        let deep = Data((0..<width * height).flatMap { _ in [0, 0, 0, 0, 0, 0, 255, 255] as [UInt8] })
        XCTAssertNoThrow(try JXLCutFile.refuseUndrawn(deep, width: width, height: height, bytesPerPixel: 8, hasAlpha: false))
    }

    func testTheSecondLookSeesALostStripAndAGrayBlock() throws {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "kodim03", withExtension: "png", subdirectory: "Fixtures"))
        let photo = try XCTUnwrap(UIImage(contentsOfFile: url.path))
        func drawn(_ size: CGSize, gray: CGRect = .null, of picture: UIImage? = photo) throws -> UIImage {
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            return UIGraphicsImageRenderer(size: size, format: format).image { context in
                UIColor.black.setFill()
                context.fill(CGRect(origin: .zero, size: size))
                picture?.draw(in: CGRect(origin: .zero, size: size))
                UIColor.gray.setFill()
                if !gray.isNull { context.fill(gray) }
            }
        }
        let large = CGSize(width: 4_032, height: 2_688)
        let faults: [(String, CGRect)] = [
            ("the last 3 percent of the rows", CGRect(x: 0, y: 2_607, width: 4_032, height: 81)),
            ("the last 2 percent", CGRect(x: 0, y: 2_634, width: 4_032, height: 54)),
            ("a block of 64 in a corner", CGRect(x: 0, y: 0, width: 64, height: 64)),
        ]
        let whole = try drawn(large)
        XCTAssertLessThanOrEqual(try XCTUnwrap(JXLSecondLook.worst(whole, try drawn(large), side: 256)), JXLSecondLook.limit(for: whole))
        for (name, gray) in faults {
            let worst = try XCTUnwrap(JXLSecondLook.worst(whole, try drawn(large, gray: gray), side: 256))
            XCTAssertGreaterThan(worst, JXLSecondLook.limit(for: whole), name)
        }
        let inside = try drawn(CGSize(width: 320, height: 213))
        XCTAssertEqual(JXLSecondLook.agrees(inside, whole), true)
        XCTAssertEqual(JXLSecondLook.agrees(inside, try drawn(large, gray: faults[0].1)), false)
        XCTAssertEqual(JXLSecondLook.agrees(inside, try drawn(large, of: nil)), false, "empty")
        XCTAssertNil(JXLSecondLook.agrees(nil, whole))
        XCTAssertNil(JXLSecondLook.agrees(try drawn(large, of: nil), try drawn(large, of: nil)), "one even color")
        XCTAssertNil(JXLSecondLook.agrees(inside, try drawn(CGSize(width: 600, height: 300))), "another shape")
    }

    func testAStillWebPAndGIFAreDecodedByiOS() throws {
        let files = [
            ("a.webp", "UklGRnIBAABXRUJQVlA4IGYBAAAwCACdASowACAAPqlGnEmmI6KhNVv4AMAVCWwArDKEhTEaAoSEPOBAAgnh6994TO5SrHoUJa+qbgatgGtXW0HjcnAuv09kodDgAAD0Z2EdXtkCq8MvZ6jl78BGUuCw1p2bqkjRtV0jNp/YYuRpc6fKUp2sf4MCLZ5c1/B067JsypattQc8T1xzwIbLQfqQ0dckuKxZpKsHSLSwY+d5NEc/f7qL/zYMwjWlChf0tORUc+AAdhflLn/MLcR8LvkXY7MAkabkzzBIRY+hc8Vrvwfmz37SFyevsPqR++CecyHFkpnCCMxIYIvk05gyaZEbfEi19QLSoX8QqwXdBiYc43uG8Cq62/Vp/O7c+pR7f9vdRbCnrpNHvF2RItCRh+6GEVzdBscgbTEgD4A/WqqV7Bkz5NYMTFqUBAIeeo4KQn9ks72Q/AGc0eNwvHes3K6AUJ54rWNLAzVY8KJDUpF1Bn3lScoHAAAA"),
            ("a.gif", "R0lGODdhMAAgAIIAAKivYomFYYJ1S2Jta4RINVRWV0pFOj4uHywAAAAAMAAgAEAI/wADDChAsKDBgwYHKFRowMDChwoFDgBAsSLFABgxFiAAQIBHixURHoS4MCNGiwJNGjjAkoAAAjBjCrgYsybMhgYEOMRIEiJGnCyDCl15gEBGnTgbGiWQNICAlix3mjx5UeJAkQV6krT6MADIqV49inUpVixImB6zal07IGMBokLjGvCKsWXNAHAPvKypNmPEtw3jCs45NelKAU6Tij2QsyFYt1gRsm2r1StIAGBnXqY4kuBkiJsxn8RLtuxlgWpHbgXb9rFOjzJhv5y51yZMv59LYtQpuKjMiraNPg2qVKZCtQNbI+0d1yhGpnDnDmfp0Xfc1ruBMg+MOCOBqDgT4+kU3nA4WMDMh3ZfbxgxUpywGSNFjD1y5NwkQ5vEfNW+57Vc+XQaVZiB1F9C+An4VWYUaQaSf59ZhlJhOZl1mn09PSZaSiaV5aFpFMHUkQD/ASgRbh2OWFZsHwXnUlbI5WZSAdTVZlODLjLlXoJH5WWASzU5mCNQ3eEGEUFu5dUbRw36FptcNvG0UFYZBZYedVUGFVMA3wVlY0OAnWfllXNl1x5eXqLJlFBTvXclllkyFt57hCV1QAFijtlbeR0aVqdiSG10AHYaaZceYSZBx514YHp02Ft4SoTemxV6SNRhsAE630oFCDBAQAA7"),
        ]
        for (name, text) in files {
            let whole = try XCTUnwrap(Data(base64Encoded: text))
            guard case .decodedPixels(let pixels, 48, 32, _, _, _, _, _, _, _, _, _) = try JXLImageAdmission.admit(data: whole, fileName: name) else {
                XCTFail("\(name) is not decoded by iOS")
                continue
            }
            XCTAssertGreaterThan(Set(pixels).count, 4, name)
            XCTAssertThrowsError(try JXLImageAdmission.admit(data: whole.prefix(whole.count / 2), fileName: name), "\(name), cut")
        }
    }

    func testAFileCutAnywhereIsRefusedAndAWholeOneIsNot() throws {
        func box(_ name: String, _ size: Int) -> Data {
            withUnsafeBytes(of: UInt32(size + 8).bigEndian) { Data($0) } + Data(name.utf8) + Data(count: size)
        }
        let png = UIGraphicsImageRenderer(size: CGSize(width: 40, height: 30)).pngData { context in
            UIColor.red.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 20, height: 20))
        }
        let webp = Data("RIFF".utf8) + withUnsafeBytes(of: UInt32(104).littleEndian) { Data($0) } + Data("WEBP".utf8) + Data(count: 100)
        let heic = box("ftyp", 20) + box("meta", 60) + box("mdat", 400)
        func written(_ type: UTType) throws -> Data {
            let picture = try XCTUnwrap(UIImage(data: png)?.cgImage)
            let data = NSMutableData()
            let destination = try XCTUnwrap(CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil))
            CGImageDestinationAddImage(destination, picture, nil)
            XCTAssertTrue(CGImageDestinationFinalize(destination))
            return data as Data
        }
        let jpeg = try written(.jpeg)
        let formats = [
            ("HEIC", heic), ("PNG", png), ("WebP", webp), ("iOS's HEIC", try written(.heic)), ("JPEG", jpeg),
            ("a JPEG with stray bytes", jpeg.prefix(2) + Data([1, 2, 3]) + jpeg.dropFirst(2)),
            ("GIF", try written(.gif)), ("TIFF", try written(.tiff)), ("BMP", try written(.bmp)),
        ]
        for (name, whole) in formats {
            XCTAssertNoThrow(try JXLCutFile.refuse(whole), name)
            for percent in [20, 50, 90, 98, 99] {
                let part = Data(whole.prefix(whole.count * percent / 100))
                XCTAssertThrowsError(try JXLCutFile.refuse(part), "\(name) at \(percent)%")
            }
        }
    }

    func testAPictureWithAHoleInItsCodeIsRefusedAndAWholeOneIsNot() async throws {
        let side = 600
        var seed: UInt32 = 7
        let noise = Data((0..<side * side * 4).map { at -> UInt8 in
            seed = seed &* 1_664_525 &+ 1_013_904_223
            return at % 4 == 3 ? 255 : UInt8(seed >> 24)
        })
        let picture = try XCTUnwrap(CGImage(
            width: side, height: side, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: side * 4,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
            provider: try XCTUnwrap(CGDataProvider(data: noise as CFData)), decode: nil, shouldInterpolate: false, intent: .defaultIntent
        ))
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("holes-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        for type in [UTType.jpeg, .png, .heic] {
            let written = NSMutableData()
            let destination = try XCTUnwrap(CGImageDestinationCreateWithData(written, type.identifier as CFString, 1, nil))
            CGImageDestinationAddImage(destination, picture, nil)
            XCTAssertTrue(CGImageDestinationFinalize(destination))
            let file = folder.appendingPathComponent("picture.\(type.preferredFilenameExtension ?? "bin")")
            var bytes = written as Data
            XCTAssertGreaterThan(bytes.count, 60_000, type.identifier)
            try bytes.write(to: file)
            try await JXLEngine.shared.refuseBroken(at: file)

            bytes.replaceSubrange(bytes.count / 2..<bytes.count / 2 + 20_000, with: Data(count: 20_000))
            try bytes.write(to: file)
            if type != .png { XCTAssertNoThrow(try JXLCutFile.refuse(at: file), type.identifier) }
            do {
                try await JXLEngine.shared.refuseBroken(at: file)
                XCTFail("\(type.identifier) with a hole passed")
            } catch let error as JXLError {
                XCTAssertEqual(error.message, type == .png ? "This file is cut short." : "This file is damaged.", type.identifier)
            }
        }
    }

    func testASmallPictureWithSharpColorsPassesTheSecondLook() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("small-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        for size in [CGSize(width: 96, height: 72), CGSize(width: 192, height: 144), CGSize(width: 480, height: 360)] {
            func drawn(hidden: Bool) throws -> URL {
                let picture = UIGraphicsImageRenderer(size: size, format: format).image { context in
                    UIColor(red: 0.16, green: 0.48, blue: 0.82, alpha: 1).setFill()
                    context.fill(CGRect(origin: .zero, size: size))
                    UIColor(red: 0.94, green: 0.57, blue: 0.24, alpha: 1).setFill()
                    context.cgContext.fillEllipse(in: CGRect(x: size.width / 4, y: size.height / 5, width: size.width / 2, height: size.height / 2))
                    UIColor.gray.setFill()
                    if hidden { context.fill(CGRect(x: 0, y: 0, width: 16, height: 16)) }
                }
                let file = folder.appendingPathComponent("\(Int(size.width))-\(hidden).jpg")
                try XCTUnwrap(picture.jpegData(compressionQuality: 0.9)).write(to: file)
                return file
            }
            let whole = try drawn(hidden: false)
            let stored = try await JXLEngine.shared.encodeFile(at: whole).bytes
            let apart = JXLSecondLook.apart(original: whole, stored: stored)
            let (old, new) = (UIImage(contentsOfFile: whole.path)?.preparingForDisplay(), UIImage(data: stored)?.preparingForDisplay())
            let wider = JXLSecondLook.worst(old, new, side: Int(size.width) / 4)
            print("SMALL | \(Int(size.width)) pixels wide | \([apart, wider].map { $0.map { String(format: "%.1f", $0) } ?? "nothing" }.joined(separator: " apart, in spots of 16 pixels "))")
            for (name, data) in [("jpeg", old?.pngData()), ("jpegxl", new?.pngData()), ("jpeg-file", try? Data(contentsOf: whole)), ("jpegxl-file", stored)] {
                guard let data else { continue }
                let kept = XCTAttachment(data: data, uniformTypeIdentifier: name.hasSuffix("file") ? "public.data" : "public.png")
                kept.name = "second-look-\(Int(size.width))-\(name)"
                kept.lifetime = .keepAlways
                add(kept)
            }
            XCTAssertTrue(JXLSecondLook.looksTheSame(original: whole, stored: stored), "\(size)")
            XCTAssertFalse(JXLSecondLook.looksTheSame(original: try drawn(hidden: true), stored: stored), "\(size), a gray corner")
            let shrunk = try await JXLEngine.shared.encodeFile(at: whole, options: JXLEncodeOptions(longerSide: Int(size.width) / 2)).bytes
            XCTAssertFalse(JXLSecondLook.looksTheSame(original: whole, stored: shrunk), "\(size), half as wide")
        }
    }
}
