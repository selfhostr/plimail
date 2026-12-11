import PlimailKit
import PlimailWidgetData
import SwiftUI

enum SendLaterLabel {
    /// "lundi 8 décembre, 08:00" in the phone's language and the user's clock.
    static func text(for date: Date, format: TimeFormat) -> String {
        format.dayAndTime(date)
    }
}

/// "Envoyer plus tard": three ready times and "Choisir une date et une heure", like the web composer.
struct SendLaterSheet: View {
    let onPick: (Date) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.timeFormat) private var timeFormat
    @State private var picking = false
    @State private var custom = SendLater.tomorrowMorning(from: .now)

    var body: some View {
        NavigationStack {
            List {
                if picking {
                    DatePicker("Date et heure", selection: $custom, in: Date.now.addingTimeInterval(120)...)
                        .datePickerStyle(.graphical)
                    Button("Programmer") { choose(custom) }
                        .accessibilityIdentifier("scheduleConfirm")
                } else {
                    row("Dans 1 heure", SendLater.inOneHour(from: .now))
                    row("Demain matin", SendLater.tomorrowMorning(from: .now))
                    row("Lundi matin", SendLater.nextMondayMorning(from: .now))
                    Button("Choisir une date et une heure") { picking = true }
                        .accessibilityIdentifier("schedulePick")
                }
            }
            .navigationTitle("Programmer l'envoi")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Annuler") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func row(_ label: LocalizedStringKey, _ date: Date) -> some View {
        Button {
            choose(date)
        } label: {
            VStack(alignment: .leading, spacing: 2) {
                Text(label)
                Text(SendLaterLabel.text(for: date, format: timeFormat)).plimailFont(12).foregroundStyle(Color.ink3)
            }
            .frame(minHeight: 44, alignment: .leading)
        }
    }

    private func choose(_ date: Date) {
        dismiss()
        onPick(date)
    }
}
