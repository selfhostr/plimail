import Foundation

// The push of an agenda reminder (specs/api/push.md#calendar-reminder): decrypted like a new mail, shown by the
// Notification Service Extension, opened in the agenda by a tap. No CryptoKit here: tested on Linux too.

/// The decrypted `calendar_reminder` push. `summary` and `location` only come when the install registered with
/// previews.
public struct CalendarReminderPush: Decodable, Equatable, Sendable {
    public var v: Int
    public var type: String
    /// `<eventId>|<recurrenceId or empty>|<minute>`: the server's key of the reminder.
    public var key: String
    public var eventId: String
    public var recurrenceId: String?
    /// UTC ISO instant the reminder was due.
    public var at: String
    /// UTC ISO, or `YYYY-MM-DD` for an all-day event.
    public var start: String
    /// Same forms; exclusive.
    public var end: String
    public var allDay: Bool
    public var summary: String?
    public var location: String?

    public static let type = "calendar_reminder"

    /// Nil for anything else than a version 1 `calendar_reminder`, and for one without an event to open.
    public static func parse(_ plain: Data) -> CalendarReminderPush? {
        guard let push = try? JSONDecoder().decode(CalendarReminderPush.self, from: plain), push.v == 1,
            push.type == Self.type, !push.eventId.isEmpty
        else { return nil }
        return push
    }

    /// When the event starts. A plain date (all-day) is that day's midnight in `timeZone`; nil when unreadable.
    public func startDate(timeZone: TimeZone = .current) -> Date? {
        Self.date(start, timeZone: timeZone)
    }

    static func date(_ text: String, timeZone: TimeZone) -> Date? {
        if text.count == 10 {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = timeZone
            let parts = text.split(separator: "-").compactMap { Int($0) }
            guard parts.count == 3 else { return nil }
            return calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
        }
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return plain.date(from: text) ?? fractional.date(from: text)
    }
}

/// What the notification of a reminder shows and carries.
public struct CalendarReminderNotification: Equatable, Sendable {
    public var title: String
    /// Always "Agenda".
    public var subtitle: String
    public var body: String
    public var threadIdentifier: String
    public var categoryIdentifier: String
    /// The event, for `targetContentIdentifier`.
    public var eventId: String
    /// The identifier the phone's own notification for this reminder has (`ReminderNotification.prefix` and the
    /// server's key): the extension takes that one off, so the reminder shows once.
    public var localIdentifier: String
    /// What the app reads back on a tap. Besides the push's own `eventId`, `recurrenceId` and `start`, the keys the
    /// phone's own reminders use (`ReminderNotification.link`), so one tap path opens both.
    public var userInfo: [String: String]

    public static let category = NotificationKind.calendar.category
    public static let thread = NotificationKind.calendar.threadPrefix
    /// "Agenda": the kind in words, as the pushed and the phone's own reminders both show it.
    public static let kindWords = NotificationKind.calendar.subtitle()
    public static let untitled = String(localized: "Rendez-vous", bundle: .module)
    public static let allDay = String(localized: "Toute la journée", bundle: .module)

    /// Title: the summary, else "Rendez-vous". Body: the local start time and the place ("14:00 · Salle 4"), or
    /// "Toute la journée". `time` formats the start (the app's clock choice); the phone's own by default.
    /// With `preview` `.hidden`, neither the summary nor the place, as from a server that was told of that choice.
    public init(
        _ push: CalendarReminderPush, preview: NotificationPreview = .standard, timeZone: TimeZone = .current, locale: Locale = .autoupdatingCurrent,
        time: ((Date) -> String)? = nil
    ) {
        let summary = preview == .hidden ? nil : push.summary?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty
        title = summary ?? Self.untitled
        var parts: [String] = []
        let start = push.startDate(timeZone: timeZone)
        if push.allDay {
            parts.append(Self.allDay)
        } else if let start {
            parts.append(time?(start) ?? Self.clock(start, locale: locale, timeZone: timeZone))
        }
        if preview != .hidden, let place = push.location?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty { parts.append(place) }
        subtitle = Self.kindWords
        body = parts.joined(separator: " · ")
        threadIdentifier = Self.thread
        categoryIdentifier = Self.category
        eventId = push.eventId
        localIdentifier = "reminder:" + push.key
        var info = ["eventId": push.eventId, "recurrenceId": push.recurrenceId ?? "", "start": push.start]
        if let start {
            info["reminderEventId"] = push.eventId
            info["reminderStart"] = String(start.timeIntervalSince1970)
        }
        userInfo = info
    }

    /// "14:00", or "2:00 PM" in a language that counts that way.
    static func clock(_ date: Date, locale: Locale, timeZone: TimeZone) -> String {
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.timeZone = timeZone
        formatter.setLocalizedDateFormatFromTemplate("jmm")
        return formatter.string(from: date)
    }
}

extension String {
    fileprivate var nonEmpty: String? { isEmpty ? nil : self }
}
