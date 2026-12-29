public import Foundation

/// The agenda as the phone keeps it between two launches: the months around today, and what gives them their colours.
/// It lives with the rest of what is kept (`MailCache`), under the same protection, and goes with it.
public struct KeptAgenda: Codable, Sendable, Equatable {
    /// A copy of another shape is not read.
    static let format = 1
    /// How far it goes, in months before and after the current one.
    static let before = 3
    static let after = 12
    /// More than this is not worth reading at a launch: fewer months are kept then.
    static let most = 8_000

    let format: Int
    /// The zone the days were counted in.
    let timeZone: String
    /// The first days of the months read.
    let months: [Date]
    public let calendars: [CalendarInfo]
    let events: [CalendarEvent]

    init(months: [Date], calendars: [CalendarInfo], events: [CalendarEvent], timeZone: String) {
        format = Self.format
        self.timeZone = timeZone
        self.months = months
        self.calendars = calendars
        self.events = events
    }

    /// The same days counted in the zone of `calendar`, where the phone may be now: a month and an all-day event are days,
    /// a timed event is an instant.
    func counted(in calendar: Calendar) -> KeptAgenda? {
        guard timeZone != calendar.timeZone.identifier else { return self }
        var there = calendar
        guard let zone = TimeZone(identifier: timeZone) else { return nil }
        there.timeZone = zone
        func day(_ date: Date) -> Date {
            calendar.date(from: there.dateComponents([.year, .month, .day], from: date)) ?? date
        }
        let moved = events.map { event -> CalendarEvent in
            guard event.allDay else { return event }
            var event = event
            event.start = day(event.start)
            event.end = day(event.end)
            return event
        }
        return KeptAgenda(
            months: months.map(day), calendars: calendars, events: moved, timeZone: calendar.timeZone.identifier)
    }
}

extension AgendaMemory {
    /// What the phone keeps of it; nil when nothing around `today` was read.
    func kept(calendars: [CalendarInfo], today: Date) -> KeptAgenda? {
        var after = KeptAgenda.after
        while true {
            let near = MonthLayout.months(around: today, before: KeptAgenda.before, after: after, calendar: calendar)
            let known = near.filter { months[$0] != nil }
            guard !known.isEmpty else { return nil }
            let found = events(in: known)
            if found.count <= KeptAgenda.most {
                return KeptAgenda(
                    months: known, calendars: calendars, events: found, timeZone: calendar.timeZone.identifier)
            }
            guard after > 0 else { return nil }
            after /= 2
        }
    }

    /// Takes the phone's copy, before anything was read: all of it is to be read again.
    mutating func restore(_ kept: KeptAgenda) {
        guard months.isEmpty, let kept = kept.counted(in: calendar) else { return }
        take(kept.events, months: kept.months)
    }
}

extension MailCache {
    /// Off this actor for the longer part, which the mail does not wait for.
    public nonisolated func save(agenda: KeptAgenda) async {
        guard let data = try? JSONEncoder().encode(agenda) else { return }
        await write(encoded: data, to: file("agenda.json"))
    }

    /// The copy of this user on this server; nil when there is none, or none that can be read.
    public nonisolated func agenda() -> KeptAgenda? {
        guard let kept = Self.read(KeptAgenda.self, from: file("agenda.json")), kept.format == KeptAgenda.format else {
            return nil
        }
        return kept
    }
}
