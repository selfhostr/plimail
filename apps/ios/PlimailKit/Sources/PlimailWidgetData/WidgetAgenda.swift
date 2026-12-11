public import Foundation

/// A day of the "À venir" widget: its name once, then its events.
public struct WidgetAgendaDay: Sendable, Equatable, Identifiable {
    /// Its midnight.
    public var day: Date
    public var events: [WidgetSnapshot.Event]

    public var id: Date { day }

    public init(day: Date, events: [WidgetSnapshot.Event]) {
        self.day = day
        self.events = events
    }
}

/// The heights of the widget's pieces, in points: they decide how many events fit.
public struct WidgetAgendaMetrics: Sendable, Equatable {
    /// A day's name.
    public var header: Double
    /// An event: its title and the line under it.
    public var row: Double
    /// Between a day's name and its first event, and between two events.
    public var gap: Double
    /// Between two days.
    public var dayGap: Double

    public init(header: Double, row: Double, gap: Double, dayGap: Double) {
        self.header = header
        self.row = row
        self.gap = gap
        self.dayGap = dayGap
    }
}

extension WidgetSnapshot {
    /// The coming events grouped by day, as many as fit whole in `height`: a day costs its name, an event its row,
    /// and the list stops at the first one that would be cut. An event under way counts for today.
    public func agendaDays(
        at now: Date, height: Double, metrics: WidgetAgendaMetrics, includesAllDay: Bool = true,
        calendar: Calendar = .current
    ) -> [WidgetAgendaDay] {
        var days: [WidgetAgendaDay] = []
        var used = 0.0
        for event in upcoming(at: now, limit: Self.eventLimit) where includesAllDay || !event.allDay {
            let day = calendar.startOfDay(for: max(event.start, now))
            let sameDay = days.last?.day == day
            let cost = sameDay
                ? metrics.gap + metrics.row
                : (days.isEmpty ? 0 : metrics.dayGap) + metrics.header + metrics.gap + metrics.row
            guard used + cost <= height else { break }
            used += cost
            if sameDay {
                days[days.count - 1].events.append(event)
            } else {
                days.append(WidgetAgendaDay(day: day, events: [event]))
            }
        }
        return days
    }
}
