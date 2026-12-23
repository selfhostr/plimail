public import Foundation

// The chat home list as the user arranged it (specs/api/chat.md#mute-and-hide, auth.md `chatOrder`): what is hidden,
// what is muted, the personal order of the groups and of the voice rooms, and the people. Pure, so that it is tested
// without the app.

/// Where a new message notifies the user: `all`, the browsers only (`computer`), the native apps only (`phone`) or
/// nowhere (`off`, sent as `none`: the conversation is muted). An unknown value from a newer server reads as `all`.
public enum ChatNotifications: String, Codable, Sendable, CaseIterable {
    case all, computer, phone
    case off = "none"

    public init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = ChatNotifications(rawValue: raw) ?? .all
    }
}

extension ChatConversation {
    /// Off the user's list: it is under « Salons masqués ».
    public var isHidden: Bool { hidden == true }

    /// Muted everywhere (`notifications: none`): its row is grey, with a bell crossed out.
    public var isMuted: Bool { notificationChoice == .off }

    /// What `notifications` is, `all` when the server says nothing.
    public var notificationChoice: ChatNotifications { notifications ?? .all }

    /// Something new in a muted or hidden conversation: the dot of its row.
    public var hasNewWhileQuiet: Bool { (isMuted || isHidden) && (hasNew == true || unread > 0) }

    /// What the conversation adds to the app's badge. The server already sends 0 for a muted or hidden one; this keeps the
    /// count right whatever it sends (a server that does not know the setting sends neither). The bot channel counts
    /// only its mentions. With `computer` or `phone` the counts stay.
    public var badgeCount: Int {
        if isMuted || isHidden { return 0 }
        return isBotChannel && !mentioned ? 0 : unread
    }

    /// The same conversation with a choice applied at once, before the server answers: a conversation turned quiet counts
    /// nothing and says that it holds something new, as the server will.
    public func applying(notifications: ChatNotifications? = nil, hidden: Bool? = nil) -> ChatConversation {
        var next = self
        if let notifications { next.notifications = notifications }
        if let hidden { next.hidden = hidden }
        if next.isMuted || next.isHidden {
            if !(isMuted || isHidden) { next.hasNew = (hasNew == true) || unread > 0 }
            next.unread = 0
            next.mentioned = false
        }
        return next
    }
}

/// The preference `chatOrder`: the ids of the groups and of the voice rooms in the order the user gave them on the web.
public struct ChatOrder: Equatable, Sendable {
    public var teams: [String]
    public var rooms: [String]

    public init(teams: [String] = [], rooms: [String] = []) {
        self.teams = teams
        self.rooms = rooms
    }

    /// From the JSON of the preferences (the whole object or `chatOrder` itself): anything that is not a list of ids is
    /// left out, duplicates too. Nil or unreadable gives no order.
    public init(preferences data: Data?) {
        guard let data, let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            self.init()
            return
        }
        let value = (root["chatOrder"] as? [String: Any]) ?? root
        self.init(teams: Self.ids(value["teams"]), rooms: Self.ids(value["rooms"]))
    }

    private static func ids(_ value: Any?) -> [String] {
        var seen = Set<String>()
        return (value as? [Any] ?? []).compactMap { $0 as? String }.filter { !$0.isEmpty && seen.insert($0).inserted }
    }

    /// `items` as the user ordered them: the listed ones first, as listed, then the others (a new one) in the order they
    /// came. A listed id that is not there any more is skipped.
    public static func sorted<T: Identifiable>(_ items: [T], by order: [String]) -> [T] where T.ID == String {
        guard !order.isEmpty else { return items }
        var rank: [String: Int] = [:]
        for (index, id) in order.enumerated() where rank[id] == nil { rank[id] = index }
        let listed = items.filter { rank[$0.id] != nil }.sorted { (rank[$0.id] ?? 0) < (rank[$1.id] ?? 0) }
        return listed + items.filter { rank[$0.id] == nil }
    }
}

/// What the home list shows, in order.
public struct ChatHomeList: Equatable, Sendable {
    /// The groups (the bot channel included) that are not hidden, in the user's order.
    public var teams: [ChatConversation]
    /// The voice rooms that are not hidden, in the user's order.
    public var rooms: [ChatRoom]
    /// Everything the user hid, under « Salons masqués »: groups, direct messages and rooms.
    public var hiddenConversations: [ChatConversation]
    public var hiddenRooms: [ChatRoom]
    /// The people: the conversations first, then the others.
    public var people: [ChatPeopleEntry]

    public var hiddenCount: Int { hiddenConversations.count + hiddenRooms.count }

    public init(conversations: [ChatConversation], rooms: [ChatRoom], members: [ChatMember], me: String?, order: ChatOrder) {
        let teams = ChatOrder.sorted(conversations.filter { $0.kind == .team }, by: order.teams)
        let ordered = ChatOrder.sorted(rooms, by: order.rooms)
        self.teams = teams.filter { !$0.isHidden }
        self.rooms = ordered.filter { !$0.hidden }
        hiddenConversations = teams.filter(\.isHidden) + conversations.filter { $0.kind == .direct && $0.isHidden }
        hiddenRooms = ordered.filter(\.hidden)
        people = ChatPeopleEntry.entries(members: members, conversations: conversations, me: me)
    }
}

/// A person of the organisation in the « Personnes » section: with the direct message the user already has with them, or
/// without, in which case it is created at the first message (or the opening), as the web does.
public struct ChatPeopleEntry: Equatable, Sendable, Identifiable {
    public var member: ChatMember
    public var conversation: ChatConversation?
    public var id: String { member.id }

    public init(member: ChatMember, conversation: ChatConversation? = nil) {
        self.member = member
        self.conversation = conversation
    }

    /// Every member but the user: first those with a direct message that is not hidden, in the order the conversations
    /// come (the most recent first), then the others (a hidden direct message included, it is shown again by the next
    /// message) by name. A conversation whose peer is not among `members` (they left) is not listed. An external user is
    /// given every member by `chat.members`: nothing is filtered here.
    public static func entries(members: [ChatMember], conversations: [ChatConversation], me: String?) -> [ChatPeopleEntry] {
        let others = members.filter { $0.id != me }
        var byId: [String: ChatMember] = [:]
        for member in others where byId[member.id] == nil { byId[member.id] = member }
        var directs: [String: ChatConversation] = [:]
        for conversation in conversations where conversation.kind == .direct {
            if let peer = conversation.peer?.id, directs[peer] == nil { directs[peer] = conversation }
        }
        var seen = Set<String>()
        var first: [ChatPeopleEntry] = []
        for conversation in conversations where conversation.kind == .direct && !conversation.isHidden {
            guard let peer = conversation.peer?.id, let member = byId[peer], seen.insert(peer).inserted else { continue }
            // The member's own data (status, photo) is fresher than the peer copy a conversation came with.
            first.append(ChatPeopleEntry(member: member, conversation: conversation))
        }
        let rest = others.filter { seen.insert($0.id).inserted }
            .sorted {
                let order = $0.name.localizedStandardCompare($1.name)
                return order == .orderedSame ? $0.username < $1.username : order == .orderedAscending
            }
            .map { ChatPeopleEntry(member: $0, conversation: directs[$0.id]) }
        return first + rest
    }
}
