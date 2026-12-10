// SPDX-License-Identifier: MIT
// Converter settings and UserDefaults persistence for Advanced controls (`Quality number`, `Effort`,
// `Size limit`, `Longer side`, `Remove location`, `Progressive`) and the large-photo switch
// (`downsizeLargeImages`), matching the web converter's stored preferences while keeping factory defaults unchanged.
import Foundation

public enum JXLSizeLimitChoice: Int, CaseIterable, Identifiable, Sendable {
    case kb100 = 100_000
    case kb250 = 250_000
    case kb500 = 500_000
    case mb1 = 1_000_000
    case mb2 = 2_000_000

    public static let defaultChoice: JXLSizeLimitChoice = .kb500

    public var id: Int { rawValue }

    public var label: String {
        switch self {
        case .kb100: return "100 KB"
        case .kb250: return "250 KB"
        case .kb500: return "500 KB"
        case .mb1: return "1 MB"
        case .mb2: return "2 MB"
        }
    }
}

public enum JXLLongerSideChoice: Int, CaseIterable, Identifiable, Sendable {
    case original = 0
    case px1920 = 1920
    case px1280 = 1280
    case px640 = 640

    public var id: Int { rawValue }

    public var label: String {
        switch self {
        case .original: return "Original"
        case .px1920: return "1920"
        case .px1280: return "1280"
        case .px640: return "640"
        }
    }

    public var pixelLimit: Int? {
        rawValue > 0 ? rawValue : nil
    }
}

public struct JXLConverterPreferences: Equatable, Sendable {
    public static let slowEffortWarning = "A 12 MP photo can take 20 to 30 minutes, depending on your device."
    public static let downsizeLargeImagesKey = "downsizeLargeImages"

    private enum Keys {
        static let quality = "jxlQuality"
        static let smallerQuality = "jxlSmallerQuality"
        static let effort = "jxlEffort"
        static let sizeLimitEnabled = "jxlSizeLimitEnabled"
        static let sizeLimitChoice = "jxlSizeLimitChoice"
        static let longerSide = "jxlLongerSide"
        static let removeLocation = "jxlRemoveLocation"
        static let progressive = "jxlProgressive"
        static let downsizeLargeImages = JXLConverterPreferences.downsizeLargeImagesKey
        static let convertNewPictures = "jxlConvertNewPictures"
        static let includeCameraPhotos = "jxlIncludeCameraPhotos"
        static let deleteVerifiedOriginals = "jxlDeleteVerifiedOriginals"
        static let keepScreenAwake = "jxlKeepScreenAwake"
        static let all = [
            quality,
            smallerQuality,
            effort,
            sizeLimitEnabled,
            sizeLimitChoice,
            longerSide,
            removeLocation,
            progressive,
            downsizeLargeImages,
            convertNewPictures,
            includeCameraPhotos,
            deleteVerifiedOriginals,
            keepScreenAwake,
        ]
    }

    public var qualityNumber: Int
    public var smallerQuality: Int
    public var effort: Int
    public var sizeLimitEnabled: Bool
    public var sizeLimitChoice: JXLSizeLimitChoice
    public var longerSide: JXLLongerSideChoice
    public var removeLocation: Bool
    public var progressive: Bool
    public var downsizeLargeImages: Bool
    public var convertNewPictures: Bool
    public var includeCameraPhotos: Bool
    public var deleteVerifiedOriginals: Bool
    public var keepScreenAwake: Bool

    public var convertsSavedPicturesAndScreenshots: Bool {
        convertNewPictures
    }

    public var convertsCameraPhotos: Bool {
        convertNewPictures && includeCameraPhotos
    }

    public init(
        qualityNumber: Int = 90,
        smallerQuality: Int = 90,
        effort: Int = 7,
        sizeLimitEnabled: Bool = false,
        sizeLimitChoice: JXLSizeLimitChoice = .defaultChoice,
        longerSide: JXLLongerSideChoice = .original,
        removeLocation: Bool = false,
        progressive: Bool = false,
        downsizeLargeImages: Bool = true,
        convertNewPictures: Bool = false,
        includeCameraPhotos: Bool = false,
        deleteVerifiedOriginals: Bool = false,
        keepScreenAwake: Bool = false
    ) {
        let clampedQuality = min(100, max(1, qualityNumber))
        let clampedSmaller = min(99, max(1, smallerQuality))
        self.qualityNumber = clampedQuality
        self.smallerQuality = clampedQuality < 100 ? clampedQuality : clampedSmaller
        self.effort = min(10, max(1, effort))
        self.sizeLimitEnabled = sizeLimitEnabled
        self.sizeLimitChoice = sizeLimitChoice
        self.longerSide = longerSide
        self.removeLocation = removeLocation
        self.progressive = progressive
        self.downsizeLargeImages = downsizeLargeImages
        self.convertNewPictures = convertNewPictures
        self.includeCameraPhotos = includeCameraPhotos
        self.deleteVerifiedOriginals = deleteVerifiedOriginals
        self.keepScreenAwake = keepScreenAwake
    }

    public func makeEncodeOptions() -> JXLEncodeOptions {
        let isExact = qualityNumber >= 100
        return JXLEncodeOptions(
            fidelity: isExact ? .exact : .lossy(quality: Double(qualityNumber)),
            effort: effort,
            progressive: progressive,
            jpegMode: isExact ? .preserveExactBytes : .reencodePixels,
            gainMapInContainer: true,
            maxBytes: sizeLimitEnabled && !isExact ? sizeLimitChoice.rawValue : nil,
            preserveMetadata: true,
            longerSide: isExact ? nil : longerSide.pixelLimit,
            removeLocation: removeLocation,
            compareCarriedJPEG: !isExact
        )
    }

    public static func reset(in defaults: UserDefaults) {
        for key in Keys.all {
            defaults.removeObject(forKey: key)
        }
    }

    public static func load(from defaults: UserDefaults) -> JXLConverterPreferences {
        let rawQuality = defaults.object(forKey: Keys.quality) as? Int ?? 90
        let clampedQuality = min(100, max(1, rawQuality))
        let rawSmaller = defaults.object(forKey: Keys.smallerQuality) as? Int ?? (clampedQuality < 100 ? clampedQuality : 90)
        let clampedSmaller = min(99, max(1, rawSmaller))
        let rawEffort = defaults.object(forKey: Keys.effort) as? Int ?? 7
        let enabled = defaults.object(forKey: Keys.sizeLimitEnabled) as? Bool ?? false
        let rawLimit = defaults.object(forKey: Keys.sizeLimitChoice) as? Int ?? JXLSizeLimitChoice.defaultChoice.rawValue
        let limitChoice = JXLSizeLimitChoice(rawValue: rawLimit) ?? .defaultChoice
        let rawSide = defaults.object(forKey: Keys.longerSide) as? Int ?? 0
        let sideChoice = JXLLongerSideChoice(rawValue: rawSide) ?? .original
        let removeLoc = defaults.object(forKey: Keys.removeLocation) as? Bool ?? false
        let prog = defaults.object(forKey: Keys.progressive) as? Bool ?? false
        let downsizeLarge = (defaults.object(forKey: Keys.downsizeLargeImages) as? Bool) ?? true
        let convertNew = (defaults.object(forKey: Keys.convertNewPictures) as? Bool) ?? false
        let includeCam = (defaults.object(forKey: Keys.includeCameraPhotos) as? Bool) ?? false
        let deleteOrig = (defaults.object(forKey: Keys.deleteVerifiedOriginals) as? Bool) ?? false
        let keepAwake = (defaults.object(forKey: Keys.keepScreenAwake) as? Bool) ?? false

        return JXLConverterPreferences(
            qualityNumber: clampedQuality,
            smallerQuality: clampedSmaller,
            effort: min(10, max(1, rawEffort)),
            sizeLimitEnabled: enabled,
            sizeLimitChoice: limitChoice,
            longerSide: sideChoice,
            removeLocation: removeLoc,
            progressive: prog,
            downsizeLargeImages: downsizeLarge,
            convertNewPictures: convertNew,
            includeCameraPhotos: includeCam,
            deleteVerifiedOriginals: deleteOrig,
            keepScreenAwake: keepAwake
        )
    }

    public func save(to defaults: UserDefaults) {
        defaults.set(qualityNumber, forKey: Keys.quality)
        defaults.set(smallerQuality, forKey: Keys.smallerQuality)
        defaults.set(effort, forKey: Keys.effort)
        defaults.set(sizeLimitEnabled, forKey: Keys.sizeLimitEnabled)
        defaults.set(sizeLimitChoice.rawValue, forKey: Keys.sizeLimitChoice)
        defaults.set(longerSide.rawValue, forKey: Keys.longerSide)
        defaults.set(removeLocation, forKey: Keys.removeLocation)
        defaults.set(progressive, forKey: Keys.progressive)
        defaults.set(downsizeLargeImages, forKey: Keys.downsizeLargeImages)
        defaults.set(convertNewPictures, forKey: Keys.convertNewPictures)
        defaults.set(includeCameraPhotos, forKey: Keys.includeCameraPhotos)
        defaults.set(deleteVerifiedOriginals, forKey: Keys.deleteVerifiedOriginals)
        defaults.set(keepScreenAwake, forKey: Keys.keepScreenAwake)
    }
}
