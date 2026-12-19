// SPDX-License-Identifier: AGPL-3.0-only
import Foundation

struct WatercolorFeedbackDraft: Equatable, Sendable {
    var message = "" {
        didSet {
            if message != oldValue { reportID = UUID() }
        }
    }
    private(set) var reportID: UUID = UUID()

    func reportURL(version: String = WatercolorFeedback.appVersion) throws -> URL {
        try WatercolorFeedback.reportURL(message: message, version: version, id: reportID)
    }
}

enum WatercolorFeedback {
    enum ValidationError: Error, Equatable {
        case emptyMessage
        case messageTooLong
        case invalidVersion
        case invalidID
        case reportTooLarge
        case invalidURL
    }

    static var appVersion: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
    }

    private static let trimCharacters = CharacterSet(charactersIn:
        "\u{0009}\u{000A}\u{000B}\u{000C}\u{000D}\u{0020}\u{00A0}\u{1680}" +
        "\u{2000}\u{2001}\u{2002}\u{2003}\u{2004}\u{2005}\u{2006}\u{2007}\u{2008}\u{2009}\u{200A}" +
        "\u{2028}\u{2029}\u{202F}\u{205F}\u{3000}\u{FEFF}"
    )
    private static let validationID = UUID(uuid: (0, 0, 0, 0, 0, 0, 0x40, 0, 0x80, 0, 0, 0, 0, 0, 0, 0))

    static func trimmedMessage(_ message: String) -> String {
        message.trimmingCharacters(in: trimCharacters)
    }

    static func validationError(for message: String, version: String = WatercolorFeedback.appVersion) -> ValidationError? {
        do {
            _ = try reportData(message: message, version: version, id: validationID)
            return nil
        } catch let error as ValidationError {
            return error
        } catch {
            return .invalidURL
        }
    }

    static func isValidMessage(_ message: String) -> Bool {
        validationError(for: message) == nil
    }

    static func reportURL(message: String, version: String = WatercolorFeedback.appVersion, id: UUID = UUID()) throws -> URL {
        let data = try reportData(message: message, version: version, id: id)
        let encoded = data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        guard let url = URL(string: "https://rapier.website/feedback#r=" + encoded) else {
            throw ValidationError.invalidURL
        }
        return url
    }

    private static func reportData(message: String, version: String, id: UUID) throws -> Data {
        let text = trimmedMessage(message)
        guard !text.isEmpty else { throw ValidationError.emptyMessage }
        guard text.utf16.count <= 1600, text.utf8.count <= 3000 else {
            throw ValidationError.messageTooLong
        }
        let versionBytes = version.utf8
        guard !versionBytes.isEmpty, versionBytes.count <= 40, versionBytes.allSatisfy({ byte in
            (48...57).contains(byte) || (65...90).contains(byte) || (97...122).contains(byte) ||
                byte == 46 || byte == 45
        }) else { throw ValidationError.invalidVersion }
        let uuid = id.uuid
        guard uuid.6 & 0xF0 == 0x40, uuid.8 & 0xC0 == 0x80 else {
            throw ValidationError.invalidID
        }
        let payload = [
            "kind": "bug",
            "message": text,
            "version": version,
            "source": "watercolor-ios",
            "id": id.uuidString.lowercased(),
        ]
        let data = try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys, .withoutEscapingSlashes])
        guard data.count <= 3800 else { throw ValidationError.reportTooLarge }
        return data
    }
}
