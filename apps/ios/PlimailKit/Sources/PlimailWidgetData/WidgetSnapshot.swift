public import Foundation

// What the home and lock screen widgets show. The app writes it into the App Group's container after a sync, the
// Notification Service Extension updates it when a new mail is pushed, and the widgets only read it: they never
// reach the network. No dependency, so that the extensions stay small and it is tested on Linux too.

/// The widgets' data, as the app last read it from the server.
public struct WidgetSnapshot: Codable, Sendable, Equatable {
    /// A snapshot of another version is not read: the widgets ask to open the app until it writes a new one.
    public static let currentVersion = 1
    /// The unread messages kept per account: the widgets show five at most, whichever account is chosen.
    public static let messagesPerAccount = 5
    /// The events kept, by start: enough for the "Semaine" widget's seven days.
    public static let eventLimit = 60
    /// The open tasks kept, in the order the widget shows them.
    public static let todoLimit = 20
    /// The pushes remembered, so that a push delivered twice is not counted twice.
    static let pushMemory = 20

    public struct Account: Codable, Sendable, Equatable, Identifiable {
        public var id: String
        public var name: String
        public var email: String
        /// `#rrggbb`.
        public var color: String
        /// The IMAP path of the inbox, which a new-mail push names.
        public var inboxPath: String?
        /// The server's unread count of the inbox; nil until the server knows it.
        public var unread: Int?

        public init(id: String, name: String, email: String, color: String, inboxPath: String?, unread: Int?) {
            self.id = id
            self.name = name
            self.email = email
            self.color = color
            self.inboxPath = inboxPath
            self.unread = unread
        }
    }

    public struct Message: Codable, Sendable, Equatable, Identifiable {
        public var id: String
        public var accountId: String
        public var sender: String
        public var subject: String
        public var date: Date?

        public init(id: String, accountId: String, sender: String, subject: String, date: Date?) {
            self.id = id
            self.accountId = accountId
            self.sender = sender
            self.subject = subject
            self.date = date
        }
    }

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

    /// An open task (VTODO) of the user's CalDAV task lists.
    public struct Todo: Codable, Sendable, Equatable, Identifiable {
        public var id: String
        public var title: String
        /// The instant for a due time; the local midnight of the day for a due date.
        public var due: Date?
        /// `due` is a day, not a time.
        public var dueIsDay: Bool
        /// 1 (highest) to 9; nil when the task has none.
        public var priority: Int?
        /// The list's `#rrggbb`.
        public var color: String?

        public init(id: String, title: String, due: Date?, dueIsDay: Bool, priority: Int?, color: String?) {
            self.id = id
            self.title = title
            self.due = due
            self.dueIsDay = dueIsDay
            self.priority = priority
            self.color = color
        }

        /// Its due time or day has passed at `now`: a due day once the next day began.
        public func isOverdue(at now: Date, calendar: Calendar = .current) -> Bool {
            guard let due else { return false }
            return dueIsDay ? due < calendar.startOfDay(for: now) : due < now
        }
    }

    public var version: Int
    public var updatedAt: Date
    public var accounts: [Account]
    /// The newest unread messages of each inbox, newest first.
    public var messages: [Message]
    /// The coming events, by start; nil while the agenda could not be read.
    public var events: [Event]?
    /// The calendars shown in the agenda, which the widgets' configuration offers; nil in an older snapshot.
    public var calendars: [AgendaCalendar]?
    /// The open tasks, overdue and due first; nil while they could not be read.
    public var todos: [Todo]?
    /// When `todos` was read from the server: tasks are read live from CalDAV, so not at every refresh.
    public var todosReadAt: Date?
    /// The user chose to hide the widgets' content (Réglages › Verrouillage): no sender, subject, event or task
    /// reaches a widget, only the counts.
    public var hidesContent: Bool
    /// The last pushed message ids (lowercased), newest first.
    public var pushed: [String]

    public init(
        updatedAt: Date, accounts: [Account], messages: [Message], events: [Event]?, calendars: [AgendaCalendar]? = nil,
        todos: [Todo]? = nil, todosReadAt: Date? = nil, hidesContent: Bool, pushed: [String] = []
    ) {
        version = Self.currentVersion
        self.updatedAt = updatedAt
        self.accounts = accounts
        self.messages = hidesContent ? [] : messages
        self.events = hidesContent ? nil : events
        self.calendars = hidesContent ? nil : calendars
        self.todos = hidesContent ? nil : todos
        self.todosReadAt = hidesContent ? nil : todosReadAt
        self.hidesContent = hidesContent
        self.pushed = pushed
    }
}

extension WidgetSnapshot {
    /// The same counts, without anything the mail, the agenda or the tasks say: written at once when the user hides
    /// the widgets' content, before the server is read again.
    public func withoutContent() -> WidgetSnapshot {
        WidgetSnapshot(
            updatedAt: updatedAt, accounts: accounts, messages: [], events: nil, hidesContent: true, pushed: pushed)
    }

    public func account(_ id: String) -> Account? {
        accounts.first { $0.id.lowercased() == id.lowercased() }
    }

    /// The unread count of one account's inbox, or of every inbox (nil `accountId`): nil when no count is known.
    public func unread(accountId: String?) -> Int? {
        let chosen = accountId.map { id in accounts.filter { $0.id.lowercased() == id.lowercased() } } ?? accounts
        let known = chosen.compactMap(\.unread)
        return known.isEmpty ? nil : known.reduce(0) { $0 + max($1, 0) }
    }

    /// The newest unread messages of one account, or of all of them, newest first.
    public func latest(accountId: String?, limit: Int) -> [Message] {
        let chosen = accountId.map { id in messages.filter { $0.accountId.lowercased() == id.lowercased() } } ?? messages
        return Array(chosen.sorted(by: Self.newestFirst).prefix(max(limit, 0)))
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

    /// The open tasks: overdue and due ones by due (a due day before the tasks due at a time that day),
    /// then the ones without a due date by priority (1 first, none last), then by title.
    public func openTodos(limit: Int) -> [Todo] {
        Array((todos ?? []).sorted(by: Self.todoOrder).prefix(max(limit, 0)))
    }

    /// When the tasks shown change their look on their own: each due time after `now` (it becomes overdue) and the
    /// next midnight ("Demain" becomes "Aujourd'hui", a due day passes).
    public func todoChanges(after now: Date, limit: Int, calendar: Calendar = .current) -> [Date] {
        let dues = openTodos(limit: limit).filter { !$0.dueIsDay }.compactMap(\.due).filter { $0 > now }
        let midnight = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: now))
        return Array(Set(dues + [midnight].compactMap { $0 })).sorted()
    }

    public static func todoOrder(_ a: Todo, _ b: Todo) -> Bool {
        switch (a.due, b.due) {
        case let (x?, y?) where x != y: return x < y
        case (_?, _?):
            if a.dueIsDay != b.dueIsDay { return a.dueIsDay }
        case (_?, nil): return true
        case (nil, _?): return false
        case (nil, nil): break
        }
        let (p, q) = (a.priority.flatMap { $0 > 0 ? $0 : nil } ?? 10, b.priority.flatMap { $0 > 0 ? $0 : nil } ?? 10)
        if p != q { return p < q }
        return a.title.localizedStandardCompare(b.title) == .orderedAscending
    }

    /// Newest first; a message without a date last.
    public static func newestFirst(_ a: Message, _ b: Message) -> Bool {
        (a.date ?? .distantPast) > (b.date ?? .distantPast)
    }
}

extension WidgetSnapshot {
    /// A new mail, as the decrypted push tells it, until the app reads the server again: the account's inbox count
    /// goes up (to the push's total when the other inboxes are known), and, when the push carries the sender or the
    /// subject and the app is not locked by a PIN, the message goes first in the list. A push seen before changes
    /// nothing, and neither does one for another folder than the account's inbox.
    public mutating func recordNewMail(
        accountId: String, folder: String, count: Int, unreadTotal: Int?, messageId: String, sender: String?,
        subject: String?, at date: Date
    ) {
        let id = messageId.lowercased()
        guard !pushed.contains(id), let index = accounts.firstIndex(where: { $0.id.lowercased() == accountId.lowercased() })
        else { return }
        let inbox = accounts[index].inboxPath ?? "INBOX"
        guard folder == inbox || (folder.uppercased() == "INBOX" && inbox.uppercased() == "INBOX") else { return }
        pushed = Array(([id] + pushed).prefix(Self.pushMemory))
        let others = accounts.indices.filter { $0 != index }.map { accounts[$0].unread }
        if let unreadTotal, others.allSatisfy({ $0 != nil }) {
            accounts[index].unread = max(unreadTotal - others.compactMap { $0 }.reduce(0, +), 0)
        } else if let unread = accounts[index].unread {
            accounts[index].unread = unread + max(count, 1)
        }
        let from = sender?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let about = subject?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !hidesContent, !(from.isEmpty && about.isEmpty), !messages.contains(where: { $0.id.lowercased() == id }) {
            let account = accounts[index].id
            var mine = messages.filter { $0.accountId == account }
            mine.insert(Message(id: id, accountId: account, sender: from, subject: about, date: date), at: 0)
            messages = (messages.filter { $0.accountId != account } + mine.prefix(Self.messagesPerAccount))
                .sorted(by: Self.newestFirst)
        }
        updatedAt = date
    }
}
