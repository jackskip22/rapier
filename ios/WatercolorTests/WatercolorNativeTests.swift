// SPDX-License-Identifier: AGPL-3.0-only
// Unit and integration tests for Watercolor's native control registry, Liquid Glass components,
// per-device layouts, fail-closed RapierBridge transport, omitted-option notices, and App Intents.
import AppIntents
import Foundation
import SwiftUI
import UIKit
import XCTest
@testable import Watercolor

@MainActor
final class WatercolorNativeTests: XCTestCase {
    func testNavigationPolicyCallbacksAreVisibleToWebKit() {
        // Optional delegate near-matches compile but WebKit cannot dispatch them.
        // The response policy is what admits the page before any native bridge traffic.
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

    // Minimal 1x1 transparent PNG data URL for brush preview decoding tests.
    private static let samplePreviewPNG =
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

    private static func makeFixtureJSON(extraColorId: String? = nil, extraColorLabel: String? = nil, hash: String? = nil) -> Data {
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
        return try! JSONSerialization.data(withJSONObject: payload, options: [])
    }

    private static func makeStateJSON(revision: Int = 1) -> Data {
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
        return try! JSONSerialization.data(withJSONObject: payload, options: [])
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

        // Verify CFBooleanGetTypeID distinction in ControlValue(anyObject:)
        XCTAssertEqual(ControlValue(anyObject: NSNumber(value: true)), .bool(true))
        XCTAssertEqual(ControlValue(anyObject: NSNumber(value: 1)), .number(1))

        // Add a brand-new color to the registry description and verify it appears immediately with no Swift change.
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

        // Verify preview PNG decoding
        let previewImage = NativePreviewImageCache.image(fromDataURL: Self.samplePreviewPNG)
        XCTAssertNotNil(previewImage)

        // Mount every individual component kind inside UIHostingController to verify SwiftUI body construction & layout
        for control in desc.controls {
            let host = UIHostingController(rootView: RegistryControlView(control: control, store: store))
            host.view.frame = CGRect(x: 0, y: 0, width: 360, height: 80)
            host.view.setNeedsLayout()
            host.view.layoutIfNeeded()
            XCTAssertGreaterThan(host.view.bounds.width, 0, "Failed rendering \(control.id)")
        }

        // Verify all 5 device layouts place every group and every control in the registry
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

        // PassThroughHostingView lets center-canvas hits pass through to WKWebView (returning nil).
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

        // Availability does not depend on state updates. Stale revisions are still ignored.
        try store.applyStateData(Self.makeStateJSON(revision: 0))
        XCTAssertEqual(store.state?.revision, 1, "Stale state revision must be ignored")
        try store.applyStateData(Self.makeStateJSON(revision: 2))
        XCTAssertEqual(store.state?.revision, 2)
        XCTAssertEqual(store.unavailableOptionTaps, 1)

        // Pencil Pro barrel roll and squeeze invoke controls dynamically
        await store.handlePencilBarrelRoll(radians: .pi / 2)
        XCTAssertEqual(recordedCalls.last?.0, "angle")
        XCTAssertEqual(recordedCalls.last?.1, .number(90))

        await store.handlePencilAction(.switchEraser)
        XCTAssertEqual(recordedCalls.last?.0, "tool")
        XCTAssertEqual(recordedCalls.last?.1, .string("fixture-mode-2"))

        // Pencil Pro color palette, brush attributes, and contextual palette each produce distinct state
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
        let defaults = UserDefaults(suiteName: suiteName)!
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

        // Default nativeChromeEnabled is false; turning it on injects __RAPIER_NATIVE_CHROME = 'native'.
        XCTAssertFalse(bridge.makeBootstrapUserScript().source.contains("__RAPIER_NATIVE_CHROME"))
        bridge.nativeChromeEnabled = true
        XCTAssertTrue(bridge.makeBootstrapUserScript().source.contains("__RAPIER_NATIVE_CHROME"))

        // 1. While servingEnabled is false, bridge rejects incoming messages and outgoing invokes fail closed.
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

        // 2. Enable proven listener, verify wrong frame / wrong scheme / wrong host / wrong port still reject.
        bridge.admitForTesting(true)
        bridge.receiveHostMessageForTesting(describeRaw, isMainFrame: false)
        XCTAssertNil(controlStore.description)
        bridge.receiveHostMessageForTesting(describeRaw, scheme: "https")
        XCTAssertNil(controlStore.description)
        bridge.receiveHostMessageForTesting(describeRaw, host: "evil.example")
        XCTAssertNil(controlStore.description)
        bridge.receiveHostMessageForTesting(describeRaw, port: Int(server.port) + 1)
        XCTAssertNil(controlStore.description)

        // 3. Proven listener on http://127.0.0.1:<port> admits controls.describe and controls.state.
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

        // 4. Full Swift -> page controls.invoke -> controls.result round-trip over RapierBridge.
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

        // Commit Page 1 through LocalAssetServer so hasServedPage(inGeneration:) holds.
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

        // Start a control invoke on Page 1 and reload the page mid-call before Page 1 replies.
        let midCallTask = Task {
            await controlStore.invoke("pigment", .string("fixture-shade-2"))
        }
        while capturedInvokeDetails.isEmpty {
            await Task.yield()
        }
        let firstDetail = try XCTUnwrap(capturedInvokeDetails.first)
        let firstReqId = try XCTUnwrap(firstDetail["requestId"] as? String)
        XCTAssertEqual(firstDetail["pageEpoch"] as? Int, firstEpoch)

        // Reload mid-call: navigation starts (disarm) and Page 2 commits on the verified server generation.
        bridge.disarm(clearCommittedPage: true)
        bridge.admitVerifiedNavigation(serverGeneration: server.generation)
        let secondEpoch = bridge.committedPageEpoch
        XCTAssertGreaterThan(secondEpoch, firstEpoch)
        XCTAssertEqual(controlStore.pageEpoch, secondEpoch)

        // Page 2 publishes its fresh revision-1 state (must not be rejected by Page 1's revision 9).
        try controlStore.applyDescribeData(Self.makeFixtureJSON(hash: "wc1-fixture-reloaded"))
        try controlStore.applyStateData(Self.makeStateJSON(revision: 1))
        XCTAssertEqual(controlStore.state?.revision, 1)
        XCTAssertEqual(controlStore.description?.hash, "wc1-fixture-reloaded")

        // Late reply from Page 1 arrives after Page 2 has committed (both a value reply and a locked reply).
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

        // Now test across a listener restart on the same page (no reload): reply still belongs to Page 2 and answers.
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

        // Double-tap switchEraser chooses Lift (not Water), and second double-tap returns to Brush.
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

        // Verify state decoders for Find mix and Saved palettes.
        let candidates = WatercolorStateDecoders.mixCandidates(
            from: "[{\"index\":0,\"label\":\"Sap Green\",\"detail\":\"Mid wash, close\",\"hex\":\"#316B48\"}]"
        )
        XCTAssertEqual(candidates.count, 1)
        XCTAssertEqual(candidates.first?.label, "Sap Green")

        let palettes = WatercolorStateDecoders.savedPalettes(
            from: "[{\"id\":\"p1\",\"name\":\"Coastal\",\"entries\":[{\"id\":\"e1\",\"name\":\"Ultramarine\",\"hex\":\"#1F4E8C\"}]}]"
        )
        XCTAssertEqual(palettes.count, 1)
        XCTAssertEqual(palettes.first?.entries.first?.name, "Ultramarine")

        if #available(iOS 26.0, *) {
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
    }

    func testMorePopoverOrderPlacesClearTopFeedbackNextAndWellsNearestBar() throws {
        guard #available(iOS 26.0, *) else { return }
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
                "wc-more-item-clear",
                "wc-more-item-feedback",
                "wc-more-item-sample",
                "wc-more-item-follow",
                "wc-more-item-firm",
                "wc-more-item-tool",
                "wc-more-item-strength",
                "wc-more-item-paper",
                "wc-more-item-wells",
            ]
        )
        XCTAssertEqual(
            WatercolorMoreContents.orderedItemIdentifiers(store: store, hasWells: false),
            [
                "wc-more-item-clear",
                "wc-more-item-feedback",
                "wc-more-item-sample",
                "wc-more-item-follow",
                "wc-more-item-firm",
                "wc-more-item-tool",
                "wc-more-item-strength",
                "wc-more-item-paper",
            ]
        )

        let host = UIHostingController(
            rootView: WatercolorMoreContents(
                store: store,
                wellsSheet: .constant(false),
                feedbackSheet: .constant(false),
                finish: { action in action() }
            )
        )
        host.view.frame = CGRect(x: 0, y: 0, width: 320, height: 500)
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        XCTAssertGreaterThan(host.view.bounds.height, 0)
    }

    func testExactValueDegreeFormatAndPaintRingRecentFill() {
        guard #available(iOS 26.0, *) else { return }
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

        if #available(iOS 26.0, *) {
            let host = UIHostingController(rootView: WatercolorRecoveryLine(store: store, offer: offer))
            host.view.frame = CGRect(x: 0, y: 0, width: 390, height: 64)
            host.view.setNeedsLayout()
            host.view.layoutIfNeeded()
            XCTAssertGreaterThan(host.view.bounds.width, 0)
            XCTAssertGreaterThan(host.view.bounds.height, 0)
        }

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

        if #available(iOS 26.0, *) {
            let host = UIHostingController(rootView: WatercolorNoticeLine(store: store, notice: notice))
            host.view.frame = CGRect(x: 0, y: 0, width: 390, height: 64)
            host.view.setNeedsLayout()
            host.view.layoutIfNeeded()
            XCTAssertGreaterThan(host.view.bounds.width, 0)
            XCTAssertGreaterThan(host.view.bounds.height, 0)
        }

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

        if #available(iOS 26.0, *) {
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
    }

    func testDarkModeGlassScrimAppliesOnlyOverLightPaper() throws {
        guard #available(iOS 26.0, *) else { return }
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
        guard #available(iOS 26.0, *) else { return }

        // 1. Brush angle dial math matches draw/paint-tool.js (mod 180, 6pt dead center, 3 deg snap at 0/45/90/135).
        XCTAssertNil(WatercolorAngleDial.angleFromCenterOffset(dx: 2, dy: 2))
        XCTAssertEqual(WatercolorAngleDial.angleFromCenterOffset(dx: 40, dy: 0), 0)
        XCTAssertEqual(WatercolorAngleDial.angleFromCenterOffset(dx: 40, dy: 40), 45)
        XCTAssertEqual(WatercolorAngleDial.angleFromCenterOffset(dx: 0, dy: 40), 90)
        XCTAssertEqual(WatercolorAngleDial.angleFromCenterOffset(dx: -40, dy: 40), 135)
        XCTAssertEqual(WatercolorAngleDial.snappedAngle(43.0), 45)
        XCTAssertEqual(WatercolorAngleDial.snappedAngle(88.0), 90)
        XCTAssertEqual(WatercolorAngleDial.snappedAngle(178.0), 0)
        XCTAssertEqual(WatercolorAngleDial.snappedAngle(62.0), 62)

        // 2. Water presets up front: only Size is a primary range; Water, Paint load, and wash physics move into Advanced.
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
        XCTAssertEqual(
            WatercolorExactValues.advancedRangeControls(in: store).map(\.id),
            ["water", "load", "flow", "bleed", "edge", "granulation", "dry"]
        )

        // 3. Native confirm, selection, and layers state decoding + resolution.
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

        // A subsequent confirmation with a fresh requestId must still present cleanly.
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

        // 4. Oil and Acrylic are omitted from iOS Siri/Shortcuts choices, and carried tool labels stay exact without "(Beta)".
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

        // 5. New Round 7 SwiftUI views mount cleanly without crashing.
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

        // Build a 4,000-stroke layersJson state (> 550 KB raw UTF-8) that previously dropped silently at 512 KB.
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

        // Burst 20 rapid Apple Pencil Pro barrel-roll ticks while the first invoke is in flight.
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
        // 1. PencilSqueezeStripView buttons expose labels, hints, Dynamic Type font scaling, and zero semicolons.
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

        // 2. Host canvas WKWebView exposes both accessibilityLabel and accessibilityHint.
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

        // 3. Studio action hints and Reduce Motion disclosure animation helpers work on iOS 26+.
        if #available(iOS 26.0, *) {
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
    }

    func testMultitaskingSizesOrientationsIncreaseContrastPointerAndDynamicTypeBanners() async throws {
        // 1. Verify pointer interaction enabled on squeeze strip buttons.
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

        // 2. Verify WatercolorDeviceLayoutKind across iPad Split View, Slide Over, Stage Manager, Portrait/Landscape, and iPhone.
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

        if #available(iOS 26.0, *) {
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

            // 3. Mount NativeChromeContainerView across Slide Over, Split View (1/3, 1/2, 2/3), Stage Manager, iPad Portrait/Landscape, and iPhone Portrait/Landscape.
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

            // 4. Verify Increase Contrast foreground and glass helpers keep standard appearance unchanged while elevating increased contrast.
            let standardSecondary = WatercolorStudioGlass.secondaryForeground(colorScheme: .light, canvasDark: false, contrast: .standard)
            let increasedSecondary = WatercolorStudioGlass.secondaryForeground(colorScheme: .light, canvasDark: false, contrast: .increased)
            XCTAssertNotEqual(String(describing: standardSecondary), String(describing: increasedSecondary))

            // 5. Verify Dynamic Type .accessibility5 expands top banners vertically rather than clipping to a single line.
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

        // Prove reopen binding survives rapierLoad's outgoing document.detach before document.acceptOpened,
        // and clearIntake retires unaccepted candidates cleanly.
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
        let begin1 = try XCTUnwrap(capturedBegin)
        let id1 = try XCTUnwrap(begin1["id"] as? Int)
        let auth1 = try XCTUnwrap(begin1["documentAuthority"] as? String)
        // Outgoing document's detach arrives during rapierLoad before acceptOpened: candidate must stay intact.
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

        // Refused open followed by clearIntake retires pendingOpenCandidate without disturbing boundDocument.
        capturedBegin = nil
        docs.enqueueExternalURL(tempSVG)
        let begin2 = try XCTUnwrap(capturedBegin)
        let id2 = try XCTUnwrap(begin2["id"] as? Int)
        docs.clearIntake(intakeId: id2)
        XCTAssertEqual(docs.acceptOpened(["intakeId": id2])["bound"] as? Bool, false)
        XCTAssertEqual(docs.boundDocument?.name, tempSVG.lastPathComponent)

        // Prove UI-test scenario probe buttons keep alpha 1.0, non-zero painted backing, mutable accessibilityActivationPoint,
        // synchronous invoke status publishing, and direct view hit-testing across iPad and iPhone viewports without orphan windows.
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
}
