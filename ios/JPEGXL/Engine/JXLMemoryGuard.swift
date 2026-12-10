// SPDX-License-Identifier: MIT
// Guards both the host process (`os_proc_available_memory()`) and `WKWebView`'s out-of-process
// `com.apple.WebKit.WebContent` Jetsam ceiling (~2,048 MB ActiveHard on iPhone, higher on iPad).
// Models rapier-jxl's >40 MP 4-MP band coder and triggers worker recycling after large jobs so
// grown `WebAssembly.Memory` linear pages are returned to iOS promptly.
import Darwin
import Foundation
import os
import UIKit

public struct JXLMemoryEstimate: Equatable, Sendable {
    public let pixels: Int
    public let estimatedHostBytes: UInt64
    public let estimatedWebContentBytes: UInt64
    public let usesBandCoding: Bool
    public let recycleWorkerAfterJob: Bool
}

public struct JXLMemoryGuard: Sendable {
    public enum DeviceClass: Equatable, Sendable {
        case phone
        case pad
    }

    /// Safe WebContent working ceiling well below iOS's 2,048 MB `ActiveHard` Jetsam kill threshold on iPhone.
    public static let phoneWebContentBudgetBytes: UInt64 = 1_450 * 1_048_576
    public static let padWebContentBudgetBytes: UInt64 = 2_300 * 1_048_576
    /// Minimum free host memory floor kept untouched for PhotoKit, UIKit, and system services.
    public static let hostSafetyFloorBytes: UInt64 = 128 * 1_048_576
    /// Above 40,000,000 pixels, rapier-jxl codes stills in ~4 MP bands (`types.d.mts`).
    public static let bandCodingThresholdPixels: Int = 40_000_000
    public static let bandWindowPixels: Int = 4_194_304
    /// Recycle the worker after >= 20 MP jobs so monotonic Wasm linear memory pages return to the OS.
    public static let recycleThresholdPixels: Int = 20_000_000

    private let availableMemoryProvider: @Sendable () -> UInt64
    private let deviceClass: DeviceClass

    public init(
        deviceClass: DeviceClass? = nil,
        availableMemoryProvider: (@Sendable () -> UInt64)? = nil
    ) {
        if let deviceClass {
            self.deviceClass = deviceClass
        } else {
            self.deviceClass = Self.detectDeviceClass()
        }
        self.availableMemoryProvider = availableMemoryProvider ?? {
            UInt64(os_proc_available_memory())
        }
    }

    public var availableHostMemoryBytes: UInt64 {
        availableMemoryProvider()
    }

    public var webContentBudgetBytes: UInt64 {
        deviceClass == .pad ? Self.padWebContentBudgetBytes : Self.phoneWebContentBudgetBytes
    }

    public func estimate(
        width: Int,
        height: Int,
        bitDepth: Int = 8,
        effort: Int = 7,
        isLosslessJPEGRecompress: Bool = false,
        hostDecodedPixels: Bool = false,
        inputFileBytes: Int = 0
    ) throws -> JXLMemoryEstimate {
        guard width > 0, height > 0 else {
            throw JXLError(code: "JXL_DIMENSIONS", message: "Image dimensions (\(width)x\(height)) must be positive.")
        }
        let (pixels, overflow) = width.multipliedReportingOverflow(by: height)
        if overflow || pixels > 268_435_456 {
            throw JXLError(code: "JXL_DIMENSIONS", message: "Image dimensions (\(width)x\(height)) exceed iOS 268 MP ceiling.")
        }

        let bytesPerSample = bitDepth > 8 ? 2 : 1
        let fullRasterBytes = UInt64(pixels) * 4 * UInt64(bytesPerSample)
        let usesBands = !isLosslessJPEGRecompress && pixels > Self.bandCodingThresholdPixels
        let activePixels = usesBands ? min(pixels, Self.bandWindowPixels * 2) : pixels

        // Base Wasm + JS runtime overhead inside WebContent (~64 MB).
        let runtimeOverhead: UInt64 = 64 * 1_048_576

        let webWorkingBytes: UInt64
        if isLosslessJPEGRecompress {
            // JPEG coefficient transcoding holds DCT blocks + Brotli reconstruction buffers (~6x compressed size + 4 bytes/px).
            webWorkingBytes = runtimeOverhead + UInt64(max(inputFileBytes, 1) * 6) + UInt64(pixels) * 4
        } else {
            // Efforts 6-10 run SSIMULACRA 2 + Float32 XYB search (~20 bytes per active pixel); efforts 1-5 ~12 bytes.
            let perActivePixel: UInt64 = effort >= 6 ? 20 : 12
            webWorkingBytes = runtimeOverhead + fullRasterBytes + UInt64(activePixels) * perActivePixel
        }

        let hostWorkingBytes: UInt64
        if hostDecodedPixels {
            // Host ImageIO decode holds 1x decoded RGBA buffer while streaming over loopback + 32 MB scratch.
            hostWorkingBytes = fullRasterBytes + 32 * 1_048_576
        } else {
            // Pass-through file bytes stream over loopback with minimal host footprint.
            hostWorkingBytes = UInt64(max(inputFileBytes, 4 * 1_048_576)) + 24 * 1_048_576
        }

        let shouldRecycle = pixels >= Self.recycleThresholdPixels || webWorkingBytes >= 512 * 1_048_576
        return JXLMemoryEstimate(
            pixels: pixels,
            estimatedHostBytes: hostWorkingBytes,
            estimatedWebContentBytes: webWorkingBytes,
            usesBandCoding: usesBands,
            recycleWorkerAfterJob: shouldRecycle
        )
    }

    /// Verifies that both the host app and `WKWebView`'s `WebContent` process can hold the job safely.
    @discardableResult
    public func checkAdmission(
        width: Int,
        height: Int,
        bitDepth: Int = 8,
        effort: Int = 7,
        isLosslessJPEGRecompress: Bool = false,
        hostDecodedPixels: Bool = false,
        inputFileBytes: Int = 0
    ) throws -> JXLMemoryEstimate {
        let est = try estimate(
            width: width,
            height: height,
            bitDepth: bitDepth,
            effort: effort,
            isLosslessJPEGRecompress: isLosslessJPEGRecompress,
            hostDecodedPixels: hostDecodedPixels,
            inputFileBytes: inputFileBytes
        )

        if est.estimatedWebContentBytes > webContentBudgetBytes {
            let neededMB = est.estimatedWebContentBytes / 1_048_576
            let limitMB = webContentBudgetBytes / 1_048_576
            throw JXLError(
                code: "JXL_MEMORY",
                message: "Image (\(width)x\(height), \(bitDepth)-bit, effort \(effort)) needs ~\(neededMB) MB in WebContent, exceeding this device's \(limitMB) MB safe WebKit ceiling."
            )
        }

        let available = availableHostMemoryBytes
        let requiredHost = est.estimatedHostBytes + Self.hostSafetyFloorBytes
        if available > 0 && available < requiredHost {
            let availMB = available / 1_048_576
            let reqMB = requiredHost / 1_048_576
            throw JXLError(
                code: "JXL_MEMORY",
                message: "Insufficient free app memory (\(availMB) MB available, \(reqMB) MB required with safety reserve) for \(width)x\(height) image."
            )
        }

        return est
    }

    private static let cachedDeviceClass = OSAllocatedUnfairLock<DeviceClass?>(initialState: nil)

    @MainActor
    public static func primeMainActorDeviceClass() {
        let resolved: DeviceClass = UIDevice.current.userInterfaceIdiom == .pad ? .pad : .phone
        cachedDeviceClass.withLock { $0 = resolved }
    }

    private static func detectDeviceClass() -> DeviceClass {
        if let cached = cachedDeviceClass.withLock({ $0 }) {
            return cached
        }
        if Thread.isMainThread {
            return MainActor.assumeIsolated {
                let resolved: DeviceClass = UIDevice.current.userInterfaceIdiom == .pad ? .pad : .phone
                cachedDeviceClass.withLock { $0 = resolved }
                return resolved
            }
        }
        return .phone
    }
}
