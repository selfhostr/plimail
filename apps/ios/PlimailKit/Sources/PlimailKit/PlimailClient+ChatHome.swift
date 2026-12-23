public import Foundation

// The calls behind the home list: mute and hide (specs/api/chat.md#chatsetconversationsettings, chat-rooms.md) and the
// user's own order (`chatOrder` of `GET /api/auth/preferences`, read only).

extension PlimailClient {
    /// What the server kept of the choices for a conversation. Left out stays as it is (`nil`).
    @discardableResult
    public func chatSetConversationSettings(
        id: String, notifications: ChatNotifications? = nil, hidden: Bool? = nil
    ) async throws -> (notifications: ChatNotifications, hidden: Bool) {
        struct Input: Encodable, Sendable {
            var notifications: ChatNotifications?
            var hidden: Bool?
        }
        struct Settings: Decodable {
            var notifications: ChatNotifications?
            var hidden: Bool?
        }
        struct Body: Decodable { var settings: Settings }
        let data = try await manageCall(
            "PATCH", ["chat", "conversations", id, "settings"], body: Input(notifications: notifications, hidden: hidden),
            coded: true)
        let settings = try ChatCoding.decoder().decode(Body.self, from: data).settings
        return (settings.notifications ?? notifications ?? .all, settings.hidden ?? hidden ?? false)
    }

    /// Takes a voice room off the user's own list, or puts it back (nothing to do with the room's `hidden` access).
    @discardableResult
    public func chatSetRoomSettings(id: String, hidden: Bool) async throws -> Bool {
        struct Input: Encodable, Sendable { var hidden: Bool }
        struct Body: Decodable {
            struct Settings: Decodable { var hidden: Bool? }
            var settings: Settings
        }
        let data = try await manageCall("PATCH", ["chat", "rooms", id, "settings"], body: Input(hidden: hidden), coded: true)
        return try ChatCoding.decoder().decode(Body.self, from: data).settings.hidden ?? hidden
    }

    /// The order the user gave the groups and the voice rooms (`chatOrder`); none when the server has no such preference.
    public func chatOrder() async throws -> ChatOrder {
        ChatOrder(preferences: try await manageCall("GET", ["auth", "preferences"]))
    }
}
