import Foundation
import HTTPTypes
import PlimailKitTesting
import Testing

@testable import PlimailKit

private let server = URL(string: "https://mail.example.org")!

private func client(_ store: InMemoryCredentialStore = InMemoryCredentialStore()) -> (PlimailClient, FixtureTransport) {
    let transport = FixtureTransport()
    return (PlimailClient(serverURL: server, store: store, transport: transport), transport)
}

private func signedInWithToken() async throws -> (PlimailClient, FixtureTransport, InMemoryCredentialStore) {
    let store = InMemoryCredentialStore()
    let (client, transport) = client(store)
    guard case .totpRequired(let challenge) = try await client.deviceLogin(
        username: FixtureTransport.username, password: FixtureTransport.password, deviceName: "iPhone")
    else { throw PlimailError.rejected("test", message: nil) }
    _ = try await client.verifyDeviceCode(challenge: challenge, code: FixtureTransport.totpCode)
    return (client, transport, store)
}

@Suite struct Hashing {
    @Test func sha256MatchesTheNistVectors() {
        let hex = { (text: String) in SHA256.hash(Array(text.utf8)).map { String(format: "%02x", $0) }.joined() }
        #expect(hex("") == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
        #expect(hex("abc") == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        #expect(
            hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")
                == "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1")
        #expect(
            hex(String(repeating: "a", count: 1000))
                == "41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3")
    }

    @Test func pkceMatchesRfc7636() {
        // RFC 7636, appendix B.
        let pkce = Pkce(verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
        #expect(pkce.challenge == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
    }

    @Test func eachVerifierIsFreshAnd43Characters() {
        let (a, b) = (Pkce(), Pkce())
        #expect(a.verifier.count == 43)
        #expect(a.verifier != b.verifier)
        #expect(QrPayload.isSecret(a.verifier))
    }
}

@Suite struct QrCodes {
    private let code = FixtureTransport.pairingCode

    @Test func pairingAndLoginPayloads() throws {
        #expect(QrPayload("https://mail.example.org/qr#pair=\(code)") == .pair(server: server, code: code))
        let login = try #require(QrPayload("https://mail.example.org/plimail/qr#login=\(code)"))
        #expect(login == .login(server: URL(string: "https://mail.example.org/plimail")!, id: code))
        #expect(login.belongs(to: URL(string: "https://Mail.Example.org/plimail/")!))
        #expect(login.belongs(to: server), "the server writes its origin only")
        #expect(login.belongs(to: URL(string: "https://mail.example.org:443")!))
        #expect(!login.belongs(to: URL(string: "https://other.example.org")!))
        #expect(!login.belongs(to: URL(string: "http://mail.example.org")!))
        #expect(!login.belongs(to: URL(string: "https://mail.example.org:8443")!))
        #expect(QrPayload("http://localhost:8787/qr#pair=\(code)")?.server == URL(string: "http://localhost:8787")!)
    }

    @Test func anythingElseIsRefused() {
        for text in [
            "https://mail.example.org/qr#pair=short",
            "https://mail.example.org/qr?x=1#pair=\(code)",
            "https://mail.example.org/other#pair=\(code)",
            "https://mail.example.org/qr#steal=\(code)",
            "ftp://mail.example.org/qr#pair=\(code)",
            "https://user@mail.example.org/qr#pair=\(code)",
            "https://mail.example.org/qr#pair=\(code.dropLast())!",
            "pair=\(code)",
        ] {
            #expect(QrPayload(text) == nil, "\(text)")
        }
    }
}

@Suite struct DeviceSignIn {
    @Test func passwordThenCodeStoresABearerToken() async throws {
        let (client, transport, store) = try await signedInWithToken()
        guard case .deviceToken(let token, .signIn)? = store.load() else {
            Issue.record("no device token stored")
            return
        }
        #expect(token.hasPrefix("plmd_"))
        _ = try await client.accounts()
        #expect(transport.requests.last?.headerFields[.authorization] == "Bearer \(token)")
        #expect(transport.requests.last?.headerFields[.cookie] == nil)
    }

    @Test func aStoredCookieIsDroppedBeforeTheSignIn() async throws {
        let store = InMemoryCredentialStore(.sessionCookie("old"))
        let (client, transport) = client(store)
        _ = try await client.deviceLogin(username: "alex", password: "demo-password", deviceName: "iPhone")
        #expect(transport.requests.last?.headerFields[.cookie] == nil)
        #expect(transport.lastBody?["platform"] as? String == "ios")
        #expect(transport.lastBody?["deviceName"] as? String == "iPhone")
    }

    @Test func wrongPasswordAndWrongCode() async throws {
        let (client, _) = client()
        await #expect(throws: PlimailError.unauthorized("Invalid credentials")) {
            try await client.deviceLogin(username: "alex", password: "nope", deviceName: "iPhone")
        }
        await #expect(throws: PlimailError.unauthorized("Invalid code")) {
            try await client.verifyDeviceCode(challenge: "challenge-1", code: "000000")
        }
    }

    @Test func refreshReplacesTheTokenAndKeepsItsOrigin() async throws {
        let (client, transport, store) = try await signedInWithToken()
        guard case .deviceToken(let first, _)? = store.load() else { throw PlimailError.rejected("test", message: nil) }
        let expires = try await client.refreshDeviceToken()
        #expect(expires != nil)
        guard case .deviceToken(let second, .signIn)? = store.load() else {
            Issue.record("the refreshed token is not stored")
            return
        }
        #expect(second != first)
        _ = try await client.accounts()
        #expect(transport.requests.last?.headerFields[.authorization] == "Bearer \(second)")
    }

    /// Two refreshes asked at once make one request and share its answer: a second one would leave a replaced
    /// token behind, which revokes the device when used.
    @Test func theGateRunsOneRefreshAtATime() async throws {
        actor Counter {
            var value = 0
            func increment() { value += 1 }
        }
        let gate = RefreshGate()
        let counter = Counter()
        async let a = gate.run {
            await counter.increment()
            try await Task.sleep(for: .milliseconds(300))
            return Date(timeIntervalSince1970: 1)
        }
        async let b = gate.run {
            await counter.increment()
            try await Task.sleep(for: .milliseconds(300))
            return Date(timeIntervalSince1970: 2)
        }
        let (first, second) = try await (a, b)
        #expect(await counter.value == 1)
        #expect(first == second)
        // Once done, the next refresh runs again.
        _ = try await gate.run {
            await counter.increment()
            return nil
        }
        #expect(await counter.value == 2)
    }

    @Test func noRefreshWithoutADeviceToken() async throws {
        let (client, transport) = client(InMemoryCredentialStore(.sessionCookie("signed-in")))
        #expect(try await client.refreshDeviceToken() == nil)
        #expect(transport.requests.isEmpty)
    }

    @Test func aRevokedTokenIsForgotten() async throws {
        let store = InMemoryCredentialStore(.deviceToken("plmd_revoked", origin: .signIn))
        let (client, _) = client(store)
        await #expect(throws: PlimailError.unauthorized(nil)) { try await client.accounts() }
        #expect(store.load() == nil)
    }
}

@Suite struct Pairing {
    @Test func claimThenExchangeUntilTheComputerConfirms() async throws {
        let store = InMemoryCredentialStore(.sessionCookie("stale"))
        let (client, transport) = client(store)
        let claim = try await client.claimPairing(code: FixtureTransport.pairingCode, deviceName: "iPhone de Alex")
        #expect(store.load() == nil, "nothing stored is sent with the claim")
        #expect(transport.lastBody?["codeChallenge"] as? String == claim.pkce.challenge)
        #expect(transport.lastBody?["codeChallengeMethod"] as? String == "S256")
        #expect(transport.lastBody?["codeVerifier"] == nil, "the verifier never leaves before the exchange")

        #expect(try await client.exchangePairing(claim) == .waiting(expiresAt: claim.expiresAt))
        #expect(transport.lastBody?["codeVerifier"] as? String == claim.pkce.verifier)
        guard case .completed(let user) = try await client.exchangePairing(claim) else {
            Issue.record("not completed")
            return
        }
        #expect(user.username == "alex")
        guard case .deviceToken(_, .pairing)? = store.load() else {
            Issue.record("no paired token stored")
            return
        }
        _ = try await client.accounts()
    }

    @Test func anotherVerifierIsRefused() async throws {
        let (client, _) = client()
        var claim = try await client.claimPairing(code: FixtureTransport.pairingCode, deviceName: "iPhone")
        claim.pkce = Pkce()
        await #expect(throws: PlimailError.rejected("wrong_verifier", message: "Wrong verifier")) {
            try await client.exchangePairing(claim)
        }
    }

    @Test func anUnknownCodeIsExpired() async throws {
        let (client, _) = client()
        await #expect(throws: PlimailError.rejected("expired", message: "Pairing code not found or expired")) {
            try await client.claimPairing(code: String(repeating: "Z", count: 43), deviceName: "iPhone")
        }
    }
}

@Suite struct Approving {
    private let id = FixtureTransport.loginRequestId

    @Test func theRequestShowsWhoAsks() async throws {
        let (client, _, _) = try await signedInWithToken()
        let request = try await client.scanLogin(id: id)
        #expect(request.ip == "198.51.100.7")
        #expect(request.place == "Lausanne, Suisse")
        #expect(request.device == "Firefox 140 · Linux")
        #expect(request.pinRequired)
        #expect(!request.sameNetwork)
        #expect(request.createdAt != nil)
    }

    @Test func approvalTakesThePin() async throws {
        let (client, transport, _) = try await signedInWithToken()
        await #expect(throws: PlimailError.rejected("pin_required", message: "Enter your lock PIN to approve")) {
            try await client.approveLogin(id: id, pin: nil)
        }
        await #expect(throws: PlimailError.rejected("wrong_pin", message: "Incorrect PIN")) {
            try await client.approveLogin(id: id, pin: "0000")
        }
        try await client.approveLogin(id: id, pin: FixtureTransport.lockPin)
        #expect(transport.lastBody?["pin"] as? String == "1234")
        try await client.denyLogin(id: id)
    }
}

@Suite struct Locking {
    @Test func settingsComeFromTheAccountAndItsPreferences() async throws {
        let (client, _, _) = try await signedInWithToken()
        #expect(try await client.lockSettings() == LockSettings(hasPin: true, minutes: 1, pinLength: 4))
    }

    /// A session this phone kept before the PIN's length was known still opens, with no length.
    @Test func aKeptLockWithoutThePinLengthStillReads() throws {
        let kept = try JSONDecoder().decode(LockSettings.self, from: Data(#"{"hasPin":true,"minutes":5}"#.utf8))
        #expect(kept == LockSettings(hasPin: true, minutes: 5))
        #expect(kept.pinLength == nil)
        #expect(LockSettings(hasPin: true, minutes: 5, pinLength: 9).pinLength == nil, "only 4 to 6 digits")
    }

    @Test func theClockComesFromThePreferencesAndIsWrittenBack() async throws {
        let (client, transport, _) = try await signedInWithToken()
        #expect(try await client.mailPreferences().timeFormat == .twelveHour)
        try await client.setTimeFormat(.twentyFourHour)
        #expect(transport.requests.last?.method == .patch)
        #expect(transport.lastBody?["timeFormat"] as? String == "24")
    }

    @Test func theConversationSettingAndTheWorkingHoursComeFromThePreferencesAndAreWrittenBack() async throws {
        let (client, transport, _) = try await signedInWithToken()
        let read = try await client.mailPreferences()
        #expect(!read.keepConversationsTogether)
        #expect(read.workingHours == WorkingHours(start: 9, end: 17))
        try await client.setKeepConversationsTogether(true)
        #expect(transport.requests.last?.method == .patch)
        #expect(transport.lastBody?["keepConversationsTogether"] as? Bool == true)
        try await client.setWorkingHours(WorkingHours(start: 7, end: 19))
        let hours = transport.lastBody?["workingHours"] as? [String: Int]
        #expect(hours == ["start": 7, "end": 19])
    }

    @Test func theDefaultReminderComesFromThePreferencesAndIsWrittenBack() async throws {
        let (client, transport, _) = try await signedInWithToken()
        #expect(try await client.mailPreferences().eventReminderMinutes == 15)
        try await client.setEventReminderMinutes(0)
        #expect(transport.requests.last?.method == .patch)
        #expect(transport.lastBody?["eventReminderMinutes"] as? Int == 0)
        #expect(MailPreferences.eventReminderChoices == [0, 5, 10, 15, 30, 60, 120, 1440])
        #expect(MailPreferences.eventReminderLabel(0) == "Aucun")
        #expect(MailPreferences.eventReminderLabel(60) == "1 h avant")
        #expect(MailPreferences.eventReminderLabel(1440) == "1 jour avant")
    }

    @Test func aServerThatDoesNotSayKeepsConversationsTogetherAndEightToSix() {
        #expect(MailPreferences().eventReminderMinutes == 60)
        let none = MailPreferences()
        #expect(none.keepConversationsTogether)
        #expect(none.workingHours == WorkingHours(start: 8, end: 18))
    }

    /// `Calendar.component(.weekday)`: 1 is Sunday, 2 Monday, 7 Saturday.
    @Test func theGridTintsOutsideTheHoursAndAllDayAtTheWeekend() {
        let hours = WorkingHours(start: 9, end: 17)
        #expect(hours.offHours(weekday: 2) == [0..<9, 17..<24])
        #expect(hours.limits(weekday: 2) == [9, 17])
        for weekend in [1, 7] {
            #expect(hours.offHours(weekday: weekend) == [0..<24], "Saturday and Sunday, all day")
            #expect(hours.limits(weekday: weekend).isEmpty)
        }
        let wide = WorkingHours(start: 0, end: 24)
        #expect(wide.offHours(weekday: 3).isEmpty)
        #expect(wide.limits(weekday: 3).isEmpty, "no line at the top or the bottom of the day")
        #expect(WorkingHours(start: 6, end: 24).offHours(weekday: 4) == [0..<6])
        #expect(WorkingHours(start: 6, end: 24).limits(weekday: 4) == [6])
    }

    @Test func workingHoursStayInsideEachOther() {
        #expect(WorkingHours(start: 9, end: 17).startChoices == 0...16)
        #expect(WorkingHours(start: 9, end: 17).endChoices == 10...24)
        #expect(WorkingHours(start: 0, end: 24).startChoices == 0...23)
        for (start, end) in [(18, 8), (8, 8), (-1, 5), (3, 25), (24, 24)] {
            #expect(WorkingHours(start: start, end: end) == .standard, "\(start)-\(end) is refused")
        }
    }

    @Test func theDelayIsTheAccountsChoiceElseTwentyMinutes() {
        #expect(LockSettings.minutes(preference: nil) == 20)
        #expect(LockSettings.minutes(preference: "") == 20)
        #expect(LockSettings.minutes(preference: "-1") == 20)
        #expect(LockSettings.minutes(preference: " 5 ") == 5)
        #expect(LockSettings.minutes(preference: "0") == 0, "Jamais stays Jamais")
        #expect(!LockSettings(hasPin: true, minutes: LockSettings.defaultMinutes).locks(after: 19 * 60 + 59))
        #expect(LockSettings(hasPin: true, minutes: LockSettings.defaultMinutes).locks(after: 20 * 60))
    }

    @Test func timeAwayIsCountedOnAClockThatSettingTheTimeDoesNotMove() throws {
        let left = Departure(date: Date(timeIntervalSince1970: 1_800_000_000), instant: ContinuousClock.now)
        let later = { (seconds: Int) in left.instant.advanced(by: .seconds(seconds)) }
        #expect(left.away(date: left.date.addingTimeInterval(19 * 60), instant: later(19 * 60)) == 19 * 60)
        #expect(left.away(date: left.date.addingTimeInterval(19 * 60 + 20), instant: later(19 * 60)) == 19 * 60, "drift")
        // The time set an hour back while away: unknown, so the lock asks rather than wait an hour more.
        #expect(left.away(date: left.date.addingTimeInterval(21 * 60 - 3600), instant: later(21 * 60)) == .infinity)
        #expect(left.away(date: left.date.addingTimeInterval(21 * 60 + 3600), instant: later(21 * 60)) == .infinity)
        // A restart: the continuous clock started again below the instant kept.
        #expect(left.away(date: left.date.addingTimeInterval(5 * 60), instant: later(-3600)) == .infinity)
        let kept = try JSONDecoder().decode(Departure.self, from: try JSONEncoder().encode(left))
        #expect(kept == left)
    }

    @Test func theLockFollowsTheDelayAndNeedsAPin() {
        #expect(LockSettings(hasPin: true, minutes: 5).locks(after: 300))
        #expect(!LockSettings(hasPin: true, minutes: 5).locks(after: 299))
        #expect(!LockSettings(hasPin: true, minutes: 0).locks(after: 86_400), "0 turns the lock off, as on the web")
        #expect(!LockSettings(hasPin: false, minutes: 5).locks(after: 86_400))
    }

    @Test func pinRightWrongThenSignedOut() async throws {
        let (client, _, store) = try await signedInWithToken()
        #expect(try await client.unlock(pin: "1234") == .unlocked)
        for _ in 0..<4 { #expect(try await client.unlock(pin: "0000") == .wrongPin) }
        #expect(try await client.unlock(pin: "0000") == .signedOut)
        #expect(store.load() == nil)
    }
}

@Suite struct Push {
    @Test func configThenRegisterThenUnregister() async throws {
        let (client, transport, _) = try await signedInWithToken()
        let config = try await client.pushConfig()
        #expect(config == PushConfig(vapidPublicKey: "BPublicVapidKey", relayURL: URL(string: "https://push.example.org")))
        #expect(config.isAvailable)
        let id = try await client.registerPushDevice(
            endpoint: "https://push.example.org/push/abc", p256dh: "BKey", auth: "secret", appVersion: "0.1.0",
            locale: "fr-CH", previews: false)
        #expect(id == "e0000000-0000-4000-8000-000000000001")
        #expect(transport.lastBody?["platform"] as? String == "ios")
        #expect((transport.lastBody?["keys"] as? [String: String]) == ["p256dh": "BKey", "auth": "secret"])
        #expect(transport.lastBody?["previews"] as? Bool == false)
        try await client.unregisterPushDevice(id: id)
        #expect(transport.requests.last?.method == .delete)
    }

    @Test func everyRegistrationDeclaresThePushesItCanShow() async throws {
        let (client, transport, _) = try await signedInWithToken()
        _ = try await client.registerPushDevice(
            endpoint: "https://push.example.org/push/abc", p256dh: "BKey", auth: "secret", appVersion: "0.1.19",
            locale: "fr-CH", previews: true)
        // A registration without `features` clears the list on the instance: the install would get no reminder.
        #expect(transport.lastBody?["features"] as? [String] == ["calendar_reminder", "chat"])
        #expect(PushFeatures.supported == ["calendar_reminder", "chat"])
    }

    @Test func theXWingKeyGoesWithTheWebPushKeysWhenThereIsOne() async throws {
        let (client, transport, _) = try await signedInWithToken()
        let xwing = String(repeating: "A", count: 1622)
        _ = try await client.registerPushDevice(
            endpoint: "https://push.example.org/push/abc", p256dh: "BKey", auth: "secret", xwing: xwing,
            appVersion: "0.1.0", locale: "fr-CH", previews: false)
        #expect((transport.lastBody?["keys"] as? [String: String]) == ["p256dh": "BKey", "auth": "secret", "xwing": xwing])
    }

    @Test func anEndpointOffTheRelayIsRefused() async throws {
        let (client, _, _) = try await signedInWithToken()
        await #expect(throws: PlimailError.rejected("badRequest", message: "Push endpoint is not on this instance's relay.")) {
            try await client.registerPushDevice(
                endpoint: "https://evil.example.net/push/abc", p256dh: "k", auth: "a", appVersion: "1", locale: "fr",
                previews: false)
        }
    }

    @Test func notConfiguredWithoutKeyOrRelay() {
        #expect(!PushConfig(vapidPublicKey: nil, relayURL: URL(string: "https://push.example.org")).isAvailable)
        #expect(!PushConfig(vapidPublicKey: "k", relayURL: nil).isAvailable)
    }
}

@Suite struct DeviceEnrollment {
    private func enrolling() async throws -> (PlimailClient, FixtureTransport, InMemoryCredentialStore, String) {
        let store = InMemoryCredentialStore()
        let (client, transport) = client(store)
        let step = try await client.deviceLogin(
            username: FixtureTransport.enrollingUsername, password: FixtureTransport.password, deviceName: "iPhone")
        guard case .enrollmentRequired(let token) = step else {
            Issue.record("expected an enrolment token, got \(step)")
            throw PlimailError.rejected("test", message: nil)
        }
        return (client, transport, store, token)
    }

    @Test func theSignInHandsOverTheEnrollmentToken() async throws {
        let (_, _, store, token) = try await enrolling()
        #expect(token == FixtureTransport.enrollmentToken)
        #expect(store.load() == nil, "nothing is signed in yet")
    }

    @Test func anOldServerSendsTheUserToTheWebApp() async throws {
        let (client, _) = client()
        let step = try await client.deviceLogin(
            username: FixtureTransport.oldServerUsername, password: FixtureTransport.password, deviceName: "iPhone")
        #expect(step == .enrollmentRequiredOnWeb)
    }

    @Test func aCodeThatCouldNotBeSentIsNamed() async throws {
        let (client, _) = client()
        await #expect(throws: PlimailError.rejected("code_not_sent", message: "The sign-in code could not be sent, try again in a few minutes")) {
            try await client.deviceLogin(
                username: FixtureTransport.unsendableUsername, password: FixtureTransport.password, deviceName: "iPhone")
        }
    }

    @Test func setupGivesTheSecretTheQrAndAnOtpauthLink() async throws {
        let (client, transport, _, token) = try await enrolling()
        let setup = try await client.enrollmentSetup(token: token, username: "sam smith")
        #expect(setup.secret == FixtureTransport.enrollmentSecret)
        #expect(setup.groupedSecret == "HEIU OGRT DRKE AFYM K5ST IUKG NUWU ETT7")
        #expect(setup.qrImageData == FixtureTransport.pixel)
        #expect(
            setup.otpauthURL?.absoluteString
                == "otpauth://totp/Plimail:sam%20smith?secret=\(FixtureTransport.enrollmentSecret)&period=30&digits=6&algorithm=SHA1&issuer=Plimail")
        #expect(transport.lastBody?["enrollmentToken"] as? String == token)
    }

    @Test func enablingStoresTheDeviceTokenAndReturnsTheRecoveryCodes() async throws {
        let (client, transport, store, token) = try await enrolling()
        _ = try await client.enrollmentSetup(token: token, username: "sam")
        let enrolled = try await client.enrollmentEnable(token: token, code: " 123 456 ")
        #expect(enrolled.recoveryCodes == FixtureTransport.recoveryCodes)
        #expect(transport.lastBody?["code"] as? String == "123456")
        guard case .deviceToken(let stored, .signIn)? = store.load() else {
            Issue.record("no device token stored")
            return
        }
        _ = try await client.accounts()
        #expect(transport.requests.last?.headerFields[.authorization] == "Bearer \(stored)")
    }

    @Test func aWrongCodeKeepsTheEnrollmentOpenAndStoresNothing() async throws {
        let (client, _, store, token) = try await enrolling()
        do {
            _ = try await client.enrollmentEnable(token: token, code: "000000")
            Issue.record("should have failed")
        } catch PlimailError.rejected(let reason, _) {
            #expect(reason == "invalidCode")
        }
        #expect(store.load() == nil)
    }

    @Test func anExpiredTokenSendsTheUserBackToThePassword() async throws {
        let (client, _) = client()
        do {
            _ = try await client.enrollmentEnable(token: "stale", code: "123456")
            Issue.record("should have failed")
        } catch PlimailError.rejected(let reason, _) {
            #expect(reason == "expired")
        }
        do {
            _ = try await client.enrollmentSetup(token: "stale", username: "sam")
            Issue.record("should have failed")
        } catch PlimailError.rejected(let reason, _) {
            #expect(reason == "expired")
        }
    }
}
