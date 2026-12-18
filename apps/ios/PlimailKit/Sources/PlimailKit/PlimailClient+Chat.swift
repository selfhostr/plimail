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

    /// The `limit` messages just before `before` (the newest ones without it), oldest first.
    public func chatMessages(conversationId: String, before: String? = nil, limit: Int = 50) async throws -> ChatPage {
        struct Body: Decodable {
            var messages: [ChatMessage]
            var hasMore: Bool
        }
        var query = [URLQueryItem(name: "limit", value: String(limit))]
        if let before { query.append(URLQueryItem(name: "before", value: before)) }
        let data = try await manageCall("GET", ["chat", "conversations", conversationId, "messages"], query: query)
        let body = try ChatCoding.decoder().decode(Body.self, from: data)
        return ChatPage(messages: body.messages, hasMore: body.hasMore)
    }

    /// Sends `text` and the files uploaded to this conversation (`attachmentIds`, in this order).
    public func chatSend(conversationId: String, text: String, attachmentIds: [String] = []) async throws -> ChatMessage {
        struct Input: Encodable, Sendable {
            var text: String
            var attachmentIds: [String]?
        }
        struct Body: Decodable { var message: ChatMessage }
        let data = try await manageCall(
            "POST", ["chat", "conversations", conversationId, "messages"],
            body: Input(text: text, attachmentIds: attachmentIds.isEmpty ? nil : attachmentIds))
        return try ChatCoding.decoder().decode(Body.self, from: data).message
    }

    public func chatMarkRead(conversationId: String, seq: String) async throws {
        struct Input: Encodable, Sendable { var seq: String }
        _ = try await manageCall("POST", ["chat", "conversations", conversationId, "read"], body: Input(seq: seq))
    }

    /// The direct message with `userId`, created the first time.
    public func chatOpenDirect(userId: String) async throws -> ChatConversation {
        struct Input: Encodable, Sendable { var userId: String }
        struct Body: Decodable { var conversation: ChatConversation }
        let data = try await manageCall("POST", ["chat", "directs"], body: Input(userId: userId))
        return try ChatCoding.decoder().decode(Body.self, from: data).conversation
    }

    /// A group (a team): organisation admins only (`403 chat_admin_required` otherwise). Its members get it in their list.
    public func chatCreateTeam(name: String, memberIds: [String]) async throws -> ChatTeam {
        struct Input: Encodable, Sendable {
            var name: String
            var memberIds: [String]
        }
        struct Body: Decodable { var team: ChatTeam }
        let data = try await manageCall("POST", ["chat", "teams"], body: Input(name: name, memberIds: memberIds))
        return try ChatCoding.decoder().decode(Body.self, from: data).team
    }

    // MARK: Files

    /// Uploads a file to a conversation (the raw bytes, the name in `X-Filename`); `progress` gets 0 to 1. It is sent
    /// with a message (`chatSend`) or dropped (`chatDeleteAttachment`).
    public func chatUpload(
        conversationId: String, filename: String, contentType: String, data: Data,
        progress: (@Sendable (Double) -> Void)? = nil
    ) async throws -> ChatAttachment {
        struct Body: Decodable { var attachment: ChatAttachment }
        let encoded = Self.uploadName(filename)
            .addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(.init(charactersIn: "-_.!~*'()"))) ?? "file"
        let raw = RawBody(data: data, contentType: contentType, headers: ["X-Filename": encoded], progress: progress)
        let body = try await manageCall("POST", ["chat", "conversations", conversationId, "attachments"], raw: raw)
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
