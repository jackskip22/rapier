// SPDX-License-Identifier: MIT
@preconcurrency import AVFoundation
import CoreMotion
import Observation
import SwiftUI
import UIKit

enum JXLPanoramaCameraAvailability {
    static var hasBackCamera: Bool {
        AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back) != nil
    }

    static func canTriggerPhotoCapture(isSessionRunning: Bool, hasActiveEnabledVideoConnection: Bool) -> Bool {
        isSessionRunning && hasActiveEnabledVideoConnection
    }

    static func clampedRotationAngle(_ requested: CGFloat, supportedBy connection: AVCaptureConnection?) -> CGFloat {
        let normalized = ((requested.truncatingRemainder(dividingBy: 360)) + 360).truncatingRemainder(dividingBy: 360)
        let snapped = (normalized / 90.0).rounded() * 90.0
        let candidate = snapped >= 360.0 ? 0.0 : snapped
        if let connection, !connection.isVideoRotationAngleSupported(candidate) {
            for fallback: CGFloat in [90, 0, 180, 270] where connection.isVideoRotationAngleSupported(fallback) {
                return fallback
            }
            return connection.videoRotationAngle
        }
        return candidate
    }
}

private final class JXLPanoramaPhotoCaptureDelegate: NSObject, AVCapturePhotoCaptureDelegate, Sendable {
    let onData: @Sendable (Data?) -> Void

    init(onData: @escaping @Sendable (Data?) -> Void) {
        self.onData = onData
    }

    func photoOutput(_ output: AVCapturePhotoOutput, didFinishProcessingPhoto photo: AVCapturePhoto, error: Error?) {
        if error != nil {
            onData(nil)
        } else {
            onData(photo.fileDataRepresentation())
        }
    }

    func photoOutput(_ output: AVCapturePhotoOutput, didFinishCaptureFor resolvedSettings: AVCaptureResolvedPhotoSettings, error: Error?) {
        if error != nil { onData(nil) }
    }
}

@MainActor
@Observable
final class JXLPanoramaCameraController: NSObject {
    var capturedURLs: [URL] = []
    var latestThumb: UIImage?
    var statusText: String = String(localized: "Tap shutter for your first shot")
    var relativeYawDegrees: Double = 0
    var isAlignedForNextShot: Bool = false
    var authorizationDenied: Bool = false
    var isCapturing: Bool = false

    let session = AVCaptureSession()
    private let photoOutput = AVCapturePhotoOutput()
    private let sessionQueue = DispatchQueue(label: "app.jpegxl.pano.camera")
    private let motionManager = CMMotionManager()
    @ObservationIgnored private var configured = false
    @ObservationIgnored private(set) var lastShotYawRadians: Double?
    @ObservationIgnored private(set) var capturedShotYaws: [Double?] = []
    @ObservationIgnored private var shotSequenceNumber = 0
    @ObservationIgnored private var activePhotoDelegate: JXLPanoramaPhotoCaptureDelegate?
    private let undoThumbTaskSlot = JXLTaskSlot()
    @ObservationIgnored private var videoDevice: AVCaptureDevice?
    @ObservationIgnored private weak var previewLayer: AVCaptureVideoPreviewLayer?
    @ObservationIgnored private var rotationCoordinator: AVCaptureDevice.RotationCoordinator?
    @ObservationIgnored private var previewRotationObservation: NSKeyValueObservation?
    @ObservationIgnored private var captureRotationObservation: NSKeyValueObservation?
    @ObservationIgnored private var handedOffCaptures = false
    private let sessionProtectionID = UUID()
    let captureDir: URL

    static let targetStepDegrees: Double = 34.0

    override init() {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("app.jpegxl.pano-capture-\(UUID().uuidString.lowercased())", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        self.captureDir = dir
        super.init()
        JXLActiveSessionProtector.setProtectedPaths([dir.path], forOwner: sessionProtectionID)
    }

    deinit {
        JXLActiveSessionProtector.clearOwner(sessionProtectionID)
    }

    func attachPreviewLayer(_ previewLayer: AVCaptureVideoPreviewLayer) {
        guard let device = videoDevice ?? AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back) else {
            return
        }
        videoDevice = device
        self.previewLayer = previewLayer
        let coordinator = AVCaptureDevice.RotationCoordinator(device: device, previewLayer: previewLayer)
        rotationCoordinator = coordinator
        applyPreviewRotation(coordinator.videoRotationAngleForHorizonLevelPreview, to: previewLayer)
        applyCaptureRotation(coordinator.videoRotationAngleForHorizonLevelCapture)

        previewRotationObservation = coordinator.observe(\.videoRotationAngleForHorizonLevelPreview, options: [.new]) { [weak self] coord, _ in
            let angle = coord.videoRotationAngleForHorizonLevelPreview
            Task { @MainActor [weak self] in
                guard let self, let previewLayer = self.previewLayer else { return }
                self.applyPreviewRotation(angle, to: previewLayer)
            }
        }
        captureRotationObservation = coordinator.observe(\.videoRotationAngleForHorizonLevelCapture, options: [.new]) { [weak self] coord, _ in
            let angle = coord.videoRotationAngleForHorizonLevelCapture
            Task { @MainActor [weak self] in
                self?.applyCaptureRotation(angle)
            }
        }
    }

    private func applyPreviewRotation(_ angle: CGFloat, to previewLayer: AVCaptureVideoPreviewLayer) {
        guard let conn = previewLayer.connection else { return }
        let valid = JXLPanoramaCameraAvailability.clampedRotationAngle(angle, supportedBy: conn)
        if conn.isVideoRotationAngleSupported(valid) {
            conn.videoRotationAngle = valid
        }
    }

    private func applyCaptureRotation(_ angle: CGFloat) {
        let output = self.photoOutput
        sessionQueue.async {
            guard let conn = output.connection(with: .video) else { return }
            let valid = JXLPanoramaCameraAvailability.clampedRotationAngle(angle, supportedBy: conn)
            if conn.isVideoRotationAngleSupported(valid) {
                conn.videoRotationAngle = valid
            }
        }
    }

    func start() {
        let status = AVCaptureDevice.authorizationStatus(for: .video)
        switch status {
        case .authorized:
            startSessionAndMotion()
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    if granted {
                        self.startSessionAndMotion()
                    } else {
                        self.authorizationDenied = true
                    }
                }
            }
        default:
            authorizationDenied = true
        }
    }

    func stop(discardCaptures: Bool = false) {
        undoThumbTaskSlot.cancel()
        motionManager.stopDeviceMotionUpdates()
        previewRotationObservation = nil
        captureRotationObservation = nil
        rotationCoordinator = nil
        let captureSession = self.session
        sessionQueue.async {
            if captureSession.isRunning {
                captureSession.stopRunning()
            }
        }
        if discardCaptures && !handedOffCaptures {
            capturedURLs.removeAll()
            capturedShotYaws.removeAll()
            lastShotYawRadians = nil
            JXLActiveSessionProtector.clearOwner(sessionProtectionID)
            try? FileManager.default.removeItem(at: captureDir)
        }
    }

    func handOffCapturedURLs() -> [URL] {
        handedOffCaptures = true
        let urls = capturedURLs
        stop(discardCaptures: false)
        return urls
    }

    private func startSessionAndMotion() {
        let captureSession = self.session
        let output = self.photoOutput
        let alreadyConfigured = self.configured
        self.configured = true
        let initialCaptureAngle = rotationCoordinator?.videoRotationAngleForHorizonLevelCapture

        sessionQueue.async {
            if !alreadyConfigured {
                captureSession.beginConfiguration()
                captureSession.sessionPreset = .photo
                if let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back),
                   let input = Log.engine.catching("create panorama camera input", { try AVCaptureDeviceInput(device: device) }),
                   captureSession.canAddInput(input) {
                    captureSession.addInput(input)
                }
                if captureSession.canAddOutput(output) {
                    captureSession.addOutput(output)
                }
                captureSession.commitConfiguration()
            }
            if let initialCaptureAngle, let conn = output.connection(with: .video) {
                let valid = JXLPanoramaCameraAvailability.clampedRotationAngle(initialCaptureAngle, supportedBy: conn)
                if conn.isVideoRotationAngleSupported(valid) {
                    conn.videoRotationAngle = valid
                }
            }
            if !captureSession.isRunning {
                captureSession.startRunning()
            }
        }

        guard motionManager.isDeviceMotionAvailable else { return }
        motionManager.deviceMotionUpdateInterval = 1.0 / 30.0
        motionManager.startDeviceMotionUpdates(using: .xArbitraryZVertical, to: .main) { [weak self] motion, _ in
            guard let motion else { return }
            let yaw = JXLCameraBearing.of(motion.attitude.rotationMatrix).heading
            Task { @MainActor [weak self] in
                guard let self else { return }
                if let anchor = self.lastShotYawRadians {
                    self.relativeYawDegrees = -JXLCameraBearing.turn(from: anchor, to: yaw) * 180.0 / .pi
                    let dist = abs(abs(self.relativeYawDegrees) - Self.targetStepDegrees)
                    let wasAligned = self.isAlignedForNextShot
                    self.isAlignedForNextShot = dist <= 5.5
                    if self.isAlignedForNextShot {
                        self.statusText = String(localized: "Aligned \u{00B7} tap shutter")
                        if !wasAligned && UIAccessibility.isVoiceOverRunning {
                            UIAccessibility.post(notification: .announcement, argument: String(localized: "Aligned, double-tap Take shot"))
                        }
                    } else {
                        self.statusText = String(localized: "Turn slowly to align the ring")
                    }
                }
            }
        }
    }

    func recordCapturedShot(url: URL, thumb: UIImage?, yaw: Double?) {
        undoThumbTaskSlot.cancel()
        capturedURLs.append(url)
        capturedShotYaws.append(yaw)
        latestThumb = thumb
        if let yaw {
            lastShotYawRadians = yaw
            relativeYawDegrees = 0
            isAlignedForNextShot = false
        }
        statusText = capturedURLs.count == 1
            ? String(localized: "Turn slowly to align the next shot")
            : String(localized: "\(capturedURLs.count) shots ready \u{00B7} add more or tap Stitch")
    }

    func captureShot() {
        guard !isCapturing else { return }
        do {
            try JXLDiskSpace.ensureAvailable(requiredBytes: 16 * 1_048_576, at: captureDir)
        } catch {
            statusText = JXLDiskSpace.outOfSpaceMessage
            return
        }
        isCapturing = true
        shotSequenceNumber += 1
        let nextIndex = shotSequenceNumber
        let outURL = captureDir.appendingPathComponent(String(format: "shot-%02d.jpg", nextIndex))
        let currentYaw = (motionManager.deviceMotion?.attitude.rotationMatrix).map { JXLCameraBearing.of($0).heading }
        let captureAngle = rotationCoordinator?.videoRotationAngleForHorizonLevelCapture

        let captureDir = self.captureDir
        let proxy = JXLPanoramaPhotoCaptureDelegate { [weak self] data in
            Task { @MainActor [weak self] in
                guard let self, self.activePhotoDelegate != nil else { return }
                self.activePhotoDelegate = nil
                defer { self.isCapturing = false }
                guard let data else {
                    self.statusText = String(localized: "Could not save shot")
                    return
                }
                let writeOutcome = await Task.detached(priority: .userInitiated) { () -> Result<Void, Error> in
                    Result {
                        try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(data.count), at: captureDir)
                        try data.write(to: outURL, options: .atomic)
                        JXLScopedFileAccess.normalizeStagedFile(outURL)
                    }
                }.value
                switch writeOutcome {
                case .success:
                    let thumb = await JXLThumbnails.shared.load(path: outURL.path, maxPixel: 160)
                    self.recordCapturedShot(url: outURL, thumb: thumb, yaw: currentYaw)
                case .failure(let error) where JXLDiskSpace.isOutOfSpaceError(error):
                    self.statusText = JXLDiskSpace.outOfSpaceMessage
                case .failure:
                    self.statusText = String(localized: "Could not save shot")
                }
            }
        }
        self.activePhotoDelegate = proxy
        let captureSession = self.session
        let output = self.photoOutput
        sessionQueue.async { [weak self] in
            let conn = output.connection(with: .video)
            let ready = JXLPanoramaCameraAvailability.canTriggerPhotoCapture(
                isSessionRunning: captureSession.isRunning,
                hasActiveEnabledVideoConnection: (conn?.isEnabled == true && conn?.isActive == true)
            )
            guard ready, let activeConn = conn else {
                Task { @MainActor [weak self] in
                    self?.isCapturing = false
                    self?.activePhotoDelegate = nil
                }
                return
            }
            if let captureAngle {
                let valid = JXLPanoramaCameraAvailability.clampedRotationAngle(captureAngle, supportedBy: activeConn)
                if activeConn.isVideoRotationAngleSupported(valid) {
                    activeConn.videoRotationAngle = valid
                }
            }
            let settings = AVCapturePhotoSettings()
            output.capturePhoto(with: settings, delegate: proxy)
        }
    }

    func undoLastShot() {
        undoThumbTaskSlot.cancel()
        guard let last = capturedURLs.popLast() else { return }
        _ = capturedShotYaws.popLast()
        try? FileManager.default.removeItem(at: last)
        isAlignedForNextShot = false
        relativeYawDegrees = 0
        if let prev = capturedURLs.last {
            latestThumb = JXLThumbnails.shared.cachedImage(atPath: prev.path, maxPixel: 160)
            lastShotYawRadians = capturedShotYaws.last ?? nil
            statusText = capturedURLs.count == 1
                ? String(localized: "Turn slowly to align the next shot")
                : String(localized: "\(capturedURLs.count) shots ready \u{00B7} add more or tap Stitch")
            if latestThumb == nil {
                undoThumbTaskSlot.set(Task { @MainActor [weak self] in
                    let decoded = await JXLThumbnails.shared.load(path: prev.path, maxPixel: 160)
                    guard !Task.isCancelled, let self, self.capturedURLs.last == prev else { return }
                    self.latestThumb = decoded
                })
            }
        } else {
            latestThumb = nil
            lastShotYawRadians = nil
            statusText = String(localized: "Tap shutter for your first shot")
        }
    }
}

private struct JXLCameraPreviewLayerView: UIViewRepresentable {
    var controller: JXLPanoramaCameraController

    func makeUIView(context: Context) -> PreviewView {
        let view = PreviewView()
        if let previewLayer = view.previewLayer {
            previewLayer.session = controller.session
            previewLayer.videoGravity = .resizeAspectFill
            controller.attachPreviewLayer(previewLayer)
        }
        return view
    }

    func updateUIView(_ uiView: PreviewView, context: Context) {
        if let previewLayer = uiView.previewLayer, previewLayer.session !== controller.session {
            previewLayer.session = controller.session
            controller.attachPreviewLayer(previewLayer)
        }
    }

    final class PreviewView: UIView {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var previewLayer: AVCaptureVideoPreviewLayer? { layer as? AVCaptureVideoPreviewLayer }
    }
}

struct JXLPanoramaCameraSheet: View {
    let onFinish: ([URL]) -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var controller = JXLPanoramaCameraController()

    var body: some View {
        NavigationStack {
            ZStack {
                Color.black.ignoresSafeArea()

                if controller.authorizationDenied {
                    VStack(spacing: 14) {
                        Image(systemName: "camera.fill")
                            .font(.largeTitle)
                            .foregroundStyle(.secondary)
                            .accessibilityHidden(true)
                        Text("Camera access is off")
                            .font(.title3.weight(.semibold))
                            .foregroundStyle(.white)
                        Text("Allow camera access in Settings, or choose overlapping photos from your library.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: 300)
                        if let settingsURL = URL(string: UIApplication.openSettingsURLString) {
                            Button("Open Settings") {
                                openURL(settingsURL)
                            }
                            .buttonStyle(.glassProminent)
                            .padding(.top, 4)
                            .accessibilityIdentifier("jxl-pano-camera-open-settings")
                        }
                    }
                    .padding(24)
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("jxl-pano-camera-denied")
                } else {
                    JXLCameraPreviewLayerView(controller: controller)
                        .ignoresSafeArea()

                    alignmentReticle

                    VStack {
                        Text(controller.statusText)
                            .font(.subheadline.weight(.medium))
                            .dynamicTypeSize(...DynamicTypeSize.xxLarge)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 8)
                            .glassEffect(.regular, in: .capsule)
                            .padding(.top, 12)

                        Spacer()

                        GlassEffectContainer(spacing: 28) {
                            HStack(spacing: 28) {
                                if !controller.capturedURLs.isEmpty {
                                    Button {
                                        controller.undoLastShot()
                                    } label: {
                                        Image(systemName: "arrow.uturn.backward")
                                            .font(.title3.weight(.semibold))
                                            .frame(width: 48, height: 48)
                                    }
                                    .buttonStyle(.glass)
                                    .buttonBorderShape(.circle)
                                    .accessibilityLabel("Undo last shot")
                                    .accessibilityHint("Removes the most recently captured panorama frame.")
                                } else {
                                    Color.clear.frame(width: 48, height: 48)
                                        .accessibilityHidden(true)
                                }

                                Button {
                                    controller.captureShot()
                                } label: {
                                    ZStack {
                                        Circle()
                                            .strokeBorder(.white, lineWidth: 4)
                                            .frame(width: 72, height: 72)
                                        Circle()
                                            .fill(controller.isAlignedForNextShot ? Color.accentColor : Color.white)
                                            .frame(width: 58, height: 58)
                                    }
                                }
                                .disabled(controller.isCapturing)
                                .accessibilityLabel("Take shot")
                                .accessibilityValue(controller.isAlignedForNextShot ? "Aligned" : "")
                                .accessibilityHint("Captures an overlapping photo for your panorama.")

                                if controller.capturedURLs.count >= 2 {
                                    Button("Stitch") {
                                        let urls = controller.handOffCapturedURLs()
                                        dismiss()
                                        onFinish(urls)
                                    }
                                    .buttonStyle(.glassProminent)
                                    .controlSize(.regular)
                                    .disabled(controller.isCapturing)
                                    .accessibilityHint("Finishes camera capture and stitches the captured photos.")
                                } else {
                                    Text("\(controller.capturedURLs.count)")
                                        .font(.headline.monospacedDigit())
                                        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
                                        .frame(width: 48, height: 48)
                                        .glassEffect(.regular, in: .circle)
                                        .opacity(controller.capturedURLs.isEmpty ? 0 : 1)
                                        .accessibilityHidden(controller.capturedURLs.isEmpty)
                                        .accessibilityLabel("\(controller.capturedURLs.count) shots captured")
                                }
                            }
                        }
                        .padding(.bottom, 28)
                    }
                    .padding(.horizontal, 20)
                }
            }
            .background(JXLToolbarHitTargetEnforcer().allowsHitTesting(false).accessibilityHidden(true))
            .navigationTitle("Capture Panorama")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        controller.stop(discardCaptures: true)
                        dismiss()
                    }
                    .accessibilityHint("Discards captured shots and closes the camera.")
                    .accessibilityIdentifier("jxl-pano-camera-cancel")
                }
            }
        }
        .preferredColorScheme(.dark)
        .presentationDetents([.large])
        .presentationSizing(.page)
        .presentationBackground(Color.black)
        .onAppear {
            controller.start()
        }
        .onDisappear {
            controller.stop(discardCaptures: true)
        }
    }

    private var alignmentReticle: some View {
        let step = JXLPanoramaCameraController.targetStepDegrees
        let progress = max(-1.5, min(1.5, controller.relativeYawDegrees / step))
        let targetOffset = CGFloat(1.0 - abs(progress)) * 120.0 * (progress >= 0 ? 1.0 : -1.0)
        return ZStack {
            Rectangle()
                .fill(.white.opacity(0.45))
                .frame(width: 180, height: 1)

            Circle()
                .strokeBorder(controller.isAlignedForNextShot ? Color.accentColor : Color.white.opacity(0.85), lineWidth: 2.5)
                .frame(width: 34, height: 34)

            if !controller.capturedURLs.isEmpty {
                Circle()
                    .fill(controller.isAlignedForNextShot ? Color.accentColor : Color.white)
                    .frame(width: 14, height: 14)
                    .offset(x: targetOffset)
                    .animation(reduceMotion ? nil : .easeOut(duration: 0.08), value: targetOffset)
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}
