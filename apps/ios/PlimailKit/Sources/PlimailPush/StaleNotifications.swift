import Foundation

// Which delivered notifications no longer stand for an unread message of the folder they announced. Pure, so it is
// tested on Linux too. The rule is "remove only what is known to be stale": a message the app could not look up
// keeps its notification, so a new mail is never taken off the screen by mistake.

/// A delivered new-mail notification.
public struct DeliveredMail: Equatable, Sendable {
    public var identifier: String
    public var link: MailLink
    /// The folder the push announced it in (the notification's `userInfo`), when known.
    public var folder: String?

    public init(identifier: String, link: MailLink, folder: String?) {
        self.identifier = identifier
        self.link = link
        self.folder = folder
    }

    /// Nil for a notification that is not a new mail of Plimail.
    public init?(identifier: String, userInfo: [AnyHashable: Any]) {
        guard let link = MailLink(userInfo: userInfo) else { return nil }
        self.init(identifier: identifier, link: link, folder: MailLink.folder(in: userInfo))
    }
}

/// What the server says of a message now.
public enum MailState: Equatable, Sendable {
    case unread(folder: String)
    case read
    /// The server does not know the message any more (deleted, or moved under another id).
    case gone
    /// The lookup failed (offline, server error): nothing is concluded.
    case unknown
}

public enum StaleNotifications {
    /// The identifiers to take off the screen: the message is gone or read, or it is unread but no longer in the
    /// folder the notification announced it in (moved, archived, trashed). A message missing from `states`, or
    /// `.unknown`, keeps its notification.
    public static func identifiers(delivered: [DeliveredMail], states: [String: MailState]) -> [String] {
        delivered.compactMap { item in
            switch states[item.link.messageId] {
            case .gone?, .read?: return item.identifier
            case .unread(let folder)?:
                guard let announced = item.folder, announced.caseInsensitiveCompare(folder) != .orderedSame
                else { return nil }
                return item.identifier
            case .unknown?, nil: return nil
            }
        }
    }
}

/// A delivered chat notification.
public struct DeliveredChat: Equatable, Sendable {
    public var identifier: String
    public var conversationId: String

    public init(identifier: String, conversationId: String) {
        self.identifier = identifier
        self.conversationId = conversationId
    }

    /// Nil for a notification that is not a chat message of Plimail.
    public init?(identifier: String, userInfo: [AnyHashable: Any]) {
        guard let conversation = ChatMessageNotification.conversationId(userInfo: userInfo) else { return nil }
        self.init(identifier: identifier, conversationId: conversation)
    }
}

extension StaleNotifications {
    /// The chat notifications to take off the screen: their conversation has nothing unread (read on another device), or
    /// the user is no longer in it. `unread` is the whole conversation list, count by id; nil when it could not be read:
    /// then every notification stays.
    public static func identifiers(chats: [DeliveredChat], unread: [String: Int]?) -> [String] {
        guard let unread else { return [] }
        let counts = Dictionary(unread.map { ($0.key.lowercased(), $0.value) }, uniquingKeysWith: max)
        return chats.filter { (counts[$0.conversationId.lowercased()] ?? 0) == 0 }.map(\.identifier)
    }
}

/// The silent push of the instance (`mail_changed`, `chat_read`): `content-available` and no alert.
public enum SilentPush {
    public static func isMailChanged(userInfo: [AnyHashable: Any]) -> Bool {
        guard let aps = userInfo["aps"] as? [AnyHashable: Any], aps["alert"] == nil else { return false }
        if let flag = aps["content-available"] as? Int { return flag == 1 }
        if let flag = aps["content-available"] as? NSNumber { return flag.intValue == 1 }
        return false
    }
}
