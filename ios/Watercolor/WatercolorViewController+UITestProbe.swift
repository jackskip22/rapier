// SPDX-License-Identifier: AGPL-3.0-only
#if DEBUG
import CoreGraphics
import Foundation
import ImageIO
import UIKit
import WebKit

extension WatercolorViewController {
    static func makeUITestRecorderScript() -> WKUserScript {
        let js = """
        (function () {
          var diag = {
            pointerTypes: {},
            lastPointers: [],
            penSample: null,
            focusEvents: [],
            bootEvents: [],
            errors: [],
            webgpuChecked: false,
            webgpuAvailable: false,
            webgpuAdapter: false,
            webgpuError: '',
            lastSaveResult: null,
            lastShareDone: false,
            lastAction: ''
          };
          window.__watercolorTestDiag = diag;
          function sourceName(source) {
            var text = String(source || '');
            if (text.startsWith('data:')) return text.split(',')[0].slice(0, 120) + ',[omitted]';
            return text.slice(0, 300);
          }
          diag.describeScript = function (script) {
            return script ? {id: script.id || '', type: script.type || '', src: sourceName(script.src),
              async: script.async === true, defer: script.defer === true} : null;
          };
          function recordBoot(event) {
            diag.bootEvents.push({timestamp: Date.now(), event: event.type, readyState: document.readyState,
              scriptCount: document.scripts.length});
            if (diag.bootEvents.length > 16) diag.bootEvents.shift();
          }
          recordBoot({type: 'documentStart'});
          document.addEventListener('readystatechange', recordBoot);
          document.addEventListener('DOMContentLoaded', recordBoot, {once: true});
          window.addEventListener('load', recordBoot, {once: true});
          function recordError(error) {
            diag.errors.push(error);
            if (diag.errors.length > 16) diag.errors.shift();
          }
          window.addEventListener('error', function (event) {
            recordError({timestamp: Date.now(), kind: 'error', name: event.error && event.error.name || '',
              message: String(event.message || '').slice(0, 500),
              source: sourceName(event.filename || event.target && event.target.src),
              line: event.lineno || 0, column: event.colno || 0});
          }, true);
          window.addEventListener('unhandledrejection', function (event) {
            var reason = event.reason;
            recordError({timestamp: Date.now(), kind: 'unhandledrejection',
              name: reason && typeof reason.name === 'string' ? reason.name : typeof reason,
              message: reason && typeof reason.message === 'string' ? reason.message.slice(0, 500) : '',
              source: '', line: 0, column: 0});
          });
          function describeFocus(element) {
            if (!element) return null;
            var inert = element.closest ? element.closest('[inert]') : null;
            return {
              tag: element === window ? 'WINDOW' : element === document ? 'DOCUMENT' : element.tagName || '',
              id: element.id || '',
              type: element.getAttribute ? element.getAttribute('type') || '' : '',
              className: element.getAttribute ? element.getAttribute('class') || '' : '',
              editable: element.isContentEditable === true,
              inputMode: element.getAttribute ? element.getAttribute('inputmode') || '' : '',
              inertOwner: inert ? inert.id || inert.tagName || '' : ''
            };
          }
          diag.readFocus = function () {
            return {
              capturedAt: Date.now(),
              documentHasFocus: document.hasFocus(),
              activeFocus: describeFocus(document.activeElement),
              focusEvents: diag.focusEvents.slice()
            };
          };
          function recordFocus(event) {
            diag.focusEvents.push({
              timestamp: Date.now(),
              event: event.type,
              target: describeFocus(event.target),
              relatedTarget: describeFocus(event.relatedTarget),
              activeFocus: describeFocus(document.activeElement),
              documentHasFocus: document.hasFocus()
            });
            if (diag.focusEvents.length > 32) diag.focusEvents.shift();
          }
          window.addEventListener('focusin', recordFocus, true);
          window.addEventListener('focusout', recordFocus, true);
          window.addEventListener('focus', recordFocus);
          window.addEventListener('blur', recordFocus);
          function recordPointer(e) {
            var targetTag = e.target && e.target.tagName ? String(e.target.tagName) : '';
            diag.lastPointers.push({
              t: e.type, ptr: e.pointerId, pt: e.pointerType || '',
              w: Math.round((e.width || 0) * 10) / 10, h: Math.round((e.height || 0) * 10) / 10,
              x: Math.round(e.clientX || 0), y: Math.round(e.clientY || 0), target: targetTag
            });
            if (diag.lastPointers.length > 16) diag.lastPointers.shift();
          }
          window.addEventListener('pointerdown', function (e) {
            diag.pointerTypes[e.pointerType || 'unknown'] = (diag.pointerTypes[e.pointerType || 'unknown'] || 0) + 1;
            recordPointer(e);
            if (e.pointerType === 'pen') {
              diag.penSample = { pressure: e.pressure, tiltX: e.tiltX, tiltY: e.tiltY, twist: e.twist || 0,
                altitudeAngle: e.altitudeAngle, azimuthAngle: e.azimuthAngle };
            }
          }, true);
          window.addEventListener('pointerup', recordPointer, true);
          window.addEventListener('pointercancel', recordPointer, true);
          window.addEventListener('rapier:platform-save-result', function (e) {
            diag.lastSaveResult = e.detail || null;
          });
          (async function () {
            try {
              diag.webgpuAvailable = !!(navigator && navigator.gpu);
              if (diag.webgpuAvailable) {
                var adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
                diag.webgpuAdapter = !!adapter;
                if (!adapter) diag.webgpuError = 'requestAdapter_returned_null';
              } else {
                diag.webgpuError = 'navigator_gpu_missing';
              }
            } catch (err) {
              diag.webgpuError = String(err && err.message || err);
            } finally {
              diag.webgpuChecked = true;
            }
          })();
          window.__watercolorTestAction = async function (action) {
            diag.lastAction = String(action);
            if (action === 'probePen') {
              var canvas = document.querySelector('canvas, .rapier-draw-canvas') || document.body;
              var rect = canvas.getBoundingClientRect();
              var cx = rect.left + rect.width * 0.55;
              var cy = rect.top + rect.height * 0.48;
              var down = new PointerEvent('pointerdown', {
                bubbles: true, cancelable: true, pointerId: 41, pointerType: 'pen', isPrimary: true,
                clientX: cx, clientY: cy, pressure: 0.68, tiltX: 22, tiltY: -16, altitudeAngle: 1.1104, azimuthAngle: 5.6657, twist: 30, buttons: 1
              });
              var move = new PointerEvent('pointermove', {
                bubbles: true, cancelable: true, pointerId: 41, pointerType: 'pen', isPrimary: true,
                clientX: cx + 60, clientY: cy + 28, pressure: 0.82, tiltX: 26, tiltY: -14, twist: 35, buttons: 1
              });
              var up = new PointerEvent('pointerup', {
                bubbles: true, cancelable: true, pointerId: 41, pointerType: 'pen', isPrimary: true,
                clientX: cx + 60, clientY: cy + 28, pressure: 0, tiltX: 26, tiltY: -14, twist: 35, buttons: 0
              });
              canvas.dispatchEvent(down);
              canvas.dispatchEvent(move);
              canvas.dispatchEvent(up);
              return true;
            }
            if (action === 'tapUnavailablePigment') {
              var swatches = Array.from(document.querySelectorAll('[data-water-pigment]'));
              if (swatches.length <= 5) {
                var paletteBtn = document.querySelector('[data-draw-act="waterPigments"]');
                if (paletteBtn) paletteBtn.click();
                swatches = Array.from(document.querySelectorAll('[data-water-pigment]'));
              }
              if (swatches.length > 5) {
                swatches[5].click();
                return swatches[5].getAttribute('data-water-pigment');
              }
              return null;
            }
            if (action === 'savePainting') {
              var svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="320" height="240" fill="#faf9f6"/></svg>');
              var blob = new Blob([svgBytes], { type: 'image/svg+xml' });
              return await window.RapierPlatform.files.saveAs(blob, 'Simulator-Wash.svg', { documentGeneration: 1, documentRevision: 1 });
            }
            if (action === 'sharePainting') {
              var shareBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><circle cx="160" cy="120" r="72" fill="#2f56c8"/></svg>');
              var shareBlob = new Blob([shareBytes], { type: 'image/svg+xml' });
              var res = await window.RapierPlatform.host.share(shareBlob, 'Watercolor-Share.svg', 'image/svg+xml');
              diag.lastShareDone = !!res;
              return res;
            }
            if (action === 'seedPainting') {
              var c = document.createElement('canvas');
              c.width = 240; c.height = 160;
              var ctx = c.getContext('2d');
              if (ctx) {
                ctx.strokeStyle = 'rgba(47, 86, 200, 0.72)';
                ctx.lineCap = 'round';
                ctx.lineWidth = 28;
                ctx.beginPath();
                ctx.moveTo(32, 112);
                ctx.bezierCurveTo(84, 34, 152, 128, 208, 48);
                ctx.stroke();
              }
              var dataUrl = c.toDataURL('image/png');
              var base64 = dataUrl.split(',')[1] || '';
              if (window.RapierControls && typeof window.RapierControls.invoke === 'function') {
                return await window.RapierControls.invoke('canvas.addImage', JSON.stringify({
                  name: 'study.png',
                  mime: 'image/png',
                  base64: base64
                }));
              }
              return null;
            }
            return null;
          };
        })();
        """
        return WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }

    private final class UITestActionButton: UIButton {
        private var customActivationPoint: CGPoint?

        override var accessibilityActivationPoint: CGPoint {
            get {
                if let customActivationPoint {
                    return customActivationPoint
                }
                let screenRect = UIAccessibility.convertToScreenCoordinates(bounds, in: self)
                if !screenRect.isEmpty && !screenRect.isNull {
                    return CGPoint(x: screenRect.midX, y: screenRect.midY)
                }
                return super.accessibilityActivationPoint
            }
            set {
                customActivationPoint = newValue
                super.accessibilityActivationPoint = newValue
            }
        }

        override func accessibilityActivate() -> Bool {
            sendActions(for: .touchUpInside)
            return true
        }
    }

    var uiTestButtonsForTesting: [UIButton] { uiTestButtons }
    var uiTestStatusValueForTesting: String? { uiTestStatusView?.accessibilityValue }

    func installUITestProbeViewForTesting(includeScenarioProbes: Bool, startPollTimer: Bool = false) {
        installUITestProbeView(includeScenarioProbes: includeScenarioProbes, startPollTimer: startPollTimer)
    }

    func uiTestProbeHierarchySnapshotForTesting() -> [String: Any] {
        uiTestProbeHierarchySnapshot()
    }

    func installUITestProbeView(
        includeScenarioProbes: Bool = ProcessInfo.processInfo.arguments.contains("-UITestScenarioProbes"),
        startPollTimer: Bool = true
    ) {
        guard uiTestStatusView == nil else { return }
        let probe = UIView(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
        probe.backgroundColor = .clear
        probe.isUserInteractionEnabled = false
        probe.isAccessibilityElement = true
        probe.accessibilityIdentifier = "watercolor-uitest-status"
        probe.accessibilityLabel = "Watercolor UI Test Status"
        probe.accessibilityValue = "{}"
        view.addSubview(probe)
        self.uiTestStatusView = probe

        var actions: [(String, Selector)] = [
            ("uitest-probe-pen", #selector(runUITestProbePen)),
            ("uitest-tap-unavailable", #selector(runUITestTapUnavailable)),
            ("uitest-save-painting", #selector(runUITestSavePainting)),
            ("uitest-share-painting", #selector(runUITestSharePainting)),
            ("uitest-seed-painting", #selector(runUITestSeedPainting)),
        ]
        if includeScenarioProbes {
            actions.append(contentsOf: [
                ("uitest-reopen-saved", #selector(runUITestReopenSaved)),
                ("uitest-open-empty", #selector(runUITestOpenEmpty)),
                ("uitest-open-unsupported", #selector(runUITestOpenUnsupported)),
                ("uitest-open-48mp", #selector(runUITestOpen48MP)),
                ("uitest-save-fulldisk", #selector(runUITestSaveFullDisk)),
            ])
        }
        for item in actions {
            let btn = UITestActionButton(type: .custom)
            btn.alpha = 1.0
            btn.backgroundColor = UIColor.white.withAlphaComponent(0.015)
            btn.isOpaque = false
            btn.isAccessibilityElement = true
            btn.accessibilityTraits = .button
            btn.accessibilityIdentifier = item.0
            btn.accessibilityLabel = item.0
            btn.addTarget(self, action: item.1, for: .touchUpInside)
            view.addSubview(btn)
            uiTestButtons.append(btn)
        }
        layoutUITestButtons()

        if startPollTimer {
            uiTestPollTask?.cancel()
            uiTestPollTask = Task { @MainActor [weak self] in
                while !Task.isCancelled {
                    try? await Task.sleep(for: .milliseconds(350))
                    guard !Task.isCancelled, let self else { break }
                    self.refreshUITestStatus()
                }
            }
        }
    }

    func layoutUITestButtons() {
        guard !uiTestButtons.isEmpty else { return }
        var visibleBounds = view.bounds
        if let window = view.window {
            let inViewFromWindow = view.convert(window.bounds, from: window)
            let winIntersect = visibleBounds.intersection(inViewFromWindow)
            if !winIntersect.isNull && !winIntersect.isEmpty {
                visibleBounds = winIntersect
            }
            if let sceneSpace = window.windowScene?.coordinateSpace {
                let inViewFromScene = view.convert(sceneSpace.bounds, from: sceneSpace)
                let sceneIntersect = visibleBounds.intersection(inViewFromScene)
                if !sceneIntersect.isNull && !sceneIntersect.isEmpty {
                    visibleBounds = sceneIntersect
                }
            }
        }
        let safe = view.safeAreaInsets
        let minVisibleX = max(visibleBounds.minX, safe.left)
        let maxVisibleX = min(visibleBounds.maxX, view.bounds.width - safe.right)
        let minVisibleY = max(visibleBounds.minY, safe.top)
        let maxVisibleY = min(visibleBounds.maxY, view.bounds.height - safe.bottom)

        let buttonSize: CGFloat = 28
        let step: CGFloat = 32
        let columns = uiTestButtons.count > 5 ? 2 : 1
        let rows = (uiTestButtons.count + columns - 1) / columns
        let trailingInset: CGFloat = visibleBounds.width >= 600 ? 48 : 16
        let baseRightX = max(minVisibleX + CGFloat(columns) * step + 8, maxVisibleX - trailingInset)
        let totalHeight = CGFloat(rows) * step - (step - buttonSize)
        let minStartY = minVisibleY + 148
        let maxStartY = max(minStartY, maxVisibleY - 196 - totalHeight)
        let idealStartY = visibleBounds.minY + (visibleBounds.height - totalHeight) * 0.5
        let startY = min(max(idealStartY, minStartY), maxStartY)
        for (index, button) in uiTestButtons.enumerated() {
            let col = index / rows
            let row = index % rows
            let x = baseRightX - CGFloat(col + 1) * buttonSize - CGFloat(col) * (step - buttonSize)
            let y = startY + CGFloat(row) * step
            let targetFrame = CGRect(x: x, y: y, width: buttonSize, height: buttonSize)
            if button.frame != targetFrame {
                button.frame = targetFrame
            }
            view.bringSubviewToFront(button)
        }
    }

    @objc private func runUITestProbePen() {
        webView?.evaluateJavaScript("window.__watercolorTestAction && window.__watercolorTestAction('probePen');", completionHandler: nil)
    }

    @objc private func runUITestTapUnavailable() {
        webView?.evaluateJavaScript("window.__watercolorTestAction && window.__watercolorTestAction('tapUnavailablePigment');", completionHandler: nil)
    }

    @objc private func runUITestSavePainting() {
        webView?.evaluateJavaScript("window.__watercolorTestAction && window.__watercolorTestAction('savePainting');", completionHandler: nil)
    }

    @objc private func runUITestSharePainting() {
        webView?.evaluateJavaScript("window.__watercolorTestAction && window.__watercolorTestAction('sharePainting');", completionHandler: nil)
    }

    @objc private func runUITestSeedPainting() {
        webView?.evaluateJavaScript("window.__watercolorTestAction && window.__watercolorTestAction('seedPainting');", completionHandler: nil)
    }

    @objc private func runUITestReopenSaved() {
        let baseDocsDir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        let savesDir = baseDocsDir.appendingPathComponent("UITestSaves", isDirectory: true)
        let saved = ["Painting.jxl", "Painting.ora", "Simulator-Wash.svg"]
            .map { savesDir.appendingPathComponent($0, isDirectory: false) }
            .first { FileManager.default.fileExists(atPath: $0.path) }
            ?? savesDir.appendingPathComponent("Simulator-Wash.svg", isDirectory: false)
        Task { @MainActor [weak self] in
            guard let self else { return }
            _ = await self.controlStore.invoke("new")
            self.documents.detachCurrentFile()
            self.publishUITestStatus()
            self.documents.enqueueExternalURL(saved)
        }
    }

    @objc private func runUITestOpenEmpty() {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("uitest-empty.svg", isDirectory: false)
        try? Data().write(to: url, options: .atomic)
        documents.enqueueExternalURL(url)
    }

    @objc private func runUITestOpenUnsupported() {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("uitest-archive.zip", isDirectory: false)
        try? Data([0x50, 0x4B, 0x03, 0x04, 0x00, 0x01, 0x02, 0x03]).write(to: url, options: .atomic)
        documents.enqueueExternalURL(url)
    }

    @objc private func runUITestOpen48MP() {
        documents.detachCurrentFile()
        publishUITestStatus()
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("uitest-48mp.jpg", isDirectory: false)
        Task.detached(priority: .userInitiated) { [weak self] in
            autoreleasepool {
                let width = 8064
                let height = 6048
                let space = CGColorSpaceCreateDeviceGray()
                if let ctx = CGContext(
                    data: nil,
                    width: width,
                    height: height,
                    bitsPerComponent: 8,
                    bytesPerRow: width,
                    space: space,
                    bitmapInfo: CGImageAlphaInfo.none.rawValue
                ) {
                    ctx.setFillColor(gray: 0.9, alpha: 1.0)
                    ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
                    if let cg = ctx.makeImage(),
                       let dest = CGImageDestinationCreateWithURL(url as CFURL, "public.jpeg" as CFString, 1, nil) {
                        CGImageDestinationAddImage(dest, cg, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
                        _ = CGImageDestinationFinalize(dest)
                    }
                }
            }
            await MainActor.run {
                self?.documents.enqueueExternalURL(url)
            }
        }
    }

    @objc private func runUITestSaveFullDisk() {
        let originalProvider = documents.availableDiskCapacityProvider
        documents.availableDiskCapacityProvider = { _ in 0 }
        defer { documents.availableDiskCapacityProvider = originalProvider }
        let payload = Data("<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>".utf8)
        do {
            _ = try documents.beginTransfer([
                "purpose": "saveAs",
                "requestId": "uitest-fulldisk-\(UUID().uuidString)",
                "name": "FullDisk.svg",
                "mime": "image/svg+xml",
                "payloadLength": payload.count,
                "payloadDigest": WatercolorDocuments.sha256Hex(payload),
            ])
        } catch {
            controlStore.postLocalNotice(error.localizedDescription)
            publishUITestStatus()
        }
    }

    private func uiTestFirstResponder(in root: UIView) -> UIResponder? {
        if root.isFirstResponder { return root }
        if let controller = root.next as? UIViewController, controller.isFirstResponder { return controller }
        for child in root.subviews {
            if let responder = uiTestFirstResponder(in: child) { return responder }
        }
        return nil
    }

    private func uiTestNativeFocusSnapshot() -> [String: Any] {
        var responder: UIResponder?
        if let window = view.window {
            let windows = window.windowScene?.windows ?? [window]
            for candidate in windows.filter({ $0.isKeyWindow }) + windows.filter({ !$0.isKeyWindow }) {
                if let found = uiTestFirstResponder(in: candidate) {
                    responder = found
                    break
                }
            }
        } else {
            responder = uiTestFirstResponder(in: view)
        }
        if responder == nil, isFirstResponder { responder = self }
        var snapshot: [String: Any] = [
            "capturedAt": Date().timeIntervalSince1970 * 1000,
            "keyboardBottomInset": Double(keyboardBottomInset),
            "nativeFirstResponder": NSNull(),
        ]
        if let responder {
            snapshot["nativeFirstResponder"] = [
                "className": String(describing: type(of: responder)),
                "accessibilityIdentifier": (responder as? UIView)?.accessibilityIdentifier ?? "",
            ]
        }
        return snapshot
    }

    func recordUITestKeyboardEvent(_ name: String, frame: CGRect? = nil) {
        guard uiTestMode else { return }
        uiTestKeyboardEventSequence += 1
        let sequence = uiTestKeyboardEventSequence
        let pageEpoch = controlStore.pageEpoch
        var event = uiTestNativeFocusSnapshot()
        event["sequence"] = sequence
        event["event"] = name
        event["pageEpoch"] = pageEpoch
        event["pageFocus"] = NSNull()
        if let frame {
            event["keyboardFrame"] = [
                "x": Double(frame.minX), "y": Double(frame.minY),
                "width": Double(frame.width), "height": Double(frame.height),
            ]
        }
        uiTestKeyboardEvents.append(event)
        if uiTestKeyboardEvents.count > 32 { uiTestKeyboardEvents.removeFirst() }
        guard let webView else { return }
        let query = "JSON.stringify(window.__watercolorTestDiag && window.__watercolorTestDiag.readFocus ? window.__watercolorTestDiag.readFocus() : null);"
        webView.evaluateJavaScript(query) { [weak self, weak webView] result, _ in
            guard let text = result as? String else { return }
            MainActor.assumeIsolated {
                guard let self, let webView, self.webView === webView, self.controlStore.pageEpoch == pageEpoch,
                      let data = text.data(using: .utf8),
                      let focus = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                      let index = self.uiTestKeyboardEvents.firstIndex(where: { ($0["sequence"] as? Int) == sequence }) else { return }
                self.uiTestKeyboardEvents[index]["pageFocus"] = focus
            }
        }
    }

    func recordUITestNavigationEvent(_ name: String, error: Error? = nil) {
        guard uiTestMode else { return }
        uiTestNavigationEventSequence += 1
        var event: [String: Any] = [
            "sequence": uiTestNavigationEventSequence,
            "event": name,
            "capturedAt": Date().timeIntervalSince1970 * 1000,
            "pageEpoch": controlStore.pageEpoch,
            "pageLoaded": pageLoaded,
            "bridgeAdmitted": bridge.isBridgeAdmitted,
            "navigationInFlight": navigationInFlight,
            "nativeIsLoading": webView?.isLoading ?? false,
            "nativeEstimatedProgress": webView?.estimatedProgress ?? 0,
            "serverGeneration": assetServer.generation,
        ]
        if let error {
            let failure = error as NSError
            event["errorDomain"] = failure.domain
            event["errorCode"] = failure.code
        }
        uiTestNavigationEvents.append(event)
        if uiTestNavigationEvents.count > 32 {
            uiTestNavigationEvents.removeFirst(uiTestNavigationEvents.count - 32)
        }
        publishUITestStatus()
    }

    func resetUITestPageProbe() {
        guard uiTestMode else { return }
        uiTestStatusReadSequence += 1
        uiTestStatusReadInFlight = false
        uiTestStatusReadError = ""
        uiTestLastPageStatus = [:]
        publishUITestStatus()
    }

    private static func styleName(_ style: UIUserInterfaceStyle?) -> String {
        switch style {
        case .dark: return "dark"
        case .light: return "light"
        default: return "unspecified"
        }
    }

    private static func uiTestRectDict(_ rect: CGRect) -> [String: Double] {
        guard !rect.isNull, rect.origin.x.isFinite, rect.origin.y.isFinite, rect.width.isFinite, rect.height.isFinite else {
            return ["x": 0, "y": 0, "width": 0, "height": 0]
        }
        return [
            "x": Double(rect.origin.x),
            "y": Double(rect.origin.y),
            "width": Double(rect.size.width),
            "height": Double(rect.size.height),
        ]
    }

    private func uiTestProbeHierarchySnapshot() -> [String: Any] {
        let reopenSummary: [String: Any]
        if let reopenBtn = uiTestButtons.first(where: { $0.accessibilityIdentifier == "uitest-reopen-saved" }) {
            reopenSummary = [
                "installed": true,
                "frameInView": Self.uiTestRectDict(reopenBtn.frame),
                "isHidden": reopenBtn.isHidden,
                "alpha": Double(reopenBtn.alpha),
            ]
        } else {
            reopenSummary = ["installed": false]
        }
        return [
            "windowSlot": windowSlot,
            "viewBounds": Self.uiTestRectDict(view.bounds),
            "presentedController": presentedViewController.map { String(describing: type(of: $0)) } ?? "",
            "reopenProbe": reopenSummary,
        ]
    }

    func publishUITestStatus() {
        guard let probe = uiTestStatusView else { return }
        var status = uiTestLastPageStatus
        let nativeFocus = uiTestNativeFocusSnapshot()
        status["nativeFocusCapturedAt"] = nativeFocus["capturedAt"]
        status["keyboardBottomInset"] = nativeFocus["keyboardBottomInset"]
        status["nativeFirstResponder"] = nativeFocus["nativeFirstResponder"]
        status["nativeKeyboardEvents"] = uiTestKeyboardEvents
        status["nativeNavigationEvents"] = uiTestNavigationEvents
        status["nativeIsLoading"] = webView?.isLoading ?? false
        status["nativeEstimatedProgress"] = webView?.estimatedProgress ?? 0
        status["navigationInFlight"] = navigationInFlight
        status["pageLoaded"] = pageLoaded
        status["bridgeAdmitted"] = bridge.isBridgeAdmitted
        status["serverGeneration"] = assetServer.generation
        status["pageStatusReadInFlight"] = uiTestStatusReadInFlight
        status["pageStatusReadError"] = uiTestStatusReadError
        status["systemUserInterfaceStyle"] = Self.styleName(view.window?.windowScene?.traitCollection.userInterfaceStyle)
        status["effectiveUserInterfaceStyle"] = Self.styleName(traitCollection.userInterfaceStyle)
        status["windowOverrideUserInterfaceStyle"] = Self.styleName(view.window?.overrideUserInterfaceStyle)
        status["isDarkTheme"] = isDarkTheme
        status["preferredStatusBarStyle"] = preferredStatusBarStyle == .lightContent ? "lightContent" : "darkContent"
        status["swiftNativeCameraActive"] = nativeCameraGestureActive
        status["boundDocumentName"] = documents.boundDocument?.name ?? ""
        status["lastCompletedIntakeName"] = documents.lastCompletedIntakeNameForTesting
        status["localNoticeMessage"] = controlStore.localNotice?.message ?? ""
        status["lastControlInvokeId"] = controlStore.lastInvokeControlId
        status["lastControlInvokeOk"] = controlStore.lastInvokeResult?.ok ?? false
        status["lastControlInvokeReason"] = controlStore.lastInvokeResult?.reason ?? ""
        status["uiTestProbeDiagnostics"] = uiTestProbeHierarchySnapshot()
        guard let merged = try? JSONSerialization.data(withJSONObject: status, options: [.sortedKeys]),
              let value = String(data: merged, encoding: .utf8) else { return }
        probe.accessibilityValue = value
    }

    private func refreshUITestStatus() {
        guard let webView, uiTestStatusView != nil else { return }
        if let scene = view.window?.windowScene, scene.activationState == .background {
            return
        }
        if uiTestStatusReadInFlight {
            publishUITestStatus()
            return
        }
        uiTestStatusReadInFlight = true
        uiTestStatusReadSequence += 1
        let sequence = uiTestStatusReadSequence
        let pageEpoch = controlStore.pageEpoch
        let query = """
        (function () {
          var p = window.RapierPlatform;
          var diag = window.__watercolorTestDiag || {};
          var bar = document.querySelector('.rapier-draw-toolbar');
          var box = bar ? bar.getBoundingClientRect() : null;
          var focus = diag.readFocus ? diag.readFocus() : {};
          var hint = document.querySelector('.rapier-draw-hint');
          var hintBox = hint ? hint.getBoundingClientRect() : null;
          var hintStyle = hint ? getComputedStyle(hint) : null;
          var confirmEl = document.getElementById('confirm-overlay');
          var webConfirmOpen = !!(confirmEl && !confirmEl.inert && confirmEl.getAttribute('aria-hidden') !== 'true');
          var confirmTitleEl = document.getElementById('confirm-title');
          var confirmMsgEl = document.getElementById('confirm-message');
          var drawState = window._rapierDrawPart && window._rapierDrawPart.state;
          var drawShapes = drawState && drawState.recipe && drawState.recipe.shapes;
          var visibleToasts = Array.from(document.querySelectorAll('#toast-root .toast')).filter(function (el) {
            if (el.hidden) return false;
            var r = el.getBoundingClientRect();
            var s = getComputedStyle(el);
            return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0;
          });
          var recoveryToastVisible = visibleToasts.some(function (el) {
            return (el.textContent || '').indexOf('Unfinished drawing kept') >= 0;
          });
          var ctrlState = window.RapierControls && typeof window.RapierControls.state === 'function' ? window.RapierControls.state() : null;
          var nativeConfirm = null;
          try {
            if (ctrlState && ctrlState.values && ctrlState.values.confirmJson) {
              nativeConfirm = JSON.parse(ctrlState.values.confirmJson);
            }
          } catch (_) {}
          var confirmOpen = !!(nativeConfirm || webConfirmOpen);
          function frame(selector) {
            var element = document.querySelector(selector);
            if (!element) return null;
            var rect = element.getBoundingClientRect();
            return {x: rect.x, y: rect.y, width: rect.width, height: rect.height};
          }
          return JSON.stringify({
            pageStatusCapturedAt: Date.now(),
            locationHref: window.location.href,
            readyState: document.readyState,
            bootEvents: diag.bootEvents || [],
            errors: diag.errors || [],
            scriptCount: document.scripts.length,
            currentScript: diag.describeScript ? diag.describeScript(document.currentScript) : null,
            lastScript: diag.describeScript ? diag.describeScript(document.scripts[document.scripts.length - 1]) : null,
            isSecureContext: window.isSecureContext === true,
            nativeChrome: window.__RAPIER_NATIVE_CHROME || '',
            pageToolbarVisible: !!(box && box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < window.innerHeight && getComputedStyle(bar).visibility !== 'hidden'),
            watercolorClass: document.documentElement.classList.contains('rapier-watercolor-app'),
            drawOpen: document.body ? document.body.classList.contains('rapier-draw-open') : false,
            hasCanvas: !!document.querySelector('canvas, .rapier-draw-canvas'),
            viewport: {width: window.innerWidth, height: window.innerHeight},
            stageFrame: frame('.rapier-draw-stage'),
            canvasFrame: frame('.rapier-draw-canvas'),
            paperFrame: frame('.rapier-draw-paper'),
            hintText: hint ? hint.textContent || '' : '',
            hintVisible: !!(hint && hint.textContent.trim() && !hint.hidden && hintBox.width > 0 && hintBox.height > 0 &&
              hintBox.right > 0 && hintBox.left < window.innerWidth && hintBox.bottom > 0 && hintBox.top < window.innerHeight &&
              hintStyle.visibility === 'visible' && hintStyle.display !== 'none' && Number(hintStyle.opacity) > 0),
            focusCapturedAt: focus.capturedAt || null,
            documentHasFocus: focus.documentHasFocus === true,
            activeFocus: focus.activeFocus || null,
            focusEvents: focus.focusEvents || [],
            platformId: p && p.environment ? p.environment.id : '',
            app: p && p.environment ? p.environment.app : '',
            carriedFeaturesAvailable: !!(p && p.environment && p.environment.carriedFeaturesAvailable),
            pointerTypes: diag.pointerTypes || {},
            lastPointers: diag.lastPointers || [],
            penSample: diag.penSample || null,
            webgpuChecked: !!diag.webgpuChecked,
            webgpuAvailable: !!diag.webgpuAvailable,
            webgpuAdapter: !!diag.webgpuAdapter,
            webgpuError: diag.webgpuError || '',
            lastSaveStatus: diag.lastSaveResult ? diag.lastSaveResult.status : '',
            lastSaveVerified: !!(diag.lastSaveResult && diag.lastSaveResult.verified),
            lastShareDone: !!diag.lastShareDone,
            lastAction: diag.lastAction || '',
            shapesCount: Array.isArray(drawShapes) ? drawShapes.length : 0,
            drawTool: drawState ? (drawState.tool || '') : '',
            nativeCameraActive: !!window.__rapierNativeCameraActive,
            canvasTouchesSize: drawState && drawState.canvasTouches ? drawState.canvasTouches.size : -1,
            drawPointerId: drawState && drawState.pointerId != null ? drawState.pointerId : null,
            drawGestureKind: drawState && drawState.gesture ? (drawState.gesture.kind || '') : '',
            drawHeldPress: !!(drawState && drawState.heldPress),
            pencilSuppressTouch: !!(window.__rapierPencilState && window.__rapierPencilState.suppressDirectCanvasTouch),
            progressOpen: !!(ctrlState && ctrlState.values && ctrlState.values.progressJson),
            backupSaved: !!(drawState && Number.isFinite(drawState.backupAt) && drawState.backupAt > 0 && !drawState.backupDirty),
            recoveryToastVisible: recoveryToastVisible,
            visibleToastCount: visibleToasts.length,
            recoveryMessage: ctrlState && ctrlState.values ? (ctrlState.values.recoveryMessage || '') : '',
            recoveryAction: ctrlState && ctrlState.values ? (ctrlState.values.recoveryAction || '') : '',
            noticeMessage: ctrlState && ctrlState.values ? (ctrlState.values.noticeMessage || '') : '',
            nativeNoticeSeq: (drawState && Number.isFinite(drawState.nativeNoticeSeq)) ? drawState.nativeNoticeSeq : 0,
            confirmOpen: confirmOpen,
            confirmNative: !!nativeConfirm,
            confirmWebOpen: webConfirmOpen,
            confirmTitle: nativeConfirm ? (nativeConfirm.title || '') : (webConfirmOpen && confirmTitleEl ? (confirmTitleEl.textContent || '') : ''),
            confirmMessage: nativeConfirm ? (nativeConfirm.message || '') : (webConfirmOpen && confirmMsgEl ? (confirmMsgEl.textContent || '') : ''),
            bodyIsLight: document.body ? document.body.classList.contains('light') : null,
            prefersColorSchemeDark: !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches),
            prefersColorSchemeLight: !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches)
          });
        })();
        """
        webView.evaluateJavaScript(query) { [weak self, weak webView] result, error in
            let text = result as? String
            let failure = error.map { String(String(describing: $0).prefix(500)) } ?? ""
            MainActor.assumeIsolated {
                guard let self, self.uiTestStatusReadSequence == sequence else { return }
                self.uiTestStatusReadInFlight = false
                self.uiTestStatusReadError = failure
                if let webView, self.webView === webView, self.controlStore.pageEpoch == pageEpoch,
                   let text, let data = text.data(using: .utf8),
                   let status = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                    self.uiTestLastPageStatus = status
                }
                self.publishUITestStatus()
            }
        }
    }
}
#endif
