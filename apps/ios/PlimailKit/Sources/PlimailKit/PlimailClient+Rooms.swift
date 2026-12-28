public import Foundation

// The voice rooms' calls (specs/api/chat-rooms.md). Every one answers 404 `chat_rooms_unavailable` when the server has no
// media server, and 404 `chat_not_found` outside an organisation or for a room the user may not know.

extension PlimailClient {
    public func chatRooms() async throws -> [ChatRoom] {
        struct Body: Decodable { var rooms: [Lossy<ChatRoom>] }
        let data = try await manageCall("GET", ["chat", "rooms"], coded: true)
        return try ChatCoding.decoder().decode(Body.self, from: data).rooms.compactMap(\.value)
    }

    /// Makes a room. `memberIds` is ignored by the server for `org`. `ChatAPIError` for `chat_room_exists`,
    /// `chat_room_limit`.
    public func chatCreateRoom(
        name: String, access: ChatRoomAccess, memberIds: [String]? = nil, limit: Int? = nil
    ) async throws -> ChatRoom {
        struct Input: Encodable, Sendable {
            var name: String
            var access: ChatRoomAccess
            var memberIds: [String]?
            var limit: Int?

            // `limit` is sent as null for "no limit" only on an update; a new room without one sends nothing.
            func encode(to encoder: any Encoder) throws {
                var c = encoder.container(keyedBy: Keys.self)
                try c.encode(name, forKey: .name)
                try c.encode(access, forKey: .access)
                try c.encodeIfPresent(memberIds, forKey: .memberIds)
                try c.encodeIfPresent(limit, forKey: .limit)
            }
            enum Keys: String, CodingKey { case name, access, memberIds, limit }
        }
        struct Body: Decodable { var room: ChatRoom }
        let data = try await manageCall(
            "POST", ["chat", "rooms"], body: Input(name: name, access: access, memberIds: memberIds, limit: limit),
            coded: true)
        return try ChatCoding.decoder().decode(Body.self, from: data).room
    }

    /// Changes a room: every field is optional, `memberIds` replaces the list. `limit` is `.some(nil)` to remove the
    /// limit and `nil` to leave it. Its creator or an organisation admin only (`chat_room_manager_required`).
    public func chatUpdateRoom(
        id: String, name: String? = nil, access: ChatRoomAccess? = nil, memberIds: [String]? = nil, limit: Int?? = nil
    ) async throws -> ChatRoom {
        struct Input: Encodable, Sendable {
            var name: String?
            var access: ChatRoomAccess?
            var memberIds: [String]?
            var limit: Int??

            func encode(to encoder: any Encoder) throws {
                var c = encoder.container(keyedBy: Keys.self)
                try c.encodeIfPresent(name, forKey: .name)
                try c.encodeIfPresent(access, forKey: .access)
                try c.encodeIfPresent(memberIds, forKey: .memberIds)
                switch limit {
                case .none: break
                case .some(.none): try c.encodeNil(forKey: .limit)
                case .some(.some(let value)): try c.encode(value, forKey: .limit)
                }
            }
            enum Keys: String, CodingKey { case name, access, memberIds, limit }
        }
        struct Body: Decodable { var room: ChatRoom }
        let data = try await manageCall(
            "PATCH", ["chat", "rooms", id], body: Input(name: name, access: access, memberIds: memberIds, limit: limit),
            coded: true)
        return try ChatCoding.decoder().decode(Body.self, from: data).room
    }

    /// Deletes a room; everyone in it is disconnected.
    public func chatDeleteRoom(id: String) async throws {
        _ = try await manageCall("DELETE", ["chat", "rooms", id], coded: true)
    }

    /// The address and the token of the media connection, good for about a minute: connect at once. One call per user:
    /// entering leaves the room they were in, on any device. `ChatAPIError` for `chat_room_forbidden` (403),
    /// `chat_room_full` (409), `rate_limited` (429), `chat_rooms_unreachable` (502).
    public func chatJoinRoom(id: String) async throws -> ChatRoomJoin {
        let data = try await manageCall("POST", ["chat", "rooms", id, "join"], coded: true)
        return try ChatCoding.decoder().decode(ChatRoomJoin.self, from: data)
    }

    /// A manager closes someone's microphone (they can open it again themselves).
    public func chatMuteRoomParticipant(roomId: String, identity: String) async throws {
        _ = try await manageCall("POST", ["chat", "rooms", roomId, "participants", identity, "mute"], coded: true)
    }

    /// A manager takes someone out of the room; to keep them out, change the access.
    public func chatRemoveRoomParticipant(roomId: String, identity: String) async throws {
        _ = try await manageCall("DELETE", ["chat", "rooms", roomId, "participants", identity], coded: true)
    }

    /// Tells the others that the user turned their sound off (`true`) or on again, in the room they are in
    /// (`chat.roomPresence`). Per session, in memory on the server: send it again after a reconnection. `ChatAPIError` 404
    /// when the user is not in that room with this session or the server is older; 429 `rate_limited`.
    public func chatRoomPresence(roomId: String, deafened: Bool) async throws {
        struct Input: Encodable, Sendable { var deafened: Bool }
        _ = try await manageCall("POST", ["chat", "rooms", roomId, "presence"], body: Input(deafened: deafened), coded: true)
    }
}
