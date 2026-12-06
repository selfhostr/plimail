import CryptoKit
import Foundation
import PlimailKit
import Security
import UIKit
import UserNotifications

/// Only for the APNs token, which SwiftUI has no hook for.
final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        PushCenter.shared.received(deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: any Error) {
        PushCenter.shared.received(nil)
    }
}

/// Registers this phone for push once signed in (specs/api/push.md): the instance's `push.config`, the
/// permission, the APNs token, the relay, then `push.registerDevice` with this install's keys. Nothing happens
/// on a server without a relay, nor without the `aps-environment` entitlement (Local.xcconfig, a paid Apple
/// account): iOS then refuses the token. The keys stay in the Keychain for the extension that will decrypt.
@MainActor
final class PushCenter {
    static let shared = PushCenter()

    private static let installKey = "pushInstallId"
    private static let relayKey = "pushRelay"
    private var waiting: CheckedContinuation<Data?, Never>?
    private let defaults = UserDefaults.standard

    /// What is needed to unregister from the relay later.
    private struct Saved: Codable {
        var origin: URL
        var registration: RelayRegistration
        var apnsToken: String
    }

    func received(_ token: Data?) {
        waiting?.resume(returning: token)
        waiting = nil
    }

    func enable(client: PlimailClient) async {
        // The server first: no permission asked where push cannot work.
        guard let config = try? await client.pushConfig(), config.isAvailable, let relayURL = config.relayURL,
            let vapidKey = config.vapidPublicKey
        else { return }
        let center = UNUserNotificationCenter.current()
        switch await center.notificationSettings().authorizationStatus {
        case .notDetermined:
            guard (try? await center.requestAuthorization(options: [.alert, .badge, .sound])) == true else { return }
        case .authorized, .provisional, .ephemeral:
            break
        default:
            return
        }
        guard let token = await apnsToken() else { return }
        let hex = token.map { String(format: "%02x", $0) }.joined()
        do {
            let keys = try PushKeys.loadOrCreate()
            #if DEBUG
            let sandbox = true
            #else
            let sandbox = false
            #endif
            let registration = try await PushRelay(origin: relayURL).register(
                apnsToken: hex, applicationServerKey: vapidKey, sandbox: sandbox)
            let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
            let id = try await client.registerPushDevice(
                endpoint: registration.endpoint, p256dh: keys.publicKey, auth: keys.authSecret, appVersion: version,
                locale: Locale.current.identifier(.bcp47), previews: false)
            defaults.set(id, forKey: Self.installKey)
            defaults.set(
                try JSONEncoder().encode(Saved(origin: relayURL, registration: registration, apnsToken: hex)),
                forKey: Self.relayKey)
        } catch {
            // Push is a convenience: the mail works without it, and the next sign-in tries again.
        }
    }

    /// On sign-out: the instance stops pushing to this install, then the relay forgets the APNs token.
    func disable(client: PlimailClient?) async {
        if let id = defaults.string(forKey: Self.installKey) { try? await client?.unregisterPushDevice(id: id) }
        if let data = defaults.data(forKey: Self.relayKey), let saved = try? JSONDecoder().decode(Saved.self, from: data) {
            try? await PushRelay(origin: saved.origin).unregister(saved.registration, apnsToken: saved.apnsToken)
        }
        defaults.removeObject(forKey: Self.installKey)
        defaults.removeObject(forKey: Self.relayKey)
    }

    private func apnsToken() async -> Data? {
        received(nil)
        return await withCheckedContinuation { continuation in
            waiting = continuation
            UIApplication.shared.registerForRemoteNotifications()
        }
    }
}

/// This install's Web Push keys (RFC 8291): a P-256 key pair and a 16-byte auth secret, made once and kept in the
/// Keychain. The instance encrypts for the public key; only this phone can decrypt.
enum PushKeys {
    private static let account = "push-keys"

    struct Public {
        /// The uncompressed public key (65 bytes), base64url.
        var publicKey: String
        var authSecret: String
    }

    static func loadOrCreate() throws -> Public {
        if let stored = read(), stored.count == 48,
            let key = try? P256.KeyAgreement.PrivateKey(rawRepresentation: stored.prefix(32))
        {
            return Public(
                publicKey: Pkce.base64url(key.publicKey.x963Representation), authSecret: Pkce.base64url(stored.suffix(16)))
        }
        let key = P256.KeyAgreement.PrivateKey()
        var secret = Data(count: 16)
        let status = secret.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 16, $0.baseAddress!) }
        guard status == errSecSuccess else { throw PlimailError.rejected("random", message: nil) }
        try write(key.rawRepresentation + secret)
        return Public(publicKey: Pkce.base64url(key.publicKey.x963Representation), authSecret: Pkce.base64url(secret))
    }

    private static func read() -> Data? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword, kSecAttrAccount as String: account,
            kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess else { return nil }
        return item as? Data
    }

    private static func write(_ data: Data) throws {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrAccount as String: account]
        SecItemDelete(query as CFDictionary)
        var item = query
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else {
            throw PlimailError.rejected("keychain", message: nil)
        }
    }
}
