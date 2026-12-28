import Foundation
import Testing

@testable import PlimailKit

/// Time that moves only when the test says so.
@MainActor private final class ManualClock {
    private(set) var now = 1000.0
    private var sleepers: [UUID: (until: Double, wake: CheckedContinuation<Void, any Error>)] = [:]
    var waits: [Double] { sleepers.values.map { $0.until - now }.sorted() }

    func sleep(_ seconds: Double) async throws {
        let id = UUID()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
                guard !Task.isCancelled else { return continuation.resume(throwing: CancellationError()) }
                sleepers[id] = (until: now + seconds, wake: continuation)
            }
        } onCancel: {
            Task { @MainActor in self.sleepers.removeValue(forKey: id)?.wake.resume(throwing: CancellationError()) }
        }
    }

    func advance(_ seconds: Double) async {
        now += seconds
        for (id, sleeper) in sleepers where sleeper.until <= now {
            sleepers[id] = nil
            sleeper.wake.resume()
        }
        await settle()
    }

    /// Lets the requests and the timers just woken run to their next stop: they hop between threads, so real time passes.
    func settle() async {
        for _ in 0..<12 {
            try? await Task.sleep(for: .milliseconds(2))
            for _ in 0..<10 { await Task.yield() }
        }
    }
}

/// A server that answers what the test wrote, in order (the last answer again and again), as JSON or as an error.
private final class ScriptedServer: @unchecked Sendable {
    enum Answer {
        case json(String)
        case refused(Int, String?)
        case error(any Error)
    }

    static let code = #"{"id":"flow-1","userCode":"ABCD-1234","verificationUri":"https://www.microsoft.com/link","expiresIn":900,"interval":5}"#
    private let lock = NSLock()
    private var script: [String: [Answer]]
    private var log: [String] = []
    private var gates: [String: CheckedContinuation<Void, Never>] = [:]
    private var held: Set<String> = []

    init(start: [Answer] = [.json(code)], check: [Answer] = [.json(#"{"status":"pending","retryAfter":5}"#)], connect: [Answer] = [.json(#"{"ok":true,"connection":"connected"}"#)]) {
        script = ["start": start, "check": check, "connect": connect, "cancel": [.json(#"{"ok":true}"#)]]
    }

    var calls: [String] { lock.withLock { log } }
    func count(_ call: String) -> Int { calls.count { $0.hasPrefix(call) } }
    func answer(_ name: String, _ answers: Answer...) { lock.withLock { script[name] = answers } }
    /// The next call of this name is answered only at `release`.
    func hold(_ name: String) { _ = lock.withLock { held.insert(name) } }
    func release(_ name: String) { lock.withLock { gates.removeValue(forKey: name) }?.resume() }

    var service: ServerCodeSignIn {
        ServerCodeSignIn { [self] method, path, query, body in
            let line = "\(method) /\(path.joined(separator: "/"))" + (query.isEmpty ? "" : "?" + query.map { "\($0.name)=\($0.value ?? "")" }.joined(separator: "&"))
            let name =
                switch (method, path.last) {
                case ("DELETE", _): "cancel"
                case (_, "check"): "check"
                case (_, "reconnect"): "connect"
                default: "start"
                }
            lock.withLock { log.append(name + " " + line + (body.map { fields in " \(fields.map { "\($0.key)=\($0.value)" })" } ?? "")) }
            if lock.withLock({ held.remove(name) != nil }) {
                await withCheckedContinuation { gate in lock.withLock { gates[name] = gate } }
            }
            let answer: Answer = lock.withLock {
                let left = script[name]!
                if left.count > 1 { script[name] = Array(left.dropFirst()) }
                return left[0]
            }
            switch answer {
            case .json(let text): return Data(text.utf8)
            case .refused(let status, let code): throw ChatAPIError(status: status, code: code)
            case .error(let error): throw error
            }
        }
    }
}

@MainActor private struct Rig {
    let clock = ManualClock()
    let server: ScriptedServer
    let sign: CodeSignInController
    let linked = Counter()

    final class Counter { var value = 0 }

    init(_ server: ScriptedServer = ScriptedServer(), accountId: String? = nil, reconnect: Bool = false) {
        self.server = server
        let clock = self.clock
        sign = CodeSignInController(
            service: server.service, accountId: accountId, reconnect: reconnect, now: { clock.now }, sleep: { try await clock.sleep($0) })
        let linked = self.linked
        sign.onLinked = { linked.value += 1 }
    }

    func begin() async {
        sign.begin()
        await clock.settle()
    }

    func front(_ front: Bool) async {
        sign.setFront(front)
        await clock.settle()
    }

    var failure: CodeSignInFailure? { if case .failed(let failure) = sign.step { failure } else { nil } }
    var code: String? { if case .code(let code, _) = sign.step { code.userCode } else { nil } }
    var offline: Bool { if case .code(_, true) = sign.step { true } else { false } }
}

@MainActor @Suite struct CodeSignInTests {
    @Test func theCodeIsShownThenTheSignInEndsByItself() async {
        let rig = Rig(ScriptedServer(check: [.json(#"{"status":"pending","retryAfter":5}"#), .json(#"{"status":"done","accountId":"a1","email":"x@outlook.com","created":true}"#)]))
        #expect(rig.sign.step == .preparing)
        await rig.begin()
        #expect(rig.code == "ABCD-1234" && rig.server.count("check") == 0)
        await rig.clock.advance(4)
        #expect(rig.server.count("check") == 0, "not before the interval")
        await rig.clock.advance(1)
        #expect(rig.server.count("check") == 1 && rig.code != nil)
        await rig.clock.advance(5)
        #expect(rig.sign.step == .done(accountId: "a1") && rig.linked.value == 1)
        #expect(rig.server.calls == [
            "start POST /oauth/microsoft/device []", "check POST /oauth/microsoft/device/flow-1/check",
            "check POST /oauth/microsoft/device/flow-1/check", "connect POST /accounts/a1/reconnect?wait=1",
        ])
        await rig.clock.advance(600)
        rig.sign.leave()
        await rig.clock.settle()
        #expect(rig.server.calls.count == 4, "nothing more is asked, nothing is cancelled")
    }

    @Test func aRepairNamesItsAccount() async {
        let rig = Rig(accountId: "a7")
        await rig.begin()
        #expect(rig.server.calls == [#"start POST /oauth/microsoft/device ["accountId=a7"]"#])
    }

    @Test func slowDownIsFollowedAndOddIntervalsAreBounded() async {
        let rig = Rig(ScriptedServer(check: [.json(#"{"status":"pending","retryAfter":10}"#), .json(#"{"status":"pending","retryAfter":0}"#), .json(#"{"status":"pending","retryAfter":9999}"#), .json(#"{"status":"pending"}"#), .json(#"{"status":"pending","retryAfter":0.01}"#)]))
        await rig.begin()
        await rig.clock.advance(5)
        #expect(rig.clock.waits == [10])
        await rig.clock.advance(9)
        #expect(rig.server.count("check") == 1)
        await rig.clock.advance(1)
        #expect(rig.clock.waits == [5], "0 is not an interval")
        await rig.clock.advance(5)
        #expect(rig.clock.waits == [60], "never longer than a minute")
        await rig.clock.advance(60)
        #expect(rig.clock.waits == [5])
        await rig.clock.advance(5)
        #expect(rig.clock.waits == [1], "never faster than a second")
    }

    @Test func anExpiredCodeGetsOneLastCheckThenANewOne() async {
        let rig = Rig(ScriptedServer(start: [.json(ScriptedServer.code.replacing("900", with: "12")), .json(ScriptedServer.code.replacing("ABCD", with: "WXYZ"))]))
        await rig.begin()
        await rig.clock.advance(5)
        await rig.clock.advance(5)
        #expect(rig.clock.waits == [2], "the end of the code comes before the next interval")
        await rig.clock.advance(2)
        #expect(rig.server.count("check") == 3 && rig.failure?.reason == .expired && rig.failure?.button == "Nouveau code")
        await rig.clock.advance(100)
        #expect(rig.server.count("check") == 3)
        rig.sign.retry()
        await rig.clock.settle()
        #expect(rig.code == "WXYZ-1234")
    }

    @Test func aCodeGrantedAtTheLastMomentStillCounts() async {
        let rig = Rig(ScriptedServer(start: [.json(ScriptedServer.code.replacing("900", with: "3"))], check: [.json(#"{"status":"done","accountId":"a1"}"#)]))
        await rig.begin()
        await rig.front(false)
        await rig.clock.advance(4)
        await rig.front(true)
        #expect(rig.sign.step == .done(accountId: "a1"))
    }

    @Test func nothingIsAskedBehindTheBrowserAndTheReturnAsksAtOnce() async {
        let rig = Rig()
        await rig.begin()
        await rig.clock.advance(1)
        await rig.front(false)
        #expect(rig.clock.waits.isEmpty)
        await rig.clock.advance(300)
        #expect(rig.server.count("check") == 0 && rig.code == "ABCD-1234")
        await rig.front(true)
        #expect(rig.server.count("check") == 1)
        await rig.front(true)
        #expect(rig.server.count("check") == 1 && rig.clock.waits == [5])
    }

    @Test func comingAndGoingManyTimesKeepsTheInterval() async {
        let rig = Rig(ScriptedServer(check: [.json(#"{"status":"pending","retryAfter":30}"#)]))
        await rig.begin()
        for _ in 0..<4 {
            await rig.front(false)
            #expect(rig.clock.waits.isEmpty)
            await rig.front(true)
        }
        #expect(rig.server.count("check") == 0 && rig.clock.waits == [5])
        await rig.clock.advance(5)
        #expect(rig.server.count("check") == 1)
        await rig.clock.advance(10)
        for _ in 0..<4 {
            await rig.front(false)
            await rig.front(true)
        }
        #expect(rig.server.count("check") == 1 && rig.clock.waits == [20], "what is left of the server's own wait")
        await rig.clock.advance(20)
        #expect(rig.server.count("check") == 2)
    }

    @Test func theReturnAsksAtOnceWhenTheLastCheckWasLost() async {
        let rig = Rig(ScriptedServer(check: [.error(URLError(.notConnectedToInternet)), .json(#"{"status":"done","accountId":"a1"}"#)]))
        await rig.begin()
        await rig.clock.advance(5)
        #expect(rig.offline)
        await rig.front(false)
        await rig.front(true)
        #expect(rig.sign.step == .done(accountId: "a1"))
    }

    @Test func aCheckLostWithTheAppInTheBackgroundIsAskedAgainAtTheReturn() async {
        let rig = Rig(ScriptedServer(check: [.error(URLError(.networkConnectionLost)), .json(#"{"status":"done","accountId":"a1"}"#)]))
        rig.server.hold("check")
        await rig.begin()
        await rig.clock.advance(5)
        await rig.front(false)
        await rig.front(true)
        #expect(rig.server.count("check") == 1, "one at a time")
        rig.server.release("check")
        await rig.clock.settle()
        #expect(rig.sign.step == .done(accountId: "a1"))
    }

    @Test func leavingCancels() async {
        let rig = Rig()
        await rig.begin()
        rig.sign.leave()
        rig.sign.leave()
        await rig.clock.advance(60)
        #expect(rig.server.calls.dropFirst() == ["cancel DELETE /oauth/microsoft/device/flow-1"])
    }

    @Test func leavingBeforeTheCodeCancelsItWhenItComes() async {
        let rig = Rig()
        rig.server.hold("start")
        await rig.begin()
        rig.sign.leave()
        await rig.clock.settle()
        #expect(rig.server.count("cancel") == 0)
        rig.server.release("start")
        await rig.clock.settle()
        #expect(rig.server.count("cancel") == 1 && rig.code == nil)
    }

    @Test func grantedWhileLeavingStillRefreshesTheAccounts() async {
        let rig = Rig(ScriptedServer(check: [.json(#"{"status":"done","accountId":"a1"}"#)]))
        rig.server.hold("check")
        await rig.begin()
        await rig.clock.advance(5)
        rig.sign.leave()
        rig.server.release("check")
        await rig.clock.settle()
        #expect(rig.linked.value == 1 && rig.server.count("connect") == 0)
    }

    @Test func anAnswerLostWhileLeavingRefreshesTheAccountsToo() async {
        for (answer, linked) in [(ScriptedServer.Answer.error(URLError(.networkConnectionLost)), 1), (.refused(404, nil), 0)] {
            let rig = Rig(ScriptedServer(check: [answer]))
            rig.server.hold("check")
            await rig.begin()
            await rig.clock.advance(5)
            rig.sign.leave()
            rig.server.release("check")
            await rig.clock.settle()
            #expect(rig.linked.value == linked && rig.server.count("cancel") == 1)
        }
    }

    /// The app killed in the browser, then opened again: a new screen knows nothing of the old code and takes a new one.
    @Test func aKilledAppStartsAfresh() async {
        let server = ScriptedServer()
        do {
            let rig = Rig(server)
            await rig.begin()
            await rig.front(false)
        }
        let again = Rig(server)
        #expect(again.sign.step == .preparing)
        await again.begin()
        #expect(server.count("start") == 2 && server.count("check") == 0)
        // The server replaced the first sign-in: its id is refused, and that reads as an expired code.
        server.answer("check", .refused(404, nil))
        await again.clock.advance(5)
        #expect(again.failure?.reason == .expired)
    }

    @Test func aScreenThatComesBackStartsAgain() async {
        let rig = Rig()
        await rig.begin()
        rig.sign.leave()
        await rig.begin()
        #expect(rig.server.count("start") == 2 && rig.code != nil)
        rig.sign.begin()
        await rig.clock.settle()
        #expect(rig.server.count("start") == 2)
    }

    @Test func aLostNetworkKeepsTheCodeAndOffersToRetry() async {
        let rig = Rig(ScriptedServer(check: [.error(URLError(.notConnectedToInternet)), .refused(502, nil), .json("<html>"), .json(#"{"status":"pending","retryAfter":5}"#)]))
        await rig.begin()
        await rig.clock.advance(5)
        #expect(rig.offline && rig.code == "ABCD-1234")
        rig.sign.retry()
        await rig.clock.settle()
        #expect(rig.server.count("check") == 2 && rig.offline)
        await rig.clock.advance(5)
        #expect(rig.server.count("check") == 3 && rig.offline)
        await rig.clock.advance(5)
        #expect(rig.server.count("check") == 4 && !rig.offline && rig.code != nil)
    }

    @Test func aNetworkLostUntilTheEndIsAnExpiredCode() async {
        let rig = Rig(ScriptedServer(start: [.json(ScriptedServer.code.replacing("900", with: "5"))], check: [.error(URLError(.timedOut))]))
        await rig.begin()
        await rig.clock.advance(5)
        #expect(rig.failure?.reason == .expired)
    }

    @Test(arguments: [
        "locked", "expired", "denied", "provider", "exchange", "identity", "no_refresh_token", "scope", "account_not_found", "wrong_account",
        "exists", "limit", "failed",
    ])
    func everyOutcomeOfTheServerHasItsSentence(_ error: String) async {
        let rig = Rig(ScriptedServer(check: [.json(#"{"status":"failed","error":"\#(error)","signedInAs":"b@live.com","expected":"a@live.com"}"#)]))
        await rig.begin()
        await rig.clock.advance(5)
        #expect(rig.failure?.reason.rawValue == error)
        #expect(rig.failure?.text.isEmpty == false && rig.failure?.button.isEmpty == false && rig.linked.value == 0)
        rig.sign.retry()
        await rig.clock.settle()
        #expect(rig.code == "ABCD-1234" && rig.server.count("start") == 2)
    }

    @Test func aWrongAccountNamesBoth() {
        #expect(CodeSignInFailure(.wrongAccount, signedInAs: "b@live.com", expected: "a@live.com").text.contains("b@live.com, pas avec a@live.com"))
        #expect(Set(CodeSignInFailure.Reason.allCases.map { CodeSignInFailure($0).text }).count == CodeSignInFailure.Reason.allCases.count)
    }

    @Test func anUnknownOutcomeEndsToo() async {
        for answer in [#"{"status":"failed","error":"galaxy"}"#, #"{"status":"moved"}"#, #"{"status":"done"}"#] {
            let rig = Rig(ScriptedServer(check: [.json(answer)]))
            await rig.begin()
            await rig.clock.advance(5)
            #expect(rig.failure?.reason == .failed)
        }
    }

    @Test func aRefusedStartSaysWhy() async {
        let cases: [(ScriptedServer.Answer, CodeSignInFailure.Reason)] = [
            (.refused(409, "not_configured"), .notConfigured), (.refused(404, "account_not_found"), .accountNotFound),
            (.refused(404, nil), .notConfigured), (.refused(429, "limit"), .limit), (.refused(502, "provider"), .provider),
            (.refused(423, nil), .locked), (.refused(500, nil), .failed), (.error(URLError(.notConnectedToInternet)), .network),
            (.error(PlimailError.unauthorized(nil)), .signedOut), (.json("{}"), .failed),
        ]
        for (answer, reason) in cases {
            let rig = Rig(ScriptedServer(start: [answer, .json(ScriptedServer.code)]))
            await rig.begin()
            #expect(rig.failure?.reason == reason)
            rig.sign.retry()
            await rig.clock.settle()
            #expect(rig.code != nil)
        }
    }

    @Test func aSessionEndedOrLockedMeanwhileStops() async {
        for (answer, reason) in [(ScriptedServer.Answer.error(PlimailError.unauthorized(nil)), CodeSignInFailure.Reason.signedOut), (.refused(423, nil), .locked)] {
            let rig = Rig(ScriptedServer(check: [answer]))
            await rig.begin()
            await rig.clock.advance(5)
            #expect(rig.failure?.reason == reason)
            await rig.clock.advance(60)
            #expect(rig.server.count("check") == 1)
        }
    }

    @Test func aPageThatIsNotMicrosoftsIsNeverShown() async {
        let rig = Rig(ScriptedServer(start: [.json(ScriptedServer.code.replacing("www.microsoft.com", with: "microsoft.com.evil.example"))]))
        await rig.begin()
        #expect(rig.failure?.reason == .page && rig.server.count("cancel") == 1)
        let odd = Rig(ScriptedServer(start: [.json(ScriptedServer.code.replacing("ABCD-1234", with: "AB <b>"))]))
        await odd.begin()
        #expect(odd.failure?.reason == .provider && odd.server.count("cancel") == 1)
    }

    @Test func imapOffIsTriedAgainWithoutANewCode() async {
        let off = ScriptedServer.Answer.json(#"{"ok":true,"connection":"failed","code":"ms_imap_disabled_personal","error":"x"}"#)
        let rig = Rig(ScriptedServer(check: [.json(#"{"status":"done","accountId":"a1"}"#)], connect: [off, off, .json(#"{"ok":true,"connection":"connecting"}"#)]))
        await rig.begin()
        await rig.clock.advance(5)
        #expect(rig.sign.step == .imapOff(accountId: "a1") && rig.linked.value == 1)
        rig.sign.retry()
        await rig.clock.settle()
        #expect(rig.sign.step == .imapOff(accountId: "a1"))
        rig.sign.retry()
        await rig.clock.settle()
        #expect(rig.sign.step == .done(accountId: "a1") && rig.server.count("start") == 1)
    }

    @Test func aMailboxThatDoesNotAnswerIsNotARefusal() async {
        for answer in [ScriptedServer.Answer.error(URLError(.timedOut)), .refused(429, nil), .json(#"{"ok":true,"connection":"failed","code":"connection"}"#)] {
            let rig = Rig(ScriptedServer(check: [.json(#"{"status":"done","accountId":"a1"}"#)], connect: [answer]))
            await rig.begin()
            await rig.clock.advance(5)
            #expect(rig.sign.step == .done(accountId: "a1"))
        }
    }

    /// « Réessayer » after IMAP was off: an answer that does not come is said, never shown as a connected account.
    @Test func aRetryOfTheMailboxThatIsNotAnsweredIsSaid() async {
        let off = ScriptedServer.Answer.json(#"{"ok":true,"connection":"failed","code":"ms_imap_disabled_personal"}"#)
        let cases: [(ScriptedServer.Answer, CodeSignInFailure.Reason)] = [
            (.error(URLError(.timedOut)), .network), (.refused(429, nil), .limit), (.refused(423, nil), .locked), (.refused(404, nil), .accountNotFound),
        ]
        for (answer, reason) in cases {
            let rig = Rig(ScriptedServer(check: [.json(#"{"status":"done","accountId":"a1"}"#)], connect: [off, answer, .json(#"{"ok":true,"connection":"connected"}"#)]))
            await rig.begin()
            await rig.clock.advance(5)
            rig.sign.retry()
            await rig.clock.settle()
            #expect(rig.failure?.reason == reason)
            rig.sign.retry()
            await rig.clock.settle()
            #expect(rig.sign.step == .done(accountId: "a1") && rig.server.count("start") == 1 && rig.server.count("connect") == 3)
        }
    }

    @Test func aMailboxAloneIsAskedAgainWithoutACode() async {
        let rig = Rig(ScriptedServer(connect: [.error(URLError(.timedOut)), .error(PlimailError.unauthorized(nil)), .json(#"{"ok":true,"connection":"failed","code":"oauth_reauth"}"#)]), accountId: "a1", reconnect: true)
        await rig.begin()
        #expect(rig.failure?.reason == .network)
        rig.sign.retry()
        await rig.clock.settle()
        #expect(rig.failure?.reason == .signedOut, "an ended session is not a lost network")
        rig.sign.retry()
        await rig.clock.settle()
        #expect(rig.code != nil && rig.server.count("start") == 1 && rig.server.count("connect") == 3)
    }

    /// An account whose mailbox alone was refused: opened without a code, or a code when its sign-in is not good any more.
    @Test func aMailboxAloneIsTriedAgain() async {
        let cases: [(ScriptedServer.Answer, Int, CodeSignIn.Step?)] = [
            (.json(#"{"ok":true,"connection":"connected"}"#), 0, .done(accountId: "a1")),
            (.json(#"{"ok":true,"connection":"failed","code":"ms_imap_disabled_personal"}"#), 0, .imapOff(accountId: "a1")),
            (.json(#"{"ok":true,"connection":"failed","code":"oauth_reauth"}"#), 1, nil),
            (.error(URLError(.timedOut)), 0, .failed(CodeSignInFailure(.network))),
        ]
        for (answer, starts, step) in cases {
            let rig = Rig(ScriptedServer(connect: [answer]), accountId: "a1", reconnect: true)
            await rig.begin()
            #expect(rig.server.count("start") == starts && rig.server.count("connect") == 1)
            if let step { #expect(rig.sign.step == step) } else { #expect(rig.code != nil) }
        }
    }

    @Test func theCodeIsReadOneCharacterAtATimeAndNeverPrinted() throws {
        let code = DeviceSignInCode(id: "secret-id", userCode: "AB-12", verificationUri: "https://microsoft.com/link", expiresIn: 900, interval: 5)
        #expect(code.spoken == "A, B, tiret, 1, 2")
        var dumped = ""
        dump(CodeSignIn.Step.code(code, offline: false), to: &dumped)
        for text in ["\(code)", String(reflecting: code), "\(CodeSignIn.Step.code(code, offline: true))", dumped] {
            #expect(!text.contains("AB-12") && !text.contains("secret-id"))
        }
    }

    @Test func aCodeWithoutALifeLivesFifteenMinutesAtMost() async {
        for life in ["0", "-3", "99999"] {
            let rig = Rig(ScriptedServer(start: [.json(ScriptedServer.code.replacing("900", with: life))]))
            await rig.begin()
            #expect(rig.sign.secondsLeft == 900)
        }
    }
}
