// SPDX-License-Identifier: AGPL-3.0-only
// Placeholder Mac layout placing registry groups in a top window bar and leading studio rail.
import SwiftUI

struct MacLayout: View {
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
        let headerGroups = groups.filter { $0.id == "file" || $0.id == "history" }
        let inspectorGroups = groups.filter { $0.id != "file" && $0.id != "history" }

        VStack(spacing: 12) {
            HStack(spacing: 10) {
                ForEach(headerGroups) { group in
                    RegistryGroupBar(group: group, store: store)
                }
                Spacer(minLength: 0)
                    .allowsHitTesting(false)
            }
            .padding(.horizontal, 16)
            .padding(.top, 10)

            HStack(alignment: .top, spacing: 12) {
                ScrollView(.vertical, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 10) {
                        ForEach(inspectorGroups) { group in
                            VStack(alignment: .leading, spacing: 8) {
                                ForEach(store.controls(inGroup: group.id)) { control in
                                    RegistryControlView(control: control, store: store)
                                }
                            }
                            .padding(10)
                            .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                            .accessibilityElement(children: .contain)
                            .accessibilityIdentifier("native-group-\(group.id)")
                        }
                    }
                }
                .frame(maxWidth: 320)
                .padding(.leading, 16)
                .padding(.bottom, 16)

                Spacer(minLength: 0)
                    .allowsHitTesting(false)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("native-layout-mac")
    }
}
