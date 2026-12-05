// SPDX-License-Identifier: AGPL-3.0-only
// Placeholder iPhone layout placing registry groups by id around the Water canvas.
import SwiftUI

struct PhoneLayout: View {
    var store: ControlStore
    @State private var selectedGroupId: String?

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
        let topGroups = groups.filter { $0.id == "file" || $0.id == "history" }
        let bottomGroups = groups.filter { $0.id != "file" && $0.id != "history" }

        VStack(spacing: 8) {
            HStack(spacing: 8) {
                ForEach(topGroups) { group in
                    RegistryGroupBar(group: group, store: store)
                }
            }
            .padding(.horizontal, 8)
            .padding(.top, 4)

            Spacer(minLength: 0)
                .allowsHitTesting(false)

            VStack(spacing: 6) {
                if let activeId = selectedGroupId ?? bottomGroups.first?.id,
                   let activeGroup = bottomGroups.first(where: { $0.id == activeId }) {
                    RegistryGroupBar(group: activeGroup, store: store)
                }

                if bottomGroups.count > 1 {
                    HStack(spacing: 8) {
                        ForEach(bottomGroups) { group in
                            let chosen = (selectedGroupId ?? bottomGroups.first?.id) == group.id
                            Button {
                                selectedGroupId = group.id
                            } label: {
                                Label(group.label, systemImage: group.symbol ?? "circle")
                                    .font(.system(size: 12, weight: chosen ? .semibold : .regular))
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 6)
                                    .background(.ultraThinMaterial, in: Capsule())
                            }
                            .buttonStyle(.plain)
                            .accessibilityHint("Shows \(group.label) controls")
                            .accessibilityAddTraits(chosen ? .isSelected : [])
                            .accessibilityIdentifier("phone-tab-\(group.id)")
                        }
                    }
                }
            }
            .padding(.horizontal, 8)
            .padding(.bottom, 6)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("native-layout-phone")
    }
}
