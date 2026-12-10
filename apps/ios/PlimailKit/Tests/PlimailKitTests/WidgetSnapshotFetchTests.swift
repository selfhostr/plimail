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

    @Test func aPinReadsOnlyTheCounts() async throws {
        let (client, transport) = try await signedIn()
        let shot = try #require(await client.widgetSnapshot(previous: nil, hidesContent: true, now: now))
        #expect(shot.unread(accountId: nil) == 4)
        #expect(shot.messages.isEmpty)
        #expect(shot.events == nil)
        let paths = transport.requests.compactMap(\.path)
        #expect(!paths.contains { $0.hasPrefix("/api/mail/messages") || $0.hasPrefix("/api/calendar") })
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
