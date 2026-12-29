import Foundation
import HTTPTypes
import OpenAPIRuntime
import PlimailKitTesting
import Testing

@testable import PlimailKit

private let server = URL(string: "https://mail.example.org")!
private let first = Credential.deviceToken("FIRST", origin: .signIn)
private let second = Credential.deviceToken("SECOND", origin: .signIn)

/// Answers when the test says so, and records the credentials it was sent.
private final class HeldTransport: ClientTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var seen: [String?] = []
    private var waiting: [CheckedContinuation<(Int, String), Never>] = []
    var held = true
    var answer = (200, #"{"user":{"id":"u1"}}"#)
    var sent: [String?] { lock.withLock { seen } }

    func send(_ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String) async throws -> (HTTPResponse, HTTPBody?) {
        lock.withLock { seen.append(request.headerFields[.authorization]) }
        let (status, text) = held ? await withCheckedContinuation { next in lock.withLock { waiting.append(next) } } : answer
        return (HTTPResponse(status: .init(code: status), headerFields: [.contentType: "application/json"]), HTTPBody(text))
    }

    func waitForRequest() async throws {
        while lock.withLock({ waiting.isEmpty }) { try await Task.sleep(for: .milliseconds(5)) }
    }

    func reply(_ status: Int, _ text: String) {
        lock.withLock { waiting.removeFirst() }.resume(returning: (status, text))
    }
}

/// Somebody signs in on this phone, as the app does it: with a new client over the same store.
private func signIn(on store: InMemoryCredentialStore) async throws -> PlimailClient {
    let client = PlimailClient(serverURL: server, store: store, transport: FixtureTransport())
    guard case .totpRequired(let challenge) = try await client.deviceLogin(
        username: FixtureTransport.username, password: FixtureTransport.password, deviceName: "iPhone")
    else { throw PlimailError.rejected("test", message: nil) }
    _ = try await client.verifyDeviceCode(challenge: challenge, code: FixtureTransport.totpCode)
    return client
}

private func isCancelled(_ error: (any Error)?) -> Bool {
    error.flatMap { PlimailClient.networkError($0) }?.code == .cancelled
}

@Suite struct ClientSessions {
    private let store = InMemoryCredentialStore(first)
    private let wire = HeldTransport()
    private var old: PlimailClient { PlimailClient(serverURL: server, store: store, transport: wire) }

    @Test func aClientSendsNothingOnceItsPersonLeft() async throws {
        let client = old
        store.endSession()
        wire.held = false
        await #expect(throws: PlimailError.unauthorized(nil)) { _ = try await client.rawJSONForTests() }
        await #expect(throws: PlimailError.self) { _ = try await client.pushConfig() }
        #expect(wire.sent.isEmpty && !client.hasCredential && client.shareSession() == nil)
    }

    @Test func aClientSendsNothingAsTheNextPerson() async throws {
        let client = old
        let next = try await signIn(on: store)
        let kept = store.load()
        wire.held = false
        for call in [{ _ = try await client.pushConfig() }, { _ = try await client.rawJSONForTests() }] as [() async throws -> Void] {
            var said: (any Error)?
            do { try await call() } catch { said = error }
            #expect(isCancelled(said), "\(String(describing: said))")
        }
        #expect(wire.sent.isEmpty && client.shareSession() == nil && !client.hasCredential)
        #expect(next.hasCredential && store.load() == kept)
    }

    @Test func aLateRefusalLeavesTheNextSessionAlone() async throws {
        let client = old
        let late = Task { try await client.rawJSONForTests() }
        try await wire.waitForRequest()
        let next = try await signIn(on: store)
        let kept = store.load()
        wire.reply(401, #"{"error":"Not authenticated"}"#)
        let error = await late.result.failure
        #expect(isCancelled(error), "\(String(describing: error))")
        #expect(kept != nil && store.load() == kept && next.hasCredential)
        _ = try await next.pushConfig()
    }

    @Test func aLateSignOutLeavesTheNextSessionAlone() async throws {
        let client = old
        let late = Task { await client.logout() }
        try await wire.waitForRequest()
        _ = try await signIn(on: store)
        let kept = store.load()
        wire.reply(200, "{}")
        await late.value
        #expect(kept != nil && store.load() == kept)
    }

    @Test func aLateAnswerIsDropped() async throws {
        let client = old
        let late = Task { try await client.rawJSONForTests() }
        try await wire.waitForRequest()
        _ = try await signIn(on: store)
        wire.reply(200, "{}")
        #expect(isCancelled(await late.result.failure))
    }

    @Test func aTokenRenewedAfterTheSignOutIsNotKept() async throws {
        let client = old
        let late = Task { try await client.refreshDeviceToken() }
        try await wire.waitForRequest()
        store.endSession()
        wire.reply(200, #"{"token":"RENEWED","expiresAt":"2027-03-03T08:00:00.000Z","device":{"id":"d","name":"iPhone","platform":"ios","createdAt":"2026-12-03T08:00:00.000Z","current":true}}"#)
        _ = await late.result
        #expect(store.load() == nil)
    }

    /// Neither a renewed token, by this client or another of the same person, nor a changed password ends anything.
    @Test func theSamePersonsClientsLiveOn() async throws {
        let store = InMemoryCredentialStore()
        let client = try await signIn(on: store)
        let transport = client.transport
        let background = PlimailClient(serverURL: server, store: store, transport: transport)
        let before = store.load()
        _ = try await client.refreshDeviceToken()
        #expect(store.load() != before)
        _ = try await background.pushConfig()
        _ = try await background.refreshDeviceToken()
        _ = try await client.pushConfig()
        #expect(client.hasCredential && background.hasCredential)
    }

    /// Every request refused at the same time says so: the screen that waits for the last one still learns that the session is over.
    @Test func allTheRefusalsOfOneSessionAreSaid() async throws {
        let client = old
        let calls = (0..<2).map { _ in Task { try await client.rawJSONForTests() } }
        try await wire.waitForRequest()
        while wire.sent.count < 2 { try await Task.sleep(for: .milliseconds(5)) }
        try await Task.sleep(for: .milliseconds(20))
        for _ in 0..<2 { wire.reply(401, #"{"error":"Not authenticated"}"#) }
        for call in calls {
            #expect(await call.result.failure as? PlimailError == .unauthorized(nil))
        }
        #expect(store.load() == nil)
    }

    @Test func aSignInOvertakenByAnotherIsNotKept() async throws {
        let store = InMemoryCredentialStore()
        let slow = PlimailClient(serverURL: server, store: store, transport: wire)
        let late = Task { try await slow.deviceLogin(username: "alex", password: "demo-password", deviceName: "iPhone") }
        try await wire.waitForRequest()
        _ = try await signIn(on: store)
        let kept = store.load()
        wire.reply(200, #"{"token":"LATE","expiresAt":"2027-03-03T08:00:00.000Z","user":{"id":"u9","username":"robin"}}"#)
        #expect(isCancelled(await late.result.failure))
        #expect(kept != nil && store.load() == kept)
    }
}

private extension PlimailClient {
    func rawJSONForTests() async throws -> Int {
        try await rawJSON(.get, "/api/push/devices", operation: "push_listDevices").0
    }
}

private extension Result {
    var failure: Failure? {
        if case .failure(let error) = self { return error }
        return nil
    }
}
