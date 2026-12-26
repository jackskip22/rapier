// SPDX-License-Identifier: MIT
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

public enum JXLZipArchive {
    public struct Entry: Sendable {
        public let name: String
        public let data: Data

        public init(name: String, data: Data) {
            self.name = name
            self.data = data
        }
    }

    public struct FileEntry: Sendable {
        public let name: String
        public let fileURL: URL

        public init(name: String, fileURL: URL) {
            self.name = name
            self.fileURL = fileURL
        }
    }

    private static let crcTable: [UInt32] = {
        (0..<256).map { index -> UInt32 in
            var c = UInt32(index)
            for _ in 0..<8 {
                c = (c & 1) != 0 ? (0xEDB88320 ^ (c >> 1)) : (c >> 1)
            }
            return c
        }
    }()

    public static func crc32(_ data: Data) -> UInt32 {
        var crc: UInt32 = 0xFFFFFFFF
        for byte in data {
            let idx = Int((crc ^ UInt32(byte)) & 0xFF)
            crc = crcTable[idx] ^ (crc >> 8)
        }
        return crc ^ 0xFFFFFFFF
    }

    public static func uniqueEntryNames(for entries: [Entry]) -> [(name: String, data: Data)] {
        var taken = Set<String>()
        var resolved: [(name: String, data: Data)] = []
        resolved.reserveCapacity(entries.count)

        for entry in entries {
            let candidate = nextUniqueArchiveName(entry.name, taken: &taken)
            resolved.append((candidate, entry.data))
        }
        return resolved
    }

    public static func buildZip(entries: [Entry], date: Date = Date()) throws -> Data {
        guard !entries.isEmpty else {
            throw JXLError(code: "JXL_INPUT", plain: "No converted files are ready to export.")
        }
        let unique = uniqueEntryNames(for: entries)
        let (dosDate, dosTime) = dosTimestamp(for: date)

        var localSection = Data()
        var centralSection = Data()
        var entryCount: UInt16 = 0

        for (name, payload) in unique {
            guard entryCount < UInt16.max else { break }
            let nameUTF8 = Data(name.utf8)
            let crc = crc32(payload)
            guard payload.count <= Int(UInt32.max),
                  localSection.count + 30 + nameUTF8.count + payload.count <= Int(UInt32.max) else {
                throw JXLError(code: "JXL_SIZE", plain: "The archive exceeds the 4 GB standard ZIP limit.")
            }

            let localOffset = UInt32(localSection.count)
            let payloadSize = UInt32(payload.count)
            let nameLen = UInt16(nameUTF8.count)

            let localHeader = makeLocalFileHeader(
                nameUTF8: nameUTF8,
                nameLen: nameLen,
                dosTime: dosTime,
                dosDate: dosDate,
                crc: crc,
                payloadSize: payloadSize
            )
            localSection.append(localHeader)
            localSection.append(payload)

            let centralHeader = makeCentralDirectoryHeader(
                nameUTF8: nameUTF8,
                nameLen: nameLen,
                dosTime: dosTime,
                dosDate: dosDate,
                crc: crc,
                payloadSize: payloadSize,
                localOffset: localOffset
            )
            centralSection.append(centralHeader)
            entryCount += 1
        }

        let centralOffset = UInt32(localSection.count)
        let centralSize = UInt32(centralSection.count)
        let endRecord = makeEndOfCentralDirectoryRecord(
            entryCount: entryCount,
            centralSize: centralSize,
            centralOffset: centralOffset
        )

        var archive = Data()
        archive.reserveCapacity(localSection.count + centralSection.count + endRecord.count)
        archive.append(localSection)
        archive.append(centralSection)
        archive.append(endRecord)
        return archive
    }


    public static func crc32AndSize(of fileURL: URL) throws -> (crc: UInt32, byteCount: Int) {
        let handle = try FileHandle(forReadingFrom: fileURL)
        defer { try? handle.close() }
        var crc: UInt32 = 0xFFFFFFFF
        var total = 0
        while true {
            let chunk: Data? = try autoreleasepool {
                try handle.read(upToCount: 65_536)
            }
            guard let chunk, !chunk.isEmpty else { break }
            total += chunk.count
            for byte in chunk {
                let idx = Int((crc ^ UInt32(byte)) & 0xFF)
                crc = crcTable[idx] ^ (crc >> 8)
            }
        }
        return (crc ^ 0xFFFFFFFF, total)
    }

    public static func writeZipFile(fileEntries: [FileEntry], to destinationURL: URL, date: Date = Date()) throws {
        guard !fileEntries.isEmpty else {
            throw JXLError(code: "JXL_INPUT", plain: "No converted files are ready to export.")
        }
        let dir = destinationURL.deletingLastPathComponent()
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        } catch {
            throw JXLDiskSpace.normalizeWriteError(error)
        }
        let expectedArchiveBytes = fileEntries.reduce(Int64(22)) { partial, entry in
            let entrySize = Int64(Log.io.catching("read zip entry size", { try entry.fileURL.resourceValues(forKeys: [.fileSizeKey]) })?.fileSize ?? 0)
            return partial + entrySize + 128
        }
        try JXLDiskSpace.ensureAvailable(requiredBytes: expectedArchiveBytes, at: dir)

        if FileManager.default.fileExists(atPath: destinationURL.path) {
            try FileManager.default.removeItem(at: destinationURL)
        }
        guard FileManager.default.createFile(atPath: destinationURL.path, contents: nil) else {
            try JXLDiskSpace.ensureAvailable(requiredBytes: max(1, expectedArchiveBytes), at: dir)
            throw JXLError(code: "JXL_IO", message: "Could not create archive file.")
        }

        do {
            let outHandle = try FileHandle(forWritingTo: destinationURL)
            defer { try? outHandle.close() }

            var taken = Set<String>()
            let (dosDate, dosTime) = dosTimestamp(for: date)
            var centralSection = Data()
            var writtenOffset: UInt64 = 0
            var entryCount: UInt16 = 0

            for entry in fileEntries {
                guard entryCount < UInt16.max else { break }
                let candidate = nextUniqueArchiveName(entry.name, taken: &taken)

                let (crc, byteCount) = try crc32AndSize(of: entry.fileURL)
                let nameUTF8 = Data(candidate.utf8)
                let entrySpan = UInt64(30 + nameUTF8.count) + UInt64(byteCount)
                guard byteCount <= Int(UInt32.max),
                      writtenOffset + entrySpan <= UInt64(UInt32.max) else {
                    throw JXLError(code: "JXL_SIZE", plain: "The archive exceeds the 4 GB standard ZIP limit.")
                }

                let localOffset = UInt32(writtenOffset)
                let payloadSize = UInt32(byteCount)
                let nameLen = UInt16(nameUTF8.count)

                let localHeader = makeLocalFileHeader(
                    nameUTF8: nameUTF8,
                    nameLen: nameLen,
                    dosTime: dosTime,
                    dosDate: dosDate,
                    crc: crc,
                    payloadSize: payloadSize
                )
                try outHandle.write(contentsOf: localHeader)
                writtenOffset += UInt64(localHeader.count)

                let inHandle = try FileHandle(forReadingFrom: entry.fileURL)
                defer { try? inHandle.close() }
                while true {
                    let chunk: Data? = try autoreleasepool {
                        try inHandle.read(upToCount: 65_536)
                    }
                    guard let chunk, !chunk.isEmpty else { break }
                    try outHandle.write(contentsOf: chunk)
                    writtenOffset += UInt64(chunk.count)
                }

                let centralHeader = makeCentralDirectoryHeader(
                    nameUTF8: nameUTF8,
                    nameLen: nameLen,
                    dosTime: dosTime,
                    dosDate: dosDate,
                    crc: crc,
                    payloadSize: payloadSize,
                    localOffset: localOffset
                )
                centralSection.append(centralHeader)
                entryCount += 1
            }

            let centralOffset = UInt32(writtenOffset)
            let centralSize = UInt32(centralSection.count)
            try outHandle.write(contentsOf: centralSection)

            let endRecord = makeEndOfCentralDirectoryRecord(
                entryCount: entryCount,
                centralSize: centralSize,
                centralOffset: centralOffset
            )
            try outHandle.write(contentsOf: endRecord)
        } catch {
            try? FileManager.default.removeItem(at: destinationURL)
            throw JXLDiskSpace.normalizeWriteError(error)
        }
    }

    public static func encodePNGData(from decoded: JXLDecodedImage) throws -> Data {
        guard let cgImage = decoded.makeCGImage() else {
            throw JXLError(code: "JXL_DECODE", message: "Could not render decoded JPEG XL image as PNG.")
        }
        let out = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(out, UTType.png.identifier as CFString, 1, nil) else {
            throw JXLError(code: "JXL_IO", message: "Could not initialize PNG writer.")
        }
        let is16Bit = decoded.format == "uint16" || decoded.bitDepth > 8
        let props: CFDictionary? = is16Bit
            ? ([kCGImagePropertyDepth: 16] as [CFString: Any] as CFDictionary)
            : nil
        CGImageDestinationAddImage(dest, cgImage, props)
        guard CGImageDestinationFinalize(dest) else {
            throw JXLError(code: "JXL_IO", message: "Could not write PNG output.")
        }
        return embedPNGMetadata(
            into: out as Data,
            exif: decoded.exifBytes,
            xmp: decoded.xmpBytes
        )
    }

    public static func embedPNGMetadata(into pngData: Data, exif: Data?, xmp: Data?) -> Data {
        let validExif = (exif?.count ?? 0) >= 8 ? exif : nil
        let validXMP = (xmp?.isEmpty == false) ? xmp : nil
        guard validExif != nil || validXMP != nil,
              pngData.count >= 20,
              JXLSignature.isPNG(pngData) else {
            return pngData
        }

        func makeChunk(type: String, payload: Data) -> Data {
            var chunk = Data()
            chunk.reserveCapacity(12 + payload.count)
            var lenBE = UInt32(payload.count).bigEndian
            Swift.withUnsafeBytes(of: &lenBE) { chunk.append(contentsOf: $0) }
            let typeBytes = Data(type.utf8)
            var bodyForCRC = Data()
            bodyForCRC.reserveCapacity(4 + payload.count)
            bodyForCRC.append(typeBytes)
            bodyForCRC.append(payload)
            chunk.append(bodyForCRC)
            var crcBE = crc32(bodyForCRC).bigEndian
            Swift.withUnsafeBytes(of: &crcBE) { chunk.append(contentsOf: $0) }
            return chunk
        }

        var injected = Data()
        if let validExif {
            injected.append(makeChunk(type: "eXIf", payload: validExif))
        }
        if let validXMP {
            var itxt = Data("XML:com.adobe.xmp".utf8)
            itxt.append(contentsOf: [0, 0, 0, 0, 0])
            itxt.append(validXMP)
            injected.append(makeChunk(type: "iTXt", payload: itxt))
        }

        var output = Data(pngData.prefix(8))
        output.reserveCapacity(pngData.count + injected.count)
        let xmpPrefix = Data("XML:com.adobe.xmp\0".utf8)
        var offset = 8
        var inserted = false

        while offset + 12 <= pngData.count {
            let b0 = UInt32(pngData[offset])
            let b1 = UInt32(pngData[offset + 1])
            let b2 = UInt32(pngData[offset + 2])
            let b3 = UInt32(pngData[offset + 3])
            let length = Int((b0 << 24) | (b1 << 16) | (b2 << 8) | b3)
            guard length >= 0, offset + 12 + length <= pngData.count else {
                return pngData
            }
            let typeSlice = pngData[(offset + 4)..<(offset + 8)]
            let typeName = String(decoding: typeSlice, as: UTF8.self)
            let chunkEnd = offset + 12 + length
            if typeName == "IDAT" && !inserted {
                output.append(injected)
                inserted = true
            }
            if typeName == "IEND" {
                if !inserted {
                    output.append(injected)
                    inserted = true
                }
                output.append(pngData[offset..<chunkEnd])
                break
            }
            let isDuplicateExif = (typeName == "eXIf" && validExif != nil)
            let isDuplicateXMP = (typeName == "iTXt"
                && validXMP != nil
                && length > xmpPrefix.count
                && pngData[(offset + 8)..<(offset + 8 + xmpPrefix.count)] == xmpPrefix)
            if !isDuplicateExif && !isDuplicateXMP {
                output.append(pngData[offset..<chunkEnd])
            }
            offset = chunkEnd
        }

        return inserted ? output : pngData
    }

    private static func nextUniqueArchiveName(_ rawName: String, taken: inout Set<String>) -> String {
        let clean = JXLSharedContainer.sanitizeFilename(rawName)
        let ext = (clean as NSString).pathExtension
        let rawStem = (clean as NSString).deletingPathExtension
        let stem = rawStem.isEmpty ? "Image" : rawStem
        let dotExt = ext.isEmpty ? ".jxl" : ".\(ext)"
        var candidate = "\(stem)\(dotExt)"
        var suffix = 2
        while taken.contains(candidate.lowercased()) {
            candidate = "\(stem)-\(suffix)\(dotExt)"
            suffix += 1
        }
        taken.insert(candidate.lowercased())
        return candidate
    }

    private static func makeLocalFileHeader(
        nameUTF8: Data,
        nameLen: UInt16,
        dosTime: UInt16,
        dosDate: UInt16,
        crc: UInt32,
        payloadSize: UInt32
    ) -> Data {
        var header = Data()
        header.reserveCapacity(30 + nameUTF8.count)
        header.appendUInt32LE(0x04034B50)
        header.appendUInt16LE(20)
        header.appendUInt16LE(0x0800)
        header.appendUInt16LE(0)
        header.appendUInt16LE(dosTime)
        header.appendUInt16LE(dosDate)
        header.appendUInt32LE(crc)
        header.appendUInt32LE(payloadSize)
        header.appendUInt32LE(payloadSize)
        header.appendUInt16LE(nameLen)
        header.appendUInt16LE(0)
        header.append(nameUTF8)
        return header
    }

    private static func makeCentralDirectoryHeader(
        nameUTF8: Data,
        nameLen: UInt16,
        dosTime: UInt16,
        dosDate: UInt16,
        crc: UInt32,
        payloadSize: UInt32,
        localOffset: UInt32
    ) -> Data {
        var header = Data()
        header.reserveCapacity(46 + nameUTF8.count)
        header.appendUInt32LE(0x02014B50)
        header.appendUInt16LE(20)
        header.appendUInt16LE(20)
        header.appendUInt16LE(0x0800)
        header.appendUInt16LE(0)
        header.appendUInt16LE(dosTime)
        header.appendUInt16LE(dosDate)
        header.appendUInt32LE(crc)
        header.appendUInt32LE(payloadSize)
        header.appendUInt32LE(payloadSize)
        header.appendUInt16LE(nameLen)
        header.appendUInt16LE(0)
        header.appendUInt16LE(0)
        header.appendUInt16LE(0)
        header.appendUInt16LE(0)
        header.appendUInt32LE(0)
        header.appendUInt32LE(localOffset)
        header.append(nameUTF8)
        return header
    }

    private static func makeEndOfCentralDirectoryRecord(
        entryCount: UInt16,
        centralSize: UInt32,
        centralOffset: UInt32
    ) -> Data {
        var record = Data()
        record.reserveCapacity(22)
        record.appendUInt32LE(0x06054B50)
        record.appendUInt16LE(0)
        record.appendUInt16LE(0)
        record.appendUInt16LE(entryCount)
        record.appendUInt16LE(entryCount)
        record.appendUInt32LE(centralSize)
        record.appendUInt32LE(centralOffset)
        record.appendUInt16LE(0)
        return record
    }

    private static func dosTimestamp(for date: Date) -> (date: UInt16, time: UInt16) {
        let cal = Calendar(identifier: .gregorian)
        let comps = cal.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
        let year = UInt16(max(1980, min(2107, comps.year ?? 2026)) - 1980)
        let month = UInt16(max(1, min(12, comps.month ?? 1)))
        let day = UInt16(max(1, min(31, comps.day ?? 1)))
        let hour = UInt16(max(0, min(23, comps.hour ?? 0)))
        let minute = UInt16(max(0, min(59, comps.minute ?? 0)))
        let second = UInt16(max(0, min(59, comps.second ?? 0)) / 2)
        let dosDate = (year << 9) | (month << 5) | day
        let dosTime = (hour << 11) | (minute << 5) | second
        return (dosDate, dosTime)
    }
}

private extension Data {
    mutating func appendUInt16LE(_ value: UInt16) {
        var le = value.littleEndian
        Swift.withUnsafeBytes(of: &le) { append(contentsOf: $0) }
    }

    mutating func appendUInt32LE(_ value: UInt32) {
        var le = value.littleEndian
        Swift.withUnsafeBytes(of: &le) { append(contentsOf: $0) }
    }
}
