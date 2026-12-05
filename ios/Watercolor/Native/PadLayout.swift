// SPDX-License-Identifier: AGPL-3.0-only
// Placeholder iPad layout placing registry groups by id around the Water canvas.
import SwiftUI

struct PadLayout: View {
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
        let topLeading = groups.filter { $0.id == "file" }
        let topTrailing = groups.filter { $0.id == "history" }
        let bottomDock = groups.filter { $0.id != "file" && $0.id != "history" }

        VStack(spacing: 10) {
            HStack(alignment: .top, spacing: 12) {
                ForEach(topLeading) { group in
                    RegistryGroupBar(group: group, store: store)
                }
                Spacer(minLength: 0)
                    .allowsHitTesting(false)
                ForEach(topTrailing) { group in
                    RegistryGroupBar(group: group, store: store)
                }
            }
            .padding(.horizontal, 14)
            .padding(.top, 8)

            Spacer(minLength: 0)
                .allowsHitTesting(false)

            VStack(spacing: 8) {
                ForEach(bottomDock) { group in
                    RegistryGroupBar(group: group, store: store)
                }
            }
            .padding(.horizontal, 14)
            .padding(.bottom, 10)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("native-layout-pad")
    }
}
