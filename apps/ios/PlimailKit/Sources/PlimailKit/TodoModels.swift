public import Foundation

/// A CalDAV task list (VTODO), as `tasks.listLists` gives it.
public struct TodoList: Sendable, Equatable, Identifiable {
    public var id: String
    public var name: String
    /// `#rrggbb`, when the server keeps one.
    public var color: String?

    public init(id: String, name: String, color: String?) {
        self.id = id
        self.name = name
        self.color = color
    }
}

/// A task of a list, as `tasks.listTasks` gives it: what the widgets show of it.
public struct TodoItem: Sendable, Equatable, Identifiable {
    public var id: String
    public var listId: String
    public var title: String
    /// The instant for a due time; the local midnight of the day for a due date.
    public var due: Date?
    public var dueIsDay: Bool
    /// Neither completed nor cancelled.
    public var isOpen: Bool
    /// 1 (highest) to 9.
    public var priority: Int?

    public init(id: String, listId: String, title: String, due: Date?, dueIsDay: Bool, isOpen: Bool, priority: Int?) {
        self.id = id
        self.listId = listId
        self.title = title
        self.due = due
        self.dueIsDay = dueIsDay
        self.isOpen = isOpen
        self.priority = priority
    }

    /// A task date of the API (specs/api/tasks.md): `YYYY-MM-DD` when `dateOnly` (that day's midnight in
    /// `calendar`'s zone), else `YYYY-MM-DDTHH:MM:SS`, in UTC with a trailing `Z`, else in `tzid` when this phone
    /// knows that zone, else in `calendar`'s zone (a floating time). Nil when it is not one of these.
    public static func date(_ value: String, dateOnly: Bool, tzid: String?, calendar: Calendar) -> Date? {
        let text = value.trimmingCharacters(in: .whitespaces)
        let halves = text.split(separator: "T", omittingEmptySubsequences: false)
        guard (1...2).contains(halves.count) else { return nil }
        let day = halves[0].split(separator: "-", omittingEmptySubsequences: false).map { Int($0) }
        guard day.count == 3, let year = day[0], let month = day[1], let dayOfMonth = day[2],
            halves[0].count == 10
        else { return nil }
        var parts = DateComponents(year: year, month: month, day: dayOfMonth)
        var zoned = calendar
        if dateOnly || halves.count == 1 {
            parts.hour = 0
        } else {
            var clock = String(halves[1])
            if clock.hasSuffix("Z") {
                clock.removeLast()
                zoned.timeZone = TimeZone(identifier: "UTC")!
            } else if let tzid, let zone = TimeZone(identifier: tzid) {
                zoned.timeZone = zone
            }
            let time = clock.split(separator: ":", omittingEmptySubsequences: false).map { Int($0) }
            guard clock.count == 8, time.count == 3, let hour = time[0], let minute = time[1], let second = time[2]
            else { return nil }
            parts.hour = hour
            parts.minute = minute
            parts.second = second
        }
        guard let date = zoned.date(from: parts),
            zoned.component(.day, from: date) == dayOfMonth, zoned.component(.month, from: date) == month
        else { return nil }
        return date
    }
}
