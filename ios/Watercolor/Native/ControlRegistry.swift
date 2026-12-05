// SPDX-License-Identifier: AGPL-3.0-only
// Codable models for Watercolor's control registry description and live state stream.
import CoreFoundation
import Foundation

enum ControlValue: Codable, Equatable, Hashable, Sendable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case null

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let flag = try? container.decode(Bool.self) {
            self = .bool(flag)
        } else if let num = try? container.decode(Double.self) {
            self = .number(num)
        } else if let text = try? container.decode(String.self) {
            self = .string(text)
        } else {
            throw DecodingError.typeMismatch(
                ControlValue.self,
                DecodingError.Context(codingPath: decoder.codingPath, debugDescription: "Unsupported ControlValue payload")
            )
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .string(let text):
            try container.encode(text)
        case .number(let num):
            try container.encode(num)
        case .bool(let flag):
            try container.encode(flag)
        case .null:
            try container.encodeNil()
        }
    }

    init(anyObject: Any?) {
        guard let anyObject, !(anyObject is NSNull) else {
            self = .null
            return
        }
        if let number = anyObject as? NSNumber {
            if CFGetTypeID(number) == CFBooleanGetTypeID() {
                self = .bool(number.boolValue)
            } else {
                self = .number(number.doubleValue)
            }
            return
        }
        if let flag = anyObject as? Bool {
            self = .bool(flag)
            return
        }
        if let num = anyObject as? Double {
            self = .number(num)
            return
        }
        if let intVal = anyObject as? Int {
            self = .number(Double(intVal))
            return
        }
        if let text = anyObject as? String {
            self = .string(text)
            return
        }
        self = .string(String(describing: anyObject))
    }

    var anyObject: Any {
        switch self {
        case .string(let text):
            return text
        case .number(let num):
            return num
        case .bool(let flag):
            return flag
        case .null:
            return NSNull()
        }
    }

    var stringValue: String? {
        if case .string(let text) = self { return text }
        return nil
    }

    var doubleValue: Double? {
        if case .number(let num) = self { return num }
        return nil
    }

    var boolValue: Bool? {
        if case .bool(let flag) = self { return flag }
        return nil
    }
}

struct ControlFreeCounts: Codable, Equatable, Sendable {
    let colors: Int
    let brushes: Int
}

struct ControlGroupDescriptor: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let label: String
    let symbol: String?
}

struct ControlSwatch: Codable, Equatable, Sendable {
    let srgb: String
}

struct ControlOptionDescriptor: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let label: String
    let section: String?
    let swatch: ControlSwatch?
    let preview: String?
    let symbol: String?
    let drawIcon: String?
    let icon: String?
    let specialty: Bool?
    let custom: Bool?
    let free: Bool?
    // Shared registry wire key: this option or control is not carried by this app.
    let locked: Bool?
    let load: Double?
    let water: Double?

    init(
        id: String,
        label: String,
        section: String? = nil,
        swatch: ControlSwatch? = nil,
        preview: String? = nil,
        symbol: String? = nil,
        drawIcon: String? = nil,
        icon: String? = nil,
        specialty: Bool? = nil,
        custom: Bool? = nil,
        free: Bool? = nil,
        locked: Bool? = nil,
        load: Double? = nil,
        water: Double? = nil
    ) {
        self.id = id
        self.label = label
        self.section = section
        self.swatch = swatch
        self.preview = preview
        self.symbol = symbol
        self.drawIcon = drawIcon
        self.icon = icon
        self.specialty = specialty
        self.custom = custom
        self.free = free
        self.locked = locked
        self.load = load
        self.water = water
    }

    var isUnavailable: Bool {
        locked == true
    }
}

enum ControlKind: String, Codable, Equatable, CaseIterable, Sendable {
    case choice
    case range
    case toggle
    case action
}

struct ControlDescriptor: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let kind: ControlKind
    let group: String
    let label: String
    let symbol: String?
    let drawIcon: String?
    let icon: String?
    let options: String?
    let min: Double?
    let max: Double?
    let step: Double?
    let unit: String?
    let defaultValue: ControlValue?
    let stripAct: String?
    // Shared registry metadata identifying the tool choice used by Pencil actions.
    let lockedAct: String?
    let enabled: Bool?
    // Shared registry wire key: this option or control is not carried by this app.
    let locked: Bool?

    enum CodingKeys: String, CodingKey {
        case id
        case kind
        case group
        case label
        case symbol
        case drawIcon
        case icon
        case options
        case min
        case max
        case step
        case unit
        case defaultValue = "default"
        case stripAct
        case lockedAct
        case enabled
        case locked
    }

    var isEnabled: Bool {
        enabled ?? true
    }

    var isUnavailable: Bool {
        locked == true
    }
}

struct ControlRegistryDescription: Codable, Equatable, Sendable {
    let version: Int
    let app: String
    let freeCounts: ControlFreeCounts?
    let groups: [ControlGroupDescriptor]
    let controls: [ControlDescriptor]
    let options: [String: [ControlOptionDescriptor]]
    let hash: String?

    func control(id: String) -> ControlDescriptor? {
        controls.first { $0.id == id }
    }

    func controls(inGroup groupId: String) -> [ControlDescriptor] {
        controls.filter { $0.group == groupId }
    }

    func options(for control: ControlDescriptor) -> [ControlOptionDescriptor] {
        guard let key = control.options else { return [] }
        return options[key] ?? []
    }
}

struct ControlDocumentStatus: Codable, Equatable, Sendable {
    let name: String
}

struct ControlStateSnapshot: Codable, Equatable, Sendable {
    let revision: Int
    let values: [String: ControlValue]
    let canUndo: Bool
    let canRedo: Bool
    let dirty: Bool
    let busy: Bool
    let document: ControlDocumentStatus

    func stringValue(for id: String) -> String? {
        values[id]?.stringValue
    }

    func doubleValue(for id: String) -> Double? {
        values[id]?.doubleValue
    }

    func boolValue(for id: String) -> Bool? {
        values[id]?.boolValue
    }
}

struct ControlInvokeResult: Codable, Equatable, Sendable {
    let requestId: String?
    let ok: Bool
    let value: ControlValue?
    let reason: String?
}
