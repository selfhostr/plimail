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
        /// The mails of the folder; nil in what an older version kept on the phone.
        public var total: Int?

        public init(
            id: String, mode: Mode = .off, available: Bool = true, reason: Unavailable? = nil, folder: String? = nil,
            folderMissing: Bool = false, filed: Int = 0, total: Int? = nil
        ) {
            self.id = id
            self.mode = mode
            self.available = available
            self.reason = reason
            self.folder = folder
            self.folderMissing = folderMissing
            self.filed = filed
            self.total = total
        }

        /// Plimail's sorting is off and the folder holds mail it did not file: the mail provider sorts into it.
        public var sortedByProvider: Bool { available && mode == .off && filed == 0 && folder != nil && (total ?? 0) > 0 }
    }

    public var accounts: [Account]

    public init(accounts: [Account]) {
        self.accounts = accounts
    }

    public func account(_ id: String) -> Account? { accounts.first { $0.id == id } }

    /// Whether a mail of this folder of this account was filed there: « Ce n'est pas une promotion » is offered.
    public func isPromotions(folder: String, accountId: String) -> Bool {
        account(accountId).map { $0.available && $0.folder == folder } == true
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
