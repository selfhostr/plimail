public import Foundation

/// The mail view the user left (the unified list, an account's inbox, one of its mailboxes), kept between launches in
/// the defaults so that the app opens on it. A label's list is kept as the unified list. A launch with `-reset` (the
/// UI tests) forgets it, as it forgets the server and the credential: each test starts on the first account's inbox,
/// not on the view the previous test left.
public enum SavedMailView: Equatable, Sendable {
    case all
    case account(String)
    case mailbox(accountId: String, path: String)

    static let kindKey = "startScopeKind"
    static let accountKey = "startScopeAccount"
    static let pathKey = "startScopePath"

    /// The kept view; nil when none was kept or what was kept is incomplete.
    public static func load(from defaults: UserDefaults) -> SavedMailView? {
        let accountId = defaults.string(forKey: accountKey)
        switch defaults.string(forKey: kindKey) {
        case "all":
            return .all
        case "account":
            return accountId.map(SavedMailView.account)
        case "mailbox":
            guard let accountId, let path = defaults.string(forKey: pathKey) else { return nil }
            return .mailbox(accountId: accountId, path: path)
        default:
            return nil
        }
    }

    public func save(to defaults: UserDefaults) {
        switch self {
        case .all:
            defaults.set("all", forKey: Self.kindKey)
        case .account(let id):
            defaults.set("account", forKey: Self.kindKey)
            defaults.set(id, forKey: Self.accountKey)
            defaults.removeObject(forKey: Self.pathKey)
        case .mailbox(let accountId, let path):
            defaults.set("mailbox", forKey: Self.kindKey)
            defaults.set(accountId, forKey: Self.accountKey)
            defaults.set(path, forKey: Self.pathKey)
        }
    }

    /// Nothing kept: the next launch opens on the first account's inbox.
    public static func forget(in defaults: UserDefaults) {
        for key in [kindKey, accountKey, pathKey] { defaults.removeObject(forKey: key) }
    }
}
