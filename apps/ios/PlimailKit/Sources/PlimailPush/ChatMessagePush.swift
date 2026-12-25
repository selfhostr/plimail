import Foundation

// The push of a team chat message (specs/api/push.md#chat-message): decrypted like a new mail, shown by the
// Notification Service Extension, opened on the conversation by a tap. No CryptoKit here: tested on Linux too.

/// The decrypted `chat_message` push. `excerpt` only comes when the install registered with previews.
public struct ChatMessagePush: Decodable, Equatable, Sendable {
    public var v: Int
    public var type: String
    /// `chat:<conversationId>`: a newer message of the conversation replaces the previous notification.
    public var key: String
    public var conversationId: String
    public var messageId: String?
    public var authorName: String
    public var conversationName: String
    public var mention: Bool?
    public var excerpt: String?
    /// The icon's number (unread mail plus unread chat), when the server sends it.
    public var badgeCount: Int?
    /// Same as `badgeCount`, if a server ever sends the mail count on a chat push; used when `badgeCount` is absent.
    public var unreadCount: Int?

    public static let type = "chat_message"

    /// Nil for anything else than a version 1 `chat_message`, and for one without a conversation to open.
    public static func parse(_ plain: Data) -> ChatMessagePush? {
        guard let push = try? JSONDecoder().decode(ChatMessagePush.self, from: plain), push.v == 1,
            push.type == Self.type, !push.conversationId.isEmpty
        else { return nil }
        return push
    }
}

/// What the notification of a chat message shows and carries.
public struct ChatMessageNotification: Equatable, Sendable {
    public var title: String
    /// "Discussion", then the author when the title is the team's name.
    public var subtitle: String
    public var body: String
    public var threadIdentifier: String
    public var categoryIdentifier: String
    public var conversationId: String
    /// The icon's number, nil to leave the icon as it is.
    public var badge: Int?
    /// What the app reads back on a tap (`conversationId(userInfo:)`).
    public var userInfo: [String: String]

    public static let category = NotificationKind.chat.category
    public static let fallbackBody = String(localized: "Nouveau message", bundle: .module)
    /// The key the notification's `userInfo` carries the conversation under.
    public static let conversationKey = "chatConversationId"
    /// The pushed message, when the push names it: a posts channel opens the post if it is one.
    public static let messageKey = "chatMessageId"

    /// Title: the conversation's name, else the author's. Body: the excerpt, else "Nouveau message". Thread: the
    /// conversation, so its messages stack. `preview` leaves out what the user chose not to show, as for a mail: the text
    /// with `.sender`, the names too with `.hidden`, whatever the push carries.
    public init(_ push: ChatMessagePush, preview: NotificationPreview = .standard) {
        let name = push.conversationName.trimmingCharacters(in: .whitespacesAndNewlines)
        let author = push.authorName.trimmingCharacters(in: .whitespacesAndNewlines)
        let shownName = name.isEmpty ? author : name
        title = preview == .hidden || shownName.isEmpty ? Self.fallbackBody : shownName
        // A direct message's conversation is the author: no need to say it twice.
        subtitle = NotificationKind.chat.subtitle(
            detail: preview != .hidden && !name.isEmpty && name != author ? author : "")
        let excerpt = preview == .full ? push.excerpt?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "" : ""
        // « Nouveau message » once: not under itself.
        body = excerpt.isEmpty ? (title == Self.fallbackBody ? "" : Self.fallbackBody) : excerpt
        // Prefixed: a chat thread can never be a mail's ("account:...") nor the agenda's.
        threadIdentifier = NotificationKind.chat.threadPrefix + push.conversationId
        categoryIdentifier = Self.category
        conversationId = push.conversationId
        badge = (push.badgeCount ?? push.unreadCount).map { max($0, 0) }
        userInfo = [Self.conversationKey: push.conversationId]
        if let messageId = push.messageId, !messageId.isEmpty { userInfo[Self.messageKey] = messageId }
    }

    /// The conversation a delivered notification opens, nil for any other notification.
    public static func conversationId(userInfo: [AnyHashable: Any]) -> String? {
        (userInfo[conversationKey] as? String).flatMap { $0.isEmpty ? nil : $0 }
    }

    /// The message a delivered notification is about, nil when it does not say.
    public static func messageId(userInfo: [AnyHashable: Any]) -> String? {
        (userInfo[messageKey] as? String).flatMap { $0.isEmpty ? nil : $0 }
    }
}
