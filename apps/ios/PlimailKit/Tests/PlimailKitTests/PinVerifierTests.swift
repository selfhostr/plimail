import Foundation
import Testing

@testable import PlimailKit

// The key is derived with CommonCrypto: under Linux there is none, these run on the Apple simulator.
#if canImport(CommonCrypto)

/// Few rounds: the tests check the logic; the real count is checked to be what the spec asks.
private func verifier(_ store: MemorySecretStore = MemorySecretStore()) -> PinVerifier {
    PinVerifier(store: store, rounds: 1_000)
}

@Suite struct PinOffline {
    @Test func theRoundsAreAtLeastWhatTheSpecAsks() {
        #expect(PinVerifier.defaultRounds >= 600_000)
    }

    @Test func pbkdf2MatchesAKnownVector() {
        // RFC 7914 section 11, PBKDF2-HMAC-SHA256: "passwd" / "salt", 1 round.
        let key = PinVerifier.pbkdf2("passwd", Data("salt".utf8), 1)
        #expect(key?.prefix(8).map { String(format: "%02x", $0) }.joined() == "55ac046e56e3089f")
    }

    @Test func noVerifierBeforeAnUnlockTheServerAccepted() {
        #expect(verifier().check(pin: "1234") == .unavailable)
        #expect(!verifier().isEnrolled)
    }

    @Test func theRightPinIsAccepted() {
        let pins = verifier()
        pins.enroll(pin: "1234")
        #expect(pins.check(pin: "1234") == .accepted)
    }

    @Test func aWrongPinIsRefusedAndCounted() {
        let pins = verifier()
        pins.enroll(pin: "1234")
        #expect(pins.check(pin: "0000") == .wrong(remaining: 4))
        #expect(pins.check(pin: "1111") == .wrong(remaining: 3))
    }

    @Test func theRightPinClearsTheCount() {
        let pins = verifier()
        pins.enroll(pin: "1234")
        for _ in 0..<4 { _ = pins.check(pin: "0000") }
        #expect(pins.check(pin: "1234") == .accepted)
        #expect(pins.check(pin: "0000") == .wrong(remaining: 4))
    }

    // 4. Five wrong ones across a restart: erased.
    @Test func theFifthWrongPinErasesEvenAcrossARestart() {
        let store = MemorySecretStore()
        let first = verifier(store)
        first.enroll(pin: "1234")
        #expect(first.check(pin: "0000") == .wrong(remaining: 4))
        #expect(first.check(pin: "0000") == .wrong(remaining: 3))
        // The app is stopped: a verifier made afresh from the same Keychain item.
        let second = verifier(store)
        #expect(second.check(pin: "0000") == .wrong(remaining: 2))
        #expect(second.check(pin: "0000") == .wrong(remaining: 1))
        #expect(verifier(store).check(pin: "0000") == .eraseNow)
        // It is gone: even the right PIN no longer opens anything.
        #expect(verifier(store).check(pin: "1234") == .unavailable)
    }

    @Test func theTryIsCountedBeforeTheCheckBegins() {
        let store = MemorySecretStore()
        let seen = Seen()
        let pins = PinVerifier(store: store, rounds: 1_000, derive: { pin, salt, rounds in
            // What the Keychain holds while the PIN is being derived: the try is already in it.
            let record = store.load().flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
            seen.set(record?["wrong"] as? Int)
            return PinVerifier.pbkdf2(pin, salt, rounds)
        })
        pins.enroll(pin: "1234")
        _ = pins.check(pin: "0000")
        #expect(seen.value == 1)
        _ = pins.check(pin: "1234")
        #expect(seen.value == 2)
    }

    // 4. PIN changed on the web meanwhile.
    @Test func aServerUnlockClearsTheCountAndReplacesThePin() {
        let pins = verifier()
        pins.enroll(pin: "1234")
        for _ in 0..<3 { _ = pins.check(pin: "0000") }
        #expect(pins.check(pin: "1234") == .accepted, "until the server is reached again the old PIN opens it")
        pins.enroll(pin: "5678")
        #expect(pins.check(pin: "1234") == .wrong(remaining: 4))
        #expect(pins.check(pin: "5678") == .accepted)
    }

    @Test func forgetGoesWithThePinsRemovalAndTheSignOut() {
        let pins = verifier()
        pins.enroll(pin: "1234")
        pins.forget()
        #expect(!pins.isEnrolled)
        #expect(pins.check(pin: "1234") == .unavailable)
    }

    @Test func thePinIsNotStoredAndTheSaltDiffers() throws {
        let store = MemorySecretStore()
        let pins = verifier(store)
        pins.enroll(pin: "482915")
        let first = try #require(store.load())
        #expect(String(decoding: first, as: UTF8.self).contains("482915") == false)
        pins.enroll(pin: "482915")
        #expect(try #require(store.load()) != first, "a new salt each time")
    }

    @Test func aStoreThatCannotWriteGivesNoTries() {
        let inner = MemorySecretStore()
        verifier(inner).enroll(pin: "1234")
        final class ReadOnly: SecretStore, @unchecked Sendable {
            let inner: MemorySecretStore
            init(_ inner: MemorySecretStore) { self.inner = inner }
            func load() -> Data? { inner.load() }
            func save(_ data: Data?) -> Bool { false }
        }
        // The count cannot be kept, so no try is given: the right PIN is not accepted either.
        #expect(PinVerifier(store: ReadOnly(inner), rounds: 1_000).check(pin: "1234") == .unavailable)
    }
}

private final class Seen: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: Int?
    var value: Int? { lock.withLock { stored } }
    func set(_ value: Int?) { lock.withLock { stored = value } }
}

/// Fails the writes of a record after the first `allowing`, to check what a failed reset leaves behind.
private final class FlakyStore: SecretStore, @unchecked Sendable {
    private let lock = NSLock()
    private var data: Data?
    private var writes = 0
    var failFromWrite = Int.max
    func load() -> Data? { lock.withLock { data } }
    func save(_ data: Data?) -> Bool {
        lock.withLock {
            if data != nil {
                writes += 1
                if writes >= failFromWrite { return false }
            }
            self.data = data
            return true
        }
    }
    func resetWrites() { lock.withLock { writes = 0 } }
}

@Suite struct PinTriesAddUp {
    @Test func serverRefusalsAndOfflineTriesAreOneCount() {
        let pins = verifier()
        pins.enroll(pin: "1234")
        for _ in 0..<3 { pins.recordServerRefusal() }
        #expect(pins.check(pin: "0000") == .wrong(remaining: 1), "three online plus one offline")
        #expect(pins.check(pin: "1111") == .eraseNow, "the fifth in all")
        #expect(!pins.isEnrolled)
    }

    @Test func theServerAloneNeverErasesOnThePhone() {
        let pins = verifier()
        pins.enroll(pin: "1234")
        for _ in 0..<8 { pins.recordServerRefusal() }
        #expect(pins.isEnrolled, "online the server decides the sign-out")
        #expect(pins.check(pin: "1234") == .accepted, "the right PIN still opens it, and clears the count")
        #expect(pins.check(pin: "0000") == .wrong(remaining: 4))
    }

    @Test func aWrongTryOfflineAfterManyRefusalsErases() {
        let pins = verifier()
        pins.enroll(pin: "1234")
        for _ in 0..<6 { pins.recordServerRefusal() }
        #expect(pins.check(pin: "0000") == .eraseNow)
    }

    @Test func anAcceptedUnlockStartsTheCountAgain() {
        let pins = verifier()
        pins.enroll(pin: "1234")
        for _ in 0..<4 { pins.recordServerRefusal() }
        pins.enroll(pin: "1234")
        #expect(pins.check(pin: "0000") == .wrong(remaining: 4))
    }

    @Test func faceIdClearsTheCount() {
        let pins = verifier()
        pins.enroll(pin: "1234")
        for _ in 0..<3 { pins.recordServerRefusal() }
        pins.clearCount()
        #expect(pins.check(pin: "0000") == .wrong(remaining: 4))
        let none = verifier()
        none.clearCount()  // nothing enrolled: nothing happens
        #expect(!none.isEnrolled)
    }

    @Test func aRightFifthTryWhoseResetCannotBeWrittenForgetsTheVerifier() {
        let store = FlakyStore()
        let pins = PinVerifier(store: store, rounds: 1_000)
        pins.enroll(pin: "1234")
        for _ in 0..<4 { pins.recordServerRefusal() }
        store.resetWrites()
        store.failFromWrite = 2  // the count before the check is written, the reset after it is not
        #expect(pins.check(pin: "1234") == .accepted)
        #expect(!pins.isEnrolled, "not left at 5, which would erase everything at the next launch")
    }

    @Test func theAppCountsServerRefusalsAndFaceId() throws {
        let text = try String(
            contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
                .deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Plimail/AppModel.swift"),
            encoding: .utf8)
        let answered = try #require(text.range(of: "private func serverAnswered("))
        #expect(String(text[answered.upperBound...].prefix(1_400)).contains("verifier.recordServerRefusal()"))
        let biometrics = try #require(text.range(of: "func unlockWithBiometrics() {"))
        #expect(String(text[biometrics.upperBound...].prefix(400)).contains("clearCount()"))
    }
}
#endif
