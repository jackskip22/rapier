// SPDX-License-Identifier: AGPL-3.0-only
// Placeholder Vision Pro layout placing registry groups as spatial window ornaments by id.
import SwiftUI

struct VisionLayout: View {
    var store: ControlStore

    static func placedGroupIds(in description: ControlRegistryDescription) -> [String] {
        description.groups.map(\.id)
    }

    static func placedControlIds(in description: ControlRegistryDescription) -> [String] {
        description.groups.flatMap { group in
            description.controls(inGroup: group.id).map(\.id)
        }
    }

    var body: some View {
        let groups = store.description?.groups ?? []
        let topOrnaments = groups.filter { $0.id == "file" || $0.id == "history" }
        let bottomOrnaments = groups.filter { $0.id != "file" && $0.id != "history" }

        #if os(visionOS)
        Color.clear
            .allowsHitTesting(false)
            .ornament(attachmentAnchor: .scene(.top)) {
                HStack(spacing: 12) {
                    ForEach(topOrnaments) { group in
                        RegistryGroupBar(group: group, store: store)
                    }
                }
                .glassBackgroundEffect()
            }
            .ornament(attachmentAnchor: .scene(.bottom)) {
                VStack(spacing: 8) {
                    ForEach(bottomOrnaments) { group in
                        RegistryGroupBar(group: group, store: store)
                    }
                }
                .glassBackgroundEffect()
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("native-layout-vision")
        #else
        VStack(spacing: 14) {
            HStack(spacing: 12) {
                ForEach(topOrnaments) { group in
                    RegistryGroupBar(group: group, store: store)
                }
            }
            .padding(.top, 12)

            Spacer(minLength: 0)
                .allowsHitTesting(false)

            VStack(spacing: 10) {
                ForEach(bottomOrnaments) { group in
                    RegistryGroupBar(group: group, store: store)
                }
            }
            .padding(.bottom, 14)
        }
        .padding(.horizontal, 18)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("native-layout-vision")
        #endif
    }
}
