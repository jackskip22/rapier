// SPDX-License-Identifier: MIT
import CryptoKit
import Foundation

public struct JXLDNGTagRecord: Equatable, Sendable {
    public let code: UInt16
    public let type: UInt16
    public let count: UInt32
    public let valueBytes: Data

    public init(code: UInt16, type: UInt16, count: UInt32, valueBytes: Data) {
        self.code = code
        self.type = type
        self.count = count
        self.valueBytes = valueBytes
    }
}

public struct JXLDNGIFDSummary: Equatable, Sendable {
    public let path: String
    public let newSubfileType: UInt32?
    public let width: Int?
    public let height: Int?
    public let compression: UInt16?
    public let photometricInterpretation: UInt16?
    public let samplesPerPixel: Int?
    public let bitsPerSample: [UInt16]
    public let tags: [JXLDNGTagRecord]
}

public struct JXLDNGInspection: Equatable, Sendable {
    public let isLittleEndian: Bool
    public let dngVersion: [UInt8]
    public let dngBackwardVersion: [UInt8]
    public let rawIFDPath: String
    public let width: Int
    public let height: Int
    public let samplesPerPixel: Int
    public let bitsPerSample: Int
    public let sampleFormat: UInt16
    public let compression: UInt16
    public let photometricInterpretation: UInt16
    public let isTiled: Bool
    public let tileWidth: Int
    public let tileHeight: Int
    public let tileCount: Int
    public let jxlDistance: Float?
    public let jxlEffort: UInt32?
    public let jxlDecodeSpeed: UInt32?
    public let hasExif: Bool
    public let hasGPS: Bool
    public let hasMakerNote: Bool
    public let hasXMP: Bool
    public let hasProfileGainTableMap: Bool
    public let opcodeList1Bytes: Int
    public let opcodeList2Bytes: Int
    public let opcodeList3Bytes: Int
    public let ifds: [JXLDNGIFDSummary]
}

public struct JXLDNGDecodedRawImage: Equatable, Sendable {
    public let sampleBytes: Data
    public let width: Int
    public let height: Int
    public let samplesPerPixel: Int
    public let bitsPerSample: Int
    public let sampleFormat: UInt16
    public let computedNewRawImageDigest: Data
    public let computedRawImageDigest: Data
    public let inspection: JXLDNGInspection
}

public enum JXLDNGConverter {

    public static let tagNewSubfileType: UInt16 = 254
    public static let tagImageWidth: UInt16 = 256
    public static let tagImageLength: UInt16 = 257
    public static let tagBitsPerSample: UInt16 = 258
    public static let tagCompression: UInt16 = 259
    public static let tagPhotometricInterpretation: UInt16 = 262
    public static let tagFillOrder: UInt16 = 266
    public static let tagMake: UInt16 = 271
    public static let tagModel: UInt16 = 272
    public static let tagStripOffsets: UInt16 = 273
    public static let tagSamplesPerPixel: UInt16 = 277
    public static let tagRowsPerStrip: UInt16 = 278
    public static let tagStripByteCounts: UInt16 = 279
    public static let tagPlanarConfiguration: UInt16 = 284
    public static let tagPredictor: UInt16 = 317
    public static let tagTileWidth: UInt16 = 322
    public static let tagTileLength: UInt16 = 323
    public static let tagTileOffsets: UInt16 = 324
    public static let tagTileByteCounts: UInt16 = 325
    public static let tagSubIFDs: UInt16 = 330
    public static let tagSampleFormat: UInt16 = 339
    public static let tagJPEGInterchangeFormat: UInt16 = 513
    public static let tagJPEGInterchangeFormatLength: UInt16 = 514
    public static let tagXMP: UInt16 = 700
    public static let tagIPTC: UInt16 = 33723
    public static let tagExifOffset: UInt16 = 34665
    public static let tagGPSInfo: UInt16 = 34853
    public static let tagMakerNote: UInt16 = 37500
    public static let tagInteroperabilityOffset: UInt16 = 40965
    public static let tagLensMake: UInt16 = 42035
    public static let tagDNGVersion: UInt16 = 50706
    public static let tagDNGBackwardVersion: UInt16 = 50707
    public static let tagUniqueCameraModel: UInt16 = 50708
    public static let tagLinearizationTable: UInt16 = 50712
    public static let tagProfileName: UInt16 = 50936
    public static let tagRawImageDigest: UInt16 = 50972
    public static let tagRowInterleaveFactor: UInt16 = 50975
    public static let tagOpcodeList1: UInt16 = 51008
    public static let tagOpcodeList2: UInt16 = 51009
    public static let tagOpcodeList3: UInt16 = 51022
    public static let tagNewRawImageDigest: UInt16 = 51111
    public static let tagProfileGainTableMap: UInt16 = 52525
    public static let tagProfileGainTableMap2: UInt16 = 52544
    public static let tagJXLDistance: UInt16 = 52553
    public static let tagJXLEffort: UInt16 = 52554
    public static let tagJXLDecodeSpeed: UInt16 = 52555

    public static let compressionUncompressed: UInt16 = 1
    public static let compressionJPEG: UInt16 = 7
    public static let compressionDeflate: UInt16 = 8
    public static let compressionDeflateLegacy: UInt16 = 32946
    public static let compressionJPEGXL: UInt16 = 52546

    public static let photometricWhiteIsZero: UInt16 = 0
    public static let photometricBlackIsZero: UInt16 = 1
    public static let photometricRGB: UInt16 = 2
    public static let photometricTransparencyMask: UInt16 = 4
    public static let photometricCFA: UInt16 = 32803
    public static let photometricLinearRaw: UInt16 = 34892
    public static let photometricDepth: UInt16 = 51177
    public static let photometricMask: UInt16 = 52527

    public static let maxIFDCount: Int = 64
    public static let maxIFDDepth: Int = 8
    public static let maxIFDEntryCount: Int = 4096
    public static let maxChunksPerIFD: Int = 65_536
    public static let maxCopiedPayloadBytes: Int = 1_073_741_824


    private enum ChunkStorageKind {
        case none
        case tiles
        case strips
    }

    private final class IFDNode {
        var path: String
        var tags: [JXLDNGTagRecord]
        var subIFDChains: [[IFDNode]] = []
        var exifIFD: IFDNode?
        var gpsIFD: IFDNode?
        var interopIFD: IFDNode?
        var chunkKind: ChunkStorageKind = .none
        var imageChunks: [Data] = []
        var jpegInterchangeChunk: Data?

        init(path: String, tags: [JXLDNGTagRecord]) {
            self.path = path
            self.tags = tags
        }

        func tag(_ code: UInt16) -> JXLDNGTagRecord? {
            tags.first(where: { $0.code == code })
        }

        func setTag(_ record: JXLDNGTagRecord) {
            if let idx = tags.firstIndex(where: { $0.code == record.code }) {
                tags[idx] = record
            } else {
                tags.append(record)
            }
            tags.sort { $0.code < $1.code }
        }

        func removeTag(_ code: UInt16) {
            tags.removeAll { $0.code == code }
        }
    }

    private struct ParsedDNG {
        let isLittleEndian: Bool
        var topIFDs: [IFDNode]
        let rawIFD: IFDNode
    }


    private static func requireSwitch() throws {
        guard JXLProRAWDNGSwitch.isEnabled else {
            throw JXLError(code: "JXL_UNSUPPORTED", plain: "ProRAW DNG conversion is off.")
        }
    }

    public static func isAppleProRAWDNG(data: Data) -> Bool {
        guard JXLSignature.isDNG(data),
              let parsed = Log.engine.catching("parse dng header", { try parseDNG(data: data) }),
              let rawMeta = Log.engine.catching("extract dng raw parameters", { try extractRawIFDParameters(parsed.rawIFD, isLittleEndian: parsed.isLittleEndian) }) else {
            return false
        }
        return isAppleProRAW(parsed: parsed, rawMeta: rawMeta)
    }

    public static func canConvertAsProRAWDNG(data: Data) -> Bool {
        guard JXLProRAWDNGSwitch.isEnabled else { return false }
        return isAppleProRAWDNG(data: data)
    }

    private static func hasAppleBrandPrefix(_ text: String) -> Bool {
        let lower = text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if lower == "apple" { return true }
        for prefix in ["apple ", "apple\t", "apple,", "apple."] where lower.hasPrefix(prefix) {
            return true
        }
        return false
    }

    private static func decodeASCIITag(_ rec: JXLDNGTagRecord?) -> String? {
        guard let rec, (rec.type == 2 || rec.type == 1 || rec.type == 7), !rec.valueBytes.isEmpty else {
            return nil
        }
        let trimmedBytes = rec.valueBytes.prefix(while: { $0 != 0 })
        guard let str = String(bytes: trimmedBytes, encoding: .utf8) ?? String(bytes: trimmedBytes, encoding: .isoLatin1) else {
            return nil
        }
        let cleaned = str.trimmingCharacters(in: .whitespacesAndNewlines)
        return cleaned.isEmpty ? nil : cleaned
    }

    private static func isAppleProRAW(parsed: ParsedDNG, rawMeta: RawIFDMetadata) -> Bool {
        let supportedCompression: Set<UInt16> = [
            compressionUncompressed,
            compressionJPEG,
            compressionDeflate,
            compressionDeflateLegacy,
            compressionJPEGXL,
        ]
        guard supportedCompression.contains(rawMeta.compression) else { return false }
        guard rawMeta.photometric == photometricLinearRaw, rawMeta.samplesPerPixel == 3 else { return false }
        if rawMeta.sampleFormat == 3 {
            guard rawMeta.bitsPerSample == 16 else { return false }
        } else if rawMeta.sampleFormat == 1 {
            guard [8, 10, 12, 16].contains(rawMeta.bitsPerSample) else { return false }
        } else {
            return false
        }

        let ifd0 = parsed.topIFDs[0]
        let rawIFD = parsed.rawIFD
        let exif = ifd0.exifIFD ?? rawIFD.exifIFD

        let makeVal = decodeASCIITag(ifd0.tag(tagMake)) ?? decodeASCIITag(rawIFD.tag(tagMake))
        if let makeVal, !hasAppleBrandPrefix(makeVal) {
            return false
        }

        let uniqueModelVal = decodeASCIITag(ifd0.tag(tagUniqueCameraModel)) ?? decodeASCIITag(rawIFD.tag(tagUniqueCameraModel))
        if let uniqueModelVal {
            let lowerModel = uniqueModelVal.lowercased()
            let appleModel = hasAppleBrandPrefix(lowerModel) || lowerModel.hasPrefix("iphone") || lowerModel.hasPrefix("ipad")
            if !appleModel {
                return false
            }
        }

        let hasAppleMake = makeVal.map(hasAppleBrandPrefix) == true
        let hasAppleUniqueModel = uniqueModelVal.map { val in
            let lower = val.lowercased()
            return hasAppleBrandPrefix(lower) || lower.hasPrefix("iphone") || lower.hasPrefix("ipad")
        } == true
        let profileVal = decodeASCIITag(ifd0.tag(tagProfileName)) ?? decodeASCIITag(rawIFD.tag(tagProfileName))
        let hasAppleProfile = profileVal?.lowercased().contains("apple proraw") == true
        let makerNoteBytes = exif?.tag(tagMakerNote)?.valueBytes ?? ifd0.tag(tagMakerNote)?.valueBytes ?? rawIFD.tag(tagMakerNote)?.valueBytes
        let appleIOSHeader: [UInt8] = [0x41, 0x70, 0x70, 0x6C, 0x65, 0x20, 0x69, 0x4F, 0x53]
        let hasAppleMakerNote = makerNoteBytes?.starts(with: appleIOSHeader) == true

        return hasAppleMake || hasAppleUniqueModel || hasAppleProfile || hasAppleMakerNote
    }

    public static func verifyLosslessArchiveMetadata(
        originalData: Data,
        archivedData: Data,
        expectedNewRawImageDigest: Data? = nil,
        expectedRawImageDigest: Data? = nil
    ) throws {
        try verifyConvertedMetadata(
            originalData: originalData,
            convertedData: archivedData,
            requireLossless: true,
            expectedNewRawImageDigest: expectedNewRawImageDigest,
            expectedRawImageDigest: expectedRawImageDigest
        )
    }

    static func verifyConvertedMetadata(
        originalData: Data,
        convertedData: Data,
        requireLossless: Bool,
        expectedNewRawImageDigest: Data? = nil,
        expectedRawImageDigest: Data? = nil
    ) throws {
        try requireSwitch()
        let original = try parseDNG(data: originalData)
        let converted = try parseDNG(data: convertedData)
        guard converted.isLittleEndian == original.isLittleEndian else {
            throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG byte order differs from source DNG.")
        }
        let le = converted.isLittleEndian
        let origMeta = try extractRawIFDParameters(original.rawIFD, isLittleEndian: original.isLittleEndian)
        let convMeta = try extractRawIFDParameters(converted.rawIFD, isLittleEndian: le)
        let expectedSpatialUnits = origMeta.tilesAcross * origMeta.tilesDown

        guard convMeta.compression == compressionJPEGXL,
              convMeta.width == origMeta.width,
              convMeta.height == origMeta.height,
              convMeta.samplesPerPixel == origMeta.samplesPerPixel,
              convMeta.bitsPerSample == origMeta.bitsPerSample,
              convMeta.sampleFormat == origMeta.sampleFormat,
              convMeta.photometric == origMeta.photometric,
              convMeta.isTiled == origMeta.isTiled,
              convMeta.tileWidth == origMeta.tileWidth,
              convMeta.tileHeight == origMeta.tileHeight,
              converted.rawIFD.path == original.rawIFD.path,
              converted.rawIFD.imageChunks.count == expectedSpatialUnits else {
            throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG raw geometry or layout differs from source DNG.")
        }

        let origIFD0 = original.topIFDs[0]
        let convIFD0 = converted.topIFDs[0]
        let expectedVer = maxVersion(readFourBytes(origIFD0.tag(tagDNGVersion)) ?? [1, 4, 0, 0], [1, 7, 0, 0])
        let expectedBack = maxVersion(readFourBytes(origIFD0.tag(tagDNGBackwardVersion)) ?? [1, 4, 0, 0], [1, 7, 0, 0])
        guard let verTag = convIFD0.tag(tagDNGVersion),
              verTag.type == 1,
              verTag.count == 4,
              verTag.valueBytes == Data(expectedVer),
              let backTag = convIFD0.tag(tagDNGBackwardVersion),
              backTag.type == 1,
              backTag.count == 4,
              backTag.valueBytes == Data(expectedBack) else {
            throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG version tags do not match DNG 1.7 requirements.")
        }

        let origRaw = original.rawIFD
        let convRaw = converted.rawIFD
        guard convRaw.tag(tagPredictor) == nil else {
            throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG raw IFD retained Predictor tag.")
        }
        if origRaw.tag(tagPlanarConfiguration) != nil || origMeta.planarConfiguration == 2 {
            guard let planarTag = convRaw.tag(tagPlanarConfiguration),
                  let planarVal = Log.engine.catching("decode dng planar tag", { try decodeUInt16Array(planarTag, le: le) })?.first,
                  planarVal == 1 else {
                throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG raw IFD PlanarConfiguration is invalid.")
            }
        } else if convRaw.tag(tagPlanarConfiguration) != nil {
            throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG raw IFD added unexpected PlanarConfiguration tag.")
        }

        guard let distTag = convRaw.tag(tagJXLDistance),
              let dist = decodeFloat(distTag, le: le),
              !dist.isNaN,
              dist >= 0 else {
            throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG raw IFD is missing a valid JXLDistance tag.")
        }
        if requireLossless {
            guard dist == 0.0 else {
                throw JXLError(code: "JXL_VERIFICATION", message: "Lossless DNG archive has non-zero JXLDistance (\(dist)).")
            }
        }
        guard let effortTag = convRaw.tag(tagJXLEffort),
              let effortVal = Log.engine.catching("decode dng effort tag", { try decodeUInt32Array(effortTag, le: le) })?.first,
              (1...9).contains(effortVal) else {
            throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG raw IFD is missing a valid JXLEffort tag.")
        }
        if let origDecSpeed = origRaw.tag(tagJXLDecodeSpeed) {
            guard convRaw.tag(tagJXLDecodeSpeed) == origDecSpeed else {
                throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG raw IFD altered JXLDecodeSpeed tag.")
            }
        } else if let convDecSpeed = convRaw.tag(tagJXLDecodeSpeed) {
            guard Log.engine.catching("decode dng decode speed tag", { try decodeUInt32Array(convDecSpeed, le: le) })?.first != nil else {
                throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG raw IFD carries invalid JXLDecodeSpeed tag.")
            }
        }

        if convRaw.chunkKind == .tiles {
            guard convRaw.tag(tagTileOffsets)?.count == UInt32(expectedSpatialUnits),
                  convRaw.tag(tagTileByteCounts)?.count == UInt32(expectedSpatialUnits),
                  convRaw.tag(tagStripOffsets) == nil,
                  convRaw.tag(tagStripByteCounts) == nil else {
                throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG raw tile offset/count tags do not match tile grid.")
            }
        } else {
            guard convRaw.tag(tagStripOffsets)?.count == UInt32(expectedSpatialUnits),
                  convRaw.tag(tagStripByteCounts)?.count == UInt32(expectedSpatialUnits),
                  convRaw.tag(tagTileOffsets) == nil,
                  convRaw.tag(tagTileByteCounts) == nil else {
                throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG raw strip offset/count tags do not match strip count.")
            }
        }

        let pointerCodes: Set<UInt16> = [
            tagSubIFDs,
            tagExifOffset,
            tagGPSInfo,
            tagInteroperabilityOffset,
            tagStripOffsets,
            tagTileOffsets,
            tagJPEGInterchangeFormat,
        ]
        let nonRawLengthCodes: Set<UInt16> = [
            tagStripByteCounts,
            tagTileByteCounts,
            tagJPEGInterchangeFormatLength,
        ]
        let rawSpecialCodes: Set<UInt16> = [
            tagCompression,
            tagPredictor,
            tagPlanarConfiguration,
            tagJXLDistance,
            tagJXLEffort,
            tagJXLDecodeSpeed,
            tagTileOffsets,
            tagTileByteCounts,
            tagStripOffsets,
            tagStripByteCounts,
        ]

        func verifyDigestTag(_ code: UInt16, origNode: IFDNode, convNode: IFDNode, expected: Data?) throws {
            let oTag = origNode.tag(code)
            let cTag = convNode.tag(code)
            guard (oTag != nil) == (cTag != nil) else {
                throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG raw digest tag \(code) presence changed in \(convNode.path).")
            }
            if let oTag, let cTag {
                guard cTag.type == 1, cTag.count == 16, cTag.valueBytes.count == 16 else {
                    throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG raw digest tag \(code) is malformed in \(convNode.path).")
                }
                if let target = expected ?? (requireLossless ? oTag.valueBytes : nil) {
                    guard cTag.valueBytes == target else {
                        throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG raw digest tag \(code) differs from source in \(convNode.path).")
                    }
                }
            }
        }

        func compareNode(_ oNode: IFDNode, _ cNode: IFDNode) throws {
            guard cNode.path == oNode.path else {
                throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG IFD path '\(cNode.path)' != '\(oNode.path)'.")
            }
            if cNode.tags.count > 1 {
                for idx in 1..<cNode.tags.count {
                    guard cNode.tags[idx - 1].code < cNode.tags[idx].code else {
                        throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG tags in \(cNode.path) are not sorted strictly ascending.")
                    }
                }
            }
            guard cNode.chunkKind == oNode.chunkKind,
                  cNode.jpegInterchangeChunk == oNode.jpegInterchangeChunk else {
                throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG chunk storage differs in \(cNode.path).")
            }
            let isRawNode = (oNode === origRaw)
            if !isRawNode {
                guard cNode.imageChunks == oNode.imageChunks else {
                    throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG preview or auxiliary mask chunk bytes changed in \(cNode.path).")
                }
            }

            let isRootIFD0 = (oNode === origIFD0)
            if isRootIFD0 || isRawNode {
                try verifyDigestTag(tagNewRawImageDigest, origNode: oNode, convNode: cNode, expected: expectedNewRawImageDigest)
                try verifyDigestTag(tagRawImageDigest, origNode: oNode, convNode: cNode, expected: expectedRawImageDigest)
            }

            var allCodes = Set<UInt16>()
            for t in oNode.tags { allCodes.insert(t.code) }
            for t in cNode.tags { allCodes.insert(t.code) }

            for code in allCodes {
                if isRootIFD0 && (code == tagDNGVersion || code == tagDNGBackwardVersion) {
                    continue
                }
                if isRawNode && rawSpecialCodes.contains(code) {
                    continue
                }
                if (isRootIFD0 || isRawNode) && (code == tagNewRawImageDigest || code == tagRawImageDigest) {
                    continue
                }
                let oTag = oNode.tag(code)
                let cTag = cNode.tag(code)
                if pointerCodes.contains(code) {
                    guard let oPtr = oTag, let cPtr = cTag, oPtr.count == cPtr.count else {
                        throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG pointer tag \(code) changed in \(cNode.path).")
                    }
                    continue
                }
                if !isRawNode && nonRawLengthCodes.contains(code) {
                    guard let oLenTag = oTag,
                          let cLenTag = cTag,
                          let oLens = Log.engine.catching("decode original tile byte counts", { try decodeUInt32Array(oLenTag, le: le) }),
                          let cLens = Log.engine.catching("decode converted tile byte counts", { try decodeUInt32Array(cLenTag, le: le) }),
                          oLens == cLens else {
                        throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG auxiliary byte-count tag \(code) changed in \(cNode.path).")
                    }
                    continue
                }
                guard let oRec = oTag, let cRec = cTag, cRec == oRec else {
                    throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG metadata tag \(code) differs from source in \(cNode.path).")
                }
            }

            guard cNode.subIFDChains.count == oNode.subIFDChains.count else {
                throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG SubIFD count changed in \(cNode.path).")
            }
            for (oChain, cChain) in zip(oNode.subIFDChains, cNode.subIFDChains) {
                guard cChain.count == oChain.count else {
                    throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG SubIFD chain length changed in \(cNode.path).")
                }
                for (oSub, cSub) in zip(oChain, cChain) {
                    try compareNode(oSub, cSub)
                }
            }
            guard (cNode.exifIFD != nil) == (oNode.exifIFD != nil) else {
                throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG Exif IFD presence changed in \(cNode.path).")
            }
            if let oExif = oNode.exifIFD, let cExif = cNode.exifIFD {
                try compareNode(oExif, cExif)
            }
            guard (cNode.interopIFD != nil) == (oNode.interopIFD != nil) else {
                throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG Interoperability IFD presence changed in \(cNode.path).")
            }
            if let oInterop = oNode.interopIFD, let cInterop = cNode.interopIFD {
                try compareNode(oInterop, cInterop)
            }
            guard (cNode.gpsIFD != nil) == (oNode.gpsIFD != nil) else {
                throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG GPS IFD presence changed in \(cNode.path).")
            }
            if let oGPS = oNode.gpsIFD, let cGPS = cNode.gpsIFD {
                try compareNode(oGPS, cGPS)
            }
        }

        guard converted.topIFDs.count == original.topIFDs.count else {
            throw JXLError(code: "JXL_VERIFICATION", message: "Archived DNG top-level IFD count differs from source DNG.")
        }
        for (oTop, cTop) in zip(original.topIFDs, converted.topIFDs) {
            try compareNode(oTop, cTop)
        }
    }

    public static func isJXLEncodedDNG(_ data: Data) -> Bool {
        guard JXLProRAWDNGSwitch.isEnabled, JXLSignature.isDNG(data), let info = Log.engine.catching("inspect dng candidate", { try inspect(data: data) }) else { return false }
        return info.compression == compressionJPEGXL
    }

    public static func inspect(data: Data) throws -> JXLDNGInspection {
        try requireSwitch()
        let parsed = try parseDNG(data: data)
        return try buildInspection(from: parsed)
    }


    public typealias RawTileEncoder = @Sendable (
        _ packedSamples: Data,
        _ width: Int,
        _ height: Int,
        _ channels: Int,
        _ bitDepth: Int,
        _ sampleFormat: String,
        _ options: JXLEncodeOptions,
        _ onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> (codestream: Data, kept: JXLKeptKind, distance: Float, usedWebGPU: Bool)

    public typealias RawTileDecoder = @Sendable (
        _ jxlBytes: Data,
        _ expectedWidth: Int,
        _ expectedHeight: Int,
        _ expectedChannels: Int,
        _ bitDepth: Int,
        _ sampleFormat: String
    ) async throws -> Data

    static func convert(
        dngData: Data,
        options: JXLEncodeOptions,
        encodeTile: RawTileEncoder,
        decodeTile: RawTileDecoder,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> (dngBytes: Data, inspection: JXLDNGInspection, kept: JXLKeptKind, usedWebGPU: Bool) {
        try requireSwitch()
        let parsed = try parseDNG(data: dngData)
        let le = parsed.isLittleEndian
        let rawIFD = parsed.rawIFD
        let rawMeta = try extractRawIFDParameters(rawIFD, isLittleEndian: le)

        if let maxPx = options.maxPixels, rawMeta.width * rawMeta.height > maxPx {
            throw JXLError(code: "JXL_DIMENSIONS", message: "ProRAW DNG (\(rawMeta.width)x\(rawMeta.height)) exceeds maxPixels (\(maxPx)).")
        }

        let unpackedUnits = try await unpackRawUnits(
            rawIFD: rawIFD,
            meta: rawMeta,
            isLittleEndian: le,
            decodeJXLTile: decodeTile
        )

        let unitCount = unpackedUnits.count
        guard unitCount > 0 else {
            throw JXLError(code: "JXL_INPUT", message: "ProRAW DNG raw IFD contains no tiles or strips.")
        }

        let sampleFormatStr = rawMeta.sampleFormat == 3 ? "float16" : "uint"
        var jxlChunks: [Data] = []
        jxlChunks.reserveCapacity(unitCount)
        var resolvedDistance: Float = 0.0
        var anyWebGPU = false

        for (idx, unit) in unpackedUnits.enumerated() {
            try Task.checkCancellation()
            let baseFrac = Double(idx) / Double(unitCount)
            let spanFrac = 1.0 / Double(unitCount)
            let encoded = try await encodeTile(
                unit.samples,
                unit.width,
                unit.height,
                rawMeta.samplesPerPixel,
                rawMeta.bitsPerSample,
                sampleFormatStr,
                options
            ) { sub in
                onProgress?(min(0.95, baseFrac + sub * spanFrac * 0.9))
            }
            jxlChunks.append(encoded.codestream)
            if encoded.distance > resolvedDistance {
                resolvedDistance = encoded.distance
            }
            if encoded.usedWebGPU { anyWebGPU = true }
            onProgress?(min(0.95, Double(idx + 1) / Double(unitCount) * 0.9))
        }
        let overallKept: JXLKeptKind = resolvedDistance == 0.0 ? .pixels : .lossy

        let ifd0 = parsed.topIFDs[0]
        let curVer = readFourBytes(ifd0.tag(tagDNGVersion)) ?? [1, 4, 0, 0]
        let newVer = maxVersion(curVer, [1, 7, 0, 0])
        ifd0.setTag(JXLDNGTagRecord(code: tagDNGVersion, type: 1, count: 4, valueBytes: Data(newVer)))

        let curBack = readFourBytes(ifd0.tag(tagDNGBackwardVersion)) ?? [1, 4, 0, 0]
        let newBack = maxVersion(curBack, [1, 7, 0, 0])
        ifd0.setTag(JXLDNGTagRecord(code: tagDNGBackwardVersion, type: 1, count: 4, valueBytes: Data(newBack)))

        rawIFD.setTag(makeShortTag(code: tagCompression, values: [compressionJPEGXL], le: le))
        if rawIFD.tag(tagPlanarConfiguration) != nil || rawMeta.planarConfiguration == 2 {
            rawIFD.setTag(makeShortTag(code: tagPlanarConfiguration, values: [1], le: le))
        }
        rawIFD.removeTag(tagPredictor)
        rawIFD.setTag(makeFloatTag(code: tagJXLDistance, value: resolvedDistance, le: le))
        let dngEffort = UInt32(min(9, max(1, options.effort)))
        rawIFD.setTag(makeLongTag(code: tagJXLEffort, values: [dngEffort], le: le))

        rawIFD.imageChunks = jxlChunks
        let byteCounts = jxlChunks.map { UInt32($0.count) }
        if rawMeta.isTiled {
            rawIFD.chunkKind = .tiles
            rawIFD.setTag(makeLongTag(code: tagTileByteCounts, values: byteCounts, le: le))
        } else {
            rawIFD.chunkKind = .strips
            rawIFD.setTag(makeLongTag(code: tagStripByteCounts, values: byteCounts, le: le))
        }

        let hasNewDigest = ifd0.tag(tagNewRawImageDigest) != nil || rawIFD.tag(tagNewRawImageDigest) != nil
        let hasOldDigest = ifd0.tag(tagRawImageDigest) != nil || rawIFD.tag(tagRawImageDigest) != nil
        if hasNewDigest || hasOldDigest {
            let finalUnits: [(width: Int, height: Int, samples: Data)]
            if resolvedDistance == 0.0 {
                finalUnits = unpackedUnits
            } else {
                var decodedLossyUnits: [(width: Int, height: Int, samples: Data)] = []
                decodedLossyUnits.reserveCapacity(unitCount)
                for (idx, chunk) in jxlChunks.enumerated() {
                    let u = unpackedUnits[idx]
                    let s = try await decodeTile(
                        chunk,
                        u.width,
                        u.height,
                        rawMeta.samplesPerPixel,
                        rawMeta.bitsPerSample,
                        sampleFormatStr
                    )
                    let expectedUnitBytes = u.width * u.height * rawMeta.samplesPerPixel * (rawMeta.bitsPerSample <= 8 ? 1 : 2)
                    guard s.count == expectedUnitBytes else {
                        throw JXLError(code: "JXL_INPUT", message: "DNG raw data is \(s.count) bytes where its tags promise \(expectedUnitBytes).")
                    }
                    decodedLossyUnits.append((u.width, u.height, s))
                }
                finalUnits = decodedLossyUnits
            }
            let activePixels = assembleActiveImageSamples(units: finalUnits, meta: rawMeta)
            if hasNewDigest {
                let digest = computeNewRawImageDigest(
                    sampleBytes: activePixels,
                    width: rawMeta.width,
                    height: rawMeta.height,
                    planes: rawMeta.samplesPerPixel,
                    bitsPerSample: rawMeta.bitsPerSample,
                    sampleFormat: rawMeta.sampleFormat
                )
                let rec = JXLDNGTagRecord(code: tagNewRawImageDigest, type: 1, count: 16, valueBytes: digest)
                if ifd0.tag(tagNewRawImageDigest) != nil { ifd0.setTag(rec) }
                if rawIFD.tag(tagNewRawImageDigest) != nil { rawIFD.setTag(rec) }
            }
            if hasOldDigest {
                let digest = computeRawImageDigest(
                    sampleBytes: activePixels,
                    width: rawMeta.width,
                    height: rawMeta.height,
                    planes: rawMeta.samplesPerPixel,
                    bitsPerSample: rawMeta.bitsPerSample,
                    sampleFormat: rawMeta.sampleFormat
                )
                let rec = JXLDNGTagRecord(code: tagRawImageDigest, type: 1, count: 16, valueBytes: digest)
                if ifd0.tag(tagRawImageDigest) != nil { ifd0.setTag(rec) }
                if rawIFD.tag(tagRawImageDigest) != nil { rawIFD.setTag(rec) }
            }
        }

        let serialized = try serializeDNG(parsed)
        if let maxB = options.maxBytes, serialized.count > maxB {
            throw JXLError(code: "JXL_TARGET", message: "DNG 1.7 output (\(serialized.count) bytes) exceeds maxBytes (\(maxB)).")
        }
        let postInspection = try inspect(data: serialized)
        onProgress?(1.0)
        return (serialized, postInspection, overallKept, anyWebGPU)
    }

    static func decodeRawImage(
        dngData: Data,
        decodeJXLTile: RawTileDecoder
    ) async throws -> JXLDNGDecodedRawImage {
        try requireSwitch()
        let parsed = try parseDNG(data: dngData)
        let le = parsed.isLittleEndian
        let rawMeta = try extractRawIFDParameters(parsed.rawIFD, isLittleEndian: le)
        let units = try await unpackRawUnits(
            rawIFD: parsed.rawIFD,
            meta: rawMeta,
            isLittleEndian: le,
            decodeJXLTile: decodeJXLTile
        )
        let activeSamples = assembleActiveImageSamples(units: units, meta: rawMeta)
        let newDigest = computeNewRawImageDigest(
            sampleBytes: activeSamples,
            width: rawMeta.width,
            height: rawMeta.height,
            planes: rawMeta.samplesPerPixel,
            bitsPerSample: rawMeta.bitsPerSample,
            sampleFormat: rawMeta.sampleFormat
        )
        let oldDigest = computeRawImageDigest(
            sampleBytes: activeSamples,
            width: rawMeta.width,
            height: rawMeta.height,
            planes: rawMeta.samplesPerPixel,
            bitsPerSample: rawMeta.bitsPerSample,
            sampleFormat: rawMeta.sampleFormat
        )
        let info = try buildInspection(from: parsed)
        return JXLDNGDecodedRawImage(
            sampleBytes: activeSamples,
            width: rawMeta.width,
            height: rawMeta.height,
            samplesPerPixel: rawMeta.samplesPerPixel,
            bitsPerSample: rawMeta.bitsPerSample,
            sampleFormat: rawMeta.sampleFormat,
            computedNewRawImageDigest: newDigest,
            computedRawImageDigest: oldDigest,
            inspection: info
        )
    }


    public static func computeNewRawImageDigest(
        sampleBytes: Data,
        width: Int,
        height: Int,
        planes: Int,
        bitsPerSample: Int,
        sampleFormat: UInt16
    ) -> Data {
        let cellW = min(256, width)
        let cellH = min(256, height)
        var outer = Insecure.MD5()

        sampleBytes.withUnsafeBytes { rawBuf in
            guard let base = rawBuf.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
            var rowStart = 0
            while rowStart < height {
                let rowEnd = min(rowStart + cellH, height)
                let curH = rowEnd - rowStart
                var colStart = 0
                while colStart < width {
                    let colEnd = min(colStart + cellW, width)
                    let curW = colEnd - colStart
                    var cellMD5 = Insecure.MD5()

                    if sampleFormat == 3 {
                        var planeBuf = [UInt8](repeating: 0, count: curW * curH * 4)
                        for p in 0..<planes {
                            var dst = 0
                            for y in rowStart..<rowEnd {
                                for x in colStart..<colEnd {
                                    let idx = (y * width + x) * planes + p
                                    let halfBits = UInt16(base[idx * 2]) | (UInt16(base[idx * 2 + 1]) << 8)
                                    let f32Bits = float16BitsToFloat32Bits(halfBits)
                                    planeBuf[dst] = UInt8(f32Bits & 0xFF)
                                    planeBuf[dst + 1] = UInt8((f32Bits >> 8) & 0xFF)
                                    planeBuf[dst + 2] = UInt8((f32Bits >> 16) & 0xFF)
                                    planeBuf[dst + 3] = UInt8((f32Bits >> 24) & 0xFF)
                                    dst += 4
                                }
                            }
                            cellMD5.update(data: planeBuf)
                        }
                    } else if bitsPerSample <= 8 {
                        var planeBuf = [UInt8](repeating: 0, count: curW * curH)
                        for p in 0..<planes {
                            var dst = 0
                            for y in rowStart..<rowEnd {
                                for x in colStart..<colEnd {
                                    planeBuf[dst] = base[(y * width + x) * planes + p]
                                    dst += 1
                                }
                            }
                            cellMD5.update(data: planeBuf)
                        }
                    } else {
                        var planeBuf = [UInt8](repeating: 0, count: curW * curH * 2)
                        for p in 0..<planes {
                            var dst = 0
                            for y in rowStart..<rowEnd {
                                for x in colStart..<colEnd {
                                    let srcOff = ((y * width + x) * planes + p) * 2
                                    planeBuf[dst] = base[srcOff]
                                    planeBuf[dst + 1] = base[srcOff + 1]
                                    dst += 2
                                }
                            }
                            cellMD5.update(data: planeBuf)
                        }
                    }

                    let cellDigest = Data(cellMD5.finalize())
                    outer.update(data: cellDigest)
                    colStart = colEnd
                }
                rowStart = rowEnd
            }
        }

        return Data(outer.finalize())
    }

    public static func computeRawImageDigest(
        sampleBytes: Data,
        width: Int,
        height: Int,
        planes: Int,
        bitsPerSample: Int,
        sampleFormat: UInt16
    ) -> Data {
        var md5 = Insecure.MD5()
        let totalSamples = width * height * planes
        sampleBytes.withUnsafeBytes { rawBuf in
            guard let base = rawBuf.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
            if sampleFormat == 3 {
                var buf = [UInt8](repeating: 0, count: totalSamples * 4)
                for i in 0..<totalSamples {
                    let h = UInt16(base[i * 2]) | (UInt16(base[i * 2 + 1]) << 8)
                    let f = float16BitsToFloat32Bits(h)
                    buf[i * 4] = UInt8(f & 0xFF)
                    buf[i * 4 + 1] = UInt8((f >> 8) & 0xFF)
                    buf[i * 4 + 2] = UInt8((f >> 16) & 0xFF)
                    buf[i * 4 + 3] = UInt8((f >> 24) & 0xFF)
                }
                md5.update(data: buf)
            } else if bitsPerSample <= 8 {
                var buf = [UInt8](repeating: 0, count: totalSamples * 2)
                for i in 0..<totalSamples {
                    buf[i * 2] = base[i]
                    buf[i * 2 + 1] = 0
                }
                md5.update(data: buf)
            } else {
                md5.update(bufferPointer: UnsafeRawBufferPointer(start: base, count: totalSamples * 2))
            }
        }
        return Data(md5.finalize())
    }


    public static func decompressDeflate(_ compressed: Data) throws -> Data {
        let bytes = [UInt8](compressed)
        guard !bytes.isEmpty else {
            throw JXLError(code: "JXL_DECODE", message: "Empty Deflate stream in DNG.")
        }
        if bytes.count >= 6 {
            let cmf = Int(bytes[0])
            let flg = Int(bytes[1])
            if (cmf & 0x0F) == 8 && ((cmf >> 4) <= 7) && (((cmf << 8) | flg) % 31 == 0) {
                let hdrLen = (flg & 0x20) != 0 ? 6 : 2
                if bytes.count >= hdrLen + 4 {
                    let rawSlice = Data(bytes[hdrLen..<(bytes.count - 4)])
                    if let inflated = Log.engine.catching("decompress dng deflate tile", { try (rawSlice as NSData).decompressed(using: .zlib) as Data }) {
                        let expectedAdler = (UInt32(bytes[bytes.count - 4]) << 24)
                            | (UInt32(bytes[bytes.count - 3]) << 16)
                            | (UInt32(bytes[bytes.count - 2]) << 8)
                            | UInt32(bytes[bytes.count - 1])
                        let actualAdler = adler32(inflated)
                        guard actualAdler == expectedAdler else {
                            throw JXLError(code: "JXL_DECODE", message: "Deflate stream Adler-32 checksum mismatch in DNG.")
                        }
                        return inflated
                    }
                }
            }
        }
        do {
            return try (compressed as NSData).decompressed(using: .zlib) as Data
        } catch {
            throw JXLError(code: "JXL_DECODE", message: "Could not inflate Deflate-compressed DNG chunk: \(error.localizedDescription)")
        }
    }

    public static func compressRFC1950Zlib(_ raw: Data) throws -> Data {
        let rawDeflate: Data
        do {
            rawDeflate = try (raw as NSData).compressed(using: .zlib) as Data
        } catch {
            throw JXLError(code: "JXL_INTERNAL", message: "Zlib compression failed: \(error.localizedDescription)")
        }
        let checksum = adler32(raw)
        var out = Data(capacity: 2 + rawDeflate.count + 4)
        out.append(0x78)
        out.append(0x9C)
        out.append(rawDeflate)
        out.append(UInt8((checksum >> 24) & 0xFF))
        out.append(UInt8((checksum >> 16) & 0xFF))
        out.append(UInt8((checksum >> 8) & 0xFF))
        out.append(UInt8(checksum & 0xFF))
        return out
    }

    private static func adler32(_ data: Data) -> UInt32 {
        var s1: UInt32 = 1
        var s2: UInt32 = 0
        data.withUnsafeBytes { buf in
            guard let base = buf.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
            let n = buf.count
            var i = 0
            while i < n {
                let chunkEnd = min(n, i + 5552)
                while i < chunkEnd {
                    s1 &+= UInt32(base[i])
                    s2 &+= s1
                    i += 1
                }
                s1 %= 65_521
                s2 %= 65_521
            }
        }
        return (s2 << 16) | s1
    }


    private static func tiffTypeUnitSize(_ type: UInt16) throws -> Int {
        switch type {
        case 1, 2, 6, 7: return 1
        case 3, 8: return 2
        case 4, 9, 11, 13: return 4
        case 5, 10, 12: return 8
        default:
            throw JXLError(code: "JXL_INPUT", message: "Unsupported TIFF tag field type \(type).")
        }
    }

    private static func parseDNG(data: Data) throws -> ParsedDNG {
        let bytes = [UInt8](data)
        guard bytes.count >= 16 else {
            throw JXLError(code: "JXL_INPUT", message: "Input is too short to be a valid DNG.")
        }
        let isLE: Bool
        if bytes[0] == 0x49 && bytes[1] == 0x49 && bytes[2] == 0x2A && bytes[3] == 0x00 {
            isLE = true
        } else if bytes[0] == 0x4D && bytes[1] == 0x4D && bytes[2] == 0x00 && bytes[3] == 0x2A {
            isLE = false
        } else {
            throw JXLError(code: "JXL_INPUT", message: "Input does not start with a classic TIFF/DNG byte-order header.")
        }

        func r16(_ off: Int) throws -> UInt16 {
            guard off >= 0, off + 2 <= bytes.count else {
                throw JXLError(code: "JXL_INPUT", message: "Out-of-bounds 16-bit read in DNG at \(off).")
            }
            return readU16(bytes, off, isLE)
        }

        func r32(_ off: Int) throws -> UInt32 {
            guard off >= 0, off + 4 <= bytes.count else {
                throw JXLError(code: "JXL_INPUT", message: "Out-of-bounds 32-bit read in DNG at \(off).")
            }
            return readU32(bytes, off, isLE)
        }

        var visited = Set<Int>()
        var copiedPayloadBytes = 0
        let (scaledLen, scaledOverflow) = bytes.count.multipliedReportingOverflow(by: 4)
        let payloadCeiling = min(maxCopiedPayloadBytes, max(scaledOverflow ? maxCopiedPayloadBytes : scaledLen, 16 * 1_048_576))

        func accountPayloadBytes(_ count: Int) throws {
            let (nextTotal, overflow) = copiedPayloadBytes.addingReportingOverflow(count)
            guard !overflow, nextTotal <= payloadCeiling else {
                throw JXLError(code: "JXL_INPUT", message: "DNG out-of-line tag and chunk payloads exceed safe amplification bound.")
            }
            copiedPayloadBytes = nextTotal
        }

        func parseIFDChain(startOffset: Int, basePath: String, allowNested: Bool, depth: Int) throws -> [IFDNode] {
            guard depth <= maxIFDDepth else {
                throw JXLError(code: "JXL_INPUT", message: "DNG IFD nesting depth exceeds \(maxIFDDepth).")
            }
            var chain: [IFDNode] = []
            var nextOff = startOffset
            var index = 0
            while nextOff != 0 {
                guard nextOff >= 8, nextOff <= bytes.count - 6 else {
                    throw JXLError(code: "JXL_INPUT", message: "Invalid IFD offset (\(nextOff)).")
                }
                guard !visited.contains(nextOff) else {
                    throw JXLError(code: "JXL_INPUT", message: "Circular IFD pointer detected at offset \(nextOff).")
                }
                guard visited.count < maxIFDCount else {
                    throw JXLError(code: "JXL_INPUT", message: "DNG exceeds maximum IFD count (\(maxIFDCount)).")
                }
                visited.insert(nextOff)
                let entryCount = Int(try r16(nextOff))
                guard entryCount >= 1, entryCount <= maxIFDEntryCount else {
                    throw JXLError(code: "JXL_INPUT", message: "Invalid IFD entry count (\(entryCount)) at offset \(nextOff).")
                }
                let tableStart = nextOff + 2
                let tableEnd = tableStart + entryCount * 12
                guard tableEnd <= bytes.count - 4 else {
                    throw JXLError(code: "JXL_INPUT", message: "Truncated IFD directory at offset \(nextOff).")
                }

                var records: [JXLDNGTagRecord] = []
                records.reserveCapacity(entryCount)

                for i in 0..<entryCount {
                    let eOff = tableStart + i * 12
                    let code = try r16(eOff)
                    let type = try r16(eOff + 2)
                    let count = try r32(eOff + 4)
                    let unit = try tiffTypeUnitSize(type)
                    let byteLen64 = UInt64(count) * UInt64(unit)
                    guard byteLen64 <= UInt64(bytes.count) else {
                        throw JXLError(code: "JXL_INPUT", message: "Tag \(code) value length (\(byteLen64)) exceeds DNG size.")
                    }
                    let byteLen = Int(byteLen64)
                    let valBytes: Data
                    if byteLen <= 4 {
                        valBytes = Data(bytes[(eOff + 8)..<(eOff + 8 + byteLen)])
                    } else {
                        let valOff = Int(try r32(eOff + 8))
                        guard valOff >= 8, byteLen <= bytes.count - valOff else {
                            throw JXLError(code: "JXL_INPUT", message: "Tag \(code) data extent (\(valOff)..+\(byteLen)) out of bounds.")
                        }
                        try accountPayloadBytes(byteLen)
                        valBytes = Data(bytes[valOff..<(valOff + byteLen)])
                    }
                    records.append(JXLDNGTagRecord(code: code, type: type, count: count, valueBytes: valBytes))
                }

                let path = index == 0 ? basePath : "\(basePath)[\(index)]"
                let node = IFDNode(path: path, tags: records)

                let tileOffTag = node.tag(tagTileOffsets)
                let tileCntTag = node.tag(tagTileByteCounts)
                let stripOffTag = node.tag(tagStripOffsets)
                let stripCntTag = node.tag(tagStripByteCounts)
                let hasAnyTileTag = tileOffTag != nil || tileCntTag != nil
                let hasAnyStripTag = stripOffTag != nil || stripCntTag != nil
                if hasAnyTileTag && hasAnyStripTag {
                    throw JXLError(code: "JXL_INPUT", message: "IFD \(path) mixes tile and strip storage tags.")
                }
                if hasAnyTileTag {
                    guard let tileOffTag, let tileCntTag else {
                        throw JXLError(code: "JXL_INPUT", message: "IFD \(path) is missing paired TileOffsets or TileByteCounts.")
                    }
                    let offs = try decodeUInt32Array(tileOffTag, le: isLE, maxCount: maxChunksPerIFD)
                    let cnts = try decodeUInt32Array(tileCntTag, le: isLE, maxCount: maxChunksPerIFD)
                    guard !offs.isEmpty, offs.count == cnts.count else {
                        throw JXLError(code: "JXL_INPUT", message: "Invalid TileOffsets/TileByteCounts count (\(offs.count) vs \(cnts.count)).")
                    }
                    node.chunkKind = .tiles
                    node.imageChunks.reserveCapacity(offs.count)
                    for k in 0..<offs.count {
                        let o = Int(offs[k])
                        let c = Int(cnts[k])
                        guard o >= 8, c > 0, c <= bytes.count - o else {
                            throw JXLError(code: "JXL_INPUT", message: "Tile \(k) extent (\(o)..+\(c)) out of bounds or empty.")
                        }
                        try accountPayloadBytes(c)
                        node.imageChunks.append(Data(bytes[o..<(o + c)]))
                    }
                } else if hasAnyStripTag {
                    guard let stripOffTag, let stripCntTag else {
                        throw JXLError(code: "JXL_INPUT", message: "IFD \(path) is missing paired StripOffsets or StripByteCounts.")
                    }
                    let offs = try decodeUInt32Array(stripOffTag, le: isLE, maxCount: maxChunksPerIFD)
                    let cnts = try decodeUInt32Array(stripCntTag, le: isLE, maxCount: maxChunksPerIFD)
                    guard !offs.isEmpty, offs.count == cnts.count else {
                        throw JXLError(code: "JXL_INPUT", message: "Invalid StripOffsets/StripByteCounts count (\(offs.count) vs \(cnts.count)).")
                    }
                    node.chunkKind = .strips
                    node.imageChunks.reserveCapacity(offs.count)
                    for k in 0..<offs.count {
                        let o = Int(offs[k])
                        let c = Int(cnts[k])
                        guard o >= 8, c > 0, c <= bytes.count - o else {
                            throw JXLError(code: "JXL_INPUT", message: "Strip \(k) extent (\(o)..+\(c)) out of bounds or empty.")
                        }
                        try accountPayloadBytes(c)
                        node.imageChunks.append(Data(bytes[o..<(o + c)]))
                    }
                }

                let jpegOffTag = node.tag(tagJPEGInterchangeFormat)
                let jpegLenTag = node.tag(tagJPEGInterchangeFormatLength)
                if jpegOffTag != nil || jpegLenTag != nil {
                    guard let jpegOffTag, let jpegLenTag else {
                        throw JXLError(code: "JXL_INPUT", message: "IFD \(path) is missing paired JPEGInterchangeFormat tags.")
                    }
                    let offs = try decodeUInt32Array(jpegOffTag, le: isLE)
                    let lens = try decodeUInt32Array(jpegLenTag, le: isLE)
                    guard let oU = offs.first, let lU = lens.first else {
                        throw JXLError(code: "JXL_INPUT", message: "Empty JPEGInterchangeFormat tag in \(path).")
                    }
                    if oU > 0 || lU > 0 {
                        let o = Int(oU)
                        let l = Int(lU)
                        guard o >= 8, l > 0, l <= bytes.count - o else {
                            throw JXLError(code: "JXL_INPUT", message: "JPEGInterchangeFormat extent out of bounds.")
                        }
                        try accountPayloadBytes(l)
                        node.jpegInterchangeChunk = Data(bytes[o..<(o + l)])
                    }
                }

                if allowNested {
                    if let subTag = node.tag(tagSubIFDs) {
                        let subOffs = try decodeUInt32Array(subTag, le: isLE, maxCount: maxIFDCount)
                        guard subOffs.count <= maxIFDCount else {
                            throw JXLError(code: "JXL_INPUT", message: "SubIFDs pointer count (\(subOffs.count)) exceeds \(maxIFDCount).")
                        }
                        for (sIdx, subOff) in subOffs.enumerated() where subOff > 0 {
                            let subChain = try parseIFDChain(
                                startOffset: Int(subOff),
                                basePath: "\(path).SubIFD[\(sIdx)]",
                                allowNested: true,
                                depth: depth + 1
                            )
                            node.subIFDChains.append(subChain)
                        }
                    }
                    if let exifTag = node.tag(tagExifOffset),
                       let exifOff = try decodeUInt32Array(exifTag, le: isLE).first,
                       exifOff > 0 {
                        let exifChain = try parseIFDChain(
                            startOffset: Int(exifOff),
                            basePath: "\(path).Exif",
                            allowNested: false,
                            depth: depth + 1
                        )
                        if let exifNode = exifChain.first {
                            if let interopTag = exifNode.tag(tagInteroperabilityOffset),
                               let interopOff = try decodeUInt32Array(interopTag, le: isLE).first,
                               interopOff > 0 {
                                let interopChain = try parseIFDChain(
                                    startOffset: Int(interopOff),
                                    basePath: "\(path).Exif.Interop",
                                    allowNested: false,
                                    depth: depth + 2
                                )
                                exifNode.interopIFD = interopChain.first
                            }
                            node.exifIFD = exifNode
                        }
                    }
                    if let gpsTag = node.tag(tagGPSInfo),
                       let gpsOff = try decodeUInt32Array(gpsTag, le: isLE).first,
                       gpsOff > 0 {
                        if try r16(Int(gpsOff)) == 0 {
                            node.removeTag(tagGPSInfo)
                        } else {
                            node.gpsIFD = try parseIFDChain(
                                startOffset: Int(gpsOff),
                                basePath: "\(path).GPS",
                                allowNested: false,
                                depth: depth + 1
                            ).first
                        }
                    }
                }

                chain.append(node)
                nextOff = Int(try r32(tableEnd))
                index += 1
            }
            return chain
        }

        let ifd0Offset = Int(try r32(4))
        guard ifd0Offset >= 8, ifd0Offset <= bytes.count - 6 else {
            throw JXLError(code: "JXL_INPUT", message: "Invalid IFD0 offset (\(ifd0Offset)).")
        }
        let topChain = try parseIFDChain(startOffset: ifd0Offset, basePath: "IFD0", allowNested: true, depth: 0)
        guard let ifd0 = topChain.first, ifd0.tag(tagDNGVersion) != nil else {
            throw JXLError(code: "JXL_INPUT", message: "TIFF file is missing DNGVersion (50706) in IFD0.")
        }
        ifd0.path = "IFD0"
        for i in 1..<topChain.count {
            topChain[i].path = "IFD\(i)"
        }

        guard let rawNode = findMainRawIFD(topIFDs: topChain, isLittleEndian: isLE) else {
            throw JXLError(code: "JXL_INPUT", message: "DNG contains no main raw image IFD (NewSubfileType == 0).")
        }

        return ParsedDNG(isLittleEndian: isLE, topIFDs: topChain, rawIFD: rawNode)
    }

    private static func findMainRawIFD(topIFDs: [IFDNode], isLittleEndian le: Bool) -> IFDNode? {
        let validPhoto: Set<UInt16> = [
            photometricLinearRaw,
            photometricCFA,
            photometricBlackIsZero,
            photometricWhiteIsZero,
            photometricRGB,
        ]

        func matchesRaw(_ node: IFDNode) -> Bool {
            let subfile: UInt32
            if let t = node.tag(tagNewSubfileType), let v = Log.engine.catching("decode subfile type tag", { try decodeUInt32Array(t, le: le) })?.first {
                subfile = v
            } else {
                subfile = 0
            }
            guard subfile == 0 else { return false }
            guard let pTag = node.tag(tagPhotometricInterpretation),
                  let photo = Log.engine.catching("decode photometric tag", { try decodeUInt16Array(pTag, le: le) })?.first else {
                return false
            }
            return validPhoto.contains(photo) && !node.imageChunks.isEmpty
        }

        for top in topIFDs {
            if matchesRaw(top) { return top }
            for subChain in top.subIFDChains {
                for sub in subChain where matchesRaw(sub) {
                    return sub
                }
            }
        }
        return nil
    }


    private struct RawIFDMetadata {
        let width: Int
        let height: Int
        let samplesPerPixel: Int
        let bitsPerSample: Int
        let sampleFormat: UInt16
        let compression: UInt16
        let photometric: UInt16
        let planarConfiguration: UInt16
        let predictor: UInt16
        let fillOrder: UInt16
        let isTiled: Bool
        let tileWidth: Int
        let tileHeight: Int
        let tilesAcross: Int
        let tilesDown: Int
        let rowsPerStrip: Int
    }

    private static func extractRawIFDParameters(_ node: IFDNode, isLittleEndian le: Bool) throws -> RawIFDMetadata {
        guard let wTag = node.tag(tagImageWidth), let widthU = try decodeUInt32Array(wTag, le: le).first,
              let hTag = node.tag(tagImageLength), let heightU = try decodeUInt32Array(hTag, le: le).first,
              widthU > 0, heightU > 0 else {
            throw JXLError(code: "JXL_DIMENSIONS", message: "Raw IFD is missing valid ImageWidth / ImageLength.")
        }
        let width = Int(widthU)
        let height = Int(heightU)
        let (imagePixels, imageOverflow) = width.multipliedReportingOverflow(by: height)
        guard !imageOverflow, imagePixels <= 268_435_456 else {
            throw JXLError(code: "JXL_DIMENSIONS", message: "Raw image dimensions (\(width)x\(height)) exceed the 268 MP ceiling.")
        }

        let spp = Int((try node.tag(tagSamplesPerPixel).flatMap { try decodeUInt16Array($0, le: le).first }) ?? 1)
        guard spp == 1 || spp == 3 else {
            throw JXLError(code: "JXL_UNSUPPORTED", message: "DNG 1.7 JPEG XL requires 1 or 3 SamplesPerPixel (got \(spp)).")
        }

        let bpsList = try node.tag(tagBitsPerSample).map { try decodeUInt16Array($0, le: le) } ?? [16]
        guard let firstBPS = bpsList.first, bpsList.allSatisfy({ $0 == firstBPS }) else {
            throw JXLError(code: "JXL_UNSUPPORTED", message: "Per-channel heterogeneous BitsPerSample is not supported.")
        }
        let bps = Int(firstBPS)

        let sfList = try node.tag(tagSampleFormat).map { try decodeUInt16Array($0, le: le) } ?? [1]
        let sampleFormat = sfList.first ?? 1
        guard sampleFormat == 1 || sampleFormat == 3 else {
            throw JXLError(code: "JXL_UNSUPPORTED", message: "Unsupported DNG SampleFormat \(sampleFormat) (expected 1 uint or 3 float).")
        }
        if sampleFormat == 3 {
            guard bps == 16 else {
                throw JXLError(code: "JXL_UNSUPPORTED", message: "Floating-point DNG JPEG XL requires 16-bit IEEE binary16 (got \(bps)-bit).")
            }
        } else {
            guard [8, 10, 12, 16].contains(bps) else {
                throw JXLError(code: "JXL_UNSUPPORTED", message: "Integer DNG JPEG XL requires 8, 10, 12, or 16 BitsPerSample (got \(bps)).")
            }
        }

        let comp = (try node.tag(tagCompression).flatMap { try decodeUInt16Array($0, le: le).first }) ?? compressionUncompressed
        let photo = (try node.tag(tagPhotometricInterpretation).flatMap { try decodeUInt16Array($0, le: le).first }) ?? photometricLinearRaw
        let planar = (try node.tag(tagPlanarConfiguration).flatMap { try decodeUInt16Array($0, le: le).first }) ?? 1
        guard planar == 1 || planar == 2 else {
            throw JXLError(code: "JXL_UNSUPPORTED", message: "Unsupported PlanarConfiguration \(planar).")
        }
        let predictor = (try node.tag(tagPredictor).flatMap { try decodeUInt16Array($0, le: le).first }) ?? 1
        let fillOrder = (try node.tag(tagFillOrder).flatMap { try decodeUInt16Array($0, le: le).first }) ?? 1

        if node.chunkKind == .tiles {
            guard let twTag = node.tag(tagTileWidth), let twU = try decodeUInt32Array(twTag, le: le).first,
                  let tlTag = node.tag(tagTileLength), let tlU = try decodeUInt32Array(tlTag, le: le).first,
                  twU > 0, tlU > 0 else {
                throw JXLError(code: "JXL_INPUT", message: "Tiled DNG IFD is missing TileWidth or TileLength.")
            }
            let tw = Int(twU)
            let tl = Int(tlU)
            let (tilePixels, tileOverflow) = tw.multipliedReportingOverflow(by: tl)
            guard !tileOverflow, tilePixels <= 268_435_456 else {
                throw JXLError(code: "JXL_DIMENSIONS", message: "Raw tile dimensions (\(tw)x\(tl)) exceed the 268 MP ceiling.")
            }
            let across = (width + tw - 1) / tw
            let down = (height + tl - 1) / tl
            let (grid, gridOverflow) = across.multipliedReportingOverflow(by: down)
            let (expectedChunks, planeOverflow) = grid.multipliedReportingOverflow(by: planar == 2 ? spp : 1)
            guard !gridOverflow, !planeOverflow, node.imageChunks.count == expectedChunks else {
                throw JXLError(code: "JXL_INPUT", message: "Tile count (\(node.imageChunks.count)) != expected grid (\(expectedChunks)).")
            }
            return RawIFDMetadata(
                width: width,
                height: height,
                samplesPerPixel: spp,
                bitsPerSample: bps,
                sampleFormat: sampleFormat,
                compression: comp,
                photometric: photo,
                planarConfiguration: planar,
                predictor: predictor,
                fillOrder: fillOrder,
                isTiled: true,
                tileWidth: tw,
                tileHeight: tl,
                tilesAcross: across,
                tilesDown: down,
                rowsPerStrip: tl
            )
        } else {
            let rawRPS = (try node.tag(tagRowsPerStrip).flatMap { try decodeUInt32Array($0, le: le).first }) ?? UInt32(height)
            let rps = (rawRPS == 0 || rawRPS > UInt32(height)) ? height : Int(rawRPS)
            let stripsPerPlane = (height + rps - 1) / rps
            let (expectedChunks, stripOverflow) = stripsPerPlane.multipliedReportingOverflow(by: planar == 2 ? spp : 1)
            guard !stripOverflow, expectedChunks <= maxChunksPerIFD, node.imageChunks.count == expectedChunks else {
                throw JXLError(code: "JXL_INPUT", message: "Strip count (\(node.imageChunks.count)) != expected (\(expectedChunks)).")
            }
            return RawIFDMetadata(
                width: width,
                height: height,
                samplesPerPixel: spp,
                bitsPerSample: bps,
                sampleFormat: sampleFormat,
                compression: comp,
                photometric: photo,
                planarConfiguration: planar,
                predictor: predictor,
                fillOrder: fillOrder,
                isTiled: false,
                tileWidth: width,
                tileHeight: rps,
                tilesAcross: 1,
                tilesDown: stripsPerPlane,
                rowsPerStrip: rps
            )
        }
    }

    private static func unpackSingleChunk(
        chunk: Data,
        unitWidth: Int,
        unitHeight: Int,
        channels: Int,
        bitsPerSample: Int,
        sampleFormat: UInt16,
        compression: UInt16,
        predictor: UInt16,
        fillOrder: UInt16,
        isLittleEndian: Bool,
        decodeJXLTile: RawTileDecoder
    ) async throws -> Data {
        let (unitPixels, pxOverflow) = unitWidth.multipliedReportingOverflow(by: unitHeight)
        let (totalSamples, samplesOverflow) = unitPixels.multipliedReportingOverflow(by: channels)
        guard !pxOverflow, !samplesOverflow, totalSamples > 0 else {
            throw JXLError(code: "JXL_DIMENSIONS", message: "Raw chunk dimensions (\(unitWidth)x\(unitHeight)x\(channels)) overflow.")
        }
        let unpacked: Data

        switch compression {
        case compressionUncompressed:
            unpacked = try unpackUncompressedSamples(
                chunk: chunk,
                totalSamples: totalSamples,
                bitsPerSample: bitsPerSample,
                fillOrder: fillOrder,
                isLittleEndian: isLittleEndian
            )

        case compressionJPEG:
            let decoded = try JXLLosslessJPEG.decode(chunk, expectedSamples: totalSamples)
            unpacked = decoded.sampleBytes

        case compressionDeflate, compressionDeflateLegacy:
            let inflated = try decompressDeflate(chunk)
            unpacked = try unpackDeflateSamples(
                inflated: inflated,
                width: unitWidth,
                height: unitHeight,
                channels: channels,
                bitsPerSample: bitsPerSample,
                sampleFormat: sampleFormat,
                predictor: predictor,
                fillOrder: fillOrder,
                isLittleEndian: isLittleEndian
            )

        case compressionJPEGXL:
            let sf = sampleFormat == 3 ? "float16" : "uint"
            unpacked = try await decodeJXLTile(chunk, unitWidth, unitHeight, channels, bitsPerSample, sf)

        default:
            throw JXLError(code: "JXL_UNSUPPORTED", message: "Unsupported raw DNG Compression \(compression).")
        }
        let (expectedBytes, bytesOverflow) = totalSamples.multipliedReportingOverflow(by: bitsPerSample <= 8 ? 1 : 2)
        guard !bytesOverflow, unpacked.count == expectedBytes else {
            throw JXLError(code: "JXL_INPUT", message: "DNG raw data is \(unpacked.count) bytes where its tags promise \(expectedBytes).")
        }
        return unpacked
    }

    private static func unpackRawUnits(
        rawIFD: IFDNode,
        meta: RawIFDMetadata,
        isLittleEndian: Bool,
        decodeJXLTile: RawTileDecoder
    ) async throws -> [(width: Int, height: Int, samples: Data)] {
        let spatialUnits = meta.tilesAcross * meta.tilesDown
        var results: [(width: Int, height: Int, samples: Data)] = []
        results.reserveCapacity(spatialUnits)

        if meta.planarConfiguration == 1 {
            for idx in 0..<spatialUnits {
                let uW = meta.isTiled ? meta.tileWidth : meta.width
                let uH: Int
                if meta.isTiled {
                    uH = meta.tileHeight
                } else {
                    let rowStart = idx * meta.rowsPerStrip
                    uH = min(meta.rowsPerStrip, meta.height - rowStart)
                }
                let unpacked = try await unpackSingleChunk(
                    chunk: rawIFD.imageChunks[idx],
                    unitWidth: uW,
                    unitHeight: uH,
                    channels: meta.samplesPerPixel,
                    bitsPerSample: meta.bitsPerSample,
                    sampleFormat: meta.sampleFormat,
                    compression: meta.compression,
                    predictor: meta.predictor,
                    fillOrder: meta.fillOrder,
                    isLittleEndian: isLittleEndian,
                    decodeJXLTile: decodeJXLTile
                )
                results.append((uW, uH, unpacked))
            }
        } else {
            let bytesPerSample = meta.bitsPerSample <= 8 ? 1 : 2
            for idx in 0..<spatialUnits {
                let uW = meta.isTiled ? meta.tileWidth : meta.width
                let uH = meta.isTiled ? meta.tileHeight : min(meta.rowsPerStrip, meta.height - idx * meta.rowsPerStrip)
                let pxCount = uW * uH
                var planes: [Data] = []
                for p in 0..<meta.samplesPerPixel {
                    let pChunk = rawIFD.imageChunks[p * spatialUnits + idx]
                    let pData = try await unpackSingleChunk(
                        chunk: pChunk,
                        unitWidth: uW,
                        unitHeight: uH,
                        channels: 1,
                        bitsPerSample: meta.bitsPerSample,
                        sampleFormat: meta.sampleFormat,
                        compression: meta.compression,
                        predictor: meta.predictor,
                        fillOrder: meta.fillOrder,
                        isLittleEndian: isLittleEndian,
                        decodeJXLTile: decodeJXLTile
                    )
                    planes.append(pData)
                }
                var interleaved = Data(count: pxCount * meta.samplesPerPixel * bytesPerSample)
                interleaved.withUnsafeMutableBytes { dstBuf in
                    guard let dst = dstBuf.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
                    for p in 0..<meta.samplesPerPixel {
                        planes[p].withUnsafeBytes { srcBuf in
                            guard let src = srcBuf.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
                            if bytesPerSample == 1 {
                                for i in 0..<pxCount {
                                    dst[i * meta.samplesPerPixel + p] = src[i]
                                }
                            } else {
                                for i in 0..<pxCount {
                                    let dOff = (i * meta.samplesPerPixel + p) * 2
                                    dst[dOff] = src[i * 2]
                                    dst[dOff + 1] = src[i * 2 + 1]
                                }
                            }
                        }
                    }
                }
                results.append((uW, uH, interleaved))
            }
        }

        return results
    }

    private static func unpackUncompressedSamples(
        chunk: Data,
        totalSamples: Int,
        bitsPerSample: Int,
        fillOrder: UInt16,
        isLittleEndian: Bool
    ) throws -> Data {
        let src = [UInt8](chunk)
        if bitsPerSample == 8 {
            guard src.count >= totalSamples else {
                throw JXLError(code: "JXL_INPUT", message: "Truncated 8-bit uncompressed DNG tile.")
            }
            if fillOrder == 2 {
                return Data(src[0..<totalSamples].map { bitReverse8($0) })
            }
            return Data(src[0..<totalSamples])
        }
        if bitsPerSample == 16 {
            let (needed16, ov16) = totalSamples.multipliedReportingOverflow(by: 2)
            guard !ov16, src.count >= needed16 else {
                throw JXLError(code: "JXL_INPUT", message: "Truncated 16-bit uncompressed DNG tile.")
            }
            if isLittleEndian {
                return Data(src[0..<needed16])
            }
            var out = [UInt8](repeating: 0, count: needed16)
            for i in 0..<totalSamples {
                out[i * 2] = src[i * 2 + 1]
                out[i * 2 + 1] = src[i * 2]
            }
            return Data(out)
        }
        let (neededBits, bitsOv) = totalSamples.multipliedReportingOverflow(by: bitsPerSample)
        guard !bitsOv else {
            throw JXLError(code: "JXL_DIMENSIONS", message: "Packed DNG sample bit length overflow.")
        }
        let neededBytes = (neededBits + 7) / 8
        guard src.count >= neededBytes else {
            throw JXLError(code: "JXL_INPUT", message: "Truncated \(bitsPerSample)-bit packed uncompressed DNG tile.")
        }
        var out = [UInt8](repeating: 0, count: totalSamples * 2)
        let mask = (1 << bitsPerSample) - 1
        var bitBuf = 0
        var bitsInBuf = 0
        var byteIdx = 0
        for i in 0..<totalSamples {
            while bitsInBuf < bitsPerSample {
                let b = byteIdx < src.count ? (fillOrder == 2 ? bitReverse8(src[byteIdx]) : src[byteIdx]) : 0
                byteIdx += 1
                bitBuf = (bitBuf << 8) | Int(b)
                bitsInBuf += 8
            }
            let shift = bitsInBuf - bitsPerSample
            let val = (bitBuf >> shift) & mask
            bitsInBuf = shift
            bitBuf = shift == 0 ? 0 : (bitBuf & ((1 << shift) - 1))
            out[i * 2] = UInt8(val & 0xFF)
            out[i * 2 + 1] = UInt8((val >> 8) & 0xFF)
        }
        return Data(out)
    }

    private static func unpackDeflateSamples(
        inflated: Data,
        width: Int,
        height: Int,
        channels: Int,
        bitsPerSample: Int,
        sampleFormat: UInt16,
        predictor: UInt16,
        fillOrder: UInt16,
        isLittleEndian: Bool
    ) throws -> Data {
        let totalSamples = width * height * channels
        if predictor == 1 {
            return try unpackUncompressedSamples(
                chunk: inflated,
                totalSamples: totalSamples,
                bitsPerSample: bitsPerSample,
                fillOrder: fillOrder,
                isLittleEndian: isLittleEndian
            )
        }

        if predictor == 2 || predictor == 34892 || predictor == 34893 {
            let xFactor = predictor == 34892 ? 2 : (predictor == 34893 ? 4 : 1)
            let step = channels * xFactor
            var rawLE = try unpackUncompressedSamples(
                chunk: inflated,
                totalSamples: totalSamples,
                bitsPerSample: bitsPerSample,
                fillOrder: fillOrder,
                isLittleEndian: isLittleEndian
            )
            if bitsPerSample == 8 {
                rawLE.withUnsafeMutableBytes { buf in
                    guard let p = buf.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
                    let rowBytes = width * channels
                    for y in 0..<height {
                        let base = y * rowBytes
                        if step < rowBytes {
                            for i in step..<rowBytes {
                                p[base + i] = p[base + i] &+ p[base + i - step]
                            }
                        }
                    }
                }
            } else {
                let modMask = UInt16((1 << bitsPerSample) - 1)
                rawLE.withUnsafeMutableBytes { buf in
                    guard let p = buf.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
                    let rowSamples = width * channels
                    for y in 0..<height {
                        let rowBase = y * rowSamples
                        if step < rowSamples {
                            for i in step..<rowSamples {
                                let curOff = (rowBase + i) * 2
                                let prevOff = (rowBase + i - step) * 2
                                let cur = UInt16(p[curOff]) | (UInt16(p[curOff + 1]) << 8)
                                let prev = UInt16(p[prevOff]) | (UInt16(p[prevOff + 1]) << 8)
                                let sum = (cur &+ prev) & modMask
                                p[curOff] = UInt8(sum & 0xFF)
                                p[curOff + 1] = UInt8(sum >> 8)
                            }
                        }
                    }
                }
            }
            return rawLE
        }

        if (predictor == 3 || predictor == 34894 || predictor == 34895) && bitsPerSample == 16 {
            let xFactor = predictor == 34894 ? 2 : (predictor == 34895 ? 4 : 1)
            let byteStep = channels * xFactor
            var src = [UInt8](inflated)
            guard src.count >= totalSamples * 2 else {
                throw JXLError(code: "JXL_DECODE", message: "Truncated FP-predicted Deflate stream in DNG.")
            }
            let rowSamples = width * channels
            let rowBytes = rowSamples * 2
            var out = [UInt8](repeating: 0, count: totalSamples * 2)
            for y in 0..<height {
                let rOff = y * rowBytes
                if byteStep < rowBytes {
                    for i in byteStep..<rowBytes {
                        src[rOff + i] = src[rOff + i] &+ src[rOff + i - byteStep]
                    }
                }
                for s in 0..<rowSamples {
                    let msb = src[rOff + s]
                    let lsb = src[rOff + rowSamples + s]
                    let dOff = (y * rowSamples + s) * 2
                    out[dOff] = lsb
                    out[dOff + 1] = msb
                }
            }
            return Data(out)
        }

        throw JXLError(code: "JXL_UNSUPPORTED", message: "Unsupported Deflate Predictor \(predictor) in DNG.")
    }

    private static func assembleActiveImageSamples(
        units: [(width: Int, height: Int, samples: Data)],
        meta: RawIFDMetadata
    ) -> Data {
        let bytesPerSample = meta.bitsPerSample <= 8 ? 1 : 2
        let pixelStride = meta.samplesPerPixel * bytesPerSample
        let dstRowBytes = meta.width * pixelStride
        var full = Data(count: dstRowBytes * meta.height)

        full.withUnsafeMutableBytes { dstRaw in
            guard let dstBase = dstRaw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
            if meta.isTiled {
                for ty in 0..<meta.tilesDown {
                    for tx in 0..<meta.tilesAcross {
                        let unit = units[ty * meta.tilesAcross + tx]
                        let x0 = tx * meta.tileWidth
                        let y0 = ty * meta.tileHeight
                        let copyW = min(meta.tileWidth, meta.width - x0)
                        let copyH = min(meta.tileHeight, meta.height - y0)
                        guard copyW > 0, copyH > 0 else { continue }
                        let srcRowBytes = unit.width * pixelStride
                        let copyBytes = copyW * pixelStride
                        unit.samples.withUnsafeBytes { srcRaw in
                            guard let srcBase = srcRaw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
                            for r in 0..<copyH {
                                let dOff = (y0 + r) * dstRowBytes + x0 * pixelStride
                                let sOff = r * srcRowBytes
                                memcpy(dstBase.advanced(by: dOff), srcBase.advanced(by: sOff), copyBytes)
                            }
                        }
                    }
                }
            } else {
                var y0 = 0
                for unit in units {
                    let copyH = min(unit.height, meta.height - y0)
                    guard copyH > 0 else { break }
                    let copyBytes = copyH * dstRowBytes
                    unit.samples.withUnsafeBytes { srcRaw in
                        guard let srcBase = srcRaw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
                        memcpy(dstBase.advanced(by: y0 * dstRowBytes), srcBase, copyBytes)
                    }
                    y0 += copyH
                }
            }
        }
        return full
    }


    private static func serializeDNG(_ parsed: ParsedDNG) throws -> Data {
        let le = parsed.isLittleEndian

        var allNodes: [IFDNode] = []

        func prepareNode(_ node: IFDNode) {
            allNodes.append(node)

            if !node.subIFDChains.isEmpty {
                let existingType = node.tag(tagSubIFDs)?.type ?? 4
                let ptrType: UInt16 = (existingType == 13) ? 13 : 4
                let zeroPtrs = [UInt32](repeating: 0, count: node.subIFDChains.count)
                node.setTag(makeLongTag(code: tagSubIFDs, type: ptrType, values: zeroPtrs, le: le))
            }
            if node.exifIFD != nil {
                let ptrType: UInt16 = (node.tag(tagExifOffset)?.type == 13) ? 13 : 4
                node.setTag(makeLongTag(code: tagExifOffset, type: ptrType, values: [0], le: le))
            }
            if node.gpsIFD != nil {
                let ptrType: UInt16 = (node.tag(tagGPSInfo)?.type == 13) ? 13 : 4
                node.setTag(makeLongTag(code: tagGPSInfo, type: ptrType, values: [0], le: le))
            }
            if node.interopIFD != nil {
                let ptrType: UInt16 = (node.tag(tagInteroperabilityOffset)?.type == 13) ? 13 : 4
                node.setTag(makeLongTag(code: tagInteroperabilityOffset, type: ptrType, values: [0], le: le))
            }

            switch node.chunkKind {
            case .tiles:
                let zeros = [UInt32](repeating: 0, count: node.imageChunks.count)
                let lengths = node.imageChunks.map { UInt32($0.count) }
                node.setTag(makeLongTag(code: tagTileOffsets, values: zeros, le: le))
                node.setTag(makeLongTag(code: tagTileByteCounts, values: lengths, le: le))
            case .strips:
                let zeros = [UInt32](repeating: 0, count: node.imageChunks.count)
                let lengths = node.imageChunks.map { UInt32($0.count) }
                node.setTag(makeLongTag(code: tagStripOffsets, values: zeros, le: le))
                node.setTag(makeLongTag(code: tagStripByteCounts, values: lengths, le: le))
            case .none:
                break
            }

            if let jpegData = node.jpegInterchangeChunk {
                node.setTag(makeLongTag(code: tagJPEGInterchangeFormat, values: [0], le: le))
                node.setTag(makeLongTag(code: tagJPEGInterchangeFormatLength, values: [UInt32(jpegData.count)], le: le))
            }

            node.tags.sort { $0.code < $1.code }

            for chain in node.subIFDChains {
                for sub in chain { prepareNode(sub) }
            }
            if let exif = node.exifIFD {
                prepareNode(exif)
                if let interop = exif.interopIFD {
                    prepareNode(interop)
                }
            }
            if let gps = node.gpsIFD {
                prepareNode(gps)
            }
        }

        for top in parsed.topIFDs {
            prepareNode(top)
        }

        var nextSibling: [ObjectIdentifier: IFDNode] = [:]
        if parsed.topIFDs.count > 1 {
            for i in 0..<(parsed.topIFDs.count - 1) {
                nextSibling[ObjectIdentifier(parsed.topIFDs[i])] = parsed.topIFDs[i + 1]
            }
        }
        for node in allNodes {
            for chain in node.subIFDChains where chain.count > 1 {
                for i in 0..<(chain.count - 1) {
                    nextSibling[ObjectIdentifier(chain[i])] = chain[i + 1]
                }
            }
        }

        var cursor = 8
        var ifdOffsets: [ObjectIdentifier: UInt32] = [:]
        for node in allNodes {
            if (cursor & 1) != 0 { cursor += 1 }
            ifdOffsets[ObjectIdentifier(node)] = UInt32(cursor)
            let tableSize = 2 + node.tags.count * 12 + 4
            var extSize = 0
            for t in node.tags where t.valueBytes.count > 4 {
                extSize += (t.valueBytes.count + 1) & ~1
            }
            cursor += tableSize + extSize
        }

        var chunkOffsetsByNode: [ObjectIdentifier: [UInt32]] = [:]
        var jpegOffsetByNode: [ObjectIdentifier: UInt32] = [:]
        for node in allNodes {
            if !node.imageChunks.isEmpty {
                var offs: [UInt32] = []
                offs.reserveCapacity(node.imageChunks.count)
                for chunk in node.imageChunks {
                    if (cursor & 1) != 0 { cursor += 1 }
                    guard UInt64(cursor) + UInt64(chunk.count) <= UInt64(UInt32.max) else {
                        throw JXLError(code: "JXL_LIMIT", message: "Output DNG exceeds 4 GiB classic TIFF offset limit.")
                    }
                    offs.append(UInt32(cursor))
                    cursor += chunk.count
                }
                chunkOffsetsByNode[ObjectIdentifier(node)] = offs
            }
            if let jpegChunk = node.jpegInterchangeChunk {
                if (cursor & 1) != 0 { cursor += 1 }
                guard UInt64(cursor) + UInt64(jpegChunk.count) <= UInt64(UInt32.max) else {
                    throw JXLError(code: "JXL_LIMIT", message: "Output DNG exceeds 4 GiB classic TIFF offset limit.")
                }
                jpegOffsetByNode[ObjectIdentifier(node)] = UInt32(cursor)
                cursor += jpegChunk.count
            }
        }

        for node in allNodes {
            let oid = ObjectIdentifier(node)
            if !node.subIFDChains.isEmpty {
                let ptrType: UInt16 = (node.tag(tagSubIFDs)?.type == 13) ? 13 : 4
                let subOffs = try node.subIFDChains.map { chain -> UInt32 in
                    guard let head = chain.first, let off = ifdOffsets[ObjectIdentifier(head)] else {
                        throw JXLError(code: "JXL_DNG", message: "Missing SubIFD offset during DNG serialization.")
                    }
                    return off
                }
                node.setTag(makeLongTag(code: tagSubIFDs, type: ptrType, values: subOffs, le: le))
            }
            if let exif = node.exifIFD {
                guard let exifOff = ifdOffsets[ObjectIdentifier(exif)] else {
                    throw JXLError(code: "JXL_DNG", message: "Missing Exif IFD offset during DNG serialization.")
                }
                let ptrType: UInt16 = (node.tag(tagExifOffset)?.type == 13) ? 13 : 4
                node.setTag(makeLongTag(code: tagExifOffset, type: ptrType, values: [exifOff], le: le))
            }
            if let gps = node.gpsIFD {
                guard let gpsOff = ifdOffsets[ObjectIdentifier(gps)] else {
                    throw JXLError(code: "JXL_DNG", message: "Missing GPS IFD offset during DNG serialization.")
                }
                let ptrType: UInt16 = (node.tag(tagGPSInfo)?.type == 13) ? 13 : 4
                node.setTag(makeLongTag(code: tagGPSInfo, type: ptrType, values: [gpsOff], le: le))
            }
            if let interop = node.interopIFD {
                guard let interopOff = ifdOffsets[ObjectIdentifier(interop)] else {
                    throw JXLError(code: "JXL_DNG", message: "Missing Interoperability IFD offset during DNG serialization.")
                }
                let ptrType: UInt16 = (node.tag(tagInteroperabilityOffset)?.type == 13) ? 13 : 4
                node.setTag(makeLongTag(code: tagInteroperabilityOffset, type: ptrType, values: [interopOff], le: le))
            }
            if let cOffs = chunkOffsetsByNode[oid] {
                switch node.chunkKind {
                case .tiles:
                    node.setTag(makeLongTag(code: tagTileOffsets, values: cOffs, le: le))
                case .strips:
                    node.setTag(makeLongTag(code: tagStripOffsets, values: cOffs, le: le))
                case .none:
                    break
                }
            }
            if let jOff = jpegOffsetByNode[oid] {
                node.setTag(makeLongTag(code: tagJPEGInterchangeFormat, values: [jOff], le: le))
            }
        }

        var out = Data()
        out.reserveCapacity(cursor)

        func appendU16(_ v: UInt16) {
            if le {
                out.append(UInt8(v & 0xFF))
                out.append(UInt8(v >> 8))
            } else {
                out.append(UInt8(v >> 8))
                out.append(UInt8(v & 0xFF))
            }
        }

        func appendU32(_ v: UInt32) {
            if le {
                out.append(UInt8(v & 0xFF))
                out.append(UInt8((v >> 8) & 0xFF))
                out.append(UInt8((v >> 16) & 0xFF))
                out.append(UInt8((v >> 24) & 0xFF))
            } else {
                out.append(UInt8((v >> 24) & 0xFF))
                out.append(UInt8((v >> 16) & 0xFF))
                out.append(UInt8((v >> 8) & 0xFF))
                out.append(UInt8(v & 0xFF))
            }
        }

        if le {
            out.append(contentsOf: [0x49, 0x49])
        } else {
            out.append(contentsOf: [0x4D, 0x4D])
        }
        guard let firstTop = parsed.topIFDs.first,
              let firstTopOff = ifdOffsets[ObjectIdentifier(firstTop)] else {
            throw JXLError(code: "JXL_DNG", message: "Missing primary IFD offset during DNG serialization.")
        }
        appendU16(42)
        appendU32(firstTopOff)

        for node in allNodes {
            if (out.count & 1) != 0 { out.append(0x00) }
            guard let rawExpectedStart = ifdOffsets[ObjectIdentifier(node)] else {
                throw JXLError(code: "JXL_DNG", message: "Missing IFD offset during DNG serialization.")
            }
            let expectedStart = Int(rawExpectedStart)
            guard out.count == expectedStart else {
                throw JXLError(code: "JXL_DNG", message: "IFD offset mismatch during DNG serialization.")
            }

            let entryCount = node.tags.count
            appendU16(UInt16(entryCount))
            var extCursor = expectedStart + 2 + entryCount * 12 + 4

            for tag in node.tags {
                appendU16(tag.code)
                appendU16(tag.type)
                appendU32(tag.count)
                let vLen = tag.valueBytes.count
                if vLen <= 4 {
                    out.append(tag.valueBytes)
                    if vLen < 4 {
                        out.append(contentsOf: repeatElement(UInt8(0), count: 4 - vLen))
                    }
                } else {
                    appendU32(UInt32(extCursor))
                    extCursor += (vLen + 1) & ~1
                }
            }

            let nextOff = nextSibling[ObjectIdentifier(node)].flatMap { ifdOffsets[ObjectIdentifier($0)] } ?? 0
            appendU32(nextOff)

            for tag in node.tags where tag.valueBytes.count > 4 {
                out.append(tag.valueBytes)
                if (tag.valueBytes.count & 1) != 0 {
                    out.append(0x00)
                }
            }
        }

        for node in allNodes {
            for chunk in node.imageChunks {
                if (out.count & 1) != 0 { out.append(0x00) }
                out.append(chunk)
            }
            if let jpegChunk = node.jpegInterchangeChunk {
                if (out.count & 1) != 0 { out.append(0x00) }
                out.append(jpegChunk)
            }
        }

        return out
    }


    private static func buildInspection(from parsed: ParsedDNG) throws -> JXLDNGInspection {
        let le = parsed.isLittleEndian
        let ifd0 = parsed.topIFDs[0]
        let rawMeta = try extractRawIFDParameters(parsed.rawIFD, isLittleEndian: le)

        var summaries: [JXLDNGIFDSummary] = []
        func collectSummary(_ node: IFDNode) {
            let subfile = node.tag(tagNewSubfileType).flatMap { t in Log.engine.catching("decode summary subfile tag", { try decodeUInt32Array(t, le: le) })?.first }
            let w = node.tag(tagImageWidth).flatMap { t in Log.engine.catching("decode summary width tag", { try decodeUInt32Array(t, le: le) })?.first }.map(Int.init)
            let h = node.tag(tagImageLength).flatMap { t in Log.engine.catching("decode summary height tag", { try decodeUInt32Array(t, le: le) })?.first }.map(Int.init)
            let comp = node.tag(tagCompression).flatMap { t in Log.engine.catching("decode summary compression tag", { try decodeUInt16Array(t, le: le) })?.first }
            let photo = node.tag(tagPhotometricInterpretation).flatMap { t in Log.engine.catching("decode summary photometric tag", { try decodeUInt16Array(t, le: le) })?.first }
            let spp = node.tag(tagSamplesPerPixel).flatMap { t in Log.engine.catching("decode summary samples tag", { try decodeUInt16Array(t, le: le) })?.first }.map(Int.init)
            let bps = node.tag(tagBitsPerSample).flatMap { t in Log.engine.catching("decode summary bit depth tag", { try decodeUInt16Array(t, le: le) }) } ?? []
            summaries.append(JXLDNGIFDSummary(
                path: node.path,
                newSubfileType: subfile,
                width: w,
                height: h,
                compression: comp,
                photometricInterpretation: photo,
                samplesPerPixel: spp,
                bitsPerSample: bps,
                tags: node.tags
            ))
            for chain in node.subIFDChains {
                for sub in chain { collectSummary(sub) }
            }
            if let exif = node.exifIFD {
                collectSummary(exif)
                if let interop = exif.interopIFD {
                    collectSummary(interop)
                }
            }
            if let gps = node.gpsIFD {
                collectSummary(gps)
            }
        }
        for top in parsed.topIFDs {
            collectSummary(top)
        }

        let dngVer = readFourBytes(ifd0.tag(tagDNGVersion)) ?? [0, 0, 0, 0]
        let backVer = readFourBytes(ifd0.tag(tagDNGBackwardVersion)) ?? [0, 0, 0, 0]
        let dist = parsed.rawIFD.tag(tagJXLDistance).flatMap { decodeFloat($0, le: le) }
            ?? ifd0.tag(tagJXLDistance).flatMap { decodeFloat($0, le: le) }
        let effort = parsed.rawIFD.tag(tagJXLEffort).flatMap { t in Log.engine.catching("decode raw jxl effort tag", { try decodeUInt32Array(t, le: le) })?.first }
            ?? ifd0.tag(tagJXLEffort).flatMap { t in Log.engine.catching("decode root jxl effort tag", { try decodeUInt32Array(t, le: le) })?.first }
        let decSpeed = parsed.rawIFD.tag(tagJXLDecodeSpeed).flatMap { t in Log.engine.catching("decode raw jxl decode speed tag", { try decodeUInt32Array(t, le: le) })?.first }
            ?? ifd0.tag(tagJXLDecodeSpeed).flatMap { t in Log.engine.catching("decode root jxl decode speed tag", { try decodeUInt32Array(t, le: le) })?.first }

        let hasExif = ifd0.exifIFD != nil
        let hasGPS = ifd0.gpsIFD != nil
        let hasMakerNote = ifd0.exifIFD?.tag(tagMakerNote) != nil || ifd0.tag(tagMakerNote) != nil
        let hasXMP = ifd0.tag(tagXMP) != nil || parsed.rawIFD.tag(tagXMP) != nil
        let hasGainMap = parsed.rawIFD.tag(tagProfileGainTableMap) != nil
            || ifd0.tag(tagProfileGainTableMap) != nil
            || ifd0.tag(tagProfileGainTableMap2) != nil

        let op1 = parsed.rawIFD.tag(tagOpcodeList1)?.valueBytes.count ?? ifd0.tag(tagOpcodeList1)?.valueBytes.count ?? 0
        let op2 = parsed.rawIFD.tag(tagOpcodeList2)?.valueBytes.count ?? ifd0.tag(tagOpcodeList2)?.valueBytes.count ?? 0
        let op3 = parsed.rawIFD.tag(tagOpcodeList3)?.valueBytes.count ?? ifd0.tag(tagOpcodeList3)?.valueBytes.count ?? 0

        return JXLDNGInspection(
            isLittleEndian: le,
            dngVersion: dngVer,
            dngBackwardVersion: backVer,
            rawIFDPath: parsed.rawIFD.path,
            width: rawMeta.width,
            height: rawMeta.height,
            samplesPerPixel: rawMeta.samplesPerPixel,
            bitsPerSample: rawMeta.bitsPerSample,
            sampleFormat: rawMeta.sampleFormat,
            compression: rawMeta.compression,
            photometricInterpretation: rawMeta.photometric,
            isTiled: rawMeta.isTiled,
            tileWidth: rawMeta.tileWidth,
            tileHeight: rawMeta.tileHeight,
            tileCount: parsed.rawIFD.imageChunks.count,
            jxlDistance: dist,
            jxlEffort: effort,
            jxlDecodeSpeed: decSpeed,
            hasExif: hasExif,
            hasGPS: hasGPS,
            hasMakerNote: hasMakerNote,
            hasXMP: hasXMP,
            hasProfileGainTableMap: hasGainMap,
            opcodeList1Bytes: op1,
            opcodeList2Bytes: op2,
            opcodeList3Bytes: op3,
            ifds: summaries
        )
    }

    private static func readFourBytes(_ rec: JXLDNGTagRecord?) -> [UInt8]? {
        guard let rec, rec.valueBytes.count >= 4 else { return nil }
        return Array([UInt8](rec.valueBytes).prefix(4))
    }

    private static func maxVersion(_ a: [UInt8], _ b: [UInt8]) -> [UInt8] {
        for i in 0..<min(a.count, b.count) {
            if a[i] != b[i] {
                return a[i] > b[i] ? a : b
            }
        }
        return a
    }

    private static func readU16(_ b: [UInt8], _ o: Int, _ le: Bool) -> UInt16 {
        let first = UInt16(b[o])
        let second = UInt16(b[o + 1])
        return le ? (first | (second << 8)) : ((first << 8) | second)
    }

    private static func readU32(_ b: [UInt8], _ o: Int, _ le: Bool) -> UInt32 {
        let b0 = UInt32(b[o])
        let b1 = UInt32(b[o + 1])
        let b2 = UInt32(b[o + 2])
        let b3 = UInt32(b[o + 3])
        if le { return b0 | (b1 << 8) | (b2 << 16) | (b3 << 24) }
        return (b0 << 24) | (b1 << 16) | (b2 << 8) | b3
    }

    private static func decodeUInt16Array(_ rec: JXLDNGTagRecord, le: Bool) throws -> [UInt16] {
        let b = [UInt8](rec.valueBytes)
        let n = Int(rec.count)
        switch rec.type {
        case 1, 6, 7:
            guard b.count >= n else { throw JXLError(code: "JXL_INPUT", message: "Truncated BYTE tag \(rec.code).") }
            return (0..<n).map { UInt16(b[$0]) }
        case 3, 8:
            guard b.count >= n * 2 else { throw JXLError(code: "JXL_INPUT", message: "Truncated SHORT tag \(rec.code).") }
            return (0..<n).map { i in readU16(b, i * 2, le) }
        case 4, 9, 13:
            guard b.count >= n * 4 else { throw JXLError(code: "JXL_INPUT", message: "Truncated LONG tag \(rec.code).") }
            return (0..<n).map { i in UInt16(truncatingIfNeeded: readU32(b, i * 4, le)) }
        default:
            throw JXLError(code: "JXL_INPUT", message: "Unexpected tag type \(rec.type) for integer tag \(rec.code).")
        }
    }

    private static func decodeUInt32Array(_ rec: JXLDNGTagRecord, le: Bool, maxCount: Int? = nil) throws -> [UInt32] {
        if let maxCount, Int(rec.count) > maxCount {
            throw JXLError(code: "JXL_INPUT", message: "Tag \(rec.code) count (\(rec.count)) exceeds maximum (\(maxCount)).")
        }
        let b = [UInt8](rec.valueBytes)
        let n = Int(rec.count)
        switch rec.type {
        case 1, 6, 7:
            guard b.count >= n else { throw JXLError(code: "JXL_INPUT", message: "Truncated BYTE tag \(rec.code).") }
            return (0..<n).map { UInt32(b[$0]) }
        case 3, 8:
            guard b.count >= n * 2 else { throw JXLError(code: "JXL_INPUT", message: "Truncated SHORT tag \(rec.code).") }
            return (0..<n).map { i in UInt32(readU16(b, i * 2, le)) }
        case 4, 9, 13:
            guard b.count >= n * 4 else { throw JXLError(code: "JXL_INPUT", message: "Truncated LONG tag \(rec.code).") }
            return (0..<n).map { i in readU32(b, i * 4, le) }
        default:
            throw JXLError(code: "JXL_INPUT", message: "Unexpected tag type \(rec.type) for 32-bit tag \(rec.code).")
        }
    }

    private static func decodeFloat(_ rec: JXLDNGTagRecord, le: Bool) -> Float? {
        let b = [UInt8](rec.valueBytes)
        if rec.type == 11, b.count >= 4 {
            let bits = readU32(b, 0, le)
            return Float(bitPattern: bits)
        }
        return nil
    }

    private static func makeShortTag(code: UInt16, values: [UInt16], le: Bool) -> JXLDNGTagRecord {
        var bytes = [UInt8]()
        bytes.reserveCapacity(values.count * 2)
        for v in values {
            if le {
                bytes.append(UInt8(v & 0xFF))
                bytes.append(UInt8(v >> 8))
            } else {
                bytes.append(UInt8(v >> 8))
                bytes.append(UInt8(v & 0xFF))
            }
        }
        return JXLDNGTagRecord(code: code, type: 3, count: UInt32(values.count), valueBytes: Data(bytes))
    }

    private static func makeLongTag(code: UInt16, type: UInt16 = 4, values: [UInt32], le: Bool) -> JXLDNGTagRecord {
        var bytes = [UInt8]()
        bytes.reserveCapacity(values.count * 4)
        for v in values {
            if le {
                bytes.append(UInt8(v & 0xFF))
                bytes.append(UInt8((v >> 8) & 0xFF))
                bytes.append(UInt8((v >> 16) & 0xFF))
                bytes.append(UInt8((v >> 24) & 0xFF))
            } else {
                bytes.append(UInt8((v >> 24) & 0xFF))
                bytes.append(UInt8((v >> 16) & 0xFF))
                bytes.append(UInt8((v >> 8) & 0xFF))
                bytes.append(UInt8(v & 0xFF))
            }
        }
        return JXLDNGTagRecord(code: code, type: type, count: UInt32(values.count), valueBytes: Data(bytes))
    }

    private static func makeFloatTag(code: UInt16, value: Float, le: Bool) -> JXLDNGTagRecord {
        let bits = value.bitPattern
        return makeLongTag(code: code, type: 11, values: [bits], le: le)
    }

    private static func bitReverse8(_ x: UInt8) -> UInt8 {
        var b = x
        b = ((b & 0xF0) >> 4) | ((b & 0x0F) << 4)
        b = ((b & 0xCC) >> 2) | ((b & 0x33) << 2)
        b = ((b & 0xAA) >> 1) | ((b & 0x55) << 1)
        return b
    }

    private static func float16BitsToFloat32Bits(_ h: UInt16) -> UInt32 {
        let sign = UInt32(h & 0x8000) << 16
        let exp = UInt32((h >> 10) & 0x1F)
        let mant = UInt32(h & 0x03FF)
        if exp == 0 {
            if mant == 0 { return sign }
            var m = mant
            var e: Int32 = -14
            while (m & 0x0400) == 0 {
                m <<= 1
                e -= 1
            }
            m &= 0x03FF
            let fExp = UInt32(bitPattern: e + 127) << 23
            return sign | fExp | (m << 13)
        }
        if exp == 31 {
            return sign | 0x7F80_0000 | (mant << 13)
        }
        return sign | ((exp + 112) << 23) | (mant << 13)
    }
}
