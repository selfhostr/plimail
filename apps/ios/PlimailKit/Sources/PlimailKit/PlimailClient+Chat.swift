public import Foundation

// The chat's calls (specs/api/chat.md, chat-presence.md, chat-profile.md). A user in no organisation gets `org: nil`
// from `chatMe`; every other call then answers 404 `chat_not_found`.

extension PlimailClient {
    public func chatMe() async throws -> ChatMe {
        try ChatCoding.decoder().decode(ChatMe.self, from: try await manageCall("GET", ["chat", "me"]))
    }

    public func chatConversations() async throws -> [ChatConversation] {
        struct Body: Decodable { var conversations: [ChatConversation] }
        return try ChatCoding.decoder().decode(Body.self, from: try await manageCall("GET", ["chat", "conversations"]))
            .conversations
    }

    /// The members of the user's organisation (the people a direct message can go to).
    public func chatMembers() async throws -> [ChatMember] {
        struct Body: Decodable { var members: [ChatMember] }
        return try ChatCoding.decoder().decode(Body.self, from: try await manageCall("GET", ["chat", "members"])).members
    }

    /// The `limit` messages just before `before` (the newest ones without it), oldest first. v2.1: `around` gives the page
    /// centred on a `seq` (to open a search result in its place), `after` the messages just after it. At most one of the
    /// three (the server answers 400 otherwise).
    public func chatMessages(
        conversationId: String, before: String? = nil, after: String? = nil, around: String? = nil, limit: Int = 50
    ) async throws -> ChatPage {
        struct Body: Decodable {
            var messages: [ChatMessage]
            var hasMore: Bool
            var hasBefore: Bool?
            var hasAfter: Bool?
        }
        var query = [URLQueryItem(name: "limit", value: String(limit))]
        if let before { query.append(URLQueryItem(name: "before", value: before)) }
        if let after { query.append(URLQueryItem(name: "after", value: after)) }
        if let around { query.append(URLQueryItem(name: "around", value: around)) }
        let data = try await manageCall("GET", ["chat", "conversations", conversationId, "messages"], query: query)
        let body = try ChatCoding.decoder().decode(Body.self, from: data)
        return ChatPage(messages: body.messages, hasMore: body.hasMore, hasBefore: body.hasBefore, hasAfter: body.hasAfter)
    }

    /// The members of one conversation (a group's people, for its management sheet).
    public func chatConversationMembers(conversationId: String) async throws -> [ChatMember] {
        struct Body: Decodable { var members: [ChatMember] }
        let data = try await manageCall("GET", ["chat", "conversations", conversationId, "members"])
        return try ChatCoding.decoder().decode(Body.self, from: data).members
    }

    /// Changes the text of one of the user's own messages (`chat_not_author`, `chat_message_deleted`,
    /// `chat_message_empty` otherwise). Returns the message with its `editedAt`.
    /// `title` renames a post of a posts channel (`chat_not_posts` on anything else); left nil, the title stays.
    /// `expectedEditedAt` is what the editor opened: `chat_edit_conflict` when the message changed since; nil, no check.
    public func chatEditMessage(conversationId: String, messageId: String, text: String, title: String? = nil,
        expectedEditedAt: ChatEditStamp? = nil
    ) async throws -> ChatMessage {
        struct Input: Encodable, Sendable {
            var text: String
            var title: String?
            var expected: ChatEditStamp?

            private enum Keys: String, CodingKey { case text, title, expectedEditedAt }

            /// `expectedEditedAt` is left out unless asked, and is `null` for a message never edited.
            func encode(to encoder: any Encoder) throws {
                var c = encoder.container(keyedBy: Keys.self)
                try c.encode(text, forKey: .text)
                try c.encodeIfPresent(title, forKey: .title)
                switch expected {
                case nil: break
                case .never?: try c.encodeNil(forKey: .expectedEditedAt)
                case .at(let stamp)?: try c.encode(stamp, forKey: .expectedEditedAt)
                }
            }
        }
        struct Body: Decodable { var message: ChatMessage }
        let data = try await manageCall(
            "PATCH", ["chat", "conversations", conversationId, "messages", messageId],
            body: Input(text: text, title: title, expected: expectedEditedAt), coded: true)
        return try ChatCoding.decoder().decode(Body.self, from: data).message
    }

    /// Deletes one of the user's own messages: it stays in its place as « Message supprimé ». Returns it as deleted.
    public func chatDeleteMessage(conversationId: String, messageId: String) async throws -> ChatMessage {
        struct Body: Decodable { var message: ChatMessage }
        let data = try await manageCall(
            "DELETE", ["chat", "conversations", conversationId, "messages", messageId], coded: true)
        return try ChatCoding.decoder().decode(Body.self, from: data).message
    }

    /// Sends `text` and the files uploaded to this conversation (`attachmentIds`, in this order).
    /// In a posts channel `title` starts a post and `parentId` answers one (`chat_not_posts` elsewhere). `replyTo` answers
    /// a message of the same conversation (`chat_reply_to_invalid`; never in a posts channel, `chat_reply_in_posts`).
    public func chatSend(
        conversationId: String, text: String, attachmentIds: [String] = [], title: String? = nil, parentId: String? = nil,
        replyTo: String? = nil
    ) async throws -> ChatMessage {
        struct Input: Encodable, Sendable {
            var text: String
            var attachmentIds: [String]?
            var title: String?
            var parentId: String?
            var replyTo: String?
        }
        struct Body: Decodable { var message: ChatMessage }
        let data = try await manageCall(
            "POST", ["chat", "conversations", conversationId, "messages"],
            body: Input(
                text: text, attachmentIds: attachmentIds.isEmpty ? nil : attachmentIds, title: title, parentId: parentId, replyTo: replyTo))
        return try ChatCoding.decoder().decode(Body.self, from: data).message
    }

    public func chatMarkRead(conversationId: String, seq: String) async throws {
        struct Input: Encodable, Sendable { var seq: String }
        _ = try await manageCall("POST", ["chat", "conversations", conversationId, "read"], body: Input(seq: seq))
    }

    /// The conversation has something unread again (`features.conversationActions`).
    public func chatMarkUnread(conversationId: String) async throws {
        _ = try await manageCall("POST", ["chat", "conversations", conversationId, "unread"], coded: true)
    }

    /// The user leaves a channel: only someone in it can put them back.
    public func chatLeaveTeam(id: String) async throws {
        _ = try await manageCall("POST", ["chat", "teams", id, "leave"], coded: true)
    }

    /// The user deletes a direct message for themselves; the other person keeps theirs.
    public func chatDeleteDirect(id: String) async throws {
        _ = try await manageCall("DELETE", ["chat", "directs", id], coded: true)
    }

    /// The direct message with `userId`, created the first time.
    public func chatOpenDirect(userId: String) async throws -> ChatConversation {
        struct Input: Encodable, Sendable { var userId: String }
        struct Body: Decodable { var conversation: ChatConversation }
        let data = try await manageCall("POST", ["chat", "directs"], body: Input(userId: userId))
        return try ChatCoding.decoder().decode(Body.self, from: data).conversation
    }

    /// A group (a team): any member of the organisation, who becomes its creator (and is added to it unless an admin).
    /// Its members get it in their list. `ChatAPIError` for `chat_team_exists`.
    public func chatCreateTeam(name: String, memberIds: [String]) async throws -> ChatTeam {
        struct Input: Encodable, Sendable {
            var name: String
            var memberIds: [String]
        }
        struct Body: Decodable { var team: ChatTeam }
        let data = try await manageCall("POST", ["chat", "teams"], body: Input(name: name, memberIds: memberIds), coded: true)
        return try ChatCoding.decoder().decode(Body.self, from: data).team
    }

    /// Renames a group and/or replaces its members (`nil` leaves it). Its creator or an organisation admin only
    /// (`chat_team_manager_required`).
    public func chatUpdateTeam(id: String, name: String? = nil, memberIds: [String]? = nil) async throws -> ChatTeam {
        struct Input: Encodable, Sendable {
            var name: String?
            var memberIds: [String]?
        }
        struct Body: Decodable { var team: ChatTeam }
        let data = try await manageCall(
            "PATCH", ["chat", "teams", id], body: Input(name: name, memberIds: memberIds), coded: true)
        return try ChatCoding.decoder().decode(Body.self, from: data).team
    }

    /// Deletes a group with its messages. Its creator or an organisation admin only.
    public func chatDeleteTeam(id: String) async throws {
        _ = try await manageCall("DELETE", ["chat", "teams", id], coded: true)
    }

    // MARK: Files

    /// Uploads a file to a conversation (the raw bytes, the name in `X-Filename`); `progress` gets 0 to 1. It is sent
    /// with a message (`chatSend`) or dropped (`chatDeleteAttachment`).
    public func chatUpload(
        conversationId: String, filename: String, contentType: String, data: Data,
        voice: (durationMs: Int, waveform: [Int])? = nil, progress: (@Sendable (Double) -> Void)? = nil
    ) async throws -> ChatAttachment {
        struct Body: Decodable { var attachment: ChatAttachment }
        let encoded = Self.uploadName(filename)
            .addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(.init(charactersIn: "-_.!~*'()"))) ?? "file"
        var headers = ["X-Filename": encoded]
        // A voice note (specs/api/chat-voice.md#upload): its length and the bars of its player.
        if let voice {
            headers["X-Voice-Duration-Ms"] = String(min(VoiceNote.maxMs, max(1, voice.durationMs)))
            headers["X-Voice-Waveform"] = VoiceNote.waveformHeader(voice.waveform)
        }
        let raw = RawBody(data: data, contentType: contentType, headers: headers, progress: progress)
        let body = try await manageCall(
            "POST", ["chat", "conversations", conversationId, "attachments"], raw: raw, coded: voice != nil)
        return try ChatCoding.decoder().decode(Body.self, from: body).attachment
    }

    /// A name the server accepts in `X-Filename`: at most 200 UTF-16 units (decoded), no `/`, `\\` or control character
    /// (`400 Invalid attachment filename` otherwise). A long name keeps its extension.
    static func uploadName(_ filename: String) -> String {
        let cleaned = String(
            String.UnicodeScalarView(
                filename.unicodeScalars.map { $0 == "/" || $0 == "\\" || $0.properties.generalCategory == .control ? "_" : $0 }))
        let name = cleaned.trimmingCharacters(in: .whitespaces)
        if name.isEmpty { return "file" }
        guard name.utf16.count > 200 else { return name }
        let ext = (name as NSString).pathExtension
        let tail = ext.isEmpty || ext.utf16.count > 20 ? "" : "." + ext
        var stem = ""
        for character in (name as NSString).deletingPathExtension {
            if (stem + String(character)).utf16.count + tail.utf16.count > 200 { break }
            stem.append(character)
        }
        return stem + tail
    }

    public func chatDeleteAttachment(conversationId: String, attachmentId: String) async throws {
        _ = try await manageCall("DELETE", ["chat", "conversations", conversationId, "attachments", attachmentId])
    }

    /// The bytes of a path the server gave (`ChatAttachment.url`, a GIF's `src`, a photo's URL): sent with the session.
    public func chatFetch(path: String) async throws -> Data {
        guard let parts = URLComponents(string: path) else { throw PlimailError.rejected("path", message: nil) }
        var segments = parts.path.split(separator: "/").map(String.init)
        if segments.first == "api" { segments.removeFirst() }
        return try await manageCall("GET", segments, query: parts.queryItems ?? [], accept: "*/*")
    }

    // MARK: Reactions

    /// Puts the user's `emoji` on a message; returns the message's reactions as the user sees them.
    public func chatAddReaction(conversationId: String, messageId: String, emoji: String) async throws -> [ChatReaction] {
        try await reaction("PUT", conversationId, messageId, emoji)
    }

    public func chatRemoveReaction(conversationId: String, messageId: String, emoji: String) async throws -> [ChatReaction] {
        try await reaction("DELETE", conversationId, messageId, emoji)
    }

    private func reaction(_ method: String, _ conversationId: String, _ messageId: String, _ emoji: String) async throws
        -> [ChatReaction]
    {
        struct Body: Decodable { var reactions: [ChatReaction] }
        let data = try await manageCall(
            method, ["chat", "conversations", conversationId, "messages", messageId, "reactions", emoji])
        return try ChatCoding.decoder().decode(Body.self, from: data).reactions
    }

    // MARK: GIFs

    /// GIF search through the server (`404 chat_gifs_disabled` without a provider key); an empty `query` is the trending ones.
    public func chatGifs(query: String, offset: Int = 0, limit: Int = 24) async throws -> ChatGifPage {
        struct Body: Decodable {
            var gifs: [ChatGif]
            var nextOffset: Int?
        }
        var items = [URLQueryItem(name: "offset", value: String(offset)), URLQueryItem(name: "limit", value: String(limit))]
        // The server takes at most 100 characters (UTF-16 units) of query.
        var q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        while q.utf16.count > 100 { q.removeLast() }
        if !q.isEmpty { items.append(URLQueryItem(name: "q", value: q)) }
        let body = try ChatCoding.decoder().decode(Body.self, from: try await manageCall("GET", ["chat", "gifs"], query: items))
        return ChatGifPage(gifs: body.gifs, nextOffset: body.nextOffset)
    }

    // MARK: Presence

    public func chatPresence() async throws -> [ChatPresence] {
        struct Body: Decodable { var presence: [ChatPresence] }
        return try ChatCoding.decoder().decode(Body.self, from: try await manageCall("GET", ["chat", "presence"])).presence
    }

    public func chatPresenceSettings() async throws -> ChatPresenceSettings {
        try ChatCoding.decoder().decode(
            ChatPresenceSettings.self, from: try await manageCall("GET", ["chat", "presence", "settings"]))
    }

    /// Changes what is given: `status` `.some(nil)` goes back to automatic, `nil` leaves it.
    public func chatUpdatePresence(status: ChatPresenceStatus?? = nil, calendarDnd: Bool? = nil) async throws
        -> ChatPresenceSettings
    {
        struct Input: Encodable, Sendable {
            var status: ChatPresenceStatus??
            var calendarDnd: Bool?

            func encode(to encoder: any Encoder) throws {
                var c = encoder.container(keyedBy: Keys.self)
                switch status {
                case .some(.some(let value)): try c.encode(value, forKey: .status)
                case .some(.none): try c.encodeNil(forKey: .status)
                case .none: break
                }
                try c.encodeIfPresent(calendarDnd, forKey: .calendarDnd)
            }

            enum Keys: String, CodingKey { case status, calendarDnd }
        }
        let data = try await manageCall(
            "PATCH", ["chat", "presence", "settings"], body: Input(status: status, calendarDnd: calendarDnd))
        return try ChatCoding.decoder().decode(ChatPresenceSettings.self, from: data)
    }

    // MARK: Profile photo (shown in the chat only)

    public func chatProfiles() async throws -> [ChatProfile] {
        struct Body: Decodable { var profiles: [ChatProfile] }
        return try ChatCoding.decoder().decode(Body.self, from: try await manageCall("GET", ["chat", "profiles"])).profiles
    }

    /// Sets or replaces the user's chat photo: a JPEG or PNG, at most 5 MB (the server squares it to 256 pixels).
    public func chatUploadPhoto(_ data: Data, contentType: String) async throws -> ChatProfile {
        struct Body: Decodable { var profile: ChatProfile }
        let body = try await manageCall(
            "PUT", ["chat", "profile", "photo"], raw: RawBody(data: data, contentType: contentType))
        return try ChatCoding.decoder().decode(Body.self, from: body).profile
    }

    public func chatDeletePhoto() async throws {
        _ = try await manageCall("DELETE", ["chat", "profile", "photo"])
    }

    // MARK: Display name (PATCH /api/auth/profile)

    /// The body of the request: `displayName` is always sent, `null` when the name is blank (back to the username).
    static func displayNameBody(_ name: String?) throws -> Data {
        let trimmed = name?.trimmingCharacters(in: .whitespacesAndNewlines)
        let value: Any = trimmed?.isEmpty == false ? trimmed! : NSNull()
        return try JSONSerialization.data(withJSONObject: ["displayName": value])
    }

    /// Sets the name shown to the others (nil or blank: back to the username). Returns what the server kept.
    public func updateDisplayName(_ name: String?) async throws -> String? {
        struct Reply: Decodable { var displayName: String? }
        let data = try await manageCall(
            "PATCH", ["auth", "profile"], raw: RawBody(data: try Self.displayNameBody(name), contentType: "application/json"))
        return try JSONDecoder().decode(Reply.self, from: data).displayName
    }
}

extension PlimailClient {
    /// The webhooks of a team (`chat.webhooks`): `mine` says whether the caller made one, hence may delete its messages.
    public func chatWebhooks(conversationId: String) async throws -> [ChatWebhook] {
        struct Body: Decodable { var webhooks: [ChatWebhook] }
        let data = try await manageCall("GET", ["chat", "conversations", conversationId, "webhooks"], coded: true)
        return try ChatCoding.decoder().decode(Body.self, from: data).webhooks
    }
}

extension PlimailClient {
    /// A page of the posts of a posts channel, newest activity first. `before` is the `cursor` of the last post of the
    /// page before (`chat_not_posts` when the channel is not one).
    public func chatPosts(conversationId: String, before: String? = nil, limit: Int = 30) async throws -> ChatPostsPage {
        var query = [URLQueryItem(name: "limit", value: String(limit))]
        if let before { query.append(URLQueryItem(name: "before", value: before)) }
        let data = try await manageCall(
            "GET", ["chat", "conversations", conversationId, "posts"], query: query, coded: true)
        return try ChatCoding.decoder().decode(ChatPostsPage.self, from: data)
    }

    /// One post with its replies, oldest first (`chat_not_found` when the message is not a post of this channel).
    public func chatPost(conversationId: String, postId: String) async throws -> ChatPostDetail {
        let data = try await manageCall(
            "GET", ["chat", "conversations", conversationId, "posts", postId], coded: true)
        return try ChatCoding.decoder().decode(ChatPostDetail.self, from: data)
    }
}

extension PlimailClient {
    /// Takes a link card off the user's own message, for everyone (`chat.removePreview`). Returns the message as it is now.
    public func chatRemovePreview(conversationId: String, messageId: String, previewId: String) async throws -> ChatMessage {
        struct Body: Decodable { var message: ChatMessage }
        let data = try await manageCall(
            "DELETE", ["chat", "conversations", conversationId, "messages", messageId, "previews", previewId], coded: true)
        return try ChatCoding.decoder().decode(Body.self, from: data).message
    }
}
