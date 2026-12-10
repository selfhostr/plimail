import Foundation
import Testing

@testable import PlimailKit

private var utc: Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC")!
    return calendar
}

/// 2026-12-<day> at <hour>:<minute>, UTC.
private func at(_ day: Int, _ hour: Int = 0, _ minute: Int = 0) -> Date {
    utc.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour, minute: minute))!
}

private func event(_ id: String, _ start: Date, _ end: Date, allDay: Bool = false) -> CalendarEvent {
    CalendarEvent(id: id, eventId: id, calendarId: "c", summary: id, allDay: allDay, start: start, end: end)
}

@Suite struct DayGrid {
    @Test func timedEventsSitAtTheirMinutes() {
        let blocks = DayLayout.blocks([event("a", at(10, 9, 15), at(10, 10, 45))], on: at(10), calendar: utc)
        #expect(blocks.count == 1)
        #expect(blocks[0].startMinute == 555)
        #expect(blocks[0].endMinute == 645)
        #expect(blocks[0].column == 0)
        #expect(blocks[0].columns == 1)
    }

    @Test func overlappingEventsGoSideBySide() {
        let events = [
            event("a", at(10, 9), at(10, 11)),
            event("b", at(10, 10), at(10, 12)),
            event("c", at(10, 11), at(10, 13)),
            // After the group: a column of its own.
            event("d", at(10, 14), at(10, 15)),
        ]
        let blocks = Dictionary(uniqueKeysWithValues: DayLayout.blocks(events, on: at(10), calendar: utc).map { ($0.id, $0) })
        #expect(blocks["a"]?.column == 0)
        #expect(blocks["b"]?.column == 1)
        // a has ended when c starts: c takes its column back.
        #expect(blocks["c"]?.column == 0)
        #expect([blocks["a"], blocks["b"], blocks["c"]].map { $0?.columns } == [2, 2, 2])
        #expect(blocks["d"]?.column == 0)
        #expect(blocks["d"]?.columns == 1)
    }

    @Test func eventsThatTouchDoNotOverlap() {
        let blocks = DayLayout.blocks(
            [event("a", at(10, 9), at(10, 10)), event("b", at(10, 10), at(10, 11))], on: at(10), calendar: utc)
        #expect(blocks.map(\.columns) == [1, 1])
    }

    @Test func aShortEventIsLaidOutAtItsDrawnLength() {
        let events = [event("a", at(10, 9), at(10, 9, 5)), event("b", at(10, 9, 10), at(10, 10))]
        #expect(DayLayout.blocks(events, on: at(10), calendar: utc).map(\.columns) == [1, 1])
        #expect(DayLayout.blocks(events, on: at(10), minimumMinutes: 20, calendar: utc).map(\.columns) == [2, 2])
    }

    @Test func twoZeroLengthEventsAtOneTimeGoSideBySide() {
        let events = [event("a", at(10, 9), at(10, 9)), event("b", at(10, 9), at(10, 9))]
        let blocks = DayLayout.blocks(events, on: at(10), calendar: utc)
        #expect(blocks.map(\.column).sorted() == [0, 1])
        #expect(blocks.allSatisfy { $0.startMinute == 540 && $0.endMinute == 540 })
    }

    @Test func anEventOverMidnightIsCutAtTheEdgesOfEachDay() {
        let night = event("n", at(10, 22), at(11, 2))
        let first = DayLayout.blocks([night], on: at(10), calendar: utc)
        let second = DayLayout.blocks([night], on: at(11), calendar: utc)
        #expect(first.map(\.startMinute) == [1320])
        #expect(first.map(\.endMinute) == [1440])
        #expect(second.map(\.startMinute) == [0])
        #expect(second.map(\.endMinute) == [120])
        // It ends at midnight: nothing on the day after.
        #expect(DayLayout.blocks([event("e", at(10, 23), at(11))], on: at(11), calendar: utc).isEmpty)
    }

    @Test func allDayEventsAndThoseThatCoverTheDayGoInTheTopRow() {
        let events = [
            event("holiday", at(10), at(11), allDay: true),
            event("conference", at(9, 8), at(12, 18)),
            event("meeting", at(10, 9), at(10, 10)),
        ]
        #expect(DayLayout.allDay(events, on: at(10), calendar: utc).map(\.id) == ["conference", "holiday"])
        #expect(DayLayout.blocks(events, on: at(10), calendar: utc).map(\.id) == ["meeting"])
        // On its first day it starts at 8:00: on the grid.
        #expect(DayLayout.blocks(events, on: at(9), calendar: utc).map(\.id) == ["conference"])
        #expect(DayLayout.allDay(events, on: at(11), calendar: utc).map(\.id) == ["conference"])
    }
}

@Suite struct MonthGrid {
    @Test func weeksStartOnMondayWithBlanksOutsideTheMonth() {
        // December 2026 starts on a Tuesday and ends on a Thursday.
        let weeks = MonthLayout.weeks(of: at(17), calendar: utc)
        #expect(weeks.count == 5)
        #expect(weeks.allSatisfy { $0.count == 7 })
        #expect(weeks[0].map { $0.map { utc.component(.day, from: $0) } } == [nil, 1, 2, 3, 4, 5, 6])
        #expect(weeks[4].map { $0.map { utc.component(.day, from: $0) } } == [28, 29, 30, 31, nil, nil, nil])
    }

    @Test func aMonthThatStartsOnMondayHasNoLeadingBlank() {
        // February 2027 starts on a Monday.
        let february = utc.date(from: DateComponents(year: 2027, month: 2, day: 14))!
        let weeks = MonthLayout.weeks(of: february, calendar: utc)
        #expect(weeks.count == 4)
        #expect(weeks[0][0].map { utc.component(.day, from: $0) } == 1)
    }

    @Test func monthsAroundADate() {
        let months = MonthLayout.months(around: at(17, 15), before: 1, after: 2, calendar: utc)
        let labels = months.map { utc.dateComponents([.year, .month, .day, .hour], from: $0) }
        #expect(labels.map(\.month) == [11, 12, 1, 2])
        #expect(labels.map(\.year) == [2026, 2026, 2027, 2027])
        #expect(labels.allSatisfy { $0.day == 1 && $0.hour == 0 })
    }
}

@Suite struct LoadRanges {
    @Test func theGridLoadsAroundTheWeekOfItsFirstDay() {
        // Thursday 2026-12-10: its week starts on Monday the 7th.
        let range = AgendaRange.days(around: at(10, 15), calendar: utc)
        #expect(range.start == utc.date(from: DateComponents(year: 2026, month: 11, day: 30)))
        #expect(range.end == at(28))
        // The other days of that week ask for the same range: no reload on each swipe.
        #expect(AgendaRange.days(around: at(13, 8), calendar: utc).start == range.start)
        #expect(AgendaRange.days(around: at(14), calendar: utc).start == at(7))
    }

    @Test func theMonthViewLoadsTheMonthsAroundTheOneOnScreen() {
        let range = AgendaRange.months(around: at(17), calendar: utc)
        #expect(range.start == utc.date(from: DateComponents(year: 2026, month: 11, day: 1)))
        #expect(range.end == utc.date(from: DateComponents(year: 2027, month: 3, day: 1)))
    }
}
