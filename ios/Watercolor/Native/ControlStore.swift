// SPDX-License-Identifier: AGPL-3.0-only
import CoreFoundation
import Foundation
import Observation
import UIKit

struct WatercolorRecoveryOffer: Equatable, Sendable {
    let message: String
    let actionLabel: String
}

struct WatercolorNotice: Equatable, Sendable {
    let message: String
    let seq: Int
}

struct WatercolorConfirmRequest: Codable, Equatable, Identifiable, Sendable {
    let requestId: String
    let title: String
    let message: String
    let confirmLabel: String
    let secondaryLabel: String?
    let thirdLabel: String?
    let destructive: Bool

    var id: String { requestId }
}

struct WatercolorTextEditRequest: Codable, Equatable, Identifiable, Sendable {
    let requestId: String
    let shapeId: String
    let initialText: String
    let isNew: Bool
    let isText: Bool

    var id: String { requestId }
}

struct WatercolorProgressState: Codable, Equatable, Sendable {
    let label: String
    let fraction: Double?
    let cancellable: Bool
}

struct WatercolorTextFontChoice: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let label: String
    let group: String
}

struct WatercolorSelectionInfo: Codable, Equatable, Sendable {
    let count: Int
    let ids: [String]
    let locked: Bool
    let kind: String
    let label: String
    let isText: Bool
    let isPaint: Bool
    let opacity: Double
    let ink: String
    let nib: Int
    let grouped: Bool
    let canGroup: Bool
    let canToggleClean: Bool
    let asDrawn: Bool
    var textSize: Double?
    var textFont: String?
    var textBold: Bool?
    var textItalic: Bool?
    var textUnderline: Bool?
    var textAlign: String?
    var textCase: String?
    var textKern: Bool?
    var textLeading: Double?
    var textTracking: Double?
    var textWordSpacing: Double?
    var textFigures: String?
    var textFigureChoices: [WatercolorChoiceOption]?
    var textEffect: String?
    var textEffectFlower: String?
    var textEffectStem: String?
    var textWrapping: Bool?
}

struct WatercolorLayerItem: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let ids: [String]
    let name: String
    let kind: String
    let hidden: Bool
    let opacity: Double
    let locked: Bool
    let live: Bool
    let selected: Bool
}

struct WatercolorPaintBrushItem: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    let isTool: Bool
}

struct WatercolorSelectionDetail: Codable, Equatable, Sendable {
    let brush: String
    let looks: [WatercolorChoiceOption]
    let style: String
    let styles: [WatercolorChoiceOption]
    let dash: String
    let dashes: [WatercolorChoiceOption]
    let canBorder: Bool
    let borderHex: String
    let isArrow: Bool
    let route: String
    let routeChoices: [WatercolorChoiceOption]
    let headStart: String
    let headEnd: String
    let headChoices: [WatercolorChoiceOption]
    let canAngle: Bool
    let showAngle: Bool
    let canLength: Bool
    let showLength: Bool
    let isStar: Bool
    let starInset: Double
    let canAlign: Bool
    let canDistribute: Bool
    let canCombine: Bool
    let canEditPoints: Bool
    let editingPoints: Bool
}

struct WatercolorEffectDetail: Codable, Equatable, Sendable {
    let type: String
    let active: Bool
    let scope: String
    let original: Bool
    let canReseed: Bool
    let reseedLabel: String
    let presets: [WatercolorChoiceOption]
    let palettes: [WatercolorChoiceOption]
    let palette: String
    let sliders: [WatercolorBackgroundSliderItem]
}

struct WatercolorChoiceOption: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let label: String
}

struct WatercolorBackgroundPresetItem: Codable, Equatable, Identifiable, Sendable {
    let index: Int
    let label: String
    let hex: String

    var id: Int { index }
}

struct WatercolorBackgroundSliderItem: Codable, Equatable, Identifiable, Sendable {
    let key: String
    let label: String
    let min: Double
    let max: Double
    let step: Double
    let value: Double

    var id: String { key }
}

struct WatercolorBackgroundStopItem: Codable, Equatable, Identifiable, Sendable {
    let index: Int
    let at: Double
    let color: String

    var id: Int { index }
}

struct WatercolorBackgroundPointItem: Codable, Equatable, Identifiable, Sendable {
    let index: Int
    let x: Double
    let y: Double
    let color: String
    let spread: Double

    var id: Int { index }
}

struct WatercolorBackgroundDetail: Codable, Equatable, Sendable {
    let kind: String
    let kinds: [WatercolorChoiceOption]
    let presets: [WatercolorBackgroundPresetItem]
    let solidColor: String
    let choiceKey: String
    let choiceLabel: String
    let choiceValue: String
    let choices: [WatercolorChoiceOption]
    let hasGlowModes: Bool
    let glowMode: String
    let canShuffle: Bool
    let sliders: [WatercolorBackgroundSliderItem]
    let stops: [WatercolorBackgroundStopItem]
    let canAddStop: Bool
    let canRemoveStop: Bool
    let points: [WatercolorBackgroundPointItem]
    let canAddPoint: Bool
    let canRemovePoint: Bool
}

enum WatercolorIntentError: LocalizedError, Equatable, Sendable {
    case unavailable
    case moreInRapier
    case rejected(String)

    var errorDescription: String? {
        switch self {
        case .unavailable:
            return "Open Watercolor to run this command."
        case .moreInRapier:
            return ControlStore.moreInRapierMessage
        case .rejected:
            return "Watercolor could not complete that action."
        }
    }
}

@MainActor
final class WatercolorIntentDispatcher {
    static let shared = WatercolorIntentDispatcher()

    weak var activeStore: ControlStore?
    var overrideHandlerForTesting: (@MainActor (String, ControlValue?) async throws -> Void)?

    private init() {}

    func performControl(id: String, value: ControlValue?) async throws {
        if let overrideHandlerForTesting {
            try await overrideHandlerForTesting(id, value)
            return
        }
        let resolvedStore = activeStore ?? AppDelegate.fallbackControlStore()
        if activeStore == nil, let resolvedStore {
            activeStore = resolvedStore
        }
        guard let store = resolvedStore else {
            throw WatercolorIntentError.unavailable
        }
        let result = await store.invoke(id, value)
        if !result.ok {
            if result.reason == "locked" {
                throw WatercolorIntentError.moreInRapier
            }
            throw WatercolorIntentError.rejected(result.reason ?? "failed")
        }
    }
}

@Observable
@MainActor
final class ControlStore {
    nonisolated static let moreInRapierMessage = "Rapier exclusive"
    nonisolated static let unavailableNoticeDuration: Duration = .seconds(8)
    private static let decoder = JSONDecoder()
    private static let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        return encoder
    }()
    typealias TransportHandler = @MainActor (String, ControlValue?, String) async -> ControlInvokeResult

    static func encodePayload<T: Encodable>(_ payload: T) -> String? {
        guard let data = try? encoder.encode(payload) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    @discardableResult
    func invokeEncoded<T: Encodable>(_ controlId: String, payload: T) async -> ControlInvokeResult {
        guard let json = Self.encodePayload(payload) else {
            return ControlInvokeResult(requestId: nil, ok: false, value: nil, reason: "encode-failed")
        }
        return await invoke(controlId, .string(json))
    }

    private(set) var description: ControlRegistryDescription?
    private(set) var state: ControlStateSnapshot?
    var presentedGroupPopover: String?
    var ringAnchor: CGPoint?
    private(set) var unavailableOptionTaps: Int = 0
    private(set) var describeCount: Int = 0
    private(set) var stateCount: Int = 0
    private(set) var lastReadFailure: String = ""

    func noteReadFailure(_ operation: String, _ error: Error) {
        lastReadFailure = operation + ": " + String(describing: error).prefix(300)
    }
    private(set) var lastInvokeControlId: String = ""
    private(set) var lastInvokeResult: ControlInvokeResult?
    private(set) var pageEpoch: Int = 0

    var transport: TransportHandler?
    #if DEBUG
    @ObservationIgnored var onUITestStateChanged: (@MainActor () -> Void)?
    #endif

    private(set) var layers: [WatercolorLayerItem] = []
    private(set) var committedLayers: [WatercolorLayerItem] = []
    private(set) var selectionInfo: WatercolorSelectionInfo?
    private(set) var paintBrushes: [WatercolorPaintBrushItem] = []
    private var pageProgressState: WatercolorProgressState?
    private(set) var localProgressState: WatercolorProgressState?
    var localProgressCancelHandler: (@MainActor () -> Void)?
    private(set) var localNotice: WatercolorNotice?
    private var localNoticeSequence: Int = 10_000

    var progressState: WatercolorProgressState? {
        localProgressState ?? pageProgressState
    }

    private var requestSequence: Int = 0
    private var previousChoiceValues: [String: String] = [:]
    private var lastBarrelAngleDegrees: Int = -1
    private var barrelRollInvokeInFlight = false
    private var pendingBarrelAngleDegrees: Int?
    private var locallyResolvedConfirmIds: Set<String> = []
    private var locallyResolvedTextEditIds: Set<String> = []
    @ObservationIgnored private var cachedConfirmJson: String = ""
    private var decodedConfirm: WatercolorConfirmRequest?
    @ObservationIgnored private var cachedTextEditJson: String = ""
    private var decodedTextEdit: WatercolorTextEditRequest?
    @ObservationIgnored private var cachedProgressJson: String = ""
    @ObservationIgnored private var cachedSelectionJson: String = ""
    @ObservationIgnored private var cachedLayersJson: String = ""
    @ObservationIgnored private var cachedCommittedIndexById: [String: Int] = [:]
    @ObservationIgnored private var cachedPaintBrushesJson: String = ""

    func notePageReload(epoch: Int) {
        guard epoch != pageEpoch else { return }
        pageEpoch = epoch
        description = nil
        state = nil
        layers = []
        committedLayers = []
        selectionInfo = nil
        paintBrushes = []
        pageProgressState = nil
        let cancelLocal = localProgressCancelHandler
        localProgressCancelHandler = nil
        localProgressState = nil
        cancelLocal?()
        localNotice = nil
        decodedConfirm = nil
        decodedTextEdit = nil
        cachedConfirmJson = ""
        cachedTextEditJson = ""
        cachedProgressJson = ""
        cachedSelectionJson = ""
        cachedLayersJson = ""
        cachedCommittedIndexById.removeAll()
        cachedPaintBrushesJson = ""
        lastInvokeControlId = ""
        lastInvokeResult = nil
        previousChoiceValues.removeAll()
        lastBarrelAngleDegrees = -1
        barrelRollInvokeInFlight = false
        pendingBarrelAngleDegrees = nil
        locallyResolvedConfirmIds.removeAll()
        locallyResolvedTextEditIds.removeAll()
        presentedGroupPopover = nil
        ringAnchor = nil
    }

    func committedLayerIndex(for id: String) -> Int? {
        cachedCommittedIndexById[id]
    }

    init(transport: TransportHandler? = nil) {
        self.transport = transport
    }

    func applyDescribeData(_ data: Data) throws {
        describeCount += 1
        let decoded = try Self.decoder.decode(ControlRegistryDescription.self, from: data)
        guard decoded.version == 1 else {
            lastReadFailure = "describe: version \(decoded.version)"
            return
        }
        self.description = decoded
    }

    func applyDescribeDictionary(_ dictionary: [String: Any]) throws {
        let data = try JSONSerialization.data(withJSONObject: dictionary, options: [])
        try applyDescribeData(data)
    }

    func applyStateData(_ data: Data) throws {
        stateCount += 1
        let decoded = try Self.decoder.decode(ControlStateSnapshot.self, from: data)
        applyDecodedState(decoded)
    }

    func applyStateDictionary(_ dictionary: [String: Any]) throws {
        if let revNum = dictionary["revision"] as? NSNumber,
           CFGetTypeID(revNum) != CFBooleanGetTypeID(),
           let rawValues = dictionary["values"] as? [String: Any],
           let canUndo = dictionary["canUndo"] as? Bool,
           let canRedo = dictionary["canRedo"] as? Bool,
           let dirty = dictionary["dirty"] as? Bool,
           let busy = dictionary["busy"] as? Bool,
           let docDict = dictionary["document"] as? [String: Any],
           let docName = docDict["name"] as? String {
            stateCount += 1
            var mappedValues: [String: ControlValue] = [:]
            mappedValues.reserveCapacity(rawValues.count)
            for (k, v) in rawValues {
                mappedValues[k] = ControlValue(anyObject: v)
            }
            let decoded = ControlStateSnapshot(
                revision: revNum.intValue,
                values: mappedValues,
                canUndo: canUndo,
                canRedo: canRedo,
                dirty: dirty,
                busy: busy,
                document: ControlDocumentStatus(name: docName)
            )
            applyDecodedState(decoded)
            return
        }
        let data = try JSONSerialization.data(withJSONObject: dictionary, options: [])
        try applyStateData(data)
    }

    private func applyDecodedState(_ decoded: ControlStateSnapshot) {
        if let existing = self.state, decoded.revision < existing.revision {
            return
        }

        let rawConfirm = decoded.stringValue(for: "confirmJson") ?? ""
        if rawConfirm != cachedConfirmJson {
            cachedConfirmJson = rawConfirm
            if rawConfirm.isEmpty {
                decodedConfirm = nil
            } else if let data = rawConfirm.data(using: .utf8) {
                decodedConfirm = try? Self.decoder.decode(WatercolorConfirmRequest.self, from: data)
            } else {
                decodedConfirm = nil
            }
        }
        if let req = decodedConfirm {
            locallyResolvedConfirmIds = locallyResolvedConfirmIds.filter { $0 == req.requestId }
        } else {
            locallyResolvedConfirmIds.removeAll()
        }

        let rawTextEdit = decoded.stringValue(for: "textEditJson") ?? ""
        if rawTextEdit != cachedTextEditJson {
            cachedTextEditJson = rawTextEdit
            if rawTextEdit.isEmpty {
                decodedTextEdit = nil
            } else if let data = rawTextEdit.data(using: .utf8) {
                decodedTextEdit = try? Self.decoder.decode(WatercolorTextEditRequest.self, from: data)
            } else {
                decodedTextEdit = nil
            }
        }
        if let req = decodedTextEdit {
            locallyResolvedTextEditIds = locallyResolvedTextEditIds.filter { $0 == req.requestId }
        } else {
            locallyResolvedTextEditIds.removeAll()
        }

        let rawProgress = decoded.stringValue(for: "progressJson") ?? ""
        if rawProgress != cachedProgressJson {
            cachedProgressJson = rawProgress
            if rawProgress.isEmpty {
                pageProgressState = nil
            } else if let data = rawProgress.data(using: .utf8) {
                pageProgressState = try? Self.decoder.decode(WatercolorProgressState.self, from: data)
            } else {
                pageProgressState = nil
            }
        }

        let rawSelection = decoded.stringValue(for: "selectionJson") ?? ""
        if rawSelection != cachedSelectionJson {
            cachedSelectionJson = rawSelection
            if rawSelection.isEmpty {
                selectionInfo = nil
            } else if let data = rawSelection.data(using: .utf8) {
                selectionInfo = try? Self.decoder.decode(WatercolorSelectionInfo.self, from: data)
            } else {
                selectionInfo = nil
            }
        }

        let rawLayers = decoded.stringValue(for: "layersJson") ?? ""
        if rawLayers != cachedLayersJson {
            cachedLayersJson = rawLayers
            if rawLayers.isEmpty {
                layers = []
                committedLayers = []
                cachedCommittedIndexById.removeAll()
            } else if let data = rawLayers.data(using: .utf8),
                      let parsed = try? Self.decoder.decode([WatercolorLayerItem].self, from: data) {
                layers = parsed
                let committed = parsed.filter { !$0.live }
                committedLayers = committed
                var indexMap: [String: Int] = [:]
                indexMap.reserveCapacity(committed.count)
                for (idx, item) in committed.enumerated() where indexMap[item.id] == nil {
                    indexMap[item.id] = idx
                }
                cachedCommittedIndexById = indexMap
            } else {
                layers = []
                committedLayers = []
                cachedCommittedIndexById.removeAll()
            }
        }

        let rawBrushes = decoded.stringValue(for: "paintBrushesJson") ?? ""
        if rawBrushes != cachedPaintBrushesJson {
            cachedPaintBrushesJson = rawBrushes
            if rawBrushes.isEmpty {
                paintBrushes = []
            } else if let data = rawBrushes.data(using: .utf8),
                      let parsed = try? Self.decoder.decode([WatercolorPaintBrushItem].self, from: data) {
                paintBrushes = parsed
            } else {
                paintBrushes = []
            }
        }

        self.state = decoded
    }

    func controls(inGroup groupId: String) -> [ControlDescriptor] {
        description?.controls(inGroup: groupId) ?? []
    }

    func control(id: String) -> ControlDescriptor? {
        description?.control(id: id)
    }

    func options(for control: ControlDescriptor) -> [ControlOptionDescriptor] {
        description?.options(for: control) ?? []
    }

    func selectedOptionId(for control: ControlDescriptor) -> String {
        if let live = state?.stringValue(for: control.id), !live.isEmpty {
            return live
        }
        return control.defaultValue?.stringValue ?? ""
    }

    func rangeValue(for control: ControlDescriptor) -> Double {
        if let live = state?.doubleValue(for: control.id) {
            return live
        }
        return control.defaultValue?.doubleValue ?? control.min ?? 0
    }

    func boolValue(for control: ControlDescriptor) -> Bool {
        if let live = state?.boolValue(for: control.id) {
            return live
        }
        return control.defaultValue?.boolValue ?? false
    }

    var recoveryOffer: WatercolorRecoveryOffer? {
        guard let message = state?.stringValue(for: "recoveryMessage"), !message.isEmpty,
              let action = state?.stringValue(for: "recoveryAction"), !action.isEmpty else {
            return nil
        }
        return WatercolorRecoveryOffer(message: message, actionLabel: action)
    }

    var studioNotice: WatercolorNotice? {
        if let localNotice {
            return localNotice
        }
        guard let message = state?.stringValue(for: "noticeMessage"), !message.isEmpty else {
            return nil
        }
        let seq = Int((state?.doubleValue(for: "noticeSeq") ?? 0).rounded())
        return WatercolorNotice(message: message, seq: seq)
    }

    func postLocalNotice(_ message: String) {
        let trimmed = message.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        localNoticeSequence += 1
        localNotice = WatercolorNotice(message: trimmed, seq: localNoticeSequence)
        if UIAccessibility.isVoiceOverRunning {
            UIAccessibility.post(notification: .announcement, argument: trimmed)
        }
        #if DEBUG
        onUITestStateChanged?()
        #endif
    }

    func clearLocalNotice() {
        localNotice = nil
        #if DEBUG
        onUITestStateChanged?()
        #endif
    }

    func setLocalProgress(_ progress: WatercolorProgressState?, onCancel: (@MainActor () -> Void)? = nil) {
        localProgressState = progress
        localProgressCancelHandler = progress == nil ? nil : onCancel
        #if DEBUG
        onUITestStateChanged?()
        #endif
    }

    var pendingConfirm: WatercolorConfirmRequest? {
        guard let req = decodedConfirm,
              !locallyResolvedConfirmIds.contains(req.requestId) else {
            return nil
        }
        return req
    }

    var pendingTextEdit: WatercolorTextEditRequest? {
        guard let req = decodedTextEdit,
              !locallyResolvedTextEditIds.contains(req.requestId) else {
            return nil
        }
        return req
    }

    var brushTextRequestSeq: Int {
        Int((state?.doubleValue(for: "brushTextRequestSeq") ?? 0).rounded())
    }

    var activeDrawTool: String {
        let live = state?.stringValue(for: "drawTool") ?? ""
        return live.isEmpty ? "water" : live
    }

    var zoomPercent: Int {
        Int((state?.doubleValue(for: "zoomPercent") ?? 100).rounded())
    }

    private struct ConfirmResolutionPayload: Encodable, Sendable {
        let requestId: String
        let accepted: ControlValue
    }

    private struct TextEditResolutionPayload: Encodable, Sendable {
        let requestId: String
        let accepted: Bool
        let text: String
    }

    func resolveConfirm(requestId: String, accepted: ControlValue) async {
        guard !locallyResolvedConfirmIds.contains(requestId) else { return }
        locallyResolvedConfirmIds.insert(requestId)
        guard let json = Self.encodePayload(ConfirmResolutionPayload(requestId: requestId, accepted: accepted)) else {
            _ = await invoke("confirm.resolve", accepted)
            return
        }
        _ = await invoke("confirm.resolve", .string(json))
    }

    func resolveTextEdit(requestId: String, accepted: Bool, text: String) async {
        guard !locallyResolvedTextEditIds.contains(requestId) else { return }
        locallyResolvedTextEditIds.insert(requestId)
        guard let json = Self.encodePayload(TextEditResolutionPayload(requestId: requestId, accepted: accepted, text: text)) else {
            _ = await invoke("textEdit.resolve", .string(text))
            return
        }
        _ = await invoke("textEdit.resolve", .string(json))
    }

    func isActionInteractive(_ control: ControlDescriptor) -> Bool {
        guard control.isEnabled else { return false }
        if control.isUnavailable { return true }
        if control.id == "undo", let state { return state.canUndo }
        if control.id == "redo", let state { return state.canRedo }
        return true
    }

    @discardableResult
    func invoke(_ id: String, _ value: ControlValue? = nil) async -> ControlInvokeResult {
        requestSequence += 1
        let requestId = "ctrl-\(requestSequence)"
        lastInvokeControlId = id
        #if DEBUG
        onUITestStateChanged?()
        #endif
        if id == "notice.dismiss", localNotice != nil {
            localNotice = nil
            if (state?.stringValue(for: "noticeMessage") ?? "").isEmpty {
                let res = ControlInvokeResult(requestId: requestId, ok: true, value: .bool(true), reason: nil)
                lastInvokeResult = res
                #if DEBUG
                onUITestStateChanged?()
                #endif
                return res
            }
            #if DEBUG
            onUITestStateChanged?()
            #endif
        }
        if id == "progress.cancel", localProgressState != nil {
            let cancel = localProgressCancelHandler
            localProgressCancelHandler = nil
            localProgressState = nil
            cancel?()
            if pageProgressState == nil {
                let res = ControlInvokeResult(requestId: requestId, ok: true, value: .bool(true), reason: nil)
                lastInvokeResult = res
                #if DEBUG
                onUITestStateChanged?()
                #endif
                return res
            }
            #if DEBUG
            onUITestStateChanged?()
            #endif
        }
        guard let transport else {
            let unavailable = ControlInvokeResult(requestId: requestId, ok: false, value: nil, reason: "unavailable")
            lastInvokeResult = unavailable
            #if DEBUG
            onUITestStateChanged?()
            #endif
            return unavailable
        }
        let invokeEpoch = pageEpoch
        let priorChoice = state?.stringValue(for: id)
        let result = await transport(id, value, requestId)
        if pageEpoch != invokeEpoch || result.reason == "reloaded" {
            return ControlInvokeResult(requestId: result.requestId, ok: false, value: nil, reason: "reloaded")
        }
        if result.ok, let current = priorChoice, let next = value?.stringValue, next != current {
            previousChoiceValues[id] = current
        }
        lastInvokeResult = result
        #if DEBUG
        onUITestStateChanged?()
        #endif
        if !result.ok && result.reason == "locked" {
            unavailableOptionTaps += 1
            if UIAccessibility.isVoiceOverRunning {
                UIAccessibility.post(notification: .announcement, argument: Self.moreInRapierMessage)
            }
        }
        return result
    }

    func handlePencilBarrelRoll(radians: CGFloat) async {
        guard let angleControl = description?.controls.first(where: { $0.kind == .range && $0.unit == "deg" }),
              angleControl.isEnabled else {
            return
        }
        let maxDeg = Int((angleControl.max ?? 179).rounded())
        let modulo = max(1, maxDeg + 1)
        let folded = PencilInputPolicy.twistDegrees(fromRollAngleRadians: radians) % modulo
        guard folded != lastBarrelAngleDegrees else { return }
        lastBarrelAngleDegrees = folded
        if barrelRollInvokeInFlight {
            pendingBarrelAngleDegrees = folded
            return
        }
        barrelRollInvokeInFlight = true
        let controlId = angleControl.id
        let startEpoch = pageEpoch
        var nextAngle: Int? = folded
        while let deg = nextAngle, pageEpoch == startEpoch {
            nextAngle = nil
            _ = await invoke(controlId, .number(Double(deg)))
            if let queued = pendingBarrelAngleDegrees {
                pendingBarrelAngleDegrees = nil
                nextAngle = queued
            }
        }
        if pageEpoch == startEpoch {
            barrelRollInvokeInFlight = false
        }
    }

    func handlePencilAction(_ action: PencilInputPolicy.ResolvedPencilAction, anchor: CGPoint? = nil) async {
        guard let desc = description else { return }
        switch action {
        case .ignore:
            return
        case .toggleColorPalette:
            ringAnchor = nil
            if let target = colorPaletteTarget(in: desc) {
                presentedGroupPopover = presentedGroupPopover == target ? nil : target
            }
        case .showContextualPalette:
            presentedGroupPopover = nil
            if ringAnchor != nil {
                ringAnchor = nil
            } else {
                ringAnchor = anchor ?? CGPoint(x: 420, y: 480)
            }
        case .toggleBrushAttributes:
            ringAnchor = nil
            if let target = brushAttributesTarget(in: desc) {
                presentedGroupPopover = presentedGroupPopover == target ? nil : target
            }
        case .switchEraser, .switchPrevious:
            guard let modeControl = desc.controls.first(where: {
                $0.kind == .choice && $0.lockedAct != nil
            }) ?? desc.controls.last(where: { $0.kind == .choice }) else {
                return
            }
            let choices = desc.options(for: modeControl)
            guard choices.count >= 2 else { return }
            let current = selectedOptionId(for: modeControl)
            let primary = choices[0].id
            let eraserChoice = choices.dropFirst().first(where: {
                !$0.isUnavailable && ($0.id == "lift" || $0.drawIcon == "erase" || $0.id == "erase")
            })
            let fallbackAlternate = eraserChoice?.id
                ?? choices.dropFirst().first(where: { !$0.isUnavailable })?.id
                ?? choices[1].id
            let next: String
            if action == .switchPrevious, let prior = previousChoiceValues[modeControl.id], prior != current {
                next = prior
            } else {
                next = current == primary ? fallbackAlternate : primary
            }
            _ = await invoke(modeControl.id, .string(next))
        }
    }

    private func colorPaletteTarget(in desc: ControlRegistryDescription) -> String? {
        if let swatchControl = desc.controls.first(where: {
            $0.kind == .choice && desc.options(for: $0).contains(where: { $0.swatch != nil })
        }) {
            return swatchControl.id
        }
        return desc.control(id: "pigment")?.id ?? desc.groups.first?.id
    }

    private func brushAttributesTarget(in desc: ControlRegistryDescription) -> String? {
        if let brushControl = desc.control(id: "brush") {
            return brushControl.id
        }
        let colorTarget = colorPaletteTarget(in: desc)
        if let choiceControl = desc.controls.first(where: { $0.kind == .choice && $0.id != colorTarget }) {
            return choiceControl.id
        }
        return desc.groups.dropFirst().first?.id ?? desc.groups.first?.id
    }
}
