import Foundation

// The calls behind the notification places: the accounts' choices and the default of the whole Messagerie. A change reads
// the server first and writes only the place the user touched, so that the computer's choice is never put back to what this
// phone last saw.

extension PlimailClient {
    /// The notification choice of every account.
    public func accountNotifications() async throws -> [AccountNotification] {
        AccountNotification.list(from: try await manageCall("GET", ["accounts"]))
    }

    /// Sets the phone's switch or the computer's of an account; the other stays as the server holds it now. Returns the
    /// account as stored (nil when it is gone).
    @discardableResult
    public func setAccountNotifications(id: String, phone: Bool? = nil, computer: Bool? = nil) async throws
        -> AccountNotification?
    {
        guard let current = try await accountNotifications().first(where: { $0.id == id }) else { return nil }
        guard let body = current.change(phone: phone, computer: computer) else { return current }
        _ = try await manageCall("PUT", ["accounts", id], body: body)
        // It is written: a failure to read it back is not a refusal.
        guard let list = try? await accountNotifications() else { return current.applying(phone: phone, computer: computer) }
        return list.first { $0.id == id }
    }

    /// `chatNotifications`: where the conversations without a choice of their own notify.
    public func chatDefaultNotifications() async throws -> ChatNotifications {
        ChatNotificationSources.usual(preferences: try await manageCall("GET", ["auth", "preferences"]))
    }

    /// Sets the phone's switch or the computer's of the default; the other stays as the server holds it now. The
    /// conversations that follow it change with it, and what they count: read them again afterwards. A server that does not
    /// know the default says « ok » and keeps nothing: `rejected(Self.usualUnknown)`.
    @discardableResult
    public func setChatDefaultNotifications(phone: Bool? = nil, computer: Bool? = nil) async throws -> ChatNotifications {
        let current = try await chatDefaultNotifications()
        let next = current.setting(phone: phone ?? current.phone).setting(computer: computer ?? current.computer)
        guard next != current else { return current }
        try await patchPreferences(["chatNotifications": next.rawValue])
        if let stored = try? await manageCall("GET", ["auth", "preferences"]), !ChatNotificationSources.hasUsual(preferences: stored) {
            throw PlimailError.rejected(Self.usualUnknown, message: nil)
        }
        return next
    }

    /// The refusal of a server older than the default of the chat's notifications.
    public static let usualUnknown = "chatNotificationsUnknown"

    /// Sets the phone's switch or the computer's of a conversation. The other one is taken from what the server holds now,
    /// not from what this phone last read: the computer may have changed it meanwhile.
    public func chatSetPlace(id: String, phone: Bool? = nil, computer: Bool? = nil) async throws {
        guard let current = try await chatConversations().first(where: { $0.id == id })?.notificationChoice else {
            throw PlimailError.rejected("notFound", message: nil)
        }
        let next = current.setting(phone: phone ?? current.phone).setting(computer: computer ?? current.computer)
        guard next != current else { return }
        try await chatSetConversationSettings(id: id, notifications: next)
    }
}

/// What the home list needs from the preferences: the user's order and the default of the whole chat.
public struct ChatHomePreferences: Equatable, Sendable {
    public var order: ChatOrder
    public var usual: ChatNotifications
    /// Whether the server has that default (`ChatNotificationSources.knowsUsual`); nil when nothing says.
    public var knowsUsual: Bool?
}

extension PlimailClient {
    /// `knowsUsual`: what is known already, so that the accounts are read only when the preferences do not tell.
    public func chatHomePreferences(knowsUsual: Bool? = nil) async throws -> ChatHomePreferences {
        let data = try await manageCall("GET", ["auth", "preferences"])
        var knows = ChatNotificationSources.hasUsual(preferences: data) ? true : knowsUsual
        if knows == nil, let accounts = try? await accountNotifications() {
            knows = ChatNotificationSources.knowsUsual(preferences: data, accounts: accounts)
        }
        return ChatHomePreferences(
            order: ChatOrder(preferences: data), usual: ChatNotificationSources.usual(preferences: data), knowsUsual: knows)
    }
}
