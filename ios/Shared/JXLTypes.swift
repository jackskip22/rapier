// SPDX-License-Identifier: MIT
// Shared value types, UTTypes, error codes, SHA-256 helpers, video container byte router,
// and JPEG XL / DNG signature checks used across `JPEGXL` (`app.jpegxl`),
// `JPEGXLShareExtension` (`app.jpegxl.share`), and `JPEGXLTests`.
import CoreGraphics
import CryptoKit
import Foundation
import ImageIO
import UIKit
import UniformTypeIdentifiers

public enum JXLUTType {
    /// Canonical Apple Uniform Type Identifier (`public.jpeg-xl`) across iOS 18.0+ and iOS 26+.
    public static var jpegXL: UTType {
        if #available(iOS 18.2, *) {
            return .jpegxl
        }
        return UTType("public.jpeg-xl") ?? UTType(importedAs: "public.jpeg-xl", conformingTo: .image)
    }

    /// Adobe Digital Negative (`com.adobe.raw-image`).
    public static var dng: UTType {
        UTType("com.adobe.raw-image") ?? .rawImage
    }

    /// OpenEXR HDR raster (`com.ilm.openexr-image`).
    public static var openEXR: UTType {
        UTType("com.ilm.openexr-image") ?? UTType(filenameExtension: "exr", conformingTo: .image) ?? .image
    }

    /// Radiance RGBE HDR raster (`public.radiance`).
    public static var radianceHDR: UTType {
        UTType("public.radiance") ?? UTType(filenameExtension: "hdr", conformingTo: .image) ?? .image
    }

    /// File types admitted by the Animated tab's Files importer, including WebM, Matroska, Ogg, and MPEG-TS.
    public static var makerFileImportTypes: [UTType] {
        var types: [UTType] = [
            .image,
            .movie,
            .video,
            .audiovisualContent,
            .mpeg2TransportStream,
            .gif,
            .webP,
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
}

/// Routes every video container strictly by its leading bytes without trial-and-error fallback:
/// MP4 and QuickTime MOV stay on AVFoundation, while WebM, Matroska, Ogg, and MPEG Transport Stream
/// (`Mediabunny.ALL_FORMATS` video containers AVFoundation does not open) route to Mediabunny.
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
        guard let handle = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? handle.close() }
        guard let head = try? handle.read(upToCount: probeHeaderByteCount), !head.isEmpty else {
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

    // MARK: - Small Typed Byte Helpers (one `let` per byte)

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
            // Radiance HDR (`#?`)
            return true
        }
        if let b0 = readByte(in: data, at: 0),
           let b1 = readByte(in: data, at: 1),
           let b2 = readByte(in: data, at: 2),
           let b3 = readByte(in: data, at: 3) {
            // PNG (`89 'P' 'N' 'G'`)
            if b0 == 0x89 && b1 == 0x50 && b2 == 0x4E && b3 == 0x47 {
                return true
            }
            // OpenEXR (`76 2F 31 01`)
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

/// Feature switch controlling whether Apple ProRAW / LinearRaw DNG inputs are written as
/// DNG 1.7 containers with JPEG XL compression (`Compression = 52546`) rather than standalone `.jxl`.
/// Off (`false`) by default so no visible screen, label, or default behavior changes.
public enum JXLProRAWDNGSwitch {
    private static let lock = NSLock()
    private static var _isEnabled: Bool = false

    public static var isEnabled: Bool {
        get {
            lock.lock()
            defer { lock.unlock() }
            return _isEnabled
        }
        set {
            lock.lock()
            _isEnabled = newValue
            lock.unlock()
        }
    }
}

public enum JXLSignature {
    /// Naked JPEG XL codestream magic (`0xFF 0x0A`).
    public static let codestreamMagic: [UInt8] = [0xFF, 0x0A]
    /// ISO BMFF JPEG XL container box magic (`00 00 00 0C 'J' 'X' 'L' ' ' 0D 0A 87 0A`).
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
        guard let handle = try? FileHandle(forReadingFrom: url) else { return false }
        defer { try? handle.close() }
        guard let head = try? handle.read(upToCount: 12) else { return false }
        return isValidJPEGXL(head)
    }

    /// Checks whether iOS ImageIO can open and decode a JPEG XL image (mirroring the web converter's `opens` check).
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

    public static func isJPEG(_ data: Data) -> Bool {
        guard data.count >= 3 else { return false }
        let s = data.startIndex
        return data[s] == 0xFF && data[s + 1] == 0xD8 && data[s + 2] == 0xFF
    }

    public static func isJPEG(at url: URL) -> Bool {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return false }
        defer { try? handle.close() }
        guard let head = try? handle.read(upToCount: 3) else { return false }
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
        guard let handle = try? FileHandle(forReadingFrom: url) else { return false }
        defer { try? handle.close() }
        guard let head = try? handle.read(upToCount: 8) else { return false }
        return isTIFF(head)
    }

    /// Returns true if `data` carries a valid TIFF header whose IFD0 contains `DNGVersion` (`50706` / `0xC612`).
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
        guard let handle = try? FileHandle(forReadingFrom: url) else { return false }
        defer { try? handle.close() }
        guard let head = try? handle.read(upToCount: 65_536), isTIFF(head), head.count >= 8 else { return false }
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
        guard let handle = try? FileHandle(forReadingFrom: url) else { return false }
        defer { try? handle.close() }
        guard let head = try? handle.read(upToCount: 32), head.count >= 2 else { return false }
        if isValidJPEGXL(head) || isJPEG(head) || isTIFF(head) {
            return true
        }
        let bytes = [UInt8](head)
        // PNG
        if bytes.count >= 8 && bytes.starts(with: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) {
            return true
        }
        // GIF87a / GIF89a
        if bytes.count >= 6 && bytes.starts(with: [0x47, 0x49, 0x46, 0x38]) {
            return true
        }
        // RIFF....WEBP
        if bytes.count >= 12
            && bytes.starts(with: [0x52, 0x49, 0x46, 0x46])
            && Array(bytes[8..<12]) == [0x57, 0x45, 0x42, 0x50] {
            return true
        }
        // ISO BMFF (HEIC / HEIF / AVIF) 'ftyp'
        if bytes.count >= 12 && Array(bytes[4..<8]) == [0x66, 0x74, 0x79, 0x70] {
            return true
        }
        // OpenEXR (0x76 0x2F 0x31 0x01)
        if bytes.count >= 4 && bytes.starts(with: [0x76, 0x2F, 0x31, 0x01]) {
            return true
        }
        // Radiance HDR ("#?RADIANCE" or "#?RGBE")
        if bytes.count >= 6 && bytes.starts(with: [0x23, 0x3F, 0x52]) {
            return true
        }
        // BMP ("BM")
        if bytes.count >= 2 && bytes[0] == 0x42 && bytes[1] == 0x4D {
            return true
        }
        // Fallback ImageIO header check
        let opts: [CFString: Any] = [kCGImageSourceShouldCache: false]
        if let src = CGImageSourceCreateWithURL(url as CFURL, opts as CFDictionary),
           CGImageSourceGetType(src) != nil {
            return true
        }
        return false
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

/// Carries rapier-jxl's declared `JXL_*` refusal codes (`JXL_OPTIONS`, `JXL_INPUT`, `JXL_DIMENSIONS`,
/// `JXL_MEMORY`, `JXL_RECONSTRUCTION`, `JXL_DECODE`, `JXL_WASM`, `JXL_BRIDGE`, etc.).
public struct JXLError: Error, LocalizedError, Equatable, Sendable {
    public let code: String
    public let message: String

    public init(code: String, message: String) {
        self.code = code
        self.message = message
    }

    public var errorDescription: String? {
        "\(code): \(message)"
    }
}

public enum JXLUserErrorFormatter {
    public static func isUserCanceled(_ error: Error) -> Bool {
        if error is CancellationError { return true }
        if let jxl = error as? JXLError, jxl.code == "JXL_CANCELED" { return true }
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

    public static func plainMessage(for error: Error, fallback: String = "Could not finish.") -> String {
        if JXLDiskSpace.isOutOfSpaceError(error) {
            return JXLDiskSpace.outOfSpaceMessage
        }
        if let jxl = error as? JXLError {
            switch jxl.code {
            case "JXL_DISK_FULL":
                return JXLDiskSpace.outOfSpaceMessage
            case "JXL_MEMORY":
                return "Not enough memory to finish this photo. Try downsizing or closing other apps."
            default:
                let trimmed = jxl.message.trimmingCharacters(in: .whitespacesAndNewlines)
                return trimmed.isEmpty ? fallback : trimmed
            }
        }
        let nsErr = error as NSError
        if nsErr.domain == "PHPhotosErrorDomain" && (nsErr.code == 3310 || nsErr.code == 3311) {
            return "Allow Photos access in Settings to save images."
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
    /// Perceptually calibrated quality `1...100` (`100` is exact lossless; default `90`).
    case lossy(quality: Double)
    /// Sample-exact lossless Modular / exact JPEG reconstruction.
    case exact
    /// Explicit SSIMULACRA 2 score target.
    case ssimulacra2(Double)
}

public enum JXLJPEGMode: String, Equatable, Sendable, Codable, CaseIterable {
    /// Recompresses JPEG DCT coefficients losslessly when exact (or keeps whichever is smaller at efforts 6-10).
    case preserveExactBytes
    /// Decodes JPEG pixels and encodes them (`jpeg: 'pixels'`).
    case reencodePixels
}

public struct JXLEncodeOptions: Equatable, Sendable, Codable {
    public var fidelity: JXLFidelity
    /// Effort `1...10` (`1` fastest preview, `7` balanced default, `10` maximum compression via `jpegxl/max`).
    public var effort: Int
    public var progressive: Bool
    public var jpegMode: JXLJPEGMode
    /// When true (default), Ultra HDR gain maps are placed in `jhgm` for HDR viewers while `restore` still rebuilds the exact JPEG.
    public var gainMapInContainer: Bool
    /// Optional target size limit (`fit` in `rapier-jxl`, efforts 1-9).
    public var maxBytes: Int?
    /// Optional pixel ceiling (`JXL_DIMENSIONS` if exceeded).
    public var maxPixels: Int?
    /// Copies source EXIF/XMP boxes into pixel-encoded `.jxl` files (`sourceMetadata` + `edit`).
    /// Losslessly recompressed JPEGs (`kept == .jpegBytes`) always retain full APP1 EXIF/XMP/ICC automatically.
    public var preserveMetadata: Bool
    /// Disables WebGPU when false (deterministic output either way).
    public var allowWebGPU: Bool
    /// Optional per-call override for keeping ProRAW / LinearRaw DNGs inside a DNG 1.7 container (`Compression = 52546`).
    /// When `nil` (default), defers to `JXLProRAWDNGSwitch.isEnabled` (`false` by default).
    public var preserveProRAWDNG: Bool?
    /// Optional longer-side cap in pixels (`variants` in `rapier-jxl`, downscaling in linear light when larger; never upscales).
    public var longerSide: Int?
    /// When true, blanks GPS location tags from EXIF and XMP while keeping date, camera, lens, and profile metadata.
    public var removeLocation: Bool
    /// When true on a lossy JPEG conversion without downscaling, keeps the carried lossless JPEG if lossy pixel encoding is no smaller.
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
        achievedQuality: Double? = nil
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

    public init(
        rgbaBytes: Data,
        width: Int,
        height: Int,
        bitDepth: Int,
        format: String = "uint8",
        colorSpaceName: String = "srgb",
        frameCount: Int = 1,
        iccProfile: Data? = nil
    ) {
        self.rgbaBytes = rgbaBytes
        self.width = width
        self.height = height
        self.bitDepth = bitDepth
        self.format = format
        self.colorSpaceName = colorSpaceName
        self.frameCount = frameCount
        self.iccProfile = iccProfile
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
            // Convert little-endian UInt16 samples to network big-endian order for native 16-bit PNG / ImageIO compatibility.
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
            // Premultiply 16-bit RGBA for CoreAnimation / UIKit display surfaces (which reject straight 16-bit alpha).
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
    /// Straight (unpremultiplied) 8-bit RGBA samples (`width * height * 4`).
    public let rgbaBytes: Data
    /// Frame duration in milliseconds (`1...600_000`).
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

    public init(
        bytes: Data,
        width: Int,
        height: Int,
        frameCount: Int,
        loops: Int,
        sha256: String,
        kept: JXLKeptKind = .lossy,
        meetsTarget: Bool = true
    ) {
        self.bytes = bytes
        self.width = width
        self.height = height
        self.frameCount = frameCount
        self.loops = loops
        self.sha256 = sha256
        self.kept = kept
        self.meetsTarget = meetsTarget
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
    /// Premultiplied IEEE 754 binary16 (`float16`) RGBA samples (`width * height * 8`).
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

/// Resolves the concrete file UTType to request from an `NSItemProvider` (Photos picker or Share Extension).
/// Ensures Live Photos (`com.apple.live-photo-bundle` or `public.image` + paired `com.apple.quicktime-movie`)
/// resolve to their concrete still-image file (`public.heic`, `public.jpeg`, `com.adobe.raw-image`, etc.)
/// rather than being misclassified as standalone video clips or failing on abstract bundle identifiers.
public enum JXLNormalizedPNG {
    /// Renders `image` into an upright (`.up`), 1x pixel-accurate PNG suitable for both main app and Share Extension.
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
            // Distinguish a true standalone video (movie registered before any image thumbnail)
            // from a Live Photo whose primary representation is an image with a paired QuickTime movie.
            if let anyImage,
               let imgIdx = registeredTypeIdentifiers.firstIndex(of: anyImage),
               let movIdx = registeredTypeIdentifiers.firstIndex(of: movieMatch),
               imgIdx < movIdx {
                return anyImage
            }
            if anyImage == nil {
                return movieMatch
            }
            // First registered type is movie/video -> treat as standalone video clip.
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

// MARK: - Large Photos (> 5 MP, 2,048 px Proportional Recommendation)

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
    public let slowNote: String
    public let continueLabel: String
    public let closeLabel: String
}

public enum JXLLargePhotoRule {
    public static let largePixelsThreshold = 5_000_000
    public static let recommendedLongerSide = 2_048
    public static let slowEncodeNote = "A 12 MP photo can take about 50 seconds to encode."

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

        let title = valid.count > 1 ? "Large images" : "Large image"
        let sizeLine: String
        if valid.count == 1 {
            sizeLine = "Image size: \(formatDimensions(width: biggest.width, height: biggest.height))"
        } else if uniform {
            sizeLine = "\(valid.count) images \u{00B7} \(formatDimensions(width: biggest.width, height: biggest.height))"
        } else {
            sizeLine = "\(valid.count) large images \u{00B7} up to \(formatDimensions(width: biggest.width, height: biggest.height))"
        }

        let recommendedLine: String
        if valid.count == 1 || uniform {
            recommendedLine = "Recommended size: \(formatDimensions(width: rec.width, height: rec.height))"
        } else {
            recommendedLine = "Recommended size: \(formatNumber(recommendedLongerSide)) px on the longer side (\(formatDimensions(width: rec.width, height: rec.height)))"
        }

        return JXLLargePhotoSheetCopy(
            title: title,
            sizeLine: sizeLine,
            recommendedLine: recommendedLine,
            toggleLabel: "Downsize large images",
            slowNote: slowEncodeNote,
            continueLabel: "Continue",
            closeLabel: "Close"
        )
    }

    /// Header-only check returning oriented `(width, height)` when `url` is a non-animated, non-JXL still image above 5 MP.
    public static func inspectLargePhoto(at url: URL) -> (width: Int, height: Int)? {
        let ext = url.pathExtension.lowercased()
        if excludedExtensions.contains(ext) {
            return nil
        }
        if JXLSignature.isValidJPEGXL(at: url) || JXLVideoContainerRouter.classify(fileAt: url) != nil {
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
        if JXLSignature.isValidJPEGXL(data) || JXLVideoContainerRouter.classify(headerBytes: data.prefix(4_096)) != nil {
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

// MARK: - Crop and Straighten Geometry (`repo/jxl/large-photo.mjs`)

public struct JXLCropSpec: Codable, Equatable, Sendable {
    public var angle: Int
    public var cx: Double
    public var cy: Double
    public var hw: Double
    public var hh: Double

    public init(angle: Int, cx: Double, cy: Double, hw: Double, hh: Double) {
        self.angle = max(-45, min(45, angle))
        self.cx = cx
        self.cy = cy
        self.hw = hw
        self.hh = hh
    }

    public var cacheKey: String {
        String(format: "%d,%.5f,%.5f,%.5f,%.5f", angle, cx, cy, hw, hh)
    }
}

public struct JXLCropBox: Equatable, Sendable {
    public var cx: Double
    public var cy: Double
    public var hw: Double
    public var hh: Double
    public var angle: Int

    public init(cx: Double, cy: Double, hw: Double, hh: Double, angle: Int) {
        self.cx = cx
        self.cy = cy
        self.hw = hw
        self.hh = hh
        self.angle = angle
    }
}

public enum JXLCropHandle: String, CaseIterable, Equatable, Sendable {
    case n, s, e, w, nw, ne, sw, se
}

public enum JXLCropMath {
    public static func inscribedValid(
        cx: Double,
        cy: Double,
        hw: Double,
        hh: Double,
        angle: Int,
        width: Double,
        height: Double
    ) -> Bool {
        guard hw > 0, hh > 0 else { return false }
        let rad = Double(angle) * .pi / 180.0
        let c = cos(rad)
        let s = sin(rad)
        let absS = abs(s)
        let u0 = cx * c + cy * s
        let v0 = -cx * s + cy * c
        return abs(u0) + hw * c + hh * absS <= width * 0.5 + 1e-5
            && abs(v0) + hw * absS + hh * c <= height * 0.5 + 1e-5
    }

    public static func fitCropToAngle(
        desired: JXLCropBox,
        angle: Int,
        width: Double,
        height: Double,
        minSide: Double = 24.0
    ) -> JXLCropBox {
        let clampedAngle = max(-45, min(45, angle))
        let rad = Double(clampedAngle) * .pi / 180.0
        let c = cos(rad)
        let s = sin(rad)
        let absS = abs(s)
        let minHalf = min(minSide * 0.5, min(width * 0.25, height * 0.25))
        var hw = max(minHalf, desired.hw)
        var hh = max(minHalf, desired.hh)
        let kW = (width * 0.5) / max(1e-9, hw * c + hh * absS)
        let kH = (height * 0.5) / max(1e-9, hw * absS + hh * c)
        let k = min(1.0, min(kW, kH))
        hw *= k
        hh *= k
        let u0 = desired.cx * c + desired.cy * s
        let v0 = -desired.cx * s + desired.cy * c
        let uMax = max(0.0, width * 0.5 - (hw * c + hh * absS))
        let vMax = max(0.0, height * 0.5 - (hw * absS + hh * c))
        let cu = max(-uMax, min(uMax, u0))
        let cv = max(-vMax, min(vMax, v0))
        return JXLCropBox(
            cx: cu * c - cv * s,
            cy: cu * s + cv * c,
            hw: hw,
            hh: hh,
            angle: clampedAngle
        )
    }

    public static func panCrop(
        box: JXLCropBox,
        dx: Double,
        dy: Double,
        width: Double,
        height: Double
    ) -> JXLCropBox {
        let rad = Double(box.angle) * .pi / 180.0
        let c = cos(rad)
        let s = sin(rad)
        let absS = abs(s)
        let nx = box.cx + dx
        let ny = box.cy + dy
        let u0 = nx * c + ny * s
        let v0 = -nx * s + ny * c
        let uMax = max(0.0, width * 0.5 - (box.hw * c + box.hh * absS))
        let vMax = max(0.0, height * 0.5 - (box.hw * absS + box.hh * c))
        let cu = max(-uMax, min(uMax, u0))
        let cv = max(-vMax, min(vMax, v0))
        return JXLCropBox(
            cx: cu * c - cv * s,
            cy: cu * s + cv * c,
            hw: box.hw,
            hh: box.hh,
            angle: box.angle
        )
    }

    private static func clipPointRay(
        ax: Double,
        ay: Double,
        bx: Double,
        by: Double,
        c: Double,
        s: Double,
        halfW: Double,
        halfH: Double
    ) -> (Double, Double) {
        var tMax = 1.0
        let du = (bx - ax) * c + (by - ay) * s
        let uA = ax * c + ay * s
        let dv = -(bx - ax) * s + (by - ay) * c
        let vA = -ax * s + ay * c
        let constraints: [(Double, Double, Double)] = [
            (uA, du, halfW),
            (-uA, -du, halfW),
            (vA, dv, halfH),
            (-vA, -dv, halfH),
        ]
        for (valA, dVal, lim) in constraints {
            if valA + dVal > lim && dVal > 1e-9 {
                tMax = min(tMax, max(0.0, (lim - valA) / dVal))
            }
        }
        return (ax + (bx - ax) * tMax, ay + (by - ay) * tMax)
    }

    public static func resizeCrop(
        start: JXLCropBox,
        handle: JXLCropHandle,
        dx: Double,
        dy: Double,
        width: Double,
        height: Double,
        minSide: Double = 24.0
    ) -> JXLCropBox {
        let rad = Double(start.angle) * .pi / 180.0
        let c = cos(rad)
        let s = sin(rad)
        let halfW = width * 0.5
        let halfH = height * 0.5
        let minDim = min(minSide, min(width * 0.5, height * 0.5))
        var left = start.cx - start.hw
        var right = start.cx + start.hw
        var top = start.cy - start.hh
        var bottom = start.cy + start.hh

        func xRange(_ y1: Double, _ y2: Double) -> (Double, Double) {
            var lo = -Double.infinity
            var hi = Double.infinity
            for y in [y1, y2] {
                lo = max(lo, (-halfW - y * s) / c)
                hi = min(hi, (halfW - y * s) / c)
                if abs(s) > 1e-9 {
                    let a = (y * c - halfH) / s
                    let b = (y * c + halfH) / s
                    lo = max(lo, min(a, b))
                    hi = min(hi, max(a, b))
                }
            }
            return (lo, hi)
        }

        func yRange(_ x1: Double, _ x2: Double) -> (Double, Double) {
            var lo = -Double.infinity
            var hi = Double.infinity
            for x in [x1, x2] {
                lo = max(lo, (-halfH + x * s) / c)
                hi = min(hi, (halfH + x * s) / c)
                if abs(s) > 1e-9 {
                    let a = (-halfW - x * c) / s
                    let b = (halfW - x * c) / s
                    lo = max(lo, min(a, b))
                    hi = min(hi, max(a, b))
                }
            }
            return (lo, hi)
        }

        switch handle {
        case .e:
            let (_, hi) = xRange(top, bottom)
            right = max(left + minDim, min(hi, right + dx))
        case .w:
            let (lo, _) = xRange(top, bottom)
            left = min(right - minDim, max(lo, left + dx))
        case .s:
            let (_, hi) = yRange(left, right)
            bottom = max(top + minDim, min(hi, bottom + dy))
        case .n:
            let (lo, _) = yRange(left, right)
            top = min(bottom - minDim, max(lo, top + dy))
        case .nw, .ne, .sw, .se:
            let raw = handle.rawValue
            let moveW = raw.contains("w")
            let moveN = raw.contains("n")
            let ax = moveW ? right : left
            let ay = moveN ? bottom : top
            let minX = moveW ? ax - minDim : ax + minDim
            let minY = moveN ? ay - minDim : ay + minDim
            var tx = moveW ? min(minX, left + dx) : max(minX, right + dx)
            var ty = moveN ? min(minY, top + dy) : max(minY, bottom + dy)
            let (xLo, xHi) = xRange(ay, ay)
            let (yLo, yHi) = yRange(ax, ax)
            tx = max(xLo, min(xHi, tx))
            ty = max(yLo, min(yHi, ty))
            let clipped = clipPointRay(ax: minX, ay: minY, bx: tx, by: ty, c: c, s: s, halfW: halfW, halfH: halfH)
            if moveW { left = clipped.0 } else { right = clipped.0 }
            if moveN { top = clipped.1 } else { bottom = clipped.1 }
        }

        let candidate = JXLCropBox(
            cx: (left + right) * 0.5,
            cy: (top + bottom) * 0.5,
            hw: (right - left) * 0.5,
            hh: (bottom - top) * 0.5,
            angle: start.angle
        )
        if inscribedValid(cx: candidate.cx, cy: candidate.cy, hw: candidate.hw, hh: candidate.hh, angle: candidate.angle, width: width, height: height) {
            return candidate
        }
        return fitCropToAngle(desired: candidate, angle: start.angle, width: width, height: height, minSide: minDim)
    }

    public static func normalizeCrop(box: JXLCropBox, width: Double, height: Double) -> JXLCropSpec? {
        guard width > 0, height > 0 else { return nil }
        let angle = box.angle
        let cx = box.cx / width
        let cy = box.cy / height
        let hw = box.hw / width
        let hh = box.hh / height
        if angle == 0 && abs(cx) < 5e-4 && abs(cy) < 5e-4 && hw > 0.4995 && hh > 0.4995 {
            return nil
        }
        return JXLCropSpec(angle: angle, cx: cx, cy: cy, hw: hw, hh: hh)
    }

    public static func denormalizeCrop(_ crop: JXLCropSpec?, width: Double, height: Double) -> JXLCropBox {
        guard let crop else {
            return JXLCropBox(cx: 0, cy: 0, hw: width * 0.5, hh: height * 0.5, angle: 0)
        }
        let desired = JXLCropBox(
            cx: crop.cx * width,
            cy: crop.cy * height,
            hw: crop.hw * width,
            hh: crop.hh * height,
            angle: crop.angle
        )
        return fitCropToAngle(desired: desired, angle: crop.angle, width: width, height: height)
    }

    public static func cropPixels8(
        _ rgba: Data,
        width srcW: Int,
        height srcH: Int,
        crop: JXLCropSpec
    ) -> (data: Data, width: Int, height: Int) {
        let (pxCount, pxOverflow) = srcW.multipliedReportingOverflow(by: srcH)
        let (minBytes, byteOverflow) = pxCount.multipliedReportingOverflow(by: 4)
        guard srcW > 0, srcH > 0, !pxOverflow, !byteOverflow, rgba.count >= minBytes else {
            return (Data(), 0, 0)
        }
        let maxSide = max(srcW, srcH) * 2
        let rawOutW = max(1, Int((2.0 * max(0.0, crop.hw) * Double(srcW)).rounded(.toNearestOrAwayFromZero)))
        let rawOutH = max(1, Int((2.0 * max(0.0, crop.hh) * Double(srcH)).rounded(.toNearestOrAwayFromZero)))
        let outW = crop.angle == 0 ? min(srcW, rawOutW) : min(maxSide, rawOutW)
        let outH = crop.angle == 0 ? min(srcH, rawOutH) : min(maxSide, rawOutH)
        var out = Data(count: outW * outH * 4)

        rgba.withUnsafeBytes { srcRaw in
            out.withUnsafeMutableBytes { dstRaw in
                guard let src = srcRaw.baseAddress?.assumingMemoryBound(to: UInt8.self),
                      let dst = dstRaw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
                if crop.angle == 0 {
                    let rawX0 = Int((Double(srcW) * 0.5 + (crop.cx - crop.hw) * Double(srcW)).rounded(.toNearestOrAwayFromZero))
                    let rawY0 = Int((Double(srcH) * 0.5 + (crop.cy - crop.hh) * Double(srcH)).rounded(.toNearestOrAwayFromZero))
                    let x0 = max(0, min(max(0, srcW - outW), rawX0))
                    let y0 = max(0, min(max(0, srcH - outH), rawY0))
                    let rowBytes = min(outW, srcW - x0) * 4
                    let safeRows = min(outH, srcH - y0)
                    for y in 0..<safeRows {
                        let sOff = ((y0 + y) * srcW + x0) * 4
                        let dOff = y * outW * 4
                        memcpy(dst + dOff, src + sOff, rowBytes)
                    }
                    return
                }
                let rad = Double(crop.angle) * .pi / 180.0
                let c = cos(rad)
                let s = sin(rad)
                let cxPx = crop.cx * Double(srcW)
                let cyPx = crop.cy * Double(srcH)
                let halfW = crop.hw * Double(srcW)
                let halfH = crop.hh * Double(srcH)
                let stepX = outW > 1 ? 2.0 * halfW / Double(outW) : 0.0
                let stepY = outH > 1 ? 2.0 * halfH / Double(outH) : 0.0
                let startX = cxPx - halfW + stepX * 0.5
                let startY = cyPx - halfH + stepY * 0.5
                let centerSrcX = Double(srcW) * 0.5 - 0.5
                let centerSrcY = Double(srcH) * 0.5 - 0.5
                let maxX = Double(srcW - 1)
                let maxY = Double(srcH - 1)

                for dy in 0..<outH {
                    let py = startY + Double(dy) * stepY
                    for dx in 0..<outW {
                        let px = startX + Double(dx) * stepX
                        let su = max(0.0, min(maxX, centerSrcX + px * c + py * s))
                        let sv = max(0.0, min(maxY, centerSrcY - px * s + py * c))
                        let x0 = Int(floor(su))
                        let y0 = Int(floor(sv))
                        let x1 = min(srcW - 1, x0 + 1)
                        let y1 = min(srcH - 1, y0 + 1)
                        let fx = su - Double(x0)
                        let fy = sv - Double(y0)
                        let w00 = (1.0 - fx) * (1.0 - fy)
                        let w10 = fx * (1.0 - fy)
                        let w01 = (1.0 - fx) * fy
                        let w11 = fx * fy
                        let i00 = (y0 * srcW + x0) * 4
                        let i10 = (y0 * srcW + x1) * 4
                        let i01 = (y1 * srcW + x0) * 4
                        let i11 = (y1 * srcW + x1) * 4
                        let a00 = Double(src[i00 + 3])
                        let a10 = Double(src[i10 + 3])
                        let a01 = Double(src[i01 + 3])
                        let a11 = Double(src[i11 + 3])
                        let a = w00 * a00 + w10 * a10 + w01 * a01 + w11 * a11
                        let dIdx = (dy * outW + dx) * 4
                        if (a00 == 255.0 && a10 == 255.0 && a01 == 255.0 && a11 == 255.0) || a <= 0.0 {
                            for ch in 0..<3 {
                                let v = w00 * Double(src[i00 + ch]) + w10 * Double(src[i10 + ch]) + w01 * Double(src[i01 + ch]) + w11 * Double(src[i11 + ch])
                                dst[dIdx + ch] = UInt8(max(0, min(255, Int(v.rounded()))))
                            }
                        } else {
                            let aw00 = w00 * a00
                            let aw10 = w10 * a10
                            let aw01 = w01 * a01
                            let aw11 = w11 * a11
                            for ch in 0..<3 {
                                let v = (aw00 * Double(src[i00 + ch]) + aw10 * Double(src[i10 + ch]) + aw01 * Double(src[i01 + ch]) + aw11 * Double(src[i11 + ch])) / a
                                dst[dIdx + ch] = UInt8(max(0, min(255, Int(v.rounded()))))
                            }
                        }
                        dst[dIdx + 3] = UInt8(max(0, min(255, Int(a.rounded()))))
                    }
                }
            }
        }
        return (out, outW, outH)
    }

    public static func cropPixels16(
        _ rgba: Data,
        width srcW: Int,
        height srcH: Int,
        crop: JXLCropSpec
    ) -> (data: Data, width: Int, height: Int) {
        let (pxCount, pxOverflow) = srcW.multipliedReportingOverflow(by: srcH)
        let (minBytes, byteOverflow) = pxCount.multipliedReportingOverflow(by: 8)
        guard srcW > 0, srcH > 0, !pxOverflow, !byteOverflow, rgba.count >= minBytes else {
            return (Data(), 0, 0)
        }
        let maxSide = max(srcW, srcH) * 2
        let rawOutW = max(1, Int((2.0 * max(0.0, crop.hw) * Double(srcW)).rounded(.toNearestOrAwayFromZero)))
        let rawOutH = max(1, Int((2.0 * max(0.0, crop.hh) * Double(srcH)).rounded(.toNearestOrAwayFromZero)))
        let outW = crop.angle == 0 ? min(srcW, rawOutW) : min(maxSide, rawOutW)
        let outH = crop.angle == 0 ? min(srcH, rawOutH) : min(maxSide, rawOutH)
        var out = Data(count: outW * outH * 8)

        rgba.withUnsafeBytes { srcRaw in
            out.withUnsafeMutableBytes { dstRaw in
                let src = srcRaw.bindMemory(to: UInt16.self)
                let dst = dstRaw.bindMemory(to: UInt16.self)
                guard let srcBase = src.baseAddress, let dstBase = dst.baseAddress else { return }
                if crop.angle == 0 {
                    let rawX0 = Int((Double(srcW) * 0.5 + (crop.cx - crop.hw) * Double(srcW)).rounded(.toNearestOrAwayFromZero))
                    let rawY0 = Int((Double(srcH) * 0.5 + (crop.cy - crop.hh) * Double(srcH)).rounded(.toNearestOrAwayFromZero))
                    let x0 = max(0, min(max(0, srcW - outW), rawX0))
                    let y0 = max(0, min(max(0, srcH - outH), rawY0))
                    let rowSamples = min(outW, srcW - x0) * 4
                    let safeRows = min(outH, srcH - y0)
                    for y in 0..<safeRows {
                        let sOff = ((y0 + y) * srcW + x0) * 4
                        let dOff = y * outW * 4
                        dstBase.advanced(by: dOff).update(from: srcBase.advanced(by: sOff), count: rowSamples)
                    }
                    return
                }
                let rad = Double(crop.angle) * .pi / 180.0
                let c = cos(rad)
                let s = sin(rad)
                let cxPx = crop.cx * Double(srcW)
                let cyPx = crop.cy * Double(srcH)
                let halfW = crop.hw * Double(srcW)
                let halfH = crop.hh * Double(srcH)
                let stepX = outW > 1 ? 2.0 * halfW / Double(outW) : 0.0
                let stepY = outH > 1 ? 2.0 * halfH / Double(outH) : 0.0
                let startX = cxPx - halfW + stepX * 0.5
                let startY = cyPx - halfH + stepY * 0.5
                let centerSrcX = Double(srcW) * 0.5 - 0.5
                let centerSrcY = Double(srcH) * 0.5 - 0.5
                let maxX = Double(srcW - 1)
                let maxY = Double(srcH - 1)

                for dy in 0..<outH {
                    let py = startY + Double(dy) * stepY
                    for dx in 0..<outW {
                        let px = startX + Double(dx) * stepX
                        let su = max(0.0, min(maxX, centerSrcX + px * c + py * s))
                        let sv = max(0.0, min(maxY, centerSrcY - px * s + py * c))
                        let x0 = Int(floor(su))
                        let y0 = Int(floor(sv))
                        let x1 = min(srcW - 1, x0 + 1)
                        let y1 = min(srcH - 1, y0 + 1)
                        let fx = su - Double(x0)
                        let fy = sv - Double(y0)
                        let w00 = (1.0 - fx) * (1.0 - fy)
                        let w10 = fx * (1.0 - fy)
                        let w01 = (1.0 - fx) * fy
                        let w11 = fx * fy
                        let i00 = (y0 * srcW + x0) * 4
                        let i10 = (y0 * srcW + x1) * 4
                        let i01 = (y1 * srcW + x0) * 4
                        let i11 = (y1 * srcW + x1) * 4
                        let a00 = Double(srcBase[i00 + 3])
                        let a10 = Double(srcBase[i10 + 3])
                        let a01 = Double(srcBase[i01 + 3])
                        let a11 = Double(srcBase[i11 + 3])
                        let a = w00 * a00 + w10 * a10 + w01 * a01 + w11 * a11
                        let dIdx = (dy * outW + dx) * 4
                        if (a00 == 65535.0 && a10 == 65535.0 && a01 == 65535.0 && a11 == 65535.0) || a <= 0.0 {
                            for ch in 0..<3 {
                                let v = w00 * Double(srcBase[i00 + ch]) + w10 * Double(srcBase[i10 + ch]) + w01 * Double(srcBase[i01 + ch]) + w11 * Double(srcBase[i11 + ch])
                                dstBase[dIdx + ch] = UInt16(max(0, min(65535, Int(v.rounded()))))
                            }
                        } else {
                            let aw00 = w00 * a00
                            let aw10 = w10 * a10
                            let aw01 = w01 * a01
                            let aw11 = w11 * a11
                            for ch in 0..<3 {
                                let v = (aw00 * Double(srcBase[i00 + ch]) + aw10 * Double(srcBase[i10 + ch]) + aw01 * Double(srcBase[i01 + ch]) + aw11 * Double(srcBase[i11 + ch])) / a
                                dstBase[dIdx + ch] = UInt16(max(0, min(65535, Int(v.rounded()))))
                            }
                        }
                        dstBase[dIdx + 3] = UInt16(max(0, min(65535, Int(a.rounded()))))
                    }
                }
            }
        }
        return (out, outW, outH)
    }
}
