public import Foundation
public import Observation

/// The events of the agenda's views: from memory at once, refreshed behind. A span on screen that is not known is asked for
/// alone; then the year before and the year after, and further as the scroll goes, so that it rarely meets an empty month.
@MainActor @Observable
public final class AgendaFeed {
    public typealias Fetch = @Sendable (AgendaSpan) async throws -> AgendaAnswer

    /// Every event known, filed by day.
    public private(set) var days = AgendaDayIndex([])
    private var months: [Date: AgendaMemory.Reading] = [:]
    /// Set by `show`: no server behind.
    private var fixed = false

    /// Whether the view moves under the finger: the events that are not needed at once wait for it to stop.
    @ObservationIgnored public var isMoving: () -> Bool = { false }
    /// Told that what is on screen changed, for the copy the phone keeps.
    @ObservationIgnored public var changed: () -> Void = {}
    /// How long what was read is good enough not to be asked for again as it comes back on screen.
    private static let freshness: TimeInterval = 60
    /// After a request ahead failed, none for a while.
    private static let pause: TimeInterval = 30

    @ObservationIgnored private var keeper: Keeper
    @ObservationIgnored private var calendar: Calendar
    @ObservationIgnored private let limits: AgendaMemory.Limits
    @ObservationIgnored private var shownVersion = 0
    @ObservationIgnored private var latest: Picture?
    @ObservationIgnored private var publishing: Task<Void, Never>?
    @ObservationIgnored private var filling: Task<Void, Never>?
    @ObservationIgnored private var asked: [Date: Int] = [:]
    @ObservationIgnored private var screen = AgendaSpan(start: .distantPast, end: .distantPast)
    @ObservationIgnored private var focus = Date.distantPast
    @ObservationIgnored private var pausedUntil = Date.distantPast
    @ObservationIgnored private var calendarIds: Set<String>?

    public convenience init(calendar: Calendar = .current) {
        self.init(calendar: calendar, limits: AgendaMemory.Limits())
    }

    init(calendar: Calendar, limits: AgendaMemory.Limits) {
        self.calendar = calendar
        self.limits = limits
        keeper = Keeper(AgendaMemory(calendar: calendar, limits: limits))
    }

    // MARK: What is known

    /// Whether every day from `start` to `end` was read, now or earlier.
    public func covers(_ start: Date, _ end: Date) -> Bool {
        fixed || readings(start, end).allSatisfy { $0 != nil }
    }

    /// Read a moment ago, and unchanged since as far as the phone knows.
    public func isFresh(_ start: Date, _ end: Date, at now: Date = .now) -> Bool {
        let limit = now.addingTimeInterval(-Self.freshness)
        return fixed || readings(start, end).allSatisfy { $0?.isGood(since: limit) == true }
    }

    private func readings(_ start: Date, _ end: Date) -> [AgendaMemory.Reading?] {
        let memory = AgendaMemory(calendar: calendar)
        let span = memory.whole(start, end)
        return memory.starts(from: span.start, to: span.end).map { months[$0] }
    }

    // MARK: Reading

    /// The events from `start` to `end`: all of them when `force` is set, else the ones not known or not fresh.
    /// `focus`: the day or the month on screen.
    public func load(
        from start: Date, to end: Date, focus: Date, force: Bool = false, fetch: @escaping Fetch
    ) async throws {
        look(from: start, to: end, focus: focus)
        let limit = force ? Date.distantFuture : Date.now.addingTimeInterval(-Self.freshness)
        let spans = await keeper.missing(in: screen, before: limit)
        let coming = spans.flatMap { AgendaMemory(calendar: calendar).starts(from: $0.start, to: $0.end) }
        for month in coming { asked[month, default: 0] += 1 }
        defer {
            for month in coming {
                let left = (asked[month] ?? 1) - 1
                asked[month] = left > 0 ? left : nil
            }
        }
        for span in spans {
            let keeper = self.keeper
            let request = await keeper.ask()
            let answer = try await fetch(span)
            if let picture = await keeper.apply(answer.events, for: span, request: request, focus: self.focus) {
                await publish(picture)
            }
        }
    }

    /// Reads ahead of the scroll, one request at a time, until there is enough on both sides; a new place on screen is
    /// taken into account by the one under way.
    public func fill(from start: Date, to end: Date, focus: Date, fetch: @escaping Fetch) {
        look(from: start, to: end, focus: focus)
        guard filling == nil, !fixed, Date.now >= pausedUntil else { return }
        filling = Task { [weak self] in
            while let self, !Task.isCancelled, await self.readAhead(fetch) {}
            if !Task.isCancelled { self?.filling = nil }
        }
    }

    private func readAhead(_ fetch: Fetch) async -> Bool {
        let keeper = self.keeper
        guard let span = await keeper.ahead(of: focus, asked: Set(asked.keys)) else { return false }
        let request = await keeper.ask()
        do {
            let answer = try await fetch(span)
            guard keeper === self.keeper else { return false }
            guard !answer.truncated else {
                await keeper.readNoMoreAhead()
                return false
            }
            if let picture = await keeper.apply(answer.events, for: span, request: request, focus: focus) {
                await publish(picture)
            }
            return true
        } catch {
            // Nobody waits for it: the months come when they are on screen, and that request says what fails.
            pausedUntil = Date.now.addingTimeInterval(Self.pause)
            return false
        }
    }

    private func look(from start: Date, to end: Date, focus: Date) {
        screen = AgendaMemory(calendar: calendar).whole(start, end)
        self.focus = focus
    }

    /// Waits for what `fill` started (the tests).
    func filled() async { await filling?.value }

    // MARK: Changes

    /// An event the person just saved: on its day at once, before the server gives it back.
    public func put(_ event: CalendarEvent) async { show(await keeper.change { $0.put(event) }) }

    /// What the form saved. The days of a series come with the next reading: only the server works them out.
    public func take(_ saved: SavedEvent) async {
        guard saved.isSeries else { return await put(saved.event) }
        let made = saved.event
        await change(eventId: made.eventId) {
            $0.summary = made.summary
            $0.location = made.location
            $0.calendarId = made.calendarId
            $0.color = made.color
        }
    }

    public func change(eventId: String, _ change: @escaping @Sendable (inout CalendarEvent) -> Void) async {
        show(await keeper.change { $0.change(eventId: eventId, change) })
    }

    /// Takes a deleted event off every view; whatever is read meanwhile does not bring it back.
    public func hide(eventId: String) async { show(await keeper.change { $0.hide(eventId: eventId) }) }

    /// The deletion was undone, or refused.
    public func restore(eventId: String) async { show(await keeper.change { $0.restore(eventId: eventId) }) }

    /// Something changed on the server: what is known stays on screen and is read again.
    public func expire() async {
        pausedUntil = .distantPast
        show(await keeper.change { $0.expire() })
    }

    /// The calendars shown now: the events of one hidden or removed go at once, those of one shown again are asked for.
    public func setCalendars(_ ids: Set<String>) async {
        defer { calendarIds = ids }
        guard let before = calendarIds, before != ids else { return }
        let gone = before.subtracting(ids)
        show(
            await keeper.change {
                $0.drop(calendars: gone)
                $0.expire()
            })
    }

    /// Empties it when the phone changed time zone: the days and the months are not the same any more.
    public func follow(_ now: Calendar) {
        guard now != calendar else { return }
        calendar = now
        keeper = Keeper(AgendaMemory(calendar: now, limits: limits))
        filling?.cancel()
        filling = nil
        latest = nil
        asked = [:]
        months = [:]
        days = AgendaDayIndex([], calendar: now)
        shownVersion = 0
    }

    /// The events of the demonstration, with no server.
    public func show(sample events: [CalendarEvent]) async {
        fixed = true
        show(await keeper.change { memory in events.forEach { memory.put($0) } })
    }

    // MARK: The phone's copy

    /// Shows what the phone kept, until the server answers.
    public func restore(_ kept: KeptAgenda) async {
        calendarIds = Set(kept.calendars.map(\.id))
        show(await keeper.change { $0.restore(kept) })
    }

    /// What to keep for the next launch; nil when there is nothing to.
    public func kept(calendars: [CalendarInfo], today: Date = .now) async -> KeptAgenda? {
        await keeper.kept(calendars: calendars, today: today)
    }

    // MARK: On screen

    /// Puts what was read on screen, once the scroll is at rest unless it shows months nothing is known of.
    private func publish(_ picture: Picture) async {
        guard picture.keeper === keeper else { return }
        if picture.number > latest?.number ?? 0 { latest = picture }
        if publishing == nil {
            publishing = Task {
                while isMoving(), covers(screen.start, screen.end) { try? await Task.sleep(for: .milliseconds(30)) }
                if let latest { show(latest) }
                publishing = nil
            }
        }
        await publishing?.value
    }

    private func show(_ picture: Picture) {
        guard picture.keeper === keeper, picture.number >= latest?.number ?? 0 else { return }
        latest = picture
        if picture.version != shownVersion {
            days = picture.days
            shownVersion = picture.version
        }
        if picture.months != months { months = picture.months }
        changed()
    }

    /// The memory as it was after its `number`th change.
    fileprivate struct Picture: Sendable {
        let keeper: Keeper
        let number: Int
        let version: Int
        let days: AgendaDayIndex
        let months: [Date: AgendaMemory.Reading]
    }

    /// Holds the memory away from the main thread, where merging and filing years of events would stop the scroll.
    fileprivate actor Keeper {
        private var memory: AgendaMemory
        private var filed: (version: Int, days: AgendaDayIndex)
        private var number = 0

        init(_ memory: AgendaMemory) {
            self.memory = memory
            filed = (0, AgendaDayIndex([], calendar: memory.calendar))
        }

        func ask() -> Int { memory.ask() }

        func missing(in span: AgendaSpan, before limit: Date) -> [AgendaSpan] { memory.missing(in: span, before: limit) }

        func ahead(of focus: Date, asked: Set<Date>) -> AgendaSpan? { memory.ahead(of: focus, asked: asked) }

        func readNoMoreAhead() { memory.readNoMoreAhead() }

        func kept(calendars: [CalendarInfo], today: Date) -> KeptAgenda? { memory.kept(calendars: calendars, today: today) }

        func apply(_ events: [CalendarEvent], for span: AgendaSpan, request: Int, focus: Date) -> Picture? {
            memory.apply(events, for: span, request: request, focus: focus) ? picture() : nil
        }

        func change(_ change: @Sendable (inout AgendaMemory) -> Void) -> Picture {
            change(&memory)
            return picture()
        }

        private func picture() -> Picture {
            if filed.version != memory.version {
                filed = (memory.version, AgendaDayIndex(memory.events, calendar: memory.calendar))
            }
            number += 1
            return Picture(
                keeper: self, number: number, version: memory.version, days: filed.days,
                months: memory.months)
        }
    }
}

/// An event as the form saved it.
public struct SavedEvent: Sendable, Equatable {
    public let event: CalendarEvent
    /// One of a series, edited whole.
    public let isSeries: Bool

    /// `color`: the event's own, nil when it wears its calendar's. `editing`: what it was before, nil for a new one.
    public init(
        _ saved: NewEvent, eventId: String, color: String?, editing: CalendarEvent?, calendar: Calendar = .current
    ) {
        var start = saved.start
        var end = saved.end
        if saved.allDay {
            start = calendar.startOfDay(for: saved.start)
            let last = max(start, calendar.startOfDay(for: saved.end))
            end = calendar.date(byAdding: .day, value: 1, to: last) ?? last
        }
        event = CalendarEvent(
            // As the server names the only occurrence of an event.
            id: editing?.id ?? "\(eventId):", eventId: eventId, calendarId: saved.calendarId, summary: saved.summary,
            location: saved.location.nilIfEmpty, allDay: saved.allDay, start: start, end: end,
            awaitsAnswer: editing?.awaitsAnswer ?? false, isRecurring: editing?.isRecurring ?? false, color: color)
        isSeries = editing?.isRecurring ?? false
    }
}
