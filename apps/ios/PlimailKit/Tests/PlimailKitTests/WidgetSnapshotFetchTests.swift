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

/// Thursday 3 December 2026, 10:00 UTC: after the "Point hebdo" of the fixtures, before the rest of the week.
private let now = Date(timeIntervalSince1970: 1_796_292_000)

private func freshDefaults() -> UserDefaults {
    let name = "plimail-tests-\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: name)!
    defaults.removePersistentDomain(forName: name)
    return defaults
}

@Suite struct WidgetSnapshotFetch {
    @Test func readsTheComingEvents() async throws {
        let (client, _) = try await signedIn()
        let shot = try #require(await client.widgetSnapshot(previous: nil, hidesContent: false, now: now))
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

    @Test func neitherTheMailNorTheTasksAreRead() async throws {
        // Only the agenda widgets are left: a refresh reads no mailbox, no message and no task list.
        let (client, transport) = try await signedIn()
        let before = transport.requests.count
        _ = try #require(await client.widgetSnapshot(previous: nil, hidesContent: false, now: now))
        let paths = transport.requests.dropFirst(before).compactMap(\.path)
        #expect(!paths.contains { $0.hasPrefix("/api/mail") || $0.hasPrefix("/api/tasks") || $0.contains("/folders") })
        #expect(paths.contains { $0.hasPrefix("/api/calendar") })
    }

    @Test func byDefaultTheWidgetsShowTheAgenda() async throws {
        // Whatever the app's PIN: only "Masquer le contenu des widgets" hides it.
        let (client, _) = try await signedIn()
        let shot = try #require(
            await client.widgetSnapshot(
                previous: nil, hidesContent: WidgetPrivacy.hidesContent(in: freshDefaults()), now: now))
        #expect(shot.events?.isEmpty == false)
    }

    @Test func hiddenContentReadsNoAgenda() async throws {
        let (client, transport) = try await signedIn()
        let before = transport.requests.count
        let shot = try #require(await client.widgetSnapshot(previous: nil, hidesContent: true, now: now))
        #expect(shot.hidesContent)
        #expect(shot.events == nil && shot.calendars == nil)
        let paths = transport.requests.dropFirst(before).compactMap(\.path)
        #expect(!paths.contains {
            $0.hasPrefix("/api/mail") || $0.hasPrefix("/api/calendar") || $0.hasPrefix("/api/tasks")
                || $0.contains("/folders")
        })
    }

    @Test func withoutTheAccountsThereIsNoSnapshot() async {
        let client = PlimailClient(
            serverURL: URL(string: "https://mail.example.org")!, store: InMemoryCredentialStore(),
            transport: FixtureTransport())
        #expect(await client.widgetSnapshot(previous: nil, hidesContent: false, now: now) == nil)
    }
}
