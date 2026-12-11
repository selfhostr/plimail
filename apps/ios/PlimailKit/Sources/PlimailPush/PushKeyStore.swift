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
    /// The X-Wing seed (iOS 26 and later), beside the Web Push keys: an install made before has none until it is made.
    private static let xwingAccount = "xwing"

    public init(accessGroup: String?) {
        self.accessGroup = accessGroup
    }

    /// The store of the running app or extension.
    public static var main: PushKeyStore {
        PushKeyStore(accessGroup: (Bundle.main.object(forInfoDictionaryKey: "PlimailAppGroup") as? String)?.nilIfBlank)
    }

    private func query(_ account: String = Self.account) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: Self.service,
         kSecAttrAccount as String: account]
    }

    private func read(_ account: String) -> Data? {
        var query = query(account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess else { return nil }
        return item as? Data
    }

    /// Nil before the first registration, or after a sign-out. With the X-Wing seed when there is one.
    public func load() -> PushKeys? {
        guard let data = read(Self.account), var keys = try? PushKeys(stored: data) else { return nil }
        if let seed = read(Self.xwingAccount), seed.count == 32 { keys.xwingSeed = seed }
        return keys
    }

    public func loadOrCreate() throws -> PushKeys {
        if let keys = load() { return keys }
        let keys = PushKeys.generate()
        try save(keys)
        return keys
    }

    /// The X-Wing public key to register (base64url, 1216 bytes), from the kept seed or a new one. Throws when the
    /// seed cannot be kept: the install then registers without it, RFC 8291 only, rather than with a key it could
    /// not decrypt for.
    @available(iOS 26, macOS 26, *)
    public func loadOrCreateXWingPublicKey() throws -> String {
        if let seed = read(Self.xwingAccount), seed.count == XWingPush.seedSize,
            let publicKey = try? XWingPush.publicKey(seed: seed)
        {
            return Base64URL.encode(publicKey)
        }
        let fresh = try XWingPush.generate()
        try write(fresh.seed, account: Self.xwingAccount)
        return Base64URL.encode(fresh.publicKey)
    }

    func save(_ keys: PushKeys) throws {
        try write(keys.stored, account: Self.account)
    }

    private func write(_ data: Data, account: String) throws {
        SecItemDelete(query(account) as CFDictionary)
        var item = query(account)
        item[kSecValueData as String] = data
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
        SecItemDelete(query(Self.account) as CFDictionary)
        SecItemDelete(query(Self.xwingAccount) as CFDictionary)
    }
}

extension String {
    fileprivate var nilIfBlank: String? { trimmingCharacters(in: .whitespaces).isEmpty ? nil : self }
}
#endif
