public import Foundation

// Voice rooms of the team chat (specs/api/chat-rooms.md): the rooms the user may see, who is in each, and the
// short-lived token that lets the media connection in. Hand-written over `manageCall`, like the rest of the chat.

/// Who gets in. `org`: every member sees the room and enters it. `members`: only its members enter, the others see it
/// with a lock. `hidden`: only its members know it exists.
public enum ChatRoomAccess: String, Codable, Sendable, CaseIterable {
    case org, members, hidden

    public init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        // An access this app does not know is read as the strictest visible one: a lock, never an open door.
        self = ChatRoomAccess(rawValue: raw) ?? .members
    }
}

/// Someone in a room now.
public struct ChatRoomParticipant: Codable, Equatable, Sendable, Identifiable {
    public enum Kind: String, Codable, Sendable {
        case member, bot

        public init(from decoder: any Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = Kind(rawValue: raw) ?? .member
        }
    }

    /// The media identity: the user's id for a member, `bot:<id>` for a bot.
    public var identity: String
    public var kind: Kind
    /// Nil for a bot.
    public var userId: String?
    public var name: String
    public var joinedAt: String
    /// No open microphone.
    public var muted: Bool
    public var sharingScreen: Bool
    /// A camera is published and not muted; false from an older server, which does not send the field.
    public var camera: Bool
    /// What a bot shows on its tile (v2.5); nil: nothing, or an older server.
    public var status: ChatBotStatus?
    /// Their sound is off (chat.roomPresence); a deafened person is muted too. Absent from the server means false, so an
    /// older server changes nothing.
    public var deafened: Bool

    public var id: String { identity }

    public init(
        identity: String, kind: Kind = .member, userId: String? = nil, name: String, joinedAt: String = "",
        muted: Bool = false, sharingScreen: Bool = false, camera: Bool = false, status: ChatBotStatus? = nil,
        deafened: Bool = false
    ) {
        self.deafened = deafened
        self.camera = camera
        self.status = status
        self.identity = identity
        self.kind = kind
        self.userId = userId
        self.name = name
        self.joinedAt = joinedAt
        self.muted = muted
        self.sharingScreen = sharingScreen
    }

    private enum CodingKeys: String, CodingKey { case identity, kind, userId, name, joinedAt, muted, sharingScreen, camera, status, deafened }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        identity = try c.decode(String.self, forKey: .identity)
        kind = try c.decodeIfPresent(Kind.self, forKey: .kind) ?? .member
        userId = try c.decodeIfPresent(String.self, forKey: .userId)
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? identity
        joinedAt = try c.decodeIfPresent(String.self, forKey: .joinedAt) ?? ""
        muted = try c.decodeIfPresent(Bool.self, forKey: .muted) ?? false
        sharingScreen = try c.decodeIfPresent(Bool.self, forKey: .sharingScreen) ?? false
        camera = (try? c.decodeIfPresent(Bool.self, forKey: .camera)) ?? false
        // A status this app cannot read is no status: the tile stays right.
        status = (try? c.decodeIfPresent(ChatBotStatus.self, forKey: .status)) ?? nil
        deafened = (try? c.decodeIfPresent(Bool.self, forKey: .deafened)) ?? false
    }
}

public struct ChatRoom: Codable, Equatable, Sendable, Identifiable {
    /// Most people a room may hold when it sets no limit (`CHAT_ROOM_LIMIT_MAX`).
    public static let hardLimit = 50
    public static let nameMax = 80
    public static let limitRange = 2...50

    public var id: String
    public var name: String
    public var access: ChatRoomAccess
    /// Most people at once; nil: `hardLimit`.
    public var limit: Int?
    public var createdBy: String?
    /// The caller may enter.
    public var canJoin: Bool
    /// The caller may rename, configure and delete the room, and remove or mute people.
    public var canManage: Bool
    /// The members of a `members` or `hidden` room; empty for `org`, and for a caller who may not enter.
    public var memberIds: [String]
    /// Who is in it now, by arrival. Empty for a caller who may not enter.
    public var participants: [ChatRoomParticipant]
    /// The caller took it off their own list (`chat.setRoomSettings`); false from an older server.
    public var hidden: Bool

    public init(
        id: String, name: String, access: ChatRoomAccess = .org, limit: Int? = nil, createdBy: String? = nil,
        canJoin: Bool = true, canManage: Bool = false, memberIds: [String] = [], participants: [ChatRoomParticipant] = [],
        hidden: Bool = false
    ) {
        self.hidden = hidden
        self.id = id
        self.name = name
        self.access = access
        self.limit = limit
        self.createdBy = createdBy
        self.canJoin = canJoin
        self.canManage = canManage
        self.memberIds = memberIds
        self.participants = participants
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, access, limit, createdBy, canJoin, canManage, memberIds, participants, hidden
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        access = try c.decodeIfPresent(ChatRoomAccess.self, forKey: .access) ?? .members
        limit = try c.decodeIfPresent(Int.self, forKey: .limit)
        createdBy = try c.decodeIfPresent(String.self, forKey: .createdBy)
        canJoin = try c.decodeIfPresent(Bool.self, forKey: .canJoin) ?? false
        canManage = try c.decodeIfPresent(Bool.self, forKey: .canManage) ?? false
        memberIds = try c.decodeIfPresent([String].self, forKey: .memberIds) ?? []
        participants = try c.decodeIfPresent([Lossy<ChatRoomParticipant>].self, forKey: .participants)?.compactMap(\.value) ?? []
        hidden = try c.decodeIfPresent(Bool.self, forKey: .hidden) ?? false
    }

    /// The most people at once.
    public var capacity: Int { limit ?? Self.hardLimit }

    /// The room has no place left for someone who is not in it.
    public var isFull: Bool { participants.count >= capacity }

    /// « n / limit » for a limited room, nil for one without a limit.
    public var occupancy: (count: Int, limit: Int)? {
        limit.map { (participants.count, $0) }
    }

    public var sharers: [ChatRoomParticipant] { participants.filter(\.sharingScreen) }
    public var cameras: [ChatRoomParticipant] { participants.filter(\.camera) }

    /// The rooms by name, as the server sorts them (case and accents ignored).
    public static func sorted(_ rooms: [ChatRoom]) -> [ChatRoom] {
        rooms.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }
}

/// What the media client needs to connect: the media server's address, a token good for about a minute, and the
/// identity the user has in the room.
public struct ChatRoomJoin: Codable, Equatable, Sendable {
    public var url: String
    public var token: String
    public var identity: String

    public init(url: String, token: String, identity: String) {
        self.url = url
        self.token = token
        self.identity = identity
    }
}

/// One element of a list that is dropped, not fatal, when it does not decode.
struct Lossy<Value: Decodable>: Decodable {
    var value: Value?

    init(from decoder: any Decoder) throws {
        value = try? decoder.singleValueContainer().decode(Value.self)
    }
}

/// What a room's name and members may be, checked here before the server says no.
public enum ChatRoomRules {
    /// The name trimmed, or nil when it is empty or too long.
    public static func cleanName(_ raw: String) -> String? {
        let name = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return name.isEmpty || name.count > ChatRoom.nameMax ? nil : name
    }

    /// `text` as a limit: empty is no limit (`.some(nil)`), a number from 2 to 50 is that number, anything else is
    /// invalid (nil).
    public static func parseLimit(_ text: String) -> Int?? {
        let trimmed = text.trimmingCharacters(in: .whitespaces)
        if trimmed.isEmpty { return .some(nil) }
        guard let number = Int(trimmed), ChatRoom.limitRange.contains(number) else { return nil }
        return .some(number)
    }
}
