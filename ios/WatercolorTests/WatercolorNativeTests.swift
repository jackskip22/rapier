// SPDX-License-Identifier: AGPL-3.0-only
import AppIntents
import Foundation
import SwiftUI
import UIKit
import XCTest
@testable import Watercolor

private struct SampleEncodedPayload: Encodable, Sendable {
    let mime: String
    let value: ControlValue
}

@MainActor
final class WatercolorNativeTests: XCTestCase {
    func testNavigationPolicyCallbacksAreVisibleToWebKit() {
        for selector in [
            "webView:decidePolicyForNavigationAction:decisionHandler:",
            "webView:decidePolicyForNavigationResponse:decisionHandler:",
        ] {
            XCTAssertTrue(
                WatercolorViewController.instancesRespond(to: NSSelectorFromString(selector)),
                "Watercolor must expose the WebKit navigation policy selector: \(selector)"
            )
        }
    }

    private static let samplePreviewPNG =
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

    private static func makeFixtureJSON(extraColorId: String? = nil, extraColorLabel: String? = nil, hash: String? = nil) throws -> Data {
        var colorRows: [[String: Any]] = [
            [
                "id": "fixture-shade-1",
                "label": "Fixture Shade One",
                "swatch": ["srgb": "#1f4e8c"],
                "specialty": false,
                "free": true,
                "locked": false,
            ],
            [
                "id": "fixture-shade-2",
                "label": "Fixture Shade Two",
                "swatch": ["srgb": "#8c2d1f"],
                "specialty": false,
                "free": false,
                "locked": true,
            ],
        ]
        if let extraColorId, let extraColorLabel {
            colorRows.append([
                "id": extraColorId,
                "label": extraColorLabel,
                "swatch": ["srgb": "#2a8f6c"],
                "specialty": false,
                "free": false,
                "locked": false,
            ])
        }

        let payload: [String: Any] = [
            "version": 1,
            "app": "watercolor",
            "freeCounts": ["colors": 5, "brushes": 5],
            "hash": hash ?? (extraColorId == nil ? "wc1-fixture-a" : "wc1-fixture-b"),
            "groups": [
                ["id": "paint", "label": "Paint", "symbol": "paintbrush.pointed"],
                ["id": "history", "label": "History", "symbol": "arrow.uturn.backward"],
                ["id": "file", "label": "File", "symbol": "doc"],
            ],
            "controls": [
                [
                    "id": "pigment",
                    "kind": "choice",
                    "group": "paint",
                    "label": "Color",
                    "symbol": "paintpalette",
                    "options": "pigments",
                    "default": "fixture-shade-1",
                    "enabled": true,
                    "locked": false,
                ],
                [
                    "id": "brush",
                    "kind": "choice",
                    "group": "paint",
                    "label": "Brush",
                    "symbol": "paintbrush.pointed",
                    "options": "brushes",
                    "default": "fixture-head-1",
                    "enabled": true,
                    "locked": false,
                ],
                [
                    "id": "paper",
                    "kind": "choice",
                    "group": "paint",
                    "label": "Paper",
                    "symbol": "doc.plaintext",
                    "options": "papers",
                    "default": "fixture-sheet-1",
                    "enabled": true,
                    "locked": true,
                ],
                [
                    "id": "tool",
                    "kind": "choice",
                    "group": "paint",
                    "label": "Tool",
                    "symbol": "wrench.and.screwdriver",
                    "options": "tools",
                    "default": "fixture-mode-1",
                    "lockedAct": "waterTools",
                    "enabled": true,
                    "locked": false,
                ],
                [
                    "id": "size",
                    "kind": "range",
                    "group": "paint",
                    "label": "Size",
                    "symbol": "circle.lefthalf.filled",
                    "min": 0,
                    "max": 100,
                    "step": 1,
                    "default": 50,
                    "unit": "pt",
                    "enabled": true,
                    "locked": false,
                ],
                [
                    "id": "angle",
                    "kind": "range",
                    "group": "paint",
                    "label": "Brush angle",
                    "symbol": "angle",
                    "min": 0,
                    "max": 179,
                    "step": 1,
                    "default": 45,
                    "unit": "deg",
                    "enabled": true,
                    "locked": false,
                ],
                [
                    "id": "follow",
                    "kind": "toggle",
                    "group": "paint",
                    "label": "Follow the stroke",
                    "symbol": "location.north.line",
                    "default": false,
                    "enabled": true,
                    "locked": false,
                ],
                [
                    "id": "undo",
                    "kind": "action",
                    "group": "history",
                    "label": "Undo",
                    "symbol": "arrow.uturn.backward",
                    "enabled": true,
                    "locked": false,
                ],
                [
                    "id": "redo",
                    "kind": "action",
                    "group": "history",
                    "label": "Redo",
                    "symbol": "arrow.uturn.forward",
                    "enabled": true,
                    "locked": false,
                ],
                [
                    "id": "save",
                    "kind": "action",
                    "group": "file",
                    "label": "Save",
                    "symbol": "square.and.arrow.down",
                    "enabled": true,
                    "locked": true,
                ],
            ],
            "options": [
                "pigments": colorRows,
                "brushes": [
                    [
                        "id": "fixture-head-1",
                        "label": "Fixture Head One",
                        "preview": samplePreviewPNG,
                        "free": true,
                        "locked": false,
                    ],
                ],
                "papers": [
                    [
                        "id": "fixture-sheet-1",
                        "label": "Fixture Sheet One",
                        "swatch": ["srgb": "#f6f3ec"],
                        "free": true,
                        "locked": false,
                    ],
                ],
                "tools": [
                    ["id": "fixture-mode-1", "label": "Primary Mode", "free": true, "locked": false],
                    ["id": "fixture-mode-2", "label": "Secondary Mode", "free": true, "locked": false],
                ],
            ],
        ]
        return try JSONSerialization.data(withJSONObject: payload, options: [])
    }

    private static func makeStateJSON(revision: Int = 1) throws -> Data {
        let payload: [String: Any] = [
            "revision": revision,
            "values": [
                "pigment": "fixture-shade-1",
                "brush": "fixture-head-1",
                "paper": "fixture-sheet-1",
                "tool": "fixture-mode-1",
                "size": 58,
                "angle": 45,
                "follow": true,
            ],
            "canUndo": true,
            "canRedo": false,
            "dirty": true,
            "busy": false,
            "document": ["name": "Harbor.svg"],
        ]
        return try JSONSerialization.data(withJSONObject: payload, options: [])
    }

    func testDecodeFixtureAndDynamicPigmentAdditionWithoutSwiftChanges() throws {
        let store = ControlStore()
        try store.applyDescribeData(Self.makeFixtureJSON())
        try store.applyStateData(Self.makeStateJSON())

        let initialDesc = try XCTUnwrap(store.description)
        XCTAssertEqual(initialDesc.version, 1)
        XCTAssertEqual(initialDesc.app, "watercolor")
        XCTAssertEqual(initialDesc.groups.map(\.id), ["paint", "history", "file"])
        XCTAssertEqual(initialDesc.options["pigments"]?.count, 2)
        XCTAssertEqual(store.state?.boolValue(for: "follow"), true)
        XCTAssertEqual(store.state?.doubleValue(for: "size"), 58)
        XCTAssertEqual(store.state?.document.name, "Harbor.svg")

        XCTAssertEqual(ControlValue(anyObject: NSNumber(value: true)), .bool(true))
        XCTAssertEqual(ControlValue(anyObject: NSNumber(value: 1)), .number(1))

        try store.applyDescribeData(Self.makeFixtureJSON(
            extraColorId: "added-owner-pigment",
            extraColorLabel: "Added Owner Pigment"
        ))
        let updatedDesc = try XCTUnwrap(store.description)
        let colorControl = try XCTUnwrap(updatedDesc.control(id: "pigment"))
        let options = store.options(for: colorControl)
        XCTAssertEqual(options.count, 3)
        XCTAssertEqual(options.last?.id, "added-owner-pigment")
        XCTAssertEqual(options.last?.label, "Added Owner Pigment")
    }

    func testEveryComponentRendersEveryKindAndAllLayoutsPlaceEveryGroup() throws {
        let store = ControlStore()
        try store.applyDescribeData(Self.makeFixtureJSON())
        try store.applyStateData(Self.makeStateJSON())
        let desc = try XCTUnwrap(store.description)

        let previewImage = NativePreviewImageCache.image(fromDataURL: Self.samplePreviewPNG)
        XCTAssertNotNil(previewImage)

        for control in desc.controls {
            let host = UIHostingController(rootView: RegistryControlView(control: control, store: store))
            host.view.frame = CGRect(x: 0, y: 0, width: 360, height: 80)
            host.view.setNeedsLayout()
            host.view.layoutIfNeeded()
            XCTAssertGreaterThan(host.view.bounds.width, 0, "Failed rendering \(control.id)")
        }

        let expectedGroups = desc.groups.map(\.id)
        let expectedControls = Set(desc.controls.map(\.id))

        XCTAssertEqual(PhoneLayout.placedGroupIds(in: desc), expectedGroups)
        XCTAssertEqual(PadLayout.placedGroupIds(in: desc), expectedGroups)
        XCTAssertEqual(DuoLayout.placedGroupIds(in: desc), expectedGroups)
        XCTAssertEqual(MacLayout.placedGroupIds(in: desc), expectedGroups)
        XCTAssertEqual(VisionLayout.placedGroupIds(in: desc), expectedGroups)

        XCTAssertEqual(Set(PhoneLayout.placedControlIds(in: desc)), expectedControls)
        XCTAssertEqual(Set(PadLayout.placedControlIds(in: desc)), expectedControls)
        XCTAssertEqual(Set(DuoLayout.placedControlIds(in: desc)), expectedControls)
        XCTAssertEqual(Set(MacLayout.placedControlIds(in: desc)), expectedControls)
        XCTAssertEqual(Set(VisionLayout.placedControlIds(in: desc)), expectedControls)

        for layoutKind in WatercolorDeviceLayoutKind.allCases {
            let host = UIHostingController(
                rootView: NativeChromeContainerView(store: store, forcedLayout: layoutKind)
            )
            host.view.frame = CGRect(x: 0, y: 0, width: 1024, height: 768)
            host.view.setNeedsLayout()
            host.view.layoutIfNeeded()
        }

        let emptyCanvasHost = UIHostingController(rootView: Color.clear)
        emptyCanvasHost.view.backgroundColor = .clear
        emptyCanvasHost.view.frame = CGRect(x: 0, y: 0, width: 400, height: 300)
        let passThrough = PassThroughHostingView(frame: CGRect(x: 0, y: 0, width: 400, height: 300))
        passThrough.addSubview(emptyCanvasHost.view)
        passThrough.hostedView = emptyCanvasHost.view
        XCTAssertNil(passThrough.hitTest(CGPoint(x: 200, y: 150), with: nil))
    }

    func testUnavailableOptionNoticeAndPencilProRoutesThroughInvoke() async throws {
        var recordedCalls: [(String, ControlValue?)] = []
        let store = ControlStore { id, value, reqId in
            recordedCalls.append((id, value))
            if id == "pigment", value == .string("fixture-shade-2") {
                return ControlInvokeResult(requestId: reqId, ok: false, value: nil, reason: "locked")
            }
            return ControlInvokeResult(requestId: reqId, ok: true, value: value ?? .bool(true), reason: nil)
        }
        try store.applyDescribeData(Self.makeFixtureJSON())
        try store.applyStateData(Self.makeStateJSON(revision: 1))

        XCTAssertEqual(store.unavailableOptionTaps, 0)
        let unavailableResult = await store.invoke("pigment", .string("fixture-shade-2"))
        XCTAssertFalse(unavailableResult.ok)
        XCTAssertEqual(unavailableResult.reason, "locked")
        XCTAssertEqual(store.unavailableOptionTaps, 1)

        try store.applyStateData(Self.makeStateJSON(revision: 0))
        XCTAssertEqual(store.state?.revision, 1, "Stale state revision must be ignored")
        try store.applyStateData(Self.makeStateJSON(revision: 2))
        XCTAssertEqual(store.state?.revision, 2)
        XCTAssertEqual(store.unavailableOptionTaps, 1)

        await store.handlePencilBarrelRoll(radians: .pi / 2)
        XCTAssertEqual(recordedCalls.last?.0, "angle")
        XCTAssertEqual(recordedCalls.last?.1, .number(90))

        await store.handlePencilAction(.switchEraser)
        XCTAssertEqual(recordedCalls.last?.0, "tool")
        XCTAssertEqual(recordedCalls.last?.1, .string("fixture-mode-2"))

        await store.handlePencilAction(.toggleColorPalette)
        XCTAssertEqual(store.presentedGroupPopover, "pigment")
        XCTAssertNil(store.ringAnchor)

        await store.handlePencilAction(.toggleBrushAttributes)
        XCTAssertEqual(store.presentedGroupPopover, "brush")
        XCTAssertNil(store.ringAnchor)

        let ringPoint = CGPoint(x: 320, y: 240)
        await store.handlePencilAction(.showContextualPalette, anchor: ringPoint)
        XCTAssertNil(store.presentedGroupPopover)
        XCTAssertEqual(store.ringAnchor, ringPoint)

        await store.handlePencilAction(.showContextualPalette, anchor: ringPoint)
        XCTAssertNil(store.ringAnchor)
    }

    func testBridgeAdmitsOnlyProvenListenerAndCompletesControlTransportRoundTrip() async throws {
        let suiteName = "app.watercolor.nativetransport.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let server = try LocalAssetServer(port: 0)
        defer { server.stop() }
        let docs = WatercolorDocuments(defaults: defaults)
        let bridge = RapierBridge(
            windowSlot: 1,
            carriedParts: server.manifest.carriedParts,
            assetServer: server,
            documents: docs
        )
        let controlStore = ControlStore { [weak bridge] id, value, reqId in
            await bridge?.invokeControl(id: id, value: value, requestId: reqId)
                ?? ControlInvokeResult(requestId: reqId, ok: false, value: nil, reason: "unavailable")
        }
        bridge.controlStore = controlStore

        XCTAssertFalse(bridge.makeBootstrapUserScript().source.contains("__RAPIER_NATIVE_CHROME"))
        bridge.nativeChromeEnabled = true
        XCTAssertTrue(bridge.makeBootstrapUserScript().source.contains("__RAPIER_NATIVE_CHROME"))

        let describeDict = try XCTUnwrap(JSONSerialization.jsonObject(with: Self.makeFixtureJSON()) as? [String: Any])
        let describeEnvelopeData = try JSONSerialization.data(withJSONObject: [
            "id": "msg-unproven-1",
            "operation": "controls.describe",
            "arguments": describeDict,
        ])
        let describeRaw = String(decoding: describeEnvelopeData, as: UTF8.self)

        bridge.admitForTesting(false)
        bridge.receiveHostMessageForTesting(describeRaw)
        XCTAssertNil(controlStore.description, "Unproven listener must drop controls.describe")
        let unprovenInvoke = await controlStore.invoke("undo")
        XCTAssertFalse(unprovenInvoke.ok)
        XCTAssertEqual(unprovenInvoke.reason, "unproven_listener")

        bridge.admitForTesting(true)
        bridge.receiveHostMessageForTesting(describeRaw, isMainFrame: false)
        XCTAssertNil(controlStore.description)
        bridge.receiveHostMessageForTesting(describeRaw, scheme: "https")
        XCTAssertNil(controlStore.description)
        bridge.receiveHostMessageForTesting(describeRaw, host: "evil.example")
        XCTAssertNil(controlStore.description)
        bridge.receiveHostMessageForTesting(describeRaw, port: Int(server.port) + 1)
        XCTAssertNil(controlStore.description)

        bridge.receiveHostMessageForTesting(describeRaw)
        XCTAssertEqual(controlStore.description?.hash, "wc1-fixture-a")

        let stateDict = try XCTUnwrap(JSONSerialization.jsonObject(with: Self.makeStateJSON(revision: 4)) as? [String: Any])
        let stateEnvelopeData = try JSONSerialization.data(withJSONObject: [
            "id": "msg-proven-state",
            "operation": "controls.state",
            "arguments": stateDict,
        ])
        bridge.receiveHostMessageForTesting(String(decoding: stateEnvelopeData, as: UTF8.self))
        XCTAssertEqual(controlStore.state?.revision, 4)

        bridge.outgoingChannelObserverForTesting = { [weak bridge] channel, object in
            guard channel == "host",
                  (object["type"] as? String) == "event",
                  (object["event"] as? String) == "controls.invoke",
                  let detail = object["detail"] as? [String: Any],
                  let reqId = detail["requestId"] as? String else {
                return
            }
            let replyEnvelope: [String: Any] = [
                "id": "reply-\(reqId)",
                "operation": "controls.result",
                "arguments": [
                    "requestId": reqId,
                    "pageEpoch": detail["pageEpoch"] ?? 0,
                    "ok": true,
                    "value": detail["value"] ?? true,
                ],
            ]
            if let data = try? JSONSerialization.data(withJSONObject: replyEnvelope),
               let raw = String(data: data, encoding: .utf8) {
                bridge?.receiveHostMessageForTesting(raw)
            }
        }

        let roundTrip = await controlStore.invoke("size", .number(72))
        XCTAssertTrue(roundTrip.ok)
        XCTAssertEqual(roundTrip.value, .number(72))
    }

    func testGeneratedAppIntentsCompileAndDispatchToControlRegistry() async throws {
        var dispatched: [(String, ControlValue?)] = []
        WatercolorIntentDispatcher.shared.overrideHandlerForTesting = { id, value in
            dispatched.append((id, value))
        }
        defer { WatercolorIntentDispatcher.shared.overrideHandlerForTesting = nil }

        XCTAssertGreaterThanOrEqual(WatercolorPigmentChoice.allCases.count, 18)
        XCTAssertGreaterThanOrEqual(WatercolorBrushChoice.allCases.count, 14)
        XCTAssertGreaterThanOrEqual(WatercolorPaperChoice.allCases.count, 10)
        XCTAssertEqual(WatercolorStrengthChoice.allCases.count, 4)
        XCTAssertGreaterThanOrEqual(WatercolorToolChoice.allCases.count, 6)
        XCTAssertEqual(WatercolorShortcutsProvider.appShortcuts.count, 5)

        let firstColor = try XCTUnwrap(WatercolorPigmentChoice.allCases.first)
        let firstBrush = try XCTUnwrap(WatercolorBrushChoice.allCases.first)

        _ = try await ChooseColorIntent(color: firstColor).perform()
        _ = try await ChooseBrushIntent(brush: firstBrush).perform()
        _ = try await UndoPaintingIntent().perform()
        _ = try await SavePaintingIntent().perform()
        _ = try await SharePaintingIntent().perform()

        XCTAssertEqual(dispatched.map(\.0), ["pigment", "brush", "undo", "save", "share"])
        XCTAssertEqual(dispatched[0].1, .string(firstColor.rawValue))
        XCTAssertEqual(dispatched[1].1, .string(firstBrush.rawValue))

        let suiteName = "app.watercolor.intents.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let defaultSwitches = WatercolorFeatureSwitches(defaults: defaults, arguments: [], studioAvailable: true)
        XCTAssertTrue(defaultSwitches.nativeInterface)
        let unavailableSwitches = WatercolorFeatureSwitches(defaults: defaults, arguments: [], studioAvailable: false)
        XCTAssertFalse(unavailableSwitches.nativeInterface)
        let enabledSwitches = WatercolorFeatureSwitches(defaults: defaults, arguments: ["-WatercolorSwitchNativeInterface"], studioAvailable: false)
        XCTAssertTrue(enabledSwitches.nativeInterface)
        let disabledSwitches = WatercolorFeatureSwitches(defaults: defaults, arguments: ["-WatercolorSwitchNativeInterfaceOff"], studioAvailable: true)
        XCTAssertFalse(disabledSwitches.nativeInterface)
    }

    func testControlInvokeMidCallReloadAndListenerRestartAnswersCurrentPageOnly() async throws {
        let suiteName = "app.watercolor.reloadinvoke.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let server = try LocalAssetServer(port: 0)
        defer { server.stop() }
        let docs = WatercolorDocuments(defaults: defaults)
        let bridge = RapierBridge(
            windowSlot: 1,
            carriedParts: server.manifest.carriedParts,
            assetServer: server,
            documents: docs
        )
        let controlStore = ControlStore { [weak bridge] id, value, reqId in
            await bridge?.invokeControl(id: id, value: value, requestId: reqId)
                ?? ControlInvokeResult(requestId: reqId, ok: false, value: nil, reason: "unavailable")
        }
        bridge.controlStore = controlStore

        let (_, firstResp) = try await URLSession.shared.data(from: server.pageURL)
        XCTAssertEqual((firstResp as? HTTPURLResponse)?.statusCode, 200)
        bridge.admitVerifiedNavigation(serverGeneration: server.generation)
        let firstEpoch = bridge.committedPageEpoch
        XCTAssertEqual(firstEpoch, 1)
        XCTAssertEqual(controlStore.pageEpoch, 1)

        try controlStore.applyDescribeData(Self.makeFixtureJSON())
        try controlStore.applyStateData(Self.makeStateJSON(revision: 9))
        XCTAssertEqual(controlStore.state?.revision, 9)

        var capturedInvokeDetails: [[String: Any]] = []
        bridge.outgoingChannelObserverForTesting = { channel, object in
            guard channel == "host",
                  (object["type"] as? String) == "event",
                  (object["event"] as? String) == "controls.invoke",
                  let detail = object["detail"] as? [String: Any] else {
                return
            }
            capturedInvokeDetails.append(detail)
        }

        let midCallTask = Task {
            await controlStore.invoke("pigment", .string("fixture-shade-2"))
        }
        while capturedInvokeDetails.isEmpty {
            await Task.yield()
        }
        let firstDetail = try XCTUnwrap(capturedInvokeDetails.first)
        let firstReqId = try XCTUnwrap(firstDetail["requestId"] as? String)
        XCTAssertEqual(firstDetail["pageEpoch"] as? Int, firstEpoch)

        bridge.disarm(clearCommittedPage: true)
        bridge.admitVerifiedNavigation(serverGeneration: server.generation)
        let secondEpoch = bridge.committedPageEpoch
        XCTAssertGreaterThan(secondEpoch, firstEpoch)
        XCTAssertEqual(controlStore.pageEpoch, secondEpoch)

        try controlStore.applyDescribeData(Self.makeFixtureJSON(hash: "wc1-fixture-reloaded"))
        try controlStore.applyStateData(Self.makeStateJSON(revision: 1))
        XCTAssertEqual(controlStore.state?.revision, 1)
        XCTAssertEqual(controlStore.description?.hash, "wc1-fixture-reloaded")

        for lateArgs: [String: Any] in [
            ["requestId": firstReqId, "pageEpoch": firstEpoch, "ok": true, "value": "fixture-shade-2"],
            ["requestId": firstReqId, "pageEpoch": firstEpoch, "ok": false, "reason": "locked"],
        ] {
            let lateEnvelope: [String: Any] = [
                "id": "late-\(UUID().uuidString)",
                "operation": "controls.result",
                "arguments": lateArgs,
            ]
            let lateData = try JSONSerialization.data(withJSONObject: lateEnvelope)
            bridge.receiveHostMessageForTesting(String(decoding: lateData, as: UTF8.self))
        }

        let dropped = await midCallTask.value
        XCTAssertFalse(dropped.ok, "Pre-reload control invoke must not succeed on the new page")
        XCTAssertEqual(dropped.reason, "reloaded")
        XCTAssertNil(controlStore.lastInvokeResult, "Pre-reload reply must never overwrite the new page's lastInvokeResult")
        XCTAssertEqual(controlStore.unavailableOptionTaps, 0, "Pre-reload unavailable-option reply must never trigger unavailableOptionTaps on the new page")
        XCTAssertEqual(controlStore.selectedOptionId(for: try XCTUnwrap(controlStore.control(id: "pigment"))), "fixture-shade-1")

        capturedInvokeDetails.removeAll()
        let acrossRestartTask = Task {
            await controlStore.invoke("size", .number(64))
        }
        while capturedInvokeDetails.isEmpty {
            await Task.yield()
        }
        let restartDetail = try XCTUnwrap(capturedInvokeDetails.first)
        let restartReqId = try XCTUnwrap(restartDetail["requestId"] as? String)
        XCTAssertEqual(restartDetail["pageEpoch"] as? Int, secondEpoch)

        server.stop()
        bridge.disarm(clearCommittedPage: false)
        let recoveredGen = try server.ensureReady()
        bridge.rearmExistingPageAfterServerRecovery(serverGeneration: recoveredGen)
        XCTAssertEqual(bridge.committedPageEpoch, secondEpoch, "Listener recovery without reload preserves the current page epoch")

        let currentReply: [String: Any] = [
            "id": "reply-\(restartReqId)",
            "operation": "controls.result",
            "arguments": [
                "requestId": restartReqId,
                "pageEpoch": secondEpoch,
                "ok": true,
                "value": 64,
            ],
        ]
        let currentReplyData = try JSONSerialization.data(withJSONObject: currentReply)
        bridge.receiveHostMessageForTesting(String(decoding: currentReplyData, as: UTF8.self))

        let currentAnswer = await acrossRestartTask.value
        XCTAssertTrue(currentAnswer.ok)
        XCTAssertEqual(currentAnswer.value, .number(64))
        XCTAssertEqual(controlStore.lastInvokeResult, currentAnswer)
    }

    func testShippingUnavailablePressShowsOnlyMoreInRapierLineNeverDevelopmentWord() async throws {
        let store = ControlStore { id, value, reqId in
            if (id == "pigment" && value == .string("fixture-shade-2")) ||
               (id == "brush" && value == .string("water/flat")) {
                return ControlInvokeResult(requestId: reqId, ok: false, value: nil, reason: "locked")
            }
            return ControlInvokeResult(requestId: reqId, ok: false, value: nil, reason: "invalid")
        }
        try store.applyDescribeData(Self.makeFixtureJSON())
        try store.applyStateData(Self.makeStateJSON(revision: 1))

        let pigmentTap = await store.invoke("pigment", .string("fixture-shade-2"))
        XCTAssertFalse(pigmentTap.ok)
        XCTAssertEqual(pigmentTap.reason, "locked")
        XCTAssertEqual(store.unavailableOptionTaps, 1)

        let brushTap = await store.invoke("brush", .string("water/flat"))
        XCTAssertFalse(brushTap.ok)
        XCTAssertEqual(brushTap.reason, "locked")
        XCTAssertEqual(store.unavailableOptionTaps, 2)
        XCTAssertEqual(ControlStore.moreInRapierMessage, "Rapier exclusive")

        WatercolorIntentDispatcher.shared.activeStore = store
        defer { WatercolorIntentDispatcher.shared.activeStore = nil }

        do {
            try await WatercolorIntentDispatcher.shared.performControl(id: "brush", value: .string("water/flat"))
            XCTFail("Expected omitted brush intent to throw moreInRapier")
        } catch let error as WatercolorIntentError {
            XCTAssertEqual(error, .moreInRapier)
            XCTAssertEqual(error.localizedDescription, "Rapier exclusive")
        }

        do {
            try await WatercolorIntentDispatcher.shared.performControl(id: "unknown", value: nil)
            XCTFail("Expected rejected control to throw")
        } catch let error as WatercolorIntentError {
            XCTAssertFalse(error.localizedDescription.contains("invalid"))
            XCTAssertFalse(error.localizedDescription.contains("Water "))
        }
    }

    func testNativeSwatchColorReadsHexBytesSafelyWithoutForceUnwraps() throws {
        let parsed = try XCTUnwrap(NativeSwatchColor.rgbBytes(fromHex: "#1f4e8c"))
        XCTAssertEqual(parsed.red, 0x1f)
        XCTAssertEqual(parsed.green, 0x4e)
        XCTAssertEqual(parsed.blue, 0x8c)

        let upper = try XCTUnwrap(NativeSwatchColor.rgbBytes(fromHex: "  FA9B0C "))
        XCTAssertEqual(upper.red, 0xfa)
        XCTAssertEqual(upper.green, 0x9b)
        XCTAssertEqual(upper.blue, 0x0c)

        XCTAssertNil(NativeSwatchColor.rgbBytes(fromHex: nil))
        XCTAssertNil(NativeSwatchColor.rgbBytes(fromHex: ""))
        XCTAssertNil(NativeSwatchColor.rgbBytes(fromHex: "#12345"))
        XCTAssertNil(NativeSwatchColor.rgbBytes(fromHex: "#12345g"))
    }

    func testPencilSwitchEraserPrefersLiftAndAdvancedViewsMountCleanly() async throws {
        var recorded: [(String, ControlValue?)] = []
        var liveTool = "brush"
        let store = ControlStore { id, value, reqId in
            recorded.append((id, value))
            if id == "tool", let next = value?.stringValue {
                liveTool = next
            }
            return ControlInvokeResult(requestId: reqId, ok: true, value: value ?? .bool(true), reason: nil)
        }

        let describePayload: [String: Any] = [
            "version": 1,
            "app": "watercolor",
            "freeCounts": ["colors": 5, "brushes": 5],
            "hash": "wc1-lift-test",
            "groups": [
                ["id": "paint", "label": "Paint", "symbol": "paintbrush.pointed"],
                ["id": "history", "label": "History", "symbol": "arrow.uturn.backward"],
                ["id": "file", "label": "File", "symbol": "doc"],
            ],
            "controls": [
                [
                    "id": "strength",
                    "kind": "choice",
                    "group": "paint",
                    "label": "Strength",
                    "options": "strengths",
                    "default": "milk",
                    "enabled": true,
                    "locked": false,
                ],
                [
                    "id": "tool",
                    "kind": "choice",
                    "group": "paint",
                    "label": "Tool",
                    "options": "tools",
                    "default": "brush",
                    "lockedAct": "waterTools",
                    "enabled": true,
                    "locked": false,
                ],
                [
                    "id": "size",
                    "kind": "range",
                    "group": "paint",
                    "label": "Size",
                    "min": 0,
                    "max": 100,
                    "step": 1,
                    "default": 50,
                    "enabled": true,
                    "locked": false,
                ],
                [
                    "id": "flow",
                    "kind": "range",
                    "group": "paint",
                    "label": "Flow",
                    "min": 0,
                    "max": 1,
                    "step": 0.01,
                    "default": 0.45,
                    "enabled": true,
                    "locked": false,
                ],
                [
                    "id": "angle",
                    "kind": "range",
                    "group": "paint",
                    "label": "Brush angle",
                    "min": 0,
                    "max": 179,
                    "step": 1,
                    "unit": "deg",
                    "default": 45,
                    "enabled": true,
                    "locked": false,
                ],
                [
                    "id": "follow",
                    "kind": "toggle",
                    "group": "paint",
                    "label": "Follow the stroke",
                    "default": false,
                    "enabled": true,
                    "locked": false,
                ],
                [
                    "id": "save",
                    "kind": "action",
                    "group": "file",
                    "label": "Save",
                    "symbol": "square.and.arrow.down",
                    "enabled": true,
                    "locked": false,
                ],
                [
                    "id": "timelapse",
                    "kind": "action",
                    "group": "file",
                    "label": "Time-lapse",
                    "symbol": "film",
                    "enabled": true,
                    "locked": false,
                ],
            ],
            "options": [
                "strengths": [
                    ["id": "tea", "label": "Tea", "locked": false],
                    ["id": "milk", "label": "Milk", "locked": false],
                ],
                "tools": [
                    ["id": "brush", "label": "Brush", "locked": false],
                    ["id": "water", "label": "Water", "locked": false],
                    ["id": "lift", "label": "Lift", "drawIcon": "erase", "locked": false],
                    ["id": "pen", "label": "Pen", "locked": false],
                    ["id": "trace", "label": "Trace", "locked": false],
                    ["id": "text", "label": "Text", "locked": false],
                ],
            ],
        ]
        try store.applyDescribeDictionary(describePayload)
        try store.applyStateDictionary([
            "revision": 1,
            "values": [
                "tool": liveTool,
                "size": 50,
                "flow": 0.45,
                "angle": 45,
                "follow": false,
                "resizing": true,
                "resizePreset": "16:9",
                "findMixHex": "#2E6F4E",
                "findMixOptions": "[{\"index\":0,\"label\":\"Sap Green\",\"detail\":\"Mid wash, close\",\"hex\":\"#316B48\"}]",
                "palettesJson": "[{\"id\":\"p1\",\"name\":\"Coastal\",\"entries\":[{\"id\":\"e1\",\"name\":\"Ultramarine\",\"hex\":\"#1F4E8C\"}]}]",
                "activePaletteId": "p1",
            ],
            "canUndo": true,
            "canRedo": false,
            "dirty": false,
            "busy": false,
            "document": ["name": "Study.svg"],
        ])

        await store.handlePencilAction(.switchEraser)
        XCTAssertEqual(recorded.last?.0, "tool")
        XCTAssertEqual(recorded.last?.1, .string("lift"))

        try store.applyStateDictionary([
            "revision": 2,
            "values": ["tool": liveTool],
            "canUndo": true,
            "canRedo": false,
            "dirty": false,
            "busy": false,
            "document": ["name": "Study.svg"],
        ])
        await store.handlePencilAction(.switchEraser)
        XCTAssertEqual(recorded.last?.1, .string("brush"))

        let candidates = WatercolorStateDecoders.mixCandidates(
            from: "[{\"index\":0,\"label\":\"Sap Green\",\"detail\":\"Mid wash, close\",\"hex\":\"#316B48\"}]"
        )
        XCTAssertEqual(candidates.count, 1)
        XCTAssertEqual(candidates.first?.label, "Sap Green")

        let palettes = WatercolorStateDecoders.savedPalettes(
            from: "[{\"id\":\"p1\",\"name\":\"Evening Harbor Study Palette\",\"entries\":[{\"id\":\"e1\",\"name\":\"Deep Evening Harbor Wash Mix\",\"hex\":\"#1F4E8C\"}]}]"
        )
        XCTAssertEqual(palettes.count, 1)
        XCTAssertEqual(palettes.first?.name, "Evening Harbor Study Palette")
        XCTAssertEqual(palettes.first?.entries.first?.name, "Deep Evening Harbor Wash Mix")
        try store.applyStateDictionary([
            "revision": 3,
            "values": [
                "palettesJson": "[{\"id\":\"p1\",\"name\":\"Evening Harbor Study Palette\",\"entries\":[{\"id\":\"e1\",\"name\":\"Deep Evening Harbor Wash Mix\",\"hex\":\"#1F4E8C\"}]}]",
                "activePaletteId": "p1",
            ],
            "canUndo": false,
            "canRedo": false,
            "dirty": false,
            "busy": false,
            "document": ["name": "Study.svg"],
        ])

        let views: [UIViewController] = [
            UIHostingController(rootView: WatercolorExactValues(store: store)),
            UIHostingController(rootView: WatercolorBrushTextSheet(store: store)),
            UIHostingController(rootView: WatercolorFindMixSheet(store: store, onSampleCanvas: {})),
            UIHostingController(rootView: WatercolorPalettesSheet(store: store)),
            UIHostingController(rootView: WatercolorTimelapseSheet(store: store)),
            UIHostingController(rootView: WatercolorActiveModeBanner(store: store, onEditBrushText: {})),
        ]
        for vc in views {
            vc.view.frame = CGRect(x: 0, y: 0, width: 390, height: 640)
            vc.view.setNeedsLayout()
            vc.view.layoutIfNeeded()
            XCTAssertGreaterThan(vc.view.bounds.width, 0)
        }
    }

    func testMorePopoverOrderPlacesClearTopFeedbackNextAndWellsNearestBar() throws {
        let store = ControlStore()
        let describePayload: [String: Any] = [
            "version": 1,
            "app": "watercolor",
            "groups": [
                ["id": "paint", "label": "Paint"],
                ["id": "history", "label": "History"],
                ["id": "file", "label": "File"],
            ],
            "controls": [
                ["id": "pigment", "kind": "choice", "group": "paint", "label": "Color", "options": "pigments"],
                ["id": "brush", "kind": "choice", "group": "paint", "label": "Brush", "options": "brushes"],
                ["id": "paper", "kind": "choice", "group": "paint", "label": "Paper", "options": "papers"],
                ["id": "strength", "kind": "choice", "group": "paint", "label": "Strength", "options": "strengths"],
                ["id": "tool", "kind": "choice", "group": "paint", "label": "Tool", "options": "tools"],
                ["id": "size", "kind": "range", "group": "paint", "label": "Size", "min": 1, "max": 100],
                ["id": "firm", "kind": "toggle", "group": "paint", "label": "Firm", "default": true],
                ["id": "follow", "kind": "toggle", "group": "paint", "label": "Follow the stroke", "default": false],
                ["id": "sample", "kind": "toggle", "group": "paint", "label": "Pick color", "default": false],
                ["id": "set", "kind": "action", "group": "paint", "label": "Set"],
                ["id": "well", "kind": "action", "group": "paint", "label": "Mixing well"],
                ["id": "undo", "kind": "action", "group": "history", "label": "Undo"],
                ["id": "redo", "kind": "action", "group": "history", "label": "Redo"],
                ["id": "clear", "kind": "action", "group": "history", "label": "Clear"],
            ],
            "options": [
                "pigments": [["id": "ultramarine", "label": "French Ultramarine"]],
                "brushes": [["id": "water/round", "label": "Round"]],
                "papers": [["id": "cold-press", "label": "Cold Press"]],
                "strengths": [["id": "milk", "label": "Milk"]],
                "tools": [["id": "brush", "label": "Brush"]],
            ],
        ]
        try store.applyDescribeDictionary(describePayload)

        XCTAssertEqual(
            WatercolorMoreContents.orderedItemIdentifiers(store: store, hasWells: true),
            [
                "wc-more-item-feedback",
                "wc-more-item-privacy",
                "wc-more-item-licenses",
                "wc-more-item-sample",
                "wc-more-item-follow",
                "wc-more-item-firm",
                "wc-more-item-tool",
                "wc-more-item-strength",
                "wc-more-item-paper",
                "wc-more-item-wells",
                "wc-more-item-clear",
            ]
        )
        XCTAssertEqual(
            WatercolorMoreContents.orderedItemIdentifiers(store: store, hasWells: false),
            [
                "wc-more-item-feedback",
                "wc-more-item-privacy",
                "wc-more-item-licenses",
                "wc-more-item-sample",
                "wc-more-item-follow",
                "wc-more-item-firm",
                "wc-more-item-tool",
                "wc-more-item-strength",
                "wc-more-item-paper",
                "wc-more-item-clear",
            ]
        )

        let host = UIHostingController(
            rootView: WatercolorMoreContents(
                store: store,
                wellsSheet: .constant(false),
                feedbackSheet: .constant(false),
                licensesSheet: .constant(false),
                finish: { action in action() }
            )
        )
        host.view.frame = CGRect(x: 0, y: 0, width: 320, height: 500)
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        XCTAssertGreaterThan(host.view.bounds.height, 0)
    }

    func testExactValueDegreeFormatAndPaintRingRecentFill() {
        XCTAssertEqual(WatercolorExactValues.formattedRange(0, max: 179, unit: "deg"), "0°")
        XCTAssertEqual(WatercolorExactValues.formattedRange(135, max: 179, unit: "deg"), "135°")
        XCTAssertEqual(WatercolorExactValues.formattedRange(50, max: 100, unit: "pt"), "50 pt")
        XCTAssertEqual(WatercolorExactValues.formattedRange(0.6, max: 1, unit: nil), "60")

        let pigments: [ControlOptionDescriptor] = (1...7).map { i in
            ControlOptionDescriptor(
                id: "p\(i)",
                label: "Pigment \(i)",
                swatch: ControlSwatch(srgb: "#1f4e8c"),
                preview: nil,
                symbol: nil,
                drawIcon: nil,
                icon: nil,
                specialty: false,
                custom: nil,
                free: true,
                locked: false,
                load: nil,
                water: nil
            )
        }
        XCTAssertEqual(
            WatercolorPaintRing.orderedColors(open: pigments, recent: []).map(\.id),
            ["p1", "p2", "p3", "p4", "p5"]
        )
        XCTAssertEqual(
            WatercolorPaintRing.orderedColors(open: pigments, recent: ["p1"]).map(\.id),
            ["p1", "p2", "p3", "p4", "p5"]
        )
        XCTAssertEqual(
            WatercolorPaintRing.orderedColors(open: pigments, recent: ["p6", "p3"]).map(\.id),
            ["p6", "p3", "p1", "p2", "p4"]
        )
    }

    func testRecoveryOfferDecodesFromStateAndMountsNativeLine() async throws {
        var recorded: [(String, ControlValue?)] = []
        let store = ControlStore { id, value, reqId in
            recorded.append((id, value))
            return ControlInvokeResult(requestId: reqId, ok: true, value: .bool(true), reason: nil)
        }
        try store.applyDescribeData(Self.makeFixtureJSON())
        try store.applyStateDictionary([
            "revision": 1,
            "values": [
                "pigment": "fixture-shade-1",
                "recoveryMessage": "Unfinished drawing kept",
                "recoveryAction": "Open",
            ],
            "canUndo": false,
            "canRedo": false,
            "dirty": false,
            "busy": false,
            "document": ["name": ""],
        ])

        let offer = try XCTUnwrap(store.recoveryOffer)
        XCTAssertEqual(offer, WatercolorRecoveryOffer(message: "Unfinished drawing kept", actionLabel: "Open"))

        let host = UIHostingController(rootView: WatercolorRecoveryLine(store: store, offer: offer))
        host.view.frame = CGRect(x: 0, y: 0, width: 390, height: 64)
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        XCTAssertGreaterThan(host.view.bounds.width, 0)
        XCTAssertGreaterThan(host.view.bounds.height, 0)

        let openRes = await store.invoke("recovery.open")
        XCTAssertTrue(openRes.ok)
        let dismissRes = await store.invoke("recovery.dismiss")
        XCTAssertTrue(dismissRes.ok)
        XCTAssertEqual(recorded.map(\.0), ["recovery.open", "recovery.dismiss"])

        try store.applyStateDictionary([
            "revision": 2,
            "values": [
                "pigment": "fixture-shade-1",
                "recoveryMessage": "",
                "recoveryAction": "",
            ],
            "canUndo": false,
            "canRedo": false,
            "dirty": false,
            "busy": false,
            "document": ["name": ""],
        ])
        XCTAssertNil(store.recoveryOffer)

        try store.applyStateDictionary([
            "revision": 3,
            "values": [
                "pigment": "fixture-shade-1",
                "recoveryMessage": "Unfinished drawing kept",
                "recoveryAction": "Open",
            ],
            "canUndo": false,
            "canRedo": false,
            "dirty": false,
            "busy": false,
            "document": ["name": ""],
        ])
        XCTAssertNotNil(store.recoveryOffer)
        store.notePageReload(epoch: 2)
        XCTAssertNil(store.recoveryOffer)
    }

    func testStudioNoticeDecodesFromStateAndMountsNativeLine() async throws {
        var recorded: [(String, ControlValue?)] = []
        let store = ControlStore { id, value, reqId in
            recorded.append((id, value))
            return ControlInvokeResult(requestId: reqId, ok: true, value: .bool(false), reason: nil)
        }
        try store.applyDescribeData(Self.makeFixtureJSON())
        try store.applyStateDictionary([
            "revision": 1,
            "values": [
                "pigment": "fixture-shade-1",
                "noticeMessage": "Watercolor needs WebGPU.",
                "noticeSeq": 1,
            ],
            "canUndo": false,
            "canRedo": false,
            "dirty": false,
            "busy": false,
            "document": ["name": ""],
        ])

        let notice = try XCTUnwrap(store.studioNotice)
        XCTAssertEqual(notice, WatercolorNotice(message: "Watercolor needs WebGPU.", seq: 1))

        let host = UIHostingController(rootView: WatercolorNoticeLine(store: store, notice: notice))
        host.view.frame = CGRect(x: 0, y: 0, width: 390, height: 64)
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        XCTAssertGreaterThan(host.view.bounds.width, 0)
        XCTAssertGreaterThan(host.view.bounds.height, 0)

        let dismissRes = await store.invoke("notice.dismiss")
        XCTAssertTrue(dismissRes.ok)
        XCTAssertEqual(recorded.map(\.0), ["notice.dismiss"])

        try store.applyStateDictionary([
            "revision": 2,
            "values": [
                "pigment": "fixture-shade-1",
                "noticeMessage": "",
                "noticeSeq": 0,
            ],
            "canUndo": false,
            "canRedo": false,
            "dirty": false,
            "busy": false,
            "document": ["name": ""],
        ])
        XCTAssertNil(store.studioNotice)

        try store.applyStateDictionary([
            "revision": 3,
            "values": [
                "pigment": "fixture-shade-1",
                "noticeMessage": "Watercolor needs WebGPU.",
                "noticeSeq": 2,
            ],
            "canUndo": false,
            "canRedo": false,
            "dirty": false,
            "busy": false,
            "document": ["name": ""],
        ])
        XCTAssertNotNil(store.studioNotice)
        store.notePageReload(epoch: 2)
        XCTAssertNil(store.studioNotice)
    }

    func testUnavailableBrushKeepsTrayOpenAndNoticeDurationIsReadable() throws {
        XCTAssertEqual(ControlStore.moreInRapierMessage, "Rapier exclusive")
        XCTAssertEqual(ControlStore.unavailableNoticeDuration, .seconds(8))

        let decoder = JSONDecoder()
        let availableBrush = try decoder.decode(
            ControlOptionDescriptor.self,
            from: Data(#"{"id":"water/round","label":"Round","free":true,"locked":false}"#.utf8)
        )
        let greyedBrush = try decoder.decode(
            ControlOptionDescriptor.self,
            from: Data(#"{"id":"water/flat","label":"Flat","free":false,"locked":true}"#.utf8)
        )
        let availablePigment = try decoder.decode(
            ControlOptionDescriptor.self,
            from: Data(#"{"id":"ultramarine","label":"French Ultramarine","free":true,"locked":false}"#.utf8)
        )
        let greyedPigment = try decoder.decode(
            ControlOptionDescriptor.self,
            from: Data(#"{"id":"cadmium-red","label":"Cadmium Red","free":false,"locked":true}"#.utf8)
        )

        XCTAssertTrue(WatercolorStudio.shouldDismissTray(trayId: "brush", afterChoosing: availableBrush))
        XCTAssertFalse(
            WatercolorStudio.shouldDismissTray(trayId: "brush", afterChoosing: greyedBrush),
            "Tapping a greyed brush must keep the brush tray open while showing Rapier exclusive"
        )
        XCTAssertFalse(WatercolorStudio.shouldDismissTray(trayId: "pigment", afterChoosing: availablePigment))
        XCTAssertFalse(WatercolorStudio.shouldDismissTray(trayId: "pigment", afterChoosing: greyedPigment))

        let host = UIHostingController(rootView: WatercolorMoreInRapier())
        host.view.frame = CGRect(x: 0, y: 0, width: 390, height: 64)
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        XCTAssertGreaterThan(host.view.bounds.width, 0)
        XCTAssertGreaterThan(host.view.bounds.height, 0)
    }

    func testDarkModeGlassScrimAppliesOnlyOverLightPaper() throws {
        XCTAssertTrue(WatercolorStudioGlass.needsDarkScrim(colorScheme: .dark, canvasDark: false))
        XCTAssertFalse(WatercolorStudioGlass.needsDarkScrim(colorScheme: .light, canvasDark: false))
        XCTAssertFalse(WatercolorStudioGlass.needsDarkScrim(colorScheme: .light, canvasDark: true))
        XCTAssertFalse(WatercolorStudioGlass.needsDarkScrim(colorScheme: .dark, canvasDark: true))

        let store = ControlStore()
        try store.applyDescribeData(Self.makeFixtureJSON())
        try store.applyStateDictionary([
            "revision": 1,
            "values": [
                "pigment": "fixture-shade-1",
                "canvasDark": false,
                "recoveryMessage": "Unfinished drawing kept",
                "recoveryAction": "Open",
                "noticeMessage": "Watercolor needs WebGPU.",
                "noticeSeq": 1,
            ],
            "canUndo": false,
            "canRedo": false,
            "dirty": false,
            "busy": false,
            "document": ["name": ""],
        ])
        let host = UIHostingController(
            rootView: WatercolorStudio(store: store, wide: false, duo: false)
                .environment(\.colorScheme, .dark)
        )
        host.view.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        XCTAssertGreaterThan(host.view.bounds.width, 0)
        XCTAssertGreaterThan(host.view.bounds.height, 0)
    }

    func testRound7AngleDialPresetsNativeConfirmToolMenuSelectionAndLayers() async throws {

        XCTAssertNil(WatercolorAngleDial.angleFromCenterOffset(dx: 2, dy: 2))
        XCTAssertEqual(WatercolorAngleDial.angleFromCenterOffset(dx: 40, dy: 0), 0)
        XCTAssertEqual(WatercolorAngleDial.angleFromCenterOffset(dx: 40, dy: 40), 45)
        XCTAssertEqual(WatercolorAngleDial.angleFromCenterOffset(dx: 0, dy: 40), 90)
        XCTAssertEqual(WatercolorAngleDial.angleFromCenterOffset(dx: -40, dy: 40), 135)
        XCTAssertEqual(WatercolorAngleDial.snappedAngle(43.0), 45)
        XCTAssertEqual(WatercolorAngleDial.snappedAngle(88.0), 90)
        XCTAssertEqual(WatercolorAngleDial.snappedAngle(178.0), 0)
        XCTAssertEqual(WatercolorAngleDial.snappedAngle(62.0), 62)

        var recorded: [(String, ControlValue?)] = []
        let store = ControlStore { id, value, reqId in
            recorded.append((id, value))
            return ControlInvokeResult(requestId: reqId, ok: true, value: .bool(true), reason: nil)
        }
        let describePayload: [String: Any] = [
            "version": 1,
            "app": "watercolor",
            "groups": [
                ["id": "paint", "label": "Paint", "symbol": "paintbrush.pointed"],
                ["id": "history", "label": "History", "symbol": "arrow.uturn.backward"],
                ["id": "file", "label": "File", "symbol": "doc"],
            ],
            "controls": [
                ["id": "drawTool", "kind": "choice", "group": "paint", "label": "Canvas tool", "options": "drawTools", "default": "water"],
                ["id": "pigment", "kind": "choice", "group": "paint", "label": "Color", "options": "pigments"],
                ["id": "brush", "kind": "choice", "group": "paint", "label": "Brush", "options": "brushes"],
                ["id": "strength", "kind": "choice", "group": "paint", "label": "Strength", "options": "strengths"],
                ["id": "size", "kind": "range", "group": "paint", "label": "Size", "min": 0, "max": 100, "step": 1, "unit": "pt", "default": 50],
                ["id": "water", "kind": "range", "group": "paint", "label": "Water", "min": 0, "max": 1, "step": 0.01, "default": 0.6],
                ["id": "load", "kind": "range", "group": "paint", "label": "Paint load", "min": 0, "max": 1, "step": 0.01, "default": 0.5],
                ["id": "flow", "kind": "range", "group": "paint", "label": "Flow", "min": 0, "max": 1, "step": 0.01, "default": 0.45],
                ["id": "bleed", "kind": "range", "group": "paint", "label": "Bleed", "min": 0, "max": 1, "step": 0.01, "default": 0.5],
                ["id": "edge", "kind": "range", "group": "paint", "label": "Edge", "min": 0, "max": 1, "step": 0.01, "default": 0.5],
                ["id": "granulation", "kind": "range", "group": "paint", "label": "Granulation", "min": 0, "max": 1, "step": 0.01, "default": 0.45],
                ["id": "dry", "kind": "range", "group": "paint", "label": "Drying", "min": 0, "max": 1, "step": 0.01, "default": 0.4],
                ["id": "angle", "kind": "range", "group": "paint", "label": "Brush angle", "min": 0, "max": 179, "step": 1, "unit": "deg", "default": 45],
                ["id": "follow", "kind": "toggle", "group": "paint", "label": "Follow the stroke", "default": false],
            ],
            "options": [
                "drawTools": [
                    ["id": "water", "label": "Watercolor", "section": "Paint", "symbol": "drop.halffull"],
                    ["id": "brush", "label": "Pen", "section": "Vector", "symbol": "scribble.variable"],
                    ["id": "select", "label": "Select", "section": "Tools", "symbol": "cursorarrow"],
                ],
                "pigments": [["id": "ultramarine", "label": "French Ultramarine"]],
                "brushes": [["id": "water/round", "label": "Round"]],
                "strengths": [
                    ["id": "tea", "label": "Tea"],
                    ["id": "milk", "label": "Milk"],
                    ["id": "cream", "label": "Cream"],
                    ["id": "butter", "label": "Butter"],
                ],
            ],
        ]
        try store.applyDescribeDictionary(describePayload)

        XCTAssertEqual(WatercolorExactValues.primaryRangeControlIds(in: store), ["size"])
        let advancedControls = WatercolorExactValues.advancedRangeControls(in: store)
        XCTAssertEqual(
            advancedControls.map(\.id),
            ["water", "load", "flow", "bleed", "edge", "granulation", "dry"]
        )
        XCTAssertEqual(
            advancedControls.map(\.label),
            ["Water", "Paint load", "Flow", "Bleed", "Edge", "Granulation", "Drying"]
        )

        let confirmJson = #"{"requestId":"c-1","title":"Clear the painting?","message":"Undo brings it back.","confirmLabel":"Clear","destructive":true}"#
        let selectionJson = ##"{"count":1,"ids":["s1"],"locked":false,"kind":"rect","label":"Note","isText":false,"isPaint":false,"opacity":0.8,"ink":"#2b6cb0","nib":9,"grouped":false,"canGroup":false,"canToggleClean":false,"asDrawn":false}"##
        let layersJson = #"[{"id":"s2","ids":["s2"],"name":"Box 2","kind":"rect","hidden":false,"opacity":1,"locked":false,"live":false,"selected":true},{"id":"s1","ids":["s1"],"name":"Watercolor 1","kind":"water","hidden":false,"opacity":0.8,"locked":false,"live":false,"selected":false}]"#
        try store.applyStateDictionary([
            "revision": 1,
            "values": [
                "drawTool": "select",
                "zoomPercent": 165,
                "confirmJson": confirmJson,
                "selectionJson": selectionJson,
                "layersJson": layersJson,
            ],
            "canUndo": true,
            "canRedo": false,
            "dirty": true,
            "busy": false,
            "document": ["name": ""],
        ])

        XCTAssertEqual(store.activeDrawTool, "select")
        XCTAssertEqual(store.zoomPercent, 165)
        XCTAssertEqual(store.pendingConfirm?.title, "Clear the painting?")
        XCTAssertEqual(store.pendingConfirm?.destructive, true)
        XCTAssertEqual(store.selectionInfo?.count, 1)
        XCTAssertEqual(store.layers.map(\.id), ["s2", "s1"])

        await store.resolveConfirm(requestId: "c-1", accepted: .bool(true))
        XCTAssertEqual(recorded.last?.0, "confirm.resolve")
        XCTAssertNil(store.pendingConfirm, "Resolving a confirm must clear pendingConfirm immediately without waiting for the next JS frame")

        let confirmJson2 = #"{"requestId":"c-2","title":"Clear the painting?","message":"Undo brings it back.","confirmLabel":"Clear","destructive":true}"#
        let textEditJson = #"{"requestId":"textedit-1","shapeId":"t1","initialText":"Hello","isNew":false,"isText":true}"#
        let progressJson = #"{"label":"Adding picture","fraction":0.5,"cancellable":true}"#
        try store.applyStateDictionary([
            "revision": 2,
            "values": [
                "drawTool": "select",
                "zoomPercent": 165,
                "confirmJson": confirmJson2,
                "textEditJson": textEditJson,
                "progressJson": progressJson,
                "brushTextRequestSeq": 1,
                "selectionJson": selectionJson,
                "layersJson": layersJson,
            ],
            "canUndo": true,
            "canRedo": false,
            "dirty": true,
            "busy": false,
            "document": ["name": ""],
        ])
        XCTAssertEqual(store.pendingConfirm?.requestId, "c-2")
        XCTAssertEqual(store.pendingTextEdit?.requestId, "textedit-1")
        XCTAssertEqual(store.pendingTextEdit?.initialText, "Hello")
        XCTAssertEqual(store.progressState?.label, "Adding picture")
        XCTAssertEqual(store.progressState?.fraction, 0.5)
        XCTAssertEqual(store.progressState?.cancellable, true)
        XCTAssertEqual(store.brushTextRequestSeq, 1)

        await store.resolveTextEdit(requestId: "textedit-1", accepted: true, text: "Updated")
        XCTAssertEqual(recorded.last?.0, "textEdit.resolve")
        XCTAssertNil(store.pendingTextEdit, "Resolving a text edit must clear pendingTextEdit immediately")

        let intentToolIds = WatercolorDrawToolChoice.allCases.map(\.rawValue)
        XCTAssertFalse(intentToolIds.contains("oil"), "Oil must be omitted from WatercolorDrawToolChoice on iOS")
        XCTAssertFalse(intentToolIds.contains("acrylic"), "Acrylic must be omitted from WatercolorDrawToolChoice on iOS")
        XCTAssertTrue(intentToolIds.contains("water"))
        XCTAssertTrue(intentToolIds.contains("paint"))
        let decoder = JSONDecoder()
        let brushesOption = try decoder.decode(ControlOptionDescriptor.self, from: Data(#"{"id":"paint","label":"Brushes"}"#.utf8))
        let watercolorOption = try decoder.decode(ControlOptionDescriptor.self, from: Data(#"{"id":"water","label":"Watercolor"}"#.utf8))
        XCTAssertEqual(WatercolorToolMenu.shownLabel(brushesOption), "Brushes")
        XCTAssertEqual(WatercolorToolMenu.shownLabel(watercolorOption), "Watercolor")

        for view in [
            AnyView(WatercolorAngleDial(store: store)),
            AnyView(WatercolorToolMenu(store: store) { _ in }),
            AnyView(WatercolorZoomFitPill(store: store)),
            AnyView(WatercolorLayersSheet(store: store)),
            AnyView(WatercolorLayersSheet(store: store, isPopover: true)),
            AnyView(WatercolorLayersSheet(store: store, isPopover: true).environment(\.colorScheme, .dark)),
            AnyView(WatercolorDrawToolSheet(store: store)),
            AnyView(WatercolorProgressLine(store: store, progress: WatercolorProgressState(label: "Saving", fraction: 0.4, cancellable: true))),
        ] {
            let h = UIHostingController(rootView: view)
            h.view.frame = CGRect(x: 0, y: 0, width: 390, height: 600)
            h.view.setNeedsLayout()
            h.view.layoutIfNeeded()
            XCTAssertGreaterThan(h.view.bounds.width, 0)
        }
    }

    func testLongSessionThousandsOfStrokesAdmitsLargeStateCachesLayersAndCoalescesBarrelRoll() async throws {
        let suiteName = "app.watercolor.longsession.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let server = try LocalAssetServer(port: 0)
        defer { server.stop() }
        let docs = WatercolorDocuments(defaults: defaults)
        let bridge = RapierBridge(
            windowSlot: 1,
            carriedParts: server.manifest.carriedParts,
            assetServer: server,
            documents: docs
        )

        var angleInvokes: [Double] = []
        var releaseFirstAngle: CheckedContinuation<Void, Never>?
        let store = ControlStore { id, value, reqId in
            if id == "angle", let deg = value?.doubleValue {
                angleInvokes.append(deg)
                if angleInvokes.count == 1 {
                    await withCheckedContinuation { cont in
                        releaseFirstAngle = cont
                    }
                }
            }
            return ControlInvokeResult(requestId: reqId, ok: true, value: value ?? .bool(true), reason: nil)
        }
        bridge.controlStore = store
        bridge.admitForTesting(true)
        try store.applyDescribeData(Self.makeFixtureJSON())

        var layerObjects: [[String: Any]] = [
            ["id": "live-0", "ids": ["live-0"], "name": "Wet Wash", "kind": "water", "hidden": false, "opacity": 1.0, "locked": false, "live": true, "selected": false]
        ]
        layerObjects.reserveCapacity(4001)
        for idx in 1...4000 {
            layerObjects.append([
                "id": "stroke-\(idx)",
                "ids": ["stroke-\(idx)"],
                "name": "Watercolor Wash Stroke \(idx)",
                "kind": "water",
                "hidden": false,
                "opacity": 0.85,
                "locked": false,
                "live": false,
                "selected": idx == 4000,
            ])
        }
        let layersData = try JSONSerialization.data(withJSONObject: layerObjects)
        let layersJson = String(decoding: layersData, as: UTF8.self)
        let envelopeData = try JSONSerialization.data(withJSONObject: [
            "id": "state-4000",
            "operation": "controls.state",
            "arguments": [
                "revision": 4000,
                "values": [
                    "pigment": "fixture-shade-1",
                    "layersJson": layersJson,
                ],
                "canUndo": true,
                "canRedo": false,
                "dirty": true,
                "busy": false,
                "document": ["name": "LongSession.svg"],
            ],
        ])
        let rawEnvelope = String(decoding: envelopeData, as: UTF8.self)
        XCTAssertGreaterThan(rawEnvelope.utf8.count, 512 * 1024)

        bridge.receiveHostMessageForTesting(rawEnvelope)
        XCTAssertEqual(store.state?.revision, 4000)
        XCTAssertEqual(store.layers.count, 4001)
        XCTAssertEqual(store.committedLayers.count, 4000)
        XCTAssertEqual(store.committedLayerIndex(for: "stroke-1"), 0)
        XCTAssertEqual(store.committedLayerIndex(for: "stroke-4000"), 3999)

        let firstTask = Task {
            await store.handlePencilBarrelRoll(radians: 10.0 * .pi / 180.0)
        }
        while releaseFirstAngle == nil {
            await Task.yield()
        }
        for deg in 11...30 {
            await store.handlePencilBarrelRoll(radians: CGFloat(Double(deg) * .pi / 180.0))
        }
        releaseFirstAngle?.resume()
        await firstTask.value

        XCTAssertEqual(angleInvokes, [10, 30], "In-flight barrel-roll bursts must coalesce to first + latest angle")
    }

    func testMemoryWarningAndWebContentTerminationMidCallAdvanceSingleEpochWithTerminatedReason() async throws {
        let suiteName = "app.watercolor.memterm.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        _ = NativePreviewImageCache.image(fromDataURL: Self.samplePreviewPNG)
        XCTAssertGreaterThan(NativePreviewImageCache.cachedCount, 0)
        NativePreviewImageCache.clearCache()
        XCTAssertEqual(NativePreviewImageCache.cachedCount, 0)

        let server = try LocalAssetServer(port: 0)
        defer { server.stop() }
        let controller = try WatercolorViewController(
            windowSlot: 21,
            defaults: defaults,
            assetServer: server,
            loadInitialPage: false
        )
        controller.loadViewIfNeeded()
        controller.webView?.navigationDelegate = nil

        let (_, resp) = try await URLSession.shared.data(from: server.pageURL)
        XCTAssertEqual((resp as? HTTPURLResponse)?.statusCode, 200)
        controller.bridge.admitVerifiedNavigation(serverGeneration: server.generation)
        let epochBefore = controller.bridge.committedPageEpoch
        XCTAssertEqual(epochBefore, 1)

        var memoryEvents: [[String: Any]] = []
        var invokeStarted = false
        controller.bridge.outgoingChannelObserverForTesting = { channel, object in
            guard channel == "host", (object["type"] as? String) == "event" else { return }
            let eventName = object["event"] as? String
            if eventName == "window.memoryTrimmed", let detail = object["detail"] as? [String: Any] {
                memoryEvents.append(detail)
            } else if eventName == "controls.invoke" {
                invokeStarted = true
            }
        }

        _ = NativePreviewImageCache.image(fromDataURL: Self.samplePreviewPNG)
        XCTAssertEqual(NativePreviewImageCache.cachedCount, 1)
        controller.handleMemoryWarning()
        XCTAssertEqual(NativePreviewImageCache.cachedCount, 0)
        XCTAssertEqual(memoryEvents.count, 1)
        XCTAssertEqual(memoryEvents.first?["strokeActive"] as? Bool, false)

        let inFlight = Task {
            await controller.bridge.invokeControl(id: "size", value: .number(40))
        }
        while !invokeStarted {
            await Task.yield()
        }
        controller.bridge.handleWebContentProcessDidTerminate()
        let terminatedResult = await inFlight.value
        XCTAssertFalse(terminatedResult.ok)
        XCTAssertEqual(terminatedResult.reason, "terminated")
        XCTAssertEqual(controller.bridge.committedPageEpoch, epochBefore + 1)
    }

    func testAccessibilityLabelsHintsReduceMotionAndSqueezeStripDynamicType() throws {
        let strip = PencilSqueezeStripView(frame: CGRect(x: 0, y: 0, width: 264, height: 44))
        strip.present(near: CGPoint(x: 200, y: 200), in: CGRect(x: 0, y: 0, width: 800, height: 600), safeArea: .zero, isDark: false)
        var squeezeButtons: [UIButton] = []
        func collectButtons(in root: UIView) {
            if let btn = root as? UIButton { squeezeButtons.append(btn) }
            for child in root.subviews { collectButtons(in: child) }
        }
        collectButtons(in: strip)
        XCTAssertEqual(squeezeButtons.count, 4)
        for button in squeezeButtons {
            let label = try XCTUnwrap(button.accessibilityLabel)
            let hint = try XCTUnwrap(button.accessibilityHint)
            XCTAssertFalse(label.isEmpty)
            XCTAssertFalse(hint.isEmpty)
            XCTAssertFalse(label.contains(";"))
            XCTAssertFalse(hint.contains(";"))
            XCTAssertEqual(button.titleLabel?.adjustsFontForContentSizeCategory, true)
        }
        strip.dismissStrip()

        let suiteName = "app.watercolor.a11y.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let server = try LocalAssetServer(port: 0)
        defer { server.stop() }
        let controller = try WatercolorViewController(
            windowSlot: 25,
            defaults: defaults,
            assetServer: server,
            loadInitialPage: false
        )
        controller.loadViewIfNeeded()
        controller.webView?.navigationDelegate = nil
        XCTAssertEqual(controller.webView?.accessibilityLabel, "Watercolor Studio")
        XCTAssertEqual(
            controller.webView?.accessibilityHint,
            "Paint with your finger or Apple Pencil, or use two fingers to zoom and pan"
        )

        XCTAssertEqual(WatercolorStudio.actionAccessibilityHint(for: "undo", fallbackLabel: "Undo"), "Undoes the last change")
        XCTAssertEqual(WatercolorStudio.actionAccessibilityHint(for: "redo", fallbackLabel: "Redo"), "Redoes the last undone change")
        XCTAssertEqual(WatercolorStudio.actionAccessibilityHint(for: "set", fallbackLabel: "Set"), "Dries and commits wet paint to the paper")
        XCTAssertNotEqual(
            WatercolorAdvancedSection.disclosureAnimation(reduceMotion: true),
            WatercolorAdvancedSection.disclosureAnimation(reduceMotion: false)
        )

        let store = ControlStore { _, _, reqId in
            ControlInvokeResult(requestId: reqId, ok: true, value: .bool(true), reason: nil)
        }
        try store.applyDescribeData(Self.makeFixtureJSON())
        try store.applyStateDictionary([
            "revision": 1,
            "values": ["drawTool": "text"],
            "canUndo": true,
            "canRedo": true,
            "dirty": false,
            "busy": false,
            "document": ["name": "Harbor.svg"],
        ])

        for view in [
            AnyView(WatercolorStudio(store: store, wide: true, duo: true).environment(\.dynamicTypeSize, .accessibility5)),
            AnyView(WatercolorDrawToolSheet(store: store).environment(\.dynamicTypeSize, .accessibility5)),
            AnyView(WatercolorSelectionStyleSheet(store: store).environment(\.dynamicTypeSize, .accessibility5)),
            AnyView(WatercolorFeedbackSheet().environment(\.dynamicTypeSize, .accessibility5)),
        ] {
            let host = UIHostingController(rootView: view)
            host.view.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
            host.view.setNeedsLayout()
            host.view.layoutIfNeeded()
            XCTAssertGreaterThan(host.view.bounds.width, 0)
        }
    }

    func testMultitaskingSizesOrientationsIncreaseContrastPointerAndDynamicTypeBanners() async throws {
        let strip = PencilSqueezeStripView(frame: CGRect(x: 0, y: 0, width: 264, height: 44))
        var buttons: [UIButton] = []
        func gather(in view: UIView) {
            if let btn = view as? UIButton { buttons.append(btn) }
            for sub in view.subviews { gather(in: sub) }
        }
        gather(in: strip)
        XCTAssertEqual(buttons.count, 4)
        for btn in buttons {
            XCTAssertTrue(btn.isPointerInteractionEnabled)
        }

        XCTAssertEqual(
            WatercolorDeviceLayoutKind.current(idiom: .pad, isMacIdiom: false, horizontalSizeClass: .compact, bounds: CGSize(width: 320, height: 568)),
            .pad
        )
        XCTAssertEqual(
            WatercolorDeviceLayoutKind.current(idiom: .pad, isMacIdiom: false, horizontalSizeClass: .compact, bounds: CGSize(width: 375, height: 1024)),
            .pad
        )
        XCTAssertEqual(
            WatercolorDeviceLayoutKind.current(idiom: .pad, isMacIdiom: false, horizontalSizeClass: .regular, bounds: CGSize(width: 504, height: 1024)),
            .pad
        )
        XCTAssertEqual(
            WatercolorDeviceLayoutKind.current(idiom: .pad, isMacIdiom: false, horizontalSizeClass: .regular, bounds: CGSize(width: 640, height: 720)),
            .pad
        )
        XCTAssertEqual(
            WatercolorDeviceLayoutKind.current(idiom: .pad, isMacIdiom: false, horizontalSizeClass: .regular, bounds: CGSize(width: 1366, height: 700)),
            .duo
        )
        XCTAssertEqual(
            WatercolorDeviceLayoutKind.current(idiom: .phone, isMacIdiom: false, horizontalSizeClass: .compact, bounds: CGSize(width: 393, height: 852)),
            .phone
        )

        let store = ControlStore { _, _, reqId in
            ControlInvokeResult(requestId: reqId, ok: true, value: .bool(true), reason: nil)
        }
        try store.applyDescribeData(Self.makeFixtureJSON())
        try store.applyStateDictionary([
            "revision": 1,
            "values": [
                "drawTool": "water",
                "recoveryMessage": "Unfinished painting kept from your last session",
                "recoveryAction": "Open",
            ],
            "canUndo": true,
            "canRedo": true,
            "dirty": true,
            "busy": false,
            "document": ["name": "Multitasking-Study.svg"],
        ])

        let windowSizes: [CGSize] = [
            CGSize(width: 320, height: 568),
            CGSize(width: 375, height: 1024),
            CGSize(width: 504, height: 1024),
            CGSize(width: 678, height: 1024),
            CGSize(width: 640, height: 720),
            CGSize(width: 834, height: 1194),
            CGSize(width: 1194, height: 834),
            CGSize(width: 1366, height: 1024),
            CGSize(width: 393, height: 852),
            CGSize(width: 852, height: 393),
        ]
        for size in windowSizes {
            let regions = NativeHitRegions()
            let container = NativeChromeContainerView(store: store, regions: regions)
            let host = UIHostingController(rootView: container)
            host.view.frame = CGRect(origin: .zero, size: size)
            host.view.setNeedsLayout()
            host.view.layoutIfNeeded()
            XCTAssertEqual(host.view.bounds.size, size)
        }

        let standardSecondary = WatercolorStudioGlass.secondaryForeground(colorScheme: .light, canvasDark: false, contrast: .standard)
        let increasedSecondary = WatercolorStudioGlass.secondaryForeground(colorScheme: .light, canvasDark: false, contrast: .increased)
        XCTAssertNotEqual(String(describing: standardSecondary), String(describing: increasedSecondary))

        let offer = WatercolorRecoveryOffer(
            message: "Unfinished watercolor wash saved from earlier",
            actionLabel: "Open"
        )
        let defaultRecovery = UIHostingController(
            rootView: WatercolorRecoveryLine(store: store, offer: offer).environment(\.dynamicTypeSize, .large)
        )
        let ax5Recovery = UIHostingController(
            rootView: WatercolorRecoveryLine(store: store, offer: offer).environment(\.dynamicTypeSize, .accessibility5)
        )
        let defaultSize = defaultRecovery.sizeThatFits(in: CGSize(width: 320, height: 600))
        let ax5Size = ax5Recovery.sizeThatFits(in: CGSize(width: 320, height: 600))
        XCTAssertGreaterThan(ax5Size.height, defaultSize.height)

        let notice = WatercolorNotice(message: "Storage is full. Free up space and try saving again.", seq: 1)
        let defaultNotice = UIHostingController(
            rootView: WatercolorNoticeLine(store: store, notice: notice).environment(\.dynamicTypeSize, .large)
        )
        let ax5Notice = UIHostingController(
            rootView: WatercolorNoticeLine(store: store, notice: notice).environment(\.dynamicTypeSize, .accessibility5)
        )
        XCTAssertGreaterThan(
            ax5Notice.sizeThatFits(in: CGSize(width: 320, height: 600)).height,
            defaultNotice.sizeThatFits(in: CGSize(width: 320, height: 600)).height
        )

        let progress = WatercolorProgressState(label: "Importing picture…", fraction: 0.5, cancellable: true)
        let defaultProgress = UIHostingController(
            rootView: WatercolorProgressLine(store: store, progress: progress).environment(\.dynamicTypeSize, .large)
        )
        let ax5Progress = UIHostingController(
            rootView: WatercolorProgressLine(store: store, progress: progress).environment(\.dynamicTypeSize, .accessibility5)
        )
        XCTAssertGreaterThan(
            ax5Progress.sizeThatFits(in: CGSize(width: 320, height: 600)).height,
            defaultProgress.sizeThatFits(in: CGSize(width: 320, height: 600)).height
        )
    }

    func testAllBrushesPigmentsUndoRedoClearSaveExportShareAndReopenControlFlows() async throws {
        var invocations: [(String, ControlValue?)] = []
        let store = ControlStore { id, value, reqId in
            invocations.append((id, value))
            return ControlInvokeResult(requestId: reqId, ok: true, value: value ?? .bool(true), reason: nil)
        }
        try store.applyDescribeData(Self.makeFixtureJSON())

        let brushControl = try XCTUnwrap(store.control(id: "brush"))
        let unlockedBrushes = store.options(for: brushControl).filter { !$0.isUnavailable }
        XCTAssertFalse(unlockedBrushes.isEmpty)
        for brush in unlockedBrushes {
            let res = await store.invoke("brush", .string(brush.id))
            XCTAssertTrue(res.ok)
        }

        let pigmentControl = try XCTUnwrap(store.control(id: "pigment"))
        let unlockedPigments = store.options(for: pigmentControl).filter { !$0.isUnavailable }
        XCTAssertFalse(unlockedPigments.isEmpty)
        for pigment in unlockedPigments {
            let res = await store.invoke("pigment", .string(pigment.id))
            XCTAssertTrue(res.ok)
        }

        for (op, val) in [
            ("undo", nil),
            ("redo", nil),
            ("clear", nil),
            ("save", nil),
            ("saveAs", nil),
            ("export", ControlValue.string("jxl")),
            ("export", ControlValue.string("png")),
            ("export", ControlValue.string("ora")),
            ("share", ControlValue.string("png")),
            ("share", ControlValue.string("jxl")),
            ("share", ControlValue.string("svg")),
        ] as [(String, ControlValue?)] {
            let res = await store.invoke(op, val)
            XCTAssertTrue(res.ok, "Expected \(op) invoke to succeed")
        }
        XCTAssertEqual(
            invocations.count,
            unlockedBrushes.count + unlockedPigments.count + 11
        )

        let reopenSuite = "app.watercolor.reopenbind." + UUID().uuidString
        let reopenDefaults = try XCTUnwrap(UserDefaults(suiteName: reopenSuite))
        defer { reopenDefaults.removePersistentDomain(forName: reopenSuite) }
        let tempSVG = FileManager.default.temporaryDirectory
            .appendingPathComponent("Reopen-Test-" + UUID().uuidString + ".svg")
        try Data("<svg xmlns=\"http://www.w3.org/2000/svg\"><path d=\"M0 0L10 10\"/></svg>".utf8)
            .write(to: tempSVG, options: .atomic)
        defer { try? FileManager.default.removeItem(at: tempSVG) }

        let docs = WatercolorDocuments(windowSlot: 31, defaults: reopenDefaults)
        var acceptedNames: [String] = []
        docs.onOpenAccepted = { acceptedNames.append($0) }
        var capturedBegin: [String: Any]?
        docs.sendIntakeControl = { msg in
            if msg["type"] as? String == "begin" { capturedBegin = msg }
        }
        docs.sendIntakeChunkFrame = { [weak docs] id, gen, seq, _ in
            docs?.handleIntakeChunkAck(requestId: String(id), generation: gen, ok: true, sequence: seq)
        }
        docs.markPageReady()
        docs.markIntakeReady()

        docs.enqueueExternalURL(tempSVG)
        await docs.waitForPendingWorkForTesting()
        let begin1 = try XCTUnwrap(capturedBegin)
        let id1 = try XCTUnwrap(begin1["id"] as? Int)
        let auth1 = try XCTUnwrap(begin1["documentAuthority"] as? String)
        docs.detachCurrentFile()
        XCTAssertNil(docs.boundDocument)
        let bindRes = docs.acceptOpened([
            "intakeId": id1,
            "path": tempSVG.path,
            "documentAuthority": auth1,
            "nativeDocumentAuthority": auth1,
        ])
        XCTAssertEqual(bindRes["bound"] as? Bool, true)
        XCTAssertEqual(docs.boundDocument?.name, tempSVG.lastPathComponent)
        XCTAssertEqual(acceptedNames, [tempSVG.lastPathComponent])
        docs.clearIntake(intakeId: id1)
        XCTAssertEqual(docs.boundDocument?.name, tempSVG.lastPathComponent)

        capturedBegin = nil
        docs.enqueueExternalURL(tempSVG)
        await docs.waitForPendingWorkForTesting()
        let begin2 = try XCTUnwrap(capturedBegin)
        let id2 = try XCTUnwrap(begin2["id"] as? Int)
        docs.clearIntake(intakeId: id2)
        XCTAssertEqual(docs.acceptOpened(["intakeId": id2])["bound"] as? Bool, false)
        XCTAssertEqual(docs.boundDocument?.name, tempSVG.lastPathComponent)

        let probeServer = try LocalAssetServer(port: 0, startImmediately: false)
        defer { probeServer.stop() }
        let probeVC = try WatercolorViewController(
            windowSlot: 32,
            defaults: reopenDefaults,
            assetServer: probeServer,
            loadInitialPage: false
        )
        defer { probeVC.prepareForTermination() }
        probeVC.loadViewIfNeeded()
        probeVC.installUITestProbeViewForTesting(includeScenarioProbes: true, startPollTimer: false)
        let probeButtons = probeVC.uiTestButtonsForTesting
        XCTAssertEqual(probeButtons.count, 10)
        for viewport in [CGSize(width: 834, height: 1194), CGSize(width: 1194, height: 834), CGSize(width: 393, height: 852)] {
            probeVC.view.frame = CGRect(origin: .zero, size: viewport)
            probeVC.view.setNeedsLayout()
            probeVC.view.layoutIfNeeded()
            let reopenProbe = try XCTUnwrap(probeButtons.first(where: { $0.accessibilityIdentifier == "uitest-reopen-saved" }))
            XCTAssertEqual(reopenProbe.alpha, 1.0)
            var bgWhite: CGFloat = 0
            var bgAlpha: CGFloat = 0
            _ = reopenProbe.backgroundColor?.getWhite(&bgWhite, alpha: &bgAlpha)
            XCTAssertGreaterThan(bgAlpha, 0.0)
            XCTAssertLessThanOrEqual(bgAlpha, 0.02)
            XCTAssertFalse(reopenProbe.isHidden)
            XCTAssertTrue(reopenProbe.isUserInteractionEnabled)
            XCTAssertTrue(probeVC.view.bounds.contains(reopenProbe.frame))
            if viewport.width >= 600 {
                XCTAssertLessThanOrEqual(reopenProbe.frame.maxX, viewport.width - 48)
            }
            XCTAssertGreaterThan(reopenProbe.frame.minX, viewport.width * 0.75)
            XCTAssertGreaterThanOrEqual(reopenProbe.frame.minY, 140)
            XCTAssertLessThanOrEqual(reopenProbe.frame.maxY, viewport.height - 190)
            XCTAssertTrue(probeVC.view.subviews.last === probeButtons.last)
            XCTAssertTrue(probeVC.view.hitTest(reopenProbe.center, with: nil) === reopenProbe)
            let snapshot = probeVC.uiTestProbeHierarchySnapshotForTesting()
            let reopenDiag = try XCTUnwrap(snapshot["reopenProbe"] as? [String: Any])
            XCTAssertEqual(reopenDiag["installed"] as? Bool, true)
            XCTAssertEqual(snapshot["presentedController"] as? String, "")
        }
        let reopenProbe = try XCTUnwrap(probeButtons.first(where: { $0.accessibilityIdentifier == "uitest-reopen-saved" }))
        let customPt = CGPoint(x: 412, y: 518)
        reopenProbe.accessibilityActivationPoint = customPt
        XCTAssertEqual(reopenProbe.accessibilityActivationPoint, customPt)
        var invokePublishedImmediately = false
        probeVC.controlStore.transport = { [weak probeVC] _, _, reqId in
            if let raw = probeVC?.uiTestStatusValueForTesting,
               let data = raw.data(using: .utf8),
               let parsed = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
               (parsed["lastControlInvokeId"] as? String) == "save" {
                invokePublishedImmediately = true
            }
            return ControlInvokeResult(requestId: reqId, ok: true, value: .bool(true), reason: nil)
        }
        _ = await probeVC.controlStore.invoke("save")
        XCTAssertTrue(invokePublishedImmediately)
    }

    func testIPadDocumentMenuRendersOnceAttachesBelowTopBarAndInvokesSave() async throws {

        var recorded: [(String, ControlValue?)] = []
        let store = ControlStore { id, value, reqId in
            recorded.append((id, value))
            return ControlInvokeResult(requestId: reqId, ok: true, value: value ?? .bool(true), reason: nil)
        }

        let describePayload: [String: Any] = [
            "version": 1,
            "app": "watercolor",
            "groups": [
                ["id": "paint", "label": "Paint", "symbol": "paintbrush.pointed"],
                ["id": "history", "label": "History", "symbol": "arrow.uturn.backward"],
                ["id": "file", "label": "File", "symbol": "doc"],
            ],
            "controls": [
                ["id": "drawTool", "kind": "choice", "group": "paint", "label": "Canvas tool", "options": "drawTools", "default": "water"],
                ["id": "pigment", "kind": "choice", "group": "paint", "label": "Color", "options": "pigments"],
                ["id": "brush", "kind": "choice", "group": "paint", "label": "Brush", "options": "brushes"],
                ["id": "size", "kind": "range", "group": "paint", "label": "Size", "min": 1, "max": 100, "default": 50],
                ["id": "undo", "kind": "action", "group": "history", "label": "Undo", "symbol": "arrow.uturn.backward"],
                ["id": "redo", "kind": "action", "group": "history", "label": "Redo", "symbol": "arrow.uturn.forward"],
                ["id": "clear", "kind": "action", "group": "history", "label": "Clear", "symbol": "trash"],
                ["id": "new", "kind": "action", "group": "file", "label": "New", "symbol": "doc.badge.plus"],
                ["id": "open", "kind": "action", "group": "file", "label": "Open", "symbol": "folder"],
                ["id": "save", "kind": "action", "group": "file", "label": "Save", "symbol": "square.and.arrow.down"],
                ["id": "share", "kind": "action", "group": "file", "label": "Share", "symbol": "square.and.arrow.up"],
                ["id": "timelapse", "kind": "action", "group": "file", "label": "Time-lapse", "symbol": "film"],
            ],
            "options": [
                "drawTools": [
                    ["id": "water", "label": "Watercolor", "section": "Paint", "symbol": "drop.halffull"],
                    ["id": "brush", "label": "Pen", "section": "Vector", "symbol": "scribble.variable"],
                ],
                "pigments": [["id": "ultramarine", "label": "French Ultramarine", "swatch": ["srgb": "#1f4e8c"]]],
                "brushes": [["id": "water/round", "label": "Round"]],
            ],
        ]
        try store.applyDescribeDictionary(describePayload)
        try store.applyStateDictionary([
            "revision": 7,
            "values": [
                "drawTool": "brush",
                "pigment": "ultramarine",
                "brush": "water/round",
                "size": 50,
            ],
            "canUndo": true,
            "canRedo": false,
            "dirty": true,
            "busy": false,
            "document": ["name": ""],
        ])

        func collectDocumentButtons(in root: UIView) -> [WatercolorDocumentMenuUIButton] {
            var found: [WatercolorDocumentMenuUIButton] = []
            if let btn = root as? WatercolorDocumentMenuUIButton {
                found.append(btn)
            }
            for child in root.subviews {
                found.append(contentsOf: collectDocumentButtons(in: child))
            }
            return found
        }

        let activeKeyWindow = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap { $0.windows }
            .first(where: { $0.isKeyWindow })

        let layoutCases: [(WatercolorDeviceLayoutKind, CGSize)] = [
            (.pad, CGSize(width: 1032, height: 1376)),
            (.duo, CGSize(width: 1376, height: 700)),
            (.phone, CGSize(width: 393, height: 852)),
        ]

        for (layoutKind, viewport) in layoutCases {
            let regions = NativeHitRegions()
            let hosting = UIHostingController(
                rootView: NativeChromeContainerView(store: store, forcedLayout: layoutKind, regions: regions)
            )
            let container = PassThroughHostingView(frame: CGRect(origin: .zero, size: viewport))
            container.hostedView = hosting.view
            container.regions = regions
            hosting.view.frame = container.bounds
            hosting.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            container.addSubview(hosting.view)

            let hostVC = UIViewController()
            hostVC.view.frame = CGRect(origin: .zero, size: viewport)
            container.frame = hostVC.view.bounds
            container.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            hostVC.addChild(hosting)
            hostVC.view.addSubview(container)
            hosting.didMove(toParent: hostVC)

            var tempWindow: UIWindow?
            if let scene = activeKeyWindow?.windowScene {
                let win = UIWindow(windowScene: scene)
                win.frame = CGRect(origin: .zero, size: viewport)
                win.rootViewController = hostVC
                win.makeKeyAndVisible()
                tempWindow = win
            }
            defer {
                if let win = tempWindow {
                    win.isHidden = true
                    win.rootViewController = nil
                    activeKeyWindow?.makeKey()
                }
            }

            hostVC.view.setNeedsLayout()
            hostVC.view.layoutIfNeeded()
            try await Task.sleep(for: .milliseconds(50))
            hostVC.view.layoutIfNeeded()

            let docButtons = collectDocumentButtons(in: container)
            XCTAssertEqual(docButtons.count, 1, "Expected exactly one wc-document control in \(layoutKind.rawValue) layout")
            let docButton = try XCTUnwrap(docButtons.first)
            XCTAssertEqual(docButton.accessibilityIdentifier, "wc-document")
            XCTAssertEqual(docButton.accessibilityLabel, "Painting")
            XCTAssertEqual(docButton.accessibilityHint, "Opens Save, Open, Share, Time-lapse, and Print")
            XCTAssertTrue(docButton.showsMenuAsPrimaryAction)
            XCTAssertEqual(docButton.preferredMenuElementOrder, .fixed)
            XCTAssertGreaterThan(docButton.bounds.width, 0)
            XCTAssertGreaterThan(docButton.bounds.height, 0)

            var white: CGFloat = 0
            var alpha: CGFloat = 0
            _ = docButton.backgroundColor?.getWhite(&white, alpha: &alpha)
            XCTAssertGreaterThan(alpha, 0.0)
            XCTAssertLessThanOrEqual(alpha, 0.02)

            let docFrameInContainer = docButton.convert(docButton.bounds, to: container)

            let menuConfig = UIContextMenuConfiguration(identifier: nil, previewProvider: nil, actionProvider: nil)
            let attach = docButton.menuAttachmentPoint(for: menuConfig)
            XCTAssertGreaterThan(attach.y, docButton.bounds.maxY, "Document menu must attach below the top-bar pill")
            let attachInContainer = docButton.convert(attach, to: container)
            XCTAssertGreaterThan(attachInContainer.y, docFrameInContainer.maxY)

            if layoutKind == .pad {
                let rootMenu = try XCTUnwrap(docButton.menu)
                XCTAssertEqual(rootMenu.children.count, 3)

                let primarySection = try XCTUnwrap(rootMenu.children[0] as? UIMenu)
                XCTAssertTrue(primarySection.options.contains(.displayInline))
                XCTAssertEqual(primarySection.children.count, 3)
                let saveMenu = try XCTUnwrap(primarySection.children[0] as? UIMenu)
                XCTAssertEqual(saveMenu.title, "Save")
                let saveActions = saveMenu.children.compactMap { $0 as? UIAction }
                XCTAssertEqual(saveActions.map(\.title), ["JPEG XL", "PNG", "JPEG", "Layers (.ora)"])
                XCTAssertEqual(
                    saveActions.map(\.accessibilityIdentifier),
                    ["wc-doc-option-save", "wc-doc-export-png", "wc-doc-export-jpeg", "wc-doc-export-ora"]
                )
                let saveAction = try XCTUnwrap(saveActions.first)
                XCTAssertFalse(saveAction.attributes.contains(.disabled))
                let primaryTailActions = primarySection.children.dropFirst().compactMap { $0 as? UIAction }
                XCTAssertEqual(primaryTailActions.map(\.title), ["Share", "Time-lapse"])
                XCTAssertEqual(
                    primaryTailActions.map(\.accessibilityIdentifier),
                    ["wc-doc-option-share", "wc-doc-option-timelapse"]
                )

                let docSection = try XCTUnwrap(rootMenu.children[1] as? UIMenu)
                XCTAssertTrue(docSection.options.contains(.displayInline))
                let docActions = docSection.children.compactMap { $0 as? UIAction }
                XCTAssertEqual(docActions.map(\.title), ["New", "Open"])
                XCTAssertEqual(docActions.map(\.accessibilityIdentifier), ["wc-doc-option-new", "wc-doc-option-open"])

                let advancedSection = try XCTUnwrap(rootMenu.children[2] as? UIMenu)
                XCTAssertTrue(advancedSection.options.contains(.displayInline))
                let advancedMenu = try XCTUnwrap(advancedSection.children.first as? UIMenu)
                XCTAssertEqual(advancedMenu.title, "Advanced")
                XCTAssertEqual(advancedMenu.children.count, 4)
                let jxlMenu = try XCTUnwrap(advancedMenu.children[1] as? UIMenu)
                let jxlActions = jxlMenu.children.compactMap { $0 as? UIAction }
                XCTAssertEqual(jxlActions.map(\.state), [.on, .off, .off])

                recorded.removeAll()
                XCTAssertTrue(docButton.invokeMenuAction("wc-doc-option-save"))
                for _ in 0..<20 where recorded.isEmpty {
                    await Task.yield()
                }
                XCTAssertEqual(store.lastInvokeControlId, "save")
                XCTAssertEqual(recorded.map(\.0), ["save"])

                try store.applyStateDictionary([
                    "revision": 8,
                    "values": ["drawTool": "brush", "jxlQuality": "veryhigh"],
                    "canUndo": true,
                    "canRedo": false,
                    "dirty": false,
                    "busy": true,
                    "document": ["name": "Coastal.ora"],
                ])
                try await Task.sleep(for: .milliseconds(50))
                hostVC.view.layoutIfNeeded()
                XCTAssertEqual(docButton.accessibilityLabel, "Coastal")
                XCTAssertFalse(docButton.invokeMenuAction("wc-doc-option-saveAs"))
                XCTAssertFalse(docButton.invokeMenuAction("wc-doc-export-png"))
                XCTAssertFalse(docButton.invokeMenuAction("wc-doc-jxl-high"))
                let updatedAdvancedSection = try XCTUnwrap(docButton.menu?.children[2] as? UIMenu)
                let updatedAdvancedMenu = try XCTUnwrap(updatedAdvancedSection.children.first as? UIMenu)
                let updatedJxlMenu = try XCTUnwrap(updatedAdvancedMenu.children[1] as? UIMenu)
                let updatedJxlActions = updatedJxlMenu.children.compactMap { $0 as? UIAction }
                XCTAssertEqual(updatedJxlActions.map(\.state), [.off, .on, .off])

                try store.applyStateDictionary([
                    "revision": 9,
                    "values": ["drawTool": "brush"],
                    "canUndo": true,
                    "canRedo": false,
                    "dirty": true,
                    "busy": false,
                    "document": ["name": ""],
                ])
                try await Task.sleep(for: .milliseconds(50))
                hostVC.view.layoutIfNeeded()
            }
        }
    }

    func testOwedRuleSharedCommandRegistryNativeSwiftControlsAndStudioFusionAcrossPhonePadDuoAndVision() async throws {
        let suiteName = "app.watercolor.owed.rule5.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let defaultSwitches = WatercolorFeatureSwitches(defaults: defaults, arguments: [], studioAvailable: true)
        XCTAssertTrue(defaultSwitches.nativeInterface)
        XCTAssertEqual(WatercolorDeviceLayoutKind.current(idiom: .phone), .phone)
        XCTAssertEqual(WatercolorDeviceLayoutKind.current(idiom: .pad, bounds: CGSize(width: 1032, height: 1376)), .pad)
        XCTAssertEqual(WatercolorDeviceLayoutKind.current(idiom: .pad, bounds: CGSize(width: 1376, height: 700)), .duo)
        XCTAssertEqual(WatercolorDeviceLayoutKind.current(idiom: .vision), .vision)

        let server = try LocalAssetServer(port: 0)
        defer { server.stop() }
        let docs = WatercolorDocuments(defaults: defaults)
        let bridge = RapierBridge(
            windowSlot: 5,
            carriedParts: server.manifest.carriedParts,
            assetServer: server,
            documents: docs
        )
        let controlStore = ControlStore { [weak bridge] id, value, reqId in
            await bridge?.invokeControl(id: id, value: value, requestId: reqId)
                ?? ControlInvokeResult(requestId: reqId, ok: false, value: nil, reason: "unavailable")
        }
        bridge.controlStore = controlStore
        bridge.nativeChromeEnabled = true
        XCTAssertTrue(bridge.makeBootstrapUserScript().source.contains("__RAPIER_NATIVE_CHROME"))
        bridge.admitForTesting(true)

        var invokedCommands: [(String, Any?)] = []
        bridge.outgoingChannelObserverForTesting = { [weak bridge] channel, object in
            guard channel == "host",
                  (object["type"] as? String) == "event",
                  (object["event"] as? String) == "controls.invoke",
                  let detail = object["detail"] as? [String: Any],
                  let reqId = detail["requestId"] as? String,
                  let controlId = detail["id"] as? String else {
                return
            }
            invokedCommands.append((controlId, detail["value"]))
            let replyEnvelope: [String: Any] = [
                "id": "reply-\(reqId)",
                "operation": "controls.result",
                "arguments": [
                    "requestId": reqId,
                    "pageEpoch": detail["pageEpoch"] ?? 0,
                    "ok": true,
                    "value": detail["value"] ?? true,
                ],
            ]
            if let data = try? JSONSerialization.data(withJSONObject: replyEnvelope),
               let raw = String(data: data, encoding: .utf8) {
                bridge?.receiveHostMessageForTesting(raw)
            }
        }

        func makeStudioDescribe(includeFourthShade: Bool) -> [String: Any] {
            var pigments: [[String: Any]] = [
                ["id": "fixture-shade-1", "label": "Fixture Shade 1", "swatch": ["srgb": "#1f4e8c"], "free": true, "locked": false],
                ["id": "fixture-shade-2", "label": "Fixture Shade 2", "swatch": ["srgb": "#8c3b1f"], "free": true, "locked": false],
                ["id": "fixture-shade-3", "label": "Fixture Shade 3", "swatch": ["srgb": "#e8c12a"], "free": true, "locked": false],
            ]
            if includeFourthShade {
                pigments.append([
                    "id": "fixture-shade-4",
                    "label": "Fixture Shade 4",
                    "swatch": ["srgb": "#1ca39e"],
                    "free": true,
                    "locked": false,
                ])
            }
            return [
                "version": 1,
                "app": "watercolor",
                "hash": includeFourthShade ? "wc1-owed-fusion-2" : "wc1-owed-fusion-1",
                "groups": [
                    ["id": "paint", "label": "Paint", "symbol": "paintbrush.pointed"],
                    ["id": "history", "label": "History", "symbol": "arrow.uturn.backward"],
                    ["id": "file", "label": "File", "symbol": "doc"],
                ],
                "controls": [
                    ["id": "pigment", "kind": "choice", "group": "paint", "label": "Color", "options": "pigments", "default": "fixture-shade-1"],
                    ["id": "brush", "kind": "choice", "group": "paint", "label": "Brush", "options": "brushes", "default": "water/round"],
                    ["id": "paper", "kind": "choice", "group": "paint", "label": "Paper", "options": "papers", "default": "cold-press"],
                    ["id": "tool", "kind": "choice", "group": "paint", "label": "Tool", "options": "tools", "default": "brush"],
                    ["id": "size", "kind": "range", "group": "paint", "label": "Size", "min": 1, "max": 100, "step": 1, "default": 42],
                    ["id": "water", "kind": "range", "group": "paint", "label": "Water", "min": 0, "max": 1, "step": 0.01, "default": 0.5],
                    ["id": "well", "kind": "choice", "group": "paint", "label": "Mixing well", "options": "wells"],
                    ["id": "undo", "kind": "action", "group": "history", "label": "Undo", "symbol": "arrow.uturn.backward"],
                    ["id": "redo", "kind": "action", "group": "history", "label": "Redo", "symbol": "arrow.uturn.forward"],
                    ["id": "save", "kind": "action", "group": "file", "label": "Save", "symbol": "square.and.arrow.down"],
                    ["id": "share", "kind": "action", "group": "file", "label": "Share", "symbol": "square.and.arrow.up"],
                ],
                "options": [
                    "pigments": pigments,
                    "brushes": [["id": "water/round", "label": "Round", "preview": Self.samplePreviewPNG, "free": true, "locked": false]],
                    "papers": [["id": "cold-press", "label": "Cold Press", "swatch": ["srgb": "#f6f3ec"], "free": true, "locked": false]],
                    "tools": [["id": "brush", "label": "Paint", "free": true, "locked": false], ["id": "lift", "label": "Lift", "free": true, "locked": false]],
                    "wells": [],
                ],
            ]
        }

        let initialEnvelope = try JSONSerialization.data(withJSONObject: [
            "id": "describe-1",
            "operation": "controls.describe",
            "arguments": makeStudioDescribe(includeFourthShade: false),
        ])
        bridge.receiveHostMessageForTesting(String(decoding: initialEnvelope, as: UTF8.self))

        let stateEnvelope = try JSONSerialization.data(withJSONObject: [
            "id": "state-1",
            "operation": "controls.state",
            "arguments": [
                "revision": 1,
                "values": [
                    "pigment": "fixture-shade-1",
                    "brush": "water/round",
                    "paper": "cold-press",
                    "tool": "brush",
                    "size": 42,
                    "water": 0.65,
                    "wells": "#1f4e8c,#8c3b1f,,,,",
                ],
                "canUndo": true,
                "canRedo": false,
                "dirty": true,
                "busy": false,
                "document": ["name": "Estuary.svg"],
            ],
        ])
        bridge.receiveHostMessageForTesting(String(decoding: stateEnvelope, as: UTF8.self))

        let desc1 = try XCTUnwrap(controlStore.description)
        let expectedGroups = desc1.groups.map(\.id)
        let expectedControls = Set(desc1.controls.map(\.id))
        XCTAssertEqual(PhoneLayout.placedGroupIds(in: desc1), expectedGroups)
        XCTAssertEqual(PadLayout.placedGroupIds(in: desc1), expectedGroups)
        XCTAssertEqual(DuoLayout.placedGroupIds(in: desc1), expectedGroups)
        XCTAssertEqual(VisionLayout.placedGroupIds(in: desc1), expectedGroups)
        XCTAssertEqual(Set(VisionLayout.placedControlIds(in: desc1)), expectedControls)

        let updatedEnvelope = try JSONSerialization.data(withJSONObject: [
            "id": "describe-2",
            "operation": "controls.describe",
            "arguments": makeStudioDescribe(includeFourthShade: true),
        ])
        bridge.receiveHostMessageForTesting(String(decoding: updatedEnvelope, as: UTF8.self))
        let pigmentControl = try XCTUnwrap(controlStore.control(id: "pigment"))
        let openPigments = controlStore.options(for: pigmentControl).filter { !$0.isUnavailable }
        XCTAssertEqual(openPigments.map(\.id), ["fixture-shade-1", "fixture-shade-2", "fixture-shade-3", "fixture-shade-4"])

        let viewports: [(WatercolorDeviceLayoutKind, CGSize)] = [
            (.phone, CGSize(width: 393, height: 852)),
            (.pad, CGSize(width: 1032, height: 1376)),
            (.duo, CGSize(width: 1376, height: 700)),
            (.vision, CGSize(width: 1280, height: 960)),
        ]
        for (kind, size) in viewports {
            let regions = NativeHitRegions()
            let host = UIHostingController(
                rootView: NativeChromeContainerView(store: controlStore, forcedLayout: kind, regions: regions)
            )
            let passThrough = PassThroughHostingView(frame: CGRect(origin: .zero, size: size))
            passThrough.hostedView = host.view
            passThrough.regions = regions
            host.view.frame = passThrough.bounds
            passThrough.addSubview(host.view)
            passThrough.setNeedsLayout()
            passThrough.layoutIfNeeded()
            XCTAssertEqual(passThrough.bounds.size, size)
        }

        let emptyRegions = NativeHitRegions()
        let clearHost = UIHostingController(rootView: Color.clear)
        clearHost.view.backgroundColor = .clear
        clearHost.view.frame = CGRect(x: 0, y: 0, width: 800, height: 600)
        let paperOverlay = PassThroughHostingView(frame: CGRect(x: 0, y: 0, width: 800, height: 600))
        paperOverlay.regions = emptyRegions
        paperOverlay.hostedView = clearHost.view
        paperOverlay.addSubview(clearHost.view)
        XCTAssertNil(paperOverlay.hitTest(CGPoint(x: 400, y: 300), with: nil))

        let squeezePoint = CGPoint(x: 420, y: 360)
        await controlStore.handlePencilAction(.showContextualPalette, anchor: squeezePoint)
        XCTAssertEqual(controlStore.ringAnchor, squeezePoint)

        let orderedRingPigments = WatercolorPaintRing.orderedColors(open: openPigments, recent: ["fixture-shade-4"])
        XCTAssertEqual(orderedRingPigments.first?.id, "fixture-shade-4")

        let wellsHost = UIHostingController(rootView: WatercolorWells(store: controlStore))
        wellsHost.view.frame = CGRect(x: 0, y: 0, width: 240, height: 320)
        wellsHost.view.setNeedsLayout()
        wellsHost.view.layoutIfNeeded()
        XCTAssertGreaterThan(wellsHost.view.bounds.width, 0)

        let ringHost = UIHostingController(
            rootView: WatercolorPaintRing(store: controlStore, recent: ["fixture-shade-4"], onBrushes: {})
        )
        ringHost.view.frame = CGRect(x: 0, y: 0, width: 240, height: 240)
        ringHost.view.setNeedsLayout()
        ringHost.view.layoutIfNeeded()
        XCTAssertGreaterThan(ringHost.view.bounds.width, 0)

        let choosePigment = await controlStore.invoke("pigment", .string("fixture-shade-4"))
        XCTAssertTrue(choosePigment.ok)
        XCTAssertEqual(choosePigment.value, .string("fixture-shade-4"))

        let mixWell = await controlStore.invoke("well", .string("add:2:fixture-shade-4"))
        XCTAssertTrue(mixWell.ok)
        XCTAssertEqual(mixWell.value, .string("add:2:fixture-shade-4"))

        XCTAssertEqual(invokedCommands.map(\.0), ["pigment", "well"])
    }

    func testIPadSlideOverChromeThresholdMorePopoverDynamicTypeAndPaintRingState() async throws {

        XCTAssertFalse(WatercolorStudio.usesWideChrome(wide: false, containerWidth: 430))
        XCTAssertFalse(WatercolorStudio.usesWideChrome(wide: true, containerWidth: 320))
        XCTAssertFalse(WatercolorStudio.usesWideChrome(wide: true, containerWidth: 375))
        XCTAssertTrue(WatercolorStudio.usesWideChrome(wide: true, containerWidth: 420))
        XCTAssertTrue(WatercolorStudio.usesWideChrome(wide: true, containerWidth: 507))
        XCTAssertTrue(WatercolorStudio.usesWideChrome(wide: true, containerWidth: 1032))

        let standardTraits = UITraitCollection(preferredContentSizeCategory: .large)
        let axTraits = UITraitCollection(preferredContentSizeCategory: .accessibilityExtraExtraExtraLarge)
        let standardSize = WatercolorMoreContents.preferredPopoverSize(
            rowCount: 7,
            availableWidth: 600,
            availableHeight: 800,
            traitCollection: standardTraits
        )
        let axSize = WatercolorMoreContents.preferredPopoverSize(
            rowCount: 7,
            availableWidth: 600,
            availableHeight: 800,
            traitCollection: axTraits
        )
        XCTAssertEqual(standardSize.width, 320)
        XCTAssertEqual(standardSize.height, 7 * 44 + 24)
        XCTAssertEqual(axSize.width, 380)
        XCTAssertGreaterThan(axSize.height, standardSize.height)

        let narrowClamped = WatercolorMoreContents.preferredPopoverSize(
            rowCount: 7,
            availableWidth: 296,
            availableHeight: 260,
            traitCollection: axTraits
        )
        XCTAssertEqual(narrowClamped.width, 296)
        XCTAssertEqual(narrowClamped.height, 260)

        let store = ControlStore { _, _, reqId in
            ControlInvokeResult(requestId: reqId, ok: true, value: .bool(true), reason: nil)
        }
        try store.applyDescribeDictionary([
            "version": 1,
            "app": "watercolor",
            "groups": [
                ["id": "paint", "label": "Paint", "symbol": "paintbrush.pointed"],
                ["id": "history", "label": "History", "symbol": "arrow.uturn.backward"],
                ["id": "file", "label": "File", "symbol": "doc"],
            ],
            "controls": [
                ["id": "pigment", "kind": "choice", "group": "paint", "label": "Color", "options": "pigments", "default": "fixture-shade-1"],
                ["id": "brush", "kind": "choice", "group": "paint", "label": "Brush", "options": "brushes", "default": "fixture-tip-1"],
                ["id": "water", "kind": "range", "group": "paint", "label": "Water", "min": 0, "max": 1, "default": 0.6],
                ["id": "well", "kind": "choice", "group": "paint", "label": "Mixing well", "options": "wells"],
                ["id": "undo", "kind": "action", "group": "history", "label": "Undo", "symbol": "arrow.uturn.backward"],
                ["id": "redo", "kind": "action", "group": "history", "label": "Redo", "symbol": "arrow.uturn.forward"],
                ["id": "save", "kind": "action", "group": "file", "label": "Save", "symbol": "square.and.arrow.down"],
            ],
            "options": [
                "pigments": [
                    ["id": "fixture-shade-1", "label": "Fixture Shade 1", "swatch": ["srgb": "#1f4e8c"], "free": true, "locked": false],
                    ["id": "fixture-shade-2", "label": "Fixture Shade 2", "swatch": ["srgb": "#8c3b1f"], "free": true, "locked": false],
                ],
                "brushes": [
                    ["id": "fixture-tip-1", "label": "Fixture Tip 1", "free": true, "locked": false],
                ],
                "wells": [],
            ],
        ])
        try store.applyStateDictionary([
            "revision": 1,
            "values": [
                "pigment": "fixture-shade-1",
                "brush": "fixture-tip-1",
                "water": 0.6,
            ],
            "canUndo": false,
            "canRedo": false,
            "dirty": false,
            "busy": false,
            "document": ["name": "untitled.md"],
        ])
        store.ringAnchor = CGPoint(x: 160, y: 260)

        let slideOverHost = UIHostingController(
            rootView: NativeChromeContainerView(store: store, forcedLayout: .pad, regions: NativeHitRegions())
        )
        slideOverHost.view.frame = CGRect(x: 0, y: 0, width: 320, height: 680)
        slideOverHost.view.setNeedsLayout()
        slideOverHost.view.layoutIfNeeded()
        XCTAssertEqual(slideOverHost.view.bounds.size, CGSize(width: 320, height: 680))
    }

    func testAccessibilityDynamicTypeAndNarrowPhoneSheetsMountCleanly() throws {

        let store = ControlStore { _, _, reqId in
            ControlInvokeResult(requestId: reqId, ok: true, value: .bool(true), reason: nil)
        }
        try store.applyDescribeDictionary([
            "version": 1,
            "app": "watercolor",
            "groups": [
                ["id": "paint", "label": "Paint", "symbol": "paintbrush.pointed"],
                ["id": "history", "label": "History", "symbol": "arrow.uturn.backward"],
                ["id": "file", "label": "File", "symbol": "doc"],
            ],
            "controls": [
                ["id": "pigment", "kind": "choice", "group": "paint", "label": "Color", "options": "pigments", "default": "fixture-shade-1"],
                ["id": "brush", "kind": "choice", "group": "paint", "label": "Brush", "options": "brushes", "default": "fixture-tip-1"],
                ["id": "strength", "kind": "choice", "group": "paint", "label": "Strength", "options": "strengths", "default": "milk"],
                ["id": "size", "kind": "range", "group": "paint", "label": "Size", "min": 1, "max": 100, "default": 50],
                ["id": "water", "kind": "range", "group": "paint", "label": "Water", "min": 0, "max": 1, "default": 0.6],
                ["id": "angle", "kind": "range", "group": "paint", "label": "Brush angle", "min": 0, "max": 179, "unit": "deg", "default": 45],
                ["id": "follow", "kind": "toggle", "group": "paint", "label": "Follow the stroke", "default": true],
            ],
            "options": [
                "pigments": [
                    ["id": "fixture-shade-1", "label": "Fixture Shade 1", "swatch": ["srgb": "#1f4e8c"], "free": true, "locked": false],
                ],
                "brushes": [
                    ["id": "fixture-tip-1", "label": "Fixture Tip 1", "free": true, "locked": false],
                ],
                "strengths": [
                    ["id": "tea", "label": "Tea"],
                    ["id": "milk", "label": "Milk"],
                    ["id": "cream", "label": "Cream"],
                    ["id": "butter", "label": "Butter"],
                ],
            ],
        ])
        try store.applyStateDictionary([
            "revision": 1,
            "values": [
                "pigment": "fixture-shade-1",
                "brush": "fixture-tip-1",
                "strength": "milk",
                "size": 50,
                "water": 0.6,
                "angle": 45,
                "follow": true,
                "customBrush": true,
                "findMixHex": "#2E6F4E",
                "findMixOptions": "[{\"index\":0,\"label\":\"Fixture Mix\",\"detail\":\"60 / 40\",\"hex\":\"#2E6F4E\"}]",
                "palettesJson": "[{\"id\":\"p1\",\"name\":\"Coastal\",\"entries\":[{\"id\":\"e1\",\"name\":\"Harbor\",\"hex\":\"#1F4E8C\"}]}]",
                "activePaletteId": "p1",
            ],
            "canUndo": true,
            "canRedo": false,
            "dirty": false,
            "busy": false,
            "document": ["name": "untitled.md"],
        ])

        let axViews: [AnyView] = [
            AnyView(WatercolorSizeWaterPill(store: store, color: .blue, compact: true, onTap: {}).environment(\.dynamicTypeSize, .accessibility5)),
            AnyView(WatercolorAngleDialSheet(store: store).environment(\.dynamicTypeSize, .accessibility5)),
            AnyView(WatercolorTimelapseSheet(store: store).environment(\.dynamicTypeSize, .accessibility5)),
            AnyView(WatercolorFindMixSheet(store: store, onSampleCanvas: {}).environment(\.dynamicTypeSize, .accessibility5)),
            AnyView(WatercolorPalettesSheet(store: store).environment(\.dynamicTypeSize, .accessibility5)),
            AnyView(WatercolorExactValues(store: store).environment(\.dynamicTypeSize, .accessibility5)),
        ]

        for view in axViews {
            let host = UIHostingController(rootView: view)
            host.view.frame = CGRect(x: 0, y: 0, width: 320, height: 568)
            host.view.setNeedsLayout()
            host.view.layoutIfNeeded()
            XCTAssertGreaterThan(host.view.bounds.width, 0)
            XCTAssertGreaterThan(host.view.bounds.height, 0)
        }

        XCTAssertEqual(
            WatercolorSheetPresentationModifier.detents(
                compactDetents: [.height(290), .medium, .large],
                idiom: .pad,
                horizontalSizeClass: .regular,
                isAccessibilitySize: false
            ),
            [.large]
        )
        XCTAssertEqual(
            WatercolorSheetPresentationModifier.detents(
                compactDetents: [.medium, .large],
                idiom: .pad,
                horizontalSizeClass: .compact,
                isAccessibilitySize: false
            ),
            [.medium, .large]
        )
        XCTAssertEqual(
            WatercolorSheetPresentationModifier.detents(
                compactDetents: [.medium, .large],
                idiom: .phone,
                horizontalSizeClass: .compact,
                isAccessibilitySize: false
            ),
            [.medium, .large]
        )
        XCTAssertEqual(
            WatercolorSheetPresentationModifier.detents(
                compactDetents: [.medium, .large],
                idiom: .phone,
                horizontalSizeClass: .compact,
                isAccessibilitySize: true
            ),
            [.large]
        )

        let formHosts: [UIViewController] = [
            UIHostingController(rootView: WatercolorBrushTextSheet(store: store)),
            UIHostingController(rootView: WatercolorLabelEditSheet(store: store, initialText: "", isNewText: true)),
            UIHostingController(rootView: WatercolorLabelEditSheet(store: store, initialText: "Harbor Note", isNewText: false)),
        ]
        for host in formHosts {
            host.view.frame = CGRect(x: 0, y: 0, width: 540, height: 620)
            host.view.setNeedsLayout()
            host.view.layoutIfNeeded()
            XCTAssertGreaterThan(host.view.bounds.height, 0)
        }
    }

    func testDrawModeSelectionBarStyleSwatchesLayersAndToolSheetsAtAccessibilitySizes() throws {

        XCTAssertTrue(WatercolorSelectionStyleSheet.isSwatchSelected(swatchHex: "#2F855A", activeInk: "#2f855a"))
        XCTAssertFalse(WatercolorSelectionStyleSheet.isSwatchSelected(swatchHex: "#2F855A", activeInk: "#1c1c1e"))
        XCTAssertFalse(WatercolorSelectionStyleSheet.isSwatchSelected(swatchHex: "#2F855A", activeInk: ""))

        let store = ControlStore { _, _, reqId in
            ControlInvokeResult(requestId: reqId, ok: true, value: .bool(true), reason: nil)
        }
        try store.applyDescribeDictionary([
            "version": 1,
            "app": "watercolor",
            "groups": [
                ["id": "paint", "label": "Paint", "symbol": "paintbrush.pointed"],
            ],
            "controls": [
                ["id": "drawTool", "kind": "choice", "group": "paint", "label": "Canvas tool", "options": "drawTools", "default": "select"],
            ],
            "options": [
                "drawTools": [
                    ["id": "water", "label": "Watercolor", "section": "Paint", "symbol": "drop.halffull"],
                    ["id": "select", "label": "Select", "section": "Tools", "symbol": "cursorarrow"],
                ],
            ],
        ])

        for (idx, activeTool) in ["brush", "paint", "shape", "text", "erase", "effects", "select"].enumerated() {
            try store.applyStateDictionary([
                "revision": idx + 10,
                "values": [
                    "drawTool": activeTool,
                    "drawInk": "#2f855a",
                    "selectionJson": "{\"count\":2,\"ids\":[\"s1\",\"s2\"],\"kind\":\"rect\",\"opacity\":0.85,\"nib\":9,\"ink\":\"#2f855a\",\"label\":\"Note\",\"locked\":false,\"canToggleClean\":true,\"asDrawn\":false,\"isPaint\":false,\"isText\":false,\"canGroup\":true,\"grouped\":false}",
                    "layersJson": "[{\"id\":\"l1\",\"ids\":[\"l1\"],\"name\":\"Stroke 1\",\"kind\":\"ink\",\"hidden\":false,\"opacity\":0.9,\"locked\":false,\"live\":false,\"selected\":true},{\"id\":\"l2\",\"ids\":[\"l2\"],\"name\":\"Shape 2\",\"kind\":\"rect\",\"hidden\":true,\"opacity\":0.5,\"locked\":false,\"live\":false,\"selected\":false}]",
                ],
                "canUndo": true,
                "canRedo": false,
                "dirty": true,
                "busy": false,
                "document": ["name": "Study.svg"],
            ])

            let sheetHost = UIHostingController(
                rootView: WatercolorDrawToolSheet(store: store).environment(\.dynamicTypeSize, .accessibility5)
            )
            sheetHost.view.frame = CGRect(x: 0, y: 0, width: 320, height: 568)
            sheetHost.view.setNeedsLayout()
            sheetHost.view.layoutIfNeeded()
            XCTAssertGreaterThan(sheetHost.view.bounds.width, 0)
        }

        XCTAssertEqual(store.layers.count, 2)
        let selection = try XCTUnwrap(store.selectionInfo)
        let extraViews: [AnyView] = [
            AnyView(WatercolorSelectionBar(store: store, selection: selection, onOpenStyle: {}, onEditLabel: {}).environment(\.dynamicTypeSize, .accessibility5)),
            AnyView(WatercolorSelectionStyleSheet(store: store).environment(\.dynamicTypeSize, .accessibility5)),
            AnyView(WatercolorLabelEditSheet(store: store, initialText: "Harbor", isNewText: false).environment(\.dynamicTypeSize, .accessibility5)),
            AnyView(WatercolorLayersSheet(store: store, isPopover: true).environment(\.dynamicTypeSize, .accessibility5)),
            AnyView(WatercolorDrawColorTray(store: store).environment(\.dynamicTypeSize, .accessibility5)),
        ]
        for view in extraViews {
            let host = UIHostingController(rootView: view)
            host.view.frame = CGRect(x: 0, y: 0, width: 320, height: 568)
            host.view.setNeedsLayout()
            host.view.layoutIfNeeded()
            XCTAssertGreaterThan(host.view.bounds.width, 0)
            XCTAssertGreaterThan(host.view.bounds.height, 0)
        }
    }

    func testWatercolorLicensesSheetCombinesBundledNotices() throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("wc-licenses-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let manifest = #"{"notices":[{"file":"LICENSE"},{"file":"LICENSE-MIT"}]}"#
        try manifest.write(to: dir.appendingPathComponent("manifest.json"), atomically: true, encoding: .utf8)
        try "GNU AFFERO GENERAL PUBLIC LICENSE".write(to: dir.appendingPathComponent("LICENSE"), atomically: true, encoding: .utf8)
        try "MIT License".write(to: dir.appendingPathComponent("LICENSE-MIT"), atomically: true, encoding: .utf8)

        let combined = WatercolorLicensesSheet.combinedLicensesText(bundleDirectory: dir)
        XCTAssertTrue(combined.contains("GNU AFFERO GENERAL PUBLIC LICENSE"))
        XCTAssertTrue(combined.contains("MIT License"))
    }

    func testEncodePayloadAndInspectorsAvoidSpuriousInvokesOnMount() async throws {
        let encoded = try XCTUnwrap(ControlStore.encodePayload(SampleEncodedPayload(mime: "image/png", value: .bool(true))))
        XCTAssertTrue(encoded.contains("image/png"))
        XCTAssertFalse(encoded.contains(#"image\/png"#))

        var recorded: [(String, ControlValue?)] = []
        let store = ControlStore { id, value, reqId in
            recorded.append((id, value))
            return ControlInvokeResult(requestId: reqId, ok: true, value: value, reason: nil)
        }
        try store.applyDescribeDictionary([
            "version": 1,
            "app": "watercolor",
            "groups": [
                ["id": "paint", "label": "Paint", "symbol": "paintbrush.pointed"],
            ],
            "controls": [
                ["id": "follow", "kind": "toggle", "group": "paint", "label": "Follow stroke", "default": false],
                ["id": "angle", "kind": "range", "group": "paint", "label": "Angle", "min": 0, "max": 180, "default": 45],
            ],
            "options": [:],
        ])
        let selectionJson = ##"{"count":1,"ids":["s1"],"locked":false,"kind":"rect","label":"","isText":false,"isPaint":false,"opacity":0.65,"ink":"#2F855A","nib":12,"grouped":false,"canGroup":false,"canToggleClean":false,"asDrawn":false}"##
        try store.applyStateDictionary([
            "revision": 1,
            "values": [
                "follow": false,
                "angle": 195,
                "drawInk": "#2F855A",
                "findMixHex": "#2F855A",
                "selectionJson": selectionJson,
            ],
            "canUndo": false,
            "canRedo": false,
            "dirty": false,
            "busy": false,
            "document": ["name": "Study.ora"],
        ])

        XCTAssertNotNil(store.control(id: "angle"))
        XCTAssertNil(store.control(id: "missing-control"))
        XCTAssertEqual(store.selectionInfo?.ink, "#2F855A")
        XCTAssertFalse(WatercolorAngleDial.isFollowing(in: store))
        XCTAssertEqual(WatercolorAngleDial.currentAngle(in: store), 15)

        let activeKeyWindow = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows)
            .first(where: \.isKeyWindow)
        var tempWindow: UIWindow?
        if let scene = activeKeyWindow?.windowScene {
            let win = UIWindow(windowScene: scene)
            win.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
            tempWindow = win
        }
        defer {
            if let win = tempWindow {
                win.isHidden = true
                win.rootViewController = nil
                activeKeyWindow?.makeKey()
            }
        }
        let views: [AnyView] = [
            AnyView(WatercolorSelectionStyleSheet(store: store)),
            AnyView(WatercolorDrawColorTray(store: store)),
            AnyView(WatercolorFindMixSheet(store: store, onSampleCanvas: {})),
        ]
        for view in views {
            let host = UIHostingController(rootView: view)
            if let win = tempWindow {
                win.rootViewController = host
                win.makeKeyAndVisible()
                host.view.frame = win.bounds
            } else {
                host.view.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
            }
            host.view.setNeedsLayout()
            host.view.layoutIfNeeded()
            try await Task.sleep(for: .milliseconds(40))
        }
        XCTAssertTrue(recorded.isEmpty, "Opening style, color, and find-mix views must not fire spurious bridge invokes: \(recorded)")

        NativePreviewImageCache.clearCache()
        let baseB64 = String(Self.samplePreviewPNG.dropFirst("data:image/png;base64,".count))
        let basePNG = try XCTUnwrap(Data(base64Encoded: baseB64))
        for index in 0..<130 {
            var tagged = basePNG
            tagged.append(UInt8(index & 0xFF))
            let url = "data:image/png;base64," + tagged.base64EncodedString()
            XCTAssertNotNil(NativePreviewImageCache.image(fromDataURL: url))
        }
        XCTAssertEqual(NativePreviewImageCache.cachedCount, 128)
        NativePreviewImageCache.clearCache()
        XCTAssertEqual(NativePreviewImageCache.cachedCount, 0)
    }

    func testAllFourPenModesMapLabelsAndMountAtAccessibilitySizes() throws {
        XCTAssertEqual(WatercolorDrawToolSheet.penModes.map(\.id), ["brush", "writing", "fine", "pen"])
        XCTAssertEqual(WatercolorDrawToolSheet.penModes.map(\.label), ["Ink pen", "Writing pen", "Fine pen", "Line"])
        XCTAssertEqual(WatercolorDrawToolSheet.penModeLabel(for: "writing"), "Writing pen")
        XCTAssertEqual(WatercolorDrawToolSheet.penModeLabel(for: "fine"), "Fine pen")
        XCTAssertEqual(WatercolorDrawToolSheet.penModeLabel(for: "pen"), "Line")
        XCTAssertEqual(WatercolorDrawToolSheet.penModeLabel(for: "unknown"), "Ink pen")

        let store = ControlStore { _, _, reqId in
            ControlInvokeResult(requestId: reqId, ok: true, value: .bool(true), reason: nil)
        }
        for (idx, penMode) in WatercolorDrawToolSheet.penModes.map(\.id).enumerated() {
            try store.applyStateDictionary([
                "revision": idx + 1,
                "values": [
                    "drawTool": "brush",
                    "penMode": penMode,
                    "drawNib": 6,
                    "drawSmooth": 30,
                ],
                "canUndo": false,
                "canRedo": false,
                "dirty": false,
                "busy": false,
                "document": ["name": "Study.ora"],
            ])
            let host = UIHostingController(
                rootView: WatercolorDrawToolSheet(store: store).environment(\.dynamicTypeSize, .accessibility5)
            )
            host.view.frame = CGRect(x: 0, y: 0, width: 320, height: 568)
            host.view.setNeedsLayout()
            host.view.layoutIfNeeded()
            XCTAssertGreaterThan(host.view.bounds.width, 0)
        }
    }

    func testCanvasCropWandAndWandMoveBannerMountCleanly() throws {
        var invoked: [(String, ControlValue?)] = []
        let store = ControlStore { id, val, reqId in
            invoked.append((id, val))
            return ControlInvokeResult(requestId: reqId, ok: true, value: .bool(true), reason: nil)
        }
        try store.applyStateDictionary([
            "revision": 1,
            "values": [
                "adaptive": true,
                "crop": false,
                "wand": true,
                "wandMove": true,
                "zoomPercent": 125,
            ],
            "canUndo": false,
            "canRedo": false,
            "dirty": false,
            "busy": false,
            "document": ["name": "Study.ora"],
        ])
        XCTAssertEqual(store.state?.boolValue(for: "crop"), false)
        XCTAssertEqual(store.state?.boolValue(for: "wand"), true)
        XCTAssertEqual(store.state?.boolValue(for: "wandMove"), true)

        let host = UIHostingController(
            rootView: WatercolorActiveModeBanner(store: store, onEditBrushText: {})
                .environment(\.dynamicTypeSize, .accessibility5)
        )
        host.view.frame = CGRect(x: 0, y: 0, width: 320, height: 120)
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        XCTAssertGreaterThan(host.view.bounds.width, 0)
        XCTAssertEqual(invoked.count, 0)
    }

    func testPaletteItemEditSheetSeedsNameAndPositionWithoutSpuriousInvokes() throws {
        let target = WatercolorPalettesSheet.EditTarget(
            isEntry: true,
            paletteId: "pal-1",
            entryId: "ent-2",
            initialName: "Harbor Wash",
            initialIndex: 1,
            totalCount: 3
        )
        XCTAssertEqual(target.id, "pal-1:ent-2")
        var kept: (String, Int)?
        let sheet = WatercolorPaletteItemEditSheet(target: target) { name, idx in
            kept = (name, idx)
        } onDelete: {}
        let host = UIHostingController(rootView: sheet.environment(\.dynamicTypeSize, .accessibility5))
        host.view.frame = CGRect(x: 0, y: 0, width: 320, height: 480)
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        XCTAssertGreaterThan(host.view.bounds.width, 0)
        XCTAssertNil(kept)
    }

    func testBackgroundControlsViewDecodesAllSectionsWithoutSpuriousInvokes() throws {
        var invoked: [String] = []
        let store = ControlStore { id, _, reqId in
            invoked.append(id)
            return ControlInvokeResult(requestId: reqId, ok: true, value: .bool(true), reason: nil)
        }
        let detailJson = """
        {"kind":"wave","kinds":[{"id":"none","label":"None"},{"id":"wave","label":"Wave"}],"presets":[{"index":0,"label":"Starting point 1","hex":"#3b82f6"}],"solidColor":"","choiceKey":"","choiceLabel":"","choiceValue":"","choices":[],"hasGlowModes":true,"glowMode":"soft","canShuffle":true,"sliders":[{"key":"flow","label":"Flow","min":0,"max":1,"step":0.01,"value":0.45}],"stops":[{"index":0,"at":0,"color":"#1e3a8a"},{"index":1,"at":1,"color":"#93c5fd"}],"canAddStop":true,"canRemoveStop":false,"points":[],"canAddPoint":false,"canRemovePoint":false}
        """
        try store.applyStateDictionary([
            "revision": 1,
            "values": [
                "backgroundKind": "wave",
                "backgroundDetailJson": detailJson,
            ],
            "canUndo": false,
            "canRedo": false,
            "dirty": false,
            "busy": false,
            "document": ["name": "Study.ora"],
        ])
        let host = UIHostingController(
            rootView: WatercolorBackgroundControlsView(store: store).environment(\.dynamicTypeSize, .accessibility5)
        )
        host.view.frame = CGRect(x: 0, y: 0, width: 320, height: 640)
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        XCTAssertGreaterThan(host.view.bounds.width, 0)
        XCTAssertEqual(invoked, [])
    }

    func testNormalizedHexRecentInksAndColorDropperBannerZeroMountInvokes() throws {
        XCTAssertEqual(WatercolorStateDecoders.normalizedHex("#3A7"), "#33aa77")
        XCTAssertEqual(WatercolorStateDecoders.normalizedHex("1a2B3c"), "#1a2b3c")
        XCTAssertNil(WatercolorStateDecoders.normalizedHex("zzzzzz"))
        XCTAssertEqual(WatercolorStateDecoders.recentInks(from: "[\"#112233\",\"#445566\"]"), ["#112233", "#445566"])

        var invoked: [String] = []
        let store = ControlStore { id, _, reqId in
            invoked.append(id)
            return ControlInvokeResult(requestId: reqId, ok: true, value: .bool(true), reason: nil)
        }
        try store.applyStateDictionary([
            "revision": 1,
            "values": [
                "colorDropperActive": true,
                "colorDropperHex": "#336699",
                "recentInksJson": "[\"#336699\",\"#884422\"]",
                "drawInk": "#336699",
            ],
            "canUndo": false,
            "canRedo": false,
            "dirty": false,
            "busy": false,
            "document": ["name": "Study.ora"],
        ])
        let bannerHost = UIHostingController(
            rootView: WatercolorActiveModeBanner(store: store, onEditBrushText: {})
                .environment(\.dynamicTypeSize, .accessibility5)
        )
        bannerHost.view.frame = CGRect(x: 0, y: 0, width: 320, height: 100)
        bannerHost.view.setNeedsLayout()
        bannerHost.view.layoutIfNeeded()
        XCTAssertGreaterThan(bannerHost.view.bounds.width, 0)

        let trayHost = UIHostingController(
            rootView: WatercolorDrawColorTray(store: store)
                .environment(\.dynamicTypeSize, .accessibility5)
        )
        trayHost.view.frame = CGRect(x: 0, y: 0, width: 320, height: 140)
        trayHost.view.setNeedsLayout()
        trayHost.view.layoutIfNeeded()
        XCTAssertEqual(invoked, [])
    }

    func testRasterPaintControlsAndMyPaintAdmission() throws {
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("custom-brush-\(UUID().uuidString).myb")
        defer { try? FileManager.default.removeItem(at: tmp) }
        try Data("{\"version\":3,\"settings\":{}}".utf8).write(to: tmp)
        let prepared = try WatercolorImageAdmission.prepareStudioImport(from: tmp, mode: .mypaintBrush)
        XCTAssertTrue(prepared.name.hasSuffix(".myb"))
        XCTAssertEqual(prepared.mime, "application/json")

        var invoked: [String] = []
        let store = ControlStore { id, _, reqId in
            invoked.append(id)
            return ControlInvokeResult(requestId: reqId, ok: true, value: .bool(true), reason: nil)
        }
        try store.applyStateDictionary([
            "revision": 1,
            "values": [
                "drawTool": "paint",
                "paintBrushId": "own/12345678",
                "paintOwn": true,
                "paintFitsFinger": true,
                "paintStrength": "light",
                "paintClear": true,
                "paintMixA": "#224488",
                "paintMixB": "#ffeeaa",
                "paintMixAmount": 40,
                "paintMixResultHex": "#778899",
                "paintSampleSize": 5,
            ],
            "canUndo": false,
            "canRedo": false,
            "dirty": false,
            "busy": false,
            "document": ["name": "Study.ora"],
        ])
        let host = UIHostingController(
            rootView: WatercolorDrawToolSheet(store: store).environment(\.dynamicTypeSize, .accessibility5)
        )
        host.view.frame = CGRect(x: 0, y: 0, width: 320, height: 760)
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        XCTAssertGreaterThan(host.view.bounds.width, 0)
        XCTAssertEqual(invoked, [])
    }

    func testTypographyControlsAndCustomFontAdmissionMountWithZeroInvokes() throws {
        let tmpFont = FileManager.default.temporaryDirectory.appendingPathComponent("StudioFont-\(UUID().uuidString).ttf")
        defer { try? FileManager.default.removeItem(at: tmpFont) }
        try Data([0x00, 0x01, 0x00, 0x00, 0x00, 0x0A, 0x00, 0x80]).write(to: tmpFont)
        let prepared = try WatercolorImageAdmission.prepareStudioImport(from: tmpFont, mode: .customFont)
        XCTAssertEqual(prepared.mime, "font/ttf")

        var invoked: [String] = []
        let store = ControlStore { id, _, reqId in
            invoked.append(id)
            return ControlInvokeResult(requestId: reqId, ok: true, value: .bool(true), reason: nil)
        }
        let fontsJson = "[{\"id\":\"sans\",\"label\":\"Sans\",\"group\":\"builtin\"},{\"id\":\"f0123456789abcdef01234567\",\"label\":\"Bodoni\",\"group\":\"myFonts\"},{\"id\":\"letters:field\",\"label\":\"Field\",\"group\":\"letterSets\"}]"
        let figsJson = "[{\"id\":\"\",\"label\":\"Default\"},{\"id\":\"oldstyle\",\"label\":\"Old style\"}]"
        try store.applyStateDictionary([
            "revision": 1,
            "values": [
                "drawTool": "text",
                "textSize": 96,
                "textFont": "f0123456789abcdef01234567",
                "textFontsJson": fontsJson,
                "textFigureChoicesJson": figsJson,
                "textFigures": "oldstyle",
                "textCase": "small",
                "textKern": true,
                "textLeading": 1.4,
                "textTracking": 0.08,
                "textWordSpacing": 0.12,
                "textEffect": "garden",
                "textEffectFlower": "#b3202a",
                "textEffectStem": "#2f5b3d",
            ],
            "canUndo": false,
            "canRedo": false,
            "dirty": false,
            "busy": false,
            "document": ["name": "Study.ora"],
        ])
        let host = UIHostingController(
            rootView: WatercolorDrawToolSheet(store: store).environment(\.dynamicTypeSize, .accessibility5)
        )
        host.view.frame = CGRect(x: 0, y: 0, width: 320, height: 840)
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        XCTAssertGreaterThan(host.view.bounds.width, 0)
        XCTAssertEqual(invoked, [])
    }

    func testEffectsControlsMountScopePresetsOriginalReseedAndSlidersCleanly() throws {
        var invoked: [String] = []
        let store = ControlStore { id, _, reqId in
            invoked.append(id)
            return ControlInvokeResult(requestId: reqId, ok: true, value: .bool(true), reason: nil)
        }
        let effJson = "{\"type\":\"liquid\",\"active\":true,\"scope\":\"selection\",\"original\":false,\"canReseed\":true,\"reseedLabel\":\"New swirl\",\"presets\":[{\"id\":\"prism\",\"label\":\"Prism\"}],\"palettes\":[{\"id\":\"warm\",\"label\":\"Warm\"}],\"palette\":\"warm\",\"sliders\":[{\"key\":\"strength\",\"label\":\"Strength\",\"min\":0,\"max\":1,\"step\":0.01,\"value\":0.7},{\"key\":\"swirl\",\"label\":\"Swirl\",\"min\":0,\"max\":1,\"step\":0.01,\"value\":0.5}]}"
        let selJson = "{\"count\":1,\"ids\":[\"s1\"],\"locked\":false,\"kind\":\"rect\",\"label\":\"\",\"isText\":false,\"isPaint\":false,\"opacity\":1,\"ink\":\"#1c1c1e\",\"nib\":9,\"grouped\":false,\"canGroup\":false,\"canToggleClean\":false,\"asDrawn\":false}"
        try store.applyStateDictionary([
            "revision": 1,
            "values": [
                "drawTool": "effects",
                "effectType": "liquid",
                "effectActive": true,
                "effectDetailJson": effJson,
                "selectionJson": selJson,
            ],
            "canUndo": false,
            "canRedo": false,
            "dirty": false,
            "busy": false,
            "document": ["name": "Study.ora"],
        ])
        let host = UIHostingController(
            rootView: WatercolorDrawToolSheet(store: store).environment(\.dynamicTypeSize, .accessibility5)
        )
        host.view.frame = CGRect(x: 0, y: 0, width: 320, height: 780)
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        XCTAssertGreaterThan(host.view.bounds.width, 0)
        XCTAssertEqual(invoked, [])
    }

    func testVectorSelectionInspectorAndPathEditBannerMountWithZeroInvokes() throws {
        var invoked: [String] = []
        let store = ControlStore { id, _, reqId in
            invoked.append(id)
            return ControlInvokeResult(requestId: reqId, ok: true, value: .bool(true), reason: nil)
        }
        let detailJson = "{\"brush\":\"sketch\",\"looks\":[{\"id\":\"ink\",\"label\":\"Ink\"},{\"id\":\"sketch\",\"label\":\"Sketch\"}],\"style\":\"solid\",\"styles\":[{\"id\":\"outline\",\"label\":\"Outline\"},{\"id\":\"solid\",\"label\":\"Solid\"}],\"dash\":\"dashed\",\"dashes\":[{\"id\":\"\",\"label\":\"Solid line\"},{\"id\":\"dashed\",\"label\":\"Dashed\"}],\"canBorder\":true,\"borderHex\":\"#121212\",\"isArrow\":true,\"route\":\"curved\",\"routeChoices\":[{\"id\":\"straight\",\"label\":\"Straight\"},{\"id\":\"curved\",\"label\":\"Curved\"}],\"headStart\":\"none\",\"headEnd\":\"triangle\",\"headChoices\":[{\"id\":\"none\",\"label\":\"None\"},{\"id\":\"triangle\",\"label\":\"Triangle\"}],\"canAngle\":true,\"showAngle\":true,\"canLength\":true,\"showLength\":false,\"isStar\":true,\"starInset\":0.45,\"canAlign\":true,\"canDistribute\":true,\"canCombine\":true,\"canEditPoints\":true,\"editingPoints\":true}"
        let selJson = "{\"count\":3,\"ids\":[\"s1\",\"s2\",\"s3\"],\"locked\":false,\"kind\":\"arrow\",\"label\":\"\",\"isText\":false,\"isPaint\":false,\"opacity\":1,\"ink\":\"#1c1c1e\",\"nib\":9,\"grouped\":false,\"canGroup\":true,\"canToggleClean\":false,\"asDrawn\":false}"
        try store.applyStateDictionary([
            "revision": 1,
            "values": [
                "hasSelection": true,
                "selectionJson": selJson,
                "selectionDetailJson": detailJson,
                "pathEditActive": true,
                "hasHiddenShapes": true,
                "canPasteSelection": true,
            ],
            "canUndo": false,
            "canRedo": false,
            "dirty": false,
            "busy": false,
            "document": ["name": "Study.ora"],
        ])
        let inspectorHost = UIHostingController(
            rootView: WatercolorSelectionStyleSheet(store: store).environment(\.dynamicTypeSize, .accessibility5)
        )
        inspectorHost.view.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        inspectorHost.view.setNeedsLayout()
        inspectorHost.view.layoutIfNeeded()
        XCTAssertGreaterThan(inspectorHost.view.bounds.width, 0)
        XCTAssertEqual(invoked, [])
    }
}
