public import Foundation

/// One page of a mailbox (`mail.listMessages`), newest first.
public struct MessagePage: Sendable, Hashable {
    public var messages: [MessageSummary]
    /// The next page, or nil at the end of the mailbox.
    public var nextCursor: String?

    public init(messages: [MessageSummary], nextCursor: String?) {
        self.messages = messages
        self.nextCursor = nextCursor
    }
}

/// A list fed by pages from one or more mailboxes (the unified inbox reads every account's), newest first.
///
/// Each mailbox is read page by page. A message is shown only once no mailbox that still has pages could hold
/// a newer one: below the oldest date reached by such a mailbox (the frontier), the merge waits for its next
/// page rather than show an older message above a newer one that is not loaded yet.
public struct MessageFeed: Sendable {
    public struct Source: Sendable, Hashable, Codable {
        public var accountId: String
        public var path: String

        public init(accountId: String, path: String) {
            self.accountId = accountId
            self.path = path
        }
    }

    public let sources: [Source]

    /// Every message loaded, newest first. The list may change it (read, removed, put back).
    public var messages: [MessageSummary] = []
    private var cursors: [Source: String] = [:]
    /// The oldest date each source's pages reached, kept apart from `messages` so that a removal does not move it.
    private var reached: [Source: Date] = [:]
    private var loaded: Set<Source> = []
    /// How many pages were added: changes with every page, even one that brings nothing new.
    public private(set) var pages = 0

    public init(sources: [Source]) {
        self.sources = sources
    }

    /// Adds a source's page: its first one, or the one after its cursor.
    public mutating func add(_ page: MessagePage, from source: Source) {
        loaded.insert(source)
        pages += 1
        cursors[source] = page.nextCursor
        let known = Set(messages.map(\.id))
        messages += page.messages.filter { !known.contains($0.id) }
        messages.sort { ($0.date ?? .distantPast) > ($1.date ?? .distantPast) }
        let oldest = page.messages.map { $0.date ?? .distantPast }.min()
        if let oldest { reached[source] = min(reached[source] ?? .distantFuture, oldest) }
    }

    /// The cursor of the next page of `source`, nil when it has none (or was never read).
    public func cursor(for source: Source) -> String? { cursors[source] }

    /// Some source still has pages.
    public var hasMore: Bool { !cursors.isEmpty }

    /// Every source answered its first page.
    public var isLoaded: Bool { sources.allSatisfy(loaded.contains) }

    /// The date under which a message may still be missing; nil when every source is read to its end.
    public var frontier: Date? {
        cursors.keys.map { reached[$0] ?? .distantFuture }.max()
    }

    /// What the list shows: the loaded messages down to the frontier.
    public var visible: [MessageSummary] {
        guard let frontier else { return messages }
        return messages.filter { ($0.date ?? .distantPast) >= frontier }
    }

    /// The sources to read next: those whose pages stop at the frontier.
    public var sourcesToLoad: [Source] {
        guard let frontier else { return [] }
        return sources.filter { cursors[$0] != nil && (reached[$0] ?? .distantFuture) >= frontier }
    }
}

extension MessageFeed.Source {
    private static let labelPrefix = "label:"

    /// The source of a label's list: every folder of every account that holds the label.
    public static func label(_ id: String) -> MessageFeed.Source {
        MessageFeed.Source(accountId: "", path: labelPrefix + id)
    }

    /// The label this source lists; nil for a mailbox.
    public var labelId: String? {
        accountId.isEmpty && path.hasPrefix(Self.labelPrefix) ? String(path.dropFirst(Self.labelPrefix.count)) : nil
    }
}
