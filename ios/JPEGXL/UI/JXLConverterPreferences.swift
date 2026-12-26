// SPDX-License-Identifier: MIT
import Foundation

public enum JXLQualityChoice: Int, CaseIterable, Identifiable, Sendable {
    case high = 90
    case veryHigh = 95
    case lossless = 100

    public static let defaultChoice: JXLQualityChoice = .high

    public var id: Int { rawValue }

    public var label: String {
        switch self {
        case .high: return String(localized: "High")
        case .veryHigh: return String(localized: "Very high")
        case .lossless: return String(localized: "Lossless")
        }
    }

    public static func nearest(to value: Int) -> JXLQualityChoice {
        let clamped = min(100, max(1, value))
        if clamped <= 92 {
            return .high
        } else if clamped <= 97 {
            return .veryHigh
        } else {
            return .lossless
        }
    }

    public static func nearestSmaller(to value: Int) -> JXLQualityChoice {
        value <= 92 ? .high : .veryHigh
    }
}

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

    public static func nearest(to bytes: Int) -> JXLSizeLimitChoice {
        allCases.min(by: { abs($0.rawValue - bytes) < abs($1.rawValue - bytes) }) ?? .defaultChoice
    }
}

public enum JXLByteLimitParser: Sendable {
    public static let minBytes = 1_000
    public static let maxBytes = 1_000_000_000

    public static func clamp(_ bytes: Int) -> Int {
        min(maxBytes, max(minBytes, bytes))
    }

    public static func parse(_ words: String) -> Int? {
        let typed = words.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let parts = typed.split(separator: ",", omittingEmptySubsequences: false)
        let commaIsPoint = parts.count == 2 && !typed.contains(".") && parts[1].prefix { $0.isNumber }.count != 3
        let cleaned = typed.replacingOccurrences(of: ",", with: commaIsPoint ? "." : "")
        if cleaned.isEmpty {
            return 0
        }
        var index = cleaned.startIndex
        var dotCount = 0
        var digitCount = 0
        while index < cleaned.endIndex {
            let ch = cleaned[index]
            if ch >= "0" && ch <= "9" {
                digitCount += 1
                index = cleaned.index(after: index)
            } else if ch == "." {
                dotCount += 1
                if dotCount > 1 {
                    return nil
                }
                index = cleaned.index(after: index)
            } else {
                break
            }
        }
        guard digitCount > 0,
              let value = Double(String(cleaned[..<index])),
              value.isFinite else {
            return nil
        }
        let unitText = cleaned[index...].trimmingCharacters(in: .whitespaces)
        let multiplier: Double
        switch unitText {
        case "", "k", "kb":
            multiplier = 1_000
        case "b", "byte", "bytes":
            multiplier = 1
        case "m", "mb":
            multiplier = 1_000_000
        case "g", "gb":
            multiplier = 1_000_000_000
        default:
            return nil
        }
        let scaled = (value * multiplier).rounded()
        guard scaled >= Double(minBytes), scaled <= Double(maxBytes) else {
            return nil
        }
        return Int(scaled)
    }

    public static func format(_ bytes: Int) -> String {
        guard bytes > 0 else { return "" }
        if bytes >= 1_000_000 {
            let hundredths = Int((Double(bytes) / 10_000.0).rounded())
            let whole = hundredths / 100
            let frac = hundredths % 100
            if frac == 0 {
                return "\(whole) MB"
            } else if frac % 10 == 0 {
                return "\(whole).\(frac / 10) MB"
            } else {
                return String(format: "%d.%02d MB", whole, frac)
            }
        }
        let tenths = Int((Double(bytes) / 100.0).rounded())
        let whole = tenths / 10
        let frac = tenths % 10
        if frac == 0 {
            return "\(whole) KB"
        }
        return "\(whole).\(frac) KB"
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
        case .original: return String(localized: "Original")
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
    public static let slowEffortWarning = String(localized: "A 12 MP photo can take 20 to 30 minutes, depending on your device.")
    public static let downsizeLargeImagesKey = "downsizeLargeImages"

    private enum Keys {
        static let quality = "jxlQuality"
        static let smallerQuality = "jxlSmallerQuality"
        static let effort = "jxlEffort"
        static let sizeLimitEnabled = "jxlSizeLimitEnabled"
        static let sizeLimitChoice = "jxlSizeLimitChoice"
        static let sizeLimitBytes = "jxlSizeLimitBytes"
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
            sizeLimitBytes,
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
    public var sizeLimitChoice: JXLSizeLimitChoice {
        didSet {
            if sizeLimitBytes != sizeLimitChoice.rawValue {
                sizeLimitBytes = sizeLimitChoice.rawValue
            }
        }
    }
    public var sizeLimitBytes: Int {
        didSet {
            let clamped = JXLByteLimitParser.clamp(sizeLimitBytes)
            if sizeLimitBytes != clamped {
                sizeLimitBytes = clamped
                return
            }
            if let exact = JXLSizeLimitChoice(rawValue: clamped), sizeLimitChoice != exact {
                sizeLimitChoice = exact
            }
        }
    }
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

    public var qualityChoice: JXLQualityChoice {
        get { JXLQualityChoice.nearest(to: qualityNumber) }
        set {
            qualityNumber = newValue.rawValue
            if newValue != .lossless {
                smallerQuality = newValue.rawValue
            }
        }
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
        keepScreenAwake: Bool = false,
        sizeLimitBytes: Int? = nil
    ) {
        let choice = JXLQualityChoice.nearest(to: qualityNumber)
        let smallerChoice = choice != .lossless ? choice : JXLQualityChoice.nearestSmaller(to: smallerQuality)
        let clampedLimitBytes = JXLByteLimitParser.clamp(sizeLimitBytes ?? sizeLimitChoice.rawValue)
        self.qualityNumber = choice.rawValue
        self.smallerQuality = smallerChoice.rawValue
        self.effort = min(10, max(1, effort))
        self.sizeLimitEnabled = sizeLimitEnabled
        self.sizeLimitChoice = JXLSizeLimitChoice(rawValue: clampedLimitBytes) ?? sizeLimitChoice
        self.sizeLimitBytes = clampedLimitBytes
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
            maxBytes: sizeLimitEnabled && !isExact ? sizeLimitBytes : nil,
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
        let storedQualityObj = defaults.object(forKey: Keys.quality) as? Int
        let storedSmallerObj = defaults.object(forKey: Keys.smallerQuality) as? Int
        let migratedChoice = JXLQualityChoice.nearest(to: storedQualityObj ?? JXLQualityChoice.defaultChoice.rawValue)
        let migratedSmaller = migratedChoice != .lossless
            ? migratedChoice
            : JXLQualityChoice.nearestSmaller(to: storedSmallerObj ?? JXLQualityChoice.defaultChoice.rawValue)
        let clampedQuality = migratedChoice.rawValue
        let clampedSmaller = migratedSmaller.rawValue
        if let storedQualityObj, storedQualityObj != clampedQuality {
            defaults.set(clampedQuality, forKey: Keys.quality)
        }
        if let storedSmallerObj, storedSmallerObj != clampedSmaller {
            defaults.set(clampedSmaller, forKey: Keys.smallerQuality)
        }
        let rawEffort = defaults.object(forKey: Keys.effort) as? Int ?? 7
        let enabled = defaults.object(forKey: Keys.sizeLimitEnabled) as? Bool ?? false
        let rawLimit = defaults.object(forKey: Keys.sizeLimitChoice) as? Int ?? JXLSizeLimitChoice.defaultChoice.rawValue
        let fallbackChoice = JXLSizeLimitChoice(rawValue: rawLimit) ?? .defaultChoice
        let storedLimitBytes = defaults.object(forKey: Keys.sizeLimitBytes) as? Int
        let limitBytes = JXLByteLimitParser.clamp(storedLimitBytes ?? fallbackChoice.rawValue)
        let limitChoice = JXLSizeLimitChoice(rawValue: limitBytes) ?? fallbackChoice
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
            keepScreenAwake: keepAwake,
            sizeLimitBytes: limitBytes
        )
    }

    public func save(to defaults: UserDefaults) {
        let choice = JXLQualityChoice.nearest(to: qualityNumber)
        let smallerChoice = choice != .lossless ? choice : JXLQualityChoice.nearestSmaller(to: smallerQuality)
        defaults.set(choice.rawValue, forKey: Keys.quality)
        defaults.set(smallerChoice.rawValue, forKey: Keys.smallerQuality)
        defaults.set(effort, forKey: Keys.effort)
        defaults.set(sizeLimitEnabled, forKey: Keys.sizeLimitEnabled)
        defaults.set(sizeLimitChoice.rawValue, forKey: Keys.sizeLimitChoice)
        defaults.set(sizeLimitBytes, forKey: Keys.sizeLimitBytes)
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
