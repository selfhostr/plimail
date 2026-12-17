public import Foundation

// What the agenda widgets ("Aujourd'hui", "Semaine") show. The app writes it into the App Group's container after a
// sync and the widgets only read it: they never reach the network. No dependency, so that the widget extension stays
// small and it is tested on Linux too. A snapshot of an older build (with the unread counts, messages and tasks of the
// former mail and task widgets) still reads: the keys it has and this one does not are ignored.

/// The widgets' data, as the app last read it from the server.
public struct WidgetSnapshot: Codable, Sendable, Equatable {
    /// A snapshot of another version is not read: the widgets ask to open the app until it writes a new one.
    public static let currentVersion = 1
    /// The events kept, by start: enough for the "Semaine" widget's seven days.
    public static let eventLimit = 60

    public struct Event: Codable, Sendable, Equatable, Identifiable {
        public var id: String
        public var title: String
        public var location: String?
        /// The instant for a timed event; the local midnight of the day for an all-day one.
        public var start: Date
        /// Exclusive.
        public var end: Date
        public var allDay: Bool
        /// The calendar's `#rrggbb`.
        public var color: String?
        /// The calendar it is in; nil in a snapshot of an older build.
        public var calendarId: String?
        /// The iCalendar UID, when the server gives it: the same event in two calendars shares it.
        public var uid: String?

        public init(
            id: String, title: String, location: String?, start: Date, end: Date, allDay: Bool, color: String?,
            calendarId: String? = nil, uid: String? = nil
        ) {
            self.id = id
            self.title = title
            self.location = location
            self.start = start
            self.end = end
            self.allDay = allDay
            self.color = color
            self.calendarId = calendarId
            self.uid = uid
        }
    }

    /// A calendar the agenda widgets can show, for their configuration.
    public struct AgendaCalendar: Codable, Sendable, Equatable, Identifiable {
        public var id: String
        public var name: String
        /// `#rrggbb`.
        public var color: String?
        /// The CalDAV account it belongs to; nil for a calendar someone shares with the user.
        public var accountId: String?
        public var accountName: String?
        /// Someone else's calendar, shared with the user: its own section, outside the accounts.
        public var shared: Bool
        /// Who shares it.
        public var owner: String?

        public init(
            id: String, name: String, color: String?, accountId: String?, accountName: String?, shared: Bool,
            owner: String? = nil
        ) {
            self.id = id
            self.name = name
            self.color = color
            self.accountId = accountId
            self.accountName = accountName
            self.shared = shared
            self.owner = owner
        }
    }

    public var version: Int
    public var updatedAt: Date
    /// The coming events, by start; nil while the agenda could not be read.
    public var events: [Event]?
    /// The calendars shown in the agenda, which the widgets' configuration offers; nil in an older snapshot.
    public var calendars: [AgendaCalendar]?
    /// The user chose to hide the widgets' content (Réglages › Verrouillage): no event reaches a widget.
    public var hidesContent: Bool

    public init(updatedAt: Date, events: [Event]?, calendars: [AgendaCalendar]? = nil, hidesContent: Bool) {
        version = Self.currentVersion
        self.updatedAt = updatedAt
        self.events = hidesContent ? nil : events
        self.calendars = hidesContent ? nil : calendars
        self.hidesContent = hidesContent
    }
}

extension WidgetSnapshot {
    /// The same snapshot without anything the agenda says: written at once when the user hides the widgets' content,
    /// before the server is read again.
    public func withoutContent() -> WidgetSnapshot {
        WidgetSnapshot(updatedAt: updatedAt, events: nil, hidesContent: true)
    }

    /// The events still to come or under way at `now`, by start.
    public func upcoming(at now: Date, limit: Int) -> [Event] {
        let coming = (events ?? []).filter { $0.end > now || ($0.end <= $0.start && $0.start >= now) }
        return Array(coming.sorted { ($0.start, $0.allDay ? 0 : 1) < ($1.start, $1.allDay ? 0 : 1) }.prefix(max(limit, 0)))
    }

    /// When what `upcoming(at:limit:)` shows changes on its own, after `now`: each start of an event (it is then
    /// "En cours") and each end (it leaves the list).
    public func agendaChanges(after now: Date, limit: Int) -> [Date] {
        let shown = upcoming(at: now, limit: limit)
        return Array(Set((shown.map(\.start) + shown.map(\.end)).filter { $0 > now })).sorted()
    }
}
