public import Foundation
public import PlimailWidgetData

extension WidgetSnapshot.Message {
    public init(_ message: MessageSummary) {
        self.init(
            id: message.id, accountId: message.accountId, sender: message.sender,
            subject: message.subject?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "", date: message.date)
    }
}

extension WidgetSnapshot {
    /// Tasks are read live from each list's CalDAV server (and count against the API's 60 reads a minute): no more
    /// than once in this time, the snapshot keeps them meanwhile.
    public static let todoInterval: TimeInterval = 5 * 60
    /// The lists read for the widgets, in the order the server gives them.
    public static let todoListLimit = 10
}

extension PlimailClient {
    /// What the widgets show, read from the server: each account's inbox count and newest unread messages, the
    /// events of the next `days` days and the open tasks (read again after `WidgetSnapshot.todoInterval`). A part
    /// that cannot be read keeps what `previous` had of it; nil when the accounts themselves cannot be read
    /// (offline, signed out), and the caller then keeps the previous snapshot rather than empty the widgets. With
    /// `hidesContent` (the user hides the widgets' content), only the counts are read.
    public func widgetSnapshot(
        previous: WidgetSnapshot?, hidesContent: Bool, now: Date = .now, days: Int = 7, calendar: Calendar = .current
    ) async -> WidgetSnapshot? {
        guard let accounts = try? await accounts() else { return nil }
        let kept = previous?.hidesContent == false ? previous : nil
        var rows: [WidgetSnapshot.Account] = []
        var messages: [WidgetSnapshot.Message] = []
        for account in accounts {
            let inbox = (try? await mailboxes(accountId: account.id))?.first { $0.role == .inbox }
            rows.append(
                WidgetSnapshot.Account(
                    id: account.id, name: account.name, email: account.email, color: account.color,
                    inboxPath: inbox?.path, unread: inbox?.unreadCount ?? previous?.account(account.id)?.unread))
            guard !hidesContent else { continue }
            if let inbox, let page = try? await messagePage(accountId: account.id, mailboxPath: inbox.path, limit: 25) {
                messages += page.messages.filter { !$0.isRead }.prefix(WidgetSnapshot.messagesPerAccount)
                    .map { WidgetSnapshot.Message($0) }
            } else {
                messages += kept?.messages.filter { $0.accountId == account.id } ?? []
            }
        }
        var events: [WidgetSnapshot.Event]?
        var agendaCalendars = kept?.calendars
        if !hidesContent {
            let end = now.addingTimeInterval(TimeInterval(max(days, 1)) * 86_400)
            if let found = try? await self.events(from: now, to: end) {
                let calendars = await widgetCalendars() ?? kept?.calendars ?? []
                agendaCalendars = calendars
                let colors = Dictionary(calendars.map { ($0.id, $0.color) }, uniquingKeysWith: { first, _ in first })
                let coming = found.filter { $0.end > now || ($0.end <= $0.start && $0.start >= now) }
                    .sorted { ($0.start, $0.allDay ? 0 : 1) < ($1.start, $1.allDay ? 0 : 1) }
                // The API gives no iCalendar UID: the widgets match duplicates by title, start and end.
                events = coming.prefix(WidgetSnapshot.eventLimit).map {
                    WidgetSnapshot.Event(
                        id: $0.id, title: $0.summary, location: $0.location, start: $0.start, end: $0.end,
                        allDay: $0.allDay, color: $0.color ?? colors[$0.calendarId] ?? nil,
                        calendarId: $0.calendarId)
                }
            } else {
                events = kept?.events
            }
        }
        var todos = kept?.todos
        var todosReadAt = kept?.todosReadAt
        if !hidesContent, todosReadAt.map({ now.timeIntervalSince($0) >= WidgetSnapshot.todoInterval || $0 > now }) ?? true,
            let read = await widgetTodos(calendar: calendar)
        {
            todos = read
            todosReadAt = now
        }
        return WidgetSnapshot(
            updatedAt: now, accounts: rows, messages: messages.sorted(by: WidgetSnapshot.newestFirst), events: events,
            calendars: agendaCalendars, todos: todos, todosReadAt: todosReadAt, hidesContent: hidesContent, pushed: previous?.pushed ?? [])
    }

    /// The calendars the agenda shows, for the widgets' configuration: the accounts' own calendars and the
    /// subscriptions, then the accepted shares in their own section. When the full list cannot be read, the list
    /// the agenda reads (without telling the shares apart); nil when neither can.
    private func widgetCalendars() async -> [WidgetSnapshot.AgendaCalendar]? {
        if let entries = try? await calendarEntries() {
            return entries.filter { !$0.pending && ($0.visible || $0.kind == .shared) }.map {
                WidgetSnapshot.AgendaCalendar(
                    id: $0.id, name: $0.name, color: $0.color, accountId: $0.kind == .shared ? nil : $0.accountId,
                    accountName: $0.kind == .shared ? nil : $0.accountName, shared: $0.kind == .shared, owner: $0.owner)
            }
        }
        guard let calendars = try? await calendars() else { return nil }
        return calendars.map {
            WidgetSnapshot.AgendaCalendar(
                id: $0.id, name: $0.name, color: $0.color, accountId: $0.accountId, accountName: nil, shared: false)
        }
    }

    /// The open tasks of the first lists, in the widget's order; nil when the lists cannot be read. A list that
    /// fails is left out rather than lose the others.
    private func widgetTodos(calendar: Calendar) async -> [WidgetSnapshot.Todo]? {
        guard let lists = try? await todoLists() else { return nil }
        var found: [WidgetSnapshot.Todo] = []
        for list in lists.prefix(WidgetSnapshot.todoListLimit) {
            guard let items = try? await todos(listId: list.id, calendar: calendar) else { continue }
            found += items.filter(\.isOpen).map {
                WidgetSnapshot.Todo(
                    id: $0.id, title: $0.title, due: $0.due, dueIsDay: $0.dueIsDay, priority: $0.priority,
                    color: list.color)
            }
        }
        return Array(found.sorted(by: WidgetSnapshot.todoOrder).prefix(WidgetSnapshot.todoLimit))
    }
}
