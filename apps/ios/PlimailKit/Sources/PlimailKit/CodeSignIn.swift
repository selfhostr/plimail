public import Foundation
public import Observation

// Signing a personal Microsoft account in with a code (specs/api/oauth.md, "Sign-in with a code"): the code to show,
// the wait, then the first connection of the mailbox. `CodeSignIn` decides (a value, no clock and no network of its own),
// `CodeSignInController` carries out. The code lives in memory only: an app that is killed forgets it, nothing asks for it
// any more, so nothing is linked, and the next sign-in takes a new one.

// MARK: What the server says

/// The code to type and the page of Microsoft where to type it (`oauth.deviceStart`). It never prints itself.
public struct DeviceSignInCode: Sendable, Hashable, CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
    public var id: String
    public var userCode: String
    public var verificationUri: String
    /// Seconds.
    public var expiresIn: Double
    public var interval: Double

    public init(id: String, userCode: String, verificationUri: String, expiresIn: Double, interval: Double) {
        self.id = id
        self.userCode = userCode
        self.verificationUri = verificationUri
        self.expiresIn = expiresIn
        self.interval = interval
    }

    /// The page to open, nil unless it is Microsoft's.
    public var page: URL? { MicrosoftPage.url(verificationUri) }

    /// The code as VoiceOver reads it, one character at a time.
    public var spoken: String {
        userCode.map { $0 == "-" ? "tiret" : String($0) }.joined(separator: ", ")
    }

    /// Letters, digits and dashes: what Microsoft gives, and what the screen can show whole.
    var isReadable: Bool {
        (4...32).contains(userCode.utf8.count)
            && userCode.utf8.allSatisfy { byte in
                (0x30...0x39).contains(byte) || (0x41...0x5A).contains(byte) || (0x61...0x7A).contains(byte) || byte == 0x2D
            }
    }

    public var description: String { "DeviceSignInCode" }
    public var debugDescription: String { description }
    public var customMirror: Mirror { Mirror(self, children: []) }
}

/// Why no account was linked, with the app's words. The server's codes keep their name; the last four are the app's own.
public struct CodeSignInFailure: Sendable, Hashable {
    public enum Reason: String, Sendable, Hashable, CaseIterable {
        case locked, expired, denied, provider, exchange, identity, scope, exists, limit, failed
        case noRefreshToken = "no_refresh_token"
        case accountNotFound = "account_not_found"
        case wrongAccount = "wrong_account"
        case notConfigured = "not_configured"
        /// The server cannot be reached.
        case network
        /// The page the server gave is not Microsoft's.
        case page
        /// This phone is no longer signed in to Plimail.
        case signedOut
    }

    public var reason: Reason
    /// `wrongAccount`: the address signed in at Microsoft, and the one of the account.
    public var signedInAs: String?
    public var expected: String?

    public init(_ reason: Reason, signedInAs: String? = nil, expected: String? = nil) {
        self.reason = reason
        self.signedInAs = signedInAs
        self.expected = expected
    }

    /// One sentence for the person.
    public var text: String {
        switch reason {
        case .locked: String(localized: "L'écran est verrouillé. Déverrouillez-le, puis réessayez.", bundle: .module)
        case .expired: String(localized: "Ce code n'est plus valable. Demandez-en un nouveau.", bundle: .module)
        case .denied: String(localized: "L'accès a été refusé chez Microsoft.", bundle: .module)
        case .provider: String(localized: "Microsoft ne répond pas. Réessayez dans un instant.", bundle: .module)
        case .exchange: String(localized: "Microsoft a refusé de finaliser la connexion. Recommencez.", bundle: .module)
        case .identity: String(localized: "L'identité renvoyée par Microsoft n'a pas pu être vérifiée.", bundle: .module)
        case .noRefreshToken:
            String(localized: "Microsoft n'a pas donné d'accès durable. Retirez Plimail des applications autorisées de votre compte, puis recommencez.", bundle: .module)
        case .scope: String(localized: "L'accès au courrier n'a pas été accordé chez Microsoft. Recommencez et acceptez-le.", bundle: .module)
        case .accountNotFound: String(localized: "Ce compte n'existe plus ou n'est pas connecté par Microsoft.", bundle: .module)
        case .wrongAccount:
            if let signedInAs, let expected {
                String(localized: "Vous vous êtes connecté avec \(signedInAs), pas avec \(expected). Recommencez avec le bon compte.", bundle: .module)
            } else {
                String(localized: "Vous vous êtes connecté avec un autre compte. Recommencez avec le bon.", bundle: .module)
            }
        case .exists: String(localized: "Ce compte est déjà dans Plimail avec un mot de passe. Supprimez-le d'abord, puis ajoutez-le à nouveau.", bundle: .module)
        case .limit: String(localized: "Trop de comptes ou trop de tentatives. Réessayez plus tard.", bundle: .module)
        case .failed: String(localized: "La connexion n'a pas abouti. Réessayez dans un instant.", bundle: .module)
        case .notConfigured: String(localized: "Ce serveur n'offre pas cette connexion. Demandez à son administrateur.", bundle: .module)
        case .network: String(localized: "Le serveur ne répond pas. Vérifiez la connexion, puis réessayez.", bundle: .module)
        case .page: String(localized: "Le serveur a donné une page qui n'est pas celle de Microsoft : rien n'a été ouvert. Prévenez son administrateur.", bundle: .module)
        case .signedOut: String(localized: "Votre session a expiré. Reconnectez-vous à Plimail, puis réessayez.", bundle: .module)
        }
    }

    /// The one button under it: every one of them starts again.
    public var button: String {
        switch reason {
        case .expired: String(localized: "Nouveau code", bundle: .module)
        case .network: String(localized: "Réessayer", bundle: .module)
        default: String(localized: "Recommencer", bundle: .module)
        }
    }
}

/// Where the sign-in is (`oauth.deviceCheck`).
public enum DeviceSignInStatus: Sendable, Hashable {
    /// Seconds to leave before the next check: the server makes them longer when Microsoft says `slow_down`.
    case pending(retryAfter: Double)
    case done(accountId: String)
    case failed(CodeSignInFailure)

    static func decode(_ data: Data) throws -> DeviceSignInStatus {
        struct Reply: Decodable {
            var status: String
            var retryAfter: Double?
            var accountId: String?
            var error: String?
            var signedInAs: String?
            var expected: String?
        }
        let r = try JSONDecoder().decode(Reply.self, from: data)
        switch (r.status, r.accountId) {
        case ("pending", _): return .pending(retryAfter: r.retryAfter ?? CodeSignIn.defaultInterval)
        case ("done", let accountId?): return .done(accountId: accountId)
        default:
            return .failed(
                CodeSignInFailure(
                    r.error.flatMap(CodeSignInFailure.Reason.init) ?? .failed, signedInAs: r.signedInAs, expected: r.expected))
        }
    }
}

/// How the mailbox of a signed-in account opened (`accounts.reconnect`).
public enum MailboxOpening: Sendable, Hashable {
    case open
    /// Outlook.com refuses IMAP until its owner allows it.
    case imapOff
    /// Refused for another reason.
    case refused
}

// MARK: The rules

/// The sign-in as a value: events in, what to do out. Times are seconds on a clock that never goes back.
public struct CodeSignIn: Sendable, Equatable {
    public enum Step: Sendable, Equatable {
        case preparing
        /// The code is shown and Microsoft is waited for. `offline`: the last check did not reach the server.
        case code(DeviceSignInCode, offline: Bool)
        /// Microsoft said yes: the mailbox is being opened.
        case connecting(accountId: String)
        /// The account is there, but Outlook.com does not let other apps in yet.
        case imapOff(accountId: String)
        case failed(CodeSignInFailure)
        case done(accountId: String)
    }

    enum Trouble: Sendable, Equatable {
        /// No usable answer: asked again.
        case unreachable
        /// The server does not know this sign-in any more: it restarted, or another device took a new code.
        case gone
        case ended(CodeSignInFailure.Reason)
    }

    enum Event: Sendable, Equatable {
        /// `reconnect`: an account already signed in, whose mailbox alone is tried again.
        case begin(reconnect: String?)
        case started(DeviceSignInCode, attempt: Int)
        case startFailed(CodeSignInFailure.Reason, attempt: Int)
        case timer
        /// The screen is in front of the person, or not (the browser, another app, the lock).
        case front(Bool)
        case checked(DeviceSignInStatus, attempt: Int)
        case checkFailed(Trouble, attempt: Int)
        case connected(MailboxOpening, attempt: Int)
        /// The server did not say how the mailbox opened.
        case connectFailed(CodeSignInFailure.Reason, attempt: Int)
        case retry
        case left
    }

    enum Effect: Sendable, Equatable {
        case start(attempt: Int)
        case check(id: String, attempt: Int)
        case cancel(id: String)
        /// Sends `.timer` in so many seconds, instead of the one asked before.
        case wake(after: Double)
        case sleep
        case connect(accountId: String, attempt: Int)
        /// The account is in Plimail: the lists are read again, whatever happens to the screen.
        case linked
    }

    static let defaultInterval = 5.0
    static let longestInterval = 60.0
    static let longestLife = 15 * 60.0

    public private(set) var step = Step.preparing
    /// When the code stops being valid, by this phone's clock.
    private(set) var deadline = 0.0
    private var attempt = 0
    private var open = false
    private var front = true
    private var checking = false
    /// Microsoft said yes on this screen: the account is linked, whatever its mailbox answers.
    private var signedIn = false
    /// The account whose mailbox alone is tried: `retry` tries it again, without a new code.
    private var mailbox: String?
    /// Back in front while a check was still out: if that one is lost, the next goes at once.
    private var checkAgain = false
    private var interval = Self.defaultInterval
    private var nextAt = 0.0

    init() {}

    mutating func handle(_ event: Event, at now: Double) -> [Effect] {
        switch event {
        case .begin(let reconnect):
            guard !open else { return [] }
            open = true
            attempt += 1
            checking = false
            signedIn = false
            mailbox = reconnect
            if let reconnect {
                step = .connecting(accountId: reconnect)
                return [.connect(accountId: reconnect, attempt: attempt)]
            }
            step = .preparing
            return [.start(attempt: attempt)]

        case .started(let code, let from):
            // Left, or started again, before the server answered: nothing must be linked with that code.
            guard isCurrent(from), step == .preparing else { return [.cancel(id: code.id)] }
            guard code.page != nil else { return fail(.init(.page)) + [.cancel(id: code.id)] }
            guard code.isReadable else { return fail(.init(.provider)) + [.cancel(id: code.id)] }
            interval = Self.wait(code.interval)
            let life = code.expiresIn
            deadline = now + (life.isFinite && life > 0 ? min(life, Self.longestLife) : Self.longestLife)
            checking = false
            checkAgain = false
            step = .code(code, offline: false)
            return schedule(interval, now)

        case .startFailed(let reason, let from):
            guard isCurrent(from), step == .preparing else { return [] }
            return fail(.init(reason))

        case .timer:
            // A timer that comes early (the clock of the wait is not the one of the rules) waits for the rest.
            guard now + 0.05 >= nextAt else { return front ? [.wake(after: nextAt - now)] : [] }
            return check()

        case .front(let isFront):
            guard isFront != front else { return [] }
            front = isFront
            guard isFront else { return [.sleep] }
            if checking { checkAgain = true }
            // Back at the end of the interval or later: at once. Sooner, the server would only say to wait for the rest of it
            // (it does not ask Microsoft before), so coming and going many times asks nothing more.
            guard case .code(_, offline: false) = step, now + 0.05 < nextAt else { return check() }
            return checking ? [] : [.wake(after: nextAt - now)]

        case .checked(let status, let from):
            guard isCurrent(from), case .code(let code, _) = step else {
                // Granted just as the person left: the account is there all the same.
                if case .done = status { return [.linked] }
                return []
            }
            checking = false
            checkAgain = false
            switch status {
            case .pending(let retryAfter):
                guard now < deadline else { return fail(.init(.expired)) }
                step = .code(code, offline: false)
                return schedule(Self.wait(retryAfter), now)
            case .done(let accountId):
                signedIn = true
                step = .connecting(accountId: accountId)
                return [.sleep, .linked, .connect(accountId: accountId, attempt: attempt)]
            case .failed(let failure):
                return fail(failure)
            }

        case .checkFailed(let trouble, let from):
            guard isCurrent(from), case .code(let code, _) = step else {
                // Left with a check out, and its answer lost: it may have linked the account.
                return trouble == .unreachable ? [.linked] : []
            }
            checking = false
            switch trouble {
            case .gone: return fail(.init(.expired))
            case .ended(let reason): return fail(.init(reason))
            case .unreachable:
                guard now < deadline else { return fail(.init(.expired)) }
                if checkAgain {
                    checkAgain = false
                    return check()
                }
                step = .code(code, offline: true)
                return schedule(interval, now)
            }

        case .connected(let opening, let from):
            guard isCurrent(from), case .connecting(let accountId) = step else { return [] }
            switch opening {
            case .imapOff: step = .imapOff(accountId: accountId)
            case .open: step = .done(accountId: accountId)
            // Just signed in, the account is there and its state shows in the list. Otherwise the old sign-in is not good any
            // more: a code.
            case .refused:
                guard signedIn else { return restart() }
                step = .done(accountId: accountId)
            }
            return []

        case .connectFailed(let reason, let from):
            guard isCurrent(from), case .connecting(let accountId) = step else { return [] }
            // Just signed in: no answer is not a refusal. After « Réessayer » the mailbox is what was asked for: it is said.
            if signedIn, mailbox == nil, reason != .signedOut {
                step = .done(accountId: accountId)
                return []
            }
            return fail(.init(reason))

        case .retry:
            guard open else { return [] }
            switch step {
            case .code(_, offline: true): return check()
            case .imapOff(let accountId): return connect(accountId)
            case .failed:
                if let mailbox { return connect(mailbox) }
                return restart()
            case .code, .preparing, .connecting, .done: return []
            }

        case .left:
            guard open else { return [] }
            open = false
            guard case .code(let code, _) = step else { return [.sleep] }
            return [.sleep, .cancel(id: code.id)]
        }
    }

    private func isCurrent(_ from: Int) -> Bool { open && from == attempt }

    private mutating func connect(_ accountId: String) -> [Effect] {
        mailbox = accountId
        step = .connecting(accountId: accountId)
        return [.connect(accountId: accountId, attempt: attempt)]
    }

    private mutating func restart() -> [Effect] {
        attempt += 1
        signedIn = false
        mailbox = nil
        step = .preparing
        return [.start(attempt: attempt)]
    }

    private mutating func fail(_ failure: CodeSignInFailure) -> [Effect] {
        step = .failed(failure)
        checking = false
        return [.sleep]
    }

    /// One check at a time, and none while nobody looks.
    private mutating func check() -> [Effect] {
        guard open, front, !checking, case .code(let code, _) = step else { return [] }
        checking = true
        return [.sleep, .check(id: code.id, attempt: attempt)]
    }

    /// The next check, at the code's end at the latest: the server has the last word on it.
    private mutating func schedule(_ wait: Double, _ now: Double) -> [Effect] {
        nextAt = min(now + wait, max(deadline, now))
        return front ? [.wake(after: nextAt - now)] : []
    }

    private static func wait(_ seconds: Double) -> Double {
        guard seconds.isFinite, seconds > 0 else { return defaultInterval }
        return min(max(seconds, 1), longestInterval)
    }
}

// MARK: The server

/// The four calls of a sign-in with a code.
public protocol CodeSignInService: Sendable {
    /// `accountId`: that account is signed in again; nil, a new one.
    func start(accountId: String?) async throws -> DeviceSignInCode
    func check(id: String) async throws -> DeviceSignInStatus
    func cancel(id: String) async throws
    /// Opens the mailbox of an account signed in.
    func connect(accountId: String) async throws -> MailboxOpening
}

/// The calls over one JSON request each, so that a test can answer in the server's place.
struct ServerCodeSignIn: CodeSignInService {
    typealias Call = @Sendable (
        _ method: String, _ path: [String], _ query: [URLQueryItem], _ body: [String: String]?
    ) async throws -> Data

    private static let path = ["oauth", "microsoft", "device"]
    let call: Call

    func start(accountId: String?) async throws -> DeviceSignInCode {
        struct Reply: Decodable {
            var id: String
            var userCode: String
            var verificationUri: String
            var expiresIn: Double
            var interval: Double
        }
        let data = try await call("POST", Self.path, [], accountId.map { ["accountId": $0] } ?? [:])
        let r = try JSONDecoder().decode(Reply.self, from: data)
        return DeviceSignInCode(
            id: r.id, userCode: r.userCode, verificationUri: r.verificationUri, expiresIn: r.expiresIn, interval: r.interval)
    }

    func check(id: String) async throws -> DeviceSignInStatus {
        try DeviceSignInStatus.decode(try await call("POST", Self.path + [id, "check"], [], nil))
    }

    func cancel(id: String) async throws {
        _ = try await call("DELETE", Self.path + [id], [], nil)
    }

    func connect(accountId: String) async throws -> MailboxOpening {
        struct Reply: Decodable {
            var connection: String?
            var code: String?
        }
        let wait = [URLQueryItem(name: "wait", value: "1")]
        let data = try await call("POST", ["accounts", accountId, "reconnect"], wait, nil)
        let r = try JSONDecoder().decode(Reply.self, from: data)
        guard r.connection == "failed" else { return .open }
        return r.code == "ms_imap_disabled_personal" ? .imapOff : .refused
    }
}

extension PlimailClient {
    /// The sign-in with a code, with this phone's session.
    public var codeSignIn: any CodeSignInService {
        ServerCodeSignIn { [self] method, path, query, body in
            try await manageCall(method, path, query: query, body: body, coded: true)
        }
    }
}

extension CodeSignInFailure.Reason {
    /// Why no code was given.
    init(startError error: any Error) {
        switch error {
        case PlimailError.unauthorized: self = .signedOut
        case let refusal as ChatAPIError:
            switch (refusal.status, refusal.code) {
            case (423, _): self = .locked
            case (_, "account_not_found"): self = .accountNotFound
            // 404 without a code: a server that has no such route.
            case (_, "not_configured"), (404, _): self = .notConfigured
            case (429, _): self = .limit
            case (_, "provider"): self = .provider
            default: self = .failed
            }
        case is PlimailError, is DecodingError: self = .failed
        default: self = .network
        }
    }
}

extension CodeSignInFailure.Reason {
    /// Why the mailbox was not opened: here 404 is the account, not the route.
    init(connectError error: any Error) {
        if let refusal = error as? ChatAPIError, refusal.status == 404 {
            self = .accountNotFound
        } else {
            self.init(startError: error)
        }
    }
}

extension CodeSignIn.Trouble {
    init(checkError error: any Error) {
        switch error {
        case PlimailError.unauthorized: self = .ended(.signedOut)
        case let refusal as ChatAPIError where refusal.status == 404: self = .gone
        case let refusal as ChatAPIError where refusal.status == 423: self = .ended(.locked)
        default: self = .unreachable
        }
    }
}

// MARK: Carrying it out

/// Runs a sign-in with a code for a screen: `begin` when it appears, `setFront` as it comes and goes, `leave` when it is
/// closed. The clock is given, for the tests.
@MainActor @Observable public final class CodeSignInController {
    public private(set) var step = CodeSignIn.Step.preparing
    /// The account is in Plimail: also said when the person has just left the screen.
    @ObservationIgnored public var onLinked: @MainActor () -> Void = {}

    @ObservationIgnored private var rules = CodeSignIn()
    @ObservationIgnored private var timer: Task<Void, Never>?
    @ObservationIgnored private let service: any CodeSignInService
    @ObservationIgnored private let accountId: String?
    @ObservationIgnored private let reconnect: String?
    @ObservationIgnored private let now: @MainActor () -> Double
    @ObservationIgnored private let sleep: @Sendable (Double) async throws -> Void

    /// `accountId`: that account is signed in again. `reconnect`: its sign-in is good, only its mailbox is tried again.
    public convenience init(service: any CodeSignInService, accountId: String? = nil, reconnect: Bool = false) {
        let start = ContinuousClock.now
        self.init(
            service: service, accountId: accountId, reconnect: reconnect,
            now: { (ContinuousClock.now - start) / .seconds(1) },
            sleep: { try await Task.sleep(for: .seconds($0), clock: .continuous) })
    }

    init(
        service: any CodeSignInService, accountId: String?, reconnect: Bool, now: @escaping @MainActor () -> Double,
        sleep: @escaping @Sendable (Double) async throws -> Void
    ) {
        self.service = service
        self.accountId = accountId
        self.reconnect = reconnect ? accountId : nil
        self.now = now
        self.sleep = sleep
    }

    public func begin() { send(.begin(reconnect: reconnect)) }
    public func setFront(_ front: Bool) { send(.front(front)) }
    /// The button of the step shown.
    public func retry() { send(.retry) }
    public func leave() { send(.left) }

    /// How long the code shown is still good, in seconds.
    public var secondsLeft: Double { max(rules.deadline - now(), 1) }

    private func send(_ event: CodeSignIn.Event) {
        let effects = rules.handle(event, at: now())
        if step != rules.step { step = rules.step }
        for effect in effects { run(effect) }
    }

    // The requests hold the controller until they are answered: a code that comes after the screen is closed is cancelled.
    private func run(_ effect: CodeSignIn.Effect) {
        let service = self.service
        switch effect {
        case .start(let attempt):
            let accountId = self.accountId
            Task {
                do {
                    send(.started(try await service.start(accountId: accountId), attempt: attempt))
                } catch {
                    send(.startFailed(.init(startError: error), attempt: attempt))
                }
            }
        case .check(let id, let attempt):
            Task {
                do {
                    send(.checked(try await service.check(id: id), attempt: attempt))
                } catch {
                    send(.checkFailed(.init(checkError: error), attempt: attempt))
                }
            }
        case .cancel(let id):
            Task { try? await service.cancel(id: id) }
        case .connect(let accountId, let attempt):
            Task {
                do {
                    send(.connected(try await service.connect(accountId: accountId), attempt: attempt))
                } catch {
                    send(.connectFailed(.init(connectError: error), attempt: attempt))
                }
            }
        case .wake(let seconds):
            timer?.cancel()
            let sleep = self.sleep
            timer = Task { [weak self] in
                do { try await sleep(seconds) } catch { return }
                guard !Task.isCancelled else { return }
                self?.send(.timer)
            }
        case .sleep:
            timer?.cancel()
            timer = nil
        case .linked: onLinked()
        }
    }
}
