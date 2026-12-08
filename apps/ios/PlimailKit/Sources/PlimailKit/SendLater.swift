public import Foundation

/// The times "Envoyer plus tard" offers, the same as the web composer (`screens/compose/Schedule.tsx`).
public enum SendLater {
    /// One hour from now, to the minute.
    public static func inOneHour(from now: Date, calendar: Calendar = .current) -> Date {
        let later = calendar.date(byAdding: .hour, value: 1, to: now) ?? now.addingTimeInterval(3600)
        return calendar.dateInterval(of: .minute, for: later)?.start ?? later
    }

    /// Tomorrow at 08:00 local time.
    public static func tomorrowMorning(from now: Date, calendar: Calendar = .current) -> Date {
        let tomorrow = calendar.date(byAdding: .day, value: 1, to: now) ?? now.addingTimeInterval(86_400)
        return calendar.date(bySettingHour: 8, minute: 0, second: 0, of: tomorrow) ?? tomorrow
    }

    /// The next Monday (never today) at 08:00 local time.
    public static func nextMondayMorning(from now: Date, calendar: Calendar = .current) -> Date {
        let tomorrowStart = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: now)) ?? now
        return calendar.nextDate(
            after: tomorrowStart.addingTimeInterval(-1),
            matching: DateComponents(hour: 8, minute: 0, second: 0, weekday: 2), matchingPolicy: .nextTime)
            ?? tomorrowStart
    }
}
