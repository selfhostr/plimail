import Foundation
import Testing

@testable import PlimailWidgetData

private var utc: Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC")!
    return calendar
}

/// Monday 11 January 2027, midnight UTC.
private let monday = utc.date(from: DateComponents(year: 2027, month: 1, day: 11))!

/// `day` days after Monday, at `hour` (fractions are minutes).
private func at(_ day: Int, _ hour: Double) -> Date {
    monday.addingTimeInterval(Double(day) * 86_400 + hour * 3_600)
}

private let personal = "aa000001-0000-4000-8000-000000000001"
private let work = "aa000002-0000-4000-8000-000000000002"
private let home = "cc000001-0000-4000-8000-000000000001"
private let office = "cc000002-0000-4000-8000-000000000002"
private let family = "cc000003-0000-4000-8000-000000000003"
private let colleague = "cc000004-0000-4000-8000-000000000004"

private let calendars: [WidgetSnapshot.AgendaCalendar] = [
    .init(id: home, name: "Maison", color: "#2fd17c", accountId: personal, accountName: "Personnel", shared: false),
    .init(id: family, name: "Famille", color: "#7da9ff", accountId: personal, accountName: "Personnel", shared: false),
    .init(id: office, name: "Bureau", color: "#f2b033", accountId: work, accountName: "Travail", shared: false),
    .init(id: colleague, name: "Sophie", color: "#ff9a80", accountId: nil, accountName: nil, shared: true, owner: "Sophie"),
]

private func event(
    _ id: String, _ title: String? = nil, calendar: String?, from: Date, to: Date, allDay: Bool = false,
    uid: String? = nil
) -> WidgetSnapshot.Event {
    let color = calendars.first { $0.id == calendar }?.color
    return WidgetSnapshot.Event(
        id: id, title: title ?? id, location: nil, start: from, end: to, allDay: allDay, color: color,
        calendarId: calendar, uid: uid)
}

private func item(_ id: String, from: Date, to: Date, allDay: Bool = false) -> WidgetAgendaItem {
    WidgetAgendaItem.merging([event(id, calendar: home, from: from, to: to, allDay: allDay)])[0]
}

@Suite struct Duplicates {
    @Test func theSameUIDInTwoCalendarsIsOneCardInBothColours() {
        let items = WidgetAgendaItem.merging([
            event("a", "Point hebdo", calendar: office, from: at(0, 9), to: at(0, 10), uid: "x@example.org"),
            event("b", "Point hebdo (copie)", calendar: home, from: at(0, 9), to: at(0, 10.5), uid: "x@example.org"),
        ])
        #expect(items.count == 1)
        #expect(items[0].id == "a")
        #expect(items[0].colors == ["#f2b033", "#2fd17c"])
        #expect(items[0].calendarIds == [office, home])
    }

    @Test func withoutAUIDTheSameTitleStartAndEndAreOneCard() {
        let items = WidgetAgendaItem.merging([
            event("a", "Dîner chez Léa", calendar: home, from: at(0, 19), to: at(0, 22)),
            event("b", " diner  chez LÉA", calendar: family, from: at(0, 19), to: at(0, 22)),
        ])
        #expect(items.map(\.id) == ["a"])
        #expect(items[0].colors == ["#2fd17c", "#7da9ff"])
    }

    @Test func anotherEndAnotherStartOrAnotherTitleAreTwoCards() {
        let items = WidgetAgendaItem.merging([
            event("a", "Sport", calendar: home, from: at(0, 18), to: at(0, 19)),
            event("b", "Sport", calendar: family, from: at(0, 18), to: at(0, 19.5)),
            event("c", "Sport", calendar: office, from: at(1, 18), to: at(1, 19)),
            event("d", "Course", calendar: office, from: at(0, 18), to: at(0, 19)),
        ])
        #expect(items.map(\.id) == ["a", "b", "c", "d"])
    }

    @Test func theSameUIDOnAnotherDayIsAnotherOccurrence() {
        let items = WidgetAgendaItem.merging([
            event("a", "Yoga", calendar: home, from: at(0, 7), to: at(0, 8), uid: "yoga"),
            event("b", "Yoga", calendar: family, from: at(1, 7), to: at(1, 8), uid: "yoga"),
        ])
        #expect(items.count == 2)
    }

    @Test func twoAlikeEventsOfOneCalendarStayTwo() {
        let items = WidgetAgendaItem.merging([
            event("a", "Garde", calendar: home, from: at(0, 8), to: at(0, 12)),
            event("b", "Garde", calendar: home, from: at(0, 8), to: at(0, 12)),
            event("c", "Garde", calendar: family, from: at(0, 8), to: at(0, 12)),
        ])
        // The third joins the first card, the second keeps its own.
        #expect(items.map(\.id) == ["a", "b"])
        #expect(items[0].calendarIds == [home, family])
        #expect(items[1].calendarIds == [home])
    }

    @Test func oneColourOnceAndTwoAtMost() {
        let sameColour = WidgetSnapshot.AgendaCalendar(
            id: "same", name: "Copie", color: "#2FD17C", accountId: personal, accountName: nil, shared: false)
        var copy = event("b", "Réunion", calendar: sameColour.id, from: at(0, 9), to: at(0, 10))
        copy.color = sameColour.color
        let items = WidgetAgendaItem.merging([
            event("a", "Réunion", calendar: home, from: at(0, 9), to: at(0, 10)),
            copy,
            event("c", "Réunion", calendar: office, from: at(0, 9), to: at(0, 10)),
            event("d", "Réunion", calendar: colleague, from: at(0, 9), to: at(0, 10)),
        ])
        #expect(items.count == 1)
        #expect(items[0].colors == ["#2fd17c", "#f2b033"])
        #expect(items[0].calendarIds.count == 4)
    }

    @Test func theWidgetListsEachCardOnceByStart() {
        let shot = WidgetSnapshot(
            updatedAt: at(0, 8), accounts: [], messages: [],
            events: [
                event("a", "Point", calendar: office, from: at(0, 9), to: at(0, 10)),
                event("b", "Point", calendar: colleague, from: at(0, 9), to: at(0, 10)),
                event("c", "Sport", calendar: home, from: at(0, 18), to: at(0, 19)),
            ],
            calendars: calendars, hidesContent: false)
        let items = shot.agendaItems(at: at(0, 8), limit: 5)
        #expect(items.count == 2)
        #expect(items.first?.colors.count == 2)
        #expect(items.last?.id == "c")
        #expect(shot.agendaItems(at: at(0, 8), limit: 1).count == 1)
    }
}

@Suite struct Configuration {
    private let shot = WidgetSnapshot(
        updatedAt: at(0, 8), accounts: [], messages: [],
        events: [
            event("home", calendar: home, from: at(0, 9), to: at(0, 10)),
            event("family", calendar: family, from: at(0, 10), to: at(0, 11)),
            event("office", calendar: office, from: at(0, 11), to: at(0, 12)),
            event("shared", calendar: colleague, from: at(0, 12), to: at(0, 13)),
            event("old", calendar: nil, from: at(0, 13), to: at(0, 14)),
        ],
        calendars: calendars, hidesContent: false)

    private func shown(_ filter: WidgetAgendaFilter) -> [String] {
        shot.agendaItems(at: at(0, 8), filter: filter, limit: 10).map(\.id)
    }

    @Test func everythingShowsEveryCalendar() {
        #expect(shown(.everything) == ["home", "family", "office", "shared", "old"])
        #expect(shown(WidgetAgendaFilter(accountIds: nil, calendarIds: [])) == shown(.everything))
    }

    @Test func someAccountsShowTheirCalendarsAndTheSharedOnes() {
        let filter = WidgetAgendaFilter(accountIds: [personal.uppercased()], calendarIds: nil)
        #expect(shown(filter) == ["home", "family", "shared"])
    }

    @Test func tickedCalendarsAreTheOnlyOnesShown() {
        #expect(shown(WidgetAgendaFilter(accountIds: nil, calendarIds: [family, colleague])) == ["family", "shared"])
    }

    @Test func aTickedCalendarOfAnAccountNotChosenStaysHidden() {
        let filter = WidgetAgendaFilter(accountIds: [personal], calendarIds: [home, office, colleague])
        #expect(shown(filter) == ["home", "shared"])
    }

    @Test func noAccountChosenLeavesTheSharedCalendarsOnly() {
        #expect(shown(WidgetAgendaFilter(accountIds: [], calendarIds: nil)) == ["shared"])
    }

    @Test func hiddenContentKeepsTheCalendarsOut() {
        let hidden = WidgetSnapshot(
            updatedAt: at(0, 8), accounts: [], messages: [], events: [], calendars: calendars, hidesContent: true)
        #expect(hidden.calendars == nil)
        #expect(shot.withoutContent().calendars == nil)
    }

    @Test func aSnapshotWithoutCalendarsStillReads() throws {
        let old = #"{"version":1,"updatedAt":0,"accounts":[],"messages":[],"hidesContent":false,"pushed":[],"#
            + #""events":[{"id":"e","title":"T","start":0,"end":3600,"allDay":false}]}"#
        let shot = try JSONDecoder().decode(WidgetSnapshot.self, from: Data(old.utf8))
        #expect(shot.calendars == nil)
        #expect(shot.events?.first?.calendarId == nil)
        #expect(shot.events?.first?.uid == nil)
    }
}

@Suite struct WeekLayout {
    @Test func sevenColumnsFromTodayOverEightToTwentyByDefault() {
        let week = WidgetWeek.layout([], from: at(2, 15), calendar: utc)
        #expect(week.days.count == 7)
        #expect(week.days.first?.day == at(2, 0))
        #expect(week.days.last?.day == at(8, 0))
        #expect(week.firstHour == 8 && week.lastHour == 20)
    }

    @Test func aBarSitsAtItsHoursInItsDay() throws {
        let week = WidgetWeek.layout([item("a", from: at(1, 9), to: at(1, 11))], from: at(0, 7), calendar: utc)
        #expect(week.days[0].bars.isEmpty)
        let bar = try #require(week.days[1].bars.first)
        #expect(abs(bar.top - 1.0 / 12) < 1e-9)
        #expect(abs(bar.height - 2.0 / 12) < 1e-9)
        #expect(bar.lane == 0 && bar.lanes == 1)
    }

    @Test func theHoursWidenToTheEarliestStartAndTheLatestEnd() {
        let week = WidgetWeek.layout(
            [item("early", from: at(0, 6.5), to: at(0, 7.5)), item("late", from: at(3, 21), to: at(3, 22.25))],
            from: at(0, 6), calendar: utc)
        #expect(week.firstHour == 6 && week.lastHour == 23)
        #expect(abs(week.days[0].bars[0].top - 0.5 / 17) < 1e-9)
    }

    @Test func aShortEventKeepsTheMinimumHeightAndStaysInTheColumn() throws {
        let week = WidgetWeek.layout(
            [item("call", from: at(0, 12), to: at(0, 12.1)), item("late", from: at(0, 19.9), to: at(0, 20))],
            from: at(0, 8), minimumHeight: 0.1, calendar: utc)
        let bars = week.days[0].bars
        #expect(bars.map(\.height) == [0.1, 0.1])
        let last = try #require(bars.last)
        #expect(abs(last.top + last.height - 1) < 1e-9)
    }

    @Test func overlappingEventsShareTheWidthAndTheOthersKeepIt() {
        let week = WidgetWeek.layout(
            [
                item("a", from: at(0, 9), to: at(0, 11)), item("b", from: at(0, 10), to: at(0, 12)),
                item("c", from: at(0, 14), to: at(0, 15)),
            ],
            from: at(0, 8), calendar: utc)
        let bars = week.days[0].bars
        #expect(bars.map(\.item.id) == ["a", "b", "c"])
        #expect(bars.map(\.lane) == [0, 1, 0])
        #expect(bars.map(\.lanes) == [2, 2, 1])
    }

    @Test func aFreedLaneIsTakenAgainInTheSameCluster() {
        // b overlaps a and c, which do not overlap each other: two lanes, c back in the first.
        let week = WidgetWeek.layout(
            [
                item("a", from: at(0, 9), to: at(0, 10)), item("b", from: at(0, 9.5), to: at(0, 12)),
                item("c", from: at(0, 10), to: at(0, 11)),
            ],
            from: at(0, 8), minimumHeight: 0, calendar: utc)
        #expect(week.days[0].bars.map(\.lane) == [0, 1, 0])
        #expect(week.days[0].bars.map(\.lanes) == [2, 2, 2])
    }

    @Test func pastTheLanesTheEventsAreCounted() {
        let all = (0..<5).map { item("e\($0)", from: at(0, 9), to: at(0, 10)) }
        let week = WidgetWeek.layout(all, from: at(0, 8), maxLanes: 3, calendar: utc)
        #expect(week.days[0].bars.count == 3)
        #expect(week.days[0].bars.allSatisfy { $0.lanes == 3 })
        #expect(week.days[0].hidden == 2)
    }

    @Test func anEventOverMidnightHasABarEachDay() {
        let week = WidgetWeek.layout([item("night", from: at(0, 22), to: at(1, 2))], from: at(0, 8), calendar: utc)
        #expect(week.firstHour == 0 && week.lastHour == 24)
        let first = week.days[0].bars[0]
        #expect(abs(first.top - 22.0 / 24) < 1e-9 && abs(first.height - 2.0 / 24) < 1e-9)
        let second = week.days[1].bars[0]
        #expect(second.top == 0 && abs(second.height - 2.0 / 24) < 1e-9)
        #expect(week.days[2].bars.isEmpty)
    }

    @Test func anEventEndingAtMidnightEndsThatDay() {
        let week = WidgetWeek.layout([item("eve", from: at(0, 21), to: at(1, 0))], from: at(0, 8), calendar: utc)
        #expect(week.lastHour == 24)
        #expect(week.days[0].bars.count == 1)
        #expect(week.days[1].bars.isEmpty)
    }

    @Test func allDayEventsGoOverEachDayTheyCover() {
        let week = WidgetWeek.layout(
            [item("trip", from: at(1, 0), to: at(3, 0), allDay: true)], from: at(0, 8), calendar: utc)
        #expect(week.days.map { $0.allDay.map(\.id) } == [[], ["trip"], ["trip"], [], [], [], []])
        #expect(week.days.allSatisfy { $0.bars.isEmpty })
        #expect(week.firstHour == 8 && week.lastHour == 20)
    }
}
