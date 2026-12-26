// SPDX-License-Identifier: MIT
import Darwin
import Foundation
import Synchronization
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

    public static let phoneWebContentBudgetBytes: UInt64 = 1_450 * 1_048_576
    public static let padWebContentBudgetBytes: UInt64 = 2_300 * 1_048_576
    public static let hostSafetyFloorBytes: UInt64 = 128 * 1_048_576
    public static let bandCodingThresholdPixels: Int = 40_000_000
    public static let bandWindowPixels: Int = 4_194_304
    public static let recycleThresholdPixels: Int = 4_000_000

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
        let defaultProvider: @Sendable () -> UInt64 = {
            UInt64(os_proc_available_memory())
        }
        self.availableMemoryProvider = availableMemoryProvider ?? defaultProvider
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
        readsHDRFile: Bool = false,
        inputFileBytes: Int = 0
    ) throws -> JXLMemoryEstimate {
        guard width > 0, height > 0 else {
            throw JXLError(code: "JXL_DIMENSIONS", message: "Image dimensions (\(width)x\(height)) must be positive.")
        }
        let (pixels, overflow) = width.multipliedReportingOverflow(by: height)
        if overflow || pixels > 268_435_456 {
            throw JXLError(code: "JXL_DIMENSIONS", message: "Image dimensions (\(width)x\(height)) exceed iOS 268 MP ceiling.")
        }

        let bytesPerSample = bitDepth > 16 ? 4 : bitDepth > 8 ? 2 : 1
        let fullRasterBytes = UInt64(pixels) * 4 * UInt64(bytesPerSample)
        let usesBands = !isLosslessJPEGRecompress && pixels > Self.bandCodingThresholdPixels
        let activePixels = usesBands ? min(pixels, Self.bandWindowPixels * 2) : pixels

        let runtimeOverhead: UInt64 = 64 * 1_048_576

        let webWorkingBytes: UInt64
        if isLosslessJPEGRecompress {
            webWorkingBytes = runtimeOverhead + UInt64(max(inputFileBytes, 1) * 6) + UInt64(pixels) * 4
        } else {
            let perActivePixel: UInt64 = effort >= 6 ? 20 : 12
            let encoding = fullRasterBytes + UInt64(activePixels) * perActivePixel
            let file = UInt64(max(inputFileBytes, 0))
            webWorkingBytes = runtimeOverhead + (readsHDRFile ? fullRasterBytes + file + max(file, encoding) : encoding)
        }

        let hostWorkingBytes: UInt64
        if hostDecodedPixels {
            hostWorkingBytes = fullRasterBytes + 32 * 1_048_576
        } else {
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

    @discardableResult
    public func checkAdmission(
        width: Int,
        height: Int,
        bitDepth: Int = 8,
        effort: Int = 7,
        isLosslessJPEGRecompress: Bool = false,
        hostDecodedPixels: Bool = false,
        readsHDRFile: Bool = false,
        inputFileBytes: Int = 0
    ) throws -> JXLMemoryEstimate {
        let est = try estimate(
            width: width,
            height: height,
            bitDepth: bitDepth,
            effort: effort,
            isLosslessJPEGRecompress: isLosslessJPEGRecompress,
            hostDecodedPixels: hostDecodedPixels,
            readsHDRFile: readsHDRFile,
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

    private static let cachedDeviceClass = Mutex<DeviceClass?>(nil)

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
