import Foundation
import HTTPTypes
import OpenAPIRuntime
import Testing

@testable import PlimailKit

/// Answers one thing to every request and keeps the last one.
private final class OneAnswer: ClientTransport, @unchecked Sendable {
    private let status: Int
    private let json: String
    private let lock = NSLock()
    private var last: (HTTPRequest, Data)?
    var request: HTTPRequest? { lock.withLock { last?.0 } }
    var body: [String: Any] {
        (lock.withLock { last?.1 }.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]) ?? [:]
    }

    init(_ status: Int, _ json: String) {
        self.status = status
        self.json = json
    }

    func send(_ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String) async throws -> (HTTPResponse, HTTPBody?) {
        var data = Data()
        if let body { data = try await Data(collecting: body, upTo: 1 << 20) }
        lock.withLock { last = (request, data) }
        return (HTTPResponse(status: .init(code: status), headerFields: [.contentType: "application/json"]), HTTPBody(json))
    }
}

@Suite struct RecoveryEmailTests {
    private func client(_ answer: OneAnswer) throws -> (PlimailClient, InMemoryCredentialStore) {
        let store = InMemoryCredentialStore(.deviceToken("plmd_x", origin: .signIn))
        return (PlimailClient(serverURL: try #require(URL(string: "https://mail.example.org")), store: store, transport: answer), store)
    }

    @Test func theAddressAndTheOneWaitingForItsLink() async throws {
        let both = try client(OneAnswer(200, #"{"email":"a@b.ch","pendingEmail":"c@d.ch","canSend":true}"#)).0
        #expect(try await both.recoveryEmail() == RecoveryEmail(active: "a@b.ch", pending: "c@d.ch"))
        // A server before the pending one was given.
        let old = try client(OneAnswer(200, #"{"email":null}"#)).0
        #expect(try await old.recoveryEmail() == RecoveryEmail())
        // A server without the route: no page at all, and no error.
        let none = try client(OneAnswer(404, #"{"error":"Not found"}"#)).0
        #expect(try await none.recoveryEmail() == nil)
    }

    @Test func aRemovedAddressIsSentAsNullAndThePasswordOnlyWhenThereIsOne() async throws {
        let answer = OneAnswer(200, #"{"ok":true}"#)
        let (client, _) = try client(answer)
        try await client.updateRecoveryEmail(nil, password: "secret")
        #expect(answer.body["email"] is NSNull && answer.body["currentPassword"] as? String == "secret")
        #expect(answer.request?.method == .patch && answer.request?.path == "/api/auth/profile/recovery-email")
        try await client.updateRecoveryEmail("a@b.ch")
        #expect(answer.body["email"] as? String == "a@b.ch" && answer.body["currentPassword"] == nil)
    }

    @Test func eachRefusalHasItsSentence() async throws {
        let cases: [(Int, String, RecoveryEmailError)] = [
            (403, #"{"error":"x","code":"wrong_password"}"#, .wrongPassword),
            (403, #"{"error":"x","code":"reauth_required"}"#, .passwordNeeded),
            (400, #"{"error":"x","code":"no_password"}"#, .noPassword),
            (429, #"{"error":"x","code":"rate_limited"}"#, .tooManyTries),
            (429, #"{"error":"x"}"#, .tooManyLinks),
            (400, #"{"error":"Invalid email address"}"#, .invalid),
            (409, #"{"error":"x"}"#, .taken),
            (503, #"{"error":"x","code":"smtp_disabled"}"#, .cannotSend),
            (500, #"{"error":"x"}"#, .notSent),
            (404, #"{"error":"x"}"#, .other),
        ]
        for (status, json, expected) in cases {
            let (client, store) = try client(OneAnswer(status, json))
            await #expect(throws: expected) { try await client.updateRecoveryEmail("a@b.ch", password: "p") }
            #expect(store.load() != nil, "a wrong password signs nobody out")
        }
        #expect(Set(RecoveryEmailError.allCases.map(\.text)).count == RecoveryEmailError.allCases.count)
        #expect(RecoveryEmailError.wrongPassword.text.fr == "Le mot de passe est faux.")
        // A refused session does.
        let (client, store) = try client(OneAnswer(401, #"{"error":"Not authenticated"}"#))
        await #expect(throws: PlimailError.unauthorized(nil)) { try await client.updateRecoveryEmail("a@b.ch", password: "p") }
        #expect(store.load() == nil)
    }

    @Test func whatLooksLikeAnAddress() {
        for good in ["a@b.ch", " a.b+c@mail.example.org "] { #expect(RecoveryEmail.looksLikeAddress(good), "\(good)") }
        for bad in ["", "a", "a@b", "@b.ch", "a@", "a@.ch", "a@b.", "a b@c.ch", "a@b@c.ch"] {
            #expect(!RecoveryEmail.looksLikeAddress(bad), "\(bad)")
        }
    }
}
