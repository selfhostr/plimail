import Foundation
import HTTPTypes
import PlimailKitTesting
import PlimailWidgetData
import Testing

@testable import PlimailKit

private func signedIn() async throws -> (PlimailClient, FixtureTransport) {
    let transport = FixtureTransport()
    let client = PlimailClient(
        serverURL: URL(string: "https://mail.example.org")!, store: InMemoryCredentialStore(), transport: transport)
    _ = try await client.login(username: FixtureTransport.username, password: FixtureTransport.password)
    _ = try await client.verifyTOTP(code: FixtureTransport.totpCode)
    return (client, transport)
}

private let personnel = "3f6c2a1e-8b4d-4c2a-9e71-5d0b6a7c8e11"
private let travail = "7a1d9c34-2e5f-4b8a-a3c6-0f9e8d7c6b52"
/// Thursday 3 December 2026, 10:00 UTC: after the "Point hebdo" of the fixtures, before the rest of the week.
private let now = Date(timeIntervalSince1970: 1_796_292_000)

private var utc: Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC")!
    return calendar
}

private func taskReads(_ transport: FixtureTransport) -> Int {
    transport.requests.compactMap(\.path).filter { $0.hasPrefix("/api/tasks") }.count
}

private func freshDefaults() -> UserDefaults {
    let name = "plimail-tests-\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: name)!
    defaults.removePersistentDomain(forName: name)
    return defaults
}

@Suite struct WidgetSnapshotFetch {
    @Test func readsEachInboxCountItsNewestUnreadAndTheComingEvents() async throws {
        let (client, _) = try await signedIn()
        let shot = try #require(await client.widgetSnapshot(previous: nil, hidesContent: false, now: now))
        #expect(shot.accounts.map(\.id) == [personnel, travail])
        #expect(shot.accounts.map(\.inboxPath) == ["INBOX", "INBOX"])
        #expect(shot.unread(accountId: nil) == 4)
        #expect(shot.unread(accountId: travail) == 1)
        #expect(shot.latest(accountId: nil, limit: 5).map(\.sender) == [
            "Sophie Bernard", "Camille Durand", "Bibliothèque municipale", "Jonas Weber",
        ])
        #expect(shot.latest(accountId: nil, limit: 1).first?.subject == "Ordre du jour de jeudi")
        let events = shot.upcoming(at: now, limit: 10)
        #expect(events.map(\.title) == ["Réunion de jeudi (déplacée)", "Sport", "Revue du trimestre", "Anniversaire de Léa"])
        #expect(events.first?.color == "#f2b033")
        #expect(!shot.hidesContent)
    }

    @Test func keepsEachEventsCalendarAndTheCalendarsTheConfigurationOffers() async throws {
        let (client, _) = try await signedIn()
        let shot = try #require(await client.widgetSnapshot(previous: nil, hidesContent: false, now: now))
        // The ignored "Archives" is left out; the fixtures have no share, so every calendar is the account's.
        #expect(shot.calendars?.map(\.name) == ["Travail", "Réunions", "Sport"])
        #expect(shot.calendars?.allSatisfy { !$0.shared && $0.accountId == "ca000001-0000-4000-8000-000000000001" } == true)
        #expect(shot.upcoming(at: now, limit: 1).first?.calendarId == "cc000002-0000-4000-8000-000000000002")
    }

    @Test func readsTheOpenTasksOfEveryListDueFirstWithTheirListColour() async throws {
        let (client, _) = try await signedIn()
        let shot = try #require(await client.widgetSnapshot(previous: nil, hidesContent: false, now: now, calendar: utc))
        let todos = shot.openTodos(limit: 10)
        #expect(todos.map(\.title) == [
            "Payer la facture d'électricité", "Envoyer le rapport", "Préparer la revue", "Acheter du pain",
        ])
        #expect(todos.map(\.color) == ["#2fd17c", "#f2b033", "#f2b033", "#2fd17c"])
        #expect(todos[0].dueIsDay)
        #expect(todos[0].isOverdue(at: now, calendar: utc))
        // 09:00 in Zurich, an hour ahead of UTC in December.
        #expect(todos[2].due == Date(timeIntervalSince1970: 1_796_371_200))
        #expect(todos[3].due == nil && todos[3].priority == 1)
        #expect(shot.todosReadAt == now)
    }

    @Test func theTasksAreReadAgainOnlyAfterFiveMinutes() async throws {
        let (client, transport) = try await signedIn()
        let first = try #require(await client.widgetSnapshot(previous: nil, hidesContent: false, now: now))
        let reads = taskReads(transport)
        #expect(reads == 3)
        let soon = try #require(
            await client.widgetSnapshot(previous: first, hidesContent: false, now: now.addingTimeInterval(60)))
        #expect(taskReads(transport) == reads)
        #expect(soon.todos == first.todos)
        #expect(soon.todosReadAt == now)
        let later = now.addingTimeInterval(WidgetSnapshot.todoInterval)
        let again = try #require(await client.widgetSnapshot(previous: soon, hidesContent: false, now: later))
        #expect(taskReads(transport) == reads * 2)
        #expect(again.todosReadAt == later)
    }

    @Test func byDefaultTheWidgetsShowTheMailTheAgendaAndTheTasks() async throws {
        // Whatever the app's PIN: only "Masquer le contenu des widgets" hides them.
        let (client, _) = try await signedIn()
        let shot = try #require(
            await client.widgetSnapshot(
                previous: nil, hidesContent: WidgetPrivacy.hidesContent(in: freshDefaults()), now: now))
        #expect(!shot.messages.isEmpty)
        #expect(shot.events?.isEmpty == false)
        #expect(shot.todos?.isEmpty == false)
    }

    @Test func hiddenContentReadsOnlyTheCounts() async throws {
        let (client, transport) = try await signedIn()
        let shot = try #require(await client.widgetSnapshot(previous: nil, hidesContent: true, now: now))
        #expect(shot.unread(accountId: nil) == 4)
        #expect(shot.messages.isEmpty)
        #expect(shot.events == nil)
        #expect(shot.todos == nil)
        let paths = transport.requests.compactMap(\.path)
        #expect(!paths.contains {
            $0.hasPrefix("/api/mail/messages") || $0.hasPrefix("/api/calendar") || $0.hasPrefix("/api/tasks")
        })
    }

    @Test func withoutTheAccountsThereIsNoSnapshot() async {
        let client = PlimailClient(
            serverURL: URL(string: "https://mail.example.org")!, store: InMemoryCredentialStore(),
            transport: FixtureTransport())
        #expect(await client.widgetSnapshot(previous: nil, hidesContent: false, now: now) == nil)
    }

    @Test func keepsWhatWasPushedSoThatAPushIsNotCountedTwice() async throws {
        let (client, _) = try await signedIn()
        let previous = WidgetSnapshot(
            updatedAt: now, accounts: [], messages: [], events: nil, hidesContent: false, pushed: ["m1"])
        let shot = try #require(await client.widgetSnapshot(previous: previous, hidesContent: false, now: now))
        #expect(shot.pushed == ["m1"])
    }
}

@Suite struct TodoDates {
    private let zurich: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Europe/Zurich")!
        return calendar
    }()

    @Test func aDayIsItsLocalMidnight() {
        let date = TodoItem.date("2026-12-04", dateOnly: true, tzid: nil, calendar: zurich)
        #expect(date == Date(timeIntervalSince1970: 1_796_338_800))  // 2026-12-03T23:00:00Z
    }

    @Test func aTimeIsUTCWithZInItsZoneWithTzidElseLocal() {
        #expect(TodoItem.date("2026-12-04T09:00:00Z", dateOnly: false, tzid: "Europe/Zurich", calendar: zurich)
            == Date(timeIntervalSince1970: 1_796_374_800))
        #expect(TodoItem.date("2026-12-04T09:00:00", dateOnly: false, tzid: "America/New_York", calendar: zurich)
            == Date(timeIntervalSince1970: 1_796_392_800))
        // A zone this phone does not know (a Windows name), or none: the phone's own.
        #expect(TodoItem.date("2026-12-04T09:00:00", dateOnly: false, tzid: "W. Europe Standard Time", calendar: zurich)
            == Date(timeIntervalSince1970: 1_796_371_200))
        #expect(TodoItem.date("2026-12-04T09:00:00", dateOnly: false, tzid: nil, calendar: zurich)
            == Date(timeIntervalSince1970: 1_796_371_200))
    }

    @Test func anythingElseIsNoDate() {
        for value in ["", "2026-12", "2026-02-30", "2026-12-04T9:00", "2026-12-04T09:00:00+01:00", "demain"] {
            #expect(TodoItem.date(value, dateOnly: false, tzid: nil, calendar: zurich) == nil, "\(value)")
        }
    }
}
