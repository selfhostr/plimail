import Foundation
import Testing

@testable import PlimailKit

/// What the phone was asked, in its order; the relay answers when the test says so.
@MainActor private final class Phone {
    let signOut = PushSignOut()
    var said: [String] = []
    private var relayAnswer: CheckedContinuation<Void, Never>?
    private var iosAnswer: CheckedContinuation<Void, Never>?
    var iosIsSlow = false

    static let install = PushMemory.Install(
        id: "i1", relay: URL(string: "https://push.example.org")!, registration: RelayRegistration(endpoint: "https://push.example.org/p/1", token: "OLD"),
        apnsToken: "aa", registeredAt: .now)

    @discardableResult
    func leave(_ install: PushMemory.Install? = Phone.install) -> Task<Void, Never> {
        signOut.leave(
            install, forget: { said.append("phone") },
            clear: { isStillOut in
                if self.iosIsSlow { await withCheckedContinuation { self.iosAnswer = $0 } }
                self.said.append(isStillOut() ? "reminders" : "kept")
            },
            instance: { self.said.append("instance \($0)") },
            relay: { install in
                self.said.append("relay \(install.registration.token)")
                await withCheckedContinuation { self.relayAnswer = $0 }
                self.said.append("relay done")
            })
    }

    func until(_ word: String) async {
        for _ in 0..<400 where said.last != word { try? await Task.sleep(for: .milliseconds(5)) }
    }

    func relayAnswers() {
        relayAnswer?.resume()
        relayAnswer = nil
    }

    func iosAnswers() async {
        while iosAnswer == nil { try? await Task.sleep(for: .milliseconds(5)) }
        iosAnswer?.resume()
        iosAnswer = nil
    }
}

@MainActor @Suite struct PushSignOuts {
    @Test func thePhoneFirstTheRelayLast() async {
        let phone = Phone()
        let told = phone.leave()
        #expect(phone.said == ["phone"], "at once")
        // The relay does not answer: the sign-out goes on.
        await told.value
        await phone.until("relay OLD")
        #expect(phone.said == ["phone", "reminders", "instance i1", "relay OLD"])
        phone.relayAnswers()
    }

    @Test func nothingIsErasedOnceSomebodySignedIn() async {
        let phone = Phone()
        phone.iosIsSlow = true
        let told = phone.leave()
        phone.signOut.signedIn()
        await phone.iosAnswers()
        await told.value
        await phone.until("relay OLD")
        #expect(phone.said == ["phone", "kept", "instance i1", "relay OLD"], "the relay is told of the old registration all the same")
        phone.relayAnswers()
    }

    @Test func theNextRegistrationComesAfterTheOldOneIsGone() async {
        let phone = Phone()
        phone.leave()
        phone.signOut.signedIn()
        let next = Task { @MainActor in
            #expect(await phone.signOut.settled())
            phone.said.append("registers")
        }
        await phone.until("relay OLD")
        phone.relayAnswers()
        await next.value
        #expect(phone.said.suffix(2) == ["relay done", "registers"])
    }

    @Test func aSessionThatEndedWhileItWaitedRegistersNothing() async {
        let phone = Phone()
        phone.leave()
        phone.signOut.signedIn()
        let next = Task { @MainActor in await phone.signOut.settled() }
        await phone.until("relay OLD")
        phone.leave(nil)
        phone.relayAnswers()
        #expect(await next.value == false)
    }

    @Test func whatTheLastScreenStartedMeanwhileKeepsNothing() async {
        let phone = Phone()
        await phone.leave().value
        // A badge being counted while the server was told of the sign-out.
        let started = phone.signOut.session
        phone.signOut.screensGone()
        #expect(phone.signOut.session != started)
        await phone.until("relay OLD")
        phone.relayAnswers()
    }

    @Test func withoutARegistrationThePhoneIsCleanedAllTheSame() async {
        let phone = Phone()
        await phone.leave(nil).value
        #expect(await phone.signOut.settled())
        #expect(phone.said == ["phone", "reminders"])
    }
}

@Suite struct AccountTracesTests {
    private let defaults = UserDefaults(suiteName: "traces-\(UUID().uuidString)")!
    private let server = URL(string: "https://mail.example.org")!
    private let robin = User(id: "u1", username: "robin", displayName: nil)

    private func fill() {
        defaults.set(["devis"], forKey: AccountTraces.recentSearches)
        defaults.set(["u2": 0.4], forKey: AccountTraces.callVolumes)
        SavedMailView.account("a1").save(to: defaults)
        defaults.set("dark", forKey: "appearance")
    }

    private var isEmpty: Bool {
        defaults.object(forKey: "recentSearches") == nil && defaults.object(forKey: "callVolumes") == nil
            && SavedMailView.load(from: defaults) == nil
    }

    @Test func theyGoAndThePhonesOwnChoicesStay() {
        fill()
        AccountTraces.forget(in: defaults)
        #expect(isEmpty && defaults.string(forKey: "appearance") == "dark")
    }

    @Test func aSignInKeepsOnlyThePersonsOwn() {
        let kept = MailCache.Session(serverURL: server, user: robin, lock: LockSettings(hasPin: false, minutes: 20))
        fill()
        AccountTraces.signedIn(robin, server: server, after: kept, in: defaults)
        #expect(!isEmpty)
        AccountTraces.signedIn(User(id: "u2", username: "sacha", displayName: nil), server: server, after: kept, in: defaults)
        #expect(isEmpty)
        fill()
        AccountTraces.signedIn(robin, server: URL(string: "https://other.example.org")!, after: kept, in: defaults)
        #expect(isEmpty)
        fill()
        AccountTraces.signedIn(robin, server: server, after: nil, in: defaults)
        #expect(isEmpty, "of nobody knows whom")
    }
}

@MainActor @Suite struct WorkBeforeASignOut {
    @Test func itIsFinishedOrLeftAtTheLimit() async {
        var done = false
        await Bounded.finish(within: .seconds(5)) {
            try? await Task.sleep(for: .milliseconds(20))
            done = true
        }
        #expect(done)
        let start = ContinuousClock.now
        await Bounded.finish(within: .milliseconds(50)) { try? await Task.sleep(for: .seconds(4)) }
        #expect(start.duration(to: .now) < .seconds(3))
    }
}

/// The app itself is only built by Xcode: that every end of a session goes through the same steps is read in its text.
@Suite struct TheAppsSignOut {
    private func body(_ file: String, _ start: String) throws -> String {
        let source = try String(
            contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
                .deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Plimail/" + file),
            encoding: .utf8)
        let at = try #require(source.range(of: start), Comment(rawValue: start))
        return source[at.upperBound...].components(separatedBy: "\n    }\n")[0]
    }

    @Test func everyEndCleansTheSame() throws {
        for end in ["func signOut() async {", "func sessionEnded() {"] {
            let text = try body("AppModel.swift", end)
            #expect(text.contains("PushCenter.shared.disable(") && text.contains("leave(forgetShares:"), Comment(rawValue: end))
        }
        let leave = try body("AppModel.swift", "private func leave(forgetShares: Bool) {")
        for step in [
            "forgetLocalMail()", "AccountTraces.forget(", "VoicePlayback.shared.forgetAll()", "MailtoRoute.forgetWaiting()",
            "MenuPresenter.shared.dismiss()", "WidgetFeed.shared.clear()", "ShareInbox.shared.signedOut(", "PushCenter.shared.forgetMeanwhile()",
        ] {
            #expect(leave.contains(step), Comment(rawValue: step))
        }
    }

    @Test func aRefusalAtTheLaunchIsAnEndLikeAnother() throws {
        for asked in ["private func resume(_ client: PlimailClient) async {", "private func confirm(_ client: PlimailClient) async {"] {
            let text = try body("AppModel.swift", asked)
            let refused = try #require(text.range(of: "catch PlimailError.unauthorized {"), Comment(rawValue: asked))
            #expect(text[refused.upperBound...].prefix(120).contains("sessionEnded()"), Comment(rawValue: asked))
        }
    }

    @Test func noLinkOutlivesTheSession() throws {
        let links = try body("MailtoRoute.swift", "static func forgetWaiting() {")
        for link in ["shared.pending", "ChatLinkCenter.shared.opening", "ChatLinkCenter.shared.message", "PushCenter.shared.opening", "ReminderCenter.shared.opening"] {
            #expect(links.contains("\(link) = nil"), Comment(rawValue: link))
        }
        // One that waits for a first sign-in stays: a launch without a session forgets none.
        #expect(!(try body("AppModel.swift", "private func start() {")).contains("forgetWaiting"))
        #expect(!(try body("AppModel.swift", "private func signedIn(_ user: User) async {")).contains("forgetWaiting"))
    }

    @Test func aMoveOutlivesARefusedSessionOnly() throws {
        for kept in ["func sessionEnded() {", "private func leave(forgetShares: Bool) {", "nonisolated static func forgetLocalMail() {", "private func start() {"] {
            #expect(!(try body("AppModel.swift", kept)).contains("KeptMoves."), Comment(rawValue: kept))
        }
        let out = try body("AppModel.swift", "func signOut() async {")
        let asked = try #require(out.range(of: "guard await movesLetGo() else { return }"))
        let erased = try #require(out.range(of: "KeptMoves.purge("))
        let told = try #require(out.range(of: "logout()"))
        #expect(asked.lowerBound < erased.lowerBound && erased.lowerBound < told.lowerBound)
        // Somebody else's go before anything of theirs is shown.
        let signedIn = try body("AppModel.swift", "private func signedIn(_ user: User) async {")
        let others = try #require(signedIn.range(of: "KeptMoves.keepOnly("))
        let shown = try #require(signedIn.range(of: "screen = .mail(user)"))
        #expect(others.lowerBound < shown.lowerBound)
    }

    @Test func whatWaitsForItsToastIsSentBeforeTheSessionEnds() throws {
        let text = try body("AppModel.swift", "func signOut() async {")
        let sent = try #require(text.range(of: "finishPending?()"))
        let out = try #require(text.range(of: "logout()"))
        #expect(sent.lowerBound < out.lowerBound)
    }
}
