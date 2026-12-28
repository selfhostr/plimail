public import Foundation

// What the month view and the list read on every frame of a scroll, worked out once: the events of each day, and
// the weeks of the month view with the month each one belongs to.

/// The events filed by day, all-day ones first, then by start and title: the same days as `CalendarEvent.occurs`.
public struct AgendaDayIndex: Sendable {
    private let calendar: Calendar
    /// Every event, in the order a day shows them; the days hold positions in it.
    private let sorted: [CalendarEvent]
    private var days: [Date: [Int]] = [:]
    /// Events too long to be filed day by day: asked one at a time.
    private var long: [Int] = []
    private static let longest: TimeInterval = 400 * 86_400

    public init(_ events: [CalendarEvent], calendar: Calendar = .current) {
        self.calendar = calendar
        sorted = events.sorted { a, b in
            if a.allDay != b.allDay { return a.allDay }
            return a.start != b.start ? a.start < b.start : a.summary < b.summary
        }
        for (position, event) in sorted.enumerated() {
            guard event.end.timeIntervalSince(event.start) <= Self.longest else {
                long.append(position)
                continue
            }
            // From the day before: where a midnight is skipped by the clock, `occurs` ends that day an hour into the next.
            let first = calendar.startOfDay(for: event.start)
            var day = calendar.date(byAdding: .day, value: -1, to: first).map(calendar.startOfDay(for:)) ?? first
            while let next = calendar.date(byAdding: .day, value: 1, to: day) {
                if event.start < next && (event.end > day || (event.end == event.start && event.start >= day)) {
                    days[day, default: []].append(position)
                }
                let following = calendar.startOfDay(for: next)
                guard following > day, following <= max(event.end, event.start) else { break }
                day = following
            }
        }
    }

    public func events(on day: Date) -> [CalendarEvent] {
        let start = calendar.startOfDay(for: day)
        var positions = days[start] ?? []
        if !long.isEmpty {
            positions += long.filter { sorted[$0].occurs(on: start, in: calendar) }
            positions.sort()
        }
        return positions.map { sorted[$0] }
    }
}

/// The index of the events on screen, made again only when they or the calendar change. Comparing an array with
/// itself costs nothing, so a view may ask on every pass.
public final class AgendaDayCache {
    private var made: (events: [CalendarEvent], calendar: Calendar, index: AgendaDayIndex)?
    /// How many times the days were filed.
    public private(set) var builds = 0

    public init() {}

    public func index(for events: [CalendarEvent], calendar: Calendar = .current) -> AgendaDayIndex {
        if let made, made.events == events, made.calendar == calendar { return made.index }
        let index = AgendaDayIndex(events, calendar: calendar)
        made = (events, calendar, index)
        builds += 1
        return index
    }
}

/// The weeks of the month view, Monday first. A month starts at the first week whose Thursday is in it.
public struct MonthWeeks: Sendable {
    private let calendar: Calendar
    public private(set) var mondays: [Date] = []
    /// The positions in `mondays` of the weeks that start a month: where the scroll may settle.
    public private(set) var monthStarts: [Int] = []
    private var lastMonth: Date?

    public init(from first: Date, to last: Date, calendar: Calendar = .current) {
        self.calendar = calendar
        append(from: Self.topWeek(of: first, calendar: calendar), to: last)
    }

    /// Adds the weeks after the last one, up to `last`.
    public mutating func extend(to last: Date) {
        guard let end = mondays.last, let next = calendar.date(byAdding: .day, value: 7, to: end) else { return }
        append(from: next, to: last)
    }

    private mutating func append(from first: Date, to last: Date) {
        var monday = first
        while monday <= last {
            let month = Self.month(of: monday, calendar: calendar)
            if month != lastMonth { monthStarts.append(mondays.count) }
            lastMonth = month
            mondays.append(monday)
            guard let next = calendar.date(byAdding: .day, value: 7, to: monday) else { break }
            monday = next
        }
    }

    /// The Monday of the first week of the month that holds `date`: the first one whose Thursday is in the month
    /// (so the title, the snap and the dimmed days all agree on which month a week belongs to).
    public static func topWeek(of date: Date, calendar: Calendar = .current) -> Date {
        let start = MonthLayout.start(of: date, calendar: calendar)
        let monday = Week.days(around: start, calendar: calendar).first ?? calendar.startOfDay(for: date)
        if let thursday = calendar.date(byAdding: .day, value: 3, to: monday),
            !calendar.isDate(thursday, equalTo: start, toGranularity: .month),
            let next = calendar.date(byAdding: .day, value: 7, to: monday)
        {
            return next
        }
        return monday
    }

    /// The month a week belongs to: the one that holds its Thursday, as the ISO weeks do.
    public static func month(of monday: Date, calendar: Calendar = .current) -> Date {
        MonthLayout.start(of: calendar.date(byAdding: .day, value: 3, to: monday) ?? monday, calendar: calendar)
    }
}
