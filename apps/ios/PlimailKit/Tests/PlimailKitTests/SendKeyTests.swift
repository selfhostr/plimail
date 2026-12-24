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
        key.failed(lost)
        #expect(key.key(for: message("b")) == first, "it may have left: never a second copy")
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
