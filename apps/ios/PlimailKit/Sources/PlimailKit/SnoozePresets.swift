public import Foundation

/// One choice of « Plus tard… »: when the mail comes back.
public struct SnoozePreset: Sendable, Hashable, Identifiable {
    public enum Choice: String, Sendable, Hashable {
        case evening, tomorrow, weekend, nextWeek
    }

    public var choice: Choice
    public var until: Date
    public var id: String { choice.rawValue }
}

public enum SnoozePresets {
    /// The same choices as the web (`screens/mail/snooze.tsx`): this evening at 18:00 (before 17:00), tomorrow 08:00,
    /// Saturday 08:00 (Monday to Thursday), next Monday 08:00. All within the server's 30 days.
    public static func from(_ now: Date, calendar: Calendar = .current) -> [SnoozePreset] {
        func at(_ days: Int, _ hour: Int) -> Date {
            let day = calendar.date(byAdding: .day, value: days, to: now) ?? now
            return calendar.date(bySettingHour: hour, minute: 0, second: 0, of: day) ?? day
        }
        let weekday = calendar.component(.weekday, from: now) - 1  // 0 Sunday ... 6 Saturday
        var out: [SnoozePreset] = []
        if calendar.component(.hour, from: now) < 17 { out.append(.init(choice: .evening, until: at(0, 18))) }
        out.append(.init(choice: .tomorrow, until: at(1, 8)))
        if (1...4).contains(weekday) { out.append(.init(choice: .weekend, until: at(6 - weekday, 8))) }
        let toMonday = weekday == 0 ? 1 : 8 - weekday
        out.append(.init(choice: .nextWeek, until: at(toMonday, 8)))
        return out
    }
}
