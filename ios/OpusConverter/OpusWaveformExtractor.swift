import AVFAudio
import Foundation

/// Extracts a bounded, audio-only amplitude envelope for the Trim timeline and File hero waveform.
/// Reads sparse slices directly from `OpusFileStore` for uncompressed WAV files (usually under 2 ms),
/// and falls back to bounded sparse `AVAudioFile` reads for CoreAudio-supported audio formats.
/// Never decodes video frames or loads whole files into memory.
enum OpusWaveformExtractor {
    static let defaultBarCount = 72
    static let maxSeekWallSeconds: TimeInterval = 2.5
    private static let wavFramesPerBucket = 256
    private static let audioFileFramesPerBucket: AVAudioFrameCount = 512
    private static let maxPreambleBytes: Int64 = 16 * 1024 * 1024
    private static let maxPreambleChunks = 64

    static func extractPeaks(
        token: String,
        fileStore: OpusFileStore,
        fileURL: URL,
        securityScoped: Bool,
        barCount: Int = defaultBarCount
    ) async -> [Float] {
        let clampedCount = max(16, min(128, barCount))
        return await Task.detached(priority: .utility) {
            if Task.isCancelled { return [] }
            if let wavPeaks = extractWavPeaks(token: token, fileStore: fileStore, barCount: clampedCount) {
                return wavPeaks
            }
            if Task.isCancelled { return [] }
            if !token.isEmpty {
                return fileStore.withImportLease(token: token, { leasedURL in
                    extractAudioFilePeaks(url: leasedURL, securityScoped: false, barCount: clampedCount) ?? []
                }) ?? []
            }
            return extractAudioFilePeaks(url: fileURL, securityScoped: securityScoped, barCount: clampedCount) ?? []
        }.value
    }

    /// Parses a standard RIFF/WAVE header via bounded `OpusFileStore` range reads and samples sparse PCM windows.
    static func extractWavPeaks(
        token: String,
        fileStore: OpusFileStore,
        barCount: Int
    ) -> [Float]? {
        guard let head = try? fileStore.readImportWindow(token: token, start: 0, end: 65_536) else {
            return nil
        }
        let header = head.data
        let totalFileSize = head.totalSize
        guard header.count >= 44 else { return nil }
        let isRf64 = matchesASCII(header, offset: 0, text: "RF64")
        let isRiffOrRf64 = matchesASCII(header, offset: 0, text: "RIFF") || isRf64
        guard isRiffOrRf64,
              matchesASCII(header, offset: 8, text: "WAVE") else {
            return nil
        }

        var audioFormat: UInt16 = 0
        var channels: Int = 0
        var bitsPerSample: Int = 0
        var rf64DataSize: Int64?
        var dataOffset: Int64 = -1
        var dataSize: Int64 = 0

        let preambleLimit = min(totalFileSize, maxPreambleBytes)
        var fileCursor: Int64 = 12
        var visitedChunks = 0
        while visitedChunks < maxPreambleChunks, fileCursor + 8 <= preambleLimit {
            let inspectEnd = min(totalFileSize, fileCursor + 48)
            let chunkBuf: Data
            let localOffset: Int
            if inspectEnd <= Int64(header.count) {
                chunkBuf = header
                localOffset = Int(fileCursor)
            } else {
                guard let hop = try? fileStore.readImportWindow(token: token, start: fileCursor, end: inspectEnd),
                      hop.data.count >= 8 else {
                    break
                }
                chunkBuf = hop.data
                localOffset = 0
            }

            let rawChunkSize = readUInt32LE(chunkBuf, offset: localOffset + 4)
            if isRf64,
               matchesASCII(chunkBuf, offset: localOffset, text: "ds64"),
               rawChunkSize >= 28,
               localOffset + 24 <= chunkBuf.count {
                let rawData64 = readUInt64LE(chunkBuf, offset: localOffset + 16)
                if rawData64 > 0, rawData64 <= UInt64(Int64.max) {
                    rf64DataSize = Int64(rawData64)
                }
            } else if matchesASCII(chunkBuf, offset: localOffset, text: "fmt "),
                      rawChunkSize >= 16,
                      localOffset + 24 <= chunkBuf.count {
                audioFormat = readUInt16LE(chunkBuf, offset: localOffset + 8)
                channels = Int(readUInt16LE(chunkBuf, offset: localOffset + 10))
                bitsPerSample = Int(readUInt16LE(chunkBuf, offset: localOffset + 22))
                if audioFormat == 0xFFFE, rawChunkSize >= 40, localOffset + 40 <= chunkBuf.count {
                    audioFormat = readUInt16LE(chunkBuf, offset: localOffset + 32)
                }
            } else if matchesASCII(chunkBuf, offset: localOffset, text: "data") {
                dataOffset = fileCursor + 8
                let remaining = max(0, totalFileSize - dataOffset)
                if isRf64, rawChunkSize == UInt32.max, let rf64DataSize {
                    dataSize = min(rf64DataSize, remaining)
                } else if rawChunkSize == 0 || rawChunkSize == UInt32.max {
                    dataSize = remaining
                } else {
                    dataSize = min(Int64(rawChunkSize), remaining)
                }
                break
            }

            if rawChunkSize == UInt32.max {
                break
            }
            let chunkLen = Int64(rawChunkSize)
            let padded = chunkLen + (chunkLen & 1)
            let next = fileCursor + 8 + padded
            if next <= fileCursor { break }
            fileCursor = next
            visitedChunks += 1
        }

        let isPCM = audioFormat == 1 && (bitsPerSample == 8 || bitsPerSample == 16 || bitsPerSample == 24 || bitsPerSample == 32)
        let isFloat = audioFormat == 3 && bitsPerSample == 32
        guard (isPCM || isFloat), channels >= 1, channels <= 8, dataOffset >= 0 else {
            return nil
        }

        let sampleWidth = bitsPerSample / 8
        let frameWidth = sampleWidth * channels
        guard frameWidth > 0 else { return nil }
        let totalFrames = dataSize / Int64(frameWidth)
        guard totalFrames >= Int64(barCount) else { return nil }

        var rawPeaks = [Float](repeating: 0, count: barCount)
        let framesPerBucket = Double(totalFrames) / Double(barCount)

        for bucket in 0..<barCount {
            if Task.isCancelled { return nil }
            let bucketStartFrame = Int64(Double(bucket) * framesPerBucket)
            let bucketEndFrame = Int64(Double(bucket + 1) * framesPerBucket)
            let availableFrames = max(1, bucketEndFrame - bucketStartFrame)
            let readFrames = Int(min(Int64(wavFramesPerBucket), availableFrames))
            let midOffset = max(0, (availableFrames - Int64(readFrames)) / 2)
            let startOffset = dataOffset + (bucketStartFrame + midOffset) * Int64(frameWidth)
            let endOffset = startOffset + Int64(readFrames * frameWidth)

            guard let window = try? fileStore.readImportWindow(token: token, start: startOffset, end: endOffset),
                  window.data.count >= frameWidth else {
                continue
            }
            rawPeaks[bucket] = measurePCMEnergy(
                data: window.data,
                frameWidth: frameWidth,
                channels: channels,
                bitsPerSample: bitsPerSample,
                isFloat: isFloat
            )
        }

        return normalizePeaks(rawPeaks)
    }

    private static func extractAudioFilePeaks(
        url: URL,
        securityScoped: Bool,
        barCount: Int
    ) -> [Float]? {
        let scoped = securityScoped ? url.startAccessingSecurityScopedResource() : false
        defer {
            if scoped { url.stopAccessingSecurityScopedResource() }
        }
        let openedFile = (try? AVAudioFile(forReading: url, commonFormat: .pcmFormatFloat32, interleaved: false))
            ?? (try? AVAudioFile(forReading: url))
        guard let audioFile = openedFile else {
            return nil
        }
        let totalFrames = audioFile.length
        guard totalFrames >= Int64(barCount) else { return nil }
        let format = audioFile.processingFormat
        guard format.channelCount >= 1,
              format.channelCount <= 32,
              format.commonFormat == .pcmFormatFloat32,
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: audioFileFramesPerBucket) else {
            return nil
        }

        var rawPeaks = [Float](repeating: 0, count: barCount)
        let framesPerBucket = Double(totalFrames) / Double(barCount)
        guard framesPerBucket.isFinite, framesPerBucket > 0 else { return nil }
        let deadline = ProcessInfo.processInfo.systemUptime + maxSeekWallSeconds

        for bucket in 0..<barCount {
            if Task.isCancelled { return nil }
            if ProcessInfo.processInfo.systemUptime >= deadline {
                return nil
            }
            let startFrame = Int64(Double(bucket) * framesPerBucket)
            let endFrame = Int64(Double(bucket + 1) * framesPerBucket)
            let span = max(1, endFrame - startFrame)
            let toRead = AVAudioFrameCount(min(Int64(audioFileFramesPerBucket), span))
            audioFile.framePosition = startFrame
            buffer.frameLength = 0
            do {
                try audioFile.read(into: buffer, frameCount: toRead)
            } catch {
                continue
            }
            guard let energy = measureFloatPCMBufferEnergy(buffer) else { continue }
            rawPeaks[bucket] = energy
        }

        return normalizePeaks(rawPeaks)
    }

    static func measureFloatPCMBufferEnergy(_ buffer: AVAudioPCMBuffer) -> Float? {
        let readCount = Int(buffer.frameLength)
        let format = buffer.format
        let channelCount = Int(format.channelCount)
        guard readCount > 0,
              channelCount >= 1,
              channelCount <= 32,
              format.commonFormat == .pcmFormatFloat32,
              let channelData = buffer.floatChannelData else {
            return nil
        }
        var sumSq: Double = 0
        var maxAbs: Float = 0
        if format.isInterleaved {
            let interleaved = channelData[0]
            let totalSamples = readCount * channelCount
            for idx in 0..<totalSamples {
                let s = interleaved[idx]
                guard s.isFinite else { continue }
                let a = abs(s)
                if a > maxAbs { maxAbs = a }
                sumSq += Double(s * s)
            }
        } else {
            for ch in 0..<channelCount {
                let samples = channelData[ch]
                for idx in 0..<readCount {
                    let s = samples[idx]
                    guard s.isFinite else { continue }
                    let a = abs(s)
                    if a > maxAbs { maxAbs = a }
                    sumSq += Double(s * s)
                }
            }
        }
        let rms = Float(sqrt(sumSq / Double(readCount * channelCount)))
        return rms * 0.72 + maxAbs * 0.28
    }

    private static func measurePCMEnergy(
        data: Data,
        frameWidth: Int,
        channels: Int,
        bitsPerSample: Int,
        isFloat: Bool
    ) -> Float {
        let frameCount = data.count / frameWidth
        guard frameCount > 0 else { return 0 }
        let sampleWidth = bitsPerSample / 8
        var sumSq: Double = 0
        var maxAbs: Float = 0

        data.withUnsafeBytes { raw in
            guard let base = raw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
            for frame in 0..<frameCount {
                let frameBase = frame * frameWidth
                for ch in 0..<channels {
                    let pos = frameBase + ch * sampleWidth
                    let normalized: Float
                    if isFloat {
                        let bits = readUInt32LEPtr(base, offset: pos)
                        let f = Float(bitPattern: bits)
                        normalized = f.isFinite ? max(-1, min(1, f)) : 0
                    } else if bitsPerSample == 16 {
                        let signed = Int16(bitPattern: readUInt16LEPtr(base, offset: pos))
                        normalized = Float(signed) / 32_768.0
                    } else if bitsPerSample == 24 {
                        let signed = readInt24LEPtr(base, offset: pos)
                        normalized = Float(signed) / 8_388_608.0
                    } else if bitsPerSample == 32 {
                        let raw32 = readUInt32LEPtr(base, offset: pos)
                        normalized = Float(Int32(bitPattern: raw32)) / 2_147_483_648.0
                    } else {
                        normalized = (Float(base[pos]) - 128.0) / 128.0
                    }
                    let a = abs(normalized)
                    if a > maxAbs { maxAbs = a }
                    sumSq += Double(normalized * normalized)
                }
            }
        }
        let rms = Float(sqrt(sumSq / Double(frameCount * channels)))
        return rms * 0.72 + maxAbs * 0.28
    }

    static func normalizePeaks(_ raw: [Float]) -> [Float] {
        guard !raw.isEmpty else { return [] }
        let peak = raw.max() ?? 0
        guard peak > 0.0001 else {
            return [Float](repeating: 0.12, count: raw.count)
        }
        return raw.map { value in
            let ratio = max(0, min(1, value / peak))
            let shaped = powf(ratio, 0.62)
            return max(0.08, min(1.0, shaped))
        }
    }

    private static func matchesASCII(_ data: Data, offset: Int, text: StaticString) -> Bool {
        let len = text.utf8CodeUnitCount
        guard offset >= 0, offset + len <= data.count else { return false }
        return text.withUTF8Buffer { buf in
            for i in 0..<len where data[offset + i] != buf[i] {
                return false
            }
            return true
        }
    }

    private static func readUInt16LEPtr(_ base: UnsafePointer<UInt8>, offset: Int) -> UInt16 {
        let b0: UInt16 = UInt16(base[offset])
        let b1: UInt16 = UInt16(base[offset + 1]) << 8
        return b0 | b1
    }

    private static func readInt24LEPtr(_ base: UnsafePointer<UInt8>, offset: Int) -> Int32 {
        let b0: Int32 = Int32(base[offset])
        let b1: Int32 = Int32(base[offset + 1]) << 8
        let b2: Int32 = Int32(base[offset + 2]) << 16
        let combined: Int32 = b0 | b1 | b2
        return (combined & 0x800000) != 0 ? (combined | ~0xFFFFFF) : combined
    }

    private static func readUInt32LEPtr(_ base: UnsafePointer<UInt8>, offset: Int) -> UInt32 {
        let b0: UInt32 = UInt32(base[offset])
        let b1: UInt32 = UInt32(base[offset + 1]) << 8
        let b2: UInt32 = UInt32(base[offset + 2]) << 16
        let b3: UInt32 = UInt32(base[offset + 3]) << 24
        let lo: UInt32 = b0 | b1
        let hi: UInt32 = b2 | b3
        return lo | hi
    }

    private static func readUInt16LE(_ data: Data, offset: Int) -> UInt16 {
        let b0: UInt16 = UInt16(data[offset])
        let b1: UInt16 = UInt16(data[offset + 1]) << 8
        return b0 | b1
    }

    private static func readUInt32LE(_ data: Data, offset: Int) -> UInt32 {
        let b0: UInt32 = UInt32(data[offset])
        let b1: UInt32 = UInt32(data[offset + 1]) << 8
        let b2: UInt32 = UInt32(data[offset + 2]) << 16
        let b3: UInt32 = UInt32(data[offset + 3]) << 24
        let lo: UInt32 = b0 | b1
        let hi: UInt32 = b2 | b3
        return lo | hi
    }

    private static func readUInt64LE(_ data: Data, offset: Int) -> UInt64 {
        let lo: UInt64 = UInt64(readUInt32LE(data, offset: offset))
        let hi: UInt64 = UInt64(readUInt32LE(data, offset: offset + 4)) << 32
        return lo | hi
    }
}
