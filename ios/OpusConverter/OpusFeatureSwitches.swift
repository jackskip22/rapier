import Foundation

enum OpusPricingMode: String, Codable, CaseIterable, Sendable {
    case allFormatsFree

    var allFormatsFree: Bool {
        self == .allFormatsFree
    }
}

final class OpusPricingSwitch: Sendable {
    static let shared = OpusPricingSwitch()

    private init() {}

    var currentMode: OpusPricingMode { .allFormatsFree }
}

enum OpusFeatureSwitches {
    static let nativeInterfaceDefault: Bool = true

    static var isNativeInterfaceEnabled: Bool {
        #if DEBUG
        if let env = ProcessInfo.processInfo.environment["OPUS_NATIVE_CHROME"] {
            if env == "0" || env.lowercased() == "false" || env.lowercased() == "web" {
                return false
            }
            if env == "1" || env.lowercased() == "true" || env.lowercased() == "native" {
                return true
            }
        }
        #endif
        return nativeInterfaceDefault
    }
}
