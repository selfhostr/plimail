import Foundation
import Testing

@testable import PlimailKit

@Suite struct BiometryGuardTests {
    private let mine = Data([1]), added = Data([2])

    @Test func aFaceAddedAsksForThePinOnce() {
        let guarded = BiometryGuard(store: MemorySecretStore())
        guarded.trust(mine)
        #expect(guarded.verdict(mine) == .known)
        #expect(guarded.verdict(added) == .changed)
        guarded.learn(added)
        #expect(guarded.verdict(added) == .changed, "only the PIN makes it known")
        guarded.trust(added)
        #expect(guarded.verdict(added) == .known, "asked once, not in a loop")
        #expect(guarded.verdict(mine) == .changed, "removed again: the PIN too")
    }

    /// The version before kept nothing: nobody is asked for the PIN because of the update, online or not.
    @Test func theUpdateOfTheAppAsksNothing() {
        let guarded = BiometryGuard(store: MemorySecretStore())
        #expect(guarded.verdict(mine) == .first)
        guarded.learn(mine)
        #expect(guarded.verdict(mine) == .known && guarded.verdict(added) == .changed)
    }

    /// A phone with a PIN and no face yet: the first one may be somebody else's.
    @Test(arguments: [true, false]) func aFirstFaceAddedLaterAsksForThePinToo(accepted: Bool) {
        let guarded = BiometryGuard(store: MemorySecretStore())
        if accepted { guarded.trust(nil) } else { guarded.learn(nil) }
        #expect(guarded.verdict(added) == .changed)
        guarded.trust(added)
        #expect(guarded.verdict(added) == .known, "asked once")
    }

    @Test func aStateIosDoesNotGiveChangesNothing() {
        let guarded = BiometryGuard(store: MemorySecretStore())
        guarded.trust(mine)
        guarded.trust(nil)
        #expect(guarded.verdict(nil) == .known && guarded.verdict(added) == .changed)
    }

    @Test func aPinTheServerRefusesTakesItBack() {
        let guarded = BiometryGuard(store: MemorySecretStore())
        guarded.trust(added)
        guarded.distrust()
        #expect(guarded.verdict(added) == .changed && guarded.verdict(nil) == .changed)
        guarded.forget()
        #expect(guarded.verdict(added) == .first)
    }

    private func source(_ name: String) throws -> String {
        try String(
            contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
                .deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent(name),
            encoding: .utf8)
    }

    @Test func theAppFollowsTheRule() throws {
        let app = try source("Plimail/AppModel.swift")
        for marker in ["func pinAccepted(_ pin: String) {", "case .accepted:"] {
            let at = try #require(app.range(of: marker))
            #expect(app[at.upperBound...].prefix(260).contains("biometryGuard.trust("), Comment(rawValue: marker))
        }
        let forget = try #require(app.range(of: "static func forgetLocalMail()"))
        #expect(app[forget.upperBound...].prefix(120).contains("biometryGuard.forget()"))
        let lock = try source("Plimail/LockView.swift")
        let ask = try #require(lock.range(of: "private func unlockWithBiometrics() async {"))
        let body = lock[ask.upperBound...].components(separatedBy: "\n    }\n")[0]
        #expect(body.components(separatedBy: "mayAskBiometry(").count == 3, "looked at before the request and after it")
    }
}
