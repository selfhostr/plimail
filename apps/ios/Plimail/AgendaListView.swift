import PlimailKit
import PlimailWidgetData
import SwiftUI

/// The "Planning" view, as in Google Calendar: from today on, the days that have something, each with its events in
/// order (the all-day ones first). Reaching the end loads the weeks after, up to a year ahead. A tap on a row opens
/// the event; the pinch goes back to the grid views (AgendaView).
struct AgendaListView: View {
    let events: [CalendarEvent]
    /// The day after the last one loaded: the list stops there until more is asked for.
    let horizon: Date
    /// The events up to `horizon` are on screen (false while a range is loading).
    let ready: Bool
    let failed: Bool
    /// No more is loaded past `horizon`.
    let atEnd: Bool
    /// Bumped by "Aujourd'hui": back to the top.
    let scrollRequest: Int
    /// Today, the first day, is at the top of the screen.
    @Binding var atTop: Bool
    let color: (CalendarEvent) -> Color
    let calendarName: (CalendarEvent) -> String?
    let open: (CalendarEvent) -> Void
    let loadMore: () -> Void
    let refresh: () async -> Void

    private var calendar: Calendar { .current }
    @Environment(\.timeFormat) private var timeFormat

    private struct Day: Identifiable {
        let date: Date
        let events: [CalendarEvent]
        var id: Date { date }
    }

    private var days: [Day] {
        let first = calendar.startOfDay(for: .now)
        var result: [Day] = []
        var day = first
        while day < horizon {
            let items = events.filter { $0.occurs(on: day, in: calendar) }
                .sorted { a, b in
                    if a.allDay != b.allDay { return a.allDay }
                    return a.start != b.start ? a.start < b.start : agendaTitle(a) < agendaTitle(b)
                }
            if !items.isEmpty { result.append(Day(date: day, events: items)) }
            guard let next = calendar.date(byAdding: .day, value: 1, to: day) else { break }
            day = next
        }
        return result
    }

    var body: some View {
        let days = self.days
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0, pinnedViews: .sectionHeaders) {
                    Color.clear.frame(height: 0).id(Top.top)
                        .onGeometryChange(for: Bool.self) { $0.frame(in: .scrollView).minY > -24 } action: { atTop = $0 }
                        .onDisappear { atTop = false }
                    ForEach(days) { day in
                        Section {
                            ForEach(day.events) { event in row(event, on: day.date) }
                        } header: {
                            heading(day.date)
                        }
                    }
                    footer(empty: days.isEmpty)
                }
                // Room for the docked bar under the last row.
                .padding(.bottom, ShellBar.contentHeight + 8)
            }
            .refreshable { await refresh() }
            .reportsScroll()
            .onChange(of: scrollRequest) { withAnimation { proxy.scrollTo(Top.top, anchor: .top) } }
        }
        .overlay(alignment: .top) { Rectangle().fill(Color.line).frame(height: 1) }
    }

    private enum Top: Hashable { case top }

    private struct FooterKey: Hashable {
        let horizon: Date
        let ready: Bool
    }

    /// "Aujourd'hui", "Demain", then "mer. 18 déc." (with the year when it is not this one).
    private func heading(_ day: Date) -> some View {
        let text: String
        if calendar.isDateInToday(day) {
            text = String(localized: "Aujourd'hui")
        } else if calendar.isDateInTomorrow(day) {
            text = String(localized: "Demain")
        } else if calendar.isDate(day, equalTo: .now, toGranularity: .year) {
            text = day.formatted(.dateTime.weekday(.abbreviated).day().month(.abbreviated))
        } else {
            text = day.formatted(.dateTime.weekday(.abbreviated).day().month(.abbreviated).year())
        }
        return Text(text)
            .plimailFont(13, weight: .semibold)
            .foregroundStyle(calendar.isDateInToday(day) ? Color.ink : Color.ink2)
            .padding(.horizontal, 16)
            .padding(.top, 14)
            .padding(.bottom, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.canvas)
            .accessibilityAddTraits(.isHeader)
    }

    private func row(_ event: CalendarEvent, on day: Date) -> some View {
        let time = time(of: event, on: day)
        let place = event.location?.trimmingCharacters(in: .whitespaces) ?? ""
        let tint = color(event)
        return Button { open(event) } label: {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Text(time)
                    .plimailFont(13, digits: true)
                    .foregroundStyle(Color.ink2)
                    .lineLimit(2)
                    .frame(width: 92, alignment: .leading)
                Circle()
                    .fill(event.awaitsAnswer ? Color.clear : tint)
                    .overlay {
                        // An invitation not answered yet: a dashed ring, as the dashed edge of the grid's cards.
                        if event.awaitsAnswer {
                            Circle().strokeBorder(tint, style: StrokeStyle(lineWidth: 1.5, dash: [2, 1.5]))
                        }
                    }
                    .frame(width: 10, height: 10)
                    .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 4 }
                VStack(alignment: .leading, spacing: 2) {
                    Text(agendaTitle(event))
                        .plimailFont(15, weight: .medium)
                        .foregroundStyle(Color.ink)
                        .lineLimit(2)
                    if !place.isEmpty {
                        Text(place)
                            .plimailFont(13)
                            .foregroundStyle(Color.ink2)
                            .lineLimit(1)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(agendaTitle(event))
        .accessibilityValue(
            [time, place, event.awaitsAnswer ? String(localized: "Invitation en attente de réponse") : "",
             calendarName(event) ?? ""]
                .filter { !$0.isEmpty }.joined(separator: ", "))
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("event-\(event.id)")
    }

    /// The part of the event on `day`: "09:00 – 10:00", or "Toute la journée" when it covers the whole day.
    private func time(of event: CalendarEvent, on day: Date) -> String {
        if event.allDay { return String(localized: "Toute la journée") }
        let dayStart = calendar.startOfDay(for: day)
        let dayEnd = calendar.date(byAdding: .day, value: 1, to: dayStart) ?? dayStart
        let start = max(event.start, dayStart)
        let end = min(event.end, dayEnd)
        if start <= dayStart, end >= dayEnd { return String(localized: "Toute la journée") }
        if end <= start { return agendaClock(start, calendar: calendar, format: timeFormat) }
        return timeFormat.range(start, end, timeZone: calendar.timeZone)
    }

    /// The end of the list: loading the next weeks while it is on screen, then the last day reached.
    @ViewBuilder
    private func footer(empty: Bool) -> some View {
        VStack(spacing: 8) {
            if failed {
                Text("Impossible de charger l'agenda.")
                    .plimailFont(15)
                    .foregroundStyle(Color.ink2)
            } else if !ready || !atEnd {
                ProgressView().tint(Color.ink2)
            } else {
                let last = calendar.date(byAdding: .day, value: -1, to: horizon) ?? horizon
                Text(
                    empty
                        ? String(localized: "Aucun événement d'ici au \(last.formatted(.dateTime.day().month(.wide).year())).")
                        : String(localized: "Rien d'autre d'ici au \(last.formatted(.dateTime.day().month(.wide).year())).")
                )
                .plimailFont(13)
                .foregroundStyle(Color.ink2)
                .multilineTextAlignment(.center)
            }
        }
        .frame(maxWidth: .infinity, minHeight: 64)
        .padding(.horizontal, 16)
        .padding(.top, 12)
        // Shown again for each new horizon, so a list that still ends on screen keeps asking for more.
        .id(FooterKey(horizon: horizon, ready: ready))
        .onAppear { if ready, !failed, !atEnd { loadMore() } }
    }
}
