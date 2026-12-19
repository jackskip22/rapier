// SPDX-License-Identifier: AGPL-3.0-only
import CoreGraphics
import CryptoKit
import Darwin
import Foundation
import ImageIO
import LinkPresentation
import UniformTypeIdentifiers
import UIKit
import WebKit
import XCTest
@testable import Watercolor

@MainActor
final class WatercolorHostTests: XCTestCase {
    func testLoopbackAssetServerServesVerifiedPageAndRejectsTraversal() async throws {
        let server = try LocalAssetServer(port: 0)
        defer { server.stop() }

        XCTAssertGreaterThan(server.port, 0)
        XCTAssertEqual(server.manifest.app, "watercolor")
        XCTAssertTrue(server.manifest.carriedParts.contains("drawing"))

        let (htmlData, response) = try await URLSession.shared.data(from: server.pageURL)
        let http = try XCTUnwrap(response as? HTTPURLResponse)
        XCTAssertEqual(http.statusCode, 200)
        XCTAssertEqual(http.value(forHTTPHeaderField: "Content-Security-Policy"), LocalAssetServer.pageCSP)
        XCTAssertEqual(htmlData.count, server.manifest.html.bytes)

        if let firstPart = server.manifest.parts.first {
            let partURL = try XCTUnwrap(URL(string: server.origin + "/parts/" + firstPart.file))
            let (partData, partResp) = try await URLSession.shared.data(from: partURL)
            XCTAssertEqual((partResp as? HTTPURLResponse)?.statusCode, 200)
            XCTAssertEqual(partData.count, firstPart.bytes)
        }

        let traversalURL = try XCTUnwrap(URL(string: server.origin + "/parts/../manifest.json"))
        let (_, badResp) = try await URLSession.shared.data(from: traversalURL)
        XCTAssertEqual((badResp as? HTTPURLResponse)?.statusCode, 404)
    }

    func testEveryWindowSharesOneServerOnTheFixedOrigin() throws {
        let first = try LocalAssetServer.shared()
        let second = try LocalAssetServer.shared()
        XCTAssertTrue(first === second)
        XCTAssertEqual(first.port, LocalAssetServer.fixedPort)
        XCTAssertEqual(first.origin, "http://127.0.0.1:47190")
        first.stop()
    }

    func testChunkedTransferVerifiesSha256AndRetiresReceipts() throws {
        let suiteName = "app.watercolor.tests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let docs = WatercolorDocuments(defaults: defaults)
        let svgPayload = Data("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"120\" height=\"90\"/>".utf8)
        let digest = WatercolorDocuments.sha256Hex(svgPayload)

        let begin = try docs.beginTransfer([
            "purpose": "saveAs",
            "requestId": "req-1",
            "name": "Wash.svg",
            "mime": "image/svg+xml",
            "documentAuthority": "",
            "documentGeneration": 1,
            "documentRevision": 1,
            "payloadLength": svgPayload.count,
            "payloadDigest": digest,
        ])
        XCTAssertEqual(begin["accepted"] as? Bool, true)
        let gen = try XCTUnwrap(begin["generation"] as? String)

        let chunkAck = try docs.appendTransferChunk(
            requestId: "req-1",
            generation: gen,
            sequence: 0,
            bytes: svgPayload
        )
        XCTAssertEqual(chunkAck["received"] as? Int, svgPayload.count)
        XCTAssertEqual(docs.acknowledgeSaveReceipt(requestId: "req-1", payloadDigest: digest), true)
    }

    func testFailedReacquisitionFailsClosedThenRecoversOnTheSamePort() async throws {
        let server = try LocalAssetServer(port: 0)
        defer { server.stop() }
        let port = server.port
        XCTAssertTrue(server.isReady)
        let firstGeneration = server.generation
        XCTAssertEqual(firstGeneration, 1)

        server.stop()
        XCTAssertFalse(server.isReady)
        let blocker = try XCTUnwrap(Self.holdLoopbackPort(port), "could not take the freed port")
        var blockerOpen = true
        defer { if blockerOpen { Darwin.close(blocker) } }

        XCTAssertThrowsError(try server.ensureReady())
        XCTAssertFalse(server.isReady)
        XCTAssertEqual(server.generation, firstGeneration)
        XCTAssertThrowsError(try server.ensureReady())
        XCTAssertFalse(server.isReady)

        Darwin.close(blocker)
        blockerOpen = false
        let recovered = try server.ensureReady()
        XCTAssertTrue(server.isReady)
        XCTAssertEqual(server.port, port)
        XCTAssertEqual(recovered, firstGeneration + 1)
        let (html, response) = try await URLSession.shared.data(from: server.pageURL)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        XCTAssertEqual(html.count, server.manifest.html.bytes)

        let again = try server.ensureReady()
        XCTAssertEqual(again, recovered)
    }

    func testViewControllerAndBridgeGateNavigationAndMessagesOnProvenServerGeneration() async throws {
        let suiteName = "app.watercolor.ios1.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let server = try LocalAssetServer(port: 0)
        defer { server.stop() }
        let port = server.port
        XCTAssertEqual(server.generation, 1)

        server.stop()
        let blocker1 = try XCTUnwrap(Self.holdLoopbackPort(port), "could not hold loopback port for cold-start test")
        var blocker1Open = true
        defer { if blocker1Open { Darwin.close(blocker1) } }

        let controller = try WatercolorViewController(
            windowSlot: 11,
            defaults: defaults,
            assetServer: server
        )
        var outgoingCount = 0
        controller.bridge.outgoingChannelObserverForTesting = { _, _ in
            outgoingCount += 1
        }

        controller.loadViewIfNeeded()
        controller.view.frame = CGRect(x: 0, y: 0, width: 800, height: 600)
        XCTAssertFalse(server.isReady)
        XCTAssertFalse(controller.pageLoaded)
        XCTAssertFalse(controller.navigationInFlight)
        XCTAssertNil(controller.webView?.url)
        XCTAssertTrue(controller.isShowingStartFailure)
        XCTAssertFalse(controller.bridge.isBridgeAdmitted)

        let dirtyMsg = #"{"id":"dirty-1","operation":"document.dirty","arguments":{"dirty":true}}"#
        XCTAssertFalse(controller.bridge.receiveMainFrameScriptMessage(
            name: RapierBridge.hostHandlerName,
            body: dirtyMsg,
            originProtocol: "http",
            originHost: "127.0.0.1",
            originPort: Int(port)
        ))
        XCTAssertFalse(controller.bridge.documentDirty)

        controller.onSceneForeground()
        controller.bridge.sendHostEvent("test.unproven", detail: [:])
        var commandResult: Bool?
        controller.bridge.dispatchNativeCommand("closeTransientUI") { commandResult = $0 }
        XCTAssertEqual(commandResult, false)
        XCTAssertEqual(outgoingCount, 0)

        Darwin.close(blocker1)
        blocker1Open = false
        let gen2 = try server.ensureReady()
        XCTAssertEqual(gen2, 2)
        XCTAssertFalse(server.hasServedPage(inGeneration: gen2))
        controller.bridge.admitVerifiedNavigation(serverGeneration: gen2)
        XCTAssertFalse(controller.bridge.isBridgeAdmitted)

        controller.onSceneForeground()
        let loadDeadline = Date().addingTimeInterval(15)
        while Date() < loadDeadline && !(controller.pageLoaded && controller.bridge.isBridgeAdmitted) {
            try await Task.sleep(for: .milliseconds(50))
        }
        XCTAssertTrue(server.hasServedPage(inGeneration: gen2))
        XCTAssertTrue(controller.pageLoaded)
        XCTAssertFalse(controller.isShowingStartFailure)
        XCTAssertEqual(controller.bridge.admittedServerGeneration, gen2)

        XCTAssertTrue(controller.bridge.receiveMainFrameScriptMessage(
            name: RapierBridge.hostHandlerName,
            body: dirtyMsg,
            originProtocol: "http",
            originHost: "127.0.0.1",
            originPort: Int(port)
        ))
        XCTAssertTrue(controller.bridge.documentDirty)
        let baselineOutgoing = outgoingCount
        controller.bridge.sendHostEvent("test.proven", detail: [:])
        XCTAssertEqual(outgoingCount, baselineOutgoing + 1)

        server.stop()
        let blocker2 = try XCTUnwrap(Self.holdLoopbackPort(port), "could not hold loopback port for mid-session test")
        var blocker2Open = true
        defer { if blocker2Open { Darwin.close(blocker2) } }

        controller.onSceneForeground()
        XCTAssertFalse(controller.bridge.isBridgeAdmitted)
        let failureDeadline = Date().addingTimeInterval(2)
        while Date() < failureDeadline && !controller.isShowingStartFailure {
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertTrue(controller.isShowingStartFailure)
        XCTAssertTrue(controller.pageLoaded)
        let disarmedOutgoing = outgoingCount
        controller.bridge.sendHostEvent("test.blocked", detail: [:])
        XCTAssertEqual(outgoingCount, disarmedOutgoing)

        controller.webViewWebContentProcessDidTerminate(try XCTUnwrap(controller.webView))
        XCTAssertFalse(controller.pageLoaded)
        XCTAssertFalse(controller.bridge.hasCommittedVerifiedPage)
        try await Task.sleep(for: .milliseconds(320))
        XCTAssertFalse(controller.pageLoaded, "Crash reload while port is held must stay failed-closed")
        XCTAssertTrue(controller.isShowingStartFailure)

        Darwin.close(blocker2)
        blocker2Open = false
        controller.onSceneForeground()
        let crashRecoverDeadline = Date().addingTimeInterval(15)
        while Date() < crashRecoverDeadline && !(controller.pageLoaded && controller.bridge.isBridgeAdmitted) {
            try await Task.sleep(for: .milliseconds(50))
        }
        XCTAssertEqual(server.generation, 3)
        XCTAssertTrue(server.hasServedPage(inGeneration: 3))
        XCTAssertTrue(controller.pageLoaded)
        XCTAssertFalse(controller.isShowingStartFailure)
        XCTAssertEqual(controller.bridge.admittedServerGeneration, 3)
    }

    func testUnfinishedAdmittedNavigationRecoversWhileCompletedPageSurvivesLateFailure() async throws {
        let suiteName = "app.watercolor.navigationfailure.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }
        defaults.set(false, forKey: WatercolorFeatureSwitches.nativeInterfaceKey)

        let server = try LocalAssetServer(port: 0)
        defer { server.stop() }
        let controller = try WatercolorViewController(
            windowSlot: 12,
            defaults: defaults,
            assetServer: server,
            loadInitialPage: false
        )
        controller.loadViewIfNeeded()
        let webView = try XCTUnwrap(controller.webView)
        webView.navigationDelegate = nil

        let (_, response) = try await URLSession.shared.data(from: server.pageURL)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        controller.bridge.admitVerifiedNavigation(serverGeneration: server.generation)
        XCTAssertTrue(controller.bridge.isBridgeAdmitted)
        XCTAssertFalse(controller.pageLoaded)
        XCTAssertFalse(controller.isShowingStartFailure)

        let cancelled = NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled)
        controller.webView(webView, didFail: nil, withError: cancelled)
        XCTAssertFalse(controller.pageLoaded)
        XCTAssertTrue(controller.bridge.isBridgeAdmitted, "Cancellation must not discard the verified response")
        XCTAssertFalse(controller.isShowingStartFailure)

        let lostConnection = NSError(domain: NSURLErrorDomain, code: NSURLErrorNetworkConnectionLost)
        controller.webView(webView, didFail: nil, withError: lostConnection)
        XCTAssertFalse(controller.navigationInFlight)
        XCTAssertFalse(controller.pageLoaded)
        XCTAssertFalse(controller.bridge.hasCommittedVerifiedPage)
        XCTAssertFalse(controller.bridge.isBridgeAdmitted)
        XCTAssertTrue(controller.isShowingStartFailure)

        controller.webView(webView, didFinish: nil)
        XCTAssertFalse(controller.pageLoaded)

        let generation = try XCTUnwrap(controller.proveAssetServer())
        controller.bridge.admitVerifiedNavigation(serverGeneration: generation)
        XCTAssertFalse(controller.pageLoaded)
        server.stop()
        controller.bridge.disarm(clearCommittedPage: false)
        XCTAssertFalse(controller.bridge.isBridgeAdmitted)
        XCTAssertTrue(controller.bridge.hasCommittedVerifiedPage)
        controller.webView(webView, didFinish: nil)
        XCTAssertTrue(controller.pageLoaded)

        let recoveredGeneration = try XCTUnwrap(controller.proveAssetServer())
        XCTAssertGreaterThan(recoveredGeneration, generation)
        XCTAssertTrue(controller.bridge.isBridgeAdmitted)
        XCTAssertFalse(controller.isShowingStartFailure)

        controller.webView(webView, didFail: nil, withError: cancelled)
        XCTAssertTrue(controller.pageLoaded)
        XCTAssertTrue(controller.bridge.isBridgeAdmitted)
        XCTAssertFalse(controller.isShowingStartFailure)

        let timedOut = NSError(domain: NSURLErrorDomain, code: NSURLErrorTimedOut)
        controller.webView(webView, didFail: nil, withError: timedOut)
        XCTAssertTrue(controller.pageLoaded)
        XCTAssertTrue(controller.bridge.isBridgeAdmitted)
        XCTAssertFalse(controller.isShowingStartFailure)
    }

    func testForegroundAndNavigationPolicyDoNotBlockMainActorOnUnresponsiveListener() async throws {
        let suiteName = "app.watercolor.offmainprobe.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }
        defaults.set(false, forKey: WatercolorFeatureSwitches.nativeInterfaceKey)

        let server = try LocalAssetServer(port: 0)
        defer {
            server.setSimulateUnresponsiveProbeForTesting(false)
            server.stop()
        }
        let controller = try WatercolorViewController(
            windowSlot: 13,
            defaults: defaults,
            assetServer: server,
            loadInitialPage: false
        )
        controller.loadViewIfNeeded()

        server.setSimulateUnresponsiveProbeForTesting(true)
        let fgStart = Date()
        controller.onSceneForeground()
        let fgElapsed = Date().timeIntervalSince(fgStart)
        XCTAssertLessThan(fgElapsed, 0.1, "onSceneForeground() blocked the main actor for \(fgElapsed)s")

        try await Task.sleep(for: .milliseconds(120))
        let hopStart = Date()
        await Task.yield()
        let hopElapsed = Date().timeIntervalSince(hopStart)
        XCTAssertLessThan(hopElapsed, 0.25, "Main actor stalled while foreground probe was waiting on recv")

        let navServer = try LocalAssetServer(port: 0)
        defer {
            navServer.setSimulateUnresponsiveProbeForTesting(false)
            navServer.stop()
        }
        let navController = try WatercolorViewController(
            windowSlot: 14,
            defaults: defaults,
            assetServer: navServer,
            loadInitialPage: false
        )
        navController.loadViewIfNeeded()
        navServer.setSimulateUnresponsiveProbeForTesting(true)

        let webView = try XCTUnwrap(navController.webView)
        let navStart = Date()
        webView.load(URLRequest(url: navServer.pageURL))
        let navLoadElapsed = Date().timeIntervalSince(navStart)
        XCTAssertLessThan(navLoadElapsed, 0.1)

        try await Task.sleep(for: .milliseconds(120))
        let policyHopStart = Date()
        await Task.yield()
        let policyHopElapsed = Date().timeIntervalSince(policyHopStart)
        XCTAssertLessThan(policyHopElapsed, 0.25, "Main actor stalled during WKNavigationDelegate policy probe")
    }

    private static func holdLoopbackPort(_ port: UInt16) -> Int32? {
        for _ in 0..<50 {
            let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
            guard fd >= 0 else { return nil }
            var one: Int32 = 1
            _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, socklen_t(MemoryLayout<Int32>.size))
            var addr = sockaddr_in()
            addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
            addr.sin_family = sa_family_t(AF_INET)
            addr.sin_port = port.bigEndian
            addr.sin_addr = in_addr(s_addr: UInt32(INADDR_LOOPBACK).bigEndian)
            let rc = withUnsafePointer(to: &addr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
            }
            if rc == 0 && Darwin.listen(fd, 4) == 0 { return fd }
            Darwin.close(fd)
            usleep(20_000)
        }
        return nil
    }

    func testBoundDocumentPersistsAcrossAppKillAndSurvivesWebProcessReload() throws {
        let suiteName = "app.watercolor.persistence.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("watercolor-bound-test-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let paintingURL = tempDir.appendingPathComponent("Sunset-Study.svg", isDirectory: false)
        let initialSVG = Data("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"200\" height=\"150\"/>".utf8)
        try initialSVG.write(to: paintingURL, options: .atomic)

        let docs = WatercolorDocuments(windowSlot: 3, defaults: defaults)
        try docs.startIntake(from: paintingURL, purpose: "open", existingAuthority: nil)
        let accept = docs.acceptOpened(["intakeId": 1])
        XCTAssertEqual(accept["bound"] as? Bool, true)
        let authority = try XCTUnwrap(docs.boundDocument?.authority)

        let relaunchedDocs = WatercolorDocuments(windowSlot: 3, defaults: defaults)
        var confirmedName: String?
        relaunchedDocs.onSaveConfirmed = { name in confirmedName = name }
        XCTAssertEqual(relaunchedDocs.currentBindingFields()["currentFileBound"] as? Bool, true)
        XCTAssertEqual(relaunchedDocs.currentBindingFields()["currentFileAuthority"] as? String, authority)

        let updatedSVG = Data("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"200\" height=\"150\"><circle r=\"40\"/></svg>".utf8)
        let updatedDigest = WatercolorDocuments.sha256Hex(updatedSVG)
        let begin = try relaunchedDocs.beginTransfer([
            "purpose": "saveInPlace",
            "requestId": "req-inplace-1",
            "name": "Sunset-Study.svg",
            "mime": "image/svg+xml",
            "documentAuthority": authority,
            "documentGeneration": 2,
            "documentRevision": 4,
            "fileGeneration": docs.boundDocument?.fileGeneration ?? "",
            "payloadLength": updatedSVG.count,
            "payloadDigest": updatedDigest,
        ])
        let gen = try XCTUnwrap(begin["generation"] as? String)
        _ = try relaunchedDocs.appendTransferChunk(requestId: "req-inplace-1", generation: gen, sequence: 0, bytes: updatedSVG)
        let finish = try relaunchedDocs.finishTransfer(["requestId": "req-inplace-1"])
        XCTAssertEqual(finish["accepted"] as? Bool, true)
        XCTAssertEqual(confirmedName, "Sunset-Study.svg")
        XCTAssertEqual(try Data(contentsOf: paintingURL), updatedSVG)

        _ = try relaunchedDocs.beginTransfer([
            "purpose": "saveAs",
            "requestId": "req-aborted",
            "name": "Aborted.svg",
            "mime": "image/svg+xml",
            "documentAuthority": authority,
            "documentGeneration": 2,
            "documentRevision": 5,
            "payloadLength": updatedSVG.count,
            "payloadDigest": updatedDigest,
        ])
        relaunchedDocs.resetForWebProcessReload()
        XCTAssertEqual(relaunchedDocs.boundDocument?.authority, authority)

        var replayedReceipts = 0
        relaunchedDocs.sendHostEvent = { event, _ in
            if event == "document.saveResult" { replayedReceipts += 1 }
        }
        relaunchedDocs.markPageReady()
        XCTAssertEqual(replayedReceipts, 1)

        relaunchedDocs.detachCurrentFile()
        let afterDetach = WatercolorDocuments(windowSlot: 3, defaults: defaults)
        XCTAssertEqual(afterDetach.currentBindingFields()["currentFileBound"] as? Bool, false)
    }

    func testCrossWindowTempSweepNeverDeletesAnotherWindowsAgedSaveOrShareSource() async throws {
        let suiteName = "app.watercolor.ios4.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let fm = FileManager.default
        let exportDestDir = fm.temporaryDirectory
            .appendingPathComponent("watercolor-ios4-dest-\(UUID().uuidString)", isDirectory: true)
        try fm.createDirectory(at: exportDestDir, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: exportDestDir) }

        let orphanDir = fm.temporaryDirectory
            .appendingPathComponent("rapier-transfer-orphan-\(UUID().uuidString.lowercased())", isDirectory: true)
        try fm.createDirectory(at: orphanDir, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: orphanDir) }
        try Data("stale".utf8).write(to: orphanDir.appendingPathComponent("Orphan.svg"), options: .atomic)

        let presenterA = UIViewController()
        let presenterB = UIViewController()
        let presenterC = UIViewController()
        _ = presenterA.view
        _ = presenterB.view
        _ = presenterC.view

        let docsA = WatercolorDocuments(windowSlot: 1, defaults: defaults)
        let docsB = WatercolorDocuments(windowSlot: 2, defaults: defaults)
        let docsC = WatercolorDocuments(windowSlot: 3, defaults: defaults)
        docsA.presenter = presenterA
        docsB.presenter = presenterB
        docsC.presenter = presenterC

        let saveBytes = Data("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"240\" height=\"180\"><rect width=\"240\" height=\"180\" fill=\"#1e4d8c\"/></svg>".utf8)
        let saveDigest = WatercolorDocuments.sha256Hex(saveBytes)
        let beginSave = try docsB.beginTransfer([
            "purpose": "saveAs",
            "requestId": "req-winB-save",
            "name": "WindowB-LongPicker.svg",
            "mime": "image/svg+xml",
            "documentAuthority": "",
            "documentGeneration": 1,
            "documentRevision": 1,
            "payloadLength": saveBytes.count,
            "payloadDigest": saveDigest,
        ])
        let saveGen = try XCTUnwrap(beginSave["generation"] as? String)
        _ = try docsB.appendTransferChunk(requestId: "req-winB-save", generation: saveGen, sequence: 0, bytes: saveBytes)
        let finishSave = try docsB.finishTransfer(["requestId": "req-winB-save"])
        XCTAssertEqual(finishSave["picker"] as? Bool, true)

        let stagedSaveDir = try XCTUnwrap(docsB.pendingPickerStagingDirectoryForTesting)
        let stagedSaveFile = try XCTUnwrap(docsB.pendingPickerStagedFileURLForTesting)
        defer { try? fm.removeItem(at: stagedSaveDir) }
        XCTAssertTrue(fm.fileExists(atPath: stagedSaveFile.path))

        let shareBytes = Data("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"160\" height=\"160\"><circle cx=\"80\" cy=\"80\" r=\"60\" fill=\"#c85a32\"/></svg>".utf8)
        let shareDigest = WatercolorDocuments.sha256Hex(shareBytes)
        let beginShare = try docsC.beginTransfer([
            "purpose": "share",
            "requestId": "req-winC-share",
            "name": "WindowC-LongShare.svg",
            "mime": "image/svg+xml",
            "documentAuthority": "",
            "documentGeneration": 1,
            "documentRevision": 1,
            "payloadLength": shareBytes.count,
            "payloadDigest": shareDigest,
        ])
        let shareGen = try XCTUnwrap(beginShare["generation"] as? String)
        _ = try docsC.appendTransferChunk(requestId: "req-winC-share", generation: shareGen, sequence: 0, bytes: shareBytes)
        let finishShare = try docsC.finishTransfer(["requestId": "req-winC-share"])
        XCTAssertEqual(finishShare["shared"] as? Bool, true)
        let shareDirPath = try XCTUnwrap(docsC.activeShareDirectoryPathsForTesting.first)
        let stagedShareFile = URL(fileURLWithPath: shareDirPath, isDirectory: true)
            .appendingPathComponent("WindowC-LongShare.svg", isDirectory: false)
        defer { try? fm.removeItem(atPath: shareDirPath) }
        XCTAssertTrue(fm.fileExists(atPath: stagedShareFile.path))

        let twoHoursAgo = Date().addingTimeInterval(-7200)
        try fm.setAttributes([.modificationDate: twoHoursAgo], ofItemAtPath: orphanDir.path)
        try fm.setAttributes([.modificationDate: twoHoursAgo], ofItemAtPath: stagedSaveDir.path)
        try fm.setAttributes([.modificationDate: twoHoursAgo], ofItemAtPath: shareDirPath)

        docsA.sweepStaleTemporaryDirectories(maxAge: 3600)

        XCTAssertFalse(fm.fileExists(atPath: orphanDir.path), "Unreferenced aged staging directory should be swept")
        XCTAssertTrue(fm.fileExists(atPath: stagedSaveFile.path), "Window B active Save As source must survive Window A sweep")
        XCTAssertEqual(try Data(contentsOf: stagedSaveFile), saveBytes)
        XCTAssertTrue(fm.fileExists(atPath: stagedShareFile.path), "Window C active Share source must survive Window A sweep")
        XCTAssertEqual(try Data(contentsOf: stagedShareFile), shareBytes)

        let exportedURL = exportDestDir.appendingPathComponent("WindowB-LongPicker.svg", isDirectory: false)
        try fm.copyItem(at: stagedSaveFile, to: exportedURL)
        var confirmedName: String?
        docsB.onSaveConfirmed = { confirmedName = $0 }
        let pickerStandIn = UIDocumentPickerViewController(forExporting: [stagedSaveFile], asCopy: false)
        docsB.documentPicker(pickerStandIn, didPickDocumentsAt: [exportedURL])
        await docsB.waitForPendingWorkForTesting()

        XCTAssertEqual(confirmedName, "WindowB-LongPicker.svg")
        XCTAssertEqual(docsB.boundDocument?.name, "WindowB-LongPicker.svg")
        XCTAssertFalse(fm.fileExists(atPath: stagedSaveDir.path), "Completed picker staging directory should clean up")
        XCTAssertNotNil(docsB.presenter)
        XCTAssertNotNil(docsC.presenter)
    }

    func testTemporarilyUnavailableBoundDocumentRetainsBookmarkAndRecoversWhenProviderReturns() throws {
        let suiteName = "app.watercolor.ios7.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let fm = FileManager.default
        let providerDir = fm.temporaryDirectory
            .appendingPathComponent("watercolor-ios7-provider-\(UUID().uuidString)", isDirectory: true)
        let parkDir = fm.temporaryDirectory
            .appendingPathComponent("watercolor-ios7-park-\(UUID().uuidString)", isDirectory: true)
        try fm.createDirectory(at: providerDir, withIntermediateDirectories: true)
        try fm.createDirectory(at: parkDir, withIntermediateDirectories: true)
        defer {
            try? fm.removeItem(at: providerDir)
            try? fm.removeItem(at: parkDir)
        }

        let paintingURL = providerDir.appendingPathComponent("External-Drive-Wash.svg", isDirectory: false)
        let parkedURL = parkDir.appendingPathComponent("External-Drive-Wash.svg", isDirectory: false)
        let initialSVG = Data("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"180\" height=\"120\"/>".utf8)
        try initialSVG.write(to: paintingURL, options: .atomic)

        let docs = WatercolorDocuments(windowSlot: 4, defaults: defaults)
        try docs.startIntake(from: paintingURL, purpose: "open", existingAuthority: nil)
        XCTAssertEqual(docs.acceptOpened(["intakeId": 1])["bound"] as? Bool, true)
        let authority = try XCTUnwrap(docs.boundDocument?.authority)
        let initialGen = try XCTUnwrap(docs.boundDocument?.fileGeneration)

        try fm.copyItem(at: paintingURL, to: parkedURL)
        try fm.removeItem(at: paintingURL)
        XCTAssertFalse(fm.fileExists(atPath: paintingURL.path))

        let coldUnmounted1 = WatercolorDocuments(windowSlot: 4, defaults: defaults)
        XCTAssertNil(coldUnmounted1.boundDocument)
        XCTAssertEqual(coldUnmounted1.unavailableBoundDocument?.authority, authority)
        XCTAssertEqual(coldUnmounted1.currentBindingFields()["currentFileBound"] as? Bool, false)

        let coldUnmounted2 = WatercolorDocuments(windowSlot: 4, defaults: defaults)
        XCTAssertEqual(coldUnmounted2.unavailableBoundDocument?.authority, authority)

        var events: [String] = []
        coldUnmounted2.sendHostEvent = { name, _ in events.append(name) }

        try fm.copyItem(at: parkedURL, to: paintingURL)
        coldUnmounted2.notifyForegroundCheck()

        XCTAssertNil(coldUnmounted2.unavailableBoundDocument)
        XCTAssertEqual(coldUnmounted2.boundDocument?.authority, authority)
        XCTAssertEqual(coldUnmounted2.currentBindingFields()["currentFileBound"] as? Bool, true)
        XCTAssertTrue(events.contains("file.restored"))

        let updatedSVG = Data("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"180\" height=\"120\"><path d=\"M10 10L90 90\"/></svg>".utf8)
        let updatedDigest = WatercolorDocuments.sha256Hex(updatedSVG)
        let begin = try coldUnmounted2.beginTransfer([
            "purpose": "saveInPlace",
            "requestId": "req-ios7-save",
            "name": "External-Drive-Wash.svg",
            "mime": "image/svg+xml",
            "documentAuthority": authority,
            "documentGeneration": 2,
            "documentRevision": 2,
            "fileGeneration": initialGen,
            "payloadLength": updatedSVG.count,
            "payloadDigest": updatedDigest,
        ])
        let gen = try XCTUnwrap(begin["generation"] as? String)
        _ = try coldUnmounted2.appendTransferChunk(requestId: "req-ios7-save", generation: gen, sequence: 0, bytes: updatedSVG)
        let finish = try coldUnmounted2.finishTransfer(["requestId": "req-ios7-save"])
        XCTAssertEqual(finish["accepted"] as? Bool, true)
        XCTAssertEqual(try Data(contentsOf: paintingURL), updatedSVG)

        coldUnmounted2.detachCurrentFile()
        let afterDetach = WatercolorDocuments(windowSlot: 4, defaults: defaults)
        XCTAssertNil(afterDetach.boundDocument)
        XCTAssertNil(afterDetach.unavailableBoundDocument)
    }

    func testPencilSamplesNormalizePressureAndTiltAndEncodeForThePage() {
        XCTAssertEqual(PencilInputPolicy.normalizedPressure(force: 2, maximumPossibleForce: 4), 0.5)
        XCTAssertEqual(PencilInputPolicy.normalizedPressure(force: 9, maximumPossibleForce: 4), 1.0)
        XCTAssertEqual(PencilInputPolicy.normalizedPressure(force: -1, maximumPossibleForce: 4), 0.0)
        XCTAssertEqual(PencilInputPolicy.normalizedPressure(force: 1, maximumPossibleForce: 0), 0.5)
        XCTAssertEqual(PencilInputPolicy.normalizedPressure(force: .nan, maximumPossibleForce: 4), 0.5)

        let upright = PencilInputPolicy.tiltDegrees(altitudeAngle: .pi / 2, azimuthAngle: 1)
        XCTAssertEqual(upright.tiltX, 0)
        XCTAssertEqual(upright.tiltY, 0)
        let flat = PencilInputPolicy.tiltDegrees(altitudeAngle: 0, azimuthAngle: 0)
        XCTAssertEqual(flat.tiltX, 90)
        XCTAssertEqual(flat.tiltY, 90)
        let leaning = PencilInputPolicy.tiltDegrees(altitudeAngle: .pi / 4, azimuthAngle: 0)
        XCTAssertEqual(leaning.tiltX, 45, accuracy: 0.01)
        XCTAssertEqual(leaning.tiltY, 0, accuracy: 0.01)
        let invalid = PencilInputPolicy.tiltDegrees(altitudeAngle: .nan, azimuthAngle: 0)
        XCTAssertEqual(invalid.tiltX, 0)
        XCTAssertEqual(invalid.tiltY, 0)

        let sample = PencilInputPolicy.PencilTouchSample(
            x: 10, y: 20, pressure: 0.8, altitudeAngle: 1.1, azimuthAngle: 2.2,
            tiltX: 22, tiltY: -16, rollAngle: 0.5, twist: 29, timestamp: 3.5
        )
        let encoded = sample.dictionary()
        XCTAssertEqual(encoded["x"] as? Double, 10)
        XCTAssertEqual(encoded["pressure"] as? Double, 0.8)
        XCTAssertEqual(encoded["tiltY"] as? Double, -16)
        XCTAssertEqual(encoded["twist"] as? Int, 29)
        XCTAssertEqual(encoded["timestamp"] as? Double, 3.5)
        XCTAssertTrue(JSONSerialization.isValidJSONObject(["coalescedSamples": [encoded]]))
    }

    func testPencilBarrelRollHoverActionMappingAndPalmRejectionPolicy() {
        XCTAssertEqual(PencilInputPolicy.twistDegrees(fromRollAngleRadians: 0), 0)
        XCTAssertEqual(PencilInputPolicy.twistDegrees(fromRollAngleRadians: .pi / 2), 90)
        XCTAssertEqual(PencilInputPolicy.twistDegrees(fromRollAngleRadians: -.pi / 2), 270)
        XCTAssertEqual(PencilInputPolicy.twistDegrees(fromRollAngleRadians: 2 * .pi), 0)
        XCTAssertEqual(PencilInputPolicy.twistDegrees(fromRollAngleRadians: .nan), 0)

        XCTAssertEqual(PencilInputPolicy.resolveAction(for: .ignore), .ignore)
        XCTAssertEqual(PencilInputPolicy.resolveAction(for: .switchEraser), .switchEraser)
        XCTAssertEqual(PencilInputPolicy.resolveAction(for: .switchPrevious), .switchPrevious)
        XCTAssertEqual(PencilInputPolicy.resolveAction(for: .showColorPalette), .toggleColorPalette)
        XCTAssertEqual(PencilInputPolicy.resolveAction(for: .showInkAttributes), .toggleBrushAttributes)
        XCTAssertEqual(PencilInputPolicy.resolveAction(for: .showContextualPalette), .showContextualPalette)

        XCTAssertFalse(PencilInputPolicy.shouldSuppressDirectTouchOnCanvas(
            isPad: false,
            prefersPencilOnly: true,
            activePencilTouchCount: 0,
            isPencilHovering: false,
            majorRadius: 11,
            simultaneousDirectTouchCount: 1,
            uiTestMode: false
        ))
        XCTAssertFalse(PencilInputPolicy.shouldSuppressDirectTouchOnCanvas(
            isPad: true,
            prefersPencilOnly: true,
            activePencilTouchCount: 0,
            isPencilHovering: false,
            majorRadius: 12,
            simultaneousDirectTouchCount: 2,
            uiTestMode: false
        ))
        XCTAssertFalse(PencilInputPolicy.shouldSuppressDirectTouchOnCanvas(
            isPad: true,
            prefersPencilOnly: false,
            activePencilTouchCount: 0,
            isPencilHovering: false,
            majorRadius: 37.15,
            simultaneousDirectTouchCount: 1,
            uiTestMode: false
        ))
        XCTAssertTrue(PencilInputPolicy.shouldSuppressDirectTouchOnCanvas(
            isPad: true,
            prefersPencilOnly: false,
            activePencilTouchCount: 0,
            isPencilHovering: false,
            majorRadius: 48,
            simultaneousDirectTouchCount: 1,
            uiTestMode: false
        ))
        XCTAssertTrue(PencilInputPolicy.shouldSuppressDirectTouchOnCanvas(
            isPad: true,
            prefersPencilOnly: false,
            activePencilTouchCount: 0,
            isPencilHovering: true,
            majorRadius: 9,
            simultaneousDirectTouchCount: 1,
            uiTestMode: false
        ))
        XCTAssertTrue(PencilInputPolicy.shouldSuppressDirectTouchOnCanvas(
            isPad: true,
            prefersPencilOnly: true,
            activePencilTouchCount: 0,
            isPencilHovering: false,
            majorRadius: 9,
            simultaneousDirectTouchCount: 1,
            uiTestMode: false
        ))
        XCTAssertTrue(PencilInputPolicy.shouldSuppressDirectTouchOnCanvas(
            isPad: true,
            prefersPencilOnly: false,
            activePencilTouchCount: 1,
            isPencilHovering: false,
            majorRadius: 12,
            simultaneousDirectTouchCount: 2,
            uiTestMode: false
        ))
        XCTAssertTrue(PencilInputPolicy.shouldSuppressDirectTouchOnCanvas(
            isPad: true,
            prefersPencilOnly: false,
            activePencilTouchCount: 0,
            isPencilHovering: true,
            majorRadius: 12,
            simultaneousDirectTouchCount: 2,
            uiTestMode: false
        ))
    }

    @MainActor
    private final class FixtureWebViewNavigationObserver: NSObject, WKNavigationDelegate {
        var didFinish = false
        var contentProcessTerminated = false
        var provisionalError: String?
        var navigationError: String?
        private(set) var reloadAttempts = 0
        private let maxReloadAttempts = 2
        private var fixtureHTML: String?
        private var fixtureBaseURL: URL?

        func loadHTML(_ html: String, baseURL: URL, in webView: WKWebView) {
            fixtureHTML = html
            fixtureBaseURL = baseURL
            didFinish = false
            contentProcessTerminated = false
            provisionalError = nil
            navigationError = nil
            reloadAttempts = 0
            webView.loadHTMLString(html, baseURL: baseURL)
        }

        func waitForFinish(in webView: WKWebView, timeout: TimeInterval = 15) async throws {
            let deadline = Date().addingTimeInterval(timeout)
            while Date() < deadline && !didFinish {
                if navigationError != nil {
                    break
                }
                if (contentProcessTerminated || provisionalError != nil),
                   reloadAttempts >= maxReloadAttempts {
                    break
                }
                try await Task.sleep(for: .milliseconds(40))
            }
        }

        private func retryIfPossible(in webView: WKWebView) {
            guard !didFinish,
                  reloadAttempts < maxReloadAttempts,
                  let html = fixtureHTML,
                  let baseURL = fixtureBaseURL else {
                return
            }
            reloadAttempts += 1
            contentProcessTerminated = false
            provisionalError = nil
            navigationError = nil
            webView.loadHTMLString(html, baseURL: baseURL)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            didFinish = true
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            if (error as NSError).code == NSURLErrorCancelled { return }
            navigationError = error.localizedDescription
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            if (error as NSError).code == NSURLErrorCancelled { return }
            provisionalError = error.localizedDescription
            retryIfPossible(in: webView)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            contentProcessTerminated = true
            retryIfPossible(in: webView)
        }
    }

    private func evaluateJS(_ script: String, in webView: WKWebView) async throws -> String {
        try await withCheckedThrowingContinuation { continuation in
            webView.evaluateJavaScript(script) { result, error in
                if let error {
                    continuation.resume(throwing: error)
                } else {
                    continuation.resume(returning: (result as? String) ?? "")
                }
            }
        }
    }

    func testPencilOnlyGuardRecognizesRealDrawDialogCanvasMarkupAndAllowsControlsAndPinch() async throws {
        let suiteName = "app.watercolor.ios5.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let server = try LocalAssetServer(port: 0)
        defer { server.stop() }
        if let drawingPart = server.manifest.parts.first(where: { $0.id == "drawing" }) {
            let partURL = server.bundleDirectory
                .appendingPathComponent("parts", isDirectory: true)
                .appendingPathComponent(drawingPart.file, isDirectory: false)
            let partData = try Data(contentsOf: partURL)
            XCTAssertEqual(partData.count, drawingPart.bytes)
            XCTAssertTrue(String(decoding: partData.prefix(64), as: UTF8.self).contains("RAPIER_VENDOR_GROUP"))
        }

        let docs = WatercolorDocuments(windowSlot: 12, defaults: defaults)
        let bridge = RapierBridge(
            windowSlot: 12,
            carriedParts: server.manifest.carriedParts,
            assetServer: server,
            documents: docs
        )

        let contentController = WKUserContentController()
        contentController.addUserScript(bridge.makeBootstrapUserScript())
        let config = WKWebViewConfiguration()
        config.userContentController = contentController
        let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 1024, height: 768), configuration: config)

        let html = """
        <!doctype html>
        <html>
        <body>
          <div id="rapier-draw-surface" class="rapier-draw-surface" role="dialog" aria-label="Draw" aria-modal="true" tabindex="-1">
            <div class="rapier-draw-toolbar">
              <div class="rapier-draw-head">
                <span class="rapier-draw-head-start">
                  <button type="button" class="rapier-draw-current-tool" data-draw-act="toolMenu"></button>
                  <button type="button" class="rapier-draw-btn" data-draw-act="canvas" aria-label="Canvas"></button>
                </span>
                <span class="rapier-draw-head-dials">
                  <button type="button" data-draw-act="undo" aria-label="Undo"></button>
                  <button type="button" data-draw-act="redo" aria-label="Redo"></button>
                </span>
                <span class="rapier-draw-head-end">
                  <button type="button" class="rapier-draw-btn rapier-draw-btn--clear" data-draw-act="clear">Clear</button>
                  <button type="button" class="rapier-draw-btn rapier-draw-btn--done" data-draw-act="done">Done</button>
                </span>
              </div>
            </div>
            <div class="rapier-draw-settings" role="toolbar" aria-label="Tool settings">
              <div class="rapier-draw-settings-controls">
                <button type="button" data-draw-act="waterPigments"></button>
                <button type="button" data-water-pigment="ultramarine"></button>
                <div class="rapier-draw-paint-options"><button type="button" data-draw-act="paper">Paper</button></div>
              </div>
              <button type="button" class="rapier-draw-settings-collapse" data-draw-act="settingsCollapse"></button>
            </div>
            <div class="rapier-draw-panels">
              <div class="rapier-draw-dip" data-draw-panel="dip" role="group" aria-label="Paint">
                <div class="rapier-draw-dip-pad" tabindex="0" role="application">
                  <canvas class="rapier-draw-dip-field" aria-hidden="true"></canvas>
                </div>
              </div>
            </div>
            <div class="rapier-draw-stage">
              <svg class="rapier-draw-canvas" xmlns="http://www.w3.org/2000/svg" tabindex="0" role="application">
                <rect class="rapier-draw-paper" x="0" y="0" width="800" height="600"/>
                <g class="rapier-draw-shapes"></g>
                <path class="rapier-draw-live" d=""/>
              </svg>
              <canvas class="rapier-water-live" width="800" height="600"></canvas>
              <div class="rapier-draw-replay-bar"><button type="button" data-draw-replay="skip">Skip</button></div>
            </div>
          </div>
          <div class="link-dialog__overlay">
            <div class="link-dialog rapier-draw-save" role="dialog" aria-modal="true" aria-label="Done painting">
              <button type="button" class="settings-action-btn" data-act="wc-save">Save</button>
            </div>
          </div>
        </body>
        </html>
        """

        let previousKeyWindow = try XCTUnwrap(
            UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
                .flatMap { $0.windows }.first(where: { $0.isKeyWindow }),
            "The hosted WebKit fixture test needs an active app window"
        )
        let hostWindow = UIWindow(windowScene: try XCTUnwrap(previousKeyWindow.windowScene))
        hostWindow.frame = previousKeyWindow.bounds
        let hostVC = UIViewController()
        webView.frame = hostVC.view.bounds
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        hostVC.view.addSubview(webView)
        let navObserver = FixtureWebViewNavigationObserver()
        webView.navigationDelegate = navObserver
        hostWindow.rootViewController = hostVC
        defer {
            webView.navigationDelegate = nil
            webView.stopLoading()
            hostWindow.isHidden = true
            hostWindow.rootViewController = nil
            previousKeyWindow.makeKey()
        }
        hostWindow.makeKeyAndVisible()

        navObserver.loadHTML(html, baseURL: try XCTUnwrap(URL(string: "http://127.0.0.1/")), in: webView)
        try await navObserver.waitForFinish(in: webView, timeout: 15)
        let readyDeadline = Date().addingTimeInterval(15)
        var fixtureReady = false
        var lastState = ""
        var lastEvalError = ""
        while Date() < readyDeadline {
            do {
                lastState = try await evaluateJS(
                    "Boolean(document.getElementById('rapier-draw-surface') && window.__rapierUpdatePencil) && document.readyState === 'complete' ? 'ready' : ('state:' + document.readyState + ':surface=' + Boolean(document.getElementById('rapier-draw-surface')) + ':pencil=' + Boolean(window.__rapierUpdatePencil))",
                    in: webView
                )
                lastEvalError = ""
                if lastState == "ready" {
                    fixtureReady = true
                    break
                }
            } catch {
                lastEvalError = error.localizedDescription
            }
            try await Task.sleep(for: .milliseconds(50))
        }
        XCTAssertTrue(
            fixtureReady,
            "WKWebView Draw surface fixture did not finish loading (didFinish=\(navObserver.didFinish), isLoading=\(webView.isLoading), progress=\(webView.estimatedProgress), terminated=\(navObserver.contentProcessTerminated), provisionalError=\(navObserver.provisionalError ?? "none"), navigationError=\(navObserver.navigationError ?? "none"), lastState=\(lastState), lastEvalError=\(lastEvalError))"
        )

        let probeScript = """
        (function () {
          var surface = document.getElementById('rapier-draw-surface');
          var svgCanvas = surface.querySelector('.rapier-draw-canvas');
          var paper = surface.querySelector('.rapier-draw-paper');
          var waterCanvas = surface.querySelector('.rapier-water-live');
          var dipField = surface.querySelector('.rapier-draw-dip-field');
          var doneBtn = surface.querySelector('[data-draw-act="done"]');
          var pigmentBtn = surface.querySelector('[data-water-pigment="ultramarine"]');
          var paperOptionBtn = surface.querySelector('[data-draw-act="paper"]');
          var modalSaveBtn = document.querySelector('[data-act="wc-save"]');

          var surfaceTouches = [];
          var canvasTouches = [];
          var allowedControls = [];
          var surfaceKeys = [];
          var penTwists = [];

          surface.addEventListener('pointerdown', function (e) {
            if (e.pointerType === 'touch') surfaceTouches.push('down:' + e.pointerId);
          }, true);
          surface.addEventListener('pointermove', function (e) {
            if (e.pointerType === 'touch') surfaceTouches.push('move:' + e.pointerId);
          }, true);
          svgCanvas.addEventListener('pointerdown', function (e) {
            if (e.pointerType === 'touch') canvasTouches.push('svg:' + e.pointerId);
            if (e.pointerType === 'pen') penTwists.push(e.twist || 0);
          });
          waterCanvas.addEventListener('pointerdown', function (e) {
            if (e.pointerType === 'touch') canvasTouches.push('water:' + e.pointerId);
          });

          [doneBtn, pigmentBtn, paperOptionBtn, dipField, modalSaveBtn].forEach(function (el, idx) {
            el.addEventListener('pointerdown', function () { allowedControls.push(idx); });
          });

          surface.addEventListener('keydown', function (e) {
            surfaceKeys.push(e.key + ':' + Boolean(e.metaKey));
            e.preventDefault();
          });

          var patchB64 = btoa(JSON.stringify({ suppressDirectCanvasTouch: true, twist: 42 }));
          window.__rapierUpdatePencil(patchB64);

          // 1. Single-finger touches on paper rect, svg.rapier-draw-canvas, and water <canvas> inside role="dialog"
          [paper, svgCanvas, waterCanvas].forEach(function (target, i) {
            var pid = 10 + i;
            target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: pid }));
            target.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: pid }));
            target.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: pid }));
          });
          var leakedCanvasTouches = surfaceTouches.length + canvasTouches.length;

          // 2. Allowed controls (toolbar Done, pigment, paper option, dip-pad <canvas>, Done modal Save)
          [doneBtn, pigmentBtn, paperOptionBtn, dipField, modalSaveBtn].forEach(function (el, i) {
            var pid = 30 + i;
            el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: pid }));
            el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: pid }));
          });

          // 3. Two-finger pinch-zoom on paper rect passes both touches through to #rapier-draw-surface
          surfaceTouches = [];
          paper.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 51, clientX: 200, clientY: 220 }));
          paper.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 52, clientX: 340, clientY: 280 }));
          paper.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 51, clientX: 190, clientY: 210 }));
          paper.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 52, clientX: 360, clientY: 290 }));
          paper.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 51 }));
          paper.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 52 }));
          var pinchEventCount = surfaceTouches.length;

          // 4. Pen stroke passes through and receives native barrel-roll twist=42
          paper.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'pen', pointerId: 71, twist: 0 }));

          // 5. Native shortcut reaches #rapier-draw-surface keydown listener
          var saveShortcutHandled = window.__rapierNativeDispatch('keyShortcut', btoa(JSON.stringify({ shortcut: 'save' })));

          return JSON.stringify({
            leakedCanvasTouches: leakedCanvasTouches,
            allowedControlsCount: allowedControls.length,
            pinchEventCount: pinchEventCount,
            penTwist: penTwists.length ? penTwists[0] : -1,
            saveShortcutHandled: saveShortcutHandled,
            surfaceKeys: surfaceKeys
          });
        })();
        """

        let rawJSON = try await evaluateJS(probeScript, in: webView)
        let parsed = try XCTUnwrap(
            try JSONSerialization.jsonObject(with: Data(rawJSON.utf8)) as? [String: Any],
            "Unexpected IOS-5 probe payload: \(rawJSON)"
        )
        XCTAssertEqual(parsed["leakedCanvasTouches"] as? Int, 0, "Single-finger touches leaked onto Draw canvas inside role=dialog")
        XCTAssertEqual(parsed["allowedControlsCount"] as? Int, 5, "Toolbar, panel dip-pad canvas, and modal buttons must remain tappable")
        XCTAssertEqual(parsed["pinchEventCount"] as? Int, 4, "Two-finger pinch must deliver both pointerdown and pointermove pairs")
        XCTAssertEqual(parsed["penTwist"] as? Int, 42, "Apple Pencil twist enrichment must still reach svg.rapier-draw-canvas")
        XCTAssertEqual(parsed["saveShortcutHandled"] as? Bool, true, "Save shortcut must reach #rapier-draw-surface keydown listener")
        XCTAssertEqual(parsed["surfaceKeys"] as? [String], ["s:true"])
    }

    func testShortcutActionsResolveThroughFocusedDescendantWithoutHostTakingFocus() throws {
        let suiteName = "app.watercolor.responder.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let server = try LocalAssetServer(port: 0)
        defer { server.stop() }
        let controller = try WatercolorViewController(
            windowSlot: 13,
            defaults: defaults,
            assetServer: server,
            loadInitialPage: false
        )
        controller.loadViewIfNeeded()
        controller.webView?.navigationDelegate = nil

        let previousKeyWindow = try XCTUnwrap(
            UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
                .flatMap { $0.windows }.first(where: { $0.isKeyWindow }),
            "The hosted test needs an active app window"
        )
        let window = UIWindow(windowScene: try XCTUnwrap(previousKeyWindow.windowScene))
        window.frame = previousKeyWindow.frame
        window.rootViewController = controller
        defer {
            window.isHidden = true
            window.rootViewController = nil
            previousKeyWindow.makeKey()
        }
        window.makeKeyAndVisible()
        XCTAssertFalse(controller.becomeFirstResponder(), "The host must not take or restore native input focus")
        XCTAssertFalse(controller.isFirstResponder)

        let commands = (WatercolorViewController.makeFileMenu().children +
            WatercolorViewController.makeUndoRedoMenu().children).compactMap { $0 as? UIKeyCommand }
        XCTAssertEqual(commands.count, 7)
        let actions = try commands.map { command in (command, try XCTUnwrap(command.action)) }
        for (command, action) in actions {
            let target = controller.view.target(forAction: action, withSender: command) as? WatercolorViewController
            XCTAssertTrue(target === controller, "The root view lost the \(command.title) shortcut target")
        }

        let field = UITextField(frame: CGRect(x: 20, y: 100, width: 240, height: 44))
        field.inputView = UIView()
        field.inputAccessoryView = UIView()
        field.autocorrectionType = .no
        field.spellCheckingType = .no
        field.smartQuotesType = .no
        controller.view.addSubview(field)
        defer { field.resignFirstResponder() }
        XCTAssertTrue(field.becomeFirstResponder())
        XCTAssertTrue(field.isFirstResponder)
        for (command, action) in actions {
            let target = field.target(forAction: action, withSender: command) as? WatercolorViewController
            XCTAssertTrue(target === controller, "The focused descendant lost the \(command.title) shortcut target")
        }
    }

    func testFeatureSwitchesDefaultOffShortcutsHapticsAndShareMetadata() throws {
        let suiteName = "app.watercolor.switches.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let defaultSwitches = WatercolorFeatureSwitches(defaults: defaults, arguments: [])
        XCTAssertFalse(defaultSwitches.hoverBrushRing)
        XCTAssertFalse(defaultSwitches.squeezeQuickStrip)
        XCTAssertFalse(defaultSwitches.autoHideHomeIndicator)

        defaults.set(true, forKey: WatercolorFeatureSwitches.hoverBrushRingKey)
        let toggled = WatercolorFeatureSwitches(defaults: defaults, arguments: ["-WatercolorSwitchAutoHideHomeIndicator"])
        XCTAssertTrue(toggled.hoverBrushRing)
        XCTAssertFalse(toggled.squeezeQuickStrip)
        XCTAssertTrue(toggled.autoHideHomeIndicator)

        XCTAssertEqual(WatercolorViewController.makeFileMenu().children.count, 5)
        XCTAssertEqual(WatercolorViewController.makeUndoRedoMenu().children.count, 2)

        let hostView = UIView(frame: CGRect(x: 0, y: 0, width: 320, height: 240))
        let haptics = WatercolorHaptics()
        haptics.attach(to: hostView)
        haptics.canvasAlignment(at: CGPoint(x: 80, y: 80))
        XCTAssertEqual(haptics.lastEventKind, "alignment")
        haptics.toolSwitched()
        XCTAssertEqual(haptics.lastEventKind, "selection")
        haptics.notifySuccess()
        XCTAssertEqual(haptics.eventCount, 3)
        XCTAssertEqual(haptics.lastEventKind, "success")

        let shareURL = FileManager.default.temporaryDirectory.appendingPathComponent("Coastal-Wash.svg")
        let itemSource = PaintingShareItemSource(fileURL: shareURL, title: "Coastal-Wash")
        let placeholderVC = UIActivityViewController(activityItems: [shareURL], applicationActivities: nil)
        XCTAssertEqual(itemSource.activityViewController(placeholderVC, itemForActivityType: nil) as? URL, shareURL)
        let metadata = itemSource.activityViewControllerLinkMetadata(placeholderVC)
        XCTAssertEqual(metadata?.title, "Coastal-Wash")
    }

    func testBundledPrivacyManifestDeclaresExactRequiredReasonAPIsAndNoTracking() throws {
        let privacyURL = try XCTUnwrap(
            Bundle.main.url(forResource: "PrivacyInfo", withExtension: "xcprivacy"),
            "PrivacyInfo.xcprivacy must be copied into Watercolor.app resources"
        )
        let data = try Data(contentsOf: privacyURL)
        let plist = try XCTUnwrap(
            PropertyListSerialization.propertyList(from: data, options: [], format: nil) as? [String: Any]
        )

        XCTAssertEqual(plist["NSPrivacyTracking"] as? Bool, false)
        XCTAssertEqual((plist["NSPrivacyTrackingDomains"] as? [String]) ?? ["unexpected"], [])
        XCTAssertEqual((plist["NSPrivacyCollectedDataTypes"] as? [[String: Any]])?.count, 0)

        let apiTypes = try XCTUnwrap(plist["NSPrivacyAccessedAPITypes"] as? [[String: Any]])
        var reasonsByType: [String: [String]] = [:]
        for entry in apiTypes {
            let category = try XCTUnwrap(entry["NSPrivacyAccessedAPIType"] as? String)
            let reasons = try XCTUnwrap(entry["NSPrivacyAccessedAPITypeReasons"] as? [String])
            reasonsByType[category] = reasons
        }
        XCTAssertEqual(reasonsByType, [
            "NSPrivacyAccessedAPICategoryUserDefaults": ["CA92.1"],
            "NSPrivacyAccessedAPICategoryFileTimestamp": ["C617.1"],
            "NSPrivacyAccessedAPICategorySystemBootTime": ["35F9.1"],
            "NSPrivacyAccessedAPICategoryDiskSpace": ["E174.1"],
        ])
    }

    func testInfoPlistUsageStringsOrientationsMultitaskingAndEncryption() throws {
        let infoURL = Bundle.main.bundleURL.appendingPathComponent("Info.plist")
        let infoData = try Data(contentsOf: infoURL)
        let info = try XCTUnwrap(
            PropertyListSerialization.propertyList(from: infoData, options: [], format: nil) as? [String: Any]
        )
        let usageKeys = [
            "NSPhotoLibraryAddUsageDescription",
            "NSDocumentsFolderUsageDescription",
        ]
        for key in usageKeys {
            let text = try XCTUnwrap(info[key] as? String, "Missing \(key) in Info.plist")
            XCTAssertFalse(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, "\(key) must not be empty")
            XCTAssertFalse(text.contains(";"), "\(key) must not contain semicolons")
        }
        for unusedKey in [
            "NSPhotoLibraryUsageDescription",
            "NSCameraUsageDescription",
            "NSMicrophoneUsageDescription",
        ] {
            XCTAssertNil(info[unusedKey], "Unused purpose string \(unusedKey) must not be declared")
        }

        XCTAssertEqual(info["ITSAppUsesNonExemptEncryption"] as? Bool, false)
        XCTAssertEqual(info["UIRequiresFullScreen"] as? Bool, false)
        XCTAssertEqual(info["LSSupportsOpeningDocumentsInPlace"] as? Bool, true)
        XCTAssertEqual(info["UIFileSharingEnabled"] as? Bool, true)
        XCTAssertNil(info["UIBackgroundModes"], "Unused background modes must not be declared")

        let launchScreen = try XCTUnwrap(info["UILaunchScreen"] as? [String: Any])
        XCTAssertNil(launchScreen["UIColorName"], "UILaunchScreen must not reference an empty UIColorName asset")
        XCTAssertNil(launchScreen["UIImageName"], "UILaunchScreen must not reference an empty UIImageName asset")

        let ipadOrientations = try XCTUnwrap(info["UISupportedInterfaceOrientations~ipad"] as? [String])
        XCTAssertEqual(Set(ipadOrientations), [
            "UIInterfaceOrientationPortrait",
            "UIInterfaceOrientationPortraitUpsideDown",
            "UIInterfaceOrientationLandscapeLeft",
            "UIInterfaceOrientationLandscapeRight",
        ])
    }

    func testExternalLinkPolicyBlocksExternalCheckoutAndCompetingStoresWhileAllowingLicenseAndSupport() {
        XCTAssertFalse(WatercolorExternalLinkPolicy.isAllowed("https://buy.stripe.com/test_123"))
        XCTAssertFalse(WatercolorExternalLinkPolicy.isAllowed("https://checkout.stripe.com/c/pay/cs_live_123"))
        XCTAssertFalse(WatercolorExternalLinkPolicy.isAllowed("https://rapier.website/commercial"))
        XCTAssertFalse(WatercolorExternalLinkPolicy.isAllowed("https://rapier.website/commercial.html"))
        XCTAssertFalse(WatercolorExternalLinkPolicy.isAllowed("https://rapier.website/licenses/../commercial"))
        XCTAssertFalse(WatercolorExternalLinkPolicy.isAllowed("https://rapier.website/%2e%2e/pro.html"))
        XCTAssertFalse(WatercolorExternalLinkPolicy.isAllowed("https://rapier.website/pricing"))
        XCTAssertFalse(WatercolorExternalLinkPolicy.isAllowed("https://rapier.website/watercolor"))
        XCTAssertFalse(WatercolorExternalLinkPolicy.isAllowed("https://store.steampowered.com/app/123"))
        XCTAssertFalse(WatercolorExternalLinkPolicy.isAllowed("https://www.buymeacoffee.com/rapier"))
        XCTAssertFalse(WatercolorExternalLinkPolicy.isAllowed("https://apps.microsoft.com/detail/watercolor"))
        XCTAssertFalse(WatercolorExternalLinkPolicy.isAllowed("https://play.google.com/store/apps/details?id=app.rapier"))
        XCTAssertFalse(WatercolorExternalLinkPolicy.isAllowed("http://www.gnu.org/licenses/agpl-3.0.html"))
        XCTAssertFalse(WatercolorExternalLinkPolicy.isAllowed("javascript:alert(1)"))

        XCTAssertTrue(WatercolorExternalLinkPolicy.isAllowed("https://www.gnu.org/licenses/agpl-3.0.html"))
        XCTAssertTrue(WatercolorExternalLinkPolicy.isAllowed("mailto:hello@rapier.website"))
        XCTAssertFalse(SceneDelegate.shouldUseUnitTestPlaceholderWindow(
            isDebugBuild: false,
            hasXCTestRuntime: true,
            arguments: []
        ))
        XCTAssertTrue(SceneDelegate.shouldUseUnitTestPlaceholderWindow(
            isDebugBuild: true,
            hasXCTestRuntime: true,
            arguments: []
        ))
        XCTAssertFalse(SceneDelegate.shouldUseUnitTestPlaceholderWindow(
            isDebugBuild: true,
            hasXCTestRuntime: true,
            arguments: ["-UITestMode"]
        ))
    }

    func testCanvasAndNewMenusAndTextInputBracketGuard() throws {
        XCTAssertEqual(WatercolorViewController.makeNewDocumentMenu().children.count, 1)
        XCTAssertEqual(WatercolorViewController.makeCanvasMenu().children.count, 5)

        let suiteName = "app.watercolor.canvasmenu.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let server = try LocalAssetServer(port: 0)
        defer { server.stop() }
        let controller = try WatercolorViewController(
            windowSlot: 14,
            defaults: defaults,
            assetServer: server,
            loadInitialPage: false
        )
        controller.loadViewIfNeeded()
        controller.webView?.navigationDelegate = nil

        let keyCommands = try XCTUnwrap(controller.keyCommands)
        XCTAssertGreaterThanOrEqual(keyCommands.count, 9)

        let previousKeyWindow = try XCTUnwrap(
            UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
                .flatMap { $0.windows }.first(where: { $0.isKeyWindow })
        )
        let window = UIWindow(windowScene: try XCTUnwrap(previousKeyWindow.windowScene))
        window.frame = previousKeyWindow.frame
        window.rootViewController = controller
        defer {
            window.isHidden = true
            window.rootViewController = nil
            previousKeyWindow.makeKey()
        }
        window.makeKeyAndVisible()

        XCTAssertTrue(controller.canPerformAction(#selector(WatercolorViewController.performBrushSmallerShortcut(_:)), withSender: nil))
        XCTAssertTrue(controller.canPerformAction(#selector(WatercolorViewController.performBrushLargerShortcut(_:)), withSender: nil))

        let field = UITextField(frame: CGRect(x: 20, y: 100, width: 200, height: 40))
        field.inputView = UIView()
        field.inputAccessoryView = UIView()
        field.autocorrectionType = .no
        field.spellCheckingType = .no
        field.smartQuotesType = .no
        controller.view.addSubview(field)
        defer { field.resignFirstResponder() }
        XCTAssertTrue(field.becomeFirstResponder())
        XCTAssertFalse(controller.canPerformAction(#selector(WatercolorViewController.performBrushSmallerShortcut(_:)), withSender: nil))
        XCTAssertFalse(controller.canPerformAction(#selector(WatercolorViewController.performBrushLargerShortcut(_:)), withSender: nil))
        XCTAssertTrue(controller.canPerformAction(#selector(WatercolorViewController.performUndoShortcut(_:)), withSender: nil))

        let hoverRing = PencilHoverRingView(frame: .zero)
        hoverRing.update(location: CGPoint(x: 120, y: 140), zOffset: 0.2, rollAngle: .pi / 4, isDark: false, brushSizeUI: 80)
        XCTAssertFalse(hoverRing.isHidden)
        XCTAssertGreaterThan(hoverRing.bounds.width, 40)
        hoverRing.hideRing()
        XCTAssertTrue(hoverRing.isHidden)
    }

    func testNativeInterfaceDoesNotPinWindowLightWhenPagePublishesTheme() throws {
        let suiteName = "app.watercolor.theme.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let server = try LocalAssetServer(port: 0)
        defer { server.stop() }
        let controller = try WatercolorViewController(
            windowSlot: 15,
            defaults: defaults,
            assetServer: server,
            loadInitialPage: false
        )
        controller.loadViewIfNeeded()
        controller.webView?.navigationDelegate = nil

        let previousKeyWindow = try XCTUnwrap(
            UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
                .flatMap { $0.windows }.first(where: { $0.isKeyWindow })
        )
        let window = UIWindow(windowScene: try XCTUnwrap(previousKeyWindow.windowScene))
        window.frame = previousKeyWindow.frame
        window.overrideUserInterfaceStyle = .light
        window.rootViewController = controller
        defer {
            window.isHidden = true
            window.rootViewController = nil
            previousKeyWindow.makeKey()
        }
        window.makeKeyAndVisible()

        controller.applyPageTheme(dark: false)
        XCTAssertEqual(controller.overrideUserInterfaceStyle, .unspecified)
        XCTAssertFalse(controller.isDarkTheme)

        window.overrideUserInterfaceStyle = .dark
        window.updateTraitsIfNeeded()
        controller.updateTraitsIfNeeded()
        window.layoutIfNeeded()
        controller.applyPageTheme(dark: false)
        XCTAssertEqual(controller.overrideUserInterfaceStyle, .unspecified)
        XCTAssertEqual(controller.traitCollection.userInterfaceStyle, .dark)
        XCTAssertTrue(controller.isDarkTheme)
        XCTAssertEqual(controller.preferredStatusBarStyle, .darkContent)

        try controller.controlStore.applyStateDictionary([
            "revision": 1,
            "values": ["canvasDark": false],
            "canUndo": false,
            "canRedo": false,
            "dirty": false,
            "busy": false,
            "document": ["name": ""],
        ])
        controller.handleControlStateUpdated()
        XCTAssertEqual(controller.preferredStatusBarStyle, .darkContent)

        try controller.controlStore.applyStateDictionary([
            "revision": 2,
            "values": ["canvasDark": true],
            "canUndo": false,
            "canRedo": false,
            "dirty": false,
            "busy": false,
            "document": ["name": ""],
        ])
        controller.handleControlStateUpdated()
        XCTAssertEqual(controller.preferredStatusBarStyle, .lightContent)

        try controller.controlStore.applyStateDictionary([
            "revision": 3,
            "values": ["canvasDark": false],
            "canUndo": false,
            "canRedo": false,
            "dirty": false,
            "busy": false,
            "document": ["name": ""],
        ])
        controller.handleControlStateUpdated()
        XCTAssertEqual(controller.preferredStatusBarStyle, .darkContent)
    }

    func testDocumentErrorMessagesHaveNoSemicolons() throws {
        let suiteName = "app.watercolor.copy.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let docs = WatercolorDocuments(defaults: defaults)
        XCTAssertThrowsError(try docs.openRecent(path: "/nonexistent/Painting.svg")) { error in
            XCTAssertFalse(error.localizedDescription.contains(";"))
        }
        XCTAssertThrowsError(try docs.beginTransfer([
            "purpose": "saveAs",
            "requestId": "req-oversized",
            "name": "Huge.svg",
            "mime": "image/svg+xml",
            "payloadLength": WatercolorDocuments.maxDocumentBytes + 1,
            "payloadDigest": String(repeating: "a", count: 64),
        ])) { error in
            XCTAssertFalse(error.localizedDescription.contains(";"))
        }
    }

    func testLeavingAppMidStrokeCommitsStrokeBeforeCheckpointAndAllowsNextFingerStrokeOnReturn() async throws {
        let suiteName = "app.watercolor.midstroke.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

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

        let contentController = WKUserContentController()
        contentController.addUserScript(controller.bridge.makeBootstrapUserScript())
        let config = WKWebViewConfiguration()
        config.userContentController = contentController
        let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 800, height: 600), configuration: config)
        controller.bridge.webView = webView

        let html = """
        <!doctype html>
        <html>
        <body>
          <div id="rapier-draw-surface" class="rapier-draw-surface" role="dialog" aria-modal="true">
            <div class="rapier-draw-stage">
              <svg class="rapier-draw-canvas" xmlns="http://www.w3.org/2000/svg">
                <rect class="rapier-draw-paper" x="0" y="0" width="800" height="600"/>
              </svg>
            </div>
          </div>
        </body>
        </html>
        """

        let previousKeyWindow = try XCTUnwrap(
            UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
                .flatMap { $0.windows }.first(where: { $0.isKeyWindow })
        )
        let hostWindow = UIWindow(windowScene: try XCTUnwrap(previousKeyWindow.windowScene))
        hostWindow.frame = previousKeyWindow.bounds
        let hostVC = UIViewController()
        webView.frame = hostVC.view.bounds
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        hostVC.view.addSubview(webView)
        let navObserver = FixtureWebViewNavigationObserver()
        webView.navigationDelegate = navObserver
        hostWindow.rootViewController = hostVC
        defer {
            webView.navigationDelegate = nil
            webView.stopLoading()
            hostWindow.isHidden = true
            hostWindow.rootViewController = nil
            previousKeyWindow.makeKey()
        }
        hostWindow.makeKeyAndVisible()

        navObserver.loadHTML(html, baseURL: try XCTUnwrap(URL(string: "http://127.0.0.1/")), in: webView)
        try await navObserver.waitForFinish(in: webView, timeout: 15)
        XCTAssertTrue(navObserver.didFinish)
        controller.bridge.admitForTesting(true)

        _ = try await evaluateJS("""
        (function () {
          window.__events = [];
          var paper = document.querySelector('.rapier-draw-paper');
          ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'].forEach(function (type) {
            paper.addEventListener(type, function (e) {
              window.__events.push(type + ':' + e.pointerId + ':' + Math.round(e.clientX) + ',' + Math.round(e.clientY));
            });
          });
          window.RapierHost.addEventListener('message', function (ev) {
            try {
              var msg = JSON.parse(ev.data);
              if (msg && msg.type === 'event' && msg.event === 'window.checkpointRequested') {
                window.__events.push('checkpoint:' + msg.detail.checkpoint);
              }
            } catch (_) {}
          });
          // Simulate an active Pencil stroke at (240, 280) with hovering left true before resigning active.
          window.__rapierUpdatePencil(btoa(JSON.stringify({ active: true, hovering: true, twist: 65, suppressDirectCanvasTouch: false })));
          paper.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'pen', pointerId: 88, clientX: 120, clientY: 140 }));
          paper.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerType: 'pen', pointerId: 88, clientX: 240, clientY: 280 }));
          return 'armed';
        })();
        """, in: webView)

        controller.onSceneWillResignActive()
        var checkpointDone = false
        controller.bridge.requestPauseCheckpoint {
            checkpointDone = true
        }

        let cpDeadline = Date().addingTimeInterval(5)
        var eventsAfterPause: [String] = []
        while Date() < cpDeadline {
            let raw = try await evaluateJS("JSON.stringify(window.__events)", in: webView)
            if let arr = (try? JSONSerialization.jsonObject(with: Data(raw.utf8))) as? [String],
               arr.contains(where: { $0.hasPrefix("checkpoint:") }) {
                eventsAfterPause = arr
                break
            }
            try await Task.sleep(for: .milliseconds(30))
        }

        XCTAssertEqual(eventsAfterPause, [
            "pointerdown:88:120,140",
            "pointermove:88:240,280",
            "pointerup:88:240,280",
            "checkpoint:1",
        ])

        controller.bridge.receiveHostMessageForTesting(#"{"id":"cp-1","operation":"window.checkpointCompleted","arguments":{"checkpoint":1}}"#)
        XCTAssertTrue(checkpointDone)

        controller.onSceneForeground()
        let resumeRaw = try await evaluateJS("""
        (function () {
          var paper = document.querySelector('.rapier-draw-paper');
          paper.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, cancelable: false, pointerType: 'pen', pointerId: 88 }));
          window.__rapierUpdatePencil(btoa(JSON.stringify({ suppressDirectCanvasTouch: false })));
          paper.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 91, clientX: 300, clientY: 320 }));
          paper.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 91, clientX: 330, clientY: 350 }));
          paper.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 91, clientX: 330, clientY: 350 }));
          return JSON.stringify(window.__events);
        })();
        """, in: webView)
        let finalEvents = try XCTUnwrap(
            try JSONSerialization.jsonObject(with: Data(resumeRaw.utf8)) as? [String]
        )
        XCTAssertEqual(finalEvents, [
            "pointerdown:88:120,140",
            "pointermove:88:240,280",
            "pointerup:88:240,280",
            "checkpoint:1",
            "pointerdown:91:300,320",
            "pointermove:91:330,350",
            "pointerup:91:330,350",
        ])
    }

    func testSimultaneousPencilAndFingerCancelsFingerBlocksCameraAndSuppressesPalmTouches() async throws {
        let suiteName = "app.watercolor.pencilfinger.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let server = try LocalAssetServer(port: 0)
        defer { server.stop() }
        let bootstrapScript: WKUserScript = try {
            let controller = try WatercolorViewController(
                windowSlot: 22,
                defaults: defaults,
                assetServer: server,
                loadInitialPage: false
            )
            controller.loadViewIfNeeded()
            controller.webView?.navigationDelegate = nil

            let directOnly = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
            XCTAssertEqual(controller.cameraPinchGestureRecognizer?.allowedTouchTypes, directOnly)
            XCTAssertEqual(controller.cameraPanGestureRecognizer?.allowedTouchTypes, directOnly)
            return controller.bridge.makeBootstrapUserScript()
        }()

        let contentController = WKUserContentController()
        contentController.addUserScript(bootstrapScript)
        let config = WKWebViewConfiguration()
        config.userContentController = contentController
        let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 800, height: 600), configuration: config)

        let html = """
        <!doctype html>
        <html>
        <body>
          <div id="rapier-draw-surface" class="rapier-draw-surface" role="dialog" aria-modal="true">
            <div class="rapier-draw-stage">
              <svg class="rapier-draw-canvas" xmlns="http://www.w3.org/2000/svg">
                <rect class="rapier-draw-paper" x="0" y="0" width="800" height="600"/>
              </svg>
            </div>
          </div>
        </body>
        </html>
        """

        let previousKeyWindow = try XCTUnwrap(
            UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
                .flatMap { $0.windows }.first(where: { $0.isKeyWindow })
        )
        let hostWindow = UIWindow(windowScene: try XCTUnwrap(previousKeyWindow.windowScene))
        hostWindow.frame = previousKeyWindow.bounds
        let hostVC = UIViewController()
        webView.frame = hostVC.view.bounds
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        hostVC.view.addSubview(webView)
        let navObserver = FixtureWebViewNavigationObserver()
        webView.navigationDelegate = navObserver
        hostWindow.rootViewController = hostVC
        defer {
            webView.navigationDelegate = nil
            webView.stopLoading()
            hostWindow.isHidden = true
            hostWindow.rootViewController = nil
            previousKeyWindow.makeKey()
        }
        hostWindow.makeKeyAndVisible()

        navObserver.loadHTML(html, baseURL: try XCTUnwrap(URL(string: "http://127.0.0.1/")), in: webView)
        try await navObserver.waitForFinish(in: webView, timeout: 15)
        XCTAssertTrue(navObserver.didFinish)

        let raw = try await evaluateJS("""
        (function () {
          var paper = document.querySelector('.rapier-draw-paper');
          var log = [];
          ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'].forEach(function (type) {
            paper.addEventListener(type, function (e) {
              log.push(type + ':' + e.pointerType + ':' + e.pointerId + (e.pointerType === 'pen' ? (':twist=' + (e.twist || 0)) : ''));
            });
          });

          // Allow finger drawing initially, then touch a finger down before Apple Pencil lands.
          window.__rapierUpdatePencil(btoa(JSON.stringify({ active: false, hovering: false, twist: 33, suppressDirectCanvasTouch: false })));
          paper.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 101, clientX: 90, clientY: 95 }));
          paper.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 101, clientX: 110, clientY: 115 }));

          // Apple Pencil touches down while finger 101 is still held: finger 101 must cancel immediately.
          paper.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'pen', pointerId: 202, clientX: 240, clientY: 260, twist: 0 }));

          // Subsequent movement of finger 101 and a second resting-palm touch 102 must be suppressed without triggering 2-finger pinch.
          paper.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 101, clientX: 130, clientY: 135 }));
          paper.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 102, clientX: 400, clientY: 420 }));
          paper.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 102, clientX: 410, clientY: 430 }));

          // Pencil continues smoothly and lifts cleanly.
          paper.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerType: 'pen', pointerId: 202, clientX: 280, clientY: 300, twist: 0 }));
          paper.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'pen', pointerId: 202, clientX: 280, clientY: 300, twist: 0 }));
          paper.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 101, clientX: 130, clientY: 135 }));
          paper.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 102, clientX: 410, clientY: 430 }));

          var duringPencilLog = log.slice();
          // After both lift, two-finger pinch works normally again.
          var pinchLog = [];
          paper.addEventListener('pointermove', function (e) {
            if (e.pointerType === 'touch') pinchLog.push(e.pointerId);
          });
          paper.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 301, clientX: 200, clientY: 200 }));
          paper.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 302, clientX: 350, clientY: 350 }));
          paper.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 301, clientX: 190, clientY: 190 }));
          paper.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 302, clientX: 360, clientY: 360 }));
          paper.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 301 }));
          paper.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 302 }));

          return JSON.stringify({ log: duringPencilLog, pinchMoves: pinchLog });
        })();
        """, in: webView)

        let parsed = try XCTUnwrap(
            try JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]
        )
        XCTAssertEqual(parsed["log"] as? [String], [
            "pointerdown:touch:101",
            "pointermove:touch:101",
            "pointercancel:touch:101",
            "pointerdown:pen:202:twist=33",
            "pointermove:pen:202:twist=33",
            "pointerup:pen:202:twist=0",
        ])
        XCTAssertEqual(parsed["pinchMoves"] as? [Int], [301, 302])
    }

    func testStreamingLargePaintingTransferAndDownsampledShareThumbnail() throws {
        let suiteName = "app.watercolor.largepainting.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 2400, height: 1800), format: format)
        let pngData = renderer.pngData { ctx in
            UIColor(red: 0.96, green: 0.95, blue: 0.92, alpha: 1).setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 2400, height: 1800))
            for idx in 0..<24 {
                UIColor(
                    hue: CGFloat(idx) / 24.0,
                    saturation: 0.65,
                    brightness: 0.78,
                    alpha: 0.85
                ).setFill()
                ctx.cgContext.fillEllipse(in: CGRect(
                    x: CGFloat((idx * 97) % 2100),
                    y: CGFloat((idx * 131) % 1500),
                    width: 320,
                    height: 260
                ))
            }
        }
        XCTAssertGreaterThan(pngData.count, WatercolorDocuments.chunkBytes, "Fixture PNG should span multiple transfer chunks")
        let expectedDigest = WatercolorDocuments.sha256Hex(pngData)

        let presenter = UIViewController()
        _ = presenter.view
        let docs = WatercolorDocuments(windowSlot: 23, defaults: defaults)
        docs.presenter = presenter

        let begin = try docs.beginTransfer([
            "purpose": "share",
            "requestId": "req-large-share",
            "name": "Wide-Studio-Wash.png",
            "mime": "image/png",
            "documentAuthority": "",
            "documentGeneration": 1,
            "documentRevision": 1,
            "payloadLength": pngData.count,
            "payloadDigest": expectedDigest,
        ])
        let generation = try XCTUnwrap(begin["generation"] as? String)

        var offset = 0
        var seq = 0
        while offset < pngData.count {
            let end = min(offset + WatercolorDocuments.chunkBytes, pngData.count)
            let chunk = pngData.subdata(in: offset..<end)
            let ack = try docs.appendTransferChunk(
                requestId: "req-large-share",
                generation: generation,
                sequence: seq,
                bytes: chunk
            )
            XCTAssertEqual(ack["received"] as? Int, end)
            offset = end
            seq += 1
        }
        XCTAssertGreaterThanOrEqual(seq, 2)

        let finished = try docs.finishTransfer(["requestId": "req-large-share"])
        XCTAssertEqual(finished["shared"] as? Bool, true)

        let shareDirPath = try XCTUnwrap(docs.activeShareDirectoryPathsForTesting.first)
        defer { try? FileManager.default.removeItem(atPath: shareDirPath) }
        let stagedURL = URL(fileURLWithPath: shareDirPath, isDirectory: true)
            .appendingPathComponent("Wide-Studio-Wash.png", isDirectory: false)

        let (diskDigest, diskLength) = try WatercolorDocuments.streamedDigestAndLength(at: stagedURL)
        XCTAssertEqual(diskLength, pngData.count)
        XCTAssertEqual(diskDigest, expectedDigest)

        let thumbnail = try XCTUnwrap(WatercolorDocuments.makeSharePreviewThumbnail(at: stagedURL, maxPixelSize: 512))
        let pixelWidth = thumbnail.cgImage?.width ?? Int(thumbnail.size.width * thumbnail.scale)
        let pixelHeight = thumbnail.cgImage?.height ?? Int(thumbnail.size.height * thumbnail.scale)
        XCTAssertLessThanOrEqual(max(pixelWidth, pixelHeight), 512)
        XCTAssertGreaterThanOrEqual(max(pixelWidth, pixelHeight), 256)

        XCTAssertThrowsError(try WatercolorDocuments.coordinatedRead(from: stagedURL, maxBytes: pngData.count - 1))
    }

    func testFullDiskRefusesTransferPreservesBoundPaintingAndSweepsStaleStaging() async throws {
        let suiteName = "app.watercolor.fulldisk.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let fm = FileManager.default
        let workDir = fm.temporaryDirectory.appendingPathComponent("watercolor-fulldisk-\(UUID().uuidString)", isDirectory: true)
        try fm.createDirectory(at: workDir, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: workDir) }

        let staleStaging = fm.temporaryDirectory
            .appendingPathComponent("rapier-transfer-stale-\(UUID().uuidString.lowercased())", isDirectory: true)
        try fm.createDirectory(at: staleStaging, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: staleStaging) }
        try Data("stale".utf8).write(to: staleStaging.appendingPathComponent("Old.svg"), options: .atomic)
        try fm.setAttributes([.modificationDate: Date().addingTimeInterval(-600)], ofItemAtPath: staleStaging.path)

        let originalSVG = Data("<svg xmlns=\"http://www.w3.org/2000/svg\"><desc>safe-bound-painting</desc></svg>".utf8)
        let boundURL = workDir.appendingPathComponent("Harbor-Morning.svg", isDirectory: false)
        try originalSVG.write(to: boundURL, options: .atomic)

        let docs = WatercolorDocuments(windowSlot: 24, defaults: defaults)
        var intakeId: Int?
        docs.sendIntakeControl = { msg in
            if msg["type"] as? String == "begin" { intakeId = msg["id"] as? Int }
        }
        docs.markPageReady()
        docs.markIntakeReady()
        docs.enqueueExternalURL(boundURL)
        await docs.waitForPendingWorkForTesting()
        let openedId = try XCTUnwrap(intakeId)
        XCTAssertEqual(docs.acceptOpened(["intakeId": openedId])["bound"] as? Bool, true)
        let originalGen = try XCTUnwrap(docs.boundDocument?.fileGeneration)
        let authority = try XCTUnwrap(docs.boundDocument?.authority)

        docs.availableDiskCapacityProvider = { _ in 0 }
        let replacementSVG = Data("<svg xmlns=\"http://www.w3.org/2000/svg\"><desc>new-wash-under-full-disk</desc></svg>".utf8)
        let replacementDigest = WatercolorDocuments.sha256Hex(replacementSVG)

        XCTAssertThrowsError(try docs.beginTransfer([
            "purpose": "saveAs",
            "requestId": "req-fulldisk-stage",
            "name": "Blocked.svg",
            "mime": "image/svg+xml",
            "payloadLength": replacementSVG.count,
            "payloadDigest": replacementDigest,
        ])) { error in
            XCTAssertEqual(error.localizedDescription, WatercolorDocuments.fullDiskMessage)
            XCTAssertFalse(error.localizedDescription.contains(";"))
            XCTAssertFalse(error.localizedDescription.localizedCaseInsensitiveContains("byte"))
        }
        XCTAssertFalse(fm.fileExists(atPath: staleStaging.path), "Low-disk check should sweep aged orphan staging")

        let tempRootCanonical = LiveStagingRegistry.canonicalPath(for: fm.temporaryDirectory)
        let workDirCanonical = LiveStagingRegistry.canonicalPath(for: workDir)
        docs.availableDiskCapacityProvider = { url in
            let canonical = LiveStagingRegistry.canonicalPath(for: url)
            if canonical.hasPrefix(workDirCanonical) {
                return 0
            }
            if canonical.hasPrefix(tempRootCanonical) {
                return 64 * 1024 * 1024
            }
            return 64 * 1024 * 1024
        }

        let begin = try docs.beginTransfer([
            "purpose": "saveInPlace",
            "requestId": "req-fulldisk-inplace",
            "name": "Harbor-Morning.svg",
            "mime": "image/svg+xml",
            "documentAuthority": authority,
            "documentGeneration": 2,
            "documentRevision": 2,
            "fileGeneration": originalGen,
            "payloadLength": replacementSVG.count,
            "payloadDigest": replacementDigest,
        ])
        let gen = try XCTUnwrap(begin["generation"] as? String)
        _ = try docs.appendTransferChunk(requestId: "req-fulldisk-inplace", generation: gen, sequence: 0, bytes: replacementSVG)

        XCTAssertThrowsError(try docs.finishTransfer(["requestId": "req-fulldisk-inplace"])) { error in
            XCTAssertEqual(error.localizedDescription, WatercolorDocuments.fullDiskMessage)
        }
        XCTAssertEqual(try Data(contentsOf: boundURL), originalSVG, "Existing bound painting must remain uncorrupted on full disk")
        XCTAssertEqual(docs.boundDocument?.fileGeneration, originalGen)

        let cocoaOOS = NSError(domain: NSCocoaErrorDomain, code: NSFileWriteOutOfSpaceError)
        let posixOOS = NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC))
        XCTAssertEqual(WatercolorDocuments.mapFilesystemWriteError(cocoaOOS).localizedDescription, WatercolorDocuments.fullDiskMessage)
        XCTAssertEqual(WatercolorDocuments.mapFilesystemWriteError(posixOOS).localizedDescription, WatercolorDocuments.fullDiskMessage)
    }

    func testFixtureObserverRecoversFromWebContentTerminationAndControllerSkipsUnneededInitialLoad() async throws {
        let suiteName = "app.watercolor.initload.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let server = try LocalAssetServer(port: 0)
        defer { server.stop() }
        let controller = try WatercolorViewController(
            windowSlot: 26,
            defaults: defaults,
            assetServer: server,
            loadInitialPage: false
        )
        controller.loadViewIfNeeded()
        XCTAssertFalse(controller.navigationInFlight)
        XCTAssertFalse(controller.pageLoaded)
        XCTAssertFalse(server.hasServedPage(inGeneration: server.generation))

        let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 320, height: 240))
        let observer = FixtureWebViewNavigationObserver()
        webView.navigationDelegate = observer
        defer {
            webView.navigationDelegate = nil
            webView.stopLoading()
        }
        observer.loadHTML("<!doctype html><html><body><p id='ok'>ready</p></body></html>", baseURL: try XCTUnwrap(URL(string: "http://127.0.0.1/")), in: webView)
        observer.webViewWebContentProcessDidTerminate(webView)
        XCTAssertEqual(observer.reloadAttempts, 1)
        XCTAssertFalse(observer.contentProcessTerminated)
        observer.webView(webView, didFinish: nil)
        try await observer.waitForFinish(in: webView, timeout: 1)
        XCTAssertTrue(observer.didFinish)
    }

    func testProvisionalNavigationFailureRetriesAutomaticallyBeforeShowingStartupError() async throws {
        let suiteName = "app.watercolor.provretry.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let server = try LocalAssetServer(port: 0)
        defer { server.stop() }
        let controller = try WatercolorViewController(
            windowSlot: 27,
            defaults: defaults,
            assetServer: server,
            loadInitialPage: false
        )
        controller.loadViewIfNeeded()
        let webView = try XCTUnwrap(controller.webView)
        webView.navigationDelegate = nil
        defer { webView.stopLoading() }

        let cancelled = NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled)
        controller.webView(webView, didFailProvisionalNavigation: nil, withError: cancelled)
        XCTAssertEqual(controller.provisionalNavigationRetryCount, 0)
        XCTAssertFalse(controller.navigationInFlight)
        XCTAssertFalse(controller.isShowingStartFailure)

        let transient = NSError(domain: NSURLErrorDomain, code: NSURLErrorNetworkConnectionLost)
        controller.webView(webView, didFailProvisionalNavigation: nil, withError: transient)
        XCTAssertEqual(controller.provisionalNavigationRetryCount, 1)
        XCTAssertTrue(controller.navigationInFlight)
        XCTAssertFalse(controller.isShowingStartFailure)
        webView.stopLoading()

        controller.webView(webView, didFailProvisionalNavigation: nil, withError: transient)
        XCTAssertEqual(controller.provisionalNavigationRetryCount, 2)
        XCTAssertTrue(controller.navigationInFlight)
        XCTAssertFalse(controller.isShowingStartFailure)
        webView.stopLoading()

        controller.webView(webView, didFailProvisionalNavigation: nil, withError: transient)
        XCTAssertEqual(controller.provisionalNavigationRetryCount, 2)
        XCTAssertFalse(controller.navigationInFlight)
        XCTAssertTrue(controller.isShowingStartFailure)

        controller.onSceneForeground()
        XCTAssertEqual(controller.provisionalNavigationRetryCount, 0)
        XCTAssertFalse(controller.isShowingStartFailure)
        webView.stopLoading()

        let (_, response) = try await URLSession.shared.data(from: server.pageURL)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        controller.bridge.admitVerifiedNavigation(serverGeneration: server.generation)
        controller.webView(webView, didFinish: nil)
        XCTAssertTrue(controller.pageLoaded)
        XCTAssertEqual(controller.provisionalNavigationRetryCount, 0)
    }

    func testSharedAssetServerWarmsOffMainActorAndSceneDelegateQueuesEarlyExternalURLs() async throws {
        let idleServer = try LocalAssetServer(port: 0)
        let idleClient = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        XCTAssertGreaterThanOrEqual(idleClient, 0)
        defer { Darwin.close(idleClient) }
        var rcvTimeout = timeval(tv_sec: 1, tv_usec: 0)
        _ = Darwin.setsockopt(idleClient, SOL_SOCKET, SO_RCVTIMEO, &rcvTimeout, socklen_t(MemoryLayout<timeval>.size))
        var idleAddr = sockaddr_in()
        idleAddr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        idleAddr.sin_family = sa_family_t(AF_INET)
        idleAddr.sin_port = idleServer.port.bigEndian
        idleAddr.sin_addr = in_addr(s_addr: UInt32(INADDR_LOOPBACK).bigEndian)
        let connectRC = withUnsafePointer(to: &idleAddr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.connect(idleClient, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        XCTAssertEqual(connectRC, 0)
        try await Task.sleep(for: .milliseconds(20))
        let stopStart = Date()
        idleServer.stop()
        var scratch = [UInt8](repeating: 0, count: 16)
        let postStopRead = Darwin.recv(idleClient, &scratch, scratch.count, 0)
        XCTAssertLessThanOrEqual(postStopRead, 0)
        XCTAssertLessThan(Date().timeIntervalSince(stopStart), 0.8)

        let launchPrep = try await LocalAssetServer.prepareForLaunchOffMainActor()
        let offMain = try await LocalAssetServer.sharedOffMainActor()
        defer { offMain.stop() }
        let direct = try LocalAssetServer.shared()
        XCTAssertTrue(launchPrep === offMain)
        XCTAssertTrue(offMain === direct)
        XCTAssertEqual(offMain.port, LocalAssetServer.fixedPort)
        XCTAssertTrue(offMain.isReady)

        let portFinder = try LocalAssetServer(port: 0)
        let contestedPort = portFinder.port
        portFinder.stop()
        let portBlocker = try XCTUnwrap(Self.holdLoopbackPort(contestedPort))
        var portBlockerOpen = true
        defer { if portBlockerOpen { Darwin.close(portBlocker) } }

        let unstarted = try LocalAssetServer(port: contestedPort, startImmediately: false)
        defer { unstarted.stop() }
        XCTAssertFalse(unstarted.isReady)
        XCTAssertEqual(unstarted.port, contestedPort)

        let launchSuite = "app.watercolor.launchgrace.\(UUID().uuidString)"
        let launchDefaults = try XCTUnwrap(UserDefaults(suiteName: launchSuite))
        defer { launchDefaults.removePersistentDomain(forName: launchSuite) }
        launchDefaults.set(false, forKey: WatercolorFeatureSwitches.nativeInterfaceKey)

        let launchStart = Date()
        let launchController = try WatercolorViewController(
            windowSlot: 29,
            defaults: launchDefaults,
            assetServer: unstarted,
            loadInitialPage: false
        )
        launchController.loadViewIfNeeded()
        launchController.startInitialLaunchLoad()
        XCTAssertTrue(launchController.initialLaunchInFlight)
        XCTAssertFalse(launchController.isShowingStartFailure)
        launchController.onSceneForeground()
        XCTAssertLessThan(Date().timeIntervalSince(launchStart), 0.25)

        try await Task.sleep(for: .milliseconds(180))
        Darwin.close(portBlocker)
        portBlockerOpen = false

        let readyDeadline = Date().addingTimeInterval(5)
        while Date() < readyDeadline && !(unstarted.isReady && (launchController.navigationInFlight || launchController.pageLoaded)) {
            try await Task.sleep(for: .milliseconds(40))
        }
        XCTAssertTrue(unstarted.isReady)
        XCTAssertEqual(unstarted.generation, 1)
        XCTAssertFalse(launchController.isShowingStartFailure)
        launchController.webView?.stopLoading()

        let suiteName = "app.watercolor.coldqueue.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let tempFile = FileManager.default.temporaryDirectory
            .appendingPathComponent("cold-launch-\(UUID().uuidString).svg", isDirectory: false)
        try Data("<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>".utf8).write(to: tempFile, options: .atomic)
        defer { try? FileManager.default.removeItem(at: tempFile) }

        let sceneDelegate = SceneDelegate()
        sceneDelegate.recordExternalOpenURL(try XCTUnwrap(URL(string: "https://rapier.website/")))
        sceneDelegate.recordExternalOpenURL(tempFile)
        XCTAssertEqual(sceneDelegate.pendingOpenURLs, [tempFile])

        let docs = WatercolorDocuments(windowSlot: 28, defaults: defaults)
        var openedNames: [String] = []
        docs.sendIntakeControl = { msg in
            if msg["type"] as? String == "begin", let name = msg["name"] as? String {
                openedNames.append(name)
            }
        }
        sceneDelegate.flushPendingOpenURLs(into: docs)
        XCTAssertTrue(sceneDelegate.pendingOpenURLs.isEmpty)
        XCTAssertTrue(docs.hasPendingIntake)
        docs.markPageReady()
        docs.markIntakeReady()
        await docs.waitForPendingWorkForTesting()
        XCTAssertEqual(openedNames, [tempFile.lastPathComponent])

        let termServer = try LocalAssetServer(port: 0)
        let (_, _) = try await URLSession.shared.data(from: termServer.pageURL)
        launchController.bridge.admitVerifiedNavigation(serverGeneration: termServer.generation)
        let checkpointScene = SceneDelegate()
        let checkpointController = try WatercolorViewController(
            windowSlot: 30,
            defaults: launchDefaults,
            assetServer: termServer,
            loadInitialPage: false
        )
        checkpointController.loadViewIfNeeded()
        checkpointController.bridge.admitVerifiedNavigation(serverGeneration: termServer.generation)
        checkpointScene.attachRootControllerForTesting(checkpointController)
        checkpointScene.requestBackgroundCheckpoint()
        XCTAssertTrue(checkpointScene.checkpointInFlight)
        let firstGen = checkpointScene.activeCheckpointGeneration
        checkpointScene.requestBackgroundCheckpoint()
        XCTAssertEqual(checkpointScene.activeCheckpointGeneration, firstGen)
        checkpointController.bridge.receiveHostMessageForTesting(
            #"{"id":"cp-coalesced","operation":"window.checkpointCompleted","arguments":{"checkpoint":1}}"#
        )
        XCTAssertFalse(checkpointScene.checkpointInFlight)
        let termStart = Date()
        checkpointScene.prepareForTermination()
        termServer.stopForTermination()
        XCTAssertFalse(termServer.isReady)
        XCTAssertLessThan(Date().timeIntervalSince(termStart), 0.1)
    }

    func testOpenRasterDocumentTypeEmptyAndUnsupportedFileRefusalCancelAndPlainCopy() async throws {
        let infoURL = Bundle.main.bundleURL.appendingPathComponent("Info.plist")
        let infoData = try Data(contentsOf: infoURL)
        let info = try XCTUnwrap(
            PropertyListSerialization.propertyList(from: infoData, options: [], format: nil) as? [String: Any]
        )
        let docTypes = try XCTUnwrap(info["CFBundleDocumentTypes"] as? [[String: Any]])
        for docType in docTypes {
            XCTAssertEqual(docType["CFBundleTypeRole"] as? String, "Editor")
        }
        let declaredContentTypes = Set(docTypes.flatMap { ($0["LSItemContentTypes"] as? [String]) ?? [] })
        XCTAssertTrue(declaredContentTypes.contains("public.svg-image"))
        XCTAssertTrue(declaredContentTypes.contains("org.jpeg.jpeg-xl"))
        XCTAssertTrue(declaredContentTypes.contains("org.freedesktop.openraster"))
        XCTAssertTrue(declaredContentTypes.contains("public.image"))

        let importedTypes = try XCTUnwrap(info["UTImportedTypeDeclarations"] as? [[String: Any]])
        let importedIds = Set(importedTypes.compactMap { $0["UTTypeIdentifier"] as? String })
        XCTAssertTrue(importedIds.contains("org.jpeg.jpeg-xl"))
        XCTAssertTrue(importedIds.contains("org.freedesktop.openraster"))

        let heicClass = WatercolorDocuments.classifyIntakeType(
            for: URL(fileURLWithPath: "/tmp/CameraPhoto.HEIC"),
            data: Data([0x00, 0x00, 0x00, 0x18])
        )
        XCTAssertEqual(heicClass.binary, true)
        XCTAssertEqual(heicClass.mime, "image/heic")
        XCTAssertEqual(heicClass.supported, true)

        let suiteName = "app.watercolor.intakefailures.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let workDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("watercolor-intake-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: workDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: workDir) }

        let emptyFile = workDir.appendingPathComponent("Blank.svg")
        try Data().write(to: emptyFile)
        let unsupportedFile = workDir.appendingPathComponent("Archive.zip")
        try Data([0x50, 0x4B, 0x03, 0x04, 0x00, 0x01, 0x02, 0x03]).write(to: unsupportedFile)

        let docs = WatercolorDocuments(windowSlot: 29, defaults: defaults)
        var openFailures: [String] = []
        var noticedMessages: [String] = []
        docs.sendHostEvent = { name, detail in
            if name == "file.openFailed", let msg = detail["message"] as? String {
                openFailures.append(msg)
            }
        }
        docs.onOpenFailed = { msg in
            noticedMessages.append(msg)
        }
        docs.markPageReady()
        docs.markIntakeReady()

        docs.enqueueExternalURL(emptyFile)
        docs.enqueueExternalURL(unsupportedFile)
        await docs.waitForPendingWorkForTesting()
        XCTAssertEqual(openFailures, [
            WatercolorDocuments.emptyFileMessage,
            WatercolorDocuments.unsupportedFileMessage,
        ])
        XCTAssertEqual(noticedMessages, openFailures)

        let svgPayload = Data("<svg xmlns=\"http://www.w3.org/2000/svg\"><rect width=\"10\" height=\"10\"/></svg>".utf8)
        let digest = WatercolorDocuments.sha256Hex(svgPayload)
        let begin1 = try docs.beginTransfer([
            "purpose": "saveAs",
            "requestId": "req-cancel-midstream",
            "name": "CancelStream.svg",
            "mime": "image/svg+xml",
            "payloadLength": svgPayload.count,
            "payloadDigest": digest,
        ])
        let gen1 = try XCTUnwrap(begin1["generation"] as? String)
        _ = try docs.appendTransferChunk(
            requestId: "req-cancel-midstream",
            generation: gen1,
            sequence: 0,
            bytes: svgPayload.prefix(12)
        )
        let cancelMid = docs.cancelTransfer(requestId: "req-cancel-midstream")
        XCTAssertEqual(cancelMid["cancelled"] as? Bool, true)
        XCTAssertThrowsError(try docs.finishTransfer(["requestId": "req-cancel-midstream"]))

        let presenter = UIViewController()
        _ = presenter.view
        docs.presenter = presenter
        let begin2 = try docs.beginTransfer([
            "purpose": "saveAs",
            "requestId": "req-cancel-picker",
            "name": "CancelPicker.svg",
            "mime": "image/svg+xml",
            "payloadLength": svgPayload.count,
            "payloadDigest": digest,
        ])
        let gen2 = try XCTUnwrap(begin2["generation"] as? String)
        _ = try docs.appendTransferChunk(
            requestId: "req-cancel-picker",
            generation: gen2,
            sequence: 0,
            bytes: svgPayload
        )
        _ = try docs.finishTransfer(["requestId": "req-cancel-picker"])
        let pickerStaging = try XCTUnwrap(docs.pendingPickerStagingDirectoryForTesting)
        XCTAssertTrue(FileManager.default.fileExists(atPath: pickerStaging.path))
        _ = docs.cancelTransfer(requestId: "req-cancel-picker")
        XCTAssertFalse(FileManager.default.fileExists(atPath: pickerStaging.path))

        let sampleErrors: [Error] = [
            WatercolorDocuments.mapFilesystemWriteError(NSError(domain: NSCocoaErrorDomain, code: NSFileWriteOutOfSpaceError)),
            WatercolorDocuments.mapFilesystemWriteError(NSError(domain: NSCocoaErrorDomain, code: NSFileWriteNoPermissionError)),
            WatercolorDocuments.mapFilesystemWriteError(NSError(domain: NSPOSIXErrorDomain, code: Int(EROFS))),
            WatercolorDocuments.mapFilesystemWriteError(NSError(domain: NSPOSIXErrorDomain, code: Int(EIO))),
        ]
        let allMessages = openFailures + sampleErrors.map(\.localizedDescription) + [
            WatercolorDocuments.fileTooLargeMessage,
            WatercolorDocuments.saveTooLargeMessage,
        ]
        for message in allMessages {
            XCTAssertFalse(message.contains(";"), "Semicolon in message: \(message)")
            for forbidden in ["byte", "bytes", "kb", "mb", "gb", "sha-256", "sha256", "payload"] {
                XCTAssertFalse(
                    message.lowercased().contains(forbidden),
                    "Technical byte/hash word '\(forbidden)' in message: \(message)"
                )
            }
        }
    }

    func testFortyEightMegapixelPhotoImportAndIntakeDownsampleWithoutOOMAndSupportCancel() async throws {
        let fm = FileManager.default
        let workDir = fm.temporaryDirectory
            .appendingPathComponent("watercolor-48mp-\(UUID().uuidString)", isDirectory: true)
        try fm.createDirectory(at: workDir, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: workDir) }

        let photo48MP = workDir.appendingPathComponent("StudioReference-48MP.jpg", isDirectory: false)
        let width48MP = 8064
        let height48MP = 6048
        XCTAssertGreaterThanOrEqual(width48MP * height48MP, 48_000_000)

        try autoreleasepool {
            let colorSpace = CGColorSpaceCreateDeviceGray()
            let ctx = try XCTUnwrap(CGContext(
                data: nil,
                width: width48MP,
                height: height48MP,
                bitsPerComponent: 8,
                bytesPerRow: width48MP,
                space: colorSpace,
                bitmapInfo: CGImageAlphaInfo.none.rawValue
            ))
            ctx.setFillColor(gray: 0.92, alpha: 1.0)
            ctx.fill(CGRect(x: 0, y: 0, width: width48MP, height: height48MP))
            ctx.setFillColor(gray: 0.28, alpha: 1.0)
            ctx.fillEllipse(in: CGRect(x: 1200, y: 900, width: 5600, height: 4200))
            let cgImage = try XCTUnwrap(ctx.makeImage())
            let dest = try XCTUnwrap(CGImageDestinationCreateWithURL(
                photo48MP as CFURL,
                UTType.jpeg.identifier as CFString,
                1,
                nil
            ))
            CGImageDestinationAddImage(
                dest,
                cgImage,
                [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary
            )
            XCTAssertTrue(CGImageDestinationFinalize(dest))
        }

        let srcProps = try XCTUnwrap(
            CGImageSourceCreateWithURL(photo48MP as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary)
                .flatMap { CGImageSourceCopyPropertiesAtIndex($0, 0, nil) as? [CFString: Any] }
        )
        XCTAssertEqual((srcProps[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue, width48MP)
        XCTAssertEqual((srcProps[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue, height48MP)

        let canvasPrepared = try await Task.detached(priority: .userInitiated) {
            try WatercolorImageAdmission.prepareStudioImport(from: photo48MP, mode: .canvasImage)
        }.value
        XCTAssertTrue(canvasPrepared.wasDownsampled)
        XCTAssertEqual(max(canvasPrepared.pixelWidth, canvasPrepared.pixelHeight), WatercolorImageAdmission.maxCanvasImagePixelDimension)
        XCTAssertEqual(canvasPrepared.pixelWidth, 4096)
        XCTAssertEqual(canvasPrepared.pixelHeight, 3072)
        XCTAssertEqual(canvasPrepared.mime, "image/jpeg")
        let encodedPayload = try JSONSerialization.data(withJSONObject: [
            "name": canvasPrepared.name,
            "mime": canvasPrepared.mime,
            "base64": canvasPrepared.data.base64EncodedString(),
        ])
        XCTAssertLessThan(encodedPayload.count, RapierBridge.maxControlMessageChars)

        let brushPrepared = try await Task.detached(priority: .userInitiated) {
            try WatercolorImageAdmission.prepareStudioImport(from: photo48MP, mode: .brushTip)
        }.value
        XCTAssertTrue(brushPrepared.wasDownsampled)
        XCTAssertEqual(max(brushPrepared.pixelWidth, brushPrepared.pixelHeight), WatercolorImageAdmission.maxBrushTipPixelDimension)

        let suiteName = "app.watercolor.48mpintake.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let docs = WatercolorDocuments(windowSlot: 30, defaults: defaults)
        var intakeBegin: [String: Any]?
        var streamedBytes = Data()
        docs.sendIntakeControl = { msg in
            if msg["type"] as? String == "begin" { intakeBegin = msg }
        }
        docs.sendIntakeChunkFrame = { [weak docs] id, gen, seq, chunk in
            streamedBytes.append(chunk)
            docs?.handleIntakeChunkAck(requestId: String(id), generation: gen, ok: true, sequence: seq)
        }
        docs.markPageReady()
        docs.markIntakeReady()
        docs.enqueueExternalURL(photo48MP)
        await docs.waitForPendingWorkForTesting()

        let beginEvent = try XCTUnwrap(intakeBegin)
        XCTAssertEqual(beginEvent["contentType"] as? String, "image/jpeg")
        XCTAssertFalse(streamedBytes.isEmpty)
        let intakeId = try XCTUnwrap(beginEvent["id"] as? Int)
        XCTAssertEqual(docs.acceptOpened(["intakeId": intakeId])["bound"] as? Bool, false)
        XCTAssertNil(docs.boundDocument)

        let emptyImg = workDir.appendingPathComponent("Empty.png")
        try Data().write(to: emptyImg)
        XCTAssertThrowsError(try WatercolorImageAdmission.prepareStudioImport(from: emptyImg, mode: .canvasImage)) { err in
            XCTAssertEqual(err.localizedDescription, WatercolorDocuments.emptyFileMessage)
        }
        let badImg = workDir.appendingPathComponent("Corrupt.png")
        try Data([0x01, 0x02, 0x03, 0x04, 0x00, 0xFF]).write(to: badImg)
        XCTAssertThrowsError(try WatercolorImageAdmission.prepareStudioImport(from: badImg, mode: .canvasImage)) { err in
            XCTAssertEqual(err.localizedDescription, WatercolorDocuments.unsupportedFileMessage)
        }

        let store = ControlStore { _, _, reqId in
            ControlInvokeResult(requestId: reqId, ok: true, value: .bool(true), reason: nil)
        }
        var cancelCalled = false
        store.setLocalProgress(
            WatercolorProgressState(label: "Importing picture…", fraction: nil, cancellable: true),
            onCancel: { cancelCalled = true }
        )
        XCTAssertEqual(store.progressState?.label, "Importing picture…")
        let cancelRes = await store.invoke("progress.cancel")
        XCTAssertTrue(cancelRes.ok)
        XCTAssertTrue(cancelCalled)
        XCTAssertNil(store.progressState)

        store.postLocalNotice(WatercolorImageAdmission.backgroundInterruptedMessage)
        XCTAssertEqual(store.studioNotice?.message, WatercolorImageAdmission.backgroundInterruptedMessage)
        XCTAssertFalse(WatercolorImageAdmission.backgroundInterruptedMessage.contains(";"))
        let dismissRes = await store.invoke("notice.dismiss")
        XCTAssertTrue(dismissRes.ok)
        XCTAssertNil(store.studioNotice)
    }

    func testDocumentHashingIntakeAndPickerVerificationRunOffMainActor() async throws {
        let suiteName = "app.watercolor.offmainio.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let fm = FileManager.default
        let workDir = fm.temporaryDirectory
            .appendingPathComponent("watercolor-offmainio-\(UUID().uuidString)", isDirectory: true)
        try fm.createDirectory(at: workDir, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: workDir) }

        final class ThreadRecorder: @unchecked Sendable {
            private let lock = NSLock()
            private var samples: [(String, Bool)] = []
            func record(_ op: String, _ onMain: Bool) {
                lock.lock()
                samples.append((op, onMain))
                lock.unlock()
            }
            func snapshot() -> [(String, Bool)] {
                lock.lock()
                defer { lock.unlock() }
                return samples
            }
        }

        let recorder = ThreadRecorder()
        let docs = WatercolorDocuments(windowSlot: 33, defaults: defaults)
        docs.offMainIOObserverForTesting = { op, onMain in
            recorder.record(op, onMain)
        }
        let presenter = UIViewController()
        _ = presenter.view
        docs.presenter = presenter

        let paintingURL = workDir.appendingPathComponent("OffMain-Wash.svg", isDirectory: false)
        let initialBytes = Data("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"320\" height=\"240\"><rect width=\"320\" height=\"240\" fill=\"#245c8a\"/></svg>".utf8)
        try initialBytes.write(to: paintingURL, options: .atomic)

        var intakeId: Int?
        var events: [String] = []
        docs.sendIntakeControl = { msg in
            if msg["type"] as? String == "begin" { intakeId = msg["id"] as? Int }
        }
        docs.sendIntakeChunkFrame = { [weak docs] id, gen, seq, _ in
            docs?.handleIntakeChunkAck(requestId: String(id), generation: gen, ok: true, sequence: seq)
        }
        docs.sendHostEvent = { name, _ in
            events.append(name)
        }
        docs.markPageReady()
        docs.markIntakeReady()

        docs.enqueueExternalURL(paintingURL)
        await docs.waitForPendingWorkForTesting()
        let openedId = try XCTUnwrap(intakeId)
        XCTAssertEqual(docs.acceptOpened(["intakeId": openedId])["bound"] as? Bool, true)

        let externallyEdited = Data("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"320\" height=\"240\"><circle r=\"90\"/></svg>".utf8)
        try externallyEdited.write(to: paintingURL, options: .atomic)
        docs.notifyForegroundCheck()
        await docs.waitForPendingWorkForTesting()
        XCTAssertTrue(events.contains("file.check"))

        let exportDigest = WatercolorDocuments.sha256Hex(externallyEdited)
        let begin = try docs.beginTransfer([
            "purpose": "saveAs",
            "requestId": "req-offmain-picker",
            "name": "OffMain-Saved.svg",
            "mime": "image/svg+xml",
            "documentAuthority": "",
            "documentGeneration": 1,
            "documentRevision": 2,
            "payloadLength": externallyEdited.count,
            "payloadDigest": exportDigest,
        ])
        let gen = try XCTUnwrap(begin["generation"] as? String)
        _ = try docs.appendTransferChunk(requestId: "req-offmain-picker", generation: gen, sequence: 0, bytes: externallyEdited)
        _ = try docs.finishTransfer(["requestId": "req-offmain-picker"])
        let stagedFile = try XCTUnwrap(docs.pendingPickerStagedFileURLForTesting)
        let destURL = workDir.appendingPathComponent("OffMain-Saved.svg", isDirectory: false)
        try fm.copyItem(at: stagedFile, to: destURL)
        let picker = UIDocumentPickerViewController(forExporting: [stagedFile], asCopy: false)
        docs.documentPicker(picker, didPickDocumentsAt: [destURL])
        await docs.waitForPendingWorkForTesting()
        XCTAssertEqual(docs.boundDocument?.name, "OffMain-Saved.svg")

        let recorded = recorder.snapshot()
        XCTAssertTrue(recorded.contains(where: { $0.0 == "prepareIntake" && $0.1 == false }))
        XCTAssertTrue(recorded.contains(where: { $0.0 == "checkExternalChange" && $0.1 == false }))
        XCTAssertTrue(recorded.contains(where: { $0.0 == "verifyPickerExport" && $0.1 == false }))
        XCTAssertFalse(recorded.contains(where: { $0.1 == true }), "All document coordination/hashing must run off MainActor")
    }

    func testStreamedIntakeReadsFromStagedSnapshotWithoutFullDataRetentionAndCleansUpOnFinishOrCancel() async throws {
        let suiteName = "app.watercolor.streamedintake.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let fm = FileManager.default
        let workDir = fm.temporaryDirectory
            .appendingPathComponent("watercolor-streamed-\(UUID().uuidString)", isDirectory: true)
        try fm.createDirectory(at: workDir, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: workDir) }

        var oraBytes = Data([0x50, 0x4B, 0x03, 0x04])
        oraBytes.append(Data("mimetypeimage/openraster".utf8))
        let pattern = Data((0..<(420 * 1024)).map { UInt8(($0 * 31 + 17) & 0xFF) })
        oraBytes.append(pattern)
        let oraURL = workDir.appendingPathComponent("Layered-Study.ora", isDirectory: false)
        try oraBytes.write(to: oraURL, options: .atomic)

        let docs = WatercolorDocuments(windowSlot: 34, defaults: defaults)
        var pendingAcks: [(Int, String, Int)] = []
        var receivedBytes = Data()
        var chunkSizes: [Int] = []
        var ended = false

        docs.sendIntakeControl = { msg in
            if msg["type"] as? String == "end" { ended = true }
        }
        docs.sendIntakeChunkFrame = { id, gen, seq, slice in
            chunkSizes.append(slice.count)
            receivedBytes.append(slice)
            pendingAcks.append((id, gen, seq))
        }
        docs.markPageReady()
        docs.markIntakeReady()

        docs.enqueueExternalURL(oraURL)
        await docs.waitForPendingWorkForTesting()

        let stagingDir1 = try XCTUnwrap(docs.activeIntakeStagingDirectoryForTesting)
        XCTAssertTrue(fm.fileExists(atPath: stagingDir1.path))
        XCTAssertTrue(LiveStagingRegistry.shared.isProtected(stagingDir1))
        XCTAssertEqual(docs.activeIntakeTotalBytesForTesting, oraBytes.count)
        XCTAssertEqual(chunkSizes, [WatercolorDocuments.chunkBytes])

        try Data("overwritten-while-streaming".utf8).write(to: oraURL, options: .atomic)

        while !pendingAcks.isEmpty {
            let nextAck = pendingAcks.removeFirst()
            docs.handleIntakeChunkAck(
                requestId: String(nextAck.0),
                generation: nextAck.1,
                ok: true,
                sequence: nextAck.2
            )
        }

        XCTAssertTrue(ended)
        XCTAssertEqual(chunkSizes.count, 4)
        XCTAssertTrue(chunkSizes.allSatisfy { $0 <= WatercolorDocuments.chunkBytes })
        XCTAssertEqual(receivedBytes, oraBytes)
        XCTAssertNil(docs.activeIntakeStagingDirectoryForTesting)
        XCTAssertFalse(fm.fileExists(atPath: stagingDir1.path), "Finished intake staging directory must be removed")
        XCTAssertFalse(LiveStagingRegistry.shared.isProtected(stagingDir1))

        try oraBytes.write(to: oraURL, options: .atomic)
        pendingAcks.removeAll()
        docs.enqueueExternalURL(oraURL)
        await docs.waitForPendingWorkForTesting()
        let stagingDir2 = try XCTUnwrap(docs.activeIntakeStagingDirectoryForTesting)
        XCTAssertTrue(fm.fileExists(atPath: stagingDir2.path))
        docs.cancelActiveIntake()
        XCTAssertNil(docs.activeIntakeStagingDirectoryForTesting)
        XCTAssertFalse(fm.fileExists(atPath: stagingDir2.path), "Canceled intake staging directory must be removed")
        XCTAssertFalse(LiveStagingRegistry.shared.isProtected(stagingDir2))
    }

    func testPickerSaveAsWaitsForDelayedFileProviderRepairsPlaceholderAndRetainsStagingWhenUnverified() async throws {
        let suiteName = "app.watercolor.pickersaveverify.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let fm = FileManager.default
        let workDir = fm.temporaryDirectory
            .appendingPathComponent("watercolor-pickersave-\(UUID().uuidString)", isDirectory: true)
        try fm.createDirectory(at: workDir, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: workDir) }

        let presenter = UIViewController()
        _ = presenter.view
        let docs = WatercolorDocuments(windowSlot: 35, defaults: defaults)
        docs.presenter = presenter
        docs.pickerVerificationRetryDelaysForTesting = [30_000_000, 60_000_000, 120_000_000, 200_000_000]
        docs.markPageReady()

        var receipts: [[String: Any]] = []
        docs.sendHostEvent = { name, detail in
            if name == "document.saveResult" { receipts.append(detail) }
        }

        let svgBytes = Data("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"400\" height=\"300\"><path d=\"M12 18L380 270\"/></svg>".utf8)
        let digest = WatercolorDocuments.sha256Hex(svgBytes)

        let begin1 = try docs.beginTransfer([
            "purpose": "saveAs",
            "requestId": "req-delayed-provider",
            "name": "Delayed-Cloud.svg",
            "mime": "image/svg+xml",
            "documentAuthority": "",
            "documentGeneration": 1,
            "documentRevision": 1,
            "payloadLength": svgBytes.count,
            "payloadDigest": digest,
        ])
        let gen1 = try XCTUnwrap(begin1["generation"] as? String)
        _ = try docs.appendTransferChunk(requestId: "req-delayed-provider", generation: gen1, sequence: 0, bytes: svgBytes)
        _ = try docs.finishTransfer(["requestId": "req-delayed-provider"])
        let stagedDir1 = try XCTUnwrap(docs.pendingPickerStagingDirectoryForTesting)
        let stagedFile1 = try XCTUnwrap(docs.pendingPickerStagedFileURLForTesting)

        let inFlightURL = workDir.appendingPathComponent("in-flight-provider.tmp", isDirectory: false)
        let delayedDest = workDir.appendingPathComponent("Delayed-Cloud.svg", isDirectory: false)
        try fm.moveItem(at: stagedFile1, to: inFlightURL)

        let picker1 = UIDocumentPickerViewController(forExporting: [inFlightURL], asCopy: false)
        docs.documentPicker(picker1, didPickDocumentsAt: [delayedDest])
        Task.detached {
            try? await Task.sleep(for: .milliseconds(50))
            try? FileManager.default.moveItem(at: inFlightURL, to: delayedDest)
        }
        await docs.waitForPendingWorkForTesting()

        let receipt1 = try XCTUnwrap(receipts.last)
        XCTAssertEqual(receipt1["requestId"] as? String, "req-delayed-provider")
        XCTAssertEqual(receipt1["status"] as? String, "confirmed")
        XCTAssertEqual(receipt1["verified"] as? Bool, true)
        XCTAssertEqual(docs.boundDocument?.name, "Delayed-Cloud.svg")
        XCTAssertFalse(fm.fileExists(atPath: stagedDir1.path), "Confirmed picker staging directory must be cleaned up")

        docs.pickerVerificationRetryDelaysForTesting = [10_000_000, 10_000_000]
        let begin2 = try docs.beginTransfer([
            "purpose": "saveAs",
            "requestId": "req-placeholder-provider",
            "name": "Placeholder-Cloud.svg",
            "mime": "image/svg+xml",
            "documentAuthority": "",
            "documentGeneration": 2,
            "documentRevision": 2,
            "payloadLength": svgBytes.count,
            "payloadDigest": digest,
        ])
        let gen2 = try XCTUnwrap(begin2["generation"] as? String)
        _ = try docs.appendTransferChunk(requestId: "req-placeholder-provider", generation: gen2, sequence: 0, bytes: svgBytes)
        _ = try docs.finishTransfer(["requestId": "req-placeholder-provider"])
        let stagedDir2 = try XCTUnwrap(docs.pendingPickerStagingDirectoryForTesting)
        let stagedFile2 = try XCTUnwrap(docs.pendingPickerStagedFileURLForTesting)
        let placeholderDest = workDir.appendingPathComponent("Placeholder-Cloud.svg", isDirectory: false)
        try Data().write(to: placeholderDest, options: .atomic)

        let picker2 = UIDocumentPickerViewController(forExporting: [stagedFile2], asCopy: true)
        docs.documentPicker(picker2, didPickDocumentsAt: [placeholderDest])
        await docs.waitForPendingWorkForTesting()

        let receipt2 = try XCTUnwrap(receipts.last)
        XCTAssertEqual(receipt2["requestId"] as? String, "req-placeholder-provider")
        XCTAssertEqual(receipt2["status"] as? String, "confirmed")
        XCTAssertEqual(receipt2["verified"] as? Bool, true)
        XCTAssertEqual(try Data(contentsOf: placeholderDest), svgBytes)
        XCTAssertFalse(fm.fileExists(atPath: stagedDir2.path))

        let begin3 = try docs.beginTransfer([
            "purpose": "export",
            "requestId": "req-unverified-provider",
            "name": "Opaque-Provider.svg",
            "mime": "image/svg+xml",
            "documentAuthority": "",
            "documentGeneration": 3,
            "documentRevision": 3,
            "payloadLength": svgBytes.count,
            "payloadDigest": digest,
        ])
        let gen3 = try XCTUnwrap(begin3["generation"] as? String)
        _ = try docs.appendTransferChunk(requestId: "req-unverified-provider", generation: gen3, sequence: 0, bytes: svgBytes)
        _ = try docs.finishTransfer(["requestId": "req-unverified-provider"])
        let stagedDir3 = try XCTUnwrap(docs.pendingPickerStagingDirectoryForTesting)
        let stagedFile3 = try XCTUnwrap(docs.pendingPickerStagedFileURLForTesting)
        defer { try? fm.removeItem(at: stagedDir3) }

        let opaqueUnreachableDest = workDir
            .appendingPathComponent("unmounted-provider-container", isDirectory: true)
            .appendingPathComponent("Opaque-Provider.svg", isDirectory: false)
        let picker3 = UIDocumentPickerViewController(forExporting: [stagedFile3], asCopy: true)
        docs.documentPicker(picker3, didPickDocumentsAt: [opaqueUnreachableDest])
        await docs.waitForPendingWorkForTesting()

        let receipt3 = try XCTUnwrap(receipts.last)
        XCTAssertEqual(receipt3["requestId"] as? String, "req-unverified-provider")
        XCTAssertEqual(receipt3["status"] as? String, "written-unverified")
        XCTAssertEqual(receipt3["verified"] as? Bool, false)
        XCTAssertTrue(fm.fileExists(atPath: stagedFile3.path), "Staged file must survive written-unverified for async providers")
        XCTAssertFalse(LiveStagingRegistry.shared.isProtected(stagedDir3))
    }

    func testSanitizeFilenameAndPaintingDisplayTitleReplaceUntitledPlaceholder() {
        XCTAssertEqual(WatercolorDocuments.sanitizeFilename(""), "Painting.ora")
        XCTAssertEqual(WatercolorDocuments.sanitizeFilename("untitled.md"), "Painting.ora")
        XCTAssertEqual(WatercolorDocuments.sanitizeFilename("UNTITLED.MD"), "Painting.ora")
        XCTAssertEqual(WatercolorDocuments.sanitizeFilename("untitled.md.png"), "Painting.png")
        XCTAssertEqual(WatercolorDocuments.sanitizeFilename("untitled.md.jxl"), "Painting.jxl")
        XCTAssertEqual(WatercolorDocuments.sanitizeFilename("untitled.md.ora"), "Painting.ora")
        XCTAssertEqual(WatercolorDocuments.sanitizeFilename("untitled.md.svg"), "Painting.svg")
        XCTAssertEqual(WatercolorDocuments.sanitizeFilename("Coastal/Wash:1.svg"), "Coastal-Wash-1.svg")

        XCTAssertEqual(WatercolorDocuments.paintingDisplayTitle(""), "Painting")
        XCTAssertEqual(WatercolorDocuments.paintingDisplayTitle("untitled.md"), "Painting")
        XCTAssertEqual(WatercolorDocuments.paintingDisplayTitle("untitled.md.png"), "Painting")
        XCTAssertEqual(WatercolorDocuments.paintingDisplayTitle("Estuary.svg"), "Estuary")
        XCTAssertEqual(WatercolorDocuments.paintingDisplayTitle("Harbor Study.jxl"), "Harbor Study")
    }

    func testStartupFailureCoverExposesAccessibleTryAgainButtonAndRecoversOnTap() async throws {
        let suiteName = "app.watercolor.startretry.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let probe = try LocalAssetServer(port: 0)
        let port = probe.port
        probe.stop()

        let blocker = try XCTUnwrap(Self.holdLoopbackPort(port), "could not hold loopback port for startup retry test")
        var blockerOpen = true
        defer { if blockerOpen { Darwin.close(blocker) } }

        let server = try LocalAssetServer(port: port, startImmediately: false)
        defer { server.stop() }
        let controller = try WatercolorViewController(
            windowSlot: 31,
            defaults: defaults,
            assetServer: server,
            loadInitialPage: true
        )
        defer { controller.prepareForTermination() }
        controller.loadViewIfNeeded()
        controller.view.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        controller.view.layoutIfNeeded()
        XCTAssertTrue(controller.isShowingStartFailure)

        func findControl(identifier: String, in root: UIView) -> UIView? {
            if root.accessibilityIdentifier == identifier { return root }
            for child in root.subviews {
                if let match = findControl(identifier: identifier, in: child) { return match }
            }
            return nil
        }

        let errorLabel = try XCTUnwrap(findControl(identifier: "watercolor-startup-error", in: controller.view) as? UILabel)
        XCTAssertEqual(errorLabel.text, "Watercolor could not start. Close it and open it again.")
        let retryButton = try XCTUnwrap(findControl(identifier: "watercolor-startup-retry", in: controller.view) as? UIButton)
        XCTAssertEqual(retryButton.configuration?.title, "Try Again")
        XCTAssertGreaterThanOrEqual(retryButton.bounds.height, 44)
        XCTAssertGreaterThanOrEqual(retryButton.bounds.width, 44)

        Darwin.close(blocker)
        blockerOpen = false
        retryButton.sendActions(for: .primaryActionTriggered)

        let deadline = Date().addingTimeInterval(5)
        while Date() < deadline && controller.isShowingStartFailure {
            try await Task.sleep(for: .milliseconds(40))
        }
        XCTAssertFalse(controller.isShowingStartFailure)
        XCTAssertTrue(server.isReady)
    }

    func testDocumentPickerDismissalAndLostPresentationRecoveryCloudMaterializationAndSaveProtection() throws {
        let suiteName = "app.watercolor.item5.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let docs = WatercolorDocuments(windowSlot: 31, defaults: defaults)
        let hostVC = UIViewController()
        docs.presenter = hostVC

        var firstOutcome: [String: Any]?
        docs.presentOpenPicker(purpose: "open") { reply in
            firstOutcome = reply
        }
        let future = ProcessInfo.processInfo.systemUptime + WatercolorDocuments.documentPickerPresentationDelayLimit + 0.5
        XCTAssertTrue(docs.reconcileLostDocumentPickerPresentationIfNeeded(nowUptime: future))
        XCTAssertEqual(firstOutcome?["cancelled"] as? Bool, true)

        let placeholder = FileManager.default.temporaryDirectory.appendingPathComponent(".Sketch.svg.icloud")
        XCTAssertTrue(WatercolorDocuments.requiresCloudDownload(for: placeholder))
        XCTAssertEqual(WatercolorDocuments.resolvedUbiquitousURL(for: placeholder).lastPathComponent, "Sketch.svg")

        let localSVG = FileManager.default.temporaryDirectory.appendingPathComponent("local-\(UUID().uuidString).svg")
        try Data("<svg xmlns='http://www.w3.org/2000/svg'></svg>".utf8).write(to: localSVG)
        defer { try? FileManager.default.removeItem(at: localSVG) }
        XCTAssertFalse(WatercolorDocuments.requiresCloudDownload(for: localSVG))
    }

    func testTouchHoldingRecognizerReleaseAndNonBackgroundResignCheckpointRecovery() throws {
        let suiteName = "app.watercolor.item6.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let server = try LocalAssetServer(port: 0)
        defer { server.stop() }
        let controller = try WatercolorViewController(
            windowSlot: 32,
            defaults: defaults,
            assetServer: server,
            loadInitialPage: false
        )
        controller.loadViewIfNeeded()
        controller.webView?.navigationDelegate = nil

        let container = UIView(frame: CGRect(x: 0, y: 0, width: 120, height: 120))
        let pinch = UIPinchGestureRecognizer()
        container.addGestureRecognizer(pinch)
        WatercolorViewController.releaseHeldTouchRecognizers(in: container)
        XCTAssertTrue(pinch.isEnabled)

        let sceneDelegate = SceneDelegate()
        sceneDelegate.attachRootControllerForTesting(controller)
        controller.bridge.admitForTesting(true)
        sceneDelegate.requestBackgroundCheckpoint()
        XCTAssertTrue(sceneDelegate.checkpointInFlight)
        sceneDelegate.handleSceneDidBecomeActive()
        XCTAssertFalse(sceneDelegate.checkpointInFlight)
    }

    func testUntrustedImageDecompressionBombGuardsAndCachedLoopbackServerProof() throws {
        XCTAssertTrue(WatercolorImageAdmission.isWithinDecodeBudget(pixelWidth: 8064, pixelHeight: 6048, canStreamDownsample: true))
        XCTAssertFalse(WatercolorImageAdmission.isWithinDecodeBudget(pixelWidth: 8064, pixelHeight: 6048, canStreamDownsample: false))
        XCTAssertFalse(WatercolorImageAdmission.isWithinDecodeBudget(pixelWidth: 20_000, pixelHeight: 20_000, canStreamDownsample: true))
        XCTAssertFalse(
            WatercolorImageAdmission.canDownsampleWhileDecoding(
                sourceType: "public.png",
                imageCount: 1,
                properties: [:],
                pngInterlacedHeader: true
            )
        )

        let bombURL = FileManager.default.temporaryDirectory.appendingPathComponent("wc-bomb-\(UUID().uuidString).png")
        defer { try? FileManager.default.removeItem(at: bombURL) }
        let bombBytes: [UInt8] = [
            0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
            0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
            0x00, 0x00, 0x27, 0x10, 0x00, 0x00, 0x27, 0x10,
            0x08, 0x06, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00,
        ]
        try Data(bombBytes).write(to: bombURL)
        XCTAssertThrowsError(try WatercolorImageAdmission.validatePNGHeaderBudgetIfPresent(at: bombURL))
        XCTAssertNil(WatercolorDocuments.makeSharePreviewThumbnail(at: bombURL))

        let server = try LocalAssetServer(port: 0)
        defer { server.stop() }
        let gen1 = try server.ensureReady()
        let gen2 = try server.ensureReady()
        XCTAssertEqual(gen1, gen2)
        server.invalidateCachedProbe()
        let gen3 = try server.ensureReady()
        XCTAssertEqual(gen1, gen3)
    }

    func testMinimumOSVersionTargetsIOS26WhereNativeStudioShips() throws {
        let minOS = try XCTUnwrap(Bundle.main.object(forInfoDictionaryKey: "MinimumOSVersion") as? String)
        let major = Int(minOS.split(separator: ".").first ?? "0") ?? 0
        XCTAssertGreaterThanOrEqual(major, 26, "MinimumOSVersion must be iOS 26.0+ so WatercolorStudio never falls back to stripped STRICT_MARKUP HTML")
    }

    func testTypedErrorsPreserveDomainsCodesAndDescriptions() {
        let missing = LocalAssetServerError.missingBundleDirectory
        let missingNS = missing as NSError
        XCTAssertEqual(missingNS.domain, "LocalAssetServer")
        XCTAssertEqual(missingNS.code, 1)
        XCTAssertEqual(missing.localizedDescription, "Missing bundled WebBundle directory")

        let bindNS = LocalAssetServerError.bindFailed as NSError
        XCTAssertEqual(bindNS.domain, "LocalAssetServer")
        XCTAssertEqual(bindNS.code, 2)

        let sizeNS = LocalAssetServerError.assetSizeMismatch(file: "rapier.html") as NSError
        XCTAssertEqual(sizeNS.domain, "LocalAssetServer")
        XCTAssertEqual(sizeNS.code, 3)
        XCTAssertEqual(sizeNS.localizedDescription, "Bundled asset size mismatch for rapier.html")

        let hashNS = LocalAssetServerError.assetHashMismatch(file: "part.js") as NSError
        XCTAssertEqual(hashNS.domain, "LocalAssetServer")
        XCTAssertEqual(hashNS.code, 4)

        let probeNS = LocalAssetServerError.probeFailed as NSError
        XCTAssertEqual(probeNS.domain, "LocalAssetServer")
        XCTAssertEqual(probeNS.code, 5)

        let docError = WatercolorDocumentError.message(WatercolorDocuments.emptyFileMessage)
        let docNS = docError as NSError
        XCTAssertEqual(docNS.domain, "WatercolorDocuments")
        XCTAssertEqual(docNS.code, 1)
        XCTAssertEqual(docError.localizedDescription, WatercolorDocuments.emptyFileMessage)
        XCTAssertEqual(WatercolorDocuments.plainOpenErrorMessage(for: docError), WatercolorDocuments.emptyFileMessage)
    }

    func testBackgroundTaskGuardEndsIdempotently() {
        let guardTask = BackgroundTaskGuard(name: "app.watercolor.test-guard")
        XCTAssertFalse(guardTask.isActive)
        XCTAssertFalse(guardTask.didExpire)
        guardTask.beginIfNeeded()
        guardTask.endIfNeeded()
        XCTAssertFalse(guardTask.isActive)
        guardTask.endIfNeeded()
        XCTAssertFalse(guardTask.isActive)
    }

    func testClassifyIntakeTypeSniffsExtensionlessBinaryHeaders() {
        let probeURL = URL(fileURLWithPath: "/tmp/extensionless-intake")
        let cases: [(Data, String)] = [
            (Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), "image/png"),
            (Data([0xFF, 0xD8, 0xFF, 0xE0]), "image/jpeg"),
            (Data([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]), "image/gif"),
            (Data([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]), "image/webp"),
            (Data([0xFF, 0x0A, 0x00, 0x00]), "image/jxl"),
            (Data([0x00, 0x00, 0x00, 0x0C, 0x4A, 0x58, 0x4C, 0x20, 0x0D, 0x0A, 0x87, 0x0A]), "image/jxl"),
            (Data([0x25, 0x50, 0x44, 0x46, 0x2D, 0x31, 0x2E, 0x37]), "application/pdf"),
            (Data([0x50, 0x4B, 0x03, 0x04]) + Data("mimetypeimage/openraster".utf8), "image/openraster"),
        ]
        for (bytes, expectedMime) in cases {
            let classified = WatercolorDocuments.classifyIntakeType(for: probeURL, data: bytes)
            XCTAssertTrue(classified.binary)
            XCTAssertTrue(classified.supported)
            XCTAssertEqual(classified.mime, expectedMime)
        }
        let nonOraZip = WatercolorDocuments.classifyIntakeType(for: probeURL, data: Data([0x50, 0x4B, 0x03, 0x04, 0x00, 0x00]))
        XCTAssertFalse(nonOraZip.supported)
    }
}
