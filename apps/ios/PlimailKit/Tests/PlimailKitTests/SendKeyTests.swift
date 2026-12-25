import Foundation
import HTTPTypes
import PlimailKitTesting
import Testing

@testable import PlimailKit

@Suite struct SendKeyTests {
    private func message(_ body: String, draft: Int? = nil) -> OutgoingMessage {
        OutgoingMessage(
            from: SenderIdentity(accountId: "a", name: "Alex", email: "alex@example.org"), to: ["bob@example.org"], subject: "S", body: body,
            draft: draft.map { DraftPointer(uid: $0, folder: "Drafts", accountId: "a") })
    }
    private let refused = SendFailure(status: 500, json: ["error": "x"])
    private let lost = SendFailure(code: nil, isCertain: false)

    @Test func aRetryKeepsTheKey() {
        var key = SendKey()
        let first = key.key(for: message("a", draft: 1))
        key.failed(lost)
        #expect(key.key(for: message("a", draft: 2)) == first, "a draft saved meanwhile is the same message")
        key.failed(refused)
        #expect(key.key(for: message("a")) == first)
    }

    /// The server would answer the known key with « sent » though the first text left, not this one.
    @Test func anotherMessageAfterALostAnswerIsAskedAboutAndTakesANewKey() {
        var key = SendKey()
        #expect(!key.previousMayHaveLeft(before: message("a")), "nothing was sent")
        let first = key.key(for: message("a"))
        // The answer is lost, whether or not the failure was told.
        #expect(key.previousMayHaveLeft(before: message("b")))
        key.failed(lost)
        #expect(key.previousMayHaveLeft(before: message("b")))
        #expect(!key.previousMayHaveLeft(before: message("a", draft: 3)), "the same message: the same key is enough")
        var other = message("a")
        other.to = ["lea@example.org"]
        #expect(key.previousMayHaveLeft(before: other))
        other = message("a")
        other.files = [.init(filename: "a.pdf", contentType: "application/pdf", data: Data([1]))]
        #expect(key.previousMayHaveLeft(before: other))
        #expect(key.key(for: message("b")) != first)
        key.failed(refused)
        #expect(!key.previousMayHaveLeft(before: message("c")), "refused for certain")
    }

    /// The server found that the content is not the one it has under this key.
    @Test func theServerCanSayThatItIsAnotherMessage() {
        var key = SendKey()
        let first = key.key(for: message("a"))
        let changed = SendFailure(status: 409, json: ["error": "x", "code": "send_changed"])
        #expect(changed.isAnotherMessage && !changed.isCertain && !changed.mayHaveLeft)
        key.failed(changed)
        #expect(key.previousMayHaveLeft(before: message("a")), "asked, even with nothing changed since")
        #expect(key.key(for: message("a")) != first)
    }

    @Test func aMessageToSendLaterFollowsTheSameRule() {
        var key = SendKey()
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let first = key.key(for: message("a"), at: date)
        #expect(key.key(for: message("a"), at: date) == first)
        #expect(key.previousMayHaveLeft(before: message("a"), at: date + 60))
        #expect(key.key(for: message("a"), at: date + 60) != first)
    }

    @Test func aNewKeyOnlyForAnotherMessageAfterACertainRefusal() {
        var key = SendKey()
        let first = key.key(for: message("a"))
        key.failed(refused)
        let second = key.key(for: message("b"))
        #expect(second != first)
        // Told to look in the sent mail, the user sends it again.
        key.failed(SendFailure(status: 409, json: ["error": "x", "code": "check_sent"]))
        #expect(key.key(for: message("b")) != second)
    }

    @Test func whatIsCertain() {
        let certain = { (status: Int, json: [String: Any]?) in SendFailure(status: status, json: json).isCertain }
        #expect(certain(400, ["error": "x"]) && certain(500, ["error": "x"]) && certain(503, ["error": "x", "code": "smtp_disabled"]))
        #expect(!certain(500, ["error": "x", "code": "check_sent"]) && !certain(409, ["error": "already being sent"]))
        #expect(!certain(502, nil) && !certain(504, nil), "a gateway does not know")
        #expect(SendFailure(status: 500, json: ["error": "Message was rejected"]).text == HeldSend.failed.text)
    }

    @Test func theKeyGoesWithTheSend() async throws {
        let transport = FixtureTransport()
        let client = PlimailClient(
            serverURL: URL(string: "https://mail.example.org")!, store: InMemoryCredentialStore(), transport: transport)
        _ = try await client.login(username: FixtureTransport.username, password: FixtureTransport.password)
        _ = try await client.verifyTOTP(code: FixtureTransport.totpCode)
        #expect(try await client.send(message("a"), key: "k-1") == .sent(rejected: []))
        #expect(transport.requests.last?.headerFields[HTTPField.Name("X-Idempotency-Key")!] == "k-1")
    }
}
