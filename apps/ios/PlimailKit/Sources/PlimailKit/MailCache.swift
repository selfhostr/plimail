public import Foundation

/// What the phone keeps of the mail to show it without a network: who was signed in where (with the lock to apply),
/// the accounts and their mailboxes, the first messages of each mailbox the list read, and the bodies of the
/// messages opened last.
///
/// The server is the truth. A list read from it replaces what was kept for its mailboxes, and the whole cache goes
/// with the sign-out or a refused session (`purge`): a cache opened before the purge writes nothing after it. Nothing
/// waits here to be sent: offline, the app only reads.
/// Each file is JSON written whole (atomically) and, on iOS, readable only while the phone is unlocked
/// (`NSFileProtectionComplete`). A file that does not decode, or that holds another key than its name's, is missing.
public actor MailCache {
    public struct Limits: Sendable {
        public var messagesPerMailbox: Int
        /// Opened messages whose headers and body are kept, the latest ones.
        public var bodies: Int
        /// The largest opened message kept, in bytes of its file: one with its images inline is not kept, so that
        /// the bodies stay a few megabytes on the phone.
        public var bodyBytes: Int

        public init(messagesPerMailbox: Int = 500, bodies: Int = 200, bodyBytes: Int = 1_000_000) {
            self.messagesPerMailbox = messagesPerMailbox
            self.bodies = bodies
            self.bodyBytes = bodyBytes
        }
    }

    /// The last sign-in, for a launch without a network: the mail opens on it, locked as the account asks.
    public struct Session: Sendable, Codable, Equatable {
        public var serverURL: URL
        public var user: User
        public var lock: LockSettings

        public init(serverURL: URL, user: User, lock: LockSettings) {
            self.serverURL = serverURL
            self.user = user
            self.lock = lock
        }
    }

    /// An opened message as the reader showed it.
    public struct OpenedMessage: Sendable, Codable, Equatable {
        public var detail: MessageDetail
        public var body: MessageBody

        public init(detail: MessageDetail, body: MessageBody) {
            self.detail = detail
            self.body = body
        }
    }

    private struct List: Codable {
        var source: MessageFeed.Source
        var messages: [MessageSummary]
    }

    private struct Mailboxes: Codable {
        var accountId: String
        var mailboxes: [Mailbox]
    }

    /// Where this user's mail on this server is kept, under the cache's root.
    public nonisolated let directory: URL
    let root: URL
    let limits: Limits
    /// The purges done when this cache was opened: one more, and it is closed.
    let generation: Int

    public init(root: URL, serverURL: URL, userId: String, limits: Limits = Limits()) {
        directory = root.appendingPathComponent(Self.key("\(serverURL.absoluteString)|\(userId)"), isDirectory: true)
        self.root = root
        self.limits = limits
        generation = Self.purges.count(root)
    }

    // MARK: The session (one per phone)

    public static func saveSession(_ session: Session, root: URL) {
        purges.run(root) { write(session, to: sessionURL(root), root: root) }
    }

    public static func session(root: URL) -> Session? {
        read(Session.self, from: sessionURL(root))
    }

    /// Forgets everything: the session and every user's mail. A write in progress finishes first; the caches open
    /// now write nothing more (a list the server sends after the sign-out stays out).
    public static func purge(root: URL) {
        purges.run(root, closing: true) { try? FileManager.default.removeItem(at: root) }
    }

    private static func sessionURL(_ root: URL) -> URL {
        root.appendingPathComponent("session.json", isDirectory: false)
    }

    // MARK: Accounts and mailboxes

    public func save(accounts: [MailAccount]) {
        write(accounts, to: file("accounts.json"))
    }

    public func accounts() -> [MailAccount]? {
        Self.read([MailAccount].self, from: file("accounts.json"))
    }

    public func save(mailboxes: [Mailbox], accountId: String) {
        write(Mailboxes(accountId: accountId, mailboxes: mailboxes), to: mailboxesURL(accountId))
    }

    public func mailboxes(accountId: String) -> [Mailbox]? {
        readMailboxes(accountId: accountId)
    }

    nonisolated func readMailboxes(accountId: String) -> [Mailbox]? {
        guard let kept = Self.read(Mailboxes.self, from: mailboxesURL(accountId)), kept.accountId == accountId else {
            return nil
        }
        return kept.mailboxes
    }

    // MARK: Newsletters and Promotions

    public func save(newsletters: NewsletterList) {
        write(newsletters, to: file("newsletters.json"))
    }

    public func newsletters() -> NewsletterList? {
        Self.read(NewsletterList.self, from: file("newsletters.json"))
    }

    public func save(promotions: PromotionsState) {
        write(promotions, to: file("promotions.json"))
    }

    public func promotions() -> PromotionsState? {
        Self.read(PromotionsState.self, from: file("promotions.json"))
    }

    // MARK: Lists

    /// Keeps, for each mailbox of a feed the server answered, its newest messages as the list holds them now. A feed
    /// that is not the server's (read from here, or not loaded yet) changes nothing.
    public func save(_ feed: MessageFeed) {
        guard feed.isLoaded else { return }
        let perAccount = Dictionary(grouping: feed.sources, by: \.accountId)
        // A message names its account, not its mailbox: a feed reading two mailboxes of one account cannot tell
        // which holds what, so it keeps nothing for them.
        for source in feed.sources where perAccount[source.accountId]?.count == 1 {
            let mine = source == .promotions ? feed.messages : feed.messages.filter { $0.accountId == source.accountId }
            let messages = mine.prefix(limits.messagesPerMailbox)
            write(List(source: source, messages: Array(messages)), to: listURL(source))
        }
    }

    /// The kept messages of `sources`, newest first, as a feed with no page to read; nil when none was kept.
    public func feed(for sources: [MessageFeed.Source]) -> MessageFeed? {
        readFeed(for: sources)
    }

    nonisolated func readFeed(for sources: [MessageFeed.Source]) -> MessageFeed? {
        var found = false
        var messages: [MessageSummary] = []
        var seen = Set<String>()
        for source in sources {
            guard let list = Self.read(List.self, from: listURL(source)), list.source == source else { continue }
            found = true
            for message in list.messages where seen.insert(message.id).inserted { messages.append(message) }
        }
        guard found else { return nil }
        var feed = MessageFeed(sources: sources)
        feed.messages = messages.sorted { ($0.date ?? .distantPast) > ($1.date ?? .distantPast) }
        return feed
    }

    // MARK: Opened messages

    /// Keeps an opened message; past the limit, the one opened longest ago goes. One larger than `bodyBytes` is
    /// not kept (nor an older copy of it).
    public func save(_ detail: MessageDetail, body: MessageBody) {
        var order = Self.read([String].self, from: indexURL) ?? []
        order.removeAll { $0 == detail.id }
        guard let data = try? JSONEncoder().encode(OpenedMessage(detail: detail, body: body)),
            data.count <= limits.bodyBytes
        else {
            remove(bodyURL(detail.id))
            write(order, to: indexURL)
            return
        }
        order.insert(detail.id, at: 0)
        write(encoded: data, to: bodyURL(detail.id))
        for dropped in order.dropFirst(limits.bodies) { remove(bodyURL(dropped)) }
        write(Array(order.prefix(limits.bodies)), to: indexURL)
    }

    public func message(id: String) -> OpenedMessage? {
        if let kept = Self.read(OpenedMessage.self, from: bodyURL(id)), kept.detail.id == id { return kept }
        // Not opened here, but downloaded ahead (`keep`).
        guard let found = keptFile(id: id), let kept = Self.read(OpenedMessage.self, from: found), kept.detail.id == id
        else { return nil }
        return kept
    }

    // MARK: Files

    nonisolated func file(_ name: String) -> URL {
        directory.appendingPathComponent(name, isDirectory: false)
    }

    private nonisolated func listURL(_ source: MessageFeed.Source) -> URL {
        file("lists").appendingPathComponent(Self.key("\(source.accountId)|\(source.path)") + ".json")
    }

    private nonisolated func mailboxesURL(_ accountId: String) -> URL {
        file("mailboxes").appendingPathComponent(Self.key(accountId) + ".json")
    }

    private var indexURL: URL { file("bodies").appendingPathComponent("index.json") }

    private func bodyURL(_ id: String) -> URL {
        file("bodies").appendingPathComponent(Self.key(id) + ".json")
    }

    func write(_ value: some Encodable, to url: URL) {
        guard let data = try? JSONEncoder().encode(value) else { return }
        write(encoded: data, to: url)
    }

    func write(encoded data: Data, to url: URL, protection: Protection = .complete, modified: Date? = nil) {
        Self.purges.run(root, ifStill: generation) {
            Self.write(encoded: data, to: url, root: root, protection: protection)
            if let modified { try? FileManager.default.setAttributes([.modificationDate: modified], ofItemAtPath: url.path) }
        }
    }

    func remove(_ url: URL) {
        Self.purges.run(root, ifStill: generation) { try? FileManager.default.removeItem(at: url) }
    }

    /// A file name for any key (an IMAP path can hold "/" or be long): its FNV-1a hash. Two keys on one name only
    /// overwrite each other, as each file holds its key and is checked on read.
    static func key(_ text: String) -> String {
        var hash: UInt64 = 0xcbf2_9ce4_8422_2325
        for byte in text.utf8 {
            hash ^= UInt64(byte)
            hash = hash &* 0x100_0000_01b3
        }
        let hex = String(hash, radix: 16)
        return String(repeating: "0", count: 16 - hex.count) + hex
    }

    static func read<T: Decodable>(_ type: T.Type, from url: URL) -> T? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(type, from: data)
    }

    /// A write that fails (a full disk, a locked phone) leaves the previous file: the cache only shows less offline.
    private static func write(_ value: some Encodable, to url: URL, root: URL) {
        guard let data = try? JSONEncoder().encode(value) else { return }
        write(encoded: data, to: url, root: root)
    }

    private static func write(encoded data: Data, to url: URL, root: URL, protection: Protection = .complete) {
        let manager = FileManager.default
        do {
            if !manager.fileExists(atPath: root.path) { try createRoot(root) }
            try manager.createDirectory(
                at: url.deletingLastPathComponent(), withIntermediateDirectories: true,
                attributes: directoryAttributes(protection))
            try data.write(to: url, options: writeOptions(protection))
        } catch {}
    }

    /// How a file is protected on iOS. `complete`: unreadable and unwritable while the phone is locked. `unlessOpen`: a
    /// file can be created while it is locked (a download in the background) and is readable again once unlocked;
    /// nothing weaker is used. What the user opened here stays `complete`.
    enum Protection { case complete, unlessOpen }

    /// Out of the iCloud and computer backups: the server has the mail, a backup has no need of a copy.
    private static func createRoot(_ root: URL) throws {
        try FileManager.default.createDirectory(
            at: root, withIntermediateDirectories: true, attributes: directoryAttributes(.complete))
        #if os(iOS)
        var root = root
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try root.setResourceValues(values)
        #endif
    }

    static let purges = Purges()

    /// Writes and purges take turns, and count the purges of each root.
    final class Purges: @unchecked Sendable {
        private let lock = NSLock()
        private var done: [String: Int] = [:]

        func count(_ root: URL) -> Int {
            lock.lock()
            defer { lock.unlock() }
            return done[root.standardizedFileURL.path, default: 0]
        }

        /// Runs `body` alone; with `ifStill`, only when `root` saw no purge since that count.
        func run(_ root: URL, ifStill generation: Int? = nil, closing: Bool = false, _ body: () -> Void) {
            let key = root.standardizedFileURL.path
            lock.lock()
            defer { lock.unlock() }
            guard generation == nil || generation == done[key, default: 0] else { return }
            body()
            if closing { done[key, default: 0] += 1 }
        }
    }

    #if os(iOS)
    private static func writeOptions(_ protection: Protection) -> Data.WritingOptions {
        [.atomic, protection == .complete ? .completeFileProtection : .completeFileProtectionUnlessOpen]
    }
    private static func directoryAttributes(_ protection: Protection) -> [FileAttributeKey: Any]? {
        [.protectionKey: protection == .complete ? FileProtectionType.complete : FileProtectionType.completeUnlessOpen]
    }
    #else
    private static func writeOptions(_ protection: Protection) -> Data.WritingOptions { [.atomic] }
    private static func directoryAttributes(_ protection: Protection) -> [FileAttributeKey: Any]? { nil }
    #endif
}
