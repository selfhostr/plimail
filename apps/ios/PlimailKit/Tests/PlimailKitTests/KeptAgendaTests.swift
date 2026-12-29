import Foundation
import Testing

@testable import PlimailKit

private func gregorian(_ zone: String) -> Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: zone)!
    return calendar
}

private let zurich = gregorian("Europe/Zurich")
private let server = URL(string: "https://mail.example.org")!
private let work = CalendarInfo(id: "work", accountId: "a", name: "Travail", color: "#7da9ff", eventColors: ["#4b6bff"])

private func at(_ year: Int, _ month: Int, _ day: Int = 1, _ hour: Int = 0) -> Date {
    zurich.date(from: DateComponents(year: year, month: month, day: day, hour: hour))!
}

private func event(_ id: String, _ start: Date, allDay: Bool = false) -> CalendarEvent {
    let end = allDay ? zurich.date(byAdding: .day, value: 1, to: start)! : start.addingTimeInterval(3600)
    return CalendarEvent(
        id: "\(id):", eventId: id, calendarId: "work", summary: id, location: "Salle 2", allDay: allDay, start: start, end: end)
}

private func root() -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("keptagenda-\(UUID().uuidString)", isDirectory: true)
}

private func cache(_ root: URL, user: String = "u1", server url: URL = server) -> MailCache {
    MailCache(root: root, serverURL: url, userId: user)
}

@MainActor @Suite struct KeptAgendaTests {
    private let today = at(2026, 6, 15, 9)

    /// A feed that read 2025 to 2027, one event a month, and what the phone keeps of it.
    private func kept(_ extra: [CalendarEvent] = []) async throws -> KeptAgenda {
        let feed = AgendaFeed(calendar: zurich)
        let all = (2025...2027).flatMap { year in (1...12).map { event("\(year)-\($0)", at(year, $0, 10, 9)) } } + extra
        try await feed.load(from: at(2025, 1), to: at(2028, 1), focus: today) { _ in AgendaAnswer(events: all) }
        return try #require(await feed.kept(calendars: [work], today: today))
    }

    private func names(_ feed: AgendaFeed, _ day: Date) -> [String] { feed.days.events(on: day).map(\.eventId) }

    @Test func itIsReadAgainAsItWasThenReplacedByTheServer() async throws {
        let root = root()
        defer { MailCache.purge(root: root) }
        await cache(root).save(agenda: try kept())

        let read = try #require(cache(root).agenda())
        #expect(read.calendars == [work])
        let feed = AgendaFeed(calendar: zurich)
        await feed.restore(read)
        #expect(names(feed, at(2026, 6, 10)) == ["2026-6"])
        #expect(feed.days.events(on: at(2026, 6, 10)).first?.location == "Salle 2")
        // From three months back to twelve ahead.
        #expect(feed.covers(at(2026, 3), at(2027, 7)))
        #expect(!feed.covers(at(2026, 2), at(2026, 3)) && names(feed, at(2026, 2, 10)).isEmpty)
        #expect(!feed.covers(at(2027, 7), at(2027, 8)) && names(feed, at(2027, 7, 10)).isEmpty)
        // Shown, and never taken for what the server says now.
        #expect(!feed.isFresh(at(2026, 6), at(2026, 7)))
        try await feed.load(from: at(2026, 6), to: at(2026, 7), focus: today) { _ in AgendaAnswer(events: []) }
        #expect(names(feed, at(2026, 6, 10)).isEmpty)
        #expect(names(feed, at(2026, 9, 10)) == ["2026-9"])
    }

    @Test func aCopyComesTooLateAfterTheServersAnswer() async throws {
        let copy = try await kept()
        let feed = AgendaFeed(calendar: zurich)
        try await feed.load(from: at(2026, 6), to: at(2026, 7), focus: today) { _ in AgendaAnswer(events: []) }
        await feed.restore(copy)
        #expect(names(feed, at(2026, 6, 10)).isEmpty)
    }

    @Test func aCalendarGoneSinceLeavesEveryMonth() async throws {
        let feed = AgendaFeed(calendar: zurich)
        await feed.restore(try kept())
        await feed.setCalendars([])
        #expect(names(feed, at(2026, 9, 10)).isEmpty)
    }

    @Test func anotherPersonOrServerNeverReadsIt() async throws {
        let root = root()
        defer { MailCache.purge(root: root) }
        await cache(root).save(agenda: try kept())
        #expect(cache(root, user: "u2").agenda() == nil)
        #expect(cache(root, server: URL(string: "https://other.example.org")!).agenda() == nil)
        #expect(cache(root).agenda() != nil)
    }

    @Test func theSignOutErasesItAndALateWriteLeavesNothing() async throws {
        let root = root()
        let before = cache(root)
        let copy = try await kept()
        await before.save(agenda: copy)
        MailCache.purge(root: root)
        #expect(cache(root).agenda() == nil)
        await before.save(agenda: copy)
        #expect(cache(root).agenda() == nil)
        #expect(!FileManager.default.fileExists(atPath: root.path))
    }

    @Test func aDamagedOrOlderCopyIsAsIfThereWereNone() async throws {
        let root = root()
        defer { MailCache.purge(root: root) }
        let cache = cache(root)
        await cache.save(agenda: try kept())
        let file = cache.directory.appendingPathComponent("agenda.json")
        let whole = try Data(contentsOf: file)
        try whole.prefix(whole.count / 2).write(to: file)
        #expect(cache.agenda() == nil)
        let text = String(decoding: whole, as: UTF8.self)
        #expect(text.contains("\"format\":1"))
        try Data(text.replacingOccurrences(of: "\"format\":1", with: "\"format\":0").utf8).write(to: file)
        #expect(cache.agenda() == nil)
        // And it is written over.
        await cache.save(agenda: try kept())
        #expect(cache.agenda() != nil)
    }

    @Test func inAnotherZoneADayStaysThatDay() async throws {
        let copy = try await kept([event("holiday", at(2026, 6, 20), allDay: true)])
        let tokyo = gregorian("Asia/Tokyo")
        let feed = AgendaFeed(calendar: tokyo)
        await feed.restore(copy)
        let day = tokyo.date(from: DateComponents(year: 2026, month: 6, day: 20))!
        let next = tokyo.date(from: DateComponents(year: 2026, month: 6, day: 21))!
        #expect(names(feed, day) == ["holiday"])
        #expect(names(feed, next).isEmpty)
        #expect(feed.covers(day, next))
        #expect(feed.days.events(on: tokyo.date(from: DateComponents(year: 2026, month: 6, day: 10))!).first?.start == at(2026, 6, 10, 9))
    }
}
