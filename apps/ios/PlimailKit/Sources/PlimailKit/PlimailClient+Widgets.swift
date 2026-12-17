public import Foundation
public import PlimailWidgetData

extension PlimailClient {
    /// What the agenda widgets show, read from the server: the events of the next `days` days and the calendars the
    /// widgets' configuration offers. When the agenda cannot be read, what `previous` had of it is kept; nil when the
    /// accounts themselves cannot be read (offline, signed out), and the caller then keeps the previous snapshot
    /// rather than empty the widgets. With `hidesContent` (the user hides the widgets' content), nothing but the
    /// accounts is read.
    public func widgetSnapshot(
        previous: WidgetSnapshot?, hidesContent: Bool, now: Date = .now, days: Int = 7
    ) async -> WidgetSnapshot? {
        guard (try? await accounts()) != nil else { return nil }
        guard !hidesContent else { return WidgetSnapshot(updatedAt: now, events: nil, hidesContent: true) }
        let kept = previous?.hidesContent == false ? previous : nil
        let end = now.addingTimeInterval(TimeInterval(max(days, 1)) * 86_400)
        guard let found = try? await self.events(from: now, to: end) else {
            return WidgetSnapshot(updatedAt: now, events: kept?.events, calendars: kept?.calendars, hidesContent: false)
        }
        let calendars = await widgetCalendars() ?? kept?.calendars ?? []
        let colors = Dictionary(calendars.map { ($0.id, $0.color) }, uniquingKeysWith: { first, _ in first })
        let coming = found.filter { $0.end > now || ($0.end <= $0.start && $0.start >= now) }
            .sorted { ($0.start, $0.allDay ? 0 : 1) < ($1.start, $1.allDay ? 0 : 1) }
        // The API gives no iCalendar UID: the widgets match duplicates by title, start and end.
        let events = coming.prefix(WidgetSnapshot.eventLimit).map {
            WidgetSnapshot.Event(
                id: $0.id, title: $0.summary, location: $0.location, start: $0.start, end: $0.end,
                allDay: $0.allDay, color: $0.color ?? colors[$0.calendarId] ?? nil, calendarId: $0.calendarId)
        }
        return WidgetSnapshot(updatedAt: now, events: events, calendars: calendars, hidesContent: false)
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
}
