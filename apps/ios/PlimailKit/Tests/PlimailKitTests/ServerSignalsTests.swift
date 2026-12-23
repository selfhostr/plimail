import Foundation
import PlimailKitTesting
import Testing

@testable import PlimailKit

private let server = URL(string: "https://mail.example.org")!
private let personnel = "3f6c2a1e-8b4d-4c2a-9e71-5d0b6a7c8e11"
private let travail = "7a1d9c34-2e5f-4b8a-a3c6-0f9e8d7c6b52"
private let camille = "c1a20001-3b4c-4d5e-9f6a-7b8c9d0e1f2a"
private let forwardedOne = "c1a20005-3b4c-4d5e-9f6a-7b8c9d0e1f2a"

private func signedIn() async throws -> PlimailClient {
    let client = PlimailClient(serverURL: server, store: InMemoryCredentialStore(), transport: FixtureTransport())
    _ = try await client.login(username: FixtureTransport.username, password: FixtureTransport.password)
    _ = try await client.verifyTOTP(code: FixtureTransport.totpCode)
    return client
}

private func parse(_ json: String, _ operation: String) -> ServerSignals {
    ServerSignals.parse(Data(json.utf8), operationID: operation)
}

@Suite struct SyncStatusDecoding {
    @Test func everyContractCodeHasItsOwnFrenchText() {
        let codes = [
            "auth_refused", "oauth_sign_in", "oauth_app", "imap_disabled", "unreachable", "connection_lost", "timeout",
            "tls", "server_busy", "unknown",
        ]
        #expect(AccountSyncStatus.Reason.allCases.map(\.rawValue) == codes)
        let texts = Set(AccountSyncStatus.Reason.allCases.map(\.text))
        #expect(texts.count == codes.count)
        #expect(AccountSyncStatus.Reason(code: "auth_refused") == .authRefused)
        // A code from a newer server reads as the generic one.
        #expect(AccountSyncStatus.Reason(code: "quota_exceeded") == .unknown)
    }

    @Test func readsTheCodeAndTheDatesNeverTheServerText() throws {
        let signals = parse(
            #"""
            [{"id":"a","sync_status":{"last_success_at":"2026-12-02T18:30:00.000Z","last_error_at":"2026-12-03T08:00:00Z",
              "last_error_reason":"tls","last_error_message":"The secure connection failed"}},
             {"id":"b","sync_status":{"last_success_at":"2026-12-03T08:00:00.000Z","last_error_at":null,
              "last_error_reason":null,"last_error_message":null}},
             {"id":"c"}]
            """#, "accounts_list")
        let failing = try #require(signals.syncStatus["a"])
        #expect(failing.lastErrorReason == .tls)
        #expect(failing.hasError)
        #expect(failing.lastSuccessAt == PlimailClient.instant("2026-12-02T18:30:00.000Z"))
        #expect(failing.lastErrorAt == PlimailClient.instant("2026-12-03T08:00:00Z"))
        let healthy = try #require(signals.syncStatus["b"])
        #expect(!healthy.hasError)
        #expect(healthy.lastErrorAt == nil)
        #expect(signals.syncStatus["c"] == nil)
    }

    @Test func accountsCarryItFromTheServerAndStayReadableWithout() async throws {
        let accounts = try await signedIn().accounts()
        let old = try #require(accounts.first { $0.id == personnel })
        #expect(old.syncStatus == nil)
        #expect(!old.hasError)
        let failing = try #require(accounts.first { $0.id == travail })
        #expect(failing.syncStatus?.lastErrorReason == .authRefused)
        #expect(failing.syncStatus?.lastSuccessAt == PlimailClient.instant("2026-12-02T18:30:00.000Z"))
        #expect(failing.hasError)
    }

    @Test func aStatusWithAnErrorRaisesTheDotWithoutTheOldField() {
        // The dot follows `sync_status` alone too: `sync_error` may be gone on a newer server.
        let status = AccountSyncStatus(json: ["last_error_reason": "timeout", "last_error_at": "2026-12-03T08:00:00Z"])
        #expect(status.hasError)
        #expect(status.lastErrorReason?.text == "Le serveur n'a pas répondu à temps.")
        // No reason, no error date: the two go together.
        #expect(AccountSyncStatus(json: ["last_error_at": "2026-12-03T08:00:00Z"]).lastErrorAt == nil)
    }
}

@Suite struct TrackerDecoding {
    @Test func countsAndSplit() {
        #expect(TrackerCount(total: 0).label == nil)
        #expect(TrackerCount(total: 1).label == "1 traceur bloqué")
        #expect(TrackerCount(total: 3, pixels: 2, links: 1).label == "3 traceurs bloqués")
        #expect(TrackerCount(total: 3, pixels: 2, links: 1).detail == "2 images espions, 1 lien de suivi")
        #expect(TrackerCount(total: 1, pixels: 0, links: 1).detail == "1 lien de suivi")
        #expect(TrackerCount(total: 3).detail == nil)
    }

    @Test func theSplitIsOptional() {
        let with = parse(#"{"trackersBlocked":3,"trackersBlockedByKind":{"pixels":2,"links":1}}"#, "mail_getBody")
        #expect(with.trackerKinds?.pixels == 2)
        #expect(with.trackerKinds?.links == 1)
        #expect(parse(#"{"trackersBlocked":3}"#, "mail_getBody").trackerKinds == nil)
    }

    @Test func theBodyCarriesThem() async throws {
        let client = try await signedIn()
        let body = try await client.body(messageId: camille)
        #expect(body.trackers == TrackerCount(total: 3, pixels: 2, links: 1))
        // A server that sends the total only.
        let other = try await client.body(messageId: "c1a20003-3b4c-4d5e-9f6a-7b8c9d0e1f2a")
        #expect(other.trackers == TrackerCount(total: 0))
        #expect(other.trackers?.label == nil)
    }
}

@Suite struct ReplyMarksDecoding {
    @Test func labelsAndSymbols() {
        #expect(ReplyMarks().label == nil)
        #expect(ReplyMarks().isEmpty)
        #expect(ReplyMarks(answered: true).label == "Répondu")
        #expect(ReplyMarks(answered: true, repliedAll: true).label == "Répondu à tous")
        #expect(ReplyMarks(forwarded: true).label == "Transféré")
        #expect(ReplyMarks(answered: true, forwarded: true).label == "Répondu et transféré")
        #expect(ReplyMarks(answered: true, repliedAll: true, forwarded: true).symbols == [
            "arrowshape.turn.up.left.2", "arrowshape.turn.up.right",
        ])
        #expect(ReplyMarks(answered: true).symbols == ["arrowshape.turn.up.left"])
    }

    @Test func rowsOfAListAThreadOrOneMessage() {
        let list = parse(
            #"{"messages":[{"id":"m1","is_read":true,"is_answered":true},{"id":"m2","is_read":false},{"id":"m3","is_read":true,"is_forwarded":true,"is_answered":false}],"nextCursor":null}"#,
            "mail_listMessages")
        #expect(list.marks == ["m1": ReplyMarks(answered: true), "m3": ReplyMarks(forwarded: true)])
        let one = parse(#"{"id":"m4","is_read":true,"is_answered":true,"is_replied_all":true}"#, "mail_getMessage")
        #expect(one.marks == ["m4": ReplyMarks(answered: true, repliedAll: true)])
        #expect(parse("not json", "mail_listMessages") == ServerSignals())
    }

    @Test func theListTheSearchAndTheReaderCarryThem() async throws {
        let client = try await signedIn()
        let rows = try await client.messages(accountId: personnel, mailboxPath: "INBOX")
        #expect(rows.first { $0.id == camille }?.replyMarks == ReplyMarks(answered: true, repliedAll: true))
        #expect(rows.first { $0.id == forwardedOne }?.replyMarks == ReplyMarks(forwarded: true))
        // A row from a server that does not say.
        #expect(rows.contains { $0.replyMarks == nil })
        let detail = try await client.message(id: camille)
        #expect(detail.replyMarks == ReplyMarks(answered: true, repliedAll: true))
        let found = try await client.search("Dîner")
        #expect(found.first { $0.id == camille }?.replyMarks?.repliedAll == true)
    }

    @Test func liveFlagsSetTheMarks() throws {
        let event = LiveEvent.parse(
            Data(#"{"type":"message_flags","accountId":"a","changes":[{"id":"m1","is_answered":true,"is_forwarded":true}]}"#.utf8))
        guard case .flags(let changes)? = event else {
            Issue.record("not a flags event")
            return
        }
        let change = try #require(changes.first)
        #expect(change == .init(id: "m1", isAnswered: true, isForwarded: true))

        var row = MessageSummary(
            id: "m1", accountId: "a", subject: nil, fromName: nil, fromEmail: nil, date: nil, snippet: nil, isRead: true)
        row.apply(change)
        #expect(row.replyMarks == ReplyMarks(answered: true, forwarded: true))
        #expect(row.isRead)
        // A change without the marks leaves them.
        row.apply(.init(id: "m1", isStarred: true))
        #expect(row.replyMarks == ReplyMarks(answered: true, forwarded: true))
        #expect(row.isStarred)

        var detail = MessageDetail(
            id: "m1", accountId: "a", accountEmail: "a@x", folder: "INBOX", subject: nil, from: nil, to: [], date: nil,
            isRead: true)
        detail.apply(.init(id: "m1", isRepliedAll: true))
        #expect(detail.replyMarks == ReplyMarks(repliedAll: true))
        #expect(detail.replyMarks?.label == "Répondu à tous")
    }

    @Test func keptRowsFromBeforeStillDecode() throws {
        // A row this phone kept before the marks existed: no `replyMarks` key.
        var row = MessageSummary(
            id: "m1", accountId: "a", subject: "s", fromName: nil, fromEmail: nil, date: nil, snippet: nil, isRead: true)
        var json = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(row)) as? [String: Any])
        json.removeValue(forKey: "replyMarks")
        let decoded = try JSONDecoder().decode(MessageSummary.self, from: JSONSerialization.data(withJSONObject: json))
        #expect(decoded.replyMarks == nil)
        row.replyMarks = ReplyMarks(answered: true)
        let again = try JSONDecoder().decode(MessageSummary.self, from: JSONEncoder().encode(row))
        #expect(again.replyMarks == ReplyMarks(answered: true))
    }

    @Test func theListTheSearchAndTheReaderCarryTheSenderVerdict() async throws {
        let client = try await signedIn()
        let rows = try await client.messages(accountId: personnel, mailboxPath: "INBOX")
        // The fixture says true for the first row, false for the second, null for the third; the others do not say.
        #expect(rows.first { $0.id == camille }?.senderVerified == true)
        #expect(rows.first { $0.id == camille }?.decorationAddress(inJunk: false, namesRecipients: false) == "camille@example.net")
        #expect(rows.first { $0.id == "c1a20002-3b4c-4d5e-9f6a-7b8c9d0e1f2a" }?.senderVerified == false)
        #expect(rows.first { $0.id == "c1a20003-3b4c-4d5e-9f6a-7b8c9d0e1f2a" }?.senderVerified == nil)
        #expect(rows.filter { $0.senderVerified != true }.allSatisfy {
            $0.decorationAddress(inJunk: false, namesRecipients: false) == nil
        })
        let found = try await client.search("Dîner")
        #expect(found.first { $0.id == camille }?.senderVerified == true)
        // A search spans every folder: the row says which one, so that a mail in Junk is told from the others.
        #expect(found.first { $0.id == camille }?.folder == "INBOX")
    }
}
