public import Foundation

/// What the server's WebSocket (`/ws`, specs/ws.md) says that matters to the lists: only hints, "something changed,
/// read again", plus the flags that the lists can apply without asking. Pure, so it is tested on Linux too.
public enum LiveEvent: Equatable, Sendable {
    /// The socket opened. After the first one, anything may have been missed: read again.
    case connected
    /// New mail in an account.
    case newMessages(accountId: String)
    /// Flags changed by an action (here or on another device): applied to the rows at once.
    case flags([FlagChange])
    /// Mail was moved, deleted, synced or read elsewhere: the lists read again.
    case mailboxChanged
    /// A calendar account was added, changed or removed elsewhere, or its first sync ended: the agenda reads again.
    case agendaChanged
    /// The team chat: a message, a read mark moved elsewhere, or a change of the conversations.
    case chat(ChatEvent)
    /// Someone is typing in a conversation, or in the replies of a post (`chat_typing`, specs/ws.md#chat_typing).
    case typing(ChatTypingEvent)
    /// The server closed or refused the socket because the session is over for it: worth asking `auth.me` at once.
    case sessionRefused

    /// What a closed socket says: `1008` « Unauthorized » (specs/ws.md). The other policy closures (« Forbidden », too many
    /// connections) and a lost connection say nothing of the session.
    public static func closed(code: Int, reason: Data?) -> LiveEvent? {
        guard code == 1008, let reason, String(decoding: reason, as: UTF8.self) == "Unauthorized" else { return nil }
        return .sessionRefused
    }

    public struct FlagChange: Equatable, Sendable {
        public var id: String
        public var isRead: Bool?
        public var isStarred: Bool?
        public var labels: [String]?
        /// Set once a reply, a reply to all or a forward of the message left; absent from older servers.
        public var isAnswered: Bool?
        public var isRepliedAll: Bool?
        public var isForwarded: Bool?

        public init(
            id: String, isRead: Bool? = nil, isStarred: Bool? = nil, labels: [String]? = nil, isAnswered: Bool? = nil,
            isRepliedAll: Bool? = nil, isForwarded: Bool? = nil
        ) {
            self.isAnswered = isAnswered
            self.isRepliedAll = isRepliedAll
            self.isForwarded = isForwarded
            self.id = id
            self.isRead = isRead
            self.isStarred = isStarred
            self.labels = labels
        }
    }

    /// Nil for a frame the app has no use for (`pong`, folder counts, drafts, backfill progress...).
    public static func parse(_ frame: Data) -> LiveEvent? {
        guard let object = (try? JSONSerialization.jsonObject(with: frame)) as? [String: Any],
            let type = object["type"] as? String
        else { return nil }
        switch type {
        case "connected": return .connected
        case "new_messages":
            return (object["accountId"] as? String).map { .newMessages(accountId: $0) }
        case "message_flags":
            let changes = (object["changes"] as? [[String: Any]] ?? []).compactMap { raw -> FlagChange? in
                guard let id = raw["id"] as? String else { return nil }
                return FlagChange(
                    id: id, isRead: raw["is_read"] as? Bool, isStarred: raw["is_starred"] as? Bool,
                    labels: raw["labels"] as? [String], isAnswered: raw["is_answered"] as? Bool,
                    isRepliedAll: raw["is_replied_all"] as? Bool, isForwarded: raw["is_forwarded"] as? Bool)
            }
            return changes.isEmpty ? nil : .flags(changes)
        case "chat": return ChatEvent.parse(object).map { .chat($0) }
        case "chat_typing":
            guard let conversationId = object["conversationId"] as? String, let userId = object["userId"] as? String,
                let name = object["name"] as? String
            else { return nil }
            return .typing(
                ChatTypingEvent(
                    conversationId: conversationId, parentId: object["parentId"] as? String, userId: userId, name: name))
        case "sync_complete", "flags_synced", "folders_synced", "folder_updated", "folder_emptied", "snooze_wakeup":
            return .mailboxChanged
        case "accounts_changed" where object["kind"] as? String == "calendar": return .agendaChanged
        default: return nil
        }
    }
}
