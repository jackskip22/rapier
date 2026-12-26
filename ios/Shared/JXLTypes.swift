// SPDX-License-Identifier: MIT
import CoreGraphics
import CryptoKit
import Foundation
import ImageIO
import Synchronization
import UIKit
import UniformTypeIdentifiers

public enum JXLUTType {
    public static var jpegXL: UTType {
        .jpegxl
    }

    public static var dng: UTType {
        UTType("com.adobe.raw-image") ?? .rawImage
    }

    public static var openEXR: UTType {
        UTType("com.ilm.openexr-image") ?? UTType(filenameExtension: "exr", conformingTo: .image) ?? .image
    }

    public static var radianceHDR: UTType {
        UTType("public.radiance") ?? UTType(filenameExtension: "hdr", conformingTo: .image) ?? .image
    }

    public static var makerFileImportTypes: [UTType] {
        var types: [UTType] = [
            .image,
            .movie,
            .video,
            .audiovisualContent,
            .mpeg2TransportStream,
            .gif,
            .webP,
            .svg,
            .folder,
            jpegXL,
        ]
        let extraExtensions = ["webm", "mkv", "ogv", "ogg", "ts", "mts", "m2ts"]
        for ext in extraExtensions {
            if let ut = UTType(filenameExtension: ext), !types.contains(ut) {
                types.append(ut)
            }
        }
        return types
    }

    public static var libraryFileImportTypes: [UTType] {
        var types: [UTType] = [
            .image,
            .movie,
            .video,
            .audiovisualContent,
            .mpeg2TransportStream,
            .svg,
            .folder,
            jpegXL,
            openEXR,
            radianceHDR,
        ]
        let extraExtensions = ["webm", "mkv", "ogv", "ogg", "ts", "mts", "m2ts"]
        for ext in extraExtensions {
            if let ut = UTType(filenameExtension: ext), !types.contains(ut) {
                types.append(ut)
            }
        }
        return types
    }
}

public enum JXLVideoContainerRoute: Equatable, Sendable {
    public enum AVFoundationContainer: String, Equatable, Sendable {
        case mp4 = "video/mp4"
        case quickTime = "video/quicktime"
    }

    public enum MediabunnyContainer: String, Equatable, Sendable {
        case webm = "video/webm"
        case matroska = "video/x-matroska"
        case ogg = "application/ogg"
        case mpegTS = "video/mp2t"

        public var mimeType: String { rawValue }
    }

    case avFoundation(AVFoundationContainer)
    case mediabunny(MediabunnyContainer)

    public var mimeType: String {
        switch self {
        case .avFoundation(let c): return c.rawValue
        case .mediabunny(let c): return c.rawValue
        }
    }

    public var usesMediabunny: Bool {
        if case .mediabunny = self { return true }
        return false
    }
}

public enum JXLVideoContainerRouter {
    public static let probeHeaderByteCount = 4_096

    private enum ISOBMFFDecision {
        case video(JXLVideoContainerRoute)
        case nonVideo
        case none
    }

    private static let nonVideoISOBMFFBrands: Set<String> = [
        "avif", "avis",
        "heic", "heix", "hevc", "hevx", "heim", "heis",
        "mif1", "msf1",
        "jxl ", "crx ",
    ]

    public static func classify(fileAt url: URL) -> JXLVideoContainerRoute? {
        guard let handle = Log.io.catching("open image classification header", { try FileHandle(forReadingFrom: url) }) else { return nil }
        defer { try? handle.close() }
        guard let head = Log.io.catchingOptional("read image classification header", { try handle.read(upToCount: probeHeaderByteCount) }), !head.isEmpty else {
            return nil
        }
        return classify(headerBytes: head)
    }

    public static func classify(headerBytes data: Data) -> JXLVideoContainerRoute? {
        guard !data.isEmpty else { return nil }
        if isExcludedNonVideoHeader(data) {
            return nil
        }
        switch classifyISOBMFF(data) {
        case .video(let route):
            return route
        case .nonVideo:
            return nil
        case .none:
            break
        }
        if let ebmlRoute = classifyEBML(data) {
            return ebmlRoute
        }
        if let oggRoute = classifyOgg(data) {
            return oggRoute
        }
        if let tsRoute = classifyMPEGTransportStream(data) {
            return tsRoute
        }
        return nil
    }


    private static func readByte(in data: Data, at offset: Int) -> UInt8? {
        guard offset >= 0, offset < data.count else { return nil }
        let idx = data.startIndex + offset
        let value = data[idx]
        return value
    }

    private static func readU32BE(in data: Data, at offset: Int) -> UInt32? {
        guard let b0 = readByte(in: data, at: offset),
              let b1 = readByte(in: data, at: offset + 1),
              let b2 = readByte(in: data, at: offset + 2),
              let b3 = readByte(in: data, at: offset + 3) else {
            return nil
        }
        let w0 = UInt32(b0) << 24
        let w1 = UInt32(b1) << 16
        let w2 = UInt32(b2) << 8
        let w3 = UInt32(b3)
        return w0 | w1 | w2 | w3
    }

    private static func readU64BE(in data: Data, at offset: Int) -> UInt64? {
        guard let hi = readU32BE(in: data, at: offset),
              let lo = readU32BE(in: data, at: offset + 4) else {
            return nil
        }
        return (UInt64(hi) << 32) | UInt64(lo)
    }

    private static func readFourCC(in data: Data, at offset: Int) -> String? {
        guard let b0 = readByte(in: data, at: offset),
              let b1 = readByte(in: data, at: offset + 1),
              let b2 = readByte(in: data, at: offset + 2),
              let b3 = readByte(in: data, at: offset + 3) else {
            return nil
        }
        let bytes = [b0, b1, b2, b3]
        return String(bytes: bytes, encoding: .isoLatin1)
    }

    private static func readASCII(in data: Data, at offset: Int, length: Int) -> String? {
        guard offset >= 0, length >= 0, offset + length <= data.count else { return nil }
        var chars: [UInt8] = []
        chars.reserveCapacity(length)
        for i in 0..<length {
            guard let b = readByte(in: data, at: offset + i) else { return nil }
            if b == 0 { break }
            chars.append(b)
        }
        return String(bytes: chars, encoding: .ascii)
    }

    private static func isExcludedNonVideoHeader(_ data: Data) -> Bool {
        if JXLSignature.isValidJPEGXL(data) || JXLSignature.isJPEG(data) || JXLSignature.isTIFF(data) {
            return true
        }
        if let b0 = readByte(in: data, at: 0),
           let b1 = readByte(in: data, at: 1),
           b0 == 0x23, b1 == 0x3F {
            return true
        }
        if let b0 = readByte(in: data, at: 0),
           let b1 = readByte(in: data, at: 1),
           let b2 = readByte(in: data, at: 2),
           let b3 = readByte(in: data, at: 3) {
            if b0 == 0x89 && b1 == 0x50 && b2 == 0x4E && b3 == 0x47 {
                return true
            }
            if b0 == 0x76 && b1 == 0x2F && b2 == 0x31 && b3 == 0x01 {
                return true
            }
        }
        if let head4 = readFourCC(in: data, at: 0) {
            if head4 == "GIF8" || head4 == "fLaC" || head4 == "#EXT" {
                return true
            }
            if head4 == "RIFF" || head4 == "RIFX" || head4 == "RF64" {
                if let form = readFourCC(in: data, at: 8), form == "WEBP" || form == "WAVE" {
                    return true
                }
            }
        }
        return false
    }

    private static func classifyISOBMFF(_ data: Data) -> ISOBMFFDecision {
        if let firstSize = readU32BE(in: data, at: 0),
           let firstType = readFourCC(in: data, at: 4),
           firstType == "ftyp" || firstType == "styp" {
            let brandOffset = firstSize == 1 ? 16 : 8
            guard let brand = readFourCC(in: data, at: brandOffset) else {
                return .none
            }
            if nonVideoISOBMFFBrands.contains(brand) {
                return .nonVideo
            }
            if brand == "qt  " {
                return .video(.avFoundation(.quickTime))
            }
            return .video(.avFoundation(.mp4))
        }

        var cursor = 0
        for _ in 0..<10 {
            guard let size32 = readU32BE(in: data, at: cursor),
                  let boxType = readFourCC(in: data, at: cursor + 4) else {
                break
            }
            let minHeader: UInt64 = size32 == 1 ? 16 : 8
            let boxSize: UInt64
            if size32 == 1 {
                guard let large = readU64BE(in: data, at: cursor + 8) else { break }
                boxSize = large
            } else {
                boxSize = UInt64(size32)
            }
            if boxSize < minHeader && !(boxSize == 0 && (boxType == "mdat" || boxType == "moov")) {
                break
            }
            if boxType == "moov" || boxType == "moof" || boxType == "sidx" || boxType == "mdat" {
                return .video(.avFoundation(.mp4))
            }
            if boxType == "emsg" || boxType == "prft" || boxType == "free" || boxType == "skip" || boxType == "wide" {
                guard boxSize <= UInt64(Int.max - cursor) else { break }
                cursor += Int(boxSize)
            } else {
                break
            }
        }
        return .none
    }

    private static func readEBMLID(in data: Data, at offset: Int) -> (id: UInt32, length: Int)? {
        guard let first = readByte(in: data, at: offset), first != 0 else { return nil }
        var mask: UInt8 = 0x80
        var width = 1
        while width <= 4 && (first & mask) == 0 {
            mask >>= 1
            width += 1
        }
        guard width <= 4, offset + width <= data.count else { return nil }
        var value = UInt32(first)
        for i in 1..<width {
            guard let nextByte = readByte(in: data, at: offset + i) else { return nil }
            value = (value << 8) | UInt32(nextByte)
        }
        return (value, width)
    }

    private static func readEBMLSize(in data: Data, at offset: Int) -> (size: Int, length: Int)? {
        guard let first = readByte(in: data, at: offset), first != 0 else { return nil }
        var mask: UInt8 = 0x80
        var width = 1
        while width <= 8 && (first & mask) == 0 {
            mask >>= 1
            width += 1
        }
        guard width <= 8, offset + width <= data.count else { return nil }
        var value = UInt64(first & ~mask)
        var allOnes = (first & ~mask) == (mask - 1)
        for i in 1..<width {
            guard let nextByte = readByte(in: data, at: offset + i) else { return nil }
            if nextByte != 0xFF { allOnes = false }
            value = (value << 8) | UInt64(nextByte)
        }
        if allOnes || value > UInt64(Int.max) {
            return nil
        }
        return (Int(value), width)
    }

    private static func classifyEBML(_ data: Data) -> JXLVideoContainerRoute? {
        guard let b0 = readByte(in: data, at: 0),
              let b1 = readByte(in: data, at: 1),
              let b2 = readByte(in: data, at: 2),
              let b3 = readByte(in: data, at: 3),
              b0 == 0x1A, b1 == 0x45, b2 == 0xDF, b3 == 0xA3 else {
            return nil
        }
        guard let headerSize = readEBMLSize(in: data, at: 4) else {
            return nil
        }
        let bodyStart = 4 + headerSize.length
        let bodyEnd = min(data.count, bodyStart + headerSize.size)
        var docType = "matroska"
        var cursor = bodyStart

        while cursor < bodyEnd {
            guard let elemID = readEBMLID(in: data, at: cursor) else { break }
            let sizeOffset = cursor + elemID.length
            guard let elemSize = readEBMLSize(in: data, at: sizeOffset) else { break }
            let payloadStart = sizeOffset + elemSize.length
            let payloadEnd = payloadStart + elemSize.size
            guard payloadEnd <= bodyEnd else { break }

            if elemID.id == 0x4282 {
                docType = (readASCII(in: data, at: payloadStart, length: elemSize.size) ?? "").lowercased()
            }
            cursor = payloadEnd
        }

        switch docType {
        case "webm":
            return .mediabunny(.webm)
        case "matroska":
            return .mediabunny(.matroska)
        default:
            return nil
        }
    }

    private static func classifyOgg(_ data: Data) -> JXLVideoContainerRoute? {
        guard readFourCC(in: data, at: 0) == "OggS" else { return nil }
        return .mediabunny(.ogg)
    }

    private static func classifyMPEGTransportStream(_ data: Data) -> JXLVideoContainerRoute? {
        if let b0 = readByte(in: data, at: 0), b0 == 0x47 {
            if data.count == 188 {
                return .mediabunny(.mpegTS)
            }
            if let b188 = readByte(in: data, at: 188), b188 == 0x47 {
                return .mediabunny(.mpegTS)
            }
            if let b204 = readByte(in: data, at: 204), b204 == 0x47 {
                return .mediabunny(.mpegTS)
            }
        }
        if let b4 = readByte(in: data, at: 4), b4 == 0x47 {
            if data.count == 192 {
                return .mediabunny(.mpegTS)
            }
            if let b196 = readByte(in: data, at: 196), b196 == 0x47 {
                return .mediabunny(.mpegTS)
            }
        }
        return nil
    }
}

public struct JXLMediabunnyVideoInfo: Equatable, Sendable {
    public let width: Int
    public let height: Int
    public let originSeconds: Double
    public let durationSeconds: Double
    public let hasAudio: Bool
    public let posterRGBA: Data?
    public let posterWidth: Int
    public let posterHeight: Int

    public init(
        width: Int,
        height: Int,
        originSeconds: Double,
        durationSeconds: Double,
        hasAudio: Bool,
        posterRGBA: Data? = nil,
        posterWidth: Int = 0,
        posterHeight: Int = 0
    ) {
        self.width = width
        self.height = height
        self.originSeconds = originSeconds
        self.durationSeconds = durationSeconds
        self.hasAudio = hasAudio
        self.posterRGBA = posterRGBA
        self.posterWidth = posterWidth
        self.posterHeight = posterHeight
    }
}

public struct JXLMediabunnyVideoFrames: Equatable, Sendable {
    public let width: Int
    public let height: Int
    public let fps: Int
    public let seconds: Double
    public let frames: [JXLDecodedAnimationFrame]
    public let cut: Bool
    public let scaled: Bool
    public let hasAudio: Bool

    public init(
        width: Int,
        height: Int,
        fps: Int,
        seconds: Double,
        frames: [JXLDecodedAnimationFrame],
        cut: Bool,
        scaled: Bool,
        hasAudio: Bool
    ) {
        self.width = width
        self.height = height
        self.fps = fps
        self.seconds = seconds
        self.frames = frames
        self.cut = cut
        self.scaled = scaled
        self.hasAudio = hasAudio
    }
}

public enum JXLProRAWDNGSwitch {
    private static let enabledState = Mutex<Bool>(true)

    public static var isEnabled: Bool {
        get {
            enabledState.withLock { $0 }
        }
        set {
            enabledState.withLock { $0 = newValue }
        }
    }
}

public enum JXLSignature {
    public static let codestreamMagic: [UInt8] = [0xFF, 0x0A]
    public static let containerMagic: [UInt8] = [
        0x00, 0x00, 0x00, 0x0C,
        0x4A, 0x58, 0x4C, 0x20,
        0x0D, 0x0A, 0x87, 0x0A,
    ]

    public static func isValidJPEGXL(_ data: Data) -> Bool {
        if data.count >= 2 && data.starts(with: codestreamMagic) {
            return true
        }
        if data.count >= 12 && data.starts(with: containerMagic) {
            return true
        }
        return false
    }

    public static func isValidJPEGXL(at url: URL) -> Bool {
        guard let handle = Log.io.catching("open jxl signature header", { try FileHandle(forReadingFrom: url) }) else { return false }
        defer { try? handle.close() }
        guard let head = Log.io.catchingOptional("read jxl signature header", { try handle.read(upToCount: 12) }) else { return false }
        return isValidJPEGXL(head)
    }

    public static func canDecodeWithImageIO(_ data: Data) -> Bool {
        autoreleasepool {
            guard isValidJPEGXL(data) else { return false }
            let options: [CFString: Any] = [kCGImageSourceShouldCache: false]
            guard let source = CGImageSourceCreateWithData(data as CFData, options as CFDictionary),
                  CGImageSourceGetCount(source) > 0 else {
                return false
            }
            return CGImageSourceCreateImageAtIndex(source, 0, options as CFDictionary) != nil
        }
    }

    public static let pngSignatureBytes: [UInt8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]

    public static func isPNG(_ data: Data) -> Bool {
        data.count >= 8 && data.starts(with: pngSignatureBytes)
    }

    public static func isPNG(at url: URL) -> Bool {
        guard let handle = Log.io.catching("open png signature header", { try FileHandle(forReadingFrom: url) }) else { return false }
        defer { try? handle.close() }
        guard let head = Log.io.catchingOptional("read png signature header", { try handle.read(upToCount: 8) }) else { return false }
        return isPNG(head)
    }

    public static func isJPEG(_ data: Data) -> Bool {
        guard data.count >= 3 else { return false }
        let s = data.startIndex
        return data[s] == 0xFF && data[s + 1] == 0xD8 && data[s + 2] == 0xFF
    }

    public static func isJPEG(at url: URL) -> Bool {
        guard let handle = Log.io.catching("open jpeg signature header", { try FileHandle(forReadingFrom: url) }) else { return false }
        defer { try? handle.close() }
        guard let head = Log.io.catchingOptional("read jpeg signature header", { try handle.read(upToCount: 3) }) else { return false }
        return isJPEG(head)
    }

    public static func isTIFF(_ data: Data) -> Bool {
        guard data.count >= 8 else { return false }
        let s = data.startIndex
        let le = data[s] == 0x49 && data[s + 1] == 0x49 && data[s + 2] == 0x2A && data[s + 3] == 0x00
        let be = data[s] == 0x4D && data[s + 1] == 0x4D && data[s + 2] == 0x00 && data[s + 3] == 0x2A
        return le || be
    }

    public static func isTIFF(at url: URL) -> Bool {
        guard let handle = Log.io.catching("open tiff signature header", { try FileHandle(forReadingFrom: url) }) else { return false }
        defer { try? handle.close() }
        guard let head = Log.io.catchingOptional("read tiff signature header", { try handle.read(upToCount: 8) }) else { return false }
        return isTIFF(head)
    }

    public static func isDNG(_ data: Data) -> Bool {
        guard isTIFF(data), data.count >= 16 else { return false }
        return data.withUnsafeBytes { rawBuf -> Bool in
            guard let base = rawBuf.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return false }
            let count = rawBuf.count
            let le = base[0] == 0x49
            func r16(_ off: Int) -> UInt16 {
                le
                    ? (UInt16(base[off]) | (UInt16(base[off + 1]) << 8))
                    : ((UInt16(base[off]) << 8) | UInt16(base[off + 1]))
            }
            func r32(_ off: Int) -> UInt32 {
                le
                    ? (UInt32(base[off]) | (UInt32(base[off + 1]) << 8) | (UInt32(base[off + 2]) << 16) | (UInt32(base[off + 3]) << 24))
                    : ((UInt32(base[off]) << 24) | (UInt32(base[off + 1]) << 16) | (UInt32(base[off + 2]) << 8) | UInt32(base[off + 3]))
            }
            let ifd0 = Int(r32(4))
            guard ifd0 >= 8, ifd0 + 2 <= count else { return false }
            let entryCount = Int(r16(ifd0))
            guard entryCount > 0, entryCount <= 4096, ifd0 + 2 + entryCount * 12 <= count else { return false }
            for i in 0..<entryCount {
                if r16(ifd0 + 2 + i * 12) == 50706 {
                    return true
                }
            }
            return false
        }
    }

    public static func isDNG(at url: URL) -> Bool {
        guard let handle = Log.io.catching("open dng signature header", { try FileHandle(forReadingFrom: url) }) else { return false }
        defer { try? handle.close() }
        guard let head = Log.io.catchingOptional("read dng signature header", { try handle.read(upToCount: 65_536) }), isTIFF(head), head.count >= 8 else { return false }
        if isDNG(head) { return true }
        let s = head.startIndex
        let le = head[s] == 0x49
        let ifd0Offset: UInt64 = le
            ? (UInt64(head[s + 4]) | (UInt64(head[s + 5]) << 8) | (UInt64(head[s + 6]) << 16) | (UInt64(head[s + 7]) << 24))
            : ((UInt64(head[s + 4]) << 24) | (UInt64(head[s + 5]) << 16) | (UInt64(head[s + 6]) << 8) | UInt64(head[s + 7]))
        guard ifd0Offset >= 8 else { return false }
        do {
            try handle.seek(toOffset: ifd0Offset)
            guard let countBytes = try handle.read(upToCount: 2), countBytes.count == 2 else { return false }
            let cs = countBytes.startIndex
            let entryCount = le
                ? (Int(countBytes[cs]) | (Int(countBytes[cs + 1]) << 8))
                : ((Int(countBytes[cs]) << 8) | Int(countBytes[cs + 1]))
            guard entryCount > 0, entryCount <= 4096 else { return false }
            guard let table = try handle.read(upToCount: entryCount * 12), table.count == entryCount * 12 else { return false }
            let ts = table.startIndex
            for i in 0..<entryCount {
                let off = ts + i * 12
                let tag = le
                    ? (UInt16(table[off]) | (UInt16(table[off + 1]) << 8))
                    : ((UInt16(table[off]) << 8) | UInt16(table[off + 1]))
                if tag == 50706 { return true }
            }
        } catch {
            return false
        }
        return false
    }

    public static func hasRecognizedImageHeader(at url: URL) -> Bool {
        guard let handle = Log.io.catching("open recognized image header", { try FileHandle(forReadingFrom: url) }) else { return false }
        defer { try? handle.close() }
        guard let head = Log.io.catchingOptional("read recognized image header", { try handle.read(upToCount: 32) }), head.count >= 2 else { return false }
        if isValidJPEGXL(head) || isJPEG(head) || isTIFF(head) || isPNG(head) {
            return true
        }
        let bytes = [UInt8](head)
        if bytes.count >= 6 && bytes.starts(with: [0x47, 0x49, 0x46, 0x38]) {
            return true
        }
        if bytes.count >= 12
            && bytes.starts(with: [0x52, 0x49, 0x46, 0x46])
            && Array(bytes[8..<12]) == [0x57, 0x45, 0x42, 0x50] {
            return true
        }
        if bytes.count >= 12 && Array(bytes[4..<8]) == [0x66, 0x74, 0x79, 0x70] {
            return true
        }
        if bytes.count >= 4 && bytes.starts(with: [0x76, 0x2F, 0x31, 0x01]) {
            return true
        }
        if bytes.count >= 6 && bytes.starts(with: [0x23, 0x3F, 0x52]) {
            return true
        }
        if bytes.count >= 2 && bytes[0] == 0x42 && bytes[1] == 0x4D {
            return true
        }
        if isICO(head) {
            return true
        }
        if isSVG(at: url) {
            return true
        }
        let opts: [CFString: Any] = [kCGImageSourceShouldCache: false]
        if let src = CGImageSourceCreateWithURL(url as CFURL, opts as CFDictionary),
           CGImageSourceGetType(src) != nil {
            return true
        }
        return false
    }

    public static func isICO(_ data: Data) -> Bool {
        guard data.count >= 4 else { return false }
        let s = data.startIndex
        return data[s] == 0x00 && data[s + 1] == 0x00 && (data[s + 2] == 0x01 || data[s + 2] == 0x02) && data[s + 3] == 0x00
    }

    public static func isSVG(_ data: Data) -> Bool {
        let prefixBytes = data.prefix(1_024)
        guard !prefixBytes.isEmpty else { return false }
        let text = String(decoding: prefixBytes, as: UTF8.self).lowercased()
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.hasPrefix("<svg") {
            return true
        }
        if (trimmed.hasPrefix("<?xml") || trimmed.hasPrefix("<!doctype") || trimmed.hasPrefix("<!--") || trimmed.hasPrefix("\u{feff}")),
           trimmed.contains("<svg") {
            return true
        }
        return false
    }

    public static func isSVG(at url: URL) -> Bool {
        guard let handle = Log.io.catching("open svg signature header", { try FileHandle(forReadingFrom: url) }) else { return false }
        defer { try? handle.close() }
        guard let head = Log.io.catchingOptional("read svg signature header", { try handle.read(upToCount: 1_024) }), !head.isEmpty else { return false }
        return isSVG(head)
    }

    public static func isAnimatedAVIF(_ data: Data) -> Bool {
        guard data.count >= 12 else { return false }
        let s = data.startIndex
        guard data[s + 4] == 0x66, data[s + 5] == 0x74, data[s + 6] == 0x79, data[s + 7] == 0x70 else {
            return false
        }
        let boxLen = (Int(data[s]) << 24) | (Int(data[s + 1]) << 16) | (Int(data[s + 2]) << 8) | Int(data[s + 3])
        let end = min(data.count, boxLen >= 16 ? s + boxLen : s + 32)
        func isAvis(at off: Int) -> Bool {
            off + 4 <= end
                && data[off] == 0x61
                && data[off + 1] == 0x76
                && data[off + 2] == 0x69
                && data[off + 3] == 0x73
        }
        if isAvis(at: s + 8) {
            return true
        }
        var off = s + 16
        while off + 4 <= end {
            if isAvis(at: off) {
                return true
            }
            off += 4
        }
        return false
    }

    public static func isAnimatedAVIF(at url: URL) -> Bool {
        guard let handle = Log.io.catching("open animated avif signature header", { try FileHandle(forReadingFrom: url) }) else { return false }
        defer { try? handle.close() }
        guard let head = Log.io.catchingOptional("read animated avif signature header", { try handle.read(upToCount: 64) }), head.count >= 12 else { return false }
        return isAnimatedAVIF(head)
    }

    public static func hasRecognizedMediaHeader(at url: URL) -> Bool {
        if hasRecognizedImageHeader(at: url) {
            return true
        }
        return JXLVideoContainerRouter.classify(fileAt: url) != nil
    }
}

public enum JXLDigest {
    public static func sha256Hex(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    public static func sha256Hex(fileAt url: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var hasher = SHA256()
        while true {
            let chunk = try handle.read(upToCount: 65_536) ?? Data()
            if chunk.isEmpty { break }
            hasher.update(data: chunk)
        }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }
}

public enum JXLErrorCode: String, Equatable, Hashable, Sendable, CaseIterable {
    case already = "JXL_ALREADY"
    case bridge = "JXL_BRIDGE"
    case canceled = "JXL_CANCELED"
    case decode = "JXL_DECODE"
    case dimensions = "JXL_DIMENSIONS"
    case diskFull = "JXL_DISK_FULL"
    case dng = "JXL_DNG"
    case framing = "JXL_FRAMING"
    case icloud = "JXL_ICLOUD"
    case input = "JXL_INPUT"
    case `internal` = "JXL_INTERNAL"
    case interrupted = "JXL_INTERRUPTED"
    case io = "JXL_IO"
    case limit = "JXL_LIMIT"
    case memory = "JXL_MEMORY"
    case options = "JXL_OPTIONS"
    case panoEmpty = "JXL_PANO_EMPTY"
    case panoInput = "JXL_PANO_INPUT"
    case photosAuth = "JXL_PHOTOS_AUTH"
    case platform = "JXL_PLATFORM"
    case reconstruction = "JXL_RECONSTRUCTION"
    case sample = "JXL_SAMPLE"
    case size = "JXL_SIZE"
    case target = "JXL_TARGET"
    case unexpected = "JXL_UNEXPECTED"
    case unsupported = "JXL_UNSUPPORTED"
    case userDeclined = "JXL_USER_DECLINED"
    case verification = "JXL_VERIFICATION"
    case worker = "JXL_WORKER"
}

public struct JXLError: Error, LocalizedError, Equatable, Sendable {
    public let code: String
    public let message: String
    public let isPlain: Bool

    public var errorCode: JXLErrorCode? {
        JXLErrorCode(rawValue: code)
    }

    public var isTransientWorkerFailure: Bool {
        errorCode == .worker || (errorCode == .bridge && message.localizedCaseInsensitiveContains("restarted"))
    }

    public var isNonFallbackEncodeFailure: Bool {
        guard let errorCode else { return false }
        switch errorCode {
        case .memory, .input, .dimensions, .options:
            return true
        case .worker, .bridge, .interrupted, .canceled, .io, .diskFull:
            return true
        default:
            return false
        }
    }

    public var passesWithTime: Bool {
        guard let errorCode else { return false }
        switch errorCode {
        case .worker, .bridge, .interrupted, .icloud, .diskFull:
            return true
        default:
            return false
        }
    }

    public init(code: String, message: String) {
        self.code = code
        self.message = message
        self.isPlain = false
    }

    public init(_ errorCode: JXLErrorCode, message: String) {
        self.code = errorCode.rawValue
        self.message = message
        self.isPlain = false
    }

    public init(code: JXLErrorCode, message: String) {
        self.code = code.rawValue
        self.message = message
        self.isPlain = false
    }

    public init(code: String, plain: LocalizedStringResource) {
        self.init(code: code, words: String(localized: plain))
    }

    public init(code: String, words: String) {
        self.code = code
        self.message = words
        self.isPlain = true
    }

    public var errorDescription: String? {
        "\(code): \(message)"
    }
}

public enum JXLUserErrorFormatter {
    public static func isUserCanceled(_ error: Error) -> Bool {
        if error is CancellationError { return true }
        if let jxl = error as? JXLError, jxl.errorCode == .canceled { return true }
        let nsError = error as NSError
        if nsError.domain == NSCocoaErrorDomain && nsError.code == NSUserCancelledError {
            return true
        }
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled {
            return true
        }
        if nsError.domain == "PHPhotosErrorDomain" && nsError.code == 3072 {
            return true
        }
        return false
    }

    private static func plainMessage(for error: JXLError, fallback: String) -> String {
        if error.isPlain, !error.message.isEmpty { return error.message }
        if error.errorCode != .memory { Log.engine.dropped("told in plain words", error) }
        switch error.errorCode {
        case .diskFull:
            return JXLDiskSpace.outOfSpaceMessage
        case .memory:
            return String(localized: "Not enough memory to finish this photo. Try downsizing or closing other apps.")
        case .bridge, .worker, .interrupted:
            return String(localized: "The converter stopped. Try again.")
        case .input, .decode, .dng, .framing, .reconstruction, .sample, .panoInput:
            return String(localized: "This picture is damaged and can\u{2019}t be converted.")
        case .dimensions, .size, .limit:
            return String(localized: "This picture is too large.")
        case .unsupported:
            return String(localized: "This picture can\u{2019}t be converted.")
        case .target:
            let start = "Cannot fit under "
            guard error.message.hasPrefix(start) else { break }
            let size = error.message.dropFirst(start.count).trimmingCharacters(in: CharacterSet(charactersIn: "."))
            return String(localized: "Cannot fit under \(size).")
        case .verification:
            break
        case .io:
            return String(localized: "Could not read or save this file. Try again.")
        default:
            return fallback
        }
        return String(localized: "The new file failed its check. The original is unchanged.")
    }

    public static func plainMessage(for error: Error, fallback: String = String(localized: "Could not finish.")) -> String {
        if JXLDiskSpace.isOutOfSpaceError(error) {
            return JXLDiskSpace.outOfSpaceMessage
        }
        if let jxl = error as? JXLError {
            return plainMessage(for: jxl, fallback: fallback)
        }
        let nsErr = error as NSError
        if nsErr.domain == "PHPhotosErrorDomain" && (nsErr.code == 3310 || nsErr.code == 3311) {
            return String(localized: "Allow Photos access in Settings to save images.")
        }
        let localized = error.localizedDescription.trimmingCharacters(in: .whitespacesAndNewlines)
        let nsDomain = (error as NSError).domain
        let leaksRawDomain = !nsDomain.isEmpty
            && (nsDomain.contains(".") || nsDomain.contains("Domain"))
            && localized.contains(nsDomain)
        if localized.isEmpty
            || leaksRawDomain
            || localized.contains("ErrorDomain")
            || localized.contains("The operation couldn\u{2019}t be completed (")
            || localized.contains("The operation couldn't be completed (")
            || localized.contains("The operation couldn\u{2019}t be completed. (")
            || localized.contains("The operation couldn't be completed. (") {
            return fallback
        }
        return localized
    }
}

public enum JXLFidelity: Equatable, Sendable, Codable {
    case lossy(quality: Double)
    case exact
    case ssimulacra2(Double)
}

public enum JXLJPEGMode: String, Equatable, Sendable, Codable, CaseIterable {
    case preserveExactBytes
    case reencodePixels
}

public struct JXLEncodeOptions: Equatable, Sendable, Codable {
    public var fidelity: JXLFidelity
    public var effort: Int
    public var progressive: Bool
    public var jpegMode: JXLJPEGMode
    public var gainMapInContainer: Bool
    public var maxBytes: Int?
    public var maxPixels: Int?
    public var preserveMetadata: Bool
    public var allowWebGPU: Bool
    public var preserveProRAWDNG: Bool?
    public var longerSide: Int?
    public var removeLocation: Bool
    public var compareCarriedJPEG: Bool
    public var crop: JXLCropSpec?

    public var effectivePreserveProRAWDNG: Bool {
        preserveProRAWDNG ?? JXLProRAWDNGSwitch.isEnabled
    }

    public init(
        fidelity: JXLFidelity = .lossy(quality: 90),
        effort: Int = 7,
        progressive: Bool = false,
        jpegMode: JXLJPEGMode = .preserveExactBytes,
        gainMapInContainer: Bool = true,
        maxBytes: Int? = nil,
        maxPixels: Int? = nil,
        preserveMetadata: Bool = true,
        allowWebGPU: Bool = true,
        preserveProRAWDNG: Bool? = nil,
        longerSide: Int? = nil,
        removeLocation: Bool = false,
        compareCarriedJPEG: Bool = false,
        crop: JXLCropSpec? = nil
    ) {
        self.fidelity = fidelity
        self.effort = effort
        self.progressive = progressive
        self.jpegMode = jpegMode
        self.gainMapInContainer = gainMapInContainer
        self.maxBytes = maxBytes
        self.maxPixels = maxPixels
        self.preserveMetadata = preserveMetadata
        self.allowWebGPU = allowWebGPU
        self.preserveProRAWDNG = preserveProRAWDNG
        self.longerSide = longerSide
        self.removeLocation = removeLocation
        self.compareCarriedJPEG = compareCarriedJPEG
        self.crop = crop
    }

    private enum CodingKeys: String, CodingKey {
        case fidelity
        case effort
        case progressive
        case jpegMode
        case gainMapInContainer
        case maxBytes
        case maxPixels
        case preserveMetadata
        case allowWebGPU
        case preserveProRAWDNG
        case longerSide
        case removeLocation
        case compareCarriedJPEG
        case crop
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.fidelity = try c.decode(JXLFidelity.self, forKey: .fidelity)
        self.effort = try c.decode(Int.self, forKey: .effort)
        self.progressive = try c.decode(Bool.self, forKey: .progressive)
        self.jpegMode = try c.decode(JXLJPEGMode.self, forKey: .jpegMode)
        self.gainMapInContainer = try c.decode(Bool.self, forKey: .gainMapInContainer)
        self.maxBytes = try c.decodeIfPresent(Int.self, forKey: .maxBytes)
        self.maxPixels = try c.decodeIfPresent(Int.self, forKey: .maxPixels)
        self.preserveMetadata = try c.decode(Bool.self, forKey: .preserveMetadata)
        self.allowWebGPU = try c.decode(Bool.self, forKey: .allowWebGPU)
        self.preserveProRAWDNG = try c.decodeIfPresent(Bool.self, forKey: .preserveProRAWDNG)
        self.longerSide = try c.decodeIfPresent(Int.self, forKey: .longerSide)
        self.removeLocation = try c.decodeIfPresent(Bool.self, forKey: .removeLocation) ?? false
        self.compareCarriedJPEG = try c.decodeIfPresent(Bool.self, forKey: .compareCarriedJPEG) ?? false
        self.crop = try c.decodeIfPresent(JXLCropSpec.self, forKey: .crop)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(fidelity, forKey: .fidelity)
        try c.encode(effort, forKey: .effort)
        try c.encode(progressive, forKey: .progressive)
        try c.encode(jpegMode, forKey: .jpegMode)
        try c.encode(gainMapInContainer, forKey: .gainMapInContainer)
        try c.encodeIfPresent(maxBytes, forKey: .maxBytes)
        try c.encodeIfPresent(maxPixels, forKey: .maxPixels)
        try c.encode(preserveMetadata, forKey: .preserveMetadata)
        try c.encode(allowWebGPU, forKey: .allowWebGPU)
        try c.encodeIfPresent(preserveProRAWDNG, forKey: .preserveProRAWDNG)
        try c.encodeIfPresent(longerSide, forKey: .longerSide)
        if removeLocation {
            try c.encode(removeLocation, forKey: .removeLocation)
        }
        if compareCarriedJPEG {
            try c.encode(compareCarriedJPEG, forKey: .compareCarriedJPEG)
        }
        try c.encodeIfPresent(crop, forKey: .crop)
    }

    public static let exactJPEGArchive = JXLEncodeOptions(
        fidelity: .exact,
        effort: 7,
        progressive: false,
        jpegMode: .preserveExactBytes,
        gainMapInContainer: true,
        preserveMetadata: true
    )
}

public enum JXLKeptKind: String, Equatable, Sendable, Codable {
    case jpegBytes = "jpeg-bytes"
    case pixels = "pixels"
    case lossy = "lossy"
}

public struct JXLEncodeOutput: Equatable, Sendable {
    public let bytes: Data
    public let width: Int
    public let height: Int
    public let kept: JXLKeptKind
    public let meetsTarget: Bool
    public let sha256: String
    public let originalBytes: Int
    public let usedWebGPU: Bool
    public let locationRemoved: Bool
    public let exactKept: Bool
    public let losslessFallback: Bool
    public let achievedQuality: Double?
    public let measured: String?

    public init(
        bytes: Data,
        width: Int,
        height: Int,
        kept: JXLKeptKind,
        meetsTarget: Bool,
        sha256: String,
        originalBytes: Int,
        usedWebGPU: Bool,
        locationRemoved: Bool = false,
        exactKept: Bool = false,
        losslessFallback: Bool = false,
        achievedQuality: Double? = nil,
        measured: String? = nil
    ) {
        self.bytes = bytes
        self.width = width
        self.height = height
        self.kept = kept
        self.meetsTarget = meetsTarget
        self.sha256 = sha256
        self.originalBytes = originalBytes
        self.usedWebGPU = usedWebGPU
        self.locationRemoved = locationRemoved
        self.exactKept = exactKept
        self.losslessFallback = losslessFallback
        self.achievedQuality = achievedQuality
        self.measured = measured
    }
}

public struct JXLHeaderInfo: Equatable, Sendable, Codable {
    public let width: Int
    public let height: Int
    public let bitDepth: Int
    public let hasAlpha: Bool
    public let isAnimated: Bool
    public let hasJPEGReconstruction: Bool
    public let hasExif: Bool
    public let hasXMP: Bool
    public let hasGainMap: Bool

    public init(
        width: Int,
        height: Int,
        bitDepth: Int,
        hasAlpha: Bool,
        isAnimated: Bool,
        hasJPEGReconstruction: Bool,
        hasExif: Bool,
        hasXMP: Bool,
        hasGainMap: Bool = false
    ) {
        self.width = width
        self.height = height
        self.bitDepth = bitDepth
        self.hasAlpha = hasAlpha
        self.isAnimated = isAnimated
        self.hasJPEGReconstruction = hasJPEGReconstruction
        self.hasExif = hasExif
        self.hasXMP = hasXMP
        self.hasGainMap = hasGainMap
    }

    private enum CodingKeys: String, CodingKey {
        case width
        case height
        case bitDepth
        case hasAlpha
        case isAnimated
        case hasJPEGReconstruction
        case hasExif
        case hasXMP
        case hasGainMap
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.width = try c.decode(Int.self, forKey: .width)
        self.height = try c.decode(Int.self, forKey: .height)
        self.bitDepth = try c.decode(Int.self, forKey: .bitDepth)
        self.hasAlpha = try c.decode(Bool.self, forKey: .hasAlpha)
        self.isAnimated = try c.decode(Bool.self, forKey: .isAnimated)
        self.hasJPEGReconstruction = try c.decode(Bool.self, forKey: .hasJPEGReconstruction)
        self.hasExif = try c.decode(Bool.self, forKey: .hasExif)
        self.hasXMP = try c.decode(Bool.self, forKey: .hasXMP)
        self.hasGainMap = try c.decodeIfPresent(Bool.self, forKey: .hasGainMap) ?? false
    }
}

public struct JXLDecodedImage: Equatable, Sendable {
    public let rgbaBytes: Data
    public let width: Int
    public let height: Int
    public let bitDepth: Int
    public let format: String
    public let colorSpaceName: String
    public let frameCount: Int
    public let iccProfile: Data?
    public let exifBytes: Data?
    public let xmpBytes: Data?
    public let locationRemoved: Bool

    public init(
        rgbaBytes: Data,
        width: Int,
        height: Int,
        bitDepth: Int,
        format: String = "uint8",
        colorSpaceName: String = "srgb",
        frameCount: Int = 1,
        iccProfile: Data? = nil,
        exifBytes: Data? = nil,
        xmpBytes: Data? = nil,
        locationRemoved: Bool = false
    ) {
        self.rgbaBytes = rgbaBytes
        self.width = width
        self.height = height
        self.bitDepth = bitDepth
        self.format = format
        self.colorSpaceName = colorSpaceName
        self.frameCount = frameCount
        self.iccProfile = iccProfile
        self.exifBytes = exifBytes
        self.xmpBytes = xmpBytes
        self.locationRemoved = locationRemoved
    }

    public func makeCGImage() -> CGImage? {
        guard width > 0, height > 0 else { return nil }
        let is16Bit = format == "uint16" || bitDepth == 16
        let bytesPerComponent = is16Bit ? 2 : 1
        let bytesPerRow = width * 4 * bytesPerComponent
        guard rgbaBytes.count == bytesPerRow * height else { return nil }

        let colorSpace: CGColorSpace
        if let icc = iccProfile, let iccSpace = CGColorSpace(iccData: icc as CFData) {
            colorSpace = iccSpace
        } else if colorSpaceName == "display-p3", let p3 = CGColorSpace(name: CGColorSpace.displayP3) {
            colorSpace = p3
        } else {
            colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        }

        let providerData: Data
        var bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue)
        if is16Bit {
            var swapped = Data(count: rgbaBytes.count)
            rgbaBytes.withUnsafeBytes { srcRaw in
                swapped.withUnsafeMutableBytes { dstRaw in
                    guard let src = srcRaw.baseAddress?.assumingMemoryBound(to: UInt8.self),
                          let dst = dstRaw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
                    var i = 0
                    while i + 1 < rgbaBytes.count {
                        dst[i] = src[i + 1]
                        dst[i + 1] = src[i]
                        i += 2
                    }
                }
            }
            providerData = swapped
            bitmapInfo.insert(.byteOrder16Big)
        } else {
            providerData = rgbaBytes
            bitmapInfo.insert(.byteOrder32Big)
        }

        guard let provider = CGDataProvider(data: providerData as CFData) else { return nil }
        return CGImage(
            width: width,
            height: height,
            bitsPerComponent: bytesPerComponent * 8,
            bitsPerPixel: bytesPerComponent * 32,
            bytesPerRow: bytesPerRow,
            space: colorSpace,
            bitmapInfo: bitmapInfo,
            provider: provider,
            decode: nil,
            shouldInterpolate: true,
            intent: .defaultIntent
        )
    }

    public func makeUIImage() -> UIImage? {
        let is16Bit = format == "uint16" || bitDepth == 16
        if is16Bit, width > 0, height > 0, rgbaBytes.count == width * height * 8 {
            var premul = Data(count: rgbaBytes.count)
            rgbaBytes.withUnsafeBytes { srcRaw in
                premul.withUnsafeMutableBytes { dstRaw in
                    let src = srcRaw.bindMemory(to: UInt16.self)
                    let dst = dstRaw.bindMemory(to: UInt16.self)
                    var i = 0
                    while i + 3 < src.count {
                        let a = UInt32(UInt16(littleEndian: src[i + 3]))
                        let r = UInt32(UInt16(littleEndian: src[i]))
                        let g = UInt32(UInt16(littleEndian: src[i + 1]))
                        let b = UInt32(UInt16(littleEndian: src[i + 2]))
                        if a < 65_535 {
                            dst[i] = UInt16((r * a + 32_767) / 65_535).littleEndian
                            dst[i + 1] = UInt16((g * a + 32_767) / 65_535).littleEndian
                            dst[i + 2] = UInt16((b * a + 32_767) / 65_535).littleEndian
                        } else {
                            dst[i] = src[i]
                            dst[i + 1] = src[i + 1]
                            dst[i + 2] = src[i + 2]
                        }
                        dst[i + 3] = src[i + 3]
                        i += 4
                    }
                }
            }
            let space: CGColorSpace
            if let icc = iccProfile, let iccSpace = CGColorSpace(iccData: icc as CFData) {
                space = iccSpace
            } else if colorSpaceName == "display-p3", let p3 = CGColorSpace(name: CGColorSpace.displayP3) {
                space = p3
            } else {
                space = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
            }
            let bmp = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue).union(.byteOrder16Little)
            if let provider = CGDataProvider(data: premul as CFData),
               let cg = CGImage(
                   width: width,
                   height: height,
                   bitsPerComponent: 16,
                   bitsPerPixel: 64,
                   bytesPerRow: width * 8,
                   space: space,
                   bitmapInfo: bmp,
                   provider: provider,
                   decode: nil,
                   shouldInterpolate: true,
                   intent: .defaultIntent
               ) {
                return UIImage(cgImage: cg)
            }
        }
        guard let cg = makeCGImage() else { return nil }
        return UIImage(cgImage: cg)
    }
}

public struct JXLAnimationFrameInput: Equatable, Sendable {
    public let rgbaBytes: Data
    public let durationMs: Int

    public init(rgbaBytes: Data, durationMs: Int) {
        self.rgbaBytes = rgbaBytes
        self.durationMs = max(1, min(600_000, durationMs))
    }
}

public struct JXLAnimationEncodeOutput: Equatable, Sendable {
    public let bytes: Data
    public let width: Int
    public let height: Int
    public let frameCount: Int
    public let loops: Int
    public let sha256: String
    public let kept: JXLKeptKind
    public let meetsTarget: Bool
    public let locationRemoved: Bool

    public init(
        bytes: Data,
        width: Int,
        height: Int,
        frameCount: Int,
        loops: Int,
        sha256: String,
        kept: JXLKeptKind = .lossy,
        meetsTarget: Bool = true,
        locationRemoved: Bool = false
    ) {
        self.bytes = bytes
        self.width = width
        self.height = height
        self.frameCount = frameCount
        self.loops = loops
        self.sha256 = sha256
        self.kept = kept
        self.meetsTarget = meetsTarget
        self.locationRemoved = locationRemoved
    }
}

public struct JXLDecodedAnimationFrame: Equatable, Sendable {
    public let rgbaBytes: Data
    public let durationMs: Int

    public init(rgbaBytes: Data, durationMs: Int) {
        self.rgbaBytes = rgbaBytes
        self.durationMs = max(1, durationMs)
    }
}

public struct JXLDecodedAnimation: Equatable, Sendable {
    public let width: Int
    public let height: Int
    public let loops: Int
    public let frames: [JXLDecodedAnimationFrame]

    public init(width: Int, height: Int, loops: Int, frames: [JXLDecodedAnimationFrame]) {
        self.width = width
        self.height = height
        self.loops = max(0, loops)
        self.frames = frames
    }

    public func makeUIImage(at index: Int) -> UIImage? {
        guard frames.indices.contains(index), width > 0, height > 0 else { return nil }
        let raw = frames[index].rgbaBytes
        guard raw.count == width * height * 4 else { return nil }
        var premul = [UInt8](raw)
        var i = 0
        while i + 3 < premul.count {
            let a = UInt16(premul[i + 3])
            if a < 255 {
                premul[i] = UInt8((UInt16(premul[i]) * a + 127) / 255)
                premul[i + 1] = UInt8((UInt16(premul[i + 1]) * a + 127) / 255)
                premul[i + 2] = UInt8((UInt16(premul[i + 2]) * a + 127) / 255)
            }
            i += 4
        }
        let space = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
            .union(.byteOrder32Big)
        guard let provider = CGDataProvider(data: Data(premul) as CFData),
              let cg = CGImage(
                  width: width,
                  height: height,
                  bitsPerComponent: 8,
                  bitsPerPixel: 32,
                  bytesPerRow: width * 4,
                  space: space,
                  bitmapInfo: bitmapInfo,
                  provider: provider,
                  decode: nil,
                  shouldInterpolate: true,
                  intent: .defaultIntent
              ) else {
            return nil
        }
        return UIImage(cgImage: cg)
    }
}

public struct JXLDecodedHDRImage: Equatable, Sendable {
    public let rgbaFloat16Bytes: Data
    public let width: Int
    public let height: Int
    public let colorSpaceName: String
    public let transferFunction: String
    public let peakLuminanceRatio: Double

    public init(
        rgbaFloat16Bytes: Data,
        width: Int,
        height: Int,
        colorSpaceName: String = "srgb",
        transferFunction: String = "linear",
        peakLuminanceRatio: Double = 1.0
    ) {
        self.rgbaFloat16Bytes = rgbaFloat16Bytes
        self.width = width
        self.height = height
        self.colorSpaceName = colorSpaceName
        self.transferFunction = transferFunction
        self.peakLuminanceRatio = peakLuminanceRatio
    }

    public func makeEDRUIImage() -> UIImage? {
        guard width > 0, height > 0, rgbaFloat16Bytes.count == width * height * 8 else {
            return nil
        }
        let space: CGColorSpace
        if colorSpaceName == "display-p3",
           let extP3 = CGColorSpace(name: CGColorSpace.extendedLinearDisplayP3) {
            space = extP3
        } else if let extSRGB = CGColorSpace(name: CGColorSpace.extendedLinearSRGB) {
            space = extSRGB
        } else {
            space = CGColorSpaceCreateDeviceRGB()
        }
        let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
            .union(.floatComponents)
            .union(.byteOrder16Little)
        guard let provider = CGDataProvider(data: rgbaFloat16Bytes as CFData),
              let cg = CGImage(
                  width: width,
                  height: height,
                  bitsPerComponent: 16,
                  bitsPerPixel: 64,
                  bytesPerRow: width * 8,
                  space: space,
                  bitmapInfo: bitmapInfo,
                  provider: provider,
                  decode: nil,
                  shouldInterpolate: true,
                  intent: .defaultIntent
              ) else {
            return nil
        }
        return UIImage(cgImage: cg)
    }
}

public enum JXLNormalizedPNG {
    public static func pngData(for image: UIImage) -> Data? {
        if image.imageOrientation == .up, image.cgImage != nil, let png = image.pngData() {
            return png
        }
        let pixelSize = CGSize(
            width: max(1, (image.size.width * image.scale).rounded()),
            height: max(1, (image.size.height * image.scale).rounded())
        )
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        fmt.opaque = false
        let upright = UIGraphicsImageRenderer(size: pixelSize, format: fmt).image { _ in
            image.draw(in: CGRect(origin: .zero, size: pixelSize))
        }
        return upright.pngData()
    }
}

public enum JXLImageGraphics {
    public static func makePremultipliedCGImage(
        fromStraightRGBA rgba: Data,
        width: Int,
        height: Int
    ) -> CGImage? {
        guard width > 0, height > 0, rgba.count == width * height * 4 else { return nil }
        var premul = [UInt8](rgba)
        var i = 0
        while i + 3 < premul.count {
            let a = UInt16(premul[i + 3])
            if a < 255 {
                premul[i] = UInt8((UInt16(premul[i]) * a + 127) / 255)
                premul[i + 1] = UInt8((UInt16(premul[i + 1]) * a + 127) / 255)
                premul[i + 2] = UInt8((UInt16(premul[i + 2]) * a + 127) / 255)
            }
            i += 4
        }
        let space = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
            .union(.byteOrder32Big)
        guard let provider = CGDataProvider(data: Data(premul) as CFData) else { return nil }
        return CGImage(
            width: width,
            height: height,
            bitsPerComponent: 8,
            bitsPerPixel: 32,
            bytesPerRow: width * 4,
            space: space,
            bitmapInfo: bitmapInfo,
            provider: provider,
            decode: nil,
            shouldInterpolate: true,
            intent: .defaultIntent
        )
    }
}

public enum JXLItemProviderClassifier {
    public static func preferredTypeIdentifier(
        registeredTypeIdentifiers: [String],
        allowVideo: Bool = false
    ) -> String {
        let concreteImages = registeredTypeIdentifiers.filter { id in
            guard let ut = UTType(id) else { return false }
            if ut.conforms(to: .livePhoto) || id.lowercased().contains("live-photo") {
                return false
            }
            if id == UTType.image.identifier || id == UTType.rawImage.identifier {
                return false
            }
            return ut.conforms(to: .image)
        }
        let anyImage = concreteImages.first ?? registeredTypeIdentifiers.first { id in
            guard let ut = UTType(id) else { return false }
            if ut.conforms(to: .livePhoto) || id.lowercased().contains("live-photo") {
                return false
            }
            return ut.conforms(to: .image)
        }
        let hasLivePhotoMarker = registeredTypeIdentifiers.contains { id in
            if id.lowercased().contains("live-photo") { return true }
            return UTType(id)?.conforms(to: .livePhoto) == true
        }
        let hasGIF = registeredTypeIdentifiers.contains { id in
            UTType(id)?.conforms(to: .gif) == true
        }
        let movieMatch = registeredTypeIdentifiers.first { id in
            guard let ut = UTType(id) else { return false }
            return ut.conforms(to: .movie) || ut.conforms(to: .audiovisualContent)
        }

        if allowVideo, let movieMatch, !hasGIF, !hasLivePhotoMarker {
            if let anyImage,
               let imgIdx = registeredTypeIdentifiers.firstIndex(of: anyImage),
               let movIdx = registeredTypeIdentifiers.firstIndex(of: movieMatch),
               imgIdx < movIdx {
                return anyImage
            }
            if anyImage == nil {
                return movieMatch
            }
            if let firstID = registeredTypeIdentifiers.first,
               let firstUT = UTType(firstID),
               firstUT.conforms(to: .movie) || firstUT.conforms(to: .audiovisualContent) {
                return movieMatch
            }
            return anyImage ?? movieMatch
        }

        return anyImage ?? UTType.image.identifier
    }
}


public struct JXLLargePhotoCandidate: Equatable, Sendable, Identifiable {
    public let id: String
    public let width: Int
    public let height: Int

    public init(id: String, width: Int, height: Int) {
        self.id = id
        self.width = width
        self.height = height
    }

    public var pixelCount: Int {
        let (product, overflow) = width.multipliedReportingOverflow(by: height)
        return overflow ? Int.max : product
    }
}

public struct JXLLargePhotoSheetCopy: Equatable, Sendable {
    public let title: String
    public let sizeLine: String
    public let recommendedLine: String
    public let toggleLabel: String
    public let continueLabel: String
    public let closeLabel: String
}

public enum JXLLargePhotoRule {
    public static let largePixelsThreshold = 5_000_000
    public static let recommendedLongerSide = 2_048

    private static let excludedExtensions: Set<String> = [
        "mp4", "m4v", "mov", "webm", "ogv", "ogg", "mkv", "avi", "ts", "mts", "m2ts", "jxl", "gif", "svg",
    ]

    public static func isLargePhoto(width: Int, height: Int) -> Bool {
        guard width > 0, height > 0 else { return false }
        let (pixels, overflow) = width.multipliedReportingOverflow(by: height)
        return overflow || pixels > largePixelsThreshold
    }

    public static func recommendedSize(
        width: Int,
        height: Int,
        side: Int = recommendedLongerSide
    ) -> (width: Int, height: Int) {
        let longest = max(width, height)
        guard side > 0, longest > side, width > 0, height > 0 else {
            return (width, height)
        }
        if width >= height {
            let scaledHeight = max(1, Int((Double(height) * Double(side) / Double(width)).rounded(.toNearestOrAwayFromZero)))
            return (side, scaledHeight)
        } else {
            let scaledWidth = max(1, Int((Double(width) * Double(side) / Double(height)).rounded(.toNearestOrAwayFromZero)))
            return (scaledWidth, side)
        }
    }

    public static func formatNumber(_ value: Int) -> String {
        let formatter = NumberFormatter()
        formatter.locale = Locale(identifier: "en_US")
        formatter.numberStyle = .decimal
        formatter.usesGroupingSeparator = true
        return formatter.string(from: NSNumber(value: value)) ?? "\(value)"
    }

    public static func formatDimensions(width: Int, height: Int) -> String {
        "\(formatNumber(width)) \u{00D7} \(formatNumber(height)) px"
    }

    public static func sheetCopy(for candidates: [JXLLargePhotoCandidate]) -> JXLLargePhotoSheetCopy? {
        let valid = candidates.filter { isLargePhoto(width: $0.width, height: $0.height) }
        guard let first = valid.first else { return nil }

        var biggest = first
        for item in valid.dropFirst() where item.pixelCount > biggest.pixelCount {
            biggest = item
        }
        let uniform = valid.allSatisfy { $0.width == biggest.width && $0.height == biggest.height }
        let rec = recommendedSize(width: biggest.width, height: biggest.height)

        let title = valid.count > 1 ? String(localized: "Large images") : String(localized: "Large image")
        let sizeLine: String
        if valid.count == 1 {
            sizeLine = String(localized: "Image size: \(formatDimensions(width: biggest.width, height: biggest.height))")
        } else if uniform {
            sizeLine = String(localized: "\(valid.count) images \u{00B7} \(formatDimensions(width: biggest.width, height: biggest.height))")
        } else {
            sizeLine = String(localized: "\(valid.count) large images \u{00B7} up to \(formatDimensions(width: biggest.width, height: biggest.height))")
        }

        let recommendedLine: String
        if valid.count == 1 || uniform {
            recommendedLine = String(localized: "Recommended size: \(formatDimensions(width: rec.width, height: rec.height))")
        } else {
            recommendedLine = String(localized: "Recommended size: \(formatNumber(recommendedLongerSide)) px on the longer side (\(formatDimensions(width: rec.width, height: rec.height)))")
        }

        return JXLLargePhotoSheetCopy(
            title: title,
            sizeLine: sizeLine,
            recommendedLine: recommendedLine,
            toggleLabel: String(localized: "Downsize large images"),
            continueLabel: String(localized: "Continue"),
            closeLabel: String(localized: "Close")
        )
    }

    public static func inspectLargePhoto(at url: URL) -> (width: Int, height: Int)? {
        let ext = url.pathExtension.lowercased()
        if excludedExtensions.contains(ext) {
            return nil
        }
        if JXLSignature.isValidJPEGXL(at: url) || JXLSignature.isSVG(at: url) || JXLSignature.isAnimatedAVIF(at: url) || JXLSignature.isDNG(at: url) || JXLVideoContainerRouter.classify(fileAt: url) != nil {
            return nil
        }
        let options: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let src = CGImageSourceCreateWithURL(url as CFURL, options as CFDictionary) else {
            return nil
        }
        return inspectImageSource(src)
    }

    public static func inspectLargePhoto(data: Data, filename: String? = nil) -> (width: Int, height: Int)? {
        if let filename {
            let ext = (filename as NSString).pathExtension.lowercased()
            if excludedExtensions.contains(ext) {
                return nil
            }
        }
        if JXLSignature.isValidJPEGXL(data) || JXLSignature.isSVG(data) || JXLSignature.isAnimatedAVIF(data) || JXLSignature.isDNG(data) || JXLVideoContainerRouter.classify(headerBytes: data.prefix(4_096)) != nil {
            return nil
        }
        let options: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let src = CGImageSourceCreateWithData(data as CFData, options as CFDictionary) else {
            return nil
        }
        return inspectImageSource(src)
    }

    private static func inspectImageSource(_ src: CGImageSource) -> (width: Int, height: Int)? {
        guard let uti = CGImageSourceGetType(src) as String?,
              CGImageSourceGetCount(src) >= 1 else {
            return nil
        }
        if uti == UTType.gif.identifier || uti == "com.compuserve.gif" {
            return nil
        }
        let primaryIndex = CGImageSourceGetPrimaryImageIndex(src)
        guard let props = CGImageSourceCopyPropertiesAtIndex(src, primaryIndex, nil) as? [CFString: Any],
              let rawW = props[kCGImagePropertyPixelWidth] as? Int,
              let rawH = props[kCGImagePropertyPixelHeight] as? Int,
              rawW > 0, rawH > 0 else {
            return nil
        }
        if (uti == UTType.png.identifier || uti == "public.png"),
           let pngDict = props[kCGImagePropertyPNGDictionary] as? [CFString: Any],
           pngDict[kCGImagePropertyAPNGDelayTime] != nil || pngDict[kCGImagePropertyAPNGLoopCount] != nil {
            return nil
        }
        if (uti == UTType.webP.identifier || uti == "org.webmproject.webp"),
           CGImageSourceGetCount(src) > 1 {
            return nil
        }
        guard isLargePhoto(width: rawW, height: rawH) else {
            return nil
        }
        let orientation = (props[kCGImagePropertyOrientation] as? UInt32) ?? 1
        let swap = orientation >= 5 && orientation <= 8
        return swap ? (rawH, rawW) : (rawW, rawH)
    }
}

