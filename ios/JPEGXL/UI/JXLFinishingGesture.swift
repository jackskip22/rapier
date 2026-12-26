// SPDX-License-Identifier: MIT
import SwiftUI

struct JXLFinishingGesture<Touch: Gesture>: ViewModifier {
    enum Priority { case normal, high, simultaneous }

    let touch: Touch
    let priority: Priority
    let mask: GestureMask
    let finish: () -> Void
    @GestureState private var isTouching = false

    func body(content: Content) -> some View {
        let tracked = touch.updating($isTouching) { _, state, _ in state = true }
        Group {
            switch priority {
            case .normal: content.gesture(tracked, including: mask)
            case .high: content.highPriorityGesture(tracked, including: mask)
            case .simultaneous: content.simultaneousGesture(tracked, including: mask)
            }
        }
        .onChange(of: isTouching) { _, touching in
            if !touching { finish() }
        }
    }
}

extension View {
    func finishingGesture<Touch: Gesture>(
        _ touch: Touch,
        priority: JXLFinishingGesture<Touch>.Priority = .normal,
        including mask: GestureMask = .all,
        finish: @escaping () -> Void
    ) -> some View {
        modifier(JXLFinishingGesture(touch: touch, priority: priority, mask: mask, finish: finish))
    }
}
