// SPDX-License-Identifier: AGPL-3.0-only
import SwiftUI

struct WatercolorInfoButton: View {
    let about: String
    let text: String
    let identifier: String
    @State private var shown = false

    var body: some View {
        Button {
            shown = true
        } label: {
            Image(systemName: "info.circle")
                .imageScale(.medium)
                .foregroundStyle(.secondary)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .accessibilityLabel("About \(about)")
        .accessibilityIdentifier(identifier)
        .popover(isPresented: $shown) {
            Text(text)
                .font(.callout)
                .fixedSize(horizontal: false, vertical: true)
                .frame(idealWidth: 300, alignment: .leading)
                .padding()
                .presentationCompactAdaptation(.popover)
                .accessibilityIdentifier("\(identifier)-text")
        }
    }
}
