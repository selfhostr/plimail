public import Foundation

/// What the mail screen needs for its first frame, all of it from the phone: read while the app starts, so that the list
/// the user left is there at once and the server's answer replaces it.
extension MailCache {
    public struct Opening: Sendable {
        /// The view the list opens on.
        public enum View: Sendable, Equatable {
            case all
            case account(String)
            case mailbox(Mailbox)
        }

        public var serverURL: URL
        public var userId: String
        public var accounts: [MailAccount]
        public var view: View
        /// The folders read to find the view, by account.
        public var mailboxes: [String: [Mailbox]]
        public var labels: [MailLabel]
        /// « Garder les conversations ensemble », as the server last said.
        public var conversationsTogether: Bool
        /// Nil when this list was never read.
        public var feed: MessageFeed?
    }

    /// Nil while the phone keeps no account of this user.
    public nonisolated func opening(serverURL: URL, userId: String, view saved: SavedMailView?) -> Opening? {
        guard let accounts = Self.read([MailAccount].self, from: file("accounts.json")), let first = accounts.first else { return nil }
        var mailboxes: [String: [Mailbox]] = [:]
        var view = Opening.View.account(first.id)
        switch saved {
        case .all?: view = .all
        case .account(let id)? where accounts.contains { $0.id == id }: view = .account(id)
        case .mailbox(let id, let path)? where accounts.contains { $0.id == id }:
            let kept = readMailboxes(accountId: id)
            mailboxes[id] = kept
            view = kept?.first { $0.path == path }.map(Opening.View.mailbox) ?? .account(id)
        default: break
        }
        let sources: [MessageFeed.Source] =
            switch view {
            case .all: accounts.map { MessageFeed.Source(accountId: $0.id, path: "INBOX") }
            case .account(let id): [MessageFeed.Source(accountId: id, path: "INBOX")]
            case .mailbox(let mailbox): [MessageFeed.Source(accountId: mailbox.accountId, path: mailbox.path)]
            }
        return Opening(
            serverURL: serverURL, userId: userId, accounts: accounts, view: view, mailboxes: mailboxes,
            labels: Self.read([MailLabel].self, from: file("labels.json")) ?? [],
            conversationsTogether: Self.read(Bool.self, from: file("together.json")) ?? true,
            feed: readFeed(for: sources))
    }

    public func save(labels: [MailLabel]) {
        write(labels, to: file("labels.json"))
    }

    public func save(conversationsTogether: Bool) {
        write(conversationsTogether, to: file("together.json"))
    }
}

/// `MailCache.opening` read on a thread of its own from the first instruction of the launch: iOS has as much to do on the main
/// one before it asks for the first frame, so that waiting for it there costs nothing.
public final class OpeningRead: @unchecked Sendable {
    private let done = DispatchGroup()
    /// Written before `done` is left, read after.
    private var found: MailCache.Opening?

    public init(root: URL, serverURL: URL, userId: String, view: SavedMailView?) {
        let cache = MailCache(root: root, serverURL: serverURL, userId: userId)
        DispatchQueue.global(qos: .userInteractive).async(group: done) { [self] in
            found = cache.opening(serverURL: serverURL, userId: userId, view: view)
        }
    }

    public func value() -> MailCache.Opening? {
        done.wait()
        return found
    }
}
