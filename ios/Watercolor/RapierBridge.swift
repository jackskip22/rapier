// SPDX-License-Identifier: AGPL-3.0-only
import Foundation
import UIKit
import WebKit

@MainActor
final class RapierBridge: NSObject, WKScriptMessageHandler {
    static let hostHandlerName = "rapierHost"
    static let intakeHandlerName = "rapierIntake"

    static let maxControlMessageChars = 8 * 1024 * 1024
    private static let maxRequestIdChars = 160
    private static let maxOperationChars = 96

    weak var webView: WKWebView?
    weak var hostController: WatercolorViewController?
    weak var controlStore: ControlStore?

    let windowSlot: Int
    let carriedParts: [String]
    let assetServer: LocalAssetServer
    private(set) var servingEnabled = false
    private(set) var admittedServerGeneration: Int?
    private(set) var hasCommittedVerifiedPage = false
    var nativeChromeEnabled = false
    let documents: WatercolorDocuments

    private struct PendingCheckpoint {
        let completion: () -> Void
        let timeoutTask: Task<Void, Never>
    }

    private struct PendingControlInvoke {
        let pageEpoch: Int
        let continuation: CheckedContinuation<ControlInvokeResult, Never>
        let timeoutTask: Task<Void, Never>
    }

    private var activeRequestIds = Set<String>()
    private var nextCheckpoint: Int = 0
    private var pendingCheckpoints: [Int: PendingCheckpoint] = [:]

    private var nextControlInvokeSequence: Int = 0
    private(set) var committedPageEpoch: Int = 0
    private var pendingControlInvokes: [String: PendingControlInvoke] = [:]
    private(set) var documentDirty: Bool = false

    #if DEBUG
    var outgoingChannelObserverForTesting: ((String, [String: Any]) -> Void)?
    #endif

    init(
        windowSlot: Int,
        carriedParts: [String],
        assetServer: LocalAssetServer,
        documents: WatercolorDocuments
    ) {
        self.windowSlot = windowSlot
        self.carriedParts = carriedParts
        self.assetServer = assetServer
        self.documents = documents
        super.init()

        self.documents.sendHostEvent = { [weak self] name, detail in
            self?.sendHostEvent(name, detail: detail)
        }
        self.documents.sendIntakeControl = { [weak self] payload in
            self?.postToChannel("intake", object: payload)
        }
        self.documents.sendIntakeChunkFrame = { [weak self] requestId, generation, sequence, chunk in
            autoreleasepool {
                let frame: [String: Any] = [
                    "v": 1,
                    "op": "intake.chunk",
                    "requestId": String(requestId),
                    "generation": generation,
                    "meta": ["sequence": sequence],
                    "bytes": chunk.base64EncodedString(),
                ]
                self?.postToChannel("intake", object: frame)
            }
        }
    }

    var isBridgeAdmitted: Bool {
        guard servingEnabled,
              hasCommittedVerifiedPage,
              assetServer.isReady,
              let admitted = admittedServerGeneration,
              admitted > 0,
              admitted == assetServer.generation,
              assetServer.port > 0 else {
            return false
        }
        return true
    }

    private func advancePageEpoch(reasonForPending: String = "reloaded") {
        committedPageEpoch += 1
        let invokeWaiters = pendingControlInvokes
        pendingControlInvokes.removeAll()
        for (reqId, waiter) in invokeWaiters {
            waiter.timeoutTask.cancel()
            waiter.continuation.resume(
                returning: ControlInvokeResult(requestId: reqId, ok: false, value: nil, reason: reasonForPending)
            )
        }
        controlStore?.notePageReload(epoch: committedPageEpoch)
    }

    func admitVerifiedNavigation(serverGeneration: Int) {
        guard serverGeneration > 0,
              assetServer.isReady,
              assetServer.generation == serverGeneration,
              assetServer.hasServedPage(inGeneration: serverGeneration) else {
            disarm(clearCommittedPage: true)
            return
        }
        admittedServerGeneration = serverGeneration
        hasCommittedVerifiedPage = true
        servingEnabled = true
        advancePageEpoch(reasonForPending: "reloaded")
    }

    func rearmExistingPageAfterServerRecovery(serverGeneration: Int) {
        guard hasCommittedVerifiedPage,
              serverGeneration > 0,
              assetServer.isReady,
              assetServer.generation == serverGeneration else {
            disarm(clearCommittedPage: false)
            return
        }
        admittedServerGeneration = serverGeneration
        servingEnabled = true
    }

    #if DEBUG
    func admitForTesting(_ admitted: Bool) {
        guard admitted else {
            disarm(clearCommittedPage: true)
            return
        }
        admittedServerGeneration = assetServer.generation
        hasCommittedVerifiedPage = true
        servingEnabled = true
        advancePageEpoch(reasonForPending: "reloaded")
    }
    #endif

    func disarm(clearCommittedPage: Bool = false) {
        let hadCommitted = hasCommittedVerifiedPage
        servingEnabled = false
        admittedServerGeneration = nil
        if clearCommittedPage {
            hasCommittedVerifiedPage = false
            if hadCommitted || !pendingControlInvokes.isEmpty {
                advancePageEpoch(reasonForPending: "reloaded")
            }
        }
    }

    func makeBootstrapUserScript() -> WKUserScript {
        let partsLiteral = carriedParts
            .map { "'" + $0.replacingOccurrences(of: "\\", with: "").replacingOccurrences(of: "'", with: "") + "'" }
            .joined(separator: ", ")
        #if DEBUG
        let isUITest = ProcessInfo.processInfo.arguments.contains("-UITestMode")
        #else
        let isUITest = false
        #endif
        let initialSuppressTouch = PencilInputPolicy.shouldSuppressDirectTouchOnCanvas(
            isPad: UIDevice.current.userInterfaceIdiom == .pad,
            prefersPencilOnly: UIPencilInteraction.prefersPencilOnlyDrawing,
            activePencilTouchCount: 0,
            isPencilHovering: false,
            majorRadius: 0,
            simultaneousDirectTouchCount: 0,
            uiTestMode: isUITest
        )
        let chromeLine = nativeChromeEnabled
            ? "Object.defineProperty(window, '__RAPIER_NATIVE_CHROME', { value: 'native', configurable: true });"
            : ""

        let source = """
        (function () {
          'use strict';
          Object.defineProperty(window, '__RAPIER_NATIVE_PLATFORM_ID', { value: 'ios', configurable: false });
          Object.defineProperty(window, '__RAPIER_NATIVE_WINDOW', { value: \(windowSlot), configurable: false });
          Object.defineProperty(window, '__RAPIER_NATIVE_APP', { value: 'watercolor', configurable: false });
          Object.defineProperty(window, '__RAPIER_CARRIED_PARTS', { value: Object.freeze([\(partsLiteral)]), configurable: false });
          \(chromeLine)

          function configureNativePage() {
            var root = document.documentElement;
            if (!root) return;
            root.style.webkitTouchCallout = 'none';
            // This bootstrap belongs to the app; Safari and the other hosts keep the page's fonts.
            root.style.setProperty('--font-sans', '-apple-system, system-ui');
            root.style.setProperty('--font-mono', '-apple-system, system-ui');
            var numericStyle = document.createElement('style');
            numericStyle.textContent = ':root :is(input[type="number"], output, .rapier-draw-menu-count, .rapier-draw-water-stats) { font-variant-numeric: tabular-nums; }';
            (document.head || root).appendChild(numericStyle);
          }
          if (document.documentElement) configureNativePage();
          else document.addEventListener('DOMContentLoaded', configureNativePage, { once: true });

          var pencilState = {
            active: false,
            hovering: false,
            x: 0,
            y: 0,
            zOffset: 0,
            altitudeAngle: 1.5708,
            azimuthAngle: 0,
            rollAngle: 0,
            twist: 0,
            pressure: 0,
            timestamp: 0,
            coalescedSamples: [],
            predictedSamples: [],
            suppressDirectCanvasTouch: \(initialSuppressTouch ? "true" : "false"),
            lastToolMode: 'brush'
          };
          Object.defineProperty(window, '__rapierPencilState', {
            value: pencilState,
            enumerable: false,
            configurable: false,
            writable: false
          });

          function buildSamplePointerEvent(baseEvent, sample) {
            var init = {
              bubbles: false,
              cancelable: false,
              pointerId: baseEvent.pointerId,
              pointerType: 'pen',
              isPrimary: baseEvent.isPrimary !== false,
              clientX: typeof sample.x === 'number' ? sample.x : (baseEvent.clientX || 0),
              clientY: typeof sample.y === 'number' ? sample.y : (baseEvent.clientY || 0),
              pressure: typeof sample.pressure === 'number' ? sample.pressure : (baseEvent.pressure || 0.5),
              tiltX: typeof sample.tiltX === 'number' ? sample.tiltX : (baseEvent.tiltX || 0),
              tiltY: typeof sample.tiltY === 'number' ? sample.tiltY : (baseEvent.tiltY || 0),
              altitudeAngle: typeof sample.altitudeAngle === 'number' ? sample.altitudeAngle : (baseEvent.altitudeAngle || 1.5708),
              azimuthAngle: typeof sample.azimuthAngle === 'number' ? sample.azimuthAngle : (baseEvent.azimuthAngle || 0),
              twist: typeof sample.twist === 'number' ? sample.twist : (pencilState.twist || 0),
              buttons: baseEvent.buttons || 1
            };
            var synth = new PointerEvent('pointermove', init);
            try {
              Object.defineProperty(synth, 'rollAngle', {
                value: typeof sample.rollAngle === 'number' ? sample.rollAngle : (pencilState.rollAngle || 0),
                configurable: true
              });
              Object.defineProperty(synth, 'nativeTimestamp', {
                value: typeof sample.timestamp === 'number' ? sample.timestamp : (pencilState.timestamp || 0),
                configurable: true
              });
            } catch (_) {}
            return synth;
          }

          function stampRollOnPointerEvent(ev) {
            if (!ev) return ev;
            if ((typeof ev.twist !== 'number' || ev.twist === 0) && pencilState.twist !== 0) {
              try { Object.defineProperty(ev, 'twist', { value: pencilState.twist, configurable: true }); } catch (_) {}
            }
            if (typeof ev.rollAngle !== 'number') {
              var rad = pencilState.active || pencilState.hovering
                ? (pencilState.rollAngle || 0)
                : (((typeof ev.twist === 'number' ? ev.twist : 0) * Math.PI) / 180);
              try { Object.defineProperty(ev, 'rollAngle', { value: rad, configurable: true }); } catch (_) {}
            }
            return ev;
          }

          function enrichPenRollAndPredictedEvents(e) {
            stampRollOnPointerEvent(e);
            if (e.type !== 'pointermove' || typeof PointerEvent !== 'function') return;
            var origCoalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents.bind(e) : null;
            var origPredicted = typeof e.getPredictedEvents === 'function' ? e.getPredictedEvents.bind(e) : null;
            var coalescedSnap = Array.isArray(pencilState.coalescedSamples) ? pencilState.coalescedSamples.slice() : [];
            var predictedSnap = Array.isArray(pencilState.predictedSamples) ? pencilState.predictedSamples.slice() : [];
            try {
              Object.defineProperty(e, 'getCoalescedEvents', {
                value: function () {
                  if (coalescedSnap.length > 0) {
                    var out = [];
                    for (var i = 0; i < coalescedSnap.length; i++) out.push(buildSamplePointerEvent(e, coalescedSnap[i]));
                    return out;
                  }
                  var nativeEvents = origCoalesced ? origCoalesced() : [];
                  if (nativeEvents && nativeEvents.length > 0) {
                    for (var j = 0; j < nativeEvents.length; j++) stampRollOnPointerEvent(nativeEvents[j]);
                    return nativeEvents;
                  }
                  return [e];
                },
                configurable: true
              });
              Object.defineProperty(e, 'getPredictedEvents', {
                value: function () {
                  if (predictedSnap.length > 0) {
                    var out = [];
                    for (var i = 0; i < predictedSnap.length; i++) out.push(buildSamplePointerEvent(e, predictedSnap[i]));
                    return out;
                  }
                  var nativePred = origPredicted ? origPredicted() : [];
                  if (nativePred && nativePred.length > 0) {
                    for (var j = 0; j < nativePred.length; j++) stampRollOnPointerEvent(nativePred[j]);
                    return nativePred;
                  }
                  return [];
                },
                configurable: true
              });
            } catch (_) {}
          }

          // Exclude toolbar, panel, slider, menu, replay, and dropper controls without matching #rapier-draw-surface,
          // which itself carries role="dialog" around the painting canvas.
          function isInteractiveControlTarget(el) {
            if (!el || !el.closest) return false;
            return !!el.closest(
              'button, a, input, textarea, select, label, ' +
              '[role="button"], [role="menu"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], ' +
              '[role="radio"], [role="switch"], [role="tab"], [role="slider"], [role="toolbar"], ' +
              '[contenteditable="true"], [data-draw-act], [data-draw-panel], [data-draw-replay], [data-draw-dropper], ' +
              '[data-water-pigment], ' +
              '.rapier-draw-toolbar, .rapier-draw-settings, .rapier-draw-panels, .rapier-draw-menu, .rapier-draw-replay-bar, .rapier-draw-dropper'
            );
          }

          // Admit .rapier-draw-canvas and CANVAS before checking [role="dialog"] so the Draw surface's own
          // role="dialog" never masks the painting surface, while modal dialogs (.link-dialog[role="dialog"]) stay interactive.
          function isCanvasSurface(el) {
            if (!el) return false;
            if (isInteractiveControlTarget(el)) return false;
            var tag = el.tagName ? String(el.tagName).toUpperCase() : '';
            if (tag === 'CANVAS') return true;
            if (el.closest && el.closest('.rapier-draw-canvas, canvas')) return true;
            if (el.closest && el.closest('[role="dialog"]')) return false;
            return false;
          }

          var activeCanvasTouches = new Map();
          var activeCanvasStrokes = new Map();
          var activePenPointers = new Set();
          var recentlyFinishedPointers = new Set();
          var multiTouchGestureActive = false;
          var replayingTouchDown = false;
          var finishingInterruptedInput = false;
          var cancellingSuppressedTouches = false;

          function shouldSuppressCanvasTouch() {
            return activePenPointers.size > 0 ||
              pencilState.active ||
              pencilState.hovering ||
              pencilState.suppressDirectCanvasTouch;
          }

          function cancelActiveTouchesForPencil() {
            multiTouchGestureActive = false;
            if (activeCanvasTouches.size === 0) return;
            cancellingSuppressedTouches = true;
            try {
              activeCanvasTouches.forEach(function (touchEntry) {
                activeCanvasStrokes.delete(touchEntry.pointerId);
                if (!touchEntry.suppressed) {
                  touchEntry.suppressed = true;
                  if (touchEntry.target && touchEntry.target.dispatchEvent && typeof PointerEvent === 'function') {
                    touchEntry.target.dispatchEvent(new PointerEvent('pointercancel', {
                      bubbles: true,
                      cancelable: false,
                      pointerId: touchEntry.pointerId,
                      pointerType: 'touch',
                      clientX: touchEntry.clientX || 0,
                      clientY: touchEntry.clientY || 0,
                      buttons: 0
                    }));
                  }
                }
              });
            } catch (_) {
            } finally {
              cancellingSuppressedTouches = false;
            }
          }

          function rememberFinishedPointer(pointerId) {
            if (recentlyFinishedPointers.size >= 16) {
              var oldest = recentlyFinishedPointers.values().next().value;
              recentlyFinishedPointers.delete(oldest);
            }
            recentlyFinishedPointers.add(pointerId);
          }

          function releaseCanvasPointer(e) {
            if (finishingInterruptedInput || cancellingSuppressedTouches) return;
            if (recentlyFinishedPointers.has(e.pointerId)) {
              recentlyFinishedPointers.delete(e.pointerId);
              if (e.pointerType === 'pen') {
                activePenPointers.delete(e.pointerId);
                if (activePenPointers.size === 0) pencilState.active = false;
              }
              e.stopImmediatePropagation();
              if (e.cancelable) e.preventDefault();
              return;
            }
            activeCanvasStrokes.delete(e.pointerId);
            if (e.pointerType === 'pen') {
              activePenPointers.delete(e.pointerId);
              if (activePenPointers.size === 0) {
                pencilState.active = false;
              }
              return;
            }
            if (e.pointerType !== 'touch') return;
            var entry = activeCanvasTouches.get(e.pointerId);
            activeCanvasTouches.delete(e.pointerId);
            if (entry && entry.suppressed && !multiTouchGestureActive) {
              e.stopImmediatePropagation();
              if (e.cancelable) e.preventDefault();
            }
            if (activeCanvasTouches.size === 0) {
              multiTouchGestureActive = false;
            }
          }

          function finishInterruptedInput() {
            if (finishingInterruptedInput) return false;
            var hadSingleStroke = activeCanvasStrokes.size === 1 && !multiTouchGestureActive;
            var strokes = Array.from(activeCanvasStrokes.values());
            var touches = Array.from(activeCanvasTouches.values());
            activeCanvasStrokes.clear();
            activeCanvasTouches.clear();
            activePenPointers.clear();
            var wasMultiTouch = multiTouchGestureActive;
            multiTouchGestureActive = false;
            pencilState.active = false;
            pencilState.hovering = false;

            if (!strokes.length && !touches.length) return false;
            finishingInterruptedInput = true;
            try {
              if (hadSingleStroke && typeof PointerEvent === 'function') {
                var stroke = strokes[0];
                rememberFinishedPointer(stroke.pointerId);
                if (stroke.target && stroke.target.dispatchEvent) {
                  var upEvent = new PointerEvent('pointerup', {
                    bubbles: true,
                    cancelable: true,
                    pointerId: stroke.pointerId,
                    pointerType: stroke.pointerType,
                    clientX: stroke.clientX,
                    clientY: stroke.clientY,
                    pressure: 0,
                    buttons: 0
                  });
                  if (stroke.pointerType === 'pen' && stroke.twist !== 0) {
                    try {
                      Object.defineProperty(upEvent, 'twist', { value: stroke.twist, configurable: true });
                    } catch (_) {}
                  }
                  stroke.target.dispatchEvent(upEvent);
                }
              } else if (typeof PointerEvent === 'function') {
                var toCancel = wasMultiTouch ? touches : strokes;
                for (var i = 0; i < toCancel.length; i++) {
                  var item = toCancel[i];
                  if (item.suppressed) continue;
                  rememberFinishedPointer(item.pointerId);
                  if (item.target && item.target.dispatchEvent) {
                    item.target.dispatchEvent(new PointerEvent('pointercancel', {
                      bubbles: true,
                      cancelable: false,
                      pointerId: item.pointerId,
                      pointerType: item.pointerType || 'touch',
                      clientX: item.clientX || 0,
                      clientY: item.clientY || 0,
                      buttons: 0
                    }));
                  }
                }
              }
            } catch (_) {
            } finally {
              finishingInterruptedInput = false;
            }
            return true;
          }

          Object.defineProperty(window, '__rapierFinishInterruptedInput', {
            value: finishInterruptedInput,
            enumerable: false,
            configurable: false,
            writable: false
          });

          document.addEventListener('visibilitychange', function () {
            if (document.hidden) {
              finishInterruptedInput();
            }
          }, true);

          function enrichOrGuardPointerEvent(e) {
            if (replayingTouchDown || finishingInterruptedInput) return;
            if (e.type === 'pointerdown') {
              recentlyFinishedPointers.delete(e.pointerId);
            } else if (recentlyFinishedPointers.has(e.pointerId)) {
              e.stopImmediatePropagation();
              if (e.cancelable) e.preventDefault();
              return;
            }
            if (e.pointerType === 'pen') {
              var effectiveTwist = (typeof e.twist === 'number' && e.twist !== 0) ? e.twist : pencilState.twist;
              if ((typeof e.twist !== 'number' || e.twist === 0) && pencilState.twist !== 0) {
                try {
                  Object.defineProperty(e, 'twist', { value: pencilState.twist, configurable: true });
                } catch (_) {}
              }
              enrichPenRollAndPredictedEvents(e);
              if (e.type === 'pointerdown' && isCanvasSurface(e.target)) {
                activePenPointers.add(e.pointerId);
                pencilState.active = true;
                cancelActiveTouchesForPencil();
                activeCanvasStrokes.set(e.pointerId, {
                  pointerId: e.pointerId,
                  pointerType: 'pen',
                  target: e.target,
                  clientX: e.clientX || 0,
                  clientY: e.clientY || 0,
                  twist: effectiveTwist || 0
                });
              } else if (e.type === 'pointermove') {
                if (activePenPointers.has(e.pointerId)) {
                  pencilState.active = true;
                }
                var penStroke = activeCanvasStrokes.get(e.pointerId);
                if (penStroke) {
                  penStroke.clientX = e.clientX || penStroke.clientX;
                  penStroke.clientY = e.clientY || penStroke.clientY;
                  penStroke.twist = effectiveTwist || penStroke.twist;
                }
              }
              return;
            }
            if (e.pointerType !== 'touch' || cancellingSuppressedTouches) return;

            if (e.type === 'pointerdown') {
              if (!isCanvasSurface(e.target)) return;
              var record = {
                pointerId: e.pointerId,
                pointerType: 'touch',
                target: e.target,
                clientX: e.clientX || 0,
                clientY: e.clientY || 0,
                width: e.width || 0,
                height: e.height || 0,
                suppressed: false
              };
              activeCanvasTouches.set(e.pointerId, record);

              var penBusy = activePenPointers.size > 0 || pencilState.active || pencilState.hovering;
              if (activeCanvasTouches.size >= 2 && !penBusy) {
                multiTouchGestureActive = true;
                activeCanvasStrokes.clear();
                activeCanvasTouches.forEach(function (prev) {
                  if (prev.suppressed && prev.pointerId !== e.pointerId && prev.target && typeof PointerEvent === 'function') {
                    prev.suppressed = false;
                    replayingTouchDown = true;
                    try {
                      prev.target.dispatchEvent(new PointerEvent('pointerdown', {
                        bubbles: true,
                        cancelable: true,
                        pointerId: prev.pointerId,
                        pointerType: 'touch',
                        clientX: prev.clientX,
                        clientY: prev.clientY,
                        width: prev.width,
                        height: prev.height,
                        buttons: 1
                      }));
                    } catch (_) {
                    } finally {
                      replayingTouchDown = false;
                    }
                  } else {
                    prev.suppressed = false;
                  }
                });
                return;
              }

              if (shouldSuppressCanvasTouch() && !multiTouchGestureActive) {
                record.suppressed = true;
                e.stopImmediatePropagation();
                if (e.cancelable) e.preventDefault();
                return;
              }

              activeCanvasStrokes.set(e.pointerId, {
                pointerId: e.pointerId,
                pointerType: 'touch',
                target: e.target,
                clientX: record.clientX,
                clientY: record.clientY,
                twist: 0
              });
              return;
            }

            if (e.type === 'pointermove') {
              var penActiveNow = activePenPointers.size > 0 || pencilState.active || pencilState.hovering;
              var tracked = activeCanvasTouches.get(e.pointerId);
              if (tracked) {
                tracked.clientX = e.clientX || tracked.clientX;
                tracked.clientY = e.clientY || tracked.clientY;
                if (penActiveNow && !tracked.suppressed) {
                  cancelActiveTouchesForPencil();
                }
                if (tracked.suppressed && !multiTouchGestureActive) {
                  e.stopImmediatePropagation();
                  if (e.cancelable) e.preventDefault();
                  return;
                }
                var touchStroke = activeCanvasStrokes.get(e.pointerId);
                if (touchStroke && !multiTouchGestureActive) {
                  touchStroke.clientX = tracked.clientX;
                  touchStroke.clientY = tracked.clientY;
                }
                return;
              }
              if (shouldSuppressCanvasTouch() && !multiTouchGestureActive && isCanvasSurface(e.target)) {
                e.stopImmediatePropagation();
                if (e.cancelable) e.preventDefault();
              }
            }
          }

          window.addEventListener('pointerdown', enrichOrGuardPointerEvent, true);
          window.addEventListener('pointermove', enrichOrGuardPointerEvent, true);
          window.addEventListener('pointerup', releaseCanvasPointer, true);
          window.addEventListener('pointercancel', releaseCanvasPointer, true);

          function isEditingText() {
            var active = document.activeElement;
            if (!active) return false;
            var tag = active.tagName ? String(active.tagName).toUpperCase() : '';
            return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active.isContentEditable === true;
          }

          function clickFirstMatching(selectors) {
            for (var i = 0; i < selectors.length; i++) {
              var el = document.querySelector(selectors[i]);
              if (el && typeof el.click === 'function' && !el.disabled) {
                el.click();
                return true;
              }
            }
            return false;
          }

          function keyDispatchTarget() {
            var active = document.activeElement;
            if (active && active !== document.body && active !== document.documentElement) {
              return active;
            }
            return document.getElementById('rapier-draw-surface') ||
              document.querySelector('.rapier-draw-surface') ||
              document.body ||
              document;
          }

          function syntheticKey(key, shiftKey, metaKey) {
            var target = keyDispatchTarget();
            var ev = new KeyboardEvent('keydown', {
              key: key,
              code: key.length === 1 ? 'Key' + key.toUpperCase() : key,
              metaKey: !!metaKey,
              ctrlKey: false,
              shiftKey: !!shiftKey,
              bubbles: true,
              cancelable: true
            });
            return !target.dispatchEvent(ev);
          }

          Object.defineProperty(window, '__rapierUpdatePencil', {
            value: function (b64) {
              try {
                var patch = JSON.parse(decodeUtf8Base64(b64));
                for (var k in patch) {
                  if (Object.prototype.hasOwnProperty.call(patch, k)) pencilState[k] = patch[k];
                }
                if (pencilState.active || pencilState.hovering) {
                  cancelActiveTouchesForPencil();
                }
                if (patch.hovering) {
                  window.dispatchEvent(new CustomEvent('rapier:pencil-hover', { detail: Object.assign({}, pencilState) }));
                }
                if (patch.coalescedSamples || patch.predictedSamples) {
                  window.dispatchEvent(new CustomEvent('rapier:pencil-samples', {
                    detail: {
                      rollAngle: pencilState.rollAngle,
                      twist: pencilState.twist,
                      pressure: pencilState.pressure,
                      timestamp: pencilState.timestamp,
                      coalescedSamples: pencilState.coalescedSamples.slice(),
                      predictedSamples: pencilState.predictedSamples.slice()
                    }
                  }));
                }
              } catch (_) {}
            },
            enumerable: false,
            configurable: false,
            writable: false
          });

          Object.defineProperty(window, '__rapierNativeDispatch', {
            value: function (command, b64Detail) {
              var detail = {};
              try { if (b64Detail) detail = JSON.parse(decodeUtf8Base64(b64Detail)); } catch (_) {}

              if (command === 'closeTransientUI') {
                if (window.RapierPlatform && window.RapierPlatform.environment && window.RapierPlatform.environment.chrome === 'native' && window.RapierControls && typeof window.RapierControls.state === 'function') {
                  var st = window.RapierControls.state();
                  if (st && st.values) {
                    if (st.values.confirmJson) { void window.RapierControls.invoke('confirm.resolve', false); return true; }
                    if (st.values.textEditJson) { void window.RapierControls.invoke('textEdit.resolve', JSON.stringify({accepted: false})); return true; }
                    if (st.values.progressJson) { void window.RapierControls.invoke('progress.cancel'); return true; }
                    if (st.values.findingMix) { void window.RapierControls.invoke('findMix.cancel'); return true; }
                    if (st.values.colorDropperActive) { void window.RapierControls.invoke('colorDropper.cancel'); return true; }
                    if (st.values.sample) { void window.RapierControls.invoke('sample', false); return true; }
                    if (st.values.resizing) { void window.RapierControls.invoke('canvas.resize', 'cancel'); return true; }
                    if (st.values.replayActive) { void window.RapierControls.invoke('replay.skip'); return true; }
                  }
                }
                if (clickFirstMatching([
                  '.rapier-modal-close',
                  '[data-draw-dropper="cancel"]'
                ])) {
                  return true;
                }
                var overlay = document.querySelector('.link-dialog__overlay');
                if (overlay && typeof overlay.click === 'function') {
                  overlay.click();
                  return true;
                }
                return syntheticKey('Escape', false, false);
              }

              if (isEditingText()) return false;

              if (command === 'pencilAction') {
                var kind = detail.action || '';
                window.dispatchEvent(new CustomEvent('rapier:pencil-action', { detail: detail }));
                if (kind === 'toggleColorPalette' || kind === 'showContextualPalette' || kind === 'pigment') {
                  return clickFirstMatching(['[data-draw-act="waterPigments"]']);
                }
                if (kind === 'toggleBrushAttributes' || kind === 'brush') {
                  pencilState.lastToolMode = 'brush';
                  return clickFirstMatching(['[data-draw-act="waterBrushes"]']);
                }
                if (kind === 'switchEraser' || kind === 'eraser') {
                  if (pencilState.lastToolMode === 'eraser') {
                    pencilState.lastToolMode = 'brush';
                    return clickFirstMatching(['[data-draw-act="waterBrushes"]']);
                  }
                  pencilState.lastToolMode = 'eraser';
                  return clickFirstMatching(['[data-draw-act="erase"]', '[data-draw-act="waterTools"]']);
                }
                if (kind === 'switchPrevious') {
                  if (pencilState.lastToolMode === 'eraser') {
                    pencilState.lastToolMode = 'brush';
                    return clickFirstMatching(['[data-draw-act="waterBrushes"]']);
                  }
                  pencilState.lastToolMode = 'eraser';
                  return clickFirstMatching(['[data-draw-act="erase"]', '[data-draw-act="waterTools"]']);
                }
                if (kind === 'undo') {
                  return clickFirstMatching(['[data-draw-act="undo"]', '[aria-label="Undo"]']) || syntheticKey('z', false, true);
                }
                return false;
              }

              if (command === 'keyShortcut') {
                var sc = detail.shortcut || '';
                var nativeCtrl = window.RapierPlatform && window.RapierPlatform.environment && window.RapierPlatform.environment.chrome === 'native' && window.RapierControls && typeof window.RapierControls.invoke === 'function'
                  ? window.RapierControls
                  : null;
                if (nativeCtrl) {
                  if (sc === 'undo') { void nativeCtrl.invoke('undo'); return true; }
                  if (sc === 'redo') { void nativeCtrl.invoke('redo'); return true; }
                  if (sc === 'save') { void nativeCtrl.invoke('save'); return true; }
                  if (sc === 'saveAs') { void nativeCtrl.invoke('saveAs'); return true; }
                  if (sc === 'open') { void nativeCtrl.invoke('open'); return true; }
                  if (sc === 'new') { void nativeCtrl.invoke('new'); return true; }
                  if (sc === 'share') { void nativeCtrl.invoke('share', 'png'); return true; }
                  if (sc === 'zoomIn') { void nativeCtrl.invoke('zoom', 'in'); return true; }
                  if (sc === 'zoomOut') { void nativeCtrl.invoke('zoom', 'out'); return true; }
                  if (sc === 'zoomFit') { void nativeCtrl.invoke('zoom', 'fit'); return true; }
                  if (sc === 'brushSmaller') {
                    return _rapierDrawCanvasKey('[');
                  }
                  if (sc === 'brushLarger') {
                    return _rapierDrawCanvasKey(']');
                  }
                }
                if (sc === 'undo') {
                  return clickFirstMatching(['[data-draw-act="undo"]', '[aria-label="Undo"]']) || syntheticKey('z', false, true);
                }
                if (sc === 'redo') {
                  return clickFirstMatching(['[data-draw-act="redo"]', '[aria-label="Redo"]']) || syntheticKey('z', true, true);
                }
                if (sc === 'save') {
                  return syntheticKey('s', false, true) || clickFirstMatching(['[data-draw-act="done"]']);
                }
                if (sc === 'saveAs') {
                  return syntheticKey('s', true, true) || clickFirstMatching(['[data-draw-act="done"]']);
                }
                if (sc === 'open') {
                  return syntheticKey('o', false, true);
                }
                if (sc === 'new') {
                  return syntheticKey('n', false, true);
                }
                if (sc === 'share') {
                  return clickFirstMatching(['[data-draw-act="share"]', '[data-draw-act="done"]']);
                }
                if (sc === 'zoomIn') {
                  return syntheticKey('=', false, true);
                }
                if (sc === 'zoomOut') {
                  return syntheticKey('-', false, true);
                }
                if (sc === 'zoomFit') {
                  return syntheticKey('0', false, true);
                }
                if (sc === 'brushSmaller') {
                  return syntheticKey('[', false, false);
                }
                if (sc === 'brushLarger') {
                  return syntheticKey(']', false, false);
                }
              }
              return false;
            },
            enumerable: false,
            configurable: false,
            writable: false
          });

          function decodeUtf8Base64(b64) {
            var bin = atob(b64);
            var bytes = new Uint8Array(bin.length);
            for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            return new TextDecoder('utf-8').decode(bytes);
          }

          function makePort(handlerName) {
            var handler = null;
            var listeners = [];
            var queued = [];
            function emit(raw) {
              var ev = { data: raw };
              if (typeof handler === 'function') {
                try { handler(ev); } catch (_) {}
              } else if (listeners.length === 0) {
                if (queued.length < 256) queued.push(raw);
                return;
              }
              for (var i = 0; i < listeners.length; i++) {
                try { listeners[i](ev); } catch (_) {}
              }
            }
            function flush() {
              if (!queued.length) return;
              var copy = queued.splice(0);
              for (var i = 0; i < copy.length; i++) emit(copy[i]);
            }
            var api = {
              postMessage: function (data) {
                var bridge = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers[handlerName];
                if (!bridge) throw new Error('iOS native bridge handler unavailable');
                bridge.postMessage(typeof data === 'string' ? data : String(data));
              },
              addEventListener: function (type, fn) {
                if (type === 'message' && typeof fn === 'function' && listeners.indexOf(fn) < 0) {
                  listeners.push(fn);
                  flush();
                }
              },
              removeEventListener: function (type, fn) {
                if (type !== 'message') return;
                var idx = listeners.indexOf(fn);
                if (idx >= 0) listeners.splice(idx, 1);
              }
            };
            Object.defineProperty(api, 'onmessage', {
              enumerable: true,
              configurable: false,
              get: function () { return handler; },
              set: function (fn) {
                handler = typeof fn === 'function' ? fn : null;
                if (handler) flush();
              }
            });
            return { api: Object.freeze(api), emit: emit };
          }

          var hostPort = makePort('\(Self.hostHandlerName)');
          var intakePort = makePort('\(Self.intakeHandlerName)');

          Object.defineProperty(window, 'RapierHost', { value: hostPort.api, configurable: false });
          Object.defineProperty(window, 'RapierIntake', { value: intakePort.api, configurable: false });
          Object.defineProperty(window, '__rapierDeliver', {
            value: function (channel, b64) {
              var text = decodeUtf8Base64(b64);
              if (channel === 'host') hostPort.emit(text);
              else if (channel === 'intake') intakePort.emit(text);
            },
            enumerable: false,
            configurable: false,
            writable: false
          });
        })();
        """

        return WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }


    func isProvenMessageOrigin(isMainFrame: Bool, scheme: String, host: String, port: Int) -> Bool {
        guard isMainFrame, isBridgeAdmitted else { return false }
        return scheme.lowercased() == "http" &&
            host == "127.0.0.1" &&
            port == Int(assetServer.port)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame,
              let body = message.body as? String else { return }
        let secOrigin = message.frameInfo.securityOrigin
        _ = receiveMainFrameScriptMessage(
            name: message.name,
            body: body,
            originProtocol: secOrigin.protocol,
            originHost: secOrigin.host,
            originPort: secOrigin.port
        )
    }

    @discardableResult
    func receiveMainFrameScriptMessage(
        name: String,
        body: String,
        originProtocol: String,
        originHost: String,
        originPort: Int
    ) -> Bool {
        guard isBridgeAdmitted else { return false }
        guard originProtocol.lowercased() == "http",
              originHost == "127.0.0.1",
              originPort == Int(assetServer.port) else {
            return false
        }
        if name == Self.hostHandlerName {
            handleHostMessage(body)
            return true
        } else if name == Self.intakeHandlerName {
            handleIntakeMessage(body)
            return true
        }
        return false
    }

    #if DEBUG
    func receiveHostMessageForTesting(
        _ raw: String,
        isMainFrame: Bool = true,
        scheme: String = "http",
        host: String = "127.0.0.1",
        port: Int? = nil
    ) {
        let actualPort = port ?? Int(assetServer.port)
        guard isProvenMessageOrigin(isMainFrame: isMainFrame, scheme: scheme, host: host, port: actualPort) else {
            return
        }
        handleHostMessage(raw)
    }
    #endif


    func handleWebContentProcessDidTerminate() {
        servingEnabled = false
        admittedServerGeneration = nil
        hasCommittedVerifiedPage = false
        documentDirty = false
        activeRequestIds.removeAll()
        let callbacks = Array(pendingCheckpoints.values)
        pendingCheckpoints.removeAll()
        for pending in callbacks {
            pending.timeoutTask.cancel()
            pending.completion()
        }
        advancePageEpoch(reasonForPending: "terminated")
        documents.resetForWebProcessReload()
    }

    func invokeControl(id: String, value: ControlValue? = nil, requestId: String? = nil) async -> ControlInvokeResult {
        nextControlInvokeSequence += 1
        let reqId: String
        if let requestId, !requestId.isEmpty, requestId.count <= Self.maxRequestIdChars {
            reqId = requestId
        } else {
            reqId = "invoke-\(nextControlInvokeSequence)"
        }
        guard isBridgeAdmitted, committedPageEpoch > 0 else {
            return ControlInvokeResult(requestId: reqId, ok: false, value: nil, reason: "unproven_listener")
        }
        guard !id.isEmpty, id.count <= Self.maxOperationChars else {
            return ControlInvokeResult(requestId: reqId, ok: false, value: nil, reason: "invalid")
        }
        guard pendingControlInvokes[reqId] == nil else {
            return ControlInvokeResult(requestId: reqId, ok: false, value: nil, reason: "duplicate_request")
        }

        let targetEpoch = committedPageEpoch
        return await withCheckedContinuation { continuation in
            let timeoutTask = Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(15))
                guard !Task.isCancelled else { return }
                if let waiter = self?.pendingControlInvokes.removeValue(forKey: reqId) {
                    waiter.continuation.resume(
                        returning: ControlInvokeResult(requestId: reqId, ok: false, value: nil, reason: "timeout")
                    )
                }
            }
            pendingControlInvokes[reqId] = PendingControlInvoke(
                pageEpoch: targetEpoch,
                continuation: continuation,
                timeoutTask: timeoutTask
            )
            var detail: [String: Any] = [
                "id": id,
                "requestId": reqId,
                "pageEpoch": targetEpoch,
            ]
            if let value, value != .null {
                detail["value"] = value.anyObject
            }
            sendHostEvent("controls.invoke", detail: detail)
        }
    }

    func publishSceneCountChanged() {
        let multipleScenes = UIApplication.shared.openSessions.count > 1
        sendHostEvent("window.capabilitiesChanged", detail: ["windowClose": multipleScenes])
    }

    func syncPencilStateToPage(_ state: [String: Any]) {
        guard isBridgeAdmitted,
              let webView,
              let jsonData = try? JSONSerialization.data(withJSONObject: state, options: []) else {
            return
        }
        let b64 = jsonData.base64EncodedString()
        webView.evaluateJavaScript(
            "window.__rapierUpdatePencil && window.__rapierUpdatePencil('\(b64)');",
            completionHandler: nil
        )
    }

    func sendNativeCamera(op: String, x: Double, y: Double, scale: Double) {
        guard isBridgeAdmitted, let webView else { return }
        let safeOp = op == "begin" || op == "update" || op == "end" ? op : "end"
        let sx = x.isFinite ? x : 0
        let sy = y.isFinite ? y : 0
        let ss = scale.isFinite && scale > 0 ? scale : 1
        webView.evaluateJavaScript(
            "window.__rapierNativeCamera && window.__rapierNativeCamera('\(safeOp)', \(sx), \(sy), \(ss));",
            completionHandler: nil
        )
    }

    func dispatchNativeCommand(
        _ command: String,
        detail: [String: Any] = [:],
        completion: ((Bool) -> Void)? = nil
    ) {
        guard isBridgeAdmitted,
              let webView,
              let jsonData = try? JSONSerialization.data(withJSONObject: detail, options: []) else {
            completion?(false)
            return
        }
        let b64 = jsonData.base64EncodedString()
        let safeCommand = command.replacingOccurrences(of: "'", with: "")
        webView.evaluateJavaScript(
            "Boolean(window.__rapierNativeDispatch && window.__rapierNativeDispatch('\(safeCommand)', '\(b64)'));"
        ) { result, _ in
            completion?((result as? Bool) == true)
        }
    }

    func requestPauseCheckpoint(completion: @escaping () -> Void) {
        guard isBridgeAdmitted else {
            completion()
            return
        }
        nextCheckpoint += 1
        let id = nextCheckpoint
        let timeoutTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(3500))
            guard !Task.isCancelled else { return }
            if let pending = self?.pendingCheckpoints.removeValue(forKey: id) {
                pending.completion()
            }
        }
        pendingCheckpoints[id] = PendingCheckpoint(completion: completion, timeoutTask: timeoutTask)
        webView?.evaluateJavaScript(
            "window.__rapierFinishInterruptedInput && window.__rapierFinishInterruptedInput();",
            completionHandler: nil
        )
        sendHostEvent("window.checkpointRequested", detail: ["checkpoint": id])
    }

    func notifyMemoryWarning(strokeActive: Bool = false) {
        sendHostEvent("window.memoryTrimmed", detail: ["strokeActive": strokeActive])
    }

    func publishWindowInsets(_ insets: [String: Any]) {
        sendHostEvent("windowInsets.changed", detail: insets)
    }

    func sendHostEvent(_ name: String, detail: [String: Any]) {
        postToChannel("host", object: [
            "type": "event",
            "event": name,
            "detail": detail,
        ])
    }


    private func handleIntakeMessage(_ raw: String) {
        guard raw.utf8.count <= Self.maxControlMessageChars,
              let data = raw.data(using: .utf8),
              let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return
        }

        if (json["v"] as? NSNumber)?.intValue == 1, (json["op"] as? String) == "intake.chunk" {
            let reqId = json["requestId"] as? String
            let gen = json["generation"] as? String
            let meta = json["meta"] as? [String: Any]
            let ok = (meta?["ok"] as? Bool) == true
            let result = meta?["result"] as? [String: Any]
            let seq = (result?["sequence"] as? NSNumber)?.intValue
            documents.handleIntakeChunkAck(requestId: reqId, generation: gen, ok: ok, sequence: seq)
            return
        }

        if (json["type"] as? String) == "ready" {
            documents.markIntakeReady()
        }
    }

    private func handleHostMessage(_ raw: String) {
        guard raw.utf8.count <= Self.maxControlMessageChars else {
            let head = String(raw.prefix(512))
            if let range = head.range(of: #""id"\s*:\s*"([^"]{1,160})""#, options: .regularExpression) {
                let snippet = String(head[range])
                if let lastQuote = snippet.lastIndex(of: "\""),
                   let prevQuote = snippet[..<lastQuote].lastIndex(of: "\"") {
                    let reqId = String(snippet[snippet.index(after: prevQuote)..<lastQuote])
                    if !reqId.isEmpty {
                        replyControlError(id: reqId, message: "Control message exceeds limit")
                    }
                }
            }
            return
        }
        guard let data = raw.data(using: .utf8),
              let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return
        }

        if (json["v"] as? NSNumber)?.intValue == 1, let op = json["op"] as? String {
            handleByteFrame(op: op, frame: json)
            return
        }

        let id = (json["id"] as? String) ?? ""
        let operation = (json["operation"] as? String) ?? ""
        let args = (json["arguments"] as? [String: Any]) ?? [:]

        guard !id.isEmpty,
              !operation.isEmpty,
              id.count <= Self.maxRequestIdChars,
              operation.count <= Self.maxOperationChars else {
            if !id.isEmpty && id.count <= Self.maxRequestIdChars {
                replyControlError(id: id, message: "Invalid request envelope")
            }
            return
        }

        guard activeRequestIds.insert(id).inserted else {
            replyControlError(id: id, message: "Request id is already active")
            return
        }

        dispatchOperation(id: id, operation: operation, args: args)
    }

    private func handleByteFrame(op: String, frame: [String: Any]) {
        let requestId = (frame["requestId"] as? String) ?? ""
        let generation = frame["generation"] as? String
        let meta = (frame["meta"] as? [String: Any]) ?? [:]
        let b64 = (frame["bytes"] as? String) ?? ""

        guard op == "transfer.chunk", !requestId.isEmpty else {
            replyByteFrame(op: op, requestId: requestId, generation: generation, meta: [
                "ok": false,
                "error": "Unsupported byte frame operation",
            ])
            return
        }

        let transferRequestId = (meta["requestId"] as? String) ?? ""
        let sequence = (meta["sequence"] as? NSNumber)?.intValue ?? -1

        autoreleasepool {
            guard let payload = Data(base64Encoded: b64) else {
                replyByteFrame(op: op, requestId: requestId, generation: generation, meta: [
                    "ok": false,
                    "refused": "malformed",
                    "error": "Invalid base64 chunk payload",
                ])
                return
            }
            do {
                let result = try documents.appendTransferChunk(
                    requestId: transferRequestId,
                    generation: generation,
                    sequence: sequence,
                    bytes: payload
                )
                replyByteFrame(op: op, requestId: requestId, generation: generation, meta: [
                    "ok": true,
                    "result": result,
                ])
            } catch {
                replyByteFrame(op: op, requestId: requestId, generation: generation, meta: [
                    "ok": false,
                    "error": error.localizedDescription,
                ])
            }
        }
    }

    private func dispatchOperation(id: String, operation: String, args: [String: Any]) {
        func ok(_ result: [String: Any] = [:]) {
            activeRequestIds.remove(id)
            replyControlSuccess(id: id, result: result)
        }
        func fail(_ message: String) {
            activeRequestIds.remove(id)
            replyControlError(id: id, message: message)
        }

        do {
            switch operation {
            case "platform.state":
                var state = buildPlatformState()
                if let controller = hostController {
                    state["windowInsets"] = controller.currentWindowInsets()
                }
                ok(state)

            case "page.ready":
                documents.markPageReady()
                hostController?.onPageReady()
                ok()

            case "window.theme":
                let dark = (args["dark"] as? Bool) == true
                hostController?.applyPageTheme(dark: dark)
                ok()

            case "window.requestClose":
                ok()
                if UIApplication.shared.openSessions.count > 1,
                   let sceneSession = hostController?.view.window?.windowScene?.session {
                    UIApplication.shared.requestSceneSessionDestruction(sceneSession, options: nil) { _ in }
                }

            case "window.closeApproved":
                let token = (args["closeToken"] as? NSNumber)?.intValue ?? 0
                if UIApplication.shared.openSessions.count > 1,
                   let sceneSession = hostController?.view.window?.windowScene?.session {
                    ok(["closeToken": token, "closing": true])
                    UIApplication.shared.requestSceneSessionDestruction(sceneSession, options: nil) { _ in }
                } else {
                    ok(["closeToken": token, "cancelled": true])
                }

            case "window.cancelClose":
                let token = (args["closeToken"] as? NSNumber)?.intValue ?? 0
                ok(["closeToken": token, "cancelled": true])

            case "window.checkpointCompleted":
                let cp = (args["checkpoint"] as? NSNumber)?.intValue ?? 0
                if let pending = pendingCheckpoints.removeValue(forKey: cp) {
                    pending.timeoutTask.cancel()
                    pending.completion()
                }
                ok()

            case "document.dirty":
                documentDirty = (args["dirty"] as? Bool) == true
                ok()

            case "document.title":
                let title = String((args["title"] as? String ?? "Watercolor").prefix(160))
                hostController?.updateSceneTitle(title)
                ok()

            case "file.open":
                let purpose = args["purpose"] as? String
                documents.presentOpenPicker(purpose: purpose) { result in
                    ok(result)
                }

            case "file.readCurrent":
                let authority = (args["documentAuthority"] as? String) ?? ""
                let requestEpoch = committedPageEpoch
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    do {
                        let result = try await self.documents.readCurrentDocumentOffMainActor(authority: authority)
                        guard self.committedPageEpoch == requestEpoch else { return }
                        ok(result)
                    } catch {
                        guard self.committedPageEpoch == requestEpoch else { return }
                        fail(error.localizedDescription)
                    }
                }

            case "file.checkExternal":
                let authority = (args["documentAuthority"] as? String) ?? ""
                let requestEpoch = committedPageEpoch
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    let result = await self.documents.checkExternalChangeOffMainActor(authority: authority)
                    guard self.committedPageEpoch == requestEpoch else { return }
                    ok(result)
                }

            case "document.acceptOpened":
                ok(documents.acceptOpened(args))

            case "document.detach":
                documents.detachCurrentFile()
                ok()

            case "document.ackSaveResult":
                let reqId = (args["requestId"] as? String) ?? ""
                let digest = (args["payloadDigest"] as? String) ?? ""
                ok(["acknowledged": documents.acknowledgeSaveReceipt(requestId: reqId, payloadDigest: digest)])

            case "intake.clear":
                let intakeId = (args["intakeId"] as? NSNumber)?.intValue ?? 0
                documents.clearIntake(intakeId: intakeId)
                ok()

            case "transfer.begin":
                ok(try documents.beginTransfer(args))

            case "transfer.end":
                ok(try documents.finishTransfer(args))

            case "transfer.cancel":
                let reqId = (args["requestId"] as? String) ?? ""
                ok(documents.cancelTransfer(requestId: reqId))

            case "document.print":
                let name = String((args["name"] as? String ?? "Painting").prefix(160))
                let started = hostController?.printCurrentPage(jobName: name) ?? false
                ok(["started": started])

            case "clipboard.write":
                let text = (args["text"] as? String) ?? ""
                UIPasteboard.general.string = text
                ok(["copied": true])

            case "external.open":
                let rawURL = String((args["url"] as? String ?? "").prefix(2048))
                hostController?.openExternalURL(rawURL) { opened in
                    ok(["opened": opened])
                } ?? ok(["opened": false])

            case "recent.note":
                let name = String((args["name"] as? String ?? "Painting.ora").prefix(240))
                let path = String((args["path"] as? String ?? "").prefix(1024))
                let authority = String((args["documentAuthority"] as? String ?? "").prefix(256))
                documents.noteRecent(name: name, path: path, authority: authority)
                ok()

            case "recent.open":
                let path = String((args["path"] as? String ?? "").prefix(1024))
                let requestEpoch = committedPageEpoch
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    do {
                        try await self.documents.openRecentOffMainActor(path: path)
                        guard self.committedPageEpoch == requestEpoch else { return }
                        ok()
                    } catch {
                        guard self.committedPageEpoch == requestEpoch else { return }
                        fail(error.localizedDescription)
                    }
                }

            case "resources.status", "resources.ensure":
                let resourceId = String((args["id"] as? String ?? "").prefix(160))
                let status = assetServer.hasPlugin(resourceId) ? "ready" : "absent"
                ok(["status": status])

            case "haptics.trigger":
                let kind = String((args["kind"] as? String ?? "selection").prefix(48))
                let x = (args["x"] as? NSNumber)?.doubleValue
                let y = (args["y"] as? NSNumber)?.doubleValue
                hostController?.triggerHaptic(kind: kind, x: x, y: y)
                ok(["triggered": true])

            case "controls.describe":
                do { try controlStore?.applyDescribeDictionary(args) } catch { controlStore?.noteReadFailure("describe", error); throw error }
                ok()

            case "controls.state":
                do { try controlStore?.applyStateDictionary(args) } catch { controlStore?.noteReadFailure("state", error); throw error }
                hostController?.handleControlStateUpdated()
                ok()

            case "controls.result":
                let reqId = (args["requestId"] as? String) ?? ""
                let replyEpoch = (args["pageEpoch"] as? NSNumber)?.intValue
                if let replyEpoch, replyEpoch != committedPageEpoch {
                    ok()
                    return
                }
                let succeeded = (args["ok"] as? Bool) == true
                let val = args.keys.contains("value") ? ControlValue(anyObject: args["value"]) : nil
                let reason = args["reason"] as? String
                if !reqId.isEmpty, let waiter = pendingControlInvokes.removeValue(forKey: reqId) {
                    waiter.timeoutTask.cancel()
                    if waiter.pageEpoch == committedPageEpoch {
                        waiter.continuation.resume(
                            returning: ControlInvokeResult(requestId: reqId, ok: succeeded, value: val, reason: reason)
                        )
                    } else {
                        waiter.continuation.resume(
                            returning: ControlInvokeResult(requestId: reqId, ok: false, value: nil, reason: "reloaded")
                        )
                    }
                }
                ok()

            default:
                fail("Unsupported operation: \(operation)")
            }
        } catch {
            fail(error.localizedDescription)
        }
    }

    private func buildPlatformState() -> [String: Any] {
        let multipleScenes = UIApplication.shared.openSessions.count > 1
        let capabilities: [String: Bool] = [
            "documentPicker": true,
            "saveAs": true,
            "artifactExport": true,
            "currentDocumentRead": true,
            "openedFileBinding": true,
            "saveInPlace": true,
            "fileDetach": true,
            "share": true,
            "print": true,
            "clipboardWrite": true,
            "externalOpen": true,
            "recents": true,
            "ownsRecoveryWriterBoundary": true,
            "windowClose": multipleScenes,
            "windowTheme": true,
            "windowDocumentState": true,
            "resources": true,
            "haptics": true,
            "pencilExtended": true,
            "binaryTransport": false,
            "carriedFeaturesAvailable": true,
        ]

        var state: [String: Any] = [
            "platformId": "ios",
            "capabilities": capabilities,
            "recents": documents.recentFiles(),
            "pendingIntake": documents.hasPendingIntake,
            "featureSwitches": hostController?.featureSwitches.dictionary() ?? [:],
            "pencil": [
                "prefersPencilOnlyDrawing": UIPencilInteraction.prefersPencilOnlyDrawing,
                "prefersHoverToolPreview": UIPencilInteraction.prefersHoverToolPreview,
            ],
        ]
        for (k, v) in documents.currentBindingFields() {
            state[k] = v
        }
        return state
    }


    private func replyControlSuccess(id: String, result: [String: Any]) {
        postToChannel("host", object: [
            "type": "response",
            "id": id,
            "ok": true,
            "result": result,
        ])
    }

    private func replyControlError(id: String, message: String) {
        postToChannel("host", object: [
            "type": "response",
            "id": id,
            "ok": false,
            "error": message,
        ])
    }

    private func replyByteFrame(op: String, requestId: String, generation: String?, meta: [String: Any]) {
        var frame: [String: Any] = [
            "v": 1,
            "op": op,
            "requestId": requestId,
            "meta": meta,
        ]
        if let generation {
            frame["generation"] = generation
        } else {
            frame["generation"] = NSNull()
        }
        postToChannel("host", object: frame)
    }

    private func postToChannel(_ channel: String, object: [String: Any]) {
        guard isBridgeAdmitted else { return }
        #if DEBUG
        outgoingChannelObserverForTesting?(channel, object)
        #endif
        guard let webView else { return }
        autoreleasepool {
            guard let jsonData = try? JSONSerialization.data(withJSONObject: object, options: []) else {
                return
            }
            let b64 = jsonData.base64EncodedString()
            webView.evaluateJavaScript("window.__rapierDeliver && window.__rapierDeliver('\(channel)', '\(b64)');", completionHandler: nil)
        }
    }
}
