public import Foundation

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
        return try await accountNotifications().first { $0.id == id }
    }

    /// `chatNotifications`: where the conversations without a choice of their own notify.
    public func chatDefaultNotifications() async throws -> ChatNotifications {
        ChatNotificationSources.usual(preferences: try await manageCall("GET", ["auth", "preferences"]))
    }

    /// Sets the phone's switch or the computer's of the default; the other stays as the server holds it now. The
    /// conversations that follow it change with it, and what they count: read them again afterwards.
    @discardableResult
    public func setChatDefaultNotifications(phone: Bool? = nil, computer: Bool? = nil) async throws -> ChatNotifications {
        let current = try await chatDefaultNotifications()
        let next = current.setting(phone: phone ?? current.phone).setting(computer: computer ?? current.computer)
        guard next != current else { return current }
        try await patchPreferences(["chatNotifications": next.rawValue])
        return next
    }
}

extension PlimailClient {
    /// What the home list needs from the preferences in one read: the user's order and the default of the whole chat.
    public func chatHomePreferences() async throws -> (order: ChatOrder, usual: ChatNotifications) {
        let data = try await manageCall("GET", ["auth", "preferences"])
        return (ChatOrder(preferences: data), ChatNotificationSources.usual(preferences: data))
    }
}
