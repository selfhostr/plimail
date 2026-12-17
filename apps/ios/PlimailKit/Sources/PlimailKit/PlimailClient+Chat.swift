public import Foundation

// The chat's calls (specs/api/chat.md). A user in no organisation gets `org: nil` from `chatMe`; every other call
// then answers 404 `chat_not_found`.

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

    public func chatSend(conversationId: String, text: String) async throws -> ChatMessage {
        struct Input: Encodable, Sendable { var text: String }
        struct Body: Decodable { var message: ChatMessage }
        let data = try await manageCall(
            "POST", ["chat", "conversations", conversationId, "messages"], body: Input(text: text))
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
}
