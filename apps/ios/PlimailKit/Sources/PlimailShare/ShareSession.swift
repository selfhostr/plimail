public import Foundation

#if canImport(Security)
import Security
#endif

/// What signs the requests of a share: the server and one header. Its description says neither: it can end in a log.
public struct ShareSession: Equatable, Sendable, CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
    public let server: URL
    let header: String
    let value: String

    public init(server: URL, header: String, value: String) {
        self.server = server
        self.header = header
        self.value = value
    }

    public init(server: URL, token: String) { self.init(server: server, header: "Authorization", value: "Bearer " + token) }

    public var description: String { "ShareSession" }
    public var debugDescription: String { description }
    public var customMirror: Mirror { Mirror(self, children: []) }
}

/// The item of the Keychain group that the app and the share extension have in common: the device token and its server,
/// nothing else. The app alone writes it (PlimailKit's SessionVault).
public struct SharedSessionItem: Codable, Equatable, Sendable {
    /// Not those of the app's own item: a query for one never finds the other, whatever the groups.
    public static let service = "plimail"
    public static let account = "session"

    public var token: String
    /// How the token was made, for the app only.
    public var origin: String
    public var server: URL

    public init(token: String, origin: String, server: URL) {
        self.token = token
        self.origin = origin
        self.server = server
    }

    /// `<team prefix><PLIMAIL_BUNDLE_ID>.session`, from the Info.plist of the app or of the share extension; nil elsewhere.
    public static var group: String? {
        let name = (Bundle.main.object(forInfoDictionaryKey: "PlimailSessionGroup") as? String)?.trimmingCharacters(in: .whitespaces)
        return name?.isEmpty == false ? name : nil
    }

    #if canImport(Security)
    /// Reads the item, for the extension, which has no way to write one.
    public static func read() -> ShareSession? {
        guard let group else { return nil }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
            kSecAttrAccount as String: account, kSecAttrAccessGroup as String: group,
            kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var found: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data,
            let item = try? JSONDecoder().decode(SharedSessionItem.self, from: data)
        else { return nil }
        return ShareSession(server: item.server, token: item.token)
    }
    #endif
}
