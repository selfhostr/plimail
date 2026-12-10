public import Foundation
public import PlimailWidgetData

extension WidgetSnapshot.Message {
    public init(_ message: MessageSummary) {
        self.init(
            id: message.id, accountId: message.accountId, sender: message.sender,
            subject: message.subject?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "", date: message.date)
    }
}

extension PlimailClient {
    /// What the widgets show, read from the server: each account's inbox count and newest unread messages, and the
    /// events of the next `days` days. A part that cannot be read keeps what `previous` had of it; nil when the
    /// accounts themselves cannot be read (offline, signed out), and the caller then keeps the previous snapshot
    /// rather than empty the widgets. With `hidesContent` (a PIN locks the app), only the counts are read.
    public func widgetSnapshot(
        previous: WidgetSnapshot?, hidesContent: Bool, now: Date = .now, days: Int = 7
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
        if !hidesContent {
            let end = now.addingTimeInterval(TimeInterval(max(days, 1)) * 86_400)
            if let found = try? await self.events(from: now, to: end) {
                let calendars = (try? await calendars()) ?? []
                let colors = Dictionary(calendars.map { ($0.id, $0.color) }, uniquingKeysWith: { first, _ in first })
                let coming = found.filter { $0.end > now || ($0.end <= $0.start && $0.start >= now) }
                    .sorted { ($0.start, $0.allDay ? 0 : 1) < ($1.start, $1.allDay ? 0 : 1) }
                events = coming.prefix(WidgetSnapshot.eventLimit).map {
                    WidgetSnapshot.Event(
                        id: $0.id, title: $0.summary, location: $0.location, start: $0.start, end: $0.end,
                        allDay: $0.allDay, color: colors[$0.calendarId])
                }
            } else {
                events = kept?.events
            }
        }
        return WidgetSnapshot(
            updatedAt: now, accounts: rows, messages: messages.sorted(by: WidgetSnapshot.newestFirst), events: events,
            hidesContent: hidesContent, pushed: previous?.pushed ?? [])
    }
}
