import Foundation
import HTTPTypes
import OpenAPIRuntime
import PlimailKitTesting
import Testing

@testable import PlimailKit

/// What an airport Wi-Fi answers in place of the server (specs/mobile-offline.md, "Reading without a network").
enum Captive: CaseIterable, CustomStringConvertible {
    case redirect, html200, html401, bareHtml401, jsonShapedWrong

    var description: String {
        switch self {
        case .redirect: "a redirect to the sign-in page"
        case .html200: "a 200 in HTML"
        case .html401: "a 401 in HTML"
        case .bareHtml401: "a 401 in HTML with no type"
        case .jsonShapedWrong: "a 200 in JSON of another shape"
        }
    }
}

private final class CaptiveTransport: ClientTransport, @unchecked Sendable {
    let inner = FixtureTransport()
    private let lock = NSLock()
    private var mode: Captive?
    func set(_ mode: Captive?) { lock.withLock { self.mode = mode } }
    /// An attachment answer of its own (body, type, whether the server names it), for the one test that needs it.
    var attachment: (HTTPBody, String, Bool)?

    func send(_ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String) async throws -> (HTTPResponse, HTTPBody?) {
        if let attachment, operationID == "mail_getAttachment" {
            var response = HTTPResponse(status: .ok)
            response.headerFields[.contentType] = attachment.1
            if attachment.2 { response.headerFields[.contentDisposition] = "attachment; filename=\"rapport.html\"" }
            return (response, attachment.0)
        }
        guard let mode = lock.withLock({ self.mode }) else {
            return try await inner.send(request, body: body, baseURL: baseURL, operationID: operationID)
        }
        let page = HTTPBody("<html><body>Sign in to the airport Wi-Fi</body></html>")
        switch mode {
        case .redirect:
            var response = HTTPResponse(status: .found)
            response.headerFields[.location] = "http://login.airport.example/portal"
            return (response, nil)
        case .html200:
            var response = HTTPResponse(status: .ok)
            response.headerFields[.contentType] = "text/html; charset=utf-8"
            return (response, page)
        case .html401:
            var response = HTTPResponse(status: .unauthorized)
            response.headerFields[.contentType] = "text/html"
            return (response, page)
        case .bareHtml401:
            return (HTTPResponse(status: .unauthorized), page)
        case .jsonShapedWrong:
            var response = HTTPResponse(status: .ok)
            response.headerFields[.contentType] = "application/json"
            return (response, HTTPBody("{\"hello\":\"portal\"}"))
        }
    }
}

@Suite struct CaptiveWifi {
    private let server = URL(string: "https://mail.example.org")!
    private let message = "c1a20001-3b4c-4d5e-9f6a-7b8c9d0e1f2a"

    private func signedIn() async throws -> (PlimailClient, CaptiveTransport, InMemoryCredentialStore) {
        let transport = CaptiveTransport()
        let store = InMemoryCredentialStore()
        let client = PlimailClient(serverURL: server, store: store, transport: transport)
        _ = try await client.login(username: FixtureTransport.username, password: FixtureTransport.password)
        _ = try await client.verifyTOTP(code: FixtureTransport.totpCode)
        return (client, transport, store)
    }

    /// No server: a network error, never a refused session, a refused PIN, or an answer.
    private func isNoServer(_ error: any Error) -> Bool {
        PlimailClient.isNoServer(error)
    }

    private func calls(_ client: PlimailClient, _ id: String) -> [(String, () async throws -> Void)] {
        [
            ("currentUser", { _ = try await client.currentUser() }),
            ("accounts", { _ = try await client.accounts() }),
            ("lockSettings", { _ = try await client.lockSettings() }),
            ("messages", { _ = try await client.messagePage(accountId: "a", mailboxPath: "INBOX") }),
            ("body", { _ = try await client.body(messageId: id) }),
            ("message", { _ = try await client.message(id: id) }),
            ("unlock", { _ = try await client.unlock(pin: "1234") }),
            ("attachment", { _ = try await client.attachment(messageId: id, part: "2") }),
        ]
    }

    @Test(arguments: Captive.allCases)
    func nothingTheWifiAnswersIsTheServer(_ mode: Captive) async throws {
        let (client, transport, store) = try await signedIn()
        let before = store.load()
        transport.set(mode)
        for (name, call) in calls(client, message) {
            // A file is whatever the server sends: a JSON file is a file. Only a web page is not one.
            if name == "attachment", mode == .jsonShapedWrong { continue }
            do {
                try await call()
                Issue.record("\(name) took \(mode) for an answer")
            } catch {
                #expect(isNoServer(error), "\(name) with \(mode): \(error)")
            }
        }
        // Still signed in: the credential was not forgotten.
        #expect(store.load() == before, "the credential survives \(mode)")
    }

    @Test func aRealUnauthorizedInJsonStillEndsTheSession() async throws {
        let (client, transport, store) = try await signedIn()
        transport.set(nil)
        // Our own 401 in JSON: the fixture server answers it for a client with no credential.
        store.save(nil)
        await #expect(throws: PlimailError.self) { _ = try await client.currentUser() }
    }

    /// A real HTML attachment, declared as anything, still opens: the server names it, a portal does not.
    @Test func aRealHtmlAttachmentStillOpensWhateverItIsDeclaredAs() async throws {
        let (client, transport, _) = try await signedIn()
        transport.set(nil)
        transport.attachment = (HTTPBody("<html><body>rapport</body></html>"), "application/octet-stream", true)
        let data = try await client.attachment(messageId: message, part: "2")
        #expect(String(decoding: data, as: UTF8.self).contains("rapport"))
        transport.attachment = (HTTPBody("<html><body>portal</body></html>"), "application/octet-stream", false)
        await #expect(throws: (any Error).self) { _ = try await client.attachment(messageId: message, part: "2") }
    }
}

@Suite struct CaptiveWifiRefresh {
    @Test(arguments: Captive.allCases)
    func theTokenRefreshKeepsTheTokenWhateverTheWifiSays(_ mode: Captive) async throws {
        let transport = CaptiveTransport()
        let store = InMemoryCredentialStore()
        store.save(.deviceToken("token-of-this-phone", origin: .pairing))
        let client = PlimailClient(serverURL: URL(string: "https://mail.example.org")!, store: store, transport: transport)
        transport.set(mode)
        do {
            _ = try await client.refreshDeviceToken()
            Issue.record("the refresh took \(mode) for an answer")
        } catch {
            #expect(PlimailClient.isNoServer(error), "\(mode): \(error)")
        }
        #expect(store.load() == .deviceToken("token-of-this-phone", origin: .pairing))
    }
}
