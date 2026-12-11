import PlimailKit
import PlimailWidgetData
import SwiftUI

/// « Plus tard… »: when the mail comes back, the same choices as the web.
struct SnoozeSheet: View {
    let onPick: (Date) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.timeFormat) private var timeFormat
    private let presets = SnoozePresets.from(.now)

    var body: some View {
        NavigationStack {
            List(presets) { preset in
                Button {
                    dismiss()
                    onPick(preset.until)
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(label(preset.choice))
                        Text(timeFormat.dayAndTime(preset.until)).plimailFont(12).foregroundStyle(Color.ink3)
                    }
                    .frame(minHeight: 44, alignment: .leading)
                }
                .accessibilityIdentifier("snooze-\(preset.id)")
            }
            .navigationTitle("Mettre de côté jusqu'à")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Annuler") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium])
    }

    private func label(_ choice: SnoozePreset.Choice) -> String {
        switch choice {
        case .evening: String(localized: "Ce soir")
        case .tomorrow: String(localized: "Demain")
        case .weekend: String(localized: "Ce week-end")
        case .nextWeek: String(localized: "La semaine prochaine")
        }
    }
}
