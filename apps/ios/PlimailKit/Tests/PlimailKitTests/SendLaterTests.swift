import Foundation
import Testing

@testable import PlimailKit

@Suite struct SendLaterTests {
    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Europe/Zurich")!
        return calendar
    }

    private func date(_ day: Int, _ hour: Int, _ minute: Int, _ second: Int = 0) -> Date {
        calendar.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour, minute: minute, second: second))!
    }

    @Test func oneHourFromNowToTheMinute() {
        #expect(SendLater.inOneHour(from: date(7, 14, 42, 30), calendar: calendar) == date(7, 15, 42))
    }

    @Test func tomorrowMorningIsEightTheNextDay() {
        #expect(SendLater.tomorrowMorning(from: date(7, 23, 50), calendar: calendar) == date(8, 8, 0))
    }

    @Test func nextMondayIsNeverToday() {
        // 7 December 2026 is a Monday: the preset is the Monday after. From a Friday or a Sunday it is that Monday.
        #expect(SendLater.nextMondayMorning(from: date(7, 9, 0), calendar: calendar) == date(14, 8, 0))
        #expect(SendLater.nextMondayMorning(from: date(7, 7, 0), calendar: calendar) == date(14, 8, 0))
        #expect(SendLater.nextMondayMorning(from: date(11, 20, 0), calendar: calendar) == date(14, 8, 0))
        #expect(SendLater.nextMondayMorning(from: date(13, 20, 0), calendar: calendar) == date(14, 8, 0))
    }
}
