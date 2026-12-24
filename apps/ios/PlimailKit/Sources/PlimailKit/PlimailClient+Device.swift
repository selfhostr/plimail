public import Foundation
internal import OpenAPIRuntime

// The device token of the native apps (specs/api/auth.md, "Device tokens" and "QR sign-in"): a password sign-in
// that ends in a bearer token, its refresh, pairing with a browser by QR, approving a browser's QR sign-in,
// and the app's own lock.

public enum DeviceLoginResult: Sendable, Equatable {
    case signedIn(User)
    /// The password was right; the TOTP code is next (`verifyDeviceCode`).
    case totpRequired(challenge: String)
    /// The password was right; the code mailed to `hint` is next.
    case emailCodeRequired(challenge: String, hint: String)
    /// The server requires a second factor the account does not have: the app sets one up
    /// (`enrollmentSetup`, `enrollmentEnable`) with this single-use token.
    case enrollmentRequired(token: String)
    /// Same, from a server that predates the enrolment routes: the web app does it.
    case enrollmentRequiredOnWeb
}

/// A device signed in by enrolling its authenticator: the recovery codes are shown once.
public struct EnrolledDevice: Sendable, Equatable {
    public var user: User
    public var recoveryCodes: [String]

    public init(user: User, recoveryCodes: [String]) {
        self.user = user
        self.recoveryCodes = recoveryCodes
    }
}

/// A new authenticator, as the enrolment screen shows it.
public struct TotpEnrollment: Sendable, Equatable {
    /// The base32 secret, to type into an authenticator.
    public var secret: String
    /// The QR code as a `data:image/png;base64,` URL.
    public var qrCode: String
    /// The `otpauth://` link that opens an authenticator on this phone.
    public var otpauthURL: URL?

    public init(secret: String, qrCode: String, otpauthURL: URL?) {
        self.secret = secret
        self.qrCode = qrCode
        self.otpauthURL = otpauthURL
    }

    /// The PNG behind `qrCode`.
    public var qrImageData: Data? {
        guard let comma = qrCode.firstIndex(of: ",") else { return nil }
        return Data(base64Encoded: String(qrCode[qrCode.index(after: comma)...]))
    }

    /// The secret in groups of four, as it is easier to read and copy.
    public var groupedSecret: String {
        stride(from: 0, to: secret.count, by: 4).map { start in
            let from = secret.index(secret.startIndex, offsetBy: start)
            return String(secret[from..<(secret.index(from, offsetBy: 4, limitedBy: secret.endIndex) ?? secret.endIndex)])
        }.joined(separator: " ")
    }
}

/// A pairing this phone claimed by scanning a browser's QR: the browser now asks the user to confirm.
public struct PairingClaim: Sendable, Hashable {
    public var id: String
    /// Kept only in memory: the exchange proves with it that this phone scanned the code.
    public var pkce: Pkce
    public var server: URL
    public var expiresAt: Date?

    public init(id: String, pkce: Pkce, server: URL, expiresAt: Date?) {
        self.id = id
        self.pkce = pkce
        self.server = server
        self.expiresAt = expiresAt
    }
}

public enum PairingStatus: Sendable, Equatable {
    /// Not confirmed on the computer yet.
    case waiting(expiresAt: Date?)
    /// Confirmed: the device token is stored.
    case completed(User)
}

/// A browser asking to be signed in, as the approval screen shows it (`QrLoginRequest`).
public struct LoginRequest: Sendable, Hashable, Identifiable {
    public var id: String
    public var createdAt: Date?
    public var expiresAt: Date?
    public var ip: String?
    public var city: String?
    public var country: String?
    public var browser: String?
    public var os: String?
    /// As reported by the requesting device: never shown as verified.
    public var userAgent: String?
    /// A hint only: the browser has this phone's public address.
    public var sameNetwork: Bool
    /// The user has a lock PIN: approving asks for it.
    public var pinRequired: Bool

    public init(
        id: String, createdAt: Date? = nil, expiresAt: Date? = nil, ip: String? = nil, city: String? = nil,
        country: String? = nil, browser: String? = nil, os: String? = nil, userAgent: String? = nil,
        sameNetwork: Bool = false, pinRequired: Bool = false
    ) {
        self.id = id
        self.createdAt = createdAt
        self.expiresAt = expiresAt
        self.ip = ip
        self.city = city
        self.country = country
        self.browser = browser
        self.os = os
        self.userAgent = userAgent
        self.sameNetwork = sameNetwork
        self.pinRequired = pinRequired
    }

    /// "Firefox 140 · Linux", or what is known of it.
    public var device: String? {
        [browser, os].compactMap { $0?.nilIfEmpty }.joined(separator: " · ").nilIfEmpty
    }

    /// "Lausanne, Suisse", or nil while the server has no location database.
    public var place: String? {
        [city, country].compactMap { $0?.nilIfEmpty }.joined(separator: ", ").nilIfEmpty
    }
}

public enum UnlockResult: Sendable, Equatable {
    case unlocked
    case wrongPin
    /// Too many wrong PINs: the server revoked this device, the user signs in again.
    case signedOut
}

/// The app's own lock (`auth.lock` holds browser sessions only): the account's PIN, asked when the app comes
/// back after `minutes` away (`autoLockMinutes`, as the web sets it; 0: the lock is off, as on the web).
public struct LockSettings: Sendable, Hashable, Codable {
    /// The delay when the account has not chosen one.
    public static let defaultMinutes = 20

    public var hasPin: Bool
    public var minutes: Int
    /// How many digits the PIN has (4 to 6, `lockPinLength`): the lock screen draws that many boxes and checks the
    /// PIN at its last digit. Nil when the server does not say (a PIN set before it counted them).
    public var pinLength: Int?

    /// Whether coming back after `away` seconds asks for the PIN.
    public func locks(after away: TimeInterval) -> Bool {
        hasPin && minutes > 0 && away >= TimeInterval(minutes * 60)
    }

    public init(hasPin: Bool, minutes: Int, pinLength: Int? = nil) {
        self.hasPin = hasPin
        self.minutes = minutes
        self.pinLength = pinLength.flatMap { (4...6).contains($0) ? $0 : nil }
    }

    /// The delay `autoLockMinutes` holds (text, as the web stores it), or the default when it holds none: the
    /// account's choice is kept, and no choice locks after the default rather than never.
    public static func minutes(preference: String?) -> Int {
        guard let value = preference.flatMap({ Int($0.trimmingCharacters(in: .whitespaces)) }), value >= 0 else {
            return defaultMinutes
        }
        return value
    }
}

/// When the app left the screen, on two clocks: the wall clock, and `ContinuousClock`, which keeps counting while the
/// phone sleeps and which setting the time does not move. Kept on the device, so that a launch after iOS closed the
/// app counts the time away too.
public struct Departure: Sendable, Hashable, Codable {
    /// How far the two clocks may drift apart (the network time correcting the wall clock) before the time away is
    /// taken as unknown.
    public static let tolerance: TimeInterval = 30

    public var date: Date
    public var instant: ContinuousClock.Instant

    public init(date: Date = Date(), instant: ContinuousClock.Instant = ContinuousClock.now) {
        self.date = date
        self.instant = instant
    }

    /// How long the app was away, by `ContinuousClock`. That clock starts again from zero when the phone restarts and
    /// the wall clock can be set by hand: when the two disagree, the time away is unknown and counts as infinite,
    /// which locks.
    public func away(date now: Date = Date(), instant nowInstant: ContinuousClock.Instant = ContinuousClock.now) -> TimeInterval {
        let elapsed = instant.duration(to: nowInstant).components
        let seconds = Double(elapsed.seconds) + Double(elapsed.attoseconds) / 1e18
        guard seconds >= 0, abs(now.timeIntervalSince(date) - seconds) <= Self.tolerance else { return .infinity }
        return seconds
    }
}

extension PlimailClient {
    // MARK: Password sign-in to a device token

    /// The first step of `auth.deviceLogin`. A signed-in answer stores the device token.
    public func deviceLogin(username: String, password: String, deviceName: String) async throws -> DeviceLoginResult {
        // A sign-in step refuses a bearer token: whatever was stored goes first.
        store.save(nil)
        let body = Components.Schemas.DeviceLoginBody(
            username: username, password: password, deviceName: deviceName, platform: .ios)
        return try await deviceLoginStep(body)
    }

    /// The second step: the TOTP (or recovery) code, or the mailed code, of `challenge`.
    public func verifyDeviceCode(challenge: String, code: String) async throws -> User {
        let code = code.filter { !$0.isWhitespace }
        switch try await deviceLoginStep(Components.Schemas.DeviceLoginBody(challenge: challenge, code: code)) {
        case .signedIn(let user): return user
        default: throw PlimailError.rejected("ok", message: nil)
        }
    }

    private func deviceLoginStep(_ body: Components.Schemas.DeviceLoginBody) async throws -> DeviceLoginResult {
        switch try await client.authDeviceLogin(body: .json(body)) {
        case .ok(let ok):
            let answer = try ok.body.json
            if let signedIn = answer.value1 {
                store.save(.deviceToken(signedIn.token, origin: .signIn))
                return .signedIn(User(signedIn.user))
            }
            if let challenge = answer.value3 {
                if let totp = challenge.value2 { return .totpRequired(challenge: totp.challenge) }
                if let email = challenge.value1 {
                    return .emailCodeRequired(challenge: email.challenge, hint: email.emailHint)
                }
                if let enrol = challenge.value3 {
                    guard let token = enrol.enrollmentToken, !token.isEmpty else { return .enrollmentRequiredOnWeb }
                    return .enrollmentRequired(token: token)
                }
            }
            throw PlimailError.rejected("ok", message: nil)
        case .unauthorized(let r): throw PlimailError.unauthorized(try? r.body.json.error)
        case .badRequest(let r): throw PlimailError.rejected("badRequest", message: try? r.body.json.error)
        case .forbidden(let r): throw PlimailError.rejected("forbidden", message: try? r.body.json.error)
        case .conflict(let r): throw PlimailError.rejected("conflict", message: try? r.body.json.error)
        case .tooManyRequests(let r): throw PlimailError.rejected("tooManyRequests", message: try? r.body.json.error)
        case .serviceUnavailable(let r):
            let error = try? r.body.json
            throw PlimailError.rejected(error?.code ?? "unavailable", message: error?.error)
        case let other: throw Self.rejection(other)
        }
    }

    // MARK: Enrolling the required second factor

    /// A new secret for the account of `token`; the same token may ask again for another one. `username` only
    /// labels the entry in the authenticator.
    public func enrollmentSetup(token: String, username: String) async throws -> TotpEnrollment {
        switch try await client.authDeviceEnrollmentSetup(body: .json(.init(enrollmentToken: token))) {
        case .ok(let ok):
            let setup = try ok.body.json
            return TotpEnrollment(
                secret: setup.secret, qrCode: setup.qrCode,
                otpauthURL: Self.otpauthURL(username: username, secret: setup.secret))
        case .badRequest: throw PlimailError.rejected("expired", message: nil)
        case .tooManyRequests(let r): throw PlimailError.rejected("tooManyRequests", message: try? r.body.json.error)
        case let other: throw Self.rejection(other)
        }
    }

    /// Turns the second factor on with its first code and signs the device in: the device token is stored and
    /// the recovery codes, shown only here, come back.
    public func enrollmentEnable(token: String, code: String) async throws -> EnrolledDevice {
        let code = code.filter { !$0.isWhitespace }
        switch try await client.authDeviceEnrollmentEnable(body: .json(.init(enrollmentToken: token, code: code))) {
        case .ok(let ok):
            let enrolled = try ok.body.json
            store.save(.deviceToken(enrolled.token, origin: .signIn))
            return EnrolledDevice(user: User(enrolled.user), recoveryCodes: enrolled.recoveryCodes)
        case .badRequest(let r):
            // A wrong code leaves the enrolment open; every other 400 means this token is over.
            let message = try? r.body.json.error
            throw PlimailError.rejected(message?.hasPrefix("Invalid code") == true ? "invalidCode" : "expired", message: message)
        case .conflict(let r):
            let error = try? r.body.json
            throw PlimailError.rejected(error?.code ?? "conflict", message: error?.error)
        case .tooManyRequests(let r): throw PlimailError.rejected("tooManyRequests", message: try? r.body.json.error)
        case let other: throw Self.rejection(other)
        }
    }

    static func otpauthURL(username: String, secret: String) -> URL? {
        var label = CharacterSet.urlPathAllowed
        label.remove(charactersIn: ":/")
        guard let name = username.addingPercentEncoding(withAllowedCharacters: label) else { return nil }
        return URL(string: "otpauth://totp/Plimail:\(name)?secret=\(secret)&period=30&digits=6&algorithm=SHA1&issuer=Plimail")
    }

    /// Swaps the device token for a new one and stores it before the old one is dropped. One refresh at a time:
    /// a second caller waits for the first and gets its answer (two refreshes in parallel would leave a token
    /// that a later use turns into a revocation). Returns when the new token ends. Nothing to do without one.
    @discardableResult
    public func refreshDeviceToken() async throws -> Date? {
        guard case .deviceToken(_, let origin)? = store.load() else { return nil }
        return try await refreshGate.run { [self] in
            try await signedIn {
                switch try await client.authDeviceRefresh() {
                case .ok(let ok):
                    let refreshed = try ok.body.json
                    store.save(.deviceToken(refreshed.token, origin: origin))
                    return Self.instant(refreshed.expiresAt)
                case .unauthorized: throw PlimailError.unauthorized(nil)
                case .tooManyRequests(let r):
                    throw PlimailError.rejected("tooManyRequests", message: try? r.body.json.error)
                case let other: throw Self.rejection(other)
                }
            }
        }
    }

    // MARK: Pairing with a browser (flow A, this phone not signed in)

    /// Claims the pairing code of a scanned QR. The browser then shows this phone and asks to confirm.
    public func claimPairing(code: String, deviceName: String) async throws -> PairingClaim {
        store.save(nil)
        let pkce = Pkce()
        let body = Components.Schemas.QrPairClaimBody(
            code: code, codeChallenge: pkce.challenge, codeChallengeMethod: .s256, deviceName: deviceName,
            platform: .ios)
        switch try await client.authQrPairClaim(body: .json(body)) {
        case .ok(let ok):
            let claimed = try ok.body.json
            return PairingClaim(id: claimed.id, pkce: pkce, server: serverURL, expiresAt: Self.instant(claimed.expiresAt))
        case .notFound(let r): throw PlimailError.rejected("expired", message: try? r.body.json.error)
        case .badRequest(let r): throw PlimailError.rejected("badRequest", message: try? r.body.json.error)
        case .tooManyRequests(let r): throw PlimailError.rejected("tooManyRequests", message: try? r.body.json.error)
        case let other: throw Self.rejection(other)
        }
    }

    /// Asks for the token of a claimed pairing, waiting up to `wait` seconds for the confirmation. A completed
    /// answer stores the token (`origin: .pairing`).
    public func exchangePairing(_ claim: PairingClaim, wait: Int = 25) async throws -> PairingStatus {
        let body = Components.Schemas.QrPairExchangeBody(id: claim.id, codeVerifier: claim.pkce.verifier, wait: wait)
        switch try await client.authQrPairExchange(body: .json(body)) {
        case .ok(let ok):
            let answer = try ok.body.json
            if let completed = answer.value1 {
                store.save(.deviceToken(completed.token, origin: .pairing))
                return .completed(User(completed.user))
            }
            return .waiting(expiresAt: answer.value2.flatMap { Self.instant($0.expiresAt) })
        case .forbidden(let r):
            let error = try? r.body.json
            throw PlimailError.rejected(error?.code ?? "forbidden", message: error?.error)
        case .notFound(let r):
            let error = try? r.body.json
            throw PlimailError.rejected(error?.code ?? "expired", message: error?.error)
        case .conflict(let r):
            let error = try? r.body.json
            throw PlimailError.rejected(error?.code ?? "conflict", message: error?.error)
        case .tooManyRequests(let r): throw PlimailError.rejected("tooManyRequests", message: try? r.body.json.error)
        case let other: throw Self.rejection(other)
        }
    }

    // MARK: Approving a browser's sign-in (flow B, this phone signed in)

    /// Binds the scanned request to this device and returns what the approval screen shows.
    public func scanLogin(id: String) async throws -> LoginRequest {
        try await signedIn {
            switch try await client.authQrLoginScan(path: .init(id: id)) {
            case .ok(let ok): return LoginRequest(try ok.body.json)
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .notFound(let r): throw PlimailError.rejected("expired", message: try? r.body.json.error)
            case .tooManyRequests(let r):
                throw PlimailError.rejected("tooManyRequests", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }

    public func approveLogin(id: String, pin: String?) async throws {
        try await signedIn {
            switch try await client.authQrLoginApprove(path: .init(id: id), body: .json(.init(pin: pin))) {
            case .ok: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .forbidden(let r):
                let error = try? r.body.json
                throw PlimailError.rejected(error?.code ?? "forbidden", message: error?.error)
            case .conflict(let r):
                let error = try? r.body.json
                throw PlimailError.rejected(error?.code ?? "conflict", message: error?.error)
            case .notFound(let r): throw PlimailError.rejected("expired", message: try? r.body.json.error)
            case .tooManyRequests(let r):
                throw PlimailError.rejected("tooManyRequests", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }

    public func denyLogin(id: String) async throws {
        try await signedIn {
            switch try await client.authQrLoginDeny(path: .init(id: id)) {
            case .ok: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .conflict(let r):
                let error = try? r.body.json
                throw PlimailError.rejected(error?.code ?? "conflict", message: error?.error)
            case .notFound(let r): throw PlimailError.rejected("expired", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }

    // MARK: The app's lock

    /// Whether the account has a PIN, and after how long away the app asks for it.
    public func lockSettings() async throws -> LockSettings {
        try await signedIn {
            // Both at once: the mail waits for this before it opens, and on every return to the app.
            async let preferences = client.authGetPreferences()
            let hasPin: Bool
            let pinLength: Int?
            switch try await client.authMe() {
            case .ok(let ok):
                let user = try ok.body.json.user
                hasPin = user.hasLockPin
                pinLength = user.lockPinLength
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
            // Unreadable preferences, or no delay chosen: the default delay rather than never.
            var preference: String?
            if case .ok(let ok) = try await preferences { preference = try? ok.body.json.autoLockMinutes }
            return LockSettings(
                hasPin: hasPin, minutes: LockSettings.minutes(preference: preference), pinLength: hasPin ? pinLength : nil)
        }
    }

    /// Checks the PIN with the server. The fifth wrong one in 15 minutes signs this device out there.
    public func unlock(pin: String) async throws -> UnlockResult {
        switch try await client.authUnlock(body: .json(.init(pin: pin))) {
        case .ok: return .unlocked
        case .unauthorized(let r):
            let answer = try? r.body.json
            if answer?.value1?.signedOut == true {
                store.save(nil)
                return .signedOut
            }
            if answer?.value2?.error == "Not authenticated" {
                store.save(nil)
                throw PlimailError.unauthorized(nil)
            }
            // A 401 that is not our JSON (nothing readable in it) is not a refused PIN, nor a refused session.
            if answer?.value1 == nil && answer?.value2 == nil { throw URLError(.badServerResponse) }
            return .wrongPin
        case .badRequest(let r): throw PlimailError.rejected("badRequest", message: try? r.body.json.error)
        case let other: throw Self.rejection(other)
        }
    }
}

/// One refresh at a time; a caller arriving during one waits for it and shares its answer.
actor RefreshGate {
    private var running: Task<Date?, any Error>?

    func run(_ operation: @escaping @Sendable () async throws -> Date?) async throws -> Date? {
        if let running { return try await running.value }
        let task = Task { try await operation() }
        running = task
        defer { running = nil }
        return try await task.value
    }
}

extension LoginRequest {
    init(_ request: Components.Schemas.QrLoginRequest) {
        let requester = request.requester
        self.init(
            id: request.id, createdAt: PlimailClient.instant(request.createdAt),
            expiresAt: PlimailClient.instant(request.expiresAt), ip: requester.ip, city: requester.location?.city,
            country: requester.location?.country, browser: requester.browser, os: requester.os,
            userAgent: requester.userAgent, sameNetwork: requester.sameNetwork, pinRequired: request.pinRequired)
    }
}
