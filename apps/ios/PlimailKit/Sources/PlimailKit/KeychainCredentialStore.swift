#if canImport(Security)
public import Foundation
import PlimailShare
import Security

/// The credential in the Keychain, readable once the device has been unlocked after a restart, never
/// synced to iCloud or restored onto another device. With the group of the share extension, a device token
/// lives there (SessionVault).
public final class KeychainCredentialStore: CredentialStore {
    /// The app is the only writer, but it makes several stores.
    private static let lock = NSLock()
    /// They all read the same items.
    private static let mark = SessionMark()
    private let vault: SessionVault

    /// `sharedGroup`: nil keeps everything in the app's own item. `server`: the one the app is signed in to.
    public init(
        service: String = "plimail", account: String, sharedGroup: String? = nil, server: @escaping @Sendable () -> URL? = { nil }
    ) {
        vault = SessionVault(
            own: KeychainItem(service: service, account: account, group: nil),
            shared: sharedGroup.map {
                KeychainItem(service: SharedSessionItem.service, account: SharedSessionItem.account, group: $0)
            },
            server: server)
    }

    public var session: SessionMark { Self.mark }

    public func load() -> Credential? { Self.lock.withLock { vault.load() } }

    public func save(_ credential: Credential?) { Self.lock.withLock { vault.save(credential) } }

    /// The session cannot be read before the phone is unlocked for the first time after a restart.
    public var isLocked: Bool { Self.lock.withLock { vault.isLocked } }

    /// No session at all, as opposed to one that cannot be read now (`isLocked`, or a read that failed).
    public var isAbsent: Bool { Self.lock.withLock { vault.isAbsent } }

    /// Moves a token kept by an earlier version to the shared group; nothing changes when that fails.
    public func migrate() { Self.lock.withLock { _ = vault.migrate() } }
}

private struct KeychainItem: KeychainSlot {
    let service: String
    let account: String
    /// Nil: the app's own group, the first of its entitlement.
    let group: String?

    private var query: [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        if let group { query[kSecAttrAccessGroup as String] = group }
        return query
    }

    func read() -> KeychainRead {
        var query = query
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        switch SecItemCopyMatching(query as CFDictionary, &item) {
        case errSecSuccess: return (item as? Data).map(KeychainRead.found) ?? .unreadable
        case errSecItemNotFound: return .missing
        case errSecInteractionNotAllowed: return .locked
        default: return .unreadable
        }
    }

    func write(_ data: Data) -> Bool {
        let values: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let status = SecItemUpdate(query as CFDictionary, values as CFDictionary)
        guard status == errSecItemNotFound else { return status == errSecSuccess }
        var item = query.merging(values) { $1 }
        item[kSecAttrSynchronizable as String] = false
        return SecItemAdd(item as CFDictionary, nil) == errSecSuccess
    }

    func delete() -> Bool {
        let status = SecItemDelete(query as CFDictionary)
        return status == errSecSuccess || status == errSecItemNotFound
    }
}
#endif
