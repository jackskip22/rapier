// SPDX-License-Identifier: MIT
// Guided overlapping panorama capture using AVFoundation (`AVCaptureSession` + `AVCapturePhotoOutput`)
// and Core Motion (`CMMotionManager`) attitude guidance for iPhone and iPad cameras across all orientations.
@preconcurrency import AVFoundation
import CoreMotion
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

@MainActor
final class JXLPanoramaCameraController: NSObject, ObservableObject {
    @Published var capturedURLs: [URL] = []
    @Published var latestThumb: UIImage?
    @Published var statusText: String = "Tap shutter for your first shot"
    @Published var relativeYawDegrees: Double = 0
    @Published var rollDegrees: Double = 0
    @Published var isAlignedForNextShot: Bool = false
    @Published var authorizationDenied: Bool = false
    @Published var isCapturing: Bool = false

    let session = AVCaptureSession()
    private let photoOutput = AVCapturePhotoOutput()
    private let sessionQueue = DispatchQueue(label: "app.jpegxl.pano.camera")
    private let motionManager = CMMotionManager()
    private var configured = false
    private var lastShotYawRadians: Double?
    private var activePhotoDelegate: PhotoCaptureDelegateProxy?
    private var videoDevice: AVCaptureDevice?
    private var rotationCoordinator: AVCaptureDevice.RotationCoordinator?
    private var previewRotationObservation: NSKeyValueObservation?
    private var captureRotationObservation: NSKeyValueObservation?
    private var handedOffCaptures = false
    private let sessionProtectionID = UUID()
    let captureDir: URL

    /// Target angular step (~34° gives ~48% overlap on an iPhone main camera).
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
        let coordinator = AVCaptureDevice.RotationCoordinator(device: device, previewLayer: previewLayer)
        rotationCoordinator = coordinator
        applyPreviewRotation(coordinator.videoRotationAngleForHorizonLevelPreview, to: previewLayer)
        applyCaptureRotation(coordinator.videoRotationAngleForHorizonLevelCapture)

        previewRotationObservation = coordinator.observe(\.videoRotationAngleForHorizonLevelPreview, options: [.new]) { [weak self, weak previewLayer] coord, _ in
            let angle = coord.videoRotationAngleForHorizonLevelPreview
            Task { @MainActor [weak self, weak previewLayer] in
                guard let self, let previewLayer else { return }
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
                   let input = try? AVCaptureDeviceInput(device: device),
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
            let yaw = motion.attitude.yaw
            let roll = motion.attitude.roll * 180.0 / .pi
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.rollDegrees = roll
                if let anchor = self.lastShotYawRadians {
                    var delta = (yaw - anchor) * 180.0 / .pi
                    while delta > 180 { delta -= 360 }
                    while delta < -180 { delta += 360 }
                    self.relativeYawDegrees = -delta
                    let dist = abs(abs(self.relativeYawDegrees) - Self.targetStepDegrees)
                    let wasAligned = self.isAlignedForNextShot
                    self.isAlignedForNextShot = dist <= 5.5
                    if self.isAlignedForNextShot {
                        self.statusText = "Aligned \u{00B7} tap shutter"
                        if !wasAligned && UIAccessibility.isVoiceOverRunning {
                            UIAccessibility.post(notification: .announcement, argument: "Aligned, double-tap Take shot")
                        }
                    } else {
                        self.statusText = "Turn slowly to align the ring"
                    }
                }
            }
        }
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
        let nextIndex = capturedURLs.count + 1
        let outURL = captureDir.appendingPathComponent(String(format: "shot-%02d.jpg", nextIndex))
        let currentYaw = motionManager.deviceMotion?.attitude.yaw
        let captureAngle = rotationCoordinator?.videoRotationAngleForHorizonLevelCapture

        let proxy = PhotoCaptureDelegateProxy { [weak self] data in
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.isCapturing = false
                self.activePhotoDelegate = nil
                guard let data else { return }
                do {
                    try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(data.count), at: self.captureDir)
                    try data.write(to: outURL, options: .atomic)
                    JXLScopedFileAccess.normalizeStagedFile(outURL)
                    self.capturedURLs.append(outURL)
                    self.latestThumb = UIImage(data: data)
                    if let currentYaw {
                        self.lastShotYawRadians = currentYaw
                        self.relativeYawDegrees = 0
                        self.isAlignedForNextShot = false
                    }
                    self.statusText = self.capturedURLs.count == 1
                        ? "Turn slowly to align the next shot"
                        : "\(self.capturedURLs.count) shots ready \u{00B7} add more or tap Stitch"
                } catch where JXLDiskSpace.isOutOfSpaceError(error) {
                    self.statusText = JXLDiskSpace.outOfSpaceMessage
                } catch {
                    self.statusText = "Could not save shot"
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
        guard let last = capturedURLs.popLast() else { return }
        try? FileManager.default.removeItem(at: last)
        if let prev = capturedURLs.last, let data = try? Data(contentsOf: prev) {
            latestThumb = UIImage(data: data)
        } else {
            latestThumb = nil
            lastShotYawRadians = nil
            relativeYawDegrees = 0
            statusText = "Tap shutter for your first shot"
        }
    }

    private final class PhotoCaptureDelegateProxy: NSObject, AVCapturePhotoCaptureDelegate {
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
    }
}

private struct JXLCameraPreviewLayerView: UIViewRepresentable {
    @ObservedObject var controller: JXLPanoramaCameraController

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
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @StateObject private var controller = JXLPanoramaCameraController()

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
                    }
                    .padding(24)
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("jxl-pano-camera-denied")
                } else {
                    JXLCameraPreviewLayerView(controller: controller)
                        .ignoresSafeArea()

                    alignmentReticle

                    VStack {
                        Text(controller.statusText)
                            .font(.subheadline.weight(.medium))
                            .padding(.horizontal, 14)
                            .padding(.vertical, 8)
                            .glassEffect(.regular, in: .capsule)
                            .padding(.top, 12)

                        Spacer()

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
                                .accessibilityHint("Finishes camera capture and stitches the captured photos.")
                            } else {
                                Text("\(controller.capturedURLs.count)")
                                    .font(.headline.monospacedDigit())
                                    .frame(width: 48, height: 48)
                                    .glassEffect(.regular, in: .circle)
                                    .opacity(controller.capturedURLs.isEmpty ? 0 : 1)
                                    .accessibilityHidden(controller.capturedURLs.isEmpty)
                                    .accessibilityLabel("\(controller.capturedURLs.count) shots captured")
                            }
                        }
                        .padding(.bottom, 28)
                    }
                    .padding(.horizontal, 20)
                }
            }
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
            // Subtle horizon line
            Rectangle()
                .fill(.white.opacity(0.45))
                .frame(width: 180, height: 1)

            // Center reticle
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
