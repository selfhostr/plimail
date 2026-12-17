public import Foundation

// The team chat of an organisation (`/api/chat`, specs/api/chat.md), v1: conversations (teams and direct messages),
// their messages, the read mark. Hand-written over `manageCall` until the chat is in the app's `openapi.json`.

public struct ChatOrg: Codable, Equatable, Sendable {
    public var id: String
    public var name: String

    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }
}

/// `GET /api/chat/me`: `org` is nil for a user who is in no organisation (the chat is then closed to them).
public struct ChatMe: Codable, Equatable, Sendable {
    public var org: ChatOrg?
    public var role: String?
    public var userId: String

    public init(org: ChatOrg?, role: String?, userId: String) {
        self.org = org
        self.role = role
        self.userId = userId
    }
}

public struct ChatMember: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var username: String
    public var displayName: String?
    public var role: String
    public var online: Bool

    public init(id: String, username: String, displayName: String? = nil, role: String = "member", online: Bool = false) {
        self.id = id
        self.username = username
        self.displayName = displayName
        self.role = role
        self.online = online
    }

    /// What the person is called: the display name, else the username.
    public var name: String {
        let shown = displayName?.trimmingCharacters(in: .whitespaces) ?? ""
        return shown.isEmpty ? username : shown
    }

    /// The first letter of `name`, in capitals.
    public var initial: String { name.first.map { String($0).uppercased() } ?? "?" }
}

public struct ChatConversation: Codable, Equatable, Sendable, Identifiable {
    public enum Kind: String, Codable, Sendable { case team, direct }

    public var id: String
    public var kind: Kind
    public var name: String
    public var peer: ChatMember?
    public var unread: Int
    public var mentioned: Bool
    public var lastMessageAt: Date?
    public var lastReadSeq: String

    public init(
        id: String, kind: Kind, name: String, peer: ChatMember? = nil, unread: Int = 0, mentioned: Bool = false,
        lastMessageAt: Date? = nil, lastReadSeq: String = "0"
    ) {
        self.id = id
        self.kind = kind
        self.name = name
        self.peer = peer
        self.unread = unread
        self.mentioned = mentioned
        self.lastMessageAt = lastMessageAt
        self.lastReadSeq = lastReadSeq
    }
}

public struct ChatCard: Codable, Equatable, Sendable {
    public struct Field: Codable, Equatable, Sendable {
        public var label: String
        public var value: String
    }

    public var title: String?
    public var status: String?
    public var fields: [Field]
}

public struct ChatMessage: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    /// The message's place in the instance's order (a decimal string, up to 18 digits).
    public var seq: String
    public var conversationId: String
    public var authorId: String?
    public var authorName: String
    public var webhook: Bool
    public var text: String
    public var card: ChatCard?
    public var createdAt: Date

    public init(
        id: String, seq: String, conversationId: String, authorId: String?, authorName: String, webhook: Bool = false,
        text: String, card: ChatCard? = nil, createdAt: Date
    ) {
        self.id = id
        self.seq = seq
        self.conversationId = conversationId
        self.authorId = authorId
        self.authorName = authorName
        self.webhook = webhook
        self.text = text
        self.card = card
        self.createdAt = createdAt
    }

    /// `seq` as a number, for comparing (the digits fit in an Int64).
    public var order: Int64 { Int64(seq) ?? 0 }
}

public struct ChatPage: Equatable, Sendable {
    /// Oldest first.
    public var messages: [ChatMessage]
    /// Whether older messages exist.
    public var hasMore: Bool
}

/// What the `chat` frame of the WebSocket says (specs/ws.md#chat).
public enum ChatEvent: Equatable, Sendable {
    case message(ChatMessage)
    /// The user's read mark moved (on another device).
    case read(conversationId: String, seq: String)
    /// The list of conversations or the organisation changed: read `me` and the list again.
    case conversationsChanged
}

enum ChatCoding {
    static func decoder() -> JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let text = try decoder.singleValueContainer().decode(String.self)
            if let date = try? Date(text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) { return date }
            if let date = try? Date(text, strategy: Date.ISO8601FormatStyle()) { return date }
            throw DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: "Not a date: \(text)"))
        }
        return decoder
    }
}

// MARK: Reading a thread

/// One message of a thread as drawn: the bubbles of a person's run of messages are grouped, a quiet pause or a new
/// day starts a new group, and the time shows once, under the last bubble of a group.
public struct ChatRow: Equatable, Sendable, Identifiable {
    public var message: ChatMessage
    public var isMine: Bool
    /// The first bubble of a group of someone else's messages: their name shows above it.
    public var showsAuthor: Bool
    /// The first bubble of a group: more space above it.
    public var startsGroup: Bool
    /// The last bubble of a group: the time shows under it.
    public var showsTime: Bool
    /// Set on the first message of a day.
    public var dayHeader: Date?
    public var id: String { message.id }
}

public enum ChatThread {
    /// Messages of one author closer than this stay in one group.
    public static let groupGap: TimeInterval = 5 * 60

    /// `messages` oldest first, as the server returns them.
    public static func rows(_ messages: [ChatMessage], me: String?, calendar: Calendar = .current) -> [ChatRow] {
        func key(_ m: ChatMessage) -> String { m.webhook ? "w:\(m.authorName)" : "u:\(m.authorId ?? m.authorName)" }
        var rows: [ChatRow] = []
        for (index, message) in messages.enumerated() {
            let previous = index > 0 ? messages[index - 1] : nil
            let next = index + 1 < messages.count ? messages[index + 1] : nil
            let newDay = previous.map { !calendar.isDate($0.createdAt, inSameDayAs: message.createdAt) } ?? true
            func joins(_ a: ChatMessage, _ b: ChatMessage) -> Bool {
                key(a) == key(b) && b.createdAt.timeIntervalSince(a.createdAt) <= groupGap
                    && calendar.isDate(a.createdAt, inSameDayAs: b.createdAt)
            }
            let startsGroup = previous.map { !joins($0, message) } ?? true
            let endsGroup = next.map { !joins(message, $0) } ?? true
            let mine = !message.webhook && me != nil && message.authorId == me
            rows.append(
                ChatRow(
                    message: message, isMine: mine, showsAuthor: startsGroup && !mine, startsGroup: startsGroup,
                    showsTime: endsGroup, dayHeader: newDay ? message.createdAt : nil))
        }
        return rows
    }

    /// The message list with `incoming` merged in by `seq`, without doubles (a push and the page that follows it).
    public static func merged(_ messages: [ChatMessage], with incoming: [ChatMessage]) -> [ChatMessage] {
        var byId: [String: ChatMessage] = [:]
        for message in messages + incoming { byId[message.id] = message }
        return byId.values.sorted { $0.order < $1.order }
    }

    /// The digits of a read mark, compared as numbers.
    public static func isAfter(_ seq: String, _ mark: String) -> Bool { (Int64(seq) ?? 0) > (Int64(mark) ?? 0) }
}

extension ChatEvent {
    /// Nil for a frame that is not a chat one.
    static func parse(_ object: [String: Any]) -> ChatEvent? {
        guard object["type"] as? String == "chat" else { return nil }
        switch object["kind"] as? String {
        case "message":
            guard let raw = object["message"], JSONSerialization.isValidJSONObject(raw),
                let data = try? JSONSerialization.data(withJSONObject: raw),
                let message = try? ChatCoding.decoder().decode(ChatMessage.self, from: data)
            else { return .conversationsChanged }
            return .message(message)
        case "read":
            guard let id = object["conversationId"] as? String, let seq = object["seq"] as? String else { return nil }
            return .read(conversationId: id, seq: seq)
        case "conversations": return .conversationsChanged
        default: return nil
        }
    }
}
