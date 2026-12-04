import Foundation
import Observation
import PlimailKit

/// Where the app is in sign-in, and the client once there is a server.
@MainActor @Observable
final class AppModel {
    enum Screen: Equatable {
        case launching
        case server
        case signIn
        case totp
        case mail(User)
    }

    private static let serverKey = "serverURL"

    private(set) var screen: Screen = .server
    private(set) var client: PlimailClient?
    private(set) var busy = false
    var errorMessage: String?

    private let defaults: UserDefaults
    private let store: any CredentialStore

    init(defaults: UserDefaults = .standard, store: any CredentialStore = KeychainCredentialStore(account: "credential")) {
        self.defaults = defaults
        self.store = store
        if ProcessInfo.processInfo.arguments.contains("-reset") {
            defaults.removeObject(forKey: Self.serverKey)
            store.save(nil)
        }
        guard let saved = defaults.url(forKey: Self.serverKey) else { return }
        let client = PlimailClient(serverURL: saved, store: store)
        self.client = client
        guard client.hasCredential else { return }
        screen = .launching
        Task { await resume(client) }
    }

    var serverHost: String { client?.serverURL.host() ?? "" }

    /// The server as the user would type it, to fill the server field again.
    var savedAddress: String {
        guard let url = client?.serverURL else { return "" }
        return url.scheme == "https" ? url.absoluteString.replacingOccurrences(of: "https://", with: "") : url.absoluteString
    }

    private func resume(_ client: PlimailClient) async {
        do {
            screen = .mail(try await client.currentUser())
        } catch {
            screen = .server
        }
    }

    func connect(to address: String) async {
        await run {
            let url = try ServerAddress.parse(address)
            let client = PlimailClient(serverURL: url, store: store)
            try await client.probe()
            defaults.set(url, forKey: Self.serverKey)
            self.client = client
            screen = .signIn
        }
    }

    func signIn(username: String, password: String) async {
        guard let client else { return }
        await run {
            switch try await client.login(username: username, password: password) {
            case .signedIn(let user): screen = .mail(user)
            case .totpRequired: screen = .totp
            case .unsupportedChallenge:
                errorMessage = String(localized: "Terminez cette connexion dans Plimail sur ordinateur, puis réessayez.")
            }
        }
    }

    func verify(code: String) async {
        guard let client else { return }
        await run { screen = .mail(try await client.verifyTOTP(code: code)) }
    }

    func cancelTOTP() {
        store.save(nil)
        errorMessage = nil
        screen = .signIn
    }

    func backToServer() {
        errorMessage = nil
        screen = .server
    }

    func signOut() async {
        await client?.logout()
        screen = .server
    }

    /// A refused session sends the user back to sign in.
    func sessionEnded() {
        store.save(nil)
        screen = .server
    }

    /// What a mail screen shows for a failed call, or nil: a refused session goes back to sign-in, and a
    /// cancelled call (the screen went away) says nothing.
    func failure(_ error: any Error) -> String? {
        switch error {
        case PlimailError.unauthorized:
            sessionEnded()
            return nil
        case is CancellationError:
            return nil
        case let error as URLError where error.code == .cancelled:
            return nil
        case is URLError:
            return String(localized: "Le serveur ne répond pas. Vérifiez la connexion.")
        default:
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
            errorMessage = Self.message(for: error, screen: screen)
        }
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
        case is URLError:
            return String(localized: "Le serveur ne répond pas. Vérifiez l'adresse et la connexion.")
        default:
            return String(localized: "Le serveur a refusé la demande.")
        }
    }
}
