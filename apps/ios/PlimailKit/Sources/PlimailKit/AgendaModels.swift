public import Foundation
public import PlimailWidgetData

// The agenda, the contacts and the settings screens.

public struct CalendarInfo: Sendable, Hashable, Identifiable, Codable {
    public var id: String
    public var accountId: String
    public var name: String
    /// `#rrggbb`.
    public var color: String
    public var readOnly: Bool
    /// The colours an event of it may be given (`eventColors`), in palette order; nil from a server that does not
    /// know event colours, where the editor offers none.
    public var eventColors: [String]?

    public init(
        id: String, accountId: String, name: String, color: String, readOnly: Bool = false, eventColors: [String]? = nil
    ) {
        self.id = id
        self.accountId = accountId
        self.name = name
        self.color = color
        self.readOnly = readOnly
        self.eventColors = eventColors
    }
}

/// One occurrence of an event (`Occurrence`): a recurring event has one per day it happens.
public struct CalendarEvent: Sendable, Hashable, Identifiable, Codable {
    public enum Answer: String, Sendable, Hashable {
        case accepted = "ACCEPTED"
        case tentative = "TENTATIVE"
        case declined = "DECLINED"
    }

    public var id: String
    /// The event, which a reply to the invitation names.
    public var eventId: String
    public var calendarId: String
    public var summary: String
    public var location: String?
    public var allDay: Bool
    /// The instant for a timed event; the local midnight of the day for an all-day one.
    public var start: Date
    /// Exclusive: an all-day event of one day ends at the next midnight.
    public var end: Date
    public var readOnly: Bool
    /// Someone else organizes it and the user has not answered yet.
    public var awaitsAnswer: Bool
    /// One occurrence of a series: the form edits the whole series.
    public var isRecurring: Bool
    /// Its own colour, `#rrggbb`; nil when it wears its calendar's.
    public var color: String?

    public init(
        id: String, eventId: String, calendarId: String, summary: String, location: String? = nil, allDay: Bool = false,
        start: Date, end: Date, readOnly: Bool = false, awaitsAnswer: Bool = false, isRecurring: Bool = false,
        color: String? = nil
    ) {
        self.isRecurring = isRecurring
        self.id = id
        self.eventId = eventId
        self.calendarId = calendarId
        self.summary = summary
        self.location = location
        self.allDay = allDay
        self.start = start
        self.end = end
        self.readOnly = readOnly
        self.awaitsAnswer = awaitsAnswer
        self.color = color
    }

    /// The colour it is drawn with: its own, else its calendar's (nil when the calendar is not known).
    public func displayColor(in calendars: [CalendarInfo]) -> String? {
        color ?? calendars.first { $0.id == calendarId }?.color
    }

    /// Whether any part of it falls on `day` (the day of that date, in `calendar`'s zone).
    public func occurs(on day: Date, in calendar: Calendar = .current) -> Bool {
        let dayStart = calendar.startOfDay(for: day)
        guard let dayEnd = calendar.date(byAdding: .day, value: 1, to: dayStart) else { return false }
        // A zero-length event still shows on its day.
        return start < dayEnd && (end > dayStart || (end == start && start >= dayStart))
    }

    /// The text under the title: "09:00 – 09:30 · Salle 2", or "Toute la journée"; in the user's clock.
    public func timeLabel(
        in calendar: Calendar = .current, format: TimeFormat = .auto, locale: Locale = .autoupdatingCurrent
    ) -> String {
        let time = allDay ? String(localized: "Toute la journée", bundle: .module) : format.range(start, end, locale: locale, timeZone: calendar.timeZone)
        guard let location = location?.trimmingCharacters(in: .whitespaces), !location.isEmpty else { return time }
        return "\(time) · \(location)"
    }

    /// The API's `start` or `end`: an ISO instant for a timed event, `YYYY-MM-DD` for an all-day one.
    public static func parseDate(_ text: String, allDay: Bool, calendar: Calendar = .current) -> Date? {
        if allDay || text.count == 10 {
            let parts = text.prefix(10).split(separator: "-").compactMap { Int($0) }
            guard parts.count == 3 else { return nil }
            return calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
        }
        if let date = try? Date(text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) {
            return date
        }
        return try? Date(text, strategy: Date.ISO8601FormatStyle())
    }
}

/// A new event, as the form fills it.
public struct NewEvent: Sendable, Hashable, Codable {
    public var calendarId: String
    public var summary: String
    public var location: String
    public var allDay: Bool
    public var start: Date
    public var end: Date
    /// What the request says of the event's own colour.
    public var colorChange: ColorChange
    /// Written by their own route once the event is made (`eventCreation`); an update leaves them out.
    public var reminders: [EventReminder]
    /// The zone it was typed in: asked again from another one, it is still the same event on the same days.
    public var timeZone: String

    public init(
        calendarId: String, summary: String, location: String = "", allDay: Bool, start: Date, end: Date,
        colorChange: ColorChange = .unchanged, reminders: [EventReminder] = [], timeZone: String = TimeZone.current.identifier
    ) {
        self.calendarId = calendarId
        self.summary = summary
        self.location = location
        self.allDay = allDay
        self.start = start
        self.end = end
        self.colorChange = colorChange
        self.reminders = reminders
        self.timeZone = timeZone
    }

    private var ownCalendar: Calendar {
        var calendar = Calendar.current
        calendar.timeZone = TimeZone(identifier: timeZone) ?? .current
        return calendar
    }

    /// The same event for a form shown in `zone`: an all-day one keeps its days, whose midnights are at other instants there.
    public func shown(in zone: TimeZone = .current) -> NewEvent {
        var event = self
        event.timeZone = zone.identifier
        guard allDay, zone.identifier != timeZone else { return event }
        let from = ownCalendar
        var to = from
        to.timeZone = zone
        let moved = { (date: Date) -> Date in
            let day = from.dateComponents([.era, .year, .month, .day], from: date)
            return to.date(from: day) ?? date
        }
        event.start = moved(start)
        event.end = moved(end)
        let shift: TimeInterval = event.start.timeIntervalSince(from.startOfDay(for: start))
        event.reminders = reminders.map { $0.moved(by: shift) }
        return event
    }

    /// `start` and `end` as the API takes them: ISO instants, or `YYYY-MM-DD` with an exclusive end day.
    /// `calendar`: that of its own zone when nil.
    public func apiDates(in calendar: Calendar? = nil) -> (start: String, end: String) {
        let calendar: Calendar = calendar ?? ownCalendar
        if allDay {
            let first = calendar.startOfDay(for: start)
            let last = max(first, calendar.startOfDay(for: end))
            let after = calendar.date(byAdding: .day, value: 1, to: last) ?? last
            return (Self.day(first, calendar), Self.day(after, calendar))
        }
        let iso = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        return (start.formatted(iso), max(end, start).formatted(iso))
    }

    static func day(_ date: Date, _ calendar: Calendar) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }
}

public enum Week {
    /// The seven days, Monday first, of the week that holds `date`.
    public static func days(around date: Date, calendar: Calendar = .current) -> [Date] {
        var monday = calendar
        monday.firstWeekday = 2
        let start = monday.dateInterval(of: .weekOfYear, for: date)?.start ?? calendar.startOfDay(for: date)
        return (0..<7).compactMap { calendar.date(byAdding: .day, value: $0, to: start) }
    }
}

public struct Contact: Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String
    public var email: String?
    public var otherEmails: [String]
    public var phones: [String]
    public var organization: String?
    /// Collected from sent mail, not entered by the user.
    public var isCollected: Bool
    /// The kind the server gave an address or a number (home, cell...), by value: sent back when a list is edited.
    public var kinds: [String: String]

    public init(
        id: String, name: String, email: String?, otherEmails: [String] = [], phones: [String] = [],
        organization: String? = nil, isCollected: Bool = false, kinds: [String: String] = [:]
    ) {
        self.kinds = kinds
        self.id = id
        self.name = name
        self.email = email
        self.otherEmails = otherEmails
        self.phones = phones
        self.organization = organization
        self.isCollected = isCollected
    }

    public var initial: String { name.first.map { String($0).uppercased() } ?? "?" }

    /// The letter it is filed under: the first letter without its accent, "#" for anything else.
    public var sectionLetter: String {
        guard let first = name.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: nil).first,
            first.isLetter
        else { return "#" }
        return String(first).uppercased()
    }

    /// The contacts filed by letter, each group sorted by name, "#" last.
    public static func grouped(_ contacts: [Contact]) -> [ContactGroup] {
        let groups = Dictionary(grouping: contacts, by: \.sectionLetter)
        return groups.keys.sorted { a, b in
            if a == "#" || b == "#" { return b == "#" && a != "#" }
            return a < b
        }.map { letter in
            ContactGroup(
                letter: letter,
                contacts: groups[letter, default: []].sorted {
                    $0.name.localizedStandardCompare($1.name) == .orderedAscending
                })
        }
    }
}

/// The contacts under one letter of the list.
public struct ContactGroup: Sendable, Hashable, Identifiable {
    public var letter: String
    public var contacts: [Contact]

    public var id: String { letter }
}

public struct NewContact: Sendable, Hashable {
    public var name: String
    public var email: String
    public var phone: String
    public var organization: String

    public init(name: String, email: String = "", phone: String = "", organization: String = "") {
        self.name = name
        self.email = email
        self.phone = phone
        self.organization = organization
    }
}

/// A signed-in browser or device (`AuthSession`).
public struct DeviceSession: Sendable, Hashable, Identifiable {
    public var id: String
    public var isCurrent: Bool
    public var lastSeen: Date?
    public var userAgent: String?
    public var ip: String?

    public init(id: String, isCurrent: Bool, lastSeen: Date?, userAgent: String?, ip: String?) {
        self.id = id
        self.isCurrent = isCurrent
        self.lastSeen = lastSeen
        self.userAgent = userAgent
        self.ip = ip
    }

    /// "Safari sur iPhone", "Firefox sur Linux"...: enough to recognise it, from the user agent.
    public var label: String {
        guard let agent = userAgent, !agent.isEmpty else { return String(localized: "Appareil inconnu", bundle: .module) }
        let browsers = [("Edg/", "Edge"), ("Firefox/", "Firefox"), ("Chrome/", "Chrome"), ("Safari/", "Safari")]
        let systems = [
            ("iPhone", "iPhone"), ("iPad", "iPad"), ("Android", "Android"), ("Mac OS X", "macOS"),
            ("Windows", "Windows"), ("Linux", "Linux"),
        ]
        let browser = browsers.first { agent.contains($0.0) }?.1
        let system = systems.first { agent.contains($0.0) }?.1
        if agent.hasPrefix("Plimail") { return "Plimail" + (system.map { " · \($0)" } ?? "") }
        switch (browser, system) {
        case let (b?, s?): return "\(b) · \(s)"
        case let (b?, nil): return b
        case let (nil, s?): return s
        default: return String(agent.prefix(40))
        }
    }
}
