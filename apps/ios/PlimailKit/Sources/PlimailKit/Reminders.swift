public import Foundation
public import PlimailWidgetData

// The reminders of an event (`Reminder` of the API), the ones due soon (`DueReminder`), the invitations waiting for an
// answer (`PendingInvitation`), and what the phone schedules from them: the server sends the app nothing for a
// reminder, so each one is a local notification.

/// One reminder of an event: some minutes before its start, or at an instant.
public enum EventReminder: Sendable, Hashable, Codable {
    /// Before the start; for an all-day event, before its local midnight ("la veille à 9:00" is 900).
    case before(minutes: Int)
    case at(Date)

    /// The API's limit per event.
    public static let maximum = 5
    /// The API's largest offset.
    public static let maximumMinutes = 100_000

    /// What the menu offers for a timed event: at the start, 5, 10, 15, 30 min, 1 h, 2 h, 1 day, 2 days, 1 week before.
    public static let timedPresets: [Int] = [0, 5, 10, 15, 30, 60, 120, 1440, 2880, 10080]
    /// For an all-day event, before its midnight: the day before at 9:00 and at 18:00, two days and a week before at 9:00.
    public static let allDayPresets: [Int] = [360, 900, 2340, 9540]
    /// "Le jour même" of an all-day event cannot be an offset (the API's are never after the start): an instant, at
    /// this minute of its first day.
    public static let sameDayMinute = 9 * 60

    /// The instant it is due, for an event starting at `start` (its local midnight when all-day).
    public func due(start: Date) -> Date {
        switch self {
        case .before(let minutes): start.addingTimeInterval(-Double(minutes) * 60)
        case .at(let date): date
        }
    }

    /// "15 min avant", "2 h avant", "1 jour avant", "À l'heure de l'événement"; for an all-day event "La veille à 9:00",
    /// "Le jour même à 9:00".
    public func label(
        allDay: Bool, start: Date, calendar: Calendar = .current, format: TimeFormat = .auto,
        locale: Locale = .autoupdatingCurrent
    ) -> String {
        let time = { (date: Date) in format.time(date, locale: locale, timeZone: calendar.timeZone) }
        switch self {
        case .at(let date):
            let day = calendar.startOfDay(for: date)
            let first = calendar.startOfDay(for: start)
            let days = calendar.dateComponents([.day], from: day, to: first).day ?? 0
            switch days {
            case 0: return String(localized: "Le jour même à \(time(date))", bundle: .module)
            case 1: return String(localized: "La veille à \(time(date))", bundle: .module)
            default:
                var style = Date.FormatStyle(locale: locale, timeZone: calendar.timeZone)
                style = style.weekday(.abbreviated).day().month(.abbreviated)
                return String(localized: "\(date.formatted(style).capitalizedFirstLetter) à \(time(date))", bundle: .module)
            }
        case .before(let minutes):
            if allDay {
                // Days before the midnight that starts the event, and the time of day it falls at.
                let days = Int((Double(minutes) / 1440).rounded(.up))
                let at = due(start: calendar.startOfDay(for: start))
                if minutes <= 0 { return String(localized: "Le jour même à \(time(at))", bundle: .module) }
                if days == 1 { return String(localized: "La veille à \(time(at))", bundle: .module) }
                if days == 7 { return String(localized: "1 semaine avant à \(time(at))", bundle: .module) }
                return String(localized: "\(days) jours avant à \(time(at))", bundle: .module)
            }
            return Self.offsetLabel(minutes)
        }
    }

    /// "15 min avant", "1 h 30 avant", "2 jours avant", "1 semaine avant", "À l'heure de l'événement".
    public static func offsetLabel(_ minutes: Int) -> String {
        if minutes <= 0 { return String(localized: "À l'heure de l'événement", bundle: .module) }
        if minutes % 10080 == 0 {
            let weeks = minutes / 10080
            return weeks == 1 ? String(localized: "1 semaine avant", bundle: .module) : String(localized: "\(weeks) semaines avant", bundle: .module)
        }
        if minutes % 1440 == 0 {
            let days = minutes / 1440
            return days == 1 ? String(localized: "1 jour avant", bundle: .module) : String(localized: "\(days) jours avant", bundle: .module)
        }
        if minutes < 60 { return String(localized: "\(minutes) min avant", bundle: .module) }
        let hours = minutes / 60
        let rest = minutes % 60
        return rest == 0 ? String(localized: "\(hours) h avant", bundle: .module) : String(localized: "\(hours) h \(String(format: "%02d", rest)) avant", bundle: .module)
    }

    /// Without duplicates, the one due first first, at most `maximum`.
    public static func normalized(_ list: [EventReminder], start: Date) -> [EventReminder] {
        var seen = Set<EventReminder>()
        let unique = list.filter { seen.insert($0).inserted }
        return Array(
            unique.enumerated().sorted { a, b in
                let (da, db) = (a.element.due(start: start), b.element.due(start: start))
                return da == db ? a.offset < b.offset : da < db
            }.map(\.element).prefix(maximum))
    }

    /// An instant reminder moved with its event: the same distance from the new start.
    public func moved(by interval: TimeInterval) -> EventReminder {
        if case .at(let date) = self { return .at(date.addingTimeInterval(interval)) }
        return self
    }
}

/// A reminder due between two instants (`DueReminder`): one per occurrence, reminder and instant.
public struct DueReminder: Sendable, Hashable, Identifiable {
    /// `eventId|recurrenceId|minute`, the server's: the same reminder keeps it from one read to the next.
    public var key: String
    public var eventId: String
    public var calendarId: String
    public var recurrenceId: String?
    public var summary: String
    public var location: String?
    public var allDay: Bool
    /// The occurrence's start (its local midnight when all-day) and end.
    public var start: Date
    public var end: Date
    /// When it is due.
    public var at: Date

    public var id: String { key }

    public init(
        key: String, eventId: String, calendarId: String, recurrenceId: String? = nil, summary: String,
        location: String? = nil, allDay: Bool = false, start: Date, end: Date, at: Date
    ) {
        self.key = key
        self.eventId = eventId
        self.calendarId = calendarId
        self.recurrenceId = recurrenceId
        self.summary = summary
        self.location = location
        self.allDay = allDay
        self.start = start
        self.end = end
        self.at = at
    }
}

/// An invitation not answered yet (`PendingInvitation`), from a mail or from a calendar.
public struct PendingInvitation: Sendable, Hashable, Identifiable {
    public var key: String
    /// What the answer names.
    public var uid: String
    public var recurrenceId: String?
    public var summary: String
    public var location: String?
    public var allDay: Bool
    public var start: Date
    public var end: Date
    public var organizerName: String?
    public var organizerEmail: String?
    /// The calendar it already sits in, when the server knows one.
    public var calendarId: String?
    public var isRecurring: Bool

    public var id: String { key }

    public init(
        key: String, uid: String, recurrenceId: String? = nil, summary: String, location: String? = nil,
        allDay: Bool = false, start: Date, end: Date, organizerName: String? = nil, organizerEmail: String? = nil,
        calendarId: String? = nil, isRecurring: Bool = false
    ) {
        self.key = key
        self.uid = uid
        self.recurrenceId = recurrenceId
        self.summary = summary
        self.location = location
        self.allDay = allDay
        self.start = start
        self.end = end
        self.organizerName = organizerName
        self.organizerEmail = organizerEmail
        self.calendarId = calendarId
        self.isRecurring = isRecurring
    }

    /// The organizer's name, else the address.
    public var organizer: String {
        organizerName?.trimmingCharacters(in: .whitespaces).nilIfEmpty ?? organizerEmail ?? ""
    }
}

/// A reminder as the phone schedules it: one local notification.
public struct ReminderNotification: Sendable, Hashable, Identifiable {
    /// `reminder:` and the server's key: scheduling again replaces it rather than adding a second one.
    public var id: String
    public var fireDate: Date
    public var title: String
    public var body: String
    public var eventId: String
    public var start: Date

    public static let prefix = "reminder:"

    /// What a notification's `userInfo` carries, read back when it is tapped.
    public var userInfo: [String: String] {
        ["reminderEventId": eventId, "reminderStart": String(start.timeIntervalSince1970)]
    }

    /// The event a tapped reminder opens.
    public static func link(userInfo: [AnyHashable: Any]) -> (eventId: String, start: Date)? {
        guard let eventId = userInfo["reminderEventId"] as? String,
            let start = (userInfo["reminderStart"] as? String).flatMap(Double.init)
        else { return nil }
        return (eventId, Date(timeIntervalSince1970: start))
    }
}

public enum ReminderSchedule {
    /// iOS keeps at most 64 pending notifications per app; the nearest ones go first.
    public static let limit = 64
    /// How far ahead the phone schedules.
    public static let days = 14

    /// The words of a reminder whose event is not named.
    public static let hiddenTitle = String(localized: "Rendez-vous", bundle: .module)

    /// The notifications to schedule at `now`: due later, the nearest first, at most `limit`.
    public static func plan(
        _ due: [DueReminder], now: Date, limit: Int = limit, calendar: Calendar = .current, format: TimeFormat = .auto,
        locale: Locale = .autoupdatingCurrent, hidesDetails: Bool = false
    ) -> [ReminderNotification] {
        var seen = Set<String>()
        return due
            .filter { $0.at > now && seen.insert($0.key).inserted }
            .sorted { ($0.at, $0.key) < ($1.at, $1.key) }
            .prefix(max(limit, 0))
            .map { reminder in
                var shown = reminder
                // « Aperçu des notifications » on « Aucun »: when, and nothing of what or where, as for a pushed reminder.
                if hidesDetails { shown.location = nil }
                return ReminderNotification(
                    id: ReminderNotification.prefix + reminder.key, fireDate: reminder.at,
                    title: hidesDetails ? hiddenTitle : reminder.summary.trimmingCharacters(in: .whitespaces).nilIfEmpty ?? String(localized: "Sans titre", bundle: .module),
                    body: body(shown, calendar: calendar, format: format, locale: locale),
                    eventId: reminder.eventId, start: reminder.start)
            }
    }

    /// "dans 15 min · 9:15 · Salle 2" as of the moment it is due; "Demain · Toute la journée" for an all-day event.
    public static func body(
        _ reminder: DueReminder, calendar: Calendar = .current, format: TimeFormat = .auto,
        locale: Locale = .autoupdatingCurrent
    ) -> String {
        var parts: [String]
        if reminder.allDay {
            let days = calendar.dateComponents(
                [.day], from: calendar.startOfDay(for: reminder.at), to: calendar.startOfDay(for: reminder.start)
            ).day ?? 0
            parts = [dayWord(days, reminder.start, calendar: calendar, locale: locale), String(localized: "Toute la journée", bundle: .module)]
        } else {
            let time = format.time(reminder.start, locale: locale, timeZone: calendar.timeZone)
            let days = calendar.dateComponents(
                [.day], from: calendar.startOfDay(for: reminder.at), to: calendar.startOfDay(for: reminder.start)
            ).day ?? 0
            let when = days == 0 ? time : "\(dayWord(days, reminder.start, calendar: calendar, locale: locale)) \(time)"
            parts = [lead(reminder.start.timeIntervalSince(reminder.at)), when]
        }
        if let place = reminder.location?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty {
            parts.append(place)
        }
        return parts.joined(separator: " · ")
    }

    /// "Maintenant", "dans 15 min", "dans 2 h", "dans 1 h 30", "dans 2 jours".
    public static func lead(_ interval: TimeInterval) -> String {
        let minutes = Int((interval / 60).rounded())
        if minutes <= 0 { return String(localized: "Maintenant", bundle: .module) }
        if minutes < 60 { return String(localized: "dans \(minutes) min", bundle: .module) }
        if minutes < 1440 {
            let rest = minutes % 60
            return rest == 0 ? String(localized: "dans \(minutes / 60) h", bundle: .module) : String(localized: "dans \(minutes / 60) h \(String(format: "%02d", rest))", bundle: .module)
        }
        let days = Int((Double(minutes) / 1440).rounded())
        if days == 7 { return String(localized: "dans 1 semaine", bundle: .module) }
        return days == 1 ? String(localized: "dans 1 jour", bundle: .module) : String(localized: "dans \(days) jours", bundle: .module)
    }

    private static func dayWord(_ days: Int, _ date: Date, calendar: Calendar, locale: Locale) -> String {
        switch days {
        case 0: return String(localized: "Aujourd'hui", bundle: .module)
        case 1: return String(localized: "Demain", bundle: .module)
        default:
            var style = Date.FormatStyle(locale: locale, timeZone: calendar.timeZone)
            style = style.weekday(.abbreviated).day().month(.abbreviated)
            return date.formatted(style)
        }
    }
}

extension String {
    var capitalizedFirstLetter: String { prefix(1).uppercased() + dropFirst() }
}
