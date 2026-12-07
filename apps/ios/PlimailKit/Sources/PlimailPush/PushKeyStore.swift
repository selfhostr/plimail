#if canImport(Security) && canImport(CryptoKit)
import Foundation
import Security

/// This install's push keys in the Keychain, in the App Group's access group so that the Notification Service
/// Extension reads what the app wrote. Readable once the phone has been unlocked after a restart (a push can come
/// in while it is locked), never synced or restored onto another phone.
public struct PushKeyStore: Sendable {
    /// The App Group (`group.<bundle id>`), from the `PlimailAppGroup` key of the app's and the extension's
    /// Info.plist. Nil, or without the entitlement (an unsigned build): the app's own access group.
    public let accessGroup: String?

    private static let service = "plimail.push"
    private static let account = "keys"

    public init(accessGroup: String?) {
        self.accessGroup = accessGroup
    }

    /// The store of the running app or extension.
    public static var main: PushKeyStore {
        PushKeyStore(accessGroup: (Bundle.main.object(forInfoDictionaryKey: "PlimailAppGroup") as? String)?.nilIfBlank)
    }

    private var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: Self.service,
         kSecAttrAccount as String: Self.account]
    }

    /// Nil before the first registration, or after a sign-out.
    public func load() -> PushKeys? {
        var query = query
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else {
            return nil
        }
        return try? PushKeys(stored: data)
    }

    public func loadOrCreate() throws -> PushKeys {
        if let keys = load() { return keys }
        let keys = PushKeys.generate()
        try save(keys)
        return keys
    }

    func save(_ keys: PushKeys) throws {
        delete()
        var item = query
        item[kSecValueData as String] = keys.stored
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        var status = errSecMissingEntitlement
        if let accessGroup {
            var shared = item
            shared[kSecAttrAccessGroup as String] = accessGroup
            status = SecItemAdd(shared as CFDictionary, nil)
        }
        // No App Group entitlement (an unsigned build): the extension cannot read them, but nothing pushes there.
        if status == errSecMissingEntitlement { status = SecItemAdd(item as CFDictionary, nil) }
        guard status == errSecSuccess else { throw WebPushError.badKeys }
    }

    /// On sign-out: a push still on its way for the old keys no longer decrypts.
    public func delete() {
        SecItemDelete(query as CFDictionary)
    }
}

extension String {
    fileprivate var nilIfBlank: String? { trimmingCharacters(in: .whitespaces).isEmpty ? nil : self }
}
#endif
