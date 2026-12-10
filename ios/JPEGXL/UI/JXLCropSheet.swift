// SPDX-License-Identifier: MIT
// Full-screen dark wordless crop and straighten sheet matching the shared Framing screen in `repo/jxl/crop.js`:
// no words on screen at all, only the photo in a crop box with four corner brackets (drag corner or edge to crop,
// drag inside to pan, thin 3x3 grid only while dragging), one -45..45 degree straighten ruler at the bottom with
// its angle number on the left and a fixed center line, X at bottom left (Cancel), and checkmark at bottom right
// (Apply, dim until changed). Supports touch, VoiceOver adjustable traits, and hardware keyboard arrow keys.
import SwiftUI
import UIKit

struct JXLCropSheet: View {
    let item: JXLQueueItem
    let onCancel: () -> Void
    let onApply: (JXLCropSpec?) -> Void

    @State private var sourceImage: UIImage?
    @State private var imgW: Double = 0
    @State private var imgH: Double = 0
    @State private var startBox = JXLCropBox(cx: 0, cy: 0, hw: 0, hh: 0, angle: 0)
    @State private var box = JXLCropBox(cx: 0, cy: 0, hw: 0, hh: 0, angle: 0)
    @State private var desiredBox = JXLCropBox(cx: 0, cy: 0, hw: 0, hh: 0, angle: 0)
    @State private var isDragging = false

    @State private var activeBoxDragStart: JXLCropBox?
    @State private var activeHandle: JXLCropHandle?
    @State private var activeRulerStartAngle: Int?
    @FocusState private var isSheetFocused: Bool

    private static let pxPerDegree: CGFloat = 6

    private var isChanged: Bool {
        guard imgW > 0, imgH > 0 else { return false }
        return box.angle != startBox.angle
            || abs(box.cx - startBox.cx) > 0.5
            || abs(box.cy - startBox.cy) > 0.5
            || abs(box.hw - startBox.hw) > 0.5
            || abs(box.hh - startBox.hh) > 0.5
    }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()

            VStack(spacing: 0) {
                cropStage
                    .frame(maxWidth: .infinity, maxHeight: .infinity)

                VStack(spacing: 18) {
                    straightenRuler
                    bottomBar
                }
                .padding(.horizontal, 24)
                .padding(.top, 10)
                .padding(.bottom, 20)
            }
        }
        .preferredColorScheme(.dark)
        .statusBarHidden(true)
        .focusable()
        .focused($isSheetFocused)
        .onKeyPress(.leftArrow) {
            setAngle(box.angle - 1)
            return .handled
        }
        .onKeyPress(.downArrow) {
            setAngle(box.angle - 1)
            return .handled
        }
        .onKeyPress(.rightArrow) {
            setAngle(box.angle + 1)
            return .handled
        }
        .onKeyPress(.upArrow) {
            setAngle(box.angle + 1)
            return .handled
        }
        .onKeyPress(.escape) {
            onCancel()
            return .handled
        }
        .onKeyPress(.return) {
            if isChanged {
                applyAndClose()
                return .handled
            }
            return .ignored
        }
        .task(id: item.sourceFilePath) {
            let loaded = await JXLThumbnails.shared.load(path: item.sourceFilePath, maxPixel: 2_048, crop: nil)
            guard let loaded else {
                onCancel()
                return
            }
            let w = max(1.0, Double(loaded.cgImage?.width ?? Int(loaded.size.width * loaded.scale)))
            let h = max(1.0, Double(loaded.cgImage?.height ?? Int(loaded.size.height * loaded.scale)))
            let initial = JXLCropMath.denormalizeCrop(item.options.crop, width: w, height: h)
            sourceImage = loaded
            imgW = w
            imgH = h
            startBox = initial
            box = initial
            desiredBox = initial
            isSheetFocused = true
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Crop and straighten")
        .accessibilityIdentifier("jxl-crop-sheet")
    }

    // MARK: - Stage

    private var cropStage: some View {
        GeometryReader { geo in
            let stageW = max(1.0, Double(geo.size.width))
            let stageH = max(1.0, Double(geo.size.height))
            let pad = 28.0
            let viewScale = (imgW > 0 && imgH > 0)
                ? min(max(16.0, stageW - pad * 2.0) / imgW, max(16.0, stageH - pad * 2.0) / imgH)
                : 1.0
            let midX = stageW * 0.5
            let midY = stageH * 0.5
            let bx = midX + (box.cx - box.hw) * viewScale
            let by = midY + (box.cy - box.hh) * viewScale
            let bw = max(16.0, box.hw * 2.0 * viewScale)
            let bh = max(16.0, box.hh * 2.0 * viewScale)
            let cropRect = CGRect(x: bx, y: by, width: bw, height: bh)

            ZStack {
                if let sourceImage, imgW > 0, imgH > 0 {
                    let photoW = CGFloat(imgW * viewScale)
                    let photoH = CGFloat(imgH * viewScale)

                    // Dimmed outer tilted image
                    Image(uiImage: sourceImage)
                        .resizable()
                        .frame(width: photoW, height: photoH)
                        .rotationEffect(.degrees(Double(box.angle)))
                        .position(x: CGFloat(midX), y: CGFloat(midY))
                        .opacity(0.38)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)

                    // Full-brightness tilted image clipped strictly inside the crop box
                    Image(uiImage: sourceImage)
                        .resizable()
                        .frame(width: photoW, height: photoH)
                        .rotationEffect(.degrees(Double(box.angle)))
                        .position(x: CGFloat(midX), y: CGFloat(midY))
                        .mask {
                            Rectangle()
                                .frame(width: cropRect.width, height: cropRect.height)
                                .position(x: cropRect.midX, y: cropRect.midY)
                        }
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)

                    // Interactive crop box with 4 corner brackets, 4 edge handles, interior pan, and drag-only grid
                    cropBoxOverlay(cropRect: cropRect, viewScale: viewScale)
                }
            }
            .clipped()
        }
    }

    @ViewBuilder
    private func cropBoxOverlay(cropRect: CGRect, viewScale: Double) -> some View {
        let minSidePx = max(24.0, 40.0 / max(0.001, viewScale))

        ZStack {
            // Interior pan surface + subtle frame line + drag-only thirds grid
            ZStack {
                Color.white.opacity(0.001)
                Rectangle()
                    .strokeBorder(Color.white.opacity(0.55), lineWidth: 1)

                if isDragging {
                    JXLCropGridLines()
                        .stroke(Color.white.opacity(0.38), lineWidth: 0.75)
                        .allowsHitTesting(false)
                }

                JXLCropCornerBrackets()
                    .stroke(Color.white, style: StrokeStyle(lineWidth: 3.0, lineCap: .square, lineJoin: .miter))
                    .allowsHitTesting(false)
            }
            .frame(width: cropRect.width, height: cropRect.height)
            .position(x: cropRect.midX, y: cropRect.midY)
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { value in
                        if activeBoxDragStart == nil {
                            activeBoxDragStart = box
                            isDragging = true
                        }
                        guard let start = activeBoxDragStart else { return }
                        let dx = Double(value.translation.width) / viewScale
                        let dy = Double(value.translation.height) / viewScale
                        let updated = JXLCropMath.panCrop(box: start, dx: dx, dy: dy, width: imgW, height: imgH)
                        box = updated
                        desiredBox = updated
                    }
                    .onEnded { _ in
                        activeBoxDragStart = nil
                        isDragging = false
                    }
            )
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Crop area")
            .accessibilityValue("\(Int((box.hw * 2).rounded())) by \(Int((box.hh * 2).rounded())) pixels")
            .accessibilityHint("Drag to move the crop area, or use VoiceOver actions to pan.")
            .accessibilityAction(named: "Pan left") { nudgeCrop(dxFactor: -0.05, dyFactor: 0) }
            .accessibilityAction(named: "Pan right") { nudgeCrop(dxFactor: 0.05, dyFactor: 0) }
            .accessibilityAction(named: "Pan up") { nudgeCrop(dxFactor: 0, dyFactor: -0.05) }
            .accessibilityAction(named: "Pan down") { nudgeCrop(dxFactor: 0, dyFactor: 0.05) }
            .accessibilityIdentifier("jxl-crop-box")

            // 4 Edge handles
            edgeHandle(.n, at: CGPoint(x: cropRect.midX, y: cropRect.minY), size: CGSize(width: max(24, cropRect.width - 44), height: 32), viewScale: viewScale, minSide: minSidePx)
            edgeHandle(.s, at: CGPoint(x: cropRect.midX, y: cropRect.maxY), size: CGSize(width: max(24, cropRect.width - 44), height: 32), viewScale: viewScale, minSide: minSidePx)
            edgeHandle(.w, at: CGPoint(x: cropRect.minX, y: cropRect.midY), size: CGSize(width: 32, height: max(24, cropRect.height - 44)), viewScale: viewScale, minSide: minSidePx)
            edgeHandle(.e, at: CGPoint(x: cropRect.maxX, y: cropRect.midY), size: CGSize(width: 32, height: max(24, cropRect.height - 44)), viewScale: viewScale, minSide: minSidePx)

            // 4 Corner handles (44x44 pt finger targets)
            cornerHandle(.nw, label: "Top left crop corner", id: "jxl-crop-corner-nw", at: CGPoint(x: cropRect.minX, y: cropRect.minY), viewScale: viewScale, minSide: minSidePx)
            cornerHandle(.ne, label: "Top right crop corner", id: "jxl-crop-corner-ne", at: CGPoint(x: cropRect.maxX, y: cropRect.minY), viewScale: viewScale, minSide: minSidePx)
            cornerHandle(.sw, label: "Bottom left crop corner", id: "jxl-crop-corner-sw", at: CGPoint(x: cropRect.minX, y: cropRect.maxY), viewScale: viewScale, minSide: minSidePx)
            cornerHandle(.se, label: "Bottom right crop corner", id: "jxl-crop-corner-se", at: CGPoint(x: cropRect.maxX, y: cropRect.maxY), viewScale: viewScale, minSide: minSidePx)
        }
    }

    private func edgeHandle(
        _ handle: JXLCropHandle,
        at center: CGPoint,
        size: CGSize,
        viewScale: Double,
        minSide: Double
    ) -> some View {
        Color.white.opacity(0.001)
            .frame(width: size.width, height: size.height)
            .position(center)
            .gesture(resizeGesture(for: handle, viewScale: viewScale, minSide: minSide))
            .accessibilityHidden(true)
    }

    private func cornerHandle(
        _ handle: JXLCropHandle,
        label: String,
        id: String,
        at center: CGPoint,
        viewScale: Double,
        minSide: Double
    ) -> some View {
        Color.white.opacity(0.001)
            .frame(width: 44, height: 44)
            .position(center)
            .gesture(resizeGesture(for: handle, viewScale: viewScale, minSide: minSide))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(label)
            .accessibilityHint("Drag to resize this corner, or use VoiceOver actions to shrink or expand.")
            .accessibilityAction(named: "Shrink corner") { nudgeCorner(handle, inward: true, minSide: minSide) }
            .accessibilityAction(named: "Expand corner") { nudgeCorner(handle, inward: false, minSide: minSide) }
            .accessibilityAddTraits(.isButton)
            .accessibilityIdentifier(id)
    }

    private func resizeGesture(
        for handle: JXLCropHandle,
        viewScale: Double,
        minSide: Double
    ) -> some Gesture {
        DragGesture(minimumDistance: 0)
            .onChanged { value in
                if activeBoxDragStart == nil || activeHandle != handle {
                    activeBoxDragStart = box
                    activeHandle = handle
                    isDragging = true
                }
                guard let start = activeBoxDragStart else { return }
                let dx = Double(value.translation.width) / viewScale
                let dy = Double(value.translation.height) / viewScale
                let updated = JXLCropMath.resizeCrop(
                    start: start,
                    handle: handle,
                    dx: dx,
                    dy: dy,
                    width: imgW,
                    height: imgH,
                    minSide: minSide
                )
                box = updated
                desiredBox = updated
            }
            .onEnded { _ in
                activeBoxDragStart = nil
                activeHandle = nil
                isDragging = false
            }
    }

    // MARK: - Straighten Ruler (-45..45 degrees, angle number at left, fixed center line)

    private var straightenRuler: some View {
        HStack(spacing: 12) {
            Text("\(box.angle)")
                .font(.subheadline.monospacedDigit().weight(.semibold))
                .foregroundStyle(.white)
                .frame(width: 36, alignment: .trailing)
                .accessibilityHidden(true)

            GeometryReader { geo in
                let trackW = geo.size.width
                let trackH = geo.size.height
                ZStack {
                    Canvas { ctx, size in
                        let midX = size.width * 0.5 - CGFloat(box.angle) * Self.pxPerDegree
                        let midY = size.height * 0.5
                        for deg in -45...45 {
                            let x = midX + CGFloat(deg) * Self.pxPerDegree
                            guard x >= -4, x <= size.width + 4 else { continue }
                            let isZero = deg == 0
                            let isMajor = deg % 15 == 0
                            let isMed = deg % 5 == 0
                            let tickH: CGFloat = isZero ? 18 : (isMajor ? 14 : (isMed ? 10 : 6))
                            let opacity: Double = isMajor ? 0.90 : (isMed ? 0.55 : 0.28)
                            let lineW: CGFloat = isZero ? 2.0 : (isMajor ? 1.5 : 1.0)
                            var path = Path()
                            path.move(to: CGPoint(x: x, y: midY - tickH * 0.5))
                            path.addLine(to: CGPoint(x: x, y: midY + tickH * 0.5))
                            ctx.stroke(path, with: .color(.white.opacity(opacity)), lineWidth: lineW)
                        }
                    }
                    .frame(width: trackW, height: trackH)
                    .clipped()

                    // Fixed center line
                    Capsule()
                        .fill(Color.white)
                        .frame(width: 2, height: 22)
                }
            }
            .frame(height: 36)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 6)
        .frame(maxWidth: 420)
        .background(Color.white.opacity(0.12), in: .capsule)
        .contentShape(.capsule)
        .gesture(
            DragGesture(minimumDistance: 0)
                .onChanged { value in
                    if activeRulerStartAngle == nil {
                        activeRulerStartAngle = box.angle
                        isDragging = true
                    }
                    guard let startAngle = activeRulerStartAngle else { return }
                    let delta = -Double(value.translation.width / Self.pxPerDegree)
                    setAngle(Int((Double(startAngle) + delta).rounded()))
                }
                .onEnded { _ in
                    activeRulerStartAngle = nil
                    isDragging = false
                }
        )
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Straighten")
        .accessibilityValue("\(box.angle) degrees")
        .accessibilityHint("Swipe up or down to straighten between minus 45 and plus 45 degrees.")
        .accessibilityAdjustableAction { direction in
            switch direction {
            case .increment:
                setAngle(box.angle + 1)
            case .decrement:
                setAngle(box.angle - 1)
            @unknown default:
                break
            }
        }
        .accessibilityIdentifier("jxl-crop-ruler")
    }

    // MARK: - Bottom Bar (X at bottom left, Check at bottom right, no words)

    private var bottomBar: some View {
        HStack {
            Button {
                onCancel()
            } label: {
                Image(systemName: "xmark")
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(.white)
                    .frame(width: 48, height: 48)
                    .background(Color.white.opacity(0.14), in: .circle)
            }
            .buttonStyle(.plain)
            .hoverEffect(.lift)
            .accessibilityLabel("Cancel")
            .accessibilityHint("Discards crop and straighten changes.")
            .accessibilityIdentifier("jxl-crop-cancel")

            Spacer()

            Button {
                if isChanged {
                    applyAndClose()
                }
            } label: {
                Image(systemName: "checkmark")
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(.black)
                    .frame(width: 48, height: 48)
                    .background(Color.white, in: .circle)
            }
            .buttonStyle(.plain)
            .hoverEffect(.lift)
            .opacity(isChanged ? 1.0 : 0.32)
            .disabled(!isChanged)
            .accessibilityLabel("Apply")
            .accessibilityHint("Applies crop and straighten and re-encodes this photo.")
            .accessibilityIdentifier("jxl-crop-apply")
        }
    }

    private func nudgeCrop(dxFactor: Double, dyFactor: Double) {
        guard imgW > 0, imgH > 0 else { return }
        let updated = JXLCropMath.panCrop(
            box: box,
            dx: imgW * dxFactor,
            dy: imgH * dyFactor,
            width: imgW,
            height: imgH
        )
        box = updated
        desiredBox = updated
    }

    private func nudgeCorner(_ handle: JXLCropHandle, inward: Bool, minSide: Double) {
        guard imgW > 0, imgH > 0 else { return }
        let stepX = max(8.0, imgW * 0.05) * (inward ? 1.0 : -1.0)
        let stepY = max(8.0, imgH * 0.05) * (inward ? 1.0 : -1.0)
        let dx: Double
        let dy: Double
        switch handle {
        case .nw: dx = stepX; dy = stepY
        case .ne: dx = -stepX; dy = stepY
        case .sw: dx = stepX; dy = -stepY
        case .se: dx = -stepX; dy = -stepY
        default: dx = 0; dy = 0
        }
        let updated = JXLCropMath.resizeCrop(
            start: box,
            handle: handle,
            dx: dx,
            dy: dy,
            width: imgW,
            height: imgH,
            minSide: minSide
        )
        box = updated
        desiredBox = updated
    }

    private func setAngle(_ next: Int) {
        guard imgW > 0, imgH > 0 else { return }
        let clamped = max(-45, min(45, next))
        guard clamped != box.angle else { return }
        box = JXLCropMath.fitCropToAngle(desired: desiredBox, angle: clamped, width: imgW, height: imgH, minSide: 32)
    }

    private func applyAndClose() {
        let normalized = JXLCropMath.normalizeCrop(box: box, width: imgW, height: imgH)
        onApply(normalized)
    }
}

private struct JXLCropGridLines: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        let thirdW = rect.width / 3.0
        let thirdH = rect.height / 3.0
        for step in 1...2 {
            let x = rect.minX + thirdW * CGFloat(step)
            path.move(to: CGPoint(x: x, y: rect.minY))
            path.addLine(to: CGPoint(x: x, y: rect.maxY))

            let y = rect.minY + thirdH * CGFloat(step)
            path.move(to: CGPoint(x: rect.minX, y: y))
            path.addLine(to: CGPoint(x: rect.maxX, y: y))
        }
        return path
    }
}

private struct JXLCropCornerBrackets: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        let arm = min(22.0, min(rect.width, rect.height) * 0.35)

        // Top-left
        path.move(to: CGPoint(x: rect.minX, y: rect.minY + arm))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.minX + arm, y: rect.minY))

        // Top-right
        path.move(to: CGPoint(x: rect.maxX - arm, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.minY + arm))

        // Bottom-left
        path.move(to: CGPoint(x: rect.minX, y: rect.maxY - arm))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.minX + arm, y: rect.maxY))

        // Bottom-right
        path.move(to: CGPoint(x: rect.maxX - arm, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY - arm))

        return path
    }
}
