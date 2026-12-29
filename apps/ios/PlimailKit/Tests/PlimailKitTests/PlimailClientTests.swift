import Foundation
import HTTPTypes
import OpenAPIRuntime
import PlimailKitTesting
import Testing

@testable import PlimailKit

private let server = URL(string: "https://mail.example.org")!

private func signedInClient() async throws -> (PlimailClient, FixtureTransport, InMemoryCredentialStore) {
    let transport = FixtureTransport()
    let store = InMemoryCredentialStore()
    let client = PlimailClient(serverURL: server, store: store, transport: transport)
    #expect(try await client.login(username: FixtureTransport.username, password: FixtureTransport.password) == .totpRequired)
    _ = try await client.verifyTOTP(code: FixtureTransport.totpCode)
    return (client, transport, store)
}

@Suite struct SignIn {
    @Test func passwordThenTOTPKeepsTheSessionCookie() async throws {
        let transport = FixtureTransport()
        let store = InMemoryCredentialStore()
        let client = PlimailClient(serverURL: server, store: store, transport: transport)

        let step = try await client.login(username: "alex", password: "demo-password")
        #expect(step == .totpRequired)
        #expect(store.load() == .sessionCookie("pending-2fa"))

        let user = try await client.verifyTOTP(code: " 123 456 ")
        #expect(user == User(id: "0d4e6f8a-1b2c-4d3e-8f5a-6b7c8d9e0f12", username: "alex", displayName: "Alex Martin"))
        #expect(store.load() == .sessionCookie("signed-in"))
        #expect(transport.requests.last?.headerFields[.cookie] == "connect.sid=pending-2fa")
        #expect(try await client.currentUser().name == "Alex Martin")
    }

    @Test func wrongPasswordIsUnauthorizedWithTheServerMessage() async throws {
        let client = PlimailClient(serverURL: server, store: InMemoryCredentialStore(), transport: FixtureTransport())
        await #expect(throws: PlimailError.unauthorized("Invalid credentials")) {
            try await client.login(username: "alex", password: "nope")
        }
    }

    @Test func wrongCodeIsUnauthorized() async throws {
        let client = PlimailClient(serverURL: server, store: InMemoryCredentialStore(), transport: FixtureTransport())
        _ = try await client.login(username: "alex", password: "demo-password")
        await #expect(throws: PlimailError.unauthorized("Invalid code")) {
            try await client.verifyTOTP(code: "000000")
        }
    }

    @Test func aRefusedSessionIsForgotten() async throws {
        let store = InMemoryCredentialStore(.sessionCookie("expired"))
        let client = PlimailClient(serverURL: server, store: store, transport: FixtureTransport())
        await #expect(throws: PlimailError.unauthorized(nil)) { try await client.accounts() }
        #expect(store.load() == nil)
    }

    @Test func logoutForgetsTheCredential() async throws {
        let (client, _, store) = try await signedInClient()
        await client.logout()
        #expect(store.load() == nil)
        #expect(!client.hasCredential)
    }

    @Test func probeAcceptsASignedOutServer() async throws {
        let client = PlimailClient(serverURL: server, store: InMemoryCredentialStore(), transport: FixtureTransport())
        try await client.probe()
    }

    /// The token of this phone belongs to the server it was signed in to: another address, typed or scanned, never gets it.
    @Test func anotherServerIsAskedWithoutTheTokenOfThisPhone() async throws {
        let transport = FixtureTransport()
        let elsewhere = try #require(URL(string: "https://other.example"))
        try await PlimailClient.signedOut(elsewhere, transport: transport).probe()
        #expect(transport.requests.count == 1)
        #expect(transport.requests.allSatisfy { $0.headerFields[.authorization] == nil && $0.headerFields[.cookie] == nil })
        // What the sign-in used to do, with the store of this phone.
        let held = InMemoryCredentialStore(.deviceToken("plmd_old", origin: .signIn))
        try? await PlimailClient(serverURL: elsewhere, store: held, transport: transport).probe()
        #expect(transport.requests.last?.headerFields[.authorization] != nil)
    }
}

@Suite struct Mail {
    @Test func theBadgeCountsTheUnreadInboxesOfEveryAccount() async throws {
        let (client, _, _) = try await signedInClient()
        #expect(await client.unreadInboxTotal() == 4)
    }

    @Test func accountsMailboxesAndMessagesDecodeFromTheFixtures() async throws {
        let (client, _, _) = try await signedInClient()

        let accounts = try await client.accounts()
        #expect(accounts.map(\.name) == ["Personnel", "Travail"])
        #expect(accounts[0].email == "alex@example.org")
        #expect(accounts.map(\.initials) == ["AL", "CO"])
        #expect(accounts.map(\.hasError) == [false, true])

        let mailboxes = try await client.mailboxes(accountId: accounts[0].id)
        #expect(mailboxes.first?.role == .inbox)
        #expect(mailboxes.first?.unreadCount == 3)
        #expect(mailboxes.map(\.role).contains(.trash))
        #expect(mailboxes.last?.role == .other)
        #expect(mailboxes.filter(\.isHidden).map(\.path) == ["Voyages"])

        let messages = try await client.messages(accountId: accounts[0].id, mailboxPath: "INBOX")
        #expect(messages.count == 6)
        #expect(messages[0].subject == "Dîner samedi ?")
        #expect(messages[0].sender == "Camille Durand")
        #expect(messages[0].senderInitial == "C")
        #expect(messages[0].accountId == accounts[0].id)
        #expect(!messages[0].isRead)
        #expect(messages[0].date == ISO8601DateFormatter().date(from: "2026-12-03T07:42:00Z"))
        // A date written without fractional seconds reads too.
        #expect(messages[3].date == ISO8601DateFormatter().date(from: "2026-12-02T09:30:00Z"))
    }

    @Test func listQueryCarriesAccountAndFolder() async throws {
        let (client, transport, _) = try await signedInClient()
        _ = try await client.messages(accountId: "acc", mailboxPath: "Voyages/2026", limit: 20)
        let path = try #require(transport.requests.last?.path)
        let items = URLComponents(string: path)?.queryItems ?? []
        #expect(items.contains(URLQueryItem(name: "accountId", value: "acc")))
        #expect(items.contains(URLQueryItem(name: "folder", value: "Voyages/2026")))
        #expect(items.contains(URLQueryItem(name: "limit", value: "20")))
    }
}

@Suite struct Middleware {
    private func send(_ method: HTTPRequest.Method, store: InMemoryCredentialStore, setCookie: String? = nil)
        async throws -> HTTPRequest
    {
        let captured = Captured()
        var fields = HTTPFields()
        if let setCookie { fields[.setCookie] = setCookie }
        let response = HTTPResponse(status: .ok, headerFields: fields)
        _ = try await AuthMiddleware(store: ClientSession(store)).intercept(
            HTTPRequest(method: method, scheme: "https", authority: "mail.example.org", path: "/api/x"),
            body: nil, baseURL: server, operationID: "x"
        ) { request, _, _ in
            captured.request = request
            return (response, nil)
        }
        return try #require(captured.request)
    }

    @Test func sessionCookieAndCSRFHeader() async throws {
        let store = InMemoryCredentialStore(.sessionCookie("abc"))
        let post = try await send(.post, store: store)
        #expect(post.headerFields[.cookie] == "connect.sid=abc")
        #expect(post.headerFields[.xRequestedWith] == "Plimail")
        #expect(post.headerFields[.authorization] == nil)
        let get = try await send(.get, store: store)
        #expect(get.headerFields[.xRequestedWith] == nil)
    }

    @Test func deviceTokenIsABearer() async throws {
        let store = InMemoryCredentialStore(.deviceToken("tok", origin: .pairing))
        let request = try await send(.get, store: store)
        #expect(request.headerFields[.authorization] == "Bearer tok")
        #expect(request.headerFields[.cookie] == nil)
    }

    @Test func keepsTheSessionCookieFromSetCookie() async throws {
        let store = InMemoryCredentialStore()
        _ = try await send(.post, store: store, setCookie: "connect.sid=s%3Anew.sig; Path=/; HttpOnly")
        #expect(store.load() == .sessionCookie("s%3Anew.sig"))
        _ = try await send(.post, store: store, setCookie: "other=1; Path=/")
        #expect(store.load() == .sessionCookie("s%3Anew.sig"))
    }
}

private final class Captured: @unchecked Sendable {
    var request: HTTPRequest?
}

@Suite struct ServerAddresses {
    @Test(arguments: [
        ("mail.example.org", "https://mail.example.org"),
        ("  Mail.Example.org/ ", "https://mail.example.org"),
        ("https://example.org/plimail/", "https://example.org/plimail"),
        ("http://localhost:8787", "http://localhost:8787"),
        ("https://mail.example.org/?x=1#top", "https://mail.example.org"),
    ])
    func parses(input: String, expected: String) throws {
        #expect(try ServerAddress.parse(input).absoluteString == expected)
    }

    @Test(arguments: ["", "   ", "ftp://example.org", "mail example.org", "https://", "https://user@example.org"])
    func refuses(input: String) {
        #expect(throws: PlimailError.invalidServerAddress) { try ServerAddress.parse(input) }
    }
}

@Suite struct NotificationsPerAccount {
    @Test func theMutedAccountsComeFromTheAccountList() async throws {
        let (client, _, _) = try await signedInClient()
        #expect(try await client.mutedAccountIds() == ["7a1d9c34-2e5f-4b8a-a3c6-0f9e8d7c6b52"])
    }

    /// `PUT /api/accounts/{id}` replaces what it is given: anything beside the flag would overwrite the account.
    @Test(arguments: [true, false])
    func aSwitchSendsOnlyTheMuteFlag(on: Bool) async throws {
        let (client, transport, _) = try await signedInClient()
        try await client.setNotifications(accountId: "3f6c2a1e-8b4d-4c2a-9e71-5d0b6a7c8e11", on: on)
        let request = try #require(transport.requests.last)
        #expect(request.method == .put)
        #expect(request.path == "/api/accounts/3f6c2a1e-8b4d-4c2a-9e71-5d0b6a7c8e11")
        let body = try #require(transport.lastBody)
        #expect(Array(body.keys) == ["notifications_muted"])
        #expect(body["notifications_muted"] as? Bool == !on)
    }

    @Test func anUnknownAccountIsAnError() async throws {
        let (client, _, _) = try await signedInClient()
        await #expect(throws: PlimailError.self) {
            try await client.setNotifications(accountId: "00000000-0000-4000-8000-000000000000", on: false)
        }
    }
}
