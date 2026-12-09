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
