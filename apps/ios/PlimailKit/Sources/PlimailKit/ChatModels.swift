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
    /// What the server offers: GIF search and the largest file. A server without v2 says nothing: GIFs off.
    public var features: ChatFeatures
    /// Unread messages over all the conversations, for the tab's badge.
    public var unreadTotal: Int

    public init(
        org: ChatOrg?, role: String?, userId: String, features: ChatFeatures = ChatFeatures(), unreadTotal: Int = 0
    ) {
        self.org = org
        self.role = role
        self.userId = userId
        self.features = features
        self.unreadTotal = unreadTotal
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        org = try c.decodeIfPresent(ChatOrg.self, forKey: .org)
        role = try c.decodeIfPresent(String.self, forKey: .role)
        userId = try c.decode(String.self, forKey: .userId)
        features = try c.decodeIfPresent(ChatFeatures.self, forKey: .features) ?? ChatFeatures()
        unreadTotal = try c.decodeIfPresent(Int.self, forKey: .unreadTotal) ?? 0
    }

    /// An organisation admin may create groups (`chat.createTeam`, `chat_admin_required` otherwise).
    public var isAdmin: Bool { role == "admin" }
}

/// `features` of `chat.me`: GIF search (a provider key is set on the server) and the largest file, in bytes.
public struct ChatFeatures: Codable, Equatable, Sendable {
    public var gifs: Bool
    public var maxAttachmentBytes: Int

    public init(gifs: Bool = false, maxAttachmentBytes: Int = 25 * 1024 * 1024) {
        self.gifs = gifs
        self.maxAttachmentBytes = maxAttachmentBytes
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
    /// The newest message, for the list: no request per conversation.
    public var lastMessage: ChatLastMessage?

    public init(
        id: String, kind: Kind, name: String, peer: ChatMember? = nil, unread: Int = 0, mentioned: Bool = false,
        lastMessageAt: Date? = nil, lastReadSeq: String = "0", lastMessage: ChatLastMessage? = nil
    ) {
        self.lastMessage = lastMessage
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

/// The newest message of a conversation as the list shows it: a one-line excerpt (a file says `📎 name`, a GIF `GIF`).
public struct ChatLastMessage: Codable, Equatable, Sendable {
    public var seq: String
    public var authorId: String?
    public var authorName: String
    public var excerpt: String
    public var createdAt: Date

    public init(seq: String, authorId: String?, authorName: String, excerpt: String, createdAt: Date) {
        self.seq = seq
        self.authorId = authorId
        self.authorName = authorName
        self.excerpt = excerpt
        self.createdAt = createdAt
    }

    /// What a message says in a list: its text on one line, else its first file, else a GIF.
    public init(_ message: ChatMessage) {
        let line = message.text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        var excerpt = line
        if excerpt.isEmpty, let file = message.attachments.first {
            excerpt = file.isImage && file.contentType == "image/gif" ? "GIF" : "📎 " + file.filename
            if message.attachments.count > 1 { excerpt += " (+\(message.attachments.count - 1))" }
        } else if !message.gifs.isEmpty, message.gifs.contains(where: { $0.url == line }) {
            excerpt = "GIF"
        }
        if excerpt.count > 140 { excerpt = String(excerpt.prefix(139)) + "…" }
        self.init(
            seq: message.seq, authorId: message.authorId, authorName: message.authorName, excerpt: excerpt,
            createdAt: message.createdAt)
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

/// A file of a message. `url` is the authenticated download path; `inline` is true for a PNG, JPEG, GIF or WebP
/// (shown in the thread), any other file is a card that opens in QuickLook.
public struct ChatAttachment: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var filename: String
    public var contentType: String
    public var size: Int
    public var width: Int?
    public var height: Int?
    public var inline: Bool
    public var url: String

    public init(
        id: String, filename: String, contentType: String, size: Int, width: Int? = nil, height: Int? = nil,
        inline: Bool = false, url: String
    ) {
        self.id = id
        self.filename = filename
        self.contentType = contentType
        self.size = size
        self.width = width
        self.height = height
        self.inline = inline
        self.url = url
    }

    /// Drawn in the thread rather than offered as a file.
    public var isImage: Bool { inline && contentType.hasPrefix("image/") }
    public var isGIF: Bool { isImage && contentType == "image/gif" }

    /// Width over height, 4:3 when the server does not say.
    public var aspect: Double {
        guard let width, let height, width > 0, height > 0 else { return 4.0 / 3.0 }
        return Double(width) / Double(height)
    }
}

/// One emoji on a message: how many put it and whether the user is one of them.
public struct ChatReaction: Codable, Equatable, Sendable {
    public var emoji: String
    public var count: Int
    public var me: Bool

    public init(emoji: String, count: Int, me: Bool) {
        self.emoji = emoji
        self.count = count
        self.me = me
    }
}

/// A GIF link of a known host in a message's text, shown animated from `src` (the server's proxy).
public struct ChatGifLink: Codable, Equatable, Sendable {
    public var url: String
    public var src: String

    public init(url: String, src: String) {
        self.url = url
        self.src = src
    }
}

/// A result of the GIF search: `url` goes in a message's text, `src` and `previewSrc` load through the proxy.
public struct ChatGif: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var title: String
    public var url: String
    public var src: String
    public var previewSrc: String
    public var width: Int
    public var height: Int

    public init(id: String, title: String, url: String, src: String, previewSrc: String, width: Int, height: Int) {
        self.id = id
        self.title = title
        self.url = url
        self.src = src
        self.previewSrc = previewSrc
        self.width = width
        self.height = height
    }

    public var aspect: Double { height > 0 ? Double(width) / Double(height) : 1 }
}

public struct ChatGifPage: Equatable, Sendable {
    public var gifs: [ChatGif]
    public var nextOffset: Int?
}

public struct ChatTeam: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var memberIds: [String]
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
    public var attachments: [ChatAttachment]
    public var reactions: [ChatReaction]
    public var gifs: [ChatGifLink]

    public init(
        id: String, seq: String, conversationId: String, authorId: String?, authorName: String, webhook: Bool = false,
        text: String, card: ChatCard? = nil, createdAt: Date, attachments: [ChatAttachment] = [],
        reactions: [ChatReaction] = [], gifs: [ChatGifLink] = []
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
        self.attachments = attachments
        self.reactions = reactions
        self.gifs = gifs
    }

    private enum CodingKeys: String, CodingKey {
        case id, seq, conversationId, authorId, authorName, webhook, text, card, createdAt, attachments, reactions, gifs
    }

    /// A v1 server sends no files, reactions or GIF links: they decode as none.
    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        seq = try c.decode(String.self, forKey: .seq)
        conversationId = try c.decode(String.self, forKey: .conversationId)
        authorId = try c.decodeIfPresent(String.self, forKey: .authorId)
        authorName = try c.decode(String.self, forKey: .authorName)
        webhook = try c.decodeIfPresent(Bool.self, forKey: .webhook) ?? false
        text = try c.decode(String.self, forKey: .text)
        card = try c.decodeIfPresent(ChatCard.self, forKey: .card)
        createdAt = try c.decode(Date.self, forKey: .createdAt)
        attachments = try c.decodeIfPresent([ChatAttachment].self, forKey: .attachments) ?? []
        reactions = try c.decodeIfPresent([ChatReaction].self, forKey: .reactions) ?? []
        gifs = try c.decodeIfPresent([ChatGifLink].self, forKey: .gifs) ?? []
    }

    /// `seq` as a number, for comparing (the digits fit in an Int64).
    public var order: Int64 { Int64(seq) ?? 0 }

    /// The text to draw: none when the message is only the link of a GIF (the GIF shows in its place).
    public var shownText: String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return gifs.contains(where: { $0.url == trimmed }) ? "" : text
    }
}

// MARK: Presence and profile

public enum ChatPresenceStatus: String, Codable, Equatable, Sendable, CaseIterable {
    case online, away, dnd, offline
}

public struct ChatPresence: Codable, Equatable, Sendable {
    public enum Source: String, Codable, Sendable { case manual, auto, calendar }

    public var userId: String
    public var status: ChatPresenceStatus
    public var source: Source

    public init(userId: String, status: ChatPresenceStatus, source: Source = .auto) {
        self.userId = userId
        self.status = status
        self.source = source
    }
}

/// The user's own presence settings: the status they chose (nil: automatic), the do-not-disturb during events, and
/// what the others see now.
public struct ChatPresenceSettings: Codable, Equatable, Sendable {
    public var status: ChatPresenceStatus?
    public var calendarDnd: Bool
    public var effective: ChatPresence

    public init(status: ChatPresenceStatus?, calendarDnd: Bool, effective: ChatPresence) {
        self.status = status
        self.calendarDnd = calendarDnd
        self.effective = effective
    }
}

/// What the chat shows of a member besides the name: a photo, in the chat only.
public struct ChatProfile: Codable, Equatable, Sendable {
    public var userId: String
    /// `/api/chat/photos/<userId>?v=<version>`; nil: no photo.
    public var photoUrl: String?

    public init(userId: String, photoUrl: String?) {
        self.userId = userId
        self.photoUrl = photoUrl
    }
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
    /// The reactions of a message changed (each with the caller's own `me`).
    case reaction(conversationId: String, messageId: String, reactions: [ChatReaction])
    /// A member's effective status changed.
    case presence(ChatPresence)
    /// A member's photo or name changed: read the profiles and the members again.
    case profile(userId: String)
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
        case "reaction":
            guard let conversation = object["conversationId"] as? String, let message = object["messageId"] as? String,
                let raw = object["reactions"], JSONSerialization.isValidJSONObject(raw),
                let data = try? JSONSerialization.data(withJSONObject: raw),
                let reactions = try? JSONDecoder().decode([ChatReaction].self, from: data)
            else { return nil }
            return .reaction(conversationId: conversation, messageId: message, reactions: reactions)
        case "presence":
            guard let raw = object["presence"], JSONSerialization.isValidJSONObject(raw),
                let data = try? JSONSerialization.data(withJSONObject: raw),
                let presence = try? JSONDecoder().decode(ChatPresence.self, from: data)
            else { return nil }
            return .presence(presence)
        case "profile":
            guard let id = object["userId"] as? String else { return nil }
            return .profile(userId: id)
        default: return nil
        }
    }
}
