import Foundation

private extension KeyedDecodingContainer {
    func decodeLossyInt(forKey key: Key) throws -> Int {
        if let exact = try? decode(Int.self, forKey: key) {
            return exact
        }
        let number = try decode(Double.self, forKey: key)
        guard number.isFinite else {
            throw DecodingError.dataCorruptedError(forKey: key, in: self, debugDescription: "Non-finite integer value")
        }
        let rounded = number.rounded()
        guard rounded >= Double(Int.min), rounded < Double(Int.max) else {
            throw DecodingError.dataCorruptedError(forKey: key, in: self, debugDescription: "Integer value out of range")
        }
        return Int(rounded)
    }

    func decodeLossyIntIfPresent(forKey key: Key) throws -> Int? {
        guard contains(key), try !decodeNil(forKey: key) else {
            return nil
        }
        return try decodeLossyInt(forKey: key)
    }

    func decodeLossyInt64IfPresent(forKey key: Key) throws -> Int64? {
        guard contains(key), try !decodeNil(forKey: key) else {
            return nil
        }
        if let exact = try? decode(Int64.self, forKey: key) {
            return exact
        }
        let number = try decode(Double.self, forKey: key)
        guard number.isFinite else {
            throw DecodingError.dataCorruptedError(forKey: key, in: self, debugDescription: "Non-finite integer value")
        }
        let rounded = number.rounded()
        guard rounded >= Double(Int64.min), rounded < Double(Int64.max) else {
            throw DecodingError.dataCorruptedError(forKey: key, in: self, debugDescription: "Integer value out of range")
        }
        return Int64(rounded)
    }
}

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

    private enum CodingKeys: String, CodingKey {
        case name
        case sourceName
        case codec
        case sampleRate
        case sourceChannels
        case size
        case duration
        case outputName
        case outputBytes
        case outputToken
        case hasVideo
        case isVideo
        case video
        case mime
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.name = try c.decode(String.self, forKey: .name)
        self.sourceName = try c.decodeIfPresent(String.self, forKey: .sourceName)
        self.codec = try c.decodeIfPresent(String.self, forKey: .codec)
        self.sampleRate = try c.decodeLossyIntIfPresent(forKey: .sampleRate)
        self.sourceChannels = try c.decodeLossyIntIfPresent(forKey: .sourceChannels)
        self.size = try c.decodeLossyInt64IfPresent(forKey: .size)
        self.duration = try c.decodeIfPresent(Double.self, forKey: .duration)
        self.outputName = try c.decodeIfPresent(String.self, forKey: .outputName)
        self.outputBytes = try c.decodeLossyInt64IfPresent(forKey: .outputBytes)
        self.outputToken = try c.decodeIfPresent(String.self, forKey: .outputToken)
        self.hasVideo = try c.decodeIfPresent(Bool.self, forKey: .hasVideo)
        self.isVideo = try c.decodeIfPresent(Bool.self, forKey: .isVideo)
        self.video = try c.decodeIfPresent(Bool.self, forKey: .video)
        self.mime = try c.decodeIfPresent(String.self, forKey: .mime)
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

struct ControlRegistry: Codable, Equatable, Sendable {
    let version: Int
    let app: String
    let hash: String
    let pricing: ControlPricingState?
    let groups: [ControlGroup]
    let controls: [ControlDescriptor]
    let options: [String: [ControlOption]]

    private enum CodingKeys: String, CodingKey {
        case version
        case app
        case hash
        case pricing
        case groups
        case controls
        case options
    }

    init(
        version: Int,
        app: String,
        hash: String,
        pricing: ControlPricingState?,
        groups: [ControlGroup],
        controls: [ControlDescriptor],
        options: [String: [ControlOption]]
    ) {
        self.version = version
        self.app = app
        self.hash = hash
        self.pricing = pricing
        self.groups = groups
        self.controls = controls
        self.options = options
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.version = try c.decodeLossyInt(forKey: .version)
        self.app = try c.decode(String.self, forKey: .app)
        self.hash = try c.decode(String.self, forKey: .hash)
        self.pricing = try c.decodeIfPresent(ControlPricingState.self, forKey: .pricing)
        self.groups = try c.decode([ControlGroup].self, forKey: .groups)
        self.controls = try c.decode([ControlDescriptor].self, forKey: .controls)
        self.options = try c.decode([String: [ControlOption]].self, forKey: .options)
    }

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

    private enum CodingKeys: String, CodingKey {
        case revision
        case values
        case phase
        case busy
        case dirty
        case canUndo
        case canRedo
        case canConvert
        case canSave
        case canShare
        case progress
        case progressText
        case statusText
        case statusKind
        case configSummary
        case fixedSummary
        case trimmedSummary
        case outputSummary
        case trimStatus
        case artworkStatus
        case formatStatus
        case saveStatus
        case hasQueuedFile
        case scanDirection
        case scanRate
        case artworkDataUrl
        case hasVideo
        case isVideo
        case video
        case pro
        case pricing
        case background
        case document
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.revision = try c.decodeLossyInt(forKey: .revision)
        self.values = try c.decode([String: ControlValue].self, forKey: .values)
        self.phase = try c.decode(String.self, forKey: .phase)
        self.busy = try c.decode(Bool.self, forKey: .busy)
        self.dirty = try c.decode(Bool.self, forKey: .dirty)
        self.canUndo = try c.decode(Bool.self, forKey: .canUndo)
        self.canRedo = try c.decode(Bool.self, forKey: .canRedo)
        self.canConvert = try c.decodeIfPresent(Bool.self, forKey: .canConvert)
        self.canSave = try c.decodeIfPresent(Bool.self, forKey: .canSave)
        self.canShare = try c.decodeIfPresent(Bool.self, forKey: .canShare)
        self.progress = try c.decodeIfPresent(Double.self, forKey: .progress)
        self.progressText = try c.decodeIfPresent(String.self, forKey: .progressText)
        self.statusText = try c.decodeIfPresent(String.self, forKey: .statusText)
        self.statusKind = try c.decodeIfPresent(String.self, forKey: .statusKind)
        self.configSummary = try c.decodeIfPresent(String.self, forKey: .configSummary)
        self.fixedSummary = try c.decodeIfPresent(String.self, forKey: .fixedSummary)
        self.trimmedSummary = try c.decodeIfPresent(String.self, forKey: .trimmedSummary)
        self.outputSummary = try c.decodeIfPresent(String.self, forKey: .outputSummary)
        self.trimStatus = try c.decodeIfPresent(String.self, forKey: .trimStatus)
        self.artworkStatus = try c.decodeIfPresent(String.self, forKey: .artworkStatus)
        self.formatStatus = try c.decodeIfPresent(String.self, forKey: .formatStatus)
        self.saveStatus = try c.decodeIfPresent(String.self, forKey: .saveStatus)
        self.hasQueuedFile = try c.decodeIfPresent(Bool.self, forKey: .hasQueuedFile)
        self.scanDirection = try c.decodeLossyIntIfPresent(forKey: .scanDirection)
        self.scanRate = try c.decodeLossyIntIfPresent(forKey: .scanRate)
        self.artworkDataUrl = try c.decodeIfPresent(String.self, forKey: .artworkDataUrl)
        self.hasVideo = try c.decodeIfPresent(Bool.self, forKey: .hasVideo)
        self.isVideo = try c.decodeIfPresent(Bool.self, forKey: .isVideo)
        self.video = try c.decodeIfPresent(Bool.self, forKey: .video)
        self.pro = try c.decode(ControlProState.self, forKey: .pro)
        self.pricing = try c.decodeIfPresent(ControlPricingState.self, forKey: .pricing)
        self.background = try c.decodeIfPresent(ControlBackgroundState.self, forKey: .background)
        self.document = try c.decode(ControlDocumentSummary.self, forKey: .document)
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
