public import Foundation

// Where the agenda's views put things: the events of a day on the hour grid, the weeks of a month, and the
// ranges the events are loaded for. Pure, so the tests can pin them down without a screen.

/// The events of one day on the hour grid: timed events at their minutes, side by side where they overlap; the
/// all-day ones (and those that cover the whole day) in the row at the top.
public enum DayLayout {
    /// A timed event on the grid. Minutes count from midnight on the clock (a DST day still has 24 rows).
    public struct Block: Sendable, Hashable, Identifiable {
        public var event: CalendarEvent
        /// 0..<1440: where it starts on this day (0 when it began the day before).
        public var startMinute: Int
        /// startMinute...1440: where it ends on this day (1440 when it runs into the next day).
        public var endMinute: Int
        /// Its column among the events it overlaps, from 0.
        public var column: Int
        /// How many columns its group of overlapping events needs.
        public var columns: Int

        public var id: String { event.id }
    }

    /// The all-day events of `day`, and the timed ones that cover all of it, in their order of start then title.
    public static func allDay(_ events: [CalendarEvent], on day: Date, calendar: Calendar = .current) -> [CalendarEvent] {
        let dayStart = calendar.startOfDay(for: day)
        guard let dayEnd = calendar.date(byAdding: .day, value: 1, to: dayStart) else { return [] }
        return events.filter { event in
            guard event.occurs(on: day, in: calendar) else { return false }
            return event.allDay || (event.start <= dayStart && event.end >= dayEnd)
        }
        .sorted { a, b in a.start != b.start ? a.start < b.start : a.summary < b.summary }
    }

    /// The timed events of `day` placed on the grid. An event shorter than `minimumMinutes` is laid out as if it
    /// lasted that long, so the block the screen draws for it never covers another one.
    public static func blocks(
        _ events: [CalendarEvent], on day: Date, minimumMinutes: Int = 0, calendar: Calendar = .current
    ) -> [Block] {
        let dayStart = calendar.startOfDay(for: day)
        guard let dayEnd = calendar.date(byAdding: .day, value: 1, to: dayStart) else { return [] }
        let all = Set(allDay(events, on: day, calendar: calendar).map(\.id))
        let clock = { (date: Date) -> Int in
            let c = calendar.dateComponents([.hour, .minute], from: date)
            return (c.hour ?? 0) * 60 + (c.minute ?? 0)
        }
        struct Placed {
            var block: Block
            /// Where the drawn block ends, which is what overlaps.
            var layoutEnd: Int
        }
        var placed: [Placed] = events.compactMap { event in
            guard !event.allDay, !all.contains(event.id), event.occurs(on: day, in: calendar) else { return nil }
            let start = event.start <= dayStart ? 0 : min(clock(event.start), 1439)
            let end = event.end >= dayEnd ? 1440 : max(clock(event.end), start)
            let block = Block(event: event, startMinute: start, endMinute: end, column: 0, columns: 1)
            return Placed(block: block, layoutEnd: min(max(end, start + minimumMinutes), 1440))
        }
        placed.sort { a, b in
            if a.block.startMinute != b.block.startMinute { return a.block.startMinute < b.block.startMinute }
            if a.layoutEnd != b.layoutEnd { return a.layoutEnd > b.layoutEnd }
            return a.block.event.id < b.block.event.id
        }
        // Groups of events that overlap one another, one after the other; in each, an event takes the first
        // column that is free at its start, and every event of the group shares the group's number of columns.
        var result: [Block] = []
        var group: [Placed] = []
        var columnEnds: [Int] = []
        var groupEnd = 0
        func closeGroup() {
            for item in group {
                var block = item.block
                block.columns = max(columnEnds.count, 1)
                result.append(block)
            }
            group = []
            columnEnds = []
        }
        for var item in placed {
            if !group.isEmpty, item.block.startMinute >= groupEnd { closeGroup() }
            // A zero-length event holds its minute, so another one at the same time goes beside it.
            let end = max(item.layoutEnd, item.block.startMinute + 1)
            if let free = columnEnds.firstIndex(where: { $0 <= item.block.startMinute }) {
                item.block.column = free
                columnEnds[free] = end
            } else {
                item.block.column = columnEnds.count
                columnEnds.append(end)
            }
            groupEnd = group.isEmpty ? end : max(groupEnd, end)
            group.append(item)
        }
        closeGroup()
        return result
    }
}

/// The month view: the months one after the other, each in whole weeks, Monday first.
public enum MonthLayout {
    /// The first day of the month that holds `date`.
    public static func start(of date: Date, calendar: Calendar = .current) -> Date {
        calendar.dateInterval(of: .month, for: date)?.start ?? calendar.startOfDay(for: date)
    }

    /// The first days of the months from `before` months before the month of `date` to `after` months after it.
    public static func months(around date: Date, before: Int, after: Int, calendar: Calendar = .current) -> [Date] {
        let first = start(of: date, calendar: calendar)
        return (-before...after).compactMap { calendar.date(byAdding: .month, value: $0, to: first) }
    }

    /// The weeks of the month that holds `date`, seven slots each from Monday; nil for a day of another month.
    public static func weeks(of date: Date, calendar: Calendar = .current) -> [[Date?]] {
        let first = start(of: date, calendar: calendar)
        guard let count = calendar.range(of: .day, in: .month, for: first)?.count else { return [] }
        let lead = weekdayIndex(of: first, calendar: calendar)
        var slots: [Date?] = Array(repeating: nil, count: lead)
        slots += (0..<count).map { calendar.date(byAdding: .day, value: $0, to: first) }
        if slots.count % 7 != 0 { slots += Array(repeating: nil, count: 7 - slots.count % 7) }
        return stride(from: 0, to: slots.count, by: 7).map { Array(slots[$0..<($0 + 7)]) }
    }

    /// 0 for Monday to 6 for Sunday, whatever the locale's first weekday.
    public static func weekdayIndex(of date: Date, calendar: Calendar = .current) -> Int {
        (calendar.component(.weekday, from: date) + 5) % 7
    }
}

/// The days the events are loaded for, wide enough that a swipe or a scroll rarely needs a new request.
public enum AgendaRange {
    /// The hour grid: from the week before the one that holds `first` to two weeks after it, so the days on screen
    /// and the ones a swipe brings in are loaded, and the range only changes when the first day changes week.
    public static func days(around first: Date, calendar: Calendar = .current) -> (start: Date, end: Date) {
        let monday = Week.days(around: first, calendar: calendar).first ?? calendar.startOfDay(for: first)
        let start = calendar.date(byAdding: .day, value: -7, to: monday) ?? monday
        let end = calendar.date(byAdding: .day, value: 21, to: monday) ?? monday
        return (start, end)
    }

    /// The month view: from the month before the one at the top of the screen to two months after it.
    public static func months(around month: Date, calendar: Calendar = .current) -> (start: Date, end: Date) {
        let first = MonthLayout.start(of: month, calendar: calendar)
        let start = calendar.date(byAdding: .month, value: -1, to: first) ?? first
        let end = calendar.date(byAdding: .month, value: 3, to: first) ?? first
        return (start, end)
    }
}
