// SPDX-License-Identifier: MIT
// Off-main-thread image probing and native decoding for formats WKWebView cannot decode at full
// fidelity (10-bit/HDR HEIC, 12/16-bit Apple ProRAW DNG, Camera RAW, AVIF, and TIFF).
// JPEG, 8/16-bit PNG, GIF, WebP, OpenEXR, and Radiance pass directly to rapier-jxl untouched.
// When `preserveProRAWDNG` is enabled (`JXLProRAWDNGSwitch.isEnabled`), ProRAW / LinearRaw DNGs
// bypass ImageIO baking and pass directly to `JXLDNGConverter` so raw samples, opcode lists,
// gain maps, and camera matrices stay intact inside a DNG 1.7 container (`Compression = 52546`).
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

enum JXLAdmittedSource: Sendable {
    case passThroughData(data: Data, mime: String, width: Int, height: Int, bitDepth: Int, isJPEG: Bool)
    case passThroughFile(url: URL, byteCount: Int, mime: String, width: Int, height: Int, bitDepth: Int, isJPEG: Bool)
    case proRAWDNGData(data: Data, width: Int, height: Int, bitDepth: Int, tileWidth: Int, tileHeight: Int)
    case proRAWDNGFile(url: URL, byteCount: Int, width: Int, height: Int, bitDepth: Int, tileWidth: Int, tileHeight: Int)
    case decodedPixels(
        rgbaBytes: Data,
        width: Int,
        height: Int,
        bitDepth: Int,
        colorSpace: String,
        transferFunction: String?,
        iccProfile: Data?,
        exifBytes: Data?,
        xmpPacket: String?,
        locationRemoved: Bool,
        originalBytes: Int,
        gainMapSourceJPEG: Data? = nil
    )
}

enum JXLImageAdmission {

    /// Validates ITU-T T.81 marker framing, scan presence, EOI termination, and ImageIO decodability
    /// so truncated or corrupted JPEGs fail immediately instead of reaching WebContent with bogus 1x1 estimates.
    public static func validateJPEGIntegrity(data: Data, imageSource: CGImageSource, imageIndex: Int = 0) throws {
        try validateJPEGBitstreamFraming(data)
        guard CGImageSourceGetStatusAtIndex(imageSource, imageIndex) == .statusComplete else {
            throw JXLError(code: "JXL_INPUT", message: "JPEG file is incomplete or truncated.")
        }
        let thumbOpts: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceThumbnailMaxPixelSize: 64,
            kCGImageSourceShouldCache: false,
        ]
        let decodedThumb: Bool = autoreleasepool {
            CGImageSourceCreateThumbnailAtIndex(imageSource, imageIndex, thumbOpts as CFDictionary) != nil
        }
        guard decodedThumb else {
            throw JXLError(code: "JXL_INPUT", message: "Damaged JPEG scan could not be decoded.")
        }
    }

    public static func validateJPEGBitstreamFraming(_ data: Data) throws {
        let count = data.count
        guard count >= 4 else {
            throw JXLError(code: "JXL_INPUT", message: "Damaged JPEG file is too short.")
        }
        try data.withUnsafeBytes { raw in
            guard let bytes = raw.baseAddress?.assumingMemoryBound(to: UInt8.self) else {
                throw JXLError(code: "JXL_INPUT", message: "Could not inspect JPEG buffer.")
            }
            guard bytes[0] == 0xFF, bytes[1] == 0xD8 else {
                throw JXLError(code: "JXL_INPUT", message: "JPEG file is missing its start-of-image marker.")
            }
            var at = 2
            var sawSOF = false
            var sawSOS = false
            var sawEOI = false

            while at < count {
                guard bytes[at] == 0xFF else {
                    throw JXLError(code: "JXL_INPUT", message: "Damaged JPEG marker stream at offset \(at).")
                }
                while at < count && bytes[at] == 0xFF {
                    at += 1
                }
                guard at < count else { break }
                let marker = bytes[at]
                at += 1

                if marker == 0xD9 {
                    sawEOI = true
                    break
                }
                if marker == 0x00 {
                    throw JXLError(code: "JXL_INPUT", message: "Unexpected stuffed zero outside JPEG scan.")
                }
                if marker == 0x01 || (marker >= 0xD0 && marker <= 0xD8) {
                    continue
                }
                guard at + 2 <= count else {
                    throw JXLError(code: "JXL_INPUT", message: "Truncated JPEG marker header.")
                }
                let segLen = (Int(bytes[at]) << 8) | Int(bytes[at + 1])
                guard segLen >= 2, at + segLen <= count else {
                    throw JXLError(code: "JXL_INPUT", message: "Truncated or corrupt JPEG segment length.")
                }
                if (marker >= 0xC0 && marker <= 0xCF) && marker != 0xC4 && marker != 0xC8 && marker != 0xCC {
                    guard segLen >= 8 else {
                        throw JXLError(code: "JXL_INPUT", message: "Corrupt JPEG frame header.")
                    }
                    let h = (Int(bytes[at + 3]) << 8) | Int(bytes[at + 4])
                    let w = (Int(bytes[at + 5]) << 8) | Int(bytes[at + 6])
                    guard w > 0, h > 0 else {
                        throw JXLError(code: "JXL_INPUT", message: "JPEG frame dimensions are zero.")
                    }
                    sawSOF = true
                }
                at += segLen

                if marker == 0xDA {
                    guard sawSOF else {
                        throw JXLError(code: "JXL_INPUT", message: "JPEG scan appears before frame header.")
                    }
                    sawSOS = true
                    // Walk entropy-coded scan until the next unstuffed marker.
                    var scanBytes = 0
                    while at < count {
                        if bytes[at] != 0xFF {
                            at += 1
                            scanBytes += 1
                            continue
                        }
                        var ffRun = at
                        while ffRun < count && bytes[ffRun] == 0xFF {
                            ffRun += 1
                        }
                        guard ffRun < count else {
                            throw JXLError(code: "JXL_INPUT", message: "Truncated JPEG entropy scan.")
                        }
                        let nextMarker = bytes[ffRun]
                        if nextMarker == 0x00 {
                            scanBytes += (ffRun - at) + 1
                            at = ffRun + 1
                            continue
                        }
                        if nextMarker >= 0xD0 && nextMarker <= 0xD7 {
                            at = ffRun + 1
                            continue
                        }
                        // Valid next marker (e.g. EOI 0xD9, next progressive SOS 0xDA, DHT 0xC4, DQT 0xDB, DRI 0xDD, APPn, COM)
                        at = ffRun - 1
                        break
                    }
                    guard scanBytes > 0 else {
                        throw JXLError(code: "JXL_INPUT", message: "JPEG scan contains no image data.")
                    }
                }
            }

            guard sawSOF && sawSOS && sawEOI else {
                throw JXLError(code: "JXL_INPUT", message: "Incomplete or truncated JPEG file.")
            }
        }
    }


    /// Returns `true` when a JPEG uses a 4-component (CMYK / YCCK) frame or non-RGB/Gray color model
    /// that must be color-managed through ImageIO rather than passed raw to `rapier-jxl`'s YCbCr transcoder.
    public static func requiresColorManagedJPEGDecode(data: Data) -> Bool {
        if let sofComponents = parseJPEGFrameComponents(in: data), sofComponents != 1 && sofComponents != 3 {
            return true
        }
        let opts: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let src = CGImageSourceCreateWithData(data as CFData, opts as CFDictionary),
              let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any] else {
            return false
        }
        return isNonRGBOrGrayColorModel(in: props)
    }

    public static func requiresColorManagedJPEGDecode(at url: URL) -> Bool {
        if let handle = try? FileHandle(forReadingFrom: url) {
            let head = (try? handle.read(upToCount: 65_536)) ?? Data()
            try? handle.close()
            if let sofComponents = parseJPEGFrameComponents(in: head), sofComponents != 1 && sofComponents != 3 {
                return true
            }
        }
        let opts: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let src = CGImageSourceCreateWithURL(url as CFURL, opts as CFDictionary),
              let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any] else {
            return false
        }
        return isNonRGBOrGrayColorModel(in: props)
    }

    private static func isNonRGBOrGrayColorModel(in properties: [CFString: Any]) -> Bool {
        guard let model = properties[kCGImagePropertyColorModel] as? String else {
            return false
        }
        if model == (kCGImagePropertyColorModelRGB as String) || model == (kCGImagePropertyColorModelGray as String) {
            return false
        }
        return true
    }

    static func parseJPEGFrameComponents(in data: Data) -> Int? {
        let count = data.count
        guard count >= 4 else { return nil }
        return data.withUnsafeBytes { raw -> Int? in
            guard let bytes = raw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return nil }
            guard bytes[0] == 0xFF, bytes[1] == 0xD8 else { return nil }
            var at = 2
            while at + 1 < count {
                if bytes[at] != 0xFF {
                    at += 1
                    continue
                }
                while at < count && bytes[at] == 0xFF {
                    at += 1
                }
                guard at < count else { break }
                let marker = bytes[at]
                at += 1
                if marker == 0xD9 || marker == 0xDA { break }
                if marker == 0x00 || marker == 0x01 || (marker >= 0xD0 && marker <= 0xD8) { continue }
                guard at + 2 <= count else { break }
                let segLen = (Int(bytes[at]) << 8) | Int(bytes[at + 1])
                guard segLen >= 2 else { break }
                if (marker >= 0xC0 && marker <= 0xCF) && marker != 0xC4 && marker != 0xC8 && marker != 0xCC {
                    guard segLen >= 8, at + 8 <= count else { return nil }
                    return Int(bytes[at + 7])
                }
                guard at + segLen <= count else { break }
                at += segLen
            }
            return nil
        }
    }

    static func admit(
        data: Data,
        fileName: String? = nil,
        preserveProRAWDNG: Bool = JXLProRAWDNGSwitch.isEnabled,
        removeLocation: Bool = false,
        memoryGuard: JXLMemoryGuard? = nil,
        effort: Int = 7,
        maxPixels: Int? = nil,
        longerSide: Int? = nil,
        crop: JXLCropSpec? = nil
    ) throws -> JXLAdmittedSource {
        guard !data.isEmpty else {
            throw JXLError(code: "JXL_INPUT", message: "Input image data is empty.")
        }

        if crop == nil && preserveProRAWDNG && JXLDNGConverter.canConvertAsProRAWDNG(data: data),
           let info = try? JXLDNGConverter.inspect(data: data) {
            return .proRAWDNGData(
                data: data,
                width: info.width,
                height: info.height,
                bitDepth: info.bitsPerSample,
                tileWidth: info.tileWidth,
                tileHeight: info.tileHeight
            )
        }

        if let hdrSource = probeHDRFormat(data: data, fileName: fileName) {
            return .passThroughData(
                data: data,
                mime: hdrSource.mime,
                width: hdrSource.width,
                height: hdrSource.height,
                bitDepth: 32,
                isJPEG: false
            )
        }

        let options: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let imageSource = CGImageSourceCreateWithData(data as CFData, options as CFDictionary),
              let utiString = CGImageSourceGetType(imageSource) as String?,
              CGImageSourceGetCount(imageSource) >= 1 else {
            throw JXLError(code: "JXL_INPUT", message: "Input image is damaged or in an unsupported format.")
        }

        let primaryIndex = CGImageSourceGetPrimaryImageIndex(imageSource)
        let props = (CGImageSourceCopyPropertiesAtIndex(imageSource, primaryIndex, nil) as? [CFString: Any]) ?? [:]
        guard let rawW = props[kCGImagePropertyPixelWidth] as? Int,
              let rawH = props[kCGImagePropertyPixelHeight] as? Int,
              rawW > 0, rawH > 0 else {
            throw JXLError(code: "JXL_INPUT", message: "Input image header is damaged or missing dimensions.")
        }
        if utiString == UTType.jpeg.identifier || utiString == "public.jpeg" {
            try validateJPEGIntegrity(data: data, imageSource: imageSource, imageIndex: primaryIndex)
        }
        let orientation = (props[kCGImagePropertyOrientation] as? UInt32) ?? 1
        let (orientedW, orientedH) = swapsDimensions(orientation: orientation) ? (rawH, rawW) : (rawW, rawH)
        let depth = (props[kCGImagePropertyDepth] as? Int) ?? 8

        let needsHostColorConversion = (utiString == UTType.jpeg.identifier || utiString == "public.jpeg")
            && (isNonRGBOrGrayColorModel(in: props) || {
                if let comps = parseJPEGFrameComponents(in: data) { return comps != 1 && comps != 3 }
                return false
            }())

        if crop == nil, !needsHostColorConversion, let passMime = passThroughMime(forUTI: utiString) {
            return .passThroughData(
                data: data,
                mime: passMime,
                width: max(1, orientedW),
                height: max(1, orientedH),
                bitDepth: depth > 8 ? 16 : 8,
                isJPEG: passMime == "image/jpeg"
            )
        }

        let gmSource = (crop != nil && (utiString == UTType.jpeg.identifier || utiString == "public.jpeg")) ? data : nil
        return try decodeHostImageSource(
            imageSource,
            imageIndex: primaryIndex,
            properties: props,
            removeLocation: removeLocation,
            originalBytes: data.count,
            memoryGuard: memoryGuard,
            effort: effort,
            maxPixels: maxPixels,
            longerSide: longerSide,
            crop: crop,
            gainMapSourceJPEG: gmSource
        )
    }

    static func admit(
        fileURL: URL,
        preserveProRAWDNG: Bool = JXLProRAWDNGSwitch.isEnabled,
        removeLocation: Bool = false,
        memoryGuard: JXLMemoryGuard? = nil,
        effort: Int = 7,
        maxPixels: Int? = nil,
        longerSide: Int? = nil,
        crop: JXLCropSpec? = nil
    ) throws -> JXLAdmittedSource {
        let values = try fileURL.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
        let byteCount = values.fileSize ?? 0
        guard byteCount > 0 else {
            throw JXLError(code: "JXL_INPUT", message: "Input file '\(fileURL.lastPathComponent)' is empty.")
        }

        if crop == nil && preserveProRAWDNG && JXLSignature.isDNG(at: fileURL),
           let mapped = try? Data(contentsOf: fileURL, options: .mappedIfSafe),
           JXLDNGConverter.canConvertAsProRAWDNG(data: mapped),
           let info = try? JXLDNGConverter.inspect(data: mapped) {
            return .proRAWDNGFile(
                url: fileURL,
                byteCount: byteCount,
                width: info.width,
                height: info.height,
                bitDepth: info.bitsPerSample,
                tileWidth: info.tileWidth,
                tileHeight: info.tileHeight
            )
        }

        let headHandle = try FileHandle(forReadingFrom: fileURL)
        let head = (try? headHandle.read(upToCount: 256)) ?? Data()
        try? headHandle.close()

        if let hdrSource = probeHDRFormat(data: head, fileName: fileURL.lastPathComponent) {
            return .passThroughFile(
                url: fileURL,
                byteCount: byteCount,
                mime: hdrSource.mime,
                width: hdrSource.width,
                height: hdrSource.height,
                bitDepth: 32,
                isJPEG: false
            )
        }

        let options: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let imageSource = CGImageSourceCreateWithURL(fileURL as CFURL, options as CFDictionary),
              let utiString = CGImageSourceGetType(imageSource) as String?,
              CGImageSourceGetCount(imageSource) >= 1 else {
            throw JXLError(code: "JXL_INPUT", message: "Input file '\(fileURL.lastPathComponent)' is damaged or unsupported.")
        }

        let primaryIndex = CGImageSourceGetPrimaryImageIndex(imageSource)
        let props = (CGImageSourceCopyPropertiesAtIndex(imageSource, primaryIndex, nil) as? [CFString: Any]) ?? [:]
        guard let rawW = props[kCGImagePropertyPixelWidth] as? Int,
              let rawH = props[kCGImagePropertyPixelHeight] as? Int,
              rawW > 0, rawH > 0 else {
            throw JXLError(code: "JXL_INPUT", message: "Input file '\(fileURL.lastPathComponent)' has a damaged header.")
        }
        if utiString == UTType.jpeg.identifier || utiString == "public.jpeg" {
            let mapped = try Data(contentsOf: fileURL, options: .mappedIfSafe)
            try validateJPEGIntegrity(data: mapped, imageSource: imageSource, imageIndex: primaryIndex)
        }
        let orientation = (props[kCGImagePropertyOrientation] as? UInt32) ?? 1
        let (orientedW, orientedH) = swapsDimensions(orientation: orientation) ? (rawH, rawW) : (rawW, rawH)
        let depth = (props[kCGImagePropertyDepth] as? Int) ?? 8

        let needsHostColorConversion = (utiString == UTType.jpeg.identifier || utiString == "public.jpeg")
            && (isNonRGBOrGrayColorModel(in: props) || requiresColorManagedJPEGDecode(at: fileURL))

        if crop == nil, !needsHostColorConversion, let passMime = passThroughMime(forUTI: utiString) {
            return .passThroughFile(
                url: fileURL,
                byteCount: byteCount,
                mime: passMime,
                width: max(1, orientedW),
                height: max(1, orientedH),
                bitDepth: depth > 8 ? 16 : 8,
                isJPEG: passMime == "image/jpeg"
            )
        }

        let gmSource = (crop != nil && (utiString == UTType.jpeg.identifier || utiString == "public.jpeg"))
            ? (try? Data(contentsOf: fileURL, options: .mappedIfSafe))
            : nil
        return try decodeHostImageSource(
            imageSource,
            imageIndex: primaryIndex,
            properties: props,
            removeLocation: removeLocation,
            originalBytes: byteCount,
            memoryGuard: memoryGuard,
            effort: effort,
            maxPixels: maxPixels,
            longerSide: longerSide,
            crop: crop,
            gainMapSourceJPEG: gmSource
        )
    }

    // MARK: - Host ImageIO 8/16-bit Decoder (HEIC, ProRAW DNG when switch off, RAW, AVIF, TIFF)

    static func preflightHostDecodeAdmission(
        width: Int,
        height: Int,
        bitDepth: Int,
        originalBytes: Int,
        memoryGuard: JXLMemoryGuard?,
        effort: Int,
        maxPixels: Int?,
        longerSide: Int?
    ) throws -> (targetWidth: Int, targetHeight: Int) {
        guard width > 0, height > 0 else {
            throw JXLError(code: "JXL_DIMENSIONS", message: "Image dimensions (\(width)x\(height)) must be positive.")
        }
        let (sourcePixels, pxOverflow) = width.multipliedReportingOverflow(by: height)
        if pxOverflow || sourcePixels > 268_435_456 {
            throw JXLError(code: "JXL_DIMENSIONS", message: "Image dimensions (\(width)x\(height)) exceed 268 MP ceiling.")
        }
        if let maxPixels, sourcePixels > maxPixels {
            throw JXLError(code: "JXL_DIMENSIONS", message: "Image (\(width)x\(height)) exceeds maxPixels (\(maxPixels)).")
        }

        var targetW = width
        var targetH = height
        if let side = longerSide, side > 0, max(width, height) > side {
            if width >= height {
                targetW = side
                targetH = max(1, Int((Double(height) * Double(side) / Double(width)).rounded()))
            } else {
                targetH = side
                targetW = max(1, Int((Double(width) * Double(side) / Double(height)).rounded()))
            }
        }

        if let memoryGuard {
            _ = try memoryGuard.checkAdmission(
                width: targetW,
                height: targetH,
                bitDepth: bitDepth,
                effort: effort,
                isLosslessJPEGRecompress: false,
                hostDecodedPixels: true,
                inputFileBytes: originalBytes
            )
        }
        return (targetW, targetH)
    }

    private static func decodeHostImageSource(
        _ imageSource: CGImageSource,
        imageIndex: Int = 0,
        properties: [CFString: Any],
        removeLocation: Bool,
        originalBytes: Int,
        memoryGuard: JXLMemoryGuard? = nil,
        effort: Int = 7,
        maxPixels: Int? = nil,
        longerSide: Int? = nil,
        crop: JXLCropSpec? = nil,
        gainMapSourceJPEG: Data? = nil
    ) throws -> JXLAdmittedSource {
        let hostDecodeLongerSide = (crop == nil) ? longerSide : nil
        let orientation = (properties[kCGImagePropertyOrientation] as? UInt32) ?? 1
        let propW = (properties[kCGImagePropertyPixelWidth] as? Int) ?? 0
        let propH = (properties[kCGImagePropertyPixelHeight] as? Int) ?? 0
        let propDepth = ((properties[kCGImagePropertyDepth] as? Int) ?? 8) > 8 ? 16 : 8

        var preflightTarget: (targetWidth: Int, targetHeight: Int)?
        var orientedHeaderDims: (w: Int, h: Int)?
        if propW > 0 && propH > 0 {
            let (orientedPropW, orientedPropH) = swapsDimensions(orientation: orientation) ? (propH, propW) : (propW, propH)
            orientedHeaderDims = (orientedPropW, orientedPropH)
            preflightTarget = try preflightHostDecodeAdmission(
                width: orientedPropW,
                height: orientedPropH,
                bitDepth: propDepth,
                originalBytes: originalBytes,
                memoryGuard: memoryGuard,
                effort: effort,
                maxPixels: maxPixels,
                longerSide: hostDecodeLongerSide
            )
        }

        let shouldSubsampleDuringDecode: Bool = {
            guard crop == nil,
                  let headerDims = orientedHeaderDims,
                  let target = preflightTarget,
                  (target.targetWidth < headerDims.w || target.targetHeight < headerDims.h) else {
                return false
            }
            if propDepth <= 8 {
                return true
            }
            if let memoryGuard {
                // As checkAdmission: 0 means the free memory is unknown.
                let full16Bytes = UInt64(headerDims.w) * UInt64(headerDims.h) * 16 + JXLMemoryGuard.hostSafetyFloorBytes
                let available = memoryGuard.availableHostMemoryBytes
                return available > 0 && full16Bytes > available
            }
            return false
        }()

        let decodedSurface: (pixelData: Data, outW: Int, outH: Int, targetBitDepth: Int, renderSpace: CGColorSpace, hasAlpha: Bool, use16Bit: Bool) = try autoreleasepool {
            let cgImage: CGImage
            let effectiveOrientation: UInt32
            if shouldSubsampleDuringDecode, let target = preflightTarget {
                let thumbOpts: [CFString: Any] = [
                    kCGImageSourceShouldCache: false,
                    kCGImageSourceCreateThumbnailFromImageAlways: true,
                    kCGImageSourceCreateThumbnailWithTransform: true,
                    kCGImageSourceThumbnailMaxPixelSize: max(target.targetWidth, target.targetHeight),
                    kCGImageSourceShouldAllowFloat: true,
                ]
                if let subsampled = CGImageSourceCreateThumbnailAtIndex(imageSource, imageIndex, thumbOpts as CFDictionary) {
                    cgImage = subsampled
                    effectiveOrientation = 1
                } else {
                    let decodeOpts: [CFString: Any] = [
                        kCGImageSourceShouldCache: false,
                        kCGImageSourceShouldAllowFloat: true,
                    ]
                    guard let full = CGImageSourceCreateImageAtIndex(imageSource, imageIndex, decodeOpts as CFDictionary) else {
                        throw JXLError(code: "JXL_INPUT", message: "ImageIO could not decode input image.")
                    }
                    cgImage = full
                    effectiveOrientation = orientation
                }
            } else {
                let decodeOpts: [CFString: Any] = [
                    kCGImageSourceShouldCache: false,
                    kCGImageSourceShouldAllowFloat: true,
                ]
                guard let full = CGImageSourceCreateImageAtIndex(imageSource, imageIndex, decodeOpts as CFDictionary) else {
                    throw JXLError(code: "JXL_INPUT", message: "ImageIO could not decode input image.")
                }
                cgImage = full
                effectiveOrientation = orientation
            }

            let srcW = cgImage.width
            let srcH = cgImage.height
            let (fullOutW, fullOutH) = swapsDimensions(orientation: effectiveOrientation) ? (srcH, srcW) : (srcW, srcH)
            let use16Bit = cgImage.bitsPerComponent > 8 || (propDepth > 8 && effectiveOrientation == orientation && !shouldSubsampleDuringDecode)
            let targetBitDepth = use16Bit ? 16 : 8

            let (outW, outH) = try preflightHostDecodeAdmission(
                width: fullOutW,
                height: fullOutH,
                bitDepth: targetBitDepth,
                originalBytes: originalBytes,
                memoryGuard: memoryGuard,
                effort: effort,
                maxPixels: maxPixels,
                longerSide: hostDecodeLongerSide
            )

            let bytesPerComponent = use16Bit ? 2 : 1
            let (bytesPerRow, rowOverflow) = outW.multipliedReportingOverflow(by: 4 * bytesPerComponent)
            let (totalBytes, totalOverflow) = bytesPerRow.multipliedReportingOverflow(by: outH)
            if rowOverflow || totalOverflow || totalBytes <= 0 {
                throw JXLError(code: "JXL_DIMENSIONS", message: "Image buffer size overflowed for \(outW)x\(outH).")
            }

            var buf = Data(count: totalBytes)

            let sourceColorSpace = cgImage.colorSpace
            let isP3 = sourceColorSpace?.name == CGColorSpace.displayP3
            let renderSpace: CGColorSpace = {
                if let sourceColorSpace, sourceColorSpace.model == .rgb {
                    return sourceColorSpace
                }
                if isP3, let p3 = CGColorSpace(name: CGColorSpace.displayP3) {
                    return p3
                }
                return CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
            }()

            var bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
            if use16Bit {
                bitmapInfo.insert(.byteOrder16Little)
            } else {
                bitmapInfo.insert(.byteOrder32Big)
            }

            let isScaled = (outW != fullOutW || outH != fullOutH)
            let renderedOK = buf.withUnsafeMutableBytes { rawPtr -> Bool in
                guard let base = rawPtr.baseAddress else { return false }
                guard let ctx = CGContext(
                    data: base,
                    width: outW,
                    height: outH,
                    bitsPerComponent: bytesPerComponent * 8,
                    bytesPerRow: bytesPerRow,
                    space: renderSpace,
                    bitmapInfo: bitmapInfo.rawValue
                ) else {
                    return false
                }
                ctx.interpolationQuality = isScaled ? .high : .none
                applyOrientationTransform(to: ctx, orientation: effectiveOrientation, width: outW, height: outH)
                let drawRect = swapsDimensions(orientation: effectiveOrientation)
                    ? CGRect(x: 0, y: 0, width: outH, height: outW)
                    : CGRect(x: 0, y: 0, width: outW, height: outH)
                ctx.draw(cgImage, in: drawRect)
                return true
            }

            guard renderedOK else {
                throw JXLError(code: "JXL_PLATFORM", message: "Could not render ImageIO surface into RGBA buffer.")
            }

            let hasAlpha = cgImage.alphaInfo != .none
                && cgImage.alphaInfo != .noneSkipLast
                && cgImage.alphaInfo != .noneSkipFirst
            return (buf, outW, outH, targetBitDepth, renderSpace, hasAlpha, use16Bit)
        }

        var pixelData = decodedSurface.pixelData
        var outW = decodedSurface.outW
        var outH = decodedSurface.outH
        let targetBitDepth = decodedSurface.targetBitDepth
        let renderSpace = decodedSurface.renderSpace

        if decodedSurface.hasAlpha {
            unpremultiplyInPlace(&pixelData, is16Bit: decodedSurface.use16Bit)
        }

        if let crop {
            if decodedSurface.use16Bit {
                let cropped = JXLCropMath.cropPixels16(pixelData, width: outW, height: outH, crop: crop)
                pixelData = cropped.data
                outW = cropped.width
                outH = cropped.height
            } else {
                let cropped = JXLCropMath.cropPixels8(pixelData, width: outW, height: outH, crop: crop)
                pixelData = cropped.data
                outW = cropped.width
                outH = cropped.height
            }
        }

        let (colorSpaceName, transferFunction, iccData) = resolveColorDeclaration(for: renderSpace)
        let (exifData, removedExifGPS) = buildNormalizedExifTIFF(
            from: properties,
            removeLocation: removeLocation,
            targetWidth: outW,
            targetHeight: outH
        )
        let (xmpPacket, removedXmpGPS) = extractNormalizedXMP(from: imageSource, removeLocation: removeLocation)

        return .decodedPixels(
            rgbaBytes: pixelData,
            width: outW,
            height: outH,
            bitDepth: targetBitDepth,
            colorSpace: colorSpaceName,
            transferFunction: transferFunction,
            iccProfile: iccData,
            exifBytes: exifData,
            xmpPacket: xmpPacket,
            locationRemoved: removedExifGPS || removedXmpGPS,
            originalBytes: originalBytes,
            gainMapSourceJPEG: gainMapSourceJPEG
        )
    }

    private static func resolveColorDeclaration(for space: CGColorSpace) -> (colorSpace: String, transferFunction: String?, icc: Data?) {
        let name = (space.name as String?) ?? ""
        switch name {
        case "kCGColorSpaceITUR_2100_HLG":
            return ("rec2020", "hlg", nil)
        case "kCGColorSpaceITUR_2100_PQ":
            return ("rec2020", "pq", nil)
        case "kCGColorSpaceDisplayP3_HLG":
            return ("display-p3", "hlg", nil)
        case "kCGColorSpaceDisplayP3_PQ", "kCGColorSpaceDisplayP3_PQ_EOTF":
            return ("display-p3", "pq", nil)
        case "kCGColorSpaceExtendedLinearITUR_2020", "kCGColorSpaceLinearITUR_2020":
            return ("rec2020", "linear", nil)
        case "kCGColorSpaceITUR_2020", "kCGColorSpaceITUR_2020_sRGBGamma":
            return ("rec2020", "srgb", nil)
        case "kCGColorSpaceExtendedLinearDisplayP3", "kCGColorSpaceLinearDisplayP3":
            return ("display-p3", "linear", nil)
        case "kCGColorSpaceDisplayP3", "kCGColorSpaceExtendedDisplayP3":
            return ("display-p3", "srgb", nil)
        case "kCGColorSpaceLinearSRGB", "kCGColorSpaceExtendedLinearSRGB":
            return ("srgb", "linear", nil)
        case "kCGColorSpaceSRGB", "kCGColorSpaceExtendedSRGB":
            return ("srgb", nil, nil)
        default:
            if let icc = space.copyICCData() as Data?, icc.count >= 132 {
                return ("srgb", nil, icc)
            }
            return ("srgb", nil, nil)
        }
    }

    static func buildNormalizedExifTIFF(
        from properties: [CFString: Any],
        removeLocation: Bool,
        targetWidth: Int? = nil,
        targetHeight: Int? = nil
    ) -> (exif: Data?, removedLocation: Bool) {
        let gpsDict = properties[kCGImagePropertyGPSDictionary] as? [CFString: Any]
        let hadGPS = gpsDict != nil && !(gpsDict?.isEmpty ?? true)

        var exifDict = properties[kCGImagePropertyExifDictionary] as? [CFString: Any]
        let exifAuxDict = properties[kCGImagePropertyExifAuxDictionary] as? [CFString: Any]
        let iptcDict = properties[kCGImagePropertyIPTCDictionary] as? [CFString: Any]
        let makerAppleDict = properties[kCGImagePropertyMakerAppleDictionary] as? [CFString: Any]
        var tiffDict = (properties[kCGImagePropertyTIFFDictionary] as? [CFString: Any]) ?? [:]
        let interestingTIFFKeys: [CFString] = [
            kCGImagePropertyTIFFMake,
            kCGImagePropertyTIFFModel,
            kCGImagePropertyTIFFDateTime,
            kCGImagePropertyTIFFSoftware,
            kCGImagePropertyTIFFArtist,
            kCGImagePropertyTIFFCopyright,
        ]
        let hasCameraTIFF = interestingTIFFKeys.contains { tiffDict[$0] != nil }
        let hasMetadata = (exifDict != nil && !(exifDict?.isEmpty ?? true))
            || (exifAuxDict != nil && !(exifAuxDict?.isEmpty ?? true))
            || (iptcDict != nil && !(iptcDict?.isEmpty ?? true))
            || (makerAppleDict != nil && !(makerAppleDict?.isEmpty ?? true))
            || hasCameraTIFF
            || (!removeLocation && hadGPS)

        guard hasMetadata else {
            return (nil, removeLocation && hadGPS)
        }

        tiffDict[kCGImagePropertyTIFFOrientation] = 1
        if let targetWidth, let targetHeight, targetWidth > 0, targetHeight > 0 {
            var updatedExif = exifDict ?? [:]
            updatedExif[kCGImagePropertyExifPixelXDimension] = targetWidth
            updatedExif[kCGImagePropertyExifPixelYDimension] = targetHeight
            exifDict = updatedExif
        }
        var outProps: [CFString: Any] = [
            kCGImagePropertyOrientation: 1,
            kCGImagePropertyTIFFDictionary: tiffDict,
        ]
        if let exifDict, !exifDict.isEmpty {
            outProps[kCGImagePropertyExifDictionary] = exifDict
        }
        if let exifAuxDict, !exifAuxDict.isEmpty {
            outProps[kCGImagePropertyExifAuxDictionary] = exifAuxDict
        }
        if let iptcDict, !iptcDict.isEmpty {
            outProps[kCGImagePropertyIPTCDictionary] = iptcDict
        }
        if let makerAppleDict, !makerAppleDict.isEmpty {
            outProps[kCGImagePropertyMakerAppleDictionary] = makerAppleDict
        }
        if !removeLocation, let gpsDict, !gpsDict.isEmpty {
            outProps[kCGImagePropertyGPSDictionary] = gpsDict
        }

        let srgb = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        var pixel: [UInt8] = [0, 0, 0, 255]
        guard let provider = CGDataProvider(data: Data(pixel) as CFData),
              let tinyImage = CGImage(
                  width: 1,
                  height: 1,
                  bitsPerComponent: 8,
                  bitsPerPixel: 32,
                  bytesPerRow: 4,
                  space: srgb,
                  bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue),
                  provider: provider,
                  decode: nil,
                  shouldInterpolate: false,
                  intent: .defaultIntent
              ) else {
            return (nil, removeLocation && hadGPS)
        }

        let buf = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(buf, UTType.jpeg.identifier as CFString, 1, nil) else {
            return (nil, removeLocation && hadGPS)
        }
        CGImageDestinationAddImage(dest, tinyImage, outProps as CFDictionary)
        guard CGImageDestinationFinalize(dest) else {
            return (nil, removeLocation && hadGPS)
        }

        let jpegBytes = [UInt8](buf as Data)
        var at = 2
        while at + 10 <= jpegBytes.count && jpegBytes[at] == 0xFF {
            let marker = jpegBytes[at + 1]
            if marker == 0xDA || marker == 0xD9 { break }
            if marker == 0xFF { at += 1; continue }
            if (marker >= 0xD0 && marker <= 0xD8) || marker == 0x01 { at += 2; continue }
            let segLen = (Int(jpegBytes[at + 2]) << 8) | Int(jpegBytes[at + 3])
            let segEnd = at + 2 + segLen
            guard segLen >= 8, segEnd <= jpegBytes.count else { break }
            if marker == 0xE1 && segLen > 14,
               jpegBytes[at + 4] == 0x45,
               jpegBytes[at + 5] == 0x78,
               jpegBytes[at + 6] == 0x69,
               jpegBytes[at + 7] == 0x66,
               jpegBytes[at + 8] == 0x00,
               jpegBytes[at + 9] == 0x00 {
                var tiffSlice = Data(jpegBytes[(at + 10)..<segEnd])
                if JXLSignature.isTIFF(tiffSlice) {
                    if let targetWidth, let targetHeight, targetWidth > 0, targetHeight > 0 {
                        patchTIFFDimensions(&tiffSlice, width: targetWidth, height: targetHeight)
                    }
                    return (tiffSlice, removeLocation && hadGPS)
                }
            }
            at = segEnd
        }
        return (nil, removeLocation && hadGPS)
    }


    private static func patchTIFFDimensions(_ tiff: inout Data, width: Int, height: Int) {
        guard tiff.count >= 8, width > 0, height > 0 else { return }
        let little: Bool
        if tiff[0] == 0x49 && tiff[1] == 0x49 {
            little = true
        } else if tiff[0] == 0x4D && tiff[1] == 0x4D {
            little = false
        } else {
            return
        }
        func readU16(_ off: Int) -> UInt16 {
            guard off >= 0, off + 2 <= tiff.count else { return 0 }
            return little
                ? (UInt16(tiff[off]) | (UInt16(tiff[off + 1]) << 8))
                : ((UInt16(tiff[off]) << 8) | UInt16(tiff[off + 1]))
        }
        func readU32(_ off: Int) -> Int {
            guard off >= 0, off + 4 <= tiff.count else { return 0 }
            let val: UInt32 = little
                ? (UInt32(tiff[off]) | (UInt32(tiff[off + 1]) << 8) | (UInt32(tiff[off + 2]) << 16) | (UInt32(tiff[off + 3]) << 24))
                : ((UInt32(tiff[off]) << 24) | (UInt32(tiff[off + 1]) << 16) | (UInt32(tiff[off + 2]) << 8) | UInt32(tiff[off + 3]))
            return Int(val)
        }
        func writeDim(entryOffset: Int, type: UInt16, value: Int) {
            guard readU32(entryOffset + 4) == 1, entryOffset + 12 <= tiff.count else { return }
            let valOff = entryOffset + 8
            if type == 3 && value <= 0xFFFF {
                if little {
                    tiff[valOff] = UInt8(value & 0xFF)
                    tiff[valOff + 1] = UInt8((value >> 8) & 0xFF)
                } else {
                    tiff[valOff] = UInt8((value >> 8) & 0xFF)
                    tiff[valOff + 1] = UInt8(value & 0xFF)
                }
            } else if type == 3 || type == 4 {
                if type == 3 {
                    tiff[entryOffset + 2] = little ? 4 : 0
                    tiff[entryOffset + 3] = little ? 0 : 4
                }
                let v = UInt32(clamping: value)
                if little {
                    tiff[valOff] = UInt8(v & 0xFF)
                    tiff[valOff + 1] = UInt8((v >> 8) & 0xFF)
                    tiff[valOff + 2] = UInt8((v >> 16) & 0xFF)
                    tiff[valOff + 3] = UInt8((v >> 24) & 0xFF)
                } else {
                    tiff[valOff] = UInt8((v >> 24) & 0xFF)
                    tiff[valOff + 1] = UInt8((v >> 16) & 0xFF)
                    tiff[valOff + 2] = UInt8((v >> 8) & 0xFF)
                    tiff[valOff + 3] = UInt8(v & 0xFF)
                }
            }
        }
        guard readU16(2) == 42 else { return }
        let ifd0 = readU32(4)
        guard ifd0 > 0, ifd0 + 2 <= tiff.count else { return }
        let count0 = Int(readU16(ifd0))
        var exifIFD = 0
        for i in 0..<count0 {
            let entry = ifd0 + 2 + i * 12
            guard entry + 12 <= tiff.count else { break }
            let tag = readU16(entry)
            let typ = readU16(entry + 2)
            if tag == 0x0100 {
                writeDim(entryOffset: entry, type: typ, value: width)
            } else if tag == 0x0101 {
                writeDim(entryOffset: entry, type: typ, value: height)
            } else if tag == 0x8769 && typ == 4 {
                exifIFD = readU32(entry + 8)
            }
        }
        if exifIFD > 0, exifIFD + 2 <= tiff.count {
            let countExif = Int(readU16(exifIFD))
            for i in 0..<countExif {
                let entry = exifIFD + 2 + i * 12
                guard entry + 12 <= tiff.count else { break }
                let tag = readU16(entry)
                let typ = readU16(entry + 2)
                if tag == 0xA002 {
                    writeDim(entryOffset: entry, type: typ, value: width)
                } else if tag == 0xA003 {
                    writeDim(entryOffset: entry, type: typ, value: height)
                }
            }
        }
    }

    static func extractNormalizedXMP(
        from imageSource: CGImageSource,
        removeLocation: Bool
    ) -> (xmp: String?, removedLocation: Bool) {
        guard let metadata = CGImageSourceCopyMetadataAtIndex(imageSource, CGImageSourceGetPrimaryImageIndex(imageSource), nil),
              let mutable = CGImageMetadataCreateMutableCopy(metadata) else {
            return (nil, false)
        }
        _ = CGImageMetadataSetValueWithPath(mutable, nil, "tiff:Orientation" as CFString, "1" as CFString)
        guard let xmpData = CGImageMetadataCreateXMPData(mutable, nil) as Data?,
              var xmpString = String(data: xmpData, encoding: .utf8) else {
            return (nil, false)
        }
        guard removeLocation else {
            return (xmpString, false)
        }
        var removed = false
        let patterns = [
            "<([\\w-]+:GPS\\w*)\\b[^>]*?(?:/>|>[\\s\\S]*?</\\1\\s*>)",
            "\\s[\\w-]+:GPS\\w*\\s*=\\s*(?:\"[^\"]*\"|'[^']*')",
        ]
        for pattern in patterns {
            if let regex = try? NSRegularExpression(pattern: pattern, options: []) {
                let nsRange = NSRange(xmpString.startIndex..<xmpString.endIndex, in: xmpString)
                if regex.firstMatch(in: xmpString, options: [], range: nsRange) != nil {
                    removed = true
                    xmpString = regex.stringByReplacingMatches(in: xmpString, options: [], range: nsRange, withTemplate: "")
                }
            }
        }
        return (xmpString, removed)
    }

    private static func unpremultiplyInPlace(_ data: inout Data, is16Bit: Bool) {
        if is16Bit {
            data.withUnsafeMutableBytes { raw in
                let samples = raw.bindMemory(to: UInt16.self)
                var i = 0
                while i + 3 < samples.count {
                    let a = UInt32(samples[i + 3])
                    if a > 0 && a < 65_535 {
                        samples[i] = UInt16(min(65_535, (UInt32(samples[i]) * 65_535 + a / 2) / a))
                        samples[i + 1] = UInt16(min(65_535, (UInt32(samples[i + 1]) * 65_535 + a / 2) / a))
                        samples[i + 2] = UInt16(min(65_535, (UInt32(samples[i + 2]) * 65_535 + a / 2) / a))
                    }
                    i += 4
                }
            }
        } else {
            data.withUnsafeMutableBytes { raw in
                let samples = raw.bindMemory(to: UInt8.self)
                var i = 0
                while i + 3 < samples.count {
                    let a = UInt32(samples[i + 3])
                    if a > 0 && a < 255 {
                        samples[i] = UInt8(min(255, (UInt32(samples[i]) * 255 + a / 2) / a))
                        samples[i + 1] = UInt8(min(255, (UInt32(samples[i + 1]) * 255 + a / 2) / a))
                        samples[i + 2] = UInt8(min(255, (UInt32(samples[i + 2]) * 255 + a / 2) / a))
                    }
                    i += 4
                }
            }
        }
    }

    private static func swapsDimensions(orientation: UInt32) -> Bool {
        orientation >= 5 && orientation <= 8
    }

    private static func applyOrientationTransform(to ctx: CGContext, orientation: UInt32, width: Int, height: Int) {
        let w = CGFloat(width)
        let h = CGFloat(height)
        switch orientation {
        case 2:
            ctx.translateBy(x: w, y: 0)
            ctx.scaleBy(x: -1, y: 1)
        case 3:
            ctx.translateBy(x: w, y: h)
            ctx.rotate(by: .pi)
        case 4:
            ctx.translateBy(x: 0, y: h)
            ctx.scaleBy(x: 1, y: -1)
        case 5:
            ctx.translateBy(x: 0, y: h)
            ctx.rotate(by: -.pi / 2)
            ctx.translateBy(x: h, y: 0)
            ctx.scaleBy(x: -1, y: 1)
        case 6:
            ctx.translateBy(x: 0, y: h)
            ctx.rotate(by: -.pi / 2)
        case 7:
            ctx.translateBy(x: w, y: 0)
            ctx.rotate(by: .pi / 2)
            ctx.translateBy(x: h, y: 0)
            ctx.scaleBy(x: -1, y: 1)
        case 8:
            ctx.translateBy(x: w, y: 0)
            ctx.rotate(by: .pi / 2)
        default:
            break
        }
    }

    private static func passThroughMime(forUTI uti: String) -> String? {
        switch uti {
        case UTType.jpeg.identifier, "public.jpeg":
            return "image/jpeg"
        case UTType.png.identifier, "public.png":
            return "image/png"
        case UTType.gif.identifier, "com.compuserve.gif":
            return "image/gif"
        case UTType.webP.identifier, "org.webmproject.webp":
            return "image/webp"
        default:
            return nil
        }
    }

    private static func probeHDRFormat(data: Data, fileName: String?) -> (mime: String, width: Int, height: Int)? {
        let bytes = [UInt8](data.prefix(64))
        if bytes.count >= 4 && bytes[0] == 0x76 && bytes[1] == 0x2F && bytes[2] == 0x31 && bytes[3] == 0x01 {
            return ("image/x-exr", 2048, 2048)
        }
        if bytes.starts(with: Array("#?RADIANCE".utf8)) || bytes.starts(with: Array("#?RGBE".utf8)) {
            return ("image/vnd.radiance", 2048, 2048)
        }
        if let ext = (fileName as NSString?)?.pathExtension.lowercased() {
            if ext == "exr" { return ("image/x-exr", 2048, 2048) }
            if ext == "hdr" { return ("image/vnd.radiance", 2048, 2048) }
        }
        return nil
    }

    static func sniffMime(data: Data, fileName: String?) -> String {
        let head = [UInt8](data.prefix(12))
        if head.starts(with: [0x89, 0x50, 0x4E, 0x47]) { return "image/png" }
        if head.starts(with: [0xFF, 0xD8]) { return "image/jpeg" }
        if head.starts(with: Array("GIF8".utf8)) { return "image/gif" }
        if head.count == 12, head.starts(with: Array("RIFF".utf8)), Array(head[8...]) == Array("WEBP".utf8) {
            return "image/webp"
        }
        if let ext = (fileName as NSString?)?.pathExtension.lowercased(),
           let utType = UTType(filenameExtension: ext),
           let mime = utType.preferredMIMEType {
            return mime
        }
        return "application/octet-stream"
    }
}
