import Foundation

/// Value payload exchanged across `RapierControls.state()` and `RapierControls.invoke()`.
enum ControlValue: Codable, Equatable, Sendable {
    case bool(Bool)
    case number(Double)
    case string(String)
    case null

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let boolValue = try? container.decode(Bool.self) {
            self = .bool(boolValue)
        } else if let doubleValue = try? container.decode(Double.self) {
            self = .number(doubleValue)
        } else if let stringValue = try? container.decode(String.self) {
            self = .string(stringValue)
        } else {
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "Unsupported ControlValue JSON primitive")
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .bool(let b):
            try container.encode(b)
        case .number(let n):
            try container.encode(n)
        case .string(let s):
            try container.encode(s)
        case .null:
            try container.encodeNil()
        }
    }

    var boolValue: Bool? {
        if case .bool(let b) = self { return b }
        return nil
    }

    var doubleValue: Double? {
        switch self {
        case .number(let n): return n
        case .string(let s): return Double(s)
        default: return nil
        }
    }

    var stringValue: String? {
        switch self {
        case .string(let s): return s
        case .number(let n):
            guard n.isFinite else { return "" }
            if n.rounded() == n, n >= Double(Int64.min) + 1024, n <= Double(Int64.max) - 1024 {
                return String(Int64(n))
            }
            return String(n)
        case .bool(let b): return b ? "true" : "false"
        case .null: return nil
        }
    }

    var jsonAny: Any {
        switch self {
        case .bool(let b): return b
        case .number(let n): return n
        case .string(let s): return s
        case .null: return NSNull()
        }
    }
}

enum ControlKind: String, Codable, Equatable, Sendable {
    case action
    case choice
    case range
    case toggle
    case text
}

struct ControlGroup: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let label: String
    let symbol: String?
}

struct ControlOption: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let label: String
    let category: String?
    let `extension`: String?
    let mime: String?
    let lossy: Bool?
    let free: Bool?
    let locked: Bool?
    let enabled: Bool?

    var isLocked: Bool { locked == true }
    var isEnabled: Bool { enabled != false && locked != true }
    var isSpeechCompression: Bool { category == "speech" || id.hasPrefix("speech-") }
}

struct ControlDescriptor: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let kind: ControlKind
    let group: String
    let label: String
    let symbol: String?
    let options: String?
    let min: Double?
    let max: Double?
    let step: Double?
    let unit: String?
    let metaKey: String?
    let inputKind: String?
    let `default`: ControlValue?
    let destructive: Bool?
    let enabled: Bool?
    let locked: Bool?

    var isDestructive: Bool { destructive == true }
    var isEnabled: Bool { enabled != false && locked != true }
    var isLocked: Bool { locked == true }
}

struct ControlPricingState: Codable, Equatable, Sendable {
    let mode: String
    let allFormatsFree: Bool
    let notice: String

    static let defaultFree = ControlPricingState(mode: "allFormatsFree", allFormatsFree: true, notice: "")
}

struct ControlBackgroundState: Codable, Equatable, Sendable {
    let supported: Bool
    let active: Bool
    let restricted: Bool
    let expired: Bool?
    let message: String

    static let idle = ControlBackgroundState(supported: true, active: false, restricted: false, expired: false, message: "")
}

struct ControlProState: Codable, Equatable, Sendable {
    let unlocked: Bool
    let pending: Bool
}

struct ControlDocumentSummary: Codable, Equatable, Sendable {
    let name: String
    let sourceName: String?
    let codec: String?
    let sampleRate: Int?
    let sourceChannels: Int?
    let size: Int64?
    let duration: Double?
    let outputName: String?
    let outputBytes: Int64?
    let outputToken: String?
    let hasVideo: Bool?
    let isVideo: Bool?
    let video: Bool?
    let mime: String?

    init(
        name: String,
        sourceName: String?,
        codec: String?,
        sampleRate: Int?,
        sourceChannels: Int?,
        size: Int64?,
        duration: Double?,
        outputName: String?,
        outputBytes: Int64?,
        outputToken: String?,
        hasVideo: Bool? = nil,
        isVideo: Bool? = nil,
        video: Bool? = nil,
        mime: String? = nil
    ) {
        self.name = name
        self.sourceName = sourceName
        self.codec = codec
        self.sampleRate = sampleRate
        self.sourceChannels = sourceChannels
        self.size = size
        self.duration = duration
        self.outputName = outputName
        self.outputBytes = outputBytes
        self.outputToken = outputToken
        self.hasVideo = hasVideo
        self.isVideo = isVideo
        self.video = video
        self.mime = mime
    }

    static let empty = ControlDocumentSummary(
        name: "",
        sourceName: "",
        codec: "",
        sampleRate: 0,
        sourceChannels: 0,
        size: 0,
        duration: 0,
        outputName: "",
        outputBytes: 0,
        outputToken: ""
    )
}

/// Dynamic control registry published by `Opus.html` via `controls.describe`.
struct ControlRegistry: Codable, Equatable, Sendable {
    let version: Int
    let app: String
    let hash: String
    let pricing: ControlPricingState?
    let groups: [ControlGroup]
    let controls: [ControlDescriptor]
    let options: [String: [ControlOption]]

    func control(id: String) -> ControlDescriptor? {
        controls.first { $0.id == id }
    }

    func controls(inGroup groupId: String, includeDestructive: Bool = false) -> [ControlDescriptor] {
        controls.filter { $0.group == groupId && (includeDestructive || !$0.isDestructive) }
    }

    func destructiveControls() -> [ControlDescriptor] {
        controls.filter { $0.isDestructive }
    }

    func options(for control: ControlDescriptor) -> [ControlOption] {
        guard let key = control.options else { return [] }
        return options[key] ?? []
    }
}

/// Dynamic state snapshot published by `Opus.html` via `controls.state`.
struct ControlStateSnapshot: Codable, Equatable, Sendable {
    let revision: Int
    let values: [String: ControlValue]
    let phase: String
    let busy: Bool
    let dirty: Bool
    let canUndo: Bool
    let canRedo: Bool
    let canConvert: Bool?
    let canSave: Bool?
    let canShare: Bool?
    let progress: Double?
    let progressText: String?
    let statusText: String?
    let statusKind: String?
    let configSummary: String?
    let fixedSummary: String?
    let trimmedSummary: String?
    let outputSummary: String?
    let trimStatus: String?
    let artworkStatus: String?
    let formatStatus: String?
    let saveStatus: String?
    let hasQueuedFile: Bool?
    let scanDirection: Int?
    let scanRate: Int?
    let artworkDataUrl: String?
    let hasVideo: Bool?
    let isVideo: Bool?
    let video: Bool?
    let pro: ControlProState
    let pricing: ControlPricingState?
    let background: ControlBackgroundState?
    let document: ControlDocumentSummary

    init(
        revision: Int,
        values: [String: ControlValue],
        phase: String,
        busy: Bool,
        dirty: Bool,
        canUndo: Bool,
        canRedo: Bool,
        canConvert: Bool?,
        canSave: Bool?,
        canShare: Bool?,
        progress: Double?,
        progressText: String?,
        statusText: String?,
        statusKind: String?,
        configSummary: String?,
        fixedSummary: String?,
        trimmedSummary: String?,
        outputSummary: String?,
        trimStatus: String?,
        artworkStatus: String?,
        formatStatus: String?,
        saveStatus: String?,
        hasQueuedFile: Bool?,
        scanDirection: Int?,
        scanRate: Int? = nil,
        artworkDataUrl: String?,
        hasVideo: Bool? = nil,
        isVideo: Bool? = nil,
        video: Bool? = nil,
        pro: ControlProState,
        pricing: ControlPricingState?,
        background: ControlBackgroundState?,
        document: ControlDocumentSummary
    ) {
        self.revision = revision
        self.values = values
        self.phase = phase
        self.busy = busy
        self.dirty = dirty
        self.canUndo = canUndo
        self.canRedo = canRedo
        self.canConvert = canConvert
        self.canSave = canSave
        self.canShare = canShare
        self.progress = progress
        self.progressText = progressText
        self.statusText = statusText
        self.statusKind = statusKind
        self.configSummary = configSummary
        self.fixedSummary = fixedSummary
        self.trimmedSummary = trimmedSummary
        self.outputSummary = outputSummary
        self.trimStatus = trimStatus
        self.artworkStatus = artworkStatus
        self.formatStatus = formatStatus
        self.saveStatus = saveStatus
        self.hasQueuedFile = hasQueuedFile
        self.scanDirection = scanDirection
        self.scanRate = scanRate
        self.artworkDataUrl = artworkDataUrl
        self.hasVideo = hasVideo
        self.isVideo = isVideo
        self.video = video
        self.pro = pro
        self.pricing = pricing
        self.background = background
        self.document = document
    }

    static let empty = ControlStateSnapshot(
        revision: 0,
        values: [:],
        phase: "empty",
        busy: false,
        dirty: false,
        canUndo: false,
        canRedo: false,
        canConvert: false,
        canSave: false,
        canShare: false,
        progress: 0,
        progressText: "",
        statusText: "",
        statusKind: "",
        configSummary: "",
        fixedSummary: "",
        trimmedSummary: "",
        outputSummary: "",
        trimStatus: "",
        artworkStatus: "",
        formatStatus: "",
        saveStatus: "",
        hasQueuedFile: false,
        scanDirection: 0,
        scanRate: 0,
        artworkDataUrl: "",
        pro: ControlProState(unlocked: true, pending: false),
        pricing: .defaultFree,
        background: .idle,
        document: .empty
    )
}

struct ControlInvokeReply: Codable, Equatable, Sendable {
    let requestId: String
    let ok: Bool
    let value: ControlValue?
    let reason: String?
}
