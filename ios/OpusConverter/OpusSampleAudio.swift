#if DEBUG
import Foundation

enum OpusSampleAudio {
    static func write(seconds: Int = 24) -> URL? {
        if seconds > 300 { return writeSilence(seconds: seconds) }
        let rate = 48_000, channels = 2
        let clampedSeconds = max(1, min(300, seconds))
        let bytesPerSecond = rate * channels * 2
        let pcmByteCount = clampedSeconds * bytesPerSecond
        var wav = Data(count: 44 + pcmByteCount)
        let n0 = 2.0 * .pi * 220.0 / Double(rate)
        let n1 = 2.0 * .pi * 277.18 / Double(rate)
        let n2 = 2.0 * .pi * 329.63 / Double(rate)
        let n3 = 2.0 * .pi * 440.0 / Double(rate)

        var baseLeft = [Double](repeating: 0, count: rate)
        var baseRight = [Double](repeating: 0, count: rate)
        for i in 0..<rate {
            let fi = Double(i)
            let w0 = sin(n0 * fi) * 0.18
            let w1 = sin(n1 * fi) * 0.15
            let w2 = sin(n2 * fi) * 0.12
            let w3 = sin(n3 * fi) * 0.09
            baseLeft[i] = (w0 + w2) + 0.6 * (w1 + w3)
            baseRight[i] = 0.6 * (w0 + w2) + (w1 + w3)
        }

        let swellLevels: [Double] = [0.44, 0.58, 0.74, 0.90, 1.00, 0.88, 0.68, 0.52, 0.70, 0.94, 0.62]
        let prebuiltChunks: [Data] = swellLevels.map { gain in
            var chunk = Data(count: bytesPerSecond)
            chunk.withUnsafeMutableBytes { raw in
                guard let dst = raw.baseAddress?.bindMemory(to: Int16.self, capacity: rate * channels) else { return }
                let scale = gain * 26_000.0
                for i in 0..<rate {
                    dst[i * 2] = Int16(max(-1.0, min(1.0, baseLeft[i])) * scale).littleEndian
                    dst[i * 2 + 1] = Int16(max(-1.0, min(1.0, baseRight[i])) * scale).littleEndian
                }
            }
            return chunk
        }

        wav.withUnsafeMutableBytes { raw in
            guard let base = raw.baseAddress else { return }
            func putASCII(_ offset: Int, _ text: StaticString) {
                text.withUTF8Buffer { buf in
                    guard let src = buf.baseAddress else { return }
                    base.advanced(by: offset).copyMemory(from: src, byteCount: buf.count)
                }
            }
            func putU32(_ offset: Int, _ value: UInt32) {
                var le = value.littleEndian
                withUnsafeBytes(of: &le) { src in
                    guard let ptr = src.baseAddress else { return }
                    base.advanced(by: offset).copyMemory(from: ptr, byteCount: 4)
                }
            }
            func putU16(_ offset: Int, _ value: UInt16) {
                var le = value.littleEndian
                withUnsafeBytes(of: &le) { src in
                    guard let ptr = src.baseAddress else { return }
                    base.advanced(by: offset).copyMemory(from: ptr, byteCount: 2)
                }
            }
            putASCII(0, "RIFF")
            putU32(4, UInt32(36 + pcmByteCount))
            putASCII(8, "WAVEfmt ")
            putU32(16, 16)
            putU16(20, 1)
            putU16(22, UInt16(channels))
            putU32(24, UInt32(rate))
            putU32(28, UInt32(bytesPerSecond))
            putU16(32, UInt16(channels * 2))
            putU16(34, 16)
            putASCII(36, "data")
            putU32(40, UInt32(pcmByteCount))

            for s in 0..<clampedSeconds {
                let dst = base.advanced(by: 44 + s * bytesPerSecond)
                let chunkIndex: Int
                if s == 0 || s + 1 == clampedSeconds {
                    chunkIndex = prebuiltChunks.count - 1
                } else {
                    chunkIndex = s % prebuiltChunks.count
                }
                prebuiltChunks[chunkIndex].withUnsafeBytes { src in
                    guard let ptr = src.baseAddress else { return }
                    dst.copyMemory(from: ptr, byteCount: bytesPerSecond)
                }
            }
        }
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("sample-\(UUID().uuidString).wav")
        do { try wav.write(to: url); return url } catch { return nil }
    }

    private static func writeSilence(seconds: Int) -> URL? {
        let bytes = seconds * 16_000
        var header = Data()
        func put<T: FixedWidthInteger>(_ value: T) { withUnsafeBytes(of: value.littleEndian) { header.append(contentsOf: $0) } }
        header.append(contentsOf: "RIFF".utf8); put(UInt32(36 + bytes)); header.append(contentsOf: "WAVEfmt ".utf8)
        put(UInt32(16)); put(UInt16(1)); put(UInt16(1)); put(UInt32(8_000)); put(UInt32(16_000)); put(UInt16(2)); put(UInt16(16))
        header.append(contentsOf: "data".utf8); put(UInt32(bytes))
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("sample-\(UUID().uuidString).wav")
        do {
            try header.write(to: url)
            let file = try FileHandle(forWritingTo: url)
            try file.truncate(atOffset: UInt64(44 + bytes))
            try file.close()
            return url
        } catch { return nil }
    }

    static func writeVideo() -> URL? {
        let movHeaderBase64 =
            "AAAAFGZ0eXBxdCAgAAACAHF0ICAAAARbbW9vdgAAAGxtdmhkAAAAAOc50gDnOdIAAADhAAABwgAAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwAAAhR0cmFrAAAAXHRraGQAAAAD5znSAOc50gAAAAABAAAAAAABwgAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAABAAAAAQAAAAAAGwbWRpYQAAACBtZGhkAAAAAOc50gDnOdIAAADhAAABwgBVxAAAAAAAN2hkbHIAAAAAbWhscnZpZGUAAAAAAAAAAAAAAAAWTWVkaWFidW5ueVZpZGVvSGFuZGxlcgAAAVFtaW5mAAAAFHZtaGQAAAABAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAAERc3RibAAAAKlzdHNkAAAAAAAAAAEAAACZYXZjMQAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAQABAASAAAAEgAAAAAAAAAAQpNZWRpYWJ1bm55AAAAAAAAAAAAAAAAAAAAAAAAAAAAABj//wAAAC9hdmNDAULACv/hABdnQsAK2Q+IiIQAAAMABAAAAwDIPEiZIAEABWjLg8sgAAAAFGJ0cnQAAAAAAAAAUAAAACgAAAAYc3R0cwAAAAAAAAABAAAAAQABwgAAAAAcc3RzYwAAAAAAAAABAAAAAQAAAAEAAAABAAAAGHN0c3oAAAAAAAAAAAAAAAEAAAAKAAAAFHN0Y28AAAAAAAAAAQAABHcAAAHTdHJhawAAAFx0a2hkAAAAA+c50gDnOdIAAAAAAgAAAAAAAcIAAAAAAAAAAAAAAAABAQAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAABb21kaWEAAAAgbWRoZAAAAADnOdIA5znSAAAAu4AAAXcAVcQAAAAAADdoZGxyAAAAAG1obHJzb3VuAAAAAAAAAAAAAAAAFk1lZGlhYnVubnlTb3VuZEhhbmRsZXIAAAEQbWluZgAAABBzbWhkAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAADUc3RibAAAAFhzdHNkAAAAAAAAAAEAAABIc293dAAAAAAAAAABAAEAAAAAAAAAAgAQAAAAALuAAAAAAAABAAAAAgAAAAQAAAACAAAAFGJ0cnQAAAAAABgAAAAXcAAAAAAYc3R0cwAAAAAAAAABAAF3AAAAAAEAAAAoc3RzYwAAAAAAAAACAAAAAQAAYAAAAAABAAAABAAAVwAAAAABAAAAFHN0c3oAAAAAAAAABAABdwAAAAAgc3RjbwAAAAAAAAAEAAAEgQABhIEAAwSBAASEgQAF3BJtZGF0AAAABmWIhAAz/w=="
        guard let prefix = Data(base64Encoded: movHeaderBase64) else { return nil }
        let sampleCount = 192_000
        var pcm = Data(count: sampleCount * 2)
        pcm.withUnsafeMutableBytes { raw in
            guard let samples = raw.baseAddress?.bindMemory(to: Int16.self, capacity: sampleCount) else { return }
            let angular = 2.0 * .pi * 440.0 / 48_000.0
            for i in 0..<sampleCount {
                samples[i] = Int16(sin(angular * Double(i)) * 12_000.0).littleEndian
            }
        }
        var mov = Data()
        mov.reserveCapacity(prefix.count + pcm.count)
        mov.append(prefix)
        mov.append(pcm)
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("sample-video-\(UUID().uuidString).mov")
        do {
            try mov.write(to: url)
            return url
        } catch {
            return nil
        }
    }
}
#endif
