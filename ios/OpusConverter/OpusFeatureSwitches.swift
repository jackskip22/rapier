import Foundation

/// Every output format is free on iPhone and iPad. The page still reads the mode, so the one value stays in its messages.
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
    /// App lead switch: when true, Opus.html runs headless in WKWebView (`__RAPIER_NATIVE_CHROME = 'native'`)
    /// and native Liquid Glass SwiftUI renders the control registry. When false, WKWebView shows Opus.html directly.
    static let nativeInterfaceDefault: Bool = true

    static var isNativeInterfaceEnabled: Bool {
        if let env = ProcessInfo.processInfo.environment["OPUS_NATIVE_CHROME"] {
            if env == "0" || env.lowercased() == "false" || env.lowercased() == "web" {
                return false
            }
            if env == "1" || env.lowercased() == "true" || env.lowercased() == "native" {
                return true
            }
        }
        return nativeInterfaceDefault
    }
}
