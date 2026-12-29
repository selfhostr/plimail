import Foundation
import HTTPTypes
import OpenAPIRuntime
import PlimailKitTesting
import Testing

@testable import PlimailKit

private func appSource(_ name: String) throws -> String {
    let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Plimail")
    return try String(contentsOf: dir.appendingPathComponent(name), encoding: .utf8)
}

// The key is derived with CommonCrypto: under Linux there is none, what derives one runs on the Apple simulator.
#if canImport(CommonCrypto)
/// Blocks inside the derivation until released, so that a sign-out can happen in the middle of it.
private final class Gate: @unchecked Sendable {
    private let entered = DispatchSemaphore(value: 0)
    private let released = DispatchSemaphore(value: 0)
    func derive() -> @Sendable (String, Data, Int) -> Data? {
        { [self] pin, salt, rounds in
            entered.signal()
            released.wait()
            return PinVerifier.pbkdf2(pin, salt, rounds)
        }
    }
    func waitUntilInside() { entered.wait() }
    func release() { released.signal() }
}
#endif

@Suite struct PinChangedOnThePhone {
#if canImport(CommonCrypto)
    @Test func theNewPinReplacesTheOldOneOffline() {
        let pins = PinVerifier(store: MemorySecretStore(), rounds: 1_000)
        pins.enroll(pin: "1234")
        pins.enroll(pin: "5678")
        #expect(pins.check(pin: "1234") == .wrong(remaining: 4), "the old PIN no longer opens it")
        #expect(pins.check(pin: "5678") == .accepted)
    }

    @Test func removingThePinForgetsTheVerifier() {
        let pins = PinVerifier(store: MemorySecretStore(), rounds: 1_000)
        pins.enroll(pin: "1234")
        pins.forget()
        #expect(pins.check(pin: "1234") == .unavailable)
    }
#endif

    @Test func theSettingsTellTheVerifierRightAfterTheServerTookTheChange() throws {
        let text = try appSource("SettingsPages.swift")
        let set = try #require(text.range(of: "try await store.client.setLockPin("))
        let afterSet = String(text[set.upperBound...].prefix(400))
        let enrolled = try #require(afterSet.range(of: "model.pinAccepted(newPin)"))
        let loaded = try #require(afterSet.range(of: "await model.loadLock()"))
        #expect(enrolled.lowerBound < loaded.lowerBound, "even if loadLock fails after it")
        let remove = try #require(text.range(of: "try await store.client.removeLockPin("))
        let afterRemove = String(text[remove.upperBound...].prefix(300))
        let forgotten = try #require(afterRemove.range(of: "model.pinRemoved()"))
        #expect(forgotten.lowerBound < (try #require(afterRemove.range(of: "await model.loadLock()"))).lowerBound)
    }
}

#if canImport(CommonCrypto)
@Suite struct PinRaces {
    @Test func aSignOutDuringTheHashLeavesNoVerifier() async {
        let store = MemorySecretStore()
        let gate = Gate()
        let pins = PinVerifier(store: store, rounds: 1_000, derive: gate.derive())
        let work = Task.detached { pins.enroll(pin: "1234") }
        gate.waitUntilInside()
        pins.forget()  // the sign-out, while the hash is computed
        gate.release()
        await work.value
        #expect(!pins.isEnrolled, "nothing written after the sign-out")
    }

    @Test func aTicketTakenBeforeASignOutIsVoid() {
        let pins = PinVerifier(store: MemorySecretStore(), rounds: 1_000)
        let ticket = pins.ticket()
        pins.forget()
        pins.enroll(pin: "1234", since: ticket)
        #expect(!pins.isEnrolled)
        pins.enroll(pin: "1234", since: pins.ticket())
        #expect(pins.isEnrolled)
    }

    @Test func aSignOutDuringACheckIsNotUndoneByIt() async {
        let store = MemorySecretStore()
        let setup = PinVerifier(store: store, rounds: 1_000)
        setup.enroll(pin: "1234")
        let gate = Gate()
        let pins = PinVerifier(store: store, rounds: 1_000, derive: gate.derive())
        let work = Task.detached { pins.check(pin: "1234") }
        gate.waitUntilInside()
        pins.forget()
        gate.release()
        _ = await work.value
        #expect(!pins.isEnrolled, "the right PIN's reset of the count does not bring the verifier back")
    }
}
#endif

@Suite struct KeychainAbsence {
    private final class Slot: KeychainSlot, @unchecked Sendable {
        var state: KeychainRead
        init(_ state: KeychainRead) { self.state = state }
        func read() -> KeychainRead { state }
        func write(_ data: Data) -> Bool { true }
        func delete() -> Bool { true }
    }
    private func vault(own: KeychainRead, shared: KeychainRead?) -> SessionVault {
        SessionVault(
            own: Slot(own), shared: shared.map { Slot($0) }, server: { URL(string: "https://mail.example.org") })
    }

    @Test func onlyATokenThatIsReallyGoneIsAbsent() {
        #expect(vault(own: .missing, shared: .missing).isAbsent)
        #expect(vault(own: .missing, shared: nil).isAbsent)
        #expect(!vault(own: .locked, shared: .locked).isAbsent, "the phone was not unlocked yet")
        #expect(!vault(own: .unreadable, shared: .missing).isAbsent, "a read that failed")
        #expect(!vault(own: .missing, shared: .locked).isAbsent)
        #expect(!vault(own: .missing, shared: .unreadable).isAbsent)
        #expect(!vault(own: .found(Data()), shared: .missing).isAbsent)
    }

    @Test func theLaunchForgetsWhatItKeepsOnlyForAnAbsentToken() throws {
        let text = try appSource("AppModel.swift")
        let guardAt = try #require(text.range(of: "guard client.hasCredential else {"))
        let body = String(text[guardAt.upperBound...].prefix(500))
        #expect(body.contains("isAbsent"))
        #expect(body.contains("Self.forgetLocalMail()"))
        let helper = try #require(text.range(of: "static func forgetLocalMail()"))
        let forgetBody = String(text[helper.upperBound...].prefix(300))
        #expect(forgetBody.contains("pinVerifier.forget()") && forgetBody.contains("MailCache.purge") && forgetBody.contains("removeCopies"))
    }

    @Test func everySignOutErasesTheVerifierTheMailAndTheCopies() throws {
        let text = try appSource("AppModel.swift")
        for marker in ["func signOut() async {", "func sessionEnded() {"] {
            let at = try #require(text.range(of: marker))
            #expect(String(text[at.upperBound...].prefix(900)).contains("leave(forgetShares:"), Comment(rawValue: marker))
        }
        let leave = try #require(text.range(of: "private func leave(forgetShares: Bool) {"))
        #expect(String(text[leave.upperBound...].prefix(200)).contains("Self.forgetLocalMail()"))
        let signedIn = try #require(text.range(of: "private func signedIn(_ user: User) async {"))
        #expect(String(text[signedIn.upperBound...].prefix(300)).contains("Self.pinVerifier.forget()"))
    }
}

private final class UnlockTransport: ClientTransport, @unchecked Sendable {
    let inner = FixtureTransport()
    var status = 200
    func send(_ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String) async throws -> (HTTPResponse, HTTPBody?) {
        if operationID == "auth_unlock", status != 200 {
            var response = HTTPResponse(status: .init(code: status))
            response.headerFields[.contentType] = "application/json"
            return (response, HTTPBody("{\"error\":\"Service unavailable\"}"))
        }
        return try await inner.send(request, body: body, baseURL: baseURL, operationID: operationID)
    }
}

@Suite struct UnlockWithAFailingServer {
    @Test(arguments: [500, 502, 503, 504])
    func aServerErrorIsNoServer(_ status: Int) async throws {
        let transport = UnlockTransport()
        let client = PlimailClient(
            serverURL: URL(string: "https://mail.example.org")!, store: InMemoryCredentialStore(), transport: transport)
        _ = try await client.login(username: FixtureTransport.username, password: FixtureTransport.password)
        _ = try await client.verifyTOTP(code: FixtureTransport.totpCode)
        transport.status = status
        do {
            _ = try await client.unlock(pin: "1234")
            Issue.record("a \(status) was taken for an answer")
        } catch {
            #expect(PlimailClient.networkError(error) != nil, Comment(rawValue: "\(status): \(error)"))
        }
    }

    @Test func aLateServerAnswerStillDecides() throws {
        let text = try appSource("AppModel.swift")
        let at = try #require(text.range(of: "private func whenServerAnswersLate("))
        let body = String(text[at.upperBound...].prefix(1_100))
        #expect(body.contains("case .wrongPin:") && body.contains("locked = true"))
        #expect(body.contains("case .signedOut:") && body.contains("sessionEnded()"))
        #expect(body.contains("case .unlocked:") && body.contains("serverAnswered"))
        // The timed-out request is handed over, not dropped.
        #expect(text.contains("late: request"))
    }
}

@Suite struct LateUnlockAfterARelock {
    @Test func aLateAnswerUnlocksOnlyTheLockScreenItsPinWasTypedFor() throws {
        let text = try appSource("AppModel.swift")
        let unlock = try #require(text.range(of: "func unlock(pin: String) async -> UnlockResult? {"))
        let entry = String(text[unlock.upperBound...].prefix(400))
        #expect(entry.contains("lockCount"), "the number of lockings is read when the PIN is typed")
        let answered = try #require(text.range(of: "private func serverAnswered("))
        let body = String(text[answered.upperBound...].prefix(700))
        let unlocked = try #require(body.range(of: "case .unlocked:"))
        let after = String(body[unlocked.upperBound...])
        let guardAt = try #require(after.range(of: "lockCount == "))
        let setAt = try #require(after.range(of: "locked = false"))
        #expect(guardAt.lowerBound < setAt.lowerBound, "locked = false only when no locking happened since")
        #expect(after.contains("pinAccepted(pin)"), "the verifier is written again in every case")
    }

    @Test func everyLockingIsCounted() throws {
        let text = try appSource("AppModel.swift")
        let declaration = try #require(text.range(of: "private(set) var locked = false"))
        let after = String(text[declaration.upperBound...].prefix(300))
        #expect(after.contains("didSet") && after.contains("lockCount += 1"))
    }
}

@Suite struct KeptSearchFolding {
    @Test func accentsAndCaseDoNotMatter() async {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("fold-\(UUID().uuidString)")
        defer { MailCache.purge(root: dir) }
        let cache = MailCache(root: dir, serverURL: URL(string: "https://mail.example.org")!, userId: "u")
        let detail = MessageDetail(
            id: "a", accountId: "a", accountEmail: "me@example.org", folder: "INBOX", subject: "Votre réservation à Zürich",
            from: MailAddress(name: "Françoise", email: "f@example.org"), to: [], date: .now, isRead: false)
        await cache.keep(detail, body: MessageBody(html: nil, text: "Départ de l'hôtel"), folder: "INBOX", starred: false)
        for query in ["reservation", "RÉSERVATION", "zurich", "Zürich", "francoise", "depart hotel", "HÔTEL"] {
            #expect(await cache.searchKept(query).map(\.id) == ["a"], Comment(rawValue: query))
        }
        #expect(await cache.searchKept("zuerich").isEmpty)
    }
}
