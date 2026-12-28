public import Foundation
internal import OpenAPIRuntime

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// Push for the native apps (specs/api/push.md): the instance never sees the APNs token. The app registers that
// token with the push relay, which answers a Web Push endpoint, then gives the instance the endpoint and its
// public keys; the instance encrypts each push for those keys and the relay forwards it still encrypted.

/// Where pushes go: the instance's VAPID key and the relay's origin. Both nil: push is not set up there.
public struct PushConfig: Sendable, Equatable {
    public var vapidPublicKey: String?
    public var relayURL: URL?

    public init(vapidPublicKey: String?, relayURL: URL?) {
        self.vapidPublicKey = vapidPublicKey
        self.relayURL = relayURL
    }

    public var isAvailable: Bool { vapidPublicKey != nil && relayURL != nil }
}

extension PlimailClient {
    /// The unread INBOX count over the enabled accounts, as the push badge counts it. Nil when any account's count
    /// is not known yet or a request fails: the caller then keeps a safe estimate rather than a wrong number.
    public func unreadInboxTotal() async -> Int? {
        guard let accounts = try? await accounts() else { return nil }
        // Every account at once: the badge is read again after each read and on each return to the app.
        return await withTaskGroup(of: Int?.self, returning: Int?.self) { group in
            for account in accounts {
                let id = account.id
                group.addTask {
                    guard let boxes = try? await self.mailboxes(accountId: id) else { return nil }
                    return boxes.first(where: { $0.role == .inbox })?.unreadCount
                }
            }
            var total = 0
            for await unread in group {
                guard let unread else {
                    group.cancelAll()
                    return nil
                }
                total += unread
            }
            return total
        }
    }
}

/// What the relay answered for this phone, kept to unregister later.
public struct RelayRegistration: Sendable, Codable, Equatable {
    public var endpoint: String
    public var token: String

    public init(endpoint: String, token: String) {
        self.endpoint = endpoint
        self.token = token
    }
}

/// The pushes this app can show beyond a new mail, declared at each registration: the instance sends an install only
/// these (it would otherwise show one it cannot read as "Nouveau message"), and each registration replaces the list.
public enum PushFeatures {
    public static let calendarReminder = "calendar_reminder"
    public static let chat = "chat"
    public static let supported = [calendarReminder, chat]
}

extension PlimailClient {
    public func pushConfig() async throws -> PushConfig {
        try await signedIn {
            switch try await client.pushConfig() {
            case .ok(let ok):
                let config = try ok.body.json
                return PushConfig(
                    vapidPublicKey: config.vapidPublicKey?.nilIfEmpty, relayURL: config.relayUrl.flatMap(URL.init(string:)))
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Gives the instance the relay's endpoint and this install's keys (base64url: the 65-byte uncompressed P-256
    /// public key and the 16-byte auth secret, and from iOS 26 the 1216-byte X-Wing public key of the post-quantum
    /// layer). Returns the install's id, to unregister it.
    public func registerPushDevice(
        endpoint: String, p256dh: String, auth: String, xwing: String? = nil, appVersion: String, locale: String,
        previews: Bool, features: [String] = PushFeatures.supported
    ) async throws -> String {
        let body = Components.Schemas.RegisterPushDeviceBody(
            platform: .ios, endpoint: endpoint, keys: .init(p256dh: p256dh, auth: auth, xwing: xwing),
            appVersion: appVersion, locale: locale, previews: previews, features: features)
        return try await signedIn {
            switch try await client.pushRegisterDevice(body: .json(body)) {
            case .ok(let ok): return try ok.body.json.device.id
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .badRequest(let r): throw PlimailError.rejected("badRequest", message: try? r.body.json.error)
            case .conflict(let r): throw PlimailError.rejected("conflict", message: try? r.body.json.error)
            case .serviceUnavailable(let r):
                throw PlimailError.rejected("serviceUnavailable", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Stops the pushes of an install. One already gone counts as done.
    public func unregisterPushDevice(id: String) async throws {
        try await signedIn {
            switch try await client.pushUnregisterDevice(path: .init(id: id)) {
            case .ok, .notFound: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }
}

/// The push relay's two calls for an app (`apps/push-relay`): register an APNs token, and forget it.
public struct PushRelay: Sendable {
    public let origin: URL
    let session: URLSession

    public init(origin: URL, session: URLSession = .shared) {
        self.origin = origin
        self.session = session
    }

    /// `apnsToken` in hex; `sandbox` for a development build (the APNs sandbox gateway); `bundleId` the app's own
    /// identifier, which the relay needs when it serves several apps (the token belongs to one of them).
    public func register(apnsToken: String, applicationServerKey: String, sandbox: Bool, bundleId: String? = nil) async throws
        -> RelayRegistration
    {
        var request = URLRequest(url: origin.appendingPathComponent("register"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var body: [String: Any] = [
            "platform": "apns", "deviceToken": apnsToken, "applicationServerKey": applicationServerKey, "sandbox": sandbox,
        ]
        if let bundleId, !bundleId.isEmpty { body["bundleId"] = bundleId }
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, response) = try await session.data(for: request)
        // The relay answers 201 Created; any 2xx is a registration.
        guard let status = (response as? HTTPURLResponse)?.statusCode, (200..<300).contains(status),
            let json = try JSONSerialization.jsonObject(with: data) as? [String: Any],
            let endpoint = json["endpoint"] as? String
        else {
            throw PlimailError.rejected("relay", message: String(data: data, encoding: .utf8))
        }
        // The token is the endpoint's last path segment (`/push/<token>`) when the answer leaves it out.
        let token = json["token"] as? String ?? URL(string: endpoint)?.lastPathComponent ?? ""
        return RelayRegistration(endpoint: endpoint, token: token)
    }

    /// Only this phone can prove the APNs token: the relay forgets the registration.
    public func unregister(_ registration: RelayRegistration, apnsToken: String) async throws {
        var request = URLRequest(url: origin.appendingPathComponent("register").appendingPathComponent(registration.token))
        request.httpMethod = "DELETE"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["deviceToken": apnsToken])
        _ = try await session.data(for: request)
    }
}
