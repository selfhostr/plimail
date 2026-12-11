import Foundation
import Testing

@testable import PlimailWidgetData

private let utc = TimeZone(identifier: "UTC")!
private let fr = Locale(identifier: "fr_CH")
private let us = Locale(identifier: "en_US")
/// 2027-01-15 13:05 UTC.
private let afternoon = Date(timeIntervalSince1970: 1_800_018_300)

/// ICU puts a narrow no-break space before AM and PM.
private func plain(_ text: String) -> String {
    text.replacingOccurrences(of: "\u{202F}", with: " ").replacingOccurrences(of: "\u{00A0}", with: " ")
}

@Suite struct TimeFormats {
    @Test func automaticFollowsTheLanguage() {
        #expect(TimeFormat.auto.time(afternoon, locale: fr, timeZone: utc) == "13:05")
        #expect(plain(TimeFormat.auto.time(afternoon, locale: us, timeZone: utc)) == "1:05 PM")
        #expect(TimeFormat.auto.uses24Hour(locale: fr))
        #expect(!TimeFormat.auto.uses24Hour(locale: us))
    }

    @Test func twentyFourHoursWhateverTheLanguage() {
        #expect(TimeFormat.twentyFourHour.time(afternoon, locale: us, timeZone: utc) == "13:05")
        #expect(TimeFormat.twentyFourHour.time(afternoon.addingTimeInterval(-4 * 3600), locale: us, timeZone: utc) == "09:05")
        #expect(TimeFormat.twentyFourHour.uses24Hour(locale: us))
    }

    @Test func twelveHoursWhateverTheLanguage() {
        let shown = plain(TimeFormat.twelveHour.time(afternoon, locale: fr, timeZone: utc))
        #expect(shown.hasPrefix("1:05 "))
        #expect(!shown.contains("13"))
        #expect(!TimeFormat.twelveHour.uses24Hour(locale: fr))
    }

    @Test func rangeAndGridHours() {
        let end = afternoon.addingTimeInterval(3300)
        #expect(TimeFormat.twentyFourHour.range(afternoon, end, locale: fr, timeZone: utc) == "13:05 – 14:00")
        #expect(TimeFormat.twentyFourHour.hour(end, locale: us, timeZone: utc) == "14:00")
        #expect(plain(TimeFormat.twelveHour.hour(end, locale: us, timeZone: utc)) == "2 PM")
    }

    @Test func aDayAndATime() {
        #expect(TimeFormat.twentyFourHour.dayAndTime(afternoon, locale: fr, timeZone: utc) == "vendredi 15 janvier, 13:05")
        #expect(plain(TimeFormat.twelveHour.dayAndTime(afternoon, locale: fr, timeZone: utc)).hasPrefix("vendredi 15 janvier, 1:05 "))
    }

    @Test func theAPIValueAndAnUnknownOne() {
        #expect(TimeFormat(preference: "12") == .twelveHour)
        #expect(TimeFormat(preference: "24") == .twentyFourHour)
        #expect(TimeFormat(preference: "auto") == .auto)
        #expect(TimeFormat(preference: "13") == .auto)
        #expect(TimeFormat(preference: nil) == .auto)
    }

    @Test func keptForTheWidgets() throws {
        let suite = "time-format-tests-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        #expect(TimeFormat.stored(in: defaults) == .auto)
        #expect(TimeFormat.twelveHour.store(in: defaults))
        #expect(TimeFormat.stored(in: defaults) == .twelveHour)
        #expect(!TimeFormat.twelveHour.store(in: defaults))
        #expect(TimeFormat.stored(in: nil) == .auto)
    }
}

private let day = 86_400.0

private func event(_ id: String, start: Double, end: Double, allDay: Bool = false) -> WidgetSnapshot.Event {
    WidgetSnapshot.Event(
        id: id, title: id, location: nil, start: afternoon.addingTimeInterval(start * 60),
        end: afternoon.addingTimeInterval(end * 60), allDay: allDay, color: nil)
}

private func agenda(_ events: [WidgetSnapshot.Event]) -> WidgetSnapshot {
    WidgetSnapshot(
        updatedAt: afternoon, accounts: [], messages: [], events: events, todos: nil, todosReadAt: nil,
        hidesContent: false)
}

@Suite struct AgendaDays {
    let metrics = WidgetAgendaMetrics(header: 15, row: 32, gap: 8, dayGap: 14)
    var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = utc
        return calendar
    }

    @Test func eachDayIsNamedOnceAndWhatIsUnderWayCountsForToday() {
        let shot = agenda([
            event("now", start: -30, end: 30), event("later", start: 60, end: 120),
            event("tomorrow", start: day / 60, end: day / 60 + 60), event("past", start: -120, end: -60),
        ])
        let days = shot.agendaDays(at: afternoon, height: 1000, metrics: metrics, calendar: calendar)
        #expect(days.map { $0.events.map(\.id) } == [["now", "later"], ["tomorrow"]])
        #expect(days.first?.day == calendar.startOfDay(for: afternoon))
    }

    @Test func nothingIsCutAtTheBottom() {
        let shot = agenda([
            event("a", start: 10, end: 20), event("b", start: 30, end: 40), event("c", start: 50, end: 60),
            event("d", start: day / 60, end: day / 60 + 60),
        ])
        // The medium widget: a name and three events (15 + 3 × 40 = 135); the next day's would need 69 more.
        let medium = shot.agendaDays(at: afternoon, height: 142, metrics: metrics, calendar: calendar)
        #expect(medium.map { $0.events.map(\.id) } == [["a", "b", "c"]])
        // One point short of the third event.
        let short = shot.agendaDays(at: afternoon, height: 134, metrics: metrics, calendar: calendar)
        #expect(short.map { $0.events.map(\.id) } == [["a", "b"]])
        // A day whose name fits but not one event is left out.
        let large = shot.agendaDays(at: afternoon, height: 135 + 14 + 15 + 8 + 31, metrics: metrics, calendar: calendar)
        #expect(large.count == 1)
    }

    @Test func allDayEventsCanBeLeftOut() {
        let shot = agenda([event("all", start: -60, end: day / 60, allDay: true), event("timed", start: 10, end: 20)])
        let days = shot.agendaDays(
            at: afternoon, height: 1000, metrics: metrics, includesAllDay: false, calendar: calendar)
        #expect(days.flatMap(\.events).map(\.id) == ["timed"])
    }
}
