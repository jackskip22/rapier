// SPDX-License-Identifier: AGPL-3.0-only
// Selects the active device layout for ControlStore and passes canvas gestures through to WKWebView.
import SwiftUI
import UIKit

enum WatercolorDeviceLayoutKind: String, CaseIterable, Equatable, Sendable {
    case phone
    case pad
    case duo
    case mac
    case vision

    @MainActor
    static func current(
        idiom: UIUserInterfaceIdiom = UIDevice.current.userInterfaceIdiom,
        isMacIdiom: Bool = ProcessInfo.processInfo.isiOSAppOnMac,
        horizontalSizeClass: UserInterfaceSizeClass? = nil,
        bounds: CGSize = .zero
    ) -> WatercolorDeviceLayoutKind {
        if idiom == .vision {
            return .vision
        }
        if isMacIdiom || idiom == .mac {
            return .mac
        }
        if idiom == .pad {
            if bounds.width > 0 && bounds.height > 0 && bounds.width / bounds.height >= 1.85 {
                return .duo
            }
            return .pad
        }
        if horizontalSizeClass == .regular && bounds.width >= 680 {
            return .duo
        }
        return .phone
    }
}

struct NativeChromeContainerView: View {
    @Bindable var store: ControlStore
    var forcedLayout: WatercolorDeviceLayoutKind?
    /// This window's own hit regions. One shared set lets the last window to lay out answer for every open window.
    var regions: NativeHitRegions?
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.colorScheme) private var colorScheme
    @State private var fallbackUnavailableNoticeSequence = 0
    @State private var showingFallbackUnavailableNotice = false
    @State private var resolvedFallbackConfirmIds: Set<String> = []

    private var fallbackNeedsDarkScrim: Bool {
        colorScheme == .dark && store.state?.boolValue(for: "canvasDark") != true
    }

    private var fallbackNoticeMaterial: Material {
        fallbackNeedsDarkScrim ? .thickMaterial : .regularMaterial
    }

    #if DEBUG
    private var registryDump: String {
        (store.description?.controls ?? []).map { control in
            control.group + "/" + control.id + ":" + control.kind.rawValue + (control.lockedAct == nil ? "" : "*")
        }.joined(separator: ",")
    }
    #endif

    var body: some View {
        GeometryReader { proxy in
            let layout = forcedLayout ?? WatercolorDeviceLayoutKind.current(
                horizontalSizeClass: horizontalSizeClass,
                bounds: proxy.size
            )
            let usesStudio: Bool = {
                if #available(iOS 26.0, *) {
                    return layout == .phone || layout == .pad || layout == .duo
                }
                return false
            }()
            ZStack(alignment: .bottom) {
                Group {
                    if store.description != nil, #available(iOS 26.0, *), usesStudio {
                        WatercolorStudio(store: store, wide: layout != .phone, duo: layout == .duo)
                    } else if store.description != nil {
                        switch layout {
                        case .phone:
                            PhoneLayout(store: store)
                        case .pad:
                            PadLayout(store: store)
                        case .duo:
                            DuoLayout(store: store)
                        case .mac:
                            MacLayout(store: store)
                        case .vision:
                            VisionLayout(store: store)
                        }
                    } else {
                        Color.clear
                            .allowsHitTesting(false)
                    }
                }
                if !usesStudio && showingFallbackUnavailableNotice {
                    Text(ControlStore.moreInRapierMessage)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(.primary)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 10)
                        .background(fallbackNoticeMaterial, in: Capsule())
                        .padding(.bottom, 72)
                        .allowsHitTesting(false)
                        .accessibilityIdentifier("wc-more-in-rapier")
                }
            }
            .overlay(alignment: .top) {
                if !usesStudio && (store.progressState != nil || store.recoveryOffer != nil || store.studioNotice != nil) {
                    // One top notice at a time (matching renderToast): progress and transient notices take priority over recovery.
                    VStack(spacing: 8) {
                        if let progress = store.progressState {
                            HStack(spacing: 10) {
                                ProgressView()
                                    .controlSize(.small)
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
                                    .background(Color.primary.opacity(fallbackNeedsDarkScrim ? 0.18 : 0.1), in: Capsule())
                                    .buttonStyle(.plain)
                                    .accessibilityHint("Cancels the operation in progress")
                                    .accessibilityIdentifier("wc-progress-cancel")
                                }
                            }
                            .padding(.leading, 14)
                            .padding(.trailing, progress.cancellable ? 8 : 14)
                            .padding(.vertical, 8)
                            .background(fallbackNoticeMaterial, in: Capsule())
                            .nativeHitRegion()
                            .padding(.horizontal, 12)
                            .accessibilityElement(children: .contain)
                            .accessibilityIdentifier("wc-progress-line")
                        } else if let notice = store.studioNotice {
                            HStack(spacing: 8) {
                                Text(notice.message)
                                    .font(.footnote.weight(.medium))
                                    .foregroundStyle(.primary)
                                    .lineLimit(2)
                                    .multilineTextAlignment(.leading)
                                    .accessibilityIdentifier("wc-notice-message")
                                Button {
                                    Task { await store.invoke("notice.dismiss") }
                                } label: {
                                    Image(systemName: "xmark")
                                        .font(.system(size: 12, weight: .semibold))
                                        .foregroundStyle(fallbackNeedsDarkScrim ? Color.white.opacity(0.82) : Color.secondary)
                                        .frame(width: 28, height: 28)
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("Dismiss")
                                .accessibilityHint("Dismisses this notice")
                                .accessibilityIdentifier("wc-notice-dismiss")
                            }
                            .padding(.leading, 16)
                            .padding(.trailing, 8)
                            .padding(.vertical, 6)
                            .background(fallbackNoticeMaterial, in: Capsule())
                            .nativeHitRegion()
                            .padding(.horizontal, 12)
                            .accessibilityElement(children: .contain)
                            .accessibilityIdentifier("wc-notice-line")
                        } else if let recovery = store.recoveryOffer {
                            HStack(spacing: 10) {
                                Text(recovery.message)
                                    .font(.footnote.weight(.medium))
                                    .foregroundStyle(.primary)
                                    .lineLimit(1)
                                    .minimumScaleFactor(0.85)
                                    .accessibilityIdentifier("wc-recovery-message")
                                Button {
                                    Task { await store.invoke("recovery.open") }
                                } label: {
                                    Text(recovery.actionLabel)
                                        .font(.footnote.weight(.semibold))
                                        .foregroundStyle(.primary)
                                        .padding(.horizontal, 10)
                                        .padding(.vertical, 6)
                                        .background(Color.primary.opacity(fallbackNeedsDarkScrim ? 0.18 : 0.1), in: Capsule())
                                }
                                .buttonStyle(.plain)
                                .accessibilityHint("Restores the unfinished painting")
                                .accessibilityIdentifier("wc-recovery-open")
                                Button {
                                    Task { await store.invoke("recovery.dismiss") }
                                } label: {
                                    Image(systemName: "xmark")
                                        .font(.system(size: 12, weight: .semibold))
                                        .foregroundStyle(fallbackNeedsDarkScrim ? Color.white.opacity(0.82) : Color.secondary)
                                        .frame(width: 28, height: 28)
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("Dismiss")
                                .accessibilityHint("Discards the recovery banner")
                                .accessibilityIdentifier("wc-recovery-dismiss")
                            }
                            .padding(.leading, 16)
                            .padding(.trailing, 8)
                            .padding(.vertical, 6)
                            .background(fallbackNoticeMaterial, in: Capsule())
                            .nativeHitRegion()
                            .padding(.horizontal, 12)
                            .accessibilityElement(children: .contain)
                            .accessibilityIdentifier("wc-recovery-line")
                        }
                    }
                    .padding(.top, 56)
                }
            }
            .onChange(of: store.unavailableOptionTaps) { _, _ in
                guard !usesStudio else { return }
                fallbackUnavailableNoticeSequence += 1
                let current = fallbackUnavailableNoticeSequence
                showingFallbackUnavailableNotice = true
                Task {
                    try? await Task.sleep(for: ControlStore.unavailableNoticeDuration)
                    if current == fallbackUnavailableNoticeSequence {
                        showingFallbackUnavailableNotice = false
                    }
                }
            }
            .alert(
                store.pendingConfirm?.title ?? "",
                isPresented: Binding(
                    get: {
                        guard !usesStudio, let confirm = store.pendingConfirm else { return false }
                        return !resolvedFallbackConfirmIds.contains(confirm.requestId)
                    },
                    set: { shown in
                        if !shown, !usesStudio, let confirm = store.pendingConfirm, !resolvedFallbackConfirmIds.contains(confirm.requestId) {
                            finishFallbackConfirm(confirm, accepted: .bool(false))
                        }
                    }
                ),
                presenting: store.pendingConfirm
            ) { confirm in
                Button(confirm.confirmLabel, role: confirm.destructive ? .destructive : nil) {
                    finishFallbackConfirm(confirm, accepted: .bool(true))
                }
                if let secondary = confirm.secondaryLabel, !secondary.isEmpty {
                    Button(secondary) {
                        finishFallbackConfirm(confirm, accepted: .string("secondary"))
                    }
                }
                if let third = confirm.thirdLabel, !third.isEmpty {
                    Button(third) {
                        finishFallbackConfirm(confirm, accepted: .string("third"))
                    }
                }
                Button("Cancel", role: .cancel) {
                    finishFallbackConfirm(confirm, accepted: .bool(false))
                }
            } message: { confirm in
                if !confirm.message.isEmpty {
                    Text(confirm.message)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            #if DEBUG
            .overlay(alignment: .topLeading) {
                // What the UI tests read when the studio does not appear: what arrived and what failed to read.
                Text("describe=\(store.describeCount) state=\(store.stateCount) registry=\(store.description != nil) layout=\(layout.rawValue) failure=\(store.lastReadFailure) controls=\(registryDump)")
                    .font(.system(size: 1))
                    .foregroundStyle(.clear)
                    .frame(width: 2, height: 2)
                    .accessibilityIdentifier("wc-native-status")
                    .allowsHitTesting(false)
            }
            #endif
        }
        .coordinateSpace(name: NativeHitRegions.space)
        .onPreferenceChange(NativeHitRegionKey.self) { [regions = self.regions] frames in
            MainActor.assumeIsolated { (regions ?? NativeHitRegions.shared).frames = frames }
        }
    }

    private func finishFallbackConfirm(_ confirm: WatercolorConfirmRequest, accepted: ControlValue) {
        guard !resolvedFallbackConfirmIds.contains(confirm.requestId) else { return }
        resolvedFallbackConfirmIds.insert(confirm.requestId)
        Task {
            await store.resolveConfirm(requestId: confirm.requestId, accepted: accepted)
        }
    }
}

// Where the native controls are, in the hosting view's coordinates (the container's named space). SwiftUI answers a hit on its own controls with the hosting view
// itself, so the hosting view alone cannot tell a button from bare paper: each interactive part reports its frame here
// (nativeHitRegion), and only touches inside one stay in SwiftUI.
@MainActor
final class NativeHitRegions {
    static let shared = NativeHitRegions()
    nonisolated static let space = "watercolor-native-chrome"
    var frames: [CGRect] = []
}

struct NativeHitRegionKey: PreferenceKey {
    static let defaultValue: [CGRect] = []
    static func reduce(value: inout [CGRect], nextValue: () -> [CGRect]) {
        value.append(contentsOf: nextValue())
    }
}

extension View {
    /// Marks this part as taking touches. Everything else in the overlay passes to the canvas.
    func nativeHitRegion() -> some View {
        background(GeometryReader { proxy in
            Color.clear.preference(key: NativeHitRegionKey.self, value: [proxy.frame(in: .named(NativeHitRegions.space))])
        })
    }
}

// Pass-through hosting view: touches on glass controls stay in SwiftUI, while touches over the bare
// canvas pass directly through to WKWebView below.
@MainActor
final class PassThroughHostingView: UIView {
    weak var hostedView: UIView?
    var regions: NativeHitRegions = .shared

    override init(frame: CGRect) {
        super.init(frame: frame)
        isMultipleTouchEnabled = true
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        isMultipleTouchEnabled = true
    }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard !isHidden, alpha > 0.01, isUserInteractionEnabled, let hostedView else {
            return nil
        }
        let local = convert(point, to: hostedView)
        if !regions.frames.isEmpty {
            // The studio reports its controls: inside one, SwiftUI takes the touch, whatever view it answers with.
            guard regions.frames.contains(where: { $0.contains(local) }) else { return nil }
            return hostedView.hitTest(local, with: event) ?? hostedView
        }
        guard let hit = hostedView.hitTest(local, with: event) else {
            return nil
        }
        if hit === hostedView || hit === self {
            return nil
        }
        return hit
    }
}
