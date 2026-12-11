public import Foundation

// The pure side of the single-day view: the thin bar over the grid (the events of the day between two hours),
// the free time under it, and which days of the week strip have something on them.

/// The bar of one day, between `startHour` and `endHour`: positions are fractions of its width, 0...1.
public enum DayTimeline {
    /// The hours the bar covers.
    public static let startHour = 8
    public static let endHour = 20

    /// A timed event on the bar.
    public struct Segment: Sendable, Hashable, Identifiable {
        public var id: String
        public var calendarId: String
        /// 0...1: where it starts.
        public var start: Double
        /// Its share of the width, more than 0 and at most `1 - start`.
        public var length: Double
    }

    /// A stretch of free time, in minutes from midnight.
    public struct FreeRange: Sendable, Hashable {
        public var start: Int
        public var end: Int

        /// It runs to the end of the window: "dès 16:00" rather than "de 16:00 à 20:00".
        public func runsToEnd(endHour: Int = DayTimeline.endHour) -> Bool { end >= endHour * 60 }
    }

    /// The timed events of `day` that touch the window, clipped to it. Events outside it, all-day ones and
    /// zero-length ones are left out.
    public static func segments(
        _ events: [CalendarEvent], on day: Date, startHour: Int = startHour, endHour: Int = endHour,
        calendar: Calendar = .current
    ) -> [Segment] {
        let first = startHour * 60
        let span = Double((endHour - startHour) * 60)
        guard span > 0 else { return [] }
        return DayLayout.blocks(events, on: day, calendar: calendar).compactMap { block in
            let start = max(block.startMinute, first)
            let end = min(block.endMinute, endHour * 60)
            guard end > start else { return nil }
            return Segment(
                id: block.event.id, calendarId: block.event.calendarId,
                start: Double(start - first) / span, length: Double(end - start) / span)
        }
    }

    /// Where `minute` (from midnight) falls on the bar, or nil when it is outside the window.
    public static func position(ofMinute minute: Int, startHour: Int = startHour, endHour: Int = endHour) -> Double? {
        guard endHour > startHour, minute >= startHour * 60, minute <= endHour * 60 else { return nil }
        return Double(minute - startHour * 60) / Double((endHour - startHour) * 60)
    }

    /// The minutes of the day without a timed event, inside the window, in order. A gap shorter than
    /// `minimumMinutes` is not worth saying.
    public static func freeRanges(
        _ events: [CalendarEvent], on day: Date, startHour: Int = startHour, endHour: Int = endHour,
        minimumMinutes: Int = 30, calendar: Calendar = .current
    ) -> [FreeRange] {
        let first = startHour * 60
        let last = endHour * 60
        guard last > first else { return [] }
        let busy = DayLayout.blocks(events, on: day, calendar: calendar)
            .map { (start: max($0.startMinute, first), end: min($0.endMinute, last)) }
            .filter { $0.end > $0.start }
            .sorted { $0.start < $1.start }
        var free: [FreeRange] = []
        var cursor = first
        for slot in busy {
            if slot.start - cursor >= minimumMinutes { free.append(FreeRange(start: cursor, end: slot.start)) }
            cursor = max(cursor, slot.end)
        }
        if last - cursor >= minimumMinutes { free.append(FreeRange(start: cursor, end: last)) }
        return free
    }

    /// How many events fall on `day`, all-day ones included.
    public static func count(_ events: [CalendarEvent], on day: Date, calendar: Calendar = .current) -> Int {
        events.filter { $0.occurs(on: day, in: calendar) }.count
    }
}

/// The days of the strip that have an event.
public enum WeekStrip {
    /// The start of each day among `days` on which at least one event falls.
    public static func daysWithEvents(
        _ events: [CalendarEvent], among days: [Date], calendar: Calendar = .current
    ) -> Set<Date> {
        Set(days.filter { day in events.contains { $0.occurs(on: day, in: calendar) } }.map { calendar.startOfDay(for: $0) })
    }
}
