// SPDX-License-Identifier: AGPL-3.0-only
import SwiftUI

struct WatercolorSliderRow: View {
    let title: String
    let value: Binding<Double>
    let range: ClosedRange<Double>
    let step: Double
    let readout: String
    let accessibilityValueText: String
    let accessibilityHintText: String
    let accessibilityId: String

    init(
        title: String,
        value: Binding<Double>,
        in range: ClosedRange<Double>,
        step: Double = 0.01,
        readout: String,
        accessibilityValue: String? = nil,
        accessibilityHint: String? = nil,
        accessibilityIdentifier: String
    ) {
        self.title = title
        self.value = value
        self.range = range
        self.step = step
        self.readout = readout
        self.accessibilityValueText = accessibilityValue ?? readout
        self.accessibilityHintText = accessibilityHint ?? "Adjusts \(title.lowercased())"
        self.accessibilityId = accessibilityIdentifier
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(title).font(.subheadline.weight(.medium))
                Spacer()
                Text(readout)
                    .font(.subheadline.monospacedDigit())
                    .foregroundStyle(.secondary)
            }
            Slider(value: value, in: range, step: step)
                .accessibilityLabel(title)
                .accessibilityValue(accessibilityValueText)
                .accessibilityHint(accessibilityHintText)
                .accessibilityIdentifier(accessibilityId)
        }
    }
}
