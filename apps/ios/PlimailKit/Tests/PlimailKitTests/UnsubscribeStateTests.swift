import Foundation
import HTTPTypes
import OpenAPIRuntime
import Testing
@testable import PlimailKit
import PlimailKitTesting

/// « Désabonné » follows the server's state (specs/api/mail-actions.md#mailunsubscribe).
@Suite struct UnsubscribeStateTests {
    /// Answers `mail.getMessage` with a row of the fixtures, carrying the two unsubscribe fields given.
    private struct Server: ClientTransport {
        let state: String?

        func send(_ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String) async throws -> (HTTPResponse, HTTPBody?) {
            let lists = try FixtureTransport.fixture("messages") as? [String: [String: Any]] ?? [:]
            var row = (lists.values.first?["messages"] as? [[String: Any]])?.first ?? [:]
            row["list_unsubscribe"] = "<mailto:leave@lists.example.com>"
            row["unsubscribed_at"] = "2026-12-20T10:00:00.000Z"
            if let state { row["unsubscribe_state"] = state }
            var fields = HTTPFields()
            fields[.contentType] = "application/json"
            return (HTTPResponse(status: .ok, headerFields: fields), HTTPBody(try JSONSerialization.data(withJSONObject: row)))
        }
    }

    private func detail(_ state: String?) async throws -> MessageDetail {
        let client = PlimailClient(
            serverURL: URL(string: "https://mail.example.com")!, store: InMemoryCredentialStore(), transport: Server(state: state))
        return try await client.message(id: "m1")
    }

    /// An older server dated a page or a mail it had only given.
    @Test func aDateAloneIsNotUnsubscribed() async throws {
        let message = try await detail(nil)
        #expect(message.unsubscribed != true)
        #expect(message.listUnsubscribe != nil)
    }

    @Test(arguments: ["page", "mail", "failed", "unknown"])
    func anythingButDoneIsNotUnsubscribed(state: String) async throws {
        let message = try await detail(state)
        #expect(message.unsubscribed != true)
    }

    @Test func doneIsUnsubscribed() async throws {
        let message = try await detail("done")
        #expect(message.unsubscribed == true)
    }
}
