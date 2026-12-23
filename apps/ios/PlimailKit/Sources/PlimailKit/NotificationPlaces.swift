public import Foundation

// Where a source notifies, the computer and the phone apart (specs/api/accounts.md#accountsupdate, chat.md#mute-and-hide):
// a mail account, a conversation, and the default of the whole Messagerie (`chatNotifications` of the preferences). The web
// shows two switches per source; the apps used to know muted or not. Pure, so that it is tested without the app.

extension ChatNotifications {
    /// A browser notifies (Web Push, and the page's own notification and sound).
    public var computer: Bool { self == .all || self == .computer }

    /// A native app notifies.
    public var phone: Bool { self == .all || self == .phone }

    /// The choice that two switches make.
    public init(computer: Bool, phone: Bool) {
        self = computer ? (phone ? .all : .computer) : (phone ? .phone : .off)
    }

    /// This choice with the phone's switch set, the computer's left as it is.
    public func setting(phone on: Bool) -> ChatNotifications { ChatNotifications(computer: computer, phone: on) }

    /// This choice with the computer's switch set, the phone's left as it is.
    public func setting(computer on: Bool) -> ChatNotifications { ChatNotifications(computer: on, phone: phone) }

    /// What the server stores for `notifications`: a value it does not know is left out rather than read as `all`.
    init?(known raw: Any?) {
        guard let text = raw as? String, let value = ChatNotifications(rawValue: text) else { return nil }
        self = value
    }
}

/// The notification choice of a mail account, as the list of accounts says it.
public struct AccountNotification: Equatable, Sendable {
    public var id: String
    /// What applies: `notifications`, else (a server before the places) on or off by `notifications_muted`.
    public var choice: ChatNotifications
    /// The server tells the computer from the phone. False on an older one: the account is on or off only, and the app
    /// keeps today's single switch.
    public var knowsPlaces: Bool

    public init(id: String, choice: ChatNotifications, knowsPlaces: Bool) {
        self.id = id
        self.choice = choice
        self.knowsPlaces = knowsPlaces
    }

    /// The accounts of `GET /api/accounts`; a row without an id is skipped, and anything unreadable gives none.
    public static func list(from data: Data) -> [AccountNotification] {
        guard let rows = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { return [] }
        return rows.compactMap { row in
            guard let id = row["id"] as? String, !id.isEmpty else { return nil }
            if let places = ChatNotifications(known: row["notifications"]) {
                return AccountNotification(id: id, choice: places, knowsPlaces: true)
            }
            let muted = (row["notifications_muted"] as? Bool) == true
            return AccountNotification(id: id, choice: muted ? .off : .all, knowsPlaces: false)
        }
    }

    /// The account with one switch set, as it will be once written: the other place stays. An older server has one switch,
    /// on or off, and whichever place is set says which.
    public func applying(phone: Bool? = nil, computer: Bool? = nil) -> AccountNotification {
        guard knowsPlaces else {
            guard let on = phone ?? computer else { return self }
            return AccountNotification(id: id, choice: on ? .all : .off, knowsPlaces: false)
        }
        let next = choice.setting(phone: phone ?? choice.phone).setting(computer: computer ?? choice.computer)
        return AccountNotification(id: id, choice: next, knowsPlaces: true)
    }

    /// What to write when the user sets one switch, from what the server holds now (read just before, so that what the
    /// other device changed meanwhile stays). Nil: nothing to write, the server already has it. On a server that knows
    /// the places the body carries `notifications` alone; on an older one `notifications_muted`, today's switch.
    public func change(phone: Bool? = nil, computer: Bool? = nil) -> Write? {
        let next = applying(phone: phone, computer: computer)
        guard next.choice != choice else { return nil }
        return knowsPlaces ? Write(notifications: next.choice.rawValue) : Write(notificationsMuted: next.choice == .off)
    }

    /// The body of `PUT /api/accounts/:id`: one key, whatever else the account holds stays as it is.
    public struct Write: Encodable, Equatable, Sendable {
        public var notifications: String?
        public var notificationsMuted: Bool?

        init(notifications: String? = nil, notificationsMuted: Bool? = nil) {
            self.notifications = notifications
            self.notificationsMuted = notificationsMuted
        }

        enum CodingKeys: String, CodingKey {
            case notifications
            case notificationsMuted = "notifications_muted"
        }
    }
}

extension ChatConversation {
    /// It has no choice of its own, as far as the user can tell: what applies is the default of the whole chat. The server
    /// keeps no choice when the default is chosen, so this is what the web compares too.
    public func followsDefault(_ usual: ChatNotifications) -> Bool { notificationChoice == usual }
}

/// The Messagerie's default and the conversations that differ from it.
public enum ChatNotificationSources {
    /// `chatNotifications` of the preferences (the whole object); `all` when absent, null or unknown.
    public static func usual(preferences data: Data?) -> ChatNotifications {
        guard let data, let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return .all }
        return ChatNotifications(known: root["chatNotifications"]) ?? .all
    }

    /// The conversations to list under the default: the ones with their own choice (not hidden ones, as on the web), and
    /// those the user just changed, which stay in sight whatever they became.
    public static func exceptions(
        _ conversations: [ChatConversation], usual: ChatNotifications, touched: Set<String> = []
    ) -> [ChatConversation] {
        conversations.filter { !$0.isHidden && (!$0.followsDefault(usual) || touched.contains($0.id)) }
    }
}
