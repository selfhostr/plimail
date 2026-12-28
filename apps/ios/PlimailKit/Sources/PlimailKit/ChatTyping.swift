public import Foundation

/// The « is typing » signal of the team chat (specs/api/chat.md#typing, specs/ws.md#typing): what to send, when, and
/// who is shown as typing. Pure, with the clock passed in, so it is tested on Linux too.
public enum ChatTyping {
    /// At most one `typing` frame per conversation (or post) in this time (`CHAT_TYPING_SEND_MS`).
    public static let sendInterval: TimeInterval = 4
    /// A person stays shown this long after their last signal (`CHAT_TYPING_EXPIRE_MS`).
    public static let expiry: TimeInterval = 7
    /// A person already announced to VoiceOver is not announced again before this.
    public static let announceAgain: TimeInterval = 60

    /// The `typing` frame; `parentId` only inside a post.
    public static func frame(conversationId: String, parentId: String?) -> Data {
        var object: [String: Any] = ["type": "typing", "conversationId": conversationId]
        if let parentId { object["parentId"] = parentId }
        return (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])) ?? Data()
    }

    /// Whether a change of the field is a signal: the user wrote something (not an emptied field), in a message field or
    /// the reply field of a post (not a new post, nor an edit), and it is not a command of a bot. `focused` keeps out a
    /// text that was only put there (a draft carried over, a suggestion inserted).
    public static func isSignal(
        old: String, new: String, focused: Bool, editing: Bool, newPost: Bool, bots: [ChatBot]
    ) -> Bool {
        guard focused, !editing, !newPost, old != new else { return false }
        guard !new.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        return !isForBot(new, bots: bots)
    }

    /// The first word is a command of an enabled bot, or the start of one (the web's `isForBot`): a word that only begins with
    /// a prefix (`-bonjour`, `- a list`) is an ordinary text.
    public static func isForBot(_ text: String, bots: [ChatBot]) -> Bool {
        let word = String(text.drop { $0.isWhitespace }.prefix { !$0.isWhitespace })
        return !ChatBotRules.suggestions(for: word, bots: bots).isEmpty || ChatBotRules.command(in: word, bots: bots) != nil
    }

    /// `key` of a conversation, or of the replies of a post.
    public static func key(_ conversationId: String, _ parentId: String?) -> String { "\(conversationId):\(parentId ?? "")" }

    /// « Claire est en train d'écrire », two names, then « plusieurs personnes ». Nil for nobody.
    public static func sentence(_ names: [String]) -> String? {
        switch names.count {
        case 0: nil
        case 1: String(localized: "\(names[0]) est en train d’écrire", bundle: .module)
        case 2: String(localized: "\(names[0]) et \(names[1]) sont en train d’écrire", bundle: .module)
        default: String(localized: "Plusieurs personnes sont en train d’écrire", bundle: .module)
        }
    }
}

/// When this user's last signal left, per conversation (or post): the next one waits `sendInterval`.
public struct TypingThrottle: Sendable {
    private var sentAt: [String: Date] = [:]

    public init() {}

    /// Calls `send` unless the last signal for `key` is too recent. It is remembered only when `send` says the frame left
    /// (no socket: nothing is sent, nothing is kept for later).
    public mutating func attempt(key: String, now: Date, send: () -> Bool) {
        if let last = sentAt[key], now.timeIntervalSince(last) < ChatTyping.sendInterval, now >= last { return }
        if send() { sentAt[key] = now }
    }

    public mutating func reset() { sentAt = [:] }
}

/// Who is typing, from the server's `chat_typing`: until `expiry` after the last signal, or the person's message.
public struct ChatTypists: Equatable, Sendable {
    public struct Typist: Equatable, Sendable {
        public var userId: String
        public var name: String
        public var lastAt: Date
    }

    private var byKey: [String: [Typist]] = [:]

    public init() {}

    /// A `chat_typing`: the person is added (the first to start first) or their time is renewed.
    public mutating func note(conversationId: String, parentId: String?, userId: String, name: String, at now: Date) {
        let key = ChatTyping.key(conversationId, parentId)
        var list = byKey[key] ?? []
        if let index = list.firstIndex(where: { $0.userId == userId }) {
            list[index].lastAt = now
            list[index].name = name
        } else {
            list.append(Typist(userId: userId, name: name, lastAt: now))
        }
        byKey[key] = list
    }

    /// A message of `authorId` with this `parentId` arrived: that person is not typing any more there.
    public mutating func messageArrived(conversationId: String, parentId: String?, authorId: String?) {
        guard let authorId else { return }
        let key = ChatTyping.key(conversationId, parentId)
        guard var list = byKey[key] else { return }
        list.removeAll { $0.userId == authorId }
        byKey[key] = list.isEmpty ? nil : list
    }

    /// Who is typing there now, the first to start first.
    public func typists(conversationId: String, parentId: String? = nil, at now: Date) -> [Typist] {
        (byKey[ChatTyping.key(conversationId, parentId)] ?? []).filter { now.timeIntervalSince($0.lastAt) < ChatTyping.expiry }
    }

    public func isTyping(conversationId: String, parentId: String? = nil, at now: Date) -> Bool {
        !typists(conversationId: conversationId, parentId: parentId, at: now).isEmpty
    }

    /// Forgets those whose time is up. True when something was removed.
    @discardableResult
    public mutating func prune(at now: Date) -> Bool {
        var changed = false
        for (key, list) in byKey {
            let alive = list.filter { now.timeIntervalSince($0.lastAt) < ChatTyping.expiry }
            if alive.count != list.count {
                changed = true
                byKey[key] = alive.isEmpty ? nil : alive
            }
        }
        return changed
    }

    /// When the next one expires (nil: nobody is typing).
    public var nextExpiry: Date? { byKey.values.joined().map { $0.lastAt.addingTimeInterval(ChatTyping.expiry) }.min() }

    /// The socket closed or opened again: nothing is replayed, all is forgotten.
    public mutating func removeAll() { byKey = [:] }
}

/// Which people are announced to VoiceOver: someone is announced once, not at every signal nor each time they pause.
public struct TypingAnnouncer: Sendable {
    private var said: [String: Date] = [:]

    public init() {}

    /// The people not announced in the last `announceAgain`; they are marked as announced now.
    public mutating func fresh(_ typists: [ChatTypists.Typist], at now: Date) -> [ChatTypists.Typist] {
        let fresh = typists.filter { now.timeIntervalSince(said[$0.userId] ?? .distantPast) >= ChatTyping.announceAgain }
        if !fresh.isEmpty { for typist in typists { said[typist.userId] = now } }
        return fresh.isEmpty ? [] : typists
    }
}

/// The `chat_typing` event of the socket.
public struct ChatTypingEvent: Equatable, Sendable {
    public var conversationId: String
    public var parentId: String?
    public var userId: String
    public var name: String
}
