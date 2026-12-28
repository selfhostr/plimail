import Foundation
import Testing

@testable import PlimailKit

private func calendar(_ zone: String) -> Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: zone)!
    return calendar
}

private func date(_ calendar: Calendar, _ year: Int, _ month: Int, _ day: Int, _ hour: Int = 0, _ minute: Int = 0) -> Date {
    calendar.date(from: DateComponents(year: year, month: month, day: day, hour: hour, minute: minute))!
}

private func event(_ id: String, _ start: Date, _ end: Date, allDay: Bool = false, summary: String? = nil) -> CalendarEvent {
    CalendarEvent(id: id, eventId: id, calendarId: "c", summary: summary ?? id, allDay: allDay, start: start, end: end)
}

/// What the month view did for each cell before the index.
private func filtered(_ events: [CalendarEvent], on day: Date, _ calendar: Calendar) -> [String] {
    events.filter { $0.occurs(on: day, in: calendar) }
        .sorted { a, b in
            if a.allDay != b.allDay { return a.allDay }
            return a.start != b.start ? a.start < b.start : a.summary < b.summary
        }.map(\.id)
}

// Zones whose clock changes in the tested months; in Santiago and Havana a midnight does not exist or comes twice.
@Test(arguments: ["Europe/Zurich", "America/Santiago", "America/Havana", "Pacific/Auckland", "UTC"])
func indexGivesEachDayWhatOccursGives(zone: String) {
    let cal = calendar(zone)
    var events: [CalendarEvent] = []
    let first = date(cal, 2026, 3, 1)
    for n in 0..<600 {
        let start = first.addingTimeInterval(Double(n) * 15.25 * 3600)
        let lengths: [TimeInterval] = [0, 1800, 3600, 26 * 3600, 3 * 86_400, 23 * 3600]
        let length = lengths[n % 6]
        events.append(event("t\(n)", start, start.addingTimeInterval(length), summary: "s\(n % 7)"))
        if n % 5 == 0 {
            let day = cal.startOfDay(for: start)
            let after = cal.date(byAdding: .day, value: 1 + n % 3, to: day)!
            events.append(event("a\(n)", day, after, allDay: true))
        }
    }
    // Zero length at midnight, ends at midnight, longer than the index files day by day, and the same twice.
    let midnight = cal.startOfDay(for: date(cal, 2026, 6, 10, 12))
    events.append(event("zero", midnight, midnight))
    events.append(event("until", midnight.addingTimeInterval(-3600), midnight))
    events.append(event("years", date(cal, 2024, 1, 1, 9), date(cal, 2028, 1, 1, 9)))
    events.append(event("twin1", midnight, midnight.addingTimeInterval(60), summary: "twin"))
    events.append(event("twin2", midnight, midnight.addingTimeInterval(60), summary: "twin"))
    events.append(event("backwards", midnight.addingTimeInterval(7200), midnight.addingTimeInterval(3600)))

    let index = AgendaDayIndex(events, calendar: cal)
    var day = date(cal, 2026, 1, 1, 12)
    while day < date(cal, 2027, 6, 1) {
        #expect(index.events(on: day).map(\.id) == filtered(events, on: day, cal), "\(zone) \(day)")
        day = cal.date(byAdding: .day, value: 1, to: day)!
    }
}

@Test func indexFilesSeveralDaysAndAllDayFirst() {
    let cal = calendar("Europe/Zurich")
    let events = [
        event("late", date(cal, 2026, 10, 24, 23), date(cal, 2026, 10, 26, 1)),
        event("trip", date(cal, 2026, 10, 25), date(cal, 2026, 10, 26), allDay: true),
    ]
    let index = AgendaDayIndex(events, calendar: cal)
    // The 25th of October 2026 lasts 25 hours in Zurich.
    #expect(index.events(on: date(cal, 2026, 10, 24)).map(\.id) == ["late"])
    #expect(index.events(on: date(cal, 2026, 10, 25)).map(\.id) == ["trip", "late"])
    #expect(index.events(on: date(cal, 2026, 10, 26)).map(\.id) == ["late"])
    #expect(index.events(on: date(cal, 2026, 10, 27)).isEmpty)
}

@Test func daysAreFiledOnceUntilTheEventsOrTheZoneChange() {
    let zurich = calendar("Europe/Zurich")
    var events = [event("a", date(zurich, 2026, 5, 1, 23, 30), date(zurich, 2026, 5, 1, 23, 45))]
    let cache = AgendaDayCache()
    _ = cache.index(for: events, calendar: zurich)
    _ = cache.index(for: events, calendar: zurich)
    #expect(cache.builds == 1)
    let auckland = calendar("Pacific/Auckland")
    #expect(cache.index(for: events, calendar: auckland).events(on: date(auckland, 2026, 5, 2)).map(\.id) == ["a"])
    #expect(cache.builds == 2)
    events[0].awaitsAnswer = true
    #expect(cache.index(for: events, calendar: auckland).events(on: date(auckland, 2026, 5, 2))[0].awaitsAnswer)
    #expect(cache.builds == 3)
}

@Test func monthWeeksStartEachMonthOnTheWeekOfItsFirstThursday() {
    let cal = calendar("Europe/Zurich")
    var weeks = MonthWeeks(from: date(cal, 2026, 1, 1), to: date(cal, 2026, 3, 1), calendar: cal)
    weeks.extend(to: date(cal, 2027, 1, 1))
    #expect(weeks.mondays.first == date(cal, 2025, 12, 29))
    #expect(zip(weeks.mondays, weeks.mondays.dropFirst()).allSatisfy { cal.date(byAdding: .day, value: 7, to: $0) == $1 })
    let months = weeks.monthStarts.map { MonthWeeks.month(of: weeks.mondays[$0], calendar: cal) }
    #expect(months == (1...12).map { date(cal, 2026, $0, 1) })
    #expect(weeks.monthStarts.map { weeks.mondays[$0] } == months.map { MonthWeeks.topWeek(of: $0, calendar: cal) })
}
