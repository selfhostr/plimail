import Foundation
import Testing

@testable import PlimailKit

@Suite struct SnoozePresetsTests {
    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Europe/Zurich")!
        return calendar
    }

    private func date(_ day: Int, _ hour: Int, _ minute: Int = 0) -> Date {
        calendar.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour, minute: minute))!
    }

    @Test func thisEveningIsOfferedBefore17Only() {
        // Tuesday 8 December 2026.
        #expect(SnoozePresets.from(date(8, 16, 59), calendar: calendar).map(\.choice) == [.evening, .tomorrow, .weekend, .nextWeek])
        #expect(SnoozePresets.from(date(8, 17), calendar: calendar).map(\.choice) == [.tomorrow, .weekend, .nextWeek])
    }

    @Test func theTimes() {
        let presets = SnoozePresets.from(date(8, 10, 30), calendar: calendar)
        #expect(presets.map(\.until) == [date(8, 18), date(9, 8), date(12, 8), date(14, 8)])
    }

    @Test func fromFridayThereIsNoWeekendAndFromSundayNextWeekIsTomorrow() {
        #expect(SnoozePresets.from(date(11, 18), calendar: calendar).map(\.until) == [date(12, 8), date(14, 8)])
        #expect(SnoozePresets.from(date(13, 18), calendar: calendar).map(\.until) == [date(14, 8), date(14, 8)])
    }
}
