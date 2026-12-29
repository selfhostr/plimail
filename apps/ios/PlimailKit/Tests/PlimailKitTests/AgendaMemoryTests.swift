import Foundation
import Testing

@testable import PlimailKit

private let zurich: Calendar = {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "Europe/Zurich")!
    return calendar
}()

private func at(_ year: Int, _ month: Int, _ day: Int = 1, _ hour: Int = 0) -> Date {
    zurich.date(from: DateComponents(year: year, month: month, day: day, hour: hour))!
}

private func event(_ id: String, _ start: Date, hours: Double = 1, calendar: String = "work") -> CalendarEvent {
    CalendarEvent(
        id: "\(id):", eventId: id, calendarId: calendar, summary: id, start: start, end: start.addingTimeInterval(hours * 3600))
}

private func span(_ from: Date, _ to: Date) -> AgendaSpan { AgendaSpan(start: from, end: to) }

@Suite struct AgendaMemoryTests {
    private func names(_ memory: AgendaMemory) -> [String] { memory.events.map(\.eventId).sorted() }

    @Test func answersAreMergedNotReplaced() {
        var memory = AgendaMemory(calendar: zurich)
        let first = memory.ask()
        memory.apply([event("june", at(2026, 6, 10))], for: span(at(2026, 5), at(2026, 9)), request: first, focus: at(2026, 6))
        let second = memory.ask()
        memory.apply([event("jan", at(2026, 1, 10))], for: span(at(2025, 12), at(2026, 4)), request: second, focus: at(2026, 1))
        #expect(names(memory) == ["jan", "june"])
        #expect(memory.missing(in: span(at(2026, 5), at(2026, 9))).isEmpty)
        #expect(memory.missing(in: span(at(2026, 3), at(2026, 6))) == [span(at(2026, 4), at(2026, 5))])
    }

    @Test func anEventAcrossTwoMonthsIsThereOnceAndGoesOnce() {
        var memory = AgendaMemory(calendar: zurich)
        let across = event("across", at(2026, 5, 31, 22), hours: 5)
        for month in [5, 6] {
            let request = memory.ask()
            memory.apply([across], for: span(at(2026, month), at(2026, month + 1)), request: request, focus: at(2026, 5))
        }
        #expect(names(memory) == ["across"])
        // Deleted on the server: reading one of its months is enough.
        let request = memory.ask()
        memory.apply([], for: span(at(2026, 6), at(2026, 7)), request: request, focus: at(2026, 6))
        #expect(names(memory).isEmpty)
    }

    @Test func aDeletionOnTheServerTakesItAwayAndNothingElse() {
        var memory = AgendaMemory(calendar: zurich)
        let all = span(at(2026, 1), at(2026, 7))
        var request = memory.ask()
        memory.apply([event("a", at(2026, 1, 5)), event("b", at(2026, 6, 5))], for: all, request: request, focus: at(2026, 1))
        request = memory.ask()
        memory.apply([], for: span(at(2026, 6), at(2026, 7)), request: request, focus: at(2026, 6))
        #expect(names(memory) == ["a"])
    }

    @Test func aStaleAnswerNeverOverwritesALaterOne() {
        var memory = AgendaMemory(calendar: zurich)
        let slow = memory.ask()
        let fast = memory.ask()
        memory.apply(
            [event("moved", at(2026, 4, 20)), event("new", at(2026, 4, 21))], for: span(at(2026, 4), at(2026, 5)), request: fast,
            focus: at(2026, 4))
        memory.apply(
            [
                event("moved", at(2026, 2, 1)), event("deleted", at(2026, 4, 3)),
                event("across", at(2026, 3, 31, 23), hours: 4), event("other", at(2026, 2, 2)),
            ], for: span(at(2026, 1), at(2026, 7)), request: slow, focus: at(2026, 4))
        #expect(names(memory) == ["moved", "new", "other"])
        #expect(memory.events.first { $0.eventId == "moved" }?.start == at(2026, 4, 20))
    }

    @Test func aMoveLeavesNoGhost() {
        var memory = AgendaMemory(calendar: zurich)
        var request = memory.ask()
        memory.apply([event("a", at(2026, 1, 5))], for: span(at(2026, 1), at(2026, 2)), request: request, focus: at(2026, 1))
        request = memory.ask()
        memory.apply([event("a", at(2026, 6, 5))], for: span(at(2026, 6), at(2026, 7)), request: request, focus: at(2026, 6))
        #expect(memory.events.map(\.start) == [at(2026, 6, 5)])
    }

    @Test func thePersonsChangesHoldAgainstAnswersAskedBefore() {
        var memory = AgendaMemory(calendar: zurich)
        let may = span(at(2026, 5), at(2026, 6))
        let first = memory.ask()
        memory.apply([event("old", at(2026, 5, 2)), event("gone", at(2026, 5, 3))], for: may, request: first, focus: at(2026, 5))
        let before = memory.ask()
        memory.put(event("made", at(2026, 5, 4)))
        memory.hide(eventId: "gone")
        memory.expire()
        let useful = memory.apply(
            [event("old", at(2026, 5, 2)), event("gone", at(2026, 5, 3))], for: may, request: before, focus: at(2026, 5))
        #expect(!useful)
        #expect(names(memory) == ["made", "old"])
        // What is known stays on screen, and is to be read again.
        #expect(memory.missing(in: may) == [may])
        memory.restore(eventId: "gone")
        #expect(names(memory) == ["gone", "made", "old"])
    }

    @Test func readsAYearOnBothSidesThenFurtherBeforeTheEdge() {
        var memory = AgendaMemory(calendar: zurich)
        func read(_ span: AgendaSpan, _ focus: Date) {
            let request = memory.ask()
            memory.apply([], for: span, request: request, focus: focus)
        }
        let focus = at(2026, 6)
        read(span(at(2026, 5), at(2026, 9)), focus)
        #expect(memory.ahead(of: focus) == span(at(2025, 5), at(2026, 5)))
        read(span(at(2025, 5), at(2026, 5)), focus)
        #expect(memory.ahead(of: focus) == span(at(2026, 9), at(2027, 9)))
        read(span(at(2026, 9), at(2027, 9)), focus)
        #expect(memory.ahead(of: focus) == nil)
        // Four months up, the edge is still nine months away; one more and a year is asked for.
        #expect(memory.ahead(of: at(2026, 2)) == nil)
        #expect(memory.ahead(of: at(2026, 1)) == span(at(2024, 5), at(2025, 5)))
        #expect(memory.ahead(of: at(2026, 1), asked: Set(memory.starts(from: at(2024, 5), to: at(2025, 5)))) == nil)
        memory.expire()
        let again = memory.ahead(of: focus)
        #expect(again?.start == at(2026, 6) || again?.end == at(2026, 7) || again?.start == at(2026, 7))
    }

    @Test func everythingOutOfDateIsReadAgainInAFewRequests() {
        var memory = AgendaMemory(calendar: zurich)
        let focus = at(2026, 6)
        let request = memory.ask()
        memory.apply([], for: span(at(2025, 5), at(2027, 9)), request: request, focus: focus)
        memory.expire()
        var asked = 0
        while let next = memory.ahead(of: focus), asked < 20 {
            asked += 1
            let request = memory.ask()
            memory.apply([], for: next, request: request, focus: focus)
        }
        #expect(asked <= 4)
        #expect(memory.missing(in: span(at(2025, 5), at(2027, 9))).isEmpty)
    }

    @Test func noRequestIsLongerThanTheServerTakes() {
        let memory = AgendaMemory(calendar: zurich)
        let spans = memory.missing(in: span(at(2026, 1), at(2028, 3)))
        #expect(spans == [span(at(2026, 1), at(2027, 1)), span(at(2027, 1), at(2028, 1)), span(at(2028, 1), at(2028, 3))])
    }

    @Test func theMonthsFarFromTheScreenAreForgotten() {
        var memory = AgendaMemory(calendar: zurich)
        for year in 2010...2026 {
            let events = (1...12).map { event("\(year)-\($0)", at(year, $0, 10)) }
            let request = memory.ask()
            memory.apply(events, for: span(at(year, 1), at(year + 1, 1)), request: request, focus: at(year, 6))
        }
        #expect(memory.months.count == 72)
        #expect(memory.events.count == 72)
        #expect(memory.months[at(2026, 12)] != nil && memory.months[at(2012, 1)] == nil)
    }

    @Test func aCrowdedAgendaKeepsWhatIsOnScreenAndStopsReadingAhead() {
        var memory = AgendaMemory(calendar: zurich, limits: .init(events: 100))
        for month in 1...12 {
            let events = (0..<20).map { event("\(month)-\($0)", at(2026, month, 1 + $0)) }
            let request = memory.ask()
            memory.apply(events, for: span(at(2026, month), zurich.date(byAdding: .month, value: 1, to: at(2026, month))!), request: request, focus: at(2026, 6))
        }
        #expect(memory.events.count <= 100)
        for month in 5...8 { #expect(memory.months[at(2026, month)] != nil, "\(month)") }
        #expect(memory.ahead(of: at(2026, 6)) == nil)
    }
}

/// A server that answers from a list, slowly when asked to.
private actor Server {
    var events: [CalendarEvent]
    private(set) var asked: [AgendaSpan] = []
    private var gates: [CheckedContinuation<Void, Never>] = []
    private var held = false

    init(_ events: [CalendarEvent]) { self.events = events }

    func set(_ events: [CalendarEvent]) { self.events = events }
    func hold() { held = true }
    func letGo() {
        held = false
        gates.forEach { $0.resume() }
        gates = []
    }

    /// The answer is what the server had when the request came.
    func answer(_ span: AgendaSpan) async -> AgendaAnswer {
        asked.append(span)
        let found = events.filter { $0.start < span.end && $0.end > span.start }
        if held { await withCheckedContinuation { gates.append($0) } }
        return AgendaAnswer(events: found)
    }
}

@MainActor @Suite struct AgendaFeedTests {
    private func every(month years: ClosedRange<Int>) -> [CalendarEvent] {
        years.flatMap { year in (1...12).map { event("\(year)-\($0)", at(year, $0, 10, 9)) } }
    }

    private func show(_ feed: AgendaFeed, _ server: Server, _ month: Date, force: Bool = false) async throws {
        let range = AgendaRange.months(around: month, calendar: zurich)
        let fetch: AgendaFeed.Fetch = { await server.answer($0) }
        if force || !feed.isFresh(range.start, range.end) {
            try await feed.load(from: range.start, to: range.end, focus: month, force: force, fetch: fetch)
        }
        feed.fill(from: range.start, to: range.end, focus: month, fetch: fetch)
    }

    private func names(_ feed: AgendaFeed, _ day: Date) -> [String] { feed.days.events(on: day).map(\.eventId) }

    @Test func scrollingAwayAndBackAsksForNothingAndShowsEverything() async throws {
        let server = Server(every(month: 2024...2028))
        let feed = AgendaFeed(calendar: zurich)
        try await show(feed, server, at(2026, 6))
        await feed.filled()
        #expect(await server.asked.count == 3)
        for month in [5, 4, 3, 4, 5, 6] {
            try await show(feed, server, at(2026, month))
            await feed.filled()
            #expect(names(feed, at(2026, month, 10)) == ["2026-\(month)"])
            #expect(names(feed, at(2026, 6, 10)) == ["2026-6"], "the first month never leaves")
        }
        #expect(await server.asked.count == 3)
        // Far up, one month at a time: every month is known before it is on screen.
        for back in 1...24 {
            let month = zurich.date(byAdding: .month, value: -back, to: at(2026, 6))!
            let range = AgendaRange.months(around: month, calendar: zurich)
            #expect(feed.covers(range.start, range.end), "\(back) months up")
            try await show(feed, server, month)
            await feed.filled()
        }
    }

    @Test func aLateAnswerDoesNotBringBackWhatWasDeleted() async throws {
        let server = Server(every(month: 2026...2026))
        let feed = AgendaFeed(calendar: zurich)
        try await show(feed, server, at(2026, 6))
        await feed.filled()
        await server.hold()
        let slow = Task { try await show(feed, server, at(2026, 6), force: true) }
        while await server.asked.count < 4 { await Task.yield() }
        await feed.hide(eventId: "2026-6")
        #expect(names(feed, at(2026, 6, 10)).isEmpty)
        await server.letGo()
        try await slow.value
        #expect(names(feed, at(2026, 6, 10)).isEmpty)
    }

    @Test func aDeletionOnTheServerIsSeenEverywhereAfterAChange() async throws {
        let server = Server(every(month: 2025...2027))
        let feed = AgendaFeed(calendar: zurich)
        try await show(feed, server, at(2026, 6))
        await feed.filled()
        await server.set(every(month: 2025...2027).filter { $0.eventId != "2026-6" && $0.eventId != "2025-9" })
        await feed.expire()
        #expect(names(feed, at(2026, 6, 10)) == ["2026-6"], "shown until the server says otherwise")
        try await show(feed, server, at(2026, 6))
        #expect(names(feed, at(2026, 6, 10)).isEmpty)
        await feed.filled()
        #expect(names(feed, at(2025, 9, 10)).isEmpty)
        #expect(names(feed, at(2025, 10, 10)) == ["2025-10"])
    }

    @Test func aHiddenCalendarLeavesEveryMonthAtOnce() async throws {
        let home = event("home", at(2026, 9, 10, 9), calendar: "home")
        let server = Server(every(month: 2026...2026) + [home])
        let feed = AgendaFeed(calendar: zurich)
        await feed.setCalendars(["work", "home"])
        try await show(feed, server, at(2026, 6))
        await feed.filled()
        #expect(names(feed, at(2026, 9, 10)).sorted() == ["2026-9", "home"])
        await feed.setCalendars(["work"])
        #expect(names(feed, at(2026, 9, 10)) == ["2026-9"])
    }

    @Test func aNewEventShowsBeforeTheServerGivesItBack() async throws {
        let server = Server([])
        let feed = AgendaFeed(calendar: zurich)
        try await show(feed, server, at(2026, 6))
        await feed.put(event("made", at(2026, 6, 12, 9)))
        #expect(names(feed, at(2026, 6, 12)) == ["made"])
    }

    @Test func aSavedEventIsTheOneTheServerWillName() async throws {
        let form = NewEvent(calendarId: "work", summary: "Congé", allDay: true, start: at(2026, 6, 12, 9), end: at(2026, 6, 13, 9))
        let new = SavedEvent(form, eventId: "e", color: nil, editing: nil, calendar: zurich)
        #expect(new.event.id == "e:" && new.event.start == at(2026, 6, 12) && new.event.end == at(2026, 6, 14))
        // Edited to another month: there, and only there.
        let feed = AgendaFeed(calendar: zurich)
        await feed.take(new)
        let moved = NewEvent(calendarId: "work", summary: "Congé", allDay: false, start: at(2026, 8, 1, 9), end: at(2026, 8, 1, 10))
        await feed.take(SavedEvent(moved, eventId: "e", color: nil, editing: new.event, calendar: zurich))
        #expect(names(feed, at(2026, 6, 12)).isEmpty)
        #expect(names(feed, at(2026, 8, 1)) == ["e"])
    }

    @Test func nothingIsRedrawnUnderTheFingerUnlessTheScreenIsEmpty() async throws {
        let server = Server(every(month: 2025...2027))
        let feed = AgendaFeed(calendar: zurich)
        var moving = true
        feed.isMoving = { moving }
        // Nothing known here: shown at once, moving or not.
        try await show(feed, server, at(2026, 6))
        #expect(names(feed, at(2026, 6, 10)) == ["2026-6"])
        while await server.asked.count < 2 { await Task.yield() }
        try await Task.sleep(for: .milliseconds(100))
        #expect(names(feed, at(2025, 10, 10)).isEmpty, "read ahead, it waits")
        moving = false
        await feed.filled()
        #expect(names(feed, at(2025, 10, 10)) == ["2025-10"])
    }
}
