/// What the user can see of the chat. The tabs stay alive behind one another, and the whole app stays alive under its lock
/// screen: an open conversation is on the screen only when nothing covers it.
public struct ChatSight: Equatable, Sendable {
    public var tabActive: Bool
    public var appActive: Bool
    public var locked: Bool

    public init(tabActive: Bool, appActive: Bool, locked: Bool) {
        self.tabActive = tabActive
        self.appActive = appActive
        self.locked = locked
    }

    /// The Messagerie tab is really in front of the user.
    public var inFront: Bool { tabActive && appActive && !locked }
}

/// Which threads hold everything up to now. The live events of an absence are not replayed: a thread read before it can
/// miss messages until it is read again.
public struct ChatFreshness: Sendable {
    private var appActive = true
    private var absences = 0
    private var readAt: [String: Int] = [:]

    public init() {}

    public mutating func set(appActive active: Bool) {
        if appActive, !active { absences += 1 }
        appActive = active
    }

    /// Taken before the newest page is asked for, given back to `end` once it is there. Nil while the app is away: what
    /// comes after the answer is not told.
    public func begin() -> Int? { appActive ? absences : nil }

    public mutating func end(_ id: String, _ begun: Int?) {
        guard let begun else { return }
        let known: Int = readAt[id] ?? begun
        readAt[id] = max(known, begun)
    }

    public func isCurrent(_ id: String) -> Bool { readAt[id] == absences }
}

/// Whether the open conversation may be marked read, and up to which message: never past what the user was shown.
public struct ChatReadMark: Sendable {
    /// `ChatSight.inFront`.
    public var inFront: Bool
    /// An old page is on the screen, not the newest messages.
    public var detached: Bool
    /// `ChatFreshness.isCurrent`.
    public var current: Bool
    /// The messages of the thread, oldest first; nil when it was never read.
    public var loaded: [ChatMessage]?
    /// The `seq` of the conversation's last message, as the list knows it. The server leaves deleted messages out of it,
    /// the thread keeps them: it can be before the last one loaded.
    public var lastMessage: String?
    public var lastRead: String
    public var openPost: String?
    public var me: String?
    /// `ChatConversation.isNew`: a channel not opened yet is marked even with nothing unread.
    public var isNew: Bool

    public init(
        inFront: Bool, detached: Bool, current: Bool, loaded: [ChatMessage]?, lastMessage: String?, lastRead: String,
        openPost: String?, me: String?, isNew: Bool = false
    ) {
        self.inFront = inFront
        self.detached = detached
        self.current = current
        self.loaded = loaded
        self.lastMessage = lastMessage
        self.lastRead = lastRead
        self.openPost = openPost
        self.me = me
        self.isNew = isNew
    }

    /// The thread holds the conversation's newest message.
    private var isComplete: Bool {
        guard current, let loaded else { return false }
        guard let lastMessage else { return true }
        guard let newest: String = loaded.last?.seq else { return false }
        return !ChatThread.isAfter(lastMessage, newest)
    }

    /// The message to move the read mark to, "0" for a new channel without any. Nil: nothing is touched, neither the
    /// counter nor the notifications.
    public var seq: String? {
        guard inFront, !detached, isComplete, let loaded else { return nil }
        // Under an open post the rule of the posts stays: the other ones were not seen.
        if isNew, openPost == nil { return loaded.last?.seq ?? "0" }
        guard ChatPostList.mayMarkRead(loaded, after: lastRead, openPost: openPost, me: me) else { return nil }
        return loaded.last?.seq
    }

    /// The conversation came back in front and its thread misses something: it is read again, then marked. Not an old page
    /// (the newest messages would take its place), nor a thread that was never read (its screen is reading it).
    public var readsAgain: Bool { inFront && !detached && loaded != nil && !isComplete }
}
