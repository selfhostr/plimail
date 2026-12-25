import Foundation

// What a push says once decrypted, and what the notification shows of it. No CryptoKit here: tested on Linux too.

/// The decrypted push for new mail (specs/api/push.md#payload).
public struct NewMailPush: Decodable, Equatable, Sendable {
    public var v: Int
    public var type: String
    public var accountId: String
    public var folder: String
    public var count: Int
    public var messageId: String
    public var unreadCount: Int?
    /// The icon's number: unread mail plus unread chat, left out by a server that does not send it or could not read
    /// a part. Wins over `unreadCount`, which counts the mail only.
    public var badgeCount: Int?
    /// Only when the install registered with previews.
    public var from: String?
    public var subject: String?
    /// The start of the text, when the server has it (only with previews too).
    public var preview: String?

    /// Nil for anything else than a version 1 `new_mail` (a later payload this app does not know).
    public static func parse(_ plain: Data) -> NewMailPush? {
        guard let push = try? JSONDecoder().decode(NewMailPush.self, from: plain), push.v == 1, push.type == "new_mail"
        else { return nil }
        return push
    }
}

/// The message a notification opens, carried in its `userInfo`. Both ids are UUIDs: anything else is dropped, so a
/// push never puts an arbitrary string into an API path.
public struct MailLink: Equatable, Hashable, Sendable {
    public var accountId: String
    public var messageId: String

    static let accountKey = "plimailAccountId"
    static let messageKey = "plimailMessageId"
    public static let folderKey = "plimailFolder"

    /// The folder a notification announced its message in, when the extension recorded it.
    public static func folder(in userInfo: [AnyHashable: Any]) -> String? {
        (userInfo[folderKey] as? String).flatMap { $0.isEmpty ? nil : $0 }
    }

    public init?(accountId: String, messageId: String) {
        guard UUID(uuidString: accountId) != nil, UUID(uuidString: messageId) != nil else { return nil }
        self.accountId = accountId.lowercased()
        self.messageId = messageId.lowercased()
    }

    public init?(userInfo: [AnyHashable: Any]) {
        guard let account = userInfo[Self.accountKey] as? String, let message = userInfo[Self.messageKey] as? String
        else { return nil }
        self.init(accountId: account, messageId: message)
    }

    public var userInfo: [String: String] { [Self.accountKey: accountId, Self.messageKey: messageId] }
}

/// What the notification shows. The app is French only for now, as are these words.
public struct MailNotification: Equatable, Sendable {
    public var title: String
    public var subtitle: String
    public var body: String
    /// iOS groups the notifications of one mail account together.
    public var threadIdentifier: String
    /// The icon's number: the push's `badgeCount` (mail and chat), else its `unreadCount` (the unread INBOX mail), else nil
    /// (the icon stays as it is).
    public var badge: Int?
    public var link: MailLink?
    /// The folder the mail arrived in, kept in the notification so that a move can be told from a read later.
    public var folder: String?
    /// The kind's sound and words only for a push that was read; the generic fallback cannot know its kind, so it
    /// stays neutral: the default sound, no kind in the subtitle.
    public var kind: NotificationKind? = .mail

    /// `UNNotificationCategory` of a new mail: its "Marquer comme lu" action.
    public static let category = NotificationKind.mail.category
    public static let markReadAction = "mark_read"
    public static let markReadTitle = String(localized: "Marquer comme lu", bundle: .module)
    /// What a locked screen shows when the system hides previews.
    public static let hiddenPreview = String(localized: "Nouveau message", bundle: .module)

    /// When the push cannot be read (other keys, damaged, a payload this version does not know): the words of a
    /// new mail, nothing else.
    public static let generic = MailNotification(
        title: String(localized: "Nouveau message", bundle: .module), subtitle: "", body: "", threadIdentifier: "plimail", badge: nil, link: nil,
        kind: nil)

    /// The sender as title when the push carries it, else the count ("Nouveau message", "3 nouveaux messages");
    /// the subject as text, then the start of the message under it. The same choices as the Android app's
    /// `MailNotice`. `preview` leaves out what the user chose not to show: the subject and the text with
    /// `.sender`, everything of the mail with `.hidden`, whatever the push carries.
    public init(_ push: NewMailPush, preview: NotificationPreview = .standard) {
        let count = max(push.count, 1)
        let countTitle = count == 1 ? String(localized: "Nouveau message", bundle: .module) : String(localized: "\(count) nouveaux messages", bundle: .module)
        let sender = preview == .hidden ? nil : push.from?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty
        title = sender ?? countTitle
        // The kind first ("Mail"), then the count when the title is the sender and several mails came.
        subtitle = NotificationKind.mail.subtitle(detail: sender != nil && count > 1 ? countTitle : "")
        if preview == .full {
            let lines = [push.subject, push.preview].compactMap { $0?.oneLine.nonEmpty }
            body = lines.joined(separator: "\n")
        } else {
            body = ""
        }
        threadIdentifier = NotificationKind.mail.threadPrefix + push.accountId.lowercased()
        badge = (push.badgeCount ?? push.unreadCount).map { max($0, 0) }
        link = MailLink(accountId: push.accountId, messageId: push.messageId)
        folder = push.folder
    }

    public init(
        title: String, subtitle: String, body: String, threadIdentifier: String, badge: Int?, link: MailLink?,
        folder: String? = nil, kind: NotificationKind? = .mail
    ) {
        self.kind = kind
        self.folder = folder
        self.title = title
        self.subtitle = subtitle
        self.body = body
        self.threadIdentifier = threadIdentifier
        self.badge = badge
        self.link = link
    }
}

/// Base64 without padding, with `-` and `_` (RFC 4648 §5).
public enum Base64URL {
    public static func encode(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    public static func decode(_ text: String) -> Data? {
        var base64 = text.trimmingCharacters(in: .whitespacesAndNewlines)
        while base64.hasSuffix("=") { base64.removeLast() }
        base64 = base64.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while base64.count % 4 != 0 { base64 += "=" }
        return Data(base64Encoded: base64)
    }
}

extension String {
    fileprivate var nonEmpty: String? { isEmpty ? nil : self }

    /// Its words on one line: a subject or a text's start may carry line breaks and runs of spaces.
    fileprivate var oneLine: String {
        split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    }
}
