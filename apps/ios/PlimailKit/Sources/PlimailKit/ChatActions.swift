import Foundation

// What the user may do with a whole conversation: mark it unread again, leave a channel, delete a channel, delete a direct
// message for oneself (specs/api/chat.md#chatmarkunread, #chatleaveteam, #chatdeleteteam, #chatdeletedirect). Asked in
// advance so that the menus only offer what will work; the server stays the judge.

/// How a conversation leaves the user's list for good.
public enum ChatRemoval: String, Sendable, Equatable {
    case leaveChannel, deleteChannel, deleteDirect
}

public enum ChatConversationActions {
    /// What the menus offer to take `conversation` away, the mildest first. The bot channel is never left nor deleted, an
    /// organisation admin stays in every channel. Deleting a channel is an older route, offered without
    /// `features.conversationActions`.
    public static func removals(for conversation: ChatConversation, me: ChatMe?) -> [ChatRemoval] {
        guard let me else { return [] }
        let newer = me.features.conversationActions
        switch conversation.kind {
        case .direct:
            return newer ? [.deleteDirect] : []
        case .team:
            guard !conversation.isBotChannel else { return [] }
            var found: [ChatRemoval] = []
            if newer, !me.isAdmin { found.append(.leaveChannel) }
            if conversation.canBeManaged(by: me.userId, isAdmin: me.isAdmin) { found.append(.deleteChannel) }
            return found
        }
    }

    /// « Marquer comme non lu »: nothing is unread and the last message is someone else's. Not in the bot channel, where only
    /// a mention can be unread and the list does not say whether there is one.
    public static func mayMarkUnread(_ conversation: ChatConversation, me: ChatMe?) -> Bool {
        guard let me, me.features.conversationActions, !conversation.isBotChannel, !conversation.holdsUnread,
            let last = conversation.lastMessage
        else { return false }
        return last.authorId != me.userId
    }
}

extension ChatConversation {
    /// What the list shows at once when the user marks the conversation unread; the server then counts.
    public mutating func countUnread() {
        if isMuted || isHidden { hasNew = true } else { unread = max(unread, 1) }
    }
}

extension ChatThread {
    /// A thread read again, after the newest page turned out to hold everything the user may see: what was on hand before the
    /// read (`before`) and is not in the page was cleared on another device (a direct message deleted, then written to
    /// again), and goes. What arrived while the page was on its way stays.
    public static func withoutCleared(
        _ thread: [ChatMessage], before: Set<String>, page: [ChatMessage]
    ) -> [ChatMessage] {
        let there = Set(page.map(\.id))
        return thread.filter { !before.contains($0.id) || there.contains($0.id) }
    }
}
