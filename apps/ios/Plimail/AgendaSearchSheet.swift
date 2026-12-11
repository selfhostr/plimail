import PlimailKit
import PlimailWidgetData
import SwiftUI

/// Search over the events the agenda has loaded (title, place), the nearest first; a tap opens the event.
struct AgendaSearchSheet: View {
    let events: [CalendarEvent]
    let tint: (CalendarEvent) -> EventTint
    let pick: (CalendarEvent) -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.timeFormat) private var timeFormat
    @State private var query = ""
    @FocusState private var focused: Bool

    private var results: [CalendarEvent] {
        let needle = query.trimmingCharacters(in: .whitespaces)
        guard !needle.isEmpty else { return [] }
        return events.filter {
            $0.summary.localizedCaseInsensitiveContains(needle)
                || ($0.location ?? "").localizedCaseInsensitiveContains(needle)
        }
        .sorted { $0.start < $1.start }
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(Color.ink3)
                TextField("Rechercher un événement", text: $query)
                    .plimailFont(16)
                    .focused($focused)
                    .submitLabel(.search)
                    .accessibilityIdentifier("agendaSearchField")
                Button("Fermer") { dismiss() }
                    .plimailFont(15, weight: .medium)
                    .foregroundStyle(Color.ink)
            }
            .padding(.horizontal, 16)
            .frame(minHeight: 52)
            Rectangle().fill(Color.line).frame(height: 1)
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(results) { event in
                        Button {
                            pick(event)
                        } label: {
                            row(event)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("event-\(event.id)")
                    }
                    if results.isEmpty, !query.trimmingCharacters(in: .whitespaces).isEmpty {
                        Text("Aucun résultat")
                            .plimailFont(15)
                            .foregroundStyle(Color.ink2)
                            .frame(maxWidth: .infinity)
                            .padding(.top, 24)
                    }
                }
            }
        }
        .background(Color.canvas.ignoresSafeArea())
        .onAppear { focused = true }
    }

    private func row(_ event: CalendarEvent) -> some View {
        HStack(alignment: .top, spacing: 10) {
            RoundedRectangle(cornerRadius: 2).fill(tint(event).solid).frame(width: 3, height: 36)
            VStack(alignment: .leading, spacing: 2) {
                Text(agendaTitle(event))
                    .plimailFont(15, weight: .semibold)
                    .foregroundStyle(Color.ink)
                    .lineLimit(1)
                Text(event.start.formatted(.dateTime.weekday(.abbreviated).day().month(.abbreviated)) + " · " + event.timeLabel(format: timeFormat))
                    .plimailFont(13)
                    .foregroundStyle(Color.ink2)
                    .lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .contentShape(Rectangle())
    }
}
