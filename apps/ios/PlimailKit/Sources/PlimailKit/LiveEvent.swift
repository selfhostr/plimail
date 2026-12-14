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

    public struct FlagChange: Equatable, Sendable {
        public var id: String
        public var isRead: Bool?
        public var isStarred: Bool?
        public var labels: [String]?

        public init(id: String, isRead: Bool? = nil, isStarred: Bool? = nil, labels: [String]? = nil) {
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
                    labels: raw["labels"] as? [String])
            }
            return changes.isEmpty ? nil : .flags(changes)
        case "sync_complete", "flags_synced", "folders_synced", "folder_updated", "folder_emptied", "snooze_wakeup":
            return .mailboxChanged
        default: return nil
        }
    }
}
