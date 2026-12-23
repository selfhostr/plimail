import Foundation

// What a read mail changes outside the list that shows it: the icon's badge, the other notifications of the same
// message, and the open list. Pure, so it is tested on Linux too.

/// The icon's badge: the server's unread count when it could be read, else a decrement that never goes below 0.
public enum MailBadge {
    public static func value(serverTotal: Int?, current: Int, markedRead: Int = 1) -> Int {
        if let serverTotal { return max(serverTotal, 0) }
        return max(current - max(markedRead, 0), 0)
    }
}

extension MailLink {
    /// The identifiers of the delivered notifications that stand for this message (a push can arrive twice).
    public static func identifiers(
        of messageId: String, in delivered: [(identifier: String, userInfo: [AnyHashable: Any])]
    ) -> [String] {
        let wanted = messageId.lowercased()
        return delivered.compactMap { item in
            MailLink(userInfo: item.userInfo)?.messageId == wanted ? item.identifier : nil
        }
    }
}

/// Posted once a message was marked read outside the list (the notification's action), so that the list the user
/// sees follows without waiting for the next sync.
public enum MailReadEvent {
    public static let name = Notification.Name("plimail.messageRead")
    private static let key = "messageId"

    public static func post(messageId: String, center: NotificationCenter = .default) {
        center.post(name: name, object: nil, userInfo: [key: messageId.lowercased()])
    }

    public static func messageId(_ notification: Notification) -> String? {
        notification.userInfo?[key] as? String
    }
}

/// The app icon's number: the unread INBOX mail plus the unread chat messages (what the chat tab shows). A part that
/// could not be read keeps its last known value, so it never blanks the other.
public enum AppBadge {
    /// Nil leaves the icon as it is: nothing known yet about the mail.
    /// - `mail`, `chat`: fresh reads, nil when unreadable. `lastMail`, `lastChat`: the previous known values.
    /// - `current`: the number on the icon now (a push may have set it). `markedRead`: mail just read here.
    public static func value(
        mail: Int?, chat: Int?, lastMail: Int? = nil, lastChat: Int? = nil, current: Int = 0, markedRead: Int = 0
    ) -> Int? {
        let mailPart = mail.map { max($0, 0) } ?? lastMail.map { max($0 - max(markedRead, 0), 0) }
        guard let mailPart else {
            // Mail never known: a read mail still lowers the icon, else it stays.
            guard markedRead > 0 else { return nil }
            return max(current - markedRead, 0)
        }
        // Chat unreadable and never known: what the icon holds beyond the mail it was set with (the mail just read
        // here was still in it).
        let mailBefore = lastMail ?? mailPart + max(markedRead, 0)
        let chatPart = chat.map { max($0, 0) } ?? lastChat ?? max(current - mailBefore, 0)
        return mailPart + chatPart
    }
}
