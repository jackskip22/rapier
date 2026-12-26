// SPDX-License-Identifier: MIT
import AVFoundation
import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import ImageIO
import Observation
import Photos
import PhotosUI
import SwiftUI
import Synchronization
import UIKit
import UniformTypeIdentifiers

public enum JXLMakerMediaReader {
    public struct ImportedSequence: Sendable {
        public let frames: [JXLMakerFrame]
        public let sourceKind: JXLMakerSourceKind
        public let loops: Int?
        public let note: String
    }

    public static func inspectVideoCandidate(
        at url: URL,
        fileSize: Int,
        route explicitRoute: JXLVideoContainerRoute? = nil,
        engine: JXLEngineProtocol = JXLEngine.shared
    ) async throws -> JXLVideoClipCandidate {
        guard let route = explicitRoute ?? JXLVideoContainerRouter.classify(fileAt: url) else {
            throw JXLError(code: "JXL_INPUT", plain: "This video cannot be played.")
        }
        switch route {
        case .avFoundation:
            let asset = AVURLAsset(url: url)
            let videoTracks = try await asset.loadTracks(withMediaType: .video)
            guard let track = videoTracks.first else {
                throw JXLError(code: "JXL_INPUT", plain: "This file has no picture.")
            }
            let durationTime = CMTimeMinimum(try await asset.load(.duration), try await track.load(.timeRange).end)
            let seconds = max(0.1, CMTimeGetSeconds(durationTime).isFinite ? CMTimeGetSeconds(durationTime) : 1.0)
            let naturalSize = try await track.load(.naturalSize)
            let preferredTransform = try await track.load(.preferredTransform)
            let transformed = naturalSize.applying(preferredTransform)
            let width = max(2, Int(abs(transformed.width).rounded()))
            let height = max(2, Int(abs(transformed.height).rounded()))
            let audioTracks = await Log.engine.catchingAsync("load video audio tracks", { try await asset.loadTracks(withMediaType: .audio) }) ?? []
            let poster: UIImage? = await {
                let generator = AVAssetImageGenerator(asset: asset)
                generator.appliesPreferredTrackTransform = true
                generator.maximumSize = CGSize(width: 640, height: 640)
                if let rendered = await Log.engine.catchingAsync("generate video poster frame", { try await generator.image(at: .zero) }) {
                    return UIImage(cgImage: rendered.image)
                }
                return nil
            }()
            return JXLVideoClipCandidate(
                url: url,
                filename: url.lastPathComponent,
                fileSize: fileSize,
                naturalWidth: width,
                naturalHeight: height,
                durationSeconds: seconds,
                hasAudio: !audioTracks.isEmpty,
                route: route,
                posterImage: poster
            )

        case .mediabunny(let container):
            let info = try await engine.probeMediabunnyVideo(
                at: url,
                mimeType: container.mimeType,
                includePoster: true
            )
            let poster: UIImage?
            if let rgba = info.posterRGBA, info.posterWidth > 0, info.posterHeight > 0 {
                poster = JXLMakerPicture.make(
                    width: info.posterWidth,
                    height: info.posterHeight,
                    straightRGBA: rgba
                ).thumbnail
            } else {
                poster = nil
            }
            return JXLVideoClipCandidate(
                url: url,
                filename: url.lastPathComponent,
                fileSize: fileSize,
                naturalWidth: max(2, info.width),
                naturalHeight: max(2, info.height),
                durationSeconds: max(0.1, info.durationSeconds),
                hasAudio: info.hasAudio,
                route: route,
                posterImage: poster
            )
        }
    }

    public static func extractVideoFrames(
        candidate: JXLVideoClipCandidate,
        startSeconds: Double,
        endSeconds: Double,
        fps: Int = 30,
        longSide: Int = 1920,
        targetWidth: Int? = nil,
        targetHeight: Int? = nil,
        remainingBudget: Int,
        engine: JXLEngineProtocol = JXLEngine.shared,
        onProgress: (@Sendable (Int, Int) -> Void)? = nil
    ) async throws -> ImportedSequence {
        switch candidate.route {
        case .avFoundation:
            let minGap = min(0.05, candidate.durationSeconds)
            let clampedStart = max(0.0, min(startSeconds, max(0.0, candidate.durationSeconds - minGap)))
            let clampedEnd = min(candidate.durationSeconds, max(clampedStart + minGap, endSeconds))
            let requestedSpan = clampedEnd - clampedStart
            let plan = JXLMakerLogic.videoPlan(
                width: candidate.naturalWidth,
                height: candidate.naturalHeight,
                seconds: requestedSpan,
                fps: fps,
                longSide: longSide,
                targetWidth: targetWidth,
                targetHeight: targetHeight,
                budget: remainingBudget
            )
            guard plan.width * plan.height <= remainingBudget, plan.seconds > 0 else {
                throw JXLError(code: "JXL_MEMORY", plain: "No room for more frames.")
            }

            let asset = AVURLAsset(url: candidate.url)
            let generator = AVAssetImageGenerator(asset: asset)
            generator.appliesPreferredTrackTransform = true
            let step = 1.0 / Double(plan.fps)
            let tol = CMTime(seconds: min(0.04, step * 0.35), preferredTimescale: 600)
            generator.requestedTimeToleranceBefore = tol
            generator.requestedTimeToleranceAfter = tol
            generator.maximumSize = CGSize(
                width: CGFloat(max(plan.width, plan.height) * 2),
                height: CGFloat(max(plan.width, plan.height) * 2)
            )

            var sampleTimes: [Double] = []
            var cursor = clampedStart
            let stopAt = clampedStart + plan.seconds
            while cursor < stopAt - 1e-6 && sampleTimes.count < JXLMakerLogic.maxFrames {
                sampleTimes.append(cursor)
                cursor += step
            }
            if sampleTimes.isEmpty {
                sampleTimes.append(clampedStart)
            }

            var extracted: [JXLMakerFrame] = []
            extracted.reserveCapacity(sampleTimes.count)
            let total = sampleTimes.count

            for (index, tSec) in sampleTimes.enumerated() {
                try Task.checkCancellation()
                onProgress?(index + 1, total)
                let reqTime = CMTime(seconds: tSec, preferredTimescale: 600)
                let cgImage = try await generator.image(at: reqTime).image
                let rgba = renderCGImageToStraightRGBA8(cgImage, targetWidth: plan.width, targetHeight: plan.height, orientation: 1)
                let pic = JXLMakerPicture.make(width: plan.width, height: heightOrOne(plan.height), straightRGBA: rgba)
                let nextSec = index + 1 < sampleTimes.count ? sampleTimes[index + 1] : max(stopAt, tSec + step)
                let durationMs = max(1, Int(((nextSec - tSec) * 1000.0).rounded()))
                extracted.append(JXLMakerFrame(id: JXLMakerLogic.nextSerial(), picture: pic, durationMs: durationMs))
            }

            return ImportedSequence(
                frames: extracted,
                sourceKind: .video,
                loops: nil,
                note: formatVideoNotes(filename: candidate.filename, hasAudio: candidate.hasAudio, cut: plan.cut, seconds: plan.seconds)
            )

        case .mediabunny(let container):
            let clampedStart = max(0.0, min(startSeconds, max(0.0, candidate.durationSeconds - 0.001)))
            let clampedEnd = min(candidate.durationSeconds, endSeconds > clampedStart ? endSeconds : candidate.durationSeconds)
            let requestedSpan = max(0.001, clampedEnd - clampedStart)
            let plan = JXLMakerLogic.videoPlan(
                width: candidate.naturalWidth,
                height: candidate.naturalHeight,
                seconds: requestedSpan,
                fps: fps,
                longSide: longSide,
                targetWidth: targetWidth,
                targetHeight: targetHeight,
                budget: remainingBudget
            )
            guard plan.width * plan.height <= remainingBudget, plan.seconds > 0 else {
                throw JXLError(code: "JXL_MEMORY", plain: "No room for more frames.")
            }
            let estTotal = plan.estimatedFrameCount
            let decoded = try await engine.readMediabunnyVideo(
                at: candidate.url,
                mimeType: container.mimeType,
                startSeconds: clampedStart,
                endSeconds: clampedEnd,
                fps: fps,
                longSide: longSide,
                targetWidth: targetWidth,
                targetHeight: targetHeight,
                budget: remainingBudget
            ) { frac in
                let current = min(estTotal, max(1, Int(ceil(frac * Double(estTotal)))))
                onProgress?(current, estTotal)
            }

            var extracted: [JXLMakerFrame] = []
            extracted.reserveCapacity(decoded.frames.count)
            for item in decoded.frames.prefix(JXLMakerLogic.maxFrames) {
                try Task.checkCancellation()
                let pic = JXLMakerPicture.make(
                    width: decoded.width,
                    height: heightOrOne(decoded.height),
                    straightRGBA: item.rgbaBytes
                )
                extracted.append(JXLMakerFrame(id: JXLMakerLogic.nextSerial(), picture: pic, durationMs: item.durationMs))
            }
            guard !extracted.isEmpty else {
                throw JXLError(code: "JXL_INPUT", plain: "This file has no picture.")
            }

            return ImportedSequence(
                frames: extracted,
                sourceKind: .video,
                loops: nil,
                note: formatVideoNotes(
                    filename: candidate.filename,
                    hasAudio: decoded.hasAudio || candidate.hasAudio,
                    cut: decoded.cut,
                    seconds: decoded.seconds
                )
            )
        }
    }

    private static func formatVideoNotes(filename: String, hasAudio: Bool, cut: Bool, seconds: Double) -> String {
        var notes: [String] = []
        if hasAudio {
            notes.append(String(localized: "\(filename): sound dropped"))
        }
        if cut {
            notes.append(hasAudio ? String(localized: "cut to \(String(format: "%.1f", seconds)) s") : String(localized: "\(filename): cut to \(String(format: "%.1f", seconds)) s"))
        }
        return notes.joined(separator: " \u{00B7} ")
    }

    private static func heightOrOne(_ h: Int) -> Int { max(1, h) }

    public struct QueueVideoSequence: Equatable, Sendable {
        public let width: Int
        public let height: Int
        public let frames: [JXLAnimationFrameInput]
        public let durationSeconds: Double
        public let scaled: Bool
        public let cut: Bool
        public let hasAudio: Bool
    }

    public static func readVideoForQueue(
        at url: URL,
        fileSize: Int,
        route: JXLVideoContainerRoute,
        longerSide: Int?,
        engine: JXLEngineProtocol = JXLEngine.shared,
        onProgress: (@Sendable (Double) -> Void)? = nil
    ) async throws -> QueueVideoSequence {
        let candidate = try await inspectVideoCandidate(
            at: url,
            fileSize: fileSize,
            route: route,
            engine: engine
        )
        let requestedSide = (longerSide ?? 0) > 0 ? (longerSide ?? 1920) : 1920
        let budget = JXLMakerLogic.framePixelsBudget

        switch candidate.route {
        case .avFoundation:
            let plan = JXLMakerLogic.videoPlan(
                width: candidate.naturalWidth,
                height: candidate.naturalHeight,
                seconds: candidate.durationSeconds,
                fps: 30,
                longSide: requestedSide,
                budget: budget
            )
            guard plan.width * plan.height <= budget, plan.seconds > 0 else {
                throw JXLError(code: "JXL_MEMORY", plain: "No room for more frames.")
            }
            let asset = AVURLAsset(url: candidate.url)
            let generator = AVAssetImageGenerator(asset: asset)
            generator.appliesPreferredTrackTransform = true
            let step = 1.0 / Double(plan.fps)
            let tol = CMTime(seconds: min(0.04, step * 0.35), preferredTimescale: 600)
            generator.requestedTimeToleranceBefore = tol
            generator.requestedTimeToleranceAfter = tol
            generator.maximumSize = CGSize(
                width: CGFloat(max(plan.width, plan.height) * 2),
                height: CGFloat(max(plan.width, plan.height) * 2)
            )

            var sampleTimes: [Double] = []
            var cursor = 0.0
            while cursor < plan.seconds - 1e-6 && sampleTimes.count < JXLMakerLogic.maxFrames {
                sampleTimes.append(cursor)
                cursor += step
            }
            if sampleTimes.isEmpty {
                sampleTimes.append(0.0)
            }

            var frames: [JXLAnimationFrameInput] = []
            frames.reserveCapacity(sampleTimes.count)
            let total = sampleTimes.count
            for (index, tSec) in sampleTimes.enumerated() {
                try Task.checkCancellation()
                onProgress?(Double(index + 1) / Double(max(1, total)))
                let reqTime = CMTime(seconds: tSec, preferredTimescale: 600)
                let cgImage = try await generator.image(at: reqTime).image
                let nextSec = index + 1 < sampleTimes.count ? sampleTimes[index + 1] : max(plan.seconds, tSec + step)
                let durationMs = max(1, Int(((nextSec - tSec) * 1000.0).rounded()))
                let frameInput: JXLAnimationFrameInput = autoreleasepool {
                    let rgba = renderCGImageToStraightRGBA8(
                        cgImage,
                        targetWidth: plan.width,
                        targetHeight: heightOrOne(plan.height),
                        orientation: 1
                    )
                    return JXLAnimationFrameInput(rgbaBytes: rgba, durationMs: durationMs)
                }
                frames.append(frameInput)
            }
            let totalDuration = Double(frames.reduce(0) { $0 + $1.durationMs }) / 1000.0
            return QueueVideoSequence(
                width: plan.width,
                height: heightOrOne(plan.height),
                frames: frames,
                durationSeconds: totalDuration,
                scaled: plan.scaled,
                cut: plan.cut,
                hasAudio: candidate.hasAudio
            )

        case .mediabunny(let container):
            let decoded = try await engine.readMediabunnyVideo(
                at: candidate.url,
                mimeType: container.mimeType,
                startSeconds: 0,
                endSeconds: candidate.durationSeconds,
                fps: 30,
                longSide: requestedSide,
                targetWidth: nil,
                targetHeight: nil,
                budget: budget
            ) { frac in
                onProgress?(frac)
            }
            let frames = decoded.frames.prefix(JXLMakerLogic.maxFrames).map {
                JXLAnimationFrameInput(rgbaBytes: $0.rgbaBytes, durationMs: $0.durationMs)
            }
            guard !frames.isEmpty else {
                throw JXLError(code: "JXL_INPUT", plain: "This file has no picture.")
            }
            let totalDuration = Double(frames.reduce(0) { $0 + $1.durationMs }) / 1000.0
            return QueueVideoSequence(
                width: decoded.width,
                height: heightOrOne(decoded.height),
                frames: frames,
                durationSeconds: totalDuration,
                scaled: decoded.scaled,
                cut: decoded.cut || decoded.frames.count > frames.count,
                hasAudio: decoded.hasAudio || candidate.hasAudio
            )
        }
    }

    public struct FullAnimationSequence: Equatable, Sendable {
        public let width: Int
        public let height: Int
        public let loops: Int
        public let isAPNG: Bool
        public let frames: [JXLAnimationFrameInput]
        public let totalSourceFrames: Int
        public let scaled: Bool
        public let cut: Bool
        public let durationSeconds: Double
        public let colorSpace: String
        public let iccProfile: Data?
        public let exifBytes: Data?
        public let xmpBytes: Data?

        public init(
            width: Int,
            height: Int,
            loops: Int,
            isAPNG: Bool,
            frames: [JXLAnimationFrameInput],
            totalSourceFrames: Int? = nil,
            scaled: Bool = false,
            cut: Bool = false,
            durationSeconds: Double? = nil,
            colorSpace: String = "srgb",
            iccProfile: Data? = nil,
            exifBytes: Data? = nil,
            xmpBytes: Data? = nil
        ) {
            self.width = width
            self.height = height
            self.loops = loops
            self.isAPNG = isAPNG
            self.frames = frames
            self.totalSourceFrames = totalSourceFrames ?? frames.count
            self.scaled = scaled
            self.cut = cut
            self.durationSeconds = durationSeconds ?? (Double(frames.reduce(0) { $0 + $1.durationMs }) / 1000.0)
            self.colorSpace = colorSpace
            self.iccProfile = iccProfile
            self.exifBytes = exifBytes
            self.xmpBytes = xmpBytes
        }
    }

    public static func isMultiFrameAnimatedImage(at url: URL) -> Bool {
        if JXLSignature.isValidJPEGXL(at: url) || JXLSignature.isJPEG(at: url) || JXLSignature.isTIFF(at: url) {
            return false
        }
        let opts: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let source = CGImageSourceCreateWithURL(url as CFURL, opts as CFDictionary),
              CGImageSourceGetCount(source) >= 2 else {
            return false
        }
        let uti = (CGImageSourceGetType(source) as String?) ?? ""
        let kind = animatedKind(forUTI: uti, filename: url.lastPathComponent, fileURL: url)
        return kind == .gif || kind == .apng || kind == .webp || kind == .avif
    }

    public static func readFullAnimationFrames(
        at url: URL,
        longerSide: Int? = nil,
        allowBudgetTrim: Bool = false
    ) throws -> FullAnimationSequence {
        let opts: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let source = CGImageSourceCreateWithURL(url as CFURL, opts as CFDictionary) else {
            throw JXLError(code: "JXL_INPUT", plain: "This animation cannot be read.")
        }
        let uti = (CGImageSourceGetType(source) as String?) ?? ""
        let kind = animatedKind(forUTI: uti, filename: url.lastPathComponent, fileURL: url)
        let count = CGImageSourceGetCount(source)
        guard (kind == .gif || kind == .apng || kind == .webp || kind == .avif), count >= 2 else {
            throw JXLError(code: "JXL_INPUT", message: "Input is not a multi-frame animated image.")
        }
        if !allowBudgetTrim && count > 3600 {
            throw JXLError(code: "JXL_FRAMING", plain: "Animation exceeds the 3,600-frame limit.")
        }

        _ = try JXLImageAdmission.inspectPNGHeaderBudgetIfPresent(at: url)
        let firstProps = (CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]) ?? [:]
        let rawW = (firstProps[kCGImagePropertyPixelWidth] as? Int) ?? 1
        let rawH = (firstProps[kCGImagePropertyPixelHeight] as? Int) ?? 1
        let orient = (firstProps[kCGImagePropertyOrientation] as? UInt32) ?? 1
        let swaps = orient >= 5 && orient <= 8
        let origW = max(1, swaps ? rawH : rawW)
        let origH = max(1, swaps ? rawW : rawH)
        let (rawFramePixels, rawFrameOverflow) = origW.multipliedReportingOverflow(by: origH)
        if rawFrameOverflow || rawFramePixels > 24_000_000 {
            throw JXLError(code: "JXL_DIMENSIONS", plain: "Animation exceeds frame or memory limits.")
        }

        var targetW = origW
        var targetH = origH
        if let side = longerSide, side > 0, max(origW, origH) > side {
            if origW >= origH {
                targetW = side
                targetH = max(1, Int((Double(origH) * Double(side) / Double(origW)).rounded()))
            } else {
                targetH = side
                targetW = max(1, Int((Double(origW) * Double(side) / Double(origH)).rounded()))
            }
        }

        let (framePixels, frameOverflow) = targetW.multipliedReportingOverflow(by: targetH)
        if frameOverflow || framePixels > 24_000_000 {
            throw JXLError(code: "JXL_DIMENSIONS", plain: "Animation exceeds frame or memory limits.")
        }
        let (totalPixels, totalOverflow) = framePixels.multipliedReportingOverflow(by: count)
        if !allowBudgetTrim && (totalOverflow || totalPixels > 80_000_000) {
            throw JXLError(code: "JXL_DIMENSIONS", plain: "Animation exceeds frame or memory limits.")
        }
        let keptCount: Int
        if allowBudgetTrim {
            let maxByMemory = max(1, 80_000_000 / max(1, framePixels))
            keptCount = min(count, min(3600, maxByMemory))
        } else {
            keptCount = count
        }

        let containerProps = (CGImageSourceCopyProperties(source, nil) as? [CFString: Any]) ?? [:]
        let loops = extractLoopCount(from: containerProps, kind: kind)
        let firstCG = CGImageSourceCreateImageAtIndex(source, 0, opts as CFDictionary)
        let colorInfo = resolveAnimationColorSpace(from: firstCG?.colorSpace)
        let rawMeta = extractContainerExifAndXMP(at: url)
        var frames: [JXLAnimationFrameInput] = []
        frames.reserveCapacity(keptCount)

        for idx in 0..<keptCount {
            try Task.checkCancellation()
            let frameInput: JXLAnimationFrameInput = try autoreleasepool {
                let cg: CGImage
                if idx == 0, let firstCG {
                    cg = firstCG
                } else if let decodedCG = CGImageSourceCreateImageAtIndex(source, idx, opts as CFDictionary) {
                    cg = decodedCG
                } else {
                    throw JXLError(code: "JXL_INPUT", message: "Animated frame \(idx + 1) could not be decoded.")
                }
                let frameProps = (CGImageSourceCopyPropertiesAtIndex(source, idx, nil) as? [CFString: Any]) ?? [:]
                let delayMs = extractFrameDelayMs(from: frameProps, kind: kind)
                let frameOrient = (frameProps[kCGImagePropertyOrientation] as? UInt32) ?? orient
                let rgba = renderCGImageToStraightRGBA8(
                    cg,
                    targetWidth: targetW,
                    targetHeight: targetH,
                    orientation: frameOrient,
                    workingColorSpace: colorInfo.cgColorSpace
                )
                if [.none, .noneSkipLast, .noneSkipFirst].contains(cg.alphaInfo) {
                    try JXLCutFile.refuseUndrawn(rgba, width: targetW, height: targetH, bytesPerPixel: 4, hasAlpha: false)
                }
                return JXLAnimationFrameInput(rgbaBytes: rgba, durationMs: delayMs)
            }
            frames.append(frameInput)
        }

        let durationSec = Double(frames.reduce(0) { $0 + $1.durationMs }) / 1000.0
        return FullAnimationSequence(
            width: targetW,
            height: targetH,
            loops: loops,
            isAPNG: kind == .apng,
            frames: frames,
            totalSourceFrames: count,
            scaled: targetW != origW || targetH != origH,
            cut: keptCount < count,
            durationSeconds: durationSec,
            colorSpace: colorInfo.name,
            iccProfile: colorInfo.iccProfile,
            exifBytes: rawMeta.exif,
            xmpBytes: rawMeta.xmp
        )
    }

    public static func readImageOrAnimation(
        at url: URL,
        remainingBudget: Int,
        onProgress: (@Sendable (Int, Int) -> Void)? = nil
    ) throws -> ImportedSequence {
        if JXLSignature.isValidJPEGXL(at: url) || url.pathExtension.lowercased() == "jxl" {
            throw JXLError(code: "JXL_ALREADY", plain: "Already JPEG XL.")
        }
        let pngHeaderInterlaced = try JXLImageAdmission.inspectPNGHeaderBudgetIfPresent(at: url)
        let opts: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let source = CGImageSourceCreateWithURL(url as CFURL, opts as CFDictionary) else {
            throw JXLError(code: "JXL_INPUT", plain: "This picture cannot be read.")
        }
        let uti = (CGImageSourceGetType(source) as String?) ?? ""
        let count = CGImageSourceGetCount(source)
        guard count >= 1 else {
            throw JXLError(code: "JXL_INPUT", plain: "This picture cannot be read.")
        }

        if count >= 2 {
            let firstProps = (CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]) ?? [:]
            let rawW = (firstProps[kCGImagePropertyPixelWidth] as? Int) ?? 1
            let rawH = (firstProps[kCGImagePropertyPixelHeight] as? Int) ?? 1
            let orient = (firstProps[kCGImagePropertyOrientation] as? UInt32) ?? 1
            let swaps = orient >= 5 && orient <= 8
            let origW = max(1, swaps ? rawH : rawW)
            let origH = max(1, swaps ? rawW : rawH)
            let kind = animatedKind(forUTI: uti, filename: url.lastPathComponent, fileURL: url)
            let desiredCount = min(count, JXLMakerLogic.maxFrames)
            guard remainingBudget >= 64 * 64 else {
                throw JXLError(code: "JXL_MEMORY", plain: "No room for more frames.")
            }

            if kind == .pictures {
                let firstCanStream = JXLImageAdmission.canDownsampleWhileDecoding(
                    sourceType: uti,
                    imageCount: count,
                    properties: firstProps,
                    pngInterlacedHeader: pngHeaderInterlaced
                )
                guard JXLImageAdmission.isWithinThumbnailDecodeBudget(
                    pixelWidth: rawW,
                    pixelHeight: rawH,
                    canStreamDownsample: firstCanStream
                ) else {
                    throw JXLError(code: "JXL_DIMENSIONS", message: "Image dimensions (\(rawW)x\(rawH)) exceed safe decode limits.")
                }
            }
            var w = origW
            var h = origH
            let (origPixels, pxOverflow) = origW.multipliedReportingOverflow(by: origH)
            let maxPerFrameBudget = kind == .pictures
                ? max(64 * 64, min(JXLMakerLogic.maxSingleFramePixels, remainingBudget / max(1, desiredCount)))
                : JXLMakerLogic.maxSingleFramePixels
            if pxOverflow || origPixels > maxPerFrameBudget {
                if kind != .pictures && (pxOverflow || origPixels > JXLMakerLogic.maxSingleFramePixels) {
                    throw JXLError(code: "JXL_DIMENSIONS", plain: "Over 24 megapixels a frame.")
                }
                let areaDouble = max(1.0, Double(origW) * Double(origH))
                let scale = sqrt(Double(maxPerFrameBudget) / areaDouble)
                w = max(16, Int((Double(origW) * scale).rounded(.down)))
                h = max(16, Int((Double(origH) * scale).rounded(.down)))
            }
            if w * h > remainingBudget {
                throw JXLError(code: "JXL_MEMORY", plain: "No room for more frames.")
            }

            let useThumbnailSubsample = (w < origW || h < origH)
            let maxThumbSide = max(w, h)
            let kept = max(1, min(desiredCount, remainingBudget / max(1, w * h)))
            let containerProps = (CGImageSourceCopyProperties(source, nil) as? [CFString: Any]) ?? [:]
            let loops = extractLoopCount(from: containerProps, kind: kind)

            var frames: [JXLMakerFrame] = []
            frames.reserveCapacity(kept)
            for idx in 0..<kept {
                try Task.checkCancellation()
                onProgress?(idx + 1, kept)
                let frameResult: JXLMakerFrame? = autoreleasepool {
                    let frameProps = (CGImageSourceCopyPropertiesAtIndex(source, idx, nil) as? [CFString: Any]) ?? [:]
                    let frameW = (frameProps[kCGImagePropertyPixelWidth] as? Int) ?? rawW
                    let frameH = (frameProps[kCGImagePropertyPixelHeight] as? Int) ?? rawH
                    if kind == .pictures {
                        let frameCanStream = JXLImageAdmission.canDownsampleWhileDecoding(
                            sourceType: uti,
                            imageCount: count,
                            properties: frameProps,
                            pngInterlacedHeader: pngHeaderInterlaced
                        )
                        guard JXLImageAdmission.isWithinThumbnailDecodeBudget(
                            pixelWidth: frameW,
                            pixelHeight: frameH,
                            canStreamDownsample: frameCanStream
                        ) else {
                            return nil
                        }
                    } else if Int64(max(1, frameW)) * Int64(max(1, frameH)) > Int64(JXLMakerLogic.maxSingleFramePixels) {
                        return nil
                    }
                    let delayMs = extractFrameDelayMs(from: frameProps, kind: kind)
                    if useThumbnailSubsample {
                        let thumbOpts: [CFString: Any] = [
                            kCGImageSourceCreateThumbnailFromImageAlways: true,
                            kCGImageSourceCreateThumbnailWithTransform: true,
                            kCGImageSourceThumbnailMaxPixelSize: maxThumbSide,
                            kCGImageSourceShouldCache: false,
                        ]
                        guard let thumbCG = CGImageSourceCreateThumbnailAtIndex(source, idx, thumbOpts as CFDictionary) else {
                            return nil
                        }
                        let rgba = renderCGImageToStraightRGBA8(thumbCG, targetWidth: w, targetHeight: h, orientation: 1)
                        let pic = JXLMakerPicture.make(width: w, height: h, straightRGBA: rgba)
                        return JXLMakerFrame(id: JXLMakerLogic.nextSerial(), picture: pic, durationMs: delayMs)
                    } else {
                        guard let cg = CGImageSourceCreateImageAtIndex(source, idx, opts as CFDictionary) else {
                            return nil
                        }
                        let frameOrient = (frameProps[kCGImagePropertyOrientation] as? UInt32) ?? orient
                        let rgba = renderCGImageToStraightRGBA8(cg, targetWidth: w, targetHeight: h, orientation: frameOrient)
                        let pic = JXLMakerPicture.make(width: w, height: h, straightRGBA: rgba)
                        return JXLMakerFrame(id: JXLMakerLogic.nextSerial(), picture: pic, durationMs: delayMs)
                    }
                }
                if let frameResult {
                    frames.append(frameResult)
                }
            }
            guard !frames.isEmpty else {
                throw JXLError(code: "JXL_INPUT", plain: "This animation had no readable frames.")
            }
            let cutNote = kept < count ? String(localized: "\(url.lastPathComponent): first \(frames.count) of \(count) frames kept") : ""
            return ImportedSequence(frames: frames, sourceKind: kind, loops: loops, note: cutNote)
        }

        guard remainingBudget >= 64 * 64 else {
            throw JXLError(code: "JXL_MEMORY", plain: "No room for more frames.")
        }
        let validated = try JXLImageAdmission.validateSourceForThumbnailDecode(at: url, source: source, imageIndex: 0)
        let props = validated.properties
        let orient = (props[kCGImagePropertyOrientation] as? UInt32) ?? 1
        let swaps = orient >= 5 && orient <= 8
        let headerW = validated.width
        let headerH = validated.height
        let maxAllowedPixels = max(64 * 64, min(JXLMakerLogic.maxSingleFramePixels, remainingBudget))

        let pic: JXLMakerPicture = try autoreleasepool {
            let origW = max(1, swaps ? headerH : headerW)
            let origH = max(1, swaps ? headerW : headerH)
            let origArea = Int64(origW) * Int64(origH)
            if origArea > Int64(maxAllowedPixels) {
                let scale = sqrt(Double(maxAllowedPixels) / max(1.0, Double(origArea)))
                let targetW = max(16, Int((Double(origW) * scale).rounded(.down)))
                let targetH = max(16, Int((Double(origH) * scale).rounded(.down)))
                let maxPixelSide = max(targetW, targetH)
                let thumbOpts: [CFString: Any] = [
                    kCGImageSourceCreateThumbnailFromImageAlways: true,
                    kCGImageSourceCreateThumbnailWithTransform: true,
                    kCGImageSourceThumbnailMaxPixelSize: maxPixelSide,
                    kCGImageSourceShouldCache: false,
                ]
                if let thumbCG = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbOpts as CFDictionary),
                   thumbCG.width > 0, thumbCG.height > 0 {
                    let outW = thumbCG.width
                    let outH = thumbCG.height
                    let rgba = renderCGImageToStraightRGBA8(thumbCG, targetWidth: outW, targetHeight: outH, orientation: 1)
                    return JXLMakerPicture.make(width: outW, height: outH, straightRGBA: rgba)
                }
                guard origArea <= JXLImageAdmission.maxFullDecodePixels else {
                    throw JXLError(code: "JXL_DIMENSIONS", message: "Image dimensions (\(headerW)x\(headerH)) exceed safe decode limits.")
                }
            }

            guard origArea <= JXLImageAdmission.maxFullDecodePixels else {
                throw JXLError(code: "JXL_DIMENSIONS", message: "Image dimensions (\(headerW)x\(headerH)) exceed safe decode limits.")
            }
            guard let cg = CGImageSourceCreateImageAtIndex(source, 0, opts as CFDictionary) else {
                throw JXLError(code: "JXL_INPUT", plain: "This picture cannot be read.")
            }
            let rawW = max(1, swaps ? cg.height : cg.width)
            let rawH = max(1, swaps ? cg.width : cg.height)
            var outW = rawW
            var outH = rawH
            let (px, overflow) = rawW.multipliedReportingOverflow(by: rawH)
            if overflow || px > maxAllowedPixels {
                let scale = sqrt(Double(maxAllowedPixels) / Double(max(1, px)))
                outW = max(16, Int((Double(rawW) * scale).rounded(.down)))
                outH = max(16, Int((Double(rawH) * scale).rounded(.down)))
            }
            let rgba = renderCGImageToStraightRGBA8(cg, targetWidth: outW, targetHeight: outH, orientation: orient)
            return JXLMakerPicture.make(width: outW, height: outH, straightRGBA: rgba)
        }
        return ImportedSequence(
            frames: [JXLMakerFrame(id: JXLMakerLogic.nextSerial(), picture: pic, durationMs: JXLMakerLogic.defaultDelayMs)],
            sourceKind: .pictures,
            loops: nil,
            note: ""
        )
    }

    private static func animatedKind(forUTI uti: String, filename: String, fileURL: URL? = nil) -> JXLMakerSourceKind {
        let lowerUTI = uti.lowercased()
        let ext = (filename as NSString).pathExtension.lowercased()
        if lowerUTI.contains("gif") || ext == "gif" { return .gif }
        if lowerUTI.contains("png") || ext == "png" || ext == "apng" { return .apng }
        if lowerUTI.contains("webp") || ext == "webp" { return .webp }
        if lowerUTI.contains("avis") || ext == "avis" { return .avif }
        if (lowerUTI.contains("avif") || ext == "avif"),
           let fileURL,
           JXLSignature.isAnimatedAVIF(at: fileURL) {
            return .avif
        }
        return .pictures
    }

    private static func extractLoopCount(from props: [CFString: Any], kind: JXLMakerSourceKind) -> Int {
        switch kind {
        case .gif:
            if let dict = props[kCGImagePropertyGIFDictionary] as? [CFString: Any],
               let n = dict[kCGImagePropertyGIFLoopCount] as? Int {
                return max(0, min(65_535, n))
            }
        case .apng:
            if let dict = props[kCGImagePropertyPNGDictionary] as? [CFString: Any],
               let n = dict[kCGImagePropertyAPNGLoopCount] as? Int {
                return max(0, min(65_535, n))
            }
        case .webp:
            if let dict = props[kCGImagePropertyWebPDictionary] as? [CFString: Any],
               let n = dict[kCGImagePropertyWebPLoopCount] as? Int {
                return max(0, min(65_535, n))
            }
        case .avif:
            if let dict = props[kCGImagePropertyHEICSDictionary] as? [CFString: Any],
               let n = dict[kCGImagePropertyHEICSLoopCount] as? Int {
                return max(0, min(65_535, n))
            }
            if let avifDict = props["{AVIF}" as CFString] as? [String: Any],
               let n = avifDict["LoopCount"] as? Int {
                return max(0, min(65_535, n))
            }
        case .pictures, .video:
            break
        }
        return 0
    }

    private static func extractFrameDelayMs(from props: [CFString: Any], kind: JXLMakerSourceKind) -> Int {
        var seconds: Double?
        if let gif = props[kCGImagePropertyGIFDictionary] as? [CFString: Any] {
            seconds = (gif[kCGImagePropertyGIFUnclampedDelayTime] as? Double)
                ?? (gif[kCGImagePropertyGIFDelayTime] as? Double)
        } else if let png = props[kCGImagePropertyPNGDictionary] as? [CFString: Any] {
            seconds = (png[kCGImagePropertyAPNGUnclampedDelayTime] as? Double)
                ?? (png[kCGImagePropertyAPNGDelayTime] as? Double)
        } else if let webp = props[kCGImagePropertyWebPDictionary] as? [CFString: Any] {
            seconds = (webp[kCGImagePropertyWebPUnclampedDelayTime] as? Double)
                ?? (webp[kCGImagePropertyWebPDelayTime] as? Double)
        } else if let heics = props[kCGImagePropertyHEICSDictionary] as? [CFString: Any] {
            seconds = (heics[kCGImagePropertyHEICSUnclampedDelayTime] as? Double)
                ?? (heics[kCGImagePropertyHEICSDelayTime] as? Double)
        } else if let avifDict = props["{AVIF}" as CFString] as? [String: Any] {
            seconds = (avifDict["UnclampedDelayTime"] as? Double)
                ?? (avifDict["DelayTime"] as? Double)
        }
        let ms = Int(((seconds ?? 0.1) * 1000.0).rounded())
        if kind == .gif && ms <= 10 {
            return 100
        }
        return JXLMakerLogic.clampDelay(ms)
    }

    private static func resolveAnimationColorSpace(from sourceSpace: CGColorSpace?) -> (name: String, iccProfile: Data?, cgColorSpace: CGColorSpace) {
        let srgb = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        guard let sourceSpace, sourceSpace.model == .rgb else {
            return ("srgb", nil, srgb)
        }
        if let name = sourceSpace.name as String? {
            let lower = name.lowercased()
            if lower.contains("srgb") {
                return ("srgb", nil, srgb)
            }
            if lower.contains("displayp3") || lower.contains("p3"),
               let p3 = CGColorSpace(name: CGColorSpace.displayP3) {
                return ("display-p3", nil, p3)
            }
        }
        if let icc = sourceSpace.copyICCData() as Data?, !icc.isEmpty {
            let ascii = String(decoding: icc.prefix(256), as: UTF8.self).lowercased()
            if ascii.contains("display p3") || ascii.contains("dci-p3"),
               let p3 = CGColorSpace(name: CGColorSpace.displayP3) {
                return ("display-p3", nil, p3)
            }
            if !ascii.contains("srgb") {
                return ("srgb", icc, sourceSpace)
            }
        }
        return ("srgb", nil, srgb)
    }

    public static func extractContainerExifAndXMP(at url: URL) -> (exif: Data?, xmp: Data?) {
        guard let bytes = Log.io.catching("read container metadata source", { try Data(contentsOf: url, options: .mappedIfSafe) }), bytes.count >= 12 else {
            return (nil, nil)
        }
        if JXLSignature.isPNG(bytes) {
            var exif: Data?
            var xmp: Data?
            let xmpKey = Data("XML:com.adobe.xmp\0".utf8)
            var off = 8
            while off + 12 <= bytes.count {
                let len = (Int(bytes[off]) << 24) | (Int(bytes[off + 1]) << 16) | (Int(bytes[off + 2]) << 8) | Int(bytes[off + 3])
                guard len >= 0, off + 12 + len <= bytes.count else { break }
                let name = String(decoding: bytes[(off + 4)..<(off + 8)], as: UTF8.self)
                let start = off + 8
                let end = start + len
                if name == "eXIf", exif == nil, len >= 8 {
                    let payload = Data(bytes[start..<end])
                    if JXLSignature.isTIFF(payload) {
                        exif = payload
                    }
                } else if name == "iTXt", xmp == nil, len > 22,
                          bytes[start..<(start + xmpKey.count)] == xmpKey,
                          bytes[start + 18] == 0 {
                    var cursor = start + 20
                    var nulCount = 0
                    while nulCount < 2 && cursor < end {
                        if bytes[cursor] == 0 { nulCount += 1 }
                        cursor += 1
                    }
                    if nulCount == 2, cursor < end {
                        xmp = Data(bytes[cursor..<end])
                    }
                } else if name == "IEND" {
                    break
                }
                off = end + 4
            }
            return (exif, xmp)
        }
        if bytes.count >= 12,
           String(decoding: bytes[0..<4], as: UTF8.self) == "RIFF",
           String(decoding: bytes[8..<12], as: UTF8.self) == "WEBP" {
            var exif: Data?
            var xmp: Data?
            let exifPrefix = Data("Exif\0\0".utf8)
            var off = 12
            while off + 8 <= bytes.count {
                let name = String(decoding: bytes[off..<(off + 4)], as: UTF8.self)
                let len = Int(bytes[off + 4]) | (Int(bytes[off + 5]) << 8) | (Int(bytes[off + 6]) << 16) | (Int(bytes[off + 7]) << 24)
                let start = off + 8
                let end = start + len
                guard len >= 0, end <= bytes.count else { break }
                if name == "EXIF", exif == nil, len >= 8 {
                    let slice = (len > 6 && bytes[start..<(start + 6)] == exifPrefix)
                        ? Data(bytes[(start + 6)..<end])
                        : Data(bytes[start..<end])
                    if JXLSignature.isTIFF(slice) {
                        exif = slice
                    }
                } else if name == "XMP ", xmp == nil, len > 0 {
                    xmp = Data(bytes[start..<end])
                }
                off = end + (len & 1)
            }
            return (exif, xmp)
        }
        return (nil, nil)
    }

    public static func renderCGImageToStraightRGBA8(
        _ cgImage: CGImage,
        targetWidth: Int,
        targetHeight: Int,
        orientation: UInt32,
        workingColorSpace: CGColorSpace? = nil
    ) -> Data {
        let total = targetWidth * targetHeight * 4
        var pixelData = Data(count: total)
        let space = workingColorSpace ?? CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
            .union(.byteOrder32Big)
        let swaps = orientation >= 5 && orientation <= 8
        pixelData.withUnsafeMutableBytes { rawPtr in
            guard let base = rawPtr.baseAddress,
                  let ctx = CGContext(
                      data: base,
                      width: targetWidth,
                      height: targetHeight,
                      bitsPerComponent: 8,
                      bytesPerRow: targetWidth * 4,
                      space: space,
                      bitmapInfo: bitmapInfo.rawValue
                  ) else { return }
            ctx.interpolationQuality = .high
            JXLImageAdmission.applyOrientationTransform(to: ctx, orientation: orientation, width: targetWidth, height: targetHeight)
            let rect = swaps
                ? CGRect(x: 0, y: 0, width: targetHeight, height: targetWidth)
                : CGRect(x: 0, y: 0, width: targetWidth, height: targetHeight)
            ctx.draw(cgImage, in: rect)
        }
        if cgImage.alphaInfo != .none && cgImage.alphaInfo != .noneSkipLast && cgImage.alphaInfo != .noneSkipFirst {
            JXLMakerLogic.unpremultiplyRGBA8InPlace(&pixelData)
        }
        return pixelData
    }

    public static func makeSyntheticMP4Video(
        at outputURL: URL,
        width: Int = 320,
        height: Int = 240,
        frameCount: Int = 12,
        fps: Int = 12
    ) async throws {
        if FileManager.default.fileExists(atPath: outputURL.path) {
            try? FileManager.default.removeItem(at: outputURL)
        }
        let writer = try AVAssetWriter(outputURL: outputURL, fileType: .mp4)
        let videoSettings: [String: Any] = [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: width,
            AVVideoHeightKey: height,
        ]
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: videoSettings)
        input.expectsMediaDataInRealTime = false
        let attrs: [String: Any] = [
            kCVPixelBufferPixelFormatTypeKey as String: Int(kCVPixelFormatType_32BGRA),
            kCVPixelBufferWidthKey as String: width,
            kCVPixelBufferHeightKey as String: height,
        ]
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: attrs)
        writer.add(input)
        guard writer.startWriting() else {
            throw JXLError(code: "JXL_IO", message: "Could not start MP4 test writer.")
        }
        writer.startSession(atSourceTime: .zero)

        for idx in 0..<frameCount {
            while !input.isReadyForMoreMediaData {
                try await Task.sleep(for: .milliseconds(10))
            }
            var pb: CVPixelBuffer?
            CVPixelBufferCreate(kCFAllocatorDefault, width, height, kCVPixelFormatType_32BGRA, attrs as CFDictionary, &pb)
            if let buffer = pb {
                CVPixelBufferLockBaseAddress(buffer, [])
                if let base = CVPixelBufferGetBaseAddress(buffer)?.assumingMemoryBound(to: UInt8.self) {
                    let strideBytes = CVPixelBufferGetBytesPerRow(buffer)
                    let barX = (idx * width) / max(1, frameCount)
                    for y in 0..<height {
                        for x in 0..<width {
                            let off = y * strideBytes + x * 4
                            let inBar = abs(x - barX) < 28
                            base[off] = inBar ? 250 : UInt8((y * 200) / max(1, height) + 30)
                            base[off + 1] = inBar ? 190 : UInt8((x * 180) / max(1, width) + 40)
                            base[off + 2] = inBar ? 60 : UInt8(60 + (idx * 15) % 160)
                            base[off + 3] = 255
                        }
                    }
                }
                CVPixelBufferUnlockBaseAddress(buffer, [])
                let pts = CMTime(value: CMTimeValue(idx), timescale: CMTimeScale(fps))
                adaptor.append(buffer, withPresentationTime: pts)
            }
        }
        input.markAsFinished()
        await writer.finishWriting()
    }
}


@MainActor
@Observable
public final class JXLAnimationMakerViewModel {
    public struct EncodedAnimationResult: Equatable, Sendable {
        public let jxlBytes: Data
        public let fileURL: URL
        public let outputFilename: String
        public let sourceBytes: Int
        public let hasVideoSource: Bool
        public let everyFrameExact: Bool
        public let stateKey: String
    }

    public private(set) var frames: [JXLMakerFrame] = []
    public var selectedIDs: Set<Int> = []
    public var anchorID: Int = 0
    public private(set) var history: [[JXLMakerFrame]] = []
    public private(set) var future: [[JXLMakerFrame]] = []
    public private(set) var sources: [JXLMakerSourceRecord] = []

    public var settings = JXLCanvasSettings() {
        didSet { invalidateMadeIfStale() }
    }
    public var qualityChoice: JXLMakerQualityChoice = .lossless {
        didSet { invalidateMadeIfStale() }
    }
    public var qualityChosenByUser = false
    public var effort: Int = 7 {
        didSet { invalidateMadeIfStale() }
    }
    public var delayFieldText: String = "100"
    public var loopsFieldText: String = "" {
        didSet { invalidateMadeIfStale() }
    }
    public var loopsChosenByUser = false

    public var rangeFrom: Int = 1
    public var rangeTo: Int = 1
    public var rangeEvery: Int = 1

    public var pendingClip: JXLVideoClipCandidate? { didSet { syncMakerProtectedPaths() } }
    @ObservationIgnored private var making: (task: Task<Void, Never>, stateKey: String)?
    public private(set) var isWorking = false
    public private(set) var progressFraction: Double = 0
    public var statusText: String = ""
    public var problemText: String?

    public private(set) var result: EncodedAnimationResult? {
        didSet {
            let fileURL = result?.fileURL
            resultFileURLState.withLock { $0 = fileURL }
            syncMakerProtectedPaths()
        }
    }
    private let resultFileURLState = Mutex<URL?>(nil)
    private let sessionProtectionID = UUID()
    public private(set) var previewFrames: [(image: UIImage, durationMs: Int)] = []
    public var savedToPhotos = false
    public var exportDocument: JXLFileDocument?
    public var isPresentingExporter = false

    private struct VideoClipSelection: Sendable {
        let start: Double
        let end: Double
        let fps: Int
        let longSide: Int
        let targetWidth: Int?
        let targetHeight: Int?
    }

    private let engine: JXLEngineProtocol
    private let activeTaskSlot = JXLTaskSlot()
    private let clipContinuationState = Mutex<CheckedContinuation<VideoClipSelection?, Never>?>(nil)
    @ObservationIgnored private var memoryWarningToken: JXLNotificationToken?

    public init(engine: JXLEngineProtocol = JXLEngine.shared) {
        self.engine = engine
        let observer = NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.handleMemoryWarning()
            }
        }
        self.memoryWarningToken = JXLNotificationToken(observer: observer)
    }

    deinit {
        activeTaskSlot.cancel()
        JXLActiveSessionProtector.clearOwner(sessionProtectionID)
        Self.removeMakerOutputFileIfTemporary(resultFileURLState.withLock { $0 })
        let pendingContinuation = clipContinuationState.withLock { slot -> CheckedContinuation<VideoClipSelection?, Never>? in
            let current = slot
            slot = nil
            return current
        }
        pendingContinuation?.resume(returning: nil)
    }

    nonisolated private static func removeMakerOutputFileIfTemporary(_ url: URL?) {
        guard let url else { return }
        let resolved = url.resolvingSymlinksInPath().standardizedFileURL
        let outDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-maker-out", isDirectory: true)
            .resolvingSymlinksInPath()
            .standardizedFileURL
        let parent = resolved.deletingLastPathComponent()
        if parent.path == outDir.path {
            try? FileManager.default.removeItem(at: resolved)
        } else if parent.deletingLastPathComponent().path == outDir.path {
            try? FileManager.default.removeItem(at: resolved)
            if let subRemaining = Log.io.catching("list animation output folder", { try FileManager.default.contentsOfDirectory(atPath: parent.path) }), subRemaining.isEmpty {
                try? FileManager.default.removeItem(at: parent)
            }
        } else {
            return
        }
        if let remaining = Log.io.catching("list animation output directory", { try FileManager.default.contentsOfDirectory(atPath: outDir.path) }), remaining.isEmpty {
            try? FileManager.default.removeItem(at: outDir)
        }
    }

    private func removeSupersededOutputFile(_ url: URL?) {
        guard !isPresentingExporter else { return }
        Self.removeMakerOutputFileIfTemporary(url)
    }

    private func syncMakerProtectedPaths() {
        var paths = Set<String>()
        if let url = resultFileURLState.withLock({ $0 }) { paths.insert(url.path) }
        if let clipURL = pendingClip?.url { paths.insert(clipURL.path) }
        JXLActiveSessionProtector.setProtectedPaths(paths, forOwner: sessionProtectionID)
    }

    public func handleMemoryWarning() {
        if !history.isEmpty { history.removeAll() }
        if !future.isEmpty { future.removeAll() }
    }

    public var canUndo: Bool { !history.isEmpty }
    public var canRedo: Bool { !future.isEmpty }
    public var canMake: Bool { !isWorking && JXLMakerLogic.timeline(for: frames).count > 0 }
    public var summaryText: String { JXLMakerLogic.summary(frames: frames, settings: settings) }

    public var beforeCaption: String {
        let total = sources.reduce(0) { $0 + $1.size }
        var seen = Set<JXLMakerSourceKind>()
        var orderedKinds: [String] = []
        for src in sources where seen.insert(src.kind).inserted {
            orderedKinds.append(src.kind.label)
        }
        guard !orderedKinds.isEmpty else { return "" }
        return "\(orderedKinds.joined(separator: " + ")) \u{00B7} \(JXLWords.bytes(total))"
    }

    public var afterCaption: String {
        guard let result else { return "" }
        var parts = ["JPEG XL", JXLWords.bytes(result.jxlBytes.count)]
        if !result.hasVideoSource && result.sourceBytes > 0 {
            let change = Int(((1.0 - Double(result.jxlBytes.count) / Double(result.sourceBytes)) * 100.0).rounded())
            if change > 0 {
                parts.append(String(localized: "\(change)% smaller"))
            } else if change < 0 {
                parts.append(String(localized: "\(-change)% larger"))
            }
        }
        if result.everyFrameExact {
            parts.append(String(localized: "every frame exact"))
        }
        return parts.joined(separator: " \u{00B7} ")
    }

    public var parsedLoops: Int {
        let trimmed = loopsFieldText.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty, let n = Int(trimmed) else { return 0 }
        return JXLMakerLogic.clampLoops(n)
    }

    private var currentStateKey: String {
        let frameDesc = frames.map { "\($0.id):\($0.durationMs):\($0.skip)" }.joined(separator: ",")
        return "\(frameDesc)|\(settings.size.rawValue)|\(settings.scale.rawValue)|\(settings.fit.rawValue)|\(settings.alignX)|\(settings.alignY)|\(qualityChoice.rawValue)|\(effort)|\(parsedLoops)"
    }


    public func tapFrame(_ id: Int, multiSelect: Bool = false, extendRange: Bool = false) {
        if extendRange && anchorID != 0 {
            selectedIDs = JXLMakerLogic.span(frames, anchorID: anchorID, targetID: id)
        } else if multiSelect {
            if selectedIDs.contains(id) {
                selectedIDs.remove(id)
            } else {
                selectedIDs.insert(id)
            }
            anchorID = id
        } else {
            if selectedIDs.count == 1 && selectedIDs.contains(id) {
                selectedIDs.removeAll()
            } else {
                selectedIDs = [id]
            }
            anchorID = id
        }
        syncDelayFieldFromSelection()
    }

    public func selectRange() {
        selectedIDs = JXLMakerLogic.pickRange(frames, from: rangeFrom, to: rangeTo, every: rangeEvery)
        anchorID = selectedIDs.first ?? 0
        syncDelayFieldFromSelection()
    }

    public func toggleSelectAll() {
        if selectedIDs.count == frames.count {
            selectedIDs.removeAll()
        } else {
            selectedIDs = Set(frames.map(\.id))
        }
        syncDelayFieldFromSelection()
    }

    public func commitDelayField() {
        let parsed = Int(delayFieldText.trimmingCharacters(in: .whitespaces)) ?? JXLMakerLogic.defaultDelayMs
        let clamped = JXLMakerLogic.clampDelay(parsed)
        delayFieldText = "\(clamped)"
        commit(JXLMakerLogic.applyDelay(frames, selected: selectedIDs, delayMs: clamped), selected: selectedIDs)
    }

    public func performAction(_ action: String) {
        switch action {
        case "undo":
            undo()
        case "redo":
            redo()
        case "skip":
            guard !selectedIDs.isEmpty else { return }
            commit(JXLMakerLogic.skip(frames, selected: selectedIDs), selected: selectedIDs)
        case "copy":
            guard !selectedIDs.isEmpty else { return }
            let dup = JXLMakerLogic.duplicate(frames, selected: selectedIDs)
            commit(dup.frames, selected: dup.made)
        case "remove":
            guard !selectedIDs.isEmpty else { return }
            let firstIdx = frames.firstIndex { selectedIDs.contains($0.id) } ?? 0
            let remaining = JXLMakerLogic.remove(frames, selected: selectedIDs)
            let nextSelected: Set<Int>
            if !remaining.isEmpty {
                let pick = remaining[min(firstIdx, remaining.count - 1)].id
                anchorID = pick
                nextSelected = [pick]
            } else {
                anchorID = 0
                nextSelected = []
            }
            commit(remaining, selected: nextSelected)
        case "reverse":
            guard !frames.isEmpty else { return }
            commit(JXLMakerLogic.reverse(frames, selected: selectedIDs), selected: selectedIDs)
        case "boomerang":
            guard !frames.isEmpty else { return }
            commit(JXLMakerLogic.boomerang(frames, selected: selectedIDs), selected: selectedIDs)
        case "fade":
            guard !frames.isEmpty else { return }
            let faded = JXLMakerLogic.fade(frames, selected: selectedIDs)
            if !faded.made.isEmpty {
                commit(faded.frames, selected: faded.made)
            }
        default:
            break
        }
    }

    public func nudgeSelected(step: Int) {
        guard !selectedIDs.isEmpty else { return }
        commit(JXLMakerLogic.nudge(frames, selected: selectedIDs, step: step), selected: selectedIDs)
    }

    public func commitReorderedFrames(_ moved: [JXLMakerFrame], previous: [JXLMakerFrame]) {
        guard moved.map(\.id) != previous.map(\.id) else { return }
        history.append(previous)
        if history.count > 200 { history.removeFirst() }
        future.removeAll()
        frames = moved
        onFramesChanged()
    }

    public func previewReorder(from baseFrames: [JXLMakerFrame], movingSelectedTo slot: Int) {
        frames = JXLMakerLogic.move(baseFrames, selected: selectedIDs, to: slot)
    }

    public func undo() {
        guard let prev = history.popLast() else { return }
        future.append(frames)
        frames = prev
        selectedIDs = selectedIDs.filter { id in frames.contains(where: { $0.id == id }) }
        onFramesChanged()
    }

    public func redo() {
        guard let next = future.popLast() else { return }
        history.append(frames)
        frames = next
        selectedIDs = selectedIDs.filter { id in frames.contains(where: { $0.id == id }) }
        onFramesChanged()
    }

    private func commit(_ nextFrames: [JXLMakerFrame], selected: Set<Int>) {
        history.append(frames)
        if history.count > 200 { history.removeFirst() }
        future.removeAll()
        frames = nextFrames
        selectedIDs = selected.filter { id in nextFrames.contains(where: { $0.id == id }) }
        onFramesChanged()
    }

    private func onFramesChanged() {
        let count = max(1, frames.count)
        if rangeFrom > count { rangeFrom = count }
        if rangeTo < 2 || rangeTo > count { rangeTo = count }
        syncDelayFieldFromSelection()
        rebuildPreviewFrames()
        invalidateMadeIfStale()
    }

    private func syncDelayFieldFromSelection() {
        let chosen = frames.filter { selectedIDs.contains($0.id) }
        if let first = (chosen.isEmpty ? frames : chosen).first {
            delayFieldText = "\(first.durationMs)"
        }
    }

    private func rebuildPreviewFrames() {
        let kept = frames.filter { !$0.skip }
        previewFrames = kept.map { ($0.picture.thumbnail, $0.durationMs) }
    }

    private func invalidateMadeIfStale() {
        if let making, !making.task.isCancelled, making.stateKey != currentStateKey {
            cancelActiveWork()
            makeAnimatedJPEGXL()
        }
        guard let result else { return }
        if result.stateKey != currentStateKey {
            let oldURL = result.fileURL
            self.result = nil
            self.savedToPhotos = false
            removeSupersededOutputFile(oldURL)
        }
    }


    private func settlePendingClipContinuation(with selection: VideoClipSelection? = nil) {
        if selection == nil {
            pendingClip = nil
        }
        let pending = clipContinuationState.withLock { slot -> CheckedContinuation<VideoClipSelection?, Never>? in
            let current = slot
            slot = nil
            return current
        }
        pending?.resume(returning: selection)
    }

    public func cancelActiveWork() {
        settlePendingClipContinuation(with: nil)
        activeTaskSlot.cancel()
        isWorking = false
        statusText = String(localized: "Canceled")
    }

    public func startOver() {
        settlePendingClipContinuation(with: nil)
        activeTaskSlot.cancel()
        let oldURL = resultFileURLState.withLock { $0 }
        result = nil
        removeSupersededOutputFile(oldURL)
        savedToPhotos = false
        frames = []
        sources = []
        history = []
        future = []
        selectedIDs = []
        anchorID = 0
        previewFrames = []
        rangeFrom = 1
        rangeTo = 1
        rangeEvery = 1
        isWorking = false
        progressFraction = 0
        statusText = ""
    }

    public func importFileURLs(_ rawURLs: [URL]) {
        importDroppedStagedURLs(rawURLs, cleanupDirectory: nil)
    }

    public func importDroppedStagedURLs(_ rawURLs: [URL], cleanupDirectory: URL?) {
        guard !rawURLs.isEmpty else { return }
        let lease = JXLSecurityScopeGate.acquire(rawURLs)
        activeTaskSlot.cancel()
        settlePendingClipContinuation()
        activeTaskSlot.set(Task {
            defer {
                lease.release()
                if let cleanupDirectory {
                    JXLRootView.removeEphemeralStagingDirectories([cleanupDirectory])
                }
            }
            await ingestURLsSequentially(rawURLs)
        })
    }

    public func importPickedPhotoOrVideoResults(_ results: [PHPickerResult]) {
        guard !results.isEmpty else { return }
        activeTaskSlot.cancel()
        settlePendingClipContinuation()
        activeTaskSlot.set(Task { [weak self] in
            guard let self else { return }
            self.isWorking = true
            self.statusText = String(localized: "Reading selection")
            self.progressFraction = 0
            let importBGTask = JXLBackgroundTask(operation: "import")
            var importSucceeded = false
            importBGTask.start(
                title: String(localized: "Importing Media"),
                subtitle: "0 / \(results.count)"
            ) { [weak self] in
                self?.cancelActiveWork()
            }
            defer { importBGTask.finish(success: importSucceeded) }
            let tempDir = FileManager.default.temporaryDirectory
                .appendingPathComponent("jxl-maker-pick-\(UUID().uuidString.lowercased())", isDirectory: true)
            try? FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
            defer { try? FileManager.default.removeItem(at: tempDir) }
            var stagedURLs: [URL] = []
            var hitDiskFull = false
            var firstFailure: Error?
            var unread = 0
            for (idx, item) in results.enumerated() {
                if Task.isCancelled { break }
                do {
                    let url = try await Self.copyPickerResult(item, index: idx, into: tempDir)
                    stagedURLs.append(url)
                    importBGTask.update(
                        fraction: Double(idx + 1) / Double(results.count),
                        title: String(localized: "Importing Media"),
                        subtitle: "\(idx + 1) / \(results.count)"
                    )
                } catch where JXLDiskSpace.isOutOfSpaceError(error) {
                    hitDiskFull = true
                    break
                } catch is CancellationError {
                    break
                } catch {
                    unread += 1
                    if firstFailure == nil {
                        firstFailure = error
                    }
                    continue
                }
            }
            if hitDiskFull {
                self.isWorking = false
                self.progressFraction = 0
                self.statusText = JXLDiskSpace.outOfSpaceMessage
                self.problemText = JXLDiskSpace.outOfSpaceMessage
                return
            }
            if stagedURLs.isEmpty, let firstFailure, !JXLUserErrorFormatter.isUserCanceled(firstFailure) {
                self.isWorking = false
                self.progressFraction = 0
                let msg = JXLPhotosService.describePhotoLoadError(firstFailure)
                self.statusText = msg
                self.problemText = msg
                return
            }
            importSucceeded = !Task.isCancelled && !stagedURLs.isEmpty
            await self.ingestURLsSequentially(
                stagedURLs,
                alreadySorted: true,
                missing: unread,
                firstFailure: firstFailure.map(JXLPhotosService.describePhotoLoadError)
            )
        })
    }

    private static func copyPickerResult(_ result: PHPickerResult, index: Int, into dir: URL) async throws -> URL {
        let provider = result.itemProvider
        let chosenType = JXLItemProviderClassifier.preferredTypeIdentifier(
            registeredTypeIdentifiers: provider.registeredTypeIdentifiers,
            allowVideo: true
        )
        let suggested = provider.suggestedName ?? "Item-\(index + 1)"
        let progressBox = JXLCancelHandleSlot<Progress> { $0.cancel() }
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { cont in
                let gate = JXLContinuationGate(cont, onAbandoned: { $0.resume(throwing: CancellationError()) })
                let progress = provider.loadFileRepresentation(forTypeIdentifier: chosenType) { tempURL, err in
                    if let err {
                        let ns = err as NSError
                        if ns.domain == NSCocoaErrorDomain && ns.code == NSUserCancelledError {
                            gate.resume(throwing: CancellationError())
                        } else {
                            gate.resume(throwing: JXLError(code: "JXL_ICLOUD", words: JXLPhotosService.describePhotoLoadError(err)))
                        }
                        return
                    }
                    guard let tempURL else {
                        gate.resume(throwing: JXLError(code: "JXL_INPUT", plain: "Selection returned no file."))
                        return
                    }
                    let ext = tempURL.pathExtension.isEmpty
                        ? (UTType(chosenType)?.preferredFilenameExtension ?? "jpg")
                        : tempURL.pathExtension
                    let base = (suggested as NSString).deletingPathExtension
                    let clean = JXLSharedContainer.sanitizeFilename("\(base).\(ext)")
                    let dst = dir.appendingPathComponent("\(String(format: "%04d", index))-\(clean)", isDirectory: false)
                    do {
                        let sourceSize = Int64(Log.io.catching("read animation picker item size", { try tempURL.resourceValues(forKeys: [.fileSizeKey]) })?.fileSize ?? 0)
                        try JXLDiskSpace.ensureAvailable(requiredBytes: sourceSize, at: dir)
                        if FileManager.default.fileExists(atPath: dst.path) {
                            try? FileManager.default.removeItem(at: dst)
                        }
                        try FileManager.default.copyItem(at: tempURL, to: dst)
                        JXLScopedFileAccess.normalizeStagedFile(dst)
                        gate.resume(returning: dst)
                    } catch {
                        try? FileManager.default.removeItem(at: dst)
                        gate.resume(throwing: JXLDiskSpace.normalizeWriteError(error))
                    }
                }
                progressBox.install(progress)
            }
        } onCancel: {
            progressBox.cancel()
        }
    }

    nonisolated private static func offMain<T: Sendable>(_ work: @escaping @Sendable () throws -> T) async throws -> T {
        let task = Task.detached(priority: .userInitiated, operation: work)
        let value = try await withTaskCancellationHandler { try await task.value } onCancel: { task.cancel() }
        try Task.checkCancellation()
        return value
    }

    private func endWork() {
        guard !Task.isCancelled else { return }
        making = nil
        isWorking = false
        progressFraction = 0
    }

    private func ingestURLsSequentially(_ urls: [URL], alreadySorted: Bool = false, missing: Int = 0, firstFailure: String? = nil) async {
        guard !Task.isCancelled else { return }
        isWorking = true
        defer { endWork() }
        var unread = missing
        var firstFailure = firstFailure

        let stagingDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-maker-files-\(UUID().uuidString.lowercased())", isDirectory: true)
        try? FileManager.default.createDirectory(at: stagingDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: stagingDir) }

        let expansionOutcome = await Task.detached(priority: .userInitiated) { () -> Result<(staged: [URL], failures: [String]), Error> in
            var staged: [URL] = []
            var failures: [String] = []
            func failed(_ name: String, _ error: Error) {
                failures.append("\(name): \(JXLUserErrorFormatter.plainMessage(for: error))")
            }
            for url in urls {
                if Task.isCancelled { break }
                let scopeLease = JXLSecurityScopeGate.acquire([url])
                defer { scopeLease.release() }
                do {
                    try JXLFilesService.coordinateReading(at: url) { coordinatedURL in
                        var isDir: ObjCBool = false
                        guard FileManager.default.fileExists(atPath: coordinatedURL.path, isDirectory: &isDir) else {
                            throw JXLError(code: "JXL_IO", plain: "Could not read selected file.")
                        }
                        if isDir.boolValue {
                            if let children = JXLScopedFileAccess.visibleFiles(in: coordinatedURL, recursive: true) {
                                let sortedChildren = children.sorted {
                                    let lhs = JXLScopedFileAccess.unwrapICloudPlaceholderURL($0).logicalURL.lastPathComponent
                                    let rhs = JXLScopedFileAccess.unwrapICloudPlaceholderURL($1).logicalURL.lastPathComponent
                                    return lhs.localizedStandardCompare(rhs) == .orderedAscending
                                }
                                for sortedChild in sortedChildren {
                                    let logicalName = JXLScopedFileAccess.unwrapICloudPlaceholderURL(sortedChild).logicalURL.lastPathComponent
                                    let dst = stagingDir.appendingPathComponent("\(staged.count)-\(logicalName)")
                                    do {
                                        try JXLFilesService.coordinateReading(at: sortedChild) { materializedChild in
                                            let childSize = Int64(Log.io.catching("read animation folder item size", { try materializedChild.resourceValues(forKeys: [.fileSizeKey]) })?.fileSize ?? 0)
                                            try JXLDiskSpace.ensureAvailable(requiredBytes: childSize, at: stagingDir)
                                            try FileManager.default.copyItem(at: materializedChild, to: dst)
                                            JXLScopedFileAccess.normalizeStagedFile(dst)
                                        }
                                        staged.append(dst)
                                    } catch where JXLDiskSpace.isOutOfSpaceError(error) {
                                        throw JXLDiskSpace.normalizeWriteError(error)
                                    } catch {
                                        failed(logicalName, error)
                                    }
                                }
                            }
                        } else {
                            let logicalName = JXLScopedFileAccess.unwrapICloudPlaceholderURL(coordinatedURL).logicalURL.lastPathComponent
                            let dst = stagingDir.appendingPathComponent("\(staged.count)-\(logicalName)")
                            do {
                                let fileSize = Int64(Log.io.catching("read animation coordinated file size", { try coordinatedURL.resourceValues(forKeys: [.fileSizeKey]) })?.fileSize ?? 0)
                                try JXLDiskSpace.ensureAvailable(requiredBytes: fileSize, at: stagingDir)
                                try FileManager.default.copyItem(at: coordinatedURL, to: dst)
                                JXLScopedFileAccess.normalizeStagedFile(dst)
                                staged.append(dst)
                            } catch where JXLDiskSpace.isOutOfSpaceError(error) {
                                throw JXLDiskSpace.normalizeWriteError(error)
                            } catch {
                                try? FileManager.default.removeItem(at: dst)
                                failed(logicalName, error)
                            }
                        }
                    }
                } catch where JXLDiskSpace.isOutOfSpaceError(error) {
                    return .failure(JXLDiskSpace.normalizeWriteError(error))
                } catch {
                    failed(url.lastPathComponent, error)
                }
            }
            return .success((staged, failures))
        }.value

        let expanded: [URL]
        switch expansionOutcome {
        case .success(let (staged, failures)):
            expanded = staged
            unread += failures.count
            firstFailure = firstFailure ?? failures.first
        case .failure:
            statusText = JXLDiskSpace.outOfSpaceMessage
            problemText = JXLDiskSpace.outOfSpaceMessage
            return
        }

        let notCopied = unread
        let ordered = alreadySorted ? expanded : JXLMakerLogic.sortURLsNaturally(expanded)
        for fileURL in ordered {
            if Task.isCancelled {
                statusText = String(localized: "Canceled")
                break
            }
            let displayName = cleanDisplayFilename(fileURL.lastPathComponent)
            let fileSize = Log.io.catching("read animation frame file size", { try fileURL.resourceValues(forKeys: [.fileSizeKey]) })?.fileSize ?? 0
            do {
                if let videoRoute = JXLVideoContainerRouter.classify(fileAt: fileURL) {
                    statusText = String(localized: "Opening \(displayName)")
                    let candidate = try await JXLMakerMediaReader.inspectVideoCandidate(
                        at: fileURL,
                        fileSize: fileSize,
                        route: videoRoute,
                        engine: engine
                    )
                    let trimmedCandidate = JXLVideoClipCandidate(
                        url: candidate.url,
                        filename: displayName,
                        fileSize: candidate.fileSize,
                        naturalWidth: candidate.naturalWidth,
                        naturalHeight: candidate.naturalHeight,
                        durationSeconds: candidate.durationSeconds,
                        hasAudio: candidate.hasAudio,
                        route: candidate.route,
                        posterImage: candidate.posterImage
                    )
                    settlePendingClipContinuation(with: nil)
                    pendingClip = trimmedCandidate
                    isWorking = false
                    let clipSelection = await withTaskCancellationHandler {
                        await withCheckedContinuation { (cont: CheckedContinuation<VideoClipSelection?, Never>) in
                            if Task.isCancelled {
                                pendingClip = nil
                                cont.resume(returning: nil)
                            } else {
                                clipContinuationState.withLock { $0 = cont }
                            }
                        }
                    } onCancel: {
                        Task { @MainActor [weak self] in
                            self?.settlePendingClipContinuation(with: nil)
                        }
                    }
                    guard !Task.isCancelled else { break }
                    isWorking = true
                    if let clipSelection {
                        await extractConfirmedClip(candidate: trimmedCandidate, selection: clipSelection)
                    }
                } else if Self.isUnsupportedVideoExtension(fileURL) {
                    throw JXLError(code: "JXL_INPUT", plain: "This video cannot be played.")
                } else if JXLSignature.isSVG(at: fileURL) {
                    statusText = String(localized: "Reading \(displayName)")
                    let budgetLeft = max(0, JXLMakerLogic.framePixelsBudget - JXLMakerLogic.heldUniquePixels(in: frames))
                    guard budgetLeft >= 64 * 64 else {
                        throw JXLError(code: "JXL_MEMORY", plain: "No room for more frames.")
                    }
                    let rasterized = try await engine.rasterizeSVG(at: fileURL, longerSide: 2_048)
                    try Task.checkCancellation()
                    guard rasterized.width * rasterized.height <= budgetLeft else {
                        throw JXLError(code: "JXL_MEMORY", plain: "No room for more frames.")
                    }
                    let pic = JXLMakerPicture.make(
                        width: rasterized.width,
                        height: rasterized.height,
                        straightRGBA: rasterized.rgbaBytes
                    )
                    let svgFrame = JXLMakerFrame(
                        id: JXLMakerLogic.nextSerial(),
                        picture: pic,
                        durationMs: JXLMakerLogic.clampDelay(Int(delayFieldText) ?? JXLMakerLogic.defaultDelayMs)
                    )
                    recordSource(name: displayName, size: fileSize, kind: .pictures, loops: nil)
                    commit(frames + [svgFrame], selected: [])
                    statusText = ""
                } else {
                    statusText = String(localized: "Reading \(displayName)")
                    let budgetLeft = max(0, JXLMakerLogic.framePixelsBudget - JXLMakerLogic.heldUniquePixels(in: frames))
                    let imported = try await Self.offMain {
                        try JXLMakerMediaReader.readImageOrAnimation(at: fileURL, remainingBudget: budgetLeft) { cur, total in
                            Task { @MainActor [weak self] in
                                self?.statusText = String(localized: "\(displayName) \u{00B7} Frame \(cur) of \(total)")
                                self?.progressFraction = Double(cur) / Double(max(1, total))
                            }
                        }
                    }
                    recordSource(name: displayName, size: fileSize, kind: imported.sourceKind, loops: imported.loops)
                    commit(frames + imported.frames, selected: [])
                    statusText = imported.note
                }
            } catch is CancellationError {
                statusText = String(localized: "Canceled")
            } catch {
                statusText = "\(displayName): \(JXLUserErrorFormatter.plainMessage(for: error))"
                unread += 1
                if firstFailure == nil { firstFailure = statusText }
            }
        }
        if !Task.isCancelled, unread > 0, ordered.count > 1 || notCopied > 0, let firstFailure {
            problemText = String(localized: "\(unread) photos could not be read: \(firstFailure)")
        }
    }

    public func prepareVideoTrimSession(for candidate: JXLVideoClipCandidate) async throws -> JXLVideoTrimSession {
        let videoURL: URL? = candidate.route.usesMediabunny ? nil : candidate.url
        let posterData: Data? = candidate.posterImage?.pngData()
        return try await engine.prepareVideoTrimSession(
            videoURL: videoURL,
            mimeType: candidate.route.mimeType,
            posterPNGData: posterData
        )
    }

    public func releaseVideoTrimSession(id: String) async {
        await engine.releaseVideoTrimSession(id: id)
    }

    public func confirmVideoTrim(_ choice: JXLVideoTrimChoice) {
        confirmVideoClip(
            start: choice.start,
            end: choice.end,
            fps: 30,
            longSide: max(choice.width, choice.height),
            targetWidth: choice.width,
            targetHeight: choice.height
        )
    }

    private func extractConfirmedClip(candidate: JXLVideoClipCandidate, selection: VideoClipSelection) async {
        statusText = String(localized: "Reading \(candidate.filename)")
        progressFraction = 0
        let budgetLeft = max(0, JXLMakerLogic.framePixelsBudget - JXLMakerLogic.heldUniquePixels(in: frames))
        do {
            let imported = try await JXLMakerMediaReader.extractVideoFrames(
                candidate: candidate,
                startSeconds: selection.start,
                endSeconds: selection.end,
                fps: selection.fps,
                longSide: selection.longSide,
                targetWidth: selection.targetWidth,
                targetHeight: selection.targetHeight,
                remainingBudget: budgetLeft,
                engine: engine
            ) { [weak self] cur, total in
                Task { @MainActor [weak self] in
                    self?.statusText = String(localized: "\(candidate.filename) \u{00B7} Frame \(cur) of \(total)")
                    self?.progressFraction = Double(cur) / Double(max(1, total))
                }
            }
            try Task.checkCancellation()
            recordSource(name: candidate.filename, size: candidate.fileSize, kind: .video, loops: nil)
            commit(frames + imported.frames, selected: [])
            statusText = imported.note
        } catch is CancellationError {
            statusText = String(localized: "Canceled")
        } catch let jxlErr as JXLError {
            statusText = "\(candidate.filename): \(JXLUserErrorFormatter.plainMessage(for: jxlErr))"
        } catch {
            statusText = "\(candidate.filename): \(JXLUserErrorFormatter.plainMessage(for: error))"
        }
    }

    public func confirmVideoClip(
        start: Double,
        end: Double,
        fps: Int = 30,
        longSide: Int = 1920,
        targetWidth: Int? = nil,
        targetHeight: Int? = nil
    ) {
        guard let candidate = pendingClip else { return }
        pendingClip = nil
        let selection = VideoClipSelection(
            start: start,
            end: end,
            fps: fps,
            longSide: longSide,
            targetWidth: targetWidth,
            targetHeight: targetHeight
        )
        isWorking = true
        statusText = String(localized: "Reading \(candidate.filename)")
        progressFraction = 0
        if clipContinuationState.withLock({ $0 != nil }) {
            settlePendingClipContinuation(with: selection)
        } else {
            activeTaskSlot.set(Task { [weak self] in
                guard let self else { return }
                defer { self.endWork() }
                await self.extractConfirmedClip(candidate: candidate, selection: selection)
            })
        }
    }

    public func cancelVideoClip() {
        statusText = ""
        settlePendingClipContinuation(with: nil)
    }

    public func dismissPendingClipIfUnsettled() {
        guard clipContinuationState.withLock({ $0 != nil }) || pendingClip != nil else { return }
        cancelVideoClip()
    }

    private func recordSource(name: String, size: Int, kind: JXLMakerSourceKind, loops: Int?) {
        sources.append(JXLMakerSourceRecord(name: name, size: size, kind: kind))
        if let loops, sources.count == 1, !loopsChosenByUser {
            loopsFieldText = loops > 0 ? "\(loops)" : ""
        }
        if !qualityChosenByUser {
            let hasVideo = sources.contains { $0.kind == .video }
            qualityChoice = hasVideo ? .high : .lossless
        }
    }

    private func cleanDisplayFilename(_ raw: String) -> String {
        if let dash = raw.firstIndex(of: "-"), raw[..<dash].allSatisfy(\.isNumber) {
            return String(raw[raw.index(after: dash)...])
        }
        return raw
    }

    private static func isUnsupportedVideoExtension(_ url: URL) -> Bool {
        let ext = url.pathExtension.lowercased()
        return ["avi", "flv", "wmv", "asf"].contains(ext)
    }


    public func makeAnimatedJPEGXL() {
        guard canMake else { return }
        let canvas = JXLMakerLogic.canvasSize(for: frames, settings: settings)
        let check = JXLMakerLogic.fitsBudget(frames: frames, canvas: canvas)
        guard check.ok else {
            if let msg = check.message {
                statusText = msg
            }
            return
        }

        let snapshotFrames = frames
        let snapshotSettings = settings
        let snapshotQuality = qualityChoice
        let snapshotEffort = min(9, max(1, effort))
        let snapshotLoops = parsedLoops
        let snapshotKey = currentStateKey
        let totalSourceSize = sources.reduce(0) { $0 + $1.size }
        let hasVideo = sources.contains { $0.kind == .video }
        let preferredBase = (sources.first?.name as NSString?)?.deletingPathExtension ?? "Animation"
        let outName = JXLFilesService.outputFilename(for: preferredBase.isEmpty ? "Animation" : preferredBase)

        isWorking = true
        progressFraction = 0
        statusText = String(localized: "Making the file")

        let task = Task {
            defer { endWork() }
            do {
                let prepared = try await Self.offMain {
                    try JXLMakerLogic.buildAnimationFrames(frames: snapshotFrames, settings: snapshotSettings)
                }
                let count = prepared.encodedFrames.count
                let opts = JXLEncodeOptions(
                    fidelity: snapshotQuality.fidelity,
                    effort: snapshotEffort,
                    preserveMetadata: false
                )
                let progressHandler: @Sendable (Double) -> Void = { [weak self] frac in
                    Task { @MainActor [weak self] in
                        let currentFrame = min(count, max(1, Int(ceil(frac * Double(count)))))
                        self?.statusText = String(localized: "Making frame \(currentFrame) of \(count)")
                        self?.progressFraction = frac
                    }
                }
                let encoded: JXLAnimationEncodeOutput
                do {
                    encoded = try await engine.encodeAnimation(
                        width: prepared.width,
                        height: prepared.height,
                        loops: snapshotLoops,
                        frames: prepared.encodedFrames,
                        options: opts,
                        onProgress: progressHandler
                    )
                } catch let jxlErr as JXLError where !Task.isCancelled && jxlErr.isTransientWorkerFailure {
                    encoded = try await engine.encodeAnimation(
                        width: prepared.width,
                        height: prepared.height,
                        loops: snapshotLoops,
                        frames: prepared.encodedFrames,
                        options: opts,
                        onProgress: progressHandler
                    )
                }
                try Task.checkCancellation()
                let slotDir = FileManager.default.temporaryDirectory
                    .appendingPathComponent("jxl-maker-out", isDirectory: true)
                    .appendingPathComponent(UUID().uuidString.lowercased(), isDirectory: true)
                try FileManager.default.createDirectory(at: slotDir, withIntermediateDirectories: true)
                try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(encoded.bytes.count), at: slotDir)
                let outURL = slotDir.appendingPathComponent(outName, isDirectory: false)
                do {
                    try encoded.bytes.write(to: outURL, options: .atomic)
                } catch {
                    try? FileManager.default.removeItem(at: slotDir)
                    throw JXLDiskSpace.normalizeWriteError(error)
                }

                let exact = snapshotQuality == .lossless
                    && JXLMakerLogic.isEveryFrameExact(frames: snapshotFrames, settings: snapshotSettings)
                let previousURL = self.result?.fileURL
                if let previousURL,
                   previousURL.resolvingSymlinksInPath().standardizedFileURL.path != outURL.resolvingSymlinksInPath().standardizedFileURL.path {
                    self.removeSupersededOutputFile(previousURL)
                }
                self.result = EncodedAnimationResult(
                    jxlBytes: encoded.bytes,
                    fileURL: outURL,
                    outputFilename: outName,
                    sourceBytes: totalSourceSize,
                    hasVideoSource: hasVideo,
                    everyFrameExact: exact,
                    stateKey: snapshotKey
                )
                self.savedToPhotos = false
                self.statusText = ""
            } catch {
                guard !Task.isCancelled else { return }
                if error is CancellationError {
                    statusText = String(localized: "Canceled")
                } else if (error as? JXLError)?.errorCode == .memory {
                    statusText = String(localized: "Out of memory. Try fewer frames or a smaller scale.")
                } else {
                    statusText = JXLUserErrorFormatter.plainMessage(for: error)
                }
            }
        }
        making = (task, snapshotKey)
        activeTaskSlot.set(task)
    }

    public func saveResultToPhotos() async -> Bool {
        guard let result else { return false }
        do {
            _ = try await JXLPhotosService.saveJPEGXLFileToPhotoLibrary(
                fileURL: result.fileURL,
                preferredFilename: result.outputFilename
            )
            savedToPhotos = true
            return true
        } catch {
            if JXLUserErrorFormatter.isUserCanceled(error) { return false }
            problemText = String(localized: "Save to Photos failed: \(JXLUserErrorFormatter.plainMessage(for: error))")
            return false
        }
    }

    public func prepareFilesExport() {
        guard let result else { return }
        if FileManager.default.fileExists(atPath: result.fileURL.path) {
            exportDocument = JXLFileDocument(fileURL: result.fileURL)
        } else {
            exportDocument = JXLFileDocument(data: result.jxlBytes)
        }
        isPresentingExporter = true
    }

    public func pasteFromClipboard() {
        guard UIPasteboard.general.hasImages else {
            statusText = String(localized: "No image found on the clipboard.")
            problemText = statusText
            return
        }
        activeTaskSlot.cancel()
        settlePendingClipContinuation()
        activeTaskSlot.set(Task {
            isWorking = true
            statusText = String(localized: "Reading pasted images")
            let staged = await JXLDropStager.stagePasteboard(allowVideo: false)
            defer {
                if let directory = staged.stagingDirectory { try? FileManager.default.removeItem(at: directory) }
            }
            guard !Task.isCancelled else {
                isWorking = false
                statusText = String(localized: "Canceled")
                return
            }
            guard !staged.urls.isEmpty else {
                isWorking = false
                statusText = JXLDropStager.emptyReason(String(localized: "No image found on the clipboard."))
                problemText = statusText
                return
            }
            await ingestURLsSequentially(staged.urls, alreadySorted: true)
        })
    }

}
