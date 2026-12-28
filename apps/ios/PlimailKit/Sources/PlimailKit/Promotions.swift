public import Foundation

/// The « Promotions » folder of each account (`promotions.state`).
public struct PromotionsState: Sendable, Hashable, Codable {
    public struct Account: Sendable, Hashable, Codable, Identifiable {
        public enum Mode: String, Sendable, Hashable, Codable {
            /// `trial` notes on the computer what would be filed: the phone shows it as off.
            case off, trial, on
        }

        public enum Unavailable: String, Sendable, Hashable, Codable {
            case gmail, jmap, readOnly
        }

        public var id: String
        public var mode: Mode
        public var available: Bool
        public var reason: Unavailable?
        /// The folder on the server; nil before the first activation.
        public var folder: String?
        /// On, but the folder is gone: nothing is filed until it is turned on again.
        public var folderMissing: Bool
        /// Mails Plimail filed that are still in the folder.
        public var filed: Int

        public init(
            id: String, mode: Mode = .off, available: Bool = true, reason: Unavailable? = nil, folder: String? = nil,
            folderMissing: Bool = false, filed: Int = 0
        ) {
            self.id = id
            self.mode = mode
            self.available = available
            self.reason = reason
            self.folder = folder
            self.folderMissing = folderMissing
            self.filed = filed
        }
    }

    public var accounts: [Account]
    /// Unread of the entry that joins the folders.
    public var unread: Int

    public init(accounts: [Account], unread: Int = 0) {
        self.accounts = accounts
        self.unread = unread
    }

    /// The entry of the mailbox list: only once an account turned it on.
    public var showsEntry: Bool { accounts.contains { $0.mode == .on } }

    public func account(_ id: String) -> Account? { accounts.first { $0.id == id } }

    /// Whether a mail of this folder of this account was filed there: « Ce n'est pas une promotion » is offered.
    public func isPromotions(folder: String, accountId: String) -> Bool {
        account(accountId)?.folder == folder
    }
}

/// What `promotions.notPromotion` did; `moved` is the `refile` of the undo.
public struct PromotionCorrection: Sendable, Hashable {
    /// The mail's id where it now is; nil when the server did not say.
    public var id: String?
    public var moved: Bool

    public init(id: String?, moved: Bool) {
        self.id = id
        self.moved = moved
    }
}
