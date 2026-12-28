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
    /// May create groups (`createChannels`): false for an external user. Absent means allowed.
    public var createChannels: Bool

    public init(
        org: ChatOrg?, role: String?, userId: String, features: ChatFeatures = ChatFeatures(), unreadTotal: Int = 0,
        createChannels: Bool = true
    ) {
        self.createChannels = createChannels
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
        createChannels = try c.decodeIfPresent(Bool.self, forKey: .createChannels) ?? true
    }

    /// An organisation admin may create groups (`chat.createTeam`, `chat_admin_required` otherwise).
    public var isAdmin: Bool { role == "admin" }

    /// Who is editing, for `ChatEditRights`. The server never says that a person is external: `createChannels: false` is
    /// what an external person has in common (the web reads it the same way).
    public var editViewer: ChatEditViewer { ChatEditViewer(userId: userId, orgAdmin: isAdmin, external: !createChannels) }
}

/// `features` of `chat.me`: GIF search (a provider key is set on the server), the largest file, in bytes, and, since
/// v2.2, whether voice notes are transcribed. `voiceNotes` is true when the server says anything about it: a server
/// without voice notes (before v2.2) sends no `voiceTranscription`, and the app then offers no microphone.
public struct ChatFeatures: Codable, Equatable, Sendable {
    public var gifs: Bool
    public var maxAttachmentBytes: Int
    /// Voice notes get a transcription (`features.voiceTranscription`); false when absent.
    public var voiceTranscription: Bool
    /// The server knows voice notes (v2.2): it sent `voiceTranscription`, true or false.
    public var voiceNotes: Bool
    /// Voice rooms are set up on the server (`features.rooms`, specs/api/chat-rooms.md); false when absent.
    public var rooms: Bool
    /// The server has decorations (`features.decorations` is an object, not null or absent): false otherwise.
    public var decorations: Bool
    /// The decorations the server has images for (`features.decorations.available`), in the server's order, an id outside
    /// the fifteen left out. Empty when the server says none, or sends an object without the list.
    public var decorationIds: [String]

    public init(
        gifs: Bool = false, maxAttachmentBytes: Int = 25 * 1024 * 1024, voiceTranscription: Bool = false,
        voiceNotes: Bool? = nil, rooms: Bool = false, decorations: Bool = false, decorationIds: [String] = []
    ) {
        self.decorations = decorations || !decorationIds.isEmpty
        self.decorationIds = decorationIds
        self.rooms = rooms
        self.gifs = gifs
        self.maxAttachmentBytes = maxAttachmentBytes
        self.voiceTranscription = voiceTranscription
        self.voiceNotes = voiceNotes ?? voiceTranscription
    }

    private enum CodingKeys: String, CodingKey { case gifs, maxAttachmentBytes, voiceTranscription, rooms, decorations }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        gifs = try c.decodeIfPresent(Bool.self, forKey: .gifs) ?? false
        maxAttachmentBytes = try c.decodeIfPresent(Int.self, forKey: .maxAttachmentBytes) ?? 25 * 1024 * 1024
        let transcription = try c.decodeIfPresent(Bool.self, forKey: .voiceTranscription)
        voiceTranscription = transcription ?? false
        voiceNotes = transcription != nil
        rooms = try c.decodeIfPresent(Bool.self, forKey: .rooms) ?? false
        decorations = c.contains(.decorations) && ((try? c.decodeNil(forKey: .decorations)) == false)
        let listed = (try? c.decodeIfPresent(DecorationsFeature.self, forKey: .decorations)) ?? nil
        decorationIds = (listed?.available ?? []).filter { ChatDecorations.isKnown($0) }
    }

    private struct DecorationsFeature: Codable {
        var version: String?
        var available: [String]?
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(gifs, forKey: .gifs)
        try c.encode(maxAttachmentBytes, forKey: .maxAttachmentBytes)
        if voiceNotes { try c.encode(voiceTranscription, forKey: .voiceTranscription) }
        if rooms { try c.encode(true, forKey: .rooms) }
        if !decorationIds.isEmpty {
            try c.encode(DecorationsFeature(version: nil, available: decorationIds), forKey: .decorations)
        } else if decorations {
            try c.encode(true, forKey: .decorations)
        }
    }
}

public struct ChatMember: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var username: String
    public var displayName: String?
    public var role: String
    public var online: Bool
    /// The chat photo (`/api/chat/photos/<id>?v=…`), nil without one (v2.1: `chat.profiles` is no longer needed).
    public var photoUrl: String?
    /// What the member shows now, as `chat.presence` says it (v2.1); nil from an older server.
    public var status: ChatPresenceStatus?
    public var jobTitle: String?
    /// Someone outside the organisation (v2.6, `external: true`); absent for everybody else and for an external caller.
    public var external: Bool?

    public init(
        id: String, username: String, displayName: String? = nil, role: String = "member", online: Bool = false,
        photoUrl: String? = nil, status: ChatPresenceStatus? = nil,
        jobTitle: String? = nil, external: Bool? = nil
    ) {
        self.external = external
        self.id = id
        self.username = username
        self.displayName = displayName
        self.role = role
        self.online = online
        self.photoUrl = photoUrl
        self.status = status
        self.jobTitle = jobTitle
    }

    /// What the person is called: the display name, else the username.
    public var name: String {
        let shown = displayName?.trimmingCharacters(in: .whitespaces) ?? ""
        return shown.isEmpty ? username : shown
    }

    /// Whether the person is external to the organisation (the list marks them).
    public var isExternal: Bool { external == true }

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
    /// A team's creator (nil for a direct message, or once that user is deleted): with `ChatMe.role` it says who may
    /// rename the team, change its members or delete it.
    public var createdBy: String?
    /// The organisation's bot channel (v2.5, absent on an older server): quiet, and the only place the bots read.
    public var bots: Bool?
    /// A posts channel (absent on an older server): its main view is a list of posts, answered by replies.
    public var posts: Bool?
    /// The user's own choices for this conversation (v2.6, specs/api/chat.md#mute-and-hide); absent on an older server.
    public var notifications: ChatNotifications?
    public var hidden: Bool?
    /// Something is unread while the conversation is muted or hidden (its `unread` is then 0).
    public var hasNew: Bool?
    /// Someone else put the user in this channel and they have not opened it (specs/api/chat.md#new-channels): a dot,
    /// never a count; absent on an older server.
    public var isNew: Bool?

    public var isPostsChannel: Bool { posts == true }

    /// A team that is a posts channel (not a bot's): the place where members edit each other's posts.
    public var isPostsTeam: Bool { kind == .team && !isBotChannel && isPostsChannel }
    public var isBotChannel: Bool { bots == true }

    public init(
        id: String, kind: Kind, name: String, peer: ChatMember? = nil, unread: Int = 0, mentioned: Bool = false,
        lastMessageAt: Date? = nil, lastReadSeq: String = "0", lastMessage: ChatLastMessage? = nil,
        createdBy: String? = nil, bots: Bool? = nil, posts: Bool? = nil, notifications: ChatNotifications? = nil,
        hidden: Bool? = nil, hasNew: Bool? = nil, isNew: Bool? = nil
    ) {
        self.notifications = notifications
        self.hidden = hidden
        self.hasNew = hasNew
        self.isNew = isNew
        self.posts = posts
        self.bots = bots
        self.lastMessage = lastMessage
        self.createdBy = createdBy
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

extension ChatConversation {
    /// Whether `userId` may rename a group, change its people or delete it: its creator, or an organisation admin
    /// (`chat_team_manager_required` otherwise). A direct message has no such rights.
    public func canBeManaged(by userId: String?, isAdmin: Bool) -> Bool {
        guard kind == .team else { return false }
        return isAdmin || (createdBy != nil && createdBy == userId)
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
            excerpt = file.voice.map { VoiceNote.excerpt($0.durationMs) } ?? (file.isImage && file.contentType == "image/gif" ? "GIF" : "📎 " + file.filename)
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
    /// Set for a voice note (v2.2), nil for any other file and from an older server.
    public var voice: ChatVoice?
    /// The server was restored from a backup made without the files: only what is said here is left of it, there is nothing to
    /// download. An older server never says so.
    public var isMissing = false

    public static let missingText = Translated(
        fr: "Fichier absent de la sauvegarde restaurée", en: "File missing from the restored backup",
        de: "Datei fehlt im wiederhergestellten Backup", it: "File assente dal backup ripristinato")

    public init(
        id: String, filename: String, contentType: String, size: Int, width: Int? = nil, height: Int? = nil,
        inline: Bool = false, url: String, voice: ChatVoice? = nil
    ) {
        self.id = id
        self.filename = filename
        self.contentType = contentType
        self.size = size
        self.width = width
        self.height = height
        self.inline = inline
        self.url = url
        self.voice = voice
    }

    private enum CodingKeys: String, CodingKey { case id, filename, contentType, size, width, height, inline, url, voice, isMissing = "missing" }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        filename = FileNames.shown(try c.decode(String.self, forKey: .filename))
        contentType = try c.decode(String.self, forKey: .contentType)
        size = try c.decode(Int.self, forKey: .size)
        width = try c.decodeIfPresent(Int.self, forKey: .width)
        height = try c.decodeIfPresent(Int.self, forKey: .height)
        inline = try c.decode(Bool.self, forKey: .inline)
        url = try c.decode(String.self, forKey: .url)
        // A note this app cannot read stays a file: the message must not fail as a whole.
        voice = (try? c.decodeIfPresent(ChatVoice.self, forKey: .voice)) ?? nil
        isMissing = ((try? c.decodeIfPresent(Bool.self, forKey: .isMissing)) ?? nil) ?? false
    }

    /// Drawn in the thread rather than offered as a file. One the server knows to be larger than what is opened
    /// (`BoundedPicture`) is a file.
    public var isImage: Bool { inline && !isMissing && contentType.hasPrefix("image/") && !isTooLarge }
    private var isTooLarge: Bool {
        guard let width, let height else { return false }
        return !PictureLimits.opens(width: width, height: height)
    }
    public var isGIF: Bool { isImage && contentType == "image/gif" }

    /// Width over height, 4:3 when the server does not say.
    public var aspect: Double {
        guard let width, let height, width > 0, height > 0 else { return 4.0 / 3.0 }
        return Double(width) / Double(height)
    }
}

/// A member named on a reaction (v2.1).
public struct ChatReactionUser: Codable, Equatable, Sendable {
    public var userId: String
    public var name: String

    public init(userId: String, name: String) {
        self.userId = userId
        self.name = name
    }
}

/// One emoji on a message: how many put it, whether the user is one of them and, since v2.1, the first ten of them.
public struct ChatReaction: Codable, Equatable, Sendable, Identifiable {
    public var id: String { emoji }
    public var emoji: String
    public var count: Int
    public var me: Bool
    /// The first 10 who put it, in that order; `count - users.count` more are not named. Empty from an older server.
    public var users: [ChatReactionUser]

    public init(emoji: String, count: Int, me: Bool, users: [ChatReactionUser] = []) {
        self.emoji = emoji
        self.count = count
        self.me = me
        self.users = users
    }

    private enum CodingKeys: String, CodingKey { case emoji, count, me, users }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        emoji = try c.decode(String.self, forKey: .emoji)
        count = try c.decode(Int.self, forKey: .count)
        me = try c.decode(Bool.self, forKey: .me)
        users = try c.decodeIfPresent([ChatReactionUser].self, forKey: .users) ?? []
    }

    /// "Claire, Julien et 3 autres", for the long press on a chip; "Vous" for the user themselves.
    public func names(me userId: String?) -> String {
        var names = users.map { $0.userId == userId ? String(localized: "Vous", bundle: .module) : $0.name }
        // The user first, as the web puts them.
        if let index = users.firstIndex(where: { $0.userId == userId }), index > 0 {
            let mine = names.remove(at: index)
            names.insert(mine, at: 0)
        }
        let more = max(0, count - users.count)
        if names.isEmpty { return count == 1 ? String(localized: "1 personne", bundle: .module) : String(localized: "\(count) personnes", bundle: .module) }
        let head: String
        if more > 0 {
            head = names.joined(separator: ", ") + String(localized: " et \(more) autres", bundle: .module)
        } else if names.count > 1 {
            head = names.dropLast().joined(separator: ", ") + String(localized: " et ", bundle: .module) + names.last!
        } else {
            head = names[0]
        }
        return head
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
    public var createdBy: String?
}

/// Who last edited a message that is not theirs (`editedBy` of the message).
public struct ChatEditor: Codable, Equatable, Sendable {
    public var id: String
    public var name: String

    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }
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
    /// When the text was last changed (v2.1), nil if never.
    public var editedAt: Date?
    /// `editedAt` exactly as the server wrote it: what `expectedEditedAt` sends back (a `Date` could lose digits).
    public var editedStamp: String?
    /// Who changed it last, when that was not the author (nil: the author, or never edited).
    public var editedBy: ChatEditor?
    /// When the author deleted it (v2.1): the message keeps its place with an empty text and no files.
    public var deletedAt: Date?
    /// The bot that wrote it (v2.5); nil for a person, a webhook, or a bot since deleted.
    public var botId: String?
    /// The webhook that wrote it (nil for a person): the key into `ChatWebhook.id`.
    public var webhookId: String?
    /// The post a reply answers (posts channels only); nil for a post or an ordinary message.
    public var parentId: String?
    /// The title a post was given (posts channels), as written; the open post carries the server's `heading` too.
    public var title: String?
    /// The cards of its links (v2.6), up to three; none from an older server, and a malformed entry is left out.
    public var previews: [ChatLinkPreview]
    /// The message it answers, as it is now (specs/api/chat.md#replies); nil for an ordinary message.
    public var replyTo: ChatReplyTo?
    /// The server sent the `replyTo` field (null or not): it knows replies. An older server never does, and « Répondre »
    /// then writes the quote in the text as before. Not part of the wire format; true for a message built here.
    public var replyKnown: Bool

    public init(
        id: String, seq: String, conversationId: String, authorId: String?, authorName: String, webhook: Bool = false,
        text: String, card: ChatCard? = nil, createdAt: Date, attachments: [ChatAttachment] = [],
        reactions: [ChatReaction] = [], gifs: [ChatGifLink] = [], editedAt: Date? = nil, deletedAt: Date? = nil,
        botId: String? = nil, webhookId: String? = nil, parentId: String? = nil, title: String? = nil,
        previews: [ChatLinkPreview] = [], replyTo: ChatReplyTo? = nil, replyKnown: Bool = true
    ) {
        self.replyTo = replyTo
        self.replyKnown = replyKnown
        self.previews = previews
        self.title = title
        self.webhookId = webhookId
        self.parentId = parentId
        self.botId = botId
        self.editedAt = editedAt
        self.deletedAt = deletedAt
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
        case editedAt, editedBy, deletedAt, botId, webhookId, parentId, title, previews, replyTo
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
        editedAt = try c.decodeIfPresent(Date.self, forKey: .editedAt)
        editedStamp = try? c.decodeIfPresent(String.self, forKey: .editedAt)
        editedBy = (try? c.decodeIfPresent(ChatEditor.self, forKey: .editedBy)) ?? nil
        deletedAt = try c.decodeIfPresent(Date.self, forKey: .deletedAt)
        botId = try c.decodeIfPresent(String.self, forKey: .botId)
        webhookId = try c.decodeIfPresent(String.self, forKey: .webhookId)
        parentId = try c.decodeIfPresent(String.self, forKey: .parentId)
        title = try c.decodeIfPresent(String.self, forKey: .title)
        replyKnown = c.contains(.replyTo)
        // Never an error: a reply that cannot be read leaves an ordinary message.
        replyTo = (try? c.decodeIfPresent(ChatReplyTo.self, forKey: .replyTo)) ?? nil
        // Never an error: a field that is absent or not a list is no card.
        previews = Array(((try? c.decodeIfPresent(LossyArray<ChatLinkPreview>.self, forKey: .previews)) ?? nil)?.elements.prefix(3) ?? [])
    }

    /// Written by a bot of the organisation.
    public var isBot: Bool { botId != nil }
    /// Written through a webhook, under the name its maker chose: said beside that name, which may be a colleague's.
    public var isWebhook: Bool { botId == nil && (webhook || webhookId != nil) }

    public var isDeleted: Bool { deletedAt != nil }
    public var isEdited: Bool { editedAt != nil && deletedAt == nil }

    /// The mark under an edited message: « (modifié) », or « (modifié par Name) » when somebody else than the author did.
    public var editedLabel: String {
        guard let name = editedBy?.name, !name.isEmpty else { return String(localized: "(modifié)", bundle: .module) }
        return String(localized: "(modifié par \(name))", bundle: .module)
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
/// The job title is read when the server sends one, and shown nowhere.
public struct ChatProfile: Codable, Equatable, Sendable {
    public var userId: String
    /// `/api/chat/photos/<userId>?v=<version>`; nil: no photo.
    public var photoUrl: String?
    public var jobTitle: String?

    public init(userId: String, photoUrl: String?, jobTitle: String? = nil) {
        self.userId = userId
        self.photoUrl = photoUrl
        self.jobTitle = jobTitle
    }
}

public struct ChatPage: Equatable, Sendable {
    /// Oldest first.
    public var messages: [ChatMessage]
    /// Whether older messages exist.
    public var hasMore: Bool
    /// Whether older and newer ones exist (v2.1, for a page read `around` a message); nil from an older server.
    public var hasBefore: Bool?
    public var hasAfter: Bool?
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
    /// A member's photo, name or job title changed: read the members again.
    case profile(userId: String)
    /// The author changed a message's text (v2.1): replaces it in place.
    /// `quote`: what the replies to it show of it now (put as the `replyTo` of each, `ChatReplies.applying`).
    case edit(ChatMessage, quote: ChatReplyTo? = nil)
    /// The author deleted a message (v2.1): shown as deleted; the unread counts and the last messages may change.
    case delete(ChatMessage, quote: ChatReplyTo? = nil)
    /// The transcription or the summary of a voice note changed (v2.2): replaces its `voice.transcript`.
    case voice(conversationId: String, messageId: String, attachmentId: String, transcript: ChatVoiceTranscript)
    /// A voice room was made, changed or deleted, or someone came, left, muted or shared: read the rooms again
    /// (specs/api/chat-rooms.md#websocket). Nothing else is in the frame.
    case roomsChanged
    /// The bots or their commands changed (specs/api/chat-bots.md#websocket): read `chat.bots` again.
    case botsChanged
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
                key(a) == key(b) && b.replyTo == nil && b.legacyQuote == nil
                    && b.createdAt.timeIntervalSince(a.createdAt) <= groupGap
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

    /// The newest page of a thread that was away on an old one, with the messages that arrived live meanwhile (`held`): the
    /// page wins for a message in both, and a held one older than the page is left out (what lies between is not known).
    public static func rejoined(_ page: [ChatMessage], held: [ChatMessage]) -> [ChatMessage] {
        guard let first = page.first else { return merged([], with: held) }
        return merged(held.filter { $0.order >= first.order }, with: page)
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
        case "rooms": return .roomsChanged
        case "bots": return .botsChanged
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
        case "edit", "delete":
            guard let raw = object["message"], JSONSerialization.isValidJSONObject(raw),
                let data = try? JSONSerialization.data(withJSONObject: raw),
                let message = try? ChatCoding.decoder().decode(ChatMessage.self, from: data)
            else { return .conversationsChanged }
            var quote: ChatReplyTo?
            if let raw = object["quote"], JSONSerialization.isValidJSONObject(raw),
                let data = try? JSONSerialization.data(withJSONObject: raw)
            {
                quote = try? ChatCoding.decoder().decode(ChatReplyTo.self, from: data)
            }
            return object["kind"] as? String == "edit" ? .edit(message, quote: quote) : .delete(message, quote: quote)
        case "voice":
            guard let conversation = object["conversationId"] as? String, let message = object["messageId"] as? String,
                let attachment = object["attachmentId"] as? String, let raw = object["transcript"],
                JSONSerialization.isValidJSONObject(raw), let data = try? JSONSerialization.data(withJSONObject: raw),
                let transcript = try? JSONDecoder().decode(ChatVoiceTranscript.self, from: data)
            else { return nil }
            return .voice(conversationId: conversation, messageId: message, attachmentId: attachment, transcript: transcript)
        default: return nil
        }
    }
}

/// A refusal of a chat call: the HTTP status and the server's `code` (specs/api/chat*.md), with what the app says of it.
public struct ChatAPIError: Error, Equatable, Sendable {
    public var status: Int
    public var code: String?
    /// The server's English text; never shown, the app says it in its own words (`text`).
    public var message: String?
    /// For `decoration_taken` (409): the user who wears the decoration, when the server says (`takenBy.userId`).
    public var takenBy: String?

    public init(status: Int, code: String?, message: String? = nil, takenBy: String? = nil) {
        self.status = status
        self.code = code
        self.message = message
        self.takenBy = takenBy
    }

    /// What the app tells the user.
    public var text: String {
        switch code {
        case "chat_team_manager_required": String(localized: "Seul le créateur du groupe ou un administrateur de l'organisation peut le modifier.", bundle: .module)
        case "chat_admin_required": String(localized: "Seul un administrateur de l'organisation peut le faire.", bundle: .module)
        case "chat_team_exists": String(localized: "Un groupe porte déjà ce nom.", bundle: .module)
        case "chat_not_author": String(localized: "Vous ne pouvez modifier ou supprimer que vos propres messages.", bundle: .module)
        case "chat_message_webhook": String(localized: "Ce message vient d'un webhook : il ne peut pas être modifié.", bundle: .module)
        case "chat_message_deleted": String(localized: "Ce message a été supprimé.", bundle: .module)
        case "chat_edit_conflict": String(localized: "Quelqu’un a modifié ce message entre-temps.", bundle: .module)
        case "chat_message_empty": String(localized: "Le message ne peut pas être vide.", bundle: .module)
        case "chat_reply_to_invalid": String(localized: "Le message auquel vous répondiez n'existe plus. Votre texte est gardé.", bundle: .module)
        case "chat_reply_in_posts": String(localized: "On ne répond pas à un message dans un canal de posts : répondez au post.", bundle: .module)
        case "chat_voice_invalid": String(localized: "Cette note vocale n'a pas pu être lue par le serveur.", bundle: .module)
        case "chat_voice_too_large": String(localized: "La note vocale est trop volumineuse : 8 Mio au plus.", bundle: .module)
        case "chat_voice_type": String(localized: "Le serveur n'accepte pas ce format audio.", bundle: .module)
        case "chat_voice_no_transcript": String(localized: "La transcription n'est pas encore prête.", bundle: .module)
        case "chat_voice_too_short": String(localized: "La note est assez courte : la transcription suffit.", bundle: .module)
        case "ai_disabled": String(localized: "Activez l'assistant IA dans vos réglages pour résumer.", bundle: .module)
        case "ai_not_configured": String(localized: "L'assistant IA n'est pas configuré sur ce serveur.", bundle: .module)
        case "ai_quota": String(localized: "Limite de l'assistant atteinte, réessayez plus tard.", bundle: .module)
        case "ai_provider_error", "ai_unreachable": String(localized: "Le service d'IA ne répond pas. Réessayez plus tard.", bundle: .module)
        case "chat_room_manager_required":
            String(localized: "Seuls le créateur du salon et les administrateurs peuvent le modifier.", bundle: .module)
        case "chat_room_exists": String(localized: "Un salon porte déjà ce nom.", bundle: .module)
        case "chat_room_limit": String(localized: "Le nombre maximal de salons est atteint.", bundle: .module)
        case "chat_room_forbidden": String(localized: "Ce salon est réservé à ses membres.", bundle: .module)
        case "chat_room_full": String(localized: "Le salon est plein.", bundle: .module)
        case "chat_rooms_unreachable": String(localized: "Le serveur audio ne répond pas. Réessayez dans un instant.", bundle: .module)
        case "chat_rooms_unavailable": String(localized: "Les salons vocaux ne sont pas disponibles.", bundle: .module)
        case "chat_not_found": String(localized: "Introuvable : il a peut-être été supprimé.", bundle: .module)
        case "rate_limited": String(localized: "Trop de demandes. Réessayez dans un instant.", bundle: .module)
        default:
            switch status {
            case 400: String(localized: "Le serveur a refusé ces valeurs.", bundle: .module)
            case 403: String(localized: "Vous n'avez pas le droit de faire cela.", bundle: .module)
            case 404: String(localized: "Introuvable : il a peut-être été supprimé.", bundle: .module)
            case 409: String(localized: "Un conflit : la demande ne peut pas aboutir.", bundle: .module)
            case 429: String(localized: "Trop de demandes. Réessayez dans un instant.", bundle: .module)
            default: String(localized: "Le serveur a refusé la demande.", bundle: .module)
            }
        }
    }
}
