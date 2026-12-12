// SPDX-License-Identifier: MIT
// Uncompressed stored ZIP writer (`rapier-jxl.zip`, matching the web converter's `zipSeries`) and
// lossless 8/16-bit PNG encoder for `.jxl` convert-back when no carried JPEG stream is present.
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
            let clean = JXLSharedContainer.sanitizeFilename(entry.name)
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
            resolved.append((candidate, entry.data))
        }
        return resolved
    }

    /// Builds a standard stored (method 0) ZIP archive from completed results without recompressing JXL data.
    public static func buildZip(entries: [Entry], date: Date = Date()) throws -> Data {
        guard !entries.isEmpty else {
            throw JXLError(code: "JXL_INPUT", message: "No converted files are ready to export.")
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
                throw JXLError(code: "JXL_SIZE", message: "The archive exceeds the 4 GB standard ZIP limit.")
            }

            let localOffset = UInt32(localSection.count)
            let payloadSize = UInt32(payload.count)
            let nameLen = UInt16(nameUTF8.count)

            // Local file header (30 bytes + filename)
            var localHeader = Data()
            localHeader.reserveCapacity(30 + nameUTF8.count)
            localHeader.appendUInt32LE(0x04034B50)
            localHeader.appendUInt16LE(20)       // version needed (2.0)
            localHeader.appendUInt16LE(0x0800)   // UTF-8 filename flag
            localHeader.appendUInt16LE(0)        // compression method 0 (stored)
            localHeader.appendUInt16LE(dosTime)
            localHeader.appendUInt16LE(dosDate)
            localHeader.appendUInt32LE(crc)
            localHeader.appendUInt32LE(payloadSize)
            localHeader.appendUInt32LE(payloadSize)
            localHeader.appendUInt16LE(nameLen)
            localHeader.appendUInt16LE(0)
            localHeader.append(nameUTF8)

            localSection.append(localHeader)
            localSection.append(payload)

            // Central directory header (46 bytes + filename)
            var centralHeader = Data()
            centralHeader.reserveCapacity(46 + nameUTF8.count)
            centralHeader.appendUInt32LE(0x02014B50)
            centralHeader.appendUInt16LE(20)     // version made by
            centralHeader.appendUInt16LE(20)     // version needed
            centralHeader.appendUInt16LE(0x0800) // UTF-8 flag
            centralHeader.appendUInt16LE(0)      // stored
            centralHeader.appendUInt16LE(dosTime)
            centralHeader.appendUInt16LE(dosDate)
            centralHeader.appendUInt32LE(crc)
            centralHeader.appendUInt32LE(payloadSize)
            centralHeader.appendUInt32LE(payloadSize)
            centralHeader.appendUInt16LE(nameLen)
            centralHeader.appendUInt16LE(0)      // extra len
            centralHeader.appendUInt16LE(0)      // comment len
            centralHeader.appendUInt16LE(0)      // disk number
            centralHeader.appendUInt16LE(0)      // internal attrs
            centralHeader.appendUInt32LE(0)      // external attrs
            centralHeader.appendUInt32LE(localOffset)
            centralHeader.append(nameUTF8)

            centralSection.append(centralHeader)
            entryCount += 1
        }

        let centralOffset = UInt32(localSection.count)
        let centralSize = UInt32(centralSection.count)

        var endRecord = Data()
        endRecord.reserveCapacity(22)
        endRecord.appendUInt32LE(0x06054B50)
        endRecord.appendUInt16LE(0)
        endRecord.appendUInt16LE(0)
        endRecord.appendUInt16LE(entryCount)
        endRecord.appendUInt16LE(entryCount)
        endRecord.appendUInt32LE(centralSize)
        endRecord.appendUInt32LE(centralOffset)
        endRecord.appendUInt16LE(0)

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

    /// Streams completed files directly from disk into a stored (method 0) ZIP file in 64 KB chunks
    /// so exporting 100+ photos uses O(1) memory instead of holding multiple copies of the batch in RAM.
    public static func writeZipFile(fileEntries: [FileEntry], to destinationURL: URL, date: Date = Date()) throws {
        guard !fileEntries.isEmpty else {
            throw JXLError(code: "JXL_INPUT", message: "No converted files are ready to export.")
        }
        let dir = destinationURL.deletingLastPathComponent()
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        } catch {
            throw JXLDiskSpace.normalizeWriteError(error)
        }
        let expectedArchiveBytes = fileEntries.reduce(Int64(22)) { partial, entry in
            let entrySize = Int64((try? entry.fileURL.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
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
                let clean = JXLSharedContainer.sanitizeFilename(entry.name)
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

                let (crc, byteCount) = try crc32AndSize(of: entry.fileURL)
                let nameUTF8 = Data(candidate.utf8)
                let entrySpan = UInt64(30 + nameUTF8.count) + UInt64(byteCount)
                guard byteCount <= Int(UInt32.max),
                      writtenOffset + entrySpan <= UInt64(UInt32.max) else {
                    throw JXLError(code: "JXL_SIZE", message: "The archive exceeds the 4 GB standard ZIP limit.")
                }

                let localOffset = UInt32(writtenOffset)
                let payloadSize = UInt32(byteCount)
                let nameLen = UInt16(nameUTF8.count)

                var localHeader = Data()
                localHeader.reserveCapacity(30 + nameUTF8.count)
                localHeader.appendUInt32LE(0x04034B50)
                localHeader.appendUInt16LE(20)
                localHeader.appendUInt16LE(0x0800)
                localHeader.appendUInt16LE(0)
                localHeader.appendUInt16LE(dosTime)
                localHeader.appendUInt16LE(dosDate)
                localHeader.appendUInt32LE(crc)
                localHeader.appendUInt32LE(payloadSize)
                localHeader.appendUInt32LE(payloadSize)
                localHeader.appendUInt16LE(nameLen)
                localHeader.appendUInt16LE(0)
                localHeader.append(nameUTF8)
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

                var centralHeader = Data()
                centralHeader.reserveCapacity(46 + nameUTF8.count)
                centralHeader.appendUInt32LE(0x02014B50)
                centralHeader.appendUInt16LE(20)
                centralHeader.appendUInt16LE(20)
                centralHeader.appendUInt16LE(0x0800)
                centralHeader.appendUInt16LE(0)
                centralHeader.appendUInt16LE(dosTime)
                centralHeader.appendUInt16LE(dosDate)
                centralHeader.appendUInt32LE(crc)
                centralHeader.appendUInt32LE(payloadSize)
                centralHeader.appendUInt32LE(payloadSize)
                centralHeader.appendUInt16LE(nameLen)
                centralHeader.appendUInt16LE(0)
                centralHeader.appendUInt16LE(0)
                centralHeader.appendUInt16LE(0)
                centralHeader.appendUInt16LE(0)
                centralHeader.appendUInt32LE(0)
                centralHeader.appendUInt32LE(localOffset)
                centralHeader.append(nameUTF8)
                centralSection.append(centralHeader)
                entryCount += 1
            }

            let centralOffset = UInt32(writtenOffset)
            let centralSize = UInt32(centralSection.count)
            try outHandle.write(contentsOf: centralSection)

            var endRecord = Data()
            endRecord.reserveCapacity(22)
            endRecord.appendUInt32LE(0x06054B50)
            endRecord.appendUInt16LE(0)
            endRecord.appendUInt16LE(0)
            endRecord.appendUInt16LE(entryCount)
            endRecord.appendUInt16LE(entryCount)
            endRecord.appendUInt32LE(centralSize)
            endRecord.appendUInt32LE(centralOffset)
            endRecord.appendUInt16LE(0)
            try outHandle.write(contentsOf: endRecord)
        } catch {
            try? FileManager.default.removeItem(at: destinationURL)
            throw JXLDiskSpace.normalizeWriteError(error)
        }
    }

    /// Encodes a decoded JPEG XL image to lossless PNG preserving 8/16-bit depth and color profile.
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
        return out as Data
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
