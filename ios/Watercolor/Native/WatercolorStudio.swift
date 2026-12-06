// SPDX-License-Identifier: AGPL-3.0-only
// Watercolor's native studio over the painting (AL3's fusion, the owner's picks of 29 Nov 2026): the paper alone at rest,
// one floating Liquid Glass bar by the thumb, Lab A's rounded swatches and mixing wells, Neon's paint ring on Apple Pencil
// Pro squeeze, on Carbon's control registry (ControlStore). Nothing here names a pigment, a brush or a paper: every choice
// comes from the page's registry, so a new one in Rapier appears here by itself. Touches on open paper pass straight to the
// canvas (PassThroughHostingView). Liquid Glass needs iOS 26; older systems use the registry layouts beside this file.
import SwiftUI
import UIKit
import UniformTypeIdentifiers

private struct WatercolorCanvasDarkKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    var watercolorCanvasDark: Bool {
        get { self[WatercolorCanvasDarkKey.self] }
        set { self[WatercolorCanvasDarkKey.self] = newValue }
    }
}

@available(iOS 26.0, *)
enum WatercolorStudioGlass {
    /// Smoked dark glass tint applied only when Dark Mode overlays float over light cream paper,
    /// lifting white primary and secondary labels well above WCAG contrast without changing Light Mode
    /// or Dark Mode over dark paper.
    static let darkOnLightPaperTint = Color(red: 0.06, green: 0.06, blue: 0.07).opacity(0.78)
    static let highContrastDarkOnLightPaperTint = Color(red: 0.04, green: 0.04, blue: 0.05).opacity(0.90)

    static func needsDarkScrim(colorScheme: ColorScheme, canvasDark: Bool) -> Bool {
        colorScheme == .dark && !canvasDark
    }

    static func glass(
        colorScheme: ColorScheme,
        canvasDark: Bool,
        contrast: ColorSchemeContrast = .standard,
        interactive: Bool = false
    ) -> Glass {
        var base: Glass = .regular
        if needsDarkScrim(colorScheme: colorScheme, canvasDark: canvasDark) {
            base = base.tint(contrast == .increased ? highContrastDarkOnLightPaperTint : darkOnLightPaperTint)
        } else if contrast == .increased {
            base = base.tint(colorScheme == .dark ? Color.black.opacity(0.45) : Color.white.opacity(0.42))
        }
        return interactive ? base.interactive() : base
    }

    static func secondaryForeground(
        colorScheme: ColorScheme,
        canvasDark: Bool,
        contrast: ColorSchemeContrast = .standard
    ) -> Color {
        if contrast == .increased {
            return needsDarkScrim(colorScheme: colorScheme, canvasDark: canvasDark) ? Color.white : Color.primary
        }
        return needsDarkScrim(colorScheme: colorScheme, canvasDark: canvasDark)
            ? Color.white.opacity(0.82)
            : Color.secondary
    }
}

/// Keeps iOS 27's automatic Liquid Glass sheet/popover surface in Light Mode while switching Dark Mode
/// sheets and popovers to Apple's system `.ultraThickMaterial` so text stays at system contrast over light paper.
@available(iOS 26.0, *)
struct WatercolorPresentationSurfaceModifier: ViewModifier {
    @Environment(\.colorScheme) private var colorScheme

    func body(content: Content) -> some View {
        if colorScheme == .dark {
            content.presentationBackground(.ultraThickMaterial)
        } else {
            content
        }
    }
}

@available(iOS 26.0, *)
extension View {
    func watercolorPresentationSurface() -> some View {
        modifier(WatercolorPresentationSurfaceModifier())
    }
}

@available(iOS 26.0, *)
struct WatercolorStudio: View {
    @Bindable var store: ControlStore
    let wide: Bool
    let duo: Bool

    @MainActor
    private final class StudioImportBackgroundGuard {
        private(set) var didExpire = false
        private var taskID: UIBackgroundTaskIdentifier = .invalid
        private var onExpire: (@MainActor () -> Void)?

        func begin(onExpire: @escaping @MainActor () -> Void) {
            self.onExpire = onExpire
            taskID = UIApplication.shared.beginBackgroundTask(withName: "app.watercolor.studio-import") { [weak self] in
                Task { @MainActor in
                    guard let self else { return }
                    self.didExpire = true
                    let expire = self.onExpire
                    self.onExpire = nil
                    expire?()
                    self.endIfNeeded()
                }
            }
        }

        func endIfNeeded() {
            onExpire = nil
            guard taskID != .invalid else { return }
            let current = taskID
            taskID = .invalid
            UIApplication.shared.endBackgroundTask(current)
        }
    }

    private enum StudioImportKind: Equatable, Sendable {
        case brushTip
        case canvasImage
    }

    @State private var tray: String?
    @State private var showingExact = false
    @State private var wellsOpen = false
    @State private var showingWells = false
    @State private var showingFeedback = false
    @State private var showingAngleDial = false
    @State private var showingBrushText = false
    @State private var showingFindMix = false
    @State private var showingPalettes = false
    @State private var showingTimelapse = false
    @State private var showingSelectionStyle = false
    @State private var showingLabelEdit = false
    @State private var showingNewText = false
    @State private var showingLayers = false
    @State private var showingDrawToolSheet = false
    @State private var activeImporter: StudioImportKind?
    @State private var activeImportTask: Task<Void, Never>?
    @State private var resolvedConfirmIds: Set<String> = []
    @State private var containerWidth: CGFloat = 1024
    @State private var morePresentation = WatercolorMorePresentation()
    @State private var recent: [String] = []
    @State private var unavailableNotice = 0
    @State private var showingUnavailableNotice = false
    @Namespace private var topBarGlass
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast

    private var canvasDark: Bool {
        store.state?.boolValue(for: "canvasDark") == true
    }

    private func studioGlass(interactive: Bool = false) -> Glass {
        WatercolorStudioGlass.glass(
            colorScheme: colorScheme,
            canvasDark: canvasDark,
            contrast: colorSchemeContrast,
            interactive: interactive
        )
    }

    private var docksWellsAlongsidePaper: Bool {
        wide && containerWidth >= 560
    }

    var body: some View {
        ZStack {
            if docksWellsAlongsidePaper && wellsOpen {
                HStack(spacing: 0) {
                    WatercolorWells(store: store)
                        .padding(20)
                        .glassEffect(studioGlass(), in: .rect(cornerRadius: 32))
                        .nativeHitRegion()
                        .frame(width: 236)
                        .padding(.vertical, 70)
                        .padding(.horizontal, 16)
                    Spacer(minLength: 0)
                }
                .transition(arriving(.move(edge: .leading).combined(with: .opacity)))
            }
            GeometryReader { proxy in
                Color.clear
                    .allowsHitTesting(false)
                    .onAppear { containerWidth = proxy.size.width }
                    .onChange(of: proxy.size.width) { _, w in containerWidth = w }
                if let anchor = store.ringAnchor {
                    // Whole on the screen and clear of both the top document control and the bottom studio bar.
                    let reach = WatercolorPaintRing.reach
                    let minY = max(reach, 56 + reach * 0.5)
                    let maxY = max(minY, proxy.size.height - reach - 92)
                    let spot = CGPoint(
                        x: min(max(anchor.x, reach), max(reach, proxy.size.width - reach)),
                        y: min(max(anchor.y, minY), maxY))
                    let origin = UnitPoint(x: spot.x / max(proxy.size.width, 1), y: spot.y / max(proxy.size.height, 1))
                    WatercolorPaintRing(store: store, recent: recent) { tray = "brush" }
                        .nativeHitRegion()
                        .position(spot)
                        .transition(arriving(.scale(scale: 0.4, anchor: origin).combined(with: .opacity)))
                }
            }
            VStack(spacing: 10) {
                HStack(alignment: .center, spacing: 8) {
                    WatercolorToolMenu(store: store) { toolId in
                        tray = nil
                        if toolId == "image" {
                            activeImporter = .canvasImage
                        } else {
                            Task { await store.invoke("drawTool", .string(toolId)) }
                        }
                    }
                    .nativeHitRegion()
                    Spacer(minLength: 0)
                    GlassEffectContainer(spacing: 8) {
                        HStack(alignment: .center, spacing: 8) {
                            if store.zoomPercent != 100 {
                                WatercolorZoomFitPill(store: store)
                                    .glassEffectID("zoomFit", in: topBarGlass)
                            }
                            WatercolorLayersButton(store: store) {
                                if wide {
                                    showingLayers.toggle()
                                } else {
                                    showingLayers = true
                                }
                            }
                            .glassEffectID("layers", in: topBarGlass)
                            .popover(
                                isPresented: Binding(
                                    get: { wide && showingLayers },
                                    set: { showingLayers = $0 }
                                ),
                                attachmentAnchor: .rect(.bounds),
                                arrowEdge: .top
                            ) {
                                WatercolorLayersSheet(store: store, isPopover: true)
                            }
                            WatercolorDocumentMenu(store: store, timelapseSheet: $showingTimelapse, compact: !wide)
                                .glassEffectID("document", in: topBarGlass)
                        }
                    }
                    .nativeHitRegion()
                }
                .padding(.horizontal, 16)
                WatercolorActiveModeBanner(store: store) { showingBrushText = true }
                    .nativeHitRegion()
                // One top notice at a time (matching the page's renderToast contract): progress and transient notices hold
                // the recovery offer underneath until dismissed, so two glass pills never stack over the paper.
                if let progress = store.progressState {
                    WatercolorProgressLine(store: store, progress: progress)
                        .nativeHitRegion()
                        .transition(arriving(.move(edge: .top).combined(with: .opacity)))
                } else if let notice = store.studioNotice {
                    WatercolorNoticeLine(store: store, notice: notice)
                        .nativeHitRegion()
                        .transition(arriving(.move(edge: .top).combined(with: .opacity)))
                } else if let recovery = store.recoveryOffer {
                    WatercolorRecoveryLine(store: store, offer: recovery)
                        .nativeHitRegion()
                        .transition(arriving(.move(edge: .top).combined(with: .opacity)))
                }
                Spacer(minLength: 0)
                if showingUnavailableNotice {
                    WatercolorMoreInRapier()
                        .transition(arriving(.move(edge: .bottom).combined(with: .opacity)))
                }
                if store.activeDrawTool == "select", store.pendingConfirm == nil, let selection = store.selectionInfo {
                    WatercolorSelectionBar(
                        store: store,
                        selection: selection,
                        onOpenStyle: { showingSelectionStyle = true },
                        onEditLabel: { showingLabelEdit = true }
                    )
                    .nativeHitRegion()
                    .transition(arriving(.move(edge: .bottom).combined(with: .opacity)))
                }
                trayView
                    .nativeHitRegion()
                bar
            }
            .padding(.top, 8)
            .padding(.bottom, wide ? 18 : 10)
        }
        .environment(\.watercolorCanvasDark, canvasDark)
        .animation(motion(0.32, 0.18), value: tray)
        .animation(motion(0.36, 0.12), value: wellsOpen)
        .animation(motion(0.3, 0.2), value: store.ringAnchor)
        .animation(motion(0.3, 0.1), value: showingUnavailableNotice)
        .animation(motion(0.3, 0.12), value: store.recoveryOffer)
        .animation(motion(0.3, 0.12), value: store.studioNotice)
        .animation(motion(0.3, 0.12), value: store.progressState)
        .animation(motion(0.28, 0.14), value: store.zoomPercent != 100)
        .sheet(isPresented: $showingExact) {
            WatercolorExactValues(
                store: store,
                onStartFindMix: {
                    showingExact = false
                    Task {
                        try? await Task.sleep(for: .milliseconds(250))
                        showingFindMix = true
                    }
                },
                onOpenPalettes: {
                    showingExact = false
                    Task {
                        try? await Task.sleep(for: .milliseconds(250))
                        showingPalettes = true
                    }
                },
                onStartResize: {
                    showingExact = false
                    Task { await store.invoke("canvas.resize", .string("start")) }
                },
                onImportBrush: {
                    showingExact = false
                    Task {
                        try? await Task.sleep(for: .milliseconds(250))
                        activeImporter = .brushTip
                    }
                },
                onImportPicture: {
                    showingExact = false
                    Task {
                        try? await Task.sleep(for: .milliseconds(250))
                        activeImporter = .canvasImage
                    }
                }
            )
        }
        // On an iPhone or narrow Split View the wells have no room beside the paper: they open as a sheet.
        .sheet(isPresented: $showingWells) {
            WatercolorWellsSheet(store: store)
        }
        .sheet(isPresented: $showingFeedback) {
            WatercolorFeedbackSheet()
        }
        .sheet(isPresented: $showingAngleDial) {
            WatercolorAngleDialSheet(store: store)
        }
        .sheet(isPresented: $showingBrushText) {
            WatercolorBrushTextSheet(store: store)
        }
        .sheet(isPresented: $showingFindMix) {
            WatercolorFindMixSheet(store: store) {
                Task { await store.invoke("findMix.start") }
            }
        }
        .sheet(isPresented: $showingPalettes) {
            WatercolorPalettesSheet(store: store)
        }
        .sheet(isPresented: $showingTimelapse) {
            WatercolorTimelapseSheet(store: store)
        }
        .sheet(isPresented: $showingSelectionStyle) {
            WatercolorSelectionStyleSheet(store: store)
        }
        .sheet(isPresented: $showingLabelEdit) {
            WatercolorLabelEditSheet(
                store: store,
                initialText: store.selectionInfo?.label ?? "",
                isNewText: false
            )
        }
        .sheet(isPresented: $showingNewText) {
            WatercolorLabelEditSheet(
                store: store,
                initialText: "",
                isNewText: true
            )
        }
        .sheet(item: Binding(
            get: { store.pendingTextEdit },
            set: { next in
                if next == nil, let pending = store.pendingTextEdit {
                    Task { await store.resolveTextEdit(requestId: pending.requestId, accepted: false, text: "") }
                }
            }
        )) { pending in
            WatercolorLabelEditSheet(
                store: store,
                initialText: pending.initialText,
                isNewText: pending.isNew,
                pendingEdit: pending
            )
        }
        .sheet(isPresented: Binding(
            get: { !wide && showingLayers },
            set: { showingLayers = $0 }
        )) {
            WatercolorLayersSheet(store: store, isPopover: false)
        }
        .sheet(isPresented: $showingDrawToolSheet) {
            WatercolorDrawToolSheet(store: store)
        }
        .fileImporter(
            isPresented: Binding(
                get: { activeImporter != nil },
                set: { if !$0 { activeImporter = nil } }
            ),
            allowedContentTypes: importerContentTypes(for: activeImporter),
            allowsMultipleSelection: false
        ) { result in
            let mode = activeImporter
            activeImporter = nil
            handleImportedFile(result, mode: mode)
        }
        .onChange(of: store.state?.stringValue(for: "pigment")) { _, pigment in
            if let pigment { remember(pigment) }
        }
        .onChange(of: store.state?.stringValue(for: "tool")) { _, nextTool in
            if nextTool == "text", (store.state?.stringValue(for: "brushText") ?? "").isEmpty {
                showingBrushText = true
            }
        }
        .onChange(of: store.brushTextRequestSeq) { oldSeq, newSeq in
            if newSeq > oldSeq && newSeq > 0 {
                showingBrushText = true
            }
        }
        .onChange(of: store.state?.stringValue(for: "findMixHex")) { _, hex in
            if let hex, !hex.isEmpty, !showingFindMix {
                showingFindMix = true
            }
        }
        .onChange(of: store.unavailableOptionTaps) { _, _ in showUnavailableNotice() }
        // An Apple Pencil double-tap or squeeze opens the matching tray (swatches or brushes), and closes it again.
        .onChange(of: store.presentedGroupPopover) { _, target in
            guard let target else {
                tray = nil
                return
            }
            let customTrays: Set<String> = ["drawColor", "shapeKinds", "paintBrushes"]
            tray = (customTrays.contains(target) || store.control(id: target) != nil) ? target : "pigment"
        }
        .onChange(of: store.activeDrawTool) { _, _ in
            tray = nil
        }
        .onChange(of: tray) { oldTray, open in
            if store.presentedGroupPopover != open {
                store.presentedGroupPopover = open
            }
            if oldTray != nil && oldTray != open {
                hideUnavailableNotice()
            }
        }
        .onAppear {
            wellsOpen = duo
            #if DEBUG
            let arguments = ProcessInfo.processInfo.arguments
            if arguments.contains("-WatercolorDuoWells") { wellsOpen = true }
            if arguments.contains("-WatercolorShowSwatches") { tray = "pigment" }
            if arguments.contains("-WatercolorShowBrushes") { tray = "brush" }
            if arguments.contains("-WatercolorShowRing") { store.ringAnchor = CGPoint(x: 420, y: 480) }
            if arguments.contains("-WatercolorShowMoreInRapier") { showingUnavailableNotice = true }
            if arguments.contains("-WatercolorShowBrushText") { showingBrushText = true }
            if arguments.contains("-WatercolorShowTimelapse") { showingTimelapse = true }
            if arguments.contains("-WatercolorShowPalettes") { showingPalettes = true }
            #endif
        }
    }

    // MARK: The bar

    private var bar: some View {
        ViewThatFits(in: .horizontal) {
            studioBar(compact: false)
            studioBar(compact: true)
            studioBar(compact: true, stacked: true)
        }
        // One presenter outside the candidate layouts; its view measures the entire visible bar.
        .background {
            WatercolorMorePopoverPresenter(store: store, wellsSheet: wide ? nil : $showingWells,
                                           feedbackSheet: $showingFeedback, presentation: morePresentation)
                .allowsHitTesting(false)
        }
        .alert(
            store.pendingConfirm?.title ?? "",
            isPresented: confirmPresented,
            presenting: store.pendingConfirm
        ) { confirm in
            Button(confirm.confirmLabel, role: confirm.destructive ? .destructive : nil) {
                finishConfirm(confirm, accepted: .bool(true))
            }
            if let secondary = confirm.secondaryLabel, !secondary.isEmpty {
                Button(secondary) {
                    finishConfirm(confirm, accepted: .string("secondary"))
                }
            }
            if let third = confirm.thirdLabel, !third.isEmpty {
                Button(third) {
                    finishConfirm(confirm, accepted: .string("third"))
                }
            }
            Button("Cancel", role: .cancel) {
                finishConfirm(confirm, accepted: .bool(false))
            }
        } message: { confirm in
            if !confirm.message.isEmpty {
                Text(confirm.message)
            }
        }
        .nativeHitRegion()
        .padding(.horizontal, 8)
    }

    private var confirmPresented: Binding<Bool> {
        Binding(
            get: {
                guard let confirm = store.pendingConfirm else { return false }
                return !resolvedConfirmIds.contains(confirm.requestId)
            },
            set: { shown in
                if !shown, let confirm = store.pendingConfirm, !resolvedConfirmIds.contains(confirm.requestId) {
                    finishConfirm(confirm, accepted: .bool(false))
                }
            }
        )
    }

    private func finishConfirm(_ confirm: WatercolorConfirmRequest, accepted: ControlValue) {
        guard !resolvedConfirmIds.contains(confirm.requestId) else { return }
        resolvedConfirmIds.insert(confirm.requestId)
        Task {
            await store.resolveConfirm(requestId: confirm.requestId, accepted: accepted)
        }
    }

    private func studioBar(compact: Bool, stacked: Bool = false) -> some View {
        // A narrow iPad window can be smaller than an iPhone: preserve full touch targets in two rows there.
        let layout = stacked ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: compact ? 6 : 10))
        let drawTool = store.activeDrawTool
        return GlassEffectContainer(spacing: 10) {
            layout {
                leadingToolCapsule(drawTool: drawTool, compact: compact)
                    .padding(.horizontal, compact ? 4 : 6)
                    .glassEffect(studioGlass(interactive: true), in: .capsule)

                HStack(spacing: compact ? 6 : 10) {
                    HStack(spacing: compact ? 0 : 2) {
                        action("undo", id: "wc-undo")
                        action("redo", id: "wc-redo")
                        if drawTool == "water" || drawTool == "paint" {
                            action("set", id: "wc-set")
                        }
                    }
                    .padding(.horizontal, compact ? 4 : 6)
                    .glassEffect(studioGlass(interactive: true), in: .capsule)

                    if wide, drawTool == "water", store.control(id: "well") != nil {
                        let wellsShown = docksWellsAlongsidePaper ? wellsOpen : showingWells
                        Button {
                            if docksWellsAlongsidePaper {
                                wellsOpen.toggle()
                            } else {
                                showingWells = true
                            }
                        } label: {
                            Image(systemName: "circle.grid.2x1")
                                .symbolVariant(wellsShown ? .fill : .none)
                                .font(.system(size: 17, weight: .medium))
                                .frame(width: 44, height: 44)
                        }
                        .accessibilityLabel(wellsShown ? "Hide Mixing Wells" : "Show Mixing Wells")
                        .accessibilityHint("Shows or hides your mixing wells")
                        .accessibilityIdentifier("wc-wells-toggle")
                        .accessibilityShowsLargeContentViewer {
                            Label(wellsShown ? "Hide Mixing Wells" : "Show Mixing Wells", systemImage: "circle.grid.2x1")
                        }
                        .glassEffect(studioGlass(interactive: true), in: .circle)
                    }

                    WatercolorMoreMenu(presentation: morePresentation)
                        .glassEffect(studioGlass(interactive: true), in: .circle)
                }
            }
        }
        .fixedSize()
        .foregroundStyle(.primary)
        .sensoryFeedback(.selection, trigger: tray)
    }

    @ViewBuilder
    private func leadingToolCapsule(drawTool: String, compact: Bool) -> some View {
        let drawInkColor = NativeSwatchColor.color(fromHex: store.state?.stringValue(for: "drawInk") ?? "#1c1c1e")
        switch drawTool {
        case "water":
            HStack(spacing: compact ? 0 : 2) {
                if let brush = store.control(id: "brush") {
                    Button { toggle("brush") } label: {
                        WatercolorBrushIcon(option: selected(brush), fallback: brush.symbol, size: 22)
                            .frame(width: 44, height: 44)
                    }
                    .accessibilityLabel(selected(brush)?.label ?? brush.label)
                    .accessibilityHint("Opens or closes the brush tray")
                    .accessibilityIdentifier("wc-brush")
                    .accessibilityShowsLargeContentViewer {
                        Label(selected(brush)?.label ?? brush.label, systemImage: brush.symbol ?? "paintbrush.pointed")
                    }
                }
                if let pigment = store.control(id: "pigment") {
                    Button { toggle("pigment") } label: {
                        Circle()
                            .fill(brushColor)
                            .frame(width: 26, height: 26)
                            .overlay(Circle().strokeBorder(.white.opacity(0.9), lineWidth: 2))
                            .shadow(color: .black.opacity(0.15), radius: 2, y: 1)
                            .frame(width: 44, height: 44)
                    }
                    .accessibilityLabel(selected(pigment)?.label ?? pigment.label)
                    .accessibilityHint("Opens or closes the pigment tray")
                    .accessibilityIdentifier("wc-color")
                    .accessibilityShowsLargeContentViewer {
                        Label(selected(pigment)?.label ?? pigment.label, systemImage: pigment.symbol ?? "paintpalette")
                    }
                }
                if store.control(id: "size") != nil {
                    WatercolorSizeWaterPill(store: store, color: brushColor, compact: compact) { showingExact = true }
                }
            }
        case "brush":
            let mode = store.state?.stringValue(for: "penMode") ?? "brush"
            let nib = Int((store.state?.doubleValue(for: "drawNib") ?? 9).rounded())
            HStack(spacing: compact ? 2 : 4) {
                Button {
                    Task { await store.invoke("pen.mode", .string(mode == "pen" ? "brush" : "pen")) }
                } label: {
                    Text(mode == "pen" ? "Line" : "Ink")
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 10)
                        .frame(height: 44)
                }
                .accessibilityLabel("Pen mode: \(mode == "pen" ? "Line" : "Ink")")
                .accessibilityHint("Switches between Ink and Line")
                .accessibilityIdentifier("wc-pen-mode")

                drawColorButton(color: drawInkColor)

                Button { showingDrawToolSheet = true } label: {
                    Text("\(nib) pt")
                        .font(.caption.weight(.semibold).monospacedDigit())
                        .padding(.horizontal, 10)
                        .frame(height: 44)
                }
                .accessibilityLabel("Pen width \(nib) points")
                .accessibilityHint("Opens pen width and smoothing settings")
                .accessibilityIdentifier("wc-draw-size")
            }
        case "paint":
            let paintSize = Int((store.state?.doubleValue(for: "paintSize") ?? 50).rounded())
            HStack(spacing: compact ? 2 : 4) {
                Button { toggle("paintBrushes") } label: {
                    Image(systemName: "paintbrush.pointed")
                        .font(.system(size: 17, weight: .medium))
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel("Raster brushes")
                .accessibilityHint("Opens or closes the brush tray")
                .accessibilityIdentifier("wc-paint-brush")
                .accessibilityShowsLargeContentViewer {
                    Label("Raster brushes", systemImage: "paintbrush.pointed")
                }

                drawColorButton(color: drawInkColor)

                Button { showingDrawToolSheet = true } label: {
                    Text("\(paintSize)")
                        .font(.caption.weight(.semibold).monospacedDigit())
                        .padding(.horizontal, 10)
                        .frame(height: 44)
                }
                .accessibilityLabel("Brush size \(paintSize)")
                .accessibilityHint("Opens size, angle, and paint load settings")
                .accessibilityIdentifier("wc-paint-controls")
            }
        case "shape":
            let kind = store.state?.stringValue(for: "shapeKind") ?? "rect"
            let symbol = WatercolorShapeKindTray.shapeKinds.first(where: { $0.id == kind })?.symbol ?? "square.on.circle"
            HStack(spacing: compact ? 2 : 4) {
                Button { toggle("shapeKinds") } label: {
                    Image(systemName: symbol)
                        .font(.system(size: 17, weight: .medium))
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel("Shape kind")
                .accessibilityHint("Opens or closes the shape tray")
                .accessibilityIdentifier("wc-shape-kind")
                .accessibilityShowsLargeContentViewer {
                    Label("Shape kind", systemImage: symbol)
                }

                drawColorButton(color: drawInkColor)

                Button { showingDrawToolSheet = true } label: {
                    Image(systemName: "slider.horizontal.3")
                        .font(.system(size: 17, weight: .medium))
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel("Shape options")
                .accessibilityHint("Opens stroke width and snapping options")
                .accessibilityIdentifier("wc-shape-options")
                .accessibilityShowsLargeContentViewer {
                    Label("Shape options", systemImage: "slider.horizontal.3")
                }
            }
        case "text":
            HStack(spacing: compact ? 2 : 4) {
                Button { showingNewText = true } label: {
                    Image(systemName: "plus")
                        .font(.system(size: 17, weight: .semibold))
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel("Add text")
                .accessibilityHint("Places new text on the painting")
                .accessibilityIdentifier("wc-text-add")
                .accessibilityShowsLargeContentViewer {
                    Label("Add text", systemImage: "plus")
                }

                drawColorButton(color: drawInkColor)

                Button { showingDrawToolSheet = true } label: {
                    Image(systemName: "textformat.size")
                        .font(.system(size: 17, weight: .medium))
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel("Text style")
                .accessibilityHint("Opens font, size, and alignment settings")
                .accessibilityIdentifier("wc-text-style")
                .accessibilityShowsLargeContentViewer {
                    Label("Text style", systemImage: "textformat.size")
                }
            }
        case "erase":
            let nib = Int((store.state?.doubleValue(for: "drawNib") ?? 9).rounded())
            Button { showingDrawToolSheet = true } label: {
                HStack(spacing: 6) {
                    Image(systemName: "eraser")
                        .font(.system(size: 16, weight: .medium))
                    Text("\(nib) pt")
                        .font(.caption.weight(.semibold).monospacedDigit())
                }
                .padding(.horizontal, 12)
                .frame(height: 44)
            }
            .accessibilityLabel("Eraser settings")
            .accessibilityHint("Opens eraser size and edge settings")
            .accessibilityIdentifier("wc-erase-controls")
        case "select":
            HStack(spacing: compact ? 2 : 4) {
                Button {
                    if store.selectionInfo != nil {
                        Task { await store.invoke("selection.clear") }
                    } else {
                        Task { await store.invoke("selection.selectAll") }
                    }
                } label: {
                    Text(store.selectionInfo != nil ? "Deselect" : "Select All")
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 10)
                        .frame(height: 44)
                }
                .accessibilityHint(store.selectionInfo != nil ? "Clears the active selection" : "Selects every shape and stroke")
                .accessibilityIdentifier("wc-select-toggle-all")

                Button { showingDrawToolSheet = true } label: {
                    Image(systemName: "slider.horizontal.3")
                        .font(.system(size: 17, weight: .medium))
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel("Select options")
                .accessibilityHint("Opens snapping, select all, and unlock options")
                .accessibilityIdentifier("wc-select-options")
                .accessibilityShowsLargeContentViewer {
                    Label("Select options", systemImage: "slider.horizontal.3")
                }
            }
        case "effects":
            let type = store.state?.stringValue(for: "effectType") ?? "copier"
            let label = type == "refraction" ? "Refracted" : (type == "liquid" ? "Liquid" : "Copy")
            Button { showingDrawToolSheet = true } label: {
                HStack(spacing: 6) {
                    Image(systemName: "sparkles")
                        .font(.system(size: 16, weight: .medium))
                    Text(label)
                        .font(.caption.weight(.semibold))
                }
                .padding(.horizontal, 12)
                .frame(height: 44)
            }
            .accessibilityLabel("Effects settings")
            .accessibilityHint("Opens canvas effect type and strength")
            .accessibilityIdentifier("wc-effects-controls")
        default:
            Button { showingDrawToolSheet = true } label: {
                Image(systemName: "slider.horizontal.3")
                    .font(.system(size: 17, weight: .medium))
                    .frame(width: 44, height: 44)
            }
            .accessibilityLabel("Tool options")
            .accessibilityHint("Opens settings for the active tool")
        }
    }

    private func drawColorButton(color: Color) -> some View {
        Button { toggle("drawColor") } label: {
            Circle()
                .fill(color)
                .frame(width: 24, height: 24)
                .overlay(Circle().strokeBorder(.white.opacity(0.9), lineWidth: 2))
                .shadow(color: .black.opacity(0.15), radius: 2, y: 1)
                .frame(width: 44, height: 44)
        }
        .accessibilityLabel("Color")
        .accessibilityHint("Opens or closes the color tray")
        .accessibilityIdentifier("wc-draw-color")
        .accessibilityShowsLargeContentViewer {
            Label("Color", systemImage: "paintpalette")
        }
    }

    private func action(_ id: String, id identifier: String) -> some View {
        let control = store.control(id: id)
        return Button { run(id) } label: {
            Image(systemName: control?.symbol ?? "circle")
                .font(.system(size: 17, weight: .medium))
                .frame(width: 44, height: 44)
        }
        .disabled(control.map { !store.isActionInteractive($0) } ?? true)
        .accessibilityLabel(control?.label ?? id)
        .accessibilityHint(Self.actionAccessibilityHint(for: id, fallbackLabel: control?.label))
        .accessibilityIdentifier(identifier)
        .accessibilityShowsLargeContentViewer {
            Label(control?.label ?? id, systemImage: control?.symbol ?? "circle")
        }
    }

    // MARK: Trays

    nonisolated static func actionAccessibilityHint(for id: String, fallbackLabel: String?) -> String {
        switch id {
        case "undo":
            return "Undoes the last change"
        case "redo":
            return "Redoes the last undone change"
        case "set":
            return "Dries and commits wet paint to the paper"
        default:
            return "Runs \(fallbackLabel ?? id)"
        }
    }

    static func shouldDismissTray(trayId: String, afterChoosing option: ControlOptionDescriptor) -> Bool {
        trayId != "pigment" && !option.isUnavailable
    }

    @ViewBuilder private var trayView: some View {
        if let id = tray {
            if id == "drawColor" {
                WatercolorDrawColorTray(store: store)
                    .transition(arriving(.move(edge: .bottom).combined(with: .opacity)))
            } else if id == "shapeKinds" {
                WatercolorShapeKindTray(store: store) { tray = nil }
                    .transition(arriving(.move(edge: .bottom).combined(with: .opacity)))
            } else if id == "paintBrushes" {
                WatercolorPaintBrushTray(
                    store: store,
                    onOpenAngleDial: {
                        tray = nil
                        showingAngleDial = true
                    },
                    onChoose: { tray = nil }
                )
                .transition(arriving(.move(edge: .bottom).combined(with: .opacity)))
            } else if let control = store.control(id: id) {
                let options = store.options(for: control)
                let current = store.selectedOptionId(for: control)
                Group {
                    if id == "pigment" {
                        WatercolorSwatchTray(options: options, selected: current) { option in choose(id, option) }
                    } else {
                        WatercolorBrushTray(
                            store: store,
                            options: options,
                            selected: current,
                            fallback: control.symbol,
                            onOpenAngleDial: {
                                tray = nil
                                showingAngleDial = true
                            }
                        ) { option in
                            choose(id, option)
                            if Self.shouldDismissTray(trayId: id, afterChoosing: option) {
                                tray = nil
                            }
                        }
                    }
                }
                .transition(arriving(.move(edge: .bottom).combined(with: .opacity)))
            }
        }
    }

    // MARK: Helpers

    private var brushColor: Color {
        if let hex = store.state?.stringValue(for: "pigmentHex"), !hex.isEmpty { return NativeSwatchColor.color(fromHex: hex) }
        guard let pigment = store.control(id: "pigment") else { return .secondary }
        return NativeSwatchColor.color(fromHex: selected(pigment)?.swatch?.srgb)
    }

    private func selected(_ control: ControlDescriptor) -> ControlOptionDescriptor? {
        let id = store.selectedOptionId(for: control)
        return store.options(for: control).first { $0.id == id }
    }

    private func toggle(_ id: String) {
        tray = tray == id ? nil : id
    }

    /// Reduce Motion: a short fade in place of every spring and slide.
    private func motion(_ duration: Double, _ bounce: Double) -> Animation {
        reduceMotion ? .easeOut(duration: 0.2) : .spring(duration: duration, bounce: bounce)
    }

    private func arriving(_ transition: AnyTransition) -> AnyTransition {
        reduceMotion ? .opacity : transition
    }

    private func choose(_ id: String, _ option: ControlOptionDescriptor) {
        if !option.isUnavailable {
            hideUnavailableNotice()
        }
        Task { await store.invoke(id, .string(option.id)) }
    }

    private func run(_ id: String, value: ControlValue? = nil) {
        Task { await store.invoke(id, value) }
    }

    private func remember(_ id: String) {
        recent.removeAll { $0 == id }
        recent.insert(id, at: 0)
        if recent.count > 5 { recent.removeLast(recent.count - 5) }
    }

    private func showUnavailableNotice() {
        unavailableNotice += 1
        let shown = unavailableNotice
        showingUnavailableNotice = true
        Task {
            try? await Task.sleep(for: ControlStore.unavailableNoticeDuration)
            if shown == unavailableNotice { showingUnavailableNotice = false }
        }
    }

    private func hideUnavailableNotice() {
        unavailableNotice += 1
        showingUnavailableNotice = false
    }

    private func importerContentTypes(for mode: StudioImportKind?) -> [UTType] {
        var types: [UTType] = mode == .brushTip ? [.json, .image] : [.image, .svg]
        if let jxl = UTType("org.jpeg.jpeg-xl") ?? UTType(filenameExtension: "jxl"), !types.contains(jxl) {
            types.append(jxl)
        }
        return types
    }

    private func handleImportedFile(_ result: Result<[URL], Error>, mode: StudioImportKind?) {
        guard let mode else { return }
        let url: URL
        switch result {
        case .failure(let error):
            if (error as NSError).code == NSUserCancelledError {
                return
            }
            store.postLocalNotice(WatercolorDocuments.plainOpenErrorMessage(for: error))
            return
        case .success(let urls):
            guard let first = urls.first else { return }
            url = first
        }

        activeImportTask?.cancel()
        let importMode: WatercolorStudioImportMode = mode == .brushTip ? .brushTip : .canvasImage
        let progressLabel = importMode == .brushTip ? "Importing brush…" : "Importing picture…"
        let storeRef = store

        let task = Task { @MainActor in
            let bgGuard = StudioImportBackgroundGuard()
            let worker = Task.detached(priority: .userInitiated) {
                try WatercolorImageAdmission.prepareStudioImport(from: url, mode: importMode)
            }
            bgGuard.begin {
                worker.cancel()
            }
            storeRef.setLocalProgress(
                WatercolorProgressState(label: progressLabel, fraction: nil, cancellable: true),
                onCancel: { worker.cancel() }
            )
            defer {
                storeRef.setLocalProgress(nil)
                bgGuard.endIfNeeded()
            }

            do {
                let prepared = try await worker.value
                try Task.checkCancellation()
                let payload: [String: Any] = [
                    "name": prepared.name,
                    "mime": prepared.mime,
                    "base64": prepared.data.base64EncodedString(),
                ]
                guard let jsonData = try? JSONSerialization.data(withJSONObject: payload),
                      let jsonString = String(data: jsonData, encoding: .utf8) else {
                    storeRef.postLocalNotice("Watercolor could not open that file.")
                    return
                }
                let command = importMode == .brushTip ? "brush.add" : "canvas.addImage"
                let invokeRes = await storeRef.invoke(command, .string(jsonString))
                if !invokeRes.ok,
                   invokeRes.reason != "cancelled",
                   invokeRes.reason != "reloaded" {
                    storeRef.postLocalNotice("Watercolor could not add that file to the painting.")
                }
            } catch is CancellationError {
                if bgGuard.didExpire {
                    storeRef.postLocalNotice(WatercolorImageAdmission.backgroundInterruptedMessage)
                }
            } catch {
                if bgGuard.didExpire {
                    storeRef.postLocalNotice(WatercolorImageAdmission.backgroundInterruptedMessage)
                } else {
                    storeRef.postLocalNotice(WatercolorDocuments.plainOpenErrorMessage(for: error))
                }
            }
        }
        activeImportTask = task
    }
}

// MARK: - Document menu (the painting's name, as Files and Pages show it)

@available(iOS 26.0, *)
struct WatercolorDocumentMenu: View {
    var store: ControlStore
    var timelapseSheet: Binding<Bool>? = nil
    var compact: Bool = false
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.watercolorCanvasDark) private var canvasDark

    var body: some View {
        let file = store.controls(inGroup: "file")
        if !file.isEmpty {
            let busy = store.state?.busy == true
            Menu {
                ForEach(file.filter { $0.id != "new" && $0.id != "open" }) { control in
                    Button(control.label, systemImage: control.symbol ?? "circle") {
                        if control.id == "timelapse", let timelapseSheet {
                            timelapseSheet.wrappedValue = true
                        } else {
                            run(control.id)
                        }
                    }
                    .disabled(!store.isActionInteractive(control))
                    .accessibilityIdentifier("wc-doc-option-\(control.id)")
                }
                Divider()
                ForEach(file.filter { $0.id == "new" || $0.id == "open" }) { control in
                    Button(control.label, systemImage: control.symbol ?? "circle") { run(control.id) }
                        .disabled(!store.isActionInteractive(control))
                        .accessibilityIdentifier("wc-doc-option-\(control.id)")
                }
                Divider()
                Menu("Advanced", systemImage: "ellipsis.circle") {
                    Button("Save As…", systemImage: "square.and.arrow.down.on.square") {
                        run("saveAs")
                    }
                    .disabled(busy)
                    .accessibilityIdentifier("wc-doc-option-saveAs")

                    Menu("Save a copy", systemImage: "doc.on.doc") {
                        Button("JPEG XL", systemImage: "sparkles.rectangle.stack") {
                            run("export", value: .string("jxl"))
                        }
                        .accessibilityIdentifier("wc-doc-export-jxl")
                        Button("PNG", systemImage: "photo") {
                            run("export", value: .string("png"))
                        }
                        .accessibilityIdentifier("wc-doc-export-png")
                        Button("Layers", systemImage: "square.3.layers.3d") {
                            run("export", value: .string("ora"))
                        }
                        .accessibilityIdentifier("wc-doc-export-ora")
                    }
                    .disabled(busy)

                    Menu("Share format", systemImage: "square.and.arrow.up") {
                        Button("PNG", systemImage: "photo") {
                            run("share", value: .string("png"))
                        }
                        .accessibilityIdentifier("wc-doc-share-png")
                        Button("JPEG XL", systemImage: "sparkles.rectangle.stack") {
                            run("share", value: .string("jxl"))
                        }
                        .accessibilityIdentifier("wc-doc-share-jxl")
                        Button("SVG", systemImage: "point.3.connected.trianglepath.dotted") {
                            run("share", value: .string("svg"))
                        }
                        .accessibilityIdentifier("wc-doc-share-svg")
                    }
                    .disabled(busy)

                    Button("Print…", systemImage: "printer") {
                        run("print")
                    }
                    .disabled(busy)
                    .accessibilityIdentifier("wc-doc-option-print")
                }
            } label: {
                HStack(spacing: 4) {
                    if compact {
                        Image(systemName: "doc")
                            .font(.subheadline.weight(.semibold))
                    } else {
                        Text(paintingName)
                            .lineLimit(1)
                    }
                    Image(systemName: "chevron.down")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(WatercolorStudioGlass.secondaryForeground(colorScheme: colorScheme, canvasDark: canvasDark))
                }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.primary)
            }
            .buttonStyle(.glass(WatercolorStudioGlass.glass(colorScheme: colorScheme, canvasDark: canvasDark)))
            .accessibilityLabel(paintingName)
            .accessibilityHint("Opens Save, Open, Share, Time-lapse, and Print")
            .accessibilityIdentifier("wc-document")
            .accessibilityShowsLargeContentViewer {
                Label(paintingName, systemImage: "doc")
            }
        }
    }

    private func run(_ id: String, value: ControlValue? = nil) {
        Task { await store.invoke(id, value) }
    }

    /// The painting's own name, without .svg. Until it has one (the page's document is a note), it is a painting.
    private var paintingName: String {
        let name = store.state?.document.name ?? ""
        guard name.lowercased().hasSuffix(".svg") else { return "Painting" }
        let base = String(name.dropLast(4))
        return base.isEmpty ? "Painting" : base
    }
}

// MARK: - More: Clear at the top, Feedback next, painting controls nearest the bar

@available(iOS 26.0, *)
@MainActor
private final class WatercolorMorePresentation {
    weak var controller: WatercolorMorePopoverController?

    func toggle() { controller?.toggleMore() }
}

@available(iOS 26.0, *)
private struct WatercolorMoreMenu: View {
    let presentation: WatercolorMorePresentation

    var body: some View {
        Button { presentation.toggle() } label: {
            Image(systemName: "ellipsis")
                .font(.system(size: 17, weight: .semibold))
                .frame(width: 44, height: 44)
        }
        .accessibilityLabel("More")
        .accessibilityHint("Opens Clear, Feedback, and studio controls")
        .accessibilityIdentifier("wc-more")
        .accessibilityShowsLargeContentViewer {
            Label("More", systemImage: "ellipsis")
        }
    }
}

/// This background view is the whole bar, including both rows when the window is narrow.
@available(iOS 26.0, *)
private struct WatercolorMorePopoverPresenter: UIViewControllerRepresentable {
    var store: ControlStore
    var wellsSheet: Binding<Bool>?
    var feedbackSheet: Binding<Bool>
    let presentation: WatercolorMorePresentation

    func makeUIViewController(context: Context) -> WatercolorMorePopoverController {
        let controller = WatercolorMorePopoverController(store: store, wellsSheet: wellsSheet, feedbackSheet: feedbackSheet)
        presentation.controller = controller
        return controller
    }

    func updateUIViewController(_ controller: WatercolorMorePopoverController, context: Context) {
        controller.wellsSheet = wellsSheet
        controller.feedbackSheet = feedbackSheet
        controller.updatePopoverSize()
    }

    static func dismantleUIViewController(_ controller: WatercolorMorePopoverController, coordinator: ()) {
        controller.closeMore(animated: false)
    }
}

@available(iOS 26.0, *)
private final class WatercolorMoreHostingController: UIHostingController<WatercolorMoreContents> {
    var onEscape: (() -> Void)?

    override func accessibilityPerformEscape() -> Bool {
        onEscape?()
        return true
    }
}

@available(iOS 26.0, *)
private final class WatercolorMorePopoverController: UIViewController, UIPopoverPresentationControllerDelegate {
    let store: ControlStore
    var wellsSheet: Binding<Bool>?
    var feedbackSheet: Binding<Bool>
    private var menuController: WatercolorMoreHostingController?
    private var isClosing = false

    init(store: ControlStore, wellsSheet: Binding<Bool>?, feedbackSheet: Binding<Bool>) {
        self.store = store
        self.wellsSheet = wellsSheet
        self.feedbackSheet = feedbackSheet
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func loadView() {
        let anchor = UIView()
        anchor.backgroundColor = .clear
        anchor.isUserInteractionEnabled = false
        view = anchor
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: Self, _) in
            self.updatePopoverAppearance()
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        updatePopoverSize()
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        updatePopoverSize()
    }

    override func viewWillTransition(to size: CGSize, with coordinator: any UIViewControllerTransitionCoordinator) {
        super.viewWillTransition(to: size, with: coordinator)
        coordinator.animate(alongsideTransition: { [weak self] _ in
            self?.updatePopoverSize()
        }, completion: { [weak self] _ in
            self?.updatePopoverSize()
        })
    }

    func toggleMore() {
        if menuController != nil {
            closeMore()
            return
        }
        guard view.window != nil, view.bounds.width > 0, view.bounds.height > 0 else { return }
        let contents = WatercolorMoreContents(store: store, wellsSheet: wellsSheet, feedbackSheet: feedbackSheet) { [weak self] action in
            self?.closeMore(then: action)
        }
        let menu = WatercolorMoreHostingController(rootView: contents)
        menu.onEscape = { [weak self] in self?.closeMore() }
        menu.modalPresentationStyle = .popover
        menu.view.backgroundColor = .clear
        guard let popover = menu.popoverPresentationController else { return }
        popover.delegate = self
        popover.sourceView = view
        // The More column at the bar's full height: the arrow points at the button, the surface stays above the bar.
        popover.sourceRect = moreRect()
        popover.canOverlapSourceViewRect = false
        popover.permittedArrowDirections = .down
        popover.passthroughViews = nil
        menuController = menu
        updatePopoverAppearance()
        updatePopoverSize()
        present(menu, animated: true)
    }

    private func updatePopoverAppearance() {
        guard let menu = menuController, let popover = menu.popoverPresentationController else { return }
        let isDark = traitCollection.userInterfaceStyle == .dark
        popover.backgroundColor = isDark ? .secondarySystemBackground : nil
    }

    func updatePopoverSize() {
        guard let menu = menuController, let window = viewIfLoaded?.window else { return }
        let targetRect = moreRect()
        if let popover = menu.popoverPresentationController, popover.sourceRect != targetRect {
            popover.sourceRect = targetRect
            popover.containerView?.setNeedsLayout()
        }
        let barFrame = view.convert(view.bounds, to: window)
        let safe = window.safeAreaInsets
        // Leave room for the system arrow. A shorter window shrinks the native List, which remains scrollable.
        let availableHeight = max(1, barFrame.minY - safe.top - 24)
        let availableWidth = max(1, window.bounds.width - safe.left - safe.right - 24)
        let rowCount = WatercolorMoreContents.rowCount(store: store, hasWells: wellsSheet != nil)
        let size = CGSize(width: min(320, availableWidth), height: min(CGFloat(rowCount) * 44 + 24, availableHeight))
        if menu.preferredContentSize != size { menu.preferredContentSize = size }
    }

    /// More is the trailing 44 points of the bar in all three bar layouts.
    private func moreRect() -> CGRect {
        let bar = view.bounds
        let width = min(44, bar.width)
        let rightToLeft = view.effectiveUserInterfaceLayoutDirection == .rightToLeft
        return CGRect(x: rightToLeft ? bar.minX : bar.maxX - width, y: bar.minY, width: width, height: bar.height)
    }

    func closeMore(animated: Bool = true, then action: (@MainActor () -> Void)? = nil) {
        guard let menu = menuController, !isClosing else { return }
        isClosing = true
        menu.dismiss(animated: animated) { [weak self] in
            guard let self else { return }
            if self.menuController === menu { self.menuController = nil }
            self.isClosing = false
            // The stable Studio owns the next sheet; start it only after the popover has left UIKit's presenter.
            action?()
        }
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        guard presentationController.presentedViewController === menuController else { return }
        menuController = nil
        isClosing = false
    }

    func popoverPresentationControllerDidDismissPopover(_ popoverPresentationController: UIPopoverPresentationController) {
        presentationControllerDidDismiss(popoverPresentationController)
    }

    func adaptivePresentationStyle(for controller: UIPresentationController, traitCollection: UITraitCollection) -> UIModalPresentationStyle {
        .none
    }

    func adaptivePresentationStyle(for controller: UIPresentationController) -> UIModalPresentationStyle {
        .none
    }
}

/// Registry controls on the system popover's own surface; child choices stay inside the same bounded presentation.
@available(iOS 26.0, *)
struct WatercolorMoreContents: View {
    var store: ControlStore
    var wellsSheet: Binding<Bool>?
    var feedbackSheet: Binding<Bool>
    let finish: (@escaping @MainActor () -> Void) -> Void
    @Environment(\.colorScheme) private var colorScheme
    private static let onBar: Set<String> = ["drawTool", "pigment", "brush", "well", "set"]
    private static let placedElsewhere: Set<String> = ["file", "history"]
    static let paintOrder: [String] = ["sample", "follow", "firm", "tool", "strength", "paper"]

    static func paintControls(_ store: ControlStore) -> [ControlDescriptor] {
        let items = (store.description?.controls ?? []).filter {
            !placedElsewhere.contains($0.group) && !onBar.contains($0.id) && $0.kind != .range
        }
        let rank = Dictionary(uniqueKeysWithValues: paintOrder.enumerated().map { ($1, $0) })
        return items.enumerated().sorted { lhs, rhs in
            let lRank = rank[lhs.element.id] ?? paintOrder.count
            let rRank = rank[rhs.element.id] ?? paintOrder.count
            return lRank != rRank ? lRank < rRank : lhs.offset < rhs.offset
        }.map(\.element)
    }

    static func orderedItemIdentifiers(store: ControlStore, hasWells: Bool) -> [String] {
        var ids: [String] = []
        let history = store.controls(inGroup: "history").filter { $0.id != "undo" && $0.id != "redo" }
        ids.append(contentsOf: history.map { "wc-more-item-\($0.id)" })
        ids.append("wc-more-item-feedback")
        ids.append(contentsOf: paintControls(store).map { "wc-more-item-\($0.id)" })
        if hasWells && store.control(id: "well") != nil {
            ids.append("wc-more-item-wells")
        }
        return ids
    }

    static func rowCount(store: ControlStore, hasWells: Bool) -> Int {
        orderedItemIdentifiers(store: store, hasWells: hasWells).count
    }

    var body: some View {
        let paint = Self.paintControls(store)
        let history = store.controls(inGroup: "history").filter { $0.id != "undo" && $0.id != "redo" }
        NavigationStack {
            List {
                if !history.isEmpty {
                    Section {
                        ForEach(history) { control in
                            Button(role: .destructive) { run(control.id) } label: {
                                row(control.label, symbol: control.symbol ?? "trash")
                            }
                            .foregroundStyle(.red)
                            .accessibilityHint("Clears the painting after confirmation")
                            .accessibilityIdentifier("wc-more-item-\(control.id)")
                        }
                    }
                    .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
                    .listRowBackground(Color.clear)
                }
                Section {
                    Button { finish { feedbackSheet.wrappedValue = true } } label: {
                        row("Feedback", symbol: "bubble.left")
                    }
                    .accessibilityHint("Opens a sheet to send a bug report or note")
                    .accessibilityIdentifier("wc-more-item-feedback")
                }
                .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
                .listRowBackground(Color.clear)
                Section {
                    ForEach(paint) { control in
                        paintRow(control)
                    }
                    if let wellsSheet, store.control(id: "well") != nil {
                        Button { finish { wellsSheet.wrappedValue = true } } label: {
                            row("Mixing Wells", symbol: "circle.grid.2x1")
                        }
                        .accessibilityHint("Opens the mixing wells")
                        .accessibilityIdentifier("wc-more-item-wells")
                    }
                }
                .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
                .listRowBackground(Color.clear)
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .contentMargins(.top, 8, for: .scrollContent)
            .scrollBounceBehavior(.basedOnSize)
            .environment(\.defaultMinListRowHeight, 44)
            .toolbar(.hidden, for: .navigationBar)
        }
        .background(colorScheme == .dark ? AnyShapeStyle(Material.ultraThickMaterial) : AnyShapeStyle(Color.clear))
        .tint(.primary)
        .accessibilityAction(.escape) { finish {} }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-more-popover")
    }

    @ViewBuilder
    private func paintRow(_ control: ControlDescriptor) -> some View {
        switch control.kind {
        case .action:
            Button { run(control.id) } label: { row(control.label, symbol: control.symbol) }
                .disabled(!store.isActionInteractive(control))
                .accessibilityHint("Runs \(control.label)")
                .accessibilityIdentifier("wc-more-item-\(control.id)")
        case .choice:
            NavigationLink {
                choices(control)
            } label: {
                row(control.label, symbol: control.symbol)
            }
            .accessibilityHint("Opens \(control.label) options")
            .accessibilityIdentifier("wc-more-item-\(control.id)")
        case .toggle:
            if control.id == "follow" {
                let isFollow = store.boolValue(for: control)
                let deg = store.control(id: "angle").map { Int(store.rangeValue(for: $0).rounded()) } ?? 45
                NavigationLink {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 14) {
                            WatercolorAngleDial(store: store, dialSize: 96)
                        }
                        .padding(16)
                    }
                    .scrollContentBackground(.hidden)
                    .navigationTitle("Brush Angle")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar(.visible, for: .navigationBar)
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: control.symbol ?? "location.north.line").frame(width: 24)
                        Text("Brush angle")
                        Spacer(minLength: 0)
                        Text(isFollow ? "Follow" : "\(deg)°")
                            .font(.subheadline.monospacedDigit())
                            .foregroundStyle(.secondary)
                    }
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .accessibilityLabel("Brush angle")
                .accessibilityValue(isFollow ? "Follow" : "\(deg)°")
                .accessibilityHint("Opens the brush angle dial")
                .accessibilityIdentifier("wc-more-item-\(control.id)")
            } else {
                let on = store.boolValue(for: control)
                Button {
                    finish { Task { await store.invoke(control.id, .bool(!on)) } }
                } label: {
                    row(control.label, symbol: control.symbol, selected: on)
                }
                .accessibilityValue(on ? "On" : "Off")
                .accessibilityHint("Turns \(control.label) on or off")
                .accessibilityAddTraits(on ? .isSelected : [])
                .accessibilityIdentifier("wc-more-item-\(control.id)")
            }
        case .range:
            EmptyView()
        }
    }

    private func row(_ title: String, symbol: String?, selected: Bool = false) -> some View {
        HStack(spacing: 12) {
            Image(systemName: symbol ?? "circle").frame(width: 24)
            Text(title)
            Spacer(minLength: 0)
            if selected { Image(systemName: "checkmark") }
        }
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }

    private func choices(_ control: ControlDescriptor) -> some View {
        let current = store.selectedOptionId(for: control)
        return List(store.options(for: control)) { option in
            Button {
                finish { Task { await store.invoke(control.id, .string(option.id)) } }
            } label: {
                HStack {
                    Text(option.label)
                    Spacer(minLength: 0)
                    if option.id == current { Image(systemName: "checkmark") }
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .accessibilityHint(option.isUnavailable ? "Shows notice about additional options in Rapier" : "Chooses \(option.label)")
            .accessibilityAddTraits(option.id == current ? .isSelected : [])
            .accessibilityIdentifier("wc-more-option-\(control.id)-\(option.id)")
            .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
            .listRowBackground(Color.clear)
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-more-choices-\(control.id)")
        .navigationTitle(control.label)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
    }

    private func run(_ id: String) {
        finish { Task { await store.invoke(id) } }
    }
}

// MARK: - Size and water in one drag

/// One pill: drag sideways for size, up and down for water. A tap opens the exact values.
@available(iOS 26.0, *)
struct WatercolorSizeWaterPill: View {
    var store: ControlStore
    let color: Color
    var compact = false
    let onTap: () -> Void

    @State private var start: (size: Double, water: Double)?
    @State private var live: (size: Double, water: Double)?
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.watercolorCanvasDark) private var canvasDark

    var body: some View {
        let size = live?.size ?? fraction("size")
        let water = live?.water ?? fraction("water")
        HStack(spacing: compact ? 4 : 8) {
            ZStack {
                Circle().fill(color.opacity(0.18 + 0.6 * (1 - water)))
                Circle().strokeBorder(color.opacity(0.85), lineWidth: 1.5)
            }
            .frame(width: 8 + (compact ? 12 : 18) * size, height: 8 + (compact ? 12 : 18) * size)
            .frame(width: compact ? 20 : 26, height: compact ? 20 : 26)
            VStack(alignment: .leading, spacing: 0) {
                Text("\(display("size", size))")
                    .font(.system(size: 13, weight: .semibold).monospacedDigit())
                if live == nil, let strengthLabel = activeStrengthLabel {
                    Text(strengthLabel)
                        .font(.system(size: 11, weight: .medium))
                        .lineLimit(1)
                        .minimumScaleFactor(0.85)
                        .foregroundStyle(WatercolorStudioGlass.secondaryForeground(colorScheme: colorScheme, canvasDark: canvasDark))
                } else {
                    HStack(spacing: 2) {
                        Image(systemName: "drop.fill").font(.system(size: 9))
                        Text("\(Int((water * 100).rounded()))").font(.system(size: 11, weight: .medium).monospacedDigit())
                    }
                    .foregroundStyle(WatercolorStudioGlass.secondaryForeground(colorScheme: colorScheme, canvasDark: canvasDark))
                }
            }
            .frame(width: compact ? 38 : 44, alignment: .leading)
        }
        .padding(.horizontal, compact ? 4 : 8)
        .frame(height: 44)
        .contentShape(Rectangle())
        .hoverEffect(.highlight)
        .onTapGesture(perform: onTap)
        .gesture(
            DragGesture(minimumDistance: 6)
                .onChanged { value in
                    let from = start ?? (fraction("size"), fraction("water"))
                    if start == nil { start = from }
                    let nextSize = min(1, max(0, from.size + Double(value.translation.width) / 220))
                    let nextWater = min(1, max(0, from.water - Double(value.translation.height) / 160))
                    if let old = live, Int(old.size * 100) == Int(nextSize * 100), Int(old.water * 100) == Int(nextWater * 100) { return }
                    live = (nextSize, nextWater)
                    set("size", nextSize)
                    set("water", nextWater)
                }
                .onEnded { _ in
                    start = nil
                    live = nil
                }
        )
        // A tick for each step while dragging, none for letting go.
        .sensoryFeedback(.selection, trigger: live.map { Int($0.size * 10) * 100 + Int($0.water * 10) }) { _, step in step != nil }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Size \(display("size", size)), water \(Int((water * 100).rounded()))")
        .accessibilityHint("Drag sideways for size, up or down for water. Tap for exact values.")
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(named: "Increase size") { set("size", min(1, size + 0.1)) }
        .accessibilityAction(named: "Decrease size") { set("size", max(0, size - 0.1)) }
        .accessibilityAction(named: "More water") { set("water", min(1, water + 0.1)) }
        .accessibilityAction(named: "Less water") { set("water", max(0, water - 0.1)) }
        .accessibilityShowsLargeContentViewer {
            Label("Size \(display("size", size)), Water \(Int((water * 100).rounded()))", systemImage: "drop.fill")
        }
        .accessibilityIdentifier("wc-size")
    }

    private var activeStrengthLabel: String? {
        guard let control = store.control(id: "strength"),
              let activeId = store.state?.stringValue(for: "strength"),
              !activeId.isEmpty else {
            return nil
        }
        return store.options(for: control).first(where: { $0.id == activeId })?.label
    }

    private func range(_ id: String) -> (control: ControlDescriptor, low: Double, high: Double)? {
        guard let control = store.control(id: id) else { return nil }
        let low = control.min ?? 0, high = control.max ?? 1
        return high > low ? (control, low, high) : nil
    }

    private func fraction(_ id: String) -> Double {
        guard let r = range(id) else { return 0.5 }
        return (store.rangeValue(for: r.control) - r.low) / (r.high - r.low)
    }

    private func display(_ id: String, _ fraction: Double) -> Int {
        guard let r = range(id) else { return 0 }
        return Int((r.low + fraction * (r.high - r.low)).rounded())
    }

    private func set(_ id: String, _ fraction: Double) {
        guard let r = range(id) else { return }
        let step = r.control.step ?? 0.01
        let raw = r.low + fraction * (r.high - r.low)
        let value = (raw / step).rounded() * step
        Task { await store.invoke(id, .number(value)) }
    }
}

/// The exact values on a tap: every range the page has, as its own sliders, and the hand's strength.
@available(iOS 26.0, *)
struct WatercolorExactValues: View {
    var store: ControlStore
    var onStartFindMix: () -> Void = {}
    var onOpenPalettes: () -> Void = {}
    var onStartResize: () -> Void = {}
    var onImportBrush: () -> Void = {}
    var onImportPicture: () -> Void = {}
    @State private var detent: PresentationDetent = .medium
    @Environment(\.dismiss) private var dismiss
    @Environment(\.verticalSizeClass) private var verticalSizeClass

    private static let primaryRangeIds: Set<String> = ["size"]
    private static let excludedAdvancedRangeIds: Set<String> = ["size", "angle"]
    private static let advancedWaterOrder: [String] = ["water", "load", "flow", "bleed", "edge", "granulation", "dry"]

    static func primaryRangeControlIds(in store: ControlStore) -> [String] {
        (store.description?.controls ?? [])
            .filter { $0.kind == .range && primaryRangeIds.contains($0.id) }
            .map(\.id)
    }

    static func advancedRangeControls(in store: ControlStore) -> [ControlDescriptor] {
        let items = (store.description?.controls ?? [])
            .filter { $0.kind == .range && !excludedAdvancedRangeIds.contains($0.id) }
        let rank = Dictionary(uniqueKeysWithValues: advancedWaterOrder.enumerated().map { ($1, $0) })
        return items.enumerated().sorted { lhs, rhs in
            let lRank = rank[lhs.element.id] ?? advancedWaterOrder.count
            let rRank = rank[rhs.element.id] ?? advancedWaterOrder.count
            return lRank != rRank ? lRank < rRank : lhs.offset < rhs.offset
        }.map(\.element)
    }

    var body: some View {
        let allRanges = (store.description?.controls ?? []).filter { $0.kind == .range }
        let primaryRanges = allRanges.filter { Self.primaryRangeIds.contains($0.id) }
        let advancedRanges = Self.advancedRangeControls(in: store)

        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    // Four water strength presets up front (Tea, Milk, Cream, Butter), matching the website.
                    if let strength = store.control(id: "strength") {
                        let options = store.options(for: strength)
                        let currentStrength = store.state?.stringValue(for: "strength") ?? ""
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Water")
                                .font(.subheadline.weight(.medium))
                            HStack(spacing: 8) {
                                ForEach(options) { option in
                                    let chosen = currentStrength == option.id
                                    let opacity = presetOpacity(for: option.id)
                                    Button {
                                        Task { await store.invoke(strength.id, .string(option.id)) }
                                    } label: {
                                        VStack(spacing: 4) {
                                            Circle()
                                                .fill(Color.accentColor.opacity(opacity))
                                                .overlay(
                                                    Circle().strokeBorder(
                                                        chosen ? Color.accentColor : Color.primary.opacity(0.22),
                                                        lineWidth: chosen ? 1.75 : 1
                                                    )
                                                )
                                                .frame(width: 14, height: 14)
                                            Text(option.label)
                                                .font(.subheadline.weight(chosen ? .semibold : .regular))
                                                .lineLimit(1)
                                                .minimumScaleFactor(0.85)
                                        }
                                        .frame(maxWidth: .infinity)
                                        .padding(.vertical, 10)
                                        .background(
                                            chosen ? Color.accentColor.opacity(0.16) : Color.primary.opacity(0.05),
                                            in: .rect(cornerRadius: 14)
                                        )
                                        .overlay(
                                            RoundedRectangle(cornerRadius: 14)
                                                .strokeBorder(chosen ? Color.accentColor.opacity(0.65) : .clear, lineWidth: 1.25)
                                        )
                                        .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)
                                    .hoverEffect(.highlight)
                                    .accessibilityLabel(option.label)
                                    .accessibilityHint("Sets water strength to \(option.label)")
                                    .accessibilityAddTraits(chosen ? .isSelected : [])
                                    .accessibilityIdentifier("wc-strength-\(option.id)")
                                }
                            }
                            .accessibilityElement(children: .contain)
                            .accessibilityIdentifier("wc-exact-strength")
                        }
                    }

                    ForEach(primaryRanges) { control in
                        let low = control.min ?? 0, high = max(control.max ?? 1, low + 0.0001)
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Text(control.label).font(.subheadline.weight(.medium))
                                Spacer()
                                Text(shown(control))
                                    .font(.subheadline.monospacedDigit())
                                    .foregroundStyle(.secondary)
                            }
                            Slider(value: Binding(
                                get: { store.rangeValue(for: control) },
                                set: { value in Task { await store.invoke(control.id, .number(value)) } }
                            ), in: low...high, step: control.step ?? 0.01)
                            .accessibilityLabel(control.label)
                            .accessibilityValue(shown(control))
                            .accessibilityHint("Adjusts \(control.label.lowercased())")
                            .accessibilityIdentifier("wc-exact-\(control.id)")
                        }
                    }

                    if store.control(id: "angle") != nil || store.control(id: "follow") != nil {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Brush angle")
                                .font(.subheadline.weight(.medium))
                            WatercolorAngleDial(store: store)
                        }
                    }

                    Divider()

                    WatercolorAdvancedSection(
                        store: store,
                        washRanges: advancedRanges,
                        formatRangeValue: shown,
                        onStartFindMix: onStartFindMix,
                        onOpenPalettes: onOpenPalettes,
                        onStartResize: onStartResize,
                        onImportBrush: onImportBrush,
                        onImportPicture: onImportPicture,
                        onExpandedChange: { open in if open { detent = .large } }
                    )
                }
                .padding(.horizontal, 22)
                .padding(.vertical, 16)
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("wc-exact")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                        .accessibilityHint("Closes exact values")
                        .accessibilityIdentifier("wc-exact-close")
                }
            }
            // Only where the sheet has no grabber: a phone on its side.
            .toolbar(verticalSizeClass == .compact ? .visible : .hidden, for: .navigationBar)
        }
        .presentationDetents([.medium, .large], selection: $detent)
        .watercolorPresentationSurface()
    }

    private func presetOpacity(for id: String) -> Double {
        switch id {
        case "tea": return 0.22
        case "milk": return 0.45
        case "cream": return 0.72
        case "butter": return 0.96
        default: return 0.55
        }
    }

    static func formattedRange(_ value: Double, max: Double?, unit rawUnit: String?) -> String {
        let raw = rawUnit ?? ""
        let unit = raw == "deg" ? "°" : (raw.isEmpty ? "" : " " + raw)
        if (max ?? 1) <= 1 { return "\(Int((value * 100).rounded()))" + unit }
        return "\(Int(value.rounded()))" + unit
    }

    private func shown(_ control: ControlDescriptor) -> String {
        Self.formattedRange(store.rangeValue(for: control), max: control.max, unit: control.unit)
    }
}

// MARK: - Rounded swatches (Lab A)

@available(iOS 26.0, *)
struct WatercolorSwatchTray: View {
    let options: [ControlOptionDescriptor]
    let selected: String
    let onChoose: (ControlOptionDescriptor) -> Void
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.watercolorCanvasDark) private var canvasDark

    var body: some View {
        ViewThatFits(in: .horizontal) {
            grid.fixedSize(horizontal: true, vertical: false)
            ScrollView(.horizontal, showsIndicators: false) { grid }
        }
        .frame(height: 114)
        .glassEffect(WatercolorStudioGlass.glass(colorScheme: colorScheme, canvasDark: canvasDark), in: .rect(cornerRadius: 30))
        .frame(maxWidth: 560)
        .padding(.horizontal, 12)
        // A container of its own, so each swatch keeps its identifier (as the wells do).
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-tray")
    }

    private var columnPairs: [(top: ControlOptionDescriptor, bottom: ControlOptionDescriptor?)] {
        stride(from: 0, to: options.count, by: 2).map { index in
            (options[index], index + 1 < options.count ? options[index + 1] : nil)
        }
    }

    private var grid: some View {
        HStack(alignment: .top, spacing: 10) {
            ForEach(Array(columnPairs.enumerated()), id: \.offset) { _, pair in
                VStack(spacing: 10) {
                    swatchButton(for: pair.top)
                    if let bottom = pair.bottom {
                        swatchButton(for: bottom)
                    } else {
                        Color.clear.frame(width: 40, height: 40)
                    }
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
    }

    private func swatchButton(for option: ControlOptionDescriptor) -> some View {
        Button { onChoose(option) } label: {
            WatercolorSwatch(hex: option.swatch?.srgb, selected: option.id == selected, unavailable: option.isUnavailable)
        }
        .buttonStyle(.plain)
        .hoverEffect(.highlight)
        .frame(width: 40, height: 40)
        .draggable(option.id)
        .accessibilityLabel(option.label)
        .accessibilityValue(option.isUnavailable ? ControlStore.moreInRapierMessage : "")
        .accessibilityHint(option.isUnavailable ? "Shows notice about additional pigments in Rapier" : "Paints with \(option.label), or drag into a mixing well")
        .accessibilityIdentifier("native-option-pigment-\(option.id)")
        .accessibilityAddTraits(option.id == selected ? .isSelected : [])
    }
}

@available(iOS 26.0, *)
struct WatercolorSwatch: View {
    let hex: String?
    let selected: Bool
    let unavailable: Bool
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast

    var body: some View {
        let highContrast = colorSchemeContrast == .increased
        Circle()
            .fill(NativeSwatchColor.color(fromHex: hex))
            .saturation(unavailable ? 0 : 1)
            .opacity(unavailable ? 0.4 : 1)
            .overlay(Circle().strokeBorder(Color.primary.opacity(highContrast ? 0.55 : 0.18), lineWidth: highContrast ? 1.5 : 1))
            .frame(width: 34, height: 34)
            .padding(3)
            .contentShape(Rectangle())
            .overlay(Circle().strokeBorder(Color.primary, lineWidth: selected ? (highContrast ? 3 : 2) : 0))
            .scaleEffect(selected ? 1.06 : 1)
    }
}

@available(iOS 26.0, *)
struct WatercolorBrushTray: View {
    var store: ControlStore? = nil
    let options: [ControlOptionDescriptor]
    let selected: String
    let fallback: String?
    var onOpenAngleDial: (() -> Void)? = nil
    let onChoose: (ControlOptionDescriptor) -> Void
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.watercolorCanvasDark) private var canvasDark

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                if let store, let onOpenAngleDial {
                    WatercolorAngleChip(store: store, action: onOpenAngleDial)
                }
                ForEach(options) { option in
                    Button { onChoose(option) } label: {
                        VStack(spacing: 4) {
                            WatercolorBrushIcon(option: option, fallback: fallback, size: 26)
                                .frame(width: 44, height: 32)
                            Text(option.label)
                                .font(.caption2.weight(option.id == selected ? .semibold : .regular))
                                .lineLimit(1)
                                .minimumScaleFactor(0.8)
                        }
                        .padding(.horizontal, 6)
                        .frame(minWidth: 68, minHeight: 64)
                        .contentShape(Rectangle())
                        .background(option.id == selected ? Color.primary.opacity(0.08) : .clear, in: .rect(cornerRadius: 16))
                        .saturation(option.isUnavailable ? 0 : 1)
                        .opacity(option.isUnavailable ? 0.4 : 1)
                    }
                    .buttonStyle(.plain)
                    .hoverEffect(.highlight)
                    .accessibilityLabel(option.label)
                    .accessibilityValue(option.isUnavailable ? ControlStore.moreInRapierMessage : "")
                    .accessibilityHint(option.isUnavailable ? "Shows notice about additional brushes in Rapier" : "Paints with \(option.label)")
                    .accessibilityIdentifier("native-option-brush-\(option.id)")
                    .accessibilityAddTraits(option.id == selected ? .isSelected : [])
                }
            }
            .padding(10)
        }
        .foregroundStyle(.primary)
        .frame(maxWidth: 560)
        .glassEffect(WatercolorStudioGlass.glass(colorScheme: colorScheme, canvasDark: canvasDark), in: .rect(cornerRadius: 30))
        .padding(.horizontal, 12)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-brushes")
    }
}

/// A brush's own mark from the page (its preview), else its symbol.
@available(iOS 26.0, *)
struct WatercolorBrushIcon: View {
    let option: ControlOptionDescriptor?
    let fallback: String?
    let size: CGFloat

    var body: some View {
        if let image = NativePreviewImageCache.image(fromDataURL: option?.preview) {
            Image(uiImage: image)
                .resizable()
                .renderingMode(.template)
                .interpolation(.high)
                .scaledToFit()
                .frame(width: size, height: size)
        } else {
            Image(systemName: option?.symbol ?? fallback ?? "paintbrush.pointed")
                .font(.system(size: size * 0.75, weight: .medium))
        }
    }
}

/// A tap on a greyed color or brush shows one quiet glass line.
@available(iOS 26.0, *)
struct WatercolorMoreInRapier: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.watercolorCanvasDark) private var canvasDark

    var body: some View {
        Text(ControlStore.moreInRapierMessage)
            .font(.footnote.weight(.medium))
            .foregroundStyle(.primary)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .glassEffect(WatercolorStudioGlass.glass(colorScheme: colorScheme, canvasDark: canvasDark), in: .capsule)
            .padding(.horizontal, 12)
            .accessibilityIdentifier("wc-more-in-rapier")
    }
}

/// An unfinished drawing kept from an earlier session: one glass line near the top, with Open and Dismiss.
@available(iOS 26.0, *)
struct WatercolorRecoveryLine: View {
    var store: ControlStore
    let offer: WatercolorRecoveryOffer
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.watercolorCanvasDark) private var canvasDark

    var body: some View {
        let darkScrim = WatercolorStudioGlass.needsDarkScrim(colorScheme: colorScheme, canvasDark: canvasDark)
        let glass = WatercolorStudioGlass.glass(
            colorScheme: colorScheme,
            canvasDark: canvasDark,
            contrast: colorSchemeContrast,
            interactive: true
        )
        let secondaryColor = WatercolorStudioGlass.secondaryForeground(
            colorScheme: colorScheme,
            canvasDark: canvasDark,
            contrast: colorSchemeContrast
        )
        if dynamicTypeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 10) {
                Text(offer.message)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(.primary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("wc-recovery-message")

                HStack(spacing: 12) {
                    Button {
                        Task { await store.invoke("recovery.open") }
                    } label: {
                        Text(offer.actionLabel)
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(.primary)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 8)
                            .frame(minHeight: 44)
                            .background(Color.primary.opacity(darkScrim ? 0.22 : 0.14), in: .capsule)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .hoverEffect(.highlight)
                    .accessibilityHint("Restores the unfinished painting")
                    .accessibilityIdentifier("wc-recovery-open")

                    Spacer(minLength: 0)

                    Button {
                        Task { await store.invoke("recovery.dismiss") }
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(secondaryColor)
                            .frame(width: 44, height: 44)
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .hoverEffect(.highlight)
                    .accessibilityLabel("Dismiss")
                    .accessibilityHint("Discards the recovery banner")
                    .accessibilityIdentifier("wc-recovery-dismiss")
                }
            }
            .padding(14)
            .glassEffect(glass, in: .rect(cornerRadius: 24))
            .padding(.horizontal, 12)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("wc-recovery-line")
        } else {
            HStack(spacing: 10) {
                Text(offer.message)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
                    .accessibilityIdentifier("wc-recovery-message")

                Button {
                    Task { await store.invoke("recovery.open") }
                } label: {
                    Text(offer.actionLabel)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.primary)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .frame(minHeight: 28)
                        .background(Color.primary.opacity(darkScrim ? 0.18 : 0.1), in: .capsule)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .hoverEffect(.highlight)
                .accessibilityHint("Restores the unfinished painting")
                .accessibilityIdentifier("wc-recovery-open")

                Button {
                    Task { await store.invoke("recovery.dismiss") }
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(secondaryColor)
                        .frame(width: 28, height: 28)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .hoverEffect(.highlight)
                .accessibilityLabel("Dismiss")
                .accessibilityHint("Discards the recovery banner")
                .accessibilityIdentifier("wc-recovery-dismiss")
            }
            .padding(.leading, 16)
            .padding(.trailing, 8)
            .padding(.vertical, 6)
            .glassEffect(glass, in: .capsule)
            .padding(.horizontal, 12)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("wc-recovery-line")
        }
    }
}

/// A transient page notice (such as WebGPU unavailability): one glass line near the top, clear of the bottom trays.
@available(iOS 26.0, *)
struct WatercolorNoticeLine: View {
    var store: ControlStore
    let notice: WatercolorNotice
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.watercolorCanvasDark) private var canvasDark

    var body: some View {
        let glass = WatercolorStudioGlass.glass(
            colorScheme: colorScheme,
            canvasDark: canvasDark,
            contrast: colorSchemeContrast,
            interactive: true
        )
        let secondaryColor = WatercolorStudioGlass.secondaryForeground(
            colorScheme: colorScheme,
            canvasDark: canvasDark,
            contrast: colorSchemeContrast
        )
        let isAX = dynamicTypeSize.isAccessibilitySize
        let content = HStack(alignment: isAX ? .top : .center, spacing: 8) {
            Text(notice.message)
                .font(.footnote.weight(.medium))
                .foregroundStyle(.primary)
                .lineLimit(isAX ? nil : 2)
                .fixedSize(horizontal: false, vertical: isAX)
                .multilineTextAlignment(.leading)
                .accessibilityIdentifier("wc-notice-message")

            Button {
                Task { await store.invoke("notice.dismiss") }
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: isAX ? 16 : 12, weight: .semibold))
                    .foregroundStyle(secondaryColor)
                    .frame(width: isAX ? 44 : 28, height: isAX ? 44 : 28)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .hoverEffect(.highlight)
            .accessibilityLabel("Dismiss")
            .accessibilityHint("Dismisses this notice")
            .accessibilityIdentifier("wc-notice-dismiss")
        }
        .padding(.leading, 16)
        .padding(.trailing, 8)
        .padding(.vertical, isAX ? 10 : 6)

        if isAX {
            content
                .glassEffect(glass, in: .rect(cornerRadius: 24))
                .padding(.horizontal, 12)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("wc-notice-line")
        } else {
            content
                .glassEffect(glass, in: .capsule)
                .padding(.horizontal, 12)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("wc-notice-line")
        }
    }
}

@available(iOS 26.0, *)
struct WatercolorProgressLine: View {
    var store: ControlStore
    let progress: WatercolorProgressState
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.watercolorCanvasDark) private var canvasDark

    var body: some View {
        let glass = WatercolorStudioGlass.glass(
            colorScheme: colorScheme,
            canvasDark: canvasDark,
            contrast: colorSchemeContrast,
            interactive: progress.cancellable
        )
        if dynamicTypeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 10) {
                    if let fraction = progress.fraction {
                        ProgressView(value: min(1, max(0, fraction)))
                            .progressViewStyle(.circular)
                            .controlSize(.regular)
                            .frame(width: 24, height: 24)
                            .accessibilityAddTraits(.updatesFrequently)
                    } else {
                        ProgressView()
                            .controlSize(.regular)
                            .accessibilityAddTraits(.updatesFrequently)
                    }

                    Text(progress.label.isEmpty ? "Working…" : progress.label)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(.primary)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("wc-progress-label")
                }

                if progress.cancellable {
                    Button("Cancel") {
                        Task { await store.invoke("progress.cancel") }
                    }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.primary)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .frame(minHeight: 44)
                    .background(Color.primary.opacity(0.14), in: Capsule())
                    .buttonStyle(.plain)
                    .hoverEffect(.highlight)
                    .accessibilityHint("Cancels the operation in progress")
                    .accessibilityIdentifier("wc-progress-cancel")
                }
            }
            .padding(14)
            .glassEffect(glass, in: .rect(cornerRadius: 24))
            .padding(.horizontal, 12)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("wc-progress-line")
        } else {
            HStack(spacing: 10) {
                if let fraction = progress.fraction {
                    ProgressView(value: min(1, max(0, fraction)))
                        .progressViewStyle(.circular)
                        .controlSize(.small)
                        .frame(width: 18, height: 18)
                        .accessibilityAddTraits(.updatesFrequently)
                } else {
                    ProgressView()
                        .controlSize(.small)
                        .accessibilityAddTraits(.updatesFrequently)
                }

                Text(progress.label.isEmpty ? "Working…" : progress.label)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                    .accessibilityIdentifier("wc-progress-label")

                if progress.cancellable {
                    Button("Cancel") {
                        Task { await store.invoke("progress.cancel") }
                    }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.primary)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 4)
                    .background(Color.primary.opacity(0.1), in: Capsule())
                    .buttonStyle(.plain)
                    .hoverEffect(.highlight)
                    .accessibilityHint("Cancels the operation in progress")
                    .accessibilityIdentifier("wc-progress-cancel")
                }
            }
            .padding(.leading, 14)
            .padding(.trailing, progress.cancellable ? 8 : 14)
            .padding(.vertical, 8)
            .glassEffect(glass, in: .capsule)
            .padding(.horizontal, 12)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("wc-progress-line")
        }
    }
}

// MARK: - Mixing wells (Lab A's Duo, real Water mixes)

@available(iOS 26.0, *)
private struct WatercolorWellsSheet: View {
    var store: ControlStore
    @Environment(\.dismiss) private var dismiss
    @Environment(\.verticalSizeClass) private var verticalSizeClass

    var body: some View {
        NavigationStack {
            ScrollView {
                WatercolorWells(store: store, columnCount: 3)
                    .frame(maxWidth: 300)
                    .padding(20)
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                        .accessibilityHint("Closes mixing wells")
                        .accessibilityIdentifier("wc-wells-close")
                }
            }
            // Only where the sheet has no grabber: a phone on its side.
            .toolbar(verticalSizeClass == .compact ? .visible : .hidden, for: .navigationBar)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-wells-sheet")
        .presentationDetents([.medium, .large])
        .watercolorPresentationSurface()
    }
}

@available(iOS 26.0, *)
struct WatercolorWells: View {
    var store: ControlStore
    var columnCount: Int? = nil
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.watercolorCanvasDark) private var canvasDark

    private var wells: [String] {
        let raw = (store.state?.stringValue(for: "wells") ?? "").split(separator: ",", omittingEmptySubsequences: false).map(String.init)
        return (0..<6).map { $0 < raw.count ? raw[$0] : "" }
    }

    var body: some View {
        let label = store.control(id: "well")?.label ?? "Mixing well"
        // A phone on its side has room for two rows, not three, and not for the hint.
        let low = verticalSizeClass == .compact
        let column = GridItem(.flexible(), spacing: 14)
        VStack(alignment: .leading, spacing: 16) {
            Text("Wells")
                .font(.headline)
                .accessibilityAddTraits(.isHeader)
            LazyVGrid(columns: Array(repeating: column, count: columnCount ?? (low ? 3 : 2)), spacing: 14) {
                ForEach(0..<6, id: \.self) { index in
                    let empty = wells[index].isEmpty
                    WatercolorWell(hex: empty ? nil : wells[index])
                        .contentShape(Circle())
                        .hoverEffect(.highlight)
                        .onTapGesture { use(empty ? "add:\(index)" : "load:\(index)") }
                        .dropDestination(for: String.self) { ids, _ in
                            guard let id = ids.first, !id.contains(":") else { return false }
                            use("add:\(index):\(id)")
                            return true
                        }
                        .contextMenu {
                            Button("Add Brush Color", systemImage: "plus") { use("add:\(index)") }
                            if !empty {
                                Button("Paint with This", systemImage: "paintbrush.pointed") { use("load:\(index)") }
                                Button("Rinse", systemImage: "drop", role: .destructive) { use("rinse:\(index)") }
                            }
                        }
                        .accessibilityLabel(empty ? "Empty \(label) \(index + 1)" : "\(label) \(index + 1)")
                        .accessibilityHint(empty ? "Adds the brush color" : "Paints with this mix")
                        .accessibilityAddTraits(.isButton)
                        .accessibilityAction(named: "Add Brush Color") { use("add:\(index)") }
                        .accessibilityAction(named: "Rinse") {
                            if !empty { use("rinse:\(index)") }
                        }
                        .accessibilityIdentifier("wc-well-\(index)")
                }
            }
            if !low {
                Text("Drop a color in to mix. Tap a mix to paint with it.")
                    .font(.footnote)
                    .foregroundStyle(WatercolorStudioGlass.secondaryForeground(colorScheme: colorScheme, canvasDark: canvasDark))
                    .fixedSize(horizontal: false, vertical: true)
                    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            }
        }
        // A container of its own, so each well keeps its identifier.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-wells")
    }

    private func use(_ value: String) {
        Task { await store.invoke("well", .string(value)) }
    }
}

/// A porcelain well: white glaze, the mix pooled in the middle, a soft rim of light.
@available(iOS 26.0, *)
struct WatercolorWell: View {
    let hex: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            Circle()
                .fill(RadialGradient(colors: [Color(white: 0.99), Color(white: 0.9)], center: .init(x: 0.4, y: 0.35),
                                     startRadius: 2, endRadius: 52))
                .shadow(color: .black.opacity(0.12), radius: 6, y: 3)
            Circle()
                .stroke(Color.black.opacity(0.06), lineWidth: 6)
                .blur(radius: 3)
                .padding(4)
                .clipShape(Circle())
            if let hex {
                Circle()
                    .fill(NativeSwatchColor.color(fromHex: hex).gradient)
                    .padding(13)
                    .overlay(Circle().fill(.white.opacity(0.35)).frame(width: 12, height: 7).offset(x: -10, y: -12).blur(radius: 1.5))
                    .transition(reduceMotion ? AnyTransition.opacity : AnyTransition.scale.combined(with: .opacity))
            } else {
                Image(systemName: "plus").font(.system(size: 14, weight: .medium)).foregroundStyle(Color.black.opacity(0.28))
            }
        }
        .aspectRatio(1, contentMode: .fit)
        .animation(reduceMotion ? Animation.easeOut(duration: 0.2) : Animation.spring(duration: 0.4, bounce: 0.3), value: hex)
    }
}

// MARK: - Neon's paint ring (Apple Pencil Pro squeeze, iPad)

@available(iOS 26.0, *)
struct WatercolorPaintRing: View {
    var store: ControlStore
    let recent: [String]
    let onBrushes: () -> Void
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.watercolorCanvasDark) private var canvasDark

    private let radius: CGFloat = 78
    /// Half the ring's side (radius + 30), for keeping it whole on the screen.
    static let reach: CGFloat = 108

    static func orderedColors(open: [ControlOptionDescriptor], recent: [String]) -> [ControlOptionDescriptor] {
        let chosen = recent.compactMap { id in open.first { $0.id == id } }
        let others = open.filter { option in !chosen.contains { $0.id == option.id } }
        return Array((chosen + others).prefix(5))
    }

    var body: some View {
        let pigments = store.control(id: "pigment").map { store.options(for: $0) } ?? []
        let open = pigments.filter { !$0.isUnavailable }
        let colors = Self.orderedColors(open: open, recent: recent)
        let count = colors.count + 2
        let waterPercent = waterShown
        GlassEffectContainer(spacing: 8) {
            ZStack {
                ForEach(Array(colors.enumerated()), id: \.element.id) { index, option in
                    Button {
                        Task { await store.invoke("pigment", .string(option.id)) }
                        store.ringAnchor = nil
                    } label: {
                        Circle().fill(NativeSwatchColor.color(fromHex: option.swatch?.srgb)).frame(width: 30, height: 30)
                            .frame(width: 46, height: 46)
                    }
                    .buttonStyle(.plain)
                    .glassEffect(WatercolorStudioGlass.glass(colorScheme: colorScheme, canvasDark: canvasDark, interactive: true), in: .circle)
                    .offset(offset(index, of: count))
                    .accessibilityLabel(option.label)
                    .accessibilityHint("Paints with \(option.label)")
                }
                ringButton("paintbrush.pointed", index: colors.count, of: count, label: store.control(id: "brush")?.label ?? "Brush", hint: "Opens the brush tray") {
                    onBrushes()
                    store.ringAnchor = nil
                }
                ringButton("arrow.uturn.backward", index: colors.count + 1, of: count, label: store.control(id: "undo")?.label ?? "Undo", hint: "Undoes the last stroke") {
                    Task { await store.invoke("undo") }
                }
                VStack(spacing: 2) {
                    Image(systemName: "drop.fill").font(.system(size: 13))
                    Text("\(waterPercent)").font(.system(size: 11, weight: .semibold).monospacedDigit())
                }
                .foregroundStyle(.primary)
                .frame(width: 50, height: 50)
                .glassEffect(WatercolorStudioGlass.glass(colorScheme: colorScheme, canvasDark: canvasDark), in: .circle)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Water \(waterPercent)")
                .accessibilityAddTraits(.isStaticText)
            }
        }
        .frame(width: radius * 2 + 60, height: radius * 2 + 60)
        .sensoryFeedback(.impact(weight: .light), trigger: store.ringAnchor)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-ring")
    }

    private var waterShown: Int {
        guard let water = store.control(id: "water") else { return 0 }
        let low = water.min ?? 0, high = max(water.max ?? 1, low + 0.0001)
        return Int(((store.rangeValue(for: water) - low) / (high - low) * 100).rounded())
    }

    private func offset(_ index: Int, of count: Int) -> CGSize {
        let angle = -Double.pi / 2 + Double(index) / Double(max(count, 1)) * 2 * .pi
        return CGSize(width: cos(angle) * radius, height: sin(angle) * radius)
    }

    private func ringButton(_ symbol: String, index: Int, of count: Int, label: String, hint: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 16, weight: .medium)).frame(width: 46, height: 46)
        }
        .buttonStyle(.plain)
        .foregroundStyle(.primary)
        .glassEffect(WatercolorStudioGlass.glass(colorScheme: colorScheme, canvasDark: canvasDark, interactive: true), in: .circle)
        .offset(offset(index, of: count))
        .accessibilityLabel(label)
        .accessibilityHint(hint)
    }
}
