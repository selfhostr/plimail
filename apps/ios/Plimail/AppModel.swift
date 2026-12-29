import Foundation
import Observation
import UIKit
import os
import PlimailKit
import PlimailShare
import PlimailWidgetData
import UIKit

/// Where the app is in sign-in, and the client once there is a server. The app holds a device token
/// (`auth.deviceLogin`, or a QR pairing with a signed-in browser), refreshed once a day, and locks itself with
/// the account's PIN when it comes back after the account's delay.
@MainActor @Observable
final class AppModel {
    enum Screen: Equatable {
        case launching
        case server
        case signIn
        case totp
        /// The server requires 2FA and the account has none: the authenticator is set up here.
        case enrollment
        /// The recovery codes of the new authenticator, shown once before the mail opens.
        case recoveryCodes
        /// A browser's QR was scanned: the user confirms on the computer.
        case pairing
        case mail(User)
    }

    nonisolated private static let serverKey = "serverURL"
    private static let refreshedKey = "deviceTokenRefreshedAt"
    /// When the app left the screen (Departure, as JSON).
    private static let leftKey = "leftClock"
    /// The PIN screen covered the app when it last changed: a launch after a covered app is covered, whatever the delay.
    private static let lockedKey = "lockedWhenClosed"
    /// A day between refreshes, as the spec asks of the apps.
    private static let refreshInterval: TimeInterval = 86_400

    private(set) var screen: Screen = .server
    private(set) var client: PlimailClient?
    private(set) var busy = false
    var errorMessage: String?
    /// The second step of a sign-in: its challenge, and the address the code was mailed to (nil: TOTP).
    private(set) var codeHint: String?
    private var challenge: String?
    private(set) var pairing: PairingClaim?
    private var enrollmentToken: String?
    private var enrollmentUsername = ""
    /// The authenticator being set up (nil until the server answered).
    private(set) var enrollment: TotpEnrollment?
    private(set) var recoveryCodes: [String] = []
    private var enrolledUser: User?
    /// The PIN screen covers the app.
    private(set) var locked = false {
        didSet {
            if locked, !oldValue { lockCount += 1 }
            if locked != oldValue {
                defaults.set(locked, forKey: Self.lockedKey)
                CallCenter.shared.lockChanged(locked)
                // The question of the lock screen goes with it.
                if !locked, leavingLocked != nil { answerLeaving(.stay) }
            }
        }
    }
    /// How many times the app was locked: a late answer to an unlock unlocks only the lock screen its PIN was typed for.
    private var lockCount = 0
    /// How many times the user unlocked (PIN or Face ID): a return that is still waiting for the server does not lock
    /// again what was unlocked meanwhile.
    @ObservationIgnored private var unlocks = 0
    private(set) var lockSettings: LockSettings?
    /// The mail opened on the kept session because the server could not be reached: it is checked once it can.
    private var unconfirmed = false
    /// Réglages › Verrouillage › Masquer le contenu des widgets: the agenda widgets then show no event. Off by
    /// default, PIN or not: iOS hides the lock screen's widgets while the phone is locked when the user asks it to,
    /// and that choice is the user's.
    private(set) var widgetsHideContent = false

    private let defaults: UserDefaults
    private let store: any CredentialStore
    /// Waiting for the phone's first unlock.
    @ObservationIgnored private var unlockObservers: [any NSObjectProtocol] = []

    init(defaults: UserDefaults = .standard, store: any CredentialStore = AppModel.keychainStore()) {
        self.defaults = defaults
        self.store = store
        widgetsHideContent = WidgetPrivacy.hidesContent(in: defaults)
        if ProcessInfo.processInfo.arguments.contains("-reset") {
            // The tab and the mail view of the last run too: a test that ended on the Agenda, or on another account or
            // folder, must not start the next one there.
            for key in [Self.serverKey, Self.refreshedKey, Self.leftKey, Self.lockedKey, "startTab"] { defaults.removeObject(forKey: key) }
            AccountTraces.forget(in: defaults)
            store.save(nil)
            Self.forgetLocalMail()
            KeptMoves.purge(root: KeptMoves.root)
            WidgetFeed.shared.clear()
            PhoneContacts.forget()
            ShareInbox.shared.signedOut(forget: true)
        }
        OfflineKeep.refused = { [weak self] in self?.sessionEnded() }
        Connectivity.shared.onReconnect { [weak self] in
            guard let self else { return }
            Task {
                await self.confirmSession()
                await self.resumeMoves()
            }
        }
        startWhenReadable()
    }

    /// Before the phone is unlocked for the first time after a restart (iOS can start the app for a push), neither the session
    /// nor the settings can be read: that is not being signed out. The launch goes on once they can be.
    private func startWhenReadable() {
        guard (store as? KeychainCredentialStore)?.isLocked == true else { return start() }
        screen = .launching
        for name in [UIApplication.protectedDataDidBecomeAvailableNotification, UIApplication.didBecomeActiveNotification] {
            unlockObservers.append(
                NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                    MainActor.assumeIsolated { self?.startIfReadable() }
                })
        }
        // Unlocked while the observers were put in place.
        startIfReadable()
    }

    private func startIfReadable() {
        guard !unlockObservers.isEmpty, (store as? KeychainCredentialStore)?.isLocked != true else { return }
        for observer in unlockObservers { NotificationCenter.default.removeObserver(observer) }
        unlockObservers = []
        screen = .server
        start()
    }

    private func start() {
        widgetsHideContent = WidgetPrivacy.hidesContent(in: defaults)
        // The token of an earlier version goes to the Keychain group the share extension reads; it stays where it is, and
        // works, whenever that fails.
        (store as? KeychainCredentialStore)?.migrate()
        // Also erases the shares that are too old, whoever is signed in.
        let shares = ShareInbox.shared
        guard let saved = defaults.url(forKey: Self.serverKey) else {
            Self.forgetLocalMail()
            PhoneContacts.keeper.settle(owner: nil)
            return shares.signedOut(forget: false)
        }
        let client = PlimailClient(serverURL: saved, store: store)
        self.client = client
        guard client.hasCredential else {
            // Only when the token is truly gone: a Keychain that cannot be read now (not unlocked yet, a failed read) is not
            // a sign-out, and nothing kept on the phone goes for it.
            if (store as? KeychainCredentialStore)?.isAbsent ?? true {
                // Also what a session refused in the background, without a screen, left.
                Self.forgetLocalMail()
                AccountTraces.forget(in: defaults)
                PhoneContacts.keeper.settle(owner: nil)
                PushCenter.shared.disable(client: nil)
            }
            return shares.signedOut(forget: false)
        }
        // The copies of the last run: a decrypted file, an attachment, a voice note. None is open at a launch.
        AttachmentFile.removeCopies(in: FileManager.default.temporaryDirectory)
        screen = .launching
        Task { await resume(client) }
    }

    /// What this phone keeps of a session that is over: the PIN's verifier, the mail kept and opened, the messages being written, the copies of files made
    /// to open them. Not the credential (the caller knows whether it is gone), nor the events being moved (`KeptMoves`): a refused
    /// session leaves them for the same person.
    nonisolated static func forgetLocalMail() {
        pinVerifier.forget()
        biometryGuard.forget()
        MailCache.purge(root: MailCache.root)
        LocalDraftStore.purge(root: LocalDraftStore.root)
        AttachmentFile.removeCopies(in: FileManager.default.temporaryDirectory)
    }

    /// The credential of this phone (SessionVault says where it lives).
    nonisolated static func keychainStore() -> KeychainCredentialStore {
        KeychainCredentialStore(
            account: "credential", sharedGroup: SharedSessionItem.group, server: { UserDefaults.standard.url(forKey: serverKey) })
    }

    var serverHost: String { client?.serverURL.host() ?? "" }

    /// The saved server with the saved credential, as a launch reads them: for a notification's action when the app
    /// was started in the background for it.
    static func savedClient() -> PlimailClient? {
        UserDefaults.standard.url(forKey: serverKey).map {
            PlimailClient(serverURL: $0, store: keychainStore())
        }
    }

    /// The server as the user would type it, to fill the server field again.
    var savedAddress: String {
        guard let url = client?.serverURL else { return "" }
        return url.scheme == "https" ? url.absoluteString.replacingOccurrences(of: "https://", with: "") : url.absoluteString
    }

    /// What the server records for this device ("iPhone de Alex").
    static var deviceName: String {
        let name = UIDevice.current.name.trimmingCharacters(in: .whitespacesAndNewlines)
        return String((name.isEmpty ? "iPhone" : name).prefix(100))
    }

    private func resume(_ client: PlimailClient) async {
        // A kept session that the lock covers is shown at once, behind the PIN or Face ID, without waiting for the server
        // (which may take 30 seconds to say it cannot be reached); the server confirms it afterwards.
        if let kept = MailCache.session(root: MailCache.root), kept.serverURL == client.serverURL,
            LockOnReturn.coversAtLaunch(kept: kept.lock, away: launchAway())
        {
            lockSettings = kept.lock
            locked = true
            unconfirmed = true
            screen = .mail(kept.user)
            await confirmSession()
            // The server no longer asks for a PIN (removed on the web): nothing is left to unlock.
            if !unconfirmed, locked, lockSettings?.hasPin != true { locked = false }
            return
        }
        // Asked alongside the user: the mail opens a round trip sooner. Both go on if the launch does not wait for them.
        let lock = Task<LockSettings?, any Error> { try? await client.lockSettings() }
        let userRequest = Task { try await client.currentUser() }
        let kept = MailCache.session(root: MailCache.root).flatMap { $0.serverURL == client.serverURL ? $0 : nil }
        // With a kept session the mail opens within the bound (specs/mobile-offline.md), on a Wi-Fi that answers nothing as
        // on no network at all; the server confirms later.
        let answer: Result<User, any Error>? =
            kept == nil ? await userRequest.result : await Bounded.answer(of: userRequest, within: Self.launchWait)
        // The lock settings come with the user, or the launch opens on the kept ones: never on none, which would open an
        // account with a PIN unlocked.
        var settings: LockSettings?
        var settled = answer
        if case .success? = answer {
            if kept == nil {
                settings = (try? await lock.value) ?? nil
                // Not read: the waiting screen stays until it is, rather than a mail opened without its PIN.
                if settings == nil {
                    do { settings = try await LockOnReturn.known { try await client.lockSettings() } } catch { settled = .failure(error) }
                }
            } else if case .success(let found)? = await Bounded.answer(of: lock, within: .seconds(1)) {
                settings = found
            } else {
                settled = nil
            }
        }
        switch settled {
        case .success(let user)?:
            KeptMoves.keepOnly(root: KeptMoves.root, server: client.serverURL, userId: user.id)
            if let settings { lockSettings = settings }
            // Coming back to a closed app counts as coming back: the time away is the time it was closed.
            let away = launchAway()
            locked = lockSettings?.locks(after: away) ?? false
            forgetKeysIfLocked()
            screen = .mail(user)
            rememberSession()
            await refreshIfDue()
            refreshWidgets()
            refreshPhoneContacts()
            Task { await PushCenter.shared.enable(client: client) }
        case .failure(PlimailError.unauthorized)?:
            sessionEnded()
        case .failure?, nil:
            // No network, or no answer: the mail this phone kept, behind the lock the account had last.
            guard let kept else {
                screen = .server
                return
            }
            lockSettings = kept.lock
            let away = launchAway()
            locked = kept.lock.locks(after: away)
            unconfirmed = true
            screen = .mail(kept.user)
            if settled == nil {
                Self.serverUnanswered = true
                // Still waiting: the server's answer, when it comes, confirms the session or ends it.
                Task { await finishLaunch(client, request: userRequest, lock: lock) }
            }
        }
    }

    /// How long a launch waits for the server before it opens on the kept session: 2 seconds, whatever the network does (the rule says 3, the screens that follow take the rest).
    static let launchWait: Duration = .seconds(2)

    /// The launch gave up waiting for the server: the screens that hold a kept copy do not wait for it either, until it
    /// answers.
    static private(set) var serverUnanswered = false

    /// The server answered after the launch had opened on the kept session.
    private func finishLaunch(
        _ client: PlimailClient, request: Task<User, any Error>, lock: Task<LockSettings?, any Error>
    ) async {
        let result = await request.result
        guard client === self.client, unconfirmed, case .mail = screen else { return }
        switch result {
        case .success:
            unconfirmed = false
            Self.serverUnanswered = false
            if let settings = (try? await lock.value) ?? nil, case .mail = screen {
                lockSettings = settings
                rememberSession()
            }
            await refreshIfDue()
            refreshWidgets()
            refreshPhoneContacts()
            Task { await PushCenter.shared.enable(client: client) }
        case .failure(PlimailError.unauthorized):
            sessionEnded()
        case .failure:
            // Still out of reach: the next reconnection or return tries again.
            break
        }
    }

    /// Back online after opening on the kept session: the server checks it as a launch would.
    private func confirmSession() async {
        guard unconfirmed, let client, case .mail = screen else { return }
        do {
            _ = try await client.currentUser()
            unconfirmed = false
            Self.serverUnanswered = false
            await loadLock()
            await refreshIfDue()
            refreshWidgets()
            refreshPhoneContacts()
            Task { await PushCenter.shared.enable(client: client) }
        } catch PlimailError.unauthorized {
            sessionEnded()
        } catch {
            // Still out of reach: the next reconnection or return tries again.
        }
    }

    /// The server closed the live updates because the session is over for it (signed out from another device): asked at once,
    /// instead of at the next screen that reads something. Only its own refusal ends the session here, as for any other call:
    /// no answer, or a captive Wi-Fi's page, changes nothing.
    func checkRefusedSession() async {
        guard let client, case .mail = screen else { return }
        do {
            _ = try await client.currentUser()
        } catch PlimailError.unauthorized {
            guard client === self.client, case .mail = screen else { return }
            sessionEnded()
        } catch {}
    }

    /// Who is signed in where, with the lock to apply: what a launch without a network opens on. Not kept until
    /// the lock is known, so that the kept mail never opens without the account's PIN.
    private func rememberSession() {
        guard case .mail(let user) = screen, let client, let lockSettings else { return }
        MailCache.saveSession(MailCache.Session(serverURL: client.serverURL, user: user, lock: lockSettings), root: MailCache.root)
    }

    /// The credentials form: the server is only contacted when it is submitted.
    func showCredentials() {
        errorMessage = nil
        screen = .signIn
    }

    // MARK: A server without encryption

    /// The server of the sign-in under way, when it is reached without encryption: the user is asked before anything is sent.
    private(set) var unencryptedServer: String?
    @ObservationIgnored private var unencryptedAnswer: CheckedContinuation<Bool, Never>?

    private func confirmUnencrypted(_ url: URL) async -> Bool {
        guard ServerAddress.isUnencrypted(url) else { return true }
        answerUnencrypted(false)
        return await withCheckedContinuation { answer in
            unencryptedAnswer = answer
            unencryptedServer = url.host() ?? url.absoluteString
        }
    }

    func answerUnencrypted(_ goOn: Bool) {
        unencryptedServer = nil
        unencryptedAnswer?.resume(returning: goOn)
        unencryptedAnswer = nil
    }

    // MARK: Password sign-in

    /// The server the user typed (checked and probed here, as the server step used to), then the password.
    func signIn(address: String, username: String, password: String) async {
        await run {
            let url = try ServerAddress.parse(address)
            guard await confirmUnencrypted(url) else { return }
            try await PlimailClient.probe(url)
            let client = PlimailClient(serverURL: url, store: store)
            defaults.set(url, forKey: Self.serverKey)
            self.client = client
            switch try await client.deviceLogin(username: username, password: password, deviceName: Self.deviceName) {
            case .signedIn(let user):
                await signedIn(user)
            case .totpRequired(let challenge):
                self.challenge = challenge
                codeHint = nil
                screen = .totp
            case .emailCodeRequired(let challenge, let hint):
                self.challenge = challenge
                codeHint = hint
                screen = .totp
            case .enrollmentRequired(let token):
                enrollmentToken = token
                enrollmentUsername = username
                enrollment = nil
                screen = .enrollment
            case .enrollmentRequiredOnWeb:
                errorMessage = String(localized: "Activez la double authentification depuis le site web.")
            }
        }
    }

    func verify(code: String) async {
        guard let client, let challenge else { return }
        await run { await signedIn(try await client.verifyDeviceCode(challenge: challenge, code: code)) }
    }

    func cancelTOTP() {
        challenge = nil
        codeHint = nil
        errorMessage = nil
        screen = .signIn
    }

    // MARK: Enrolling the required second factor

    /// Asks for a secret (the enrolment screen shows it); a second call replaces the first one.
    func beginEnrollment() async {
        guard let client, let enrollmentToken, enrollment == nil else { return }
        await run { enrollment = try await client.enrollmentSetup(token: enrollmentToken, username: enrollmentUsername) }
    }

    /// The first code of the new authenticator: it turns 2FA on and signs this device in, then the recovery codes
    /// are shown, once, before the mail opens.
    func enable(code: String) async {
        guard let client, let enrollmentToken else { return }
        await run {
            do {
                let enrolled = try await client.enrollmentEnable(token: enrollmentToken, code: code)
                recoveryCodes = enrolled.recoveryCodes
                enrolledUser = enrolled.user
                self.enrollmentToken = nil
                enrollment = nil
                screen = .recoveryCodes
            } catch PlimailError.rejected(let reason, _) where reason == "invalidCode" {
                errorMessage = String(localized: "Code incorrect. Vérifiez l'heure de votre téléphone et réessayez.")
            } catch PlimailError.rejected(let reason, _) where reason == "expired" || reason == "tooManyRequests" {
                // The token is over: only the password gets a new one.
                let tooMany = reason == "tooManyRequests"
                cancelEnrollment()
                errorMessage = tooMany
                    ? String(localized: "Trop de tentatives. Reconnectez-vous dans quelques minutes.")
                    : String(localized: "La session a expiré. Reconnectez-vous.")
            }
        }
    }

    /// "Je les ai notés": the mail opens.
    func acknowledgeRecoveryCodes() async {
        guard let user = enrolledUser else { return }
        recoveryCodes = []
        enrolledUser = nil
        await signedIn(user)
    }

    func cancelEnrollment() {
        enrollmentToken = nil
        enrollment = nil
        errorMessage = nil
        screen = .signIn
    }

    /// Back to the welcome screen.
    func backToWelcome() {
        errorMessage = nil
        screen = .server
    }

    // MARK: QR pairing (flow A)

    /// Signs this phone in with the pairing code of a browser's QR: the server is the QR's, the browser confirms.
    func pair(with payload: QrPayload) async {
        guard case .pair(let server, let code) = payload else { return }
        await run {
            guard await confirmUnencrypted(server) else { return }
            try await PlimailClient.probe(server)
            let client = PlimailClient(serverURL: server, store: store)
            pairing = try await client.claimPairing(code: code, deviceName: Self.deviceName)
            defaults.set(server, forKey: Self.serverKey)
            self.client = client
            screen = .pairing
        }
        await waitForPairing()
    }

    /// Asks for the token until the computer confirms, refuses, or the code runs out.
    private func waitForPairing() async {
        while screen == .pairing, let client, let claim = pairing {
            do {
                switch try await client.exchangePairing(claim) {
                case .completed(let user):
                    pairing = nil
                    await signedIn(user)
                case .waiting:
                    continue
                }
            } catch is CancellationError {
                return
            } catch let error as URLError where error.code == .timedOut || error.code == .networkConnectionLost {
                // A long poll cut on the way: ask again.
                try? await Task.sleep(for: .seconds(1))
            } catch {
                guard screen == .pairing else { return }
                pairing = nil
                screen = .server
                errorMessage = Self.pairingMessage(for: error)
            }
        }
    }

    func cancelPairing() {
        pairing = nil
        errorMessage = nil
        screen = .server
    }

    static func pairingMessage(for error: any Error) -> String {
        switch error {
        case PlimailError.rejected(let code, _) where code == "denied":
            String(localized: "La connexion a été refusée sur l'ordinateur.")
        case PlimailError.rejected(let code, _) where code == "expired":
            String(localized: "Ce QR code a expiré ou a déjà servi. Affichez-en un nouveau sur l'ordinateur.")
        case PlimailError.rejected(let code, _) where code == "too_many_devices":
            String(localized: "Trop d'appareils sont connectés. Déconnectez-en un dans Plimail sur ordinateur.")
        case PlimailError.rejected(let code, _) where code == "tooManyRequests":
            String(localized: "Trop de tentatives. Réessayez dans quelques minutes.")
        case is URLError:
            String(localized: "Le serveur ne répond pas. Vérifiez la connexion.")
        default:
            String(localized: "L'appairage a échoué. Recommencez depuis l'ordinateur.")
        }
    }

    // MARK: Signed in

    private func signedIn(_ user: User) async {
        // The PIN's verifier of whoever was here before is not this user's: the next unlock the server accepts makes theirs.
        Self.pinVerifier.forget()
        Self.biometryGuard.forget()
        // Someone else's kept mail, or another server's, goes before this user's is kept.
        let kept = MailCache.session(root: MailCache.root)
        AccountTraces.signedIn(user, server: client?.serverURL, after: kept, in: defaults)
        if let kept, kept.user.id != user.id || kept.serverURL != client?.serverURL {
            MailCache.purge(root: MailCache.root)
            LocalDraftStore.purge(root: LocalDraftStore.root)
        }
        if let client { KeptMoves.keepOnly(root: KeptMoves.root, server: client.serverURL, userId: user.id) }
        // The lock of the account before is not this one's.
        lockSettings = nil
        challenge = nil
        codeHint = nil
        defaults.set(Date.now, forKey: Self.refreshedKey)
        defaults.removeObject(forKey: Self.leftKey)
        locked = false
        screen = .mail(user)
        await loadLock()
        refreshWidgets(force: true)
        refreshPhoneContacts()
        // In the background: the APNs answer must not hold up the mail.
        if let client { Task { await PushCenter.shared.signedIn(client: client) } }
    }

    /// Whether the app is not in the background (a launch iOS makes for a background task is).
    var onScreen: () -> Bool = { UIApplication.shared.applicationState != .background }

    /// A new device token once a day (single flight in the client); a failed refresh keeps the old one.
    func refreshIfDue() async {
        guard let client else { return }
        // Only the app on screen renews the token: a launch iOS makes in the background (a silent push, a background refresh)
        // never does, so a forgotten phone loses its access when the token runs out, whatever it downloads. The renewal
        // is made when the app next comes to the screen (`didReturn`).
        guard onScreen() else { return }
        if let last = defaults.object(forKey: Self.refreshedKey) as? Date,
            Date.now.timeIntervalSince(last) < Self.refreshInterval
        {
            return
        }
        do {
            if try await client.refreshDeviceToken() != nil { defaults.set(Date.now, forKey: Self.refreshedKey) }
        } catch PlimailError.unauthorized {
            sessionEnded()
        } catch {
            // Offline or refused for now: the token still works, the next return tries again.
        }
    }

    // MARK: Lock

    func loadLock() async {
        guard let client, let settings = try? await client.lockSettings() else { return }
        // Signed out, or somebody else, while the server answered.
        guard case .mail = screen, client === self.client, client.hasCredential else { return }
        lockSettings = settings
        // No PIN any more (removed on the web): nothing to check offline.
        if !settings.hasPin {
            Self.pinVerifier.forget()
            Self.biometryGuard.forget()
        } else if !locked {
            Self.biometryGuard.learn(Biometry.state())
        }
        rememberSession()
    }

    /// The app leaves the screen: the time away counts from now.
    func didLeave() {
        guard case .mail = screen else { return }
        if LockOnReturn.recordsDeparture(locked: locked) {
            defaults.set(try? JSONEncoder().encode(Departure()), forKey: Self.leftKey)
        }
        // What was changed in the agenda reaches the widgets.
        refreshWidgets(force: true)
    }

    /// The app is back: the PIN when it was away long enough, then a token refresh when one is due.
    func didReturn() async {
        guard case .mail = screen else { return SecrecyCover.shared.lift() }
        // The lock the account had last applies at once: the mail does not show while the server is asked (up to
        // the request's timeout on a bad network). The server's answer then applies too.
        let left = departure()
        let unlocksAtReturn = unlocks
        lockIfAway(since: left, unlockedSinceReturn: false)
        // Locked, the cover goes once the lock's own window is up (LockWindow).
        if !locked { SecrecyCover.shared.lift() }
        CallCenter.shared.appReturned(locked: locked)
        await confirmSession()
        await loadLock()
        // The server's lock settings may be stricter: they apply if nothing was unlocked while it was asked.
        lockIfAway(since: left, unlockedSinceReturn: unlocks != unlocksAtReturn)
        // Left again while the server was asked: that departure is the next return's to count.
        if departure() == left { defaults.removeObject(forKey: Self.leftKey) }
        await refreshIfDue()
        refreshWidgets()
        refreshPhoneContacts()
        if case .mail = screen, !unconfirmed, let client { Task { await PushCenter.shared.renewIfDue(client: client) } }
    }

    // MARK: Widgets

    /// Réglages › Verrouillage › Masquer le contenu des widgets.
    func setWidgetsHideContent(_ hides: Bool) {
        guard hides != widgetsHideContent else { return }
        widgetsHideContent = hides
        WidgetPrivacy.setHidesContent(hides, in: defaults)
        // The widgets follow at once, then their snapshot is read again with or without the content.
        WidgetFeed.shared.hidesContentChanged(hides)
        refreshWidgets(force: true)
    }

    /// Writes the widgets' snapshot from the server (WidgetFeed), once signed in and online.
    func refreshWidgets(force: Bool = false) {
        guard case .mail = screen, !unconfirmed, let client else { return }
        WidgetFeed.shared.refresh(client: client, hidesContent: widgetsHideContent, force: force)
    }

    // MARK: Contacts in the phone

    /// Who the contacts shown in the phone belong to.
    var phoneContactsOwner: String? {
        guard case .mail(let user) = screen, let client else { return nil }
        return PhoneContacts.owner(server: client.serverURL, userId: user.id)
    }

    /// Réglages › Contacts › Afficher mes contacts dans le téléphone: brings the phone up to date when it is on.
    func refreshPhoneContacts(force: Bool = false) {
        guard case .mail(let user) = screen, !unconfirmed, let client else { return }
        PhoneContacts.refresh(client: client, user: user, force: force)
    }

    /// The departure kept on this device, or nil when the app has not left the screen since it was last back.
    /// The time away a launch counts: infinite when the app was covered when it closed (LockOnReturn.awayAtLaunch).
    private func launchAway() -> TimeInterval {
        LockOnReturn.awayAtLaunch(departure: departure(), lockedWhenClosed: defaults.bool(forKey: Self.lockedKey))
    }

    private func departure() -> Departure? {
        defaults.data(forKey: Self.leftKey).flatMap { try? JSONDecoder().decode(Departure.self, from: $0) }
    }

    private func lockIfAway(since left: Departure?, unlockedSinceReturn: Bool) {
        guard
            LockOnReturn.shouldLock(
                settings: lockSettings, away: left?.away(), locked: locked, unlockedSinceReturn: unlockedSinceReturn)
        else { return }
        locked = true
        forgetKeysIfLocked()
    }

    /// The OpenPGP keys opened on this phone do not outlive the lock.
    private func forgetKeysIfLocked() {
        if locked { PGPSession.shared.forgetAll() }
    }

    /// The verifier of the account's PIN this phone keeps, for a server that cannot be reached (PinVerifier).
    nonisolated static let pinVerifier = PinVerifier(store: KeychainSecretStore())
    /// The faces and fingers that open the app: those of the last accepted PIN (BiometryGuard).
    nonisolated static let biometryGuard = BiometryGuard(store: KeychainSecretStore(service: "plimail.biometry", account: "state"))

    /// The account's PIN, checked by the server (five wrong ones sign this device out). When the server does not answer
    /// and an unlock it accepted earlier left a verifier on this phone, the phone checks it itself; a server that answers
    /// always decides.
    func unlock(pin: String) async -> UnlockResult? {
        guard let client else { return nil }
        let verifier = Self.pinVerifier
        let lockAtEntry = lockCount
        let request = Task { try await client.unlock(pin: pin) }
        let answer: Result<UnlockResult, any Error>? =
            verifier.isEnrolled ? await Bounded.answer(of: request, within: Self.launchWait) : await request.result
        switch answer {
        case .success(let result)?:
            return await serverAnswered(result, pin: pin, verifier: verifier, lockAtEntry: lockAtEntry)
        case .failure(let error)? where PlimailClient.networkError(error) == nil:
            errorMessage = failure(error)
            return nil
        case .failure(let error)?:
            return await unlockOffline(pin: pin, verifier: verifier, error: error, late: nil, lockAtEntry: lockAtEntry)
        case nil:
            // Too slow: the phone's own check serves, and the server, if it answers after all, still decides.
            return await unlockOffline(pin: pin, verifier: verifier, error: nil, late: request, lockAtEntry: lockAtEntry)
        }
    }

    /// The server's answer to an unlock, on time or late.
    private func serverAnswered(
        _ result: UnlockResult, pin: String, verifier: PinVerifier, lockAtEntry: Int
    ) async -> UnlockResult {
        switch result {
        case .unlocked:
            // Only the lock screen this PIN was typed for: one that came after (left and back with an immediate lock, while the
            // request lasted) stays. The verifier is written again in every case.
            if lockCount == lockAtEntry {
                locked = false
                unlocks += 1
            }
            pinAccepted(pin)
            // A PIN set before the server counted its digits: the server learns its length from this unlock.
            if var settings = lockSettings, settings.pinLength == nil, (4...6).contains(pin.count) {
                settings.pinLength = pin.count
                lockSettings = settings
                rememberSession()
            }
        case .signedOut: sessionEnded()
        case .wrongPin:
            // The server's refusal counts on the phone too: the tries of both add up.
            verifier.recordServerRefusal()
        }
        return result
    }

    /// The server accepted this PIN (an unlock, a PIN set or changed): its verifier replaces the old one, the slow hash off
    /// the main thread. A sign-out between the two voids it (the ticket is taken now).
    func pinAccepted(_ pin: String) {
        Self.biometryGuard.trust(Biometry.state())
        let verifier = Self.pinVerifier
        let ticket = verifier.ticket()
        Task.detached(priority: .utility) { verifier.enroll(pin: pin, since: ticket) }
    }

    /// The PIN was removed: nothing to check offline any more, whatever happens to the refresh after it.
    func pinRemoved() {
        Self.pinVerifier.forget()
        Self.biometryGuard.forget()
    }

    /// The server cannot be reached: the verifier decides. The slow hash runs off the main thread.
    private func unlockOffline(
        pin: String, verifier: PinVerifier, error: (any Error)?, late: Task<UnlockResult, any Error>?, lockAtEntry: Int
    ) async -> UnlockResult? {
        switch await Task.detached(priority: .userInitiated, operation: { verifier.check(pin: pin) }).value {
        case .accepted:
            Self.biometryGuard.trust(Biometry.state())
            locked = false
            unlocks += 1
            if let late { whenServerAnswersLate(late, pin: pin, verifier: verifier, openedOnTheVerifier: true, lockAtEntry: lockAtEntry) }
            return .unlocked
        case .wrong:
            if let late { whenServerAnswersLate(late, pin: pin, verifier: verifier, openedOnTheVerifier: false, lockAtEntry: lockAtEntry) }
            return .wrongPin
        case .eraseNow:
            // The fifth wrong one, as the server counts it: signed out, and the kept mail erased.
            sessionEnded()
            return .signedOut
        case .unavailable:
            errorMessage = error.flatMap { failure($0) }
            return nil
        }
    }

    /// A server that answers decides, even late: a refused PIN locks the app again, a sign-out ends the session, an accepted
    /// one writes the verifier again. Not waited for: the app is already open.
    private func whenServerAnswersLate(
        _ request: Task<UnlockResult, any Error>, pin: String, verifier: PinVerifier, openedOnTheVerifier: Bool, lockAtEntry: Int
    ) {
        Task { [weak self] in
            guard let result = try? await request.value, let self else { return }
            switch result {
            case .wrongPin:
                // The phone opened on a PIN the server refuses (changed on the web): locked again, until the right one.
                guard openedOnTheVerifier else { return }
                verifier.forget()
                Self.biometryGuard.distrust()
                locked = true
            case .signedOut:
                sessionEnded()
            case .unlocked:
                _ = await serverAnswered(.unlocked, pin: pin, verifier: verifier, lockAtEntry: lockAtEntry)
            }
        }
    }

    /// Face ID or Touch ID, on this device only.
    func unlockWithBiometrics() {
        locked = false
        unlocks += 1
        // The owner: the wrong PINs of the past months do not add up to an erasure.
        Self.biometryGuard.learn(Biometry.state())
        let verifier = Self.pinVerifier
        Task.detached(priority: .utility) { verifier.clearCount() }
    }

    /// What the mail's screen still has to send before a sign-out (MainView sets it).
    @ObservationIgnored var finishPending: (@MainActor () async -> Void)?

    func signOut() async {
        let client = self.client
        MenuPresenter.shared.dismiss()
        await finishPending?()
        guard await movesLetGo() else { return }
        // Signed out meanwhile, or somebody else: there is nothing left to end.
        guard client === self.client, case .mail = screen else { return }
        KeptMoves.purge(root: KeptMoves.root)
        CallCenter.shared.endForSignOut()
        PGPSession.shared.forgetAll()
        await PushCenter.shared.disable(client: client).value
        await client?.logout()
        // The server can be slow, and refuse the session meanwhile: whoever signed in since is not the one who leaves.
        guard client === self.client else { return }
        leave(forgetShares: true)
    }

    // MARK: Events being moved

    /// Those of the mail's screen (MainView sets it).
    @ObservationIgnored weak var moves: KeptMoves?

    /// Ends the moves that an end of the app, a closed form or a lost network left, once nothing covers the app.
    func resumeMoves() async {
        guard let moves, let client, isOpen(for: client), onScreen() else { return }
        await moves.resume { [weak self] in self?.isOpen(for: client) ?? false }
    }

    /// The person of `client` is signed in, and the app is not locked.
    private func isOpen(for client: PlimailClient) -> Bool {
        guard case .mail = screen, client === self.client else { return false }
        return !locked && client.hasCredential
    }

    private enum Leaving { case stay, retry, leave }
    /// What the lock screen asks before a sign-out: its window is over that of the themed questions.
    private(set) var leavingLocked: String?
    @ObservationIgnored private var leavingAnswer: CheckedContinuation<Leaving, Never>?

    func leaveFromLock(_ leaves: Bool) { answerLeaving(leaves ? .leave : .stay) }

    private func answerLeaving(_ answer: Leaving) {
        leavingLocked = nil
        leavingAnswer?.resume(returning: answer)
        leavingAnswer = nil
    }

    /// Whether the sign-out goes on: no event is in no calendar, or the person accepts to lose it. A locked app sends nothing and
    /// shows no title.
    private func movesLetGo() async -> Bool {
        guard let moves, let client else { return true }
        while true {
            if !locked { await moves.finish { [weak self] in self?.isOpen(for: client) ?? false } }
            // Ended by the server meanwhile: they are kept for the same person.
            guard case .mail = screen, client === self.client else { return false }
            let left = moves.left()
            if left.isEmpty { return true }
            switch await askLeaving(KeptMove.leavingText(left, isLocked: locked)) {
            case .stay: return false
            case .leave: return true
            case .retry: continue
            }
        }
    }

    private func askLeaving(_ text: String) async -> Leaving {
        answerLeaving(.stay)
        return await withCheckedContinuation { answer in
            leavingAnswer = answer
            if locked {
                leavingLocked = text
                return
            }
            let retry = MenuAction(title: KeptMove.retry.text, identifier: "retryMoves") { [weak self] in self?.answerLeaving(.retry) }
            let leave = MenuAction(title: KeptMove.leaveAnyway.text, role: .destructive, identifier: "signOutAnyway") { [weak self] in
                self?.answerLeaving(.leave)
            }
            MenuPresenter.shared.present(
                .sheet(title: nil, message: text, cancel: nil), sections: [MenuSection([retry, leave])],
                onDismiss: { [weak self] in self?.answerLeaving(.stay) })
            // No window to ask in.
            if MenuPresenter.shared.shown == nil { answerLeaving(.stay) }
        }
    }

    /// A refused session sends the user back to sign in. The instance drops the push install with the sign-in;
    /// the relay and the keys are this phone's to forget.
    func sessionEnded() {
        // Said again by a request that ended late: nobody is signed in, and a link may already wait for the next sign-in.
        switch screen {
        case .launching, .mail: break
        default: return
        }
        CallCenter.shared.endForSignOut()
        PGPSession.shared.forgetAll()
        PushCenter.shared.disable(client: nil)
        store.endSession()
        leave(forgetShares: false)
    }

    /// The end of every session: nothing of its person stays on the phone, on the screen or waiting to open.
    private func leave(forgetShares: Bool) {
        finishPending = nil
        answerLeaving(.stay)
        moves = nil
        Self.forgetLocalMail()
        AccountTraces.forget(in: defaults)
        VoicePlayback.shared.forgetAll()
        AIAvailability.shared.reset()
        MailtoRoute.forgetWaiting()
        MenuPresenter.shared.dismiss()
        WidgetFeed.shared.clear()
        PhoneContacts.forget()
        ShareInbox.shared.signedOut(forget: forgetShares)
        lockSettings = nil
        unconfirmed = false
        locked = false
        screen = .server
        PushCenter.shared.forgetMeanwhile()
    }

    /// What a mail screen shows for a failed call, or nil: a refused session goes back to sign-in, and a
    /// cancelled call (the screen went away) says nothing.
    func failure(_ error: any Error) -> String? {
        if let network = PlimailClient.networkError(error) {
            if network.code == .cancelled { return nil }
            return Connectivity.isOffline(network)
                ? String(localized: "Vous êtes hors ligne. Réessayez une fois connecté.")
                : String(localized: "Le serveur ne répond pas. Vérifiez la connexion.")
        }
        switch error {
        case PlimailError.unauthorized:
            sessionEnded()
            return nil
        case is CancellationError:
            return nil
        case let refusal as ChatAPIError:
            return refusal.text
        case let file as FileFetchError:
            Log.network.error("\(file.logDescription, privacy: .public)")
            return file.text
        default:
            // The real error, never the user's data: its type and, for the client's, what it says it hit.
            Log.network.error(
                "refusé: \(String(describing: type(of: error)), privacy: .public) \(String(describing: error), privacy: .private)")
            return String(localized: "Le serveur a refusé la demande.")
        }
    }

    private func run(_ action: () async throws -> Void) async {
        busy = true
        errorMessage = nil
        defer { busy = false }
        do {
            try await action()
        } catch {
            errorMessage = screen == .server ? Self.pairingOrServerMessage(error) : Self.message(for: error, screen: screen)
        }
    }

    private static func pairingOrServerMessage(_ error: any Error) -> String {
        if case PlimailError.rejected = error { return pairingMessage(for: error) }
        return message(for: error, screen: .server)
    }

    static func message(for error: any Error, screen: Screen) -> String {
        switch error {
        case PlimailError.invalidServerAddress:
            return String(localized: "Cette adresse de serveur n'est pas valide.")
        case PlimailError.unauthorized:
            return screen == .totp
                ? String(localized: "Code incorrect.")
                : String(localized: "Identifiant ou mot de passe incorrect.")
        case PlimailError.rejected(let reason, _) where reason == "tooManyRequests":
            return String(localized: "Trop de tentatives. Réessayez dans quelques minutes.")
        case PlimailError.rejected(let reason, _) where reason == "code_not_sent":
            return String(localized: "Le code de connexion n'a pas pu être envoyé. Réessayez dans quelques minutes.")
        case PlimailError.rejected(let reason, _) where reason == "conflict" || reason == "too_many_devices":
            return String(localized: "Trop d'appareils sont connectés. Déconnectez-en un dans Plimail sur ordinateur.")
        case is URLError:
            return String(localized: "Le serveur ne répond pas. Vérifiez l'adresse et la connexion.")
        default:
            return String(localized: "Le serveur a refusé la demande.")
        }
    }
}
