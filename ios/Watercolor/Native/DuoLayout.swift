// SPDX-License-Identifier: AGPL-3.0-only
// Placeholder Duo split layout placing registry groups across two balanced panes by id.
import SwiftUI

struct DuoLayout: View {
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
        let midpoint = max(1, groups.count / 2)
        let leftGroups = Array(groups.prefix(midpoint))
        let rightGroups = Array(groups.dropFirst(midpoint))

        VStack(spacing: 0) {
            Spacer(minLength: 0)
                .allowsHitTesting(false)

            HStack(alignment: .bottom, spacing: 16) {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(leftGroups) { group in
                        RegistryGroupBar(group: group, store: store)
                    }
                }
                Spacer(minLength: 12)
                    .allowsHitTesting(false)
                VStack(alignment: .trailing, spacing: 8) {
                    ForEach(rightGroups) { group in
                        RegistryGroupBar(group: group, store: store)
                    }
                }
            }
            .padding(.horizontal, 14)
            .padding(.bottom, 10)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("native-layout-duo")
    }
}
